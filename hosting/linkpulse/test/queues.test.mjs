// Queues by the traffic colours (js/data.js colourQueues, config.js TRAFFIC.queue). Run: node --test hosting/linkpulse/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colourQueues } from '../js/data.js';

// A 10 km route with checkpoint A at 3-4 km and B at 8-9 km. rel runs: [from, to, share, kmh, road type 1] (border road;
// share and km/h chosen to agree, so either gives the colour).
const zones = [{ name: 'A', from: 0.3, to: 0.4 }, { name: 'B', from: 0.8, to: 0.9 }];
const route = (rel) => ({ id: 'x', zones, readings: [{ t: 1, distanceM: 10000, segs: [[0, 1, 60]], rel: rel.map((r) => [...r, 1]) }] });
const green = 0.9, yellow = 0.5, orange = 0.3, red = 0.15;

test('the queue runs back from the exit over yellow and worse to the first green', () => {
  const q = colourQueues(route([[0, 0.1, green, 60], [0.1, 0.2, yellow, 25], [0.2, 0.3, orange, 15], [0.3, 0.4, 0.7, 11],
    [0.4, 0.6, green, 60], [0.6, 0.8, red, 7], [0.8, 0.9, 0.7, 11], [0.9, 1, green, 60]]));
  assert.deepEqual(q, [{ cp: 'A', from: 0.1, to: 0.4, back: false }, { cp: 'B', from: 0.6, to: 0.9, back: false }]);
});

test('a queue reaching the previous checkpoint\'s exit is a tailback', () => {
  const q = colourQueues(route([[0, 0.3, green, 60], [0.3, 0.4, 1, 10], [0.4, 0.8, yellow, 25], [0.8, 0.9, 1, 10], [0.9, 1, green, 60]]));
  assert.equal(q[0], null);
  assert.deepEqual(q[1], { cp: 'B', from: 0.4, to: 0.9, back: true });
});

test('inside a checkpoint yellow is normal processing: no queue; orange there starts one', () => {
  const clear = colourQueues(route([[0, 0.3, green, 60], [0.3, 0.4, 1, 10], [0.4, 0.8, green, 60], [0.8, 0.9, 0.7, 11], [0.9, 1, green, 60]]));
  assert.deepEqual(clear, [null, null]);
  // B: share 0.5 at 6 km/h from 8.5 km: orange, so the queue is 8.5-9 km.
  const q = colourQueues(route([[0, 0.3, green, 60], [0.3, 0.4, 1, 15], [0.4, 0.8, green, 60], [0.8, 0.85, 1, 15], [0.85, 0.9, 0.5, 6], [0.9, 1, green, 60]]));
  assert.deepEqual(q[1], { cp: 'B', from: 0.85, to: 0.9, back: false });
});

test('grey (no data) ends a queue, as green does', () => {
  const q = colourQueues({ ...route([]), readings: [{ t: 1, distanceM: 10000, segs: [], rel: [[0.2, 0.3, red, 5, 1], [0.3, 0.4, 1, 10, 1]] }] });
  assert.deepEqual(q[0], { cp: 'A', from: 0.2, to: 0.4, back: false });
});
