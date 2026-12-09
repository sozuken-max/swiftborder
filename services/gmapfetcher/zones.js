// Lay a TomTom route out as a line in metres from its start: where the checkpoints and the border are, how
// fast traffic moves along each stretch, and where each queue starts and ends. Pure helpers; no network or
// client imports, so tests run without npm install. The markers are set per route in routes.js.
//
// Zones, the same names in both directions (a route runs through them in travel order):
//   sg_road        Singapore roads: before the SG checkpoint going SG_TO_MY, after it going MY_TO_SG
//   sg_checkpoint  inside the SG checkpoint (its start marker to its end marker, about 300-700 m)
//   link           from the first checkpoint's end to the second one's start: the Causeway / Second Link,
//                  with the border marker inside it
//   my_checkpoint  inside the MY checkpoint
//   my_road        Malaysian roads
//
// A queue belongs to whoever holds its front end (head): on a road or inside a checkpoint, that country; in
// the link, the entry country, whose booths it is waiting for. So a queue on the SG half of the Causeway
// going north that ends at the JB CIQ is MY's, even though most of it sits in Singapore.

import { createHash } from 'node:crypto';
import { LINE_SETTINGS } from './routes.js';

export const ZONES = ['sg_road', 'sg_checkpoint', 'link', 'my_checkpoint', 'my_road'];

// Markers in travel order, per direction.
export const MARKER_ORDER = {
  SG_TO_MY: ['sg_checkpoint_start', 'sg_checkpoint_end', 'border', 'my_checkpoint_start', 'my_checkpoint_end'],
  MY_TO_SG: ['my_checkpoint_start', 'my_checkpoint_end', 'border', 'sg_checkpoint_start', 'sg_checkpoint_end'],
};
const MARKERS = MARKER_ORDER.SG_TO_MY;

// Columns splitRoute returns, in the order of bq/travel_times_tomtom_line.json (after the reading's own columns).
export const ZONE_COLUMNS = [
  'line_config',
  'zone_status',
  ...MARKERS.map((k) => `${k}_at_m`),
  ...ZONES.flatMap((z) => [`${z}_m`, `${z}_sec`, `${z}_kmh`, `${z}_jam_m`, `${z}_jam_kmh`]),
  'queue_delay_sg_sec',
  'queue_delay_my_sec',
  'speed_profile',
  'traffic_sections',
  'progress',
  'polyline',
  'polyline_points',
];

// A short id of the marker settings a row was split with (the route's markers and LINE_SETTINGS), so rows
// split with different settings can be told apart. Changes whenever routes.js changes a marker.
export function lineConfigId(route, settings = LINE_SETTINGS) {
  const json = JSON.stringify({ markers: route?.markers ?? null, settings });
  return createHash('sha256').update(json).digest('hex').slice(0, 12);
}

// Google's encoded polyline format at 1e6 precision (6 decimals, about 0.1 m): about 6 bytes a point instead of
// about 45 in JSON. Decode with any polyline library at precision 6, or decodePolyline below.
export function encodePolyline(points, precision = 6) {
  const f = 10 ** precision;
  let out = '';
  let pLat = 0;
  let pLng = 0;
  const enc = (v) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (x >= 0x20) {
      s += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>= 5;
    }
    return s + String.fromCharCode(x + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * f);
    const lng = Math.round(p.lng * f);
    out += enc(lat - pLat) + enc(lng - pLng);
    pLat = lat;
    pLng = lng;
  }
  return out;
}

