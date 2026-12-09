import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CROSSING_ANCHORS, ZONE_COLUMNS, haversineM, routePoints, splitRoute } from '../zones.js';

// A Woodlands-shaped route through its three anchors: origin on the BKE, SG checkpoint, border, JB CIQ, end.
const W = CROSSING_ANCHORS.woodlands;
const northbound = [
  { lat: 1.435, lng: 103.7684 },
  W.sg_checkpoint,
  W.border,
  W.my_checkpoint,
  { lat: 1.4706, lng: 103.7669 },
];
const asLeg = (pts) => ({ points: pts.map((p) => ({ latitude: p.lat, longitude: p.lng })) });

// Progress at every vertex: distance along the polyline, and the given seconds per stretch.
function progressFor(pts, secs) {
  let m = 0;
  let t = 0;
  return pts.map((p, i) => {
    if (i) {
      m += haversineM(pts[i - 1], p);
      t += secs[i - 1];
    }
    return { pointIndex: i, distanceInMeters: Math.round(m), travelTimeInSeconds: t };
  });
}

test('routePoints follows the last progress index for the point two legs share', () => {
  const a = { points: [{ latitude: 1, longitude: 2 }, { latitude: 3, longitude: 4 }] };
  const b = { points: [{ latitude: 3, longitude: 4 }, { latitude: 5, longitude: 6 }] };
  assert.equal(routePoints([a, b], 3).length, 4); // shared point counted twice
  assert.deepEqual(routePoints([a, b], 2), [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]);
  assert.equal(routePoints([a, b], 7), null);
  assert.equal(routePoints([a], 1).length, 2);
  assert.equal(routePoints([], 0), null);
});

test('SG to MY: markers, three zones, and a queue on the SG half that ends at the JB CIQ is MY', () => {
  const secs = [300, 120, 600, 90]; // BKE, SG checkpoint to border, border to JB CIQ, JB road
  const progress = progressFor(northbound, secs);
  const at = progress.map((e) => e.distanceInMeters);
  const route = {
    legs: [asLeg(northbound)],
    progress,
    sections: [
      // tail at the SG checkpoint, head at the JB CIQ (point 3)
      { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, delayInSeconds: 480,
        effectiveSpeedInKmh: 9, simpleCategory: 'JAM', magnitudeOfDelay: 3, eventId: 'e1' },
      { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 120, simpleCategory: 'JAM' },
      { sectionType: 'TOLL_ROAD', startPointIndex: 0, endPointIndex: 4 }, // not a traffic section
    ],
  };
  const out = splitRoute(route, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.sg_checkpoint_at_m, at[1]);
  assert.equal(out.border_at_m, at[2]);
  assert.equal(out.my_checkpoint_at_m, at[3]);
  assert.equal(out.sg_road_m, at[1]);
  assert.equal(out.sg_road_sec, 300);
  assert.equal(out.link_m, at[3] - at[1]);
  assert.equal(out.link_sec, 720);
  assert.equal(out.my_road_sec, 90);
  assert.equal(out.sg_road_m + out.link_m + out.my_road_m, at[4]);

  // The speed profile is cut at the border marker as well, so the link shows its two speeds.
  assert.deepEqual(out.speed_profile.map((s) => [s.start_m, s.end_m, s.zone]), [
    [0, at[1], 'sg_road'], [at[1], at[2], 'link'], [at[2], at[3], 'link'], [at[3], at[4], 'my_road'],
  ]);
  assert.equal(out.speed_profile[2].speed_kmh, Math.round(((at[3] - at[2]) / 1000 / (600 / 3600)) * 10) / 10);

  assert.equal(out.traffic_sections.length, 2);
  const [jam, bke] = out.traffic_sections;
  assert.equal(jam.start_m, at[1]);
  assert.equal(jam.end_m, at[3]);
  assert.equal(jam.length_m, at[3] - at[1]);
  assert.equal(jam.sec, 720);
  assert.equal(jam.tomtom_speed_kmh, 9);
  assert.equal(jam.tail_zone, 'link');
  assert.equal(jam.head_zone, 'link');
  assert.equal(jam.side, 'MY'); // the JB CIQ holds it
  assert.equal(jam.event_id, 'e1');
  assert.equal(bke.head_zone, 'sg_road');
  assert.equal(bke.side, 'SG');
  assert.equal(out.queue_delay_my_sec, 480);
  assert.equal(out.queue_delay_sg_sec, 120);
  assert.equal(out.link_jam_m, out.link_m);
  assert.equal(out.sg_road_jam_m, out.sg_road_m);
  assert.equal(out.my_road_jam_m, 0);
  assert.equal(out.my_road_jam_kmh, null);
});

