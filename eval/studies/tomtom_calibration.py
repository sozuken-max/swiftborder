"""Fit the TomTom -> checkpoint.sg calibration that services/gmapfetcher/calibration.js used in 1.8.x.

Superseded (gmapfetcher 1.13.0, 12 Dec 2026): calibration.js now runs the TomTom -> Google model trained weekly by
services/tomtomcal (findings 15). Kept as the record of findings 14; its k table no longer goes anywhere.

Inputs (neither is committed: the TomTom export is a data extract, the chart is checkpoint.sg's):
  --tomtom  CSV export of causeway.travel_times_tomtom (route_id, observed_at_sgt, status, error_message,
            duration_in_traffic_sec, duration_sec). duration_sec is TomTom's free-flow time.
  --chart   JSON digitised from checkpoint.sg's 7-day chart: {"<panel day>/<SG_TO_MY|MY_TO_SG>/<woodlands|tuas|
            woodlands_wk>": [[hour, minutes] | [null, null], ...]}, null pairs separating gaps; "woodlands_wk" is
            the dashed "1 week ago" line of the panel 7 days later.

Model (calibration.js since gmapfetcher 1.8.1): minutes = TomTom + k * max(0, TomTom - free flow), one k per route,
SGT band and weekday/weekend. Only TomTom's delay is scaled, so clear traffic keeps TomTom's time.

checkpoint.sg draws anything under 20 min as 20, so a chart value at or under FLOOR (21.5) means "about 20 or
less", not a number. Those readings are kept (1.8.0 dropped them, so it never saw clear traffic, and at night it
put an empty road at about 30 min): for them the loss is only how far the prediction goes above FLOOR. Elsewhere it
is the absolute error. k is a grid search on that loss.

Prints the per-band k table for calibration.js MODELS and leave-one-day-out scores against checkpoint.sg, per
reading: MAE where checkpoint.sg is above FLOOR, and the mean overshoot above FLOOR where it is not, each beside raw
TomTom. The target is checkpoint.sg's estimate, not a measured crossing.

  python -m eval.studies.tomtom_calibration --tomtom tt.csv --chart chart_all.json
"""
from __future__ import annotations

import argparse
import json
from datetime import date, timedelta

import numpy as np
import pandas as pd

FLOOR = 21.5
BANDS = [0, 6, 10, 16, 20, 24]
BAND_NAMES = ["night", "am", "mid", "pm", "late"]
WOODLANDS_PANELS = ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]
K_GRID = np.round(np.arange(0, 5.001, 0.05), 2)


def chart_lookup(chart: dict):
    def segments(key):
        segs, cur = [], []
        for h, v in chart.get(key, []):
            if h is None:
                segs.append(cur)
                cur = []
            else:
                cur.append((h, v))
        segs.append(cur)
        return [np.array(s) for s in segs if len(s) > 2]

    cache = {}

    def at(key, hour):
        if key not in cache:
            cache[key] = segments(key)
        for a in cache[key]:
            if a[0, 0] <= hour <= a[-1, 0]:
                return float(np.interp(hour, a[:, 0], a[:, 1]))
        return np.nan

    return at


def chart_keys(panels):
    """Observed day -> chart key template: each panel's solid line, and its dashed line for 7 days earlier."""
    out = {}
    for p in panels:
        out[p] = p + "/{}/{}"
        out[(date.fromisoformat(p) - timedelta(days=7)).isoformat()] = p + "/{}/{}_wk"
    return out


def load_tomtom(path):
    d = pd.read_csv(path)
    d = d[~d.error_message.fillna("").str.startswith("carried_forward") & (d.status == "OK")].copy()
    d["t"] = pd.to_datetime(d.observed_at_sgt)
    d = d.sort_values("t").drop_duplicates(["route_id", "t"])
    d["day"] = d.t.dt.strftime("%Y-%m-%d")
    d["h"] = d.t.dt.hour + d.t.dt.minute / 60
    d["live"] = d.duration_in_traffic_sec / 60
    d["free"] = d.duration_sec / 60
    return d


