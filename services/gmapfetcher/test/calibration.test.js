import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLACEMENT, calibrationInfo, calibratePoint, calibrateReading, placeExtra } from '../calibration.js';

// A stand-in calibrator (makeCalibrator's shape): a fixed estimate for one route at one time. The real model is
// tested against Python in gbm.test.js.
const stub = (estimates) => ({
  model: { id: 'stub', routes: { mandai_to_shell_jb: {} }, evaluation: { mean: { 'SG to JB': { mae_model: 4.2 } } } },
  sec: (id, t) => estimates[`${id}|${t}`] ?? null,
});
const CAL = stub({ 'mandai_to_shell_jb|2026-12-09T18:40': 1400 });

test('calibrationInfo names the model, or says it is off', () => {
  assert.equal(calibrationInfo(null).id, 'off');
  const info = calibrationInfo(CAL);
  assert.equal(info.id, 'stub');
  assert.equal(info.model, 'tomtom_to_google');
  assert.deepEqual(info.routes, ['mandai_to_shell_jb']);
  assert.deepEqual(info.walk_forward_mae_min, { 'SG to JB': { mae_model: 4.2 } });
  assert.match(info.raw_in, /travel_times_tomtom/);
});

const METRES = 4000;
const total = (segs) => segs.reduce((n, [a, b, kmh]) => n + ((b - a) * METRES) / (kmh / 3.6), 0);
const ZONES = [{ from: 0.5, to: 0.6 }];

test('placeExtra: the queue grows back from the checkpoint and slows; the road behind keeps its speed', () => {
  // 0-0.4 at 72 km/h, a 400 m queue at 6 km/h up to the checkpoint, the checkpoint, then 72 km/h.
  const segs = [[0, 0.4, 72], [0.4, 0.5, 6], [0.5, 0.6, 12], [0.6, 1, 72]];
  const out = placeExtra(segs, METRES, 300, ZONES);
  assert.ok(Math.abs(total(out) - (total(segs) + 300)) < 2, `${total(out)} vs ${total(segs) + 300}`);
  // lengthShare of 300 s at 6 km/h instead of 72: 0.55 s/m more, so the queue starts this far back.
  const grown = (300 * PLACEMENT.lengthShare) / (3.6 / 6 - 3.6 / 72);
  const queue = out.filter(([a, b, kmh]) => kmh < 30 && b <= 0.5);
  assert.ok(Math.abs(queue[0][0] - (0.4 - grown / METRES)) < 0.002, JSON.stringify(out));
  assert.equal(queue[queue.length - 1][1], 0.5);
  assert.ok(queue.every(([, , kmh]) => kmh < 6), 'the rest slows the queue');
  assert.deepEqual(out[0], [0, queue[0][0], 72]); // behind the queue: TomTom's speed
  assert.deepEqual(out.slice(-2), [[0.5, 0.6, 12], [0.6, 1, 72]]); // checkpoint and road after: unchanged
});

test('placeExtra: a road all queue sends the rest into the checkpoint; no queue sends all of it there', () => {
  const full = placeExtra([[0, 0.5, 6], [0.5, 0.6, 12], [0.6, 1, 72]], METRES, 600, ZONES);
  assert.ok(full[0][0] === 0 && full[0][1] === 0.5 && full[0][2] < 6, 'all queue already: it only slows');
  assert.ok(full[1][2] < 12 && full[2][2] === 72, JSON.stringify(full));
  assert.ok(Math.abs(total(full) - (total([[0, 0.5, 6], [0.5, 0.6, 12], [0.6, 1, 72]]) + 600)) < 2);

  const night = [[0, 0.5, 72], [0.5, 0.6, 20], [0.6, 1, 72]];
  const out = placeExtra(night, METRES, 120, ZONES);
  assert.deepEqual([out[0], out[2]], [[0, 0.5, 72], [0.6, 1, 72]]);
  assert.ok(Math.abs(total(out) - (total(night) + 120)) < 2);
});

test('placeExtra: a queue already back to the start fills the checkpoint to 1 km/h, then slows the queue', () => {
  const segs = [[0, 0.5, 6], [0.5, 0.6, 12], [0.6, 1, 25]];
  // The length part (0.7 x 2,000 s) cannot grow the queue; 400 m of checkpoint at 1 km/h holds 1,440 s, 120 s
  // already, so 80 s spill over to the queue on top of its own 600.
  const out = placeExtra(segs, METRES, 2000, ZONES);
  assert.ok(Math.abs(total(out) - (total(segs) + 2000)) < 2, JSON.stringify(out));
  assert.deepEqual(out[1], [0.5, 0.6, 1]);
  assert.ok(out[0][2] < 6, 'the queue takes the rest');
  assert.deepEqual(out[2], [0.6, 1, 25], 'the road after the checkpoint is not a queue');
});

