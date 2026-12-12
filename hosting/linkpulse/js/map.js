// Map: both crossings, both directions at once, coloured by live road speed, as on the classic route map. Each
// direction is drawn on the left of its travel, half a line width off the road's centre (traffic keeps left), with
// chevrons the way it goes once zoomed in. A banner per crossing names both directions and their minutes; a tap on
// a banner, a line or a chip opens that crossing's panel: a straight north-up diagram, Malaysia at the top and
// Singapore at the bottom, the two carriageways side by side as on the road (To Johor on the left going up, To
// Singapore on the right going down), the strait between, and each clearance's queue and minutes beside its
// checkpoint. The direction in the header changes nothing on the map and never moves it: it only picks which
// direction is highlighted when a crossing is opened.
//
// The line and the queues follow the classic route map's rules (data.js lineRuns, breakdown): short stretches
// folded in, short moving gaps filled, the queue being the slow line reaching a checkpoint (from the fetcher), the
// same speed scale, and each clearance's minutes coloured against half the trip's thresholds. Drawn in LinkPulse's
// own light style; the map pans and zooms freely within Singapore and about 25 km round it (MAP.bounds).
import { MAP, SPEED, CROSSINGS, DIRS, APPROACH_BASE } from './config.js';
import { routeGeometry, cameras, lineRuns, breakdown, approachLayers } from './data.js';
import { esc, fmtDur, level, slice, pointAt, speedColor, store, clock, compass } from './util.js';
import { icon, toast } from './ui.js';

const KEYS = ['woodlands', 'tuas'];
// North first: To Johor goes up the map at both crossings, To Singapore down.
const DIR_KEYS = ['SG_TO_MY', 'MY_TO_SG'];
const FIT_PAD = { top: 70, left: 30, right: 30, bottom: 60 };
// Both crossings at once: room above for the banners, which sit over their crossing when zoomed out.
const BOTH_PAD = { top: 120, left: 50, right: 50, bottom: 150 };
const WIDE = 700;
// Where the countries' names go on the zoomed-out map: inland, clear of both crossings.
const COUNTRIES = [['Singapore', [103.715, 1.355]], ['Malaysia', [103.62, 1.49]]];
const COUNTRY_MAX_ZOOM = 12.5; // from this width the panel sits at the bottom left instead of across the bottom
const LOC_KEY = 'lp.location';
// The route lines' paint by zoom (px), the classic map's: each direction to the left of its travel, half a line width
// off the road's centre, so the two directions of a bridge sit side by side.
const zoomed = (stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
const LINE = {
    width: [10, 4, 13, 6.5, 15, 10.5, 18, 18],
    casing: [10, 7, 13, 10, 15, 15, 18, 24],
    offset: [10, -2, 13, -3.25, 15, -5.25, 18, -9],
    halo: [10, 15, 13, 21, 15, 30, 18, 44],
};
// Every arrow on the map and the panel has the same shape: a chevron whose arms rise CHEV_SLOPE px per px across
// (about 48 degrees), and the panel's lines end in a plain point at the same slope, no wider than the line.
const CHEV_SLOPE = 1.1;
// The map's arrows: fixed points every ARROW_M metres along each route, so they keep their place on the road as the
// map zooms instead of being re-laid along the line at every zoom. Every other one shows from ARROW_ZOOM, the rest
// join between them from ARROW_FINE_ZOOM; none ever moves. Their size follows the line's width.
const ARROW_M = 300, ARROW_ZOOM = 13, ARROW_FINE_ZOOM = 15;
const ARROW_SIZE = [13, 0.85, 15, 1.4, 18, 2.4];
// A zoom-dependent value at zoom z, as MapLibre's ['interpolate', ['exponential', 1.5], ...] works it out.
function atZoom(stops, z, base = 1.5) {
    if (z <= stops[0]) return stops[1];
    for (let i = 2; i < stops.length; i += 2) {
        if (z > stops[i]) continue;
        const [z0, v0, z1, v1] = [stops[i - 2], stops[i - 1], stops[i], stops[i + 1]];
        return v0 + ((v1 - v0) * (base ** (z - z0) - 1)) / (base ** (z1 - z0) - 1);
    }
    return stops.at(-1);
}
let map = null, loading = null, ready = false, ctxRef = null, markers = [], rootRef = null, fitted = false, far = null;
// The crossing open in the panel and the direction highlighted on it ({ crossing, dir }), or null. pillDir is the
// header's direction last seen, so a change there (and only there) moves the highlight.
let sel = null, pillDir = null;

export function loadLib() {
    if (window.maplibregl) return Promise.resolve();
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = MAP.css;
        css.integrity = MAP.cssIntegrity;
        css.crossOrigin = 'anonymous';
        document.head.appendChild(css);
        const s = document.createElement('script');
        s.src = MAP.js;
        s.onload = resolve;
        s.onerror = () => { loading = null; reject(new Error('MapLibre failed to load')); };
        document.head.appendChild(s);
    });
    return loading;
}

const legendHtml = () => `${SPEED.filter((s) => s.label).map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('')}<span>km/h</span>`;

export function render(root, ctx) {
    ctxRef = ctx;
    rootRef = root;
    if (!root.querySelector('#map')) {
        root.innerHTML = `
            <div class="map-wrap"><div id="map"></div><div class="map-loading" id="map-loading">Loading map…</div></div>
            <button type="button" class="map-close" id="map-close" aria-label="Close the map" title="Close the map">${icon('x')}</button>
            <div class="map-float">
                <div class="map-float-l">
                    <div class="map-legend" aria-label="Colour is road speed">${legendHtml()}</div>
                    <div class="map-chips" id="map-chips"></div>
                </div>
                <button type="button" class="map-loc" id="map-loc" data-state="off" aria-pressed="false">${icon('nav')}<span aria-live="polite"></span></button>
            </div>
            <section class="map-panel" id="map-panel" hidden></section>`;
        root.querySelector('#map-loc').addEventListener('click', locClick);
        root.querySelector('#map-close').addEventListener('click', () => ctxRef.back());
        root.querySelector('#map-loc').hidden = !geoOk();
        root.querySelector('#map-panel').addEventListener('click', panelClick);
    }
    // The header's direction: only the highlight of an open crossing follows it. Nothing moves.
    if (sel && pillDir && ctx.state.dir !== pillDir) sel.dir = ctx.state.dir;
    pillDir = ctx.state.dir;
    renderChips(root);
    renderPanel();
    renderLoc();
    if (map && ready) draw(ctx);
}

