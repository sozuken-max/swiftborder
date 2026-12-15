import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { APPROACH_TILES, CHECKPOINT_MATCH, ROAD_TYPES, approachSpeeds, buildApproaches, checkRelative, decodeTile, flowTileUrl, networkLevels, previousApproaches, relativeLevel, roadTypeCode, routeLevels, routeSections } from '../flowtiles.js';

// A minimal vector tile encoder, enough to build test tiles by hand.
const varint = (n) => { const o = []; while (n >= 128) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const zz = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
const key = (f, w) => varint(f * 8 + w);
const lenField = (f, bytes) => [...key(f, 2), ...varint(bytes.length), ...bytes];
const str = (s) => [...new TextEncoder().encode(s)];
const packedField = (f, nums) => lenField(f, nums.flatMap(varint));
const f64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v, true); return [...b]; };

// Each line: { pts: [[px, py], ...], tags: [keyIdx, valIdx, ...] }.
function tile(lines, { keys, values, extent = 4096, name = 'Traffic flow' }) {
  const feats = lines.map(({ pts, tags }) => {
    const geom = [1 + (1 << 3), zz(pts[0][0]), zz(pts[0][1]), 2 + ((pts.length - 1) << 3)];
    for (let i = 1; i < pts.length; i++) geom.push(zz(pts[i][0] - pts[i - 1][0]), zz(pts[i][1] - pts[i - 1][1]));
    return lenField(2, [...packedField(2, tags), ...key(3, 0), ...varint(2), ...packedField(4, geom)]);
  });
  const vals = values.map((v) => lenField(4, typeof v === 'string' ? lenField(1, str(v)) : typeof v === 'boolean' ? [...key(7, 0), v ? 1 : 0] : [...key(3, 1), ...f64(v)]));
  const layer = [...key(15, 0), 2, ...lenField(1, str(name)), ...feats.flat(), ...keys.flatMap((k) => lenField(3, str(k))), ...vals.flat(), ...key(5, 0), ...varint(extent)];
  return new Uint8Array(lenField(3, layer));
}

test('flowTileUrl encodes the key and the tile', () => {
  assert.equal(flowTileUrl('absolute', 11, 1614, 1015, 'a b'), 'https://api.tomtom.com/traffic/map/4/tile/flow/absolute/11/1614/1015.pbf?key=a%20b');
  assert.deepEqual(APPROACH_TILES, { style: 'absolute', styles: ['absolute', 'relative'], zoom: 11, xy: [[1614, 1015], [1614, 1016]], levelStep: { absolute: 1 } });
  // km/h to the nearest 1 (TomTom's default is steps of 5); relative as sent.
  assert.equal(flowTileUrl('absolute', 11, 1614, 1015, 'k', APPROACH_TILES.levelStep.absolute), 'https://api.tomtom.com/traffic/map/4/tile/flow/absolute/11/1614/1015.pbf?key=k&trafficLevelStep=1');
  assert.equal(flowTileUrl('relative', 11, 1614, 1015, 'k', APPROACH_TILES.levelStep.relative), 'https://api.tomtom.com/traffic/map/4/tile/flow/relative/11/1614/1015.pbf?key=k');
  assert.equal(flowTileUrl('relative', 11, 1614, 1016, 'k'), 'https://api.tomtom.com/traffic/map/4/tile/flow/relative/11/1614/1016.pbf?key=k');
});

test('decodeTile reads props and places pixels on the map', () => {
  const buf = tile([{ pts: [[0, 0], [4096, 4096]], tags: [0, 0, 1, 1] }], { keys: ['road_type', 'traffic_level'], values: ['Motorway', 42.5] });
  // z1 tile (1, 0) is the north-east quarter: its corners are (85.05, 0) and (0, 180).
  const [f] = decodeTile(buf, 1, 1, 0);
  assert.equal(f.layer, 'Traffic flow');
  assert.deepEqual(f.props, { road_type: 'Motorway', traffic_level: 42.5 });
  assert.equal(f.c.length, 2);
  assert.ok(Math.abs(f.c[0][0] - 85.0511) < 1e-3 && Math.abs(f.c[0][1]) < 1e-9);
  assert.ok(Math.abs(f.c[1][0]) < 1e-9 && Math.abs(f.c[1][1] - 180) < 1e-9);
});

