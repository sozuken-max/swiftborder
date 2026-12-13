import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CARRY_TAG, carryForward, checkCadence, ensureColumns, insertWithFallback, isDue, parseEvery, parseInterval, readingInterval, slotMinute,
} from '../carry.js';
import { readFileSync } from 'node:fs';

const ok = {
  observed_at: '2026-10-24T04:00:03.000Z',
  observed_at_sgt: '2026-10-24T12:00:03',
  observed_date_sgt: '2026-10-24',
  route_id: 'jb_to_woodlands',
  direction: 'MY_TO_SG',
  status: 'OK',
  duration_in_traffic_sec: 1500,
  speed_kmh: 20.5,
  error_message: null,
};

test('20-min runs fill the skipped 10-min bin with the same reading', () => {
  const out = carryForward([ok], 20);
  assert.equal(out.length, 1);
  assert.equal(out[0].observed_at, '2026-10-24T04:10:03.000Z');
  assert.equal(out[0].observed_at_sgt, '2026-10-24T12:10:03');
  assert.equal(out[0].duration_in_traffic_sec, 1500);
  assert.equal(out[0].status, 'OK');
  assert.ok(out[0].error_message.startsWith(CARRY_TAG));
  assert.equal(ok.error_message, null); // input untouched
});

test('10-min runs add nothing; 30-min runs fill two bins', () => {
  assert.deepEqual(carryForward([ok], 10), []);
  assert.deepEqual(
    carryForward([ok], 30).map((r) => r.observed_at),
    ['2026-10-24T04:10:03.000Z', '2026-10-24T04:20:03.000Z']
  );
});

test('failed rows are not carried', () => {
  assert.deepEqual(carryForward([{ ...ok, status: 'ZERO_RESULTS' }], 20), []);
});

test('carried rows cross SGT midnight', () => {
  const late = { ...ok, observed_at: '2026-10-24T15:55:00.000Z' };
  assert.equal(carryForward([late], 20)[0].observed_date_sgt, '2026-10-25');
});

test('interval defaults to 20 and must be a multiple of 10', () => {
  assert.equal(parseInterval(undefined), 20);
  assert.equal(parseInterval('10'), 10);
  for (const bad of ['5', '15', '0', 'x']) assert.throws(() => parseInterval(bad));
});

test('parseEvery: a provider cadence is a multiple of 10 that divides the day, with a default', () => {
  assert.equal(parseEvery('GMAPS_EVERY_MIN', undefined, 20), 20);
  assert.equal(parseEvery('GMAPS_EVERY_MIN', '', 20), 20);
  assert.equal(parseEvery('TOMTOM_EVERY_MIN', '10', 20), 10);
  assert.equal(parseEvery('X', '60', 20), 60);
  for (const bad of ['5', '15', '0', '70', 'x', '-10']) assert.throws(() => parseEvery('X', bad, 20), /X must be/);
});

test('slotMinute and isDue: the SGT 10-minute slot a run is in, and whether a provider reads on it', () => {
  assert.equal(slotMinute(new Date('2026-12-13T16:00:01Z')), 0); // 00:00 SGT
  assert.equal(slotMinute(new Date('2026-12-13T16:19:59Z')), 10);
  assert.equal(slotMinute(new Date('2026-12-13T15:59:30Z')), 1430); // 23:50 SGT
  // Scheduler every 20 min (:00, :20, :40): both providers read every run, as before 1.19.0.
  for (const t of ['16:00:02', '16:20:03', '16:40:01', '17:00:00']) {
    const at = new Date(`2026-12-13T${t}Z`);
    assert.ok(isDue(at, 20, 20) && isDue(at, 10, 20), t);
  }
  // Scheduler every 10 min: Google on :00, :20, :40 only, TomTom every run.
  for (const t of ['16:10:02', '16:30:03', '16:50:01']) {
    const at = new Date(`2026-12-13T${t}Z`);
    assert.ok(!isDue(at, 20, 10) && isDue(at, 10, 10), t);
  }
  for (const t of ['16:00:02', '16:20:03', '16:40:01']) assert.ok(isDue(new Date(`2026-12-13T${t}Z`), 20, 10), t);
  assert.equal(isDue(new Date('2026-12-13T16:10:02Z'), 20), false, 'the tick defaults to 10');
});