export function enter(root, ctx) {
    pillDir = ctx.state.dir;
    if (map) { map.resize(); render(root, ctx); resumeLocate(); return Promise.resolve(); }
    render(root, ctx);
    return loadLib().then(() => makeMap(root), () => {
        root.querySelector('#map-loading').textContent = 'The map could not load. Check your connection.';
    });
}

function makeMap(root) {
    map = new window.maplibregl.Map({
        container: 'map',
        style: MAP.style,
        center: [103.75, 1.40],
        zoom: 10.6,
        minZoom: MAP.minZoom,
        maxBounds: MAP.bounds,
        attributionControl: { compact: true },
        pitchWithRotate: false,
        dragRotate: false,
    });
    map.touchZoomRotate.disableRotation();
    map.on('load', () => {
        ready = true;
        root.querySelector('#map-loading')?.remove();
        // Your location's accuracy, under the routes.
        map.addSource('me', { type: 'geojson', data: empty() });
        map.addLayer({ id: 'me-acc', type: 'fill', source: 'me', paint: { 'fill-color': '#0284c7', 'fill-opacity': 0.12 } });
        map.addLayer({ id: 'me-edge', type: 'line', source: 'me', paint: { 'line-color': '#0284c7', 'line-opacity': 0.35, 'line-width': 1 } });
        addRouteLayers(map);
        draw(ctxRef, true);
        if (loc.fix) showFix();
        resumeLocate();
    });
    // Zoomed out, the banners sit above their crossing instead of beside it.
    map.on('zoom', () => {
        scheduleDodge();
        map.getContainer().parentElement.classList.toggle('near', map.getZoom() >= COUNTRY_MAX_ZOOM);
        const now = map.getZoom() < MAP.detailZoom;
        if (now === far) return;
        far = now;
        map.getContainer().parentElement.classList.toggle('far', far);
        if (ready) placeMarkers();
    });
    far = map.getZoom() < MAP.detailZoom;
    map.getContainer().parentElement.classList.toggle('far', far);
    map.on('dragstart', () => { if (loc.follow) { loc.follow = false; renderLoc(); } });
    // A tap on a line opens its crossing with that direction highlighted; a tap off the lines closes the panel.
    // A few pixels' slack for fingers.
    map.on('click', (e) => {
        const { x, y } = e.point;
        const f = map.queryRenderedFeatures([[x - 10, y - 10], [x + 10, y + 10]], { layers: ['speed', 'casing'] })[0];
        if (f?.properties?.c) select(f.properties.c, f.properties.d);
        else if (sel) select(null);
    });
    map.on('mouseenter', 'casing', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'casing', () => { map.getCanvas().style.cursor = ''; });
}

export function leave() {
    // No GPS while the map is not showing; the choice is kept and resumes on the way back.
    if (loc.on) stopLocate(false);
    sel = null;
    renderPanel();
}

// Escape closes the panel first; true when it did.
export function escape() {
    if (!sel) return false;
    select(null);
    return true;
}

const empty = () => ({ type: 'FeatureCollection', features: [] });
const ll = (pts) => pts.map(([a, o]) => [o, a]);
const line = (pts, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: ll(pts) } });

// A colour set aside: most of the way to the map's pale grey, so the highlighted direction stands out and the other
// still reads as there.
function fade(hex, t = 0.62, to = '#dbe2ea') {
    const n = parseInt(hex.slice(1), 16), m = parseInt(to.slice(1), 16), g = [16, 8, 0].map((s) => (m >> s) & 255);
    return `#${[16, 8, 0].map((s, i) => Math.round(((n >> s) & 255) * (1 - t) + g[i] * t).toString(16).padStart(2, '0')).join('')}`;
}

// The direction set aside on the panel: half its saturation taken out, then most of the way to the surface, so it
// reads as a quiet version of itself rather than a pastel.
function mute(hex) {
    const n = parseInt(hex.slice(1), 16), c = [16, 8, 0].map((s) => (n >> s) & 255);
    const grey = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    return fade(`#${c.map((v) => Math.round(v * 0.5 + grey * 0.5).toString(16).padStart(2, '0')).join('')}`, 0.5, DIAGRAM.bg);
}

// A white chevron pointing up (MapLibre turns it to the road's bearing), drawn once per map at twice the size: arms
// 6 px either side at CHEV_SLOPE.
function addChevron(m) {
    if (m.hasImage('lp-chev')) return;
    const s = 32, c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d'), rise = 6 * CHEV_SLOPE;
    g.strokeStyle = '#ffffff';
    g.lineWidth = 4.4;
    g.lineCap = 'butt';
    g.lineJoin = 'miter';
    g.beginPath();
    g.moveTo(10, 16 + rise / 2); g.lineTo(16, 16 - rise / 2); g.lineTo(22, 16 + rise / 2);
    g.stroke();
    m.addImage('lp-chev', g.getImageData(0, 0, s, s), { pixelRatio: 2 });
}