test('decodeTile drops the margin a tile repeats from its neighbours', () => {
  // A line from outside the tile (x -200) across it and out again (x 4300): only the inside piece is kept.
  const buf = tile([{ pts: [[-200, 100], [100, 100], [4000, 100], [4300, 100]], tags: [0, 0] }], { keys: ['traffic_level'], values: [30] });
  const [f, extra] = decodeTile(buf, 12, 3228, 2031);
  assert.equal(extra, undefined);
  assert.equal(f.c.length, 2);
});

test('decodeTile reads a closure flag', () => {
  const buf = tile([{ pts: [[0, 0], [10, 10]], tags: [0, 0, 1, 1] }], { keys: ['traffic_level', 'road_closure'], values: [0, true] });
  assert.equal(decodeTile(buf, 12, 3228, 2031)[0].props.road_closure, true);
});

// A small network: one chain of three northbound sections along longitude 103.77.
const shapes = {
  version: 't', roads: ['TEST ROAD'], chains: [[0, 3]],
  sections: [[0, [[1.400, 103.77], [1.401, 103.77]]], [0, [[1.401, 103.77], [1.402, 103.77]]], [0, [[1.402, 103.77], [1.403, 103.77]]]],
};
const tline = (lng, lat1, lat2, kmh) => ({ props: { traffic_level: kmh }, c: [[lat1, lng], [lat2, lng]] });

test('approachSpeeds gives each section the speed of the tile line along it, never the other carriageway', () => {
  const out = approachSpeeds([
    tline(103.77005, 1.3995, 1.4035, 25), // ~6 m off, northbound
    tline(103.77002, 1.4035, 1.3995, 80), // closer but southbound (the other carriageway): never used
  ], shapes);
  assert.deepEqual(out, [[0, 25, 0, null], [1, 25, 0, null], [2, 25, 0, null]]);
  // The matched line's road type rides along as its ROAD_TYPES index (1.21.0).
  const typed = approachSpeeds([{ ...tline(103.77005, 1.3995, 1.4035, 25), props: { traffic_level: 25, road_type: 'Motorway' } }], shapes);
  assert.deepEqual(typed.map((s) => s[3]), [0, 0, 0]);
});

test('ROAD_TYPES: indexes stay put; an unknown type is null', () => {
  assert.deepEqual(ROAD_TYPES.slice(0, 6), ['Motorway', 'International road', 'Major road', 'Secondary road', 'Connecting road', 'Major local road']);
  assert.equal(roadTypeCode('International road'), 1);
  assert.equal(roadTypeCode('Hovercraft lane'), null);
});

test('approachSpeeds stays on one tile line rather than hop to an unconnected one for a section', () => {
  // A parallel slip road at 12 m comes slightly closer than the mainline at 14 m for the middle section only.
  const slip = { props: { traffic_level: 5 }, c: [[1.4012, 103.77011], [1.4018, 103.77011]] };
  const out = approachSpeeds([tline(103.770126, 1.3995, 1.4035, 60), slip], shapes);
  assert.deepEqual(out.map((s) => s[1]), [60, 60, 60]);
});

test('approachSpeeds leaves out sections with no tile line near them', () => {
  const out = approachSpeeds([tline(103.77005, 1.3995, 1.4012, 40)], shapes);
  assert.deepEqual(out.map((s) => s[0]), [0, 1]);
});

