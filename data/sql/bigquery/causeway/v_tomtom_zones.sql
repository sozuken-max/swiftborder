-- TomTom readings split at the checkpoints and the border, one row per real OK reading.
-- Written 2026-12-09 for services/gmapfetcher 1.6.0. Run in location US. Not used by training or forecast-api.
--
-- The table keeps TomTom's route raw: `points` (every route point with distance_m and travel_sec from the
-- start) and `traffic` (TomTom's sections as point index ranges). This view places the markers below on each
-- stored reading, so moving a marker re-splits every reading already collected: edit the coordinate, re-run.
--
-- Markers, per route and direction, in travel order:
--   SG_TO_MY: sg_checkpoint_start, sg_checkpoint_end, border, my_checkpoint_start, my_checkpoint_end
--   MY_TO_SG: my_checkpoint_start, my_checkpoint_end, border, sg_checkpoint_start, sg_checkpoint_end
-- "start" is where a car enters the checkpoint going this way, "end" where it leaves. A marker lands on the spot
-- of the route nearest its coordinate, between two points if need be (TomTom's points are up to ~600 m apart
-- on bridges; distance and time between two points are linear, as TomTom documents), then shift_m metres along
-- the route (negative = back towards the start). <marker>_i is the route point just before that spot.
-- zone_status is OK when all five land within max_snap_m of their coordinate and in travel order.
--
-- Zones, the same names both ways: sg_road, sg_checkpoint, link (first checkpoint's end to the second one's
-- start, with the border inside it), my_checkpoint, my_road. <zone>_jam_m / _jam_kmh: the part of the zone
-- inside a jam and its speed.
-- Jams: TomTom sections with category JAM (ROAD_WORK, OTHER etc. stay in the table, not here). TomTom's jam
-- sections can overlap (seen 2026-12-09 on mandai_to_shell_jb), so overlapping ones are merged into one queue
-- before measuring; `queues` lists the merged queues, each with the TomTom sections it holds.
-- A queue belongs to whoever holds its front end: the country whose road or checkpoint it ends in; in the link,
-- the entry country, whose checkpoint it is waiting for. bottleneck_side: the side holding more jam delay; NONE
-- below bottleneck_min_delay_sec in all (a chosen threshold).
--
-- Starting coordinates (2026-12-09): checkpoint start and end where the expressway gives way to the checkpoint's
-- own named lanes along the OSRM route (OpenStreetMap), and back; the border where Nominatim's country flips on
-- that route, to about 20 m. On TomTom's routes of 2026-12-09 all 20 lie within 46 m of the route, most within
-- 15 m (sg_checkpoint_end on mandai_to_shell_jb: 101 m from the nearest point, inside a 289 m gap).

CREATE OR REPLACE VIEW `swiftborder.causeway.v_tomtom_zones`
AS
WITH
settings AS (
  SELECT 250.0 AS max_snap_m, 60 AS bottleneck_min_delay_sec
),
markers AS (
  SELECT * FROM UNNEST([
    STRUCT('mandai_to_shell_jb' AS route_id, 'sg_checkpoint_start' AS marker, 1.444292 AS lat, 103.767366 AS lng, 0.0 AS shift_m), -- Woodlands Crossing splits into the departure lanes
    ('mandai_to_shell_jb', 'sg_checkpoint_end', 1.446812, 103.767951, 0.0),  -- joins the Causeway
    ('mandai_to_shell_jb', 'border', 1.452635, 103.769176, 0.0),  -- on the Causeway
    ('mandai_to_shell_jb', 'my_checkpoint_start', 1.464563, 103.765009, 0.0),  -- "JB CIQ ke Malaysia (Kereta)"
    ('mandai_to_shell_jb', 'my_checkpoint_end', 1.466256, 103.76813, 0.0),  -- after "JB CIQ Keluar ke Malaysia"
    ('jb_to_woodlands', 'my_checkpoint_start', 1.465611, 103.768435, 0.0),  -- "JB CIQ ke Singapura (Kereta)"
    ('jb_to_woodlands', 'my_checkpoint_end', 1.462886, 103.765653, 0.0),  -- after "JB CIQ Keluar ke Singapura"
    ('jb_to_woodlands', 'border', 1.452635, 103.769176, 0.0),  -- on the Causeway
    ('jb_to_woodlands', 'sg_checkpoint_start', 1.448718, 103.7703, 0.0),  -- off the Causeway into the arrival zones
    ('jb_to_woodlands', 'sg_checkpoint_end', 1.443159, 103.768393, 0.0),  -- back on Woodlands Crossing
    ('tuas_sg_to_my', 'sg_checkpoint_start', 1.347398, 103.636932, 0.0),  -- off the AYE (rough: unnamed lanes in OSM)
    ('tuas_sg_to_my', 'sg_checkpoint_end', 1.349844, 103.634276, 0.0),  -- before the Second Link (rough)
    ('tuas_sg_to_my', 'border', 1.350728, 103.633199, 0.0),  -- on the Second Link, near the Tuas end
    ('tuas_sg_to_my', 'my_checkpoint_start', 1.376672, 103.601053, 0.0),  -- "CIQ Sultan Abu Bakar ... ke Malaysia (Kereta)"
    ('tuas_sg_to_my', 'my_checkpoint_end', 1.377927, 103.598062, 0.0),  -- back on the E3
    ('tuas_my_to_sg', 'my_checkpoint_start', 1.378416, 103.59788, 0.0),  -- rough: OSM does not route cars through the departure booths
    ('tuas_my_to_sg', 'my_checkpoint_end', 1.377484, 103.600372, 0.0),  -- rough, as above
    ('tuas_my_to_sg', 'border', 1.350728, 103.633199, 0.0),  -- on the Second Link, near the Tuas end
    ('tuas_my_to_sg', 'sg_checkpoint_start', 1.349811, 103.634451, 0.0),  -- "Tuas Checkpoint - Block A1"
    ('tuas_my_to_sg', 'sg_checkpoint_end', 1.348193, 103.637254, 0.0),  -- AYE slip road
  ])
),
readings AS (
  SELECT
    route_id, direction, observed_at, observed_at_sgt, duration_in_traffic_sec, duration_sec,
    historic_traffic_sec, traffic_delay_sec, points, traffic,
    points[OFFSET(ARRAY_LENGTH(points) - 1)].distance_m AS end_m,
    points[OFFSET(ARRAY_LENGTH(points) - 1)].travel_sec AS end_sec,
    -- consecutive point pairs; the duplicate point where two legs meet gives no segment
    ARRAY(
      SELECT AS STRUCT
        a.i AS i0, a.distance_m AS d0, a.travel_sec AS t0, b.distance_m AS d1, b.travel_sec AS t1,
        ST_MAKELINE(ST_GEOGPOINT(a.lng, a.lat), ST_GEOGPOINT(b.lng, b.lat)) AS line,
        ST_GEOGPOINT(a.lng, a.lat) AS ga
      FROM UNNEST(points) AS a
      JOIN UNNEST(points) AS b ON b.i = a.i + 1
      WHERE NOT (a.lat = b.lat AND a.lng = b.lng)
    ) AS segs
  FROM `swiftborder.causeway.travel_times_tomtom`
  WHERE status = 'OK'
    AND points_status = 'OK'
    AND ARRAY_LENGTH(points) > 1
    AND NOT STARTS_WITH(IFNULL(error_message, ''), 'carried_forward')
),
-- Each marker on each reading: the spot of the route nearest its coordinate, as distance from the start.
snapped AS (
  SELECT
    r.route_id, r.observed_at, m.marker, m.shift_m,
    ARRAY_AGG(
      STRUCT(
        s.i0,
        s.d0 + IFNULL(SAFE_DIVIDE(ST_DISTANCE(s.ga, ST_CLOSESTPOINT(s.line, ST_GEOGPOINT(m.lng, m.lat))),
                                  ST_LENGTH(s.line)), 0) * (s.d1 - s.d0) AS at_m,
        ST_DISTANCE(s.line, ST_GEOGPOINT(m.lng, m.lat)) AS off_m
      )
      ORDER BY ST_DISTANCE(s.line, ST_GEOGPOINT(m.lng, m.lat)), s.i0 LIMIT 1
    )[OFFSET(0)] AS hit
  FROM readings AS r
  JOIN markers AS m USING (route_id)
  CROSS JOIN UNNEST(r.segs) AS s
  GROUP BY r.route_id, r.observed_at, m.marker, m.shift_m
),
-- Then shift_m along the route (clamped to the route), with the travel time at that distance.
placed AS (
  SELECT
    x.route_id, x.observed_at, x.marker, ANY_VALUE(x.off_m) AS off_m,
    ARRAY_AGG(
      STRUCT(
        IF(x.shift_m = 0, x.i0, s.i0) AS i,
        x.target_m AS distance_m,
        s.t0 + IFNULL(SAFE_DIVIDE(x.target_m - s.d0, s.d1 - s.d0), 0) * (s.t1 - s.t0) AS travel_sec
      )
      ORDER BY IF(x.shift_m = 0, ABS(s.i0 - x.i0), 0), s.i0 LIMIT 1
    )[OFFSET(0)] AS pt
  FROM (
    SELECT sn.route_id, sn.observed_at, sn.marker, sn.shift_m, sn.hit.i0, sn.hit.off_m,
      LEAST(GREATEST(sn.hit.at_m + sn.shift_m, 0), r.end_m) AS target_m
    FROM snapped AS sn
    JOIN readings AS r USING (route_id, observed_at)
  ) AS x
  JOIN readings AS r USING (route_id, observed_at)
  CROSS JOIN UNNEST(r.segs) AS s
  WHERE x.target_m BETWEEN s.d0 AND s.d1
  GROUP BY x.route_id, x.observed_at, x.marker
),
pos AS (
  SELECT
    route_id, observed_at,
    COUNT(*) AS n_markers,
    MAX(off_m) AS max_off_m,
    MAX(IF(marker = 'sg_checkpoint_start', pt.i, NULL)) AS sgs_i,
    MAX(IF(marker = 'sg_checkpoint_start', pt.distance_m, NULL)) AS sgs_m,
    MAX(IF(marker = 'sg_checkpoint_start', pt.travel_sec, NULL)) AS sgs_s,
    MAX(IF(marker = 'sg_checkpoint_end', pt.i, NULL)) AS sge_i,
    MAX(IF(marker = 'sg_checkpoint_end', pt.distance_m, NULL)) AS sge_m,
    MAX(IF(marker = 'sg_checkpoint_end', pt.travel_sec, NULL)) AS sge_s,
    MAX(IF(marker = 'border', pt.i, NULL)) AS bor_i,
    MAX(IF(marker = 'border', pt.distance_m, NULL)) AS bor_m,
    MAX(IF(marker = 'my_checkpoint_start', pt.i, NULL)) AS mys_i,
    MAX(IF(marker = 'my_checkpoint_start', pt.distance_m, NULL)) AS mys_m,
    MAX(IF(marker = 'my_checkpoint_start', pt.travel_sec, NULL)) AS mys_s,
    MAX(IF(marker = 'my_checkpoint_end', pt.i, NULL)) AS mye_i,
    MAX(IF(marker = 'my_checkpoint_end', pt.distance_m, NULL)) AS mye_m,
    MAX(IF(marker = 'my_checkpoint_end', pt.travel_sec, NULL)) AS mye_s
  FROM placed
  GROUP BY route_id, observed_at
),
checked AS (
  SELECT
    r.* EXCEPT (segs),
    p.* EXCEPT (route_id, observed_at),
    r.direction = 'SG_TO_MY' AS north,
    CASE
      WHEN p.n_markers IS NULL OR p.n_markers < 5 THEN 'NO_MARKERS'
      WHEN p.max_off_m > (SELECT max_snap_m FROM settings) THEN 'ANCHOR_OFF_ROUTE'
      WHEN r.direction = 'SG_TO_MY' AND NOT (p.sgs_m < p.sge_m AND p.sge_m <= p.bor_m AND p.bor_m <= p.mys_m AND p.mys_m < p.mye_m)
        THEN 'ANCHOR_ORDER'
      WHEN r.direction = 'MY_TO_SG' AND NOT (p.mys_m < p.mye_m AND p.mye_m <= p.bor_m AND p.bor_m <= p.sgs_m AND p.sgs_m < p.sge_m)
        THEN 'ANCHOR_ORDER'
      ELSE 'OK'
    END AS zone_status
  FROM readings AS r
  LEFT JOIN pos AS p USING (route_id, observed_at)
),
-- Zone bounds (metres and seconds from the start), always in the order
-- sg_road, sg_checkpoint, link, my_checkpoint, my_road; empty unless zone_status is OK.
bounds AS (
  SELECT
    c.*,
    IF(c.zone_status != 'OK', [], [
      STRUCT('sg_road' AS zone,
        IF(north, 0, sge_m) AS a_m, IF(north, 0, sge_s) AS a_s, IF(north, sgs_m, end_m) AS b_m, IF(north, sgs_s, end_sec) AS b_s),
      STRUCT('sg_checkpoint', sgs_m, sgs_s, sge_m, sge_s),
      STRUCT('link', IF(north, sge_m, mye_m), IF(north, sge_s, mye_s), IF(north, mys_m, sgs_m), IF(north, mys_s, sgs_s)),
      STRUCT('my_checkpoint', mys_m, mys_s, mye_m, mye_s),
      STRUCT('my_road', IF(north, mye_m, 0), IF(north, mye_s, 0), IF(north, end_m, mys_m), IF(north, end_sec, mys_s))
    ]) AS zb
  FROM checked AS c
),
-- TomTom's JAM sections in metres and seconds, then overlapping ones merged into queues.
jams AS (
  SELECT
    b.*,
    ARRAY(
      SELECT AS STRUCT
        MIN(start_m) AS start_m, MAX(end_m) AS end_m, MIN(start_s) AS start_s, MAX(end_s) AS end_s,
        SUM(delay_sec) AS delay_sec,
        ARRAY_AGG(STRUCT(start_i, end_i, delay_sec, tomtom_speed_kmh, magnitude, event_id) ORDER BY start_m) AS sections
      FROM (
        SELECT *, SUM(new_queue) OVER (ORDER BY start_m, end_m) AS q
        FROM (
          SELECT *,
            IF(start_m <= MAX(end_m) OVER (ORDER BY start_m, end_m ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),
               0, 1) AS new_queue
          FROM (
            SELECT
              t.start_i, t.end_i, ps.distance_m AS start_m, pe.distance_m AS end_m,
              ps.travel_sec AS start_s, pe.travel_sec AS end_s,
              t.delay_sec, t.speed_kmh AS tomtom_speed_kmh, t.magnitude, t.event_id
            FROM UNNEST(b.traffic) AS t
            JOIN UNNEST(b.points) AS ps ON ps.i = t.start_i
            JOIN UNNEST(b.points) AS pe ON pe.i = t.end_i
            WHERE t.category = 'JAM' AND pe.distance_m > ps.distance_m
          )
        )
      )
      GROUP BY q
      ORDER BY MIN(start_m)
    ) AS merged
  FROM bounds AS b
),
-- Each queue's length, time, speed, the zone of its front end and the side holding it.
queued AS (
  SELECT
    j.* EXCEPT (merged),
    ARRAY(
      SELECT AS STRUCT
        u.start_m, u.end_m,
        u.end_m - u.start_m AS length_m,
        u.start_s, u.end_s,
        u.end_s - u.start_s AS sec,
        SAFE_DIVIDE((u.end_m - u.start_m) * 3.6, u.end_s - u.start_s) AS kmh,
        u.delay_sec,
        hz.zone AS head_zone,
        CASE
          WHEN hz.zone IS NULL THEN NULL
          WHEN hz.zone = 'link' THEN IF(j.north, 'MY', 'SG')
          WHEN STARTS_WITH(hz.zone, 'sg_') THEN 'SG'
          ELSE 'MY'
        END AS side,
        u.sections
      FROM UNNEST(j.merged) AS u WITH OFFSET AS k
      LEFT JOIN UNNEST(j.zb) AS hz ON u.end_m > hz.a_m AND u.end_m <= hz.b_m
      ORDER BY k
    ) AS queues
  FROM jams AS j
),
-- Per zone: length, time, speed, and the part inside queues with its speed.
zoned AS (
  SELECT
    q.*,
    ARRAY(
      SELECT AS STRUCT
        z.zone,
        z.b_m - z.a_m AS m,
        z.b_s - z.a_s AS sec,
        SAFE_DIVIDE((z.b_m - z.a_m) * 3.6, z.b_s - z.a_s) AS kmh,
        IFNULL((SELECT SUM(LEAST(z.b_m, u.end_m) - GREATEST(z.a_m, u.start_m))
                FROM UNNEST(q.queues) AS u WHERE LEAST(z.b_m, u.end_m) > GREATEST(z.a_m, u.start_m)), 0) AS jam_m,
        -- the overlap's time: from the later of the two starts to the earlier of the two ends
        (SELECT SAFE_DIVIDE(
                  SUM(LEAST(z.b_m, u.end_m) - GREATEST(z.a_m, u.start_m)) * 3.6,
                  SUM(IF(z.b_m <= u.end_m, z.b_s, u.end_s) - IF(z.a_m >= u.start_m, z.a_s, u.start_s)))
         FROM UNNEST(q.queues) AS u
         WHERE LEAST(z.b_m, u.end_m) > GREATEST(z.a_m, u.start_m)) AS jam_kmh
      FROM UNNEST(q.zb) AS z WITH OFFSET AS o
      ORDER BY o
    ) AS zs,
    IF(q.zone_status = 'OK', (SELECT IFNULL(SUM(u.delay_sec), 0) FROM UNNEST(q.queues) AS u WHERE u.side = 'SG'), NULL) AS sg_delay,
    IF(q.zone_status = 'OK', (SELECT IFNULL(SUM(u.delay_sec), 0) FROM UNNEST(q.queues) AS u WHERE u.side = 'MY'), NULL) AS my_delay
  FROM queued AS q
)
SELECT
  route_id,
  IF(STARTS_WITH(route_id, 'tuas_'), 'tuas', 'woodlands') AS crossing,
  direction,
  observed_at,
  observed_at_sgt,
  duration_in_traffic_sec,
  duration_sec AS no_traffic_sec,
  historic_traffic_sec,
  traffic_delay_sec,
  zone_status,
  max_off_m AS marker_max_off_m,
  -- markers: distance from the start, and the route point (points.i) just before each
  sgs_m AS sg_checkpoint_start_at_m, sgs_i AS sg_checkpoint_start_i,
  sge_m AS sg_checkpoint_end_at_m, sge_i AS sg_checkpoint_end_i,
  bor_m AS border_at_m, bor_i AS border_i,
  mys_m AS my_checkpoint_start_at_m, mys_i AS my_checkpoint_start_i,
  mye_m AS my_checkpoint_end_at_m, mye_i AS my_checkpoint_end_i,
  zs[SAFE_OFFSET(0)].m AS sg_road_m, zs[SAFE_OFFSET(0)].sec AS sg_road_sec, zs[SAFE_OFFSET(0)].kmh AS sg_road_kmh,
  zs[SAFE_OFFSET(0)].jam_m AS sg_road_jam_m, zs[SAFE_OFFSET(0)].jam_kmh AS sg_road_jam_kmh,
  zs[SAFE_OFFSET(1)].m AS sg_checkpoint_m, zs[SAFE_OFFSET(1)].sec AS sg_checkpoint_sec, zs[SAFE_OFFSET(1)].kmh AS sg_checkpoint_kmh,
  zs[SAFE_OFFSET(1)].jam_m AS sg_checkpoint_jam_m, zs[SAFE_OFFSET(1)].jam_kmh AS sg_checkpoint_jam_kmh,
  zs[SAFE_OFFSET(2)].m AS link_m, zs[SAFE_OFFSET(2)].sec AS link_sec, zs[SAFE_OFFSET(2)].kmh AS link_kmh,
  zs[SAFE_OFFSET(2)].jam_m AS link_jam_m, zs[SAFE_OFFSET(2)].jam_kmh AS link_jam_kmh,
  zs[SAFE_OFFSET(3)].m AS my_checkpoint_m, zs[SAFE_OFFSET(3)].sec AS my_checkpoint_sec, zs[SAFE_OFFSET(3)].kmh AS my_checkpoint_kmh,
  zs[SAFE_OFFSET(3)].jam_m AS my_checkpoint_jam_m, zs[SAFE_OFFSET(3)].jam_kmh AS my_checkpoint_jam_kmh,
  zs[SAFE_OFFSET(4)].m AS my_road_m, zs[SAFE_OFFSET(4)].sec AS my_road_sec, zs[SAFE_OFFSET(4)].kmh AS my_road_kmh,
  zs[SAFE_OFFSET(4)].jam_m AS my_road_jam_m, zs[SAFE_OFFSET(4)].jam_kmh AS my_road_jam_kmh,
  queues,
  sg_delay AS queue_delay_sg_sec,
  my_delay AS queue_delay_my_sec,
  CASE
    WHEN zone_status != 'OK' THEN NULL
    WHEN GREATEST(sg_delay, my_delay) < (SELECT bottleneck_min_delay_sec FROM settings) THEN 'NONE'
    WHEN sg_delay >= my_delay THEN 'SG'
    ELSE 'MY'
  END AS bottleneck_side,
  (SELECT AS STRUCT u.* EXCEPT (sections) FROM UNNEST(queues) AS u ORDER BY u.length_m DESC LIMIT 1) AS main_queue
FROM zoned;
