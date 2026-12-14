import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUEUE_RULE, RELATIVE_CROSSINGS, buildRouteMap, compactReading, relOf, cumulative, lineOf, nearestShare, parseHours, queuesAndSlowdowns, slowRuns, speedOver } from '../routemap.js';
import { routesFor } from '../routes.js';
import { calibratedSec, calibrateReading } from '../calibration.js';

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
  // No calibrator: TomTom's own times, and the file says calibration is off.
  assert.equal(w.readings[1].sec, 900);
  assert.equal(w.readings[1].sec_raw, 900);
  assert.equal(map.calibration.id, 'off');
});

test('buildRouteMap: with a calibrator, display values are calibrated and TomTom\'s own time rides along', () => {
  const calibrator = {
    model: { id: 'stub', routes: { mandai_to_shell_jb: {} } },
    sec: (id, t) => (id === 'mandai_to_shell_jb' && t === '2026-12-09T18:40' ? 1300 : null),
  };
  const map = buildRouteMap({ rows: [row()], routes: routesFor('tomtom'), hours: 3, updatedAtSgt: 'x', calibrator });
  const w = map.routes.mandai_to_shell_jb;
  const last = w.readings[0];
  assert.equal(last.sec_raw, 900);
  assert.equal(last.sec, calibratedSec('mandai_to_shell_jb', 900, '2026-12-09T18:40', calibrator));
  assert.equal(last.sec, 1300);
  // Calibration changes the time only: the stretches (the line's colours) and queues are TomTom's.
  assert.deepEqual(last.segs, compactReading(row()).segs);
  assert.deepEqual(last, { ...calibrateReading('mandai_to_shell_jb', compactReading(row()), calibrator), queues: last.queues, slow: last.slow });
  assert.equal(map.calibration.id, 'stub');
});

// A 10 km route with two checkpoints. Legs: 0-0.55, 0.55-0.9, then the road after, 0.9-1.
const Z = [{ name: 'CP1', from: 0.5, to: 0.55 }, { name: 'CP2', from: 0.85, to: 0.9 }];
const M = 10000;
const qs = (segs) => queuesAndSlowdowns(segs, Z, M);
const shown = (segs) => lineOf(segs, M).map(([a, b, , v]) => [a, b, Math.round(v)]);

test('QUEUE_RULE: the green line, the shortest stretch, and the moving gap that is filled', () => {
  assert.deepEqual(QUEUE_RULE, { slowKmh: 30, minM: 100, gapM: 1000, gapKmh: 50 });
});

test('speedOver: length over time; null where nothing covers it', () => {
  const segs = [[0, 0.1, 10], [0.1, 0.2, 40]];
  assert.equal(Math.round(speedOver(segs, 0, 0.2)), 16); // 2 km in 0.125 h
  assert.equal(speedOver(segs, 0.5, 0.6), null);
});

test('lineOf: stretches under minM fold into the longer neighbour, by length over time', () => {
  const line = lineOf([[0, 0.3, 60], [0.3, 0.305, 5], [0.305, 1, 60]], M);
  assert.equal(line.length, 2);
  assert.deepEqual(line.map(([a, b]) => [a, b]), [[0, 0.3], [0.3, 1]]);
  assert.ok(line[1][2] < 60 && line[1][2] > 50); // 7 km at 60 and 50 m at 5
  assert.deepEqual(lineOf([], M), []);
  assert.deepEqual(lineOf([[0, 1, 5]], 0), []);
});

