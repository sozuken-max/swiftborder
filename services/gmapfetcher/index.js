import { http } from '@google-cloud/functions-framework';
import { Client } from '@googlemaps/google-maps-services-js';
import { BigQuery } from '@google-cloud/bigquery';
import { Storage } from '@google-cloud/storage';
import { fillCalibrated, fillMidpoints } from './snapshot.js';
import { CARRY_TAG, carryForward, checkCadence, ensureColumns, insertWithFallback, isDue, parseEvery, parseFlag, parseInterval, readingInterval, toSgtParts } from './carry.js';
import { RAW_COLUMNS, applyTomTomResponse, flagOffRoute, tomtomDestination, tomtomRawColumns, tomtomUrl } from './tomtom.js';
import { ROUTES, routesFor } from './routes.js';
import { buildRouteMap, parseHours, relOf } from './routemap.js';
import { CALIBRATION_COLUMNS, annotateRows, calibrationInfo, calibratePoint, makeCalibrator } from './calibration.js';
import { makeModelLoader, parseModel } from './modelsource.js';
import { readFileSync } from 'node:fs';
import { NETWORK, buildNetwork, feederNetwork, joinShares, spineLines, tilesFor } from './feeders.js';
import { APPROACH_TILES, approachSpeeds, buildApproaches, checkRelative, decodeTile, flowTileUrl, networkLevels, previousApproaches, relativeLevel } from './flowtiles.js';
import { parseIds, parseMinutes } from './cameras.js';
import { runCameraHistory } from './camerarun.js';
import { buildDayHistory, historySources, parseWeeks, windowStart } from './dayhistory.js';

