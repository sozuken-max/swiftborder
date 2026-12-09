import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MARKER_ORDER, ZONE_COLUMNS, decodePolyline, haversineM, lineConfigId, routePoints, splitRoute } from '../zones.js';
import { LINE_SETTINGS, ROUTES } from '../routes.js';

// A Woodlands-shaped route going north: BKE, SG checkpoint start and end, border, JB CIQ start and end, JB road.
const P = {
  origin: { lat: 1.435, lng: 103.7684 },
  sg_checkpoint_start: { lat: 1.4443, lng: 103.7674 },
  sg_checkpoint_end: { lat: 1.4468, lng: 103.7680 },
  border: { lat: 1.4526, lng: 103.7692 },
  my_checkpoint_start: { lat: 1.4646, lng: 103.7650 },
  my_checkpoint_end: { lat: 1.4663, lng: 103.7681 },
  dest: { lat: 1.4706, lng: 103.7669 },
};
const north = ['origin', ...MARKER_ORDER.SG_TO_MY, 'dest'].map((k) => P[k]);
const markers = Object.fromEntries(MARKER_ORDER.SG_TO_MY.map((k) => [k, P[k]]));
const routeN = { direction: 'SG_TO_MY', markers };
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
// BKE, SG checkpoint, SG half of the Causeway, MY half, JB CIQ, JB road
const SECS = [300, 90, 40, 600, 120, 60];

test('routePoints follows the last progress index for the point two legs share', () => {
  const a = { points: [{ latitude: 1, longitude: 2 }, { latitude: 3, longitude: 4 }] };
  const b = { points: [{ latitude: 3, longitude: 4 }, { latitude: 5, longitude: 6 }] };
  assert.equal(routePoints([a, b], 3).length, 4); // shared point counted twice
  assert.deepEqual(routePoints([a, b], 2), [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, { lat: 5, lng: 6 }]);
  assert.equal(routePoints([a, b], 7), null);
  assert.equal(routePoints([a], 1).length, 2);
  assert.equal(routePoints([], 0), null);
});

test('every route in routes.js has all five markers', () => {
  for (const r of ROUTES) {
    for (const k of MARKER_ORDER[r.direction]) assert.ok(r.markers?.[k], `${r.route_id} ${k}`);
  }
});

test('SG to MY: five markers, five zones, and a queue on the Causeway that ends at the JB CIQ is MY', () => {
  const progress = progressFor(north, SECS);
  const at = progress.map((e) => e.distanceInMeters);
  const out = splitRoute({
    legs: [asLeg(north)],
    progress,
    sections: [
      // tail at the SG checkpoint end, head at the JB CIQ start (points 2 to 4)
      { sectionType: 'TRAFFIC', startPointIndex: 2, endPointIndex: 4, delayInSeconds: 480,
        effectiveSpeedInKmh: 9, simpleCategory: 'JAM', magnitudeOfDelay: 3, eventId: 'e1' },
      { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 120, simpleCategory: 'JAM' },
      { sectionType: 'TOLL_ROAD', startPointIndex: 0, endPointIndex: 6 }, // not a traffic section
    ],
  }, routeN);
  assert.equal(out.zone_status, 'OK');
  MARKER_ORDER.SG_TO_MY.forEach((k, i) => assert.equal(out[`${k}_at_m`], at[i + 1], k));
  assert.equal(out.sg_road_sec, 300);
  assert.equal(out.sg_checkpoint_sec, 90);
  assert.equal(out.sg_checkpoint_m, at[2] - at[1]);
  assert.equal(out.link_sec, 640);
  assert.equal(out.link_m, at[4] - at[2]);
  assert.equal(out.my_checkpoint_sec, 120);
  assert.equal(out.my_road_sec, 60);
  const sum = ['sg_road', 'sg_checkpoint', 'link', 'my_checkpoint', 'my_road'].reduce((t, z) => t + out[`${z}_m`], 0);
  assert.equal(sum, at[6]);

  // The profile is cut at every marker, the border included.
  assert.deepEqual(out.speed_profile.map((s) => s.zone),
    ['sg_road', 'sg_checkpoint', 'link', 'link', 'my_checkpoint', 'my_road']);

  const [jam, bke] = out.traffic_sections;
  assert.equal(jam.length_m, at[4] - at[2]);
  assert.equal(jam.sec, 640);
  assert.equal(jam.tail_zone, 'link');
  assert.equal(jam.head_zone, 'link');
  assert.equal(jam.side, 'MY'); // waiting for the JB CIQ
  assert.equal(jam.event_id, 'e1');
  assert.equal(bke.head_zone, 'sg_road');
  assert.equal(bke.side, 'SG');
  assert.equal(out.queue_delay_my_sec, 480);
  assert.equal(out.queue_delay_sg_sec, 120);
  assert.equal(out.link_jam_m, out.link_m);
  assert.equal(out.my_road_jam_m, 0);
  assert.equal(out.my_road_jam_kmh, null);
});

