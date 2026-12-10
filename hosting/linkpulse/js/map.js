// Live map: the classic site's route maps (../routemap.js and ../routemap.css), so every change to them reaches
// LinkPulse too: each stretch in its live speed colour, a banner per direction, a label per direction with each
// clearance's queue and minutes, a card with the last 3 h, playback, the Woodlands | Tuas switch, the scale bar
// and the user's location. A tile of one crossing sits on the overview; a tap, or Live map in the menu, opens it
// over the whole window at #map/woodlands or #map/tuas, and Back or its close button returns.
//
// Loaded on first use. MapLibre comes first, since routemap.js draws with it as soon as it starts.
import { MAP, LEVEL } from './config.js';
import { toast } from './ui.js';

let loading = null;

// routemap.js reads these before it starts: its tiles go in #route-map-grid and no traffic vendor is named.
window.ROUTE_MAP_OPTIONS = { host: 'route-map-grid', traffic: '' };
// routemap.js colours minutes with the classic page's congestionLevel(); the same cut-offs as LinkPulse's level().
window.congestionLevel ??= (mins) => {
    if (mins == null) return { text: 'No data', cls: 'nodata' };
    const m = Math.round(mins);
    if (m > LEVEL.danger) return { text: 'Heavy', cls: 'danger' };
    if (m >= LEVEL.warn) return { text: 'Building up', cls: 'warning' };
    return { text: 'Smooth', cls: 'normal' };
};

function css(href, integrity) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    if (integrity) { l.integrity = integrity; l.crossOrigin = 'anonymous'; }
    document.head.appendChild(l);
}
function script(src, integrity) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        if (integrity) { s.integrity = integrity; s.crossOrigin = 'anonymous'; }
        s.onload = resolve;
        s.onerror = () => reject(new Error(`${src} failed to load`));
        document.head.appendChild(s);
    });
}

// Loads MapLibre, then the shared route maps, once. The tiles appear in #route-map-grid when it is done.
export function ensureRouteMap() {
    if (loading) return loading;
    css(MAP.css, MAP.cssIntegrity);
    css(MAP.routemapCss);
    loading = (window.maplibregl ? Promise.resolve() : script(MAP.js, MAP.jsIntegrity))
        .then(() => script(MAP.routemapJs))
        .catch((e) => {
            loading = null;
            throw e;
        });
    return loading;
}

// Open a crossing's map over the window.
export async function openMap(key) {
    const slow = setTimeout(() => toast('Loading the map…'), 300);
    try {
        await ensureRouteMap();
        window.RouteMap?.open(key);
    } catch (e) {
        toast('The map could not load. Check your connection.');
    } finally {
        clearTimeout(slow);
    }
}

// Which crossing's tile the overview shows.
export function showTile(key) {
    const host = document.getElementById('route-map-grid');
    if (host) host.dataset.show = key;
}