// The layers, empty until routeFeatures fills them. Shared with the overview's map preview.
export function addRouteLayers(m) {
    // The approach roads go under the routes (where the two meet, the route's own colours show): a white casing and a
    // continuous base line along the whole network, then the traffic colours on top where there is a speed.
    const w = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, a, 15, b];
    const round = { 'line-cap': 'round', 'line-join': 'round' };
    m.addSource('approach-base', { type: 'geojson', data: empty() });
    m.addSource('approach', { type: 'geojson', data: empty() });
    m.addLayer({ id: 'approach-casing', type: 'line', source: 'approach-base', layout: round, paint: { 'line-color': '#ffffff', 'line-width': w(5, 10) } });
    m.addLayer({ id: 'approach-base', type: 'line', source: 'approach-base', layout: round, paint: { 'line-color': APPROACH_BASE, 'line-width': w(2.5, 6) } });
    m.addLayer({ id: 'approach', type: 'line', source: 'approach', layout: round, paint: { 'line-color': ['get', 'color'], 'line-width': w(2.5, 6) } });
    // The highlighted direction: a soft dark glow under its line, wider than the casing.
    m.addSource('halo', { type: 'geojson', data: empty() });
    m.addLayer({ id: 'halo', type: 'line', source: 'halo', layout: round, paint: { 'line-color': '#0f172a', 'line-opacity': 0.22, 'line-blur': 3, 'line-width': zoomed(LINE.halo), 'line-offset': zoomed(LINE.offset) } });
    m.addSource('casing', { type: 'geojson', data: empty() });
    m.addSource('speed', { type: 'geojson', data: empty() });
    const sorted = { ...round, 'line-sort-key': ['get', 'z'] };
    m.addLayer({ id: 'casing', type: 'line', source: 'casing', layout: sorted, paint: { 'line-color': '#ffffff', 'line-width': zoomed(LINE.casing), 'line-offset': zoomed(LINE.offset) } });
    m.addLayer({ id: 'speed', type: 'line', source: 'speed', layout: sorted, paint: { 'line-color': ['get', 'color'], 'line-width': zoomed(LINE.width), 'line-offset': zoomed(LINE.offset) } });
    // Which way each direction goes: arrow points (routeFeatures) turned to the road's bearing and moved onto their
    // own line. MapLibre multiplies icon-offset by icon-size, so the offset is the line's offset divided by the size,
    // worked out every half zoom (both on the same curve), and "left" in the arrow's frame is the left of travel.
    addChevron(m);
    m.addSource('arrows', { type: 'geojson', data: empty() });
    const off = [];
    for (let z = ARROW_ZOOM; z <= 18; z += 0.5) off.push(z, ['literal', [atZoom(LINE.offset, z) / atZoom(ARROW_SIZE, z), 0]]);
    for (const [id, t, minzoom] of [['arrows', 0, ARROW_ZOOM], ['arrows-fine', 1, ARROW_FINE_ZOOM]]) {
        m.addLayer({
            id, type: 'symbol', source: 'arrows', minzoom, filter: ['==', ['get', 't'], t],
            layout: {
                'icon-image': 'lp-chev', 'icon-rotate': ['get', 'b'], 'icon-rotation-alignment': 'map',
                'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-offset': zoomed(off), 'icon-size': zoomed(ARROW_SIZE),
                'symbol-sort-key': ['get', 'z'],
            },
            paint: { 'icon-opacity': ['case', ['==', ['get', 'z'], 0], 0.5, 0.95] },
        });
    }
}

// Both crossings' routes in both directions: the casing, the line in road-speed colours, the halo under the
// highlighted direction and the bounds that hold both crossings' cores. With a crossing open (`s`), its other
// direction is faded. Needs MapLibre loaded.
export function routeFeatures(s = null) {
    const casing = [], speed = [], halo = [], arrows = [];
    const bounds = new window.maplibregl.LngLatBounds();
    for (const c of KEYS) {
        const core = coreBounds(c);
        if (core) bounds.extend(core);
        for (const d of DIR_KEYS) {
            const g = routeGeometry(c, d);
            if (!g) continue;
            const open = s?.crossing === c, dim = open && s.dir !== d;
            const props = { c, d, z: dim ? 0 : open ? 2 : 1 };
            casing.push(line(g.shape, props));
            arrows.push(...arrowPoints(g.pm, props));
            if (open && !dim) halo.push(line(g.shape));
            if (!g.latest) continue;
            // Neighbours in the same colour are drawn as one line, so no round end shows where they meet.
            const runs = [];
            for (const [from, to, kmh] of lineRuns(g.latest, g.zones)) {
                const color = speedColor(kmh), last = runs.at(-1);
                if (last && last.color === color) last.to = to; else runs.push({ from, to, color });
            }
            for (const r of runs) speed.push(line(slice(g.pm, r.from, r.to), { ...props, color: dim ? fade(r.color) : r.color }));
        }
    }
    // The approach roads (toward Woodlands, so To Johor only): the base network, and the traffic colours on the
    // same km/h scale (closed: stopped colour).
    const layers = approachLayers('SG_TO_MY', speedColor);
    const fc = (features) => ({ type: 'FeatureCollection', features });
    return {
        casing: fc(casing), speed: fc(speed), halo: fc(halo), arrows: fc(arrows),
        approach: fc(layers.overlay.map((r) => line(r.c, { color: r.band }))),
        approachBase: fc(layers.base.map((c) => line(c))),
        bounds,
    };
}

// A point every ARROW_M metres along a route (from half a step in), with the road's bearing there (degrees
// clockwise from north) as `b` and `t` 0 or 1 by turns (t 1 shows only from ARROW_FINE_ZOOM).
function arrowPoints(pm, props) {
    const metres = pm.total * 111320, out = [];
    const d = Math.min(0.004, 30 / metres);
    for (let m = ARROW_M / 2, i = 0; m < metres - 50; m += ARROW_M, i++) {
        const s = m / metres;
        const [a0, o0] = pointAt(pm, s - d), [a1, o1] = pointAt(pm, s + d), [lat, lon] = pointAt(pm, s);
        const b = (Math.atan2((o1 - o0) * Math.cos((lat * Math.PI) / 180), a1 - a0) * 180) / Math.PI;
        out.push({ type: 'Feature', properties: { ...props, b, t: i % 2 }, geometry: { type: 'Point', coordinates: [lon, lat] } });
    }
    return out;
}

// Fills the layers addRouteLayers made.
export function setRouteData(m, f) {
    for (const k of ['casing', 'speed', 'halo', 'arrows']) m.getSource(k)?.setData(f[k]);
    m.getSource('approach-base').setData(f.approachBase);
    m.getSource('approach').setData(f.approach);
}

function draw(ctx, fit = false) {
    const f = routeFeatures(sel);
    setRouteData(map, f);
    placeMarkers();
    // Opened on one crossing (#/map/tuas, from the overview's rows): open it, highlighted in the header's direction.
    if (ctx.state.mapFocus && routeGeometry(ctx.state.mapFocus, ctx.state.dir)) {
        const c = ctx.state.mapFocus;
        ctx.state.mapFocus = null;
        select(c, ctx.state.dir, { instant: !fitted });
        fitted = true;
    } else if ((fit || !fitted) && !f.bounds.isEmpty() && !loc.follow) {
        // Both crossings in view the first time there are routes. Never again on its own: not on a refresh, not
        // when the header's direction changes.
        map.resize();
        map.fitBounds(f.bounds, { padding: innerWidth < 500 ? BOTH_PAD : { ...BOTH_PAD, left: 200, right: 200 }, duration: 0 });
        fitted = true;
    }
}

