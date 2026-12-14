// Map: both crossings in the direction picked at the top of the page (the direction chip, ui.js dirSwitch), coloured
// by live traffic: how a driver would call it, from the road's speed against its normal speed, its km/h and the kind
// of road (config TRAFFIC, traffic.js). Only that direction is drawn: a driver going one way has no use
// for the other, and one set of lines reads at a glance. The line sits on the left of its travel, half a line width
// off the road's centre (traffic keeps left), with chevrons the way it goes once zoomed in. A banner per crossing
// gives its minutes; a tap on a banner, a line or a chip opens that crossing's panel: a straight diagram that runs
// left to right the way the trip goes (the country it starts in on the left), with each clearance's minutes and
// queue under its checkpoint. Switching direction redraws the lines, banners and panel; it never moves the map.
//
// The map sits in a card under the page's title, like every other section, and pans and zooms there; a button in
// its corner opens it full screen (Escape, or the same button, brings it back).
//
// The line's colours come from data.js trafficRuns: each piece scored by traffic.js on its share of normal speed,
// km/h and road class (inside a checkpoint, its time against normal), the classic route map's km/h line where there
// is no share (lineRuns: short stretches folded in, short moving gaps filled). The queues follow the
// classic rules (breakdown): the slow line reaching a checkpoint (from the fetcher, on km/h), and each clearance's
// minutes coloured against half the trip's thresholds. Drawn in LinkPulse's
// own light style; the map pans and zooms freely within Singapore and about 25 km round it (MAP.bounds).
import { MAP, CROSSINGS, DIRS, APPROACH_BASE, NETWORK_DRAW } from './config.js';
import { routeGeometry, cameras, trafficRuns, breakdown, approachLayers, mapUpdatedAt } from './data.js';
import { esc, fmtDur, level, slice, pointAt, store, clock, compass } from './util.js';
import { icon, toast, dirSwitch, updated } from './ui.js';
import { niceScale } from './scale.js';

const KEYS = ['woodlands', 'tuas'];
// North first: To Johor goes up the map at both crossings, To Singapore down. (Crossing cores are measured in both.)
const DIR_KEYS = ['SG_TO_MY', 'MY_TO_SG'];
const FIT_PAD = { top: 70, left: 30, right: 30, bottom: 60 };
// Both crossings at once: room above for the banners, which sit over their crossing when zoomed out.
const BOTH_PAD = { top: 90, left: 40, right: 40, bottom: 110 };
// From this width of the map itself (full screen on a computer) the panel sits at the bottom left instead of across
// the bottom (css @container map).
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
// The crossing open in the panel ({ crossing }), or null; its direction is always the page's. full: the map is full
// screen.
let sel = null, full = false;
const dirNow = () => ctxRef.state.dir;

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

// No speed key: the colours read as on Google Maps, which has none. The scale bar takes its place, so the length of a
// queue on the map can be judged by eye.

export function render(root, ctx) {
    ctxRef = ctx;
    rootRef = root;
    if (!root.querySelector('#map')) {
        // The direction chip twice, at the right: in the page's head, and over the map when it is full screen (css
        // shows one).
        root.innerHTML = `
            <div class="page-head map-head"><div><h2 class="page-title">Live map</h2><p class="page-sub page-upd" data-upd-slot></p></div><span data-dir-slot></span></div>
            <div class="map-shell" id="map-shell">
                <div class="map-wrap"><div id="map"></div><div class="map-loading" id="map-loading">Loading map…</div></div>
                <div class="map-top"><div class="map-chips" id="map-chips"></div><span class="map-top-dir" data-dir-slot></span>
                    <button type="button" class="map-expand" id="map-expand"></button></div>
                <div class="map-scale" id="map-scale" role="img" aria-label="Map scale"><div class="sc-lab"><span>0</span><span class="sc-end"></span></div><div class="sc-bar"></div></div>
                <div class="map-float">
                    <button type="button" class="map-loc" id="map-loc" data-state="off" aria-pressed="false">${icon('nav')}<span aria-live="polite"></span></button>
                </div>
                <section class="map-panel" id="map-panel" hidden></section>
            </div>`;
        root.querySelector('#map-loc').addEventListener('click', locClick);
        root.querySelector('#map-expand').addEventListener('click', () => setFull(!full));
        root.querySelector('#map-loc').hidden = !geoOk();
        root.querySelector('#map-panel').addEventListener('click', panelClick);
        renderExpand();
    }
    root.querySelectorAll('[data-dir-slot]').forEach((el) => { el.innerHTML = dirSwitch(ctx.state.dir); });
    root.querySelector('[data-upd-slot]').innerHTML = updated(mapUpdatedAt(ctx.state.dir), `map-${ctx.state.dir}`);
    renderChips(root);
    renderPanel();
    renderLoc();
    if (map && ready) draw(ctx);
}

