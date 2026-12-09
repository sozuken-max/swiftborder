// Raw TomTom route as stored in travel_times_tomtom, nothing derived: the route's shape (`points`), TomTom's
// distance and travel time where the live speed changes (`progress`), and its traffic sections (`traffic`).
// No checkpoints or zones here, and no filled-in values: the view (data/sql/bigquery/causeway/v_tomtom_zones.sql)
// places the checkpoints and fills in between progress entries at query time, so moving a checkpoint re-splits
// every stored reading. Pure helpers; no network or client imports, so tests run without npm install.
//
// TomTom sends the route as points (`legs[].points`: a few metres apart on bends, hundreds on bridges) and, with
// extendedRouteRepresentation, `progress`: distance (whole metres) and travel time (whole seconds) from the start
// at only some of them, where the live speed changes (12-17 per route on 2026-12-09). Between two entries the
// speed is constant: TomTom documents the values in between as a linear interpolation on straight-line distance.
//
// A via pin splits the route into legs, and TomTom repeats the point where two legs meet. That repeat carries no
// information, so it is dropped and the progress and traffic indexes are moved to match: the stored route is one
// line, whatever pins it was called with.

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

// { points_status, points, progress, traffic } for one TomTom route, all as sent except the dropped repeat.
//   points:   [{ i, lat, lng }] in travel order, i = 0, 1, 2, ...
//   progress: [{ i, distance_m, travel_sec }] TomTom's entries, i pointing into points
//   traffic:  [{ start_i, end_i, delay_sec, speed_kmh, category, magnitude, event_id, cause_code }]
//   points_status:
//     OK                    progress fits the points; the point repeated where two legs meet is dropped
//     NO_PROGRESS           TomTom sent no usable progress (fewer than two entries)
//     POINT_INDEX_MISMATCH  progress does not fit the points either way TomTom may count a leg's shared point:
//                           points, progress and indexes stored exactly as sent
export function routeRaw(tomtomRoute) {
  const prog = (tomtomRoute?.progress || []).filter(
    (e) => Number.isInteger(e.pointIndex) && e.distanceInMeters != null && e.travelTimeInSeconds != null
  );
  const asSent = (status) => {
    const pts = (tomtomRoute?.legs || []).flatMap((l) => (l.points || []).map((p) => ({ lat: p.latitude, lng: p.longitude })));
    return {
      points_status: status,
      points: pts.map((p, i) => ({ i, lat: p.lat, lng: p.lng })),
      progress: prog.map((e) => ({ i: e.pointIndex, distance_m: e.distanceInMeters, travel_sec: e.travelTimeInSeconds })),
      traffic: trafficSections(tomtomRoute, (k) => k),
    };
  };
  if (prog.length < 2) return asSent('NO_PROGRESS');
  const pts = routePoints(tomtomRoute.legs, prog[prog.length - 1].pointIndex);
  if (!pts || prog.some((e) => e.pointIndex >= pts.length)) return asSent('POINT_INDEX_MISMATCH');

  // Drop a point equal to the one before it (where two legs meet); toI maps TomTom's index to the stored one.
  const points = [];
  const toI = [];
  for (const p of pts) {
    const prev = points[points.length - 1];
    if (prev && prev.lat === p.lat && prev.lng === p.lng) {
      toI.push(prev.i);
      continue;
    }
    toI.push(points.length);
    points.push({ i: points.length, lat: p.lat, lng: p.lng });
  }
  const progress = [];
  for (const e of prog) {
    const i = toI[e.pointIndex];
    if (progress.length && progress[progress.length - 1].i === i) continue; // the same point twice
    progress.push({ i, distance_m: e.distanceInMeters, travel_sec: e.travelTimeInSeconds });
  }
  return { points_status: 'OK', points, progress, traffic: trafficSections(tomtomRoute, (k) => toI[k] ?? null) };
}
