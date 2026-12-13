import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FEATURES, FORMAT, adjustMinutes, checkModel, featureRow, predictRoute } from '../gbm.js';
import { CALIBRATION_COLUMNS, annotateRows, calibratedSec, calibrationInfo, gridBin, makeCalibrator } from '../calibration.js';

// Written by services/tomtomcal/make_gbm_fixture.py: a small model in the real export format, sklearn's own
// predictions for its check rows, and what tomtom_to_google.predict_one returns for TomTom rows as BigQuery gives them.
const MODEL = JSON.parse(readFileSync(new URL('./fixtures/tt2g-model.json', import.meta.url), 'utf8'));

test('fixture is the exported format with the same features as gbm.js', () => {
  assert.equal(MODEL.format, FORMAT);
  assert.deepEqual(MODEL.features, FEATURES);
  assert.deepEqual(Object.keys(MODEL.routes).sort(), ['jb_to_woodlands', 'mandai_to_shell_jb']);
});

test('predictRoute reproduces sklearn on every check row (missing lags included)', () => {
  let withMissing = 0;
  for (const [id, route] of Object.entries(MODEL.routes)) {
    for (const c of route.checks) {
      if (c.x.includes(null)) withMissing++;
      assert.ok(Math.abs(predictRoute(route, c.x) - c.y) < 1e-9, `${id} ${JSON.stringify(c)}`);
    }
  }
  assert.ok(withMissing > 0, 'the fixture has rows with missing lags');
  assert.deepEqual(checkModel(MODEL), []);
});

test('predictRoute: numeric, missing and categorical splits', () => {
  const route = {
    baseline: 10,
    trees: [
      [[0, 5, 1, 1, 2], [1], [2]], // x0 <= 5 or missing -> +1, else +2
      [[2, [5, 6], 0, 1, 2, [0, 1, 2, 3, 4, 5, 6]], [100], [200]], // weekend left; unseen or missing -> right
    ],
  };
  assert.equal(predictRoute(route, [4, 0, 5]), 10 + 1 + 100);
  assert.equal(predictRoute(route, [6, 0, 1]), 10 + 2 + 200);
  assert.equal(predictRoute(route, [null, 0, NaN]), 10 + 1 + 200);
  assert.equal(predictRoute(route, [5, 0, 9]), 10 + 1 + 200); // 9: never seen, so as missing (right)
});

test('checkModel refuses a wrong format, other features, or trees that do not match their checks', () => {
  assert.match(checkModel(null)[0], /format/);
  assert.match(checkModel({ ...MODEL, features: ['tt_lag0'] })[0], /features/);
  assert.match(checkModel({ ...MODEL, hod: MODEL.hod.slice(1) })[0], /hod/);
  const route = MODEL.routes.jb_to_woodlands;
  const broken = { ...MODEL, routes: { ...MODEL.routes, jb_to_woodlands: { ...route, baseline: route.baseline + 0.5 } } };
  assert.match(checkModel(broken).join(), /jb_to_woodlands: \d+ of \d+ check rows differ/);
  const noChecks = { ...MODEL, routes: { jb_to_woodlands: { ...route, checks: [] } } };
  assert.match(checkModel(noChecks).join(), /no check rows/);
});

test('featureRow: hour on a 24 h circle, dow 0 = Monday, missing lags as NaN', () => {
  const x = featureRow([30, null, 28, NaN, 1, 2, 3, 4, 5], '2026-12-09T18:40'); // Wednesday
  assert.equal(x.length, FEATURES.length);
  assert.ok(Number.isNaN(x[1]) && Number.isNaN(x[3]));
  const h = 18 + 40 / 60;
  assert.equal(x[9], Math.sin(2 * Math.PI * h / 24));
  assert.equal(x[10], Math.cos(2 * Math.PI * h / 24));
  assert.equal(x[11], 2);
  assert.equal(featureRow(Array(9).fill(1), '2026-12-13T00:00')[11], 6); // Sunday
  // With the model's table, its doubles (training's), not Math.sin's: they differ by 1 ulp at 16:00.
  const at16 = featureRow(Array(9).fill(1), '2026-12-09T16:00', MODEL.hod);
  assert.deepEqual(at16.slice(9, 11), MODEL.hod[48]);
  assert.equal(MODEL.hod[48][0], -0.8660254037844384, 'numpy\'s sin(4 pi / 3)');
  assert.notEqual(Math.sin(2 * Math.PI * 16 / 24), MODEL.hod[48][0], 'why the table exists');
  assert.equal(featureRow(Array(9).fill(1), '2026-12-14T00:00')[11], 0); // Monday
});

