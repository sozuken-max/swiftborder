// Map: both crossings' routes in the chosen direction, coloured by live road speed, with a queue breakdown card
// per crossing, LTA camera pins and the user's location. MapLibre is loaded the first time this tab opens.
//
// The line and the queues follow the classic route map's rules (data.js lineRuns, breakdown): short stretches
// folded in, short moving gaps filled, the queue being the slow line reaching a checkpoint (from the fetcher), the
// same speed scale, and each clearance's minutes coloured against half the trip's thresholds. Drawn in LinkPulse's
// own light style; the map pans and zooms freely within Singapore and about 25 km round it (MAP.bounds).
import { MAP, SPEED, CROSSINGS, APPROACH_BASE } from './config.js';
import { recommend, routeGeometry, cameras, lineRuns, breakdown, approachLayers } from './data.js';
import { esc, fmtDur, level, slice, pointAt, speedColor, store } from './util.js';
import { icon, toast } from './ui.js';

const FIT_PAD = { top: 70, left: 30, right: 30, bottom: 150 };
// Both crossings at once: room above for the small queue cards, which sit over their crossing when zoomed out.
const BOTH_PAD = { top: 110, left: 50, right: 50, bottom: 150 };
const LOC_KEY = 'lp.location';
let map = null, loading = null, ready = false, ctxRef = null, markers = [], lastDir = null, rootRef = null, fitted = false, far = null;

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

export function render(root, ctx) {
    ctxRef = ctx;
    rootRef = root;
    if (!root.querySelector('#map')) {
        root.innerHTML = `
            <div class="map-wrap"><div id="map"></div><div class="map-loading" id="map-loading">Loading map…</div></div>
            <button type="button" class="map-close" id="map-close" aria-label="Close the map" title="Close the map">${icon('x')}</button>
            <div class="map-float">
                <div class="map-float-l">
                    <div class="map-legend" aria-label="Colour is road speed">${SPEED.filter((s) => s.label).map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('')}<span>km/h</span></div>
                    <div class="map-chips" id="map-chips"></div>
                </div>
                <button type="button" class="map-loc" id="map-loc" data-state="off" aria-pressed="false">${icon('nav')}<span aria-live="polite"></span></button>
            </div>`;
        root.querySelector('#map-loc').addEventListener('click', locClick);
        root.querySelector('#map-close').addEventListener('click', () => ctxRef.back());
        root.querySelector('#map-loc').hidden = !geoOk();
    }
    renderChips(root, ctx);
    renderLoc();
    if (map && ready) draw(ctx);
}

export async function enter(root, ctx) {
    if (map) { map.resize(); render(root, ctx); resumeLocate(); return; }
    render(root, ctx);
    try {
        await loadLib();
    } catch (e) {
        root.querySelector('#map-loading').textContent = 'The map could not load. Check your connection.';
        return;
    }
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
    // Zoomed out, the queue cards shrink to the crossing and its minutes and sit above it.
    map.on('zoom', () => {
        const now = map.getZoom() < MAP.detailZoom;
        if (now === far) return;
        far = now;
        map.getContainer().parentElement.classList.toggle('far', far);
        if (ready) placeMarkers(ctxRef);
    });
    far = map.getZoom() < MAP.detailZoom;
    map.getContainer().parentElement.classList.toggle('far', far);
    map.on('dragstart', () => { if (loc.follow) { loc.follow = false; renderLoc(); } });
}

export function leave() {
    // No GPS while the map is not showing; the choice is kept and resumes on the way back.
    if (loc.on) stopLocate(false);
}

const empty = () => ({ type: 'FeatureCollection', features: [] });
const ll = (pts) => pts.map(([a, o]) => [o, a]);

// The white casing and the speed-coloured line, empty until routeFeatures fills them. Shared with the
// overview's map preview.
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
    m.addSource('casing', { type: 'geojson', data: empty() });
    m.addSource('speed', { type: 'geojson', data: empty() });
    m.addLayer({ id: 'casing', type: 'line', source: 'casing', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 9, 15, 16] } });
    m.addLayer({ id: 'speed', type: 'line', source: 'speed', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5.5, 15, 10] } });
}

