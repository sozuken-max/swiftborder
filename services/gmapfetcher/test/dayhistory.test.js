import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTES } from '../routes.js';
import { buildDayHistory, dayStart, historySources, parseWeeks, windowStart } from '../dayhistory.js';

const ms = (t) => Date.parse(`${t}:00Z`);
const day = (t) => new Date(t).toISOString().slice(0, 16);

const sources = [
  { crossing: 'woodlands', direction: 'SG_TO_MY', route_id: 'w', provider: 'gmaps' },
  { crossing: 'tuas', direction: 'SG_TO_MY', route_id: 't', provider: 'tomtom' },
];

test('a day runs from 3am to 3am and is named by the date it starts', () => {
  assert.equal(day(dayStart('2026-12-12T14:20')), '2026-12-12T03:00');
  assert.equal(day(dayStart('2026-12-12T03:00')), '2026-12-12T03:00');
  assert.equal(day(dayStart('2026-12-13T02:59')), '2026-12-12T03:00');
  assert.equal(day(dayStart('2026-12-13T00:10')), '2026-12-12T03:00');
});

test('the query window reaches back to the oldest typical day', () => {
  assert.equal(day(windowStart('2026-12-12T14:20', 4)), '2026-11-14T03:00');
  assert.equal(day(windowStart('2026-12-12T14:20', 1)), '2026-12-05T03:00');
});

test('HISTORY_TYPICAL_WEEKS: 1 to 8, 4 when unset', () => {
  assert.equal(parseWeeks(undefined), 4);
  assert.equal(parseWeeks(''), 4);
  assert.equal(parseWeeks('6'), 6);
  for (const bad of ['0', '9', '2.5', 'four']) assert.throws(() => parseWeeks(bad), /HISTORY_TYPICAL_WEEKS/);
});

test('each crossing and direction reads the provider the site shows: Google for Woodlands, TomTom for Tuas', () => {
  const s = historySources(ROUTES);
  assert.deepEqual(s.map((x) => [x.crossing, x.direction, x.provider]).sort(), [
    ['tuas', 'MY_TO_SG', 'tomtom'], ['tuas', 'SG_TO_MY', 'tomtom'],
    ['woodlands', 'MY_TO_SG', 'gmaps'], ['woodlands', 'SG_TO_MY', 'gmaps'],
  ]);
});

test('today, yesterday and last week are real readings by minute of the day', () => {
  const rows = [
    { t: '2026-12-12T03:00', route_id: 'w', sec: 900 },
    { t: '2026-12-12T14:20', route_id: 'w', sec: 2400 },
    { t: '2026-12-12T02:40', route_id: 'w', sec: 700 },   // yesterday's day (before 3am)
    { t: '2026-12-11T08:00', route_id: 'w', sec: 1500 },
    { t: '2026-12-05T08:20', route_id: 'w', sec: 1800 },
    { t: '2026-12-12T09:00', route_id: 't', sec: 600 },
  ];
  const h = buildDayHistory({ rows, sources, now: '2026-12-12T14:20', updatedAtSgt: '2026-12-12T14:20:05' });
  assert.equal(h.today, '2026-12-12');
  assert.equal(h.weekday, 'Saturday');
  assert.equal(h.day_start_hour, 3);
  const w = h.crossings.woodlands.directions.SG_TO_MY;
  assert.equal(h.crossings.woodlands.provider, 'gmaps');
  assert.deepEqual(w.today, { date: '2026-12-12', points: [[0, 900], [680, 2400]] });
  // yesterday runs on 6 h past its end: today's 3am reading is its minute 1440; today's 14:20 is past that
  assert.deepEqual(w.yesterday, { date: '2026-12-11', points: [[300, 1500], [1420, 700], [1440, 900]] });
  assert.deepEqual(w.last_week, { date: '2026-12-05', points: [[320, 1800]] });
  assert.deepEqual(h.crossings.tuas.directions.SG_TO_MY.today.points, [[360, 600]]);
});