test('a queue whose front is inside a checkpoint belongs to that checkpoint', () => {
  const progress = progressFor(north, SECS);
  const at = progress.map((e) => e.distanceInMeters);
  // a fixed-distance marker half way into the JB CIQ splits it; the queue ends there
  const mid = (at[4] + at[5]) / 2;
  const pts = [...north.slice(0, 5), { lat: (P.my_checkpoint_start.lat + P.my_checkpoint_end.lat) / 2,
    lng: (P.my_checkpoint_start.lng + P.my_checkpoint_end.lng) / 2 }, ...north.slice(5)];
  const out = splitRoute({ legs: [asLeg(pts)], progress: progressFor(pts, [300, 90, 40, 600, 60, 60, 60]), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 3, endPointIndex: 5, delayInSeconds: 100 },
  ] }, routeN);
  assert.equal(out.traffic_sections[0].head_zone, 'my_checkpoint');
  assert.equal(out.traffic_sections[0].side, 'MY');
  assert.ok(Math.abs(out.traffic_sections[0].end_m - mid) < 30);
});

test('a short crawl in a long zone: jam metres and speed, not the zone average', () => {
  const pts = [{ lat: 1.4190, lng: 103.7685 }, { lat: 1.4425, lng: 103.7675 }, ...north.slice(1)];
  const d01 = haversineM(pts[0], pts[1]);
  const d12 = haversineM(pts[1], pts[2]);
  const secs = [d01 / (80 / 3.6), d12 / (5 / 3.6), 90, 40, 600, 120, 60]; // 80 km/h, then 5 km/h to the checkpoint
  const out = splitRoute({ legs: [asLeg(pts)], progress: progressFor(pts, secs), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 1, endPointIndex: 2, delayInSeconds: 130 },
  ] }, routeN);
  assert.equal(out.zone_status, 'OK');
  assert.ok(Math.abs(out.sg_road_jam_m - d12) <= 1);
  assert.ok(Math.abs(out.sg_road_jam_kmh - 5) < 0.3);
  assert.ok(out.sg_road_kmh > 30); // the zone average hides the crawl
  assert.ok(out.speed_profile[0].speed_kmh > 79);
  assert.ok(out.speed_profile[1].speed_kmh < 5.5);
});

