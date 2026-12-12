// LinkPulse's day history (1.17.0): today from 3am, the days to compare it with, and the past week by hour, for the
// Forecast and history section. Pure helpers; no Google client imports, so tests run without npm install.
//
// A "day" here runs from DAY_START_HOUR (3am SGT) to 3am the next morning, so a late-night queue stays on the day it
// started and the chart never cuts through the evening peak's tail. Every day below is such a day, named by the date
// it starts on. At 1am on Sunday, "today" is still Saturday's day.
//
// For each crossing and direction:
//   today       every real reading since today's 3am
//   yesterday   every real reading of the day before
//   last_week   every real reading of the same weekday a week ago
//   typical     the same weekday over the last `weeks` weeks (4 unless HISTORY_TYPICAL_WEEKS says otherwise),
//               averaged on a `binMin`-minute grid: each day's readings in a bin are averaged first, so a day read
//               every 5 minutes counts once like a day read every 20, then the days are averaged. A bin needs
//               `minDays` days, or it is left out (the chart then breaks the line rather than draw a one-day "average")
//   hours       the 7 days before today, hour by hour (the mean of the hour's readings; null with none): the heat map
//
// Only real readings: OK, a duration, not carried forward (carry.js). Nothing is interpolated. A point is
// [minute of the day (0 = 3am), seconds]; typical points add the number of days averaged.
//
// Which provider: the one the site shows for that crossing. Google Maps where it reads the route (Woodlands: the
// forecast's label), otherwise TomTom through calibration.js (Tuas; no model covers it, so TomTom's own time).

export const DAY_START_HOUR = 3;
export const MAX_WEEKS = 8;
const MIN_MS = 60000;
const DAY_MS = 24 * 60 * MIN_MS;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "YYYY-MM-DDTHH:MM" (SGT wall clock) <-> ms on the same wall clock (parsed as UTC; the offset cancels out).
const parseMinute = (t) => Date.parse(`${t.slice(0, 16)}:00Z`);
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

// HISTORY_TYPICAL_WEEKS: how many past same weekdays the typical line averages. Anything else throws at startup.
export function parseWeeks(value, fallback = 4) {
  if (value == null || String(value).trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_WEEKS) {
    throw new Error(`HISTORY_TYPICAL_WEEKS must be a whole number from 1 to ${MAX_WEEKS}, got ${value}`);
  }
  return n;
}

// The start (wall-clock ms) of the day that `sgtMinute` falls in.
export function dayStart(sgtMinute, startHour = DAY_START_HOUR) {
  const ms = parseMinute(sgtMinute);
  if (!Number.isFinite(ms)) throw new Error(`not an SGT minute: ${sgtMinute}`);
  return Math.floor((ms - startHour * 60 * MIN_MS) / DAY_MS) * DAY_MS + startHour * 60 * MIN_MS;
}

// The first instant the query must cover: the start of the oldest day the file uses (the typical line's oldest week,
// which is also at least the heat map's 7 days). Wall-clock ms; the caller turns it into a UTC timestamp (-8 h).
export function windowStart(sgtMinute, weeks, startHour = DAY_START_HOUR) {
  return dayStart(sgtMinute, startHour) - Math.max(weeks, 1) * 7 * DAY_MS;
}

// For each crossing and direction, the route the site shows and where its rows come from: Google's route where Google
// reads one, else TomTom's. `routes`: routes.js ROUTES.
export function historySources(routes) {
  const out = [];
  for (const r of routes) {
    const mine = r.providers.includes('gmaps') ? 'gmaps' : r.providers.includes('tomtom') ? 'tomtom' : null;
    if (!mine) continue;
    if (out.some((s) => s.crossing === r.crossing && s.direction === r.direction)) continue;
    out.push({ crossing: r.crossing, direction: r.direction, route_id: r.route_id, provider: mine });
  }
  return out;
}

const round1 = (v) => Math.round(v * 10) / 10;

