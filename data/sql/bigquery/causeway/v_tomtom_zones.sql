-- TomTom readings laid out as a line, one row per real reading: checkpoint and border markers, five zones,
-- and the longest queue. Written 2026-12-09 for services/gmapfetcher 1.6.0 (zones.js). Run in location US.
-- Needs the 1.6.0 columns on causeway.travel_times_tomtom (services/gmapfetcher/bq/travel_times_tomtom_line_columns.json).
-- Real OK readings with all markers placed (zone_status = 'OK') only; carried-forward copies have no line
-- columns and are dropped. Not used by training or forecast-api.
--
-- Zones (same names both ways): sg_road, sg_checkpoint, link (first checkpoint's end to the second one's start),
-- my_checkpoint, my_road. <zone>_jam_m / _jam_kmh are the part inside a TomTom queue and its speed. A queue
-- belongs to whoever holds its front end (traffic_sections.side); in the link, the entry country.
-- bottleneck_side: the side holding more queue delay; NONE below 60 s of delay in all (a chosen threshold,
-- not a measured one). main_queue_*: the longest queue on the reading. The full line stays in the table's
-- speed_profile, traffic_sections, progress and polyline.

CREATE OR REPLACE VIEW `swiftborder.causeway.v_tomtom_zones`
AS
WITH base AS (
  SELECT
    t.*,
    (SELECT AS STRUCT s.* FROM UNNEST(t.traffic_sections) AS s ORDER BY s.length_m DESC LIMIT 1) AS q
  FROM `swiftborder.causeway.travel_times_tomtom` AS t
  WHERE t.status = 'OK'
    AND t.zone_status = 'OK'
    AND NOT STARTS_WITH(IFNULL(t.error_message, ''), 'carried_forward')
)
SELECT
  route_id,
  IF(STARTS_WITH(route_id, 'tuas_'), 'tuas', 'woodlands') AS crossing,
  direction,
  line_config,
  observed_at,
  observed_at_sgt,
  distance_m,
  duration_in_traffic_sec,
  duration_sec AS no_traffic_sec,
  historic_traffic_sec,
  sg_checkpoint_start_at_m,
  sg_checkpoint_end_at_m,
  border_at_m,
  my_checkpoint_start_at_m,
  my_checkpoint_end_at_m,
  sg_road_m, sg_road_sec, sg_road_kmh, sg_road_jam_m, sg_road_jam_kmh,
  sg_checkpoint_m, sg_checkpoint_sec, sg_checkpoint_kmh, sg_checkpoint_jam_m, sg_checkpoint_jam_kmh,
  link_m, link_sec, link_kmh, link_jam_m, link_jam_kmh,
  my_checkpoint_m, my_checkpoint_sec, my_checkpoint_kmh, my_checkpoint_jam_m, my_checkpoint_jam_kmh,
  my_road_m, my_road_sec, my_road_kmh, my_road_jam_m, my_road_jam_kmh,
  queue_delay_sg_sec,
  queue_delay_my_sec,
  CASE
    WHEN queue_delay_sg_sec + queue_delay_my_sec < 60 THEN 'NONE'
    WHEN queue_delay_sg_sec >= queue_delay_my_sec THEN 'SG'
    ELSE 'MY'
  END AS bottleneck_side,
  q.start_m AS main_queue_start_m,
  q.end_m AS main_queue_end_m,
  q.length_m AS main_queue_m,
  q.speed_kmh AS main_queue_kmh,
  q.head_zone AS main_queue_head_zone,
  q.side AS main_queue_side,
  ARRAY_LENGTH(traffic_sections) AS queue_count
FROM base;
