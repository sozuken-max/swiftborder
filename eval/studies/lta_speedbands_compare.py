"""Compare LTA DataMall Traffic Speed Bands with TomTom on the Woodlands routes, and measure the SG-side queue
from each.

Question: can LTA's own speed feed tell us the length of the Singapore-side queue into Woodlands Checkpoint more
reliably than TomTom's route, and do the two disagree?

Inputs
  --tomtom  the public route-map JSON gmapfetcher writes every run (default: the live gs://swiftborder-public copy).
            Per route: TomTom's line (`shape`), checkpoints as shares of it (`zones`) and the last 3 h of readings,
            each with stretch speeds (`segs`: from_share, to_share, km/h). Shares are fractions of TomTom's distance.
  --lta     a saved TrafficSpeedBands snapshot (DataMall's reply, or a plain list of links), or omit to fetch it live from
            https://datamall2.mytransport.sg/ltaodataservice/v4/TrafficSpeedBands (500 links per call, paged with
            $skip). The key is read from LTA_ACCOUNT_KEY and sent as the `AccountKey` header; if the environment's
            proxy injects it instead, leave LTA_ACCOUNT_KEY unset. --save writes the fetched snapshot for reuse. The TomTom
            reading compared is the one nearest LTA's own `lastUpdatedTime`, not the time of the call.

LTA's feed (DataMall API guide v6.11, section 2.19): one record per directed link (StartLat/Lon -> EndLat/Lon, a
straight line, no shape), refreshed every 5 minutes, speed as a band: 1 = 0-9 km/h, 2 = 10-19, ... 8 = 70+.
RoadCategory 1-8 (6 = slip roads), so it is not expressways only. Band 1 cannot tell a 2 km/h queue from a 9 km/h one.

Method
  1. Keep LTA links inside the Woodlands box. A link is ON a route when both its ends lie within --snap-m of
     TomTom's line and its end is further along than its start (so the other carriageway, 23 m away on the
     Causeway, is rejected). Its position is the share range its ends project to.
  2. For each on-route link, TomTom's speed over the same shares (time-weighted, from the TomTom reading nearest
     the LTA fetch) is turned into LTA's band. Agreement = same band; within one band is reported separately.
  3. Queue back from Woodlands Checkpoint's entrance, both sources, the same rule: contiguous road under the
     threshold (20 and 30 km/h; LTA band <= 2 and <= 3), allowing gaps up to --gap-m with no data or one fast
     link. TomTom's 30 km/h queue is the website's green line (hosting/routemap.js CFG.speedKmh.fast).
  4. Past the route's start: for SG -> JB, LTA links are chained backwards from the route origin (each link's end
     within --snap-m of the previous link's start, same way) while they stay slow. TomTom has no road there.
  5. Coverage: which shares of each route LTA has a link on. Inside the checkpoint and on the Causeway LTA may have
     none; that is reported, not guessed.

Outputs a per-link table, the queue lengths, and with --log a CSV line per run (append) so repeated runs build a
paired series. One snapshot is an anecdote: the conclusion needs runs across peaks and quiet hours.

  LTA_ACCOUNT_KEY=... python -m eval.studies.lta_speedbands_compare --save snap.json --log runs.csv
  LTA_ACCOUNT_KEY=... python3 eval/studies/lta_speedbands_compare.py   # standard library only, runs anywhere
  python -m eval.studies.lta_speedbands_compare --lta snap.json --tomtom route-map-tomtom.json
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

ROUTE_MAP_URL = "https://storage.googleapis.com/swiftborder-public/route-map-tomtom.json"
LTA_URL = "https://datamall2.mytransport.sg/ltaodataservice/v4/TrafficSpeedBands"
SGT = timezone(timedelta(hours=8))
# Woodlands: the BKE from about Dairy Farm Rd up to the Causeway, Woodlands Centre Rd and Woodlands Rd.
BOX = {"lat": (1.38, 1.475), "lng": (103.73, 103.80)}
WOODLANDS_ROUTES = ("mandai_to_shell_jb", "jb_to_woodlands")
SG_CHECKPOINT = "Woodlands Checkpoint"
THRESHOLDS = (20, 30)  # km/h; LTA band <= 2 and <= 3


# ---------------------------------------------------------------- geometry (local flat projection, metres)

def _xy(lat: float, lng: float, lat0: float) -> tuple[float, float]:
    k = 111_320.0
    return (lng * k * math.cos(math.radians(lat0)), lat * k)


def _dist(a: tuple[float, float], b: tuple[float, float], lat0: float) -> float:
    ax, ay = _xy(a[0], a[1], lat0)
    bx, by = _xy(b[0], b[1], lat0)
    return math.hypot(ax - bx, ay - by)


class Line:
    """TomTom's route line; positions as shares of its length."""

    def __init__(self, shape: list[list[float]]):
        self.lat0 = shape[0][0]
        self.pts = [_xy(p[0], p[1], self.lat0) for p in shape]
        self.cum = [0.0]
        for a, b in zip(self.pts, self.pts[1:]):
            self.cum.append(self.cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        self.total = self.cum[-1]

    def project(self, lat: float, lng: float) -> tuple[float, float]:
        """(share along the line, distance off it in metres) of the nearest spot on the line."""
        px, py = _xy(lat, lng, self.lat0)
        best = (math.inf, 0.0)
        for i, (a, b) in enumerate(zip(self.pts, self.pts[1:])):
            dx, dy = b[0] - a[0], b[1] - a[1]
            seg2 = dx * dx + dy * dy
            t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - a[0]) * dx + (py - a[1]) * dy) / seg2))
            d = math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy))
            if d < best[0]:
                best = (d, self.cum[i] + t * math.sqrt(seg2))
        return best[1] / self.total, best[0]


