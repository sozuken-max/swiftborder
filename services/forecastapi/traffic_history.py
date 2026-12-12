"""Travel-time history by SGT day and time of day, for the unlisted backend data page.

``GET ?history=daily&from=YYYY-MM-DD&to=YYYY-MM-DD`` reads ``causeway.travel_times`` (Google, Woodlands
only) and ``causeway.travel_times_tomtom`` (TomTom, Woodlands and Tuas) and returns, for every route and
provider, one array of 144 ten-minute means per SGT day, plus each day's row counts by kind.

Providers: ``gmaps`` (Google), ``tomtom`` (TomTom's own time, ``duration_in_traffic_sec``) and, for Woodlands,
``tomtom_cal``: the TomTom -> Google model's estimate that gmapfetcher 1.13.0+ stores beside each real reading
(``calibrated_sec``), so the page can lay raw TomTom, calibrated TomTom and Google over each other. For
``tomtom_cal`` "real" counts readings with an estimate; readings before 1.13.0 have none. If the table does not
have the column yet, the series is empty and ``calibrated_available`` is false.

Only real readings go into the means: ``status = 'OK'`` and not a carried-forward copy
(``services/gmapfetcher`` README). Carried, ``OFF_ROUTE`` and failed rows are counted, not averaged, so the
page can show when a gap is a failed call rather than quiet traffic.

This is a data view, not a forecast and not an evaluation: nothing here is a measured error. Neither TomTom
series is a forecast input: the forecasts in main.py never read ``travel_times_tomtom``; this page is its only
reader in forecast-api.

Access needs a password, sent as ``Authorization: Bearer <password>`` (never in the query string, which
Cloud Run logs). The password is ``BACKEND_PASSWORD`` if set (local runs), else the latest version of
Secret Manager secret ``backend-password``, re-read every few minutes so a rotation needs no deploy. With
neither, the endpoint is closed (503). Wrong guesses are throttled per instance.
"""

import collections
import datetime as dt
import hashlib
import hmac
import os
import threading
import time

SGT = dt.timezone(dt.timedelta(hours=8))
BIN_MIN = 10
SLOTS = 24 * 60 // BIN_MIN
MAX_DAYS = 120
DEFAULT_DAYS = 28

# services/gmapfetcher/routes.js. The tables have no crossing column, and route_name changed in 1.5.1,
# so the page groups by route_id. Providers per route follow routes.js.
ROUTES = (
    ("mandai_to_shell_jb", "woodlands", "SG_TO_MY", ("gmaps", "tomtom", "tomtom_cal")),
    ("jb_to_woodlands", "woodlands", "MY_TO_SG", ("gmaps", "tomtom", "tomtom_cal")),
    ("tuas_sg_to_my", "tuas", "SG_TO_MY", ("tomtom",)),
    ("tuas_my_to_sg", "tuas", "MY_TO_SG", ("tomtom",)),
)
PROVIDER_LABELS = {"gmaps": "Google Maps", "tomtom": "TomTom", "tomtom_cal": "TomTom calibrated"}
CAL_ROUTES = tuple(r for r, _, _, providers in ROUTES if "tomtom_cal" in providers)

SQL = """
WITH obs AS (
  SELECT 'gmaps' AS provider, route_id, observed_at, status, duration_in_traffic_sec, error_message
  FROM `{project}.causeway.travel_times`
  WHERE observed_at >= @start AND observed_at < @end
  UNION ALL
  SELECT 'tomtom' AS provider, route_id, observed_at, status, duration_in_traffic_sec, error_message
  FROM `{project}.causeway.travel_times_tomtom`
  WHERE observed_at >= @start AND observed_at < @end{calibrated}
),
tagged AS (
  SELECT
    provider,
    route_id,
    FORMAT_DATE('%Y-%m-%d', DATE(observed_at, 'Asia/Singapore')) AS day,
    DIV(EXTRACT(HOUR FROM DATETIME(observed_at, 'Asia/Singapore')) * 60
        + EXTRACT(MINUTE FROM DATETIME(observed_at, 'Asia/Singapore')), {bin_min}) AS slot,
    status,
    duration_in_traffic_sec,
    STARTS_WITH(IFNULL(error_message, ''), 'carried_forward') AS carried
  FROM obs
)
SELECT
  provider,
  route_id,
  day,
  slot,
  AVG(IF(status = 'OK' AND NOT carried, duration_in_traffic_sec, NULL)) / 60.0 AS dur_min,
  COUNTIF(status = 'OK' AND NOT carried AND duration_in_traffic_sec IS NOT NULL) AS n_real,
  COUNTIF(status = 'OK' AND carried) AS n_carried,
  COUNTIF(status = 'OFF_ROUTE') AS n_off_route,
  COUNTIF(status NOT IN ('OK', 'OFF_ROUTE', 'NO_ESTIMATE')) AS n_failed
FROM tagged
GROUP BY provider, route_id, day, slot
"""