export function decodePolyline(str, precision = 6) {
  const f = 10 ** precision;
  const pts = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const dec = () => {
    let result = 0;
    let shift = 0;
    let b;
    do {
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < str.length) {
    lat += dec();
    lng += dec();
    pts.push({ lat: lat / f, lng: lng / f });
  }
  return pts;
}

const EARTH_M = 6371008.8;
const RAD = Math.PI / 180;

export function haversineM(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

// The route's points as one array, indexed the way section and progress pointIndex values count.
// TomTom does not document whether the point shared by two legs is counted once or twice, so the last
// progress index decides: legs concatenated as they are, or with each later leg's first point dropped.
// Returns null when neither matches.
export function routePoints(legs, lastIndex) {
  const legPts = (legs || []).map((l) => (l.points || []).map((p) => ({ lat: p.latitude, lng: p.longitude })));
  const all = legPts.flat();
  if (all.length && lastIndex === all.length - 1) return all;
  const shared = legPts.flatMap((pts, i) => (i === 0 ? pts : pts.slice(1)));
  if (legPts.length > 1 && lastIndex === shared.length - 1) return shared;
  return null;
}

// Straight-line distance from the first point to each point.
function cumulative(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + haversineM(points[i - 1], points[i]));
  return cum;
}

// The point on the polyline nearest to p: its straight-line position from the start and how far p is from it.
// Local flat projection; fine over a few hundred metres.
export function project(points, cum, p) {
  let best = { at: 0, distM: Infinity };
  const kx = Math.cos(p.lat * RAD) * EARTH_M * RAD;
  const ky = EARTH_M * RAD;
  for (let i = 0; i < points.length - 1; i++) {
    const ax = (points[i].lng - p.lng) * kx;
    const ay = (points[i].lat - p.lat) * ky;
    const bx = (points[i + 1].lng - p.lng) * kx;
    const by = (points[i + 1].lat - p.lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
    const distM = Math.hypot(ax + t * dx, ay + t * dy);
    if (distM < best.distM) best = { at: cum[i] + t * (cum[i + 1] - cum[i]), distM };
  }
  return best;
}

// Linear interpolation of ys at x over increasing xs, clamped at both ends.
function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  for (let k = 1; k < xs.length; k++) {
    if (x <= xs[k]) {
      const span = xs[k] - xs[k - 1];
      return span ? ys[k - 1] + ((x - xs[k - 1]) / span) * (ys[k] - ys[k - 1]) : ys[k];
    }
  }
  return ys[ys.length - 1];
}

const round1 = (x) => Math.round(x * 10) / 10;
const kmh = (m, sec) => (m > 0 && sec > 0 ? Math.round((m / 1000 / (sec / 3600)) * 10) / 10 : null);

// Line columns for one TomTom route. `route` is a routes.js entry (direction, markers).
// Always returns zone_status, speed_profile and traffic_sections when the reply has per-point progress; the
// markers, zone columns and queue delays only when zone_status is OK. All positions are TomTom metres from
// the route start (progress distanceInMeters).
// The raw reply is kept as well (progress, polyline, section point indexes), so the split can be redone in
// full later, with other markers or another method.
export function splitRoute(tomtomRoute, route, settings = LINE_SETTINGS) {
  const prog = (tomtomRoute?.progress || []).filter(
    (e) => Number.isInteger(e.pointIndex) && e.distanceInMeters != null && e.travelTimeInSeconds != null
  );
  const points = prog.length ? routePoints(tomtomRoute.legs, prog[prog.length - 1].pointIndex) : null;
  // Raw polyline: indexed as pointIndex counts when that could be worked out, else every leg's points as sent.
  const rawPoints = points || (tomtomRoute?.legs || []).flatMap((l) =>
    (l.points || []).map((p) => ({ lat: p.latitude, lng: p.longitude })));
  const out = {
    line_config: lineConfigId(route, settings),
    zone_status: null,
    speed_profile: [],
    traffic_sections: [],
    progress: prog.map((e) => ({
      point_index: e.pointIndex,
      distance_m: e.distanceInMeters,
      travel_sec: e.travelTimeInSeconds,
    })),
    polyline: rawPoints.length ? encodePolyline(rawPoints) : null,
    polyline_points: rawPoints.length,
  };
  const direction = route?.direction;
  if (prog.length < 2) return { ...out, zone_status: 'NO_PROGRESS' };
  if (!points) return { ...out, zone_status: 'POINT_INDEX_MISMATCH' };
  const cum = cumulative(points);

  // Progress holds some points only; the docs say to interpolate linearly on straight-line distance between
  // them, so between two entries the speed is constant. Map polyline positions to TomTom metres, and
  // TomTom metres to seconds from the start.
  const progAt = prog.map((e) => cum[e.pointIndex]);
  const progM = prog.map((e) => e.distanceInMeters);
  const progSec = prog.map((e) => e.travelTimeInSeconds);
  const metresAt = (at) => interp(progAt, progM, at);
  const secAt = (m) => interp(progM, progSec, m);
  const totalM = progM[progM.length - 1];

  // Markers in TomTom metres, in travel order.
  const order = MARKER_ORDER[direction];
  const specs = route?.markers;
  let at = null; // marker name -> metres
  let status = 'OK';
  if (!order || !specs || order.some((k) => !specs[k])) {
    status = 'NO_MARKERS';
  } else {
    at = {};
    for (const k of order) {
      const spec = specs[k];
      if (spec.at_m != null) {
        at[k] = spec.at_m;
        continue;
      }
      const hit = project(points, cum, spec);
      if (hit.distM > settings.anchor_max_m) {
        status = 'ANCHOR_OFF_ROUTE';
        break;
      }
      at[k] = metresAt(hit.at) + (spec.shift_m || 0);
    }
    if (status === 'OK') {
      const ms = order.map((k) => at[k]);
      const inside = ms.every((m) => m >= 0 && m <= totalM);
      if (!inside || ms.some((m, i) => i && m < ms[i - 1])) status = 'ANCHOR_ORDER';
    }
    if (status !== 'OK') at = null;
  }
  out.zone_status = status;

  // Zone boundaries: route start, the four checkpoint markers, route end (the border is not a boundary).
  const travelZones = direction === 'SG_TO_MY' ? ZONES : [...ZONES].reverse();
  const cuts = at ? [0, ...order.filter((k) => k !== 'border').map((k) => at[k]), totalM] : null;
  // Zone of the stretch just before m (a queue head), or just after it (a queue tail), so a queue that
  // ends exactly at a checkpoint's start belongs to the zone before it.
  const zoneAt = (m, after = false) => {
    if (!cuts) return null;
    for (let z = 0; z < 4; z++) if (after ? m < cuts[z + 1] : m <= cuts[z + 1]) return travelZones[z];
    return travelZones[4];
  };
  const entry = direction === 'SG_TO_MY' ? 'MY' : 'SG';
  const sideOf = (zone) => (zone == null ? null : zone === 'link' ? entry : zone.startsWith('sg_') ? 'SG' : 'MY');

  // Speed profile: one stretch per pair of progress entries, cut at every marker so each stretch is in one
  // zone and on one side of the border. Neighbours in the same zone within 1 km/h are merged, and so is a
  // stretch shorter than min_stretch_m into the one before it.
  const breaks = at ? order.map((k) => at[k]) : [];
  const edges = [...new Set([...progM, ...breaks])].filter((m) => m >= 0 && m <= totalM).sort((a, b) => a - b);
  const stretches = [];
  for (let k = 1; k < edges.length; k++) {
    const a = edges[k - 1];
    const b = edges[k];
    if (b - a < 0.5) continue;
    const s = { start_m: a, end_m: b, sec: secAt(b) - secAt(a), zone: zoneAt(a, true) };
    const last = stretches[stretches.length - 1];
    const similar = () => Math.abs(kmh(last.end_m - last.start_m, last.sec) - kmh(b - a, s.sec)) < 1;
    if (last && last.zone === s.zone && !breaks.includes(a) && (b - a < settings.min_stretch_m || similar())) {
      last.end_m = b;
      last.sec += s.sec;
    } else {
      stretches.push(s);
    }
  }
  out.speed_profile = stretches.map((s) => ({
    start_m: Math.round(s.start_m),
    end_m: Math.round(s.end_m),
    speed_kmh: kmh(s.end_m - s.start_m, s.sec),
    zone: s.zone,
  }));

  // TomTom's traffic sections (the queues), in TomTom metres.
  const okIdx = (i) => Number.isInteger(i) && i >= 0 && i < points.length;
  const jams = (tomtomRoute.sections || [])
    .filter((s) => s.sectionType === 'TRAFFIC' && okIdx(s.startPointIndex) && okIdx(s.endPointIndex))
    .map((s) => ({ s, a: metresAt(cum[s.startPointIndex]), b: metresAt(cum[s.endPointIndex]) }))
    .filter((j) => j.b > j.a);

  if (at) {
    for (const k of MARKERS) out[`${k}_at_m`] = Math.round(at[k]);
    travelZones.forEach((zone, z) => {
      const [a, b] = [cuts[z], cuts[z + 1]];
      const sec = secAt(b) - secAt(a);
      out[`${zone}_m`] = Math.round(b - a);
      out[`${zone}_sec`] = round1(sec);
      out[`${zone}_kmh`] = kmh(b - a, sec);
      // The part of the zone inside a queue, and how fast traffic moves there.
      let jamM = 0;
      let jamSec = 0;
      for (const j of jams) {
        const lo = Math.max(a, j.a);
        const hi = Math.min(b, j.b);
        if (hi > lo) {
          jamM += hi - lo;
          jamSec += secAt(hi) - secAt(lo);
        }
      }
      out[`${zone}_jam_m`] = Math.round(jamM);
      out[`${zone}_jam_kmh`] = kmh(jamM, jamSec);
    });
    out.queue_delay_sg_sec = 0;
    out.queue_delay_my_sec = 0;
  }

  for (const { s, a, b } of jams) {
    const head = zoneAt(b);
    const side = sideOf(head);
    const sec = secAt(b) - secAt(a);
    out.traffic_sections.push({
      start_point_index: s.startPointIndex,
      end_point_index: s.endPointIndex,
      start_m: Math.round(a),
      end_m: Math.round(b),
      length_m: Math.round(b - a),
      sec: round1(sec),
      speed_kmh: kmh(b - a, sec),
      tomtom_speed_kmh: s.effectiveSpeedInKmh ?? null,
      delay_sec: s.delayInSeconds ?? null,
      category: s.simpleCategory ?? null,
      magnitude: s.magnitudeOfDelay ?? null,
      tail_zone: zoneAt(a, true),
      head_zone: head,
      side,
      event_id: s.eventId != null ? String(s.eventId) : null,
    });
    if (side && s.delayInSeconds) {
      if (side === 'SG') out.queue_delay_sg_sec += s.delayInSeconds;
      else out.queue_delay_my_sec += s.delayInSeconds;
    }
  }
  return out;
}
