// Route-map snapshot for the website's live maps: the last few hours of TomTom readings, made small enough for a
// browser. Pure helpers; no Google client imports, so tests run without npm install.
//
// BigQuery keeps each reply as sent (points.js). This file derives, for the website only:
//   shape     the newest reading's route line, [lat, lng] at 5 decimals (about 1 m)
//   zones     each checkpoint as a share of the route, from routes.js `checkpoints` placed on that line
//   readings  per run: total, free-flow and typical times, the live speed between progress entries, and jams
// Positions are shares of the route (0 at the start, 1 at the end), not metres or point indexes: TomTom's line
// changes a little between replies (125-200 points, a few metres), and a share puts every reading on the
// newest line without matching points.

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

// Readings are drawn as shares of the newest line, so a reading from a different line (the route changed in
// routes.js within the window, e.g. jb_to_woodlands 6,611 m -> 7,170 m in 1.7.3) would land in the wrong place:
// its checkpoint queue slides down the road after the checkpoint. TomTom's length for an unchanged route moves
// by a few metres between replies (15 m at most on 2026-12-09), so a reading more than 1% longer or shorter
// than the newest is left out of the map.
export const SAME_LINE_SHARE = 0.01;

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
// reading has a null shape and no readings. Readings from another line than the newest are left out (SAME_LINE_SHARE).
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
    const route = out[r.route_id];
    const newest = route.readings[route.readings.length - 1]?.distance_m;
    if (newest) {
      route.readings = route.readings.filter(
        (x) => x.distance_m == null || Math.abs(x.distance_m - newest) <= newest * SAME_LINE_SHARE
      );
    }
    const pts = newestLine[r.route_id];
    if (!pts) continue;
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

  return {
    updated_at_sgt: updatedAtSgt,
    window_hours: hours,
    provider: 'tomtom',
    reading_format: {
      segs: ['from_share', 'to_share', 'speed_kmh'],
      jams: ['from_share', 'to_share', 'delay_sec', 'speed_kmh', 'magnitude'],
    },
    routes: out,
  };
}
