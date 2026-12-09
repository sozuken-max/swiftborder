import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODELS, calibratedSec, calibratePoint, calibrateReading, coefficients } from '../calibration.js';
import { routesFor } from '../routes.js';

test('every TomTom route has a model covering all 24 hours, weekday and weekend', () => {
  for (const r of routesFor('tomtom')) {
    const bands = MODELS[r.route_id];
    assert.ok(bands, r.route_id);
    assert.equal(bands[0].from, 0);
    assert.equal(bands[bands.length - 1].to, 24);
    for (let k = 1; k < bands.length; k++) assert.equal(bands[k].from, bands[k - 1].to, r.route_id);
    for (const b of bands) assert.ok(b.weekday.length === 2 && b.weekend.length === 2);
  }
});

test('coefficients: SGT band and weekend from the time string', () => {
  assert.deepEqual(coefficients('jb_to_woodlands', '2026-12-09T07:40'), [28.049, 0.9229]); // Wednesday am
  assert.deepEqual(coefficients('jb_to_woodlands', '2026-12-12T07:40'), [16.421, 0.9229]); // Saturday am
  assert.deepEqual(coefficients('jb_to_woodlands', '2026-12-13T19:59'), [50.553, 0.7439]); // Sunday pm
  assert.deepEqual(coefficients('jb_to_woodlands', '2026-12-13T20:00'), [18.434, 0.9217]); // Sunday late
  assert.equal(coefficients('jb_to_woodlands', 'not a time'), null);
  assert.equal(coefficients('woodlands_google', '2026-12-09T07:40'), null);
});

test('calibratedSec: a + b x TomTom minutes, whole seconds, never below TomTom, unknown kept', () => {
  assert.equal(calibratedSec('mandai_to_shell_jb', 1800, '2026-12-09T19:00'), Math.round(1800 * 1.8797));
  assert.equal(calibratedSec('jb_to_woodlands', 2400, '2026-12-09T07:40'), Math.round((28.049 + 0.9229 * 40) * 60));
  // A long TomTom time where the line falls under it: TomTom's own time wins.
  assert.equal(calibratedSec('tuas_my_to_sg', 6000, '2026-12-09T03:00'), 6000);
  assert.equal(calibratedSec('not_a_route', 600, '2026-12-09T03:00'), 600);
  assert.equal(calibratedSec('jb_to_woodlands', null, '2026-12-09T03:00'), null);
  assert.equal(calibratedSec('jb_to_woodlands', 600, null), 600);
});

test('calibrateReading: time up by k, every speed down by k, stretches still add up', () => {
  const metres = 4448;
  const reading = {
    t: '2026-12-09T18:40',
    sec: 900,
    free_sec: 400,
    typical_sec: 600,
    distance_m: metres,
    segs: [[0, 0.5, 80.06], [0.5, 1, 10.01]],
    jams: [[0.5, 1, 700, 10, 4], [0.2, 0.3, 50, null, 1]],
  };
  const out = calibrateReading('mandai_to_shell_jb', reading);
  const k = out.sec / 900;
  assert.equal(out.sec_raw, 900);
  assert.equal(out.sec, Math.round(900 * 1.8797));
  assert.equal(out.free_sec, 400); // raw
  assert.equal(out.typical_sec, 600); // raw
  assert.deepEqual(out.segs.map((s) => s.slice(0, 2)), [[0, 0.5], [0.5, 1]]);
  for (let i = 0; i < 2; i++) assert.ok(Math.abs(out.segs[i][2] - reading.segs[i][2] / k) < 0.01);
  const sum = (segs) => segs.reduce((n, [a, b, kmh]) => n + ((b - a) * metres) / (kmh / 3.6), 0);
  assert.ok(Math.abs(sum(out.segs) - k * sum(reading.segs)) < 2, `${sum(out.segs)} vs ${k * sum(reading.segs)}`);
  assert.equal(out.jams[0][2], 700); // delay stays raw
  assert.ok(Math.abs(out.jams[0][3] - 10 / k) < 0.01);
  assert.equal(out.jams[1][3], null);
  assert.equal(reading.sec, 900, 'input not changed');
  assert.equal(calibrateReading('mandai_to_shell_jb', null), null);
});

test('calibratePoint: calibrated time and speed, TomTom time appended', () => {
  const [t, sec, kmh, interp, raw] = calibratePoint('mandai_to_shell_jb', ['2026-12-09T18:40', 900, 28, true]);
  assert.equal(t, '2026-12-09T18:40');
  assert.equal(sec, Math.round(900 * 1.8797));
  assert.ok(Math.abs(kmh - (28 * 900) / sec) < 0.01);
  assert.equal(interp, true);
  assert.equal(raw, 900);
  assert.deepEqual(calibratePoint('mandai_to_shell_jb', ['2026-12-09T18:40', null, null, false]), ['2026-12-09T18:40', null, null, false, null]);
});