test('buildApproaches sends speeds, and relative shares when there are any, tied to the shapes version', () => {
  const p = buildApproaches({ speeds: [[0, 40, 0]], shapesVersion: 'abc', updatedAtSgt: '2026-12-12T10:00', tilesOk: 2, tilesAsked: 2 });
  assert.deepEqual(p, { updated_at_sgt: '2026-12-12T10:00', unit: 'km/h', direction: 'SG_TO_MY', tiles: { style: 'absolute', zoom: 11, ok: 2, asked: 2, relative_ok: 0 }, shapes: 'abc', road_types: ROAD_TYPES, speeds: [[0, 40, 0]] });
  const r = buildApproaches({ speeds: [[0, 40, 0]], relative: [[0, 0.6, 0]], shapesVersion: 'abc', updatedAtSgt: 'x', tilesOk: 2, tilesAsked: 2, relativeOk: 2 });
  assert.equal(r.tiles.relative_ok, 2);
  assert.deepEqual(r.relative, [[0, 0.6, 0]]);
  assert.match(r.relative_unit, /share of free-flow/);
});

test('relativeLevel and checkRelative: shares within 0-1, anything else refused', () => {
  assert.equal(relativeLevel(0.666), 0.666);
  assert.equal(relativeLevel(0.023000000044703484), 0.023); // TomTom's float32 of 0.023
  assert.equal(relativeLevel(1.2), 1);
  assert.equal(relativeLevel(-0.1), 0);
  assert.equal(checkRelative([tline(103.77, 1.4, 1.41, 0.3), tline(103.77, 1.4, 1.41, 1)]), null);
  assert.match(checkRelative([tline(103.77, 1.4, 1.41, 45)]), /not a share/);
  assert.match(checkRelative([]), /no traffic_level/);
  // The relative style through approachSpeeds: shares, not rounded to whole numbers.
  assert.deepEqual(approachSpeeds([tline(103.77005, 1.3995, 1.4035, 0.4)], shapes, { level: relativeLevel }).map((s) => s[1]), [0.4, 0.4, 0.4]);
});

// A route going north along longitude 103.77 for about 1.11 km (1.400 to 1.410), in travel order.
const routeLine = [[1.4, 103.77], [1.405, 103.77], [1.41, 103.77]];

test('routeSections: pieces of at most stepM along the line, with their shares', () => {
  const net = routeSections(routeLine, 50);
  assert.equal(net.sections.length, 23); // 1,112 m / 50
  assert.deepEqual(net.chains, [[0, 23]]);
  assert.equal(net.shares[0][0], 0);
  assert.ok(Math.abs(net.shares[0][1] - 1 / 23) < 1e-12);
  assert.equal(net.shares.at(-1)[1], 1);
  // The point in the middle of the line is kept inside the piece that crosses it.
  assert.ok(net.sections.some(([, c]) => c.some(([lat]) => lat === 1.405)));
  assert.deepEqual(routeSections([[1.4, 103.77]]).sections, []);
});

test('routeLevels: the relative tile along the route in runs; other carriageway and gaps left out', () => {
  const out = routeLevels([
    tline(103.77005, 1.3995, 1.4052, 0.9), // northbound, the first half
    tline(103.77005, 1.4052, 1.4071, 0.35), // northbound, the next 200 m
    tline(103.77002, 1.4101, 1.3995, 0.1), // the other carriageway, all along: never used
  ], routeLine);
  assert.equal(out.length, 2);
  const [a, b] = out;
  assert.equal(a[0], 0);
  assert.equal(a[2], 0.9);
  assert.equal(b[2], 0.35);
  assert.equal(a[1], b[0]);
  assert.ok(Math.abs(a[1] - 0.5) < 0.05, `first run ends near half way: ${a[1]}`);
  // The tile line ends at share 0.71; a piece whose middle is within maxM (35 m, 0.03) of it still matches.
  assert.ok(b[1] > 0.69 && b[1] < 0.75, `the slow run ends where its tile line does: ${b[1]}`);
  // A closure is 0, whatever its level.
  const closed = routeLevels([{ props: { traffic_level: 0.5, road_closure: true }, c: [[1.3995, 103.77005], [1.4105, 103.77005]] }], routeLine);
  assert.deepEqual(closed, [[0, 1, 0, 0, null]]);
});

