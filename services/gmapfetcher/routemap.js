// Route-map snapshot for the website's live maps: the last few hours of TomTom readings, made small enough for a
// browser. Pure helpers; no Google client imports, so tests run without npm install.
//
// Every reading goes through calibration.js (calibrateReading): `sec` is calibrated, `sec_raw` is TomTom's own
// time, and `segs`, jams and queues stay TomTom's (calibration changes the time, never the colours; since 1.20.0).
// compactReading itself stays raw.
//
// BigQuery keeps each reply as sent (points.js). This file derives, for the website only:
//   shape     the newest reading's route line, [lat, lng] at 5 decimals (about 1 m)
//   zones     each checkpoint as a share of the route, from routes.js `checkpoints` placed on that line
//   readings  per run: total, free-flow and typical times, the live speed between progress entries, jams, and
//             each checkpoint's queue and the slow runs that are not one (queuesAndSlowdowns, QUEUE_RULE)
//   rel       (1.20.0, Woodlands only) the reading's speed as a share of free flow along its line, from TomTom's
//             relative flow tiles of the same run (flowtiles.js routeLevels): what the website colours by, as
//             Google Maps does. Not in BigQuery, so an older reading keeps the rel it was given when it was the
//             newest (`prevRel`, read back from the last file); a reading without one is coloured by km/h.
//             1.21.0: each run also has the piece's km/h from the same run's absolute tiles and TomTom's road type
//             (an index into `reading_format.road_types`), which LinkPulse's colour rules use (config.js TRAFFIC);
//             a run from before 1.21.0 has only the first three values.
// Positions are shares of the route (0 at the start, 1 at the end), not metres or point indexes: TomTom's line
// changes a little between replies (125-200 points, a few metres), and a share puts every reading on the
// newest line without matching points.

import { calibrateReading, calibrationInfo } from './calibration.js';
import { ROAD_TYPES, routeLevels } from './flowtiles.js';

const R_EARTH_M = 6371000;
const MAX_HOURS = 24;

// Hours of readings in the snapshot: a whole number from 1 to 24. Anything else throws at startup.
export function parseHours(value, fallback = 3) {
  const n = value == null || value === '' ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_HOURS) {
    throw new Error(`ROUTE_MAP_HOURS must be a whole number from 1 to ${MAX_HOURS}, got ${value}`);
  }
  return n;
}

function metres(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH_M * Math.asin(Math.sqrt(h));
}

// Distance from the start at each point, in straight lines between points (TomTom's own interpolation rule).
export function cumulative(points) {
  const out = [0];
  for (let k = 1; k < points.length; k++) out.push(out[k - 1] + metres(points[k - 1], points[k]));
  return out;
}

const share = (v) => Math.round(v * 10000) / 10000; // 0.7 m on a 7 km route

// Share of the route nearest to `p`: the closest spot on any segment, in a local flat projection (fine over a
// few hundred metres at this latitude). Null without a line.
export function nearestShare(points, cum, p) {
  const total = cum[cum.length - 1];
  if (!points.length || !total) return null;
  const kx = Math.cos((p.lat * Math.PI) / 180);
  let best = { d: Infinity, at: 0 };
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1];
    const b = points[k];
    const bx = (b.lng - a.lng) * kx;
    const by = b.lat - a.lat;
    const px = (p.lng - a.lng) * kx;
    const py = p.lat - a.lat;
    const len2 = bx * bx + by * by;
    const t = len2 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
    const d = (px - t * bx) ** 2 + (py - t * by) ** 2;
    if (d < best.d) best = { d, at: cum[k - 1] + t * (cum[k] - cum[k - 1]) };
  }
  return share(best.at / total);
}