PASSWORD_SECRET = os.environ.get("BACKEND_PASSWORD_SECRET", "backend-password")
PASSWORD_TTL_S = 300  # re-read the secret this often, so a new version applies without a deploy
PASSWORD_RETRY_S = 60  # after a failed read, wait this long before asking Secret Manager again
MAX_FAILURES = 10  # wrong passwords per instance per FAILURE_WINDOW_S before every attempt is refused
FAILURE_WINDOW_S = 300

_password = {"value": None, "at": -1e9, "error": None}
_failures = collections.deque()
_lock = threading.Lock()


class BadRange(ValueError):
    """The caller's from/to cannot be served; the message is safe to return."""


class Denied(Exception):
    """Access refused. ``status`` and the message are safe to return."""

    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


def expected_password(read_secret, clock=time.monotonic):
    """``BACKEND_PASSWORD``, else the cached Secret Manager value. None when neither is available."""
    env = os.environ.get("BACKEND_PASSWORD", "").strip()
    if env:
        return env
    with _lock:
        age = clock() - _password["at"]
        if _password["value"] and age < PASSWORD_TTL_S:
            return _password["value"]
        if _password["error"] and age < PASSWORD_RETRY_S:
            return _password["value"]  # the last good value, or None: no Secret Manager call per request
        try:
            value = (read_secret(PASSWORD_SECRET) or "").strip()
            _password.update(value=value or None, at=clock(), error=None if value else "empty secret")
        except Exception as exc:  # keep a cached password through a Secret Manager blip
            _password.update(at=clock(), error=str(exc))
        return _password["value"]


def bearer(header):
    """The token of an ``Authorization: Bearer <token>`` header, or ''."""
    scheme, _, token = (header or "").strip().partition(" ")
    return token.strip() if scheme.lower() == "bearer" else ""


def authorize(given, read_secret, clock=time.monotonic):
    """Raise ``Denied`` unless ``given`` equals the backend password. Constant-time compare."""
    now = clock()
    with _lock:
        while _failures and now - _failures[0] > FAILURE_WINDOW_S:
            _failures.popleft()
        if len(_failures) >= MAX_FAILURES:
            raise Denied("Too many wrong passwords. Try again in a few minutes.", 429)
    expected = expected_password(read_secret, clock)
    if not expected:
        raise Denied("The backend password is not set up on the server.", 503)
    digest = lambda text: hashlib.sha256(text.encode("utf-8")).digest()  # noqa: E731  equal-length inputs
    if given and hmac.compare_digest(digest(given), digest(expected)):
        return
    with _lock:
        _failures.append(now)
    raise Denied("Password required." if not given else "Wrong password.", 401)


def _parse_day(raw, name):
    try:
        return dt.date.fromisoformat(str(raw).strip())
    except ValueError:
        raise BadRange("%s must be a date, YYYY-MM-DD" % name) from None


def parse_range(raw_from, raw_to, now):
    """Inclusive SGT dates. Defaults to the last ``DEFAULT_DAYS`` days ending today (SGT)."""
    today = now.astimezone(SGT).date()
    empty = lambda v: v is None or str(v).strip() == ""  # noqa: E731
    end = today if empty(raw_to) else _parse_day(raw_to, "to")
    start = end - dt.timedelta(days=DEFAULT_DAYS - 1) if empty(raw_from) else _parse_day(raw_from, "from")
    if start > end:
        raise BadRange("from must be on or before to")
    if end > today:
        raise BadRange("to cannot be after today (SGT)")
    if (end - start).days + 1 > MAX_DAYS:
        raise BadRange("the range can be at most %d days" % MAX_DAYS)
    return start, end


