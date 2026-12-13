"""Fixed corrections added after the trees, for a few hours of the week the trees get wrong every week.

Why: walk-forward residuals (each week predicted by a model trained only on the weeks before it) show JB to SG
running 4-10 min under Google on Saturday and Sunday evenings, every Saturday from 9 Nov to 13 Dec 2026, while
weekday evenings and SG to JB stay within about 1-2 min either way. TomTom misses those evenings by 9-17 min and
the trees, with five weekends to learn from, recover only about half. Model changes (a weekend-evening feature,
recency weights, squared-error loss) moved that bias by under 1.5 min; this correction moved it from -5.8 to
-1.8 min on the last three test weeks, using only earlier weeks' residuals for each week, and leaves every other
bin unchanged (docs/findings.md, finding 15).

An entry in the model JSON's "adjust" list:

    {"route": "jb_to_woodlands", "evenings": [5, 6], "from": "20:00", "to": "01:00",
     "add_min": 4.7, "n": 150, "mean_err_min": -5.2, "shrink": 12}

evenings: day of the evening, 0 = Monday (5 = Saturday). from/to: SGT wall clock; a "to" at or before "from"
runs past midnight into the next day (Saturday 20:00 to Sunday 01:00). add_min is added to the trees' minutes
for every bin in the window. It is the walk-forward mean error with the sign flipped, shrunk toward 0 by
n / (n + shrink); a route gets an entry only when |add_min| >= MIN_ABS_MIN.
"""
from __future__ import annotations

import pandas as pd

import tomtom_to_google as t2g

# The window: Saturday and Sunday evenings, 20:00 to 01:00. Chosen from the 9 Nov - 14 Dec residuals by hour.
WINDOWS = [{"evenings": [5, 6], "from": "20:00", "to": "01:00"}]
WEEKS = 5          # walk-forward weeks of residuals behind each correction
SHRINK = 12        # bins; with ~5 weekends x 2 evenings x 15 bins the shrink is about 10%
MIN_ABS_MIN = 1.0  # smaller corrections are noise: SG to JB's weekend evenings average +0.4 min


def _minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def in_window(ts: pd.DatetimeIndex | pd.Series, w: dict) -> pd.Series:
    """True for SGT bin times inside window w (see module docstring)."""
    ts = pd.DatetimeIndex(ts)
    lo, hi = _minutes(w["from"]), _minutes(w["to"])
    mod = ts.hour * 60 + ts.minute
    if hi > lo:
        evening, hit = ts.dayofweek, (mod >= lo) & (mod < hi)
    else:  # past midnight: before `to` belongs to the previous day's evening
        late = mod >= lo
        evening = ts.dayofweek.where(late, (ts.dayofweek - 1) % 7)
        hit = late | (mod < hi)
    return pd.Series(hit & pd.Index(evening).isin(w["evenings"]), index=ts)


def walk_forward_residuals(df: pd.DataFrame, n_weeks: int = WEEKS) -> pd.DataFrame:
    """Per labelled bin of the last n_weeks: route_id, ts, err (prediction - Google, minutes), each week
    predicted by a model trained only on what came before it (as tomtom_to_google.evaluate, but per bin)."""
    d = t2g.clean(df)
    end = d["ts"].max()
    cuts = [end - pd.Timedelta(days=7 * k) for k in range(n_weeks, -1, -1)]
    out = []
    for rid, g in d.groupby("route_id"):
        X = t2g.build_features(g)
        ok = t2g._trainable(X)
        for a, b in zip(cuts[:-1], cuts[1:]):
            tr = ok & (X.index <= a)
            te = ok & (X.index > a) & (X.index <= b)
            if not tr.any() or not te.any():
                continue
            m = t2g._new_model().fit(X.loc[tr, t2g.FEATURES], X.loc[tr, "gmaps_min"])
            out.append(pd.DataFrame({"route_id": rid, "ts": X.index[te],
                                     "err": m.predict(X.loc[te, t2g.FEATURES]) - X.loc[te, "gmaps_min"].values}))
    return pd.concat(out, ignore_index=True) if out else pd.DataFrame(columns=["route_id", "ts", "err"])


def fit(residuals: pd.DataFrame, windows: list[dict] = WINDOWS, shrink: int = SHRINK,
        min_abs: float = MIN_ABS_MIN) -> list[dict]:
    """Corrections from walk-forward residuals: one entry per route and window that clears min_abs."""
    entries = []
    for rid, r in residuals.groupby("route_id"):
        for w in windows:
            e = r.loc[in_window(r["ts"], w).values, "err"]
            if not len(e):
                continue
            add = -e.sum() / (len(e) + shrink)
            if abs(add) >= min_abs:
                entries.append({"route": rid, **w, "add_min": round(float(add), 2), "n": int(len(e)),
                                "mean_err_min": round(float(e.mean()), 2), "shrink": shrink})
    return entries


def add_minutes(adjust: list[dict] | None, route_id: str, ts) -> pd.Series:
    """Minutes to add to route_id's predictions at the SGT bin times ts (0 outside every window)."""
    ts = pd.DatetimeIndex(ts)
    total = pd.Series(0.0, index=ts)
    for a in adjust or []:
        if a["route"] == route_id:
            total[in_window(ts, a).values] += a["add_min"]
    return total