const MAPS_KEY = process.env.GOOGLE_MAPS_API_KEY;
const TOMTOM_KEY = process.env.TOMTOM_API_KEY;
// Each provider is switched on or off on its own. Google stays on and TomTom off unless set.
const GMAPS_ENABLED = parseFlag('GMAPS_ENABLED', process.env.GMAPS_ENABLED, true);
const TOMTOM_ENABLED = parseFlag('TOMTOM_ENABLED', process.env.TOMTOM_ENABLED, false);
const BQ_DATASET = process.env.BQ_DATASET || 'causeway';
const BQ_TABLE = process.env.BQ_TABLE || 'travel_times';
// TomTom rows go to their own table: v_bins_10min averages every OK row in a bin, so sharing
// travel_times would blend the two providers into the training set and forecast-api.
const TOMTOM_BQ_TABLE = process.env.TOMTOM_BQ_TABLE || 'travel_times_tomtom';
const BQ_LOCATION = process.env.BQ_LOCATION || 'US';
const SNAPSHOT_BUCKET = process.env.SNAPSHOT_BUCKET || 'swiftborder-public';
const SNAPSHOT_OBJECT = process.env.SNAPSHOT_OBJECT || 'traffic-24h.json';
const TOMTOM_SNAPSHOT_OBJECT = process.env.TOMTOM_SNAPSHOT_OBJECT || 'traffic-24h-tomtom.json';
// The website's live route maps (TomTom only): the last ROUTE_MAP_HOURS of readings, compacted.
const ROUTE_MAP_OBJECT = process.env.ROUTE_MAP_OBJECT || 'route-map-tomtom.json';
const ROUTE_MAP_HOURS = parseHours(process.env.ROUTE_MAP_HOURS);
// LinkPulse's approach roads (flowtiles.js): TomTom flow tiles, off unless set. Needs TOMTOM_ENABLED and the key.
const APPROACHES_ENABLED = parseFlag('APPROACHES_ENABLED', process.env.APPROACHES_ENABLED, false);
const APPROACHES_OBJECT = process.env.APPROACHES_OBJECT || 'approaches-tomtom.json';
const APPROACH_ROADS = JSON.parse(readFileSync(new URL('./approach-roads.json', import.meta.url), 'utf8'));
// The To Singapore route's own roads at Woodlands (scripts/build_route_roads.mjs), matched from the same tiles.
const ROUTE_ROADS_MY = JSON.parse(readFileSync(new URL('./approach-roads-my.json', import.meta.url), 'utf8'));
// LinkPulse's road network To Johor (feeders.js, 1.22.0): every road flowing into the BKE, NETWORK_REACH_M up each
// road, from zoom 13 flow tiles (8 tiles per style: 16 calls a run). On with the approaches unless set off.
const NETWORK_ENABLED = parseFlag('NETWORK_ENABLED', process.env.NETWORK_ENABLED, true);
const NETWORK_REACH_M = Number(process.env.NETWORK_REACH_M) > 0 ? Math.min(5000, Number(process.env.NETWORK_REACH_M)) : NETWORK.reachM;
const NETWORK_SPINE = spineLines(APPROACH_ROADS);
const NETWORK_TILES = tilesFor(NETWORK_SPINE, NETWORK_REACH_M + NETWORK.marginM, NETWORK.zoom);
// The TomTom -> Google model (calibration.js, modelsource.js): "bundled" (models/tomtom-to-google.json, shipped with
// the service), "gs://bucket/object" (a retrained model, falling back to the bundled one) or "off". This service only
// reads models; retraining is services/tomtomcal, run by hand.
const CALIBRATION_MODEL_URI = process.env.CALIBRATION_MODEL_URI || 'bundled';
// Read and checked at startup: a bundled model that fails its own checks stops the deploy rather than going live.
// The calibrated columns (1.14.0). The fetcher adds them to travel_times_tomtom itself, once per instance, so no
// schema command is needed; see ensureTableColumns.
const CALIBRATION_FIELDS = JSON.parse(readFileSync(new URL('./bq/travel_times_tomtom_calibration_columns.json', import.meta.url), 'utf8'));
const BUNDLED_MODEL = parseModel(readFileSync(new URL('./models/tomtom-to-google.json', import.meta.url), 'utf8'), 'bundled');
// LinkPulse's camera history (cameras.js): the last CAMERA_WINDOW_MIN of LTA frames per camera, as CAMERA_OBJECT in
// the public bucket, off unless set. Independent of the providers and of FETCH_INTERVAL_MIN: each run asks the feed
// only for the time since its newest frame. CAMERA_COPY keeps a copy of each frame in the same bucket (cameras/...),
// which the site falls back to if an LTA link stops working.
const CAMERAS_ENABLED = parseFlag('CAMERAS_ENABLED', process.env.CAMERAS_ENABLED, false);
const CAMERA_COPY = parseFlag('CAMERA_COPY', process.env.CAMERA_COPY, false);
const CAMERA_OBJECT = process.env.CAMERA_OBJECT || 'camera-history.json';
const CAMERA_IDS = parseIds(process.env.CAMERA_IDS);
const CAMERA_WINDOW_MIN = parseMinutes('CAMERA_WINDOW_MIN', process.env.CAMERA_WINDOW_MIN, 60, 10, 180);
// Must stay below the shortest gap between LTA's frames (280 s on 2026-12-12), or a frame can fall between asks.
const CAMERA_PROBE_MIN = parseMinutes('CAMERA_PROBE_MIN', process.env.CAMERA_PROBE_MIN, 4, 1, 4);
// LinkPulse's day history (dayhistory.js): today from 3am, yesterday, the same day last week and the same weekday over
// the last HISTORY_TYPICAL_WEEKS weeks, plus the past 7 days by hour, as HISTORY_OBJECT in the public bucket. Off unless
// set. Reads both tables; writes nothing to BigQuery.
const HISTORY_ENABLED = parseFlag('HISTORY_ENABLED', process.env.HISTORY_ENABLED, false);
const HISTORY_OBJECT = process.env.HISTORY_OBJECT || 'day-history.json';
const HISTORY_TYPICAL_WEEKS = parseWeeks(process.env.HISTORY_TYPICAL_WEEKS);
// How often Cloud Scheduler `Gmap-Woodlands` calls this service (its tick). Should match the job's cadence.
const FETCH_INTERVAL_MIN = parseInterval(process.env.FETCH_INTERVAL_MIN);
// How often each provider reads. Google stays at 20 for the Distance Matrix free tier (2 routes, about 4,500 a
// month); TomTom can read every 10 (4 routes, about 17,900 a month of its 20,000) once the scheduler ticks every
// 10. A run calls a provider on the first tick of each of its windows (carry.js isDue), so with the scheduler at
// 20 both read every run, as before 1.19.0, whichever minutes the ticks fall on. Neither reads faster than the
// tick. The decision trusts FETCH_INTERVAL_MIN: set it to 10 before the scheduler goes to every 10 minutes, or
// Google is called on every run until it is.
const GMAPS_EVERY_MIN = checkCadence('GMAPS_EVERY_MIN', parseEvery('GMAPS_EVERY_MIN', process.env.GMAPS_EVERY_MIN, 20), FETCH_INTERVAL_MIN);
const TOMTOM_EVERY_MIN = checkCadence('TOMTOM_EVERY_MIN', parseEvery('TOMTOM_EVERY_MIN', process.env.TOMTOM_EVERY_MIN, 10), FETCH_INTERVAL_MIN);

if (TOMTOM_BQ_TABLE === BQ_TABLE) {
  throw new Error(`TOMTOM_BQ_TABLE must differ from BQ_TABLE (${BQ_TABLE})`);
}
if ([SNAPSHOT_OBJECT, TOMTOM_SNAPSHOT_OBJECT].includes(ROUTE_MAP_OBJECT)) {
  throw new Error(`ROUTE_MAP_OBJECT must differ from both snapshot objects (${ROUTE_MAP_OBJECT})`);
}
if ([SNAPSHOT_OBJECT, TOMTOM_SNAPSHOT_OBJECT, ROUTE_MAP_OBJECT].includes(APPROACHES_OBJECT)) {
  throw new Error(`APPROACHES_OBJECT must differ from the other objects (${APPROACHES_OBJECT})`);
}
if ([SNAPSHOT_OBJECT, TOMTOM_SNAPSHOT_OBJECT, ROUTE_MAP_OBJECT, APPROACHES_OBJECT].includes(CAMERA_OBJECT) || CAMERA_OBJECT.startsWith('cameras/')) {
  throw new Error(`CAMERA_OBJECT must differ from the other objects and sit outside cameras/ (${CAMERA_OBJECT})`);
}
if ([SNAPSHOT_OBJECT, TOMTOM_SNAPSHOT_OBJECT, ROUTE_MAP_OBJECT, APPROACHES_OBJECT, CAMERA_OBJECT].includes(HISTORY_OBJECT) || HISTORY_OBJECT.startsWith('cameras/')) {
  throw new Error(`HISTORY_OBJECT must differ from the other objects and sit outside cameras/ (${HISTORY_OBJECT})`);
}
if (TOMTOM_SNAPSHOT_OBJECT === SNAPSHOT_OBJECT) {
  throw new Error(`TOMTOM_SNAPSHOT_OBJECT must differ from SNAPSHOT_OBJECT (${SNAPSHOT_OBJECT})`);
}