# ---------------------------------------------------------------- inputs

def _get_json(url: str, headers: dict | None = None):
    req = urllib.request.Request(url, headers={"accept": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def fetch_lta(key: str | None) -> dict:
    """All links, as one reply: {"lastUpdatedTime": LTA's time of the first page (SGT), "value": [...]}."""
    headers = {"AccountKey": key} if key else {}
    links, skip, updated = [], 0, None
    while True:
        reply = _get_json(f"{LTA_URL}?$skip={skip}", headers)
        updated = updated or reply.get("lastUpdatedTime")
        page = reply.get("value", [])
        links.extend(page)
        if len(page) < 500:
            return {"lastUpdatedTime": updated, "value": links}
        skip += 500


def lta_time(snapshot: dict) -> datetime | None:
    t = snapshot.get("lastUpdatedTime") if isinstance(snapshot, dict) else None
    return datetime.strptime(t, "%Y-%m-%d %H:%M:%S").replace(tzinfo=SGT) if t else None


def in_box(link: dict) -> bool:
    try:
        lats = (float(link["StartLat"]), float(link["EndLat"]))
        lngs = (float(link["StartLon"]), float(link["EndLon"]))
    except (KeyError, TypeError, ValueError):
        return False
    return all(BOX["lat"][0] <= v <= BOX["lat"][1] for v in lats) and all(
        BOX["lng"][0] <= v <= BOX["lng"][1] for v in lngs)


def band_of(kmh: float) -> int:
    return max(1, min(8, int(kmh // 10) + 1))


# ---------------------------------------------------------------- comparison

def tomtom_speed(segs: list, s0: float, s1: float) -> float | None:
    """Time-weighted mean km/h of TomTom's stretches over shares [s0, s1] (distance / time)."""
    dist = secs = 0.0
    for a, b, kmh in segs:
        ov = min(b, s1) - max(a, s0)
        if ov > 0 and kmh and kmh > 0:
            dist += ov
            secs += ov / kmh
    return dist / secs if secs > 0 else None


def on_route(line: Line, links: list[dict], snap_m: float) -> list[dict]:
    out = []
    for lk in links:
        s0, d0 = line.project(float(lk["StartLat"]), float(lk["StartLon"]))
        s1, d1 = line.project(float(lk["EndLat"]), float(lk["EndLon"]))
        if d0 <= snap_m and d1 <= snap_m and s1 > s0:
            out.append({**lk, "s0": s0, "s1": s1, "off_m": max(d0, d1)})
    return sorted(out, key=lambda r: r["s0"])


def queue_back(stretches: list[tuple[float, float, bool | None]], end: float, total_m: float, gap_m: float) -> float:
    """Metres of contiguous slow road ending at share `end`, walking back. Each stretch is (s0, s1, slow), slow None
    for no data. Gaps (no data, or a fast stretch) up to gap_m are bridged; the queue ends at the last slow stretch."""
    pieces = sorted((s for s in stretches if s[0] < end), key=lambda s: -s[1])
    pos, front, gap = end, end, 0.0
    for s0, s1, slow in pieces:
        s1 = min(s1, end)
        if s1 < pos:  # hole with no data
            gap += (pos - s1) * total_m
            if gap > gap_m:
                break
        if slow:
            front, gap = s0, 0.0
        else:
            gap += (s1 - s0) * total_m
            if gap > gap_m:
                break
        pos = min(pos, s0)
    return (end - front) * total_m


def tail_past_start(origin: tuple[float, float], links: list[dict], max_band: int, snap_m: float) -> tuple[float, list[str]]:
    """Walk LTA links backwards from the route origin while they are slow: the queue TomTom's route cannot see."""
    lat0 = origin[0]
    here, total, names, used = origin, 0.0, [], set()
    for _ in range(200):
        nxt = None
        for lk in links:
            if lk["LinkID"] in used or int(lk["SpeedBand"]) > max_band:
                continue
            end = (float(lk["EndLat"]), float(lk["EndLon"]))
            if _dist(end, here, lat0) <= snap_m:
                nxt = lk
                break
        if nxt is None:
            break
        used.add(nxt["LinkID"])
        start = (float(nxt["StartLat"]), float(nxt["StartLon"]))
        total += _dist(start, (float(nxt["EndLat"]), float(nxt["EndLon"])), lat0)
        if nxt["RoadName"] not in names:
            names.append(nxt["RoadName"])
        here = start
    return total, names


def nearest_reading(readings: list[dict], at: datetime) -> dict:
    def t(r):
        return datetime.fromisoformat(r["t"]).replace(tzinfo=SGT)
    return min(readings, key=lambda r: abs((t(r) - at).total_seconds()))


def compare(route_map: dict, links: list[dict], fetched_at: datetime, snap_m: float, gap_m: float) -> dict:
    links = [lk for lk in links if in_box(lk)]
    report = {"fetched_at_sgt": fetched_at.strftime("%Y-%m-%dT%H:%M"), "lta_links_in_box": len(links), "routes": {}}
    for rid in WOODLANDS_ROUTES:
        r = route_map["routes"].get(rid)
        if not r or not r.get("shape") or not r.get("readings"):
            continue
        line = Line(r["shape"])
        reading = nearest_reading(r["readings"], fetched_at)
        mine = on_route(line, links, snap_m)
        rows = []
        for lk in mine:
            tt = tomtom_speed(reading["segs"], lk["s0"], lk["s1"])
            rows.append({
                "link": lk["LinkID"], "road": lk["RoadName"], "cat": int(lk["RoadCategory"]),
                "from_m": round(lk["s0"] * line.total), "to_m": round(lk["s1"] * line.total),
                "lta_band": int(lk["SpeedBand"]), "tomtom_kmh": None if tt is None else round(tt, 1),
                "tomtom_band": None if tt is None else band_of(tt),
            })
        both = [x for x in rows if x["tomtom_band"] is not None]
        covered = sum(x["to_m"] - x["from_m"] for x in rows)
        zone = next((z for z in r["zones"] if z["name"] == SG_CHECKPOINT), None)
        out = {
            "tomtom_reading": reading["t"], "tomtom_sec": reading["sec"], "tomtom_free_sec": reading.get("free_sec"),
            "route_m": round(line.total), "lta_links_on_route": len(rows), "lta_covered_m": covered,
            "same_band": sum(x["lta_band"] == x["tomtom_band"] for x in both),
            "within_one_band": sum(abs(x["lta_band"] - x["tomtom_band"]) <= 1 for x in both),
            "compared": len(both),
            "band_diff_m_weighted": (sum((x["lta_band"] - x["tomtom_band"]) * (x["to_m"] - x["from_m"]) for x in both)
                                     / max(1, sum(x["to_m"] - x["from_m"] for x in both))),
            "links": rows, "queues": {},
        }
        if zone:  # queue back from the SG checkpoint entrance (SG -> JB: the BKE side; MY -> SG: the Causeway)
            entry = zone["from"]
            for th in THRESHOLDS:
                tt = [(a, b, kmh < th) for a, b, kmh in reading["segs"]]
                lta = [(lk["s0"], lk["s1"], int(lk["SpeedBand"]) <= th // 10) for lk in mine]
                out["queues"][f"under_{th}"] = {
                    "tomtom_m": round(queue_back(tt, entry, line.total, gap_m)),
                    "lta_m": round(queue_back(lta, entry, line.total, gap_m)),
                }
        if r["direction"] == "SG_TO_MY":
            origin = tuple(r["shape"][0])
            for th in THRESHOLDS:
                m, names = tail_past_start(origin, links, th // 10, snap_m)
                out["queues"].setdefault(f"under_{th}", {})["lta_past_route_start_m"] = round(m)
                out["queues"][f"under_{th}"]["lta_past_route_start_roads"] = names
        report["routes"][rid] = out
    return report


def print_report(rep: dict) -> None:
    print(f"LTA fetched {rep['fetched_at_sgt']} SGT, {rep['lta_links_in_box']} links in the Woodlands box")
    for rid, r in rep["routes"].items():
        print(f"\n== {rid}: TomTom reading {r['tomtom_reading']} ({r['tomtom_sec'] / 60:.1f} min, free "
              f"{(r['tomtom_free_sec'] or 0) / 60:.1f}), route {r['route_m']} m")
        print(f"   LTA links on route: {r['lta_links_on_route']}, covering {r['lta_covered_m']} m "
              f"({r['lta_covered_m'] / r['route_m']:.0%})")
        if r["compared"]:
            print(f"   same band {r['same_band']}/{r['compared']}, within one band {r['within_one_band']}/{r['compared']}, "
                  f"length-weighted LTA minus TomTom band {r['band_diff_m_weighted']:+.2f}")
        print(f"   {'from_m':>6} {'to_m':>6} {'LTA':>3} {'TT km/h':>7} {'TT':>3}  road (cat)")
        for x in r["links"]:
            flag = "" if x["tomtom_band"] is None or abs(x["lta_band"] - x["tomtom_band"]) <= 1 else "  <-- differs"
            print(f"   {x['from_m']:>6} {x['to_m']:>6} {x['lta_band']:>3} {x['tomtom_kmh'] if x['tomtom_kmh'] is not None else '-':>7} "
                  f"{x['tomtom_band'] or '-':>3}  {x['road']} ({x['cat']}){flag}")
        for k, q in r["queues"].items():
            extra = ""
            if "lta_past_route_start_m" in q:
                extra = f", LTA past route start {q['lta_past_route_start_m']} m {q['lta_past_route_start_roads']}"
            print(f"   queue {k.replace('_', ' ')} km/h back from {SG_CHECKPOINT}: TomTom {q.get('tomtom_m')} m, "
                  f"LTA {q.get('lta_m')} m{extra}")


def log_row(path: str, rep: dict) -> None:
    fields = ["fetched_at_sgt", "route_id", "tomtom_reading", "tomtom_sec", "lta_links_on_route", "lta_covered_m",
              "compared", "same_band", "within_one_band", "band_diff_m_weighted"]
    fields += [f"{src}_q{th}_m" for th in THRESHOLDS for src in ("tomtom", "lta", "lta_past_start")]
    new = not os.path.exists(path)
    with open(path, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        if new:
            w.writeheader()
        for rid, r in rep["routes"].items():
            row = {k: r.get(k) for k in fields if k in r}
            row.update(fetched_at_sgt=rep["fetched_at_sgt"], route_id=rid,
                       band_diff_m_weighted=round(r["band_diff_m_weighted"], 3))
            for th in THRESHOLDS:
                q = r["queues"].get(f"under_{th}", {})
                row[f"tomtom_q{th}_m"] = q.get("tomtom_m")
                row[f"lta_q{th}_m"] = q.get("lta_m")
                row[f"lta_past_start_q{th}_m"] = q.get("lta_past_route_start_m")
            w.writerow(row)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--tomtom", default=ROUTE_MAP_URL, help="route-map JSON file or URL")
    ap.add_argument("--lta", help="saved TrafficSpeedBands JSON (list of links); omit to fetch live")
    ap.add_argument("--lta-time", help="SGT time of a saved snapshot, YYYY-MM-DDTHH:MM (default: its lastUpdatedTime, else file mtime)")
    ap.add_argument("--save", help="write the fetched LTA snapshot here")
    ap.add_argument("--log", help="append one CSV row per route here")
    ap.add_argument("--json", action="store_true", help="print the report as JSON")
    ap.add_argument("--snap-m", type=float, default=30.0)
    ap.add_argument("--gap-m", type=float, default=100.0)
    a = ap.parse_args(argv)

    route_map = (_get_json(a.tomtom) if a.tomtom.startswith("http") else json.load(open(a.tomtom)))
    if a.lta:
        snap = json.load(open(a.lta))
        at = (datetime.fromisoformat(a.lta_time).replace(tzinfo=SGT) if a.lta_time
              else lta_time(snap) or datetime.fromtimestamp(os.path.getmtime(a.lta), SGT))
    else:
        snap = fetch_lta(os.environ.get("LTA_ACCOUNT_KEY"))
        at = lta_time(snap) or datetime.now(SGT)
        if a.save:
            with open(a.save, "w") as f:
                json.dump(snap, f)
    links = snap.get("value", []) if isinstance(snap, dict) else snap
    rep = compare(route_map, links, at, a.snap_m, a.gap_m)
    if a.json:
        json.dump(rep, sys.stdout, indent=1)
    else:
        print_report(rep)
    if a.log:
        log_row(a.log, rep)
    return 0


if __name__ == "__main__":
    sys.exit(main())
