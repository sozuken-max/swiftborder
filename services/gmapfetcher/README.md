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
- **Route as a line (1.6.0):** checkpoints, border, speed along the route and queues; see the next section.
- **Not measured:** whether TomTom's times track Google's, or the crossing, on these routes. Run both
  until a comparison exists before pointing anything downstream at TomTom.

### Route as a line: checkpoints, border and queues (1.6.0)

The same TomTom call also asks for `sectionType=traffic` (the jams on the route, as point ranges with delay,
speed and category) and `extendedRouteRepresentation=distance` and `travelTime` (distance and live travel time
from the start at points along the route). It is still one call per route, so the TomTom budget above does not
change. [`zones.js`](zones.js) lays each reading out as a line in metres from the route start, so a queue's
length and speed are kept, not averaged into a zone.

**Where:** new columns on `causeway.travel_times_tomtom` (schema
[`bq/travel_times_tomtom_line_columns.json`](bq/travel_times_tomtom_line_columns.json)), set on every TomTom
reply that has a route, `OK` or `OFF_ROUTE` (a detour keeps its shape). Carried-forward copies leave them null,
so the raw reply is stored once. Nothing that reads the table today selects them.

- **Raw reply, so the split can be redone later:** `progress` (TomTom's distance and time at points, as sent),
  `polyline` (the route, Google encoded polyline at precision 6, indexed as TomTom's point indexes count; any
  polyline library decodes it, or `decodePolyline` in `zones.js`), `polyline_points`, and each queue's
  `start_point_index` / `end_point_index`. With these, old rows can be re-split with new markers or placed on a
  map.
- **TomTom summary times** the table did not keep (`duration_sec` already holds free flow): `historic_traffic_sec`
  (typical traffic for this time), `live_incidents_sec`, `traffic_delay_sec`, `traffic_length_m`.
- **`line_config`:** a 12-character id of the marker settings the row was split with (`routes.js` markers and
  `LINE_SETTINGS`). It changes whenever a marker moves, so rows split differently can be told apart.
- **Five markers**, set per route and direction in [`routes.js`](routes.js) (`markers`): where the car enters
  and leaves each checkpoint, and the border. Stored on every row as `sg_checkpoint_start_at_m`,
  `sg_checkpoint_end_at_m`, `border_at_m`, `my_checkpoint_start_at_m`, `my_checkpoint_end_at_m` (TomTom metres
  from the route start), so a change to a marker shows in the data from that run on.
- **Five zones**, the same names in both directions: `sg_road`, `sg_checkpoint` (inside the SG checkpoint, start
  to end marker), `link` (first checkpoint's end to the second one's start: the Causeway / Second Link, with the
  border marker inside it), `my_checkpoint`, `my_road`. Each has `_m`, `_sec`, `_kmh`, and `_jam_m` / `_jam_kmh`:
  the part of the zone inside a TomTom queue and how fast it moves, so a 200 m crawl at the end of 3 km of open
  road reads as 200 m at 5 km/h, not as a slow 3 km zone.
- **`speed_profile`:** the speed along the whole route, as stretches of `start_m`, `end_m`, `speed_kmh`, `zone`,
  in travel order and cut at every marker (the border too). Between two TomTom progress points the speed is
  constant; neighbours within 1 km/h are merged, and stretches under `min_stretch_m` join the one before
  (TomTom gives whole seconds).
- **`traffic_sections`:** TomTom's queues: `start_m` (tail), `end_m` (front), `length_m`, `sec`, `speed_kmh`
  (length over time), `tomtom_speed_kmh`, `delay_sec`, `category`, `magnitude`, `tail_zone`, `head_zone`,
  `side`, `event_id`.
- **Who holds a queue (`side`):** whoever holds its front end. On a road or inside a checkpoint, that country.
  In the link, the entry country, whose checkpoint it is waiting for: a queue on the SG half of the Causeway
  going north that ends at the JB CIQ is MY's. `queue_delay_sg_sec` / `queue_delay_my_sec` sum `delay_sec` by side.
- **`zone_status`:** `OK`, or why the markers were not placed: `NO_PROGRESS`, `POINT_INDEX_MISMATCH`, `NO_MARKERS`,
  `ANCHOR_OFF_ROUTE` (a marker coordinate more than `anchor_max_m` from the route, as on a detour),
  `ANCHOR_ORDER` (markers not in travel order, or off the end of the route). Without markers the row still keeps
  `speed_profile` and `traffic_sections`, with zones and sides null.

**Adjusting markers.** Each marker in `routes.js` is `{ lat, lng }` (the route's nearest point),
`{ lat, lng, shift_m }` (then moved that many metres along the route, negative = back), or `{ at_m }` (a fixed
distance from the route start; TomTom's lengths vary a little between readings, so prefer coordinates).
`LINE_SETTINGS` in the same file holds `anchor_max_m` (250) and `min_stretch_m` (30). A change deploys like
any other fetcher change; the test suite checks that every route still has its five markers.

Starting values (OpenStreetMap on 2026-12-09): checkpoint start and end where the expressway gives way to the
checkpoint's own named lanes along the OSRM route, and back; the border where Nominatim's country flips on that
route, to about 20 m. The Tuas departure lanes are unnamed in OSM and OSM does not route cars through the
Sultan Abu Bakar departure booths, so those two pairs are rougher. On the OSRM route shapes (TomTom's lengths
will differ a little):

| Route | First checkpoint | Border | Second checkpoint | End |
| --- | --- | --- | --- | --- |
| `mandai_to_shell_jb` | Woodlands 3.62-3.96 km (331 m) | 4.71 km | JB CIQ 6.15-6.56 km (413 m) | 7.38 km |
| `jb_to_woodlands` | JB CIQ 3.46-3.96 km (500 m) | 5.19 km | Woodlands 5.64-6.33 km (690 m) | 6.67 km |
| `tuas_sg_to_my` | Tuas 3.16-3.64 km (480 m) | 3.80 km | Sultan Abu Bakar 8.48-8.85 km (362 m) | 9.12 km |
| `tuas_my_to_sg` | Sultan Abu Bakar 3.60-3.90 km (299 m) | 8.71 km | Tuas 8.88-9.27 km (394 m) | 9.39 km |

On the Second Link the border lies about 0.15 km past the Tuas Checkpoint's exit going west, so most of the
bridge is on the MY side. A front end can show each checkpoint as one point at its end marker.

Not measured: whether TomTom's traffic sections and point times follow the queues inside the checkpoints, and
whether the zone times add up to `duration_in_traffic_sec` on a real reply. The points' index across a via pin
is not documented either: the parser takes the layout that matches the last index and sets
`POINT_INDEX_MISMATCH` otherwise. Check `zone_status` on the first rows after the deploy.

Add the columns once, **before** the deploy if possible. If they are missing, the fetcher inserts the rows again
without them and logs a warning, so readings are kept but their line data is lost until the step is done.
From the repo root:

```bash
bq show --schema --format=json swiftborder:causeway.travel_times_tomtom \
  | jq --slurpfile add services/gmapfetcher/bq/travel_times_tomtom_line_columns.json '. + $add[0]' > /tmp/tt_tomtom_line.json
bq update swiftborder:causeway.travel_times_tomtom /tmp/tt_tomtom_line.json
```

Then create the view by running `data/sql/bigquery/causeway/v_tomtom_zones.sql` (location US). Size: about 5-15 KB
a real row with the polyline, so about 50-130 MB a month at 4 routes every 20 minutes; streaming inserts are
billed at about USD 0.01 per 200 MB.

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