const maps = new Client({});
const bigquery = new BigQuery();
const storage = new Storage();

// Throws at startup on a malformed CALIBRATION_MODEL_URI.
const modelFile = (() => {
  const m = /^gs:\/\/([^/]+)\/(.+)$/.exec(CALIBRATION_MODEL_URI);
  return m ? storage.bucket(m[1]).file(m[2]) : null;
})();
const loadCalibrationModel = makeModelLoader({
  uri: CALIBRATION_MODEL_URI,
  bundled: BUNDLED_MODEL,
  getGeneration: async () => (await modelFile.getMetadata())[0].generation,
  download: async () => (await modelFile.download())[0].toString('utf8'),
  log: (msg) => console.log(msg),
});

function baseRow(route, observedAt) {
  const sgt = toSgtParts(observedAt);
  return {
    observed_at: observedAt.toISOString(),
    observed_at_sgt: sgt.datetime,
    observed_date_sgt: sgt.date,
    route_id: route.route_id,
    route_name: route.route_name,
    direction: route.direction,
    origin_lat: route.origin.lat,
    origin_lng: route.origin.lng,
    dest_lat: route.destination.lat,
    dest_lng: route.destination.lng,
    status: 'ERROR',
    distance_m: null,
    duration_sec: null,
    duration_in_traffic_sec: null,
    congestion_ratio: null,
    speed_kmh: null,
    error_message: null,
  };
}

async function fetchRoute(route, observedAt) {
  const row = baseRow(route, observedAt);

  try {
    const res = await maps.distancematrix({
      params: {
        origins: [route.origin],
        destinations: [route.destination],
        mode: 'driving',
        departure_time: observedAt,
        traffic_model: 'best_guess',
        key: MAPS_KEY,
      },
      timeout: 10000,
    });

    if (res.data.status !== 'OK') {
      row.status = res.data.status;
      row.error_message = res.data.error_message || null;
      return row;
    }

    const el = res.data.rows?.[0]?.elements?.[0];
    if (!el) {
      row.status = 'NO_ELEMENT';
      return row;
    }

    row.status = el.status;
    if (el.status !== 'OK') return row;

    const distanceM = el.distance?.value ?? null;
    const durationSec = el.duration?.value ?? null;
    const trafficSec = el.duration_in_traffic?.value ?? null;
    const effectiveSec = trafficSec ?? durationSec;

    row.distance_m = distanceM;
    row.duration_sec = durationSec;
    row.duration_in_traffic_sec = trafficSec;
    row.congestion_ratio =
      trafficSec && durationSec ? +(trafficSec / durationSec).toFixed(4) : null;
    row.speed_kmh =
      distanceM && effectiveSec
        ? +((distanceM / 1000) / (effectiveSec / 3600)).toFixed(2)
        : null;

    return row;
  } catch (err) {
    row.error_message = String(err?.message || err).slice(0, 1000);
    return row;
  }
}

async function fetchTomTomRoute(route, observedAt) {
  // dest_lat / dest_lng: the end TomTom was given, which can differ from Google's (routes.js tomtom_destination).
  const end = tomtomDestination(route);
  const row = { ...baseRow(route, observedAt), dest_lat: end.lat, dest_lng: end.lng, provider: 'tomtom' };

  try {
    const res = await fetch(tomtomUrl(route, TOMTOM_KEY), { signal: AbortSignal.timeout(10000) });
    const body = await res.json().catch(() => null);
    const out = flagOffRoute(applyTomTomResponse(row, res.status, body), route.tomtom_expected_m);
    // 1.6.0 columns (route points, traffic sections). A failure here must not lose the reading.
    try {
      Object.assign(out, tomtomRawColumns(res.status, body));
    } catch (err) {
      console.error(`[tomtom] raw columns failed for ${route.route_id}:`, String(err?.message || err));
    }
    return out;
  } catch (err) {
    // The key is in the URL; keep it out of BigQuery and the logs.
    row.error_message = String(err?.message || err).split(TOMTOM_KEY).join('***').slice(0, 1000);
    return row;
  }
}

