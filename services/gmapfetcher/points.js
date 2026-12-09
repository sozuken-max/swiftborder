// Raw TomTom route as stored in travel_times_tomtom: every point of the route in travel order, with its distance
// and live travel time from the start, and TomTom's traffic sections pointing into those points. No checkpoints
// or zones here: they are placed at query time (data/sql/bigquery/causeway/v_tomtom_zones.sql), so moving a
// checkpoint re-splits every stored reading. Pure helpers; no network or client imports, so tests run without
// npm install.
//
// TomTom sends the route as points (`legs[].points`: a few metres apart on bends, hundreds on bridges) and, with
// extendedRouteRepresentation, `progress`: distance (whole metres) and travel time (whole seconds) from the start
// at only some of them, where the live speed changes (12-17 per route on 2026-12-09). Its docs say the values
// in between are a linear interpolation on straight-line distance, so filling them in loses nothing; each point
// says whether it was filled in (`interpolated`).
//
// A via pin splits the route into legs, and TomTom repeats the point where two legs meet. That repeat carries no
// information, so it is dropped and the traffic sections' indexes are moved to match: the stored route is one
// line, whatever pins it was called with.

const EARTH_M = 6371008.8;
const RAD = Math.PI / 180;

export function haversineM(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

// The route's points as one array, indexed the way section and progress pointIndex values count.
// TomTom does not document whether the point shared by two legs is counted once or twice, so the last progress
// index decides: legs concatenated as they are (seen 2026-12-09), or with each later leg's first point dropped.
// Returns null when neither matches.
export function routePoints(legs, lastIndex) {
  const legPts = (legs || []).map((l) => (l.points || []).map((p) => ({ lat: p.latitude, lng: p.longitude })));
  const all = legPts.flat();
  if (all.length && lastIndex === all.length - 1) return all;
  const shared = legPts.flatMap((pts, i) => (i === 0 ? pts : pts.slice(1)));
  if (legPts.length > 1 && lastIndex === shared.length - 1) return shared;
  return null;
}

const round1 = (x) => Math.round(x * 10) / 10;

// TomTom's TRAFFIC sections (jams, road works, other notices), with point indexes mapped through `toI`.
function trafficSections(tomtomRoute, toI) {
  return (tomtomRoute?.sections || [])
    .filter((s) => s.sectionType === 'TRAFFIC')
    .map((s) => ({
      start_i: s.startPointIndex == null ? null : toI(s.startPointIndex),
      end_i: s.endPointIndex == null ? null : toI(s.endPointIndex),
      delay_sec: s.delayInSeconds ?? null,
      speed_kmh: s.effectiveSpeedInKmh ?? null,
      category: s.simpleCategory ?? null,
      magnitude: s.magnitudeOfDelay ?? null,
      event_id: s.eventId != null ? String(s.eventId) : null,
      cause_code: s.tec?.causes?.[0]?.mainCauseCode ?? null,
    }));
}

// { points_status, points, traffic } for one TomTom route.
//   points:  [{ i, lat, lng, distance_m, travel_sec, interpolated }] in travel order, i = 0, 1, 2, ...
//   traffic: [{ start_i, end_i, delay_sec, speed_kmh, category, magnitude, event_id, cause_code }]
//   points_status:
//     OK                    every point has its distance and time; a repeated leg point is dropped
//     NO_PROGRESS           TomTom sent no progress: points and indexes as sent, distance_m and travel_sec null
//     POINT_INDEX_MISMATCH  progress does not fit the points: as NO_PROGRESS
export function routeRaw(tomtomRoute) {
  const prog = (tomtomRoute?.progress || []).filter(
    (e) => Number.isInteger(e.pointIndex) && e.distanceInMeters != null && e.travelTimeInSeconds != null
  );
  const bare = (status) => {
    const pts = (tomtomRoute?.legs || []).flatMap((l) => (l.points || []).map((p) => ({ lat: p.latitude, lng: p.longitude })));
    return {
      points_status: status,
      points: pts.map((p, i) => ({ i, lat: p.lat, lng: p.lng, distance_m: null, travel_sec: null, interpolated: false })),
      traffic: trafficSections(tomtomRoute, (k) => k),
    };
  };
  if (prog.length < 2) return bare('NO_PROGRESS');
  const pts = routePoints(tomtomRoute.legs, prog[prog.length - 1].pointIndex);
  if (!pts || prog.some((e) => e.pointIndex >= pts.length)) return bare('POINT_INDEX_MISMATCH');

  // Straight-line distance along the line, to place the points between two progress entries.
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + haversineM(pts[k - 1], pts[k]));
  const sent = new Map(prog.map((e) => [e.pointIndex, e]));
  const points = [];
  const toI = []; // TomTom index -> stored index
  let j = 0; // progress entry at or before point k
  for (let k = 0; k < pts.length; k++) {
    while (j < prog.length - 1 && prog[j + 1].pointIndex <= k) j++;
    const e = sent.get(k);
    let distance = null;
    let time = null;
    if (e) {
      distance = e.distanceInMeters;
      time = e.travelTimeInSeconds;
    } else if (k > prog[0].pointIndex && k < prog[prog.length - 1].pointIndex) {
      const a = prog[j];
      const b = prog[j + 1];
      const span = cum[b.pointIndex] - cum[a.pointIndex];
      const f = span ? (cum[k] - cum[a.pointIndex]) / span : 0;
      distance = round1(a.distanceInMeters + f * (b.distanceInMeters - a.distanceInMeters));
      time = round1(a.travelTimeInSeconds + f * (b.travelTimeInSeconds - a.travelTimeInSeconds));
    } // else outside the progress range: TomTom always sends the first and last point, so not expected
    const prev = points[points.length - 1];
    if (prev && prev.lat === pts[k].lat && prev.lng === pts[k].lng) {
      // the same point again (where two legs meet): keep one, preferring values TomTom sent
      if (e) Object.assign(prev, { distance_m: distance, travel_sec: time, interpolated: false });
      toI.push(prev.i);
      continue;
    }
    toI.push(points.length);
    points.push({ i: points.length, lat: pts[k].lat, lng: pts[k].lng, distance_m: distance, travel_sec: time, interpolated: !e });
  }
  return { points_status: 'OK', points, traffic: trafficSections(tomtomRoute, (k) => toI[k] ?? null) };
}
