import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RAW_COLUMNS, applyTomTomResponse, flagOffRoute, tomtomRawColumns, tomtomUrl } from '../tomtom.js';
import { readFile } from 'node:fs/promises';
import { parseFlag } from '../carry.js';

const route = {
  route_id: 'jb_to_woodlands',
  origin: { lat: 1.4884465059461982, lng: 103.78625911225137 },
  destination: { lat: 1.4401375461664851, lng: 103.76842889302142 },
};

const base = {
  route_id: 'jb_to_woodlands',
  provider: 'tomtom',
  status: 'ERROR',
  distance_m: null,
  duration_sec: null,
  duration_in_traffic_sec: null,
  congestion_ratio: null,
  speed_kmh: null,
  error_message: null,
};

test('url puts origin:destination in the path; live traffic times the route but does not choose it', () => {
  const url = new URL(tomtomUrl(route, 'k3y'));
  assert.equal(
    url.pathname,
    '/routing/1/calculateRoute/1.4884465059461982,103.78625911225137:1.4401375461664851,103.76842889302142/json'
  );
  assert.equal(url.searchParams.get('key'), 'k3y');
  // Live traffic times the route but does not choose it (1.9.3): a jam cannot send it off its roads.
  assert.equal(url.searchParams.get('traffic'), 'false');
  assert.equal(url.searchParams.get('travelMode'), 'car');
  assert.equal(url.searchParams.get('computeTravelTimeFor'), 'all');
  assert.equal(url.searchParams.has('vehicleHeading'), false);
});

test('url asks for traffic sections and per-point distance and time in the same call', () => {
  const url = new URL(tomtomUrl(route, 'k3y'));
  assert.equal(url.searchParams.get('sectionType'), 'traffic');
  assert.equal(url.searchParams.get('routeRepresentation'), 'polyline');
  assert.deepEqual(url.searchParams.getAll('extendedRouteRepresentation'), ['distance', 'travelTime']);
});

test('url sends vehicleHeading only when the route sets one', () => {
  const url = new URL(tomtomUrl({ ...route, tomtom_heading: 198 }, 'k3y'));
  assert.equal(url.searchParams.get('vehicleHeading'), '198');
  assert.equal(new URL(tomtomUrl({ ...route, tomtom_heading: 0 }, 'k3y')).searchParams.get('vehicleHeading'), '0');
});

test('via pins go between origin and destination in order', () => {
  const via = [{ lat: 1.5, lng: 103.7 }, { lat: 1.6, lng: 103.8 }];
  const url = new URL(tomtomUrl({ ...route, tomtom_via: via }, 'k3y'));
  assert.equal(
    url.pathname,
    '/routing/1/calculateRoute/1.4884465059461982,103.78625911225137:1.5,103.7:1.6,103.8:1.4401375461664851,103.76842889302142/json'
  );
});

test('flagOffRoute marks OK rows outside the band and leaves the rest alone', () => {
  const ok = { ...base, status: 'OK', distance_m: 6610, duration_in_traffic_sec: 900 };
  assert.equal(flagOffRoute(ok, 6610), ok);
  assert.equal(flagOffRoute({ ...ok, distance_m: 7600 }, 6610).status, 'OK'); // inside +15% (7,601 m), still OK
  const uturn = flagOffRoute({ ...ok, distance_m: 8453 }, 6610); // the pre-1.4.1 wrong-carriageway reading
  assert.equal(uturn.status, 'OFF_ROUTE');
  assert.equal(uturn.duration_in_traffic_sec, 900); // numbers kept for the record
  assert.equal(uturn.error_message, 'distance 8453 m outside 5619-7601 m (expected 6610 m)');
  assert.equal(flagOffRoute({ ...ok, distance_m: 52000 }, 6610).status, 'OFF_ROUTE'); // via Tuas
  assert.equal(flagOffRoute({ ...ok, distance_m: 4000 }, 6610).status, 'OFF_ROUTE'); // too short
  const failed = { ...base, status: 'HTTP_429' };
  assert.equal(flagOffRoute(failed, 6610), failed);
  assert.equal(flagOffRoute(ok, undefined), ok); // no expected length: unchecked
});