// Google rows are written exactly as before (no `provider` column in travel_times; null = Google).
const PROVIDERS = [
  {
    name: 'gmaps',
    enabled: GMAPS_ENABLED,
    everyMin: GMAPS_EVERY_MIN,
    key: MAPS_KEY,
    keyVar: 'GOOGLE_MAPS_API_KEY',
    fetchRoute,
    routes: routesFor('gmaps'),
    table: BQ_TABLE,
    snapshotObject: SNAPSHOT_OBJECT,
  },
  {
    name: 'tomtom',
    enabled: TOMTOM_ENABLED,
    everyMin: TOMTOM_EVERY_MIN,
    key: TOMTOM_KEY,
    keyVar: 'TOMTOM_API_KEY',
    fetchRoute: fetchTomTomRoute,
    routes: routesFor('tomtom'),
    table: TOMTOM_BQ_TABLE,
    snapshotObject: TOMTOM_SNAPSHOT_OBJECT,
    // Snapshot and route-map times and speeds go through calibration.js (the TomTom -> Google model); the table
    // keeps TomTom's reply as sent.
    calibrate: true,
    routeMapObject: ROUTE_MAP_OBJECT,
    // Added in 1.6.0 (raw reply) and 1.14.0 (calibrated_sec, calibration_id): left out of carried-forward copies,
    // and dropped (with a warning) if the table lacks them.
    rawColumns: [...RAW_COLUMNS, ...CALIBRATION_COLUMNS],
    addColumns: CALIBRATION_FIELDS,
  },
];

// Query the last 24h of `table` and overwrite its public JSON snapshot (the website reads Google's).
// One series per route in `routes`. With `model` (TomTom), each real reading's time and speed go through
// calibration.js, the filled points are drawn between calibrated readings, and TomTom's own time is kept as a
// fifth column; BigQuery is only read, never rewritten. Returns the row count and the run's calibrator (built
// from these rows: 24 hours is the 3-hour history every route-map reading needs), or null without a model.
async function writeSnapshot(observedAt, routes, table, snapshotObject, calibrate = false, model = null, gapMin = FETCH_INTERVAL_MIN) {
  const query = `
    SELECT
      FORMAT_DATETIME('%Y-%m-%dT%H:%M', observed_at_sgt) AS t,
      route_id,
      duration_in_traffic_sec AS sec,
      distance_m,
      speed_kmh
    FROM \`${BQ_DATASET}.${table}\`
    WHERE observed_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 24 HOUR)
      AND status = 'OK'
      AND duration_in_traffic_sec IS NOT NULL
      AND NOT STARTS_WITH(IFNULL(error_message, ''), '${CARRY_TAG}')
    ORDER BY observed_at
  `;

  const [rows] = await bigquery.query({ query, location: BQ_LOCATION });

  const calibrator = calibrate ? makeCalibrator(model, rows) : null;
  const series = {};
  for (const r of routes) {
    series[r.route_id] = { name: r.route_name, crossing: r.crossing, direction: r.direction, points: [] };
  }
  for (const row of rows) {
    if (!series[row.route_id]) continue;
    series[row.route_id].points.push([row.t, row.sec, row.speed_kmh]);
  }
  for (const [id, s] of Object.entries(series)) {
    const fill = { gapMin };
    s.points = calibrate
      ? fillCalibrated(s.points, s.points.map((pt) => calibratePoint(id, pt, calibrator)), fill)
      : fillMidpoints(s.points, fill);
  }

  const pointFormat = ['datetime_sgt', 'duration_in_traffic_sec', 'speed_kmh', 'interpolated'];
  const payload = {
    updated_at_sgt: toSgtParts(observedAt).datetime,
    window_hours: 24,
    point_format: calibrate ? [...pointFormat, 'duration_in_traffic_sec_raw'] : pointFormat,
    ...(calibrate ? { calibration: calibrationInfo(calibrator) } : {}),
    series,
  };

  await storage
    .bucket(SNAPSHOT_BUCKET)
    .file(snapshotObject)
    .save(JSON.stringify(payload), {
      contentType: 'application/json',
      metadata: { cacheControl: 'public, max-age=300' },
    });

  return { points: rows.length, calibrator };
}

// Query the last `hours` of TomTom readings with their route shape, progress and traffic, and overwrite the
// website's route-map JSON (routemap.js). Only real readings: OK, shape stored as sent, not carried forward.
// `flowTiles`: this run's flow tiles (fetchFlowTiles, both styles), or null. With them, the last file is read back
// first so older readings keep their relative colours (routemap.js relOf); a failed read only loses those. The
// relative tiles give the newest reading its `rel`; the absolute ones its km/h along the same pieces (1.21.0).
async function writeRouteMap(observedAt, routes, table, object, hours, calibrator = null, flowTiles = null) {
  const query = `
    SELECT
      FORMAT_DATETIME('%Y-%m-%dT%H:%M', observed_at_sgt) AS t,
      route_id,
      duration_in_traffic_sec AS sec,
      duration_sec AS free_sec,
      historic_traffic_sec AS typical_sec,
      distance_m,
      points,
      progress,
      traffic
    FROM \`${BQ_DATASET}.${table}\`
    WHERE observed_date_sgt >= DATE_SUB(CURRENT_DATE('Asia/Singapore'), INTERVAL 2 DAY)
      AND observed_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL @hours HOUR)
      AND status = 'OK'
      AND points_status = 'OK'
      AND NOT STARTS_WITH(IFNULL(error_message, ''), '${CARRY_TAG}')
    ORDER BY observed_at
  `;

  const [rows] = await bigquery.query({ query, location: BQ_LOCATION, params: { hours } });
  const file = storage.bucket(SNAPSHOT_BUCKET).file(object);
  let prevRel = {};
  let rel = null;
  if (flowTiles) {
    const { relative, absolute } = (await flowTiles) || {};
    if (relative?.features?.length && !relative.refused) {
      rel = { t: toSgtParts(observedAt).datetime.slice(0, 16), features: relative.features, abs: absolute?.features?.length ? absolute.features : null };
    }
    // Read back even when this run's relative tiles failed: older readings keep theirs, the newest falls back to km/h.
    try {
      const [buf] = await file.download();
      prevRel = relOf(JSON.parse(buf.toString('utf8')));
    } catch (err) {
      console.warn(`[route map] last file not read, older readings lose their relative colours: ${String(err?.message || err).slice(0, 200)}`);
    }
  }
  const payload = buildRouteMap({ rows, routes, hours, updatedAtSgt: toSgtParts(observedAt).datetime, calibrator, rel, prevRel });

  await file.save(JSON.stringify(payload), {
    contentType: 'application/json',
    metadata: { cacheControl: 'public, max-age=300' },
  });

  return rows.length;
}

