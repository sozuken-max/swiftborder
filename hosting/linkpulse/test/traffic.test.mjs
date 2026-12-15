// LinkPulse's traffic colour rules (js/traffic.js, config.js TRAFFIC), on the V1 proposal's own examples and the
// Woodlands readings of 14 Dec 2026. Run: node --test hosting/linkpulse/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreOf, scoreParts, heldScore, classOf, scoreColor } from '../js/traffic.js';
import { TRAFFIC } from '../js/config.js';

const name = (s) => (s == null ? 'unknown' : TRAFFIC.names[s]);
const score = (input) => name(scoreOf(input));

test('roads take the lighter of share of normal (A) and km/h (B), checkpoints the darker', () => {
  // Motorway: km/h 50 / 40 / 20 / 10, share 0.56 / 0.44 / 0.22 / 0.11.
  assert.equal(score({ share: 1, kmh: 90, cls: 'motorway' }), 'green');
  assert.equal(score({ share: 0.5, kmh: 45, cls: 'motorway' }), 'yellow'); // both yellow
  assert.equal(score({ share: 0.3, kmh: 27, cls: 'motorway' }), 'orange');
  assert.equal(score({ share: 0.15, kmh: 13, cls: 'motorway' }), 'red');
  assert.equal(score({ share: 0.05, kmh: 5, cls: 'motorway' }), 'dark_red');
  // Border road: km/h 30 / 20 / 10 / 5, share 0.6 / 0.4 / 0.2 / 0.1.
  // TomTom's normal 80 at 26 km/h: share 0.33, A orange; B green (26 is clear for a border road). Lighter: yellow.
  assert.equal(score({ share: 0.325, kmh: 26, cls: 'border_road' }), 'yellow');
  assert.equal(score({ share: 0.5, kmh: 40, cls: 'border_road' }), 'green'); // A yellow, B green
  // A slow road moving at its own normal: the share keeps it green.
  assert.equal(score({ share: 0.75, kmh: 20, cls: 'border_road' }), 'green');
  assert.equal(score({ share: 0.07, kmh: 4, cls: 'border_road' }), 'dark_red');
  // Immigration: km/h 15 / 10 / 5 / 3, share 1 / 0.67 / 0.33 / 0.2; the darker of the two.
  assert.equal(score({ share: 1, kmh: 11, cls: 'immigration' }), 'yellow'); // at TomTom's normal, 11 km/h: B yellow
  assert.equal(score({ share: 1, kmh: 16, cls: 'immigration' }), 'green');
  assert.equal(score({ share: 0.7, kmh: 8, cls: 'immigration' }), 'orange'); // A yellow, B orange
  assert.equal(score({ share: 0.4, kmh: 12, cls: 'immigration' }), 'orange'); // A orange, B yellow
  assert.equal(score({ share: 0.25, kmh: 3, cls: 'immigration' }), 'red');
  assert.equal(score({ share: 0.1, kmh: 2, cls: 'immigration' }), 'dark_red');
  assert.equal(score({ share: 0, kmh: 0, cls: 'immigration' }), 'dark_red');
  // 'darker' at the top level takes the worse of the two on a class without its own.
  assert.equal(name(scoreOf({ share: 0.5, kmh: 40, cls: 'border_road' }, 0, { ...TRAFFIC, combine: 'darker' })), 'yellow');
  assert.equal(TRAFFIC.rules.immigration.combine, 'darker');
});

test('no share (Tuas): km/h alone on the class\'s own floors; no km/h: the share alone', () => {
  for (const [kmh, want] of [[16, 'green'], [12, 'yellow'], [6, 'orange'], [4, 'red'], [2, 'dark_red']]) {
    assert.equal(score({ share: null, kmh, cls: 'immigration' }), want, `checkpoint ${kmh} km/h`);
  }
  assert.equal(score({ share: null, kmh: 12, cls: 'border_road' }), 'orange');
  assert.equal(score({ share: 0.3, kmh: null, cls: 'border_road' }), 'orange');
});

test('missing or invalid data is unknown (grey), never green', () => {
  assert.equal(score({ share: null, kmh: null, cls: 'border_road' }), 'unknown');
  assert.equal(score({ share: 7, kmh: null, cls: 'border_road' }), 'unknown');
  assert.equal(score({ share: 0.9, kmh: 90, cls: 'no_such_class' }), 'unknown');
  assert.equal(scoreColor(null), TRAFFIC.unknown);
  // No share but km/h: B alone, unless requireShare.
  assert.equal(score({ share: null, kmh: 40, cls: 'border_road' }), 'green');
  assert.equal(name(scoreOf({ share: null, kmh: 40, cls: 'border_road' }, 0, { ...TRAFFIC, requireShare: true })), 'unknown');
  assert.equal(score({ share: 0.9, kmh: 90, cls: 'motorway', closed: true }), 'dark_red');
});

