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
  problems.push(...adjustProblems(doc));
  return problems;
}

// Fixed corrections after the trees (tomtomcal/adjust.py): [{route, evenings: [0 = Monday ..], from: "HH:MM",
// to: "HH:MM", add_min}]. A `to` at or before `from` runs past midnight, and those bins belong to the evening
// before (Saturday 20:00 to Sunday 01:00 is Saturday's). Optional: a model without the list has none.
const MAX_ADJUST_MIN = 15;
const clockMinutes = (s) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
function adjustProblems(doc) {
  if (doc.adjust == null) return [];
  if (!Array.isArray(doc.adjust)) return ['adjust is not a list'];
  const bad = doc.adjust.filter((a) => !doc.routes?.[a?.route]
    || !Array.isArray(a.evenings) || !a.evenings.length || !a.evenings.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    || !Number.isFinite(clockMinutes(a.from)) || !Number.isFinite(clockMinutes(a.to)) || a.from === a.to
    || !Number.isFinite(a.add_min) || Math.abs(a.add_min) > MAX_ADJUST_MIN);
  return bad.length ? [`${bad.length} adjust entr${bad.length === 1 ? 'y is' : 'ies are'} unusable`] : [];
}

// Minutes to add to routeId's estimate at bin t (SGT "YYYY-MM-DDTHH:MM"): the sum of the matching corrections.
export function adjustMinutes(adjust, routeId, t) {
  if (!adjust?.length) return 0;
  const ms = parseMinute(t);
  if (!Number.isFinite(ms)) return 0;
  const d = new Date(ms);
  const mod = d.getUTCHours() * 60 + d.getUTCMinutes();
  const dow = (d.getUTCDay() + 6) % 7;
  let add = 0;
  for (const a of adjust) {
    if (a.route !== routeId) continue;
    const lo = clockMinutes(a.from), hi = clockMinutes(a.to);
    const late = mod >= lo;
    const hit = hi > lo ? late && mod < hi : late || mod < hi;
    const evening = hi > lo || late ? dow : (dow + 6) % 7;
    if (hit && a.evenings.includes(evening)) add += a.add_min;
  }
  return add;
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