// The last 200 minutes of real readings before `before` on the model's routes: the history annotateRows needs for
// the new readings (the model looks back 160 minutes from the reading's bin).
async function queryRecentReadings(table, before, routeIds) {
  const query = `
    SELECT
      FORMAT_DATETIME('%Y-%m-%dT%H:%M', observed_at_sgt) AS t,
      route_id,
      duration_in_traffic_sec AS sec,
      distance_m
    FROM \`${BQ_DATASET}.${table}\`
    WHERE observed_date_sgt >= DATE_SUB(CURRENT_DATE('Asia/Singapore'), INTERVAL 1 DAY)
      AND observed_at >= TIMESTAMP_SUB(@before, INTERVAL 200 MINUTE)
      AND observed_at < @before
      AND status = 'OK'
      AND duration_in_traffic_sec IS NOT NULL
      AND NOT STARTS_WITH(IFNULL(error_message, ''), '${CARRY_TAG}')
      AND route_id IN UNNEST(@routes)
  `;
  const [rows] = await bigquery.query({
    query, location: BQ_LOCATION, params: { before: bigquery.timestamp(before), routes: routeIds },
  });
  return rows;
}

// Adds a provider's missing nullable columns (p.addColumns) to its table, once per instance. A failure (for example
// a runtime identity without bigquery.tables.update) is logged and tried again next run; meanwhile
// insertWithFallback writes the rows without those columns, so readings are never lost. Right after a column is
// added, streaming inserts can still refuse it for a few minutes; that run also falls back.
const columnsChecked = new Map(); // table id -> Promise<string[]>
function ensureTableColumns(p, table) {
  if (!p.addColumns?.length) return Promise.resolve([]);
  if (!columnsChecked.has(p.table)) {
    columnsChecked.set(p.table, ensureColumns(table, p.addColumns).then((added) => {
      if (added.length) console.log(`[${p.name}] added column${added.length === 1 ? '' : 's'} ${added.join(', ')} to ${BQ_DATASET}.${p.table}`);
      return added;
    }, (err) => {
      columnsChecked.delete(p.table);
      console.warn(`[${p.name}] could not add ${p.addColumns.map((f) => f.name).join(', ')} to ${BQ_DATASET}.${p.table}:`,
        String(err?.message || err).slice(0, 500));
      return [];
    }));
  }
  return columnsChecked.get(p.table);
}