// rows: [{ t (SGT minute), route_id, sec }] from both tables (already calibrated where calibration applies), any order.
// sources: historySources(). now: the run's SGT minute.
export function buildDayHistory({ rows, sources, now, updatedAtSgt, weeks = 4, binMin = 20, minDays, startHour = DAY_START_HOUR }) {
  const need = minDays ?? Math.ceil(weeks / 2);
  const today = dayStart(now, startHour);
  const startMs = startHour * 60 * MIN_MS;
  const typicalDays = Array.from({ length: weeks }, (_, k) => today - (k + 1) * 7 * DAY_MS);
  const hourDays = Array.from({ length: 7 }, (_, k) => today - (7 - k) * DAY_MS);

  // route_id -> day start -> [[minute of day, sec], ...] in time order
  const byRoute = new Map();
  for (const r of rows || []) {
    if (r.sec == null || !Number.isFinite(Number(r.sec))) continue;
    const ms = parseMinute(r.t);
    if (!Number.isFinite(ms)) continue;
    const day = Math.floor((ms - startMs) / DAY_MS) * DAY_MS + startMs;
    const days = byRoute.get(r.route_id) ?? byRoute.set(r.route_id, new Map()).get(r.route_id);
    const list = days.get(day) ?? days.set(day, []).get(day);
    list.push([Math.round((ms - day) / MIN_MS), Math.round(Number(r.sec))]);
  }
  for (const days of byRoute.values()) for (const list of days.values()) list.sort((a, b) => a[0] - b[0]);

  const dayOf = (routeId, day) => ({ date: isoDate(day), points: byRoute.get(routeId)?.get(day) ?? [] });

  // Bin k is centred on minute k * binMin (half a bin either side), so readings on the grid sit on their own bin.
  function typical(routeId) {
    const bins = new Map(); // k -> [sum of day means, days]
    for (const day of typicalDays) {
      const pts = byRoute.get(routeId)?.get(day) ?? [];
      const perDay = new Map(); // k -> [sum, n]
      for (const [m, sec] of pts) {
        const k = Math.floor((m + binMin / 2) / binMin);
        const acc = perDay.get(k) ?? [0, 0];
        perDay.set(k, [acc[0] + sec, acc[1] + 1]);
      }
      for (const [k, [sum, n]] of perDay) {
        const acc = bins.get(k) ?? [0, 0];
        bins.set(k, [acc[0] + sum / n, acc[1] + 1]);
      }
    }
    const points = [...bins.entries()]
      .filter(([k, [, d]]) => d >= need && k * binMin < 24 * 60)
      .sort((a, b) => a[0] - b[0])
      .map(([k, [sum, d]]) => [k * binMin, Math.round(sum / d), d]);
    return { dates: typicalDays.map(isoDate), points };
  }

  function hours(routeId) {
    return hourDays.map((day) => {
      const acc = Array.from({ length: 24 }, () => [0, 0]);
      for (const [m, sec] of byRoute.get(routeId)?.get(day) ?? []) {
        const h = Math.floor(m / 60);
        if (h >= 0 && h < 24) { acc[h][0] += sec; acc[h][1] += 1; }
      }
      return { date: isoDate(day), sec: acc.map(([s, n]) => (n ? round1(s / n) : null)) };
    });
  }

  const crossings = {};
  for (const s of sources) {
    const c = crossings[s.crossing] ?? (crossings[s.crossing] = { provider: s.provider, directions: {} });
    c.directions[s.direction] = {
      route_id: s.route_id,
      today: dayOf(s.route_id, today),
      yesterday: dayOf(s.route_id, today - DAY_MS),
      last_week: dayOf(s.route_id, today - 7 * DAY_MS),
      typical: typical(s.route_id),
      hours: hours(s.route_id),
    };
  }

  return {
    version: 1,
    updated_at_sgt: updatedAtSgt,
    day_start_hour: startHour,
    today: isoDate(today),
    weekday: WEEKDAYS[new Date(today).getUTCDay()],
    point_format: ['minute_of_day', 'sec'],
    typical: { weeks, bin_min: binMin, min_days: need, point_format: ['minute_of_day', 'sec', 'days'] },
    hours_format: 'sec[h] is the mean of the readings from day_start_hour + h to the next hour; null with none',
    note: 'A day runs from day_start_hour SGT to the same hour the next morning and is named by the date it starts. '
      + 'Real readings only (status OK, not carried forward, never interpolated). Woodlands is Google Maps travel time, '
      + 'Tuas TomTom\'s (calibration.js); both are estimates for the road stretch, not measured crossings.',
    crossings,
  };
}
