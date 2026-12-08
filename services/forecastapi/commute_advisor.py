"""Commute Buddy advice for the Hosting forecast page (``?advice=commute`` in main.py).

Runs inside forecast-api. ``main`` hands it the cached 5-hour curve (the same one the page's
``?curve=forecast&hours=5`` request returns); this module adds the latest Maps reading from the
public ``traffic-24h.json``, works out the facts in code, and asks OpenAI only to phrase them.

Facts come from code, not from the LLM:
- per direction, the best window to leave from now to 5 hours ahead (leaving now counts), the worst
  time, the comparison with the typical day (``baseline_min``) and the slot furthest from it;
- Singapore and Malaysia public holidays, eves, long weekends and school holidays from
  ``holidays_sg_my.csv``. School holidays are only stated for years the file covers.

The LLM writes one ``insight`` line (why traffic differs from usual, hedged) and at most two tips.
The page sends no input, and one answer per forecast origin is cached, so the OpenAI cost is about
one call per 10-minute origin per instance. The key is read from Secret Manager at run time, never
mounted at deploy, so a missing key or permission cannot fail a forecast-api deploy: the response
then carries the facts with ``advice: null``.
"""

import csv
import datetime
import json
import logging
import os
import threading
import time
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

logger = logging.getLogger(__name__)

SGT = ZoneInfo("Asia/Singapore")
TRAFFIC_API = os.environ.get("TRAFFIC_API", "https://storage.googleapis.com/swiftborder-public/traffic-24h.json")
OPENAI_URL = os.environ.get("OPENAI_URL", "https://api.openai.com/v1/chat/completions")
OPENAI_MODEL = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
FORECAST_HOURS = 5
OPENAI_TIMEOUT_S = float(os.environ.get("OPENAI_TIMEOUT_SECONDS", "40"))
CACHE_TTL_S = int(os.environ.get("CACHE_TTL_SECONDS", "600"))
FAILED_RETRY_S = 60  # a failed OpenAI call is retried after this long, not on every visit
CALENDAR_PATH = Path(os.environ.get("CALENDAR_PATH", Path(__file__).parent / "holidays_sg_my.csv"))
SECRET_PROJECT = os.environ.get("BQ_PROJECT", "swiftborder")
SECRET_NAME = os.environ.get("OPENAI_SECRET", "openai-api-key")
KEY_TTL_S = 3600  # re-read the secret hourly, so a new version is picked up without a deploy
KEY_RETRY_S = 300  # after a failed read, wait this long before asking Secret Manager again
METADATA_TOKEN_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
LOOKAHEAD_DAYS = 21
GOOD_WINDOW_MIN = 2.0  # a slot within this many minutes of the best counts as "about as good"
NOW_STALE_MIN = 20  # an older Maps reading is not offered as "leave now"
# Recommendation (decide): waiting has to pay for itself. Every WAIT_PER_MIN_SAVED minutes of
# waiting must save at least one minute of crossing, and any slot at or under GOOD_ENOUGH_MIN is
# taken at once (the earliest one).
WAIT_PER_MIN_SAVED = float(os.environ.get("WAIT_PER_MIN_SAVED", "6"))
GOOD_ENOUGH_MIN = float(os.environ.get("GOOD_ENOUGH_MIN", "30"))  # "good time to cross" in SYSTEM_PROMPT
SLOT_MIN = 30  # forecast step; each slot stands for the 30 minutes from its time
APPROACH_MIN = int(os.environ.get("APPROACH_MIN", "30"))  # drive from home to the start of the measured route

DIRECTIONS = (
    # key in forecast-api, key in traffic-24h.json, words
    {"api": "SG_TO_MY", "series": "mandai_to_shell_jb", "label": "To Johor (Singapore to Johor Bahru)"},
    {"api": "MY_TO_SG", "series": "jb_to_woodlands", "label": "To Singapore (Johor Bahru to Singapore)"},
)

_cache = {}
_lock = threading.Lock()
_calendar = None
_key = {"value": None, "at": -1e9, "error": None}


# --- inputs --------------------------------------------------------------------------------


