import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NETWORK, buildNetwork, feederNetwork, joinShares, spineLines, tileOf, tilesFor } from '../feeders.js';
import { APPROACH_TILES } from '../flowtiles.js';

// Points in metres east (x) and north (y) of 1.40 N, 103.77 E, as [lat, lng] (the module's own projection).
const R = 6371000;
const KX = (Math.PI / 180) * Math.cos((1.4 * Math.PI) / 180) * R;
const KY = (Math.PI / 180) * R;
const at = (x, y) => [1.4 + y / KY, 103.77 + x / KX];
const road = (pts, road_type, extra = {}) => ({ props: { road_type, traffic_level: 40, ...extra }, c: pts.map(([x, y]) => at(x, y)) });
const len = (c) => {
  let s = 0;
  for (let i = 1; i < c.length; i++) s += Math.hypot((c[i][0] - c[i - 1][0]) * KY, (c[i][1] - c[i - 1][1]) * KX);
  return s;
};

// The spine: northbound along x = 0 from y 0 to 4000.
const spine = [[at(0, 0), at(0, 2000), at(0, 4000)]];
const F = {
  main1: road([[5, 0], [5, 2000]], 'Motorway'),
  main2: road([[5, 2000], [5, 4000]], 'Motorway'),
  southbound: road([[-25, 4000], [-25, 0]], 'Motorway'),
  ramp: road([[200, 1500], [8, 1900]], 'Connecting road'),
  feeder: road([[1700, 1500], [200, 1500]], 'Major road'),
  upstream: road([[4000, 1500], [1700, 1500]], 'Major road'),
  crossIn: road([[-1000, 3000], [0, 3000]], 'Major road'),
  crossOut: road([[0, 3000], [1000, 3000]], 'Major road'),
  sideN: road([[1000, 500], [1000, 1500]], 'Secondary road', { traffic_road_coverage: 'one_side' }),
  sideS: road([[1000, 1500], [1000, 500]], 'Secondary road', { traffic_road_coverage: 'one_side' }),
  street: road([[1200, 1000], [1200, 1500]], 'Local road'),
  exit: road([[5, 2500], [300, 2800]], 'Connecting road'),
};
const names = Object.keys(F);
const features = Object.values(F);
const net = feederNetwork(features, spine);
const by = Object.fromEntries(net.map((n) => [names[n.fi], n]));

test('the spine itself: tile lines along it, the same way, are main', () => {
  assert.equal(by.main1.main, true);
  assert.equal(by.main2.main, true);
  assert.equal(by.main1.d, 0);
});

test('the opposite carriageway, a road crossing over, an exit and local streets are left out', () => {
  for (const n of ['southbound', 'crossIn', 'crossOut', 'exit', 'street']) assert.equal(by[n], undefined, n);
});

test('a slip road joins the spine; roads feeding it count their distance by road', () => {
  assert.equal(by.ramp.d, 0);
  assert.equal(by.ramp.main, false);
  assert.ok(Math.abs(by.feeder.d - len(F.ramp.c)) < 2, `feeder ${by.feeder.d}`);
  // The feeder (1,500 m) ends 444 m from the spine: whole.
  assert.equal(by.feeder.c.length, 2);
});

test('a road crossing the 2 km mark is cut there, its end kept', () => {
  const kept = len(by.upstream.c);
  assert.ok(Math.abs(by.upstream.d + kept - NETWORK.reachM) < 2, `upstream ${by.upstream.d} + ${kept}`);
  assert.deepEqual(by.upstream.c.at(-1), F.upstream.c.at(-1));
});

test('a two-way side road: only the direction toward the spine, marked one_side, trimmed', () => {
  assert.equal(by.sideS, undefined);
  assert.equal(by.sideN.one, true);
  // Joins the feeder 800 m before its end, which is 444 m from the spine.
  assert.ok(Math.abs(by.sideN.d - (800 + len(F.ramp.c))) < 3, `side ${by.sideN.d}`);
  assert.ok(Math.abs(len(by.sideN.c) - (NETWORK.reachM - by.sideN.d)) < 2);
});

test('a shorter reach keeps less', () => {
  const short = feederNetwork(features, spine, { reachM: 500 });
  const got = new Set(short.map((n) => names[n.fi]));
  assert.ok(got.has('ramp') && got.has('feeder') && !got.has('upstream') && !got.has('sideN'));
});

test('road types above maxRoadType are left out; a wider limit takes local streets', () => {
  const wide = feederNetwork(features, spine, { maxRoadType: 6 });
  assert.ok(wide.some((n) => names[n.fi] === 'street'));
});

test('shares join by the same points, else by a line 5 m away the same way', () => {
  const rel = [
    { props: { traffic_level: 0.42 }, c: F.feeder.c },
    { props: { traffic_level: 0.9 }, c: F.ramp.c.map(([a, b]) => [a + 2 / KY, b]) },
    { props: { traffic_level: 0.1 }, c: [...F.main1.c].reverse() },
  ];
  const shares = joinShares(net, features, rel);
  assert.equal(shares.get(names.indexOf('feeder')), 0.42);
  assert.equal(shares.get(names.indexOf('ramp')), 0.9);
  assert.equal(shares.has(names.indexOf('main1')), false);
});

test('buildNetwork writes compact rows', () => {
  const shares = new Map([[names.indexOf('feeder'), 0.42]]);
  const f = buildNetwork(net, shares, { tilesOk: 8, tilesAsked: 8, relativeOk: 8 });
  assert.deepEqual(f.row_format, ['points', 'kmh', 'share', 'closed', 'road_type', 'one_side', 'main']);
  assert.equal(f.reach_m, 2000);
  const row = f.rows[net.findIndex((n) => names[n.fi] === 'feeder')];
  assert.deepEqual(row.slice(1), [40, 0.42, 0, 2, 0, 0]);
  assert.ok(row[0].every(([a, b]) => Math.round(a * 1e5) === a * 1e5 || Math.abs(Math.round(a * 1e5) - a * 1e5) < 1e-6));
});

test('the real spine: the BKE chains, and zoom 13 tiles inside the zoom 11 pair', () => {
  const shapes = JSON.parse(readFileSync(new URL('../approach-roads.json', import.meta.url), 'utf8'));
  const sp = spineLines(shapes);
  assert.equal(sp.length, 3);
  // Ends at the checkpoint (approach-roads.json `checkpoint`), within 150 m.
  const end = sp.map((c) => c.at(-1)).find((p) => Math.hypot((p[0] - shapes.checkpoint[0]) * KY, (p[1] - shapes.checkpoint[1]) * KX) < 150);
  assert.ok(end);
  const tiles = tilesFor(sp, NETWORK.reachM + NETWORK.marginM, NETWORK.zoom);
  assert.equal(tiles.length, 8);
  const z11 = new Set(APPROACH_TILES.xy.map(([x, y]) => `${x},${y}`));
  for (const [x, y] of tiles) assert.ok(z11.has(`${x >> 2},${y >> 2}`), `${x},${y}`);
  assert.deepEqual(tileOf(shapes.checkpoint, 11), [1614, 1015]);
});