// Opens a crossing in the panel with direction `dir` highlighted (the header's direction when not given), or closes
// it (null). The map moves to the crossing only when it is a different crossing from the one open, or `zoom` asks.
function select(cKey, dir, { zoom, instant = false } = {}) {
    const moved = cKey && (zoom ?? sel?.crossing !== cKey);
    sel = cKey ? { crossing: cKey, dir: dir || ctxRef.state.dir } : null;
    renderPanel();
    if (map && ready) {
        setRouteData(map, routeFeatures(sel));
        placeMarkers();
        if (moved) flyTo(cKey, instant);
    }
}

// The crossing's core: in both directions, from 600 m before its first checkpoint to its last checkpoint's exit
// (as the classic tile).
function coreBounds(cKey) {
    const b = new window.maplibregl.LngLatBounds();
    for (const d of DIR_KEYS) {
        const g = routeGeometry(cKey, d);
        if (!g) continue;
        const zs = g.zones;
        const len = g.latest?.distanceM || 7000;
        const from = zs.length ? Math.max(0, Math.min(...zs.map((z) => z.from)) - 600 / len) : 0;
        const to = zs.length ? Math.max(...zs.map((z) => z.to)) : 1;
        slice(g.pm, from, to).forEach(([a, o]) => b.extend([o, a]));
    }
    return b.isEmpty() ? null : b;
}

// Room the panel takes over the map: across the bottom on a phone, at the bottom left on a wide screen.
function panelPad() {
    const p = rootRef?.querySelector('#map-panel');
    const pad = { ...FIT_PAD };
    if (!p || p.hidden) return pad;
    if (innerWidth >= WIDE) pad.left = p.offsetWidth + 40;
    else pad.bottom = p.offsetHeight + 24;
    return pad;
}

function flyTo(cKey, instant = false) {
    const b = map && coreBounds(cKey);
    if (!b) return false;
    if (loc.follow) { loc.follow = false; renderLoc(); }
    map.resize();
    map.fitBounds(b, { padding: panelPad(), duration: instant ? 0 : 700, maxZoom: 15 });
    return true;
}

// An arrow pointing up (To Johor, north at both crossings) or down (To Singapore).
const arrow = (d, cls = 'dir-arrow') => `<svg class="${cls}${d === 'MY_TO_SG' ? ' down' : ''}" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l5.2 6.6H9.7V14.5H6.3V8.1H2.8z"/></svg>`;
const minText = (b) => (b ? fmtDur(b.min) : '—');

// ── Camera markers step off the lines ────────────────────────────────────────
// LTA places most cameras right on the road they film, so a marker at its true spot hides the very line it is
// about. Each camera's marker is pushed, in screen pixels, the least distance that clears every route and approach
// line (their drawn width and offset included; the disc and its direction point) and the camera markers already placed, never more than CAM_MAX_PX
// from the camera; it is worked out again as the map zooms, keeping to the side it chose last time where it can,
// so markers do not hop across the road. The camera is near its marker, not under it.
const CAM_R = 13;          // the marker's disc (26 px)
const CAM_GAP = 3;         // daylight between the disc and a line's casing
const CAM_MAX_PX = 64;     // furthest a marker moves from its camera
const CAM_NEAR_M = 2500;   // lines further than this from a camera are never considered
// camSide: each camera's last side (degrees), kept across placeMarkers so a refresh does not flip it.
let camMarkers = [], dodgeFrame = 0;
const camSide = new Map();
// Metres east and north of a camera, flat-earth (good to well under a pixel over CAM_NEAR_M).
const M_PER_DEG = 111320;
const toLocal = (lat0, lon0) => ([a, o]) => [(o - lon0) * M_PER_DEG * Math.cos((lat0 * Math.PI) / 180), (a - lat0) * M_PER_DEG];

// The segments of every line on the map within CAM_NEAR_M of a camera, in metres from it, each with the kind of
// line it belongs to ('route' or 'approach'), which sets how wide it is drawn.
function nearbySegments(lat, lon) {
    const at = toLocal(lat, lon), out = [];
    const add = (pts, kind) => {
        let p = at(pts[0]);
        for (let i = 1; i < pts.length; i++) {
            const q = at(pts[i]);
            if (segDist([0, 0], p, q) < CAM_NEAR_M) out.push([p, q, kind]);
            p = q;
        }
    };
    for (const c of KEYS) for (const d of DIR_KEYS) { const g = routeGeometry(c, d); if (g) add(g.shape, 'route'); }
    for (const pts of approachLayers('SG_TO_MY', speedColor).base) if (pts.length > 1) add(pts, 'approach');
    return out;
}

