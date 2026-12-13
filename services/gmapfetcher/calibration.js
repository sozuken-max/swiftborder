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
//   - Duration and speed change together: distance is fixed, so the extra time is drawn as slower road, and the
//     stretches still add up to the calibrated total. Where it goes is placeExtra's rule below: a longer queue
//     behind each checkpoint, not every road a little slower. Less time than TomTom's makes every stretch faster
//     by the same factor.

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
const round4 = (v) => Math.round(v * 10000) / 10000; // shares, as routemap.js (0.7 m on a 7 km route)

// Where the extra time goes on the map (display rules, not measured; see docs/findings.md 14).
//   slowKmh      a stretch under this is queue: the website's green line (hosting/routemap.js CFG.speedKmh.fast)
//   minQueueSec  an approach road with less than this much time under slowKmh has no queue to grow
//   queueKmh     the speed a grown queue is drawn at: TomTom's own queue speed on that road (its length over its
//                time), kept within [min, max]
//   checkpointMinKmh  the slowest a checkpoint is drawn (the website treats anything under 0.5 km/h as 0.5)
//   lengthShare  of a road's extra time, the part that makes its queue longer; the rest makes the whole queue
//                slower. 0.7 put the SG -> JB queue's tail where Google Maps' traffic layer ended it at about
//                22:00 SGT on 2026-12-09 (about 1.5 km back from the checkpoint; all into length gave 1.9 km,
//                0.6 gave 1.4). One view, read by eye: a display choice, not a fit.
export const PLACEMENT = { slowKmh: 30, minQueueSec: 60, queueKmh: { min: 4, max: 15 }, checkpointMinKmh: 1, lengthShare: 0.7 };

const secOf = (metres, kmh) => metres / (Math.max(kmh, 0.5) / 3.6);

// Stretches with a boundary at share x (no-op if one is there).
function splitAt(segs, x) {
  const out = [];
  for (const [a, b, kmh] of segs) {
    if (x > a && x < b) out.push([a, x, kmh], [x, b, kmh]);
    else out.push([a, b, kmh]);
  }
  return out;
}