test('lineOf: a moving gap between two slow stretches is filled in the faster neighbour\'s speed', () => {
  // 22:40 SGT To Johor: 587 m at 30 km/h between 6 and 23 km/h.
  assert.deepEqual(shown([[0, 0.2, 6], [0.2, 0.2587, 30], [0.2587, 0.3, 23], [0.3, 1, 70]]),
    [[0, 0.2, 6], [0.2, 0.2587, 23], [0.2587, 0.3, 23], [0.3, 1, 70]]);
  // 1 km at 49 km/h: filled; 1.1 km, or 50 km/h, is open road.
  assert.equal(shown([[0, 0.1, 10], [0.1, 0.2, 49], [0.2, 0.3, 10]])[1][2], 10);
  assert.equal(shown([[0, 0.1, 10], [0.1, 0.21, 45], [0.21, 0.3, 10]])[1][2], 45);
  assert.equal(shown([[0, 0.1, 10], [0.1, 0.15, 50], [0.15, 0.3, 10]])[1][2], 50);
  // Under 2 x minM: filled whatever its speed (23:00 SGT: 112 m at 67 km/h in the BKE jam).
  assert.equal(shown([[0, 0.1, 10], [0.1, 0.1112, 67], [0.1112, 0.3, 7]])[1][2], 10);
  // Leaving a checkpoint: the slow stretch behind the gap reaches into it, so the gap is open road out of the
  // booths, never filled (Tuas To Johor, 20:40 SGT).
  const tuas = [[0, 0.3, 80], [0.3, 0.36, 8], [0.36, 0.45, 38], [0.45, 0.9, 10], [0.9, 1, 60]];
  const cp = [{ name: 'Tuas', from: 0.32, to: 0.37 }];
  assert.equal(Math.round(lineOf(tuas, M, QUEUE_RULE, cp)[2][3]), 38);
  assert.equal(Math.round(lineOf(tuas, M, QUEUE_RULE, [])[2][3]), 10);
  assert.deepEqual(queuesAndSlowdowns(tuas, [...cp, { name: 'SAB', from: 0.85, to: 0.9 }], M).queues, [
    { cp: 'Tuas', from: 0.3, to: 0.36, back: false }, { cp: 'SAB', from: 0.45, to: 0.9, back: false }]);
  // Moving road at either end of the line has no slow stretch beyond it: never filled.
  assert.deepEqual(shown([[0, 0.05, 40], [0.05, 0.1, 10], [0.1, 0.15, 40]]), [[0, 0.05, 40], [0.05, 0.1, 10], [0.1, 0.15, 40]]);
});

test('slowRuns: back-to-back slow stretches (filled ones too), cut to the span, under minM dropped', () => {
  const line = lineOf([[0, 0.1, 25], [0.1, 0.15, 40], [0.15, 0.3, 8], [0.3, 0.6, 70], [0.6, 0.605, 5], [0.605, 1, 70]], M);
  assert.deepEqual(slowRuns(line, 0, 1, M), [[0, 0.3]]); // yellow counts; the 50 m slow blip is folded away
  assert.deepEqual(slowRuns(line, 0.2, 1, M), [[0.2, 0.3]]);
  assert.deepEqual(slowRuns(line, 0.295, 1, M), []); // 50 m left in the span
});

test('queuesAndSlowdowns: the slow line reaching the checkpoint is its queue, through the booths, cut at its exit', () => {
  assert.deepEqual(qs([[0, 0.45, 70], [0.45, 0.6, 20], [0.6, 1, 70]]), {
    queues: [{ cp: 'CP1', from: 0.45, to: 0.55, back: false }],
    slow: [[0.55, 0.6]],
  }); // the piece past CP1's exit is in the next leg and does not reach CP2: a slowdown
  assert.deepEqual(qs([[0, 0.45, 70], [0.45, 0.86, 20], [0.86, 1, 70]]).queues, [
    { cp: 'CP1', from: 0.45, to: 0.55, back: false },
    { cp: 'CP2', from: 0.55, to: 0.86, back: true }, // back to back
  ]);
  // Ending within minM of the entrance runs to it; 500 m of open road before it is a slowdown.
  assert.deepEqual(qs([[0, 0.3, 70], [0.3, 0.495, 10], [0.495, 1, 70]]).queues, [{ cp: 'CP1', from: 0.3, to: 0.5, back: false }]);
  assert.deepEqual(qs([[0, 0.3, 70], [0.3, 0.45, 10], [0.45, 1, 70]]), { queues: [], slow: [[0.3, 0.45]] });
  // Yellow counts: 25 km/h into the checkpoint is a queue.
  assert.deepEqual(qs([[0, 0.4, 70], [0.4, 0.55, 25], [0.55, 1, 70]]).queues, [{ cp: 'CP1', from: 0.4, to: 0.55, back: false }]);
});