test('isDue: a 20-minute scheduler calls Google on every run, whichever minutes it lands on (late and hand-made runs too)', () => {
  // Ticks on :10, :30, :50 SGT (a 10-50/20 schedule, or a time zone half an hour off): Google is not starved.
  for (const t of ['16:10:02', '16:30:03', '16:50:01', '16:15:00', '16:10:30']) {
    assert.ok(isDue(new Date(`2026-12-13T${t}Z`), 20, 20), t);
  }
  // Scheduler every 10 on 5-55/10: one Google run in each 20 minutes, at :05, :25, :45.
  const at = (m) => new Date(Date.UTC(2026, 11, 13, 16, m, 2));
  assert.deepEqual([5, 15, 25, 35, 45, 55].filter((m) => isDue(at(m), 20, 10)), [5, 25, 45]);
  // An hourly provider on a 20-minute scheduler: one run an hour, in either phase.
  assert.deepEqual([0, 20, 40, 60, 80, 100].filter((m) => isDue(at(m), 60, 20)), [0, 60]);
  assert.deepEqual([10, 30, 50, 70, 90, 110].filter((m) => isDue(at(m), 60, 20)), [10, 70]);
  // Trusts the tick: scheduler every 10 with FETCH_INTERVAL_MIN still 20 calls Google every run.
  assert.ok(isDue(at(10), 20, 20) && isDue(at(20), 20, 20));
});

test('checkCadence: a cadence and the tick must divide one another', () => {
  for (const [every, tick] of [[20, 10], [20, 20], [10, 20], [10, 10], [60, 20], [10, 30]]) {
    assert.equal(checkCadence('GMAPS_EVERY_MIN', every, tick), every);
  }
  for (const [every, tick] of [[20, 30], [30, 20], [40, 30]]) {
    assert.throws(() => checkCadence('GMAPS_EVERY_MIN', every, tick), /GMAPS_EVERY_MIN \(\d+\) and FETCH_INTERVAL_MIN/);
  }
});

test('readingInterval: how far apart a provider\'s readings land for a cadence and a scheduler tick', () => {
  assert.equal(readingInterval(20, 20), 20); // today: both providers, scheduler every 20
  assert.equal(readingInterval(10, 20), 20); // TomTom set to 10 before the scheduler changes: still every 20
  assert.equal(readingInterval(20, 10), 20); // Google after the scheduler goes to 10
  assert.equal(readingInterval(10, 10), 10); // TomTom after
  assert.equal(readingInterval(30, 20), 60);
  // The carried copies that follow: one for a 20-minute reading, none for a 10-minute one.
  assert.equal(carryForward([ok], readingInterval(20, 10)).length, 1);
  assert.equal(carryForward([ok], readingInterval(10, 10)).length, 0);
});

test('carried copies leave out the columns they are told to drop', () => {
  const full = { ...ok, points_status: 'OK', points: [{ i: 0 }], traffic: [{ start_i: 0 }] };
  const [copy] = carryForward([full], 20, ['points_status', 'points', 'traffic']);
  assert.equal(copy.duration_in_traffic_sec, ok.duration_in_traffic_sec);
  assert.equal('points' in copy, false);
  assert.equal('traffic' in copy, false);
  assert.equal(full.points.length, 1); // the real row keeps them
});

const rejected = (fields) => Object.assign(new Error('PartialFailureError'), {
  errors: [{ row: {}, errors: fields.map((f) => ({ reason: 'invalid', message: `no such field: ${f}.` })) }],
});

