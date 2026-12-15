// LinkPulse (mobile preview) configuration.
//
// Every endpoint here is public and read-only, and is the same one the classic
// SwiftBorder dashboard (../app.js, ../routemap.js) already reads. This front end
// writes nothing to any backend: trips and settings stay in this browser.

export const API = {
    // Woodlands travel times, both directions, 24 h. LinkPulse reads only the real readings (data.gmapsSeries).
    traffic: 'https://storage.googleapis.com/swiftborder-public/traffic-24h.json',
    // Route readings (time, road speeds, queues) for Woodlands and Tuas over the last 3 h.
    routes: 'https://storage.googleapis.com/swiftborder-public/route-map-tomtom.json',
    // Road speeds on the main approaches to Woodlands from Singapore (BKE from the KJE, the KJE, SLE and Mandai Rd
    // within 4 km of the BKE, Woodlands Rd, Woodlands Centre Rd, Turf Club Ave), toward the checkpoint only, from the fetcher's
    // traffic-flow tiles (gmapfetcher flowtiles.js).
    approaches: 'https://storage.googleapis.com/swiftborder-public/approaches-tomtom.json',
    // The approach roads' shapes the speeds go on (OpenStreetMap lines, built by scripts/build_approach_roads.mjs).
    // Served with this page; loaded once.
    approachShapes: 'data/approach-roads.json',
    // To Singapore: the Woodlands route's own roads, JB to the BKE (scripts/build_route_roads.mjs), the same way.
    approachShapesMy: 'data/approach-roads-my.json',
    // forecast-api: ?curve=forecast (model, Woodlands).
    forecast: 'https://forecast-api-1095552466513.asia-southeast1.run.app/',
    // Today from 3am, yesterday, the same day last week, the same weekday over the last weeks, and the past 7 days by
    // hour, for both crossings (gmapfetcher dayhistory.js, every fetcher run).
    dayHistory: 'https://storage.googleapis.com/swiftborder-public/day-history.json',
    // LTA traffic cameras via data.gov.sg.
    cameras: 'https://api.data.gov.sg/v1/transport/traffic-images',
    // The last hour of those cameras' frames (gmapfetcher camerarun.js, every fetcher run): each frame's LTA image link
    // and, when the fetcher keeps copies, its copy in this bucket.
    cameraHistory: 'https://storage.googleapis.com/swiftborder-public/camera-history.json',
};

// Map tiles: OpenFreeMap, as the classic route maps use. MapLibre is loaded on first
// visit to the Map tab only.
export const MAP = {
    style: 'https://tiles.openfreemap.org/styles/positron',
    js: 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js',
    css: 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css',
    cssIntegrity: 'sha384-MinO0mNliZ3vwppuPOUnGa+iq619pfMhLVUXfC4LHwSCvF9H+6P/KO4Q7qBOYV5V',
    // Panning and zooming stay within Singapore plus about 25 km round it (0.225 degrees), which takes in both
    // crossings' Johor ends and the drive to them.
    bounds: [[103.6 - 0.225, 1.16 - 0.225], [104.09 + 0.225, 1.48 + 0.225]],
    minZoom: 9,
    // Below this zoom the crossing banners sit above their crossing instead of beside it.
    detailZoom: 11.6,
    // Your location: the zoom it flies to, the speed from which the heading cone shows, the accuracy above
    // which the dot is greyed.
    locate: { zoom: 14.5, headingKmh: 5, roughM: 150 },
    // The scale bar (scale.js): the longest 1, 2 or 5 km/m that fits in maxPx at the map's centre, 48 to maxPx wide.
    scale: { maxPx: 120 },
};

// Which country a checkpoint is in, for the queue breakdown ("SG", "MY").
export const CHECKPOINT_COUNTRY = {
    'Woodlands Checkpoint': 'SG', 'Tuas Checkpoint': 'SG',
    'JB CIQ (BSI)': 'MY', 'Sultan Abu Bakar CIQ': 'MY',
};

export const SGT = 'Asia/Singapore';

