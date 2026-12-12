"""
TomTom -> Google travel-time estimator for the Woodlands Causeway (SwiftBorder)
=============================================================================

Purpose
-------
Estimate the Google Maps travel time (minutes) for each Woodlands route from
TomTom readings only, so the site can show a Google-equivalent number without
calling Google every 20 minutes.

Routes (one model per route)
----------------------------
    jb_to_woodlands     JB to SG  (MY_TO_SG)
    mandai_to_shell_jb  SG to JB  (SG_TO_MY)

Algorithm
---------
1. Clean
   - Work on a fixed 20-minute grid in SGT (:00, :20, :40). Drop off-grid rows.
   - TomTom readings whose route length is over 12 km are off-route: set to NaN.
2. Features at time t (all from the past, so it can run live)
   - tt_lag0 .. tt_lag8: TomTom minutes at t, t-20m, ..., t-160m (last 3 hours).
     Missing readings stay NaN; the model handles NaN natively.
   - hod_sin, hod_cos: hour of day (SGT) on a 24 h circle.
   - dow: day of week (0 = Mon ... 6 = Sun), categorical.
3. Model
   - sklearn HistGradientBoostingRegressor, loss="absolute_error",
     max_iter=300, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=20,
     early_stopping=False (sklearn's "auto" turns it on past 10,000 rows, which
     would quietly change the model after about 20 weeks of data).
   - Target: Google minutes (gmaps_min) at the same time t.
4. Inference
   - Needs the last 9 TomTom readings for the route (t back to t-160m).
   - No prediction if the current reading (tt_lag0) is missing.
5. Retraining
   - Retrain weekly on all history. Keep polling Google at some cadence
     (the current 20 min, or less often) so there are fresh labels.

Where it runs (SwiftBorder)
---------------------------
- Training: job.py, optional and run by hand (the weekly cadence above is the aim,
  not yet scheduled). It saves models.joblib (this module's models, for Python)
  and models.json (the same trees as plain JSON, model_json.py) to runs/ and to
  gs://swiftborder-public/models/tomtom-to-google/. See README.md.
- Inference: services/gmapfetcher (Node.js) ships with a trained models.json,
  prefers a newer one from the bucket, and walks the trees (gbm.js) on every run.
  It never trains. BigQuery keeps TomTom's raw readings.

Do NOT
------
- Denoise / smooth TomTom before the model (trailing 1-h mean or EMA made
  error 0.2-0.4 min worse). The 3-hour window already lets the model smooth.
- Smooth the model output (averaging with the previous prediction: +0.1-0.2 min).
- Use centred filters, DWT over the whole series or anything that reads future
  readings: it looks better offline but cannot run live.

Validation (walk-forward: train on everything before each week, test that week;
3 test weeks, 21 Nov to 12 Dec 2026; mean absolute error vs Google, minutes)
    Route         raw TomTom  7-setting formula  this model  within +-5 min
    JB to SG         7.9            4.4             3.6          74%
    SG to JB         8.0            4.8             4.2          68%
The last week (5-12 Dec) was the hardest: 3.9 (JB to SG) and 4.7 (SG to JB).
Run `python tomtom_to_google.py evaluate data.csv` to reproduce.
Largest misses are Google > 60 min peaks, which TomTom does not see.

Known gaps / next steps
-----------------------
- SG and MY public holidays and school holidays are not features yet.
- Trained on ~6 weeks (30 Oct to 12 Dec 2026); expect it to improve as data grows.

Input data schema (BigQuery export used for training)
-----------------------------------------------------
    bin_sgt     str   "2026-12-12T00:40:00" (SGT, 20-min bin)
    route_id    str   jb_to_woodlands | mandai_to_shell_jb (others ignored)
    gmaps_min   float Google travel time, minutes (label; may be null)
    tomtom_min  float TomTom live travel time, minutes
    tomtom_m    float TomTom route length, metres

Usage
-----
    python tomtom_to_google.py train    data.csv  models.joblib
    python tomtom_to_google.py evaluate data.csv
    python tomtom_to_google.py predict  data.csv  models.joblib   # latest bin per route

Requires: python>=3.10, pandas, numpy, scikit-learn>=1.4, joblib
"""
from __future__ import annotations

