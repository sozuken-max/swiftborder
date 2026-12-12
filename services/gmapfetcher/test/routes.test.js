import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTES, routesFor } from '../routes.js';
import { flagOffRoute, tomtomDestination, tomtomUrl } from '../tomtom.js';

test('Google calls only the two Woodlands routes (forecast label, free-tier budget)', () => {
  assert.deepEqual(
    routesFor('gmaps').map((r) => r.route_id),
    ['mandai_to_shell_jb', 'jb_to_woodlands']
  );
});

test('TomTom calls Woodlands and both Tuas directions', () => {
  assert.deepEqual(
    routesFor('tomtom').map((r) => r.route_id),
    ['mandai_to_shell_jb', 'jb_to_woodlands', 'tuas_sg_to_my', 'tuas_my_to_sg']
  );
  const tuas = routesFor('tomtom').filter((r) => r.crossing === 'tuas');
  assert.deepEqual(tuas.map((r) => r.direction).sort(), ['MY_TO_SG', 'SG_TO_MY']);
});

test('route ids are unique and every route has a crossing, direction and provider', () => {
  assert.equal(new Set(ROUTES.map((r) => r.route_id)).size, ROUTES.length);
  for (const r of ROUTES) {
    assert.ok(['woodlands', 'tuas'].includes(r.crossing), r.route_id);
    assert.ok(['SG_TO_MY', 'MY_TO_SG'].includes(r.direction), r.route_id);
    assert.ok(r.providers.length > 0, r.route_id);
  }
});

test('Tuas TomTom requests carry a start heading', () => {
  for (const r of routesFor('tomtom').filter((x) => x.crossing === 'tuas')) {
    const heading = new URL(tomtomUrl(r, 'k')).searchParams.get('vehicleHeading');
    assert.equal(heading, String(r.tomtom_heading), r.route_id);
  }
});

test('unknown provider throws', () => {
  assert.throws(() => routesFor('here'), /unknown provider/);
});

test('Tuas TomTom requests pass through their own Second Link bridge pin', () => {
  const pinOf = (id) => routesFor('tomtom').find((r) => r.route_id === id).tomtom_via;
  for (const id of ['tuas_sg_to_my', 'tuas_my_to_sg']) {
    const r = routesFor('tomtom').find((x) => x.route_id === id);
    const path = new URL(tomtomUrl(r, 'k')).pathname.split('/')[4];
    const loc = (p) => `${p.lat},${p.lng}`;
    assert.equal(path, [r.origin, ...r.tomtom_via, r.destination].map(loc).join(':'), id);
  }
  // one pin per carriageway: the two directions must not share a pin
  assert.notDeepEqual(pinOf('tuas_sg_to_my'), pinOf('tuas_my_to_sg'));
});

test('every TomTom route has an expected length for the off-route check', () => {
  for (const r of routesFor('tomtom')) assert.ok(r.tomtom_expected_m > 0, r.route_id);
});

test('route names stay short enough to read in a table', () => {
  for (const r of ROUTES) assert.ok(r.route_name.length <= 50, `${r.route_id}: ${r.route_name.length} chars`);
});

test('2026-12-07 TomTom readings: on-road lengths pass; the Tuas Circus loop and long Mandai paths do not', () => {
  const byId = Object.fromEntries(routesFor('tomtom').map((r) => [r.route_id, r]));
  const check = (id, m) => flagOffRoute({ status: 'OK', distance_m: m }, byId[id].tomtom_expected_m).status;
  for (const m of [7001, 7063, 7682, 7703, 7764]) assert.equal(check('mandai_to_shell_jb', m), 'OK', `${m}`);
  for (const m of [8589, 8610]) assert.equal(check('mandai_to_shell_jb', m), 'OFF_ROUTE', `${m}`);
  for (const m of [6610, 6611]) assert.equal(check('jb_to_woodlands', m), 'OK');
  for (const m of [9360, 9815]) assert.equal(check('tuas_my_to_sg', m), 'OK');
  // The Tuas Circus loop read 10,751-10,998 m to the old end; to the end past the toll plaza (+681 m) it is
  // about 11,432-11,679 m, still outside 9,789 m + 15%. A straight run (OSRM 9,789 m) passes.
  for (const m of [11432, 11679]) assert.equal(check('tuas_sg_to_my', m), 'OFF_ROUTE');
  assert.equal(check('tuas_sg_to_my', 9789), 'OK');
  assert.equal(check('mandai_to_shell_jb', 45000), 'OFF_ROUTE'); // via Tuas
  assert.equal(check('jb_to_woodlands', 8453), 'OFF_ROUTE'); // pre-1.4.1 wrong carriageway
});

