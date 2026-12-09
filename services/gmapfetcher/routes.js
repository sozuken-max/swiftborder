// Routes fetched each run, and which provider calls each. No client imports, so tests run without npm install.
//
// `providers` lists who calls a route. Google stays on the two Woodlands routes only: they are the
// forecast's label (travel_times -> v_bins_10min -> forecast-api) and 2 elements x 72 runs a day already
// sit just under the Distance Matrix Advanced free tier. Tuas is TomTom only (no Google label, no forecast).
//
// `tomtom_heading` (degrees from north) is the way the car faces at the origin. Without it TomTom can snap a
// start point to the opposite carriageway of a dual carriageway and U-turn, which adds distance and time.
//
// `tomtom_via` are pins TomTom must pass through, in order (extra locations in calculateRoute). Each Tuas route
// has one on its own carriageway of the Second Link bridge, so a jam cannot send it round by Woodlands;
// mandai_to_shell_jb has one on the BKE before the checkpoint, so it stays on the expressway. A pin on
// the other carriageway forces a U-turn: with the two pins swapped OSRM gave about 20 km instead of 9.1-9.4 km.
//
// `tomtom_expected_m` is the route's normal length. A TomTom reading more than OFF_ROUTE_TOLERANCE away from it
// is stored as OFF_ROUTE, not OK (see tomtom.js flagOffRoute), so a detour or U-turn never passes as a crossing
// time.
// Woodlands values are TomTom readings from the 1.4.1 trial; Tuas values are OSRM, confirmed by TomTom on
// 2026-12-07 for MY to SG (9,360 m).

// ---- Route line: checkpoint and border markers (zones.js) ----------------------------------------------------
//
// Each route is laid out as a line in metres from its start and cut at five markers, in travel order:
//   SG_TO_MY: sg_checkpoint_start, sg_checkpoint_end, border, my_checkpoint_start, my_checkpoint_end
//   MY_TO_SG: my_checkpoint_start, my_checkpoint_end, border, sg_checkpoint_start, sg_checkpoint_end
// "start" is where a car enters the checkpoint going this way, "end" where it leaves it, so arrival and departure
// have their own points. Zones between them: sg_road, sg_checkpoint, link (checkpoint to checkpoint, with the
// border inside it), my_checkpoint, my_road.
//
// Every marker is adjustable. Give either
//   { lat, lng }            the marker is the route's nearest point to it (within LINE_SETTINGS.anchor_max_m), or
//   { lat, lng, shift_m }   the same, then moved shift_m metres along the route (negative = back towards the start), or
//   { at_m }                a fixed distance from the route start (TomTom metres; use with care, lengths vary).
// The positions used are stored on every row (`*_at_m`), so a change shows in the data from that run on.
//
// Starting points (2026-12-09): checkpoint start and end from OpenStreetMap road names along the OSRM route
// (where the expressway gives way to the checkpoint's own lanes, and back); border where Nominatim's country flips
// on that route, to about 20 m. Tuas departures and the Sultan Abu Bakar departure have unnamed or unrouted
// checkpoint lanes in OSM, so those points are rougher (marked below).

export const LINE_SETTINGS = {
  anchor_max_m: 250, // a marker coordinate further than this from the route: zone_status ANCHOR_OFF_ROUTE
  min_stretch_m: 30, // speed-profile stretches shorter than this join the one before (TomTom gives whole seconds)
};

const WOODLANDS_BORDER = { lat: 1.452635, lng: 103.769176 }; // on the Causeway
const TUAS_BORDER = { lat: 1.350728, lng: 103.633199 }; // on the Second Link, near the Tuas end

