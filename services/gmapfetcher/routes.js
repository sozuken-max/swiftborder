// Routes fetched each run, and which provider calls each. No client imports, so tests run without npm install.
//
// `providers` lists who calls a route. Google stays on the two Woodlands routes only: they are the
// forecast's label (travel_times -> v_bins_10min -> forecast-api) and 2 elements x 72 runs a day already
// sit just under the Distance Matrix Advanced free tier. Tuas is TomTom only (no Google label, no forecast).
//
// `tomtom_heading` (degrees from north) is the way the car faces at the origin. Without it TomTom can snap a
// start point to the opposite carriageway of a dual carriageway and U-turn, which adds distance and time.

export const ROUTES = [
  {
    route_id: 'mandai_to_shell_jb',
    route_name: 'Mandai Rd to Shell after Woodlands checkpoint',
    crossing: 'woodlands',
    direction: 'SG_TO_MY',
    providers: ['gmaps', 'tomtom'],
    origin: { lat: 1.4122921412065066, lng: 103.77127314705015 },
    destination: { lat: 1.4706219584484974, lng: 103.76692293761168 },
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
  },
  {
    route_id: 'tuas_sg_to_my',
    route_name: 'AYE ~3 km before Tuas Checkpoint to after Sultan Abu Bakar CIQ (Tanjung Kupang)',
    crossing: 'tuas',
    direction: 'SG_TO_MY',
    providers: ['tomtom'],
    origin: { lat: 1.3285544689053483, lng: 103.65802499402459 },
    destination: { lat: 1.3791362665799682, lng: 103.59591592474086 },
    // The origin is between the AYE carriageways. Without a heading OSRM snapped it to the city-bound side,
    // left at Tuas Circus and came back (10,946 m); facing west-north-west it stays on the AYE (9,108 m).
    tomtom_heading: 313,
  },
  {
    route_id: 'tuas_my_to_sg',
    route_name: 'Second Link Expressway ~3 km before Sultan Abu Bakar CIQ to AYE after Tuas Checkpoint',
    crossing: 'tuas',
    direction: 'MY_TO_SG',
    providers: ['tomtom'],
    origin: { lat: 1.4060861385633665, lng: 103.59109160489079 },
    destination: { lat: 1.347347803913412, lng: 103.63786847295724 },
    // OSRM already starts on the southbound E3 (9,370 m with or without it); set so TomTom cannot pick the
    // northbound side.
    tomtom_heading: 216,
  },
];

export const PROVIDER_NAMES = ['gmaps', 'tomtom'];

// The routes one provider calls, in ROUTES order.
export function routesFor(provider) {
  if (!PROVIDER_NAMES.includes(provider)) throw new Error(`unknown provider ${provider}`);
  return ROUTES.filter((r) => r.providers.includes(provider));
}
