"""Fit the TomTom -> checkpoint.sg calibration in services/gmapfetcher/calibration.js.

Inputs (neither is committed: the TomTom export is a data extract, the chart is checkpoint.sg's):
  --tomtom  CSV export of causeway.travel_times_tomtom (route_id, observed_at_sgt, status, error_message,
            duration_in_traffic_sec)
  --chart   JSON digitised from checkpoint.sg's 7-day chart: {"<panel day>/<SG_TO_MY|MY_TO_SG>/<woodlands|tuas|
            woodlands_wk>": [[hour, minutes] | [null, null], ...]}, null pairs separating gaps; "woodlands_wk" is
            the dashed "1 week ago" line of the panel 7 days later.

Prints the per-band (a, b) table for calibration.js (minutes = a + b * TomTom minutes) and leave-one-day-out
mean absolute error against checkpoint.sg, per reading. checkpoint.sg draws anything under 20 min as 20, so
points at or under 21.5 min are left out. The target is checkpoint.sg's estimate, not a measured crossing.

  python -m eval.studies.tomtom_calibration --tomtom tt.csv --chart chart_all.json
"""
from __future__ import annotations

import argparse
import json
from datetime import date, timedelta

import numpy as np
import pandas as pd
from sklearn.linear_model import LinearRegression, Ridge

FLOOR = 21.5
BANDS = [0, 6, 10, 16, 20, 24]
BAND_NAMES = ["night", "am", "mid", "pm", "late"]
WOODLANDS_PANELS = ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]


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
    return d


def matched(d, at, keys, route_id, direction, crossing):
    j = d[(d.route_id == route_id) & d.day.isin(keys)].copy()
    j["chart"] = [at(keys[day].format(direction, crossing), h) for day, h in zip(j.day, j.h)]
    return j[j.chart > FLOOR].dropna(subset=["chart"])


def band_features(j):
    X = pd.DataFrame(index=j.index)
    X["live"] = j.live
    X["wkend"] = (j.t.dt.dayofweek >= 5).astype(int)
    band = pd.cut(j.h, BANDS, labels=BAND_NAMES, right=False).astype(str)
    for b in BAND_NAMES[1:]:
        X[f"b_{b}"] = (band == b).astype(int)
        X[f"b_{b}_we"] = X[f"b_{b}"] * X.wkend
        X[f"o_{b}"] = j.live * X[f"b_{b}"]
    return X


def band_table(model, cols):
    c = dict(zip(cols, model.coef_))
    rows = []
    for i, b in enumerate(BAND_NAMES):
        a = model.intercept_ + (c.get(f"b_{b}", 0) if b != "night" else 0)
        slope = c["live"] + (c.get(f"o_{b}", 0) if b != "night" else 0)
        we = c["wkend"] + (c.get(f"b_{b}_we", 0) if b != "night" else 0)
        rows.append({"from": BANDS[i], "to": BANDS[i + 1], "weekday": [round(a, 3), round(slope, 4)],
                     "weekend": [round(a + we, 3), round(slope, 4)]})
    return rows


def lodo(j, fit, predict):
    err = []
    for day in j.day.unique():
        tr = j.day != day
        m = fit(j[tr])
        err += list(abs(np.maximum(predict(m, j[~tr]), j.live[~tr]) - j.chart[~tr]))
    return float(np.mean(err))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--tomtom", required=True)
    ap.add_argument("--chart", required=True)
    ap.add_argument("--panels", nargs="+", default=WOODLANDS_PANELS)
    args = ap.parse_args()

    d = load_tomtom(args.tomtom)
    at = chart_lookup(json.load(open(args.chart)))
    keys = chart_keys(args.panels)
    out = {}

    j = matched(d, at, keys, "jb_to_woodlands", "MY_TO_SG", "woodlands")
    fit_r = lambda t: Ridge(alpha=1.0).fit(band_features(t), t.chart)
    model = fit_r(j)
    out["jb_to_woodlands"] = {"model": "ridge: live, weekend, band, band x weekend, band x live",
                              "bands": band_table(model, band_features(j).columns),
                              "n": len(j), "days": j.day.nunique(),
                              "lodo_mae": lodo(j, fit_r, lambda m, t: m.predict(band_features(t))),
                              "raw_mae": float(np.mean(abs(j.live - j.chart)))}

    s = matched(d, at, keys, "mandai_to_shell_jb", "SG_TO_MY", "woodlands")
    fit_k = lambda t: (t.live * t.chart).sum() / (t.live ** 2).sum()
    out["mandai_to_shell_jb"] = {"model": "factor", "factor": round(float(fit_k(s)), 4), "n": len(s),
                                 "days": s.day.nunique(), "lodo_mae": lodo(s, fit_k, lambda k, t: k * t.live),
                                 "raw_mae": float(np.mean(abs(s.live - s.chart)))}

    solid = {p: p + "/{}/{}" for p in args.panels}  # Tuas: solid lines only (no dashed Tuas line digitised)
    for rid, direction in [("tuas_sg_to_my", "SG_TO_MY"), ("tuas_my_to_sg", "MY_TO_SG")]:
        t = matched(d, at, solid, rid, direction, "tuas")
        if t.day.nunique() < 2:
            continue
        fit_l = lambda x: LinearRegression().fit(x[["live"]], x.chart)
        m = fit_l(t)
        out[rid] = {"model": "line", "a": round(float(m.intercept_), 3), "b": round(float(m.coef_[0]), 4),
                    "n": len(t), "days": sorted(t.day.unique()),
                    "lodo_mae": lodo(t, fit_l, lambda mm, x: mm.predict(x[["live"]])),
                    "raw_mae": float(np.mean(abs(t.live - t.chart)))}

    print(json.dumps(out, indent=1, default=str))


if __name__ == "__main__":
    main()
