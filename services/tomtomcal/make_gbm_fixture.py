"""Write the test fixture that ties gmapfetcher's Node.js inference to this folder's Python model.

    python make_gbm_fixture.py   # -> ../gmapfetcher/test/fixtures/tt2g-model.json

A small model (fewer, smaller trees than MODEL_PARAMS, so the file stays small) fitted on synthetic data (no
project data is committed), exported with model_json.export, plus live cases: TomTom rows as gmapfetcher reads
them from BigQuery and what tomtom_to_google.predict_one returns for them, in whole seconds. gmapfetcher's
tests (test/gbm.test.js) walk the trees and rebuild the features from the rows, and must get the same numbers.
Re-run after a change to the features, the JSON format, or the binning rules.
"""
from __future__ import annotations

import json
import os

import numpy as np
import pandas as pd

import model_json
import tomtom_to_google as t2g

OUT = os.path.join(os.path.dirname(__file__), "..", "gmapfetcher", "test", "fixtures", "tt2g-model.json")
SMALL = dict(max_iter=60, max_leaf_nodes=8, learning_rate=0.2, min_samples_leaf=10)


def synthetic(seed: int = 0, weeks: int = 3) -> pd.DataFrame:
    """`weeks` of 20-min bins per route from 16 Nov 2026: TomTom with a daily peak; Google about 1.3x it, higher while TomTom
    is rising, and slower at weekends."""
    rng = np.random.default_rng(seed)
    ts = pd.date_range("2026-11-16", periods=weeks * 7 * 72, freq="20min")
    rows = []
    for rid, base in [("jb_to_woodlands", 14.0), ("mandai_to_shell_jb", 17.0)]:
        hour = np.asarray(ts.hour + ts.minute / 60)
        peak = np.exp(-((hour - 8) ** 2) / 4) + 1.4 * np.exp(-((hour - 19) ** 2) / 6)
        tt = base + 12 * peak + rng.normal(0, 1.5, len(ts))
        weekend = np.asarray(ts.dayofweek >= 5)
        rising = tt - np.roll(tt, 3)                          # Google runs ahead of TomTom in a building jam
        gm = 1.3 * tt + 0.8 * rising + 8 * weekend + rng.normal(0, 1, len(ts))
        tt[rng.random(len(ts)) < 0.03] = np.nan              # failed TomTom calls
        tm = np.where(rng.random(len(ts)) < 0.01, 15_000, 7_200)  # off-route replies
        gm[rng.random(len(ts)) < 0.05] = np.nan              # failed Google calls
        rows.append(pd.DataFrame({"bin_sgt": ts.strftime("%Y-%m-%dT%H:%M:%S"), "route_id": rid,
                                  "gmaps_min": gm.round(1), "tomtom_min": tt.round(1), "tomtom_m": tm}))
    return pd.concat(rows, ignore_index=True)


def live_case(models, name, route_id, rows, t, off_route_m=t2g.OFF_ROUTE_M):
    """rows: [(SGT minute, TomTom sec, distance m)] as gmapfetcher's snapshot query returns them."""
    expected = None
    if route_id in models:
        bin_of = lambda s: pd.Timestamp(s).floor("10min")
        b = bin_of(t)  # any 10-minute bin (gmapfetcher 1.19.0): lags are 20, 40 ... minutes back from it
        by_bin: dict[pd.Timestamp, list[float]] = {}
        for rt, sec, dist in rows:
            if dist is not None and dist > off_route_m:
                continue
            by_bin.setdefault(bin_of(rt), []).append(sec / 60)
        lags = [float(np.mean(by_bin[k])) if (k := b - pd.Timedelta(minutes=20 * i)) in by_bin else None
                for i in range(t2g.WINDOW)]
        minutes = t2g.predict_one(models[route_id], lags, b)
        expected = None if minutes is None else round(minutes * 60)
    return {"name": name, "route_id": route_id, "t": t,
            "rows": [{"route_id": route_id, "t": rt, "sec": sec, "distance_m": dist} for rt, sec, dist in rows],
            "expected_sec": expected}


def main() -> None:
    saved = dict(t2g.MODEL_PARAMS)
    t2g.MODEL_PARAMS.update(SMALL)
    try:
        df = synthetic()
        models = t2g.train(df)
    finally:
        t2g.MODEL_PARAMS.clear()
        t2g.MODEL_PARAMS.update(saved)

    d = t2g.clean(df)
    check_X = {rid: t2g.build_features(g).dropna(subset=["tt_lag0"]) for rid, g in d.groupby("route_id")}
    doc = model_json.export(models, check_X, id="fixture-synthetic", trained_at_sgt="2026-12-07T03:17:00",
                            evaluation={"mean": {"JB to SG": {"mae_model": 0.0}}})

    full = [(f"2026-12-09T{h:02d}:{m:02d}", 1500 + 60 * k, 7200)
            for k, (h, m) in enumerate((16 + (20 * i) // 60, (20 * i) % 60) for i in range(9))]  # 16:00 .. 18:40
    t_last = full[-1][0]
    doc["live_cases"] = [
        live_case(models, "full 3-hour window, Wednesday evening", "mandai_to_shell_jb", full, t_last),
        live_case(models, "same, other route", "jb_to_woodlands", full, t_last),
        live_case(models, "two gaps in the window", "mandai_to_shell_jb", [r for i, r in enumerate(full) if i not in (2, 5)], t_last),
        live_case(models, "only the newest reading", "mandai_to_shell_jb", full[-1:], t_last),
        live_case(models, "an off-route reading counts as missing", "jb_to_woodlands",
                  [(rt, s, 15_000 if i == 7 else dist) for i, (rt, s, dist) in enumerate(full)], t_last),
        live_case(models, "a second reading in the 18:40 bin is averaged", "mandai_to_shell_jb",
                  full + [("2026-12-09T18:45", 2400, 7200)], t_last),
        live_case(models, "Saturday morning", "jb_to_woodlands",
                  [(rt.replace("2026-12-09T16", "2026-12-12T07").replace("2026-12-09T17", "2026-12-12T08")
                    .replace("2026-12-09T18", "2026-12-12T09"), s, dist) for rt, s, dist in full],
                  "2026-12-12T09:40"),
        live_case(models, "Sunday just after midnight, history across the date", "mandai_to_shell_jb",
                  [("2026-12-12T22:40", 1300, 7200), ("2026-12-12T23:20", 1250, 7200), ("2026-12-12T23:40", 1200, 7200),
                   ("2026-12-13T00:00", 1180, 7200), ("2026-12-13T00:20", 1170, 7200)], "2026-12-13T00:20"),
        live_case(models, "a :30 reading reads only its own history (18:10, 17:50), not 18:20 or 18:00",
                  "mandai_to_shell_jb",
                  full + [("2026-12-09T17:50", 1900, 7200), ("2026-12-09T18:10", 1950, 7200),
                          ("2026-12-09T18:31", 2000, 7200)], "2026-12-09T18:31"),
        live_case(models, "a route with no model: no estimate", "tuas_sg_to_my", full, t_last),
        live_case(models, "no reading at t: no estimate", "mandai_to_shell_jb", full[:-1], t_last),
    ]
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
        f.write("\n")
    print(f"wrote {os.path.normpath(OUT)} ({os.path.getsize(OUT):,} bytes)")


if __name__ == "__main__":
    main()