test('gridBin: floored to 10 minutes, only :00, :20 and :40', () => {
  assert.equal(gridBin('2026-12-09T18:40'), '2026-12-09T18:40');
  assert.equal(gridBin('2026-12-09T18:49'), '2026-12-09T18:40');
  assert.equal(gridBin('2026-12-09T18:31'), null);
  assert.equal(gridBin('2026-12-09T18:50'), null);
  assert.equal(gridBin('nope'), null);
});

test('makeCalibrator matches tomtom_to_google.predict_one on every live case', () => {
  assert.ok(MODEL.live_cases.length >= 8);
  for (const c of MODEL.live_cases) {
    const cal = makeCalibrator(MODEL, c.rows);
    assert.equal(cal.sec(c.route_id, c.t), c.expected_sec, c.name);
  }
  // The cases tell the inputs apart, so a lag, bin or day handled wrongly would show.
  const got = MODEL.live_cases.map((c) => c.expected_sec).filter((v) => v != null);
  assert.ok(new Set(got).size >= got.length - 1, JSON.stringify(got));
});

test('calibratedSec: the model where it has an estimate, TomTom\'s own otherwise', () => {
  const c = MODEL.live_cases[0];
  const cal = makeCalibrator(MODEL, c.rows);
  const tomtom = c.rows[c.rows.length - 1].sec;
  assert.equal(calibratedSec(c.route_id, tomtom, c.t, cal), c.expected_sec);
  assert.equal(calibratedSec(c.route_id, tomtom, c.t, null), tomtom); // no model loaded
  assert.equal(calibratedSec('tuas_sg_to_my', 700, c.t, cal), 700); // no model for the route
  assert.equal(calibratedSec(c.route_id, 700, '2026-12-09T18:30', cal), 700); // off the grid
  assert.equal(calibratedSec(c.route_id, null, c.t, cal), null);
  assert.equal(makeCalibrator(null, c.rows), null);
});

test('annotateRows: calibrated_sec and calibration_id on real readings the model covers, raw columns untouched', () => {
  const c = MODEL.live_cases[0]; // full 3-hour window, newest reading at 18:40
  const history = c.rows.slice(0, -1);
  const newest = c.rows[c.rows.length - 1];
  const base = { observed_at_sgt: `${newest.t}:04`, status: 'OK', duration_in_traffic_sec: newest.sec, distance_m: newest.distance_m };
  const rows = [
    { ...base, route_id: c.route_id },
    { ...base, route_id: 'tuas_sg_to_my' }, // no model for Tuas
    { ...base, route_id: 'jb_to_woodlands', status: 'HTTP_500', duration_in_traffic_sec: null },
  ];
  const out = annotateRows(rows, history, MODEL);
  assert.equal(out[0].calibrated_sec, c.expected_sec, 'the value the snapshot shows for this reading');
  assert.equal(out[0].calibration_id, MODEL.id);
  assert.equal(out[0].duration_in_traffic_sec, newest.sec, 'raw time unchanged');
  assert.deepEqual([out[1].calibrated_sec, out[1].calibration_id], [null, null]);
  assert.deepEqual([out[2].calibrated_sec, out[2].calibration_id], [null, null]);
  assert.equal(rows[0].calibrated_sec, undefined, 'input not changed');
  // No model (calibration off, or no history): the columns are there, null.
  assert.deepEqual(annotateRows(rows, history, null).map((r) => r.calibrated_sec), [null, null, null]);
  assert.deepEqual(CALIBRATION_COLUMNS, ['calibrated_sec', 'calibration_id']);
});

// The weekend-evening correction (tomtomcal/adjust.py). The same times and answers are in tomtomcal's
// tests/test_adjust.py, so Python and Node agree on which bins a window covers.
const WEEKEND_EVENING = { route: 'jb_to_woodlands', evenings: [5, 6], from: '20:00', to: '01:00', add_min: 4.39 };
const WINDOW_CASES = [
  ['2026-12-12T19:40', false], // Saturday, before 20:00
  ['2026-12-12T20:00', true], // Saturday evening
  ['2026-12-13T00:40', true], // Sunday 00:40: still Saturday's evening
  ['2026-12-13T01:00', false], // Sunday 01:00: ended
  ['2026-12-13T23:40', true], // Sunday evening
  ['2026-12-14T00:40', true], // Monday 00:40: Sunday's evening
  ['2026-12-14T20:00', false], // Monday evening
  ['2026-12-11T23:00', false], // Friday evening
  ['2026-12-12T00:20', false], // Saturday 00:20 belongs to Friday's evening
];