import sys
import numpy as np
import pandas as pd
import joblib
from sklearn.ensemble import HistGradientBoostingRegressor

ROUTES = {"jb_to_woodlands": "JB to SG", "mandai_to_shell_jb": "SG to JB"}
STEP = "20min"
WINDOW = 9                    # readings: t, t-20m, ..., t-160m (3 hours)
OFF_ROUTE_M = 12_000          # TomTom route longer than this is treated as missing
FEATURES = [f"tt_lag{k}" for k in range(WINDOW)] + ["hod_sin", "hod_cos", "dow"]
MODEL_PARAMS = dict(loss="absolute_error", max_iter=300, learning_rate=0.05,
                    max_leaf_nodes=31, min_samples_leaf=20, early_stopping=False,
                    random_state=0)


# ---------------------------------------------------------------- data prep
def clean(df: pd.DataFrame) -> pd.DataFrame:
    """Keep Woodlands routes, parse SGT time, drop off-grid rows and duplicates,
    null out off-route TomTom readings."""
    d = df[df["route_id"].isin(ROUTES)].copy()
    d["ts"] = pd.to_datetime(d["bin_sgt"])
    d = d[(d["ts"].dt.minute % 20 == 0) & (d["ts"].dt.second == 0)]
    d = d.drop_duplicates(["route_id", "ts"], keep="last")
    if "tomtom_m" in d:
        d.loc[d["tomtom_m"] > OFF_ROUTE_M, "tomtom_min"] = np.nan
    return d.sort_values(["route_id", "ts"])


def build_features(route_df: pd.DataFrame) -> pd.DataFrame:
    """One route's rows -> feature frame on a complete 20-min grid (index = ts).
    Columns: FEATURES, plus 'gmaps_min' if present."""
    idx = pd.date_range(route_df["ts"].min(), route_df["ts"].max(), freq=STEP)
    g = route_df.set_index("ts").reindex(idx)
    tt = g["tomtom_min"].astype(float)
    X = pd.DataFrame({f"tt_lag{k}": tt.shift(k) for k in range(WINDOW)}, index=idx)
    hour = idx.hour + idx.minute / 60
    X["hod_sin"] = np.sin(2 * np.pi * hour / 24)
    X["hod_cos"] = np.cos(2 * np.pi * hour / 24)
    X["dow"] = idx.dayofweek
    if "gmaps_min" in g:
        X["gmaps_min"] = g["gmaps_min"].astype(float)
    return X


def _new_model() -> HistGradientBoostingRegressor:
    return HistGradientBoostingRegressor(
        categorical_features=[FEATURES.index("dow")], **MODEL_PARAMS)


def _trainable(X: pd.DataFrame) -> pd.Series:
    return X["gmaps_min"].notna() & X["tt_lag0"].notna()


# ---------------------------------------------------------------- train / predict
def train(df: pd.DataFrame) -> dict:
    """Fit one model per route on all labelled history."""
    d = clean(df)
    models = {}
    for rid, g in d.groupby("route_id"):
        X = build_features(g)
        m = _trainable(X)
        models[rid] = _new_model().fit(X.loc[m, FEATURES], X.loc[m, "gmaps_min"])
        models[rid].trained_until_ = str(X.index[m].max())
        models[rid].n_train_ = int(m.sum())
    return models