test('insertWithFallback: drops only the columns the table lacks, one retry each, never the readings', async () => {
  const has = new Set(['route_id', 'points', 'calibrated_sec']); // calibration_id not added yet
  const seen = [];
  const insert = async (batch) => {
    seen.push(Object.keys(batch[0]));
    const missing = Object.keys(batch[0]).filter((k) => !has.has(k));
    if (missing.length) throw rejected(missing.slice(0, 1)); // BigQuery may name one field at a time
  };
  const rows = [{ route_id: 'a', points: [], calibrated_sec: 1, calibration_id: 'm' }];
  const warnings = [];
  const dropped = await insertWithFallback(insert, rows, ['points', 'calibrated_sec', 'calibration_id'], (w) => warnings.push(w));
  assert.deepEqual(dropped, ['calibration_id']);
  assert.deepEqual(seen.at(-1), ['route_id', 'points', 'calibrated_sec'], 'raw route data kept');
  assert.equal(warnings.length, 1);

  has.delete('calibrated_sec');
  assert.deepEqual(await insertWithFallback(insert, rows, ['points', 'calibrated_sec', 'calibration_id']), ['calibrated_sec', 'calibration_id']);
  assert.deepEqual(await insertWithFallback(async () => {}, rows, ['points']), []);
});

test('insertWithFallback: other errors, or a missing required column, still throw', async () => {
  const rows = [{ route_id: 'a' }];
  await assert.rejects(insertWithFallback(async () => { throw new Error('quota'); }, rows, ['points']), /quota/);
  await assert.rejects(insertWithFallback(async () => { throw rejected(['route_id']); }, rows, []), /PartialFailure/);
  // Named field is not optional: all optional ones are dropped once, then it gives up.
  let n = 0;
  await assert.rejects(insertWithFallback(async () => { n++; throw rejected(['route_id']); }, rows, ['points']), /PartialFailure/);
  assert.equal(n, 2);
});

const CAL_FIELDS = JSON.parse(readFileSync(new URL('../bq/travel_times_tomtom_calibration_columns.json', import.meta.url), 'utf8'));
const fakeTable = (names) => {
  const calls = [];
  const fields = names.map((name) => ({ name, type: 'STRING', mode: 'NULLABLE', description: `kept ${name}` }));
  return {
    calls,
    getMetadata: async () => [{ schema: { fields } }],
    setMetadata: async (m) => { calls.push(m); },
  };
};

test('ensureColumns: adds only the missing calibrated columns and keeps every existing one as it is', async () => {
  const t = fakeTable(['route_id', 'duration_in_traffic_sec', 'calibration_id']);
  const added = await ensureColumns(t, CAL_FIELDS);
  assert.deepEqual(added, ['calibrated_sec']);
  assert.equal(t.calls.length, 1);
  const names = t.calls[0].schema.fields.map((f) => f.name);
  assert.deepEqual(names, ['route_id', 'duration_in_traffic_sec', 'calibration_id', 'calibrated_sec']);
  assert.equal(t.calls[0].schema.fields[0].description, 'kept route_id');
  assert.equal(t.calls[0].schema.fields[3].type, 'INTEGER');
});

test('ensureColumns: no schema call when the table already has the columns', async () => {
  const t = fakeTable(['route_id', 'CALIBRATED_SEC', 'calibration_id']);
  assert.deepEqual(await ensureColumns(t, CAL_FIELDS), []);
  assert.equal(t.calls.length, 0);
});

test('ensureColumns: refuses to add a REQUIRED column (it would break every existing row)', async () => {
  const t = fakeTable(['route_id']);
  await assert.rejects(ensureColumns(t, [{ name: 'x', type: 'STRING', mode: 'REQUIRED' }]), /NULLABLE/);
  assert.equal(t.calls.length, 0);
});

test('the calibrated columns schema file is nullable only', () => {
  assert.deepEqual(CAL_FIELDS.map((f) => [f.name, f.mode]), [['calibrated_sec', 'NULLABLE'], ['calibration_id', 'NULLABLE']]);
});
