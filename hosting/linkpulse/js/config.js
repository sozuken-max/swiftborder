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

// Traffic colours, as Google Maps draws them: how traffic compares with normal on that road, fast to slow (green,
// orange, red, dark red). `share` is the speed as a share of the road's free-flow speed, from the feeds' `rel`
// (route) and `relative` (approach roads), on Woodlands. Where a feed has no share (Tuas, an older reading, a piece
// of road the share does not cover) the colour comes from km/h on the same four colours (`kmh`: green from 30, the
// queue rule's slow speed, so nothing counted as queue is green; dark red below 3, stopped). The share thresholds
// are a starting point: Google does not publish its own, so compare with Google Maps at busy times and tune here.
export const FLOW = [
    { share: 0.75, kmh: 30, color: '#22c98a' },
    { share: 0.5, kmh: 10, color: '#f5923e' },
    { share: 0.25, kmh: 3, color: '#d01c36' },
    { share: 0, kmh: 0, color: '#7a0a1c' },
];

// The approach roads' base layer, drawn along the whole network under the traffic colours, so a road reads as one
// continuous line. Where TomTom has no reading for a section the base shows through, so it is a neutral grey, as
// Google Maps shows a road with no traffic data, never a traffic colour: green there would claim the road is clear.
// With no current data for the direction at all, nothing is drawn (data.js approachLayers).
export const APPROACH_BASE = '#a3acb9';

// The fetcher's queue rule (gmapfetcher QUEUE_RULE); the route feed sends it as `queue_rule` and these are the
// fallback for an older file. slowKmh: slow road; minM: shortest stretch; gapM, gapKmh: the moving gap filled.
export const QUEUE_RULE = { slowKmh: 30, minM: 100, gapM: 1000, gapKmh: 50 };

export const TUNING = {
    sameWithinMin: 5,          // crossings closer than this: "either"
    staleAfterMin: 60,         // newest sample older than this: no data
    trendRecentMin: 30,        // trend: mean of the last 30 min ...
    trendPriorMin: 60,         // ... against the 60 min before it
    trendStablePct: 10,        // within +/-10%: steady
    refreshMs: 300000,         // travel times
    cameraRefreshMs: 60000,    // camera images
    cameraWindowMin: 60,       // the camera viewer's playback: the last hour of frames ...
    cameraProbeMin: 4,         // ... found by asking the feed every 4 min since the fetcher's last run (LTA posts every ~5)
    cameraFrameMs: 650,        // playback speed, per frame
    curveTimeoutMs: 240000,    // a cold forecast-api retrains before answering (~90 s)
};