// One provider's run: fetch its routes, insert into its table, rebuild its snapshot.
// Never throws, so one provider failing cannot stop the other.
async function runProvider(p, observedAt, flowTiles = null) {
  if (!p.key) return { error: `${p.keyVar} not set` };

  // The calibration model (TomTom only): the bucket copy if asked for and usable, else the bundled one.
  let model = null;
  let calibrationSource = null;
  let calibrationError = null;
  if (p.calibrate) {
    try {
      ({ doc: model, source: calibrationSource, error: calibrationError } = await loadCalibrationModel());
    } catch (err) {
      calibrationError = String(err?.message || err).slice(0, 500);
    }
  }

  let rows = await Promise.all(p.routes.map((r) => p.fetchRoute(r, observedAt)));
  // The model's estimate goes beside TomTom's raw reply (calibrated_sec); the raw columns are never changed. A
  // failed history query leaves the estimate null and never holds up the readings.
  if (p.calibrate) {
    let history = [];
    let rowModel = model;
    if (model) {
      try {
        history = await queryRecentReadings(p.table, observedAt, Object.keys(model.routes));
      } catch (err) {
        rowModel = null; // without history the estimate would differ from the snapshot's: store none
        console.error(`[${p.name}] history for calibrated_sec failed:`, String(err?.message || err).slice(0, 500));
      }
    }
    rows = annotateRows(rows, history, rowModel);
  }
  // Copies fill the 10-minute bins until this provider's next reading: Google (every 20) gets one at +10 whether the
  // scheduler ticks every 10 or 20, so the forecast's 10-minute views see the same rows either way.
  const carried = carryForward(rows, readingInterval(p.everyMin, FETCH_INTERVAL_MIN), p.rawColumns);

  const table = bigquery.dataset(BQ_DATASET).table(p.table);
  const addedColumns = await ensureTableColumns(p, table);
  let droppedColumns = [];
  try {
    droppedColumns = await insertWithFallback((batch) => table.insert(batch), [...rows, ...carried], p.rawColumns,
      (msg) => console.warn(`[${p.name}] ${msg}`));
  } catch (err) {
    const detail = err?.errors
      ? JSON.stringify(err.errors).slice(0, 2000)
      : String(err?.message || err);
    console.error(`[${p.name}] BigQuery insert failed:`, detail);
    return { error: 'bigquery_insert_failed', detail };
  }

  // A snapshot failure must not fail the run: the data is already safely in
  // BigQuery and the next scheduled run regenerates the file from scratch.
  let snapshotPoints = null;
  let snapshotError = null;
  let calibrator = null;
  try {
    // Gaps up to 20 minutes are filled even when this provider reads every 10: the 24 hours the snapshot shows
    // still hold 20-minute readings for a day after the switch, and a missed reading is bridged as before.
    const gapMin = Math.max(20, readingInterval(p.everyMin, FETCH_INTERVAL_MIN));
    ({ points: snapshotPoints, calibrator } = await writeSnapshot(observedAt, p.routes, p.table, p.snapshotObject, p.calibrate, model, gapMin));
  } catch (err) {
    snapshotError = String(err?.message || err).slice(0, 500);
    console.error(`[${p.name}] Snapshot write failed:`, snapshotError);
  }

  // Same rule as the snapshot: a failed route map never fails the run.
  let routeMapReadings = null;
  let routeMapError = null;
  if (p.routeMapObject) {
    try {
      routeMapReadings = await writeRouteMap(observedAt, p.routes, p.table, p.routeMapObject, ROUTE_MAP_HOURS, calibrator, flowTiles);
    } catch (err) {
      routeMapError = String(err?.message || err).slice(0, 500);
      console.error(`[${p.name}] Route map write failed:`, routeMapError);
    }
  }

  return {
    inserted: rows.length,
    ok: rows.filter((r) => r.status === 'OK').length,
    carried_forward: carried.length,
    snapshot_points: snapshotPoints,
    snapshot_error: snapshotError,
    ...(p.calibrate ? { calibration: {
      id: calibrationInfo(calibrator).id,
      source: calibrationSource,
      error: calibrationError,
      calibrated_rows: rows.filter((r) => r.calibrated_sec != null).length,
    } } : {}),
    ...(droppedColumns.length ? { dropped_columns: droppedColumns } : {}),
    ...(addedColumns.length ? { added_columns: addedColumns } : {}),
    ...(p.routeMapObject ? { route_map_readings: routeMapReadings, route_map_error: routeMapError } : {}),
    rows: rows.map((r) => ({
      route_id: r.route_id,
      status: r.status,
      distance_m: r.distance_m,
      duration_in_traffic_sec: r.duration_in_traffic_sec,
      speed_kmh: r.speed_kmh,
      ...(r.calibrated_sec !== undefined ? { calibrated_sec: r.calibrated_sec } : {}),
    })),
    ...(p.rawColumns ? { raw: rows.map((r) => ({
      route_id: r.route_id,
      points_status: r.points_status ?? null,
      points: r.points?.length ?? null,
      traffic_sections: r.traffic?.length ?? null,
    })) } : {}),
  };
}

// TomTom flow tiles, once per run, both styles (APPROACH_TILES.styles x xy: 4 calls). Never throws: a tile that fails
// is left out and its error kept, with the key masked. Resolves to { [style]: { features, ok, asked, errors,
// refused } }; `refused` is set when relative levels are not shares (checkRelative), and those features are then
// not used. `tiles` (1.22.0) fetches another set the same way: the network's zoom 13 tiles.
async function fetchFlowTiles({ styles, zoom, xy } = APPROACH_TILES) {
  const out = {};
  await Promise.all(styles.map(async (style) => {
    const got = await Promise.all(xy.map(async ([x, y]) => {
      try {
        const res = await fetch(flowTileUrl(style, zoom, x, y, TOMTOM_KEY), { signal: AbortSignal.timeout(10000) });
        if (!res.ok) return { error: `${style} z${zoom} HTTP_${res.status}` };
        return { features: decodeTile(new Uint8Array(await res.arrayBuffer()), zoom, x, y) };
      } catch (err) {
        return { error: `${style} z${zoom} ${String(err?.message || err).split(TOMTOM_KEY).join('***').slice(0, 300)}` };
      }
    }));
    const ok = got.filter((g) => g.features);
    const features = ok.flatMap((g) => g.features);
    const errors = got.filter((g) => g.error).map((g) => g.error);
    const refused = style === 'relative' && ok.length ? checkRelative(features) : null;
    if (refused) console.warn(`[flow tiles] ${refused}`);
    out[style] = { features, ok: ok.length, asked: xy.length, errors: refused ? [...errors, refused] : errors, refused: Boolean(refused) };
  }));
  return out;
}