// Distance from point p to segment ab (all [x, y]).
function segDist([px, py], [ax, ay], [bx, by]) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function dodgeCams() {
    if (!map || !camMarkers.length) return;
    const z = map.getZoom();
    // How far from a line's centre a disc's centre has to be: the line's half width plus its offset off the centre
    // (each direction is drawn to one side), the disc and the gap. Approach roads have no offset.
    const need = {
        route: atZoom(LINE.casing, z) / 2 + Math.abs(atZoom(LINE.offset, z)) + CAM_R + CAM_GAP,
        approach: (5 + ((10 - 5) * (Math.min(15, Math.max(10, z)) - 10)) / 5) / 2 + CAM_R + CAM_GAP,
    };
    const placed = [];
    for (const cm of camMarkers) {
        // Metres per screen pixel here (MapLibre's world is 512 px wide at zoom 0); screen y runs down.
        const mpp = (40075016.686 * Math.cos((cm.lat * Math.PI) / 180)) / (512 * 2 ** z);
        const reach = (CAM_MAX_PX + 60) * mpp;
        const segs = cm.near
            .filter(([p, q]) => segDist([0, 0], p, q) < reach)
            .map(([p, q, kind]) => [[p[0] / mpp, -p[1] / mpp], [q[0] / mpp, -q[1] / mpp], need[kind]]);
        const own = map.project([cm.lon, cm.lat]);
        // Room left at a candidate offset v: the smallest margin to any line or to a marker already placed.
        // The puck's point (if it has one) must clear the lines too: its last few pixels, a point CAM_TIP - 3 out.
        const h = cm.heading == null ? null : (cm.heading * Math.PI) / 180;
        const room = (v) => {
            let r = Infinity;
            const tip = h == null ? null : [v[0] + (CAM_TIP - 3) * Math.sin(h), v[1] - (CAM_TIP - 3) * Math.cos(h)];
            for (const [a, b, n] of segs) {
                r = Math.min(r, segDist(v, a, b) - n);
                if (tip) r = Math.min(r, segDist(tip, a, b) - (n - CAM_R) - 3);
            }
            for (const o of placed) r = Math.min(r, Math.hypot(own.x + v[0] - o.x, own.y + v[1] - o.y) - 2 * CAM_R - CAM_GAP);
            return r;
        };
        let best = null;
        if (room([0, 0]) >= 0) best = { v: [0, 0], angle: cm.angle };
        // The nearest ring with a clear spot; on it, the spot nearest last time's side, else the roomiest.
        for (let r = 4; !best && r <= CAM_MAX_PX; r += 4) {
            let pick = null;
            for (let deg = 0; deg < 360; deg += 10) {
                const a = (deg * Math.PI) / 180, v = [r * Math.sin(a), -r * Math.cos(a)], left = room(v);
                if (left < 0) continue;
                const turn = cm.angle == null ? 0 : Math.abs(((deg - cm.angle + 540) % 360) - 180);
                if (!pick || turn < pick.turn || (turn === pick.turn && left > pick.left)) pick = { v, angle: deg, turn, left };
            }
            if (pick) best = pick;
        }
        // Nothing clear within reach (zoomed far out, lines bunched): the roomiest spot at full reach.
        if (!best) {
            for (let deg = 0; deg < 360; deg += 10) {
                const a = (deg * Math.PI) / 180, v = [CAM_MAX_PX * Math.sin(a), -CAM_MAX_PX * Math.cos(a)], left = room(v);
                if (!best || left > best.left) best = { v, angle: deg, left };
            }
        }
        cm.angle = best.angle;
        if (best.angle != null) camSide.set(cm.id, best.angle);
        cm.m.setOffset(best.v);
        placed.push({ x: own.x + best.v[0], y: own.y + best.v[1] });
    }
}
// The marker's direction, built into it as on a navigation app's heading puck: the white disc runs out to a point
// the way the camera looks, and the point is slate so it reads at a glance. Drawn in a 48 px box round the disc's
// centre and turned to the heading; the camera icon on top stays upright.
const CAM_TIP = 21;        // the point's reach from the disc's centre (px)
const camPuck = (h) => `<svg class="cam-puck" viewBox="-24 -24 48 48" style="--h:${h}deg" aria-hidden="true">
    <path class="cam-puck-body" d="M0 -${CAM_TIP} L9.6 -9.6 A13.5 13.5 0 1 1 -9.6 -9.6 Z"/>
    <path class="cam-puck-tip" d="M0 -${CAM_TIP - 2} L5.2 -12.4 A13.5 13.5 0 0 0 -5.2 -12.4 Z"/></svg>`;
const scheduleDodge = () => { if (!dodgeFrame) dodgeFrame = requestAnimationFrame(() => { dodgeFrame = 0; dodgeCams(); }); };

function placeMarkers() {
    markers.forEach((m) => m.remove());
    markers = [];
    camMarkers = [];
    for (const cam of [...cameras('woodlands'), ...cameras('tuas')]) {
        if (cam.lat == null) continue;
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'map-cam';
        const facing = cam.heading == null ? '' : `, facing ${compass(cam.heading)}`;
        el.title = `${cam.label}${facing}`;
        el.innerHTML = `${cam.heading == null ? '' : camPuck(cam.heading)}<span class="cam-dot">${icon('camera')}</span>`;
        el.addEventListener('click', (e) => { e.stopPropagation(); ctxRef.viewCamera(cam.id); });
        const m = new window.maplibregl.Marker({ element: el }).setLngLat([cam.lon, cam.lat]).addTo(map);
        // MapLibre labels its markers "Map marker" when they are added; the camera's own label goes on after.
        el.setAttribute('aria-label', `Camera ${cam.id}, ${cam.label}${facing}`);
        markers.push(m);
        camMarkers.push({ m, id: cam.id, lat: cam.lat, lon: cam.lon, heading: cam.heading, near: nearbySegments(cam.lat, cam.lon), angle: camSide.get(cam.id) ?? null });
    }
    dodgeCams();
    // Zoomed out, which side is which: the two countries' names over their land (hidden from COUNTRY_MAX_ZOOM).
    for (const [name, at] of COUNTRIES) {
        const el = document.createElement('div');
        el.className = 'map-country';
        el.textContent = name;
        el.setAttribute('aria-hidden', 'true');
        markers.push(new window.maplibregl.Marker({ element: el }).setLngLat(at).addTo(map));
    }
    // A banner per crossing, on the road between its checkpoints, on the side facing the other crossing (Woodlands'
    // to the west, Tuas' to the east), so both sit over the Straits rather than off the screen; zoomed out, above it,
    // reaching the same way. The open crossing's banner gives way to its panel.
    for (const c of KEYS) {
        if (sel?.crossing === c) continue;
        const g = routeGeometry(c, 'SG_TO_MY') || routeGeometry(c, 'MY_TO_SG');
        if (!g?.zones.length) continue;
        const zs = [...g.zones].sort((a, b) => a.from - b.from);
        const at = zs.length > 1 ? (zs[0].to + zs[1].from) / 2 : (zs[0].from + zs[0].to) / 2;
        const [lat, lon] = pointAt(g.pm, at);
        const west = c === 'woodlands';
        const el = document.createElement('div');
        el.className = 'map-q';
        el.innerHTML = banner(c);
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            const row = e.target.closest('[data-dir]');
            select(c, row ? row.dataset.dir : null, { zoom: true });
        });
        const place = far ? { anchor: west ? 'bottom-right' : 'bottom-left', offset: [west ? 14 : -14, -10] } : { anchor: west ? 'right' : 'left', offset: [west ? -22 : 22, 0] };
        markers.push(new window.maplibregl.Marker({ element: el, ...place }).setLngLat([lon, lat]).addTo(map));
    }
}

