// Map: both crossings' TomTom routes coloured by live speed, the crossing minutes,
// and LTA camera pins. MapLibre is loaded the first time this tab opens.
import { MAP, SPEED } from './config.js';
import { recommend, routeGeometry, cameras } from './data.js';
import { esc, fmtDur, level, slice, pointAt, speedColor } from './util.js';
import { icon } from './ui.js';

const FIT_PAD = { top: 60, left: 40, right: 40, bottom: 190 };
let map = null, loading = null, ready = false, ctxRef = null, markers = [], lastDir = null;

function loadLib() {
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
        s.onerror = () => reject(new Error('MapLibre failed to load'));
        document.head.appendChild(s);
    });
    return loading;
}

export function render(root, ctx) {
    ctxRef = ctx;
    if (!root.querySelector('#map')) {
        root.innerHTML = `
            <div class="map-wrap"><div id="map"></div><div class="map-loading" id="map-loading">Loading map…</div></div>
            <div class="map-float">
                <div class="map-legend">${SPEED.slice().reverse().map((s, i, a) => `<span><i style="background:${s.color}"></i>${i === 0 ? '<10' : i === a.length - 1 ? '30+' : `${s.min}–${a[i + 1].min}`}</span>`).join('')}<span>km/h</span></div>
                <div class="map-chips" id="map-chips"></div>
            </div>`;
    }
    renderChips(root, ctx);
    if (map && ready) draw(ctx);
}

export async function enter(root, ctx) {
    render(root, ctx);
    if (map) { map.resize(); return; }
    try {
        await loadLib();
    } catch (e) {
        root.querySelector('#map-loading').textContent = 'The map could not load. Check your connection.';
        return;
    }
    map = new window.maplibregl.Map({
        container: 'map',
        style: MAP.style,
        center: [103.71, 1.40],
        zoom: 10.6,
        attributionControl: { compact: true },
        pitchWithRotate: false,
        dragRotate: false,
    });
    map.touchZoomRotate.disableRotation();
    map.on('load', () => {
        ready = true;
        root.querySelector('#map-loading')?.remove();
        map.addSource('casing', { type: 'geojson', data: empty() });
        map.addSource('speed', { type: 'geojson', data: empty() });
        map.addLayer({ id: 'casing', type: 'line', source: 'casing', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 9, 15, 16] } });
        map.addLayer({ id: 'speed', type: 'line', source: 'speed', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5.5, 15, 10] } });
        draw(ctxRef, true);
    });
}

const empty = () => ({ type: 'FeatureCollection', features: [] });

function draw(ctx, fit = false) {
    const dir = ctx.state.dir;
    const casing = [], speed = [];
    const bounds = new window.maplibregl.LngLatBounds();
    for (const cKey of ['woodlands', 'tuas']) {
        const g = routeGeometry(cKey, dir);
        if (!g) continue;
        const ll = (pts) => pts.map(([a, o]) => [o, a]);
        casing.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ll(g.shape) } });
        g.shape.forEach(([a, o]) => bounds.extend([o, a]));
        for (const [from, to, kmh] of g.latest?.segs || []) {
            if (to - from <= 0) continue;
            speed.push({ type: 'Feature', properties: { color: speedColor(kmh) }, geometry: { type: 'LineString', coordinates: ll(slice(g.pm, from, to)) } });
        }
    }
    map.getSource('casing').setData({ type: 'FeatureCollection', features: casing });
    map.getSource('speed').setData({ type: 'FeatureCollection', features: speed });
    placeMarkers(ctx);
    if ((fit || lastDir !== dir) && !bounds.isEmpty()) {
        map.resize();
        map.fitBounds(bounds, { padding: FIT_PAD, duration: fit ? 0 : 600 });
    }
    lastDir = dir;
}

function placeMarkers(ctx) {
    markers.forEach((m) => m.remove());
    markers = [];
    const rec = recommend(ctx.state.dir);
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
    for (const c of [rec.w, rec.t]) {
        const g = routeGeometry(c.key, ctx.state.dir);
        const zone = g?.zones?.find((z) => /Checkpoint/.test(z.name)) || g?.zones?.[0];
        if (!zone) continue;
        const [lat, lon] = pointAt(g.pm, (zone.from + zone.to) / 2);
        const el = document.createElement('div');
        el.className = `map-label lv-${level(c.now).key}`;
        el.innerHTML = `${esc(c.short)} <span>${c.now != null ? fmtDur(c.now) : '—'}</span>`;
        el.style.zIndex = '2';
        markers.push(new window.maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -10] }).setLngLat([lon, lat]).addTo(map));
    }
}

function renderChips(root, ctx) {
    const rec = recommend(ctx.state.dir);
    const chip = (c) => {
        const lv = level(c.now);
        const best = rec.best === c && !rec.same && rec.diff != null;
        const q = c.queueM >= 100 ? `${(c.queueM / 1000).toFixed(1)} km queue` : c.trend.text;
        return `<button type="button" class="map-chip lv-${lv.key} ${best ? 'best' : ''}" data-fly="${c.key}">
            <div class="n">${esc(c.short)}</div><div class="m">${c.now != null ? fmtDur(c.now) : '—'}</div><div class="q">${esc(q)}</div></button>`;
    };
    const box = root.querySelector('#map-chips');
    box.innerHTML = chip(rec.w) + chip(rec.t);
    box.querySelectorAll('[data-fly]').forEach((b) => b.addEventListener('click', () => {
        const g = routeGeometry(b.dataset.fly, ctx.state.dir);
        if (!map || !g) return;
        const bounds = new window.maplibregl.LngLatBounds();
        g.shape.forEach(([a, o]) => bounds.extend([o, a]));
        map.fitBounds(bounds, { padding: FIT_PAD, duration: 700 });
    }));
}
