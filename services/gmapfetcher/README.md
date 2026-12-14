# gmapfetcher — Cloud Run `gmap-woodlands-fetcher`

Source of the Cloud Run service `gmap-woodlands-fetcher` (`asia-southeast1`), copied from the
console **Source** tab on 2026-10-13. Node.js 22, function entry point `fetchTravelTimes`.

Every run (Cloud Scheduler `Gmap-Woodlands`; every 5 minutes until 2026-10-13, then every 10, then every 20; this
code takes a tick of 10 or 20 minutes, set by `FETCH_INTERVAL_MIN`; from 1.19.0 each provider has its own cadence,
Google every 20 minutes and TomTom every 10 once the scheduler ticks every 10: see "Per-provider cadence" below):

1. Calls the Google Maps Distance Matrix API (`traffic_model: best_guess`) for two Woodlands routes:
   `mandai_to_shell_jb` (`SG_TO_MY`) and `jb_to_woodlands` (`MY_TO_SG`).
2. Streams one row per route into BigQuery `causeway.travel_times` (failed calls are kept with a
   non-`OK` `status`), plus the carried-forward rows below.
3. Rebuilds the last-24 h snapshot `gs://swiftborder-public/traffic-24h.json` that `hosting/` reads.
   A snapshot failure does not fail the run.
4. With `HISTORY_ENABLED`, rewrites LinkPulse's day history `day-history.json` (Day history, below).

If `TOMTOM_ENABLED` is on, the same run does steps 1-3 a second time with TomTom (below), into its own
table and snapshot. TomTom also logs the two **Tuas** (Second Link) routes; Google does not.

## Routes

Defined in [`routes.js`](routes.js). `providers` says who calls each route; `routesFor(provider)` is what a run
fetches. Route lengths below are OSRM (OpenStreetMap, no traffic) on 2026-12-07, a check that each start point
sits on the right carriageway, not a TomTom or Google reading.