// The crossing's name, then a row per direction: an arrow the way it goes, where to, and its minutes. Every part
// opens the panel; a row with its direction highlighted.
function banner(c) {
    const C = CROSSINGS[c];
    const rows = DIR_KEYS.map((d) => {
        const b = breakdown(c, d);
        return `<button type="button" class="q-dir" data-dir="${d}" aria-label="${esc(C.name)}, ${esc(DIRS[d].label)}: ${b ? fmtDur(b.min) : 'no live time'}. Show details.">
                ${arrow(d)}<span>${esc(DIRS[d].label)}</span><b class="lv-${level(b?.min).key}">${minText(b)}</b></button>`;
    }).join('');
    return `<button type="button" class="q-head" aria-label="${esc(C.name)}: show both directions">${esc(C.short)}${icon('chev-right')}</button>${rows}`;
}

// Small chips under the legend: a tap opens that crossing and moves the map to it.
function renderChips(root) {
    const box = root.querySelector('#map-chips');
    box.innerHTML = KEYS.map((k) => `<button type="button" class="map-chip" data-fly="${k}" aria-label="Show ${esc(CROSSINGS[k].name)}">${esc(CROSSINGS[k].short)}${icon('chev-right')}</button>`).join('');
    box.querySelectorAll('[data-fly]').forEach((b) => b.addEventListener('click', () => select(b.dataset.fly, null, { zoom: true })));
}

// ── The crossing panel: a straight, north-up diagram ─────────────────────────
// Positions on the diagram run from 0 (the south end, in Singapore) to 1 (the north end, in Malaysia). Each
// route's checkpoints land on the same marks whatever their real distances, so both carriageways line up: the
// Singapore checkpoint at SG, the Malaysian one at MY, the bridge and the border between. Between two marks the
// line keeps its real proportions. Three arrows per carriageway, one in each stretch between the marks (`arrows`),
// the middle one off the border line.
const MARK = { sg: [0.22, 0.35], my: [0.65, 0.78], border: 0.5, arrows: [0.11, 0.42, 0.89] };
// bg: the diagram's surface, which the faded direction is mixed toward; none: a stretch without a reading.
const DIAGRAM = { h: 244, pad: 16, lane: 14, gap: 9, bg: '#f2f3f6', none: '#d1d5db' };

// A clearance's queue, always in the same form ("Queue 0.0 km" when there is none).
const queueText = (l, known) => (!known ? 'Queue not in reading' : `Queue ${(l.queueM / 1000).toFixed(1)} km`);
// When the second queue reaches the first checkpoint's exit (the classic map's "back to back"): a tailback that
// starts as cars leave the other checkpoint.
const tailText = (l, b) => (b.known && l.back ? `Tailback to ${b.legs[0].country} checkpoint` : '');
// A clearance's minutes take the trip's colours against half its thresholds (a trip has two clearances).
const legLevel = (l) => level(l.min * 2).key;

// One direction on the diagram: its speed runs as [north0, north1, colour], and its breakdown.
function lane(c, d) {
    const g = routeGeometry(c, d), b = breakdown(c, d);
    if (!g || !b) return { b, runs: [] };
    const zs = [...g.zones].sort((x, y) => x.from - y.from);
    const up = d === 'SG_TO_MY';
    // The route's shares at its start, checkpoints and end, and where each lands from south (0) to north (1).
    let xs = [0, 1], ys = up ? [0, 1] : [1, 0];
    if (zs.length >= 2) {
        xs = [0, zs[0].from, zs[0].to, zs[1].from, zs[1].to, 1];
        ys = up ? [0, ...MARK.sg, ...MARK.my, 1] : [1, MARK.my[1], MARK.my[0], MARK.sg[1], MARK.sg[0], 0];
    }
    const north = (s) => {
        let i = 1;
        while (i < xs.length - 1 && xs[i] < s) i++;
        const span = xs[i] - xs[i - 1] || 1e-9;
        return ys[i - 1] + ((ys[i] - ys[i - 1]) * (s - xs[i - 1])) / span;
    };
    return { b, runs: lineRuns(g.latest, g.zones).map(([a, z, kmh]) => [north(a), north(z), speedColor(kmh)]) };
}

function panelClick(e) {
    const t = e.target.closest('[data-pick], [data-close]');
    if (!t || !sel) return;
    if (t.hasAttribute('data-close')) return select(null);
    select(sel.crossing, t.dataset.pick, { zoom: false });
}

function renderPanel() {
    const p = rootRef?.querySelector('#map-panel');
    if (!p) return;
    rootRef.classList.toggle('panel-open', !!sel);
    if (!sel) { p.hidden = true; p.innerHTML = ''; return; }
    const c = sel.crossing, C = CROSSINGS[c];
    const lanes = { SG_TO_MY: lane(c, 'SG_TO_MY'), MY_TO_SG: lane(c, 'MY_TO_SG') };
    const at = Math.max(...DIR_KEYS.map((d) => lanes[d].b?.at || 0));
    const head = (d) => {
        const { b } = lanes[d];
        const on = sel.dir === d;
        return `<button type="button" class="mp-dir${on ? ' on' : ''}" data-pick="${d}" aria-pressed="${on}">
                <span class="mp-dir-to">${arrow(d)}${esc(DIRS[d].label)}</span>
                <b class="mp-dir-min lv-${level(b?.min).key}">${minText(b)}</b>
                <span class="mp-dir-sub">${esc(DIRS[d].short)}</span></button>`;
    };
    p.hidden = false;
    p.setAttribute('aria-label', `${C.name}, both directions`);
    p.innerHTML = `
        <div class="mp-top">
            <div><h2>${esc(C.name)}</h2><p>${at ? `Road reading ${esc(clock(at))}` : 'No live reading'}</p></div>
            <button type="button" class="mp-close" data-close aria-label="Close">${icon('x')}</button>
        </div>
        <div class="mp-dirs" role="group" aria-label="Direction to highlight">${head('SG_TO_MY')}${head('MY_TO_SG')}</div>
        ${diagram(c, lanes)}
        <div class="mp-foot"><span class="map-legend mp-legend" aria-label="Colour is road speed">${legendHtml()}</span></div>`;
    // The panel's height changes the map's free area: keep the attribution above it.
    rootRef.style.setProperty('--panel-h', `${innerWidth >= WIDE ? 0 : p.offsetHeight}px`);
}