// The network To Johor (feeders.js) from its own tiles, as the approaches file's `network`, or null with no absolute
// tile. Throws only on a bug; runApproaches catches it and writes the file without `network`.
function networkOf({ absolute, relative }) {
  if (!absolute.ok) return null;
  const net = feederNetwork(absolute.features, NETWORK_SPINE, { reachM: NETWORK_REACH_M });
  const relOk = relative.ok && !relative.refused;
  const shares = relOk ? joinShares(net, absolute.features, relative.features, { level: relativeLevel }) : new Map();
  return buildNetwork(net, shares, {
    reachM: NETWORK_REACH_M, tilesOk: absolute.ok, tilesAsked: absolute.asked, relativeOk: relOk ? relative.ok : 0,
  });
}

// LinkPulse's approach roads: the flow tiles' levels given to approach-roads.json and written as APPROACHES_OBJECT,
// km/h as `speeds` and, when the relative tiles came back, the share of free flow as `relative`. Never throws: the
// approaches are a picture beside the routes, not data the forecast uses, so a failure is logged and the run goes
// on. No absolute tile at all writes nothing, so the site keeps the last good file (it shows its age). The last file
// is read back first for `previous` (1.21.0, LinkPulse's colour hold); a failed read only leaves it out.
async function runApproaches(observedAt, flowTiles, networkTiles = null) {
  const { absolute, relative } = await flowTiles;
  const netTiles = networkTiles ? await networkTiles : null;
  const errors = [...absolute.errors, ...relative.errors, ...(netTiles ? [...netTiles.absolute.errors, ...netTiles.relative.errors] : [])];
  const counts = { tiles_ok: absolute.ok, tiles_asked: absolute.asked, relative_ok: relative.refused ? 0 : relative.ok };
  if (!absolute.ok) return { ...counts, errors };
  try {
    const speeds = approachSpeeds(absolute.features, APPROACH_ROADS);
    const relOk = relative.ok && !relative.refused;
    const rel = relOk ? approachSpeeds(relative.features, APPROACH_ROADS, { level: relativeLevel }) : null;
    const my = { checkpointIds: ROUTE_ROADS_MY.checkpoint_sections || [] };
    const mySpeeds = networkLevels(absolute.features, ROUTE_ROADS_MY, my);
    const myRel = relOk ? networkLevels(relative.features, ROUTE_ROADS_MY, { ...my, level: relativeLevel }) : null;
    let network = null;
    try {
      network = netTiles ? networkOf(netTiles) : null;
    } catch (err) {
      const e = String(err?.message || err).slice(0, 300);
      console.error('[network] failed:', e);
      errors.push(`network ${e}`);
    }
    const file = storage.bucket(SNAPSHOT_BUCKET).file(APPROACHES_OBJECT);
    let previous = null;
    try {
      const [buf] = await file.download();
      previous = previousApproaches(JSON.parse(buf.toString('utf8')));
    } catch (err) {
      console.warn(`[approaches] last file not read, no previous run: ${String(err?.message || err).slice(0, 200)}`);
    }
    const payload = buildApproaches({
      previous,
      directions: { MY_TO_SG: { shapes: ROUTE_ROADS_MY.version, speeds: mySpeeds, ...(myRel ? { relative: myRel } : {}) } },
      speeds,
      relative: rel,
      shapesVersion: APPROACH_ROADS.version,
      updatedAtSgt: toSgtParts(observedAt).datetime,
      tilesOk: absolute.ok,
      tilesAsked: absolute.asked,
      relativeOk: counts.relative_ok,
      network,
    });
    await file.save(JSON.stringify(payload), {
      contentType: 'application/json',
      metadata: { cacheControl: 'public, max-age=300' },
    });
    return {
      ...counts, sections: speeds.length, relative_sections: rel ? rel.length : 0, of: APPROACH_ROADS.sections.length,
      my_sections: mySpeeds.length, my_relative_sections: myRel ? myRel.length : 0, my_of: ROUTE_ROADS_MY.sections.length,
      ...(network ? { network_lines: network.rows.length, network_tiles_ok: network.tiles.ok, network_tiles_asked: network.tiles.asked } : {}),
      errors,
    };
  } catch (err) {
    const error = String(err?.message || err).slice(0, 500);
    console.error('[approaches] write failed:', error);
    return { ...counts, errors: [...errors, error] };
  }
}

