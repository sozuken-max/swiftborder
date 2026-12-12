"""Training job: evaluate, train, export, the promotion gate, and what gets written where."""
import json
import math
import os

import joblib
import numpy as np
import pandas as pd
import pytest

import job
import make_gbm_fixture
import model_json
import tomtom_to_google as t2g

FAST = dict(max_iter=40)


@pytest.fixture(scope="module")
def data():
    return make_gbm_fixture.synthetic(seed=3, weeks=5)


@pytest.fixture(scope="module")
def result(data):
    saved = dict(t2g.MODEL_PARAMS)
    t2g.MODEL_PARAMS.update(FAST)
    try:
        yield job.run(data, "tt2g-test", "2026-12-14T03:17:00", min_train=500)
    finally:
        t2g.MODEL_PARAMS.clear()
        t2g.MODEL_PARAMS.update(saved)


def test_model_params_are_the_aligned_ones():
    p = t2g.MODEL_PARAMS
    assert (p["loss"], p["max_iter"], p["learning_rate"], p["max_leaf_nodes"], p["min_samples_leaf"]) == (
        "absolute_error", 300, 0.05, 31, 20)
    assert p["early_stopping"] is False  # "auto" would switch on past 10,000 rows


def test_run_promotes_a_model_that_beats_raw_tomtom(result):
    assert result["promote"], result["report"]["not_promoted_because"]
    rep = result["report"]
    assert set(rep["routes"]) == set(t2g.ROUTES)
    for name in t2g.ROUTES.values():
        m = rep["evaluation"]["mean"][name]
        assert m["mae_model"] < m["mae_raw_tomtom"]
    assert len(rep["evaluation"]["folds"]) == 6  # 3 weeks x 2 routes
    json.dumps(rep)  # the report is JSON as it stands


def test_json_trees_reproduce_sklearn_everywhere(result, data):
    doc = result["json"]
    d = t2g.clean(data)
    rng = np.random.default_rng(0)
    for rid, g in d.groupby("route_id"):
        X = t2g.build_features(g)
        X = X[X["tt_lag0"].notna()][t2g.FEATURES].copy()
        lags = [f"tt_lag{k}" for k in range(1, t2g.WINDOW)]
        X.loc[rng.random(len(X)) < 0.2, lags] = np.nan  # more missing lags than the data has
        sk = result["models"][rid].predict(X)
        js = [model_json.predict_row(doc["routes"][rid], [None if math.isnan(v) else v for v in row])
              for row in X.itertuples(index=False)]
        assert np.array_equal(sk, np.array(js)), rid


def test_export_format(result):
    doc = result["json"]
    assert doc["format"] == model_json.FORMAT
    assert doc["features"] == t2g.FEATURES
    assert (doc["window"], doc["step_min"], doc["off_route_m"]) == (9, 20, 12_000)
    assert len(doc["hod"]) == 72 and doc["hod"][0] == [0.0, 1.0]
    for r in doc["routes"].values():
        assert len(r["trees"]) == FAST["max_iter"]
        assert 20 <= len(r["checks"]) <= 40
        assert any(None in c["x"] for c in r["checks"])
    # dow is a categorical split on raw day numbers, mapped back from sklearn's internal codes
    cat = [n for r in doc["routes"].values() for t in r["trees"] for n in t if len(n) == 6]
    assert cat and all(n[0] == t2g.FEATURES.index("dow") and set(n[5]) == set(range(7)) for n in cat)


def test_joblib_round_trip_predicts_the_same(result, tmp_path, data):
    paths = job.write_local(result, str(tmp_path))
    models = joblib.load(tmp_path / "models.joblib")
    a = t2g.predict_frame(result["models"], data)["google_est_min"]
    b = t2g.predict_frame(models, data)["google_est_min"]
    assert a.equals(b)
    assert json.load(open(tmp_path / "models.json"))["id"] == "tt2g-test"
    assert len(paths) == 3


def test_gate_refuses_a_history_too_short_to_check():
    r = job.run(make_gbm_fixture.synthetic(seed=1, weeks=2), "tt2g-short", "2026-12-14T03:17:00", min_train=1)
    assert not r["promote"]
    assert any("walk-forward check failed" in why for why in r["report"]["not_promoted_because"])
    json.dumps(r["report"])


