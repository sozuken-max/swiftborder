"""Build approach-roads.json: the roads LinkPulse shows on the way to Woodlands Checkpoint, as LTA links pointing
toward the checkpoint. Run once, offline, from a saved LTA DataMall v4/TrafficSpeedBands crawl; the fetcher only
reads the result. Road identity comes from LTA because TomTom's flow tiles carry no road names.

usage: python3 build_approach_roads.py CRAWL.json[.gz] > ../approach-roads.json
CRAWL is a list of pages, each {"raw": {"value": [link, ...]}} or a plain list of links.
"""
import gzip, json, math, sys

ROADS = ['BUKIT TIMAH EXPRESSWAY', 'KRANJI EXPRESSWAY', 'SELETAR EXPRESSWAY', 'WOODLANDS ROAD',
         'WOODLANDS CENTRE ROAD', 'TURF CLUB AVENUE']
# Woodlands Checkpoint's car arrival, the point every approach drives toward.
CK = (1.4440, 103.7680)


def dist(lat, lng):
    return 6371000 * math.hypot(math.radians(lat - CK[0]), math.radians(lng - CK[1]) * math.cos(math.radians(CK[0])))


src = sys.argv[1]
data = json.load(gzip.open(src, 'rt') if src.endswith('.gz') else open(src))
links = [v for p in data for v in p['raw']['value']] if data and 'raw' in data[0] else data
out = {r: [] for r in ROADS}
for v in links:
    if v['RoadName'] not in out:
        continue
    a, b, c, d = (float(v[k]) for k in ('StartLat', 'StartLon', 'EndLat', 'EndLon'))
    if dist(c, d) < dist(a, b):  # end nearer the checkpoint: the approach direction
        out[v['RoadName']].append([round(a, 6), round(b, 6), round(c, 6), round(d, 6)])
for r in out:
    out[r].sort()
json.dump({
    'about': 'LTA DataMall TrafficSpeedBands links on each road that point toward Woodlands Checkpoint; built by '
             'tools/build_approach_roads.py. Contains information from LTA DataMall (see its terms of use).',
    'checkpoint': list(CK),
    'roads': out,
}, sys.stdout, separators=(',', ':'))
print(file=sys.stderr, *[f'{r}: {len(v)}' for r, v in out.items()], sep='\n')
