"""?history=daily and traffic_history. BigQuery is never called (fetch_history is replaced)."""

import datetime as dt
import json

import pytest
from werkzeug.test import EnvironBuilder
from werkzeug.wrappers import Request

import main
import traffic_history as th

UTC = dt.timezone.utc
# 2026-12-08 10:00 SGT
NOW = dt.datetime(2026, 12, 8, 2, 0, tzinfo=UTC)


PASSWORD = "correct horse battery staple"


def _get(query, password=PASSWORD):
    headers = {"Authorization": "Bearer " + password} if password is not None else {}
    resp = main.forecast(Request(EnvironBuilder(method="GET", query_string=query, headers=headers).get_environ()))
    body, status, headers = resp
    return json.loads(body), status, headers


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    main._cache.clear()
    th._failures.clear()
    th._password.update(value=None, at=-1e9, error=None)
    monkeypatch.setattr(main, "_now", lambda: NOW)
    monkeypatch.setenv("BACKEND_PASSWORD", PASSWORD)
    yield
    main._cache.clear()
    th._failures.clear()


def _row(provider, route_id, day, slot, dur, real=1, carried=0, off=0, failed=0):
    return {"provider": provider, "route_id": route_id, "day": day, "slot": slot, "dur_min": dur,
            "n_real": real, "n_carried": carried, "n_off_route": off, "n_failed": failed}


def test_default_range_is_last_28_days_ending_today_sgt():
    start, end = th.parse_range(None, "", NOW)
    assert end == dt.date(2026, 12, 8)
    assert start == dt.date(2026, 11, 11)
    assert (end - start).days + 1 == th.DEFAULT_DAYS


def test_today_follows_sgt_not_utc():
    late_utc = dt.datetime(2026, 12, 7, 17, 0, tzinfo=UTC)  # 01:00 SGT on 8 Dec
    assert th.parse_range(None, None, late_utc)[1] == dt.date(2026, 12, 8)


@pytest.mark.parametrize("frm,to,msg", [
    ("2026-12-09", "2026-12-01", "on or before"),
    ("2026-12-01", "2026-12-09", "after today"),
    ("2026-01-01", "2026-12-08", "at most"),
    ("yesterday", None, "YYYY-MM-DD"),
])
def test_bad_ranges(frm, to, msg):
    with pytest.raises(th.BadRange, match=msg):
        th.parse_range(frm, to, NOW)


def test_utc_bounds_cover_whole_sgt_days():
    lo, hi = th.utc_bounds(dt.date(2026, 12, 1), dt.date(2026, 12, 2))
    assert lo == dt.datetime(2026, 11, 30, 16, 0, tzinfo=UTC)
    assert hi == dt.datetime(2026, 12, 2, 16, 0, tzinfo=UTC)


def test_build_places_values_and_sums_health():
    rows = [
        _row("gmaps", "jb_to_woodlands", "2026-12-01", 0, 12.345),
        _row("gmaps", "jb_to_woodlands", "2026-12-01", 143, 20.0, carried=1),
        _row("tomtom", "tuas_sg_to_my", "2026-12-01", 5, None, real=0, off=2),  # only off-route rows
        _row("tomtom", "tuas_sg_to_my", "2026-12-01", 6, float("nan"), real=0, failed=1),
        _row("tomtom", "somewhere_else", "2026-12-01", 0, 9.0),  # unknown route: dropped
        _row("gmaps", "tuas_sg_to_my", "2026-12-01", 0, 9.0),  # Google never calls Tuas: dropped
    ]
    out = th.build(rows, dt.date(2026, 12, 1), dt.date(2026, 12, 1), NOW)
    by_key = {s["key"]: s for s in out["series"]}
    assert set(by_key) == {
        "gmaps:mandai_to_shell_jb", "tomtom:mandai_to_shell_jb", "gmaps:jb_to_woodlands",
        "tomtom:jb_to_woodlands", "tomtom:tuas_sg_to_my", "tomtom:tuas_my_to_sg",
    }
    jb = by_key["gmaps:jb_to_woodlands"]
    assert jb["crossing"] == "woodlands" and jb["direction"] == "MY_TO_SG"
    grid = jb["days"]["2026-12-01"]
    assert len(grid) == 144 and grid[0] == 12.35 and grid[143] == 20.0 and grid[1] is None
    assert jb["health"]["2026-12-01"] == [2, 1, 0, 0]
    tuas = by_key["tomtom:tuas_sg_to_my"]
    assert tuas["days"] == {}  # no real value, so no grid
    assert tuas["health"]["2026-12-01"] == [0, 0, 2, 1]
    assert by_key["tomtom:tuas_my_to_sg"] == {**by_key["tomtom:tuas_my_to_sg"], "days": {}, "health": {}}
    json.dumps(out, allow_nan=False)