test('hysteresis, when turned on: a value within the margin of the threshold it crossed keeps the colour before', () => {
  // Share alone (no km/h), motorway: green from 0.556, yellow from 0.444.
  const on = { ...TRAFFIC, hysteresis: { share: 0.03, kmh: 2, readings: 3, maxGapMin: 25 } };
  assert.equal(name(heldScore({ share: 0.54, kmh: null, cls: 'motorway' }, 0, on)), 'green');
  assert.equal(name(heldScore({ share: 0.52, kmh: null, cls: 'motorway' }, 0, on)), 'yellow');
  assert.equal(name(heldScore({ share: 0.57, kmh: null, cls: 'motorway' }, 1, on)), 'yellow');
  assert.equal(name(heldScore({ share: 0.4, kmh: null, cls: 'motorway' }, 0, on)), 'orange');
  assert.equal(name(heldScore({ share: 0.54, kmh: null, cls: 'motorway' }, null, on)), 'yellow');
});

test('hysteresis off (the setting now): every reading stands alone', () => {
  assert.equal(TRAFFIC.hysteresis.share, 0);
  assert.equal(TRAFFIC.hysteresis.kmh, 0);
  assert.equal(name(heldScore({ share: 0.54, kmh: null, cls: 'motorway' }, 0)), 'yellow');
  assert.equal(name(heldScore({ share: 0.39, kmh: 25, cls: 'border_road' }, 2)), 'yellow');
});

test('classes: checkpoint first, then route overrides, road names, road types, default', () => {
  assert.equal(classOf({ roadType: 'Motorway' }), 'motorway');
  assert.equal(classOf({ roadType: 'International road' }), 'border_road');
  assert.equal(classOf({ inCheckpoint: true, roadType: 'Motorway' }), 'immigration');
  const cfg = { ...TRAFFIC, classes: { ...TRAFFIC.classes, routes: { r: [{ fromM: 0, toM: 500, cls: 'motorway' }] }, roadNames: { 'MANDAI ROAD': 'motorway' } } };
  assert.equal(classOf({ routeId: 'r', m: 100 }, cfg), 'motorway');
  assert.equal(classOf({ routeId: 'r', m: 600 }, cfg), 'border_road');
  assert.equal(classOf({ roadName: 'MANDAI ROAD' }, cfg), 'motorway');
});

test('config: five colours, floors best first, share and km/h floors agreeing at 90 / 50 / 15 km/h', () => {
  assert.equal(TRAFFIC.colors.length, 5);
  assert.equal(TRAFFIC.names.length, 5);
  const desc = (xs) => xs.every((x, i) => !i || x < xs[i - 1]);
  for (const r of Object.values(TRAFFIC.rules)) assert.ok(desc(r.kmh) && desc(r.share) && r.kmh.length === 4 && r.share.length === 4);
  // The speeds the floors were chosen at (not used by the code): share = km/h / speed, to 2 decimals.
  for (const [cls, speed] of [['motorway', 90], ['border_road', 50], ['immigration', 15]]) {
    assert.deepEqual(TRAFFIC.rules[cls].share, TRAFFIC.rules[cls].kmh.map((k) => +(k / speed).toFixed(2)), cls);
  }
});

test('score parts for the backend page: A and B beside the score', () => {
  assert.deepEqual(scoreParts({ share: 0.325, kmh: 26, cls: 'border_road' }), { a: 2, b: 1, score: 1 });
  assert.deepEqual(scoreParts({ share: null, kmh: null, cls: 'border_road' }), { a: null, b: null, score: null });
  assert.equal(scoreParts({ closed: true, cls: 'motorway' }).score, 4);
});

test('normal speed for the backend page: tile km/h / share, with the range rounding allows', async () => {
  const { normalSpeed } = await import('../js/data.js');
  const a = normalSpeed(15, 0.17); // 88 km/h, now to 1 km/h
  assert.equal(Math.round(a.kmh), 88);
  assert.ok(a.lo > 80 && a.hi < 96);
  const old = normalSpeed(15, 0.17, 5, 0.01); // the same reading in steps of 5, share to 2 decimals: much wider
  assert.ok(old.hi - old.lo > 25);
  assert.equal(normalSpeed(0, 0.5), null);
  assert.equal(normalSpeed(10, 0), null);
  assert.equal(normalSpeed(null, 0.5), null);
});
