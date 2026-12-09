# gmapfetcher — Cloud Run `gmap-woodlands-fetcher`

Source of the Cloud Run service `gmap-woodlands-fetcher` (`asia-southeast1`), copied from the
console **Source** tab on 2026-10-13. Node.js 22, function entry point `fetchTravelTimes`.

Every run (Cloud Scheduler `Gmap-Woodlands`; every 5 minutes until 2026-10-13, then every 10; this code
expects every 20, set by `FETCH_INTERVAL_MIN`):

1. Calls the Google Maps Distance Matrix API (`traffic_model: best_guess`) for two Woodlands routes:
   `mandai_to_shell_jb` (`SG_TO_MY`) and `jb_to_woodlands` (`MY_TO_SG`).
2. Streams one row per route into BigQuery `causeway.travel_times` (failed calls are kept with a
   non-`OK` `status`), plus the carried-forward rows below.
3. Rebuilds the last-24 h snapshot `gs://swiftborder-public/traffic-24h.json` that `hosting/` reads.
   A snapshot failure does not fail the run.

If `TOMTOM_ENABLED` is on, the same run does steps 1-3 a second time with TomTom (below), into its own
table and snapshot. TomTom also logs the two **Tuas** (Second Link) routes; Google does not.

## Routes

Defined in [`routes.js`](routes.js). `providers` says who calls each route; `routesFor(provider)` is what a run
fetches. Route lengths below are OSRM (OpenStreetMap, no traffic) on 2026-12-07, a check that each start point
sits on the right carriageway, not a TomTom or Google reading.

| `route_id` | Crossing | Direction | Providers | Start, end | OSRM length |
| --- | --- | --- | --- | --- | --- |
| `mandai_to_shell_jb` | Woodlands | `SG_TO_MY` | Google, TomTom | Mandai Rd, Shell after the JB checkpoint; TomTom pinned on the BKE just before the Woodlands Checkpoint | 7,343 m (OSRM, with or without the pin) |
| `jb_to_woodlands` | Woodlands | `MY_TO_SG` | Google, TomTom | JB approach, after Woodlands Checkpoint | see TomTom notes |
| `tuas_sg_to_my` | Tuas | `SG_TO_MY` | TomTom | AYE westbound (1.328305, 103.657788) ~3.1 km before the Tuas Checkpoint fork, E3 just after Sultan Abu Bakar CIQ (Tanjung Kupang); pinned on the bridge's westbound side | 9,108 m with heading 313 |
| `tuas_my_to_sg` | Tuas | `MY_TO_SG` | TomTom | E3 southbound ~3 km before Sultan Abu Bakar CIQ, AYE just after Tuas Checkpoint; pinned on the bridge's eastbound side | 9,370 m with heading 216 |

- **Why Google stays on Woodlands only:** the Woodlands rows are the forecast's label, and 2 routes every
  20 minutes (about 4,400 elements a month) already sits just under the Distance Matrix Advanced free tier
  (5,000 a month). Tuas on Google would add about the same again, roughly USD 37 a month.
- **TomTom budget:** 4 calls a run. Every 20 minutes that is 288 a day, about 8,900 in a 31-day month,
  under half of a 20,000-a-month quota. Every 10 minutes would be about 17,900 (89%); keep TomTom at 20.
  Manual test calls count against the same quota.