def fetch_traffic():
    res = requests.get(TRAFFIC_API, timeout=20)
    res.raise_for_status()
    return res.json()


def load_calendar(path=None):
    """{date: row} with 0/1 flags as ints, plus the years whose school-holiday columns are filled."""
    rows = {}
    with open(path or CALENDAR_PATH, newline="", encoding="utf-8") as fh:
        for raw in csv.DictReader(fh):
            day = datetime.date.fromisoformat(raw["date"])
            row = {k: (int(v) if k not in ("date", "sg_names", "my_names") else v) for k, v in raw.items()}
            row["date"] = day
            rows[day] = row
    school_years = {
        country: sorted({d.year for d, r in rows.items() if r[f"{country}_school"]}) for country in ("sg", "my")
    }
    return {"rows": rows, "school_years": school_years}


def calendar():
    global _calendar
    if _calendar is None:
        _calendar = load_calendar()
    return _calendar


# --- facts ---------------------------------------------------------------------------------


def _parse(ts):
    return datetime.datetime.fromisoformat(str(ts).replace("Z", "+00:00"))


def _clock(dt):
    return dt.astimezone(SGT).strftime("%H:%M")


def latest_now(traffic, series, now=None):
    """Newest Maps travel time on the feed, or None when there is none or it is over NOW_STALE_MIN old."""
    points = [p for p in (traffic.get("series", {}).get(series, {}).get("points") or []) if p and p[1] is not None]
    if not points:
        return None
    ts, sec = points[-1][0], points[-1][1]
    at = _parse(ts)
    if at.tzinfo is None:
        at = at.replace(tzinfo=SGT)
    if now is not None and (now - at).total_seconds() > NOW_STALE_MIN * 60:
        return None
    return {"at": _clock(at), "at_iso": at.isoformat(), "minutes": round(sec / 60.0, 1)}


def decide(slots, now):
    """The span to recommend, in leave-home times. ``slots`` are leave-home slots, oldest first.

    1. Candidates: slots you can still make, leave-home time >= now (the route itself is then at
       least APPROACH_MIN away).
    2. Good enough: the earliest candidate with trip time at or below GOOD_ENOUGH_MIN is taken at
       once - ``basis: "good_enough"``.
    3. Otherwise wait only if it pays: each candidate scores ``trip + wait / WAIT_PER_MIN_SAVED``
       (wait = minutes after the soonest candidate) and the lowest score wins, the earliest on a
       tie. With 6, waiting 30 min must save more than 5 min and 3 hours more than 30 min.
       ``basis: "soonest"`` when that is the soonest slot, else ``"worth_the_wait"``.
    4. The span runs from the pick through the following slots that are about as good (within
       GOOD_WINDOW_MIN of the pick either way) or, for a good-enough pick, still at or below
       GOOD_ENOUGH_MIN. ``crossing_min`` is the pick's own trip time, leaving at the start.
    """
    cands = [s for s in slots if s["at"] >= now] or slots[-1:]
    t0 = cands[0]["at"]

    def wait(s):
        return (s["at"] - t0).total_seconds() / 60

    good = next((i for i, s in enumerate(cands) if s["min"] <= GOOD_ENOUGH_MIN + 1e-9), None)
    best = min(range(len(cands)), key=lambda i: (cands[i]["min"] + wait(cands[i]) / WAIT_PER_MIN_SAVED, i))
    if good is not None and good <= best:
        i, basis = good, "good_enough"
    else:
        i, basis = best, "soonest" if best == 0 else "worth_the_wait"
    pick = cands[i]["min"]

    def same(v):  # a later slot belongs to the span: about as good, or still good enough
        return abs(v - pick) <= GOOD_WINDOW_MIN + 1e-9 or (basis == "good_enough" and v <= GOOD_ENOUGH_MIN + 1e-9)

    j = i
    while j + 1 < len(cands) and same(cands[j + 1]["min"]):
        j += 1
    run = cands[i:j + 1]
    vals = [s["min"] for s in run]
    return {
        "basis": basis,
        "window_start_iso": run[0]["at"].isoformat(),
        "window_end_iso": (run[-1]["at"] + datetime.timedelta(minutes=SLOT_MIN)).isoformat(),
        "crossing_min": round(pick, 1),  # leaving at the start of the span
        "range_min": [round(min(vals), 1), round(max(vals), 1)],
        "wait_min": round(wait(run[0])),
        "saving_vs_soonest_min": round(cands[0]["min"] - pick, 1),
        "wait_per_min_saved": WAIT_PER_MIN_SAVED,
        "good_enough_min": GOOD_ENOUGH_MIN,
    }