export function enter(root, ctx) {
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
        // The attribution starts folded to its (i) button, as MapLibre folds it once the map is moved: open, it covers
        // the speed key on a phone-sized card.
        root.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
        // Your location's accuracy, under the routes.
        map.addSource('me', { type: 'geojson', data: empty() });
        map.addLayer({ id: 'me-acc', type: 'fill', source: 'me', paint: { 'fill-color': '#0284c7', 'fill-opacity': 0.12 } });
        map.addLayer({ id: 'me-edge', type: 'line', source: 'me', paint: { 'line-color': '#0284c7', 'line-opacity': 0.35, 'line-width': 1 } });
        addRouteLayers(map);
        renderScale();
        draw(ctxRef, true);
        if (loc.fix) showFix();
        resumeLocate();
    });
    // Zoomed out, the banners sit above their crossing instead of beside it.
    map.on('zoom', () => {
        map.getContainer().parentElement.classList.toggle('near', map.getZoom() >= COUNTRY_MAX_ZOOM);
        const now = map.getZoom() < MAP.detailZoom;
        if (now === far) return;
        far = now;
        map.getContainer().parentElement.classList.toggle('far', far);
        if (ready) placeMarkers();
    });
    far = map.getZoom() < MAP.detailZoom;
    map.getContainer().parentElement.classList.toggle('far', far);
    map.on('move', renderScale);
    map.on('resize', renderScale);
    map.on('dragstart', () => { if (loc.follow) { loc.follow = false; renderLoc(); } });
    // The panel's diagram is drawn to its width.
    let panelW = 0;
    map.on('resize', () => {
        const w = rootRef?.querySelector('#map-panel')?.clientWidth || 0;
        if (sel && w && w !== panelW) { panelW = w; renderPanel(); }
    });
    // A tap on a line opens its crossing with that direction highlighted; a tap off the lines closes the panel.
    // A few pixels' slack for fingers.
    map.on('click', (e) => {
        const { x, y } = e.point;
        const f = map.queryRenderedFeatures([[x - 10, y - 10], [x + 10, y + 10]], { layers: ['speed', 'casing'] })[0];
        if (f?.properties?.c) select(f.properties.c);
        else if (sel) select(null);
    });
    map.on('mouseenter', 'casing', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'casing', () => { map.getCanvas().style.cursor = ''; });
}

// The scale bar follows every frame of a zoom (scale.js niceScale), as on Google Maps: its width changes
// continuously and its distance steps (500 m, 1 km, 2 km) as it runs out of room.
function renderScale() {
    const el = rootRef?.querySelector('#map-scale');
    if (!el || !map) return;
    const y = map.getContainer().clientHeight / 2;
    const metresPerPx = map.unproject([0, y]).distanceTo(map.unproject([100, y])) / 100;
    if (!(metresPerPx > 0)) return;
    const s = niceScale(metresPerPx, MAP.scale.maxPx);
    el.style.setProperty('--w', `${s.px.toFixed(1)}px`);
    if (el.dataset.m === String(s.metres)) return;
    el.dataset.m = String(s.metres);
    el.setAttribute('aria-label', `Map scale: ${s.text}`);
    el.querySelector('.sc-end').textContent = s.text;
}

export function leave() {
    // No GPS while the map is not showing; the choice is kept and resumes on the way back.
    if (loc.on) stopLocate(false);
    sel = null;
    renderPanel();
    setFull(false);
}

// Escape closes the panel first, then the full screen; true when it closed something.
export function escape() {
    if (sel) { select(null); return true; }
    if (full) { setFull(false); return true; }
    return false;
}

// Full screen: the card covers the page (header included) until the button or Escape brings it back. The map keeps
// its place; MapLibre is told its new size once the layout has changed.
function setFull(on) {
    if (on === full) return;
    full = on;
    document.documentElement.classList.toggle('map-full', on);
    renderExpand();
    if (map) requestAnimationFrame(() => map.resize());
    if (sel) requestAnimationFrame(renderPanel);
}

