// Split a TomTom route at the immigration checkpoints and the border, so a row says on which side the time
// goes and where each queue ends. Pure helpers; no network or client imports, so tests run without npm install.
//
// Zones, the same names in both directions (a route runs through them in travel order):
//   sg_road        SG public road: origin to the SG checkpoint (SG_TO_MY), or SG checkpoint to the end (MY_TO_SG)
//   sg_checkpoint  between the SG checkpoint and the border: booths plus the SG part of the Causeway / Second Link
//   my_checkpoint  between the border and the MY checkpoint: the MY part of the crossing plus the MY booths
//   my_road        MY public road
// SG side = sg_road + sg_checkpoint; MY side = my_road + my_checkpoint.
//
// A slow zone is not always its own fault: a queue backs up from the booths that hold it, so a jam on the SG
// half of the Causeway going north is usually the JB CIQ's. TomTom's TRAFFIC sections say where each queue
// ends (its head, the downstream end), and the head is what the queue_delay_* columns attribute.

// Anchor points, from OpenStreetMap on 2026-12-09.
// Checkpoints: the checkpoint building (Nominatim); each route passes within about 110 m of it, and the
// anchor is the point on the route nearest to it.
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

export const ZONES = ['sg_road', 'sg_checkpoint', 'my_checkpoint', 'my_road'];

// Columns splitRoute can add to a travel_times_tomtom row; bq/travel_times_tomtom_zones.json defines them.
export const ZONE_COLUMNS = [
  'zone_status',
  ...ZONES.flatMap((z) => [`${z}_m`, `${z}_sec`, `${z}_kmh`]),
  'queue_delay_sg_sec',
  'queue_delay_my_sec',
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

// TomTom's progress value (cumulative distance or travel time) at a straight-line position along the route.
// Progress holds some points only; the docs say to interpolate linearly on straight-line distance between them.
function progressAt(prog, cum, at, key) {
  const xs = prog.map((e) => cum[e.pointIndex]);
  if (at <= xs[0]) return prog[0][key];
  for (let k = 1; k < prog.length; k++) {
    if (at <= xs[k]) {
      const span = xs[k] - xs[k - 1];
      const f = span ? (at - xs[k - 1]) / span : 1;
      return prog[k - 1][key] + f * (prog[k][key] - prog[k - 1][key]);
    }
  }
  return prog[prog.length - 1][key];
}

const round1 = (x) => Math.round(x * 10) / 10;
const kmh = (m, sec) => (sec > 0 ? Math.round((m / 1000 / (sec / 3600)) * 100) / 100 : null);

// Zone and queue columns for one TomTom route. `crossing` and `direction` come from routes.js.
// Always returns zone_status and traffic_sections; the other columns are set only when zone_status is OK.
export function splitRoute(tomtomRoute, crossing, direction) {
  const out = { zone_status: null, traffic_sections: [] };
  const prog = (tomtomRoute?.progress || []).filter(
    (e) => Number.isInteger(e.pointIndex) && e.distanceInMeters != null && e.travelTimeInSeconds != null
  );
  if (prog.length < 2) return { ...out, zone_status: 'NO_PROGRESS' };

  const points = routePoints(tomtomRoute.legs, prog[prog.length - 1].pointIndex);
  if (!points) return { ...out, zone_status: 'POINT_INDEX_MISMATCH' };
  const cum = cumulative(points);
  const distAt = (at) => progressAt(prog, cum, at, 'distanceInMeters');
  const timeAt = (at) => progressAt(prog, cum, at, 'travelTimeInSeconds');

  // Zone boundaries as straight-line positions, in travel order.
  const anchors = CROSSING_ANCHORS[crossing];
  let cuts = null;
  let status = 'OK';
  if (!anchors || !['SG_TO_MY', 'MY_TO_SG'].includes(direction)) {
    status = 'NO_ANCHORS';
  } else {
    const order = direction === 'SG_TO_MY'
      ? ['sg_checkpoint', 'border', 'my_checkpoint']
      : ['my_checkpoint', 'border', 'sg_checkpoint'];
    const hits = order.map((name) => project(points, cum, anchors[name]));
    if (hits.some((h) => h.distM > ANCHOR_MAX_M)) status = 'ANCHOR_OFF_ROUTE';
    else if (!(hits[0].at < hits[1].at && hits[1].at < hits[2].at)) status = 'ANCHOR_ORDER';
    else cuts = [0, ...hits.map((h) => h.at), cum[cum.length - 1]];
  }
  out.zone_status = status;

  // Zones in travel order, and the zone of the stretch just before a position (a section's head) or just
  // after it (its tail), so a queue that ends exactly at the booths belongs to the zone before them.
  const travelZones = direction === 'SG_TO_MY' ? ZONES : [...ZONES].reverse();
  const zoneAt = (at, after = false) => {
    if (!cuts) return null;
    for (let z = 0; z < 3; z++) if (after ? at < cuts[z + 1] : at <= cuts[z + 1]) return travelZones[z];
    return travelZones[3];
  };

  if (cuts) {
    travelZones.forEach((zone, z) => {
      const m = distAt(cuts[z + 1]) - distAt(cuts[z]);
      const sec = timeAt(cuts[z + 1]) - timeAt(cuts[z]);
      out[`${zone}_m`] = Math.round(m);
      out[`${zone}_sec`] = round1(sec);
      out[`${zone}_kmh`] = kmh(m, sec);
    });
    out.queue_delay_sg_sec = 0;
    out.queue_delay_my_sec = 0;
  }

  for (const s of tomtomRoute.sections || []) {
    if (s.sectionType !== 'TRAFFIC') continue;
    const okIdx = (i) => Number.isInteger(i) && i >= 0 && i < points.length;
    if (!okIdx(s.startPointIndex) || !okIdx(s.endPointIndex)) continue;
    const startAt = cum[s.startPointIndex];
    const endAt = cum[s.endPointIndex];
    const head = zoneAt(endAt);
    const sec = {
      start_m: Math.round(distAt(startAt)),
      end_m: Math.round(distAt(endAt)),
      delay_sec: s.delayInSeconds ?? null,
      speed_kmh: s.effectiveSpeedInKmh ?? null,
      category: s.simpleCategory ?? null,
      magnitude: s.magnitudeOfDelay ?? null,
      tail_zone: zoneAt(startAt, true),
      head_zone: head,
      event_id: s.eventId != null ? String(s.eventId) : null,
    };
    out.traffic_sections.push(sec);
    if (head && sec.delay_sec) {
      if (head.startsWith('sg_')) out.queue_delay_sg_sec += sec.delay_sec;
      else out.queue_delay_my_sec += sec.delay_sec;
    }
  }
  return out;
}
