// Raw TomTom route as stored in travel_times_tomtom: every point of the route in order, with its distance and
// live travel time from the start, and TomTom's traffic sections as sent. No checkpoints or zones here: those are
// worked out at query time (data/sql/bigquery/causeway/v_tomtom_zones.sql), so moving a checkpoint marker
// re-splits every stored reading. Pure helpers; no network or client imports, so tests run without npm install.
//
// TomTom sends the route as points (`legs[].points`, closer together on bends than on straight road) and, with
// extendedRouteRepresentation, `progress`: distance (whole metres) and travel time (whole seconds) from the start
// at some of those points only, those where the speed changes. Its docs say the values at the points in between
// are a linear interpolation on straight-line distance, so filling them in loses nothing; each point says
// whether TomTom sent its values (`tomtom`) or they were filled in.

const EARTH_M = 6371008.8;
const RAD = Math.PI / 180;

export function haversineM(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLng = (b.lng - a.lng) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

// The route's points as one array, indexed the way section and progress pointIndex values count.
// TomTom does not document whether the point shared by two legs (at a via pin) is counted once or twice, so
// the last progress index decides: legs concatenated as they are, or with each later leg's first point dropped.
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

// `points`: [{ i, lat, lng, distance_m, travel_sec, tomtom }] for every route point, and `points_status`:
//   OK                    every point has its distance and time
//   NO_PROGRESS           TomTom sent no progress: points only, distance_m and travel_sec null
//   POINT_INDEX_MISMATCH  progress does not fit the points: points as sent, distance_m and travel_sec null
export function routeWithProgress(tomtomRoute) {
  const prog = (tomtomRoute?.progress || []).filter(
    (e) => Number.isInteger(e.pointIndex) && e.distanceInMeters != null && e.travelTimeInSeconds != null
  );
  const asSent = (tomtomRoute?.legs || []).flatMap((l) =>
    (l.points || []).map((p) => ({ lat: p.latitude, lng: p.longitude })));
  const bare = (pts, status) => ({
    points_status: status,
    points: pts.map((p, i) => ({ i, lat: p.lat, lng: p.lng, distance_m: null, travel_sec: null, tomtom: false })),
  });
  if (prog.length < 2) return bare(asSent, 'NO_PROGRESS');
  const pts = routePoints(tomtomRoute.legs, prog[prog.length - 1].pointIndex);
  if (!pts || prog.some((e) => e.pointIndex >= pts.length)) return bare(asSent, 'POINT_INDEX_MISMATCH');

  // Straight-line distance along the polyline, to place the points between two progress entries.
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + haversineM(pts[k - 1], pts[k]));
  const sent = new Map(prog.map((e) => [e.pointIndex, e]));
  const points = [];
  let j = 0; // progress entry at or before point k
  for (let k = 0; k < pts.length; k++) {
    while (j < prog.length - 1 && prog[j + 1].pointIndex <= k) j++;
    const e = sent.get(k);
    let distance = null;
    let time = null;
    if (e) {
      distance = e.distanceInMeters;
      time = e.travelTimeInSeconds;
    } else if (k > prog[prog.length - 1].pointIndex || k < prog[0].pointIndex) {
      // outside the progress range (TomTom always sends the first and last point, so this should not happen)
    } else {
      const a = prog[j];
      const b = prog[j + 1];
      const span = cum[b.pointIndex] - cum[a.pointIndex];
      const f = span ? (cum[k] - cum[a.pointIndex]) / span : 0;
      distance = round1(a.distanceInMeters + f * (b.distanceInMeters - a.distanceInMeters));
      time = round1(a.travelTimeInSeconds + f * (b.travelTimeInSeconds - a.travelTimeInSeconds));
    }
    points.push({ i: k, lat: pts[k].lat, lng: pts[k].lng, distance_m: distance, travel_sec: time, tomtom: !!e });
  }
  return { points_status: 'OK', points };
}

// TomTom's TRAFFIC sections as sent, pointing into `points` by `i`.
export function trafficSections(tomtomRoute) {
  return (tomtomRoute?.sections || [])
    .filter((s) => s.sectionType === 'TRAFFIC')
    .map((s) => ({
      start_i: s.startPointIndex ?? null,
      end_i: s.endPointIndex ?? null,
      delay_sec: s.delayInSeconds ?? null,
      speed_kmh: s.effectiveSpeedInKmh ?? null,
      category: s.simpleCategory ?? null,
      magnitude: s.magnitudeOfDelay ?? null,
      event_id: s.eventId != null ? String(s.eventId) : null,
      tec_effect_code: s.tec?.effectCode ?? null,
      tec_causes: (s.tec?.causes || []).map((c) => ({
        main_cause_code: c.mainCauseCode ?? null,
        sub_cause_code: c.subCauseCode ?? null,
      })),
    }));
}