def test_gate_refuses_too_little_data(data):
    saved = dict(t2g.MODEL_PARAMS)
    t2g.MODEL_PARAMS.update(dict(max_iter=10))
    try:
        r = job.run(data, "tt2g-small", "2026-12-14T03:17:00", min_train=10**6)
    finally:
        t2g.MODEL_PARAMS.clear()
        t2g.MODEL_PARAMS.update(saved)
    assert not r["promote"]
    assert any("MIN_TRAIN" in why for why in r["report"]["not_promoted_because"])


class FakeBlob:
    def __init__(self, store, name):
        self.store, self.name = store, name
        self.cache_control = None

    def upload_from_string(self, body, content_type=None):
        assert self.cache_control == "no-cache"
        self.store.append((self.name, len(body), content_type))


class FakeBucket:
    def __init__(self):
        self.written = []

    def blob(self, name):
        return FakeBlob(self.written, name)


@pytest.mark.parametrize("promote", [True, False])
def test_upload_writes_the_run_and_only_a_promoted_model_to_latest(result, monkeypatch, promote):
    bucket = FakeBucket()

    class FakeClient:
        def __init__(self, project=None):
            pass

        def bucket(self, name):
            assert name == "models-bucket"
            return bucket

    from google.cloud import storage
    monkeypatch.setattr(storage, "Client", FakeClient)
    job.upload({**result, "promote": promote}, "models-bucket", "models/tomtom-to-google")
    names = [n for n, _, _ in bucket.written]
    run_files = [f"models/tomtom-to-google/runs/tt2g-test/{f}" for f in ("models.json", "models.joblib", "report.json")]
    if promote:
        assert names == run_files + [f"models/tomtom-to-google/latest.{f}" for f in ("report.json", "joblib", "json")]
    else:
        assert names == run_files


def test_defaults_are_the_public_bucket():
    assert (job.MODEL_BUCKET, job.MODEL_PREFIX) == ("swiftborder-public", "models/tomtom-to-google")


def test_committed_node_fixture_matches_this_code():
    """gmapfetcher's test fixture is this exporter's output: its checks hold under the Python reader."""
    with open(make_gbm_fixture.OUT) as f:
        doc = json.load(f)
    assert doc["features"] == t2g.FEATURES and doc["hod"] == model_json.hod_table()
    for r in doc["routes"].values():
        for c in r["checks"]:
            assert abs(model_json.predict_row(r, c["x"]) - c["y"]) < 1e-9


RUNS = os.path.join(os.path.dirname(__file__), "..", "runs")
BUNDLED = os.path.join(os.path.dirname(__file__), "..", "..", "gmapfetcher", "models", "tomtom-to-google.json")


def test_committed_run_is_what_gmapfetcher_ships():
    """The newest run under runs/ is the model bundled with gmapfetcher, and its joblib is the same trees."""
    latest = sorted(d for d in os.listdir(RUNS) if d.startswith("tt2g-"))[-1]
    run = os.path.join(RUNS, latest)
    with open(os.path.join(run, "models.json"), "rb") as a, open(BUNDLED, "rb") as b:
        assert a.read() == b.read(), "copy runs/<newest>/models.json to gmapfetcher/models/tomtom-to-google.json"
    report = json.load(open(os.path.join(run, "report.json")))
    assert report["id"] == latest and report["promoted"]
    doc = json.load(open(BUNDLED))
    models = joblib.load(os.path.join(run, "models.joblib"))
    for rid, route in doc["routes"].items():
        X = pd.DataFrame([[np.nan if v is None else v for v in c["x"]] for c in route["checks"]], columns=t2g.FEATURES)
        assert np.array_equal(models[rid].predict(X), [c["y"] for c in route["checks"]]), rid


def test_publish_uploads_a_saved_run(monkeypatch):
    sent = {}
    monkeypatch.setattr(job, "upload_files", lambda files, run_id, promote, *a: sent.update(
        files=sorted(files), run_id=run_id, promote=promote) or [])
    latest = sorted(d for d in os.listdir(RUNS) if d.startswith("tt2g-"))[-1]
    job.publish(os.path.join(RUNS, latest))
    assert sent == {"files": ["models.joblib", "models.json", "report.json"], "run_id": latest, "promote": True}
