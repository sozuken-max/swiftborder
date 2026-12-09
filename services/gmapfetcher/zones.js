// Lay a TomTom route out as a line in metres from its start: where the checkpoints and the border are, how
// fast traffic moves along each stretch, and where each queue starts and ends. Pure helpers; no network or
// client imports, so tests run without npm install.
//
// Zones, the same names in both directions (a route runs through them in travel order):
//   sg_road  Singapore roads: before the SG checkpoint going SG_TO_MY, after it going MY_TO_SG
//   link     between the two checkpoints: both booth areas and the Causeway / Second Link
//   my_road  Malaysian roads: after the MY checkpoint going SG_TO_MY, before it going MY_TO_SG
// The border is a marker on the line (border_at_m), not a zone boundary.
//
// A queue belongs to the next checkpoint ahead of its head (its downstream end): head on the road before
// the exit checkpoint = the exit country; head in the link = the entry country's booths; head past both
// checkpoints = the entry country's roads. So a queue on the SG half of the Causeway going north that ends
// at the JB CIQ is MY's, even though most of it sits in Singapore.

// Anchor points, from OpenStreetMap on 2026-12-09.
// Checkpoints: the checkpoint building (Nominatim); each route passes within about 110 m of it, and the
// marker is the point on the route nearest to it.
// Border: where Nominatim reverse geocoding flips between SG and MY along each carriageway (OSRM geometry),
// to about 20 m; both carriageways cross within 10 m of the point below. On the Second Link it lies near
// the Tuas end (about 0.6 km past the Tuas Checkpoint going west), not mid-bridge.
export const CROSSING_ANCHORS = {
  woodlands: {
    sg_checkpoint: { lat: 1.4459639, lng: 103.7685701 }, // Woodlands Checkpoint
    border: { lat: 1.452635, lng: 103.769176 }, // on the Causeway
    my_checkpoint: { lat: 1.4649976, lng: 103.766725 }, // Bangunan Sultan Iskandar (JB CIQ)
  },
  tuas: {
    sg_checkpoint: { lat: 1.3484398, lng: 103.635752 }, // Tuas Checkpoint
    border: { lat: 1.350728, lng: 103.633199 }, // on the Second Link
    my_checkpoint: { lat: 1.3775653, lng: 103.5988656 }, // Kompleks Sultan Abu Bakar (Tanjung Kupang)
  },
};

// An anchor further than this from the route means the route did not go through that checkpoint.
export const ANCHOR_MAX_M = 250;

export const ZONES = ['sg_road', 'link', 'my_road'];

// Speed-profile stretches shorter than this are merged into the one before them.
export const MIN_STRETCH_M = 30;

// Columns splitRoute adds to a travel_times_tomtom row; bq/travel_times_tomtom_zones.json defines them.
export const ZONE_COLUMNS = [
  'zone_status',
  'sg_checkpoint_at_m',
  'border_at_m',
  'my_checkpoint_at_m',
  ...ZONES.flatMap((z) => [`${z}_m`, `${z}_sec`, `${z}_kmh`, `${z}_jam_m`, `${z}_jam_kmh`]),
  'queue_delay_sg_sec',
  'queue_delay_my_sec',
  'speed_profile',
  'traffic_sections',
];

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

