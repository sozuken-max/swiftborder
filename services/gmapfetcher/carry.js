// Pure helpers for the BigQuery rows; no Google client imports, so tests run without npm install.

const MINUTE_MS = 60 * 1000;
const BIN_MIN = 10; // traffic_prediction.v_bins_10min

// Marks a carried-forward row. The table has no flag column, so the marker lives in error_message.
export const CARRY_TAG = 'carried_forward';

// SGT is UTC+8, no DST, so a fixed offset is safe.
export function toSgtParts(date) {
  const iso = new Date(date.getTime() + 8 * 3600 * 1000).toISOString();
  return { datetime: iso.slice(0, 19), date: iso.slice(0, 10) };
}

// Minutes between scheduled runs: a multiple of 10, at least 10. Anything else throws.
export function parseInterval(value, fallback = 20) {
  const n = value == null || value === '' ? fallback : Number(value);
  if (!Number.isInteger(n) || n < BIN_MIN || n % BIN_MIN !== 0) {
    throw new Error(`FETCH_INTERVAL_MIN must be a multiple of ${BIN_MIN}, got ${value}`);
  }
  return n;
}

// On/off switch from an env var: true/false, 1/0, yes/no, on/off (any case); unset or empty = fallback.
// Anything else throws, so a typo fails the revision at startup instead of silently stopping a provider.
export function parseFlag(name, value, fallback) {
  if (value == null || value.trim() === '') return fallback;
  const v = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(v)) return true;
  if (['false', '0', 'no', 'off'].includes(v)) return false;
  throw new Error(`${name} must be true or false, got ${value}`);
}

// The fetcher runs every `intervalMin`, but v_bins_10min, v_training_set and forecast-api expect one
// row per route in every 10-min bin (y_30 is 3 bins ahead; with 20-min rows it would always be empty).
// For each OK row observed at T, add a copy of the same reading at T+10, T+20, ... up to the next run.
// A copy uses only the reading at T (last observation carried forward), so no bin ever sees a later
// observation. Failed rows are not carried: a failed run leaves its bins empty, as before.
// Columns in `dropColumns` are left out of the copies (null in BigQuery): TomTom's route line and raw reply
// describe the reading itself, so they are stored once, on the real row.
export function carryForward(rows, intervalMin, dropColumns = []) {
  const out = [];
  for (const full of rows) {
    if (full.status !== 'OK') continue;
    const row = dropColumns.length
      ? Object.fromEntries(Object.entries(full).filter(([k]) => !dropColumns.includes(k)))
      : full;
    const t = Date.parse(row.observed_at);
    for (let m = BIN_MIN; m < intervalMin; m += BIN_MIN) {
      const at = new Date(t + m * MINUTE_MS);
      const sgt = toSgtParts(at);
      out.push({
        ...row,
        observed_at: at.toISOString(),
        observed_at_sgt: sgt.datetime,
        observed_date_sgt: sgt.date,
        error_message: `${CARRY_TAG} from ${row.observed_at}`,
      });
    }
  }
  return out;
}