def matched(d, at, keys, route_id, direction, crossing):
    j = d[(d.route_id == route_id) & d.day.isin(keys) & d.free.notna()].copy()
    j["chart"] = [at(keys[day].format(direction, crossing), h) for day, h in zip(j.day, j.h)]
    j = j.dropna(subset=["chart"])
    j["clear"] = j.chart <= FLOOR
    j["delay"] = (j.live - j.free).clip(lower=0)
    j["wkend"] = j.t.dt.dayofweek >= 5
    j["band"] = pd.cut(j.h, BANDS, labels=BAND_NAMES, right=False).astype(str)
    return j


def predict(j, k):
    return j.live + np.maximum(k, 0) * j.delay


def loss(j, pred):
    return np.where(j.clear, np.maximum(pred - FLOOR, 0), np.abs(pred - j.chart))


def fit_k(j):
    """One k minimising the censored loss; 0 (TomTom as is) when there is nothing to fit."""
    if j.empty or not (j.delay > 0).any():
        return 0.0
    return float(min(K_GRID, key=lambda k: loss(j, predict(j, k)).mean()))


def fit_cells(j, by_band, by_weekend, min_rows):
    """k per (band, weekend) cell; a cell with fewer than min_rows readings takes the coarser k."""
    route_k = fit_k(j)
    out = {}
    for b in BAND_NAMES:
        for we in (False, True):
            mask = np.ones(len(j), dtype=bool)
            if by_band:
                mask &= (j.band == b).values
            if by_weekend:
                mask &= (j.wkend == we).values
            cell = j[mask]
            out[(b, we)] = fit_k(cell) if len(cell) >= min_rows else route_k
    return out


def apply_cells(j, cells):
    return predict(j, np.array([cells[(b, we)] for b, we in zip(j.band, j.wkend)]))


def scores(j, pred):
    c, n = j.clear.values, ~j.clear.values
    return {"mae_busy": float(np.mean(np.abs(pred[n] - j.chart.values[n]))) if n.any() else None,
            "over_clear": float(np.mean(np.maximum(pred[c] - FLOOR, 0))) if c.any() else None}


def lodo(j, fit):
    pred = pd.Series(np.nan, index=j.index)
    for day in j.day.unique():
        tr = j.day != day
        pred[~tr] = apply_cells(j[~tr], fit(j[tr]))
    return scores(j, pred.values)


def band_table(cells, by_band):
    bands = [(BANDS[i], BANDS[i + 1], b) for i, b in enumerate(BAND_NAMES)] if by_band else [(0, 24, BAND_NAMES[0])]
    return [{"from": f, "to": t, "weekday": round(cells[(b, False)], 2), "weekend": round(cells[(b, True)], 2)}
            for f, t, b in bands]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tomtom", required=True)
    ap.add_argument("--chart", required=True)
    ap.add_argument("--panels", nargs="+", default=WOODLANDS_PANELS)
    ap.add_argument("--min-rows", type=int, default=30, help="fewest readings for a band/weekend cell of its own")
    args = ap.parse_args()

    d = load_tomtom(args.tomtom)
    at = chart_lookup(json.load(open(args.chart)))
    keys = chart_keys(args.panels)
    solid = {p: p + "/{}/{}" for p in args.panels}  # Tuas: solid lines only (no dashed Tuas line digitised)
    jobs = [("jb_to_woodlands", "MY_TO_SG", "woodlands", keys, True),
            ("mandai_to_shell_jb", "SG_TO_MY", "woodlands", keys, True),
            ("tuas_sg_to_my", "SG_TO_MY", "tuas", solid, False),  # 3 days: one k per route
            ("tuas_my_to_sg", "MY_TO_SG", "tuas", solid, False)]
    out = {}
    for rid, direction, crossing, kk, by_band in jobs:
        j = matched(d, at, kk, rid, direction, crossing)
        if j.day.nunique() < 2:
            continue
        fit = lambda t, by_band=by_band: fit_cells(t, by_band, by_band, args.min_rows)
        out[rid] = {"model": "TomTom + k x delay over free flow", "bands": band_table(fit(j), by_band),
                    "n": len(j), "n_clear": int(j.clear.sum()), "days": j.day.nunique(),
                    "lodo": lodo(j, fit), "raw": scores(j, j.live.values)}

    print(json.dumps(out, indent=1, default=str))


if __name__ == "__main__":
    main()