// Directions as the feeds name them.
export const DIRS = {
    // toShort: the destination in two letters, beside every time ("44m to JB"); theme: the destination's colour (css
    // html[data-dir]), so the page says which way it is without reading the header; photo: its PHOTO entry.
    SG_TO_MY: { key: 'SG_TO_MY', short: 'SG → MY', label: 'To Johor', toShort: 'JB', to: 'MY', flag: 'my', theme: '#0f766e', gmaps: 'mandai_to_shell_jb', photo: 'my' },
    MY_TO_SG: { key: 'MY_TO_SG', short: 'MY → SG', label: 'To Singapore', toShort: 'SG', to: 'SG', flag: 'sg', theme: '#4f46e5', gmaps: 'jb_to_woodlands', photo: 'sg' },
};

// The overview's hero photo for each destination (css .scene; the files are img/hero-my.webp and img/hero-sg.webp; a new photo takes a new file name, so no phone pairs a cached old photo with the new framing).
// Paste the hero photo cropper's values here; nothing else needs to change.
//   size    background width, % of the photo box's width
//   x, y    offset of the photo's top-left corner, % of the box's width (cqw, 0 or negative), so every phone
//           width shows the same picture
//   height  photo box height in px (it runs on behind the first card)
//   shade   darkness at the top of the shade over the photo, 0-1; it eases to about a quarter at the foot
//   fade    where the photo starts fading into the page, % of its height
//   wide    x, y in px for the 640 px desktop column, where the photo is drawn larger
export const PHOTO = {
    my: { size: 100, x: 0, y: -38.56, height: 480, shade: 0.26, fade: 56, wide: { x: 0, y: -247 } },
    sg: { size: 100, x: 0, y: -65.31, height: 442, shade: 0.42, fade: 53, wide: { x: 0, y: -418 } },
};

// Crossings. `routes` maps a direction to its route id in the route feed. Woodlands minutes
// come from the 24 h travel-time series (which the forecast model also uses); Tuas minutes
// come from the route feed (no 24 h series and no forecast yet).
export const CROSSINGS = {
    woodlands: {
        key: 'woodlands',
        name: 'Woodlands Causeway',
        short: 'Woodlands',
        // Series colour wherever both crossings share a chart: blue and plum, clear of the speed and congestion colours
        // and checked for colour blindness (with direct labels as the second cue).
        color: '#257de0',
        // The places at each end, beside the countries' names on the map panel.
        shores: { SG: 'Woodlands', MY: 'Johor Bahru' },
        // forecast-api models this crossing (?curve=forecast): Forecast waits for it and says when it is loading.
        // A crossing without it shows what it has, with no forecast line and no notice.
        forecast: true,
        routes: { SG_TO_MY: 'mandai_to_shell_jb', MY_TO_SG: 'jb_to_woodlands' },
        hero: '2701',
        cameras: {
            '2701': 'Causeway',
            '2702': 'Woodlands Checkpoint',
            '2703': 'BKE approach',
            '2704': 'BKE approach',
            '2705': 'BKE approach',
            '2706': 'Mandai Rd approach',
        },
    },
    tuas: {
        key: 'tuas',
        name: 'Tuas Second Link',
        short: 'Tuas',
        color: '#9b2fae',
        shores: { SG: 'Tuas', MY: 'Tanjung Kupang' },
        routes: { SG_TO_MY: 'tuas_sg_to_my', MY_TO_SG: 'tuas_my_to_sg' },
        hero: '4703',
        cameras: {
            '4703': 'Second Link',
            '4712': 'AYE approach',
            '4713': 'Tuas Checkpoint',
            '4714': 'AYE approach',
            '4716': 'AYE approach',
        },
    },
};

// Which way each LTA camera looks (degrees clockwise from north), for the point on its map pin. The feed gives
// only a position, so these were read off the cameras' own frames (the road, the signs and LTA's "JOHOR" / "CHECKPOINT"
// captions) against the map, December 2026; the Tuas three were then corrected by hand on the map. Rough to about 20
// degrees. A camera not listed shows a plain disc.
export const CAMERA_HEADING = {
    '2701': 320,   // up the Causeway towards Johor
    '2702': 180,   // from the checkpoint down the BKE
    '2704': 355,   // up the BKE towards the checkpoint
    '4703': 320,   // across the checkpoint towards the Second Link
    '4712': 315,   // up the AYE towards the checkpoint
    '4713': 130,   // down the AYE, away from the checkpoint
};