// The line and its queues, from TomTom's own speeds (`segs`). One rule with four numbers, used by the fetcher and,
// through the snapshot's `queue_rule`, by the website, which draws the same line (hosting/routemap.js runsOf). A
// display rule on TomTom's data, not a measured queue (docs/findings.md).
//   slowKmh  slow road: drawn in a colour other than green (hosting/routemap.js CFG.speedKmh.fast is the same number).
//   minM     the shortest stretch the line shows: a shorter one is folded into its longer neighbour. Also the
//            shortest gap that keeps a queue off its checkpoint or its tail off its leg's start.
//   gapM, gapKmh  a moving gap (slowKmh or faster) between two slow stretches is filled when it is gapM long or
//            less and slower than gapKmh on average, or shorter than twice minM whatever its speed (too short to
//            speed up and slow down again between two queues): drawn in the colour of the faster of the two and
//            counted as slow. At the checkpoints the motorcycle lane keeps moving beside a still car queue, and the
//            phones on it can put TomTom's speed over the car queue at 30-45 km/h (22:40 SGT on 2026-12-10: 587 m
//            at 30 km/h cut a 2.6 km To Johor queue to 0.15 km; at 23:00, 112 m at 67 km/h in the BKE jam). Open
//            road between two slow patches is longer or faster: the Causeway between the two checkpoints (1.34 km
//            at 44-54 km/h on 2026-12-10), the Second Link (4.4 km at 75). A gap whose slow stretch behind it
//            reaches into a checkpoint is never filled: that is traffic speeding up out of the booths, open road
//            before the next queue (Tuas To Johor, 20:40 SGT: 1 km at 38 km/h after Tuas Checkpoint, then the
//            Second Link at 10 km/h).
// The rule:
//   1. The line: TomTom's stretches; one shorter than minM is folded into its longer neighbour (their length over
//      their time), shortest first; then moving gaps are filled as above (never one leaving a checkpoint).
//   2. Runs: back-to-back slow stretches of the line (filled ones included), cut to each leg (the route's start to
//      the first checkpoint's exit, then on to the next exit, then the road after the last checkpoint). A cut piece
//      under minM is dropped.
//   3. The leg's last run is its checkpoint's queue if it reaches the checkpoint: ends inside it, or within minM of
//      its entrance (it then runs to the entrance). So a queue counts through the booths, and one that runs on past
//      the exit is the next leg's.
//   4. `back`: the queue's tail is within minM of its leg's start, and then runs to it (the route's start: it may
//      be longer than shown; the previous checkpoint's exit: back to back).
//   5. Every other run is a slowdown (`slow`): drawn by its speed, named on the leg card, not counted as queue.
// So the queue is the slow line reaching the checkpoint: yellow counts as much as red, and nothing called queue is
// drawn green. TomTom's own jam list (`jams`) is kept in the file for reference but decides nothing: it breaks
// where its incident records meet, not where traffic moves, and it leaves out slow road it does not call a jam.
export const QUEUE_RULE = { slowKmh: 30, minM: 100, gapM: 1000, gapKmh: 50 };

// TomTom's average speed between shares a and b from `segs` ([from, to, kmh]): their length over their time.
// Null where no stretch covers it.
export function speedOver(segs, a, b) {
  let len = 0;
  let hours = 0;
  for (const [f0, f1, kmh] of segs || []) {
    const lo = Math.max(f0, a);
    const hi = Math.min(f1, b);
    if (hi <= lo) continue;
    len += hi - lo;
    hours += (hi - lo) / Math.max(kmh, 0.5);
  }
  return hours ? len / hours : null;
}

// Step 1: the line as [from, to, kmh, shownKmh] in route order. kmh is TomTom's (folded); shownKmh is what it is
// drawn and counted as: kmh, or for a filled gap the faster of its two slow neighbours. `zones`: the checkpoints.
export function lineOf(segs, metres, rule = QUEUE_RULE, zones = []) {
  if (!(metres > 0)) return [];
  const p = (segs || []).filter(([a, b]) => b > a).map(([a, b, kmh]) => {
    const len = (b - a) * metres;
    return { a, b, len, sec: len / (Math.max(kmh, 0.5) / 3.6) };
  });
  while (p.length > 1) {
    let k = -1;
    for (let i = 0; i < p.length; i++) if (p[i].len < rule.minM && (k < 0 || p[i].len < p[k].len)) k = i;
    if (k < 0) break;
    const j = k === 0 ? 1 : k === p.length - 1 ? k - 1 : (p[k - 1].len >= p[k + 1].len ? k - 1 : k + 1);
    const [x, y] = j < k ? [j, k] : [k, j];
    p.splice(x, 2, { a: p[x].a, b: p[y].b, len: p[x].len + p[y].len, sec: p[x].sec + p[y].sec });
  }
  const out = p.map((q) => {
    const kmh = (q.len / q.sec) * 3.6;
    return [q.a, q.b, kmh, kmh];
  });
  const slow = (i) => out[i][3] < rule.slowKmh;
  for (let i = 1; i < out.length; i++) {
    if (slow(i) || !slow(i - 1)) continue;
    let j = i;
    while (j < out.length && !slow(j)) j++;
    if (j === out.length) break;
    const [a, b] = out[i - 1];
    if ((zones || []).some((z) => a < z.to && b > z.from)) { i = j; continue; } // leaving a checkpoint
    let len = 0;
    let sec = 0;
    for (let k = i; k < j; k++) {
      const l = (out[k][1] - out[k][0]) * metres;
      len += l;
      sec += l / (Math.max(out[k][2], 0.5) / 3.6);
    }
    if (len < 2 * rule.minM || (len <= rule.gapM && (len / sec) * 3.6 < rule.gapKmh)) {
      const shown = Math.max(out[i - 1][3], out[j][3]);
      for (let k = i; k < j; k++) out[k][3] = shown;
    }
    i = j;
  }
  return out;
}