function renderExpand() {
    const b = rootRef?.querySelector('#map-expand');
    if (!b) return;
    const label = full ? 'Leave full screen' : 'Full screen map';
    b.innerHTML = icon(full ? 'collapse' : 'expand');
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', String(full));
    b.title = label;
}

// The map's own width (the card, or the window when full screen): the panel's place depends on it.
const mapWide = () => (rootRef?.querySelector('#map-shell')?.clientWidth || 0) >= WIDE;

const empty = () => ({ type: 'FeatureCollection', features: [] });
const ll = (pts) => pts.map(([a, o]) => [o, a]);
const line = (pts, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: ll(pts) } });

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
    // The road network To Johor (data.js networkLines) shares the overlay: its own white edge (it has no base), each
    // direction of a two-way road moved to the left of its travel (`one`), thinner off the BKE and expressways (`k`).
    // The approach roads' features have neither, so they draw as before.
    const k = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, ['*', a, ['coalesce', ['get', 'k'], 1]], 15, ['*', b, ['coalesce', ['get', 'k'], 1]]];
    const netOff = ['interpolate', ['linear'], ['zoom'], ...NETWORK_DRAW.offsetPx.flatMap(([z, px]) => [z, ['*', -px, ['coalesce', ['get', 'one'], 0]]])];
    m.addLayer({ id: 'approach-edge', type: 'line', source: 'approach', layout: round, paint: { 'line-color': '#ffffff', 'line-width': k(4, 8.5), 'line-offset': netOff } });
    m.addLayer({ id: 'approach', type: 'line', source: 'approach', layout: round, paint: { 'line-color': ['get', 'color'], 'line-width': k(2.5, 6), 'line-offset': netOff } });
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
            paint: { 'icon-opacity': 0.95 },
        });
    }
}