test('OK reply fills the same columns as a Distance Matrix row', () => {
  const out = applyTomTomResponse(base, 200, {
    routes: [
      {
        summary: {
          lengthInMeters: 6000,
          travelTimeInSeconds: 1200,
          noTrafficTravelTimeInSeconds: 600,
          trafficDelayInSeconds: 600,
        },
      },
    ],
  });
  assert.equal(out.status, 'OK');
  assert.equal(out.provider, 'tomtom');
  assert.equal(out.distance_m, 6000);
  assert.equal(out.duration_in_traffic_sec, 1200);
  assert.equal(out.duration_sec, 600);
  assert.equal(out.congestion_ratio, 2);
  assert.equal(out.speed_kmh, 18);
  assert.equal(base.status, 'ERROR'); // input untouched
});

test('a reply with a route also gives the raw 1.6.0 columns, matching the schema file', async () => {
  const pts = [0, 1, 2].map((k) => ({ latitude: 1.47 - k * 0.01, longitude: 103.77 }));
  const body = {
    routes: [{
      summary: { lengthInMeters: 2200, travelTimeInSeconds: 600, noTrafficTravelTimeInSeconds: 200,
        historicTrafficTravelTimeInSeconds: 300, liveTrafficIncidentsTravelTimeInSeconds: 580,
        trafficDelayInSeconds: 400, trafficLengthInMeters: 1100 },
      legs: [{ points: pts }],
      progress: [
        { pointIndex: 0, distanceInMeters: 0, travelTimeInSeconds: 0 },
        { pointIndex: 2, distanceInMeters: 2200, travelTimeInSeconds: 600 },
      ],
      sections: [{ sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 2, delayInSeconds: 400 }],
    }],
  };
  const main = applyTomTomResponse(base, 200, body);
  assert.equal(main.status, 'OK');
  assert.equal(main.points, undefined); // the base parse is unchanged

  const raw = tomtomRawColumns(200, body);
  assert.equal(raw.historic_traffic_sec, 300);
  assert.equal(raw.traffic_length_m, 1100);
  assert.equal(raw.points_status, 'OK');
  assert.equal(raw.points.length, 3);
  assert.deepEqual(raw.points[2], { i: 2, lat: 1.45, lng: 103.77 });
  assert.deepEqual(raw.progress[1], { i: 2, distance_m: 2200, travel_sec: 600 });
  assert.equal(raw.traffic[0].end_i, 2);

  const schema = JSON.parse(await readFile(new URL('../bq/travel_times_tomtom_raw_columns.json', import.meta.url)));
  assert.deepEqual(schema.map((c) => c.name), RAW_COLUMNS);
  assert.deepEqual(Object.keys(raw), RAW_COLUMNS);
  const fieldsOf = (name) => schema.find((c) => c.name === name).fields.map((f) => f.name);
  assert.deepEqual(Object.keys(raw.points[0]), fieldsOf('points'));
  assert.deepEqual(Object.keys(raw.progress[0]), fieldsOf('progress'));
  assert.deepEqual(Object.keys(raw.traffic[0]), fieldsOf('traffic'));

  // No route, no columns.
  assert.equal(tomtomRawColumns(403, body), null);
  assert.equal(tomtomRawColumns(200, { routes: [] }), null);
});

test('HTTP error keeps the row with the status and message', () => {
  const out = applyTomTomResponse(base, 403, {
    detailedError: { code: 'Forbidden', message: 'Developer Inactive' },
  });
  assert.equal(out.status, 'HTTP_403');
  assert.equal(out.error_message, 'Developer Inactive');
  assert.equal(out.duration_in_traffic_sec, null);

  const legacy = applyTomTomResponse(base, 400, { error: { description: 'Invalid request' } });
  assert.equal(legacy.error_message, 'Invalid request');

  assert.equal(applyTomTomResponse(base, 502, null).error_message, null);
});

test('200 without a route or travel time is not OK', () => {
  assert.equal(applyTomTomResponse(base, 200, { routes: [] }).status, 'NO_ROUTE');
  assert.equal(
    applyTomTomResponse(base, 200, { routes: [{ summary: { lengthInMeters: 6000 } }] }).status,
    'NO_TRAVEL_TIME'
  );
});

test('parseFlag accepts common spellings and rejects typos', () => {
  assert.equal(parseFlag('X', undefined, true), true);
  assert.equal(parseFlag('X', '', false), false);
  assert.equal(parseFlag('X', ' On ', false), true);
  assert.equal(parseFlag('X', '0', true), false);
  assert.equal(parseFlag('X', 'FALSE', true), false);
  assert.throws(() => parseFlag('X', 'flase', true), /X must be true or false/);
});