// LinkPulse's day history (dayhistory.js), after the providers have written this run's rows. One query per table, from
// the start of the typical line's oldest day; small columns only. TomTom times go through calibration.js (the same
// model the run uses), so the history agrees with the live numbers. Never throws: a failure is logged and the site
// keeps the last file.
async function runDayHistory(observedAt) {
  try {
    const sources = historySources(ROUTES);
    const now = toSgtParts(observedAt).datetime.slice(0, 16);
    const from = new Date(windowStart(now, HISTORY_TYPICAL_WEEKS) - 8 * 3600 * 1000);
    const query = (table, routeIds) => bigquery.query({
      query: `
        SELECT
          FORMAT_DATETIME('%Y-%m-%dT%H:%M', observed_at_sgt) AS t,
          route_id,
          duration_in_traffic_sec AS sec,
          distance_m
        FROM \`${BQ_DATASET}.${table}\`
        WHERE observed_date_sgt >= DATE_SUB(DATE(@from, 'Asia/Singapore'), INTERVAL 1 DAY)
          AND observed_at >= @from
          AND status = 'OK'
          AND duration_in_traffic_sec IS NOT NULL
          AND NOT STARTS_WITH(IFNULL(error_message, ''), '${CARRY_TAG}')
          AND route_id IN UNNEST(@routes)
        ORDER BY observed_at
      `,
      location: BQ_LOCATION,
      params: { from: bigquery.timestamp(from), routes: routeIds },
    }).then(([rows]) => rows);
    const ids = (provider) => sources.filter((s) => s.provider === provider).map((s) => s.route_id);
    const [gmaps, tomtom, model] = await Promise.all([
      ids('gmaps').length ? query(BQ_TABLE, ids('gmaps')) : [],
      ids('tomtom').length ? query(TOMTOM_BQ_TABLE, ids('tomtom')) : [],
      loadCalibrationModel().then((m) => m.doc, () => null),
    ]);
    const cal = makeCalibrator(model, tomtom);
    const rows = [
      ...gmaps,
      ...tomtom.map((r) => ({ ...r, sec: calibratePoint(r.route_id, [r.t, r.sec, null], cal)[1] })),
    ];
    const payload = buildDayHistory({ rows, sources, now, updatedAtSgt: toSgtParts(observedAt).datetime, weeks: HISTORY_TYPICAL_WEEKS });
    await storage
      .bucket(SNAPSHOT_BUCKET)
      .file(HISTORY_OBJECT)
      .save(JSON.stringify(payload), {
        contentType: 'application/json',
        metadata: { cacheControl: 'public, max-age=300' },
      });
    return { readings: rows.length, today: payload.today, weeks: HISTORY_TYPICAL_WEEKS };
  } catch (err) {
    const error = String(err?.message || err).slice(0, 500);
    console.error('[history] write failed:', error);
    return { error };
  }
}

// LinkPulse's camera history (camerarun.js); never throws.
const runCameras = (observedAt) => runCameraHistory({
  bucket: storage.bucket(SNAPSHOT_BUCKET),
  now: observedAt.getTime(),
  object: CAMERA_OBJECT,
  ids: CAMERA_IDS,
  windowMin: CAMERA_WINDOW_MIN,
  probeMin: CAMERA_PROBE_MIN,
  copy: CAMERA_COPY,
  copyBase: `https://storage.googleapis.com/${SNAPSHOT_BUCKET}/`,
});

http('fetchTravelTimes', async (req, res) => {
  const observedAt = new Date();
  // A provider not due on this run (Google on the second tick of its 20 minutes) is skipped, not failed.
  const due = (everyMin) => isDue(observedAt, everyMin, FETCH_INTERVAL_MIN);
  const enabled = PROVIDERS.filter((p) => p.enabled && due(p.everyMin));
  const notDue = PROVIDERS.filter((p) => p.enabled && !due(p.everyMin)).map((p) => p.name);
  // The approach roads are TomTom flow tiles: they follow TomTom's cadence.
  const approachesOn = APPROACHES_ENABLED && TOMTOM_ENABLED && Boolean(TOMTOM_KEY) && due(TOMTOM_EVERY_MIN);
  // One fetch of the flow tiles, shared: the approach roads and the TomTom route map (relative colours) both use it.
  const flowTiles = approachesOn ? fetchFlowTiles() : null;
  const networkTiles = approachesOn && NETWORK_ENABLED ? fetchFlowTiles({ styles: NETWORK.styles, zoom: NETWORK.zoom, xy: NETWORK_TILES }) : null;
  const [results, approaches, cameras] = await Promise.all([
    Promise.all(enabled.map((p) => runProvider(p, observedAt, p.name === 'tomtom' ? flowTiles : null))),
    approachesOn ? runApproaches(observedAt, flowTiles, networkTiles) : Promise.resolve(null),
    CAMERAS_ENABLED ? runCameras(observedAt) : Promise.resolve(null),
  ]);

  // After the providers, so today's line ends at this run's reading.
  const history = HISTORY_ENABLED ? await runDayHistory(observedAt) : null;

  const providers = {};
  enabled.forEach((p, i) => {
    providers[p.name] = results[i];
  });
  if (!enabled.length && !notDue.length) console.warn('No provider enabled (GMAPS_ENABLED and TOMTOM_ENABLED are both off)');

  const summary = {};
  for (const [name, r] of Object.entries(providers)) {
    const { rows, ...rest } = r;
    summary[name] = rest;
  }
  console.log(JSON.stringify({ observed_at: observedAt.toISOString(), providers: summary, ...(notDue.length ? { not_due: notDue } : {}), ...(approaches ? { approaches } : {}), ...(cameras ? { cameras } : {}), ...(history ? { history } : {}) }));

  // 500 if any enabled provider failed to write; the others have still written their rows.
  const failed = results.some((r) => r.error);
  res.status(failed ? 500 : 200).json({
    observed_at_sgt: toSgtParts(observedAt).datetime,
    providers,
    ...(notDue.length ? { not_due: notDue } : {}),
    ...(approaches ? { approaches } : {}),
    ...(cameras ? { cameras } : {}),
    ...(history ? { history } : {}),
  });
});
