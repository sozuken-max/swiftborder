// Routes fetched each run, and which provider calls each. No client imports, so tests run without npm install.
//
// `providers` lists who calls a route. Google stays on the two Woodlands routes only: they are the
// forecast's label (travel_times -> v_bins_10min -> forecast-api) and 2 elements x 72 runs a day already
// sit just under the Distance Matrix Advanced free tier. Tuas is TomTom only (no Google label, no forecast).
//
// `tomtom_heading` (degrees from north) is the way the car faces at the origin. Without it TomTom can snap a
// start point to the opposite carriageway of a dual carriageway and U-turn, which adds distance and time.
//
// `tomtom_via` are pins TomTom must pass through, in order (extra locations in calculateRoute). Every route has
// one on its own carriageway of its bridge (the Causeway or the Second Link), so a jam cannot send it round by
// the other crossing. Some also hold an expressway so TomTom cannot leave it and come back on smaller roads.
// A pin on the other carriageway forces a U-turn: with the two Tuas pins swapped OSRM gave about 20 km instead
// of 9.1-9.4 km. The Causeway carriageways are only about 23 m apart, so its pins are on TomTom's own points.
//
// `tomtom_destination`, where set, is TomTom's end instead of `destination`; Google keeps `destination`, so the
// forecast label does not move. Used where `destination` sits on a slip road TomTom can only reach by looping round,
// or where it would decide which way TomTom leaves a checkpoint.
//
// `tomtom_expected_m` is the route's normal length. A TomTom reading more than OFF_ROUTE_TOLERANCE away from it
// is stored as OFF_ROUTE, not OK (see tomtom.js flagOffRoute), so a detour or U-turn never passes as a crossing
// time.
// Woodlands values are TomTom readings from the 1.4.1 trial; Tuas values are OSRM, confirmed by TomTom on
// 2026-12-07 for MY to SG (9,360 m).

