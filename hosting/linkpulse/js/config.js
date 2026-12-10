// LinkPulse (mobile preview) configuration.
//
// Every endpoint here is public and read-only, and is the same one the classic
// SwiftBorder dashboard (../app.js, ../routemap.js) already reads. This front end
// writes nothing to any backend: trips, alerts and settings stay in this browser.

export const API = {
    // Google Maps travel times, Woodlands only, 5-min samples over 24 h (gmapfetcher).
    traffic: 'https://storage.googleapis.com/swiftborder-public/traffic-24h.json',
    // TomTom route readings for Woodlands and Tuas, every 20 min over 3 h (gmapfetcher).
    routes: 'https://storage.googleapis.com/swiftborder-public/route-map-tomtom.json',
    // forecast-api: ?curve=forecast (model, Woodlands) and ?baseline=profile (typical day).
    forecast: 'https://forecast-api-1095552466513.asia-southeast1.run.app/',
    // LTA traffic cameras via data.gov.sg.
    cameras: 'https://api.data.gov.sg/v1/transport/traffic-images',
};

// Map tiles: OpenFreeMap, as the classic route maps use. MapLibre is loaded on first
// visit to the Map tab only.
export const MAP = {
    style: 'https://tiles.openfreemap.org/styles/positron',
    js: 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js',
    css: 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css',
    cssIntegrity: 'sha384-MinO0mNliZ3vwppuPOUnGa+iq619pfMhLVUXfC4LHwSCvF9H+6P/KO4Q7qBOYV5V',
};

export const SGT = 'Asia/Singapore';

// Directions as the feeds name them.
export const DIRS = {
    SG_TO_MY: { key: 'SG_TO_MY', short: 'SG → MY', label: 'To Johor', to: 'MY', gmaps: 'mandai_to_shell_jb' },
    MY_TO_SG: { key: 'MY_TO_SG', short: 'MY → SG', label: 'To Singapore', to: 'SG', gmaps: 'jb_to_woodlands' },
};

// Crossings. `routes` maps a direction to its TomTom route id in route-map-tomtom.json.
// `source` is where the crossing's minutes come from: Woodlands has the Google Maps series
// and the forecast model; Tuas has TomTom only (no Google Maps series, no forecast yet).
export const CROSSINGS = {
    woodlands: {
        key: 'woodlands',
        name: 'Woodlands Causeway',
        short: 'Woodlands',
        source: 'Google Maps',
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
        source: 'TomTom',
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

// Congestion level on whole minutes (classic site: <30 / 30-50 / >50).
export const LEVEL = { warn: 30, danger: 50 };

// TomTom stretch colours, the classic route map's fixed scale (km/h).
export const SPEED = [
    { min: 30, color: '#22c55e' },
    { min: 20, color: '#eab308' },
    { min: 10, color: '#f97316' },
    { min: 0, color: '#ef4444' },
];

export const TUNING = {
    sameWithinMin: 5,          // crossings closer than this: "either"
    staleAfterMin: 60,         // newest sample older than this: no data
    trendRecentMin: 30,        // trend: mean of the last 30 min ...
    trendPriorMin: 60,         // ... against the 60 min before it
    trendStablePct: 10,        // within +/-10%: steady
    refreshMs: 300000,         // travel times
    cameraRefreshMs: 60000,    // camera images
    curveTimeoutMs: 240000,    // a cold forecast-api retrains before answering (~90 s)
};

// Mode chips: only car has data today.
export const MODES = [
    { key: 'car', label: 'Car', ready: true },
    { key: 'bike', label: 'Motorbike', ready: false },
    { key: 'bus', label: 'Bus / Train', ready: false },
];