// What a line on a time chart is, the same on every chart and in every legend and readout (charts.js lineKey):
//   today     solid, in the crossing's colour (CROSSINGS[...].color): what was measured
//   forecast  dashed, in the crossing's colour: the one dashed line on any chart
//   past      solid grey, a little thinner: a past day to compare with (yesterday, the same day last week or the
//             typical day), context behind the crossing's own lines. #7d8a9e is 3.5:1 on white, so it stays legible.
// The busy and heavy lines and the Now line are hairlines (1 px, lighter), so they never read as a past day.
export const LINE = {
    today: { kind: 'solid', width: 2.6, label: 'Today' },
    forecast: { kind: 'dash', width: 2.4, label: 'Forecast' },
    past: { kind: 'solid', width: 2.2, color: '#7d8a9e' },
};

// Smoothing of the past-day lines on Forecast and history (smooth.js), for display only: the feeds and stored data
// are untouched, and today and the forecast are drawn as they are. sigmaMin is the width of the smoothing in
// minutes per past day (0 draws the readings as they are). Checked on live Woodlands days: 20 to 30 irons out the
// fetch-to-fetch jitter and keeps the shape of a rush hour; from about 45 real peaks start to flatten. The typical day is already an average of several
// days, so it needs less. A gap wider than maxGapMin is never bridged.
// To compare settings on a live page without a deploy, add ?smooth=<minutes> before the # (?smooth=0 turns it off).
const smoothParam = Number.parseFloat(new URLSearchParams(globalThis.location?.search || '').get('smooth'));
const smoothAll = Number.isFinite(smoothParam) && smoothParam >= 0 ? Math.min(smoothParam, 180) : null;
export const SMOOTH = {
    sigmaMin: {
        yesterday: smoothAll ?? 25,
        last_week: smoothAll ?? 25,
        typical: smoothAll ?? 20,
    },
    maxGapMin: 60,
};

// The day the Forecast chart shows runs from 3am to 3am (the fetcher's DAY_START_HOUR; day-history.json says it too),
// so the late-night queue stays on its day.
export const DAY_START_HOUR = 3;

// The past days Forecast and history can set beside today; the chooser's choice is saved (lp.prefs compare).
// `label` gets the weekday's name ("Last Saturday", "Typical Saturday").
export const COMPARE = {
    yesterday: { key: 'yesterday', label: () => 'Yesterday' },
    last_week: { key: 'last_week', label: (wd) => `Last ${wd}` },
    typical: { key: 'typical', label: (wd) => `Typical ${wd}` },
};

// Congestion level on whole minutes (classic site: <30 / 30-50 / >50).
export const LEVEL = { warn: 30, danger: 50 };

