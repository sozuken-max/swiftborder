import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversineM, routePoints, routeRaw } from '../points.js';

// Five points on a line going north, about 1.1 km apart.
const P = [0, 1, 2, 3, 4].map((k) => ({ lat: 1.43 + k * 0.01, lng: 103.77 }));
const asLeg = (pts) => ({ points: pts.map((p) => ({ latitude: p.lat, longitude: p.lng })) });
const cum = P.map((_, k) => (k ? P.slice(0, k + 1).reduce((t, p, j) => (j ? t + haversineM(P[j - 1], p) : 0), 0) : 0));
const prog = (...e) => e.map(([pointIndex, distanceInMeters, travelTimeInSeconds]) => ({ pointIndex, distanceInMeters, travelTimeInSeconds }));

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
  const out = routeRaw({ legs: [asLeg(P)], progress: prog([0, 0, 0], [2, Math.round(cum[2]), 100], [4, Math.round(cum[4]), 500]) });
  assert.equal(out.points_status, 'OK');
  assert.deepEqual(out.points.map((p) => p.i), [0, 1, 2, 3, 4]);
  assert.deepEqual(out.points.map((p) => p.interpolated), [false, true, false, true, false]);
  assert.equal(out.points[2].travel_sec, 100);
  assert.equal(out.points[4].travel_sec, 500);
  // half way between two sent points: half the distance and half the time of that stretch
  assert.ok(Math.abs(out.points[1].travel_sec - 50) <= 0.2);
  assert.ok(Math.abs(out.points[3].travel_sec - 300) <= 0.2);
  assert.ok(Math.abs(out.points[3].distance_m - cum[3]) <= 1);
  assert.equal(out.points[0].lat, P[0].lat);
  assert.equal(out.points[4].lng, P[4].lng);
});

test('a via pin leaves one line: the repeated leg point is dropped and section indexes follow', () => {
  // As TomTom sent it on 2026-12-09: legs concatenated, so point 2 appears at TomTom indexes 2 and 3.
  const sections = [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, simpleCategory: 'JAM' },
    { sectionType: 'TRAFFIC', startPointIndex: 3, endPointIndex: 5, simpleCategory: 'JAM' },
  ];
  const twice = routeRaw({ legs: [asLeg(P.slice(0, 3)), asLeg(P.slice(2))], sections,
    progress: prog([0, 0, 0], [3, Math.round(cum[2]), 100], [5, Math.round(cum[4]), 300]) });
  assert.equal(twice.points_status, 'OK');
  assert.deepEqual(twice.points.map((p) => p.lat), P.map((p) => p.lat));
  assert.deepEqual(twice.points.map((p) => p.i), [0, 1, 2, 3, 4]);
  assert.equal(twice.points[2].travel_sec, 100); // the value TomTom sent at the repeat is kept
  assert.equal(twice.points[2].interpolated, false);
  assert.deepEqual(twice.traffic.map((t) => [t.start_i, t.end_i]), [[1, 2], [2, 4]]);

  // Shared point counted once: nothing to drop.
  const once = routeRaw({ legs: [asLeg(P.slice(0, 3)), asLeg(P.slice(2))],
    progress: prog([0, 0, 0], [4, 4400, 400]) });
  assert.equal(once.points.length, 5);
});

test('without usable progress the points and indexes are kept as sent, with no distance or time', () => {
  const none = routeRaw({ legs: [asLeg(P)], sections: [{ sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3 }] });
  assert.equal(none.points_status, 'NO_PROGRESS');
  assert.equal(none.points.length, 5);
  assert.equal(none.points[3].distance_m, null);
  assert.equal(none.traffic[0].end_i, 3);
  const off = routeRaw({ legs: [asLeg(P)], progress: prog([0, 0, 0], [9, 9, 9]) });
  assert.equal(off.points_status, 'POINT_INDEX_MISMATCH');
  assert.equal(off.points.length, 5);
  assert.deepEqual(routeRaw(undefined), { points_status: 'NO_PROGRESS', points: [], traffic: [] });
});

test('traffic sections: TRAFFIC only, fields as sent, first TEC cause', () => {
  const out = routeRaw({ legs: [asLeg(P)], progress: prog([0, 0, 0], [4, 4400, 400]), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, delayInSeconds: 480, effectiveSpeedInKmh: 9,
      simpleCategory: 'JAM', magnitudeOfDelay: 3, eventId: 12345,
      tec: { effectCode: 4, causes: [{ mainCauseCode: 2 }, { mainCauseCode: 1, subCauseCode: 3 }] } },
    { sectionType: 'TOLL_ROAD', startPointIndex: 0, endPointIndex: 4 },
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1 },
  ] }).traffic;
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    start_i: 1, end_i: 3, delay_sec: 480, speed_kmh: 9, category: 'JAM', magnitude: 3, event_id: '12345', cause_code: 2,
  });
  assert.equal(out[1].delay_sec, null);
  assert.equal(out[1].cause_code, null);
});