// Both crossings' routes in direction `dir`: the casing, the line in road-speed colours, the halo under the open
// crossing (`open`, a crossing key or null) and the bounds that hold both crossings' cores (both directions, so the
// view does not depend on the direction). Needs MapLibre loaded.
export function routeFeatures(dir, open = null) {
    const casing = [], speed = [], halo = [], arrows = [];
    const bounds = new window.maplibregl.LngLatBounds();
    for (const c of KEYS) {
        const core = coreBounds(c);
        if (core) bounds.extend(core);
        const g = routeGeometry(c, dir);
        if (!g) continue;
        const props = { c, d: dir, z: open === c ? 2 : 1 };
        casing.push(line(g.shape, props));
        arrows.push(...arrowPoints(g.pm, props));
        if (open === c) halo.push(line(g.shape));
        if (!g.latest) continue;
        // Neighbours in the same colour are drawn as one line (trafficRuns joins them), so no round end shows where
        // they meet.
        for (const [from, to, color] of trafficRuns(g)) speed.push(line(slice(g.pm, from, to), { ...props, color }));
    }
    // The roads beside the Woodlands route in this direction (To Johor: the approach roads to the checkpoint; To
    // Singapore: the route's own roads from JB through both checkpoints): the base network, and the traffic colours
    // by the same rules (closed: the slowest colour).
    const layers = approachLayers(dir);
    const fc = (features) => ({ type: 'FeatureCollection', features });
    return {
        casing: fc(casing), speed: fc(speed), halo: fc(halo), arrows: fc(arrows),
        approach: fc(layers.overlay.map((r) => line(r.c, { color: r.color, ...(r.one != null ? { one: r.one, k: r.k } : {}) }))),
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
    const f = routeFeatures(dirNow(), sel?.crossing);
    setRouteData(map, f);
    placeMarkers();
    // Opened on one crossing (#/map/tuas, from the overview's hero): open it.
    if (ctx.state.mapFocus && routeGeometry(ctx.state.mapFocus, ctx.state.dir)) {
        const c = ctx.state.mapFocus;
        ctx.state.mapFocus = null;
        select(c, { instant: !fitted });
        fitted = true;
    } else if ((fit || !fitted) && !f.bounds.isEmpty() && !loc.follow) {
        // Both crossings in view the first time there are routes. Never again on its own: not on a refresh, not
        // when the direction changes.
        map.resize();
        const w = map.getContainer().clientWidth;
        map.fitBounds(f.bounds, { padding: w < WIDE ? BOTH_PAD : { ...BOTH_PAD, left: 200, right: 200 }, duration: 0 });
        fitted = true;
    }
}

// Opens a crossing in the panel, or closes it (null). The map moves to the crossing only when it is a different
// crossing from the one open, or `zoom` asks.
function select(cKey, { zoom, instant = false } = {}) {
    const moved = cKey && (zoom ?? sel?.crossing !== cKey);
    sel = cKey ? { crossing: cKey } : null;
    renderPanel();
    if (map && ready) {
        setRouteData(map, routeFeatures(dirNow(), sel?.crossing));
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

// Room the panel takes over the map: across the bottom of a narrow map, at the bottom left of a wide one.
function panelPad() {
    const p = rootRef?.querySelector('#map-panel');
    const pad = { ...FIT_PAD };
    if (!p || p.hidden) return pad;
    if (mapWide()) pad.left = p.offsetWidth + 40;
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

// The marker's direction, built into it as on a navigation app's heading puck: the white disc runs out to a point
// the way the camera looks, and the point is slate so it reads at a glance. Drawn in a 48 px box round the disc's
// centre and turned to the heading; the camera icon on top stays upright.
const CAM_TIP = 21; // the point's reach from the disc's centre (px)
const camPuck = (h) => `<svg class="cam-puck" viewBox="-24 -24 48 48" style="--h:${h}deg" aria-hidden="true">
    <path class="cam-puck-body" d="M0 -${CAM_TIP} L9.6 -9.6 A13.5 13.5 0 1 1 -9.6 -9.6 Z"/>
    <path class="cam-puck-tip" d="M0 -${CAM_TIP - 2} L5.2 -12.4 A13.5 13.5 0 0 0 -5.2 -12.4 Z"/></svg>`;

function placeMarkers() {
    markers.forEach((m) => m.remove());
    markers = [];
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
    }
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
    // reaching the same way. The open crossing's banner gives way to its panel. Placed by the To Johor route in
    // both directions, so a banner stays put when the direction changes.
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
        el.innerHTML = banner(c, dirNow());
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            select(c, { zoom: true });
        });
        const place = far ? { anchor: west ? 'bottom-right' : 'bottom-left', offset: [west ? 14 : -14, -10] } : { anchor: west ? 'right' : 'left', offset: [west ? -22 : 22, 0] };
        markers.push(new window.maplibregl.Marker({ element: el, ...place }).setLngLat([lon, lat]).addTo(map));
    }
}

// The crossing's name, then the page's direction: an arrow the way it goes, where to (in the direction's colour),
// and its minutes. One button: it opens the panel.
function banner(c, d) {
    const C = CROSSINGS[c], b = breakdown(c, d);
    return `<button type="button" class="q-btn" aria-label="${esc(C.name)}, ${esc(DIRS[d].label)}: ${b ? fmtDur(b.min) : 'no live time'}. Show details.">
            <span class="q-head">${esc(C.short)}${icon('chev-right')}</span>
            <span class="q-dir">${arrow(d)}<span>${esc(DIRS[d].label)}</span><b class="lv-${level(b?.min).key}">${minText(b)}</b></span></button>`;
}

// Small chips under the legend: a tap opens that crossing and moves the map to it.
function renderChips(root) {
    const box = root.querySelector('#map-chips');
    box.innerHTML = KEYS.map((k) => `<button type="button" class="map-chip" data-fly="${k}" aria-label="Show ${esc(CROSSINGS[k].name)}">${esc(CROSSINGS[k].short)}${icon('chev-right')}</button>`).join('');
    box.querySelectorAll('[data-fly]').forEach((b) => b.addEventListener('click', () => select(b.dataset.fly, { zoom: true })));
}