// The calibrated time minus TomTom's, `extra` seconds, placed on `segs`. Negative `extra`: every stretch faster
// by one factor. Otherwise (shares of `metres`), checkpoints at
// `zones` ({ from, to } shares, in route order). The route keeps its length, so time can only be added as speed:
//   1. Each road into a checkpoint with a queue (at least minQueueSec under slowKmh) takes a share of the extra
//      time in proportion to its queue time. lengthShare of it grows the queue back from the checkpoint: stretch
//      by stretch, walking away from the checkpoint, anything faster than the queue speed is set to it, until
//      that part is used. The rest slows the whole queue, grown part included, evenly. So the extra time is both
//      a longer queue and a slower one, as on Google's map. The road behind keeps TomTom's speed.
//   2. What a road cannot hold (it is all queue back to the previous checkpoint or the route's start), and all
//      of it when no road has a queue (e.g. at night), is time inside the checkpoints: booths TomTom has no road
//      through. The checkpoint is drawn at one even speed, no slower than checkpointMinKmh.
//   3. Anything still left (a queue past the route's start that the checkpoint cannot hold either) slows every
//      queued stretch (under slowKmh) evenly; with none, or no checkpoints at all, the whole route.
// The stretches always add up to TomTom's time plus `extra`, to rounding.
export function placeExtra(segs, metres, extra, zones = []) {
  if (extra < 0 && segs.length && metres > 0) {
    // Less time than TomTom's: every stretch faster by the same factor, so they still add up.
    const sec = segs.reduce((n, [a, b, kmh]) => n + secOf((b - a) * metres, kmh), 0);
    if (!(sec + extra > 0)) return segs.map((s) => [...s]);
    const f = sec / (sec + extra);
    return segs.map(([a, b, kmh]) => [a, b, round2(kmh * f)]);
  }
  if (!(extra > 0) || !segs.length || !(metres > 0)) return segs.map((s) => [...s]);
  const Z = [...zones].filter((z) => z.to > z.from).sort((a, b) => a.from - b.from);
  let out = segs.map((s) => [...s]);
  for (const z of Z) out = splitAt(splitAt(out, z.from), z.to);

  // Approach roads and their queues.
  const roads = Z.map((z, k) => {
    const from = k ? Z[k - 1].to : 0;
    let len = 0;
    let sec = 0;
    for (const [a, b, kmh] of out) {
      const lo = Math.max(a, from);
      const hi = Math.min(b, z.from);
      if (hi <= lo || kmh >= PLACEMENT.slowKmh) continue;
      len += (hi - lo) * metres;
      sec += secOf((hi - lo) * metres, kmh);
    }
    return { from, to: z.from, zone: z, queueSec: sec, queueKmh: sec ? (len / sec) * 3.6 : null };
  });
  const queued = roads.filter((r) => r.queueSec >= PLACEMENT.minQueueSec);
  const total = queued.reduce((n, r) => n + r.queueSec, 0);
  const left = new Map(Z.map((z) => [z, 0]));
  if (!queued.length) {
    const zoneLen = Z.reduce((n, z) => n + (z.to - z.from), 0);
    for (const z of Z) left.set(z, zoneLen ? (extra * (z.to - z.from)) / zoneLen : 0);
  }

  // 1. Grow each queue back from its checkpoint.
  for (const r of queued) {
    const share = (extra * r.queueSec) / total;
    let budget = share * PLACEMENT.lengthShare;
    const vq = Math.min(PLACEMENT.queueKmh.max, Math.max(PLACEMENT.queueKmh.min, r.queueKmh));
    for (let i = out.length - 1; i >= 0 && budget > 0; i--) {
      const [a, b, kmh] = out[i];
      if (b > r.to || a < r.from || kmh <= vq) continue; // splits put every stretch inside or outside a road
      const perShare = secOf(metres, vq) - secOf(metres, kmh); // extra seconds per share turned into queue
      const whole = (b - a) * perShare;
      if (whole <= budget) {
        out[i] = [a, b, vq];
        budget -= whole;
      } else {
        const cut = b - budget / perShare;
        out.splice(i, 1, [a, cut, kmh], [cut, b, vq]);
        budget = 0;
      }
    }
    left.set(r.zone, left.get(r.zone) + budget);
    // The rest of this road's share slows its whole queue (grown part included) evenly.
    const slow = share * (1 - PLACEMENT.lengthShare);
    const inQueue = ([a, b, kmh]) => a >= r.from && b <= r.to && kmh < PLACEMENT.slowKmh;
    const qSec = out.filter(inQueue).reduce((n, [a, b, kmh]) => n + secOf((b - a) * metres, kmh), 0);
    if (slow > 0 && qSec > 0) {
      const f = qSec / (qSec + slow);
      out = out.map((p) => (inQueue(p) ? [p[0], p[1], p[2] * f] : p));
    }
  }

  // 2. Time inside the checkpoints: one even speed per checkpoint, no slower than checkpointMinKmh.
  let rest = 0;
  for (const [z, add] of left) {
    if (!(add > 0)) continue;
    const inside = out.filter(([a, b]) => a >= z.from && b <= z.to);
    const len = inside.reduce((n, [a, b]) => n + (b - a) * metres, 0);
    const sec = inside.reduce((n, [a, b, kmh]) => n + secOf((b - a) * metres, kmh), 0);
    if (!len) { rest += add; continue; }
    const maxSec = secOf(len, PLACEMENT.checkpointMinKmh);
    const target = Math.min(sec + add, Math.max(sec, maxSec));
    rest += sec + add - target;
    if (target <= sec) continue;
    const kmh = (len / target) * 3.6;
    out = out.map(([a, b, v]) => (a >= z.from && b <= z.to ? [a, b, kmh] : [a, b, v]));
  }

  // 3. What is still left (or all of it with no checkpoints): the queues slow evenly, else the whole route.
  if (rest > 0 || !Z.length) {
    const add = Z.length ? rest : extra;
    const end = Z.length ? Z[Z.length - 1].from : 1; // roads into checkpoints only, not the road after
    const outside = (a, b) => b <= end && !Z.some((z) => a >= z.from && b <= z.to);
    const pick = (q) => q
      ? ([a, b, kmh]) => kmh < PLACEMENT.slowKmh && outside(a, b)
      : () => true;
    let sel = pick(true);
    let sec = out.filter(sel).reduce((n, [a, b, kmh]) => n + secOf((b - a) * metres, kmh), 0);
    if (!sec) {
      sel = pick(false);
      sec = out.reduce((n, [a, b, kmh]) => n + secOf((b - a) * metres, kmh), 0);
    }
    const f = sec / (sec + add);
    out = out.map((p) => (sel(p) ? [p[0], p[1], p[2] * f] : p));
  }

  // Tidy: round, drop zero-length pieces, merge neighbours at the same speed.
  const tidy = [];
  for (const [a, b, kmh] of out) {
    const s = [round4(a), round4(b), round2(kmh)];
    if (s[1] <= s[0]) continue;
    const prev = tidy[tidy.length - 1];
    if (prev && prev[1] === s[0] && prev[2] === s[2]) prev[1] = s[1];
    else tidy.push(s);
  }
  return tidy;
}

// A route-map reading (routemap.js compactReading) with its live time calibrated, the difference placed on its
// stretches by placeExtra (checkpoints at `zones`), and TomTom's own time kept as sec_raw. Jams are TomTom's.
export function calibrateReading(routeId, reading, zones = [], cal = null) {
  if (!reading) return reading;
  const c = calibratedSec(routeId, reading.sec, reading.t, cal);
  const extra = c != null && reading.sec != null ? c - reading.sec : 0;
  return {
    ...reading,
    sec: c,
    sec_raw: reading.sec ?? null,
    segs: placeExtra(reading.segs || [], reading.distance_m, extra, zones),
  };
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
