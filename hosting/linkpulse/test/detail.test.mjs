// The backend road colours page's pieces (js/data.js detailPieces). Run: node --test hosting/linkpulse/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detailPieces } from '../js/data.js';

// A 10 km route, no checkpoints. Routing's stretches (segs: [from, to, km/h]) split 0-6 km in two; the tile (rel:
// [from, to, share, km/h, road type 0]) has one value there.
const reading = {
  t: 1, distanceM: 10000,
  segs: [[0, 0.3, 38.4], [0.3, 0.6, 45.1], [0.6, 1, 60]],
  rel: [[0, 0.6, 0.55, 42, 0], [0.6, 1, 0.9, 60, 0]],
};
const g = { id: 'x', zones: [], readings: [reading] };

test('a piece spanning several of the route\'s stretches lists each, in the order driven', () => {
  const [joined, single] = detailPieces(g, reading);
  assert.deepEqual([joined.fromM, joined.toM, joined.tileKmh, joined.share], [0, 6000, 42, 0.55]);
  assert.deepEqual(joined.sections.map((s) => [Math.round(s.fromM), Math.round(s.toM), s.routeKmh]), [[0, 3000, 38.4], [3000, 6000, 45.1]]);
  assert.deepEqual([joined.routeKmh, joined.routeKmhMax], [38.4, 45.1]);
  assert.deepEqual(single.sections.map((s) => [Math.round(s.fromM), Math.round(s.toM), Math.round(s.routeKmh * 10) / 10]), [[6000, 10000, 60]]);
});

test('neighbouring stretches at the same route km/h are one section', () => {
  const r = { ...reading, rel: [[0, 0.3, 0.55, 42, 0], [0.3, 0.6, 0.55, 42, 0], [0.6, 1, 0.9, 60, 0]], segs: [[0, 0.6, 40], [0.6, 1, 60]] };
  const [joined] = detailPieces({ ...g, readings: [r] }, r);
  assert.equal(joined.sections.length, 1);
  assert.deepEqual([Math.round(joined.sections[0].toM), joined.sections[0].routeKmh], [6000, 40]);
});