test('adjustMinutes: Saturday and Sunday evenings 20:00 to 01:00, that route only', () => {
  for (const [t, inside] of WINDOW_CASES) {
    assert.equal(adjustMinutes([WEEKEND_EVENING], 'jb_to_woodlands', t), inside ? 4.39 : 0, t);
    assert.equal(adjustMinutes([WEEKEND_EVENING], 'mandai_to_shell_jb', t), 0, t);
  }
  assert.equal(adjustMinutes(undefined, 'jb_to_woodlands', '2026-12-12T20:00'), 0);
  assert.equal(adjustMinutes([WEEKEND_EVENING], 'jb_to_woodlands', 'nope'), 0);
  const sameDay = { ...WEEKEND_EVENING, from: '07:00', to: '09:00', evenings: [0] };
  assert.equal(adjustMinutes([sameDay], 'jb_to_woodlands', '2026-12-14T08:40'), 4.39); // Monday morning
  assert.equal(adjustMinutes([sameDay], 'jb_to_woodlands', '2026-12-14T09:00'), 0);
});

test('checkModel refuses unusable corrections, and a model without any is fine', () => {
  assert.deepEqual(checkModel({ ...MODEL, adjust: [WEEKEND_EVENING] }), []);
  for (const bad of [{ ...WEEKEND_EVENING, route: 'tuas_sg_to_my' }, { ...WEEKEND_EVENING, evenings: [7] },
    { ...WEEKEND_EVENING, from: '8pm' }, { ...WEEKEND_EVENING, to: '20:00' }, { ...WEEKEND_EVENING, add_min: 40 },
    { ...WEEKEND_EVENING, add_min: 'x' }]) {
    assert.match(checkModel({ ...MODEL, adjust: [bad] }).join(), /adjust/, JSON.stringify(bad));
  }
  assert.match(checkModel({ ...MODEL, adjust: {} }).join(), /adjust is not a list/);
});

test('makeCalibrator adds the correction in the window only, after the trees', () => {
  const adjusted = { ...MODEL, adjust: [WEEKEND_EVENING] };
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const t = new Date(Date.parse('2026-12-12T16:00:00Z') + i * 20 * 60000).toISOString().slice(0, 16);
    rows.push({ route_id: 'jb_to_woodlands', t, sec: 1800 + 60 * (i % 5), distance_m: 6600 });
    rows.push({ route_id: 'mandai_to_shell_jb', t, sec: 1500, distance_m: 7200 });
  }
  const plain = makeCalibrator(MODEL, rows), fixed = makeCalibrator(adjusted, rows);
  let inside = 0;
  for (const { route_id: id, t } of rows) {
    const a = plain.sec(id, t), b = fixed.sec(id, t);
    const add = adjustMinutes(adjusted.adjust, id, t);
    if (add) inside++;
    // Both round the minutes to 0.1 before seconds, so the difference is 4.39 min within one rounding step.
    assert.ok(Math.abs(b - a - add * 60) <= 6, `${id} ${t}: ${a} -> ${b}`);
    if (!add) assert.equal(b, a, `${id} ${t}`);
  }
  assert.ok(inside >= 10);
  assert.deepEqual(calibrationInfo(fixed).adjust, [WEEKEND_EVENING]);
  assert.equal(calibrationInfo(plain).adjust, undefined);
});

test('the bundled model carries the weekend-evening correction for JB to SG', () => {
  const bundled = JSON.parse(readFileSync(new URL('../models/tomtom-to-google.json', import.meta.url), 'utf8'));
  assert.deepEqual(checkModel(bundled), []);
  assert.deepEqual(bundled.adjust.map((a) => [a.route, a.evenings, a.from, a.to]), [['jb_to_woodlands', [5, 6], '20:00', '01:00']]);
  assert.ok(bundled.adjust[0].add_min > 0 && bundled.adjust[0].add_min < 10);
});
