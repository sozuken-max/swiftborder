import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FEATURES, FORMAT, checkModel, featureRow, predictRoute } from '../gbm.js';
import { CALIBRATION_COLUMNS, annotateRows, calibratedSec, gridBin, makeCalibrator } from '../calibration.js';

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

test('gridBin: floored to 10 minutes, every 10-minute bin (1.19.0), or only a coarser grid when asked', () => {
  assert.equal(gridBin('2026-12-09T18:40'), '2026-12-09T18:40');
  assert.equal(gridBin('2026-12-09T18:49'), '2026-12-09T18:40');
  assert.equal(gridBin('2026-12-09T18:31'), '2026-12-09T18:30');
  assert.equal(gridBin('2026-12-09T18:50'), '2026-12-09T18:50');
  assert.equal(gridBin('2026-12-09T18:50', 20), null);
  assert.equal(gridBin('nope'), null);
});

const shift = (t, min) => new Date(Date.parse(`${t}:00Z`) + min * 60000).toISOString().slice(0, 16);

test('makeCalibrator: a :10, :30 or :50 reading is estimated from its own history, 20, 40 ... minutes back', () => {
  const c = MODEL.live_cases[0]; // full 3-hour window on :00/:20/:40, newest at 18:40
  // TomTom every 10 minutes: the same readings, plus readings 10 minutes later that are 5 minutes longer.
  const late = c.rows.map((r) => ({ ...r, t: shift(r.t, 10), sec: r.sec + 300 }));
  const both = [...c.rows, ...late].sort((a, b) => a.t.localeCompare(b.t));
  const t50 = shift(c.t, 10);
  const cal = makeCalibrator(MODEL, both);
  // The :00/:20/:40 estimate is the one it always was: the readings between do not leak into its lags.
  assert.equal(cal.sec(c.route_id, c.t), c.expected_sec);
  // The :50 estimate reads only :50, :30, :10 ...: the same as a calibrator that never saw the other phase.
  const own = makeCalibrator(MODEL, late).sec(c.route_id, t50);
  assert.equal(cal.sec(c.route_id, t50), own);
  const lags = Array.from({ length: 9 }, (_, k) => late.find((r) => r.t === shift(t50, -20 * k)).sec / 60);
  const expect = predictRoute(MODEL.routes[c.route_id], featureRow(lags, t50, MODEL.hod, 20));
  assert.equal(own, Math.round(Math.round(expect * 10) * 6));
  assert.notEqual(own, c.expected_sec, 'a different reading, a different estimate');
  // The first :50 reading after TomTom goes to 10 minutes: no history in its phase yet, still an estimate.
  const first = makeCalibrator(MODEL, [...c.rows, late[late.length - 1]]).sec(c.route_id, t50);
  assert.ok(Number.isInteger(first) && first > 0, String(first));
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
  assert.equal(calibratedSec(c.route_id, 700, '2026-12-09T18:30', cal), 700); // no TomTom reading in that bin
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
