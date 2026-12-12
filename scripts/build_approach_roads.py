"""Build approach-roads.json: the roads LinkPulse shows on the way to Woodlands Checkpoint, as LTA links pointing
toward the checkpoint. Run once, offline, from a saved LTA DataMall v4/TrafficSpeedBands crawl; the fetcher only
reads the result. Road identity comes from LTA because TomTom's flow tiles carry no road names.

usage: python3 scripts/build_approach_roads.py CRAWL.json[.gz] > services/gmapfetcher/approach-roads.json

Kept out of services/gmapfetcher/: a .py file there makes Cloud Build's buildpacks build the fetcher as Python.
CRAWL is a list of pages, each {"raw": {"value": [link, ...]}} or a plain list of links.
"""
import gzip, json, math, sys

ROADS = ['BUKIT TIMAH EXPRESSWAY', 'KRANJI EXPRESSWAY', 'SELETAR EXPRESSWAY', 'WOODLANDS ROAD',
         'WOODLANDS CENTRE ROAD', 'TURF CLUB AVENUE', 'MANDAI ROAD']
# Woodlands Checkpoint's car arrival, the point every approach drives toward.
CK = (1.4440, 103.7680)
# How much of each road: at peak the queues toward Woodlands reach a few km up the roads feeding the BKE, so the
# KJE, SLE and Mandai Road keep the links within 4 km of their BKE junctions, and the BKE and Woodlands Road start just south of
# the KJE junction. The rest are kept whole.
NEAR_KM = {'KRANJI EXPRESSWAY': ((1.3907, 103.7659), 4.0), 'SELETAR EXPRESSWAY': ((1.4250, 103.7761), 4.0),
           'MANDAI ROAD': ((1.4056, 103.7728), 4.0)}
FROM_LAT = {'BUKIT TIMAH EXPRESSWAY': 1.37, 'WOODLANDS ROAD': 1.37}


def dist(lat, lng, to=CK):
    return 6371000 * math.hypot(math.radians(lat - to[0]), math.radians(lng - to[1]) * math.cos(math.radians(to[0])))


src = sys.argv[1]
data = json.load(gzip.open(src, 'rt') if src.endswith('.gz') else open(src))
links = [v for p in data for v in p['raw']['value']] if data and 'raw' in data[0] else data
out = {r: [] for r in ROADS}
for v in links:
    if v['RoadName'] not in out:
        continue
    a, b, c, d = (float(v[k]) for k in ('StartLat', 'StartLon', 'EndLat', 'EndLon'))
    name = v['RoadName']
    if name in NEAR_KM and dist((a + c) / 2, (b + d) / 2, NEAR_KM[name][0]) > NEAR_KM[name][1] * 1000:
        continue
    if name in FROM_LAT and min(a, c) < FROM_LAT[name]:
        continue
    if dist(c, d) < dist(a, b):  # end nearer the checkpoint: the approach direction
        out[v['RoadName']].append([round(a, 6), round(b, 6), round(c, 6), round(d, 6)])
for r in out:
    out[r].sort()
json.dump({
    'about': 'LTA DataMall TrafficSpeedBands links on each road that point toward Woodlands Checkpoint; built by '
             'scripts/build_approach_roads.py. Contains information from LTA DataMall (see its terms of use).',
    'checkpoint': list(CK),
    'roads': out,
}, sys.stdout, separators=(',', ':'))
print(file=sys.stderr, *[f'{r}: {len(v)}' for r, v in out.items()], sep='\n')