test('Woodlands routes pass their pins in order (expressway, Woodlands Checkpoint car lane, their own Causeway carriageway and a JB CIQ car lane, then any JB pin); Google requests are unpinned', () => {
  const path = (id) => new URL(tomtomUrl(routesFor('tomtom').find((x) => x.route_id === id), 'k')).pathname.split('/')[4];
  assert.equal(path('mandai_to_shell_jb'), [
    '1.4122921412065066,103.77127314705015', // origin
    '1.4349125529072522,103.76844827048414', // BKE before the checkpoint
    '1.4441925235850592,103.76743767251203', // Woodlands Checkpoint, car lane
    '1.44655,103.76806', // Woodlands Checkpoint, zone 1/2 car exit up to the Causeway
    '1.451364118554016,103.76948013758636', // Causeway northbound
    '1.4654621604957054,103.76672790751999', // JB CIQ, car lanes out towards Malaysia
    '1.469025,103.768185', // JB CIQ exit ramp up to 188, past the Bukit Chagar turn
    '1.4712265381197875,103.76628277676849', // tomtom_destination: 188, past the Jalan Storey slip road
  ].join(':'));
  assert.equal(path('jb_to_woodlands'), [
    '1.4884465059461982,103.78625911225137',
    '1.4689664609453916,103.77081345248479', // JB highway before the CIQ
    '1.4654195,103.7680774', // JB CIQ car entrance towards Singapore (not the motorcycle or bus lanes)
    '1.4529502731738182,103.769182734433', // Causeway southbound
    '1.4448071214180687,103.7693931340884', // Woodlands Checkpoint, car lane (on the cars road, not the lorry road beside the bus lanes)
    '1.4351544089735682,103.7686768064861', // tomtom_destination: BKE, past where the checkpoint exits merge
  ].join(':'));
  // Distance Matrix has no waypoints: the Google route is the same object but fetchRoute ignores tomtom_via.
  assert.ok(routesFor('gmaps').some((x) => x.route_id === 'mandai_to_shell_jb'));
});

test('mandai_to_shell_jb: only TomTom moves its end; Google keeps the forecast label\'s destination', () => {
  const g = routesFor('gmaps').find((r) => r.route_id === 'mandai_to_shell_jb');
  assert.deepEqual(g.destination, { lat: 1.4706219584484974, lng: 103.76692293761168 });
  assert.deepEqual(tomtomDestination(g), { lat: 1.4712265381197875, lng: 103.76628277676849 });
});

test('jb_to_woodlands: only TomTom ends on the BKE; Google keeps the forecast label\'s destination', () => {
  const g = routesFor('gmaps').find((r) => r.route_id === 'jb_to_woodlands');
  assert.deepEqual(g.destination, { lat: 1.4401375461664851, lng: 103.76842889302142 });
  assert.deepEqual(tomtomDestination(g), { lat: 1.4351544089735682, lng: 103.7686768064861 });
});

test('without tomtom_destination TomTom ends where Google does', () => {
  for (const r of routesFor('tomtom').filter((x) => !x.tomtom_destination)) {
    assert.deepEqual(tomtomDestination(r), r.destination, r.route_id);
  }
});