test('routeLevels: km/h from the absolute tiles on the same pieces, and the road type, split the runs', () => {
  const rel = [{ props: { traffic_level: 0.5, road_type: 'International road' }, c: [[1.3995, 103.77005], [1.4105, 103.77005]] }];
  const abs = [
    { props: { traffic_level: 40, road_type: 'International road' }, c: [[1.3995, 103.77005], [1.4052, 103.77005]] },
    { props: { traffic_level: 15, road_type: 'International road' }, c: [[1.4052, 103.77005], [1.4105, 103.77005]] },
  ];
  const out = routeLevels(rel, routeLine, { abs });
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((r) => r.slice(2)), [[0.5, 40, 1], [0.5, 15, 1]]);
  assert.equal(out[0][1], out[1][0]);
  // Without absolute tiles: km/h null, one run.
  assert.deepEqual(routeLevels(rel, routeLine).map((r) => r.slice(2)), [[0.5, null, 1]]);
});

test('approach-roads.json: chains of sections inside the two tiles, the same file LinkPulse draws', async () => {
  const text = await readFile(new URL('../approach-roads.json', import.meta.url), 'utf8');
  assert.equal(text, await readFile(new URL('../../../hosting/linkpulse/data/approach-roads.json', import.meta.url), 'utf8'));
  const s = JSON.parse(text);
  assert.ok(s.version && s.roads.length >= 6 && s.sections.length > 100);
  let n = 0;
  for (const [first, count] of s.chains) { assert.equal(first, n); n += count; }
  assert.equal(n, s.sections.length);
  for (const [r, c] of s.sections) {
    assert.ok(r >= 0 && r < s.roads.length && c.length >= 2);
    for (const [lat, lng] of c) assert.ok(lng > 103.7109 && lng < 103.8867 && lat > 1.2304 && lat < 1.5818);
  }
});

test('routeLevels: inside a checkpoint, a second pass reaches the carriageway further off, never a side hall', () => {
  // The route's car lane runs north; TomTom's checkpoint carriageway is 45 m east (beyond maxM 35), a side hall
  // 40 m west at free flow. The checkpoint is the middle third.
  const road = (lng, lat1, lat2, level, roadType) => ({ props: { traffic_level: level, road_type: roadType }, c: [[lat1, lng], [lat2, lng]] });
  const feats = [
    road(103.77005, 1.3995, 1.4105, 0.1, 'International road'),     // on the route outside the checkpoint
    road(103.770405, 1.4035, 1.4075, 0.6, 'International road'),    // the carriageway, ~45 m off
    road(103.76964, 1.4035, 1.4075, 1, 'Connecting road'),          // a side hall, ~40 m off, nearer
  ];
  // Without zones the first pass is all there is: the far lines are left alone and the route line's own 0.1 holds.
  assert.deepEqual(routeLevels(feats, routeLine).map((r) => r[2]), [0.1]);
  // The route's own line stops short of the checkpoint: the checkpoint gets the carriageway, not the hall.
  const outside = [road(103.77005, 1.3995, 1.4036, 0.1, 'International road'), road(103.77005, 1.4074, 1.4105, 0.1, 'International road')];
  const zones = [{ from: 0.36, to: 0.64 }];
  const out = routeLevels([...outside, feats[1], feats[2]], routeLine, { zones });
  assert.deepEqual(out.map((r) => r[2]), [0.1, 0.6, 0.1]);
  assert.equal(CHECKPOINT_MATCH.roadType, 'International road');
  // Outside a zone the second pass changes nothing.
  assert.deepEqual(routeLevels([...outside, feats[1], feats[2]], routeLine, { zones: [{ from: 0.9, to: 0.95 }] }).map((r) => r[2]), [0.1, 0.1]);
});