test('a short jam in a long zone: jam metres and speed, not the zone average', () => {
  // 3 km of open road, then 200 m crawling to the checkpoint.
  const pts = [
    { lat: 1.4190, lng: 103.7685 },
    { lat: 1.4442, lng: 103.7685 }, // about 2.8 km on
    W.sg_checkpoint,
    W.border,
    W.my_checkpoint,
    { lat: 1.4706, lng: 103.7669 },
  ];
  const d01 = haversineM(pts[0], pts[1]);
  const d12 = haversineM(pts[1], pts[2]);
  const secs = [d01 / (80 / 3.6), d12 / (5 / 3.6), 60, 120, 40]; // 80 km/h, then 5 km/h
  const out = splitRoute({ legs: [asLeg(pts)], progress: progressFor(pts, secs), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 2, delayInSeconds: 130 },
  ] }, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'OK');
  assert.ok(Math.abs(out.sg_road_jam_m - d12) <= 1);
  assert.ok(Math.abs(out.sg_road_jam_kmh - 5) < 0.3);
  assert.ok(out.sg_road_kmh > 30); // the zone average hides the crawl
  assert.equal(out.speed_profile[0].zone, 'sg_road');
  assert.ok(out.speed_profile[0].speed_kmh > 79);
  assert.ok(out.speed_profile[1].speed_kmh < 5.5);
});

test('MY to SG: the same zone names in the other order; a queue to the Woodlands booths is SG', () => {
  const south = [...northbound].reverse(); // JB road, JB CIQ, border, Woodlands, SG road
  const secs = [60, 100, 400, 50];
  const out = splitRoute({ legs: [asLeg(south)], progress: progressFor(south, secs), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, delayInSeconds: 200 }, // head at Woodlands
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 30 }, // head at JB CIQ
  ] }, 'woodlands', 'MY_TO_SG');
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.my_road_sec, 60);
  assert.equal(out.link_sec, 500);
  assert.equal(out.sg_road_sec, 50);
  assert.ok(out.my_checkpoint_at_m < out.border_at_m && out.border_at_m < out.sg_checkpoint_at_m);
  assert.deepEqual(out.speed_profile.map((s) => s.zone), ['my_road', 'link', 'link', 'sg_road']);
  assert.equal(out.traffic_sections[0].side, 'SG');
  assert.equal(out.traffic_sections[1].side, 'MY');
  assert.equal(out.queue_delay_sg_sec, 200);
  assert.equal(out.queue_delay_my_sec, 30);
});

test('two legs with the shared point counted twice still split', () => {
  const leg1 = northbound.slice(0, 3);
  const leg2 = northbound.slice(2);
  const flat = [...leg1, ...leg2];
  const secs = [300, 120, 0, 600, 90];
  const out = splitRoute({ legs: [asLeg(leg1), asLeg(leg2)], progress: progressFor(flat, secs) }, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.link_sec, 720);
});

