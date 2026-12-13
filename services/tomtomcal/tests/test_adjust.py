import json
import os

import numpy as np
import pandas as pd
import pytest

import adjust
import job
import make_gbm_fixture

# Same times and answers as gmapfetcher/test/gbm.test.js WINDOW_CASES: Python and Node agree on the window.
WINDOW_CASES = [
    ("2026-12-12T19:40", False), ("2026-12-12T20:00", True), ("2026-12-13T00:40", True),
    ("2026-12-13T01:00", False), ("2026-12-13T23:40", True), ("2026-12-14T00:40", True),
    ("2026-12-14T20:00", False), ("2026-12-11T23:00", False), ("2026-12-12T00:20", False),
]
WINDOW = adjust.WINDOWS[0]


def test_window_is_saturday_and_sunday_evenings_20_to_01():
    assert WINDOW == {"evenings": [5, 6], "from": "20:00", "to": "01:00"}
    ts = pd.to_datetime([t for t, _ in WINDOW_CASES])
    assert adjust.in_window(ts, WINDOW).tolist() == [inside for _, inside in WINDOW_CASES]
    same_day = {"evenings": [0], "from": "07:00", "to": "09:00"}
    assert adjust.in_window(pd.to_datetime(["2026-12-14T08:40", "2026-12-14T09:00"]), same_day).tolist() == [True, False]


def _residuals(jb_err, sg_err):
    ts = pd.date_range("2026-11-09", "2026-12-14", freq="20min", inclusive="left")
    win = adjust.in_window(ts, WINDOW).values
    return pd.concat([pd.DataFrame({"route_id": rid, "ts": ts, "err": np.where(win, e, 0.0)})
                      for rid, e in [("jb_to_woodlands", jb_err), ("mandai_to_shell_jb", sg_err)]])


def test_fit_shrinks_and_skips_small_corrections():
    out = adjust.fit(_residuals(-5.0, -0.5))
    assert [a["route"] for a in out] == ["jb_to_woodlands"]  # SG to JB's 0.5 min is under MIN_ABS_MIN
    a = out[0]
    n = a["n"]
    assert n == 5 * 2 * 15  # 5 weekends, 2 evenings, 15 bins (20:00 .. 00:40)
    assert a["add_min"] == pytest.approx(5.0 * n / (n + adjust.SHRINK), abs=0.01)
    assert a["mean_err_min"] == -5.0 and {k: a[k] for k in WINDOW} == WINDOW


def test_add_minutes_only_in_the_window_and_only_that_route():
    adj = [{"route": "jb_to_woodlands", **WINDOW, "add_min": 4.39}]
    ts = pd.to_datetime([t for t, _ in WINDOW_CASES])
    assert adjust.add_minutes(adj, "jb_to_woodlands", ts).tolist() == [4.39 if i else 0.0 for _, i in WINDOW_CASES]
    assert adjust.add_minutes(adj, "mandai_to_shell_jb", ts).tolist() == [0.0] * len(ts)
    assert adjust.add_minutes(None, "jb_to_woodlands", ts).tolist() == [0.0] * len(ts)


def test_job_writes_the_corrections_into_the_model_and_report():
    df = make_gbm_fixture.synthetic(seed=3, weeks=6)
    res = adjust.walk_forward_residuals(df, n_weeks=2)
    assert set(res.route_id) == {"jb_to_woodlands", "mandai_to_shell_jb"} and res.err.notna().all()
    out = job.run(df, "tt2g-test", "2026-12-14T00:00:00")
    assert out["json"]["adjust"] == out["report"]["adjust"]
    assert isinstance(out["json"]["adjust"], list)


def test_add_adjust_keeps_the_trees_and_renames_the_run(tmp_path, monkeypatch):
    runs = os.path.join(os.path.dirname(__file__), "..", "runs")
    src = os.path.join(runs, "tt2g-20261212T1111")
    fake = [{"route": "jb_to_woodlands", **WINDOW, "add_min": 4.0, "n": 150, "mean_err_min": -4.3, "shrink": 12}]
    monkeypatch.setattr(job, "fit_adjust", lambda df: fake)
    df = pd.DataFrame({"bin_sgt": ["2026-12-14T00:20:00"], "route_id": ["jb_to_woodlands"], "gmaps_min": [30.0],
                       "tomtom_min": [25.0], "tomtom_m": [6600]})
    out = job.add_adjust(src, df, str(tmp_path))
    assert out["id"] == "tt2g-20261212T1111-adj20261214"
    new, old = json.load(open(tmp_path / "models.json")), json.load(open(os.path.join(src, "models.json")))
    assert new["adjust"] == fake and new["id"] == out["id"]
    assert new["routes"] == old["routes"] and new["hod"] == old["hod"]
    rep = json.load(open(tmp_path / "report.json"))
    assert rep["id"] == out["id"] and rep["adjusted_from"] == "tt2g-20261212T1111" and rep["promoted"]
    assert open(tmp_path / "models.joblib", "rb").read() == open(os.path.join(src, "models.joblib"), "rb").read()
