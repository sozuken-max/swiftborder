import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { APPROACH_TILES, approachSpeeds, buildApproaches, decodeTile, flowTileUrl } from '../flowtiles.js';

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
  assert.deepEqual(out, [[0, 25, 0], [1, 25, 0], [2, 25, 0]]);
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

test('buildApproaches sends speeds only, tied to the shapes version', () => {
  const p = buildApproaches({ speeds: [[0, 40, 0]], shapesVersion: 'abc', updatedAtSgt: '2026-12-12T10:00', tilesOk: 2, tilesAsked: 2 });
  assert.deepEqual(p, { updated_at_sgt: '2026-12-12T10:00', unit: 'km/h', direction: 'SG_TO_MY', tiles: { style: 'absolute', zoom: 11, ok: 2, asked: 2 }, shapes: 'abc', speeds: [[0, 40, 0]] });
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
