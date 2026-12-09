import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversineM, routePoints, routeWithProgress, trafficSections } from '../points.js';

// Five points on a line going north, about 1.1 km apart.
const P = [0, 1, 2, 3, 4].map((k) => ({ lat: 1.43 + k * 0.01, lng: 103.77 }));
const asLeg = (pts) => ({ points: pts.map((p) => ({ latitude: p.lat, longitude: p.lng })) });
const cum = P.map((_, k) => (k ? P.slice(0, k + 1).reduce((t, p, j) => (j ? t + haversineM(P[j - 1], p) : 0), 0) : 0));

test('routePoints follows the last progress index for the point two legs share', () => {
  const a = { points: [{ latitude: 1, longitude: 2 }, { latitude: 3, longitude: 4 }] };
  const b = { points: [{ latitude: 3, longitude: 4 }, { latitude: 5, longitude: 6 }] };
  assert.equal(routePoints([a, b], 3).length, 4); // shared point counted twice
  assert.deepEqual(routePoints([a, b], 2), [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]);
  assert.equal(routePoints([a, b], 7), null);
  assert.equal(routePoints([], 0), null);
});

test('every point gets distance and time: as sent where TomTom gave them, filled in between', () => {
  // TomTom sends points 0, 2 and 4 only: 100 s to point 2, then 400 s more to point 4 (a jam).
  const progress = [
    { pointIndex: 0, distanceInMeters: 0, travelTimeInSeconds: 0 },
    { pointIndex: 2, distanceInMeters: Math.round(cum[2]), travelTimeInSeconds: 100 },
    { pointIndex: 4, distanceInMeters: Math.round(cum[4]), travelTimeInSeconds: 500 },
  ];
  const out = routeWithProgress({ legs: [asLeg(P)], progress });
  assert.equal(out.points_status, 'OK');
  assert.equal(out.points.length, 5);
  assert.deepEqual(out.points.map((p) => p.i), [0, 1, 2, 3, 4]);
  assert.deepEqual(out.points.map((p) => p.tomtom), [true, false, true, false, true]);
  assert.equal(out.points[2].travel_sec, 100);
  assert.equal(out.points[4].travel_sec, 500);
  // half way between two sent points: half the distance and half the time of that stretch
  assert.ok(Math.abs(out.points[1].travel_sec - 50) <= 0.2);
  assert.ok(Math.abs(out.points[3].travel_sec - 300) <= 0.2);
  assert.ok(Math.abs(out.points[3].distance_m - cum[3]) <= 1);
  assert.equal(out.points[0].lat, P[0].lat);
  assert.equal(out.points[4].lng, P[4].lng);
});

test('two legs: the shared point counted once or twice, whichever the indexes say', () => {
  const leg1 = asLeg(P.slice(0, 3));
  const leg2 = asLeg(P.slice(2));
  const twice = routeWithProgress({ legs: [leg1, leg2], progress: [
    { pointIndex: 0, distanceInMeters: 0, travelTimeInSeconds: 0 },
    { pointIndex: 5, distanceInMeters: 4400, travelTimeInSeconds: 400 },
  ] });
  assert.equal(twice.points_status, 'OK');
  assert.equal(twice.points.length, 6);
  const once = routeWithProgress({ legs: [leg1, leg2], progress: [
    { pointIndex: 0, distanceInMeters: 0, travelTimeInSeconds: 0 },
    { pointIndex: 4, distanceInMeters: 4400, travelTimeInSeconds: 400 },
  ] });
  assert.equal(once.points.length, 5);
});

test('without usable progress the points are kept, with no distance or time', () => {
  const none = routeWithProgress({ legs: [asLeg(P)] });
  assert.equal(none.points_status, 'NO_PROGRESS');
  assert.equal(none.points.length, 5);
  assert.equal(none.points[3].distance_m, null);
  const off = routeWithProgress({ legs: [asLeg(P)], progress: [
    { pointIndex: 0, distanceInMeters: 0, travelTimeInSeconds: 0 },
    { pointIndex: 9, distanceInMeters: 9, travelTimeInSeconds: 9 },
  ] });
  assert.equal(off.points_status, 'POINT_INDEX_MISMATCH');
  assert.equal(off.points.length, 5);
  assert.equal(routeWithProgress(undefined).points.length, 0);
});

test('traffic sections are kept as sent, by point index', () => {
  const out = trafficSections({ sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, delayInSeconds: 480, effectiveSpeedInKmh: 9,
      simpleCategory: 'JAM', magnitudeOfDelay: 3, eventId: 12345,
      tec: { effectCode: 4, causes: [{ mainCauseCode: 1 }, { mainCauseCode: 2, subCauseCode: 3 }] } },
    { sectionType: 'TOLL_ROAD', startPointIndex: 0, endPointIndex: 4 },
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1 },
  ] });
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    start_i: 1, end_i: 3, delay_sec: 480, speed_kmh: 9, category: 'JAM', magnitude: 3, event_id: '12345',
    tec_effect_code: 4,
    tec_causes: [{ main_cause_code: 1, sub_cause_code: null }, { main_cause_code: 2, sub_cause_code: 3 }],
  });
  assert.equal(out[1].delay_sec, null);
  assert.deepEqual(out[1].tec_causes, []);
  assert.deepEqual(trafficSections({}), []);
});