- **Tuas start points:** the first `tuas_sg_to_my` origin (1.32855, 103.65802, in 1.5.0) lay nearer the
  city-bound AYE. TomTom looped via Tuas Circus on every run on 2026-12-07 despite `vehicleHeading` 313
  (10,751-10,998 m, all `OFF_ROUTE`; OSRM's loop is 10,946 m). From 1.5.1 the origin is 38 m away on the
  westbound carriageway, where OSRM goes straight even without a heading. `OFF_ROUTE` rows for that route
  before 1.5.1 are that loop. `tuas_my_to_sg` read 9,360 m (and once 9,815 m) on its first day, as expected.
- **Second Link pins (`tomtom_via`):** each Tuas route passes a pin on its own carriageway of the Second Link
  bridge (SG to MY 1.35940, 103.62151; MY to SG 1.35963, 103.62140), so a jam cannot send it round by
  Woodlands. OSRM through each pin gives the same length as without it; with the pins swapped it gives about
  20 km (a U-turn on the bridge), which the off-route check below would flag.
- **Woodlands BKE pin:** `mandai_to_shell_jb` passes a pin on the northbound BKE just before the Woodlands
  Checkpoint entrance (1.43491, 103.76845), so TomTom cannot leave the expressway and come back on smaller
  roads. OSRM snaps it to the BKE (5 m) and the route is the same length through it. It does not hold the path
  inside the checkpoint or on the JB side. Google cannot be pinned (Distance Matrix has no waypoints).
- **Off-route check (TomTom only):** each route has `tomtom_expected_m` (Woodlands: TomTom trial readings
  6,980 and 6,610 m; Tuas: the OSRM lengths above). An `OK` reading more than 15% away (`OFF_ROUTE_TOLERANCE`)
  is stored with `status = 'OFF_ROUTE'`, its distance and times kept, and `error_message` says why. It is not
  `OK`, so it is never carried forward, put in the snapshot or paired in `v_provider_compare`. The routes
  measure congestion on fixed roads, not the fastest path, so any path more than 15% off counts as off route:
  a Woodlands route sent via Tuas in a bad jam, a U-turn, or a loop on smaller roads (before the BKE pin,
  `mandai_to_shell_jb` read 7,001-8,610 m on 2026-12-07; its 8,589 and 8,610 m paths are off route). Those
  readings are missing from the `OK` series instead of wrong, so count `OFF_ROUTE` rows by hour before reading
  the worst times. Google rows are not checked: they label the forecast, and changing which of them count is a
  separate decision.
- **Tuas is not a forecast input.** Its rows are only in `travel_times_tomtom` and `traffic-24h-tomtom.json`.
  Nothing reads them for training or `forecast-api`, and the website's Tuas tab still has no travel-time
  feed. Woodlands-vs-Tuas comparisons must use TomTom on both sides (`route_id` tells them apart; the
  table has no `crossing` column).

## TomTom (trial, runs beside Google)

TomTom's [Routing API](https://developer.tomtom.com/routing-api/documentation/tomtom-maps/calculate-route)
`calculateRoute` (`traffic=true`, `travelMode=car`, `departAt=now`) is called for the same two Woodlands routes
and coordinates as Google, plus the two Tuas routes (see Routes). `GMAPS_ENABLED` and `TOMTOM_ENABLED` switch each provider on or off on its own; the
defaults (Google on, TomTom off) keep the service exactly as before. A provider whose call or insert
fails does not stop the other; the run then returns 500.

- **Table:** `causeway.travel_times_tomtom` (`TOMTOM_BQ_TABLE`), same columns as `travel_times` plus
  `provider` (`'tomtom'`). It is not `travel_times` on purpose: `v_bins_10min` averages every `OK` row
  in a route's 10-minute bin, so shared rows would silently blend the two providers into
  `v_training_set`, the BQML models and `forecast-api`. Google rows are unchanged and have no `provider`
  column (absent/null = Google). To compare, `UNION ALL` the two tables on `route_id` and the 10-minute bin.
- **Columns:** `duration_in_traffic_sec` = `travelTimeInSeconds`; `duration_sec` =
  `noTrafficTravelTimeInSeconds` (free flow). Google's `duration` is a typical-traffic time, so
  `congestion_ratio` is **not** comparable across providers; compare `duration_in_traffic_sec`.
  Failed calls are kept as `HTTP_<code>`, `NO_ROUTE` or `ERROR` rows, detours as `OFF_ROUTE` (see Routes). Carried-forward rows work as for Google.
- **Snapshot:** `gs://swiftborder-public/traffic-24h-tomtom.json` (`TOMTOM_SNAPSHOT_OBJECT`), same format,
  with all four routes. Each series also carries `crossing` (`woodlands` or `tuas`). The website still reads
  only `traffic-24h.json`.
- **Same road as Google:** `jb_to_woodlands` sends `vehicleHeading=198`. Without it TomTom started on the
  northbound carriageway and U-turned (8,453 m vs Google's 6,639 m); with it, 6,610 m on 2026-10-30.
  TomTom rows for that route written before 1.4.1 took the longer road (`distance_m` about 8,450): drop
  them from comparisons. `mandai_to_shell_jb` already matched (6,980 m vs 7,046 m) and has no heading.
- **Comparison view:** `causeway.v_provider_compare` pairs the two Woodlands routes only (Google has no Tuas rows).
- **Checkpoint and border split (1.6.0):** see the next section.
- **Not measured:** whether TomTom's times track Google's, or the crossing, on these routes. Run both
  until a comparison exists before pointing anything downstream at TomTom.

### Checkpoint and border split (1.6.0)

The same TomTom call also asks for `sectionType=traffic` (the jams on the route, as point ranges with delay,
speed and category) and `extendedRouteRepresentation=distance` and `travelTime` (distance and live travel time
from the start at points along the route). It is still one call per route, so the TomTom budget above does not
change. [`zones.js`](zones.js) cuts each route at three anchors and writes four zones, with the same names in
both directions:

| Zone | `SG_TO_MY` | `MY_TO_SG` |
| --- | --- | --- |
| `sg_road` | origin to the SG checkpoint (BKE, AYE) | SG checkpoint to the end |
| `sg_checkpoint` | SG checkpoint to the border | border to the SG checkpoint |
| `my_checkpoint` | border to the MY checkpoint | MY checkpoint to the border |
| `my_road` | MY checkpoint to the end | origin to the MY checkpoint |

Anchors (`CROSSING_ANCHORS`, OpenStreetMap on 2026-12-09): each checkpoint is the point on the route nearest its
building (Woodlands Checkpoint, Bangunan Sultan Iskandar, Tuas Checkpoint, Kompleks Sultan Abu Bakar; each
route passes within about 110 m). The border is where Nominatim's country flips along the OSRM route, to about
20 m. On the Second Link it lies about 0.6 km past the Tuas Checkpoint, so most of the bridge is in
`my_checkpoint`. On the OSRM route shapes the zones come out at:

| Route | `sg_road` | `sg_checkpoint` | `my_checkpoint` | `my_road` |
| --- | --- | --- | --- | --- |
| `mandai_to_shell_jb` | 3,915 m | 793 m | 1,638 m | 1,030 m |
| `jb_to_woodlands` | 682 m | 803 m | 1,510 m | 3,676 m |
| `tuas_sg_to_my` | 3,327 m | 468 m | 4,953 m | 375 m |
| `tuas_my_to_sg` | 314 m | 372 m | 4,970 m | 3,736 m |

New columns (schema in [`bq/travel_times_tomtom_zones.json`](bq/travel_times_tomtom_zones.json)):

- `zone_status`: `OK`, or why the split was not made: `NO_PROGRESS` (no per-point data), `POINT_INDEX_MISMATCH`,
  `ANCHOR_OFF_ROUTE` (an anchor more than 250 m from the route, as on a detour), `ANCHOR_ORDER`, `NO_ANCHORS`.
  Set on every 200 reply, `OFF_ROUTE` rows included.
- `<zone>_m`, `<zone>_sec`, `<zone>_kmh` for the four zones, only when `zone_status = 'OK'`. They should add up to
  `distance_m` and `duration_in_traffic_sec` (not yet checked on a real reply). TomTom gives distance and time at some points only; the
  values in between are interpolated on straight-line distance, as its docs say.
- `traffic_sections`: TomTom's TRAFFIC sections in travel order, each with `start_m` (queue tail) and `end_m`
  (queue head) from the route start, `delay_sec`, `speed_kmh`, `category` (`JAM`, `ROAD_WORK`, ...),
  `magnitude`, `tail_zone`, `head_zone`, `event_id`.
- `queue_delay_sg_sec`, `queue_delay_my_sec`: sum of section delays by the side of the queue **head**.

**Which side is the jam?** A slow zone is not always its own fault. A queue grows backwards from the booths
that hold it, so going north a jam on the SG half of the Causeway (`sg_checkpoint` slow) whose head is at the
JB CIQ (`head_zone = 'my_checkpoint'`) is the MY side's queue. The zone speeds say where it is slow; the queue
heads say which side causes it. View [`causeway.v_tomtom_zones`](../../data/sql/bigquery/causeway/v_tomtom_zones.sql)
puts both on one row with a `bottleneck_side`.

Not measured: whether TomTom's traffic sections and point times follow the queues at the booths. The points'
index across a via pin is not documented either: the parser takes the layout that matches the last index and
sets `POINT_INDEX_MISMATCH` otherwise. Check `zone_status` on the first rows after the deploy.

Schema step, **before** this version runs (the code also falls back: on "no such field" it inserts the rows
again without the new columns and logs a warning, so a late step loses the split, not the rows):

```bash
bq show --schema --format=json swiftborder:causeway.travel_times_tomtom \
  | jq --slurpfile add services/gmapfetcher/bq/travel_times_tomtom_zones.json '. + $add[0]' > /tmp/tt_tomtom_zones.json
bq update swiftborder:causeway.travel_times_tomtom /tmp/tt_tomtom_zones.json
```

Then create the view by running `data/sql/bigquery/causeway/v_tomtom_zones.sql` in the console (location US).

One-time setup before turning it on (the table must exist, or every TomTom insert fails):

```bash
bq show --schema --format=json swiftborder:causeway.travel_times \
  | jq '. + [{"name":"provider","type":"STRING","mode":"NULLABLE"}]' > /tmp/tt_tomtom_schema.json
bq mk --table --location=US --time_partitioning_field=observed_date_sgt --time_partitioning_type=DAY \
  --clustering_fields=route_id swiftborder:causeway.travel_times_tomtom /tmp/tt_tomtom_schema.json
```

Keep the key in Secret Manager and expose it to the service as `TOMTOM_API_KEY`. The runtime identity is
the default compute service account (see [inventory](../../docs/inventory.md)):

```bash
printf '%s' "$TOMTOM_KEY" | gcloud secrets create tomtom-api-key --project=swiftborder --data-file=-
gcloud secrets add-iam-policy-binding tomtom-api-key --project=swiftborder \
  --member=serviceAccount:1095552466513-compute@developer.gserviceaccount.com \
  --role=roles/secretmanager.secretAccessor
gcloud run services update gmap-woodlands-fetcher --project=swiftborder --region=asia-southeast1 \
  --update-secrets=TOMTOM_API_KEY=tomtom-api-key:latest --update-env-vars=TOMTOM_ENABLED=true
```

Turn either provider off with `--update-env-vars=GMAPS_ENABLED=false` (or `TOMTOM_ENABLED=false`). Each
change makes a new revision; a misspelled value fails that revision at startup and the old one keeps
serving. The Cloud Build deploy (`services update --image`) leaves env vars and secrets alone.

## 20-minute fetch, 10-minute bins, 5-minute snapshot

The fetcher runs every `FETCH_INTERVAL_MIN` minutes (default 20, a multiple of 10) to stay within the
Distance Matrix free tier. Everything downstream still expects **one row per route in every 10-minute
bin**: `v_bins_10min`, the positional `LAG`/`LEAD` in `v_training_set`, and the time-based lags and
labels in `forecast-api` (`y_30` is three bins ahead, so with 20-minute rows only it would always land on
an empty bin and no 30-minute model could be fitted).

So each run at T also writes, for every `OK` route, a **carried-forward** copy of the same reading at
T+10 (T+10 and T+20 at 30 minutes; none at 10). It is a normal `status = 'OK'` row with
`error_message = 'carried_forward from <T>'`. It uses only the reading at T, so no bin ever holds a later
observation, and it is in BigQuery before its bin opens. A failed call is not carried, so a failed run
leaves its bins empty, as before. To drop carried rows from a query:
`NOT STARTS_WITH(IFNULL(error_message, ''), 'carried_forward')`.

Caveat for evaluation: from the switch on, half the 10-minute bins (and half the `y_30` labels) are
copies of the previous bin. Persistence is exactly right on those bins, so MAE measured on data after
the switch is not comparable with the 5/10-minute period unless carried rows are filtered out.

The JSON snapshot skips carried rows and keeps the website's 5-minute grid: between two real points
whose gap is within 1 minute of 10, 15 or 20 minutes (up to `FETCH_INTERVAL_MIN`), `snapshot.js` adds
straight-line points every 5 minutes (duration rounded to whole seconds, speed to 2 dp). Each point is
`[datetime_sgt, duration_in_traffic_sec, speed_kmh, interpolated]`; the newest point is always real.
5-minute history and longer gaps are left as they are.

Interpolated points are deliberately **not** written to BigQuery: a 12:05 point is computed from the
12:20 reading, so it would leak a later observation into an earlier bin and change that bin after
`forecast-api` had already read it.

Tests: `npm test` (Node's built-in runner, no install needed for `test/`).

## Configuration (names only; values live in Cloud Run)

| Env var | Default |
| --- | --- |
| `GOOGLE_MAPS_API_KEY` | none, required while `GMAPS_ENABLED` |
| `TOMTOM_API_KEY` | none, required while `TOMTOM_ENABLED` (Secret Manager `tomtom-api-key`) |
| `GMAPS_ENABLED` / `TOMTOM_ENABLED` | `true` / `false` (`true/false`, `1/0`, `yes/no`, `on/off`) |
| `TOMTOM_BQ_TABLE` | `travel_times_tomtom` (must differ from `BQ_TABLE`) |
| `TOMTOM_SNAPSHOT_OBJECT` | `traffic-24h-tomtom.json` (must differ from `SNAPSHOT_OBJECT`) |
| `FETCH_INTERVAL_MIN` | `20` (must match the scheduler) |
| `BQ_DATASET` / `BQ_TABLE` | `causeway` / `travel_times` |
| `BQ_LOCATION` | `US` |
| `SNAPSHOT_BUCKET` / `SNAPSHOT_OBJECT` | `swiftborder-public` / `traffic-24h.json` |

## Deploy

Cloud Build trigger `rmgpgab-gmap-woodlands-fetcher-asia-southeast1-sozuken-max-szsd`
(`33e4b77e-dbce-426e-a701-de234ec16d60`, global), created on 2026-10-13 and switched on 2026-10-17 to
[`cloudbuild.yaml`](cloudbuild.yaml). Push to `^main$` with included files `services/gmapfetcher/**`
(ignoring `README.md` and `test/**`):
step `Test` runs `node --test`, `Buildpack` builds `--path=services/gmapfetcher` with function target
`fetchTravelTimes`, and `Deploy` runs `gcloud run services update` with the new image. Env vars and
other service settings carry over. `engines.node` in `package.json` pins Node.js 22; without it the
buildpack picks the latest Node.

First build `9f1684b1-e1d3-4a94-9e16-082aa3009bf9` (commit `5ed2f4d`) succeeded on
2026-10-13 12:25 SGT; the 12:30 and 12:35 SGT runs wrote `OK` rows for both routes and
refreshed `traffic-24h.json`.

Do not edit the code in the console **Source** tab: the next build from `main` overwrites it.

Run locally: `npm install && GOOGLE_MAPS_API_KEY=... npm start`, then `curl localhost:8080`
(this writes to the real BigQuery table and bucket under your ADC credentials).
