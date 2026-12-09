import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CROSSING_ANCHORS, haversineM, routePoints, splitRoute } from '../zones.js';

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

test('SG to MY: four zones in travel order, a queue on the SG half that ends at the JB CIQ is MY', () => {
  const secs = [300, 120, 600, 90]; // BKE, SG booths to border, Causeway to JB CIQ, JB road
  const route = {
    legs: [asLeg(northbound)],
    progress: progressFor(northbound, secs),
    sections: [
      // tail between the SG checkpoint and the border, head at the JB CIQ (point 3)
      { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, delayInSeconds: 480,
        effectiveSpeedInKmh: 9, simpleCategory: 'JAM', magnitudeOfDelay: 3, eventId: 'e1' },
      { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 120, simpleCategory: 'JAM' },
      { sectionType: 'TOLL_ROAD', startPointIndex: 0, endPointIndex: 4 }, // not a traffic section
    ],
  };
  const out = splitRoute(route, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.sg_road_sec, 300);
  assert.equal(out.sg_checkpoint_sec, 120);
  assert.equal(out.my_checkpoint_sec, 600);
  assert.equal(out.my_road_sec, 90);
  const total = out.sg_road_m + out.sg_checkpoint_m + out.my_checkpoint_m + out.my_road_m;
  assert.equal(total, route.progress.at(-1).distanceInMeters);
  assert.equal(out.sg_checkpoint_m, Math.round(haversineM(W.sg_checkpoint, W.border)));
  assert.ok(out.my_checkpoint_kmh > 0 && out.my_checkpoint_kmh < out.sg_road_kmh * 3);

  assert.equal(out.traffic_sections.length, 2);
  const [jam, bke] = out.traffic_sections;
  assert.equal(jam.tail_zone, 'sg_checkpoint');
  assert.equal(jam.head_zone, 'my_checkpoint');
  assert.equal(jam.event_id, 'e1');
  assert.equal(jam.start_m, out.sg_road_m);
  assert.equal(bke.head_zone, 'sg_road');
  assert.equal(out.queue_delay_my_sec, 480);
  assert.equal(out.queue_delay_sg_sec, 120);
});

test('MY to SG: the same zone names, in the other order', () => {
  const south = [...northbound].reverse();
  const secs = [60, 400, 100, 50]; // JB road, JB CIQ to border, border to Woodlands, SG road
  const out = splitRoute({ legs: [asLeg(south)], progress: progressFor(south, secs), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 3, delayInSeconds: 200 }, // head at Woodlands
  ] }, 'woodlands', 'MY_TO_SG');
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.my_road_sec, 60);
  assert.equal(out.my_checkpoint_sec, 400);
  assert.equal(out.sg_checkpoint_sec, 100);
  assert.equal(out.sg_road_sec, 50);
  assert.equal(out.traffic_sections[0].tail_zone, 'my_checkpoint');
  assert.equal(out.traffic_sections[0].head_zone, 'sg_checkpoint');
  assert.equal(out.queue_delay_sg_sec, 200);
  assert.equal(out.queue_delay_my_sec, 0);
});

test('two legs with the shared point counted twice still split', () => {
  const leg1 = northbound.slice(0, 3);
  const leg2 = northbound.slice(2);
  const flat = [...leg1, ...leg2];
  const secs = [300, 120, 0, 600, 90];
  const out = splitRoute({ legs: [asLeg(leg1), asLeg(leg2)], progress: progressFor(flat, secs) }, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.my_checkpoint_sec, 600);
});

test('a route that misses a checkpoint gets no zones but keeps its traffic sections', () => {
  const off = northbound.map((p) => ({ lat: p.lat, lng: p.lng + 0.01 })); // about 1.1 km east
  const out = splitRoute({ legs: [asLeg(off)], progress: progressFor(off, [1, 1, 1, 1]), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 2, delayInSeconds: 60 },
  ] }, 'woodlands', 'SG_TO_MY');
  assert.equal(out.zone_status, 'ANCHOR_OFF_ROUTE');
  assert.equal(out.sg_road_sec, undefined);
  assert.equal(out.queue_delay_sg_sec, undefined);
  assert.equal(out.traffic_sections[0].head_zone, null);
  assert.equal(out.traffic_sections[0].delay_sec, 60);
});

test('anchors met in the wrong order, or no progress, give a status and no zones', () => {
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

test('the BigQuery schema file defines exactly the columns splitRoute can write', async () => {
  const { readFile } = await import('node:fs/promises');
  const { ZONE_COLUMNS } = await import('../zones.js');
  const schema = JSON.parse(await readFile(new URL('../bq/travel_times_tomtom_zones.json', import.meta.url)));
  assert.deepEqual(schema.map((c) => c.name), ZONE_COLUMNS);
  const secs = [300, 120, 600, 90];
  const out = splitRoute({ legs: [asLeg(northbound)], progress: progressFor(northbound, secs), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 1, simpleCategory: 'JAM' },
  ] }, 'woodlands', 'SG_TO_MY');
  assert.deepEqual(Object.keys(out).sort(), [...ZONE_COLUMNS].sort());
  const fields = schema.find((c) => c.name === 'traffic_sections').fields.map((f) => f.name);
  assert.deepEqual(Object.keys(out.traffic_sections[0]).sort(), fields.sort());
});