test('approach-roads-my.json: the To Singapore route\'s roads, one chain inside the tiles, the same file LinkPulse draws', async () => {
  const text = await readFile(new URL('../approach-roads-my.json', import.meta.url), 'utf8');
  assert.equal(text, await readFile(new URL('../../../hosting/linkpulse/data/approach-roads-my.json', import.meta.url), 'utf8'));
  const s = JSON.parse(text);
  assert.equal(s.direction, 'MY_TO_SG');
  assert.deepEqual(s.roads, ['jb_to_woodlands']);
  assert.deepEqual(s.chains, [[0, s.sections.length]]);
  assert.deepEqual(s.checkpoints, ['JB CIQ (BSI)', 'Woodlands Checkpoint']);
  assert.ok(s.checkpoint_sections.length >= 4 && s.checkpoint_sections.every((k) => k > 0 && k < s.sections.length - 1));
  // About the route's 7.2 km; consecutive sections meet end to start.
  const R = 6371000, d = ([a, o], [b, p]) => Math.hypot((p - o) * Math.cos(0.0253) * (Math.PI / 180) * R, (b - a) * (Math.PI / 180) * R);
  const km = s.sections.reduce((n, [, c]) => n + c.slice(1).reduce((m, p, i) => m + d(c[i], p), 0), 0) / 1000;
  assert.ok(km > 6.8 && km < 7.5, `${km} km`);
  for (let i = 1; i < s.sections.length; i++) assert.deepEqual(s.sections[i][1][0], s.sections[i - 1][1].at(-1));
  for (const [, c] of s.sections) for (const [lat, lng] of c) assert.ok(lng > 103.7109 && lng < 103.8867 && lat > 1.4061 && lat < 1.5818);
});

test('networkLevels: the checkpoint pass fills only the listed sections, from the carriageway', () => {
  const far = [
    { props: { traffic_level: 33, road_type: 'International road' }, c: [[1.3995, 103.77045], [1.4035, 103.77045]] }, // ~50 m east
    { props: { traffic_level: 99, road_type: 'Connecting road' }, c: [[1.3995, 103.76965], [1.4035, 103.76965]] },     // ~39 m west
  ];
  assert.deepEqual(approachSpeeds(far, shapes), []);
  assert.deepEqual(networkLevels(far, shapes, { checkpointIds: [1] }), [[1, 33, 0, 1]]);
  assert.deepEqual(networkLevels(far, shapes), []);
});

test('buildApproaches: other directions ride along under `directions`', () => {
  const p = buildApproaches({ speeds: [], shapesVersion: 'a', updatedAtSgt: 'x', tilesOk: 2, tilesAsked: 2, directions: { MY_TO_SG: { shapes: 'b', speeds: [[0, 5, 0]], relative: [[0, 0.1, 0]] } } });
  assert.equal(p.direction, 'SG_TO_MY');
  assert.deepEqual(p.directions.MY_TO_SG, { shapes: 'b', speeds: [[0, 5, 0]], relative: [[0, 0.1, 0]] });
  assert.equal(buildApproaches({ speeds: [], shapesVersion: 'a', updatedAtSgt: 'x', tilesOk: 2, tilesAsked: 2 }).directions, undefined);
});

test('previousApproaches: the last file\'s rows, one run back, for the next file\'s `previous`', () => {
  const last = buildApproaches({
    speeds: [[0, 40, 0, 0]], relative: [[0, 0.5, 0, 0]], shapesVersion: 'a', updatedAtSgt: '2026-12-14T18:20', tilesOk: 2, tilesAsked: 2,
    directions: { MY_TO_SG: { shapes: 'b', speeds: [[0, 5, 0, 1]] } }, previous: { updated_at_sgt: 'older', shapes: 'a', speeds: [] },
  });
  const prev = previousApproaches(last);
  assert.deepEqual(prev, {
    updated_at_sgt: '2026-12-14T18:20', shapes: 'a', speeds: [[0, 40, 0, 0]], relative: [[0, 0.5, 0, 0]],
    directions: { MY_TO_SG: { shapes: 'b', speeds: [[0, 5, 0, 1]] } },
  });
  const next = buildApproaches({ speeds: [], shapesVersion: 'a', updatedAtSgt: 'x', tilesOk: 2, tilesAsked: 2, previous: prev });
  assert.equal(next.previous.previous, undefined);
  assert.equal(previousApproaches(null), null);
  assert.equal(previousApproaches({ updated_at_sgt: 'x' }), null);
});