export const ROUTES = [
  {
    route_id: 'mandai_to_shell_jb',
    route_name: 'Mandai Rd to Shell after Woodlands checkpoint',
    crossing: 'woodlands',
    direction: 'SG_TO_MY',
    providers: ['gmaps', 'tomtom'],
    origin: { lat: 1.4122921412065066, lng: 103.77127314705015 },
    destination: { lat: 1.4706219584484974, lng: 103.76692293761168 },
    // BKE northbound, just before the Woodlands Checkpoint entrance, so TomTom cannot leave the expressway and
    // come back on smaller roads. OSRM snaps it to the BKE 5 m away and gives 7,343 m with or without it (no U-turn).
    // It holds the SG side only up to this point; the checkpoint and the JB side are not pinned.
    tomtom_via: [{ lat: 1.4349125529072522, lng: 103.76844827048414 }],
    // Before the pin TomTom read 7,001-8,610 m on 2026-12-07. The route measures congestion on these roads, not
    // the fastest path, so the 15% band stays: readings past 8,027 m (such as 8,589 and 8,610) are OFF_ROUTE.
    tomtom_expected_m: 6980,
    markers: {
      sg_checkpoint_start: { lat: 1.444292, lng: 103.767366 }, // Woodlands Crossing splits into the departure lanes
      sg_checkpoint_end: { lat: 1.446812, lng: 103.767951 }, // joins the Causeway
      border: WOODLANDS_BORDER,
      my_checkpoint_start: { lat: 1.464563, lng: 103.765009 }, // "JB CIQ ke Malaysia (Kereta)"
      my_checkpoint_end: { lat: 1.466256, lng: 103.76813 }, // after "JB CIQ Keluar ke Malaysia"
    },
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
    tomtom_expected_m: 6610,
    markers: {
      my_checkpoint_start: { lat: 1.465611, lng: 103.768435 }, // "JB CIQ ke Singapura (Kereta)"
      my_checkpoint_end: { lat: 1.462886, lng: 103.765653 }, // after "JB CIQ Keluar ke Singapura"
      border: WOODLANDS_BORDER,
      sg_checkpoint_start: { lat: 1.448718, lng: 103.7703 }, // off the Causeway into the arrival zones
      sg_checkpoint_end: { lat: 1.443159, lng: 103.768393 }, // back on Woodlands Crossing
    },
  },
  {
    route_id: 'tuas_sg_to_my',
    route_name: 'AYE (Tuas) to after Tanjung Kupang CIQ',
    crossing: 'tuas',
    direction: 'SG_TO_MY',
    providers: ['tomtom'],
    // On the westbound AYE itself. The first origin (1.3285544689053483, 103.65802499402459) was 38 m away,
    // nearer the city-bound side: TomTom looped via Tuas Circus on every run despite the heading (10,751-10,998 m,
    // all OFF_ROUTE, as OSRM's 10,946 m loop). From this point OSRM goes straight even without a heading (9,108 m).
    origin: { lat: 1.328305, lng: 103.657788 },
    destination: { lat: 1.3791362665799682, lng: 103.59591592474086 },
    tomtom_heading: 313,
    // Second Link bridge, westbound carriageway. OSRM through it: 9,108 m, the same as without it.
    tomtom_via: [{ lat: 1.3593997845967927, lng: 103.62151372526735 }],
    tomtom_expected_m: 9108,
    markers: {
      sg_checkpoint_start: { lat: 1.347398, lng: 103.636932 }, // off the AYE (rough: unnamed lanes in OSM)
      sg_checkpoint_end: { lat: 1.349844, lng: 103.634276 }, // before the Second Link (rough)
      border: TUAS_BORDER,
      my_checkpoint_start: { lat: 1.376672, lng: 103.601053 }, // "CIQ Sultan Abu Bakar ... ke Malaysia (Kereta)"
      my_checkpoint_end: { lat: 1.377927, lng: 103.598062 }, // back on the E3
    },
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
    markers: {
      my_checkpoint_start: { lat: 1.378416, lng: 103.59788 }, // rough: about 150 m either side of the complex,
      my_checkpoint_end: { lat: 1.377484, lng: 103.600372 }, // as OSM does not route cars through its booths
      border: TUAS_BORDER,
      sg_checkpoint_start: { lat: 1.349811, lng: 103.634451 }, // "Tuas Checkpoint - Block A1"
      sg_checkpoint_end: { lat: 1.348193, lng: 103.637254 }, // AYE slip road
    },
  },
];

export const PROVIDER_NAMES = ['gmaps', 'tomtom'];

// The routes one provider calls, in ROUTES order.
export function routesFor(provider) {
  if (!PROVIDER_NAMES.includes(provider)) throw new Error(`unknown provider ${provider}`);
  return ROUTES.filter((r) => r.providers.includes(provider));
}