def direction_facts(curve_dir, now_point, now=None):
    """When to leave home, from now to about 4.5 hours ahead, and the comparison with the typical day.

    A forecast slot is the Maps time for the measured route starting at ``forecast_for``. A driver
    needs about APPROACH_MIN to get there, so every time here is a leave-home time: the slot's start
    minus APPROACH_MIN. The first slot is therefore "leave now". The latest Maps reading (``now``) is
    kept for context only: leaving home now reaches the route after it.
    """
    approach = datetime.timedelta(minutes=APPROACH_MIN)
    pts = [
        {"at": _parse(p["forecast_for"]) - approach, "min": float(p["forecast_min"]),
         "typical": None if p.get("baseline_min") is None else float(p["baseline_min"])}
        for p in (curve_dir or {}).get("points", [])
        if p.get("forecast_min") is not None and p.get("model") != "profile"
    ]
    if not pts:
        return None
    best_i = min(range(len(pts)), key=lambda i: pts[i]["min"])
    worst_i = max(range(len(pts)), key=lambda i: pts[i]["min"])
    best = pts[best_i]["min"]
    lo = hi = best_i
    while lo > 0 and pts[lo - 1]["min"] <= best + GOOD_WINDOW_MIN:
        lo -= 1
    while hi < len(pts) - 1 and pts[hi + 1]["min"] <= best + GOOD_WINDOW_MIN:
        hi += 1
    diffs = [p["min"] - p["typical"] for p in pts if p["typical"] is not None]
    gaps = [p for p in pts if p["typical"] is not None]
    gap = max(gaps, key=lambda p: abs(p["min"] - p["typical"])) if gaps else None
    facts = {
        "times_are": f"when to leave home, assuming about {APPROACH_MIN} min to reach the Causeway route",
        "forecast": [{"leave_at": _clock(p["at"]), "at_iso": p["at"].isoformat(), "crossing_min": round(p["min"], 1),
                      "typical_min": None if p["typical"] is None else round(p["typical"], 1)} for p in pts],
        "best": {"leave_at": _clock(pts[best_i]["at"]), "crossing_min": round(best, 1),
                 "window": f"{_clock(pts[lo]['at'])}-{_clock(pts[hi]['at'])}",
                 "window_start_iso": pts[lo]["at"].isoformat(), "window_end_iso": pts[hi]["at"].isoformat(),
                 "leave_now": lo == 0},
        "worst": {"leave_at": _clock(pts[worst_i]["at"]), "crossing_min": round(pts[worst_i]["min"], 1)},
        "vs_typical_avg_min": round(sum(diffs) / len(diffs), 1) if diffs else None,
        # the slot furthest from usual, so the insight can say when the difference is largest
        "biggest_gap_vs_typical": None if gap is None else {
            "leave_at": _clock(gap["at"]), "crossing_min": round(gap["min"], 1),
            "typical_min": round(gap["typical"], 1), "diff_min": round(gap["min"] - gap["typical"], 1)},
        "now": now_point,  # the latest reading on the route itself, for context
        "decision": decide(pts, now or datetime.datetime.now(datetime.timezone.utc)),  # what the card says
    }
    if now_point:
        facts["saving_vs_now_min"] = round(now_point["minutes"] - best, 1)
    return facts


def _names(row, country):
    return [n.strip() for n in (row.get(f"{country}_names") or "").split(";") if n.strip()]


