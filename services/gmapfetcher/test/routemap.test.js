import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUEUE_RULE, buildRouteMap, compactReading, cumulative, jamRuns, joins, nearestShare, parseHours, queuesAndSlowdowns, speedOver } from '../routemap.js';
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

// A 10 km route with two checkpoints. Legs: 0-0.55, 0.55-0.9, then the road after, 0.9-1.
const Z = [{ name: 'CP1', from: 0.5, to: 0.55 }, { name: 'CP2', from: 0.85, to: 0.9 }];
const M = 10000;
const crawl = [[0, 1, 5]]; // every stretch slow
const qs = (jams, segs = crawl) => queuesAndSlowdowns(jams, Z, M, segs);

test('QUEUE_RULE: two numbers, the green line and the shortest thing that counts', () => {
  assert.deepEqual(QUEUE_RULE, { slowKmh: 30, minM: 100 });
});

test('speedOver and joins: length over time; a gap joins unless it holds 100 m or more of moving road', () => {
  const segs = [[0, 0.1, 10], [0.1, 0.2, 40]];
  assert.equal(Math.round(speedOver(segs, 0, 0.2)), 16); // 2 km in 0.125 h
  assert.equal(speedOver(segs, 0.5, 0.6), null);
  assert.equal(joins(segs, 0.05, 0.1, M), true); // all slow
  assert.equal(joins(segs, 0.05, 0.15, M), false); // 500 m at 40 km/h
  assert.equal(joins([[0, 0.1, 10], [0.1, 0.105, 46], [0.105, 0.2, 10]], 0.05, 0.15, M), true); // 50 m at 46: a blip
  assert.equal(joins(segs, 0.15, 0.159, M), true); // 90 m: touches, whatever the speed
  assert.equal(joins([], 0.3, 0.4, M), false); // no speeds: no join
});

test('jamRuns: touching jams are one; short or fast jams count for nothing; slow gaps join, moving ones do not', () => {
  assert.deepEqual(jamRuns([[0.683, 0.775], [0.573, 0.714]], 0, 1, M, crawl), [[0.573, 0.775]]); // overlap
  const blip = [[0, 0.2, 5], [0.2, 0.205, 60], [0.205, 1, 5]];
  assert.deepEqual(jamRuns([[0.1, 0.2], [0.205, 0.3]], 0, 1, M, blip), [[0.1, 0.3]]); // 50 m apart: touch
  assert.deepEqual(jamRuns([[0.1, 0.105]], 0, 1, M, crawl), []); // 50 m jam
  assert.deepEqual(jamRuns([[0.1, 0.2]], 0, 1, M, [[0, 1, 34]]), []); // TomTom's 34 km/h "jam"
  // 20:00 SGT To Johor: slow gaps between three jams make one run.
  assert.deepEqual(jamRuns([[0.0, 0.36], [0.43, 0.476], [0.484, 0.548]], 0, 0.55, M, crawl), [[0, 0.548]]);
  // 16:00 SGT: 587 m at 36 km/h between two jams keeps them apart.
  const moving = [[0, 0.14, 10], [0.14, 0.2, 36], [0.2, 1, 3]];
  assert.deepEqual(jamRuns([[0.05, 0.14], [0.2, 0.3]], 0, 1, M, moving), [[0.05, 0.14], [0.2, 0.3]]);
  // Cut to the span.
  assert.deepEqual(jamRuns([[0.5, 0.7]], 0.55, 0.9, M, crawl), [[0.55, 0.7]]);
});

test('queuesAndSlowdowns: the checkpoint counts as a jam; the queue counts through the booths, cut at its exit', () => {
  assert.deepEqual(qs([[0.45, 0.6]]), {
    queues: [{ cp: 'CP1', from: 0.45, to: 0.55, back: false }, { cp: 'CP2', from: 0.55, to: 0.85, back: true }],
    slow: [],
  }); // the next leg's piece joins CP2 over slow road: back to back
  // A jam stopping short of the checkpoint with slow road to it runs to the entrance.
  assert.deepEqual(qs([[0.3, 0.45]]).queues, [{ cp: 'CP1', from: 0.3, to: 0.5, back: false }]);
  // With moving road up to the checkpoint it is a slowdown, not a queue.
  const open = [[0, 0.45, 5], [0.45, 0.5, 50], [0.5, 1, 5]];
  assert.deepEqual(qs([[0.3, 0.45]], open), { queues: [], slow: [[0.3, 0.45]] });
});

test('queuesAndSlowdowns: only the leg\'s last run can be its queue; a tail touching the start is back', () => {
  const segs = [[0, 0.2, 5], [0.2, 0.3, 60], [0.3, 1, 5]];
  const r = qs([[0.005, 0.2], [0.3, 0.52]], segs);
  assert.deepEqual(r.queues, [{ cp: 'CP1', from: 0.3, to: 0.52, back: false }]);
  assert.deepEqual(r.slow, [[0.005, 0.2]]);
  assert.deepEqual(qs([[0.005, 0.52]]).queues[0], { cp: 'CP1', from: 0, to: 0.52, back: true }); // 50 m: runs to the start
  assert.equal(qs([[0.02, 0.52]]).queues[0].back, false); // 200 m
  assert.deepEqual(qs([[0.92, 0.98]]), { queues: [], slow: [[0.92, 0.98]] }); // after the last checkpoint
  assert.deepEqual(queuesAndSlowdowns([[0.4, 0.5]], Z, 0, crawl), { queues: [], slow: [] });
  assert.deepEqual(queuesAndSlowdowns([[0.4, 0.5]], [], M, crawl), { queues: [], slow: [[0.4, 0.5]] });
});

test('buildRouteMap: every reading carries its queues and slowdowns from TomTom\'s own speeds', () => {
  const map = buildRouteMap({ rows: [row()], routes: routesFor('tomtom'), hours: 3, updatedAtSgt: '2026-12-09T18:41:00' });
  const w = map.routes.mandai_to_shell_jb;
  const r = w.readings[0];
  const want = queuesAndSlowdowns(r.jams, w.zones, r.distance_m, compactReading(row()).segs);
  assert.deepEqual(r.queues, want.queues);
  assert.deepEqual(r.slow, want.slow);
  assert.deepEqual(map.queue_rule, QUEUE_RULE);
});
