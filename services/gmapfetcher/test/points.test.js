import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routePoints, routeRaw } from '../points.js';

// Five points on a line going north, about 1.1 km apart.
const P = [0, 1, 2, 3, 4].map((k) => ({ lat: 1.43 + k * 0.01, lng: 103.77 }));
const asLeg = (pts) => ({ points: pts.map((p) => ({ latitude: p.lat, longitude: p.lng })) });
const prog = (...e) => e.map(([pointIndex, distanceInMeters, travelTimeInSeconds]) => ({ pointIndex, distanceInMeters, travelTimeInSeconds }));

test('routePoints follows the last progress index for the point two legs share', () => {
  const a = { points: [{ latitude: 1, longitude: 2 }, { latitude: 3, longitude: 4 }] };
  const b = { points: [{ latitude: 3, longitude: 4 }, { latitude: 5, longitude: 6 }] };
  assert.equal(routePoints([a, b], 3).length, 4); // shared point counted twice
  assert.deepEqual(routePoints([a, b], 2), [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]);
  assert.equal(routePoints([a, b], 7), null);
  assert.equal(routePoints([], 0), null);
});

test('one leg: shape and progress stored as sent, nothing filled in', () => {
  const out = routeRaw({ legs: [asLeg(P)], progress: prog([0, 0, 0], [2, 2224, 100], [4, 4448, 500]) });
  assert.equal(out.points_status, 'OK');
  assert.deepEqual(out.points, P.map((p, i) => ({ i, lat: p.lat, lng: p.lng })));
  assert.deepEqual(out.progress, [
    { i: 0, distance_m: 0, travel_sec: 0 },
    { i: 2, distance_m: 2224, travel_sec: 100 },
    { i: 4, distance_m: 4448, travel_sec: 500 },
  ]);
});

test('a via pin leaves one line: the repeated leg point is dropped and indexes follow', () => {
  // As TomTom sent it on 2026-12-09: legs concatenated, so point 2 appears at TomTom indexes 2 and 3.
  const sections = [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, simpleCategory: 'JAM' },
    { sectionType: 'TRAFFIC', startPointIndex: 3, endPointIndex: 5, simpleCategory: 'JAM' },
  ];
  const twice = routeRaw({ legs: [asLeg(P.slice(0, 3)), asLeg(P.slice(2))], sections,
    progress: prog([0, 0, 0], [2, 2224, 100], [3, 2224, 100], [4, 3336, 200], [5, 4448, 300]) });
  assert.equal(twice.points_status, 'OK');
  assert.deepEqual(twice.points.map((p) => p.lat), P.map((p) => p.lat));
  assert.deepEqual(twice.points.map((p) => p.i), [0, 1, 2, 3, 4]);
  assert.deepEqual(twice.progress.map((e) => e.i), [0, 2, 3, 4]); // the entry on the repeat is kept once
  assert.deepEqual(twice.traffic.map((t) => [t.start_i, t.end_i]), [[1, 2], [2, 4]]);

  // Shared point counted once: nothing to drop.
  const once = routeRaw({ legs: [asLeg(P.slice(0, 3)), asLeg(P.slice(2))], progress: prog([0, 0, 0], [4, 4448, 400]) });
  assert.equal(once.points.length, 5);
  assert.deepEqual(once.progress.map((e) => e.i), [0, 4]);
});

test('without usable progress everything is stored exactly as sent', () => {
  const sections = [{ sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3 }];
  const none = routeRaw({ legs: [asLeg(P)], sections, progress: prog([0, 0, 0]) });
  assert.equal(none.points_status, 'NO_PROGRESS');
  assert.equal(none.points.length, 5);
  assert.deepEqual(none.progress, [{ i: 0, distance_m: 0, travel_sec: 0 }]);
  assert.equal(none.traffic[0].end_i, 3);
  const off = routeRaw({ legs: [asLeg(P)], progress: prog([0, 0, 0], [9, 9, 9]) });
  assert.equal(off.points_status, 'POINT_INDEX_MISMATCH');
  assert.equal(off.points.length, 5);
  assert.deepEqual(off.progress.map((e) => e.i), [0, 9]);
  assert.deepEqual(routeRaw(undefined), { points_status: 'NO_PROGRESS', points: [], progress: [], traffic: [] });
});

test('traffic sections: TRAFFIC only, fields as sent, first TEC cause', () => {
  const out = routeRaw({ legs: [asLeg(P)], progress: prog([0, 0, 0], [4, 4448, 400]), sections: [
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