// Both crossings' routes in one direction: the casing, the line in road-speed colours and the bounds that hold
// both crossings' cores. Needs MapLibre loaded.
export function routeFeatures(dir) {
    const casing = [], speed = [];
    const bounds = new window.maplibregl.LngLatBounds();
    for (const cKey of ['woodlands', 'tuas']) {
        const g = routeGeometry(cKey, dir);
        if (!g) continue;
        casing.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ll(g.shape) } });
        const core = coreBounds(cKey, dir);
        if (core) bounds.extend(core);
        if (!g.latest) continue;
        // Neighbours in the same colour are drawn as one line, so no round end shows where they meet.
        const runs = [];
        for (const [from, to, kmh] of lineRuns(g.latest, g.zones)) {
            const color = speedColor(kmh), last = runs.at(-1);
            if (last && last.color === color) last.to = to; else runs.push({ from, to, color });
        }
        for (const r of runs) speed.push({ type: 'Feature', properties: { color: r.color }, geometry: { type: 'LineString', coordinates: ll(slice(g.pm, r.from, r.to)) } });
    }
    // The approach roads: the base network, and the traffic colours on the same km/h scale (closed: stopped colour).
    const layers = approachLayers(dir, speedColor);
    const line = (c, props = {}) => ({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: ll(c) } });
    const approachBase = layers.base.map((c) => line(c));
    const approach = layers.overlay.map((r) => line(r.c, { color: r.band }));
    return { casing: { type: 'FeatureCollection', features: casing }, speed: { type: 'FeatureCollection', features: speed }, approach: { type: 'FeatureCollection', features: approach }, approachBase: { type: 'FeatureCollection', features: approachBase }, bounds };
}

function draw(ctx, fit = false) {
    const dir = ctx.state.dir;
    const { casing, speed, approach, approachBase, bounds } = routeFeatures(dir);
    map.getSource('casing').setData(casing);
    map.getSource('speed').setData(speed);
    map.getSource('approach-base').setData(approachBase);
    map.getSource('approach').setData(approach);
    placeMarkers(ctx);
    // Opened on one crossing (#/map/tuas, from the overview's rows): zoom to it once its route is in.
    if (ctx.state.mapFocus && flyTo(ctx.state.mapFocus, !fitted)) {
        ctx.state.mapFocus = null;
        fitted = true;
    } else if ((fit || !fitted || lastDir !== dir) && !bounds.isEmpty() && !loc.follow) {
        // Both crossings in view the first time there are routes, and when the direction changes.
        map.resize();
        map.fitBounds(bounds, { padding: innerWidth < 500 ? BOTH_PAD : { ...BOTH_PAD, left: 200, right: 200 }, duration: fitted ? 600 : 0 });
        fitted = true;
    }
    lastDir = dir;
}

// The crossing's core: from 600 m before its first checkpoint to its last checkpoint's exit (as the classic tile).
function coreBounds(cKey, dir) {
    const g = routeGeometry(cKey, dir);
    if (!g) return null;
    const zs = g.zones;
    const len = g.latest?.distanceM || 7000;
    const from = zs.length ? Math.max(0, Math.min(...zs.map((z) => z.from)) - 600 / len) : 0;
    const to = zs.length ? Math.max(...zs.map((z) => z.to)) : 1;
    const b = new window.maplibregl.LngLatBounds();
    slice(g.pm, from, to).forEach(([a, o]) => b.extend([o, a]));
    return b;
}
function flyTo(cKey, instant = false) {
    const b = map && coreBounds(cKey, ctxRef.state.dir);
    if (!b || b.isEmpty()) return false;
    if (loc.follow) { loc.follow = false; renderLoc(); }
    map.resize();
    map.fitBounds(b, { padding: FIT_PAD, duration: instant ? 0 : 700, maxZoom: 15 });
    return true;
}