def _school_run(rows, day, country):
    """(first, last) day of the school-holiday run that contains ``day``."""
    col = f"{country}_school"
    first = last = day
    while rows.get(first - datetime.timedelta(days=1), {}).get(col):
        first -= datetime.timedelta(days=1)
    while rows.get(last + datetime.timedelta(days=1), {}).get(col):
        last += datetime.timedelta(days=1)
    return first, last


def calendar_facts(today, cal=None):
    """What today is, and what is coming in the next LOOKAHEAD_DAYS, in Singapore and Malaysia."""
    cal = cal or calendar()
    rows, school_years = cal["rows"], cal["school_years"]
    row = rows.get(today)
    out = {"date": today.isoformat(), "weekday": today.strftime("%A"), "in_calendar": row is not None}
    if row is None:
        return out
    out["today"] = {
        "sg_public_holiday": _names(row, "sg") if row["sg_public"] else [],
        "my_public_holiday": _names(row, "my") if row["my_public"] else [],
        "eve_of_sg_public_holiday": bool(row["sg_public_eve"]),
        "eve_of_my_public_holiday": bool(row["my_public_eve"]),
        "sg_long_weekend": bool(row["sg_long_weekend"]),
        "last_day_of_sg_long_weekend": bool(row["sg_long_weekend_last_day"]),
    }
    for country, word in (("sg", "Singapore"), ("my", "Malaysia")):
        if today.year not in school_years[country]:
            out[f"{country}_school_holidays"] = "unknown (no school calendar for this year)"
        elif row[f"{country}_school"]:
            first, last = _school_run(rows, today, country)
            out[f"{country}_school_holidays"] = f"on now, {first.isoformat()} to {last.isoformat()}"
        else:
            nxt = next((today + datetime.timedelta(days=k) for k in range(1, LOOKAHEAD_DAYS + 1)
                        if rows.get(today + datetime.timedelta(days=k), {}).get(f"{country}_school")), None)
            out[f"{country}_school_holidays"] = (
                f"start {nxt.isoformat()} (in {(nxt - today).days} days)" if nxt else f"none in the next {LOOKAHEAD_DAYS} days"
            )
    upcoming = []
    for k in range(1, LOOKAHEAD_DAYS + 1):
        day = today + datetime.timedelta(days=k)
        r = rows.get(day)
        if r is None:
            break
        for country, word in (("sg", "Singapore"), ("my", "Malaysia")):
            if r[f"{country}_public"]:
                upcoming.append({"date": day.isoformat(), "in_days": k, "country": word, "names": _names(r, country)})
    out["upcoming_public_holidays"] = upcoming
    return out


def build_facts(curve, traffic, now):
    dirs = {}
    for d in DIRECTIONS:
        now_point = latest_now(traffic, d["series"], now) if traffic else None
        f = direction_facts((curve.get("directions") or {}).get(d["api"]), now_point, now)
        if f:
            dirs[d["api"]] = dict(f, label=d["label"])
    return {
        "generated_at_sgt": now.astimezone(SGT).strftime("%Y-%m-%d %H:%M"),
        "forecast_origin": {k: (curve.get("directions") or {}).get(k, {}).get("origin_ts") for k in dirs},
        "directions": dirs,
        "calendar": calendar_facts(now.astimezone(SGT).date()),
    }


# --- LLM ---------------------------------------------------------------------------------------

