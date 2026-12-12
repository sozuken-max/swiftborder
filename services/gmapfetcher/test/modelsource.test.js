import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkModel } from '../gbm.js';
import { makeModelLoader, parseModel, parseModelUri } from '../modelsource.js';

const FIXTURE_TEXT = readFileSync(new URL('./fixtures/tt2g-model.json', import.meta.url), 'utf8');
const BUNDLED_TEXT = readFileSync(new URL('../models/tomtom-to-google.json', import.meta.url), 'utf8');

test('the bundled model is a complete, checked TomTom -> Google model with its walk-forward MAE', () => {
  const m = parseModel(BUNDLED_TEXT, 'bundled');
  assert.deepEqual(checkModel(m), []);
  assert.deepEqual(Object.keys(m.routes).sort(), ['jb_to_woodlands', 'mandai_to_shell_jb']);
  for (const r of Object.values(m.routes)) {
    assert.equal(r.trees.length, 300);
    assert.ok(r.n_train >= 1000 && r.trained_until, JSON.stringify({ n: r.n_train, until: r.trained_until }));
  }
  for (const dir of ['JB to SG', 'SG to JB']) {
    const e = m.evaluation.mean[dir];
    assert.ok(e.mae_model < e.mae_raw_tomtom, dir);
  }
});

test('parseModelUri: bundled, off or gs://bucket/object', () => {
  assert.deepEqual(parseModelUri('bundled'), { kind: 'bundled' });
  assert.deepEqual(parseModelUri('off'), { kind: 'off' });
  assert.deepEqual(parseModelUri('gs://swiftborder-public/models/tomtom-to-google/latest.json'),
    { kind: 'gs', bucket: 'swiftborder-public', object: 'models/tomtom-to-google/latest.json' });
  assert.throws(() => parseModelUri('https://x/y.json'), /CALIBRATION_MODEL_URI/);
  assert.throws(() => parseModelUri(''), /CALIBRATION_MODEL_URI/);
});

const BUNDLED = { id: 'bundled-model' };
const URI = 'gs://swiftborder-public/models/tomtom-to-google/latest.json';

function fakeStorage() {
  const s = { generation: null, text: null, downloads: 0, logs: [] };
  s.loader = makeModelLoader({
    uri: URI,
    bundled: BUNDLED,
    getGeneration: async () => {
      if (s.generation == null) throw new Error('No such object');
      return s.generation;
    },
    download: async () => { s.downloads++; return s.text; },
    log: (m) => s.logs.push(m),
  });
  return s;
}

test('bundled and off need no storage', async () => {
  const none = () => { throw new Error('storage called'); };
  const b = makeModelLoader({ uri: 'bundled', bundled: BUNDLED, getGeneration: none, download: none });
  assert.deepEqual(await b(), { doc: BUNDLED, source: 'bundled', error: null });
  const off = makeModelLoader({ uri: 'off', bundled: BUNDLED, getGeneration: none, download: none });
  assert.deepEqual(await off(), { doc: null, source: 'off', error: null });
});

test('gs: missing object -> bundled model, said once; then the uploaded model, downloaded once per generation', async () => {
  const s = fakeStorage();
  let r = await s.loader();
  assert.equal(r.doc, BUNDLED);
  assert.equal(r.source, 'bundled');
  assert.match(r.error, /No such object/);
  await s.loader();
  assert.equal(s.logs.length, 1, 'a missing object is logged once, not every run');

  s.generation = '1';
  s.text = FIXTURE_TEXT;
  r = await s.loader();
  assert.equal(r.doc.id, 'fixture-synthetic');
  assert.equal(r.source, URI);
  assert.equal(r.error, null);
  await s.loader();
  assert.equal(s.downloads, 1, 'same generation: no new download');

  s.generation = '2';
  await s.loader();
  assert.equal(s.downloads, 2, 'a new generation is downloaded');
});

test('gs: a bad upload is refused and the last good model stays', async () => {
  const s = fakeStorage();
  s.generation = '1';
  s.text = FIXTURE_TEXT;
  await s.loader();
  const bad = JSON.parse(FIXTURE_TEXT);
  bad.routes.jb_to_woodlands.baseline += 1;
  s.generation = '2';
  s.text = JSON.stringify(bad);
  const r = await s.loader();
  assert.equal(r.doc.id, 'fixture-synthetic');
  assert.equal(r.doc.routes.jb_to_woodlands.baseline, JSON.parse(FIXTURE_TEXT).routes.jb_to_woodlands.baseline);
  assert.match(r.error, /refused: jb_to_woodlands: \d+ of \d+ check rows differ/);

  // Without a good download yet, a bad upload means the bundled model.
  const t = fakeStorage();
  t.generation = '1';
  t.text = '{"format":"nope"}';
  const r2 = await t.loader();
  assert.equal(r2.doc, BUNDLED);
  assert.match(r2.error, /format/);
});