// Traffic colours (V1 classification, 2026-12-14): what a driver would call the traffic on each piece of road, from
// three inputs: the speed as a share of that piece's own normal (free-flow) speed, the speed in km/h, and the kind
// of road. Every number here is a setting; traffic.js applies them and nothing else decides a colour.
//
//   A. relative: the share of normal speed (TomTom's free-flow speed for that piece, from the feeds' `rel` on the
//      route and `relative` on the approach roads) gives a score, 0 green to 4 dark red;
//   B. absolute: the km/h gives a second score by road class, so a slow road with a low normal speed is never
//      green; a motorway or border road takes the worse of A and B;
//   C. immigration (inside a checkpoint): the time through it against its normal time (normal speed / speed, which
//      is 1 / share) decides alone. Moving at the normal speed is already yellow, because clearing a checkpoint is
//      slow even when clear (Google Maps mostly draws the checkpoints orange or red).
//
// Where there is no share (Tuas, an older reading, a piece the tiles miss) B decides alone, on the route's km/h;
// with no speed at all the piece is `unknown` (grey), never green.
export const TRAFFIC = {
    // By score, 0 to 4. Checked with the dataviz palette validator (light map): colour-blind separation of
    // neighbours ΔE 14.2, normal vision 18.8.
    colors: ['#1fb87e', '#f5cc3a', '#ee7d26', '#d01c36', '#7a0a1c'],
    names: ['green', 'yellow', 'orange', 'red', 'dark_red'],
    unknown: '#a3acb9',
    // A. The lowest share of normal speed for scores 0-3 (>= 50% green, 40-50% yellow, 30-40% orange, 20-30% red);
    // below the last, 4 (dark red). The same on every road outside a checkpoint. Since 15 Dec 2026, from 80/60/40/20:
    // many border roads have a normal of 80-90 km/h, so 40 km/h on them read orange where Google Maps draws the
    // road clear. Half of a 90 km/h normal is 45, so a motorway needs B's 45 km/h to show better than orange anyway.
    relative: [0.5, 0.4, 0.3, 0.2],
    // B. The lowest km/h for scores 0-3 by road class; below the last, 4. Tile km/h is to the nearest 1 from
    // gmapfetcher 1.22.0 (trafficLevelStep=1); before, TomTom sent steps of 5 (0, 3, 5, 10, 15 ...).
    absolute: {
        motorway: [65, 45, 25, 10],
        border_road: [30, 20, 12, 5],
    },
    // C. Inside a checkpoint. timeRatio: time against normal time at which the score steps up from floorScore
    // (< 1x green, 1-1.25x yellow, 1.25-2x orange, 2-3x red, >= 3x dark red). TomTom's speed through the booths does
    // not go over its free flow, so the ratio is 1 at best and a checkpoint shows yellow at best. Since 15 Dec 2026,
    // from < 1.5x yellow, 1.5-2x orange: closer to Google Maps, which mostly draws the checkpoints orange or red.
    // The normal time is TomTom's free flow for that piece (about 9-11 km/h through the Woodlands booths, 14 Dec
    // 2026), unless normalKmh sets one speed for all checkpoints. noShareClass: where there is no share (Tuas, older
    // readings), the km/h alone on that class's B rules (since 15 Dec 2026; it was the time against a 10 km/h normal).
    // null: grey.
    immigration: { timeRatio: [1, 1.25, 2, 3], floorScore: 0, normalKmh: null, noShareClass: 'border_road' },
    // Which km/h feeds B: 'tiles' (the same TomTom flow tiles as the share, so A and B agree on the moment) or
    // 'route' (the route's own speeds, which also give the trip time). Either falls back to the other.
    speedSource: 'tiles',
    // true: a piece with no share is unknown (grey) rather than coloured by B alone.
    requireShare: false,
    // A gap in the share along the route up to this long takes the piece before it (a single unmatched 50 m piece);
    // a longer one is coloured by B alone on the route's km/h.
    fillGapM: 100,
    // Segment definitions: the class of every piece of road.
    //   immigration: inside a checkpoint: on the route, between each checkpoint's entry and exit (gmapfetcher
    //                routes.js `checkpoints`); on To Singapore's road network, approach-roads-my.json
    //                `checkpoint_sections`. Always wins.
    //   routes:      per route, by metres from the route's start: [{ fromM, toM, cls }], for a stretch the road
    //                types get wrong. Empty: the road types decide.
    //   roadNames:   per approach road (approach-roads.json `roads`), e.g. { 'MANDAI ROAD': 'border_road' }.
    //   roadTypes:   TomTom's road type (the feeds' road_types) to a class; any other type is `defaultClass`.
    classes: {
        routes: {},
        roadNames: {},
        roadTypes: { Motorway: 'motorway' },
        defaultClass: 'border_road',
    },
    // Hold a colour that only wavers at a threshold: a piece keeps the colour of the reading before it while the new
    // value is within these margins of the threshold it crossed (share of normal, km/h). Over the last `readings`
    // readings (10 minutes apart), each at most maxGapMin after the one before. Margins of 0 turn it off.
    // Off since 15 Dec 2026: with a reading every 10 minutes, a held colour showed a change a reading late, so the map
    // moved every 20 minutes in effect. Each reading now stands alone. To bring it back, e.g. share 0.03, kmh 2,
    // readings 3.
    hysteresis: { share: 0, kmh: 0, readings: 1, maxGapMin: 25 },
    // Queues follow the colours (data.js colourQueues): a checkpoint's queue runs back from its exit, through the
    // checkpoint, over every piece scored minScore or worse (yellow, orange, red, dark red) to the first green or
    // grey piece, never past the previous checkpoint's exit. Inside a checkpoint yellow is normal processing, so with
    // no queue reaching it the queue starts at its first piece scored checkpointMinScore or worse (orange). The
    // minutes do not change: they come from the trip time.
    queue: { minScore: 1, checkpointMinScore: 2 },
};

