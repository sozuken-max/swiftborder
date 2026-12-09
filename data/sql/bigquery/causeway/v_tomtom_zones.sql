-- TomTom readings split at the immigration checkpoints and the border, one row per real reading.
-- Written 2026-12-09 for services/gmapfetcher 1.6.0 (zones.js). Run in location US.
-- Needs the 1.6.0 columns on causeway.travel_times_tomtom (services/gmapfetcher/bq/travel_times_tomtom_zones.json).
-- Rows from before 1.6.0, and rows whose split failed (zone_status other than OK), are left out.
-- Real readings only: carried-forward copies are dropped. Not used by training or forecast-api.
--
-- Zones (same names both ways): sg_road, sg_checkpoint (SG checkpoint to the border), my_checkpoint
-- (border to the MY checkpoint), my_road. SG side = sg_road + sg_checkpoint.
-- Slow zone is not the same as cause: a queue backs up from the booths that hold it, so a slow
-- sg_checkpoint going SG_TO_MY with its queue head at my_checkpoint is the MY side's queue.
-- bottleneck_side: the side holding more TomTom queue delay (queue head), NONE below 60 s of delay in all
-- (a chosen threshold, not a measured one). worst_head_zone: head zone of the section with the most delay.

CREATE OR REPLACE VIEW `swiftborder.causeway.v_tomtom_zones`
AS
SELECT
  route_id,
  IF(STARTS_WITH(route_id, 'tuas_'), 'tuas', 'woodlands') AS crossing,
  direction,
  observed_at,
  observed_at_sgt,
  duration_in_traffic_sec,
  sg_road_m, sg_road_sec, sg_road_kmh,
  sg_checkpoint_m, sg_checkpoint_sec, sg_checkpoint_kmh,
  my_checkpoint_m, my_checkpoint_sec, my_checkpoint_kmh,
  my_road_m, my_road_sec, my_road_kmh,
  sg_road_sec + sg_checkpoint_sec AS sg_side_sec,
  my_road_sec + my_checkpoint_sec AS my_side_sec,
  queue_delay_sg_sec,
  queue_delay_my_sec,
  CASE
    WHEN queue_delay_sg_sec + queue_delay_my_sec < 60 THEN 'NONE'
    WHEN queue_delay_sg_sec >= queue_delay_my_sec THEN 'SG'
    ELSE 'MY'
  END AS bottleneck_side,
  (SELECT s.head_zone FROM UNNEST(traffic_sections) AS s ORDER BY s.delay_sec DESC LIMIT 1) AS worst_head_zone,
  ARRAY_LENGTH(traffic_sections) AS traffic_section_count
FROM `swiftborder.causeway.travel_times_tomtom`
WHERE status = 'OK'
  AND zone_status = 'OK'
  AND NOT STARTS_WITH(IFNULL(error_message, ''), 'carried_forward');