def utc_bounds(start, end):
    """[00:00 SGT of ``start``, 00:00 SGT of the day after ``end``) as UTC datetimes."""
    lo = dt.datetime.combine(start, dt.time(), SGT).astimezone(dt.timezone.utc)
    hi = dt.datetime.combine(end + dt.timedelta(days=1), dt.time(), SGT).astimezone(dt.timezone.utc)
    return lo, hi


# The calibrated series: the same rows, with the model's estimate in place of TomTom's time. Real readings
# without an estimate (before gmapfetcher 1.13.0, Tuas) are not averaged and not counted as real.
CALIBRATED_SQL = """
  UNION ALL
  SELECT 'tomtom_cal' AS provider, route_id, observed_at,
    IF(status = 'OK' AND calibrated_sec IS NULL, 'NO_ESTIMATE', status) AS status,
    calibrated_sec AS duration_in_traffic_sec, error_message
  FROM `{project}.causeway.travel_times_tomtom`
  WHERE observed_at >= @start AND observed_at < @end AND route_id IN ({routes})"""


def sql(project, calibrated=True):
    cal = CALIBRATED_SQL.format(project=project, routes=", ".join("'%s'" % r for r in CAL_ROUTES)) if calibrated else ""
    return SQL.format(project=project, bin_min=BIN_MIN, calibrated=cal)


def fetch(bigquery, project, location, start, end):
    """Rows of ``SQL`` as dicts, and whether the calibrated series could be read. ``bigquery`` is the
    ``google.cloud.bigquery`` module. If the table lacks ``calibrated_sec`` (schema step not done), the query
    runs again without that series, so the page keeps working."""
    lo, hi = utc_bounds(start, end)
    client = bigquery.Client(project=project)
    cfg = bigquery.QueryJobConfig(
        query_parameters=[
            bigquery.ScalarQueryParameter("start", "TIMESTAMP", lo),
            bigquery.ScalarQueryParameter("end", "TIMESTAMP", hi),
        ]
    )
    run = lambda text: [dict(row.items()) for row in client.query(text, job_config=cfg, location=location).result()]  # noqa: E731
    try:
        return run(sql(project, calibrated=True)), True
    except Exception as exc:  # noqa: BLE001  only the missing column falls back; anything else is raised
        if "calibrated_sec" not in str(exc):
            raise
        return run(sql(project, calibrated=False)), False


def _num(value):
    """A finite float, or None for NULL / NaN."""
    if value is None:
        return None
    value = float(value)
    return None if value != value or value in (float("inf"), float("-inf")) else value


def build(rows, start, end, generated_at, calibrated_available=True):
    """The response body: every known route x provider, present even with no rows."""
    series = {}
    for route_id, crossing, direction, providers in ROUTES:
        for provider in providers:
            series[(provider, route_id)] = {
                "key": "%s:%s" % (provider, route_id),
                "provider": provider,
                "provider_name": PROVIDER_LABELS[provider],
                "route_id": route_id,
                "crossing": crossing,
                "direction": direction,
                "days": {},
                "health": {},
            }

    for row in rows:
        target = series.get((row.get("provider"), row.get("route_id")))
        slot = row.get("slot")
        day = row.get("day")
        if target is None or day is None or slot is None or not 0 <= int(slot) < SLOTS:
            continue  # a route this page does not know, or an impossible slot
        day = str(day)
        counts = target["health"].setdefault(day, [0, 0, 0, 0])
        for i, name in enumerate(("n_real", "n_carried", "n_off_route", "n_failed")):
            counts[i] += int(row.get(name) or 0)
        value = _num(row.get("dur_min"))
        if value is not None:
            grid = target["days"].setdefault(day, [None] * SLOTS)
            grid[int(slot)] = round(value, 2)

    return {
        "kind": "traffic history",
        "from": start.isoformat(),
        "to": end.isoformat(),
        "timezone": "Asia/Singapore",
        "bin_min": BIN_MIN,
        "slots_per_day": SLOTS,
        "health_columns": ["real", "carried_forward", "off_route", "failed"],
        "generated_at": generated_at.astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "calibrated_available": bool(calibrated_available),
        "note": "Mean of real readings (status OK, carried-forward copies excluded) per 10-minute SGT slot. "
        "Google rows cover Woodlands only; Tuas is TomTom only. tomtom_cal is the TomTom -> Google model's estimate "
        "stored with each reading (gmapfetcher 1.13.0+), Woodlands only. A data view, not a forecast or an error metric.",
        "series": list(series.values()),
    }