// The diagram: the two countries' bands with the border between, the two carriageways in road-speed colours with
// arrowheads and cut-out chevrons, a platform under both at each checkpoint, and beside each carriageway its two clearances at their checkpoints.
function diagram(c, lanes) {
    const { h, pad, lane: lw, gap } = DIAGRAM;
    const C = CROSSINGS[c];
    const W = lw * 2 + gap + 28;          // the lanes' strip
    const y = (n) => pad + (1 - n) * (h - 2 * pad);
    const xOf = { SG_TO_MY: 14, MY_TO_SG: 14 + lw + gap };   // To Johor on the left, as on the road
    const f = (v) => v.toFixed(1);
    // A checkpoint: a white platform under both carriageways, a little wider than them, with a hairline edge.
    const plaza = (m) => `<rect class="lin-plaza" x="5" y="${f(y(m[1]) - 4)}" width="${W - 10}" height="${f(y(m[0]) - y(m[1]) + 8)}" rx="6"/>`;
    let svg = plaza(MARK.sg) + plaza(MARK.my), defs = '';
    for (const d of DIR_KEYS) {
        const x = xOf[d], x1 = x + lw, cx = x + lw / 2, up = d === 'SG_TO_MY', dim = sel.dir !== d;
        // The colours as one vertical gradient with hard stops (no seams between stretches); a stretch without a
        // reading is grey. The faded direction is mixed toward the background, solid, so nothing shows through.
        const col = (c0) => (dim ? mute(c0) : c0);
        const runs = lanes[d].runs.map(([a, b, c0]) => [Math.min(a, b), Math.max(a, b), c0]).sort((p, q) => p[0] - q[0]);
        const segs = [];
        let at = 0;
        for (const [lo, hi, c0] of runs) {
            if (lo > at + 0.002) segs.push([at, lo, DIAGRAM.none]);
            segs.push([Math.max(lo, at), hi, c0]);
            at = Math.max(at, hi);
        }
        if (at < 0.998) segs.push([at, 1, DIAGRAM.none]);
        const stops = segs.map(([lo, hi, c0]) => `<stop offset="${lo.toFixed(4)}" stop-color="${col(c0)}"/><stop offset="${hi.toFixed(4)}" stop-color="${col(c0)}"/>`).join('');
        defs += `<linearGradient id="lin-g-${d}" gradientUnits="userSpaceOnUse" x1="0" y1="${f(y(0))}" x2="0" y2="${f(y(1))}">${stops}</linearGradient>`;
        // Arrows the way it goes, cut out of the line (a mask), so the background shows through and their ends
        // stop exactly at the line's edges.
        const rise = CHEV_SLOPE * (lw / 2 + 1), k = up ? 1 : -1;
        const chevs = MARK.arrows.map((n) => `<path d="M${x - 1} ${f(y(n) + (k * rise) / 2)}L${cx} ${f(y(n) - (k * rise) / 2)}L${x1 + 1} ${f(y(n) + (k * rise) / 2)}"/>`).join('');
        defs += `<mask id="lin-m-${d}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${h}"><rect width="${W}" height="${h}" fill="#fff"/><g fill="none" stroke="#000" stroke-width="2.6" stroke-linejoin="miter">${chevs}</g></mask>`;
        // The carriageway as one shape: a softly rounded tail and a plain point at its end, no wider than the line,
        // at the chevrons' slope (a one-way arrow with no barbs).
        const r = 3, th = CHEV_SLOPE * (lw / 2);
        const tail = up ? y(0) : y(1), base = up ? y(1) : y(0), s = up ? -1 : 1;   // s: the way it goes on screen
        const shape = `M${x} ${f(base)}V${f(tail + s * -r)}Q${x} ${f(tail)} ${x + r} ${f(tail)}H${x1 - r}Q${x1} ${f(tail)} ${x1} ${f(tail + s * -r)}V${f(base)}L${cx} ${f(base + s * th)}Z`;
        svg += `<path d="${shape}" fill="url(#lin-g-${d})" mask="url(#lin-m-${d})" stroke-linejoin="round"/>`;
    }
    svg = `<defs>${defs}</defs>${svg}`;
    // Each clearance beside its checkpoint, on its carriageway's side: To Johor's on the left, To Singapore's on
    // the right, in the order driven.
    const labels = DIR_KEYS.map((d) => {
        const b = lanes[d].b, side = d === 'SG_TO_MY' ? 'l' : 'r', dim = sel.dir !== d;
        if (!b) return `<div class="lin-lab ${side}${dim ? ' dim' : ''}" style="top:${f(y(0.5))}px"><span>No live reading</span></div>`;
        return b.legs.filter((l) => l.checkpoint).map((l) => {
            const m = l.country === 'MY' ? MARK.my : MARK.sg;
            return `<div class="lin-lab ${side}${dim ? ' dim' : ''}" style="top:${f(y((m[0] + m[1]) / 2))}px">
                    <span class="lin-cp">${esc(l.checkpoint)}</span>
                    <b>${esc(l.country)} clearance <em class="lv-${legLevel(l)}">${l.min} min</em></b>
                    <span>${esc(queueText(l, b.known))}</span>${tailText(l, b) ? `<span class="lin-tail">${esc(tailText(l, b))}</span>` : ''}</div>`;
        }).join('');
    }).join('');
    const band = (top, bottom) => `top:${f(top)}px;height:${f(bottom - top)}px`;
    return `
        <div class="lin" style="height:${h}px;--strip:${W}px" role="img" aria-label="${esc(linSummary(c, lanes))}">
            <div class="lin-band my" style="${band(0, y(MARK.border))}"><span><b>Malaysia</b> ${esc(C.shores.MY)}</span></div>
            <div class="lin-band sg" style="${band(y(MARK.border), h)}"><span><b>Singapore</b> ${esc(C.shores.SG)}</span></div>
            <div class="lin-border" style="top:${f(y(MARK.border))}px"><span>Border</span><i></i></div>
            <svg class="lin-strip" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}" aria-hidden="true">${svg}</svg>
            ${labels}
        </div>`;
}

function linSummary(c, lanes) {
    const parts = [`${CROSSINGS[c].name}, Malaysia at the top, Singapore at the bottom.`];
    for (const d of DIR_KEYS) {
        const b = lanes[d].b;
        if (!b) { parts.push(`${DIRS[d].label}: no live reading.`); continue; }
        parts.push(`${DIRS[d].label}, ${fmtDur(b.min)}: ${b.legs.filter((l) => l.checkpoint).map((l) => `${l.country} clearance ${l.min} min, ${queueText(l, b.known).toLowerCase()}${tailText(l, b) ? `, ${tailText(l, b).replace('Tailback', 'tailback')}` : ''}`).join('; ')}.`);
    }
    return parts.join(' ');
}