// ── The crossing panel: a straight diagram, left to right ────────────────────
// Positions on the diagram run from 0 (where the route starts, on the left) to 1 (where it ends, on the right), the
// way the trip goes, so it reads as it is driven whichever the direction: To Johor starts in Singapore, To Singapore
// in Malaysia. The border is at the middle, and it splits the panel into two columns, one per country: each
// checkpoint lands on a fixed mark in its country's half whatever its real distance, with room before the first for
// the queue into it; between two marks the line keeps its real proportions.
const MARK = { cp: [[0.24, 0.36], [0.62, 0.74]], border: 0.5 };
// lane: the line's thickness; dot: a checkpoint's dot (at its exit); minRun: a stretch narrower than this (px) on the
// diagram takes its longer neighbour's colour, so no sliver of colour shows; none: a stretch without a reading.
const DIAGRAM = { lane: 10, dot: 14, minRun: 8, none: '#d1d5db' };
// The white chevrons behind the line's point: `gap` px wide, every `step` px. They are filled bands parallel to the point
// (not strokes, whose corners bulge), and the first sits `step - gap` behind the tip, so the point and the chevron
// between the cuts come out exactly the same width.
const ARROW_CUT = { step: 7, gap: 2.25 };

// A clearance's queue (its tail to the checkpoint's exit, data.js colourQueues): the label over the line, and the
// screen-reader text. Under 50 m is no queue.
const queueKm = (l) => `${(l.queueM / 1000).toFixed(1)} km queue`;
const queueText = (l, known) => (!known ? 'Queue not in reading' : l.queueM >= 50 ? queueKm(l) : 'No queue');
// When the second queue reaches the first checkpoint's exit (the classic map's "back to back"): a tailback that
// starts as cars leave the other checkpoint.
const tailText = (l, b) => (b.known && l.back ? `Tailback to ${b.legs[0].country} checkpoint` : '');
// A clearance's minutes take the trip's colours against half its thresholds (a trip has two clearances).
const legLevel = (l) => level(l.min * 2).key;

// One direction on the diagram: its speed runs as [from, to, colour] along the trip (0 to 1), and its breakdown.
function lane(c, d) {
    const g = routeGeometry(c, d), b = breakdown(c, d);
    if (!g || !b) return { b, runs: [], at: (s) => s };
    const zs = [...g.zones].sort((x, y) => x.from - y.from);
    // The route's shares at its start, checkpoints and end, and where each lands on the diagram.
    let xs = [0, 1], ys = [0, 1];
    if (zs.length >= 2) {
        xs = [0, zs[0].from, zs[0].to, zs[1].from, zs[1].to, 1];
        ys = [0, ...MARK.cp[0], ...MARK.cp[1], 1];
    }
    const at = (s) => {
        let i = 1;
        while (i < xs.length - 1 && xs[i] < s) i++;
        const span = xs[i] - xs[i - 1] || 1e-9;
        return ys[i - 1] + ((ys[i] - ys[i - 1]) * (s - xs[i - 1])) / span;
    };
    return { b, at, runs: trafficRuns(g).map(([a, z, color]) => [at(a), at(z), color]) };
}

function panelClick(e) {
    if (sel && e.target.closest('[data-close]')) select(null);
}

// The open crossing in the page's direction: one head row (its name, then the direction in its colour and the
// reading's time; its minutes and the close button at the right), the diagram, and the speed key. Everything sits on
// the panel itself, with no boxes inside it. The direction chip at the top of the page switches it.
function renderPanel() {
    const p = rootRef?.querySelector('#map-panel');
    if (!p) return;
    rootRef.classList.toggle('panel-open', !!sel);
    if (!sel) { p.hidden = true; p.innerHTML = ''; return; }
    const c = sel.crossing, C = CROSSINGS[c], d = dirNow();
    const ln = lane(c, d), b = ln.b;
    p.hidden = false;
    // The diagram is drawn to the panel's inner width (it has fixed-size chevrons and points, so it is not scaled).
    const cs = getComputedStyle(p);
    const width = Math.max(240, p.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) || 330;
    p.setAttribute('aria-label', `${C.name}, ${DIRS[d].label}`);
    p.innerHTML = `
        <div class="mp-top">
            <div class="mp-what"><h2>${esc(C.name)}</h2>
                <p><span class="mp-dir-to">${arrow(d)}${esc(DIRS[d].label)}</span><span class="mp-at">· ${b?.at ? esc(clock(b.at)) : 'No live reading'}</span></p></div>
            <b class="mp-min lv-${level(b?.min).key}">${minText(b)}</b>
            <button type="button" class="mp-close" data-close aria-label="Close">${icon('x')}</button>
        </div>
        ${diagram(c, d, ln, width)}`;
    // The panel's height changes the map's free area: keep the attribution above it.
    rootRef.style.setProperty('--panel-h', `${mapWide() ? 0 : p.offsetHeight}px`);
}