// Step 2: the slow runs [from, to] of a line, cut to the span [from, to]; pieces under minM dropped.
export function slowRuns(line, from, to, metres, rule = QUEUE_RULE) {
  const runs = [];
  for (const [a0, b0, , shown] of line) {
    if (shown >= rule.slowKmh) continue;
    const a = Math.max(a0, from);
    const b = Math.min(b0, to);
    if (b <= a) continue;
    const last = runs[runs.length - 1];
    if (last && a - last[1] < 1e-9) last[1] = b;
    else runs.push([a, b]);
  }
  return runs.filter(([a, b]) => (b - a) * metres >= rule.minM);
}

// The legs as spans [{ from, to, zone }]: start to the first checkpoint's exit, on to each next exit, and the road
// after the last checkpoint (zone null).
function spansOf(zones) {
  const Z = [...(zones || [])].filter((z) => z.to > z.from).sort((a, b) => a.from - b.from);
  const out = Z.map((z, k) => ({ from: k ? Z[k - 1].to : 0, to: z.to, zone: z }));
  const end = Z.length ? Z[Z.length - 1].to : 0;
  if (end < 1) out.push({ from: end, to: 1, zone: null });
  return out;
}

// The whole rule for one reading: { queues: [{ cp, from, to, back }], slow: [[from, to]] }, shares of the route.
export function queuesAndSlowdowns(segs, zones, metres, rule = QUEUE_RULE) {
  const queues = [];
  const slow = [];
  if (!(metres > 0)) return { queues, slow };
  const touch = rule.minM / metres;
  const line = lineOf(segs, metres, rule, zones);
  for (const span of spansOf(zones)) {
    const runs = slowRuns(line, span.from, span.to, metres, rule);
    const z = span.zone;
    const last = runs[runs.length - 1];
    let qi = -1;
    if (z && last && last[1] > z.from - touch) {
      const [a, b] = last;
      qi = runs.length - 1;
      const back = a - span.from < touch;
      queues.push({ cp: z.name, from: share(back ? span.from : a), to: share(Math.max(b, z.from)), back });
    }
    runs.forEach(([a, b], i) => { if (i !== qi) slow.push([share(a), share(b)]); });
  }
  return { queues, slow };
}

// One BigQuery row (status OK, points_status OK) as a compact reading, or null when it cannot be placed.
//   segs: [from, to, speed_kmh] between consecutive progress entries (TomTom: constant speed in between),
//         `from` and `to` as shares of TomTom's own distance
//   jams: [from, to, delay_sec, speed_kmh, magnitude] for JAM and ROAD_CLOSURE sections, shares of the line
export function compactReading(row) {
  const progress = (row.progress || []).filter((e) => e.distance_m != null && e.travel_sec != null);
  const total = progress.length ? progress[progress.length - 1].distance_m : 0;
  if (progress.length < 2 || !total) return null;

  const segs = [];
  for (let k = 1; k < progress.length; k++) {
    const a = progress[k - 1];
    const b = progress[k];
    const dist = b.distance_m - a.distance_m;
    const time = b.travel_sec - a.travel_sec;
    if (dist <= 0) continue;
    // Whole seconds: a short stretch can read 0 s. Treat it as 1 s rather than drop it or divide by zero.
    const kmh = (dist / Math.max(time, 1)) * 3.6;
    segs.push([share(a.distance_m / total), share(b.distance_m / total), Math.round(kmh * 10) / 10]);
  }

  const points = row.points || [];
  const cum = cumulative(points);
  const line = cum[cum.length - 1] || 0;
  const at = (i) => (i == null || i < 0 || i >= cum.length || !line ? null : share(cum[i] / line));
  const jams = [];
  for (const s of row.traffic || []) {
    if (s.category !== 'JAM' && s.category !== 'ROAD_CLOSURE') continue;
    const from = at(s.start_i);
    const to = at(s.end_i);
    if (from == null || to == null || to <= from) continue;
    jams.push([from, to, s.delay_sec ?? null, s.speed_kmh ?? null, s.magnitude ?? null]);
  }

  return {
    t: row.t,
    sec: row.sec ?? null,
    free_sec: row.free_sec ?? null,
    typical_sec: row.typical_sec ?? null,
    distance_m: row.distance_m ?? null,
    segs,
    jams,
  };
}