test('typical: each day averaged in its bin first, then the days; a bin needs half the weeks', () => {
  const rows = [
    // 5 Dec: three readings round 8:00 (minute 300) average to 1200
    { t: '2026-12-05T07:55', route_id: 'w', sec: 1100 },
    { t: '2026-12-05T08:00', route_id: 'w', sec: 1200 },
    { t: '2026-12-05T08:05', route_id: 'w', sec: 1300 },
    // 28 Nov: one reading at 8:00
    { t: '2026-11-28T08:00', route_id: 'w', sec: 2400 },
    // 21 Nov alone at 9:00: one day of four is not enough
    { t: '2026-11-21T09:00', route_id: 'w', sec: 3000 },
    // a Friday is not a Saturday
    { t: '2026-12-04T08:00', route_id: 'w', sec: 9999 },
  ];
  const h = buildDayHistory({ rows, sources, now: '2026-12-12T10:00', weeks: 4 });
  const typ = h.crossings.woodlands.directions.SG_TO_MY.typical;
  assert.deepEqual(typ.dates, ['2026-12-05', '2026-11-28', '2026-11-21', '2026-11-14']);
  assert.deepEqual(typ.points, [[300, 1800, 2]]);
  assert.deepEqual(h.typical, { weeks: 4, bin_min: 20, min_days: 2, point_format: ['minute_of_day', 'sec', 'days'] });
});

test('hours: the 7 days before today, from 3am, the mean of each hour', () => {
  const rows = [
    { t: '2026-12-11T03:00', route_id: 't', sec: 600 },
    { t: '2026-12-11T03:40', route_id: 't', sec: 800 },
    { t: '2026-12-12T02:20', route_id: 't', sec: 1000 },
    { t: '2026-12-05T12:00', route_id: 't', sec: 500 },
  ];
  const h = buildDayHistory({ rows, sources, now: '2026-12-12T10:00' });
  const hours = h.crossings.tuas.directions.SG_TO_MY.hours;
  assert.deepEqual(hours.map((d) => d.date), ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
  assert.equal(hours[6].sec[0], 700);
  assert.equal(hours[6].sec[23], 1000);
  assert.equal(hours[0].sec[9], 500);
  assert.equal(hours[1].sec.every((v) => v === null), true);
});

test('a direction with no rows still has every part, empty', () => {
  const h = buildDayHistory({ rows: [], sources, now: '2026-12-12T10:00' });
  const t = h.crossings.tuas.directions.SG_TO_MY;
  assert.deepEqual(t.today.points, []);
  assert.deepEqual(t.typical.points, []);
  assert.equal(t.hours.length, 7);
});

test('past days run on 6 h past 3am, so the comparison carries on under a late forecast', () => {
  const rows = [
    // Saturday 5 Dec's next morning (Sunday 6 Dec 05:00) is its minute 1560; 09:00 is past the 6 h
    { t: '2026-12-06T05:00', route_id: 'w', sec: 1200 },
    { t: '2026-12-06T09:00', route_id: 'w', sec: 9999 },
    { t: '2026-11-29T05:00', route_id: 'w', sec: 1800 },
  ];
  const h = buildDayHistory({ rows, sources, now: '2026-12-13T01:00' });
  const w = h.crossings.woodlands.directions.SG_TO_MY;
  assert.equal(h.today, '2026-12-12');
  assert.equal(h.overlap_min, 360);
  assert.deepEqual(w.last_week.points, [[1560, 1200]]);
  assert.deepEqual(w.typical.points, [[1560, 1500, 2]]);
  // the heat map stays 24 hours a day: Sunday 6 Dec's 5am is its own row
  assert.equal(w.hours.find((d) => d.date === '2026-12-06').sec[2], 1200);
  assert.equal(w.hours.find((d) => d.date === '2026-12-05').sec.every((v) => v === null), true);
});