test('MY to SG: the same zone names in the other order; a queue to the Woodlands booths is SG', () => {
  const south = [P.dest, P.my_checkpoint_end, P.my_checkpoint_start, P.border, P.sg_checkpoint_end,
    P.sg_checkpoint_start, P.origin];
  // going south the JB CIQ is entered at its north end and Woodlands at its north end
  const routeS = { direction: 'MY_TO_SG', markers: {
    my_checkpoint_start: P.my_checkpoint_end, my_checkpoint_end: P.my_checkpoint_start, border: P.border,
    sg_checkpoint_start: P.sg_checkpoint_end, sg_checkpoint_end: P.sg_checkpoint_start } };
  const out = splitRoute({ legs: [asLeg(south)], progress: progressFor(south, [60, 100, 40, 400, 80, 50]), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 2, endPointIndex: 4, delayInSeconds: 200 }, // head at Woodlands start
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 30 }, // head at JB CIQ start
  ] }, routeS);
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.my_road_sec, 60);
  assert.equal(out.my_checkpoint_sec, 100);
  assert.equal(out.link_sec, 440);
  assert.equal(out.sg_checkpoint_sec, 80);
  assert.equal(out.sg_road_sec, 50);
  assert.ok(out.my_checkpoint_end_at_m < out.border_at_m && out.border_at_m < out.sg_checkpoint_start_at_m);
  assert.deepEqual(out.speed_profile.map((s) => s.zone),
    ['my_road', 'my_checkpoint', 'link', 'link', 'sg_checkpoint', 'sg_road']);
  assert.equal(out.traffic_sections[0].side, 'SG');
  assert.equal(out.traffic_sections[1].side, 'MY');
  assert.equal(out.queue_delay_sg_sec, 200);
  assert.equal(out.queue_delay_my_sec, 30);
});

test('markers can be shifted along the route or set as a fixed distance', () => {
  const at = progressFor(north, SECS).map((e) => e.distanceInMeters);
  const moved = { ...routeN, markers: { ...markers,
    sg_checkpoint_start: { ...P.sg_checkpoint_start, shift_m: -100 },
    border: { at_m: Math.round((at[2] + at[4]) / 2) } } };
  const out = splitRoute({ legs: [asLeg(north)], progress: progressFor(north, SECS) }, moved);
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.sg_checkpoint_start_at_m, at[1] - 100);
  assert.equal(out.sg_checkpoint_m, at[2] - at[1] + 100);
  assert.equal(out.border_at_m, Math.round((at[2] + at[4]) / 2));
  const tooFar = { ...routeN, markers: { ...markers, border: { at_m: 99999 } } };
  assert.equal(splitRoute({ legs: [asLeg(north)], progress: progressFor(north, SECS) }, tooFar).zone_status, 'ANCHOR_ORDER');
});

test('two legs with the shared point counted twice still split', () => {
  const leg1 = north.slice(0, 4);
  const leg2 = north.slice(3);
  const flat = [...leg1, ...leg2];
  const secs = [300, 90, 40, 0, 600, 120, 60];
  const out = splitRoute({ legs: [asLeg(leg1), asLeg(leg2)], progress: progressFor(flat, secs) }, routeN);
  assert.equal(out.zone_status, 'OK');
  assert.equal(out.link_sec, 640);
});

test('a route that misses a checkpoint keeps its profile and queues, without markers or zones', () => {
  const off = north.map((p) => ({ lat: p.lat, lng: p.lng + 0.01 })); // about 1.1 km east
  const out = splitRoute({ legs: [asLeg(off)], progress: progressFor(off, SECS), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 2, delayInSeconds: 60 },
  ] }, routeN);
  assert.equal(out.zone_status, 'ANCHOR_OFF_ROUTE');
  assert.equal(out.border_at_m, undefined);
  assert.equal(out.link_m, undefined);
  assert.equal(out.queue_delay_sg_sec, undefined);
  assert.ok(out.speed_profile.length > 0);
  assert.equal(out.speed_profile[0].zone, null);
  assert.equal(out.traffic_sections[0].side, null);
  assert.equal(out.traffic_sections[0].delay_sec, 60);
});

test('anchors met in the wrong order, no progress or no markers give a status', () => {
  const south = [...north].reverse();
  const wrongWay = splitRoute({ legs: [asLeg(south)], progress: progressFor(south, SECS) }, routeN);
  assert.equal(wrongWay.zone_status, 'ANCHOR_ORDER');
  assert.equal(splitRoute({ legs: [asLeg(north)] }, routeN).zone_status, 'NO_PROGRESS');
  const mismatch = splitRoute({ legs: [asLeg(north)], progress: [
    { pointIndex: 0, distanceInMeters: 0, travelTimeInSeconds: 0 },
    { pointIndex: 9, distanceInMeters: 9, travelTimeInSeconds: 9 },
  ] }, routeN);
  assert.equal(mismatch.zone_status, 'POINT_INDEX_MISMATCH');
  const noMarkers = splitRoute({ legs: [asLeg(north)], progress: progressFor(north, SECS) }, { direction: 'SG_TO_MY' });
  assert.equal(noMarkers.zone_status, 'NO_MARKERS');
});

