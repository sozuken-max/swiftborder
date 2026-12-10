// TomTom calibration: the one place that turns a TomTom travel time into the crossing minutes the website shows.
// Pure helpers; no Google client imports, so tests run without npm install.
//
// Why: TomTom's live travel time (travelTimeInSeconds) runs well under the crossing times checkpoint.sg draws for
// Woodlands in a jam. Its map has no road through the arrival booths, and the SG -> JB evening queue backs up past
// our route's start.
//
// Model form, per route: seconds = TomTom + k * max(0, TomTom - free flow), with k chosen by the SGT time band and
// by weekday or weekend (Saturday, Sunday; public holidays count as weekdays). Only TomTom's delay over its own
// free-flow time (noTrafficTravelTimeInSeconds) is scaled, so clear traffic shows TomTom's time and a TomTom blip
// is scaled by k, not by the whole trip. The fit script is eval/studies/tomtom_calibration.py.
//
// Status (gmapfetcher 1.8.1, 10 Dec 2026): OFF. No route has a fitted k, so every time is TomTom's own. The 1.8.0
// model (minutes = a + b * TomTom minutes) was fitted only on readings where checkpoint.sg showed more than
// 21.5 min, never on clear traffic, and SG -> JB was a flat x 1.88: at 00:20 SGT on 10 Dec it turned TomTom's
// 29.5 min into 55 min, and an empty road came out at about 30. See docs/findings.md 14. Refit with the script
// (it keeps the clear readings) and fill MODELS before turning it back on. Since 1.9.0 the route map's queues are
// TomTom's jams (routemap.js queuesAndSlowdowns), which placeExtra does not move: a refit has to grow those too, or the
// labels and the line disagree.
//
// Rules for every caller:
//   - BigQuery keeps TomTom's raw reply. Never write a calibrated value back to a table.
//   - Display data derived from TomTom goes through this file, so every map, card or chart agrees.
//   - A calibrated time is never below TomTom's own; with no free-flow time, or no k, it is TomTom's own.
//   - Duration and speed change together: distance is fixed, so the extra time is drawn as slower road, and the
//     stretches still add up to the calibrated total. Where it goes is placeExtra's rule below: a longer queue
//     behind each checkpoint, not every road a little slower.

export const CALIBRATION_ID = 'off-2026-12-10';

// Per route: bands [fromHour, toHour) in SGT wall-clock hours, covering 0-24, each with the delay factor k for
// weekdays and weekends. Empty until a refit: a route missing here keeps TomTom's time.
//   jb_to_woodlands: [{ from: 0, to: 6, weekday: 1.2, weekend: 1.2 }, ...]
export const MODELS = {};

// What a snapshot says about the numbers in it.
export const CALIBRATION_INFO = {
  id: CALIBRATION_ID,
  target: "none: off until a refit (previously checkpoint.sg's chart, its estimates, not measured crossings)",
  applies_to: 'live time (sec) and the stretch speeds (segs) when a route has a model: TomTom + k x its delay over free flow; free_sec, typical_sec and jams stay raw',
  raw_in: 'BigQuery causeway.travel_times_tomtom, and sec_raw beside each calibrated time',
};

// "YYYY-MM-DDTHH:MM" (SGT wall clock) -> { hour (fractional), weekend } or null.
function clock(t) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(t || '');
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); // the date is already SGT; 0 Sunday, 6 Saturday
  return { hour: h + mi / 60, weekend: dow === 0 || dow === 6 };
}

// The delay factor k for a route at an SGT time, or null (route not calibrated, or no usable time).
export function coefficients(routeId, t, models = MODELS) {
  const bands = models[routeId];
  const c = clock(t);
  if (!bands || !c) return null;
  const band = bands.find((b) => c.hour >= b.from && c.hour < b.to);
  const k = band ? (c.weekend ? band.weekend : band.weekday) : null;
  return Number.isFinite(k) ? k : null;
}

// THE wrapper: TomTom seconds at SGT time `t`, with TomTom's free-flow seconds, -> calibrated seconds (whole).
// Null stays null; a route, time or free-flow time the model does not cover keeps TomTom's value; the result is
// never below TomTom's.
export function calibratedSec(routeId, sec, t, freeSec, models = MODELS) {
  if (sec == null || !Number.isFinite(sec)) return sec ?? null;
  const k = coefficients(routeId, t, models);
  if (k == null || freeSec == null || !Number.isFinite(freeSec)) return sec;
  return Math.round(sec + Math.max(0, k) * Math.max(0, sec - freeSec));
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

// The calibrated time minus TomTom's, `extra` seconds, placed on `segs` (shares of `metres`), checkpoints at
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

// A route-map reading (routemap.js compactReading) with its live time calibrated, the extra time placed on its
// stretches by placeExtra (checkpoints at `zones`), and TomTom's own time kept as sec_raw. Jams are TomTom's.
export function calibrateReading(routeId, reading, zones = [], models = MODELS) {
  if (!reading) return reading;
  const cal = calibratedSec(routeId, reading.sec, reading.t, reading.free_sec, models);
  const extra = cal != null && reading.sec != null ? cal - reading.sec : 0;
  return {
    ...reading,
    sec: cal,
    sec_raw: reading.sec ?? null,
    segs: placeExtra(reading.segs || [], reading.distance_m, extra, zones),
  };
}

// A 24-hour snapshot point [t, sec, speed_kmh, interpolated] and TomTom's free-flow seconds at that time ->
// [t, sec, speed_kmh, interpolated, sec_raw], sec and speed calibrated.
export function calibratePoint(routeId, [t, sec, kmh, interpolated], freeSec = null, models = MODELS) {
  const cal = calibratedSec(routeId, sec, t, freeSec, models);
  const f = sec > 0 && cal > 0 ? sec / cal : 1; // the route's average speed: same distance, longer time
  return [t, cal, kmh == null ? null : round2(kmh * f), interpolated, sec ?? null];
}