function placeMarkers(ctx) {
    markers.forEach((m) => m.remove());
    markers = [];
    const dir = ctx.state.dir;
    const rec = recommend(dir);
    for (const cam of [...cameras('woodlands'), ...cameras('tuas')]) {
        if (cam.lat == null) continue;
        const el = document.createElement('button');
        el.type = 'button';
        el.className = 'map-cam';
        el.setAttribute('aria-label', `Camera ${cam.id}, ${cam.label}`);
        el.innerHTML = icon('camera');
        el.addEventListener('click', (e) => { e.stopPropagation(); ctx.viewCamera(cam.id); });
        markers.push(new window.maplibregl.Marker({ element: el }).setLngLat([cam.lon, cam.lat]).addTo(map));
    }
    // A queue card per crossing, on the road between its checkpoints, on the side facing the other crossing
    // (Woodlands' to the west, Tuas' to the east), so both sit over the Straits rather than off the screen; zoomed
    // out, a small card above it, reaching the same way.
    for (const c of [rec.w, rec.t]) {
        const b = breakdown(c.key, dir);
        const g = routeGeometry(c.key, dir);
        if (!g?.zones.length) continue;
        const zs = [...g.zones].sort((a, b) => a.from - b.from);
        const at = zs.length > 1 ? (zs[0].to + zs[1].from) / 2 : (zs[0].from + zs[0].to) / 2;
        const [lat, lon] = pointAt(g.pm, at);
        const west = c.key === 'woodlands';
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `map-q lv-${level(b?.min).key}`;
        el.innerHTML = queueCard(c, b);
        el.setAttribute('aria-label', queueLabel(c, b));
        el.addEventListener('click', (e) => { e.stopPropagation(); flyTo(c.key); });
        const place = far ? { anchor: west ? 'bottom-right' : 'bottom-left', offset: [west ? 14 : -14, -10] } : { anchor: west ? 'right' : 'left', offset: [west ? -16 : 16, 0] };
        markers.push(new window.maplibregl.Marker({ element: el, ...place }).setLngLat([lon, lat]).addTo(map));
    }
}

// A clearance's queue in a word or two, as on the classic map.
const queueText = (l, known) => (!known ? 'Queue not in reading' : !l.queueM ? 'No queue' : `${l.back ? 'Back to back' : 'Queue'} ${(l.queueM / 1000).toFixed(1)} km`);
// A clearance's minutes take the trip's colours against half its thresholds (a trip has two clearances).
const legLevel = (l) => level(l.min * 2).key;

// The map's minutes are all the route reading's (TomTom), as on the classic map: the card's total and its two
// clearances, which add up to it. Woodlands' total can differ from the overview's (data.js breakdown).
function queueCard(c, b) {
    const head = `<span class="q-head"><b>${esc(c.short)}</b><span class="q-min lv-${level(b?.min).key}">${b ? fmtDur(b.min) : '—'}</span></span>`;
    if (!b) return head;
    return head + b.legs.map((l) => `<span class="q-row"><i>${esc(l.country)}</i><span>${esc(queueText(l, b.known))}</span><b class="lv-${legLevel(l)}">${l.min} min</b></span>`).join('');
}
function queueLabel(c, b) {
    const parts = [`${c.name}: ${b ? fmtDur(b.min) : 'no live time'}`];
    if (b) for (const l of b.legs) parts.push(`${l.country} clearance ${queueText(l, b.known).toLowerCase()}, ${l.min} min`);
    return `${parts.join('. ')}. Zoom to it.`;
}

// Small chips under the legend: each crossing's minutes, the same as its card; a tap zooms to it.
function renderChips(root, ctx) {
    const dir = ctx.state.dir;
    const t = { woodlands: breakdown('woodlands', dir), tuas: breakdown('tuas', dir) };
    const chip = (key) => `<button type="button" class="map-chip" data-fly="${key}" aria-label="Zoom to ${esc(CROSSINGS[key].name)}">
            ${esc(CROSSINGS[key].short)} <b class="lv-${level(t[key]?.min).key}">${t[key] ? fmtDur(t[key].min, { compact: true }) : '—'}</b></button>`;
    const box = root.querySelector('#map-chips');
    box.innerHTML = chip('woodlands') + chip('tuas');
    box.querySelectorAll('[data-fly]').forEach((b) => b.addEventListener('click', () => flyTo(b.dataset.fly)));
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
