// TomTom calibration: the one place that turns a TomTom travel time into the crossing minutes the website shows.
// Pure helpers; no Google client imports, so tests run without npm install.
//
// Model (gmapfetcher 1.13.0): the TomTom -> Google estimator (services/tomtomcal/tomtom_to_google.py). Per Woodlands
// route, a gradient-boosted tree model reads the last 3 hours of TomTom readings on the 20-minute grid (t, t-20m,
// ..., t-160m), the hour of day and the day of week, and estimates what Google Maps (Distance Matrix, best_guess)
// says at t. Walk-forward, 21 Nov - 12 Dec 2026, MAE vs Google: JB to SG 3.6 min (raw TomTom 7.9), SG to JB 4.2
// (8.0). The target is Google's estimate, not a measured crossing.
//
// Training is not here, and is optional: the service ships with a trained model (models/tomtom-to-google.json), and a
// retrain by hand (services/tomtomcal) can upload a newer latest.json that modelsource.js prefers. gbm.js walks the
// trees. With calibration off, a route without a model (Tuas), or an off-route reading, the time is TomTom's own.
// Since 1.19.0 every 10-minute bin is calibrated (see gridBin): TomTom can read every 10 minutes while Google, the
// training label, stays on 20.
// The 1.8.x model (TomTom + k x delay, k per time band) is gone; see docs/findings.md 14 for why it was off.
//
// Rules for every caller:
//   - BigQuery keeps TomTom's raw reply. Never write a calibrated value back to a table.
//   - Display data derived from TomTom goes through this file, so every map, card or chart agrees.
//   - The model's estimate is used as it is: it can be under TomTom's time (Google reads lower on a clear road).
//     Do not smooth it or average it with the last one (tomtom_to_google.py "Do NOT": both made it worse).
//   - Calibration changes the time a user sees, never the map's colours (since 1.20.0). A route-map reading keeps
//     TomTom's stretches (`segs`) and queues as sent; only `sec` is calibrated. Until 1.19.0 the extra time was
//     drawn into the stretches as a longer, slower queue behind each checkpoint (placeExtra), so the line's colour
//     moved with the model and no longer matched the traffic layer users compare it with (Google Maps). The 24-hour
//     series (calibratePoint) still scales its average speed with the time: it is a time chart, not a map colour.

import { FEATURES, featureRow, formatMinute, parseMinute, predictRoute } from './gbm.js';

export const MODEL_NAME = 'tomtom_to_google';

// What a snapshot says about the numbers in it. `cal` is a calibrator from makeCalibrator, or null (off).
export function calibrationInfo(cal) {
  const raw_in = 'BigQuery causeway.travel_times_tomtom, and sec_raw beside each calibrated time';
  if (!cal) {
    return {
      id: 'off',
      target: 'none: no model loaded, so every time is TomTom\'s own',
      raw_in,
    };
  }
  const m = cal.model;
  return {
    id: m.id,
    model: MODEL_NAME,
    target: 'Google Maps Distance Matrix travel time (best_guess), estimated from TomTom; Google\'s estimate, not a measured crossing',
    routes: Object.keys(m.routes),
    trained_at_sgt: m.trained_at_sgt ?? null,
    trained_until: Object.fromEntries(Object.entries(m.routes).map(([id, r]) => [id, r.trained_until ?? null])),
    walk_forward_mae_min: m.evaluation?.mean ?? null,
    applies_to: 'live time (sec) and the stretch speeds (segs) on routes with a model; free_sec, typical_sec, jams and queues stay raw',
    raw_in,
  };
}

// The bin a reading falls in: its SGT minute floored to 10 minutes, as v_provider_compare bins. Null when
// unreadable, or off a `stepMin` grid if one is given. Since 1.19.0 every 10-minute bin is calibrated, not only
// :00, :20 and :40: the model was trained on that 20-minute grid (Google's), but a reading at :10 has its own
// history 20, 40 ... 160 minutes back once TomTom reads every 10 minutes, and the hour of day is a smooth input.
// A :10 reading with no such history yet is estimated from what it has (the trees handle missing lags), and
// gets its full window 160 minutes after TomTom starts reading every 10.
export function gridBin(t, stepMin = 10) {
  const ms = parseMinute(t);
  if (!Number.isFinite(ms)) return null;
  const bin = Math.floor(ms / 600000) * 600000;
  return (bin / 60000) % stepMin === 0 ? formatMinute(bin) : null;
}

