// Pure helpers for the TomTom Routing API; no network or Google client imports, so tests run without npm install.

import { routeRaw } from './points.js';

export const TOMTOM_ROUTING_URL = 'https://api.tomtom.com/routing/1/calculateRoute';

// A reading further than this fraction from the route's expected length is OFF_ROUTE. A U-turn adds about
// 1.8 km (+20-27% on these routes); a Woodlands-to-Tuas detour is several times the length.
export const OFF_ROUTE_TOLERANCE = 0.15;

// Car route leaving now, timed in live traffic. traffic=false (1.9.3) only stops live traffic choosing the road:
// TomTom then routes on usual road speeds, so a jam cannot send a route off the roads it measures (on 2026-12-10
// traffic=true sent mandai_to_shell_jb 9,095 m round the BKE jam). The reply is still live: in back-to-back
// calls jb_to_woodlands had the same 18 min delay, 1,992 m of traffic and the same three jams with either value.
// computeTravelTimeFor=all adds noTrafficTravelTimeInSeconds.
// sectionType=traffic adds the jams on the route (point ranges with delay, speed and category), and
// extendedRouteRepresentation adds distance and travel time from the start at points along the route
// (`progress`), stored per point by points.js. Still one call.
// `route.tomtom_heading` (degrees from north) sets which way the car faces at the origin, so TomTom
// snaps to the same carriageway as Google instead of starting the wrong way.
// `route.tomtom_via` pins go between origin and destination; the summary covers the whole route.
// `route.tomtom_destination`, where set, replaces `route.destination` for TomTom only (see routes.js).
export const tomtomDestination = (route) => route.tomtom_destination || route.destination;

export function tomtomUrl(route, key) {
  const loc = (p) => `${p.lat},${p.lng}`;
  const locations = [route.origin, ...(route.tomtom_via || []), tomtomDestination(route)].map(loc).join(':');
  const params = new URLSearchParams({
    key,
    traffic: 'false',
    travelMode: 'car',
    routeType: 'fastest',
    departAt: 'now',
    computeTravelTimeFor: 'all',
    routeRepresentation: 'polyline',
    sectionType: 'traffic',
  });
  params.append('extendedRouteRepresentation', 'distance');
  params.append('extendedRouteRepresentation', 'travelTime');
  if (route.tomtom_heading != null) params.set('vehicleHeading', String(route.tomtom_heading));
  return `${TOMTOM_ROUTING_URL}/${locations}/json?${params}`;
}

// Fill a travel_times row from a calculateRoute reply. Same columns as the Distance Matrix row:
//   duration_in_traffic_sec = travelTimeInSeconds (live traffic)
//   duration_sec            = noTrafficTravelTimeInSeconds (free flow; Google's `duration` is a
//                             typical-traffic time, so congestion_ratio is not comparable across providers)
export function applyTomTomResponse(row, httpStatus, body) {
  const out = { ...row };

  if (httpStatus !== 200) {
    out.status = `HTTP_${httpStatus}`;
    const msg = body?.detailedError?.message || body?.error?.description || null;
    out.error_message = msg ? String(msg).slice(0, 1000) : null;
    return out;
  }

  const summary = body?.routes?.[0]?.summary;
  if (!summary) {
    out.status = 'NO_ROUTE';
    return out;
  }

  const distanceM = summary.lengthInMeters ?? null;
  const trafficSec = summary.travelTimeInSeconds ?? null;
  const freeFlowSec = summary.noTrafficTravelTimeInSeconds ?? null;

  out.status = trafficSec == null ? 'NO_TRAVEL_TIME' : 'OK';
  out.distance_m = distanceM;
  out.duration_sec = freeFlowSec;
  out.duration_in_traffic_sec = trafficSec;
  out.congestion_ratio =
    trafficSec && freeFlowSec ? +(trafficSec / freeFlowSec).toFixed(4) : null;
  out.speed_kmh =
    distanceM && trafficSec ? +((distanceM / 1000) / (trafficSec / 3600)).toFixed(2) : null;
  return out;
}

// Columns 1.6.0 adds to travel_times_tomtom, in the order of bq/travel_times_tomtom_raw_columns.json: the
// TomTom summary times the base columns did not keep (duration_sec already holds free flow), the route's shape,
// TomTom's distance and time where the speed changes, and its traffic sections. As sent, nothing derived:
// checkpoints, zones and the values between progress entries are left to query time.
export const RAW_COLUMNS = [
  'historic_traffic_sec',
  'live_incidents_sec',
  'traffic_delay_sec',
  'traffic_length_m',
  'points_status',
  'points',
  'progress',
  'traffic',
];

// The 1.6.0 columns for one reply. Null unless the reply is a 200 with a route; set on OFF_ROUTE readings
// too, so a detour keeps its shape.
export function tomtomRawColumns(httpStatus, body) {
  const r = body?.routes?.[0];
  if (httpStatus !== 200 || !r) return null;
  const sum = r.summary || {};
  const { points_status, points, progress, traffic } = routeRaw(r);
  return {
    historic_traffic_sec: sum.historicTrafficTravelTimeInSeconds ?? null,
    live_incidents_sec: sum.liveTrafficIncidentsTravelTimeInSeconds ?? null,
    traffic_delay_sec: sum.trafficDelayInSeconds ?? null,
    traffic_length_m: sum.trafficLengthInMeters ?? null,
    points_status,
    points,
    progress,
    traffic,
  };
}


// An OK row whose distance is outside expectedM +/- tolerance becomes OFF_ROUTE: kept in BigQuery with its
// numbers, but not OK, so it is never binned, carried forward or put in the snapshot. Other rows pass through.
export function flagOffRoute(row, expectedM, tolerance = OFF_ROUTE_TOLERANCE) {
  if (row.status !== 'OK' || !expectedM || row.distance_m == null) return row;
  const lo = Math.round(expectedM * (1 - tolerance));
  const hi = Math.round(expectedM * (1 + tolerance));
  if (row.distance_m >= lo && row.distance_m <= hi) return row;
  return {
    ...row,
    status: 'OFF_ROUTE',
    error_message: `distance ${row.distance_m} m outside ${lo}-${hi} m (expected ${expectedM} m)`,
  };
}