// The approach roads' base layer, drawn along the whole network under the traffic colours, so a road reads as one
// continuous line. Where TomTom has no reading for a section the base shows through, so it is the unknown grey, as
// Google Maps shows a road with no traffic data, never a traffic colour: green there would claim the road is clear.
// With no current data for the direction at all, nothing is drawn (data.js approachLayers).
export const APPROACH_BASE = TRAFFIC.unknown;

// The fetcher's queue rule (gmapfetcher QUEUE_RULE); the route feed sends it as `queue_rule` and these are the
// fallback for an older file. slowKmh: slow road; minM: shortest stretch; gapM, gapKmh: the moving gap filled.
export const QUEUE_RULE = { slowKmh: 30, minM: 100, gapM: 1000, gapKmh: 50 };

export const TUNING = {
    sameWithinMin: 5,          // crossings closer than this: "either"
    staleAfterMin: 60,         // newest sample older than this: no data
    trendRecentMin: 30,        // trend: mean of the last 30 min ...
    trendPriorMin: 60,         // ... against the 60 min before it
    trendStablePct: 10,        // within +/-10%: steady
    cameraRefreshMs: 60000,    // camera images
    cameraWindowMin: 60,       // the camera viewer's playback: the last hour of frames ...
    cameraProbeMin: 4,         // ... found by asking the feed every 4 min since the fetcher's last run (LTA posts every ~5)
    cameraFrameMs: 650,        // playback speed, per frame
    curveTimeoutMs: 240000,    // a cold forecast-api retrains before answering (~90 s)
};

// When the page reads the feeds again (refresh.js). The fetcher runs every everyMin minutes and its files are written
// within about 10 s of the run's time (updated_at_sgt), so the page reads them afterSec after the next run is due,
// counted from the newest feed it has: it keeps the fetcher's own rhythm, whenever the page was opened. A run not
// in yet is asked for again every retrySec, up to `retries` times, then the page waits for the run after. Coming back
// to the page after the time has passed reads them at once.
export const REFRESH = {
    everyMin: 10,
    afterSec: 30,
    retrySec: 30,
    retries: 3,
    // "Updated 10:40 PM" adds "· 32 min ago" once the time shown is older than this (Woodlands' times come every
    // 20 minutes, so less would show it on every other reading).
    ageAfterMin: 25,
};

// The direction the app opens on (autodir.js). On a first visit, or after idleHours away (the page closed or in the
// background), it opens on the way out of the country the person is in: Singapore -> To Johor, Malaysia -> To
// Singapore. `sources` are asked in order and the first that names one of `byCountry` wins: 'ip' asks `url` for the
// connection's country (country.is: {"ip": ..., "country": "SG"}, no key, CORS open); 'timeZone' reads the device's
// time zone (a phone on a Malaysian network shows Asia/Kuala_Lumpur, also when roaming on a Singapore SIM, whose
// connection still reads as SG). Neither answering keeps the last direction. Switching by hand is kept until the next
// time the page has been away that long.
export const AUTO_DIR = {
    enabled: true,
    idleHours: 2,
    sources: ['ip', 'timeZone'],
    url: 'https://api.country.is/',
    countryField: 'country',
    timeoutMs: 2500,
    byCountry: { SG: 'SG_TO_MY', MY: 'MY_TO_SG' },
    byTimeZone: { 'Asia/Singapore': 'SG', 'Asia/Kuala_Lumpur': 'MY', 'Asia/Kuching': 'MY' },
};