SYSTEM_PROMPT = """You are a friendly, been-there-done-that daily commuter on the Woodlands Causeway between Singapore and Johor Bahru. The app already shows the numbers on a clock. Your job is to put today's forecast into words a fellow commuter relates to: how the day feels, roughly why, and when to go. Talk like a friend in a group chat, not a traffic report.

What you get (user JSON):
- "directions": "SG_TO_MY" = towards Johor, "MY_TO_SG" = towards Singapore.
  - "recommended_leave_sgt": the app's best time to leave home or the office, e.g. "4:00–5:00 PM". This is THE time to tell people. Never suggest a different window.
  - "recommended_trip_min": the expected crossing time in that window.
  - "forecast": leave-home times ("leave_at", 24-hour SGT) with the forecast crossing time ("crossing_min") and the usual time for that hour ("typical_min").
  - "vs_typical_avg_min": next 5 hours compared with a usual weekday or weekend at these hours (> 0 = slower). The "usual" only knows weekday vs weekend, not Fridays or holidays.
  - "now": the latest real reading on the route.
- "calendar": weekday, Singapore and Malaysia public holidays, eves, long weekends, school holidays (on now or starting soon), upcoming public holidays.

How to read the numbers (Causeway rule of thumb):
- 15–20 min: extremely smooth, like a late-night crossing.
- 20–30 min: good time to cross, better than expected.
- 30–45 min: normal busy, expected of most commuters to take this long
- 45–60 min: bad jam.
- 60–80 min: very bad.
- 80+ min: the worst jams, holiday-eve chaos.

What you may draw on your general LLM trained knowledge of the Causeway, known Singapore and Malaysia public holiday calendars, school holiday calendar knowledge, used as friendly guesses:
- Friday evenings, eves of public holidays, and the run-up to school holidays or long weekends: Singapore residents and Malaysian workers head to Johor, so Johor-bound gets heavy, often early in the afternoon.
- Sunday evenings and the end of holidays: everyone comes back, Singapore-bound gets heavy.
- Cross border travel patterns, commute crowds, holiday weekend trip crowds, even those Singaporeans going for lunch or dinner. 

Write:
- "insight": Use max 3 short sentences. Give the overall vibe of the day using the rule of thumb, a strong guess at why using your overall knowledge of Singapore Malaysia holidays, traffic patterns, commute patterns, etc. The insight must be beyond just day of the week (e.g. everyone knows Fri is busy). Then provide more elaboration on each direction as 1 sentence each. 
- "tips": at most 2 practical tips, each at most 18 words, using data consistent with the recommended times.

Rules:
- Don't use Singlish but use Singaporean-style proper English, not Americanisms. Think like you are a cool Singapore radio DJ explaining the traffic situation
- Use only numbers and times from the facts; round minutes to whole numbers; write times like 4 PM or 4:30 PM.
- Guesses about causes are welcome but must sound like guesses ("probably", "likely", "feels like"). Never invent specific events, accidents, weather, roadworks or checkpoint conditions.
- If school holidays are "unknown", don't mention school holidays.
- Don't mention the 30-minute drive, the forecast model, percentiles or "the app".
- No emojis, no greetings, no exclamation-mark spam (one is fine).

Reply with JSON only:
{"insight": "2-3 sentences, at most 45 words", "tips": ["tip 1", "tip 2"]}"""

ADVICE_KEYS = ("insight", "tips")


def _read_secret(name=None):
    """The latest version of a secret (default: the OpenAI key), read with the service account's metadata token."""
    import base64

    tok = requests.get(METADATA_TOKEN_URL, headers={"Metadata-Flavor": "Google"}, timeout=5)
    tok.raise_for_status()
    name = name or SECRET_NAME
    url = (f"https://secretmanager.googleapis.com/v1/projects/{SECRET_PROJECT}/secrets/"
           f"{name}/versions/latest:access")
    res = requests.get(url, headers={"Authorization": f"Bearer {tok.json()['access_token']}"}, timeout=10)
    if res.status_code != 200:
        raise RuntimeError(f"Secret Manager returned {res.status_code} for {name}")
    return base64.b64decode(res.json()["payload"]["data"]).decode("utf-8").strip()


def openai_key():
    """OPENAI_API_KEY from the environment (local runs), else Secret Manager, cached in memory."""
    env = os.environ.get("OPENAI_API_KEY", "").strip()
    if env:
        return env
    age = time.monotonic() - _key["at"]
    if _key["value"] and age < KEY_TTL_S:
        return _key["value"]
    if _key["error"] and age < KEY_RETRY_S:
        raise RuntimeError(_key["error"])
    try:
        _key.update(value=_read_secret(), at=time.monotonic(), error=None)
    except Exception as exc:
        _key.update(at=time.monotonic(), error=f"OpenAI key unavailable: {exc}")
        if not _key["value"]:
            raise RuntimeError(_key["error"]) from exc
        logger.warning("keeping the cached OpenAI key: %s", exc)
    return _key["value"]