def test_endpoint_returns_payload_and_caches(monkeypatch):
    calls = []

    def fake(start, end):
        calls.append((start, end))
        return [_row("gmaps", "mandai_to_shell_jb", "2026-12-07", 48, 25.0)]

    monkeypatch.setattr(main, "fetch_history", fake)
    body, status, headers = _get("history=daily&from=2026-12-01&to=2026-12-07")
    assert status == 200
    assert body["from"] == "2026-12-01" and body["to"] == "2026-12-07" and body["bin_min"] == 10
    assert calls == [(dt.date(2026, 12, 1), dt.date(2026, 12, 7))]
    assert headers["Access-Control-Allow-Origin"] == main.ALLOWED_ORIGIN
    _get("history=daily&from=2026-12-01&to=2026-12-07")
    assert len(calls) == 1


def test_endpoint_errors(monkeypatch):
    def boom(start, end):
        raise RuntimeError("secret detail")

    monkeypatch.setattr(main, "fetch_history", boom)
    body, status, _ = _get("history=weekly")
    assert status == 400 and body["error"] == "history must be daily"
    body, status, _ = _get("history=daily&from=2026-12-09")
    assert status == 400
    body, status, _ = _get("history=daily")
    assert status == 502 and "secret" not in body["error"]


def test_endpoint_needs_the_password(monkeypatch):
    calls = []
    monkeypatch.setattr(main, "fetch_history", lambda s, e: calls.append(1) or [])
    body, status, headers = _get("history=daily", password=None)
    assert status == 401 and body["error"] == "Password required."
    body, status, _ = _get("history=daily", password="nope")
    assert status == 401 and body["error"] == "Wrong password."
    body, status, _ = _get("history=daily&from=garbage", password="nope")
    assert status == 401  # refused before the range is even parsed
    assert calls == []
    _, status, headers = _get("history=daily")
    assert status == 200 and headers["Cache-Control"] == "private, no-store"


def test_password_is_never_read_from_the_query_string(monkeypatch):
    monkeypatch.setattr(main, "fetch_history", lambda s, e: [])
    _, status, _ = _get("history=daily&password=" + PASSWORD.replace(" ", "+"), password=None)
    assert status == 401


def test_no_password_configured_is_closed(monkeypatch):
    monkeypatch.delenv("BACKEND_PASSWORD")
    monkeypatch.setattr(main, "fetch_history", lambda s, e: [])

    def no_secret(name):
        raise RuntimeError("Secret Manager returned 404")

    monkeypatch.setattr(main.commute_advisor, "_read_secret", no_secret)
    body, status, _ = _get("history=daily", password="")
    assert status == 503
    body, status, _ = _get("history=daily", password="anything")
    assert status == 503


def test_wrong_guesses_are_throttled(monkeypatch):
    monkeypatch.setattr(main, "fetch_history", lambda s, e: [])
    for _ in range(th.MAX_FAILURES):
        assert _get("history=daily", password="guess")[1] == 401
    body, status, _ = _get("history=daily")
    assert status == 429  # even the right password waits out the window


def test_secret_is_cached_and_rotation_is_picked_up(monkeypatch):
    monkeypatch.delenv("BACKEND_PASSWORD")
    reads = []
    current = {"v": "first"}

    def read(name):
        reads.append(name)
        return current["v"] + "\n"

    clock = {"t": 1000.0}
    th.authorize("first", read, clock=lambda: clock["t"])
    th.authorize("first", read, clock=lambda: clock["t"])
    assert reads == ["backend-password"]
    current["v"] = "second"
    clock["t"] += th.PASSWORD_TTL_S + 1
    th.authorize("second", read, clock=lambda: clock["t"])
    with pytest.raises(th.Denied):
        th.authorize("first", read, clock=lambda: clock["t"])


def test_bearer_parsing():
    assert th.bearer("Bearer abc def") == "abc def"
    assert th.bearer("bearer  x ") == "x"
    assert th.bearer("Basic abc") == ""
    assert th.bearer(None) == ""
