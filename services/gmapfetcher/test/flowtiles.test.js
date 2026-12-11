import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { APPROACH_TILES, approachLines, buildApproaches, decodeTile, flowTileUrl } from '../flowtiles.js';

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
  assert.deepEqual(APPROACH_TILES, { style: 'absolute', zoom: 11, xy: [[1614, 1015], [1614, 1016]] });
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

// One reference road running north along longitude 103.77, and lines near it.
const ref = { roads: { 'TEST ROAD': [[1.40, 103.77, 1.41, 103.77]] } };
const line = (lng, lat1, lat2, kmh, closed) => ({ props: { traffic_level: kmh, ...(closed ? { road_closure: true } : {}) }, c: [[lat1, lng], [(lat1 + lat2) / 2, lng], [lat2, lng]] });

test('approachLines keeps lines on the road, the way it points', () => {
  const out = approachLines([
    line(103.77005, 1.401, 1.405, 25),   // ~6 m off, northbound: kept
    line(103.77020, 1.405, 1.401, 60),   // ~22 m off and southbound (the other carriageway): dropped
    line(103.77005, 1.405, 1.401, 60),   // on the road but southbound: dropped
    line(103.7800, 1.401, 1.405, 40),    // a parallel road 1 km away: dropped
  ], ref);
  assert.equal(out.length, 1);
  assert.equal(out[0].road, 'TEST ROAD');
  assert.equal(out[0].kmh, 25);
  assert.equal(out[0].c.length, 3);
});

test('approachLines splits a line where it leaves the road', () => {
  const f = { props: { traffic_level: 10 }, c: [[1.408, 103.77], [1.409, 103.77], [1.415, 103.77], [1.416, 103.77]] };
  const out = approachLines([f], ref);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].c, [[1.408, 103.77], [1.409, 103.77]]);
});

test('buildApproaches indexes roads and rounds to 5 decimals', () => {
  const p = buildApproaches({ lines: [{ road: 'B', kmh: 12.6, closed: true, c: [[1.4000004, 103.7700004], [1.41, 103.77]] }, { road: 'A', kmh: 80, closed: false, c: [[1, 2], [3, 4]] }], updatedAtSgt: '2026-12-12T01:33', tilesOk: 5, tilesAsked: 5 });
  assert.deepEqual(p.roads, ['A', 'B']);
  assert.deepEqual(p.lines[0], [1, 13, 1, [[1.4, 103.77], [1.41, 103.77]]]);
  assert.equal(p.direction, 'SG_TO_MY');
  assert.deepEqual(p.tiles, { style: 'absolute', zoom: 11, ok: 5, asked: 5 });
});

test('approach-roads.json holds the seven roads inside the two tiles, each pointing toward the checkpoint', async () => {
  const roads = JSON.parse(await readFile(new URL('../approach-roads.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(roads.roads).sort(), ['BUKIT TIMAH EXPRESSWAY', 'KRANJI EXPRESSWAY', 'MANDAI ROAD', 'SELETAR EXPRESSWAY', 'TURF CLUB AVENUE', 'WOODLANDS CENTRE ROAD', 'WOODLANDS ROAD']);
  const [cl, co] = roads.checkpoint;
  const d = (a, o) => Math.hypot(a - cl, (o - co) * Math.cos((cl * Math.PI) / 180));
  for (const segs of Object.values(roads.roads)) {
    assert.ok(segs.length > 10);
    for (const [a, b, c, e] of segs) {
      assert.ok(d(c, e) < d(a, b));
      // Tile (1614, 1015) and (1614, 1016) at zoom 11: lng 103.7109-103.8867, lat 1.2304-1.5818.
      for (const [lat, lng] of [[a, b], [c, e]]) assert.ok(lng > 103.7109 && lng < 103.8867 && lat > 1.2304 && lat < 1.5818);
    }
  }
});
