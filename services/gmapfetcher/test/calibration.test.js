import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calibrationInfo, calibratePoint, calibrateReading } from '../calibration.js';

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

test('calibrateReading: calibrated sec, TomTom sec_raw; stretches, jams and raw fields untouched', () => {
  const reading = {
    t: '2026-12-09T18:40',
    sec: 900,
    free_sec: 400,
    typical_sec: 600,
    distance_m: 4000,
    segs: [[0, 0.4, 72], [0.4, 0.5, 6], [0.5, 0.6, 12], [0.6, 1, 72]],
    jams: [[0.4, 0.5, 700, 6, 4]],
  };
  const copy = structuredClone(reading);
  for (const [cal, sec] of [[CAL, 1400], [stub({ 'mandai_to_shell_jb|2026-12-09T18:40': 800 }), 800], [null, 900], [stub({}), 900]]) {
    const out = calibrateReading('mandai_to_shell_jb', reading, cal);
    assert.equal(out.sec, sec);
    assert.equal(out.sec_raw, 900);
    // Calibration changes the time a user sees, never the colours: TomTom's stretches as sent.
    assert.deepEqual({ ...out, sec: 900, sec_raw: undefined }, { ...reading, sec_raw: undefined });
  }
  assert.deepEqual(reading, copy, 'input not changed');
  assert.equal(calibrateReading('mandai_to_shell_jb', null), null);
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
