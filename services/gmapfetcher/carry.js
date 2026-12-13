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

// Minutes between one provider's own readings (GMAPS_EVERY_MIN, TOMTOM_EVERY_MIN): a multiple of 10 that divides a
// day, so its grid of SGT times (:00, :20, :40 for 20) is the same every day. Anything else throws.
export function parseEvery(name, value, fallback) {
  const n = value == null || value === '' ? fallback : Number(value);
  if (!Number.isInteger(n) || n < BIN_MIN || n % BIN_MIN !== 0 || DAY_MIN % n !== 0) {
    throw new Error(`${name} must be a multiple of ${BIN_MIN} that divides 1440, got ${value}`);
  }
  return n;
}

const DAY_MIN = 24 * 60;

// The 10-minute SGT slot a run belongs to, as minutes since SGT midnight (a run that starts a few seconds late
// stays in its slot).
export function slotMinute(date) {
  const sgtMin = Math.floor((date.getTime() + 8 * 3600 * 1000) / MINUTE_MS);
  return (Math.floor(sgtMin / BIN_MIN) * BIN_MIN) % DAY_MIN;
}

// Whether a provider that reads every `everyMin` minutes is due on the run at `date`, when the scheduler calls every
// `tickMin` minutes (FETCH_INTERVAL_MIN): the run is the first tick in one of the provider's windows of `everyMin`
// minutes from SGT midnight. Which minutes the ticks fall on does not matter:
// - a tick at least as long as the cadence (scheduler 20, Google 20 or TomTom 10): every run, whether the ticks land
//   on :00, :20, :40 or on :10, :30, :50, and a late or hand-made run too;
// - a shorter tick (scheduler 10, Google 20): one run in each window, the one in its first 10 minutes (:00, :20, :40
//   for */10; :05, :25, :45 for 5-55/10).
// It trusts `tickMin`: with the scheduler at 10 and FETCH_INTERVAL_MIN still 20, Google would be called every run.
// checkCadence keeps the pair one where this gives evenly spaced readings.
export function isDue(date, everyMin, tickMin = BIN_MIN) {
  return slotMinute(date) % everyMin < tickMin;
}

// A provider's cadence and the scheduler's tick must divide one another (20 and 10, 20 and 20, 10 and 20, 60 and
// 20), or its readings would come unevenly (every 30 minutes on a 20-minute grid). Throws at startup otherwise.
export function checkCadence(name, everyMin, tickMin) {
  if (everyMin % tickMin !== 0 && tickMin % everyMin !== 0) {
    throw new Error(`${name} (${everyMin}) and FETCH_INTERVAL_MIN (${tickMin}) must divide one another`);
  }
  return everyMin;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

// Minutes from one of a provider's readings to its next: the next scheduler run (every `tickMin`) that is also on
// the provider's grid (every `everyMin`). It sets how many carried-forward copies a reading gets and the gap the
// snapshot fills. A 10-minute provider on a 20-minute scheduler still reads every 20.
export function readingInterval(everyMin, tickMin) {
  return (everyMin / gcd(everyMin, tickMin)) * tickMin;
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

// Insert rows with `insert(rows)`. If BigQuery rejects them because the table lacks some of `optionalColumns`
// ("no such field: <name>"), insert them again without the columns it names (all of them if it names none), up to
// once per optional column, so a schema step done late loses only those columns, never the readings. insertAll
// writes nothing when a row is rejected, so a retry cannot duplicate rows. Returns the columns that were dropped.
// Adds to a BigQuery table the NULLABLE columns in `fields` (BigQuery schema JSON, as in bq/*.json) that it does
// not have yet, keeping every existing column as it is. Adding a nullable column is the one schema change BigQuery
// allows in place; nothing is dropped, renamed or retyped. `table` needs getMetadata() and setMetadata(), as a
// @google-cloud/bigquery Table has. Returns the names added ([] when nothing was missing).
export async function ensureColumns(table, fields) {
  const [meta] = await table.getMetadata();
  const existing = meta?.schema?.fields || [];
  const have = new Set(existing.map((f) => String(f.name).toLowerCase()));
  const missing = fields.filter((f) => !have.has(String(f.name).toLowerCase()));
  if (!missing.length) return [];
  if (missing.some((f) => (f.mode || 'NULLABLE') !== 'NULLABLE')) throw new Error('ensureColumns adds NULLABLE columns only');
  await table.setMetadata({ schema: { fields: [...existing, ...missing] } });
  return missing.map((f) => f.name);
}

export async function insertWithFallback(insert, rows, optionalColumns = [], warn = () => {}) {
  let drop = [];
  for (let attempt = 0; ; attempt++) {
    const batch = drop.length
      ? rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.includes(k))))
      : rows;
    try {
      await insert(batch);
      return drop;
    } catch (err) {
      const detail = err?.errors ? JSON.stringify(err.errors) : '';
      const left = optionalColumns.filter((c) => !drop.includes(c));
      if (!left.length || attempt >= optionalColumns.length || !/no such field/i.test(detail)) throw err;
      const named = left.filter((c) => new RegExp(`no such field:?\\s*${c}\\b`, 'i').test(detail));
      drop = [...drop, ...(named.length ? named : left)];
      warn(`table lacks ${drop.join(', ')}; inserting without ${drop.length === 1 ? 'it' : 'them'}: ${detail.slice(0, 300)}`);
    }
  }
}