test('queuesAndSlowdowns: only the leg\'s last run can be its queue; a tail touching the start is back', () => {
  const r = qs([[0, 0.2, 5], [0.2, 0.35, 60], [0.35, 0.52, 5], [0.52, 1, 70]]);
  assert.deepEqual(r.queues, [{ cp: 'CP1', from: 0.35, to: 0.52, back: false }]);
  assert.deepEqual(r.slow, [[0, 0.2]]);
  assert.deepEqual(qs([[0, 0.005, 70], [0.005, 0.52, 5], [0.52, 1, 70]]).queues[0], { cp: 'CP1', from: 0, to: 0.52, back: true }); // 50 m: folded, runs to the start
  assert.equal(qs([[0, 0.02, 70], [0.02, 0.52, 5], [0.52, 1, 70]]).queues[0].back, false); // 200 m
  assert.deepEqual(qs([[0, 0.92, 70], [0.92, 0.98, 5], [0.98, 1, 70]]), { queues: [], slow: [[0.92, 0.98]] }); // after the last checkpoint
  assert.deepEqual(queuesAndSlowdowns([[0, 1, 5]], Z, 0), { queues: [], slow: [] });
  assert.deepEqual(queuesAndSlowdowns([[0, 0.4, 70], [0.4, 0.5, 5], [0.5, 1, 70]], [], M), { queues: [], slow: [[0.4, 0.5]] });
});

test('buildRouteMap: every reading carries its queues and slowdowns from TomTom\'s own speeds', () => {
  const map = buildRouteMap({ rows: [row()], routes: routesFor('tomtom'), hours: 3, updatedAtSgt: '2026-12-09T18:41:00' });
  const w = map.routes.mandai_to_shell_jb;
  const r = w.readings[0];
  const want = queuesAndSlowdowns(compactReading(row()).segs, w.zones, r.distance_m);
  assert.deepEqual(r.queues, want.queues);
  assert.deepEqual(r.slow, want.slow);
  assert.deepEqual(map.queue_rule, QUEUE_RULE);
});

// Relative flow along P (north along 103.77): one northbound tile line at half of free flow over the whole route.
const relTile = [{ props: { traffic_level: 0.5 }, c: [[1.4295, 103.77005], [1.4705, 103.77005]] }];

test('buildRouteMap: the newest Woodlands reading gets rel from this run\'s tiles; older ones keep theirs', () => {
  assert.deepEqual(RELATIVE_CROSSINGS, ['woodlands']);
  const rows = [row({ t: '2026-12-09T18:30' }), row()];
  const prevRel = { mandai_to_shell_jb: { '2026-12-09T18:30': [[0, 1, 0.8]], '2026-12-09T15:00': [[0, 1, 0.1]] } };
  const map = buildRouteMap({ rows, routes: routesFor('tomtom'), hours: 3, updatedAtSgt: 'x', rel: { t: '2026-12-09T18:40', features: relTile }, prevRel });
  const [older, newest] = map.routes.mandai_to_shell_jb.readings;
  assert.deepEqual(newest.rel, [[0, 1, 0.5, null, null]]);
  assert.deepEqual(older.rel, [[0, 1, 0.8]]);
  assert.deepEqual(map.reading_format.rel, ['from_share', 'to_share', 'share_of_free_flow', 'kmh', 'road_type']);
  assert.equal(map.reading_format.road_types[0], 'Motorway');
  // Carried into the next file by minute; readings that fell out of the window are not.
  assert.deepEqual(relOf(map), { mandai_to_shell_jb: { '2026-12-09T18:30': [[0, 1, 0.8]], '2026-12-09T18:40': [[0, 1, 0.5, null, null]] } });
  // With this run's absolute tiles too, the newest reading's runs carry km/h.
  const absTile = [{ props: { traffic_level: 20 }, c: relTile[0].c }];
  const withKmh = buildRouteMap({ rows, routes: routesFor('tomtom'), hours: 3, updatedAtSgt: 'x', rel: { t: '2026-12-09T18:40', features: relTile, abs: absTile }, prevRel });
  assert.deepEqual(withKmh.routes.mandai_to_shell_jb.readings.at(-1).rel, [[0, 1, 0.5, 20, null]]);
  assert.deepEqual(relOf(null), {});
});

test('buildRouteMap: no rel for Tuas, for tiles of another minute, or without tiles', () => {
  const tuas = buildRouteMap({ rows: [row({ route_id: 'tuas_sg_to_my' })], routes: routesFor('tomtom'), hours: 3, updatedAtSgt: 'x', rel: { t: '2026-12-09T18:40', features: relTile } });
  assert.equal(tuas.routes.tuas_sg_to_my.readings[0].rel, undefined);
  for (const rel of [{ t: '2026-12-09T18:50', features: relTile }, null, { t: '2026-12-09T18:40', features: [] }]) {
    const map = buildRouteMap({ rows: [row()], routes: routesFor('tomtom'), hours: 3, updatedAtSgt: 'x', rel });
    assert.equal(map.routes.mandai_to_shell_jb.readings[0].rel, undefined);
  }
});
