// TomTom calibration: the one place that turns a TomTom travel time into the crossing minutes the website shows.
// Pure helpers; no Google client imports, so tests run without npm install.
//
// Why: TomTom's live travel time (travelTimeInSeconds) runs well under the crossing times checkpoint.sg draws for
// Woodlands (raw error about 18-22 min over 8 days). Its map has no road through the arrival booths, and the
// SG -> JB evening queue backs up past our route's start. This model maps TomTom minutes to checkpoint.sg-like
// minutes.
//
// What it is calibrated against: checkpoint.sg's 7-day chart, digitised (29 Nov-2 Dec and 6-9 Dec 2026 for
// Woodlands; 7-9 Dec for Tuas). Those are checkpoint.sg's estimates, not measured crossings, so the result is "close
// to checkpoint.sg", not "accurate". Peaks remain weak: on the Wednesday mornings checkpoint.sg showed 85-90 min
// JB -> SG while TomTom read 36-42, and no scaling of TomTom recovers that. See docs/findings.md.
//
// Rules for every caller:
//   - BigQuery keeps TomTom's raw reply. Never write a calibrated value back to a table.
//   - Display data derived from TomTom goes through this file, so every map, card or chart agrees.
//   - A calibrated time is never below TomTom's own.
//   - Duration and speed change together: distance is fixed, so if the time is k times longer every speed is k
//     times slower, stretch by stretch, and the stretches still add up to the calibrated total.
//
// Model form, per route: minutes = a + b * TomTom minutes, with (a, b) chosen by the SGT time band and by
// weekday or weekend (Saturday, Sunday; public holidays count as weekdays). JB -> SG is a ridge regression on
// TomTom minutes, time band and band x weekend, rewritten here as one (a, b) per band. SG -> JB is a plain
// factor. Tuas is one straight line per direction, from 3 days only. Leave-one-day-out error against
// checkpoint.sg, per reading: JB -> SG 7.9 min (raw 18.5), SG -> JB 7.0 (raw 21.9), Tuas SG -> MY 4.6
// (raw 13.4), Tuas MY -> SG 4.4 (raw 10.8). The fit script is eval/studies/tomtom_calibration.py.

export const CALIBRATION_ID = 'checkpointsg-2026-12-09';

// Bands are [fromHour, toHour) in SGT wall-clock hours. Coefficients are [a, b] in minutes.
export const MODELS = {
  // JB -> SG Woodlands. Fitted mostly on the 6.6 km route; from 9 Dec (gmapfetcher 1.7.3) TomTom's route is
  // 7.17 km, so refit once a week of the longer route has a checkpoint.sg chart beside it.
  jb_to_woodlands: [
    { from: 0, to: 6, weekday: [16.588, 0.6602], weekend: [18.315, 0.6602] },
    { from: 6, to: 10, weekday: [28.049, 0.9229], weekend: [16.421, 0.9229] },
    { from: 10, to: 16, weekday: [25.704, 0.671], weekend: [29.331, 0.671] },
    { from: 16, to: 20, weekday: [21.914, 0.7439], weekend: [50.553, 0.7439] },
    { from: 20, to: 24, weekday: [14.244, 0.9217], weekend: [18.434, 0.9217] },
  ],
  // SG -> JB Woodlands: TomTom x 1.88 at every hour (per-day fits 1.71-2.03).
  mandai_to_shell_jb: [{ from: 0, to: 24, weekday: [0, 1.8797], weekend: [0, 1.8797] }],
  // Tuas, 7-9 Dec only (3 weekdays): treat as provisional.
  tuas_sg_to_my: [{ from: 0, to: 24, weekday: [15.924, 0.8691], weekend: [15.924, 0.8691] }],
  tuas_my_to_sg: [{ from: 0, to: 24, weekday: [18.711, 0.573], weekend: [18.711, 0.573] }],
};

// What a snapshot says about the numbers in it.
export const CALIBRATION_INFO = {
  id: CALIBRATION_ID,
  target: "checkpoint.sg's chart (its estimates, not measured crossings)",
  applies_to: 'live time (sec) and every speed derived from it; free_sec, typical_sec and jam delay_sec stay raw',
  raw_in: 'BigQuery causeway.travel_times_tomtom, and sec_raw beside each calibrated time',
};

// "YYYY-MM-DDTHH:MM" (SGT wall clock) -> { hour (fractional), weekend } or null.
function clock(t) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(t || '');
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); // the date is already SGT; 0 Sunday, 6 Saturday
  return { hour: h + mi / 60, weekend: dow === 0 || dow === 6 };
}

// [a, b] for a route at an SGT time, or null (route not calibrated, or no usable time).
export function coefficients(routeId, t) {
  const bands = MODELS[routeId];
  const c = clock(t);
  if (!bands || !c) return null;
  const band = bands.find((b) => c.hour >= b.from && c.hour < b.to);
  return band ? (c.weekend ? band.weekend : band.weekday) : null;
}

// THE wrapper: TomTom seconds at SGT time `t` -> calibrated seconds (whole). Null stays null; a route or time
// the model does not cover keeps TomTom's value; the result is never below TomTom's.
export function calibratedSec(routeId, sec, t) {
  if (sec == null || !Number.isFinite(sec)) return sec ?? null;
  const ab = coefficients(routeId, t);
  if (!ab) return sec;
  const minutes = ab[0] + ab[1] * (sec / 60);
  return Math.round(Math.max(sec, minutes * 60));
}

const round2 = (v) => Math.round(v * 100) / 100;

// Speed multiplier for one calibrated time: TomTom seconds / calibrated seconds (1 when nothing changed).
function speedFactor(raw, cal) {
  return raw > 0 && cal > 0 ? raw / cal : 1;
}

// A route-map reading (routemap.js compactReading) with its live time calibrated, every stretch and jam speed
// slowed by the same factor, and TomTom's own time kept as sec_raw.
export function calibrateReading(routeId, reading) {
  if (!reading) return reading;
  const cal = calibratedSec(routeId, reading.sec, reading.t);
  const f = speedFactor(reading.sec, cal);
  return {
    ...reading,
    sec: cal,
    sec_raw: reading.sec ?? null,
    segs: (reading.segs || []).map(([a, b, kmh]) => [a, b, round2(kmh * f)]),
    jams: (reading.jams || []).map(([a, b, delay, kmh, mag]) => [a, b, delay, kmh == null ? null : round2(kmh * f), mag]),
  };
}

// A 24-hour snapshot point [t, sec, speed_kmh, interpolated] -> [t, sec, speed_kmh, interpolated, sec_raw], sec
// and speed calibrated.
export function calibratePoint(routeId, [t, sec, kmh, interpolated]) {
  const cal = calibratedSec(routeId, sec, t);
  const f = speedFactor(sec, cal);
  return [t, cal, kmh == null ? null : round2(kmh * f), interpolated, sec ?? null];
}
