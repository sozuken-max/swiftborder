"""Offline checks for the LTA speed band vs TomTom comparison. No network: a straight synthetic route."""

from datetime import datetime

from studies import lta_speedbands_compare as m

# A 2 km route due north from 1.420, 103.770; Woodlands Checkpoint from share 0.75 to 0.85.
SHAPE = [[1.420 + i * 0.0009, 103.770] for i in range(21)]  # ~100 m steps
SEGS = [[0, 0.40, 66.0], [0.40, 0.75, 5.0], [0.75, 0.85, 12.0], [0.85, 1, 40.0]]
ROUTE_MAP = {"routes": {"mandai_to_shell_jb": {
    "direction": "SG_TO_MY", "shape": SHAPE,
    "zones": [{"name": "Woodlands Checkpoint", "from": 0.75, "to": 0.85}],
    "readings": [{"t": "2026-12-10T10:00", "sec": 1200, "free_sec": 300, "segs": SEGS}],
}}}


def link(i, a, b, band, dlng=0.0, name="BUKIT TIMAH EXPRESSWAY"):
    return {"LinkID": str(i), "RoadName": name, "RoadCategory": "1", "SpeedBand": band,
            "StartLat": a, "StartLon": 103.770 + dlng, "EndLat": b, "EndLon": 103.770 + dlng}


def run(links):
    rep = m.compare(ROUTE_MAP, links, datetime(2026, 12, 10, 10, 0, tzinfo=m.SGT), 30, 100)
    return rep["routes"]["mandai_to_shell_jb"]


def test_band_edges_follow_the_datamall_guide():
    assert [m.band_of(v) for v in (0, 9.9, 10, 29.9, 30, 69.9, 70, 120)] == [1, 1, 2, 3, 4, 7, 8, 8]


def test_other_carriageway_and_far_links_are_not_on_the_route():
    links = [
        link(1, 1.4216, 1.4234, 1),                 # on route, same way
        link(2, 1.4234, 1.4216, 8, dlng=0.0002),    # 22 m east, the other way: rejected
        link(3, 1.4216, 1.4234, 1, dlng=0.001),     # 110 m east: rejected
    ]
    r = run(links)
    assert [x["link"] for x in r["links"]] == ["1"]


def test_matching_bands_and_equal_queues():
    # LTA links every 200 m along the route, banded from TomTom's own speeds: they must agree.
    links = []
    for k in range(10):
        a, b = 1.420 + k * 0.0018, 1.420 + (k + 1) * 0.0018
        s0, s1 = k / 10, (k + 1) / 10
        links.append(link(k, a, b, m.band_of(m.tomtom_speed(SEGS, s0, s1))))
    r = run(links)
    assert r["compared"] == r["same_band"] == 10
    q = r["queues"]["under_30"]
    assert abs(q["tomtom_m"] - q["lta_m"]) <= 1  # both: 0.40 -> 0.75 of ~2 km
    assert 650 < q["tomtom_m"] < 750


def test_queue_past_route_start_is_chained_from_the_origin():
    tail = [link(100 + k, 1.420 - (k + 1) * 0.0027, 1.420 - k * 0.0027, 1) for k in range(3)]  # 3 x ~300 m
    fast = [link(200, 1.420 - 0.0108, 1.420 - 0.0081, 8)]  # beyond the tail: not slow, stops the walk
    r = run(tail + fast)
    q = r["queues"]["under_20"]
    assert 850 < q["lta_past_route_start_m"] < 950
    assert q["lta_past_route_start_roads"] == ["BUKIT TIMAH EXPRESSWAY"]
