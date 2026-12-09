import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRouteMap, compactReading, cumulative, nearestShare, parseHours } from '../routemap.js';
import { routesFor } from '../routes.js';

// Five points going north, about 1.1 km apart (4.45 km in all).
const P = [0, 1, 2, 3, 4].map((k, i) => ({ i, lat: 1.43 + k * 0.01, lng: 103.77 }));
const row = (over = {}) => ({
  t: '2026-12-09T18:40',
  route_id: 'mandai_to_shell_jb',
  sec: 900,
  free_sec: 400,
  typical_sec: 600,
  distance_m: 4448,
  points: P,
  progress: [
    { i: 0, distance_m: 0, travel_sec: 0 },
    { i: 2, distance_m: 2224, travel_sec: 100 },
    { i: 4, distance_m: 4448, travel_sec: 900 },
  ],
  traffic: [
    { start_i: 2, end_i: 4, delay_sec: 700, speed_kmh: 10, category: 'JAM', magnitude: 4 },
    { start_i: 0, end_i: 1, delay_sec: 0, speed_kmh: null, category: 'ROAD_WORK', magnitude: 0 },
  ],
  ...over,
});

test('parseHours: 3 by default, 1-24 accepted, anything else throws', () => {
  assert.equal(parseHours(undefined), 3);
  assert.equal(parseHours(''), 3);
  assert.equal(parseHours('6'), 6);
  for (const bad of ['0', '25', '2.5', 'three']) assert.throws(() => parseHours(bad), /ROUTE_MAP_HOURS/);
});

test('compactReading: speed between progress entries, positions as shares of the route', () => {
  const r = compactReading(row());
  assert.deepEqual(r.segs, [
    [0, 0.5, 80.1], // 2,224 m in 100 s
    [0.5, 1, 10],   // 2,224 m in 800 s
  ]);
  // Only the jam: road works are not drawn.
  assert.deepEqual(r.jams, [[0.5, 1, 700, 10, 4]]);
  assert.equal(r.sec, 900);
  assert.equal(r.typical_sec, 600);
});

test('compactReading: a 0 s step counts as 1 s; a reading without two progress entries is dropped', () => {
  const r = compactReading(row({ progress: [{ i: 0, distance_m: 0, travel_sec: 0 }, { i: 1, distance_m: 20, travel_sec: 0 }] }));
  assert.deepEqual(r.segs, [[0, 1, 72]]);
  assert.equal(compactReading(row({ progress: [{ i: 0, distance_m: 0, travel_sec: 0 }] })), null);
  assert.equal(compactReading(row({ progress: null })), null);
});

test('compactReading: a section index past the line is skipped, not guessed', () => {
  const r = compactReading(row({ traffic: [{ start_i: 3, end_i: 9, category: 'JAM' }] }));
  assert.deepEqual(r.jams, []);
});

test('nearestShare places a point beside the line on it', () => {
  const cum = cumulative(P);
  assert.equal(nearestShare(P, cum, { lat: 1.45, lng: 103.7702 }), 0.5);
  assert.equal(nearestShare(P, cum, { lat: 1.40, lng: 103.77 }), 0); // before the start
  assert.equal(nearestShare([], [0], { lat: 1, lng: 1 }), null);
});

test('buildRouteMap: newest line per route, checkpoints as zones, every TomTom route listed', () => {
  const older = row({ t: '2026-12-09T18:20', points: P.slice(0, 3) });
  const map = buildRouteMap({
    rows: [older, row(), row({ route_id: 'not_a_route' })],
    routes: routesFor('tomtom'),
    hours: 3,
    updatedAtSgt: '2026-12-09T18:41:00',
  });
  assert.deepEqual(Object.keys(map.routes), ['mandai_to_shell_jb', 'jb_to_woodlands', 'tuas_sg_to_my', 'tuas_my_to_sg']);
  const w = map.routes.mandai_to_shell_jb;
  assert.equal(w.shape.length, 5); // the 18:40 line, not the 18:20 one
  assert.deepEqual(w.readings.map((r) => r.t), ['2026-12-09T18:20', '2026-12-09T18:40']);
  assert.equal(w.zones.length, 2);
  for (const z of w.zones) assert.ok(z.from <= z.to && z.from >= 0 && z.to <= 1, JSON.stringify(z));
  assert.equal(map.routes.tuas_sg_to_my.shape, null);
  assert.deepEqual(map.routes.tuas_sg_to_my.readings, []);
  assert.equal(map.window_hours, 3);
});

test('buildRouteMap: readings from an earlier, different line are left out; TomTom jitter is kept', () => {
  const map = buildRouteMap({
    rows: [
      row({ t: '2026-12-09T18:00', distance_m: 4100 }), // before a routes.js change: 8% shorter
      row({ t: '2026-12-09T18:20', distance_m: 4440 }), // the same line, 8 m shorter
      row(),
    ],
    routes: routesFor('tomtom'),
    hours: 3,
    updatedAtSgt: '2026-12-09T18:41:00',
  });
  assert.deepEqual(map.routes.mandai_to_shell_jb.readings.map((r) => r.t), ['2026-12-09T18:20', '2026-12-09T18:40']);
});