// The diagram, `width` px wide, as two columns split by the border at the middle (a dashed line down the whole
// diagram): the country the trip starts in on the left, the other on the right. Each column holds its country's name
// above the line and its clearance under it (what it is, the minutes as the largest text, the checkpoint's name), all
// left-aligned to the column's edge. Across both runs the line: one continuous stroke in the map's road-speed colours,
// drawn as one arrow (a notched tail, a point, and white chevrons cut in behind the point). Each checkpoint is a dot at its exit, where its wait ends; its queue
// counts back from there, through the checkpoint, to the tail, and is drawn over the line: a thin bracket from the
// tail to the dot, with its length right-aligned to the dot ("1.8 km queue", or "No queue").
function diagram(c, d, ln, width) {
    const { lane: lw, dot } = DIAGRAM;
    const C = CROSSINGS[c], up = d === 'SG_TO_MY';
    const pad = 2, track = width - 2 * pad, x = (t) => pad + t * track;
    // The bracket's top (yQ), its ticks reaching 4 px down, then the line (centre yL).
    const yQ = 1, yL = yQ + 4 + 3 + lw / 2, H = yL + dot / 2 + 1;
    const f = (v) => v.toFixed(1);
    const x0 = x(0), x1 = x(1), lt = yL - lw / 2, lb = yL + lw / 2;
    // The colours as one gradient with hard stops; a stretch without a reading is grey. A stretch narrower than
    // minRun px takes its longer neighbour's colour, then neighbours of one colour join.
    const runs = ln.runs.map(([a, b, c0]) => [Math.min(a, b), Math.max(a, b), c0]).sort((p, q) => p[0] - q[0]);
    let segs = [];
    let at = 0;
    for (const [lo, hi, c0] of runs) {
        if (lo > at + 0.002) segs.push([at, lo, DIAGRAM.none]);
        segs.push([Math.max(lo, at), hi, c0]);
        at = Math.max(at, hi);
    }
    if (at < 0.998) segs.push([at, 1, DIAGRAM.none]);
    const short = (sg) => (sg[1] - sg[0]) * track < DIAGRAM.minRun;
    for (;;) {
        let k = -1;
        segs.forEach((sg, i) => { if (segs.length > 1 && short(sg) && (k < 0 || sg[1] - sg[0] < segs[k][1] - segs[k][0])) k = i; });
        if (k < 0) break;
        const nb = k === 0 ? 1 : k === segs.length - 1 ? k - 1 : (segs[k - 1][1] - segs[k - 1][0] >= segs[k + 1][1] - segs[k + 1][0] ? k - 1 : k + 1);
        segs[k][2] = segs[nb][2];
        segs = segs.reduce((out, sg) => {
            const last = out.at(-1);
            if (last && last[2] === sg[2]) last[1] = sg[1]; else out.push([...sg]);
            return out;
        }, []);
    }
    const stops = segs.map(([lo, hi, c0]) => `<stop offset="${lo.toFixed(4)}" stop-color="${c0}"/><stop offset="${hi.toFixed(4)}" stop-color="${c0}"/>`).join('');
    // The line as one arrow, so the way it runs shows before anything is read: a notch cut into the start (an arrow's
    // tail) and a point at the end, both at the map arrows' slope and no wider than the line, with white chevrons cut
    // across it just behind the point, parallel to it (as on the map's lines), clipped to the line.
    const th = CHEV_SLOPE * (lw / 2), xb = x1 - th;
    const shape = `M${f(x0)} ${lt}H${f(xb)}L${f(x1)} ${yL}L${f(xb)} ${lb}H${f(x0)}L${f(x0 + th)} ${yL}Z`;
    const { step, gap } = ARROW_CUT;
    const run = th / (lw / 2), e = 2; // the arms' slope (x per y), and how far a cut runs past the line's edges (clipped)
    const cuts = [0, 1].map((k) => {
        const o = step - gap + k * step; // front edge of cut k, behind the tip
        const arm = (dx) => `M${f(xb - dx - e * run)} ${lt - e}L${f(x1 - dx)} ${yL}L${f(xb - dx - e * run)} ${lb + e}`;
        const front = arm(o), back = arm(o + gap).slice(1).split('L').reverse().join('L');
        return `<path class="lin-cut" d="${front}L${back}Z"/>`;
    }).join('');
    const exitX = (i) => x(MARK.cp[i][1]);
    const dots = MARK.cp.map((_, i) => `<circle class="lin-dot" cx="${f(exitX(i))}" cy="${yL}" r="${dot / 2 - 1.25}"/>`).join('');
    // Each queue: a bracket from its tail to the checkpoint's dot (left out under 6 px wide), and its length over it.
    const b = ln.b;
    const legs = b ? b.legs.filter((l) => l.checkpoint).slice(0, MARK.cp.length) : [];
    const brackets = legs.map((l, i) => {
        if (!b.known || !l.queue || l.queueM < 50) return '';
        const qa = x(ln.at(l.queue.from)), qz = exitX(i);
        if (qz - qa < 6) return '';
        return `<path class="lin-qb" d="M${f(qa)} ${f(yQ + 4)}V${f(yQ)}H${f(qz)}V${f(yQ + 4)}"/>`;
    }).join('');
    const svg = `<defs><linearGradient id="lin-g" gradientUnits="userSpaceOnUse" x1="${f(x0)}" y1="0" x2="${f(x1)}" y2="0">${stops}</linearGradient></defs>
        <clipPath id="lin-clip"><path d="${shape}"/></clipPath>
        <path d="${shape}" fill="url(#lin-g)"/><g clip-path="url(#lin-clip)">${cuts}</g>${brackets}${dots}`;
    // The columns: the border's place, and whether the shore's name fits beside the country's.
    const xB = x(MARK.border), roomy = xB - x0 >= 140;
    const [from, to] = up ? ['SG', 'MY'] : ['MY', 'SG'];
    const NAME = { SG: 'Singapore', MY: 'Malaysia' };
    const country = (k, col) => `<span class="lin-country ${col}"><b>${NAME[k]}</b>${roomy ? ` ${esc(C.shores[k])}` : ''}</span>`;
    // A queue's length over the line, right-aligned to its dot and kept from starting before its column (a label too
    // long for that room starts at the column's edge and runs on past the dot).
    const qLabel = (l, i) => {
        const start = i ? xB + 12 : x0;
        return `<span class="lin-qk${l.queueM >= 50 ? '' : ' none'}" style="left:${f(start)}px;width:${f(exitX(i) - start)}px">${esc(queueText(l, true))}</span>`;
    };
    const qLabels = b?.known ? legs.map(qLabel).join('') : '';
    const lab = (l, i) => `<div class="lin-lab ${i ? 'c2' : 'c1'}">
            <span class="lin-k">${esc(l.country)} clearance</span>
            <b class="lin-v lv-${legLevel(l)}">${l.min} min</b>
            ${b.known ? '' : '<span class="lin-q">Queue not in reading</span>'}
            ${tailText(l, b) ? `<span class="lin-tail">${esc(tailText(l, b))}</span>` : ''}
            <span class="lin-cp">${esc(l.checkpoint)}</span></div>`;
    const labels = legs.length ? legs.map(lab).join('') : '<div class="lin-lab lin-none"><span class="lin-q">No live reading</span></div>';
    return `
        <div class="lin" style="--c1:${f(xB)}px" role="img" aria-label="${esc(linSummary(c, d, b))}">
            <i class="lin-border" aria-hidden="true"></i>
            ${country(from, 'c1')}${country(to, 'c2')}
            <div class="lin-track${qLabels ? '' : ' bare'}" aria-hidden="true">${qLabels}
                <svg class="lin-svg" width="${width}" height="${H}" viewBox="0 0 ${width} ${H}">${svg}</svg></div>
            ${labels}
        </div>`;
}

function linSummary(c, d, b) {
    const head = `${CROSSINGS[c].name}, ${DIRS[d].label}, left to right from ${d === 'SG_TO_MY' ? 'Singapore to Malaysia' : 'Malaysia to Singapore'}.`;
    if (!b) return `${head} No live reading.`;
    return `${head} ${fmtDur(b.min)}: ${b.legs.filter((l) => l.checkpoint).map((l) => `${l.country} clearance ${l.min} min, ${queueText(l, b.known).toLowerCase()}${tailText(l, b) ? `, ${tailText(l, b).replace('Tailback', 'tailback')}` : ''}`).join('; ')}.`;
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
    // A round icon button, as on every maps app; words only while it is working or cannot (the label says the rest).
    const text = { busy: 'Locating…', blocked: 'Location blocked', away: 'Outside the map' }[state] || '';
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
