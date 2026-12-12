// The TomTom -> Google model at inference time: walks the trees the training script exported
// (services/tomtomcal/model_json.py, format "swiftborder-hgb-v1"). Pure helpers; no Google client imports.
//
// This file never trains. The model comes from models/tomtom-to-google.json (shipped) or a retrained latest.json in
// gs://swiftborder-public/models/tomtom-to-google/ (services/tomtomcal, optional, by hand); modelsource.js picks
// which, and this file runs it.
//
// A model is, per route, baseline + one leaf value per tree (sklearn HistGradientBoostingRegressor,
// loss="absolute_error"). Nodes:
//   [value]                                          leaf
//   [feature, threshold, missingLeft, left, right]   x <= threshold goes left; missing goes left if missingLeft
//   [feature, leftCats, missingLeft, left, right, knownCats]
//                                                    x in leftCats goes left, else x in knownCats goes right,
//                                                    else (missing, or never seen in training) as missing
// Missing is null or NaN. Every model file carries check rows with sklearn's own predictions: checkModel
// replays them, and a file this walk cannot reproduce is refused.

export const FORMAT = 'swiftborder-hgb-v1';
export const FEATURES = [
  'tt_lag0', 'tt_lag1', 'tt_lag2', 'tt_lag3', 'tt_lag4', 'tt_lag5', 'tt_lag6', 'tt_lag7', 'tt_lag8',
  'hod_sin', 'hod_cos', 'dow',
];

const missing = (v) => v == null || Number.isNaN(v);

// One route's model, one feature row (FEATURES order) -> the model's raw prediction, minutes.
export function predictRoute(route, x) {
  let total = route.baseline;
  for (const tree of route.trees) {
    let node = tree[0];
    while (node.length > 1) {
      const [f, test, missingLeft, left, right, known] = node;
      const v = x[f];
      let goLeft;
      if (missing(v)) goLeft = Boolean(missingLeft);
      else if (Array.isArray(test)) {
        if (test.includes(v)) goLeft = true;
        else if (known.includes(v)) goLeft = false;
        else goLeft = Boolean(missingLeft);
      } else goLeft = v <= test;
      node = tree[goLeft ? left : right];
    }
    total += node[0];
  }
  return total;
}

// A model file's problems: [] if it can be used. Checks the format, the feature list, and every check row.
export function checkModel(doc, tolerance = 1e-9) {
  if (!doc || doc.format !== FORMAT) return [`format is not ${FORMAT}`];
  if (JSON.stringify(doc.features) !== JSON.stringify(FEATURES)) return ['features differ from gbm.js FEATURES'];
  const slots = (24 * 60) / (doc.step_min || 0);
  if (!Array.isArray(doc.hod) || doc.hod.length !== slots || !doc.hod.every((v) => v.length === 2 && v.every(Number.isFinite))) {
    return [`hod is not ${slots} [sin, cos] pairs`];
  }
  const problems = [];
  for (const [id, route] of Object.entries(doc.routes || {})) {
    if (!Number.isFinite(route.baseline) || !Array.isArray(route.trees) || !route.trees.length) {
      problems.push(`${id}: no trees`);
      continue;
    }
    if (!route.checks?.length) {
      problems.push(`${id}: no check rows`);
      continue;
    }
    const bad = route.checks.filter((c) => !(Math.abs(predictRoute(route, c.x) - c.y) <= tolerance));
    if (bad.length) problems.push(`${id}: ${bad.length} of ${route.checks.length} check rows differ from sklearn`);
  }
  if (!Object.keys(doc.routes || {}).length) problems.push('no routes');
  return problems;
}

// "YYYY-MM-DDTHH:MM" (SGT wall clock; anything after the minute is ignored) <-> epoch ms, NaN if unreadable. The
// offset cancels out, as in snapshot.js. Strict: Date.parse alone reads "nope:00Z" as a date in 2000.
export const parseMinute = (t) => {
  const m = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.exec(t || '');
  return m ? Date.parse(`${m[0]}:00Z`) : NaN;
};
export const formatMinute = (ms) => new Date(ms).toISOString().slice(0, 16);

// The feature row for bin `t` (SGT, on the 20-min grid) from TomTom minutes newest first [t, t-20m, ...].
// As tomtom_to_google.build_features: hour of day on a 24 h circle, dow 0 = Monday. The hour features come
// from the model's `hod` table (training's own doubles, `stepMin` apart from 00:00): Math.sin is 1 ulp off numpy
// at some grid times, and a tree can split between symmetric hours (16:00 and 20:00) on exactly that ulp.
// Without a table, or off its grid, they are computed (tests and tools only).
export function featureRow(lags, t, hod = null, stepMin = 20) {
  const d = new Date(parseMinute(t));
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes();
  const hour = minutes / 60;
  const fromTable = hod && minutes % stepMin === 0 ? hod[minutes / stepMin] : null;
  return [
    ...lags.map((v) => (missing(v) ? NaN : v)),
    fromTable ? fromTable[0] : Math.sin(2 * Math.PI * hour / 24),
    fromTable ? fromTable[1] : Math.cos(2 * Math.PI * hour / 24),
    (d.getUTCDay() + 6) % 7,
  ];
}
