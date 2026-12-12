// Where the TomTom -> Google model comes from on each run. Pure: storage calls are passed in, so tests need no
// Google client.
//
// The service never trains. It ships with a trained model, models/tomtom-to-google.json (the first calibration:
// services/tomtomcal/runs/), so calibration works with no job, bucket object or schedule. Retraining is a separate,
// optional step (services/tomtomcal/job.py, run by hand) that uploads latest.json to the bucket; when
// CALIBRATION_MODEL_URI names that object, a run uses it and falls back to the bundled model while it is missing or
// unusable.
//
// CALIBRATION_MODEL_URI:
//   bundled        the shipped model only
//   gs://b/object  that object if present and valid (re-downloaded only when its generation changes), else the
//                  last good download, else the bundled model
//   off            no calibration: TomTom's own times

import { checkModel } from './gbm.js';

export function parseModelUri(uri) {
  if (uri === 'bundled' || uri === 'off') return { kind: uri };
  const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(uri || '');
  if (!m) throw new Error(`CALIBRATION_MODEL_URI must be bundled, off or gs://bucket/object (${uri})`);
  return { kind: 'gs', bucket: m[1], object: m[2] };
}

// A model file's text -> the parsed model, or throws with what checkModel found.
export function parseModel(text, label) {
  const doc = JSON.parse(text);
  const problems = checkModel(doc);
  if (problems.length) throw new Error(`model ${doc?.id ?? label} refused: ${problems.join('; ')}`.slice(0, 500));
  return doc;
}

// load() -> { doc, source, error }: doc is the model to use (null when off), source says which ('bundled', the
// gs:// URI, or 'off'), error is why the bucket copy was not used (null if it was, or was not asked for).
//   getGeneration() -> the object's generation (throws if missing); download() -> its text
export function makeModelLoader({ uri, bundled, getGeneration, download, log = () => {} }) {
  const where = parseModelUri(uri);
  let cache = { generation: null, doc: null };
  let lastError = null;
  return async function load() {
    if (where.kind === 'off') return { doc: null, source: 'off', error: null };
    if (where.kind === 'bundled') return { doc: bundled, source: 'bundled', error: null };
    let error = null;
    try {
      const generation = String(await getGeneration());
      if (generation !== cache.generation) {
        const doc = parseModel(await download(), uri);
        cache = { generation, doc };
        log(`[calibration] loaded ${doc.id} from ${uri} (generation ${generation})`);
      }
    } catch (err) {
      error = String(err?.message || err).slice(0, 500);
    }
    // Say it once, not every 20 minutes while the object is missing.
    if (error && error !== lastError) log(`[calibration] ${uri} not used (${cache.doc ? `keeping ${cache.doc.id}` : 'bundled model'}): ${error}`);
    lastError = error;
    if (cache.doc) return { doc: cache.doc, source: uri, error };
    return { doc: bundled, source: 'bundled', error };
  };
}