export const ROUTES = [
  {
    route_id: 'mandai_to_shell_jb',
    route_name: 'Mandai Rd to Shell after Woodlands checkpoint',
    crossing: 'woodlands',
    direction: 'SG_TO_MY',
    providers: ['gmaps', 'tomtom'],
    origin: { lat: 1.4122921412065066, lng: 103.77127314705015 },
    destination: { lat: 1.4706219584484974, lng: 103.76692293761168 },
    // `destination` is on the slip road that joins Jalan Lingkaran Dalam (188) from Jalan Storey, not on 188.
    // TomTom reached it from behind two ways on 2026-12-09: up 188, left and back along the slip road (6,980 m),
    // or back down from the CIQ through Bukit Chagar to Jalan Storey (7,764 m; also 7,063 m once). TomTom ends
    // on 188 northbound a little further on instead, past where the slip road joins (1.9 m from 188, 14.9 m from
    // the southbound side). OSRM: merge onto 188 and arrive, no hook. Google keeps `destination`.
    tomtom_destination: { lat: 1.4712265381197875, lng: 103.76628277676849 },
    // BKE northbound, just before the Woodlands Checkpoint entrance, so TomTom cannot leave the expressway and
    // come back on smaller roads. OSRM snaps it to the BKE 5 m away and gives 7,343 m with or without it (no U-turn).
    // Then the Causeway, northbound carriageway (2.4 m from TomTom's route, 23 m from the southbound one).
    // With both pins TomTom gave 7,001 m on 2026-12-09, on the same line as without the Causeway pin.
    // Then the ramp from the JB CIQ exit up to 188, about 100 m past where the Bukit Chagar way turns off, so
    // TomTom cannot take it. Every road within 25 m runs north-west like the ramp (OpenStreetMap); OSRM snaps it
    // onto the ramp (0 m) and gives the same 7,194 m to `tomtom_destination` with or without it.
    // Inside the Woodlands Checkpoint, a car lane (zone 3/4): without it TomTom's line ran 35 m away, through
    // lanes cars cannot use (bus lanes), which is one reason TomTom read faster than Google. OSRM, which keeps to
    // car lanes, already passes it (0 m) and gives the same 7,194 m with it.
    // Then the zone 1/2 car exit, where it curves up to the Causeway (1.9.4): 1.44655, 103.76806, on OpenStreetMap's
    // "Woodlands border checkpoint (cars)". Without it TomTom left by the zone 3/4 exit along the shore, which on the
    // map reads as the motorcycle lanes beside it. With it, on 2026-12-10, TomTom passed 2.5 m from it, through
    // zone 2: 7,138 m (7,169 m without). Pins 8-9 m either side (1.44642, 103.76811; 1.44686, 103.76820) gave the
    // same line.
    // Then inside JB CIQ, on the car lanes out towards Malaysia (1.9.2): 1.46546, 103.76673. TomTom already kept to
    // them; on 2026-12-10 its line passed 3.7 m from the pin and was the same with or without it. The pin keeps it there.
    tomtom_via: [
      { lat: 1.4349125529072522, lng: 103.76844827048414 },
      { lat: 1.4441925235850592, lng: 103.76743767251203 },
      { lat: 1.44655, lng: 103.76806 },
      { lat: 1.451364118554016, lng: 103.76948013758636 },
      { lat: 1.4654621604957054, lng: 103.76672790751999 },
      { lat: 1.469025, lng: 103.768185 },
    ],
    // Before the BKE pin TomTom read 7,001-8,610 m on 2026-12-07. The route measures congestion on these roads,
    // not the fastest path, so the 15% band stays. At `tomtom_destination` TomTom read 7,169 m (17:00 SGT,
    // 2026-12-09) and 7,168 m (a check call that evening); 1.7.1 had estimated 6,830 m.
    tomtom_expected_m: 7170,
    // Where a car enters and leaves each checkpoint going this way (OpenStreetMap, 2026-12-09; see the README).
    // Only the website's route map reads them, to compare speeds inside a checkpoint with a checkpoint's crawl.
    checkpoints: [
      { name: 'Woodlands Checkpoint', start: { lat: 1.444292, lng: 103.767366 }, end: { lat: 1.446812, lng: 103.767951 } },
      { name: 'JB CIQ (BSI)', start: { lat: 1.464563, lng: 103.765009 }, end: { lat: 1.466256, lng: 103.76813 } },
    ],
  },
  {
    route_id: 'jb_to_woodlands',
    route_name: 'JB approach to Woodlands (post-checkpoint)',
    crossing: 'woodlands',
    direction: 'MY_TO_SG',
    providers: ['gmaps', 'tomtom'],
    origin: { lat: 1.4884465059461982, lng: 103.78625911225137 },
    destination: { lat: 1.4401375461664851, lng: 103.76842889302142 },
    // Without a heading TomTom starts on the northbound carriageway and U-turns ~0.9 km north
    // (8,453 m vs Google's 6,639 m). Facing south-south-west it takes Google's road (6,610 m).
    tomtom_heading: 198,
    // The JB highway before the CIQ, so TomTom cannot leave it.
    // Then JB CIQ's car entrance towards Singapore (1.9.2): 1.46542, 103.76808, on OpenStreetMap's "JB CIQ ke
    // Singapura (Kereta)", 16 m from the bus and motorcycle lanes. Without it TomTom's line went in by the
    // motorcycle entrance for about 115 m, then to the zone A car booths. With it, on 2026-12-10, TomTom passed
    // 1.4 m from it, then through the zone C car booths and out by the car exit: 7,175 m, the same as without it.
    // Pins between the zone B booths (1.46449, 103.76686; 1.46476, 103.76737) gave the same line: TomTom has no
    // zone B road and moved them 13-16 m onto zone C. 1.46510, 103.76699, in the middle of the building, sent it
    // down the bus lane (about 520 m).
    // Then the Causeway, southbound carriageway
    // (2.5 m from TomTom's route, 23 m from the northbound one). With both TomTom gave 6,610 m on 2026-12-09,
    // on the same line as without them.
    // Then inside the Woodlands Checkpoint, on the car road (1.9.2): 1.44481, 103.76939, 1.5 m from OpenStreetMap's
    // "Woodlands border checkpoint (cars)". On 2026-12-10 TomTom passed 33 m from it, down the cars road to the
    // BKE: 7,175 m. The earlier pin at the zones' split (1.44863, 103.77035) gave 7,262 m: a hook back at the pin,
    // then down the lorry road beside the bus lanes. TomTom moves a pin to its nearest road (1.7.2's 1.4462,
    // 103.7697 went to the west-side road, 42 m away; 1.4460876, 103.7698890 to the motorcycle lane, 8,069 m).
    tomtom_via: [
      { lat: 1.4689664609453916, lng: 103.77081345248479 },
      { lat: 1.4654195, lng: 103.7680774 },
      { lat: 1.4529502731738182, lng: 103.769182734433 },
      { lat: 1.4448071214180687, lng: 103.7693931340884 },
    ],
    // TomTom ends on the BKE (1.7.3), where the roads out of zones 1-2 and 3-4 have merged, so the end does not
    // decide which way TomTom leaves the checkpoint. Google keeps `destination`. TomTom gave 7,170 m to this end
    // on 2026-12-09 (OSRM 7,203 m, 3.8 m from it; 6,655 m to `destination`).
    tomtom_destination: { lat: 1.4351544089735682, lng: 103.7686768064861 },
    tomtom_expected_m: 7170,
    checkpoints: [
      { name: 'JB CIQ (BSI)', start: { lat: 1.465611, lng: 103.768435 }, end: { lat: 1.462886, lng: 103.765653 } },
      { name: 'Woodlands Checkpoint', start: { lat: 1.448718, lng: 103.7703 }, end: { lat: 1.443159, lng: 103.768393 } },
    ],
  },
  {
    route_id: 'tuas_sg_to_my',
    route_name: 'AYE (Tuas) to after Tanjung Kupang toll plaza',
    crossing: 'tuas',
    direction: 'SG_TO_MY',
    providers: ['tomtom'],
    // On the westbound AYE itself. The first origin (1.3285544689053483, 103.65802499402459) was 38 m away,
    // nearer the city-bound side: TomTom looped via Tuas Circus on every run despite the heading (10,751-10,998 m,
    // all OFF_ROUTE, as OSRM's 10,946 m loop). From this point OSRM goes straight even without a heading (9,108 m).
    origin: { lat: 1.328305, lng: 103.657788 },
    // Past the toll plaza after Sultan Abu Bakar CIQ (1.11.0): cars squeeze through its booths, which adds delay
    // the old end (1.3791362665799682, 103.59591592474086, just after the CIQ) did not count. OSRM snaps this
    // point 5 m away, on the road.
    destination: { lat: 1.3842590979963112, lng: 103.592928411364 },
    tomtom_heading: 313,
    // Second Link bridge, westbound carriageway. OSRM through it: 9,108 m to the old end, the same as without it;
    // 9,789 m to the end past the toll plaza (+681 m, 2026-12-12).
    tomtom_via: [{ lat: 1.3593997845967927, lng: 103.62151372526735 }],
    tomtom_expected_m: 9789,
    // The Tuas SG pair is rough: the checkpoint lanes are unnamed in OpenStreetMap.
    checkpoints: [
      { name: 'Tuas Checkpoint', start: { lat: 1.347398, lng: 103.636932 }, end: { lat: 1.349844, lng: 103.634276 } },
      { name: 'Sultan Abu Bakar CIQ', start: { lat: 1.376672, lng: 103.601053 }, end: { lat: 1.377927, lng: 103.598062 } },
    ],
  },
  {
    route_id: 'tuas_my_to_sg',
    route_name: 'Second Link Expwy to after Tuas Checkpoint',
    crossing: 'tuas',
    direction: 'MY_TO_SG',
    providers: ['tomtom'],
    origin: { lat: 1.4060861385633665, lng: 103.59109160489079 },
    destination: { lat: 1.347347803913412, lng: 103.63786847295724 },
    // OSRM already starts on the southbound E3 (9,370 m with or without it); set so TomTom cannot pick the
    // northbound side.
    tomtom_heading: 216,
    // Second Link bridge, eastbound carriageway. OSRM through it: 9,370 m, the same as without it.
    tomtom_via: [{ lat: 1.3596341061374964, lng: 103.62140194045267 }],
    tomtom_expected_m: 9370,
    // The Sultan Abu Bakar pair is rough: OpenStreetMap does not route cars through its booths.
    checkpoints: [
      { name: 'Sultan Abu Bakar CIQ', start: { lat: 1.378416, lng: 103.59788 }, end: { lat: 1.377484, lng: 103.600372 } },
      { name: 'Tuas Checkpoint', start: { lat: 1.349811, lng: 103.634451 }, end: { lat: 1.348193, lng: 103.637254 } },
    ],
  },
];

export const PROVIDER_NAMES = ['gmaps', 'tomtom'];

// The routes one provider calls, in ROUTES order.
export function routesFor(provider) {
  if (!PROVIDER_NAMES.includes(provider)) throw new Error(`unknown provider ${provider}`);
  return ROUTES.filter((r) => r.providers.includes(provider));
}
