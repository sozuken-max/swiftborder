// LinkPulse's traffic colour rules (js/traffic.js, config.js TRAFFIC), on the V1 proposal's own examples and the
// Woodlands readings of 14 Dec 2026. Run: node --test hosting/linkpulse/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreOf, scoreParts, heldScore, classOf, scoreColor } from '../js/traffic.js';
import { TRAFFIC } from '../js/config.js';

const name = (s) => (s == null ? 'unknown' : TRAFFIC.names[s]);
const score = (input) => name(scoreOf(input));

test('motorway and border road: the worse of share of normal (A) and km/h (B)', () => {
  assert.equal(score({ share: 0.9, kmh: 90, cls: 'motorway' }), 'green');
  assert.equal(score({ share: 0.9, kmh: 50, cls: 'motorway' }), 'yellow'); // B: 45-65
  assert.equal(score({ share: 0.35, kmh: 70, cls: 'motorway' }), 'orange'); // A: 30-40%
  // A border road with a normal of about 85 km/h at 40: 47% of normal, yellow (orange before 15 Dec).
  assert.equal(score({ share: 0.47, kmh: 40, cls: 'border_road' }), 'yellow');
  assert.equal(score({ share: 0.5, kmh: 45, cls: 'motorway' }), 'yellow'); // A green from 50%, B 45-65
  assert.equal(score({ share: 0.25, kmh: 90, cls: 'motorway' }), 'red'); // A: 20-30%
  assert.equal(score({ share: 0.9, kmh: 11, cls: 'border_road' }), 'red'); // B: 5-12
  assert.equal(score({ share: 0.9, kmh: 4, cls: 'border_road' }), 'dark_red');
  // The Causeway's last 488 m To Singapore, 17:22: TomTom 75% of a 27 km/h normal, 20 km/h. Green by share alone.
  assert.equal(score({ share: 0.75, kmh: 20, cls: 'border_road' }), 'yellow');
  assert.equal(score({ share: 0.07, kmh: 5, cls: 'border_road' }), 'dark_red');
});

test('immigration: time against normal time', () => {
  // A 2-minute normal: 2 to 2.5 min yellow, then orange to 4, red to 6, dark red from 6.
  for (const [min, want] of [[2, 'yellow'], [2.4, 'yellow'], [2.5, 'orange'], [3, 'orange'], [4, 'red'], [6, 'dark_red']]) {
    assert.equal(score({ share: 2 / min, kmh: 5, cls: 'immigration' }), want, `${min} min`);
  }
  assert.equal(score({ share: 1, kmh: 30, cls: 'immigration' }), 'yellow'); // at the normal speed
  assert.equal(score({ share: 1.2, kmh: 30, cls: 'immigration' }), 'green'); // faster than normal: rare
  assert.equal(score({ share: 0, kmh: 0, cls: 'immigration' }), 'dark_red');
  // No share (Tuas): km/h on border road B, 30/20/12/5.
  for (const [kmh, want] of [[35, 'green'], [25, 'yellow'], [15, 'orange'], [7, 'red'], [3, 'dark_red']]) {
    assert.equal(score({ share: null, kmh, cls: 'immigration' }), want, `${kmh} km/h`);
  }
  assert.deepEqual(scoreParts({ share: null, kmh: 15, cls: 'immigration' }), { a: null, b: 2, ratio: null, score: 2 });
  assert.equal(name(scoreOf({ share: null, kmh: 15, cls: 'immigration' }, 0, { ...TRAFFIC, immigration: { ...TRAFFIC.immigration, noShareClass: null } })), 'unknown');
  // A fixed normal speed for every checkpoint, when set, wins over the share.
  assert.equal(name(scoreOf({ share: 1, kmh: 3, cls: 'immigration' }, 0, { ...TRAFFIC, immigration: { ...TRAFFIC.immigration, normalKmh: 9 } })), 'dark_red');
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
  // On the earlier A thresholds (80/60/40/20%), which these values were written for.
  const on = { ...TRAFFIC, relative: [0.8, 0.6, 0.4, 0.2], hysteresis: { share: 0.03, kmh: 2, readings: 3, maxGapMin: 25 } };
  assert.equal(name(heldScore({ share: 0.79, kmh: 90, cls: 'motorway' }, 0, on)), 'green');
  assert.equal(name(heldScore({ share: 0.76, kmh: 90, cls: 'motorway' }, 0, on)), 'yellow');
  assert.equal(name(heldScore({ share: 0.81, kmh: 90, cls: 'motorway' }, 1, on)), 'yellow');
  assert.equal(name(heldScore({ share: 0.5, kmh: 90, cls: 'motorway' }, 0, on)), 'orange');
  assert.equal(name(heldScore({ share: 0.79, kmh: 90, cls: 'motorway' }, null, on)), 'yellow');
});

test('hysteresis off (the setting now): every reading stands alone', () => {
  assert.equal(TRAFFIC.hysteresis.share, 0);
  assert.equal(TRAFFIC.hysteresis.kmh, 0);
  assert.equal(name(heldScore({ share: 0.49, kmh: 90, cls: 'motorway' }, 0)), 'yellow');
  assert.equal(name(heldScore({ share: 0.61, kmh: 25, cls: 'border_road' }, 2)), 'yellow');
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

test('config: five colours, thresholds best first', () => {
  assert.equal(TRAFFIC.colors.length, 5);
  assert.equal(TRAFFIC.names.length, 5);
  const desc = (xs) => xs.every((x, i) => !i || x < xs[i - 1]);
  assert.ok(desc(TRAFFIC.relative));
  for (const xs of Object.values(TRAFFIC.absolute)) assert.ok(desc(xs) && xs.length === 4);
  assert.ok(TRAFFIC.immigration.timeRatio.every((x, i, a) => !i || x > a[i - 1]));
});

test('score parts for the backend page: A, B and the checkpoint ratio beside the score', () => {
  assert.deepEqual(scoreParts({ share: 0.36, kmh: 30, cls: 'border_road' }), { a: 2, b: 0, ratio: null, score: 2 });
  assert.deepEqual(scoreParts({ share: 0.5, kmh: 5, cls: 'immigration' }), { a: null, b: null, ratio: 2, score: 3 });
  assert.deepEqual(scoreParts({ share: null, kmh: null, cls: 'border_road' }), { a: null, b: null, ratio: null, score: null });
  assert.equal(scoreParts({ closed: true, cls: 'motorway' }).score, 4);
});

test('normal speed for the backend page: tile km/h / share, with the range rounding allows', async () => {
  const { normalSpeed } = await import('../js/data.js');
  const a = normalSpeed(15, 0.17); // 88 km/h, now to 1 km/h
  assert.equal(Math.round(a.kmh), 88);
  assert.ok(a.lo > 80 && a.hi < 96);
  const old = normalSpeed(15, 0.17, 5); // the same reading in steps of 5: much wider
  assert.ok(old.hi - old.lo > 25);
  assert.equal(normalSpeed(0, 0.5), null);
  assert.equal(normalSpeed(10, 0), null);
  assert.equal(normalSpeed(null, 0.5), null);
});
