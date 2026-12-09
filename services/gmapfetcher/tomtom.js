// Pure helpers for the TomTom Routing API; no network or Google client imports, so tests run without npm install.

import { splitRoute } from './zones.js';

export const TOMTOM_ROUTING_URL = 'https://api.tomtom.com/routing/1/calculateRoute';

// A reading further than this fraction from the route's expected length is OFF_ROUTE. A U-turn adds about
// 1.8 km (+20-27% on these routes); a Woodlands-to-Tuas detour is several times the length.
export const OFF_ROUTE_TOLERANCE = 0.15;

// Live-traffic car route leaving now. computeTravelTimeFor=all adds noTrafficTravelTimeInSeconds.
// sectionType=traffic adds the jams on the route (point ranges with delay, speed and category), and
// extendedRouteRepresentation adds distance and travel time from the start at points along the route
// (`progress`), which zones.js uses to split the route at the checkpoints and the border. Still one call.
// `route.tomtom_heading` (degrees from north) sets which way the car faces at the origin, so TomTom
// snaps to the same carriageway as Google instead of starting the wrong way.
// `route.tomtom_via` pins go between origin and destination; the summary covers the whole route.
export function tomtomUrl(route, key) {
  const loc = (p) => `${p.lat},${p.lng}`;
  const locations = [route.origin, ...(route.tomtom_via || []), route.destination].map(loc).join(':');
  const params = new URLSearchParams({
    key,
    traffic: 'true',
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
// With `route` (routes.js: crossing, direction), a 200 reply also gets the zone and queue columns of
// zones.js splitRoute; zone_status says whether the split worked.
export function applyTomTomResponse(row, httpStatus, body, route = null) {
  const out = { ...row };

  if (httpStatus !== 200) {
    out.status = `HTTP_${httpStatus}`;
    const msg = body?.detailedError?.message || body?.error?.description || null;
    out.error_message = msg ? String(msg).slice(0, 1000) : null;
    return out;
  }

  const summary = body?.routes?.[0]?.summary;
  if (route && body?.routes?.[0]) Object.assign(out, splitRoute(body.routes[0], route.crossing, route.direction));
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
