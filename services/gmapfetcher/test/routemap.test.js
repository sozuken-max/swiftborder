import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUEUE_RULE, buildRouteMap, compactReading, cumulative, jamRuns, nearestShare, parseHours, queuesOf, slowdownsOf } from '../routemap.js';
import { routesFor } from '../routes.js';
import { CALIBRATION_ID, calibratedSec, calibrateReading } from '../calibration.js';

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
  // Display values are calibrated (calibration.js); TomTom's own time rides along.
  const last = w.readings[1];
  assert.equal(last.sec_raw, 900);
  assert.equal(last.sec, calibratedSec('mandai_to_shell_jb', 900, '2026-12-09T18:40', 400));
  assert.deepEqual(last.segs, calibrateReading('mandai_to_shell_jb', compactReading(row()), w.zones).segs);
  assert.equal(map.calibration.id, CALIBRATION_ID);
});

test('jamRuns: overlapping and touching jams are one run; a gap is kept as TomTom sends it', () => {
  assert.deepEqual(jamRuns([[0.683, 0.775, 191], [0.573, 0.714, 784]]), [[0.573, 0.775]]); // overlap (Causeway, 12:40)
  assert.deepEqual(jamRuns([[0.154, 0.367], [0.367, 0.548]]), [[0.154, 0.548]]); // touching
  assert.deepEqual(jamRuns([[0.14, 0.367], [0.445, 0.548]]), [[0.14, 0.367], [0.445, 0.548]]); // 500 m gap kept
  assert.deepEqual(jamRuns([[0.5, 0.5]]), []); // zero length
  assert.deepEqual(jamRuns(null), []);
});

// Two checkpoints on a 10 km route: shares are tenths of a metre x 10,000.
const Z = [{ name: 'CP1', from: 0.5, to: 0.55 }, { name: 'CP2', from: 0.85, to: 0.9 }];
const M = 10000;

test('queuesOf: a jam into a checkpoint counts through the booths, cut at the exit', () => {
  // 15:20 SGT To Johor: a far slowdown, a gap, then the jam through Woodlands Checkpoint.
  const q = queuesOf([[0.14, 0.367], [0.445, 0.548]], Z, M);
  assert.deepEqual(q, [{ cp: 'CP1', from: 0.445, to: 0.548, back: false }]);
  // A jam running on past the exit is cut there; the rest is the next leg's.
  const q2 = queuesOf([[0.45, 0.6]], Z, M);
  assert.deepEqual(q2, [{ cp: 'CP1', from: 0.45, to: 0.55, back: false }]);
});

test('queuesOf: a jam ending within nearM before the entrance feeds the checkpoint; further back it does not', () => {
  const justShort = 0.85 - 100 / M;
  assert.deepEqual(queuesOf([[0.7, justShort]], Z, M), [{ cp: 'CP2', from: 0.7, to: justShort, back: false }]);
  assert.deepEqual(queuesOf([[0.7, 0.85 - (QUEUE_RULE.nearM + 50) / M]], Z, M), []);
});

test('queuesOf: the next leg starts at the first exit; a sliver under minM is not a queue', () => {
  // Starts 50 m before CP1's exit and runs back to back to CP2 (To Singapore, 13:00 SGT).
  const q = queuesOf([[0.545, 0.86]], Z, M);
  assert.deepEqual(q, [{ cp: 'CP2', from: 0.55, to: 0.86, back: true }]);
});

test('queuesOf: with two runs at one checkpoint the longer is the queue; back flags a tail at the route start', () => {
  const q = queuesOf([[0.01, 0.49], [0.51, 0.53]], Z, M); // tail 100 m from the start
  assert.deepEqual(q, [{ cp: 'CP1', from: 0.01, to: 0.49, back: true }]);
  assert.equal(queuesOf([[0.02, 0.49]], Z, M)[0].back, false); // 200 m
  assert.deepEqual(queuesOf([[0.2, 0.3]], Z, M), []);
  assert.deepEqual(queuesOf([[0.4, 0.5]], [], M), []);
  assert.deepEqual(queuesOf([[0.4, 0.5]], Z, 0), []);
});

test('buildRouteMap: every reading carries its queues, left as TomTom\'s by calibration', () => {
  const map = buildRouteMap({ rows: [row()], routes: routesFor('tomtom'), hours: 3, updatedAtSgt: '2026-12-09T18:41:00' });
  const w = map.routes.mandai_to_shell_jb;
  const r = w.readings[0];
  assert.deepEqual(r.queues, queuesOf(r.jams, w.zones, r.distance_m));
  assert.deepEqual(r.slow, slowdownsOf(r.jams, r.queues, r.distance_m));
  assert.deepEqual(map.queue_rule, QUEUE_RULE);
  assert.ok(Array.isArray(map.routes.tuas_sg_to_my.readings));
});

test('slowdownsOf: jams outside the queues, pieces under minM dropped', () => {
  const jams = [[0.14, 0.367], [0.445, 0.6]];
  const q = queuesOf(jams, Z, M); // CP1: 0.445-0.55
  assert.deepEqual(slowdownsOf(jams, q, M), [[0.14, 0.367], [0.55, 0.6]]); // the far jam, and the part past the exit
  assert.deepEqual(slowdownsOf([[0.445, 0.555]], q, M), []); // 50 m past the exit: under minM
  assert.deepEqual(slowdownsOf(jams, [], 0), []);
});
