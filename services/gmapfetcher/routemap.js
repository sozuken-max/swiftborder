// Route-map snapshot for the website's live maps: the last few hours of TomTom readings, made small enough for a
// browser. Pure helpers; no Google client imports, so tests run without npm install.
//
// Every reading goes through calibration.js (calibrateReading): `sec` and the speeds in `segs` are calibrated
// (the extra time as a longer queue behind each checkpoint), `sec_raw` is TomTom's own time, jams stay TomTom's.
// compactReading itself stays raw.
//
// BigQuery keeps each reply as sent (points.js). This file derives, for the website only:
//   shape     the newest reading's route line, [lat, lng] at 5 decimals (about 1 m)
//   zones     each checkpoint as a share of the route, from routes.js `checkpoints` placed on that line
//   readings  per run: total, free-flow and typical times, the live speed between progress entries, jams, and
//             each checkpoint's queue and the jams that are not one (queuesAndSlowdowns, QUEUE_RULE)
// Positions are shares of the route (0 at the start, 1 at the end), not metres or point indexes: TomTom's line
// changes a little between replies (125-200 points, a few metres), and a share puts every reading on the
// newest line without matching points.

import { CALIBRATION_INFO, calibrateReading } from './calibration.js';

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

// Queues, from TomTom's own jams and speeds. One rule with two numbers, used by the fetcher and, through the
// snapshot's `queue_rule`, by the website. A display rule, not a measured queue.
//   slowKmh  slow road: TomTom's own speed over it (its length over its time, from `segs`) is under this. The
//            website's green line (hosting/routemap.js CFG.speedKmh.fast) is the same number.
//   minM     anything shorter counts for nothing on its own: a jam (so no queue or slowdown is shorter), a gap (two
//            things closer than this touch: two jams, a jam and a checkpoint's entrance, a queue's tail and its
//            leg's start), a stretch of the website's line (folded into its neighbour) and its notes.
// The rule, per leg (the route's start to the first checkpoint's exit, then on to the next exit, then the road
// after the last checkpoint). "Slow" and "moving" are as the website's line shows them, so nothing called queue is
// drawn green and no green stretch sits inside a queue:
//   1. TomTom's jams (JAM, ROAD_CLOSURE) cut to the leg; pieces that touch are one; pieces under minM, or not slow
//      by TomTom's own speed over them (it can call 34 km/h on the AYE a jam), dropped.
//   2. Neighbouring pieces are one run unless the road between holds a moving stretch (slowKmh or faster) of minM or
//      more. TomTom's jam list breaks where its incident records meet, not where traffic moves: at 20:00 SGT on
//      2026-12-10 To Johor into Woodlands it had a 57 m gap at 3 km/h and a 470 m gap at 7-20 km/h, which cut a
//      3.9 km queue (the cameras showed 3-4 km) to 0.5 km. A gap where traffic moves stays a gap (16:00 SGT that
//      day: 587 m at 36 km/h between two jams).
//   3. The checkpoint counts as a jam: TomTom has no road through its booths. The leg's last run is the queue if
//      it ends inside the checkpoint or joins the entrance by step 2's test (it then runs to the entrance). So a
//      queue counts through the booths, and one that runs on past the exit is the next leg's.
//   4. `back`: the queue's tail touches its leg's start, and then runs to it (the route's start: it may be longer
//      than shown; the previous checkpoint's exit: back to back).
//   5. Every other run is a slowdown (`slow`): drawn by its speed, named on the leg card, not counted as queue.
export const QUEUE_RULE = { slowKmh: 30, minM: 100 };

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

