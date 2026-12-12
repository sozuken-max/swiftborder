"""TomTom -> Google models as plain JSON, for gmapfetcher (Node.js) to run without Python.

The trees of each fitted HistGradientBoostingRegressor are written out as they are, so a tree walk in any
language gives sklearn's prediction: baseline + the sum of one leaf value per tree (loss="absolute_error"
has an identity link, and the learning rate is already inside the leaf values).

Format "swiftborder-hgb-v1":

    {
      "format": "swiftborder-hgb-v1",
      "id": "tt2g-20261214T0317",          # the training run
      "features": [...FEATURES],           # column order of a feature row
      "window": 9, "step_min": 20, "off_route_m": 12000,
      "hod": [[sin, cos], ...],            # hod_sin, hod_cos of each grid time of day (72), from 00:00
      "routes": {
        "<route_id>": {
          "baseline": float,
          "trees": [[node, ...], ...],     # node 0 is the root
          "checks": [{"x": [... null for NaN ...], "y": float}, ...],   # sklearn's own predictions
          "trained_until": "...", "n_train": int
        }
      },
      ...run metadata (trained_at_sgt, sklearn, evaluation)
    }

A node is one of:
    [value]                                         leaf
    [feature, threshold, missing_left, left, right] numeric split: x <= threshold goes left; NaN goes left
                                                    if missing_left
    [feature, left_cats, missing_left, left, right, known_cats]
                                                    categorical split on raw values: x in left_cats goes left;
                                                    else x in known_cats goes right; else (NaN, or a value
                                                    never seen in training) missing

This mirrors sklearn 1.9 (its OrdinalEncoder for categorical columns, then _predictor.pyx
_predict_one_from_raw_data), with feature indices and category codes mapped back to raw columns and values. The checks let a reader prove its walk
matches before it trusts the file: gmapfetcher refuses a model whose checks it cannot reproduce.
Floats are written with Python's repr (json.dumps), which round-trips exactly to an IEEE double.

Why "hod" is in the file: sin(2 pi h / 24) is the same number for symmetric hours (16:00 and 20:00), but numpy
returns two doubles 1 ulp apart and a tree can split exactly between them. JavaScript's Math.sin is 1 ulp off
numpy at 16:00 and 19:40, which moved 61 of 6,044 estimates by up to 2 min on the 12 Dec 2026 data. So the reader
looks the training values up rather than computing them.
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd
import sklearn

from tomtom_to_google import FEATURES, OFF_ROUTE_M, STEP, WINDOW, build_features

FORMAT = "swiftborder-hgb-v1"


def _bitset_values(bitset_row: np.ndarray) -> list[int]:
    """Category values set in one sklearn bitset row (8 x uint32 = values 0..255)."""
    out = []
    for word_idx, word in enumerate(bitset_row):
        w = int(word)
        for bit in range(32):
            if w >> bit & 1:
                out.append(word_idx * 32 + bit)
    return out


def tree_to_json(predictor, orig_idx: list[int], cat_values: dict[int, list], known_codes: dict[int, list[int]]
                 ) -> list[list]:
    """One sklearn TreePredictor -> list of nodes (see module docstring), on the raw feature order.

    orig_idx[j]: the raw column of the model's internal column j. cat_values[j]: for an internal categorical
    column, the raw category of each code. known_codes[j]: the codes seen in training."""
    nodes = []
    for n in predictor.nodes:
        if n["is_leaf"]:
            nodes.append([float(n["value"])])
            continue
        j = int(n["feature_idx"])
        ml = int(n["missing_go_to_left"])
        left, right = int(n["left"]), int(n["right"])
        if n["is_categorical"]:
            raw = cat_values[j]
            codes = _bitset_values(predictor.raw_left_cat_bitsets[int(n["bitset_idx"])])
            nodes.append([orig_idx[j], [raw[c] for c in codes], ml, left, right, [raw[c] for c in known_codes[j]]])
        else:
            nodes.append([orig_idx[j], float(n["num_threshold"]), ml, left, right])
    return nodes


def _raw_category(v):
    f = float(v)
    return int(f) if f.is_integer() else f


def model_to_json(model) -> dict:
    """One fitted HistGradientBoostingRegressor -> {"baseline", "trees"}, nodes on the raw feature order.

    sklearn 1.9 puts categorical features through an OrdinalEncoder and moves them to the front, so the trees
    index that internal order and split on category codes. Here both go back to raw columns and raw values,
    so a reader passes the feature row as it is (an unseen raw category is missing, as with the encoder)."""
    if model.n_trees_per_iteration_ != 1:
        raise ValueError("regression models only")
    is_cat = np.zeros(model.n_features_in_, bool) if model.is_categorical_ is None else np.asarray(model.is_categorical_)
    if model._preprocessor is None:  # no categorical feature: internal order is the raw order
        orig_idx = list(range(model.n_features_in_))
        enc_categories = []
    else:
        orig_idx = [int(i) for i in np.flatnonzero(is_cat)] + [int(i) for i in np.flatnonzero(~is_cat)]
        enc_categories = model._preprocessor.named_transformers_["encoder"].categories_
    cat_values = {j: [_raw_category(v) for v in cats] for j, cats in enumerate(enc_categories)}
    known_bitsets, f_idx_map = model._bin_mapper.make_known_categories_bitsets()
    known_codes = {j: _bitset_values(known_bitsets[f_idx_map[j]]) for j in cat_values}
    return {
        "baseline": float(np.asarray(model._baseline_prediction).ravel()[0]),
        "trees": [tree_to_json(it[0], orig_idx, cat_values, known_codes) for it in model._predictors],
    }


def _num(v) -> float | None:
    return None if v is None or (isinstance(v, float) and math.isnan(v)) else float(v)


def check_rows(model, X: pd.DataFrame, n: int = 40, seed: int = 0) -> list[dict]:
    """Up to n feature rows (some with missing lags when there are any) and sklearn's prediction for each."""
    X = X[FEATURES]
    with_nan = X[X.isna().any(axis=1)]
    full = X[~X.isna().any(axis=1)]
    k = min(len(with_nan), n // 4)
    pick = pd.concat([with_nan.sample(k, random_state=seed) if k else with_nan.iloc[:0],
                      full.sample(min(len(full), n - k), random_state=seed)])
    y = model.predict(pick)
    return [{"x": [_num(v) for v in row], "y": float(p)} for row, p in zip(pick.itertuples(index=False), y)]


def hod_table(check_X: dict[str, pd.DataFrame] | None = None) -> list[list[float]]:
    """[hod_sin, hod_cos] for each grid time of day from 00:00, by build_features' own code. If feature frames are
    given, every one of their rows must carry exactly these values."""
    step = int(pd.Timedelta(STEP).total_seconds() // 60)
    day = pd.DataFrame({"ts": pd.date_range("2026-01-05", periods=24 * 60 // step, freq=STEP),
                        "tomtom_min": 1.0})
    X = build_features(day)
    table = X[["hod_sin", "hod_cos"]].to_numpy()
    for rid, F in (check_X or {}).items():
        slot = ((F.index.hour * 60 + F.index.minute) // step).to_numpy()
        if not np.array_equal(F[["hod_sin", "hod_cos"]].to_numpy(), table[slot]):
            raise ValueError(f"{rid}: hour-of-day features differ from the table")
    return [[float(a), float(b)] for a, b in table]


def export(models: dict, check_X: dict[str, pd.DataFrame], **meta) -> dict:
    """All routes' models -> one JSON-ready dict. check_X: route_id -> feature rows to draw checks from."""
    routes = {}
    for rid, m in models.items():
        routes[rid] = {**model_to_json(m),
                       "checks": check_rows(m, check_X[rid]),
                       "trained_until": getattr(m, "trained_until_", None),
                       "n_train": getattr(m, "n_train_", None)}
    return {"format": FORMAT, "features": FEATURES, "window": WINDOW,
            "step_min": int(pd.Timedelta(STEP).total_seconds() // 60), "off_route_m": OFF_ROUTE_M,
            "hod": hod_table(check_X),
            "sklearn": sklearn.__version__, **meta, "routes": routes}


# ---------------------------------------------------------------- reference reader (tests; gbm.js is the live one)
def predict_row(route: dict, x: list[float | None]) -> float:
    """Walk one route's JSON trees for one feature row (None = missing). Same rules as gmapfetcher gbm.js."""
    total = route["baseline"]
    for tree in route["trees"]:
        i = 0
        while len(tree[i]) > 1:
            node = tree[i]
            f, test, ml, left, right = node[:5]
            v = x[f]
            if v is None or (isinstance(v, float) and math.isnan(v)):
                i = left if ml else right
            elif isinstance(test, list):
                if v in test:
                    i = left
                elif v in node[5]:
                    i = right
                else:  # a category never seen in training: missing
                    i = left if ml else right
            else:
                i = left if v <= test else right
        total += tree[i][0]
    return total