test('placeExtra: two checkpoints share the time by their queue time; no checkpoints slows evenly', () => {
  const zones = [{ from: 0.3, to: 0.35 }, { from: 0.8, to: 0.85 }];
  const segs = [[0, 0.25, 60], [0.25, 0.3, 5], [0.3, 0.35, 10], [0.35, 0.7, 60], [0.7, 0.8, 5], [0.8, 0.85, 10], [0.85, 1, 60]];
  const out = placeExtra(segs, METRES, 400, zones);
  assert.ok(Math.abs(total(out) - (total(segs) + 400)) < 2);
  const queueLen = (from, to) => out.filter(([a, b, k]) => k < 30 && a >= from && b <= to).reduce((n, [a, b]) => n + b - a, 0);
  // The second queue is twice as long, so it grows by about twice as much.
  const g1 = queueLen(0, 0.3) - 0.05;
  const g2 = queueLen(0.35, 0.8) - 0.1;
  assert.ok(g1 > 0 && Math.abs(g2 / g1 - 2) < 0.05, `${g1} ${g2}`);

  const faster = placeExtra([[0, 0.5, 30], [0.5, 1, 60]], METRES, -60, ZONES);
  assert.ok(Math.abs(total(faster) - (total([[0, 0.5, 30], [0.5, 1, 60]]) - 60)) < 1, JSON.stringify(faster));

  const even = placeExtra([[0, 1, 60]], METRES, 240, []);
  assert.ok(Math.abs(total(even) - (total([[0, 1, 60]]) + 240)) < 1);
  assert.deepEqual(placeExtra([[0, 1, 60]], METRES, 0, ZONES), [[0, 1, 60]]);
});

test('calibrateReading: calibrated sec, TomTom sec_raw, stretches add up, jams and raw fields untouched', () => {
  const reading = {
    t: '2026-12-09T18:40',
    sec: 900,
    free_sec: 400,
    typical_sec: 600,
    distance_m: METRES,
    segs: [[0, 0.4, 72], [0.4, 0.5, 6], [0.5, 0.6, 12], [0.6, 1, 72]],
    jams: [[0.4, 0.5, 700, 6, 4]],
  };
  const out = calibrateReading('mandai_to_shell_jb', reading, ZONES, CAL);
  assert.equal(out.sec_raw, 900);
  assert.equal(out.sec, 1400);
  assert.equal(out.free_sec, 400);
  assert.equal(out.typical_sec, 600);
  assert.deepEqual(out.jams, reading.jams);
  assert.ok(Math.abs(total(out.segs) - (total(reading.segs) + out.sec - 900)) < 3);
  assert.equal(reading.sec, 900, 'input not changed');
  assert.equal(calibrateReading('mandai_to_shell_jb', null), null);
  // No model, or no estimate for this reading: TomTom's time and stretches as sent.
  for (const cal of [null, stub({})]) {
    const off = calibrateReading('mandai_to_shell_jb', reading, ZONES, cal);
    assert.equal(off.sec, 900);
    assert.deepEqual(off.segs, reading.segs);
  }
  // Under TomTom's time: every stretch faster by one factor, still adding up.
  const under = calibrateReading('mandai_to_shell_jb', reading, ZONES, stub({ 'mandai_to_shell_jb|2026-12-09T18:40': 800 }));
  assert.equal(under.sec, 800);
  assert.ok(Math.abs(total(under.segs) - (total(reading.segs) - 100)) < 3, JSON.stringify(under.segs));
  assert.ok(under.segs.every(([a, b, kmh], i) => kmh > reading.segs[i][2] && a === reading.segs[i][0] && b === reading.segs[i][1]));
});

test('calibratePoint: calibrated time, and the speed of the same distance in that time', () => {
  const [t, sec, kmh] = calibratePoint('mandai_to_shell_jb', ['2026-12-09T18:40', 900, 28], CAL);
  assert.equal(t, '2026-12-09T18:40');
  assert.equal(sec, 1400);
  assert.ok(Math.abs(kmh - (28 * 900) / sec) < 0.01);
  assert.deepEqual(calibratePoint('mandai_to_shell_jb', ['2026-12-09T18:40', null, null], CAL), ['2026-12-09T18:40', null, null]);
  assert.deepEqual(calibratePoint('mandai_to_shell_jb', ['2026-12-09T18:40', 900, 28], null), ['2026-12-09T18:40', 900, 28]);
  assert.deepEqual(calibratePoint('tuas_sg_to_my', ['2026-12-09T18:40', 900, 28], CAL), ['2026-12-09T18:40', 900, 28]);
});