// Step 2's test: the road between shares a and b joins what is either side of it. True when it touches (under
// minM) or TomTom's stretches cover it with no moving part (slowKmh or faster, back to back) of minM or more.
export function joins(segs, a, b, metres, rule = QUEUE_RULE) {
  if ((b - a) * metres < rule.minM) return true;
  let covered = 0;
  let fast = 0;
  for (const [f0, f1, kmh] of segs || []) {
    const lo = Math.max(f0, a);
    const hi = Math.min(f1, b);
    if (hi <= lo) continue;
    covered += hi - lo;
    fast = kmh >= rule.slowKmh ? fast + (hi - lo) : 0;
    if (fast * metres >= rule.minM) return false;
  }
  return covered > 0;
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

// Steps 1 and 2 of the rule for one span: TomTom's jams as runs [from, to], in route order.
export function jamRuns(jams, from, to, metres, segs = [], rule = QUEUE_RULE) {
  if (!(metres > 0)) return [];
  const touch = rule.minM / metres;
  const pieces = [];
  for (const [a0, b0] of [...(jams || [])].sort((x, y) => x[0] - y[0])) {
    const a = Math.max(a0, from);
    const b = Math.min(b0, to);
    if (b <= a) continue;
    const last = pieces[pieces.length - 1];
    if (last && a - last[1] < touch) last[1] = Math.max(last[1], b);
    else pieces.push([a, b]);
  }
  const slow = ([a, b]) => {
    const v = speedOver(segs, a, b);
    return v != null && v < rule.slowKmh;
  };
  const runs = [];
  for (const p of pieces.filter(([a, b]) => (b - a) * metres >= rule.minM).filter(slow)) {
    const last = runs[runs.length - 1];
    if (last && joins(segs, last[1], p[0], metres, rule)) last[1] = p[1];
    else runs.push([...p]);
  }
  return runs;
}

// The whole rule for one reading: { queues: [{ cp, from, to, back }], slow: [[from, to]] }, shares of the route.
export function queuesAndSlowdowns(jams, zones, metres, segs = [], rule = QUEUE_RULE) {
  const queues = [];
  const slow = [];
  if (!(metres > 0)) return { queues, slow };
  const touch = rule.minM / metres;
  for (const span of spansOf(zones)) {
    const runs = jamRuns(jams, span.from, span.to, metres, segs, rule);
    const z = span.zone;
    const last = runs[runs.length - 1];
    let qi = -1;
    if (z && last) {
      const [a, b] = last;
      if (b > z.from || joins(segs, b, z.from, metres, rule)) {
        qi = runs.length - 1;
        // Touching joins at both ends, as between jams: the front runs to the entrance, a tail within minM of the
        // leg's start runs to it.
        const back = a - span.from < touch;
        queues.push({ cp: z.name, from: share(back ? span.from : a), to: share(Math.max(b, z.from)), back });
      }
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
// points, progress, traffic); `routes` is routesFor('tomtom'). Every route is listed; one without a usable
// reading has a null shape and no readings.
export function buildRouteMap({ rows, routes, hours, updatedAtSgt }) {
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

  // Each checkpoint's queue, from TomTom's jams (queuesAndSlowdowns); then calibrate: where the extra time goes depends on
  // the checkpoints (calibration.js placeExtra). Calibration leaves `queues` as TomTom's.
  for (const [id, route] of Object.entries(out)) {
    route.readings = route.readings.map((r) => {
      // TomTom's own speeds (r.segs, before calibration) decide which gaps between jams are still queue.
      const { queues, slow } = queuesAndSlowdowns(r.jams, route.zones, r.distance_m, r.segs);
      return calibrateReading(id, { ...r, queues, slow }, route.zones);
    });
  }

  return {
    updated_at_sgt: updatedAtSgt,
    window_hours: hours,
    provider: 'tomtom',
    calibration: CALIBRATION_INFO,
    reading_format: {
      segs: ['from_share', 'to_share', 'speed_kmh'],
      jams: ['from_share', 'to_share', 'delay_sec', 'speed_kmh', 'magnitude'],
      queues: { cp: 'checkpoint name', from: 'tail share', to: 'front share', back: 'tail at its leg start' },
      slow: ['from_share', 'to_share'],
    },
    queue_rule: QUEUE_RULE,
    routes: out,
  };
}