def _sgt_clock(iso):
    """'2026-11-13T08:00:00+00:00' -> '4:00 PM' (SGT)."""
    return datetime.datetime.fromisoformat(iso).astimezone(SGT).strftime("%I:%M %p").lstrip("0")


def for_llm(facts):
    """The payload the prompt describes: SGT strings for the recommended window, no internals."""
    out = {"calendar": facts["calendar"], "generated_at_sgt": facts.get("generated_at_sgt"), "directions": {}}
    for key, f in facts["directions"].items():
        dec = f["decision"]
        a, b = _sgt_clock(dec["window_start_iso"]), _sgt_clock(dec["window_end_iso"])
        if a[-2:] == b[-2:]:
            a = a[:-3]  # "4:00–5:00 PM"
        out["directions"][key] = {
            "recommended_leave_sgt": f"{a}–{b}",
            "recommended_trip_min": int(dec["crossing_min"] + 0.5),  # rounds like the card (42.5 -> 43)
            "vs_typical_avg_min": f["vs_typical_avg_min"],
            "now": f.get("now"),
            "forecast": [{k: p[k] for k in ("leave_at", "crossing_min", "typical_min")} for p in f["forecast"]],
        }
    return out


def ask_llm(facts):
    key = openai_key()
    res = requests.post(
        OPENAI_URL,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        json={
            "model": OPENAI_MODEL,
            "temperature": 0.6,
            "max_tokens": 600,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": json.dumps(for_llm(facts), ensure_ascii=False)},
            ],
        },
        timeout=OPENAI_TIMEOUT_S,
    )
    if res.status_code != 200:
        raise RuntimeError(f"OpenAI returned {res.status_code}: {res.text[:200]}")
    return parse_advice(res.json()["choices"][0]["message"]["content"])


def parse_advice(text):
    data = json.loads(text)
    advice = {k: data.get(k) for k in ADVICE_KEYS}
    if not isinstance(advice["insight"], str) or not advice["insight"].strip():
        raise ValueError("advice insight missing")
    advice["insight"] = " ".join(advice["insight"].split())[:400]  # up to 3 sentences, on one line
    tips = advice["tips"] if isinstance(advice["tips"], list) else []
    advice["tips"] = [" ".join(str(t).split())[:180] for t in tips if str(t).strip()][:2]
    return advice


# --- entry point ----------------------------------------------------------------------------


def advise(curve, now=None):
    """The advice payload for this curve (``main.cached_curve`` output), cached per forecast origin."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    origins = tuple(sorted(((k, (v or {}).get("origin_ts")) for k, v in (curve.get("directions") or {}).items()),
                           key=lambda kv: kv[0]))
    key = (origins, now.astimezone(SGT).date().isoformat())
    with _lock:  # one OpenAI call per key, even when several visitors arrive together
        hit = _cache.get(key)
        if hit:
            ttl = CACHE_TTL_S if hit[1]["advice"] is not None else FAILED_RETRY_S
            if time.monotonic() - hit[0] < ttl:
                return hit[1]
        try:
            traffic = fetch_traffic()
        except Exception:  # "now" is optional; the forecast is not
            logger.exception("traffic-24h.json read failed")
            traffic = None
        facts = build_facts(curve, traffic, now)
        payload = {"kind": "commute advice", "facts": facts, "advice": None, "llm_model": OPENAI_MODEL,
                   "note": "Times and colours come from the SwiftBorder forecast. The insight and tips are "
                           "AI-written; causes are educated guesses. Estimates only."}
        if facts["directions"]:
            try:
                payload["advice"] = ask_llm(facts)
            except Exception as exc:
                logger.exception("LLM advice failed")
                payload["advice_error"] = ("The OpenAI key is not available." if "key unavailable" in str(exc)
                                           else "Advice is unavailable right now.")
        _cache.clear()  # only the newest origin is asked for again
        _cache[key] = (time.monotonic(), payload)  # a failure is retried after FAILED_RETRY_S, not per visitor
        return payload