test('a route that misses a checkpoint keeps its profile and queues, without markers or zones', () => {
  const off = northbound.map((p) => ({ lat: p.lat, lng: p.lng + 0.01 })); // about 1.1 km east
  const out = splitRoute({ legs: [asLeg(off)], progress: progressFor(off, [100, 100, 100, 100]), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 2, delayInSeconds: 60 },
  ] }, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'ANCHOR_OFF_ROUTE');
  assert.equal(out.border_at_m, undefined);
  assert.equal(out.link_m, undefined);
  assert.equal(out.queue_delay_sg_sec, undefined);
  assert.equal(out.speed_profile.length, 4);
  assert.equal(out.speed_profile[0].zone, null);
  assert.equal(out.traffic_sections[0].head_zone, null);
  assert.equal(out.traffic_sections[0].side, null);
  assert.equal(out.traffic_sections[0].delay_sec, 60);
});

test('anchors met in the wrong order, or no progress, give a status', () => {
  const south = [...northbound].reverse();
  const wrongWay = splitRoute({ legs: [asLeg(south)], progress: progressFor(south, [1, 1, 1, 1]) }, 'woodlands', 'SG_TO_MY');
  assert.equal(wrongWay.zone_status, 'ANCHOR_ORDER');
  assert.equal(splitRoute({ legs: [asLeg(northbound)] }, 'woodlands', 'SG_TO_MY').zone_status, 'NO_PROGRESS');
  const mismatch = splitRoute({ legs: [asLeg(northbound)], progress: [
    { pointIndex: 0, distanceInMeters: 0, travelTimeInSeconds: 0 },
    { pointIndex: 9, distanceInMeters: 9, travelTimeInSeconds: 9 },
  ] }, 'woodlands', 'SG_TO_MY');
  assert.equal(mismatch.zone_status, 'POINT_INDEX_MISMATCH');
  const noAnchors = splitRoute({ legs: [asLeg(northbound)], progress: progressFor(northbound, [1, 1, 1, 1]) }, 'senoko', 'SG_TO_MY');
  assert.equal(noAnchors.zone_status, 'NO_ANCHORS');
});

test('the BigQuery schema file defines exactly the columns splitRoute writes', async () => {
  const schema = JSON.parse(await readFile(new URL('../bq/travel_times_tomtom_zones.json', import.meta.url)));
  assert.deepEqual(schema.map((c) => c.name), ZONE_COLUMNS);
  const out = splitRoute({ legs: [asLeg(northbound)], progress: progressFor(northbound, [300, 120, 600, 90]), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 1, simpleCategory: 'JAM' },
  ] }, 'woodlands', 'SG_TO_MY');
  assert.deepEqual(Object.keys(out).sort(), [...ZONE_COLUMNS].sort());
  for (const name of ['speed_profile', 'traffic_sections']) {
    const fields = schema.find((c) => c.name === name).fields.map((f) => f.name);
    assert.deepEqual(Object.keys(out[name][0]).sort(), fields.sort(), name);
  }
});

test('a stretch of a few metres joins the one before it instead of reading 0 s', () => {
  const pts = [{ lat: 1.4350, lng: 103.7684 }, { lat: 1.4400, lng: 103.7684 }, { lat: 1.44002, lng: 103.7684 }, W.sg_checkpoint,
    W.border, W.my_checkpoint];
  const d = [0, 1, 2, 3, 4].map((i) => haversineM(pts[i], pts[i + 1]));
  const secs = [Math.round(d[0] / (60 / 3.6)), 0, Math.round(d[2] / (10 / 3.6)), 60, 120]; // 2 m with 0 s at point 1-2
  const out = splitRoute({ legs: [asLeg(pts)], progress: progressFor(pts, secs) }, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'OK');
  assert.ok(out.speed_profile.every((s) => s.speed_kmh != null && s.end_m - s.start_m >= 30));
  assert.equal(out.speed_profile[0].zone, 'sg_road');
  assert.equal(out.speed_profile.filter((s) => s.zone === 'sg_road').length, 2);
});
