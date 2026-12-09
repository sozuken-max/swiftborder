// Live route maps on the summary view: one tile per crossing (Woodlands, Tuas), each showing both directions
// coloured by TomTom's live speed. A tile is a still, locked map; clicking it ("#map/woodlands", "#map/tuas")
// expands it to the full window, where it can be zoomed and panned (never outside its routes) and the last few
// hours played back.
//
// Each direction is drawn as a few sections cut at its checkpoints: the road before the first checkpoint, the
// first checkpoint, the road between, the second checkpoint, the road after. A road that ends at a checkpoint
// gets at most two colours: the queue that ends at the checkpoint and the moving traffic behind it. A checkpoint
// and the road after the last one get one colour each. A banner on each line names its direction and trip time;
// clicking one on the open map greys out the other direction.
//
// Data: route-map-tomtom.json, written by gmapfetcher every run (services/gmapfetcher/routemap.js): per route the
// newest route line, its checkpoints as shares of the route, and every reading of the last ROUTE_MAP_HOURS.
// Base map: OpenFreeMap vector tiles (OpenStreetMap data, no key), drawn by MapLibre GL in a dark style of our own.
// Loaded after app.js and uses its congestionLevel() for the minutes, so colours match the summary cards.

(() => {
    'use strict';

    const ROUTE_MAP_API = 'https://storage.googleapis.com/swiftborder-public/route-map-tomtom.json';
    const TILES = 'https://tiles.openfreemap.org/planet';
    const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

    // ── Settings ────────────────────────────────────────────────────────────
    const CFG = {
        // How far back the expanded map plays. The snapshot holds ROUTE_MAP_HOURS (gmapfetcher, default 3);
        // raising this needs that raised too.
        playbackHours: 3,
        refreshMs: 300000,          // the snapshot is rewritten every 20 min; check every 5
        playStepMs: 900,
        marginM: 300,               // the furthest view shows this much around the routes, and no more
        edgePadPx: 14,              // room between the routes and the header or footer
        sidePx: 16,
        maxZoom: 18,
        // Colours: four states. On a road into a checkpoint the moving traffic is only ever green or yellow and
        // only the queue (CFG.queue) is red or maroon, so red always has a "Queue" label. The road after the last
        // checkpoint has no queue rule and uses the whole road scale; a checkpoint uses its own, slower scale.
        // Speeds are a part's average (its length over its time). Maroon is drawn but not in the legend.
        colours: { moving: '#22c98a', slow: '#f3c445', queue: '#d01c36', standstill: '#7a0a1c' },
        roadKmh: { moving: 40, standstill: 5 },              // green from 40; under 5 maroon; slow/queue by CFG.queue
        checkpointKmh: { moving: 10, slow: 5, standstill: 2 }, // green from 10, yellow 5-10, red 2-5, maroon under 2
        // Queue rules, for a road that ends at a checkpoint: `approach` is the road before the first checkpoint,
        // `between` the road from the first checkpoint to the second (the Causeway, the Second Link). The queue is
        // the run of TomTom stretches slower than `kmh` that ends at the checkpoint; a faster gap up to `gapM` long
        // inside it stays part of it; a queue shorter than `minM` is not drawn. A queue that fills `backToBack` of
        // its road or more is "back to back": on `between`, it reaches back to the first checkpoint, so a wait
        // there is likely tail-back from the second. A display rule, not a measured queue (docs/findings.md).
        queue: {
            approach: { kmh: 25, gapM: 200, minM: 100 },
            between: { kmh: 25, gapM: 200, minM: 100 },
            backToBack: 0.9,
        },
        bannerAt: [0.15, 0.25, 0.08, 0.35, 0.45, 0.55], // shares of the route tried for its banner, first that fits
        minLabelM: 150,             // parts shorter than this get no label
        detailLabelsAbove: 1.5,     // zoom levels above the fitted view before checkpoint labels show
        dimColour: '#56606a',       // the other direction while one is in focus
        readingMaxAgeMin: 30,       // a frame shows a route's newest reading up to this old
    };

    const CROSSINGS = {
        woodlands: { name: 'Woodlands Causeway', routes: ['mandai_to_shell_jb', 'jb_to_woodlands'] },
        tuas: { name: 'Tuas Second Link', routes: ['tuas_sg_to_my', 'tuas_my_to_sg'] },
    };
    // Colours match --dir-sg / --dir-jb in style.css and DIRECTIONS in app.js. `side` puts labels on the side of
    // the route's own carriageway (traffic keeps left in both countries).
    const DIRS = {
        SG_TO_MY: { label: 'To Johor', color: '#5b9dff', side: 1 },
        MY_TO_SG: { label: 'To Singapore', color: '#c58aff', side: -1 },
    };

    const tiles = {};          // crossing key -> state
    let snapshot = null;       // last route-map JSON
    let loadError = null;

    // ── Small helpers ───────────────────────────────────────────────────────
    const el = (tag, cls, text) => {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    };
    const parseT = (t) => Date.parse(`${t}:00+08:00`); // snapshot times are SGT wall clock, "YYYY-MM-DDTHH:MM"
    const clockOf = (t) => {
        const d = new Date(parseT(t));
        return d.toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Singapore' });
    };
    const agoText = (min) => (min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ${min % 60} min ago`);
    const level = (mins) => (typeof congestionLevel === 'function' ? congestionLevel(mins).cls : 'nodata');

    function metres(a, b) { // [lat, lng] pairs
        const r = Math.PI / 180;
        const h = Math.sin(((b[0] - a[0]) * r) / 2) ** 2 +
            Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2;
        return 2 * 6371000 * Math.asin(Math.sqrt(h));
    }

    // Route line helpers: cumulative metres, the line between two shares, the point at one share.
    function prepLine(route) {
        const cum = [0];
        for (let k = 1; k < route.shape.length; k++) cum.push(cum[k - 1] + metres(route.shape[k - 1], route.shape[k]));
        route.cum = cum;
        route.len = cum[cum.length - 1];
    }
    function pointAt(route, f) {
        const d = Math.max(0, Math.min(1, f)) * route.len;
        const { cum, shape } = route;
        let k = 1;
        while (k < cum.length - 1 && cum[k] < d) k++;
        const span = cum[k] - cum[k - 1] || 1;
        const t = Math.max(0, Math.min(1, (d - cum[k - 1]) / span));
        const a = shape[k - 1];
        const b = shape[k];
        return [a[1] + t * (b[1] - a[1]), a[0] + t * (b[0] - a[0])]; // [lng, lat]
    }
    function slice(route, f0, f1) {
        const d0 = f0 * route.len;
        const d1 = f1 * route.len;
        const out = [pointAt(route, f0)];
        for (let k = 0; k < route.shape.length; k++) {
            if (route.cum[k] > d0 && route.cum[k] < d1) out.push([route.shape[k][1], route.shape[k][0]]);
        }
        out.push(pointAt(route, f1));
        return out;
    }
    // Bearing of the line at a share, degrees clockwise from north.
    function bearingAt(route, f) {
        const [x0, y0] = pointAt(route, Math.max(0, f - 0.01));
        const [x1, y1] = pointAt(route, Math.min(1, f + 0.01));
        return (Math.atan2((x1 - x0) * Math.cos((y0 * Math.PI) / 180), y1 - y0) * 180) / Math.PI;
    }
    // A marker beside the line on its left, the side its own carriageway is drawn on (traffic keeps left).
    // With a size, the offset is for a centre-anchored marker of that size.
    function besideLine(route, f, px, size) {
        const t = (bearingAt(route, f) * Math.PI) / 180;
        const lx = -Math.cos(t);
        const ly = -Math.sin(t); // screen y grows downwards
        if (size) return { anchor: 'center', offset: [lx * (px + size[0] / 2), ly * (px + size[1] / 2)] };
        const anchor = Math.abs(lx) >= Math.abs(ly) ? (lx < 0 ? 'right' : 'left') : (ly < 0 ? 'bottom' : 'top');
        return { anchor, offset: [lx * px, ly * px] };
    }

    // The part of the map not under the header or footer, in page pixels; and rectangle tests.
    function clearArea(st) {
        const m = st.mapEl.getBoundingClientRect();
        return { left: m.left + 2, right: m.right - 2,
            top: m.top + st.tile.querySelector('.rm-head').offsetHeight - 8,
            bottom: m.bottom - st.tile.querySelector('.rm-foot').offsetHeight - (st.open ? 0 : 12) };
    }
    const inside = (r, a) => r.left >= a.left && r.right <= a.right && r.top >= a.top && r.bottom <= a.bottom;
    const overlaps = (r, list) => list.some((o) => r.left < o.right && r.right > o.left && r.top < o.bottom && r.bottom > o.top);

    // A route's sections, cut at its checkpoints in route order. `role` is `approach` (road before the first
    // checkpoint), `cp`, `between` (road from one checkpoint to the next) or `after`; the two roads that end at a
    // checkpoint may hold a queue (CFG.queue), the others are one colour.
    function sectionsOf(route) {
        const zones = [...route.zones].sort((a, b) => a.from - b.from);
        const out = [];
        let at = 0;
        zones.forEach((z, i) => {
            const prev = i ? zones[i - 1].name : null;
            if (z.from > at) out.push({ from: at, to: z.from, role: i ? 'between' : 'approach', prev, next: z.name, name: prev ? `${prev} to ${z.name}` : `Before ${z.name}` });
            out.push({ from: Math.max(at, z.from), to: z.to, role: 'cp', name: z.name });
            at = z.to;
        });
        if (at < 1) out.push({ from: at, to: 1, role: 'after', name: zones.length ? `After ${zones[zones.length - 1].name}` : 'Route' });
        return out;
    }

    // One part's length, time and speed from a reading's stretches between two shares.
    function partOf(reading, metresLong, from, to, kind) {
        let len = 0, sec = 0;
        for (const [f0, f1, kmh] of reading.segs) {
            const a = Math.max(f0, from), b = Math.min(f1, to);
            if (b <= a) continue;
            len += (b - a) * metresLong;
            sec += ((b - a) * metresLong) / (Math.max(kmh, 0.5) / 3.6);
        }
        return len ? { from, to, kind, len, sec, kmh: (len / sec) * 3.6 } : null;
    }

    // A section in one reading: its parts (at most a moving part and the queue that ends at the checkpoint, or one
    // part), the queue if any, whether it is back to back, and the section's time. Null without a reading.
    function sectionNow(section, reading, metresLong) {
        if (!reading) return null;
        const rule = CFG.queue[section.role];
        let parts;
        if (!rule) {
            const p = partOf(reading, metresLong, section.from, section.to, section.role === 'cp' ? 'cp' : 'road');
            parts = p ? [p] : [];
        } else {
            const pieces = reading.segs
                .map(([f0, f1, kmh]) => [Math.max(f0, section.from), Math.min(f1, section.to), kmh])
                .filter(([a, b]) => b > a);
            let q = section.to;
            let gap = 0;
            for (let k = pieces.length - 1; k >= 0; k--) {
                const [a, b, kmh] = pieces[k];
                if (kmh < rule.kmh) { q = a; gap = 0; continue; }
                gap += (b - a) * metresLong;
                if (gap > rule.gapM) break;
            }
            if ((section.to - q) * metresLong < rule.minM) q = section.to;
            parts = [
                q > section.from ? partOf(reading, metresLong, section.from, q, 'moving') : null,
                q < section.to ? partOf(reading, metresLong, q, section.to, 'queue') : null,
            ].filter(Boolean);
        }
        if (!parts.length) return null;
        const queue = parts.find((p) => p.kind === 'queue') || null;
        return {
            parts,
            queue,
            backToBack: !!queue && queue.to - queue.from >= CFG.queue.backToBack * (section.to - section.from),
            sec: parts.reduce((n, p) => n + p.sec, 0),
            kmh: (parts.reduce((n, p) => n + p.len, 0) / parts.reduce((n, p) => n + p.sec, 0)) * 3.6,
        };
    }
    // A part's colour: `queue` and `moving` are the two parts of a road into a checkpoint, `cp` a checkpoint, `road`
    // the road after the last checkpoint (no queue rule; its slow/queue line is the between-road queue speed).
    function partColour(p) {
        const C = CFG.colours;
        if (p.kind === 'queue') return p.kmh < CFG.roadKmh.standstill ? C.standstill : C.queue;
        if (p.kind === 'moving') return p.kmh >= CFG.roadKmh.moving ? C.moving : C.slow;
        const t = p.kind === 'cp' ? CFG.checkpointKmh : { ...CFG.roadKmh, slow: CFG.queue.between.kmh };
        return p.kmh >= t.moving ? C.moving : p.kmh >= t.slow ? C.slow : p.kmh >= t.standstill ? C.queue : C.standstill;
    }
    const kmText = (m) => `${(m / 1000).toFixed(1)} km`;
    const minText = (sec) => (sec < 60 ? '<1 min' : `${Math.round(sec / 60)} min`);

    // ── Base map style (dark, OpenMapTiles schema) ─────────────────────────
    function baseStyle() {
        const name = ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']];
        const w = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
        const road = (id, classes, color, width, minzoom = 0) => ({
            id, type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom,
            filter: ['in', ['get', 'class'], ['literal', classes]],
            layout: { 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': color, 'line-width': width },
        });
        const halo = { 'text-halo-color': '#0e1216', 'text-halo-width': 1.4 };
        return {
            version: 8,
            glyphs: GLYPHS,
            sources: { omt: { type: 'vector', url: TILES } },
            layers: [
                { id: 'bg', type: 'background', paint: { 'background-color': '#0e1216' } },
                { id: 'landuse', type: 'fill', source: 'omt', 'source-layer': 'landuse', paint: { 'fill-color': '#12171c' } },
                { id: 'green', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass', 'wetland', 'farmland']]], paint: { 'fill-color': '#101d17' } },
                { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#101d17' } },
                { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#0a2433' } },
                { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': '#1a2027', 'fill-outline-color': '#252e37', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, 1] } },
                { id: 'border', type: 'line', source: 'omt', 'source-layer': 'boundary', filter: ['==', ['get', 'admin_level'], 2], paint: { 'line-color': '#6b7782', 'line-width': 1.2, 'line-dasharray': [4, 3] } },
                { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 13, filter: ['in', ['get', 'class'], ['literal', ['rail', 'transit']]], paint: { 'line-color': '#2a323a', 'line-width': 1.5, 'line-dasharray': [3, 2] } },
                road('minor', ['minor', 'service'], '#1d232a', w(13, 0.5, 18, 9), 13),
                road('mid', ['tertiary', 'secondary'], '#28313a', w(11, 0.6, 18, 12)),
                road('primary', ['primary', 'trunk'], '#323c47', w(10, 0.8, 18, 15)),
                road('motorway', ['motorway'], '#3e4a57', w(9, 1, 18, 18)),
                { id: 'road-name', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 14, filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary', 'trunk']]], layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11 }, paint: { 'text-color': '#7f8c98', ...halo } },
                { id: 'road-ref', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 12, filter: ['all', ['==', ['get', 'class'], 'motorway'], ['has', 'ref']], layout: { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': ['get', 'ref'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-rotation-alignment': 'viewport' }, paint: { 'text-color': '#c9d2da', ...halo } },
                { id: 'water-name', type: 'symbol', source: 'omt', 'source-layer': 'water_name', layout: { 'text-field': name, 'text-font': ['Noto Sans Italic'], 'text-size': 13 }, paint: { 'text-color': '#4f8fb0', ...halo } },
                { id: 'place', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['any', ['in', ['get', 'class'], ['literal', ['city', 'town']]], ['all', ['in', ['get', 'class'], ['literal', ['suburb', 'quarter']]], ['>=', ['zoom'], 12]], ['all', ['==', ['get', 'class'], 'neighbourhood'], ['>=', ['zoom'], 14]]], layout: { 'text-field': name, 'text-font': ['match', ['get', 'class'], ['city', 'town'], ['literal', ['Noto Sans Bold']], ['literal', ['Noto Sans Regular']]], 'text-size': ['match', ['get', 'class'], ['city', 'town'], 15, 12] }, paint: { 'text-color': ['match', ['get', 'class'], ['city', 'town'], '#c9d2da', '#8d99a6'], ...halo } },
            ],
        };
    }

    // ── Data ────────────────────────────────────────────────────────────────
    async function loadSnapshot() {
        try {
            const res = await fetch(ROUTE_MAP_API, { cache: 'no-cache' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            for (const r of Object.values(data.routes || {})) {
                if (r.shape && r.shape.length >= 2) { prepLine(r); r.sections = sectionsOf(r); }
            }
            snapshot = data;
            loadError = null;
        } catch (err) {
            loadError = err;
        }
        for (const st of Object.values(tiles)) update(st);
    }

    // Playback frames for one crossing: every reading time in the last playbackHours, oldest first; each frame
    // shows each route's newest reading at or before it, if no older than readingMaxAgeMin.
    function framesFor(routes) {
        const times = [...new Set(routes.flatMap((r) => r.readings.map((x) => x.t)))].sort();
        if (!times.length) return [];
        const newest = parseT(times[times.length - 1]);
        return times
            .filter((t) => newest - parseT(t) <= CFG.playbackHours * 3600000)
            .map((t) => ({
                t,
                readings: routes.map((r) => {
                    let best = null;
                    for (const x of r.readings) if (x.t <= t) best = x;
                    return best && parseT(t) - parseT(best.t) <= CFG.readingMaxAgeMin * 60000 ? best : null;
                }),
            }));
    }

    // ── Tile ────────────────────────────────────────────────────────────────
    function buildTile(key, host) {
        const tile = el('div', 'rm-tile');
        tile.dataset.crossing = key;
        tile.tabIndex = 0;
        tile.setAttribute('role', 'button');
        tile.setAttribute('aria-label', `${CROSSINGS[key].name} live route map. Open to zoom and play back.`);

        const mapEl = el('div', 'rm-map');
        const head = el('div', 'rm-head');
        const title = el('div', 'rm-title');
        title.append(el('strong', null, CROSSINGS[key].name), el('span', 'rm-asof', 'Loading…'));
        const close = el('button', 'rm-close');
        close.type = 'button';
        close.setAttribute('aria-label', 'Close map');
        close.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        head.append(title, close);

        const foot = el('div', 'rm-foot');
        const legend = el('div', 'rm-legend');
        for (const [k, text] of [['moving', 'Moving'], ['slow', 'Slow'], ['queue', 'Queue']]) {
            const i = el('i');
            i.style.background = CFG.colours[k];
            legend.append(i, el('span', null, text));
        }
        const hint = el('span', 'rm-hint', 'Tap to explore');
        const controls = el('div', 'rm-controls');
        const play = el('button', 'rm-play', 'Play');
        play.type = 'button';
        const range = el('input', 'rm-range');
        range.type = 'range';
        range.min = '0';
        range.step = '1';
        range.setAttribute('aria-label', 'Reading time');
        const when = el('output', 'rm-when');
        controls.append(play, range, when);
        const note = el('p', 'rm-note', `On a road into a checkpoint, the queue up to it (slower than ${CFG.queue.between.kmh} km/h) and the moving traffic behind it; "back to back" when the queue fills the road. Green: moving at ${CFG.roadKmh.moving} km/h or more. Yellow: slower, but no queue. Red: the queue. Deep maroon: a near standstill (under ${CFG.roadKmh.standstill} km/h). Inside a checkpoint, one colour: green from ${CFG.checkpointKmh.moving} km/h, yellow from ${CFG.checkpointKmh.slow}, red from ${CFG.checkpointKmh.standstill}. Tap a direction's banner to focus on it, or a stretch for its queue over the last ${CFG.playbackHours} hours. Positions and speeds from TomTom; base map from OpenStreetMap.`);
        foot.append(legend, hint, controls, note);
        const msg = el('div', 'rm-msg');
        msg.hidden = true;

        tile.append(mapEl, head, foot, msg);
        host.append(tile);

        const st = { key, tile, mapEl, asof: title.querySelector('.rm-asof'), play, range, when, msg, map: null,
            routes: [], frames: [], idx: 0, open: false, timer: null, banners: [], labels: [], parts: [], focus: null,
            popup: null, box: null };
        tiles[key] = st;

        tile.addEventListener('click', (e) => {
            if (!st.open && !e.target.closest('.maplibregl-ctrl')) location.hash = `#map/${key}`;
        });
        tile.addEventListener('keydown', (e) => {
            if (!st.open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); location.hash = `#map/${key}`; }
        });
        close.addEventListener('click', (e) => { e.stopPropagation(); closeMap(st); });
        play.addEventListener('click', () => togglePlay(st));
        range.addEventListener('input', () => { stopPlay(st); showFrame(st, +range.value); });
        return st;
    }

    function setMsg(st, text) {
        st.msg.hidden = !text;
        st.msg.textContent = text || '';
    }

    // New data in: pick this crossing's routes, rebuild frames, keep the viewer's place unless at the newest.
    function update(st) {
        if (loadError && !snapshot) {
            setMsg(st, 'Live route maps are unavailable right now.');
            st.asof.textContent = '';
            return;
        }
        if (!snapshot) return;
        const routes = CROSSINGS[st.key].routes.map((id) => snapshot.routes?.[id]).filter((r) => r && r.len);
        if (!routes.length) {
            setMsg(st, `No TomTom readings for this crossing in the last ${snapshot.window_hours || CFG.playbackHours} hours.`);
            st.asof.textContent = '';
            return;
        }
        setMsg(st, '');
        const atNewest = st.idx >= st.frames.length - 1;
        const shown = st.frames[st.idx]?.t;
        st.routes = routes;
        st.frames = framesFor(routes);
        st.idx = atNewest || !shown ? st.frames.length - 1 : Math.max(0, st.frames.findIndex((f) => f.t >= shown));
        st.range.max = String(Math.max(0, st.frames.length - 1));
        st.range.disabled = st.frames.length < 2;
        st.play.disabled = st.frames.length < 2;
        st.box = routeBox(routes);
        if (st.map) {
            drawBanners(st);
            lock(st);
        }
        showFrame(st, st.idx);
    }

    // ── Map ─────────────────────────────────────────────────────────────────
    function webglOk() {
        try {
            const c = document.createElement('canvas');
            return !!(c.getContext('webgl2') || c.getContext('webgl'));
        } catch (_) {
            return false;
        }
    }

    function makeMap(st) {
        if (st.map || !st.box) return;
        if (!window.maplibregl || !webglOk()) {
            setMsg(st, 'This browser cannot draw the map (WebGL is off or the map library did not load).');
            return;
        }
        const map = new maplibregl.Map({
            container: st.mapEl,
            style: baseStyle(),
            attributionControl: false,
            maxZoom: CFG.maxZoom,
            dragRotate: false,
            pitchWithRotate: false,
            touchPitch: false,
            renderWorldCopies: false,
            center: boxCentre(st.box),
            zoom: 12,
        });
        map.touchZoomRotate.disableRotation();
        map.keyboard.disableRotation();
        map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Traffic: TomTom' }), 'bottom-right');
        // Start folded to the (i) button, so the credits never cover the legend; a tap unfolds them.
        map.once('idle', () => st.mapEl.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
        st.map = map;
        st.nav = new maplibregl.NavigationControl({ showCompass: false });
        setInteractive(st, false);

        map.on('load', () => {
            const firstLabel = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
            // Each direction is drawn on the left of its travel, half a line width off the road's centre, so the
            // two directions of a bridge sit side by side.
            const width = ['interpolate', ['exponential', 1.5], ['zoom'], 10, 4, 13, 6.5, 15, 10.5, 18, 18];
            const casing = ['interpolate', ['exponential', 1.5], ['zoom'], 10, 6.5, 13, 9.5, 15, 14, 18, 23];
            const offset = ['interpolate', ['exponential', 1.5], ['zoom'], 10, -2, 13, -3.25, 15, -5.25, 18, -9];
            map.addSource('route', { type: 'geojson', data: empty() });
            map.addSource('sel', { type: 'geojson', data: empty() });
            map.addLayer({ id: 'rm-case', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#05080b', 'line-width': casing, 'line-offset': offset, 'line-opacity': ['get', 'o'] } }, firstLabel);
            map.addLayer({ id: 'rm-line', type: 'line', source: 'route', layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': width, 'line-offset': offset, 'line-opacity': ['get', 'o'] } }, firstLabel);
            map.addLayer({ id: 'rm-sel', type: 'line', source: 'sel', paint: { 'line-color': '#ffffff', 'line-width': 3, 'line-offset': offset } }, firstLabel);
            st.ready = true;
            drawBanners(st);
            lock(st);
            showFrame(st, st.idx);
        });
        map.on('moveend', () => labelVisibility(st));
        map.on('click', 'rm-line', (e) => { if (st.open) stretchPopup(st, e); });
        map.on('mouseenter', 'rm-line', () => { if (st.open) map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', 'rm-line', () => { map.getCanvas().style.cursor = ''; });
        new ResizeObserver(() => { map.resize(); lock(st); }).observe(st.mapEl);
    }

    const empty = () => ({ type: 'FeatureCollection', features: [] });

    function setInteractive(st, on) {
        const m = st.map;
        for (const h of ['scrollZoom', 'boxZoom', 'dragPan', 'keyboard', 'doubleClickZoom', 'touchZoomRotate']) {
            if (on) m[h].enable(); else m[h].disable();
        }
        if (on) { m.touchZoomRotate.disableRotation(); m.keyboard.disableRotation(); }
        if (on && !m.hasControl(st.nav)) m.addControl(st.nav, 'top-right');
        if (!on && m.hasControl(st.nav)) m.removeControl(st.nav);
    }

    // Both routes' lines plus a margin, as [[west, south], [east, north]].
    function routeBox(routes) {
        let s = 90, n = -90, w = 180, e = -180;
        for (const r of routes) for (const [lat, lng] of r.shape) {
            s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lng); e = Math.max(e, lng);
        }
        const dLat = CFG.marginM / 111320;
        const dLng = dLat / Math.cos((((s + n) / 2) * Math.PI) / 180);
        return [[w - dLng, s - dLat], [e + dLng, n + dLat]];
    }
    const boxCentre = (b) => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2];

    // Keep the map on the routes. The furthest zoom out fits both routes (plus marginM) between the header and
    // the footer; panning stops at the edges of that view. Recomputed whenever the map
    // changes size (tile <-> full window), since the overlays and the window's shape change too.
    function lock(st) {
        const map = st.map;
        if (!map || !st.box) return;
        const W = st.mapEl.clientWidth;
        const H = st.mapEl.clientHeight;
        if (!W || !H) return;
        const pad = {
            t: st.tile.querySelector('.rm-head').offsetHeight + CFG.edgePadPx,
            b: st.tile.querySelector('.rm-foot').offsetHeight + CFG.edgePadPx,
            l: CFG.sidePx,
            r: CFG.sidePx,
        };
        st.tile.style.setProperty('--rm-head', `${st.tile.querySelector('.rm-head').offsetHeight - 20}px`); // zoom buttons sit under the header
        const MC = maplibregl.MercatorCoordinate;
        const sw = MC.fromLngLat(st.box[0]);
        const ne = MC.fromLngLat(st.box[1]);
        const w = ne.x - sw.x;
        const h = sw.y - ne.y; // mercator y grows southwards
        const innerW = Math.max(W - pad.l - pad.r, W / 3);
        const innerH = Math.max(H - pad.t - pad.b, H / 3);
        const zoom = Math.min(CFG.maxZoom, Math.log2(Math.min(innerW / w, innerH / h) / 512));
        const scale = 512 * 2 ** zoom; // pixels per mercator unit
        // The view at that zoom, placed so the routes sit in the middle of the space between the overlays.
        const cx = (sw.x + ne.x) / 2 + (pad.r - pad.l) / 2 / scale;
        const cy = (sw.y + ne.y) / 2 + (pad.b - pad.t) / 2 / scale;
        const a = new MC(cx - W / 2 / scale, cy + H / 2 / scale).toLngLat();
        const b = new MC(cx + W / 2 / scale, cy - H / 2 / scale).toLngLat();
        map.setMaxBounds(null);
        map.setMinZoom(zoom);
        map.setMaxBounds([[a.lng, a.lat], [b.lng, b.lat]]);
        if (!st.open) map.jumpTo({ center: new MC(cx, cy).toLngLat(), zoom });
        placeBanners(st);
        labelVisibility(st);
    }

    // A banner on each direction's line, near its start: an arrow the way it goes, its name and trip time. On the
    // open map a click focuses that direction (the other goes grey) and a second click brings both back.
    function drawBanners(st) {
        if (!st.ready) return;
        for (const b of st.banners) b.marker.remove();
        st.banners = st.routes.map((r) => {
            const d = DIRS[r.direction] || DIRS.SG_TO_MY;
            const btn = el('button', 'rm-banner');
            btn.type = 'button';
            btn.style.setProperty('--c', d.color);
            btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l5 7H9.6V14.5H6.4V8.5H3z"/></svg>';
            const mins = el('span', 'rm-banner-num');
            btn.append(el('span', 'rm-banner-dir', d.label), mins, el('span', 'rm-banner-unit', 'min'));
            btn.addEventListener('click', (e) => {
                if (!st.open) return; // on the tile, a click opens the map
                e.stopPropagation();
                st.focus = st.focus === r.direction ? null : r.direction;
                showFrame(st, st.idx);
            });
            const marker = new maplibregl.Marker({ element: btn, anchor: 'center' }).setLngLat(pointAt(r, CFG.bannerAt[0])).addTo(st.map);
            return { marker, btn, mins, route: r, dir: r.direction, label: d.label };
        });
        placeBanners(st);
    }

    // Each banner at the first share in CFG.bannerAt where it sits clear of the header, footer, map edges and
    // the other banner, with its arrow turned the way the line goes there. Run when the view is fitted.
    function placeBanners(st) {
        if (!st.banners.length) return;
        const area = clearArea(st);
        const placed = [];
        for (const b of st.banners) {
            const size = [b.btn.offsetWidth, b.btn.offsetHeight];
            let pick = null;
            for (const f of CFG.bannerAt) {
                const at = besideLine(b.route, f, 10, size);
                b.marker.setOffset(at.offset).setLngLat(pointAt(b.route, f));
                const rect = b.btn.getBoundingClientRect();
                if (inside(rect, area) && !overlaps(rect, placed)) { pick = f; placed.push(rect); break; }
            }
            const f = pick ?? CFG.bannerAt[0];
            if (pick == null) b.marker.setOffset(besideLine(b.route, f, 10, size).offset).setLngLat(pointAt(b.route, f));
            b.btn.querySelector('svg').style.transform = `rotate(${bearingAt(b.route, f).toFixed(0)}deg)`;
        }
    }

    function renderBanners(st, frame) {
        st.banners.forEach((b, ri) => {
            const reading = frame?.readings[ri];
            const mins = reading?.sec != null ? reading.sec / 60 : null;
            b.mins.textContent = mins == null ? '—' : String(Math.round(mins));
            b.mins.className = `rm-banner-num lv-${level(mins)}`;
            b.btn.classList.toggle('rm-dim', !!st.focus && st.focus !== b.dir);
            b.btn.classList.toggle('rm-focus', st.focus === b.dir);
            b.btn.setAttribute('aria-pressed', String(st.focus === b.dir));
            b.btn.setAttribute('aria-label', `${b.label}: ${mins == null ? 'no reading' : `${Math.round(mins)} minutes`}.${st.open ? ' Show only this direction.' : ''}`);
        });
    }

    // ── One frame ───────────────────────────────────────────────────────────
    function showFrame(st, idx) {
        const frame = st.frames[idx];
        st.idx = idx;
        st.range.value = String(idx);
        if (!frame) return;
        const ago = Math.round((Date.now() - parseT(frame.t)) / 60000);
        const label = `${clockOf(frame.t)} SGT`;
        st.asof.textContent = idx === st.frames.length - 1 ? `As of ${label}${ago > 2 ? ` · ${agoText(ago)}` : ''}` : `Playback ${label}`;
        st.when.textContent = `${label}${ago > 0 ? ` (${agoText(ago)})` : ''}`;
        if (!st.ready) return;
        renderBanners(st, frame);

        const features = [];
        for (const m of st.labels) m.remove();
        st.labels = [];
        st.parts = st.routes.map((r, ri) => {
            const reading = frame.readings[ri];
            const dim = !!st.focus && st.focus !== r.direction;
            const metresLong = reading?.distance_m || r.len;
            return r.sections.map((sec, si) => {
                const now = sectionNow(sec, reading, metresLong);
                if (!now) return null;
                for (const p of now.parts) {
                    features.push({ type: 'Feature', properties: { c: dim ? CFG.dimColour : partColour(p), o: dim ? 0.5 : 1, r: ri, s: si },
                        geometry: { type: 'LineString', coordinates: slice(r, p.from, p.to) } });
                }
                // Labels: a queue's length, speed and minutes; a checkpoint's minutes; "No queue" on a road that
                // could hold one; the road after the last checkpoint only when red. Nothing for moving traffic.
                // A red or maroon checkpoint or last road is `urgent`: labelled at every zoom, like a queue.
                const q = now.queue;
                const red = [CFG.colours.queue, CFG.colours.standstill].includes(partColour(now.parts[0]));
                const mid = (sec.from + sec.to) / 2;
                if (q) addLabel(st, r, (q.from + q.to) / 2, `${now.backToBack ? 'Back to back' : 'Queue'} ${kmText(q.len)} · ${Math.round(q.kmh)} km/h · ${minText(q.sec)}`, 'queue', r.direction);
                else if (sec.role === 'cp') addLabel(st, r, mid, `${sec.name} · ${minText(now.sec)}`, 'cp', r.direction, red);
                else if (CFG.queue[sec.role]) addLabel(st, r, mid, `No queue · ${minText(now.sec)}`, 'none', r.direction);
                else if (red) addLabel(st, r, mid, `Slow ${kmText(now.parts[0].len)} · ${Math.round(now.kmh)} km/h · ${minText(now.sec)}`, 'cp', r.direction, true);
                return now;
            });
        });
        st.map.getSource('route').setData({ type: 'FeatureCollection', features });
        labelVisibility(st);
    }

    function addLabel(st, route, f, text, kind, dir, urgent = false) {
        const e = el('div', `rm-lab rm-lab--${kind}${urgent ? ' rm-lab--urgent' : ''}`, text);
        const at = besideLine(route, f, 14);
        const m = new maplibregl.Marker({ element: e, anchor: at.anchor, offset: at.offset }).setLngLat(pointAt(route, f)).addTo(st.map);
        m.kind = kind;
        m.dir = dir;
        m.urgent = urgent;
        st.labels.push(m);
    }

    // Open map only. With a direction in focus, its labels and none of the other's; otherwise queues and anything
    // red always, other checkpoints once zoomed in, and "No queue" never. Then, queues first, any label that would overlap one already
    // shown or a banner, or leave the clear part of the map, is hidden.
    const LABEL_RANK = { queue: 0, cp: 1, none: 2 };
    function labelVisibility(st) {
        if (!st.map) return;
        const zoomedIn = st.map.getZoom() - st.map.getMinZoom() >= CFG.detailLabelsAbove;
        const wanted = [];
        for (const m of st.labels) {
            const show = st.open && (st.focus ? m.dir === st.focus : m.kind === 'queue' || m.urgent || (m.kind === 'cp' && zoomedIn));
            m.getElement().style.display = show ? '' : 'none';
            if (show) wanted.push(m);
        }
        if (!wanted.length) return;
        const area = clearArea(st);
        const taken = st.banners.map((b) => b.btn.getBoundingClientRect());
        wanted.sort((a, b) => (a.urgent ? 0 : LABEL_RANK[a.kind]) - (b.urgent ? 0 : LABEL_RANK[b.kind]));
        for (const m of wanted) {
            const r = m.getElement().getBoundingClientRect();
            if (inside(r, area) && !overlaps(r, taken)) taken.push(r);
            else m.getElement().style.display = 'none';
        }
    }

    // Tap a stretch: its whole section is highlighted. A road that can hold a queue shows the queue (length, speed,
    // minutes in it) and its length over the window; a checkpoint or the last road, its minutes now and over time.
    function stretchPopup(st, e) {
        const p = e.features[0].properties;
        const r = st.routes[p.r];
        const sec = r.sections[p.s];
        const now = st.parts[p.r]?.[p.s];
        if (!now) return;
        const d = DIRS[r.direction] || DIRS.SG_TO_MY;
        st.map.getSource('sel').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: slice(r, sec.from, sec.to) } });

        const box = el('div', 'rm-pop');
        box.append(el('strong', null, `${d.label} · ${sec.name}`));
        const at = (fr) => {
            const reading = fr.readings[p.r];
            return sectionNow(sec, reading, reading?.distance_m || r.len);
        };
        let series, unit, title;
        if (CFG.queue[sec.role]) {
            const q = now.queue;
            if (q) {
                box.append(el('p', 'rm-pop-on', `${now.backToBack ? 'Back to back' : 'Queue'}: ${kmText(q.len)}, moving at ${Math.round(q.kmh)} km/h`));
                box.append(el('p', null, `About ${minText(q.sec)} in the queue to ${sec.next}`));
                if (now.backToBack) {
                    box.append(el('p', null, sec.prev
                        ? `It fills the road back to ${sec.prev}, so a wait there is likely tail-back from ${sec.next}.`
                        : 'It reaches the start of this route, so it may be longer than shown.'));
                }
            } else {
                box.append(el('p', 'rm-pop-on', `No queue into ${sec.next}`));
            }
            box.append(el('p', null, `${minText(now.sec)} for the whole stretch`));
            series = st.frames.map((fr) => { const n = at(fr); return n ? (n.queue ? n.queue.len / 1000 : 0) : null; });
            unit = 'km';
            title = `Queue length, last ${CFG.playbackHours} h:`;
        } else {
            box.append(el('p', 'rm-pop-on', sec.role === 'cp' ? `About ${minText(now.sec)} through the checkpoint` : `${minText(now.sec)} at ${Math.round(now.kmh)} km/h`));
            series = st.frames.map((fr) => { const n = at(fr); return n ? n.sec / 60 : null; });
            unit = 'min';
            title = `Minutes through it, last ${CFG.playbackHours} h:`;
        }
        if (series.filter((v) => v != null).length > 1) {
            box.append(el('p', null, title));
            box.insertAdjacentHTML('beforeend', spark(series, st.idx, partColour(now.queue || now.parts[0]), unit));
        }
        if (st.popup) st.popup.remove();
        st.popup = new maplibregl.Popup({ maxWidth: '280px', className: 'rm-popup' }).setLngLat(e.lngLat).setDOMContent(box).addTo(st.map);
        st.popup.on('close', () => st.map.getSource('sel')?.setData(empty()));
    }

    function spark(series, at, dot, unit) { // numbers, a CFG colour and a fixed unit only, so the markup is safe
        const W = 230, H = 56;
        const most = Math.max(...series.filter((v) => v != null), unit === 'km' ? 0.5 : 1);
        const top = most * 1.1;
        const x = (i) => 4 + (W - 8) * (series.length > 1 ? i / (series.length - 1) : 0);
        const y = (v) => H - 6 - (H - 12) * (v / top);
        const pts = series.map((v, i) => (v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).join(' ');
        const cur = series[at];
        return `<svg class="rm-spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">` +
            `<line x1="4" x2="${W - 4}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="#93a0ac" stroke-opacity="0.5"/>` +
            `<polyline fill="none" stroke="#fff" stroke-width="1.6" points="${pts}"/>` +
            (cur == null ? '' : `<circle cx="${x(at).toFixed(1)}" cy="${y(cur).toFixed(1)}" r="3.5" fill="${dot}"/>`) +
            `<text x="${W - 4}" y="10" text-anchor="end" fill="#93a0ac" font-size="10">${unit === 'km' ? most.toFixed(1) : Math.round(most)} ${unit}</text>` +
            '</svg>';
    }

    // ── Playback ────────────────────────────────────────────────────────────
    function togglePlay(st) {
        if (st.timer) return stopPlay(st);
        if (st.idx >= st.frames.length - 1) showFrame(st, 0);
        st.play.textContent = 'Pause';
        st.timer = setInterval(() => {
            if (st.idx >= st.frames.length - 1) return stopPlay(st);
            showFrame(st, st.idx + 1);
        }, CFG.playStepMs);
    }
    function stopPlay(st) {
        clearInterval(st.timer);
        st.timer = null;
        st.play.textContent = 'Play';
    }

    // ── Expand and close ────────────────────────────────────────────────────
    // The open tile moves to <body>: a card's backdrop-filter would otherwise trap a fixed-position child.
    function openMap(st) {
        if (st.open) return;
        makeMap(st);
        st.home = { parent: st.tile.parentNode, next: st.tile.nextSibling };
        st.spacer = el('div', 'rm-spacer');
        st.home.parent.insertBefore(st.spacer, st.tile);
        document.body.append(st.tile);
        st.open = true;
        st.tile.classList.add('rm-open');
        st.tile.removeAttribute('role');
        st.tile.setAttribute('aria-modal', 'true');
        document.body.classList.add('rm-lock');
        if (st.map) { st.map.resize(); lock(st); setInteractive(st, true); showFrame(st, st.idx); }
        st.tile.querySelector('.rm-close').focus();
    }

    function closeMap(st) {
        if (location.hash === `#map/${st.key}`) {
            // Back to the summary; the hashchange lands in syncHash and finishes the close.
            if (st.pushed) history.back(); else location.hash = '#';
            return;
        }
        if (!st.open) return;
        stopPlay(st);
        st.open = false;
        st.pushed = false;
        st.tile.classList.remove('rm-open');
        st.tile.setAttribute('role', 'button');
        st.tile.removeAttribute('aria-modal');
        st.home.parent.insertBefore(st.tile, st.spacer);
        st.spacer.remove();
        document.body.classList.remove('rm-lock');
        if (st.popup) st.popup.remove();
        st.focus = null;
        if (st.map) { setInteractive(st, false); st.map.resize(); showFrame(st, st.frames.length - 1); lock(st); }
        st.tile.focus({ preventScroll: true });
    }

    function syncHash() {
        const m = /^#map\/(woodlands|tuas)$/.exec(location.hash);
        for (const st of Object.values(tiles)) {
            if (m && m[1] === st.key) openMap(st);
            else if (st.open) closeMap(st);
        }
    }

    // ── Start ───────────────────────────────────────────────────────────────
    document.addEventListener('DOMContentLoaded', () => {
        const host = document.getElementById('route-map-grid');
        if (!host) return;
        for (const key of Object.keys(CROSSINGS)) buildTile(key, host);

        // Maps are drawn once their tile scrolls into view, to save data on phones.
        const io = new IntersectionObserver((entries) => {
            for (const en of entries) {
                if (!en.isIntersecting) continue;
                const st = tiles[en.target.dataset.crossing];
                st.wanted = true;
                if (st.box) makeMap(st);
            }
        }, { rootMargin: '200px' });
        for (const st of Object.values(tiles)) io.observe(st.tile);

        loadSnapshot().then(() => {
            for (const st of Object.values(tiles)) if (st.wanted || st.open) makeMap(st);
            syncHash();
        });
        setInterval(loadSnapshot, CFG.refreshMs);

        window.addEventListener('hashchange', syncHash);
        document.addEventListener('click', (e) => {
            const t = e.target.closest('.rm-tile');
            if (t && !t.classList.contains('rm-open')) tiles[t.dataset.crossing].pushed = true;
        }, true);
        document.addEventListener('keydown', (e) => {
            const open = Object.values(tiles).find((s) => s.open);
            if (!open) return;
            if (e.key === 'Escape') closeMap(open);
        });
        document.addEventListener('keydown', (e) => {
            const t = (e.key === 'Enter' || e.key === ' ') && e.target.closest?.('.rm-tile');
            if (t && !t.classList.contains('rm-open')) tiles[t.dataset.crossing].pushed = true;
        }, true);
    });
})();
