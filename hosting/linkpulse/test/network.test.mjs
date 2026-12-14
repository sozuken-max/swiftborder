// The road network To Johor (js/data.js networkLines, gmapfetcher 1.22.0 `network`). Run: node --test hosting/linkpulse/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkLines } from '../js/data.js';
import { TRAFFIC, NETWORK_DRAW } from '../js/config.js';

const types = ['Motorway', 'International road', 'Major road', 'Secondary road', 'Connecting road', 'Major local road'];
const pts = [[1.42, 103.77], [1.421, 103.77]];
// [points, kmh, share, closed, road type, one_side, main]
const net = { rows: [
  [pts, 90, 0.95, 0, 0, 0, 1],      // the BKE, clear
  [pts, 50, 0.9, 0, 0, 0, 1],       // the BKE at 50 km/h: yellow by km/h on a motorway
  [pts, 18, 0.3, 0, 2, 1, 0],       // a side road, one direction of a two-way road, slow
  [pts, null, null, 0, 4, 0, 0],    // a ramp with no reading: left out
  [pts, 30, 0.9, 1, 3, 0, 0],       // closed: dark red
  [[pts[0]], 40, 0.9, 0, 2, 0, 0],  // a single point: left out
] };

test('each line takes its colour by the V1 rules, by its own road type', () => {
  const lines = networkLines(net, types);
  assert.deepEqual(lines.map((l) => TRAFFIC.names[l.score]), ['green', 'yellow', 'red', 'dark_red']);
  assert.equal(lines[0].color, TRAFFIC.colors[0]);
});

test('lines with no reading draw nothing (no grey base, as on Google Maps)', () => {
  assert.equal(networkLines(net, types).length, 4);
  assert.deepEqual(networkLines({ rows: [] }, types), []);
  assert.deepEqual(networkLines(null, types), []);
});

test('two-way roads are marked for the offset; widths: BKE and expressways full, the rest thinner', () => {
  const [bke, , side, closed] = networkLines(net, types);
  assert.equal(side.one, 1);
  assert.equal(bke.one, 0);
  assert.equal(bke.k, 1);
  assert.equal(side.k, NETWORK_DRAW.minorScale);
  assert.equal(closed.k, NETWORK_DRAW.minorScale);
  assert.deepEqual(side.c, pts);
});