// ── Your location ─────────────────────────────────────────────────────────────
// One button: off; Locating…; following (solid: the map keeps you in the middle); free (outlined: you dragged
// the map; tap to centre again); blocked (permission refused); away (outside the map's area). A tap while
// following turns it off. The position stays in this page; only the on/off choice is saved (lp.location).
const geoOk = () => !!(window.isSecureContext && navigator.geolocation);
const loc = { on: false, follow: false, watch: null, fix: null, marker: null, blocked: false, first: false, wake: null };

function locClick() {
    if (loc.blocked || !loc.on) return startLocate(true);
    if (!loc.fix) return;
    if (!inBounds(loc.fix)) return stopLocate(true);
    if (loc.follow) return stopLocate(true);
    loc.follow = true;
    renderLoc();
    centre(true);
}

function startLocate(follow) {
    if (!geoOk()) return;
    if (loc.watch != null) navigator.geolocation.clearWatch(loc.watch);
    Object.assign(loc, { on: true, follow, blocked: false, first: follow });
    loc.watch = navigator.geolocation.watchPosition(onFix, onFixError, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
    if (follow) store.set(LOC_KEY, 'on');
    renderLoc();
}

function stopLocate(byUser) {
    if (loc.watch != null) navigator.geolocation.clearWatch(loc.watch);
    Object.assign(loc, { on: false, follow: false, watch: null, fix: null, first: false });
    if (byUser) store.set(LOC_KEY, 'off');
    loc.marker?.remove();
    loc.marker = null;
    map?.getSource('me')?.setData(empty());
    renderLoc();
}

// Turned on before and still allowed: the dot comes back without moving the map.
function resumeLocate() {
    if (loc.on || !geoOk() || store.get(LOC_KEY, 'off') !== 'on' || !navigator.permissions) return;
    navigator.permissions.query({ name: 'geolocation' })
        .then((p) => { if (p.state === 'granted' && ctxRef?.state.tab === 'map') startLocate(false); })
        .catch(() => {});
}

function onFix(pos) {
    const c = pos.coords;
    const moving = c.heading != null && !Number.isNaN(c.heading) && (c.speed || 0) * 3.6 >= MAP.locate.headingKmh;
    loc.fix = { lng: c.longitude, lat: c.latitude, acc: c.accuracy || 0, heading: moving ? c.heading : null };
    showFix();
}

function onFixError(err) {
    if (err.code !== 1) return; // no fix yet or a timeout: the watch keeps trying
    stopLocate(false);
    loc.blocked = true;
    renderLoc();
    setTimeout(() => { loc.blocked = false; renderLoc(); }, 6000);
}

const inBounds = (f) => f.lng >= MAP.bounds[0][0] && f.lng <= MAP.bounds[1][0] && f.lat >= MAP.bounds[0][1] && f.lat <= MAP.bounds[1][1];

function showFix() {
    renderLoc();
    if (!map || !ready || !loc.fix) return;
    const f = loc.fix;
    if (!loc.marker) {
        const el = document.createElement('div');
        el.className = 'map-me';
        el.innerHTML = '<i class="me-cone"></i><i class="me-pulse"></i><i class="me-dot"></i>';
        loc.marker = new window.maplibregl.Marker({ element: el }).setLngLat([f.lng, f.lat]).addTo(map);
    }
    loc.marker.setLngLat([f.lng, f.lat]);
    const el = loc.marker.getElement();
    el.classList.toggle('heading', f.heading != null);
    el.classList.toggle('rough', f.acc > MAP.locate.roughM);
    if (f.heading != null) el.style.setProperty('--h', `${f.heading}deg`);
    map.getSource('me')?.setData(circle([f.lng, f.lat], f.acc));
    if (!inBounds(f)) {
        if (loc.follow || loc.first) toast('You are outside the map (Singapore and 25 km round it).');
        loc.follow = false;
        loc.first = false;
        renderLoc();
        return;
    }
    if (loc.follow) centre(loc.first);
    loc.first = false;
}

function centre(zoomIn) {
    if (!map || !loc.fix) return;
    const z = map.getZoom();
    map.easeTo({ center: [loc.fix.lng, loc.fix.lat], zoom: zoomIn ? Math.max(z, MAP.locate.zoom) : z, duration: zoomIn ? 900 : 600 });
}

// A disc of `m` metres round a point, for the accuracy shading.
function circle([lng, lat], m) {
    const pts = [];
    const dLat = m / 111320, dLng = dLat / Math.cos((lat * Math.PI) / 180);
    for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * 2 * Math.PI;
        pts.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
    }
    return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [pts] } };
}

function renderLoc() {
    const b = rootRef?.querySelector('#map-loc');
    if (!b) return;
    const state = loc.blocked ? 'blocked' : !loc.on ? 'off' : !loc.fix ? 'busy' : !inBounds(loc.fix) ? 'away' : loc.follow ? 'follow' : 'free';
    const text = { off: 'My location', busy: 'Locating…', blocked: 'Location blocked', away: 'Outside the map' }[state] || '';
    const label = {
        off: 'Show my location. It stays on this device.',
        busy: 'Finding your location',
        blocked: 'Location is blocked for this site. Allow it in your browser settings, then tap again.',
        away: 'You are outside the map. Turn location off.',
        free: 'Centre the map on me',
        follow: 'Stop showing my location',
    }[state];
    b.dataset.state = state;
    b.classList.toggle('has-text', !!text);
    b.lastElementChild.textContent = text;
    b.setAttribute('aria-pressed', String(!['off', 'blocked'].includes(state)));
    b.setAttribute('aria-label', label);
    b.title = label;
    keepAwake();
}

// The screen stays on while following, where the browser allows it.
async function keepAwake() {
    const want = loc.on && loc.follow && document.visibilityState === 'visible';
    try {
        if (want && !loc.wake && navigator.wakeLock) {
            loc.wake = await navigator.wakeLock.request('screen');
            loc.wake.addEventListener('release', () => { loc.wake = null; });
        } else if (!want && loc.wake) {
            await loc.wake.release();
            loc.wake = null;
        }
    } catch (_) { /* refused: the screen sleeps as usual */ }
}
document.addEventListener('visibilitychange', keepAwake);