| `route_id` | Crossing | Direction | Providers | Start, end | OSRM length |
| --- | --- | --- | --- | --- | --- |
| `mandai_to_shell_jb` | Woodlands | `SG_TO_MY` | Google, TomTom | Mandai Rd, Shell after the JB checkpoint; TomTom pinned on the BKE just before the Woodlands Checkpoint, on a car lane inside it (1.7.1), on a JB CIQ car lane (1.9.2) and on the JB CIQ exit ramp, and from 1.7.1 ends on Jalan Lingkaran Dalam (188) about 100 m further on (`tomtom_destination`) | Google's end 7,343 m; TomTom's 7,194 m (OSRM, with or without the ramp pin) |
| `jb_to_woodlands` | Woodlands | `MY_TO_SG` | Google, TomTom | JB approach, after Woodlands Checkpoint; TomTom pinned on the JB highway, the JB CIQ car entrance (1.9.2), the Causeway southbound and, from 1.7.1, a car lane inside the Woodlands Checkpoint (on the cars road from 1.9.2), and from 1.7.3 ends on the BKE about 550 m further on (`tomtom_destination`) | Google's end 6,655 m (OSRM); TomTom's end 7,170 m (TomTom, 2026-12-09) |
| `tuas_sg_to_my` | Tuas | `SG_TO_MY` | TomTom | AYE westbound (1.328305, 103.657788) ~3.1 km before the Tuas Checkpoint fork, E3 just past the toll plaza after Sultan Abu Bakar CIQ (Tanjung Kupang; from 1.11.0, so the plaza's delay counts); pinned on the bridge's westbound side | 9,789 m with heading 313 (9,108 m to the old end just after the CIQ) |
| `tuas_my_to_sg` | Tuas | `MY_TO_SG` | TomTom | E3 southbound ~3 km before Sultan Abu Bakar CIQ, AYE just after Tuas Checkpoint; pinned on the bridge's eastbound side | 9,370 m with heading 216 |

- **Why Google stays on Woodlands only:** the Woodlands rows are the forecast's label, and 2 routes every
  20 minutes (about 4,400 elements a month) already sits just under the Distance Matrix Advanced free tier
  (5,000 a month). Tuas on Google would add about the same again, roughly USD 37 a month.
- **TomTom budget:** 4 calls a reading. Every 20 minutes that is 288 a day, about 8,900 in a 31-day month,
  under half of a 20,000-a-month quota. Every 10 minutes (`TOMTOM_EVERY_MIN=10` with the scheduler every 10) it is
  576 a day, about 17,900 (89%), which leaves about 2,100 a month (some 68 a day) for manual test calls, which count
  against the same quota. The approach roads (1.10.0, below) add 2 flow-tile calls a
  run, which TomTom counts against its own allowance, not this one.
- **Woodlands Checkpoint car lanes (1.7.1):** TomTom's lines through the Woodlands Checkpoint ran 35 m
  (`mandai_to_shell_jb`) and 16 m (`jb_to_woodlands`) from the car lanes, through lanes cars cannot use (bus
  lanes), which is one reason TomTom read faster than Google. Each route now passes a pin on a car lane (zone 3/4):
  1.4441925, 103.7674377 towards Malaysia and 1.4486289, 103.7703458 towards Singapore. OSRM, which keeps to car
  lanes, already passes them (0 m and 3.7 m) with the same lengths. The lanes there are 1-9 m apart, so check the
  first TomTom lines against them.
- **Woodlands arrival car booths (1.7.2):** at 17:00 SGT the towards-Malaysia line kept to the car lanes, but
  the towards-Singapore line passed its pin (which is where the zones split, before the booths) and then ran down
  the west side of the arrival car booths, about 40 m from them. `jb_to_woodlands` now also passes 1.4462,
  103.7697, the through lane in the middle of those booths. OSRM passes 0.6 m from it: 6,655 m against 6,653 m.
  1.7.3 drops it: TomTom's map has no road inside the booths and moves a pin to its nearest road. A TomTom check
  on 2026-12-09 put that pin on the same west-side road, 42 m away (7,170 m, the line without it), and a pin at
  1.4460876, 103.7698890 on the motorcycle lane, 19 m away, which made TomTom leave for the BKE, come back up the
  motorcycle lane and down again (8,069 m, inside the 15% off-route band, so it would have passed as `OK`). The
  west-side road TomTom keeps to runs along the west edge of the car booths; its times there are TomTom's own,
  whatever OpenStreetMap calls that road.
- **`jb_to_woodlands` end (1.7.3):** the original end (1.44014, 103.76843) is on the road out of one side of the
  checkpoint, so it decided which exit TomTom took. TomTom now ends on the BKE (1.43515, 103.76868), where the
  roads out of zones 1-2 and 3-4 have merged. Google keeps the old end, so `travel_times`, `v_bins_10min` and
  `forecast-api` are unchanged, but a TomTom reading now covers about 550 m of BKE more than Google's: allow for
  it when comparing the two (`v_provider_compare`).
- **`jb_to_woodlands` car-road pin (1.9.2):** the towards-Singapore pin inside the checkpoint moved from
  1.4486289, 103.7703458 (where the zones split) to 1.4448071, 103.7693931, 1.5 m from OpenStreetMap's
  "Woodlands border checkpoint (cars)" road. With the old pin TomTom hooked back at it and then ran down the
  lorry road beside the bus lanes (7,262 m on 2026-12-10); with the new one it runs down the cars road to the
  BKE, 33 m from the pin (7,175 m). `tomtom_expected_m` stays 7,170 m.
- **Woodlands zone 1/2 car exit (1.9.4):** `mandai_to_shell_jb` also passes 1.44655, 103.76806 on the zone 1/2
  car exit, where it curves up to the Causeway. Without it TomTom left by the zone 3/4 exit along the shore, which
  on the map reads as the motorcycle lanes beside it. With it TomTom passes 2.5 m from the pin, through zone 2:
  7,138 m (7,169 m without), inside the off-route band. Between the BKE and Woodlands Crossing, TomTom still
  draws about 30-80 m of slip road along OpenStreetMap's motorcycle-only link: a pin on the car slip 6 m away
  did not move it, so TomTom's map has one road there.
- **JB CIQ car lanes (1.9.2):** each Woodlands route also passes a pin on a JB CIQ car lane. `jb_to_woodlands`
  went in by the motorcycle entrance for about 115 m (OpenStreetMap's "JB CIQ ke Singapura (Motosikal,
  Basikal)"); its pin at 1.4654195, 103.7680774 is on the car entrance ("JB CIQ ke Singapura (Kereta)"), 16 m
  from the bus and motorcycle lanes. TomTom then passes 1.4 m from it, through the zone C car booths to the
  car exit: 7,175 m, the same length. TomTom has no zone B road: pins between the zone B booths were moved
  13-16 m onto zone C (same line), and a pin in the middle of the building sent it down the bus lane (about
  520 m). `mandai_to_shell_jb` already kept to the car lanes out towards Malaysia; its pin (1.4654622,
  103.7667279) is 3.7 m from that line and changes nothing, so the line stays there.
- **`mandai_to_shell_jb` end (1.7.1):** the original end (1.47062, 103.76692) is on the slip road that joins 188
  from Jalan Storey, not on 188. TomTom could reach it only from behind: up 188, left and back along the slip
  road (6,980 m), or back down from the CIQ through Bukit Chagar (7,764 m), and switched between the two
  within two hours on 2026-12-09, which also drew a hook at the end of the route map. TomTom now ends on 188
  northbound past that junction (1.47123, 103.76628) and passes a pin on the CIQ exit ramp up to 188
  (1.469025, 103.768185), past the Bukit Chagar turn. Google keeps the original end, so the forecast label is
  unchanged; TomTom rows record their own end in `dest_lat` / `dest_lng`. `tomtom_expected_m` was an
  estimate of 6,830 m in 1.7.1; TomTom then read 7,168-7,169 m, so 1.7.3 sets 7,170 m.
- **Tuas start points:** the first `tuas_sg_to_my` origin (1.32855, 103.65802, in 1.5.0) lay nearer the
  city-bound AYE. TomTom looped via Tuas Circus on every run on 2026-12-07 despite `vehicleHeading` 313
  (10,751-10,998 m, all `OFF_ROUTE`; OSRM's loop is 10,946 m). From 1.5.1 the origin is 38 m away on the
  westbound carriageway, where OSRM goes straight even without a heading. `OFF_ROUTE` rows for that route
  before 1.5.1 are that loop. `tuas_my_to_sg` read 9,360 m (and once 9,815 m) on its first day, as expected.
- **Second Link pins (`tomtom_via`):** each Tuas route passes a pin on its own carriageway of the Second Link
  bridge (SG to MY 1.35940, 103.62151; MY to SG 1.35963, 103.62140), so a jam cannot send it round by
  Woodlands. OSRM through each pin gives the same length as without it; with the pins swapped it gives about
  20 km (a U-turn on the bridge), which the off-route check below would flag.
- **Woodlands pins:** `mandai_to_shell_jb` passes a pin on the northbound BKE just before the Woodlands
  Checkpoint entrance (1.43491, 103.76845), so TomTom cannot leave the expressway and come back on smaller
  roads, then one on the Causeway's northbound carriageway (1.45136, 103.76948). `jb_to_woodlands` passes one on
  the JB highway before the CIQ (1.46897, 103.77081), so it cannot exit early, then one on the Causeway's
  southbound carriageway (1.45295, 103.76918). As on Tuas, the Causeway pins stop a jam sending the route
  round by the other crossing. The two carriageways are about 23 m apart; each Causeway pin is 2-3 m from
  TomTom's route for its direction. With the pins, TomTom gave 7,001 m and 6,610 m on 2026-12-09, the same
  lines as without them (within 1 m). They do not hold the path inside the checkpoints. Google cannot be
  pinned (Distance Matrix has no waypoints).
- **Off-route check (TomTom only):** each route has `tomtom_expected_m` (Woodlands: TomTom trial readings
  6,980 and 6,610 m, from 1.7.3 TomTom readings at their new ends, 7,170 m each; Tuas: the OSRM lengths above). An `OK` reading more than 15% away (`OFF_ROUTE_TOLERANCE`)
  is stored with `status = 'OFF_ROUTE'`, its distance and times kept, and `error_message` says why. It is not
  `OK`, so it is never carried forward, put in the snapshot or paired in `v_provider_compare`. The routes
  measure congestion on fixed roads, not the fastest path, so any path more than 15% off counts as off route:
  a Woodlands route sent via Tuas in a bad jam, a U-turn, or a loop on smaller roads (before the BKE pin,
  `mandai_to_shell_jb` read 7,001-8,610 m on 2026-12-07; its 8,589 and 8,610 m paths are off route). Those
  readings are missing from the `OK` series instead of wrong, so count `OFF_ROUTE` rows by hour before reading
  the worst times. Google rows are not checked: they label the forecast, and changing which of them count is a
  separate decision.
- **Live traffic does not choose the road (1.9.3, `traffic=false`):** with `traffic=true` TomTom routed round
  jams, so on bad days a route left the roads it measures (on 2026-12-10, `mandai_to_shell_jb` went 9,095 m
  round the BKE jam: 45 min, against 53 min on its own 7,169 m). With `traffic=false` TomTom picks the road on
  usual speeds, and the reply is still timed in live traffic: in back-to-back calls `jb_to_woodlands` had the
  same delay (18 min), traffic length (1,992 m) and jams either way. TomTom's documentation: current traffic is
  "ignored during routing". So jam days now give `OK` rows with the longer time where they gave `OFF_ROUTE`
  detours, and TomTom reads slower than Google there (Google's unpinned call still takes its fastest road).
- **Tuas is not a forecast input.** Its rows are only in `travel_times_tomtom` and `traffic-24h-tomtom.json`.
  Nothing reads them for training or `forecast-api`, and the website's Tuas tab still has no travel-time
  feed. Woodlands-vs-Tuas comparisons must use TomTom on both sides (`route_id` tells them apart; the
  table has no `crossing` column).

## TomTom (trial, runs beside Google)

TomTom's [Routing API](https://developer.tomtom.com/routing-api/documentation/tomtom-maps/calculate-route)
`calculateRoute` (`traffic=false`, `travelMode=car`, `departAt=now`) is called for the same two Woodlands routes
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
- **Snapshot:** `gs://swiftborder-public/traffic-24h-tomtom.json` (`TOMTOM_SNAPSHOT_OBJECT`), Google's format,
  with all four routes. Each series also carries `crossing` (`woodlands` or `tuas`). Since 1.8.0 its times and
  speeds go through the calibration (next item) and each point has a fifth column, `duration_in_traffic_sec_raw`, TomTom's own
  time; the payload names the model in `calibration`. Since 1.13.0 the real readings are calibrated and the filled
  5-minute points are drawn between them. The website still reads only `traffic-24h.json`.
- **Calibration (1.13.0: the TomTom -> Google model):** [`calibration.js`](calibration.js) is the one place that
  turns a TomTom time into the minutes the website shows, so every TomTom map, card or chart agrees. It estimates
  **what Google Maps would say** for the two Woodlands routes from TomTom alone, using the agreed model
  [`services/tomtomcal/tomtom_to_google.py`](../tomtomcal/tomtom_to_google.py). Per route, gradient-boosted trees read
  TomTom at t, t-20m, ..., t-160m, the hour and the weekday. Walk-forward MAE vs Google, 21 Nov - 12 Dec 2026: JB -> SG
  3.6 min (raw TomTom 7.9), SG -> JB 4.2 (8.0). Google's estimate, not a measured crossing.
  - **This service does not train, and needs no training to run.** It ships with the first trained model,
    [`models/tomtom-to-google.json`](models/tomtom-to-google.json) (run `tt2g-20261212T1111`, trained on 30 Oct to
    12 Dec). That file is read and checked at startup, and a file that fails its checks stops the deploy.
    Retraining is separate and optional ([`services/tomtomcal`](../tomtomcal/README.md), run by hand): it uploads
    `latest.json` to `gs://swiftborder-public/models/tomtom-to-google/`. With `CALIBRATION_MODEL_URI` naming that
    object ([`modelsource.js`](modelsource.js)), each run reads its metadata and downloads it only when its generation
    changes. It uses the bundled model while the object is missing, and keeps the last good download if a new one fails
    its checks. The run's JSON says which model was used (`calibration.source`) and why the bucket's was not
    (`calibration.error`). [`gbm.js`](gbm.js) walks the trees. It refuses any file whose check rows (sklearn's own
    predictions) it cannot reproduce.
  - **History comes from the snapshot query.** The same 24 hours of real TomTom rows build the snapshot, the
    calibrator (bins floored to 10 minutes as in `v_provider_compare`, each with its lags 20, 40 ... minutes
    back, readings over 12 km missing) and the 3-hour route map, so no extra BigQuery query is made.
  - **TomTom's own time** is shown with `CALIBRATION_MODEL_URI=off`, on Tuas (no Google labels), and if the
    snapshot query fails. Until 1.19.0 also for a reading off the 20-minute grid; since then :10, :30 and :50
    readings are calibrated too (Per-provider cadence, below).
  - The estimate is used as it is. It can be under TomTom's time.
    It is not smoothed: the model's "Do NOT" list found smoothing made it worse.
  - The 1.8.x model (TomTom + k x delay over free flow, per time band) is gone. It was off from 1.8.1 (findings 14).
  - **Calibration changes the time, never the colours (1.20.0).** A route-map reading keeps TomTom's stretches
    (`segs`), jams and queues as sent; only `sec` is calibrated, with TomTom's own time as `sec_raw`. The website's
    leg minutes are each leg's share of the calibrated total. From 1.13.0 to 1.19.0 `placeExtra` drew the extra
    time into `segs` as a longer, slower queue behind each checkpoint, so the line's colours moved with the model
    and stopped matching the traffic layer users compare it with (Google Maps). **BigQuery keeps TomTom's reply as
    sent** in every existing column; the model's estimate goes only into two extra columns of its own,
    `calibrated_sec` and `calibration_id` (see *Calibrated column* below), so its history can be checked. `free_sec`,
    `typical_sec` and `jams` stay raw. A new chart or card over TomTom data calls `calibratedSec`,
    `calibrateReading` or `calibratePoint` rather than reading `duration_in_traffic_sec` directly.
- **Same road as Google:** `jb_to_woodlands` sends `vehicleHeading=198`. Without it TomTom started on the
  northbound carriageway and U-turned (8,453 m vs Google's 6,639 m); with it, 6,610 m on 2026-10-30.
  TomTom rows for that route written before 1.4.1 took the longer road (`distance_m` about 8,450): drop
  them from comparisons. `mandai_to_shell_jb` already matched (6,980 m vs 7,046 m) and has no heading.
- **Comparison view:** `causeway.v_provider_compare` pairs the two Woodlands routes only (Google has no Tuas rows).
- **Route shape, progress and traffic (1.6.0):** TomTom's route, speed changes and jams, stored as sent for the
  next phase's checkpoint and queue views. See the next section.
- **Not measured:** whether TomTom's times track Google's, or the crossing, on these routes. Run both
  until a comparison exists before pointing anything downstream at TomTom.

### Route map for the website (1.7.0)

After the TomTom snapshot, the same run writes `gs://swiftborder-public/route-map-tomtom.json` (`ROUTE_MAP_OBJECT`)
for the summary page's live route maps ([`hosting/routemap.js`](../../hosting/routemap.js)). It is built by
[`routemap.js`](routemap.js) from the last `ROUTE_MAP_HOURS` (default 3, whole hours 1-24) of real readings:
`status = 'OK'`, `points_status = 'OK'`, not carried forward. A failed write is logged and does not fail the run;
the run's JSON reports `route_map_readings` and `route_map_error`. Same bucket and cache header as the snapshots.

| Field | What |
| --- | --- |
| `routes.<route_id>.shape` | The newest reading's route line, `[lat, lng]` at 5 decimals |
| `routes.<route_id>.zones` | Each checkpoint (`checkpoints` in [`routes.js`](routes.js), the coordinates below) placed on that line: `{ name, from, to }` as shares of the route |
| `routes.<route_id>.readings[]` | One per run, oldest first: `t` (SGT minute), `sec` (calibrated), `sec_raw` (TomTom's), `free_sec`, `typical_sec` (TomTom's typical time, raw), `distance_m`, `segs`, `jams`, `queues` and `slow` |
| `segs` | `[from, to, speed_kmh]` between consecutive `progress` entries, positions as shares of TomTom's distance; TomTom's, not calibrated (1.20.0) |
| `jams` | `[from, to, delay_sec, speed_kmh, magnitude]` for `JAM` and `ROAD_CLOSURE` sections, shares of that reading's line; TomTom's, not calibrated |
| `queues` (1.9.0) | `{ cp, from, to, back }` per checkpoint with a queue (`queuesAndSlowdowns`, below) |
| `slow` (1.9.0) | `[from, to]`: slow runs that are not a queue (same rule; TomTom's jam runs until 1.9.5) |
| `queue_rule` | The rule's numbers (`QUEUE_RULE`: `slowKmh` 30, `minM` 100, `gapM` 1000, `gapKmh` 50), which the website also uses to draw the line |
| `calibration` | The model's id and what it applies to ([`calibration.js`](calibration.js)) |

**Queues (1.9.0; one rule since 1.9.1; on the drawn line since 1.9.5).** `queuesAndSlowdowns` in
[`routemap.js`](routemap.js), with four numbers (`QUEUE_RULE`): `slowKmh` 30, slow road (the website's green line);
`minM` 100, the shortest stretch the line shows; `gapM` 1000 and `gapKmh` 50, the moving gap that is filled. The
queue is the slow line, as the website draws it, reaching the checkpoint, so yellow counts as much as red:

1. The line (`lineOf`; the website's `runsOf` does the same): TomTom's stretches from `segs`; one under `minM` is
   folded into its longer neighbour. A moving gap (`slowKmh` or faster) between two slow stretches is filled, drawn
   in the faster neighbour's colour and counted as slow, when it is `gapM` or shorter and under `gapKmh` on average,
   or under twice `minM` at any speed. Never when the slow stretch behind it reaches into a checkpoint: that is
   traffic speeding up out of the booths.
2. Runs: back-to-back slow stretches (filled ones included) cut to each leg (start to the first checkpoint's exit,
   on to the next exit, then the road after); a cut piece under `minM` is dropped.
3. The leg's last run is its queue if it ends inside the checkpoint or within `minM` of its entrance (it then runs
   to the entrance). So a queue counts through the booths, and one running on past the exit is the next leg's.
4. `back`: the queue's tail is within `minM` of the leg's start, and then runs to it (the route's start: it may be
   longer than shown; the previous checkpoint's exit: back to back).
5. Every other run is in `slow`.

Why the fill: at the checkpoints the motorcycle lane keeps moving beside a still car queue, and the phones on it can
put TomTom's speed over the car queue at 30-45 km/h. At 22:40 SGT on 2026-12-10, 587 m at 30 km/h between 6 and
23 km/h cut To Johor into Woodlands to "Queue 0.15 km" (1.9.4); it now reads 2.6 km. At 23:00 a 112 m stretch at 67
km/h sat inside the BKE jam. Open road between two slow patches is longer or faster: the Causeway between the two
checkpoints read 1.34 km at 44-54 km/h all evening and stays green. The exit exception: at 20:40, Tuas To Johor
had 1 km at 38 km/h out of Tuas Checkpoint, then the Second Link at 10 km/h; that 1 km is open road, not queue.

Why not TomTom's jam list (1.9.0-1.9.4): it breaks where its incident records meet, not where traffic moves (20:00
SGT on 2026-12-10: "Queue 0.5 km" while the cameras showed 3-4 km), and it leaves out slow road it does not call a
jam (22:40: 247 m at 22.8 km/h before Woodlands Checkpoint, drawn yellow, not counted). `jams` is still in the file,
with TomTom's magnitude, but decides nothing. A display rule on TomTom's data, not a measured queue. Calibration leaves `queues` and `segs` as they are (TomTom's).

Positions are shares of the route, not point indexes or metres, because TomTom's line changes slightly between
replies; a share puts every reading on the newest line. The file is derived for display only: BigQuery still keeps
each reply as sent, and the calibration happens only here. Four routes over 3 hours is about 30-40 KB. A longer playback on the page needs
`ROUTE_MAP_HOURS` raised here and `CFG.playbackHours` raised in `hosting/routemap.js`.

### Route shape, progress and traffic (1.6.0)

The same TomTom call also asks for `routeRepresentation=polyline`, `sectionType=traffic` (jams and other
notices on the route, as point ranges) and `extendedRouteRepresentation=distance` and `travelTime` (distance and
live travel time from the start). It is still one call per route, so the TomTom budget above does not change.

**Stored as sent, nothing derived.** The new columns keep what TomTom sent: the route's shape, its distance and
time where the speed changes, and its traffic sections. Nothing in them depends on where the checkpoints are, so
views that split a reading at the checkpoints can be written later, and changed, without touching stored data.
They are the input for the next phase: checkpoint zones, queues and which side holds them, and whether a queue
is building or easing.

New columns on `causeway.travel_times_tomtom` (schema
[`bq/travel_times_tomtom_raw_columns.json`](bq/travel_times_tomtom_raw_columns.json)), built by
[`points.js`](points.js) and set on every TomTom reply that has a route, `OK` or `OFF_ROUTE`. Carried-forward
copies leave them null, so each reply is stored once. Nothing that reads the table today selects them.

| Column | What |
| --- | --- |
| `historic_traffic_sec` | Typical travel time for this weekday and time |
| `live_incidents_sec` | Travel time with live incidents only |
| `traffic_delay_sec`, `traffic_length_m` | Live delay against free flow, and the length of route in traffic events |
| `points_status` | `OK`; `NO_PROGRESS` (fewer than two progress entries) or `POINT_INDEX_MISMATCH` (they do not fit the points): everything stored exactly as sent |
| `points[]` | The route shape in travel order: `i` (0 at the start), `lat`, `lng` |
| `progress[]` | TomTom's progress as sent: `i` (into `points`), `distance_m` and `travel_sec` from the start, whole metres and seconds, at the points where the live speed changes |
| `traffic[]` | TomTom's sections as sent: `start_i` (tail), `end_i` (front), `delay_sec`, `speed_kmh`, `category` (`JAM`, `ROAD_WORK`, `ROAD_CLOSURE`, `OTHER`), `magnitude`, `event_id` (same jam, same id across readings), `cause_code` (TEC: 1 congestion, 2 accident, 3 road works) |

**Reading it.** Between two `progress` entries the speed is constant: TomTom documents the distance and time at
the points in between as a linear interpolation on straight-line distance along the shape. So any point's
distance and time are its neighbouring entries' values, in proportion to the straight-line distance between
them; a `traffic` section's ends (`start_i`, `end_i`) get their metres and seconds the same way. The only change
from TomTom's reply: a via pin splits the route into legs and TomTom repeats the point where they meet; the
repeat is dropped and the progress and section indexes moved to match, so the stored route is one line whatever
pins it was called with.

**What TomTom sent on 2026-12-09** (eight real replies, 12:36 and 13:13 SGT). 125-197 points a route: a median
22-49 m apart, a few metres on the checkpoint bends, up to 290 m on the Causeway and 830 m on the Second Link.
Progress at only 10-17 of them. The shape is not fixed: `tuas_sg_to_my` came back with 140 points and 9,352 m at
12:36 and 125 points and 9,104 m at 13:13, so later views should place checkpoints by coordinate on each
reading's own shape, not by point index. Traffic sections included `JAM` (some overlapping, on the Causeway),
`ROAD_WORK` and `OTHER` (0 s delay). TomTom does not flag the crawl through a checkpoint as a jam: those
stretches read 4-21 km/h in `progress` with no `JAM` section. Not measured: whether TomTom's speeds follow the
queues inside the checkpoints. The point index across a via pin is not documented: the parser takes the layout
that matches the last index and sets `POINT_INDEX_MISMATCH` otherwise.

**Checkpoint coordinates for the next phase** (also `checkpoints` in `routes.js`, which the route map reads). Where a car enters (`start`) and leaves (`end`) each checkpoint
going that way, from OpenStreetMap on 2026-12-09: where the expressway gives way to the checkpoint's own named
lanes along the OSRM route, and back. The Tuas SG lanes are unnamed in OSM and OSM does not route cars through
the Sultan Abu Bakar departure booths, so those pairs are rough. "Off" is the distance to TomTom's route that
day.

| Route | Marker | lat, lng | Off |
| --- | --- | --- | --- |
| `mandai_to_shell_jb` | `sg_checkpoint_start` | 1.444292, 103.767366 | 28 m |
| | `sg_checkpoint_end` | 1.446812, 103.767951 | 68 m |
| | `my_checkpoint_start` | 1.464563, 103.765009 | 0 m |
| | `my_checkpoint_end` | 1.466256, 103.76813 | 26 m |
| `jb_to_woodlands` | `my_checkpoint_start` | 1.465611, 103.768435 | 13 m |
| | `my_checkpoint_end` | 1.462886, 103.765653 | 1 m |
| | `sg_checkpoint_start` | 1.448718, 103.7703 | 7 m |
| | `sg_checkpoint_end` | 1.443159, 103.768393 | 5 m |
| `tuas_sg_to_my` | `sg_checkpoint_start` (rough) | 1.347398, 103.636932 | 11 m |
| | `sg_checkpoint_end` (rough) | 1.349844, 103.634276 | 8 m |
| | `my_checkpoint_start` | 1.376672, 103.601053 | 3 m |
| | `my_checkpoint_end` | 1.377927, 103.598062 | 3 m |
| `tuas_my_to_sg` | `my_checkpoint_start` (rough) | 1.378416, 103.59788 | 2 m |
| | `my_checkpoint_end` (rough) | 1.377484, 103.600372 | 5 m |
| | `sg_checkpoint_start` | 1.349811, 103.634451 | 1 m |
| | `sg_checkpoint_end` | 1.348193, 103.637254 | 4 m |

Add the columns once, **before** the deploy if possible. If they are missing, the fetcher inserts the rows again
without them and logs a warning, so readings are kept but their raw route data is lost until the step is done.
From the repo root:

```bash
bq show --schema --format=json swiftborder:causeway.travel_times_tomtom \
  | jq --slurpfile add services/gmapfetcher/bq/travel_times_tomtom_raw_columns.json '. + $add[0]' > /tmp/tt_tomtom_raw.json
bq update swiftborder:causeway.travel_times_tomtom /tmp/tt_tomtom_raw.json
```

Size: about 125-200 points and 10-17 progress entries a row, 6-9 KB as JSON and less in BigQuery, so under
80 MB a month at 4 routes every 20 minutes. Streaming inserts are billed at about USD 0.01 per 200 MB, and
storage stays well inside the 10 GB free tier for years. Check the real size with `bq show` after the first day.

#### Calibrated column (1.14.0)

Each real Woodlands row also gets `calibrated_sec` (the TomTom -> Google model's estimate, whole seconds) and
`calibration_id` (the model's id, for example `tt2g-20261212T1111`), so `/backend` and SQL can show how the model
did over time. `duration_in_traffic_sec` stays TomTom's own time. Both are `NULL` on Tuas, failed, `OFF_ROUTE` and
carried-forward rows, readings over the model's 12 km, and with `CALIBRATION_MODEL_URI=off` (and, before 1.19.0,
off the 20-minute grid).
The model's 3-hour lags come from one extra query per run (`queryRecentReadings`, the last 200 minutes of real rows
of the same table, partition-filtered); missing lags are allowed, as in training. If the query fails, the rows are
written without the estimate and the run goes on.
Values start at the deploy: there is no backfill, and a backfill of rows up to 12 Dec would be in-sample for the
first model.

**No schema command is needed.** On its first run each instance reads the table's schema and adds whichever of
the two columns is missing, from [`bq/travel_times_tomtom_calibration_columns.json`](bq/travel_times_tomtom_calibration_columns.json)
(`ensureColumns` in [`carry.js`](carry.js)): nullable columns only, appended, every existing column kept as it
is. The log says `added columns calibrated_sec, calibration_id to causeway.travel_times_tomtom` once, and that
run's JSON has `added_columns`. This needs `bigquery.tables.update` on the table; the runtime identity is the
default compute service account, normally a project Editor (not checked from the repo). If adding the columns is
refused, the log says `could not add ...`, the next run tries again, and meanwhile `insertWithFallback` writes the
rows without just these two columns (`dropped_columns` in the run JSON), so no reading or raw column is lost.
Right after the columns are added, streaming inserts can still refuse them for a few minutes; that run falls back
the same way.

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

The fetcher runs every `FETCH_INTERVAL_MIN` minutes (default 20, a multiple of 10); Google reads every 20 to stay
within the Distance Matrix free tier. Everything downstream still expects **one row per route in every 10-minute
bin**: `v_bins_10min`, the positional `LAG`/`LEAD` in `v_training_set`, and the time-based lags and
labels in `forecast-api` (`y_30` is three bins ahead, so with 20-minute rows only it would always land on
an empty bin and no 30-minute model could be fitted).

So each reading at T also gets, for every `OK` route, a **carried-forward** copy of the same reading at
T+10 (T+10 and T+20 at 30 minutes; none at 10). The spacing is the provider's, not the scheduler's
(`readingInterval` in `carry.js`): Google, every 20, gets its +10 copy whether the scheduler ticks every 10 or 20. It is a normal `status = 'OK'` row with
`error_message = 'carried_forward from <T>'`. It uses only the reading at T, so no bin ever holds a later
observation, and it is in BigQuery before its bin opens. A failed call is not carried, so a failed run
leaves its bins empty, as before. To drop carried rows from a query:
`NOT STARTS_WITH(IFNULL(error_message, ''), 'carried_forward')`.

Caveat for evaluation: from the switch on, half the 10-minute bins (and half the `y_30` labels) are
copies of the previous bin. Persistence is exactly right on those bins, so MAE measured on data after
the switch is not comparable with the 5/10-minute period unless carried rows are filtered out.

The JSON snapshot skips carried rows and keeps the website's 5-minute grid: between two real points
whose gap is within 1 minute of 10, 15 or 20 minutes (up to 20, or the provider's reading interval if longer), `snapshot.js` adds
straight-line points every 5 minutes (duration rounded to whole seconds, speed to 2 dp). Each point is
`[datetime_sgt, duration_in_traffic_sec, speed_kmh, interpolated]`; the newest point is always real.
5-minute history and longer gaps are left as they are.

Interpolated points are deliberately **not** written to BigQuery: a 12:05 point is computed from the
12:20 reading, so it would leak a later observation into an earlier bin and change that bin after
`forecast-api` had already read it.

Tests: `npm test` (Node's built-in runner, no install needed for `test/`).

### Per-provider cadence (1.19.0)

Each provider has its own cadence: `GMAPS_EVERY_MIN` (20) and `TOMTOM_EVERY_MIN` (10). The scheduler's tick is
`FETCH_INTERVAL_MIN`: the service cannot see the Cloud Scheduler job, so this variable is how it knows. A run calls
a provider when it is the first tick in one of that provider's windows (`isDue`: its 10-minute SGT slot, modulo
the cadence, is under the tick). So:

- tick at least as long as the cadence (scheduler 20, Google 20 or TomTom 10): the provider is called on every
  run, whichever minutes the ticks fall on (:00, :20, :40 or :10, :30, :50), and on a late or hand-made run;
- shorter tick (scheduler 10, Google 20): one run in each 20 minutes, the first (:00, :20, :40 on `*/10`; :05,
  :25, :45 on `5-55/10`). A provider is never called faster than the tick.

A cadence and the tick must divide one another (20 and 10, 10 and 20, 60 and 20); otherwise the service refuses
to start (`checkCadence`), as a 20-minute Google on a 30-minute tick would read unevenly.

| Scheduler `Gmap-Woodlands` | `FETCH_INTERVAL_MIN` | Google | TomTom (and the approach-road tiles) |
| --- | --- | --- | --- |
| every 20 (`*/20`, as now) | 20 | every run, +10 copy | every run, +10 copy (as before 1.19.0) |
| every 20 | 10 (step 1 of the switch) | every run on :00, :20, :40, +10 copy | every run, no copy |
| every 10 (`*/10`) | 10 | :00, :20, :40, +10 copy; skipped on :10, :30, :50 (`not_due` in the run log) | every run, no copy |
| every 10 | 20 (**wrong order**) | **every run: double the Distance Matrix calls, over the free tier** | every run, plus a +10 copy every TomTom reader drops |

**Switching to every 10 minutes:** first set `FETCH_INTERVAL_MIN=10` in `cloudbuild.yaml`, merge and let the
deploy finish; then change the scheduler (`*/10 * * * *`), at a quiet hour such as 2am so the calibration's
warm-up (below) falls in light traffic. Going back: scheduler to `*/20` first, then the variable to 20. The
variable must say the truth; the minutes the ticks fall on do not matter.

Each tick must call the service once: two calls in one tick (a `*/5` schedule with the variable at 10, or a
second job) call Google twice in that window. Day history and camera history run on every tick.

Calibration at :10, :30 and :50 (`calibration.js` `gridBin`): the model was trained on Google's 20-minute grid,
and training stays there (`tomtom_to_google.clean` keeps :00, :20 and :40 rows, where Google has a label). A :10
reading is calibrated with its own history, 20, 40 ... 160 minutes back (:50, :30, :10 ...), and the hour of day
is a smooth input, so the same trees apply. For the first 160 minutes after TomTom goes to 10, a :10 reading has
only part of that history (the trees handle missing lags): on the 14 Dec export, hiding lags the same way, JB to
SG MAE vs Google was 5.9 min with only the current reading, 5.4 with 20 minutes of history and 5.1 with all of it
(raw TomTom 6.9); SG to JB 7.4, 6.1 and 6.0 (raw 7.2). There is no Google label at :10, so the :10 estimates
themselves cannot be scored. During that warm-up a :10 estimate differs from the one it settles to by 1.5 to 3.4
minutes on average (up to about 9; 12-14 Dec readings, bundled model), about as much as the time itself moves in
20 minutes, so the calibrated line zig-zags for up to 160 minutes after the switch.

## Approach roads for LinkPulse (1.10.0)

LinkPulse's map shows the main approaches to Woodlands from Singapore beside the route, toward the checkpoint only
(To Johor): the BKE from just south of the KJE junction, the KJE, SLE and Mandai Road within 4 km of the BKE (as
far as peak queues usually reach), Woodlands Road, Woodlands Centre Road and Turf Club Avenue.
With `APPROACHES_ENABLED` (and `TOMTOM_ENABLED`), each run also:

1. Fetches 2 TomTom Traffic Flow **vector tiles** (`tile/flow/absolute/11/1614/{1015,1016}.pbf`, `APPROACH_TILES`
   in [`flowtiles.js`](flowtiles.js); since 1.20.0 the same two in the `relative` style too, below). Each holds every road TomTom covers in that square (about 20 km), one line per
   direction, with its live speed in km/h (`traffic_level`) and a closure flag. Two is the least: every zoom up to
   10 has a tile edge at latitude 1.4061, between the KJE junction and Mandai Road. One zoom 9 tile holds the area,
   but at that zoom the KJE and most of the BKE did not match (a tile unit is about 19 m, the gap between
   carriageways). Zoom 11 and 13 agreed at 107 of 130 points on these roads (2026-12-11). On 12 Dec 01:48 SGT the
   two tiles matched 13.4 km of the BKE (LTA reference 13.1), KJE 9.5 (10.0), SLE 9.1 (8.5), Woodlands Road 10.2
   (11.2), Woodlands Centre Road 2.2 (2.6) and Turf Club Avenue 1.6 (2.6).
2. Decodes them (`decodeTile`, no library) and matches them onto [`approach-roads.json`](approach-roads.json)
   (1.12.0): one connected OpenStreetMap road network (the lines LinkPulse's base map draws) in chains cut into
   sections of at most 100 m, toward the checkpoint only. Along each chain a Viterbi pass picks, per section, the
   tile line near it heading its way, staying on one line unless lines connect (`approachSpeeds`); only the speed
   crosses over, never the tiles' simplified shape. The network is built once by
   [`scripts/build_approach_roads.mjs`](../../scripts/build_approach_roads.mjs) from OpenFreeMap zoom-14 tiles
   (road graph) and an LTA crawl (waypoints along each road), and committed; the same file is in
   `hosting/linkpulse/data/` (a test checks they match).
3. Writes `gs://swiftborder-public/approaches-tomtom.json` (`APPROACHES_OBJECT`, about 4 KB): `updated_at_sgt`,
   `unit` km/h, `direction` SG_TO_MY, `tiles`, `shapes` (the network's version) and `speeds` as
   `[section id, km/h, closed 0/1]`. LinkPulse draws the whole network as a base line and the colours on top.

### Relative colours, like Google Maps (1.20.0)

Google Maps colours traffic by how it compares with normal for that road (green no delays, orange medium, red
delays, darker red slower), not by km/h: 40 km/h is green on a road that is never faster, red on an expressway.
LinkPulse's km/h colours disagreed with the map users check it against. From 1.20.0 each run also fetches the same
two tiles in TomTom's `relative` style, where `traffic_level` is the speed as a share of the road's free-flow speed
(0-1), and uses them on Woodlands only:

- `approaches-tomtom.json` gains `relative`: `[section id, share, closed 0/1]` for the same sections, matched the
  same way (`approachSpeeds` with `level: relativeLevel`, 2 decimals), and `tiles.relative_ok`. `speeds` (km/h)
  stays.
- `route-map-tomtom.json`: the newest reading of each Woodlands route (`RELATIVE_CROSSINGS`) gains `rel`,
  `[from_share, to_share, share]` runs along its own line. `routeLevels` cuts the route line into 50 m pieces as
  one chain and matches the relative tiles onto it with the approach roads' matcher (same carriageway, staying on
  one tile line); a closure is 0; a piece no tile line matches is left out. Inside a checkpoint (`zones`) a piece
  the first pass misses gets a second pass up to 60 m away on TomTom's checkpoint carriageway only
  (`CHECKPOINT_MATCH`, road type "International road"): TomTom's lines through Woodlands Checkpoint lie 30-55 m from
  the route's car lane, and the side halls beside them ("Connecting road") read a flat 1.00.
- **Coverage, measured on real tiles (14 Dec 2026, 14:30 SGT):** the first pass matched 97.9% of
  `mandai_to_shell_jb` and 91.7% of `jb_to_woodlands`, the Causeway and both CIQs included; the gaps were 148 m and
  548 m inside Woodlands Checkpoint (and 50 m in JB CIQ). With the checkpoint pass both routes are 100% covered.
  The relative levels were shares, 0-1 in 471 distinct values (not steps of 0.1). The approach roads matched 386
  of 393 sections in both styles. Tiles are fetched once per run and
  shared by the approach roads and the route map. `rel` is not in BigQuery, so the writer reads the last file back
  and keeps each older reading's `rel` by minute (`relOf`); a failed read only loses those.
- Relative tiles whose levels are not shares (any over 1.5) are refused (`checkRelative`, logged): no `relative`,
  no `rel`, and LinkPulse uses km/h as before. A failed relative tile is left out like an absolute one.
- **To Singapore (Woodlands):** the same tiles are also matched onto
  [`approach-roads-my.json`](approach-roads-my.json): the roads the `jb_to_woodlands` route drives, from the JB
  highway through JB CIQ, the Causeway and Woodlands Checkpoint to the BKE, one chain of 72 sections (7.2 km).
  [`scripts/build_route_roads.mjs`](../../scripts/build_route_roads.mjs) builds it once, offline, by map-matching
  TomTom's route line onto OpenFreeMap's OpenStreetMap lines (every 10 m, the nearest line heading the route's way,
  staying on one line unless lines connect; 720 of 721 steps matched, a mean 3.2 m from TomTom's line, all on main
  roads); `checkpoint_sections` lists the 11 sections inside the two checkpoints, which get the checkpoint pass
  (`networkLevels`). It goes in `approaches-tomtom.json` as `directions.MY_TO_SG` (`shapes`, `speeds`,
  `relative`); the top level stays To Johor. No extra tile calls: the route lies in tile 1614/1015. On the 14:30
  tiles all 72 sections matched in both styles.
- Tuas (tile 1613/1016) is not fetched: its colours come from km/h alone (LinkPulse's absolute rule).

### km/h and road type beside the share (1.21.0)

LinkPulse's colour rules (V1 classification, `hosting/linkpulse/js/config.js` `TRAFFIC`, `js/traffic.js`) need three
things per piece of road: its share of normal speed, its km/h and its kind of road (motorway, border road, or
immigration inside a checkpoint). From 1.21.0 the feeds send all three:

- Every `approachSpeeds` / `networkLevels` row has a 4th value: the matched tile line's `road_type` as an index into
  `ROAD_TYPES` (`flowtiles.js`; "Motorway", "International road", ...; append only, an unknown type is null). In
  `approaches-tomtom.json` both `speeds` and `relative` rows carry it, and the file names the list as `road_types`.
- `route-map-tomtom.json` `rel` runs are `[from_share, to_share, share, kmh, road_type]`: `routeLevels` also matches
  the run's absolute tiles onto the same 50 m pieces (same matcher, same checkpoint pass) for the km/h (null where
  none matched), and takes the road type from the relative line. Runs split wherever any of the three changes.
  `reading_format.rel` and `reading_format.road_types` describe them. Readings from before 1.21.0 keep their
  three-value runs; LinkPulse then takes km/h from the route's own speeds.
- `approaches-tomtom.json` `previous` (`previousApproaches`): the last run's `speeds` and `relative`, per direction,
  one run back, read from the last file before it is overwritten (a failed read only leaves it out). LinkPulse holds
  a colour that only wavers at a threshold between two runs (`TRAFFIC.hysteresis`); the route map has its readings.

No extra calls: the absolute tiles were already fetched for the approach roads. The colour thresholds themselves are
LinkPulse's, not the fetcher's (`hosting/linkpulse/README.md`, "Colours").

Known gap (1.12.0): the KJE stops about 1 km short of the BKE; its join onto the BKE is not found in the road graph
yet, so that stretch is not drawn.

A failed tile is left out; no tile at all writes nothing (the site then hides the layer once the file is an hour
old). The step never fails the run, and runs beside the providers, not after them.

**Budget.** Flow tiles are a separate TomTom product with their own free allowance (200,000 a month on TomTom's
pricing page, 2026-12-11; the page does not say whether going over is blocked or billed). 4 tiles a run since 1.20.0
(2 absolute, 2 relative):

| Runs every | Tiles a month (31 days) | Share of 200,000 |
| --- | --- | --- |
| 20 min | 8,928 | 4% |
| 10 min | 17,856 | 9% |
| 5 min | 35,712 | 18% |

The Routing calls (4 a run) are unchanged. Tiles expire 60 s after TomTom serves them, so a run reads the
current minute.

**Same scale as the route.** Both are TomTom's live speeds and LinkPulse colours both by the same rules
(`TRAFFIC`; before 1.20.0, km/h with green from 30). They are not the same reading: the route's speed is TomTom's average between its
progress points (one covered the first 2.6 km of `mandai_to_shell_jb`), the tiles' is per stretch and per lane. On
the 4.8 km both cover (BKE from Mandai Road to the checkpoint), 77% of the length had the same colour (route
reading 01:20, tiles 01:33 SGT, 12 Dec); the tiles showed a queue in the checkpoint lane starting about 1 km
before the route's. LinkPulse draws the approaches under the route, so on the route's own stretch its colours show.

### Road network To Johor (1.22.0)

`feeders.js`. The approach roads are a fixed list of 7 roads (OpenStreetMap lines) that the zoom 11 tiles are matched onto: any other road is never drawn, zoom 11 drops or simplifies slip roads, and each 100 m section takes the road type of whatever tile line it matched, so neighbouring sections can change colour. The network draws TomTom's own lines instead and names no road:

- **Spine:** the BKE toward Woodlands Checkpoint, from `approach-roads.json` (its `BUKIT TIMAH EXPRESSWAY` chains, just south of the KJE to the checkpoint). Tile lines along it, the same way (within 25 m at a quarter, half and three quarters of their length), are `main`.
- **Feeders:** a reverse search over the tile lines (Dijkstra on driving distance). A line joins the spine when its end is within 30 m of it heading within 60° of its way (a slip road merging); it joins any line already reached when its end is within 12 m of it, at a shallow angle onto a motorway, at any angle short of the opposite way onto other roads. Each line's distance is from its end to the spine by road; lines are kept up to `NETWORK_REACH_M` (2,000 m), the one crossing the limit cut there. So the opposite carriageway, roads crossing over or under the BKE, exits and the other direction of a two-way road are left out.
- **Road types:** Motorway to Major local road (`NETWORK.maxRoadType` 5); local streets, private roads and car parks are left out.
- **Tiles:** zoom 13, every tile within `NETWORK_REACH_M` + 300 m of the spine (`tilesFor`): 8 tiles, both styles, **16 calls a run**, about 69,000 a month at 10 minutes, on top of the 4 zoom 11 calls (about 17,300). All 8 lie inside the two zoom 11 tiles.
- **Shares:** the relative tiles' line with the same points, else the one whose middle is within 5 m heading the same way (`joinShares`).
- **Output:** `approaches-tomtom.json` `network` (`buildNetwork`): `rows` of `[points, kmh, share, closed, road_type, one_side, main]`, points as `[lat, lng]` to 5 decimals, `road_type` an index into the file's `road_types`; with `reach_m`, `tiles` and `row_format`. Not carried into `previous`. LinkPulse draws it To Johor in place of the approach roads; an older LinkPulse ignores it. The run's log and reply gain `network_lines`, `network_tiles_ok`, `network_tiles_asked`.
- **Assumed, not checked on real tiles:** that a tile line's point order is its direction of travel (the matcher above assumes the same); that both styles send the same lines; how many lines and bytes the network comes to. No zoom 13 tile was fetched while building this: the tests run on synthetic lines and the real spine's tile set.
- `NETWORK_ENABLED` (default `true`, needs `APPROACHES_ENABLED`) turns it off; `NETWORK_REACH_M` (default 2000, at most 5000) sets the reach. The tile set follows the reach at startup.

## Camera history for LinkPulse (1.15.0; cut-off frames marked from 1.16.0)

LinkPulse's camera viewer plays back the last hour of each LTA camera at the crossings, so a driver can see the
queue grow or clear. With `CAMERAS_ENABLED`, each run also runs [`camerarun.js`](camerarun.js) (helpers in
[`cameras.js`](cameras.js)):

1. Reads its own last manifest (`gs://swiftborder-public/camera-history.json`, `CAMERA_OBJECT`) to know which frames
   it has. None, or unreadable: it starts from nothing.
2. Asks the data.gov.sg traffic-images feed (public, no key) for the current frame, and with `?date_time=T` for each
   point on a fixed 4-minute grid (`CAMERA_PROBE_MIN`) after its newest frame, within the last hour
   (`CAMERA_WINDOW_MIN`). The feed answers each with every camera's newest frame at or before T. LTA posts a frame
   about every 5 minutes, all cameras together (280-320 s apart on 2026-12-12), so asking every 4 finds every frame.
   Each answer covers all the cameras.
3. Keeps each camera's frames of the last hour (about 12) and writes the manifest, gzipped (about 16 KB of JSON,
   `Cache-Control: public, max-age=60`): per camera, oldest first, `{ t, url, md5, copy }`, where `url` is the
   frame's LTA image link.
4. With `CAMERA_COPY`, copies each new frame to `cameras/<id>/<YYYYMMDD-HHMMSS>.jpg` in the same bucket (one name
   per frame, `Cache-Control: public, max-age=31536000, immutable`), and deletes copies whose frame is more than
   90 minutes old (the window plus 30 minutes, so a page still holding the previous manifest finds them). A copy
   that fails is retried next run.
5. While copying, checks that each frame's JPEG runs to its end-of-image marker (`jpegComplete`). LTA sometimes
   publishes a frame cut off part way: on 2026-12-12, 2 of 72 frames in an hour (camera 2702 at 22:01 and 22:21 SGT)
   were exactly 8192 bytes, the top strip of the picture, and the feed's own md5 matched the cut-off file, so it is
   broken at LTA and no re-download mends it. A browser fires `load` for such a file, so the page cannot tell. The
   frame is kept (and copied: the copy is what LTA sent) and marked `"incomplete": true` in the manifest, and the
   viewer says the image came from LTA that way. Only frames the fetcher copies are checked (`CAMERA_COPY`), so a
   frame newer than its last run is not marked yet.

**Any run cadence.** A run asks only for the time since its newest frame, so the step works the same whether
Cloud Scheduler runs the fetcher every 5, 10 or 20 minutes (`FETCH_INTERVAL_MIN` plays no part): about 2, 3 or 5 feed
calls a run. A first run, or one after a gap of an hour or more, asks across the whole hour (15 calls).
[`test/camerarun.test.js`](test/camerarun.test.js) runs it every 5, 10 and 20 minutes over two hours of a simulated
feed and checks the manifest holds every frame of the last hour each time.

**Why LTA's links, and copies beside them.** LinkPulse shows each frame from its LTA link
(`images.data.gov.sg`, served from a CDN in Singapore at no cost to this project): a frame keeps the same address
for life, so the browser downloads it once and, when it asks again, LTA answers `304 Not Modified` (an ETag
check, no image). The page fills the time since the fetcher's last run from the same feed on the same grid, so those
frames have the same addresses too. Old LTA links still served on 2026-12-12 for frames from 1 Dec. The copies are
the project's own record of the hour, and the page falls back to a frame's copy if its LTA link fails. A live run
from empty on 2026-12-12 took 7.6 s (16 feed calls, 71 frames from 6 cameras, 13.3 MB of copies).

**Cost.** Feed calls are free. With copies: about 72 new objects an hour (about 52,000 Class A writes a month, about
USD 0.26), one list a run, deletes free, about 20 MB stored at any time; downloads from LTA are free ingress. Page
views cost the bucket only the manifest (a few KB) and any copy a page falls back to.

**Where, and not where.** `swiftborder-public` is in `asia-southeast1` beside this service and LinkPulse's users,
already public (CORS `*` on 2026-12-12) and written by this service. `swiftborder-frame-cache` is in
`europe-west1` and not public: it would add a cross-region hop to every frame and a change to its access. Firebase
Hosting serves what a deploy uploads, not files that change every few minutes.

The step never fails the run and runs beside the providers. A feed answer that fails leaves its frame out; a run that
finds nothing at all writes nothing, so the site keeps the last manifest.

## Day history for LinkPulse (1.17.0)

LinkPulse's Forecast and history section draws today against a past day and colours the past week by hour. Past days
are only in BigQuery, so with `HISTORY_ENABLED` each run (after the providers have written their rows) writes
`gs://swiftborder-public/day-history.json` (`HISTORY_OBJECT`) from [`dayhistory.js`](dayhistory.js):

- **A day runs from 3am to 3am** (`DAY_START_HOUR`, SGT), named by the date it starts, so the late-night queue stays
  on its day and the chart never cuts through the evening peak's tail. At 1am on Sunday, today is still Saturday.
- **Per crossing and direction:** `today` (every reading since today's 3am), `yesterday`, `last_week` (the same
  weekday a week ago), `typical` and `hours`. A point is `[minute of the day (0 = 3am), sec]`.
- **Past days run on 6 h past their 3am end** (`OVERLAP_MIN`, `overlap_min` in the file): minutes from 1440 are the
  next morning (yesterday's are today's early hours). Late in the evening the site's 5.5-hour forecast runs past 3am,
  and the comparison line carries on under it instead of stopping. `today` and `hours` stay within the day.
- **`typical`:** the same weekday over the last `HISTORY_TYPICAL_WEEKS` weeks (4; 1-8), on a 20-minute grid. Each
  day's readings in a bin are averaged first, so a day read every 5 minutes counts once like one read every 20, then
  the days; a bin needs half the weeks (rounded up) or it is left out. Points add the number of days averaged.
- **`hours`:** the 7 days before today, hour by hour from 3am (the mean of the hour's readings, `null` with none),
  for the heat map.
- **Which numbers:** the provider the site shows. Woodlands is Google (`travel_times`), Tuas TomTom
  (`travel_times_tomtom`) through `calibration.js` (no model covers Tuas, so TomTom's own time). Real readings only:
  `OK`, not carried forward, never interpolated.

One query per table from the start of the oldest typical day (29 days with 4 weeks), small columns only
(`t`, `route_id`, `sec`, `distance_m`). Never fails the run; a failure is logged under `[history]` and the site keeps
the last file. The run's JSON reports `history` (`readings`, `today`, `weeks`, or `error`). Same bucket and cache header
as the snapshots.

## Configuration

The switches are set by the deploy, from [`cloudbuild.yaml`](cloudbuild.yaml) (`--update-env-vars` in the Deploy
step): `GMAPS_ENABLED`, `TOMTOM_ENABLED`, `APPROACHES_ENABLED`, `CAMERAS_ENABLED`, `CAMERA_COPY`, `HISTORY_ENABLED`, `HISTORY_TYPICAL_WEEKS`, `FETCH_INTERVAL_MIN`, `GMAPS_EVERY_MIN`, `TOMTOM_EVERY_MIN` and `CALIBRATION_MODEL_URI`. To change one, change that
line and merge; the next build sets it. A value set by hand on the service is overwritten at the next deploy, so
do not. Keys live in Secret Manager and on the service, never in the repo. Everything else keeps its default below
or the value on the service (`--update-env-vars` leaves variables it does not name alone).

| Env var | Default |
| --- | --- |
| `GOOGLE_MAPS_API_KEY` | none, required while `GMAPS_ENABLED` |
| `TOMTOM_API_KEY` | none, required while `TOMTOM_ENABLED` (Secret Manager `tomtom-api-key`) |
| `GMAPS_ENABLED` / `TOMTOM_ENABLED` | `true` / `false` (`true/false`, `1/0`, `yes/no`, `on/off`) |
| `TOMTOM_BQ_TABLE` | `travel_times_tomtom` (must differ from `BQ_TABLE`) |
| `TOMTOM_SNAPSHOT_OBJECT` | `traffic-24h-tomtom.json` (must differ from `SNAPSHOT_OBJECT`) |
| `FETCH_INTERVAL_MIN` | `20` (should match the scheduler's tick, 10 or 20); `cloudbuild.yaml` sets `10` from 1.19.0 |
| `GMAPS_EVERY_MIN` / `TOMTOM_EVERY_MIN` | `20` / `10`: each provider's cadence in minutes, a multiple of 10 that divides a day; never faster than the tick (Per-provider cadence, above) |
| `NETWORK_ENABLED` | `true`; with `APPROACHES_ENABLED`, also fetches the zoom 13 tiles for LinkPulse's road network To Johor (16 calls a run, "Road network To Johor") |
| `NETWORK_REACH_M` | `2000`; how far up each road feeding the BKE the network reaches, in metres (at most 5000). More reach can mean more tiles |
| `APPROACHES_ENABLED` | `false`; with `TOMTOM_ENABLED`, fetches the Woodlands flow tiles (4 calls a run: absolute and relative) for the approach roads and the route map's relative colours |
| `APPROACHES_OBJECT` | `approaches-tomtom.json` (must differ from the other objects) |
| `CAMERAS_ENABLED` | `false`; keeps the last hour of LTA camera frames for LinkPulse (Camera history, above) |
| `CAMERA_COPY` | `false`; also copies each frame into the bucket under `cameras/` |
| `CAMERA_OBJECT` | `camera-history.json` (must differ from the other objects, outside `cameras/`) |
| `CAMERA_IDS` | the 11 LinkPulse cameras: `2701`-`2706`, `4703`, `4712`-`4714`, `4716` |
| `CAMERA_WINDOW_MIN` / `CAMERA_PROBE_MIN` | `60` (10-180) / `4` (1-4: must stay under LTA's shortest gap, 280 s) |
| `HISTORY_ENABLED` | `false`; writes LinkPulse's day history (Day history, above) |
| `HISTORY_OBJECT` | `day-history.json` (must differ from the other objects, outside `cameras/`) |
| `HISTORY_TYPICAL_WEEKS` | `4` (1-8): how many past same weekdays the typical line averages |
| `BQ_DATASET` / `BQ_TABLE` | `causeway` / `travel_times` |
| `BQ_LOCATION` | `US` |
| `CALIBRATION_MODEL_URI` | `bundled` (`models/tomtom-to-google.json`); `gs://bucket/object` for a retrained model, falling back to the bundled one; `off` shows TomTom's own times. `cloudbuild.yaml` sets `gs://swiftborder-public/models/tomtom-to-google/latest.json` |
| `SNAPSHOT_BUCKET` / `SNAPSHOT_OBJECT` | `swiftborder-public` / `traffic-24h.json` |

## Deploy

Cloud Build trigger `rmgpgab-gmap-woodlands-fetcher-asia-southeast1-sozuken-max-szsd`
(`33e4b77e-dbce-426e-a701-de234ec16d60`, global), created on 2026-10-13 and switched on 2026-10-17 to
[`cloudbuild.yaml`](cloudbuild.yaml). Push to `^main$` with included files `services/gmapfetcher/**`
(ignoring `README.md` and `test/**`):
step `Test` runs `node --test`, `Buildpack` builds `--path=services/gmapfetcher` with function target
`fetchTravelTimes`, and `Deploy` runs `gcloud run services update` with the new image and the switches in
`--update-env-vars` (see Configuration). Other env vars, secrets and service settings carry over. `engines.node` in `package.json` pins Node.js 22; without it the
buildpack picks the latest Node.

First build `9f1684b1-e1d3-4a94-9e16-082aa3009bf9` (commit `5ed2f4d`) succeeded on
2026-10-13 12:25 SGT; the 12:30 and 12:35 SGT runs wrote `OK` rows for both routes and
refreshed `traffic-24h.json`.

Do not edit the code in the console **Source** tab: the next build from `main` overwrites it.

Run locally: `npm install && GOOGLE_MAPS_API_KEY=... npm start`, then `curl localhost:8080`
(this writes to the real BigQuery table and bucket under your ADC credentials).