def predict_frame(models: dict, df: pd.DataFrame) -> pd.DataFrame:
    """Predict Google minutes for every 20-min bin in df (needs TomTom history;
    the first 8 bins of a series have partial windows, which is allowed)."""
    d = clean(df)
    out = []
    for rid, g in d.groupby("route_id"):
        X = build_features(g)
        p = pd.Series(np.nan, index=X.index)
        ok = X["tt_lag0"].notna()
        if ok.any():
            p[ok] = models[rid].predict(X.loc[ok, FEATURES])
        out.append(pd.DataFrame({"route_id": rid, "direction": ROUTES[rid],
                                 "ts_sgt": X.index, "tomtom_min": X["tt_lag0"],
                                 "google_est_min": p.round(1),
                                 "gmaps_min": X.get("gmaps_min")}))
    return pd.concat(out, ignore_index=True)


def predict_one(model, tomtom_last_9: list[float | None], ts_sgt: pd.Timestamp) -> float | None:
    """Live call for one route.
    tomtom_last_9: TomTom minutes [t, t-20m, ..., t-160m]; use None for missing or
                   off-route readings. ts_sgt: the bin time t in SGT."""
    if len(tomtom_last_9) != WINDOW:
        raise ValueError(f"need {WINDOW} readings, newest first")
    if tomtom_last_9[0] is None:
        return None
    hour = ts_sgt.hour + ts_sgt.minute / 60
    row = [np.nan if v is None else float(v) for v in tomtom_last_9] + [
        np.sin(2 * np.pi * hour / 24), np.cos(2 * np.pi * hour / 24), ts_sgt.dayofweek]
    return round(float(model.predict(pd.DataFrame([row], columns=FEATURES))[0]), 1)


# ---------------------------------------------------------------- validation
def evaluate(df: pd.DataFrame, n_weeks: int = 3) -> pd.DataFrame:
    """Walk-forward: for each of the last n_weeks, train on all data before it
    and score that week (mean absolute error and bias vs Google, minutes)."""
    d = clean(df)
    end = d["ts"].max()
    cuts = [end - pd.Timedelta(days=7 * k) for k in range(n_weeks, -1, -1)]
    rows = []
    for rid, g in d.groupby("route_id"):
        X = build_features(g)
        ok = _trainable(X)
        for a, b in zip(cuts[:-1], cuts[1:]):
            tr = ok & (X.index <= a)
            te = ok & (X.index > a) & (X.index <= b)
            m = _new_model().fit(X.loc[tr, FEATURES], X.loc[tr, "gmaps_min"])
            err = m.predict(X.loc[te, FEATURES]) - X.loc[te, "gmaps_min"]
            raw = X.loc[te, "tt_lag0"] - X.loc[te, "gmaps_min"]
            rows.append({"direction": ROUTES[rid], "test_from": a.date(), "test_to": b.date(),
                         "n": int(te.sum()), "mae_model": round(err.abs().mean(), 2),
                         "bias_model": round(err.mean(), 2), "mae_raw_tomtom": round(raw.abs().mean(), 2),
                         "within_5min_%": round((err.abs() <= 5).mean() * 100, 1)})
    return pd.DataFrame(rows)


# ---------------------------------------------------------------- CLI
if __name__ == "__main__":
    cmd, path = sys.argv[1], sys.argv[2]
    data = pd.read_csv(path)
    if cmd == "train":
        models = train(data)
        joblib.dump(models, sys.argv[3])
        for rid, m in models.items():
            print(f"{ROUTES[rid]}: trained on {m.n_train_} readings up to {m.trained_until_}")
    elif cmd == "evaluate":
        res = evaluate(data)
        print(res.to_string(index=False))
        print(res.groupby("direction")[["mae_model", "mae_raw_tomtom", "within_5min_%"]].mean().round(2))
    elif cmd == "predict":
        models = joblib.load(sys.argv[3])
        p = predict_frame(models, data)
        print(p.sort_values("ts_sgt").groupby("route_id").tail(1).to_string(index=False))
    else:
        raise SystemExit("usage: train|evaluate|predict <csv> [models.joblib]")