test('a stretch of a few metres joins the one before it instead of reading 0 s', () => {
  const pts = [P.origin, { lat: 1.4400, lng: 103.7684 }, { lat: 1.44002, lng: 103.7684 }, ...north.slice(1)];
  const d0 = haversineM(pts[0], pts[1]);
  const d2 = haversineM(pts[2], pts[3]);
  const secs = [Math.round(d0 / (60 / 3.6)), 0, Math.round(d2 / (10 / 3.6)), 90, 40, 600, 120, 60];
  const out = splitRoute({ legs: [asLeg(pts)], progress: progressFor(pts, secs) }, routeN);
  assert.equal(out.zone_status, 'OK');
  assert.ok(out.speed_profile.every((s) => s.speed_kmh != null && s.end_m - s.start_m >= LINE_SETTINGS.min_stretch_m));
  assert.equal(out.speed_profile.filter((s) => s.zone === 'sg_road').length, 2);
});

test('the raw reply is kept: progress as sent, the polyline, section point indexes', () => {
  const progress = progressFor(north, SECS);
  const out = splitRoute({ legs: [asLeg(north)], progress, sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 2, endPointIndex: 4, delayInSeconds: 5 },
  ] }, routeN);
  assert.deepEqual(out.progress[3], { point_index: 3, distance_m: progress[3].distanceInMeters, travel_sec: 430 });
  assert.equal(out.polyline_points, north.length);
  const back = decodePolyline(out.polyline);
  back.forEach((p, i) => {
    assert.ok(Math.abs(p.lat - north[i].lat) < 1e-6 && Math.abs(p.lng - north[i].lng) < 1e-6);
  });
  assert.equal(out.traffic_sections[0].start_point_index, 2);
  assert.equal(out.traffic_sections[0].end_point_index, 4);
  // still kept when the split cannot be made
  const none = splitRoute({ legs: [asLeg(north)] }, routeN);
  assert.equal(none.zone_status, 'NO_PROGRESS');
  assert.equal(none.polyline_points, north.length);
});

test('line_config changes when a marker or a setting changes, and only then', () => {
  const id = lineConfigId(routeN);
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal(lineConfigId({ ...routeN, markers: { ...markers } }), id);
  assert.notEqual(lineConfigId({ ...routeN, markers: { ...markers, border: { at_m: 2000 } } }), id);
  assert.notEqual(lineConfigId(routeN, { ...LINE_SETTINGS, min_stretch_m: 50 }), id);
  assert.equal(splitRoute({ legs: [asLeg(north)], progress: progressFor(north, SECS) }, routeN).line_config, id);
});

test('the BigQuery schema file holds every column splitRoute writes, records field for field', async () => {
  const schema = JSON.parse(await readFile(new URL('../bq/travel_times_tomtom_line_columns.json', import.meta.url)));
  const names = schema.map((c) => c.name);
  for (const c of ZONE_COLUMNS) assert.ok(names.includes(c), c);
  const out = splitRoute({ legs: [asLeg(north)], progress: progressFor(north, SECS), sections: [
    { sectionType: 'TRAFFIC', startPointIndex: 0, endPointIndex: 1, delayInSeconds: 1, simpleCategory: 'JAM' },
  ] }, routeN);
  assert.deepEqual(Object.keys(out).sort(), [...ZONE_COLUMNS].sort());
  for (const name of ['speed_profile', 'traffic_sections', 'progress']) {
    const fields = schema.find((c) => c.name === name).fields.map((f) => f.name);
    assert.deepEqual(Object.keys(out[name][0]).sort(), fields.sort(), name);
  }
});