// Line columns for one TomTom route. `crossing` and `direction` come from routes.js.
// Always returns zone_status, speed_profile and traffic_sections when the reply has per-point progress; the
// markers, zone columns and queue delays only when zone_status is OK. All positions are TomTom metres from
// the route start (progress distanceInMeters).
export function splitRoute(tomtomRoute, crossing, direction) {
  const out = { zone_status: null, speed_profile: [], traffic_sections: [] };
  const prog = (tomtomRoute?.progress || []).filter(
    (e) => Number.isInteger(e.pointIndex) && e.distanceInMeters != null && e.travelTimeInSeconds != null
  );
  if (prog.length < 2) return { ...out, zone_status: 'NO_PROGRESS' };

  const points = routePoints(tomtomRoute.legs, prog[prog.length - 1].pointIndex);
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

  // Markers and zone boundaries, in TomTom metres.
  const anchors = CROSSING_ANCHORS[crossing];
  let markers = null;
  let status = 'OK';
  if (!anchors || !['SG_TO_MY', 'MY_TO_SG'].includes(direction)) {
    status = 'NO_ANCHORS';
  } else {
    const hit = (name) => project(points, cum, anchors[name]);
    const h = { sg: hit('sg_checkpoint'), border: hit('border'), my: hit('my_checkpoint') };
    const travel = direction === 'SG_TO_MY' ? [h.sg, h.border, h.my] : [h.my, h.border, h.sg];
    if (travel.some((x) => x.distM > ANCHOR_MAX_M)) status = 'ANCHOR_OFF_ROUTE';
    else if (!(travel[0].at < travel[1].at && travel[1].at < travel[2].at)) status = 'ANCHOR_ORDER';
    else markers = { sg: metresAt(h.sg.at), border: metresAt(h.border.at), my: metresAt(h.my.at) };
  }
  out.zone_status = status;

  const travelZones = direction === 'SG_TO_MY' ? ZONES : [...ZONES].reverse();
  const cuts = markers
    ? (direction === 'SG_TO_MY' ? [0, markers.sg, markers.my, totalM] : [0, markers.my, markers.sg, totalM])
    : null;
  // Zone of the stretch just before m (a queue head), or just after it (a queue tail), so a queue that
  // ends exactly at the booths belongs to the zone before them.
  const zoneAt = (m, after = false) => {
    if (!cuts) return null;
    for (let z = 0; z < 2; z++) if (after ? m < cuts[z + 1] : m <= cuts[z + 1]) return travelZones[z];
    return travelZones[2];
  };
  // Which country holds a queue whose head is in this zone (see the top of the file).
  const entry = direction === 'SG_TO_MY' ? 'MY' : 'SG';
  const sideOf = (zone) => (zone === 'link' ? entry : zone === 'sg_road' ? 'SG' : zone === 'my_road' ? 'MY' : null);

  // Speed profile: one stretch per pair of progress entries, cut at the markers so each stretch is in one
  // zone. Neighbours in the same zone within 1 km/h are merged, and so is a stretch shorter than
  // MIN_STRETCH_M (TomTom gives whole seconds, so a few metres can read 0 s) into the one before it.
  const breaks = markers ? [markers.sg, markers.border, markers.my] : [];
  const edges = [...new Set([...progM, ...breaks])].filter((m) => m >= 0 && m <= totalM).sort((a, b) => a - b);
  for (let k = 1; k < edges.length; k++) {
    const a = edges[k - 1];
    const b = edges[k];
    if (b - a < 1) continue;
    const s = { start_m: a, end_m: b, sec: secAt(b) - secAt(a), zone: zoneAt(a, true) };
    const last = out.speed_profile[out.speed_profile.length - 1];
    const similar = () => Math.abs(kmh(last.end_m - last.start_m, last.sec) - kmh(b - a, s.sec)) < 1;
    if (last && last.zone === s.zone && !breaks.includes(a) && (b - a < MIN_STRETCH_M || similar())) {
      last.end_m = b;
      last.sec += s.sec;
    } else {
      out.speed_profile.push(s);
    }
  }
  out.speed_profile = out.speed_profile.map((s) => ({
    start_m: Math.round(s.start_m),
    end_m: Math.round(s.end_m),
    speed_kmh: kmh(s.end_m - s.start_m, s.sec),
    zone: s.zone,
  }));

  // TomTom's traffic sections (the jams), in TomTom metres.
  const okIdx = (i) => Number.isInteger(i) && i >= 0 && i < points.length;
  const jams = (tomtomRoute.sections || [])
    .filter((s) => s.sectionType === 'TRAFFIC' && okIdx(s.startPointIndex) && okIdx(s.endPointIndex))
    .map((s) => ({ s, a: metresAt(cum[s.startPointIndex]), b: metresAt(cum[s.endPointIndex]) }))
    .filter((j) => j.b > j.a);

  if (markers) {
    out.sg_checkpoint_at_m = Math.round(markers.sg);
    out.border_at_m = Math.round(markers.border);
    out.my_checkpoint_at_m = Math.round(markers.my);
    travelZones.forEach((zone, z) => {
      const [a, b] = [cuts[z], cuts[z + 1]];
      const sec = secAt(b) - secAt(a);
      out[`${zone}_m`] = Math.round(b - a);
      out[`${zone}_sec`] = round1(sec);
      out[`${zone}_kmh`] = kmh(b - a, sec);
      // The part of the zone inside a jam, and how fast traffic moves there.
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