// A calibrator for one run: the model file (gbm.js format, already checked) and the TomTom rows the run already
// read from BigQuery, oldest first: { route_id, t (SGT minute), sec, distance_m }. Only real readings (status OK,
// not carried forward). Readings in the same 10-minute bin are averaged, as in v_provider_compare; a reading
// longer than the model's off_route_m is missing. Returns null without a model.
//   cal.sec(routeId, t) -> the model's estimate in whole seconds, or null (no model for the route, unreadable t,
//                          or no TomTom reading at t)
export function makeCalibrator(model, rows) {
  if (!model) return null;
  const window = model.window ?? 9;
  if (FEATURES.length !== window + 3) throw new Error('model window does not match gbm.js FEATURES');
  const stepMs = (model.step_min ?? 20) * 60000;
  const offRoute = model.off_route_m ?? Infinity;
  const sums = new Map(); // route_id -> bin -> [sum minutes, n]
  for (const r of rows || []) {
    if (!model.routes[r.route_id] || r.sec == null || !Number.isFinite(r.sec)) continue;
    if (r.distance_m != null && r.distance_m > offRoute) continue;
    const ms = parseMinute(r.t);
    if (!Number.isFinite(ms)) continue;
    const bin = formatMinute(Math.floor(ms / 600000) * 600000);
    const byBin = sums.get(r.route_id) ?? sums.set(r.route_id, new Map()).get(r.route_id);
    const acc = byBin.get(bin) ?? [0, 0];
    byBin.set(bin, [acc[0] + r.sec / 60, acc[1] + 1]);
  }
  const memo = new Map();
  const sec = (routeId, t) => {
    const route = model.routes[routeId];
    const bin = route ? gridBin(t) : null;
    if (!bin) return null;
    const key = `${routeId}|${bin}`;
    if (memo.has(key)) return memo.get(key);
    const byBin = sums.get(routeId);
    const lags = [];
    for (let k = 0; k < window; k++) {
      const acc = byBin?.get(formatMinute(parseMinute(bin) - k * stepMs));
      lags.push(acc ? acc[0] / acc[1] : NaN);
    }
    let out = null;
    if (!Number.isNaN(lags[0])) {
      const minutes = predictRoute(route, featureRow(lags, bin, model.hod, model.step_min ?? 20));
      // Rounded to 0.1 min, as tomtom_to_google.predict_one returns it.
      out = Number.isFinite(minutes) ? Math.round(Math.round(minutes * 10) * 6) : null;
    }
    memo.set(key, out);
    return out;
  };
  return { model, sec };
}

// THE wrapper: TomTom seconds at SGT time `t` -> calibrated seconds (whole). Null stays null; with no calibrator,
// or a route, time or reading the model does not cover, TomTom's own value.
export function calibratedSec(routeId, sec, t, cal = null) {
  if (sec == null || !Number.isFinite(sec)) return sec ?? null;
  const est = cal ? cal.sec(routeId, t) : null;
  return est == null ? sec : est;
}

const round2 = (v) => Math.round(v * 100) / 100;

// A route-map reading (routemap.js compactReading) with its live time calibrated and TomTom's own time kept as
// sec_raw. Everything else, stretches (`segs`), jams and queues, stays TomTom's: calibration changes the time, not
// the colours.
export function calibrateReading(routeId, reading, cal = null) {
  if (!reading) return reading;
  return { ...reading, sec: calibratedSec(routeId, reading.sec, reading.t, cal), sec_raw: reading.sec ?? null };
}

// A 24-hour snapshot point [t, sec, speed_kmh] (a real reading) -> [t, sec, speed_kmh], sec and speed calibrated.
// Filled 5-minute points are drawn between calibrated readings afterwards (index.js), not estimated.
export function calibratePoint(routeId, [t, sec, kmh], cal = null) {
  const c = calibratedSec(routeId, sec, t, cal);
  const f = sec > 0 && c > 0 ? sec / c : 1; // the route's average speed: same distance, different time
  return [t, c, kmh == null ? null : round2(kmh * f)];
}

// The two BigQuery columns (causeway.travel_times_tomtom) that keep the model's estimate beside TomTom's raw reply,
// so its history can be scored against Google later. Raw columns are never changed. Schema:
// bq/travel_times_tomtom_calibration_columns.json.
export const CALIBRATION_COLUMNS = ['calibrated_sec', 'calibration_id'];

// New BigQuery rows (before insert) -> the same rows with calibrated_sec (whole seconds) and calibration_id (the
// model's id) on each real reading the model covers, null elsewhere. `history`: the earlier real readings
// [{ route_id, t, sec, distance_m }] (the last 3 hours is enough); the new readings are added to it, so the value
// is the one the snapshot shows for the same reading.
export function annotateRows(rows, history, model) {
  const real = (r) => r.status === 'OK' && r.duration_in_traffic_sec != null;
  const cal = model
    ? makeCalibrator(model, [
      ...(history || []),
      ...rows.filter(real).map((r) => ({
        route_id: r.route_id, t: r.observed_at_sgt, sec: r.duration_in_traffic_sec, distance_m: r.distance_m,
      })),
    ])
    : null;
  return rows.map((r) => {
    const sec = cal && real(r) ? cal.sec(r.route_id, r.observed_at_sgt) : null;
    return { ...r, calibrated_sec: sec, calibration_id: sec == null ? null : model.id };
  });
}
