import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARRY_TAG, carryForward, parseInterval, insertWithFallback, ensureColumns } from '../carry.js';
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