// The snapshot. `rows` are BigQuery rows oldest first (t, route_id, sec, free_sec, typical_sec, distance_m,
// points, progress, traffic); `routes` is routesFor('tomtom'); `calibrator` is calibration.js makeCalibrator's
// (built from the run's 24-hour rows, so the oldest reading here still has its 3 hours of history), or null for
// TomTom's own times. Every route is listed; one without a usable reading has a null shape and no readings.
// Routes whose line is coloured by relative flow: the Woodlands ones, inside the flow tiles fetched (APPROACH_TILES).
export const RELATIVE_CROSSINGS = ['woodlands'];

// rel of every reading in an earlier route-map file, by route and minute, to carry into the next one.
export function relOf(previous) {
  const out = {};
  for (const [id, route] of Object.entries(previous?.routes || {})) {
    for (const r of route.readings || []) if (Array.isArray(r.rel)) (out[id] ||= {})[r.t] = r.rel;
  }
  return out;
}

// `rel`: { t, features, abs } — this run's minute, its decoded relative flow tiles and its absolute (km/h) tiles (abs
// may be null), or null. `prevRel`: relOf(last
// file).
export function buildRouteMap({ rows, routes, hours, updatedAtSgt, calibrator = null, rel = null, prevRel = {} }) {
  const out = {};
  for (const r of routes) {
    out[r.route_id] = {
      name: r.route_name,
      crossing: r.crossing,
      direction: r.direction,
      shape: null,
      zones: [],
      readings: [],
    };
  }

  const newestLine = {};
  for (const row of rows) {
    const route = out[row.route_id];
    if (!route) continue;
    const reading = compactReading(row);
    if (!reading) continue;
    route.readings.push(reading);
    if ((row.points || []).length >= 2) newestLine[row.route_id] = row.points;
  }

  for (const r of routes) {
    const pts = newestLine[r.route_id];
    if (!pts) continue;
    const route = out[r.route_id];
    const line = pts.map((p) => ({ lat: p.lat, lng: p.lng }));
    const cum = cumulative(line);
    route.shape = line.map((p) => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lng * 1e5) / 1e5]);
    for (const c of r.checkpoints || []) {
      const a = nearestShare(line, cum, c.start);
      const b = nearestShare(line, cum, c.end);
      if (a == null || b == null) continue;
      route.zones.push({ name: c.name, from: Math.min(a, b), to: Math.max(a, b) });
    }
  }

  // Each checkpoint's queue, from TomTom's own speeds (queuesAndSlowdowns); then calibrate the time only.
  for (const [id, route] of Object.entries(out)) {
    route.readings = route.readings.map((r) => {
      const { queues, slow } = queuesAndSlowdowns(r.segs, route.zones, r.distance_m);
      return calibrateReading(id, { ...r, queues, slow }, calibrator);
    });
  }

  // Relative flow (Woodlands): this run's reading from this run's tiles, on its own line; older ones as they were.
  const relRoutes = new Set(routes.filter((r) => RELATIVE_CROSSINGS.includes(r.crossing)).map((r) => r.route_id));
  for (const [id, route] of Object.entries(out)) {
    if (!relRoutes.has(id)) continue;
    for (const r of route.readings) {
      const kept = prevRel[id]?.[r.t];
      if (kept) r.rel = kept;
    }
    const newest = route.readings.at(-1);
    const pts = newestLine[id];
    if (rel?.features?.length && newest && newest.t === rel.t && pts) {
      const levels = routeLevels(rel.features, pts.map((p) => [p.lat, p.lng]), { zones: route.zones, abs: rel.abs });
      if (levels.length) newest.rel = levels;
    }
  }

  return {
    updated_at_sgt: updatedAtSgt,
    window_hours: hours,
    provider: 'tomtom',
    calibration: calibrationInfo(calibrator),
    reading_format: {
      segs: ['from_share', 'to_share', 'speed_kmh'],
      jams: ['from_share', 'to_share', 'delay_sec', 'speed_kmh', 'magnitude'],
      queues: { cp: 'checkpoint name', from: 'tail share', to: 'front share', back: 'tail at its leg start' },
      slow: ['from_share', 'to_share'],
      rel: ['from_share', 'to_share', 'share_of_free_flow', 'kmh', 'road_type'],
      road_types: ROAD_TYPES,
    },
    queue_rule: QUEUE_RULE,
    routes: out,
  };
}
