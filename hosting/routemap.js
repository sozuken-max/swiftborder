// Live route maps on the summary view: one tile per crossing (Woodlands, Tuas), each showing both directions
// coloured by TomTom's live speed. A tile is a still, locked map of the crossing's core (its checkpoints and the
// road just before them); clicking it ("#map/woodlands", "#map/tuas") expands it to the full window, where it can
// be zoomed and panned (out to the whole routes, never past them), switched to the other crossing in one tap, and
// the last few hours played back. A metric scale bar (updateScale) follows the zoom on both.
//
// The line is TomTom's: each stretch between two of its speed changes in its own speed colour, so a queue that
// crawls at the checkpoint and moves faster further back reads that way, as on Google's map. Three tidy-ups, the
// queue rule's step 1 (runsOf): stretches under minM are folded into their longer neighbour; a short moving gap
// between two slow stretches takes the colour of the faster of the two (at the checkpoints the motorcycle lane
// moves beside a still car queue and can make TomTom's speed over it look open); neighbours in the same colour are
// joined. The queue is the slow (non-green) line reaching a checkpoint, so it needs no mark of its own. A banner
// on each line names its direction and trip time; clicking one on the open map greys out the other direction.
//
// Each direction reads as two legs: from the start to the first checkpoint's exit, then on to the end. Each leg
// has one label beside its checkpoint's entrance (its queue: length, speed, minutes in it), and tapping the label
// or the line opens a card with the leg's minutes now and one bar per reading over the window.
//
// Queues are not worked out here. The fetcher (services/gmapfetcher/routemap.js queuesAndSlowdowns) takes them
// from TomTom's speeds by one rule, sent as the snapshot's `queue_rule`: slowKmh (slow road; the same number as
// CFG.speedKmh.fast, the green line), minM (the shortest stretch), gapM and gapKmh (the moving gap that is filled).
// The queue is the slow line, as this file draws it, reaching the checkpoint: yellow counts. Slow runs that are
// not a queue come as `slow`. A display rule on TomTom's data, not a measured queue (docs/findings.md).
//
// Data: route-map-tomtom.json, written by gmapfetcher every run: per route the newest route line, its
// checkpoints as shares of the route, and every reading of the last ROUTE_MAP_HOURS. Its times and speeds go
// through the fetcher's calibration (services/gmapfetcher/calibration.js; off since 2026-12-10, so TomTom's own).
// This file does no calibration of its own; it draws what the file holds. sec_raw is TomTom's own.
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
        // Playback runs on a clock, not reading by reading: this many minutes of the window per second (3 h in about
        // 10 s). Between readings the lines blend the two either side; the numbers are the nearest reading's.
        playMinPerSec: 18,
        playStepMs: 1100,           // with the system's reduce-motion setting: one reading per step, no blending
        clockStepMin: 5,            // the playback clock counts in steps of this many minutes
        marginM: 300,               // the furthest view shows this much around the routes, and no more
        // The first view (the tile, and the open map until zoomed) is the crossing's core: on each direction, from
        // this far before its first checkpoint's entrance to its last checkpoint's exit, plus coreMarginM. The open
        // map zooms out to the whole routes.
        coreBackM: 600,
        coreMarginM: 100,
        // Your location: the zoom it flies to on the routes; how near the crossing the map widens to take the user
        // in, and the margin round them then; how near the other crossing must be to be offered; the speed from
        // which the heading is shown (and how long it is kept once slower); the accuracy above which the dot is
        // greyed; the glide per fix.
        locate: { zoom: 15, widenM: 25000, widenPadM: 1500, nearM: 5000, headingKmh: 5, headingKeepMs: 60000, roughM: 150, glideMs: 900 },
        scaleMaxPx: 120,            // the scale bar's longest length; it is 1, 2 or 5 x 10^n metres, so never under 48 px
        edgePadPx: 14,              // room between the routes and the header or footer
        sidePx: 16,
        maxZoom: 18,
        // Colour is speed: green from `fast`, yellow from `slow`, orange from `crawl`, red below; maroon below
        // `stopped` is drawn but not in the legend. The same scale everywhere: roads, queues and checkpoints.
        // `fast` is the queue rule's slowKmh: nothing the fetcher calls queue is drawn green.
        colours: { fast: '#22c98a', slow: '#f3c445', crawl: '#f0643a', jam: '#d01c36', stopped: '#7a0a1c' },
        speedKmh: { fast: 30, slow: 20, crawl: 10, stopped: 3 },
        bannerAt: [0.15, 0.25, 0.08, 0.35, 0.45, 0.55], // shares of the route tried for its banner, first that fits
        chipBackM: [0, 250, 500, 800, 1200, 1700], // a leg's label sits beside its checkpoint's entrance, or this far back
        // ... and this far off it: x away from the line on its side (negative: back over the point, for a label
        // moved up or down past the line), y down.
        chipOffsetPx: { x: [-80, -40, 0, 14, 30, 50, 75, 105, 140], y: [0, -24, 24, -48, 48, -80, 80, -120, 120, -170, 170] },
        chipLineGapPx: 10,          // clear space between a label and the edge of any route line
        chipSideM: 400,             // a label's side of its line is judged by the line's direction over this either side
        barColours: { moving: '#46525e', cp: '#8794a1', after: '#313b45' }, // the leg card's bars, after the queue
        // The other direction while one is in focus: its colours keep these shares of their saturation and
        // lightness, so it reads as set aside, not gone. Drawn solid: the round line ends overlap at each change of
        // colour, and a see-through line would show a bead there. Banners and labels match in style.css.
        dim: { saturation: 0.25, lightness: 0.75 },
        readingMaxAgeMin: 30,       // a frame shows a route's newest reading up to this old
    };

    // The route lines' paint by zoom (px): line width, casing width, and the offset of each direction to the left of
    // its travel, half a line width off the road's centre, so the two directions of a bridge sit side by side.
    // placeChips keeps the labels clear of the casing.
    const LINE_PAINT = {
        width: ['interpolate', ['exponential', 1.5], ['zoom'], 10, 4, 13, 6.5, 15, 10.5, 18, 18],
        casing: ['interpolate', ['exponential', 1.5], ['zoom'], 10, 6.5, 13, 9.5, 15, 14, 18, 23],
        offset: ['interpolate', ['exponential', 1.5], ['zoom'], 10, -2, 13, -3.25, 15, -5.25, 18, -9],
    };

    const CROSSINGS = {
        woodlands: { name: 'Woodlands Causeway', short: 'Woodlands', routes: ['mandai_to_shell_jb', 'jb_to_woodlands'] },
        tuas: { name: 'Tuas Second Link', short: 'Tuas', routes: ['tuas_sg_to_my', 'tuas_my_to_sg'] },
    };
    // Colours match --dir-sg / --dir-jb in style.css and DIRECTIONS in app.js. `side` is the side of the screen a
    // direction's leg labels always sit on (-1 left, 1 right), whatever the line does: traffic keeps left and Johor
    // is north of Singapore at both crossings, so northbound To Johor's own carriageway is the western one.
    const DIRS = {
        SG_TO_MY: { label: 'To Johor', color: '#5b9dff', side: -1 },
        MY_TO_SG: { label: 'To Singapore', color: '#c58aff', side: 1 },
    };
    // Which country a checkpoint is in, for the leg labels' headers ("SG clearance", "MY clearance").
    const CHECKPOINT_COUNTRY = {
        'Woodlands Checkpoint': 'SG', 'Tuas Checkpoint': 'SG',
        'JB CIQ (BSI)': 'MY', 'Sultan Abu Bakar CIQ': 'MY',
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
    function besideLine(route, f, px, size, other) {
        const t = (bearingAt(route, f) * Math.PI) / 180;
        const k = other ? -1 : 1; // `other`: on the right of travel instead
        const lx = -Math.cos(t) * k;
        const ly = -Math.sin(t) * k; // screen y grows downwards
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
    // The scale bar's and the location button's boxes, kept clear by the banners and labels (none while hidden).
    const scaleRect = (st) => {
        return [st.scale.el, st.locBtn].map((n) => n.getBoundingClientRect()).filter((r) => r.width);
    };
    const inside = (r, a) => r.left >= a.left && r.right <= a.right && r.top >= a.top && r.bottom <= a.bottom;
    const overlaps = (r, list) => list.some((o) => r.left < o.right && r.right > o.left && r.top < o.bottom && r.bottom > o.top);

    // A route's sections, cut at its checkpoints in route order. `role` is `approach` (road before the first
    // checkpoint), `cp`, `between` (road from one checkpoint to the next) or `after`. The legs are built from them.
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

    // One part's length, time and speed from a reading's stretches between two shares; null when empty.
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
    const secOf = (reading, metresLong, from, to) => partOf(reading, metresLong, from, to)?.sec || 0;

    // The fetcher's queue rule (gmapfetcher QUEUE_RULE), with its values as a fallback for an older file.
    const rule = () => ({ slowKmh: 30, minM: 100, gapM: 1000, gapKmh: 50, ...(snapshot?.queue_rule || {}) });

    // The line for one reading: [from, to, colour] runs in route order, by the fetcher's rule step 1 (gmapfetcher
    // routemap.js lineOf, the same steps): each TomTom stretch keeps its own speed; one shorter than minM is folded
    // into its longer neighbour (their length over their time); a moving gap between two slow stretches, gapM or
    // shorter and under gapKmh (or under twice minM at any speed), takes the colour of the faster of the two (the
    // motorcycle lane moving beside a still car queue), unless the slow stretch behind it reaches into a checkpoint
    // (traffic speeding up out of the booths); then neighbours in the same colour are joined.
    function runsOf(reading, metresLong, zones) {
        const p = reading.segs.filter(([a, b]) => b > a).map(([a, b, kmh]) => {
            const len = (b - a) * metresLong;
            return { a, b, len, sec: len / (Math.max(kmh, 0.5) / 3.6) };
        });
        const R = rule();
        for (;;) {
            if (p.length < 2) break;
            let k = -1;
            for (let i = 0; i < p.length; i++) if (p[i].len < R.minM && (k < 0 || p[i].len < p[k].len)) k = i;
            if (k < 0) break;
            const j = k === 0 ? 1 : k === p.length - 1 ? k - 1 : (p[k - 1].len >= p[k + 1].len ? k - 1 : k + 1);
            const [x, y] = j < k ? [j, k] : [k, j];
            p.splice(x, 2, { a: p[x].a, b: p[y].b, len: p[x].len + p[y].len, sec: p[x].sec + p[y].sec });
        }
        for (const q of p) q.kmh = q.shown = (q.len / q.sec) * 3.6;
        const slow = (i) => p[i].shown < R.slowKmh;
        for (let i = 1; i < p.length; i++) {
            if (slow(i) || !slow(i - 1)) continue;
            let j = i;
            while (j < p.length && !slow(j)) j++;
            if (j === p.length) break;
            if ((zones || []).some((z) => p[i - 1].a < z.to && p[i - 1].b > z.from)) { i = j; continue; }
            let len = 0, sec = 0;
            for (let k = i; k < j; k++) { len += p[k].len; sec += p[k].sec; }
            if (len < 2 * R.minM || (len <= R.gapM && (len / sec) * 3.6 < R.gapKmh)) {
                const shown = Math.max(p[i - 1].shown, p[j].shown);
                for (let k = i; k < j; k++) p[k].shown = shown;
            }
            i = j;
        }
        const runs = [];
        for (const q of p) {
            const c = speedColour(q.shown);
            const last = runs[runs.length - 1];
            if (last && last[2] === c && q.a - last[1] < 1e-6) last[1] = q.b;
            else runs.push([q.a, q.b, c]);
        }
        return runs;
    }
    function colourAt(runs, x) {
        for (const [a, b, c] of runs) if (x >= a && x < b) return c;
        return null;
    }

    function speedColour(kmh) {
        const C = CFG.colours, T = CFG.speedKmh;
        return kmh >= T.fast ? C.fast : kmh >= T.slow ? C.slow : kmh >= T.crawl ? C.crawl : kmh >= T.stopped ? C.jam : C.stopped;
    }
    // A queue's colour for its label and bar: its average speed, on the same scale as the line.
    const queueColour = (q) => speedColour(q.kmh);
    const kmText = (m) => `${(m / 1000).toFixed(1)} km`;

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
                if (r.shape && r.shape.length >= 2) { prepLine(r); r.sections = sectionsOf(r); r.legs = legsOf(r); }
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
        // On the open map: go straight to the other crossing, without closing first.
        const sw = el('div', 'rm-switch');
        sw.setAttribute('role', 'group');
        sw.setAttribute('aria-label', 'Crossing');
        for (const [k, c] of Object.entries(CROSSINGS)) {
            const b = el('button', 'rm-switch-btn', c.short);
            b.type = 'button';
            b.setAttribute('aria-pressed', String(k === key));
            b.setAttribute('aria-label', `${c.name} map`);
            b.addEventListener('click', (e) => { e.stopPropagation(); switchTo(st, k); });
            sw.append(b);
        }
        head.append(title, sw, close);

        const foot = el('div', 'rm-foot');
        const legend = el('div', 'rm-legend');
        const T = CFG.speedKmh;
        legend.setAttribute('aria-label', 'Colour is speed');
        for (const [k, text] of [['fast', `${T.fast}+`], ['slow', `${T.slow}–${T.fast}`], ['crawl', `${T.crawl}–${T.slow}`], ['jam', `<${T.crawl} km/h`]]) {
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
        range.step = 'any';
        range.setAttribute('aria-label', 'Reading time');
        const when = el('output', 'rm-when');
        controls.append(play, range, when);
        foot.append(legend, hint, controls);
        // The scale bar: a ruler in two halves under "0", the half way mark and the whole length with its unit.
        const scale = el('div', 'rm-scale');
        scale.setAttribute('role', 'img');
        scale.hidden = true;
        const nums = el('div', 'rm-scale-nums');
        const half = el('span', 'rm-scale-mid');
        const whole = el('span', 'rm-scale-end');
        nums.append(el('span', null, '0'), half, whole);
        const bar = el('div', 'rm-scale-bar');
        bar.append(el('i'), el('i'));
        scale.append(nums, bar);
        // Bottom right, above the footer: the location button over the scale bar.
        const br = el('div', 'rm-br');
        const locBtn = el('button', 'rm-loc');
        locBtn.type = 'button';
        locBtn.dataset.state = 'off';
        locBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 3.5 3.6 10.7l7.1 2.6 2.6 7.1z"/></svg><span aria-live="polite">My location</span>';
        locBtn.hidden = !geoOk();
        br.append(locBtn, scale);
        const msg = el('div', 'rm-msg');
        msg.hidden = true;
        const card = el('div', 'rm-leg');
        card.setAttribute('role', 'region');
        card.hidden = true;

        tile.append(mapEl, head, foot, br, card, msg);
        host.append(tile);

        const st = { key, tile, mapEl, asof: title.querySelector('.rm-asof'), play, range, when, msg, map: null,
            routes: [], frames: [], idx: 0, open: false, timer: null, banners: [], chips: [], cache: [], focus: null,
            sel: null, card, box: null, scale: { el: scale, half, whole, m: 0 }, locBtn, me: null };
        tiles[key] = st;

        tile.addEventListener('click', (e) => {
            if (!st.open && !e.target.closest('.maplibregl-ctrl')) location.hash = `#map/${key}`;
        });
        tile.addEventListener('keydown', (e) => {
            if (!st.open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); location.hash = `#map/${key}`; }
        });
        close.addEventListener('click', (e) => { e.stopPropagation(); closeMap(st); });
        play.addEventListener('click', () => togglePlay(st));
        locBtn.addEventListener('click', (e) => { e.stopPropagation(); locClick(st); });
        range.addEventListener('input', () => { stopPlay(st, false); showAt(st, +range.value, true); });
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
        st.cache = [];
        if (st.sel && !routes[st.sel.ri]?.legs?.[st.sel.li]) st.sel = null;
        if (st.sel && st.map) {
            const leg = routes[st.sel.ri].legs[st.sel.li];
            st.map.getSource('sel')?.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: slice(routes[st.sel.ri], leg.from, leg.to) } });
        }
        st.idx = atNewest || !shown ? st.frames.length - 1 : Math.max(0, st.frames.findIndex((f) => f.t >= shown));
        st.mins = st.frames.map((f) => (parseT(f.t) - parseT(st.frames[0].t)) / 60000);
        st.range.max = String(st.mins[st.mins.length - 1] || 0);
        st.range.disabled = st.frames.length < 2;
        st.play.disabled = st.frames.length < 2;
        st.box = routeBox(routes);
        st.core = coreBox(routes);
        if (st.map) {
            drawBanners(st);
            lock(st);
        }
        showFrame(st, st.idx);
        if (loc.on && loc.st === st && st.open) renderLoc(st);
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
            const { width, casing, offset } = LINE_PAINT;
            map.addSource('route', { type: 'geojson', data: empty() });
            map.addSource('sel', { type: 'geojson', data: empty() });
            // The selected leg: a soft white halo under the line, wider than its casing, so the speed colours on top
            // stay visible. Hidden while playing.
            const halo = ['interpolate', ['exponential', 1.5], ['zoom'], 10, 18, 13, 22, 15, 28, 18, 40];
            map.addLayer({ id: 'rm-sel', type: 'line', source: 'sel', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.75, 'line-blur': 4, 'line-width': halo, 'line-offset': offset } }, firstLabel);
            map.addLayer({ id: 'rm-case', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#05080b', 'line-width': casing, 'line-offset': offset, 'line-opacity': ['get', 'o'] } }, firstLabel);
            map.addLayer({ id: 'rm-line', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': width, 'line-offset': offset, 'line-opacity': ['get', 'o'] } }, firstLabel);
            // Your location's accuracy: a faint disc under the routes.
            map.addSource('me', { type: 'geojson', data: empty() });
            map.addLayer({ id: 'rm-me-acc', type: 'fill', source: 'me', paint: { 'fill-color': '#00f2fe', 'fill-opacity': 0.1 } }, 'rm-sel');
            map.addLayer({ id: 'rm-me-edge', type: 'line', source: 'me', paint: { 'line-color': '#00f2fe', 'line-opacity': 0.35, 'line-width': 1 } }, 'rm-sel');
            st.ready = true;
            drawBanners(st);
            lock(st);
            showFrame(st, st.idx);
        });
        map.on('move', () => updateScale(st));
        // Zoomed out past the routes' own limit (widened for the user's location), the queue labels have no room:
        // hidden, with the banners kept, until the map is back in.
        map.on('zoom', () => st.tile.classList.toggle('rm-far', map.getZoom() < (st.routesZoom ?? -Infinity) - 0.25));
        map.on('dragstart', () => { if (loc.st === st && loc.follow) setFollow(st, false); });
        map.on('load', () => { if (loc.on && loc.st === st && st.open) showFix(st); });
        map.on('zoomend', () => placeChips(st));
        // A tap on a line opens its leg's card; a tap off the lines closes it. A few pixels' slack for fingers.
        map.on('click', (e) => {
            if (!st.open) return;
            const { x, y } = e.point;
            const f = map.queryRenderedFeatures([[x - 8, y - 8], [x + 8, y + 8]], { layers: ['rm-line'] })[0];
            if (!f) return closeCard(st);
            const r = st.routes[f.properties.r];
            const li = f.properties.l;
            if (r && r.legs[li]) openCard(st, f.properties.r, li);
        });
        map.on('mouseenter', 'rm-line', () => { if (st.open) map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', 'rm-line', () => { map.getCanvas().style.cursor = ''; });
        new ResizeObserver(() => { map.resize(); lock(st); }).observe(st.mapEl);
    }

    const empty = () => ({ type: 'FeatureCollection', features: [] });

    // The scale bar at the map's middle: the longest 1, 2 or 5 x 10^n metres that fits CFG.scaleMaxPx.
    function updateScale(st) {
        const map = st.map;
        const H = st.mapEl.clientHeight;
        if (!map || !H) return;
        const a = map.unproject([0, H / 2]);
        const b = map.unproject([100, H / 2]);
        const perPx = metres([a.lat, a.lng], [b.lat, b.lng]) / 100;
        if (!(perPx > 0)) return;
        const most = CFG.scaleMaxPx * perPx;
        const p = 10 ** Math.floor(Math.log10(most));
        const m = [5, 2, 1].map((k) => k * p).find((v) => v <= most) || p;
        const sc = st.scale;
        sc.el.style.setProperty('--w', `${(m / perPx).toFixed(1)}px`);
        sc.el.hidden = false;
        if (m !== sc.m) {
            sc.m = m;
            const km = m >= 1000;
            const num = (v) => String(km ? +(v / 1000).toFixed(2) : v);
            sc.half.textContent = num(m / 2);
            sc.whole.textContent = `${num(m)} ${km ? 'km' : 'm'}`;
            sc.el.setAttribute('aria-label', `Scale: the bar is ${num(m)} ${km ? (m === 1000 ? 'kilometre' : 'kilometres') : 'metres'}`);
        }
        // The half way mark only where it clears the length beside it (a short bar on a narrow screen).
        sc.half.style.visibility = '';
        const h = sc.half.getBoundingClientRect(), w = sc.whole.getBoundingClientRect();
        if (h.width && w.width && h.right > w.left - 6) sc.half.style.visibility = 'hidden';
    }

    function setInteractive(st, on) {
        const m = st.map;
        for (const h of ['scrollZoom', 'boxZoom', 'dragPan', 'keyboard', 'doubleClickZoom', 'touchZoomRotate']) {
            if (on) m[h].enable(); else m[h].disable();
        }
        if (on) { m.touchZoomRotate.disableRotation(); m.keyboard.disableRotation(); }
        if (on && !m.hasControl(st.nav)) m.addControl(st.nav, 'top-right');
        if (!on && m.hasControl(st.nav)) m.removeControl(st.nav);
    }

    // Lines ([lng, lat] points) plus a margin in metres, as [[west, south], [east, north]].
    function boxOf(lines, marginM) {
        let s = 90, n = -90, w = 180, e = -180;
        for (const line of lines) for (const [lng, lat] of line) {
            s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lng); e = Math.max(e, lng);
        }
        const dLat = marginM / 111320;
        const dLng = dLat / Math.cos((((s + n) / 2) * Math.PI) / 180);
        return [[w - dLng, s - dLat], [e + dLng, n + dLat]];
    }
    // Both routes' whole lines plus marginM: the furthest the map zooms out.
    const routeBox = (routes) => boxOf(routes.map((r) => slice(r, 0, 1)), CFG.marginM);
    // The crossing's core: each route from CFG.coreBackM before its first checkpoint to its last checkpoint's exit.
    function coreBox(routes) {
        return boxOf(routes.map((r) => {
            const z = r.zones || [];
            if (!z.length) return slice(r, 0, 1);
            const from = Math.min(...z.map((x) => x.from));
            const to = Math.max(...z.map((x) => x.to));
            return slice(r, Math.max(0, from - CFG.coreBackM / r.len), to);
        }), CFG.coreMarginM);
    }
    const boxCentre = (b) => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2];

    // Keep the map on the routes. The furthest zoom out fits both routes (plus marginM) between the header and
    // the footer; panning stops at the edges of that view. The tile, and the open map when it opens, show the
    // crossing's core (coreBox) the same way. Recomputed whenever the map changes size (tile <-> full window),
    // since the overlays and the window's shape change too; the open map keeps the viewer's view unless `fit`.
    function lock(st, fit) {
        const map = st.map;
        if (!map || !st.box) return;
        const W = st.mapEl.clientWidth;
        const H = st.mapEl.clientHeight;
        if (!W || !H) return;
        const head = st.tile.querySelector('.rm-head');
        const foot = st.tile.querySelector('.rm-foot');
        const pad = {
            t: head.offsetHeight + CFG.edgePadPx,
            b: foot.offsetHeight + CFG.edgePadPx,
            l: CFG.sidePx,
            r: CFG.sidePx,
        };
        st.tile.style.setProperty('--rm-head', `${head.offsetHeight - 20}px`); // zoom buttons sit under the header
        // The scale bar sits just above the footer's content (the open footer's top is a see-through fade).
        const tops = [...foot.children].filter((c) => c.offsetParent).map((c) => c.getBoundingClientRect().top);
        if (tops.length) st.tile.style.setProperty('--rm-foot', `${Math.round(st.mapEl.getBoundingClientRect().bottom - Math.min(...tops)) + 6}px`);
        const MC = maplibregl.MercatorCoordinate;
        const innerW = Math.max(W - pad.l - pad.r, W / 3);
        const innerH = Math.max(H - pad.t - pad.b, H / 3);
        // A box at the zoom that fits it between the overlays, placed so it sits in the middle of that space.
        const view = (box, minZoom = -Infinity) => {
            const sw = MC.fromLngLat(box[0]);
            const ne = MC.fromLngLat(box[1]);
            const w = ne.x - sw.x;
            const h = sw.y - ne.y; // mercator y grows southwards
            const zoom = Math.max(minZoom, Math.min(CFG.maxZoom, Math.log2(Math.min(innerW / w, innerH / h) / 512)));
            const scale = 512 * 2 ** zoom; // pixels per mercator unit
            const cx = (sw.x + ne.x) / 2 + (pad.r - pad.l) / 2 / scale;
            const cy = (sw.y + ne.y) / 2 + (pad.b - pad.t) / 2 / scale;
            return { zoom, cx, cy, scale };
        };
        st.pad = pad;
        st.routesZoom = view(st.box).zoom; // the furthest out without the user's location
        const all = view(st.wide || st.box); // widened to take in the user's location (widen)
        const a = new MC(all.cx - W / 2 / all.scale, all.cy + H / 2 / all.scale).toLngLat();
        const b = new MC(all.cx + W / 2 / all.scale, all.cy - H / 2 / all.scale).toLngLat();
        map.setMaxBounds(null);
        map.setMinZoom(all.zoom);
        map.setMaxBounds([[a.lng, a.lat], [b.lng, b.lat]]);
        if (!st.open || fit || !st.viewSet) {
            const core = view(st.core || st.box, all.zoom);
            map.jumpTo({ center: new MC(core.cx, core.cy).toLngLat(), zoom: core.zoom });
            st.viewSet = true;
        }
        updateScale(st);
        placeBanners(st);
        placeChips(st);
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
                const was = focusOf(st);
                st.sel = null;
                st.map.getSource('sel')?.setData(empty());
                st.focus = was === r.direction ? null : r.direction;
                showFrame(st, st.idx);
            });
            const marker = new maplibregl.Marker({ element: btn, anchor: 'center' }).setLngLat(pointAt(r, CFG.bannerAt[0])).addTo(st.map);
            return { marker, btn, mins, route: r, dir: r.direction, label: d.label };
        });
        drawChips(st);
        placeBanners(st);
    }

    // Each banner at the first share in CFG.bannerAt where it sits clear of the header, footer, map edges and
    // the other banner, with its arrow turned the way the line goes there. Run when the view is fitted.
    function placeBanners(st) {
        if (!st.banners.length) return;
        const area = clearArea(st);
        const placed = scaleRect(st);
        // The preferred shares first, then every 5% along the line, for a view cropped to the crossing's core.
        const tries = [...CFG.bannerAt, ...Array.from({ length: 19 }, (_, i) => (i + 1) / 20)];
        for (const b of st.banners) {
            const size = [b.btn.offsetWidth, b.btn.offsetHeight];
            let pick = null;
            for (const f of tries) {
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
            const focus = shownFocus(st);
            b.btn.classList.toggle('rm-dim', !!focus && focus !== b.dir);
            b.btn.classList.toggle('rm-focus', focus === b.dir);
            b.btn.setAttribute('aria-pressed', String(focus === b.dir));
            b.btn.setAttribute('aria-label', `${b.label}: ${mins == null ? 'no reading' : `${Math.round(mins)} minutes`}.${st.open ? ' Show only this direction.' : ''}`);
        });
    }

    // ── Legs ────────────────────────────────────────────────────────────────
    // Each direction reads as two legs: from the start to the first checkpoint's exit, then on through the second
    // to the end. A leg has one label, fixed beside its checkpoint's entrance (its queue), and a card with its
    // minutes. `cp` is the leg's checkpoint section (null for a leg without one).
    function legsOf(route) {
        const secs = route.sections;
        const cps = secs.map((s, i) => (s.role === 'cp' ? i : -1)).filter((i) => i >= 0);
        const cut = cps.length ? cps[0] : secs.length - 1;
        const first = cps.length ? secs[cps[0]].name : null;
        return [secs.map((_, i) => i).filter((i) => i <= cut), secs.map((_, i) => i).filter((i) => i > cut)]
            .filter((idx) => idx.length)
            .map((idx, li) => {
                const cp = idx.map((i) => secs[i]).find((x) => x.role === 'cp') || null;
                const from = secs[idx[0]].from;
                const to = secs[idx[idx.length - 1]].to;
                return {
                    idx, cp, from, to,
                    anchor: cp ? cp.from : (from + to) / 2,
                    title: cp ? `Through ${cp.name}` : 'The rest of the way',
                    head: cp && CHECKPOINT_COUNTRY[cp.name] ? `${CHECKPOINT_COUNTRY[cp.name]} clearance` : cp ? cp.name : 'The rest of the way',
                    sub: li ? `From the ${first} exit to the end of the line` : 'From the start of the line to the checkpoint exit',
                };
            });
    }
    const legAt = (route, x) => Math.max(0, route.legs.findIndex((l) => x >= l.from && x < l.to));

    // Whole minutes that add up: `secs` shared out over `total` minutes by largest remainder, so a leg's parts add
    // up to the leg and the legs to the trip time on the banner.
    function splitMinutes(secs, total) {
        const sum = secs.reduce((a, b) => a + b, 0);
        if (!sum || total <= 0) return secs.map(() => 0);
        const exact = secs.map((x) => (x / sum) * total);
        const out = exact.map(Math.floor);
        let left = total - out.reduce((a, b) => a + b, 0);
        exact.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
        return out;
    }

    // One frame worked out once: per route, the line's speed runs, the queues, and each leg's queue and minutes.
    // A leg's minutes: its queue (through the booths where the slow line runs through them), the road into the
    // checkpoint outside the queue ("moving"), the checkpoint outside the queue, and the road after it.
    function frameData(st, idx) {
        if (st.cache[idx]) return st.cache[idx];
        const frame = st.frames[idx];
        const out = st.routes.map((r, ri) => {
            const reading = frame?.readings[ri];
            if (!reading) return { runs: [], queues: [], legs: r.legs.map(() => null) };
            const metresLong = reading.distance_m || r.len;
            const known = Array.isArray(reading.queues); // a file from before the fetcher sent queues
            const queues = known ? reading.queues : [];
            const sec = (a, b) => secOf(reading, metresLong, a, b);
            const parts = r.legs.map((leg) => {
                if (!leg.cp) return { q: null, qSec: 0, movSec: 0, cpSec: 0, afterSec: sec(leg.from, leg.to) };
                const cp = leg.cp;
                const q = queues.find((x) => x.cp === cp.name) || null;
                const outsideQ = (a, b) => sec(a, b) - (q ? sec(Math.max(a, q.from), Math.min(b, q.to)) : 0);
                return {
                    q,
                    qSec: q ? sec(q.from, q.to) : 0,
                    movSec: outsideQ(leg.from, cp.from),
                    cpSec: outsideQ(cp.from, cp.to),
                    afterSec: outsideQ(cp.to, leg.to),
                };
            });
            const legSec = parts.map((p) => p.qSec + p.movSec + p.cpSec + p.afterSec);
            const legMin = splitMinutes(legSec, Math.round((reading.sec ?? legSec.reduce((a, b) => a + b, 0)) / 60));
            const legs = r.legs.map((leg, li) => {
                const { q, qSec, movSec, cpSec, afterSec } = parts[li];
                const [qMin, movMin, cpMin, afterMin] = splitMinutes([qSec, movSec, cpSec, afterSec], legMin[li]);
                const queue = q ? partOf(reading, metresLong, q.from, q.to, 'queue') : null;
                const cp = leg.cp;
                const road = cp ? partOf(reading, metresLong, leg.from, cp.from, 'road') : null;
                const inCpM = q && cp ? Math.max(0, Math.min(q.to, cp.to) - Math.max(q.from, cp.from)) * metresLong : 0;
                // The leg's other slow runs, and where they are: behind the queue, before the checkpoint, inside it
                // or after it.
                const slow = (reading.slow || []).map(([a, b]) => [Math.max(a, leg.from), Math.min(b, leg.to)])
                    .filter(([a, b]) => b > a)
                    .map(([a, b]) => {
                        const p = partOf(reading, metresLong, a, b, 'slow');
                        let where = 'after the checkpoint';
                        if (cp && b <= cp.from + 1e-6) {
                            const ref = q && q.from >= b ? q.from : cp.from;
                            where = `${kmText((ref - b) * metresLong)} ${ref === cp.from ? 'before the checkpoint' : 'behind the queue'}`;
                        } else if (cp && a < cp.to) where = 'inside the checkpoint';
                        return p ? { len: p.len, kmh: p.kmh, where } : null;
                    }).filter(Boolean);
                return {
                    min: legMin[li], known, queue, road, back: !!q?.back, inCpM, slow,
                    qSec, movSec, cpSec, afterSec, qMin, movMin, cpMin, afterMin,
                };
            });
            return { runs: runsOf(reading, metresLong, r.zones), queues, legs };
        });
        st.cache[idx] = out;
        return out;
    }

    const minsText = (min, sec) => (min > 0 ? `${min} min` : sec > 0 ? '<1 min' : '0 min');
    // A leg's label: its queue's length, speed and minutes in it; with no queue, the length of the road into the
    // checkpoint and its minutes (no speed: a slow patch can put its average under the green line).
    const queueWord = (L, li) => (L.back && li ? 'Back to back' : 'Queue');
    function queueText(L, li) {
        if (!L) return 'No reading';
        if (!L.known) return 'Queue not in this reading';
        if (!L.queue) return L.road ? `No queue · ${kmText(L.road.len)} · ${minsText(L.movMin, L.movSec)}` : 'No queue';
        return `${queueWord(L, li)} ${kmText(L.queue.len)} · ${Math.round(L.queue.kmh)} km/h · ${minsText(L.qMin, L.qSec)}`;
    }
    // The same on a label, over two lines under its header: what the queue is and how long, then its speed and
    // minutes (with no queue, the road's length and minutes).
    function chipLines(L, li) {
        if (!L) return ['No reading', ''];
        if (!L.known) return ['Queue not in', 'this reading'];
        if (!L.queue) return ['No queue', L.road ? `${kmText(L.road.len)} · ${minsText(L.movMin, L.movSec)}` : ''];
        return [`${queueWord(L, li)} ${kmText(L.queue.len)}`, `${Math.round(L.queue.kmh)} km/h · ${minsText(L.qMin, L.qSec)}`];
    }
    const focusOf = (st) => (st.sel ? st.sel.dir : st.focus);
    // While playing, an open card neither outlines its leg nor greys the other direction, so the whole map plays;
    // a direction focused with its banner stays focused.
    const shownFocus = (st) => (st.timer ? st.focus : focusOf(st));
    // A label's border: the queue's speed colour, green with no queue (good news), plain with no reading.
    const chipColour = (L) => (!L || !L.known ? '' : L.queue ? queueColour(L.queue) : CFG.colours.fast);

    // ── One frame ───────────────────────────────────────────────────────────
    function showFrame(st, idx) {
        if (st.frames[idx]) showAt(st, st.mins[idx], true);
    }

    // The map at a point of the window, `T` minutes after its first reading. The lines blend the readings either
    // side of it; the labels, banners and card show the nearest reading, and are only rebuilt when that changes
    // (or `force`). The clock shows a reading's own time on a reading, else T in CFG.clockStepMin steps.
    function showAt(st, T, force) {
        const n = st.frames.length;
        if (!n) return;
        T = Math.max(0, Math.min(st.mins[n - 1], T));
        let a = 0;
        while (a < n - 1 && st.mins[a + 1] <= T) a++;
        const b = Math.min(n - 1, a + 1);
        const f = b > a ? (T - st.mins[a]) / (st.mins[b] - st.mins[a]) : 0;
        const idx = f < 0.5 ? a : b;
        const changed = force || idx !== st.idx;
        st.T = T;
        st.idx = idx;
        st.range.value = String(T);
        const onReading = f === 0 || f === 1;
        const at = parseT(st.frames[0].t) + (onReading ? T : Math.floor(T / CFG.clockStepMin) * CFG.clockStepMin) * 60000;
        const clock = new Date(at).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Singapore' });
        const ago = Math.round((Date.now() - at) / 60000);
        const label = `${clock} SGT`;
        st.asof.textContent = T >= st.mins[n - 1] ? `As of ${label}${ago > 2 ? ` · ${agoText(ago)}` : ''}` : `Playback ${label}`;
        st.when.textContent = `${label}${ago > 0 ? ` (${agoText(ago)})` : ''}`;
        if (!st.ready) return;
        const focus = shownFocus(st);
        drawLines(st, frameData(st, a), frameData(st, b), f, focus);
        if (!changed) return;
        renderBanners(st, st.frames[idx]);
        st.map.setLayoutProperty('rm-sel', 'visibility', st.timer ? 'none' : 'visible');
        renderChips(st, frameData(st, idx), focus);
        renderCard(st);
    }

    // ── Lines, and the blend between readings ───────────────────────────────
    // The line between two readings, a share `f` of the way from frame data `A` to `B` (f = 0: A as it is). A
    // queue's ends slide from one reading's place to the next: a new queue grows back from its front, a clearing one
    // shrinks into it. Each reading's colours slide with them: in each leg with a queue in either reading, that
    // reading's line is stretched piecewise between the leg's start, the queue's tail, its front and the leg's end,
    // onto where those ends are at `f` (slideRuns). So the red runs back up the road as a queue builds and drains
    // back into the checkpoint as it clears, its colours moving with it. Then the line is cut at every change of
    // colour in either stretched reading and every leg end; each piece takes the two readings' colours at its
    // middle, blended round the hue circle (green turns red by way of yellow and orange). Pieces with the same
    // colour and leg are joined.
    function queueEnds(qa, qb, cpName) {
        const a = qa.find((q) => q.cp === cpName);
        const b = qb.find((q) => q.cp === cpName);
        if (!a && !b) return null;
        return { A: a || { from: b.to, to: b.to }, B: b || { from: a.to, to: a.to } };
    }
    // One reading's runs, stretched in each leg from its own anchors (leg start, queue tail, queue front, leg end)
    // onto the blend's. `own` picks the reading: 'A' or 'B'.
    function slideRuns(runs, route, qa, qb, f, own) {
        const maps = [];
        for (const leg of route.legs) {
            const e = leg.cp && queueEnds(qa, qb, leg.cp.name);
            if (!e) continue;
            const src = [leg.from, e[own].from, e[own].to, leg.to];
            const dst = [leg.from, e.A.from + (e.B.from - e.A.from) * f, e.A.to + (e.B.to - e.A.to) * f, leg.to];
            maps.push({ src, dst });
        }
        if (!maps.length) return runs;
        const move = (x, m, k) => {
            const span = m.src[k + 1] - m.src[k];
            return span > 1e-9 ? m.dst[k] + ((x - m.src[k]) / span) * (m.dst[k + 1] - m.dst[k]) : m.dst[k + 1];
        };
        const out = [];
        for (const [x0, x1, c] of runs) {
            // Cut the run at every anchor it crosses, so each piece is moved by one straight stretch.
            const cuts = [x0, x1];
            for (const m of maps) for (const v of m.src) if (v > x0 && v < x1) cuts.push(v);
            cuts.sort((p, q) => p - q);
            for (let i = 1; i < cuts.length; i++) {
                const a = cuts[i - 1], b = cuts[i];
                const mid = (a + b) / 2;
                const m = maps.find((mm) => mid >= mm.src[0] && mid <= mm.src[3]);
                if (!m) { out.push([a, b, c]); continue; }
                let k = 0;
                while (k < 2 && mid > m.src[k + 1]) k++;
                const na = move(a, m, k), nb = move(b, m, k);
                if (nb - na > 1e-9) out.push([na, nb, c]);
            }
        }
        return out;
    }
    function drawLines(st, A, B, f, focus) {
        const features = [];
        st.routes.forEach((r, ri) => {
            const a = A[ri], b = B[ri];
            if (!(a?.runs || []).length && !(b?.runs || []).length) return;
            const t = f <= 0 || !(b?.runs || []).length ? 0 : f >= 1 || !(a?.runs || []).length ? 1 : f;
            const qa = a?.queues || [], qb = b?.queues || [];
            const runsA = t > 0 && t < 1 ? slideRuns(a.runs, r, qa, qb, t, 'A') : a?.runs || [];
            const runsB = t > 0 && t < 1 ? slideRuns(b.runs, r, qa, qb, t, 'B') : b?.runs || [];
            const cuts = new Set([0, 1]);
            for (const [x, y] of [...runsA, ...runsB]) { cuts.add(x); cuts.add(y); }
            for (const leg of r.legs) { cuts.add(leg.from); cuts.add(leg.to); }
            const xs = [...cuts].filter((x) => x >= 0 && x <= 1).sort((p, q) => p - q);
            const dim = !!focus && focus !== r.direction;
            let cur = null;
            const flush = () => { if (cur) features.push({ type: 'Feature', properties: { c: cur.c, o: 1, r: ri, l: cur.l }, geometry: { type: 'LineString', coordinates: slice(r, cur.from, cur.to) } }); };
            for (let k = 1; k < xs.length; k++) {
                const x0 = xs[k - 1], x1 = xs[k];
                if (x1 - x0 < 1e-6) continue;
                const m = (x0 + x1) / 2;
                const ca = colourAt(runsA, m), cb = colourAt(runsB, m);
                let c = t <= 0 ? ca : t >= 1 ? cb : mixColour(ca || cb, cb || ca, t);
                if (!c) { flush(); cur = null; continue; }
                if (dim) c = desaturate(c);
                const l = legAt(r, m);
                if (cur && cur.c === c && cur.l === l && Math.abs(cur.to - x0) < 1e-6) cur.to = x1;
                else { flush(); cur = { from: x0, to: x1, c, l }; }
            }
            flush();
        });
        st.map.getSource('route').setData({ type: 'FeatureCollection', features });
    }
    const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Blend two hex colours in HSL, the short way round the hue circle: green to red passes yellow and orange.
    function mixColour(a, b, t) {
        if (!a || !b || a === b || t <= 0) return a || b;
        if (t >= 1) return b;
        const A = hsl(a), B = hsl(b);
        let dh = B[0] - A[0];
        if (dh > 180) dh -= 360;
        if (dh < -180) dh += 360;
        return hex((A[0] + dh * t + 360) % 360, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
    }
    function desaturate(c) {
        const [h, s, l] = hsl(c);
        return hex(h, s * CFG.dim.saturation, l * CFG.dim.lightness);
    }
    function hsl(c) {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
        const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
        if (!d) return [0, 0, l];
        const s = d / (1 - Math.abs(2 * l - 1));
        const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return [(h * 60 + 360) % 360, s, l];
    }
    function hex(h, s, l) {
        const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
        const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
        return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
    }

    // ── Leg labels ──────────────────────────────────────────────────────────
    function drawChips(st) {
        for (const c of st.chips) c.marker.remove();
        st.chips = [];
        st.routes.forEach((r, ri) => r.legs.forEach((leg, li) => {
            if (!leg.cp) return; // a leg without a checkpoint has no queue to show
            const btn = el('button', 'rm-chip');
            btn.type = 'button';
            btn.style.setProperty('--d', DIRS[r.direction]?.color || '#fff');
            const main = el('span', 'rm-chip-main');
            const sub = el('span', 'rm-chip-sub');
            btn.append(el('span', 'rm-chip-head', `${DIRS[r.direction]?.label || ''} · ${leg.head}`), main, sub);
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!st.open) return;
                if (st.sel && st.sel.ri === ri && st.sel.li === li) closeCard(st); else openCard(st, ri, li);
            });
            const marker = new maplibregl.Marker({ element: btn, anchor: 'center' }).setLngLat(pointAt(r, leg.anchor)).addTo(st.map);
            st.chips.push({ btn, main, sub, marker, ri, li, route: r, leg, dir: r.direction });
        }));
    }

    // A zoom-dependent line paint value at zoom z: linear between the stops of an ['interpolate', ...] list.
    function atZoom(stops, z) {
        const s = stops.slice(3);
        if (z <= s[0]) return s[1];
        for (let i = 2; i < s.length; i += 2) {
            if (z <= s[i]) return s[i - 1] + ((z - s[i - 2]) / (s[i] - s[i - 2])) * (s[i + 1] - s[i - 1]);
        }
        return s[s.length - 1];
    }
    // How far a point is from a rectangle (0 inside it), and a segment from it (0 where they cross).
    function pointRect(p, r) {
        const dx = Math.max(r.left - p.x, 0, p.x - r.right);
        const dy = Math.max(r.top - p.y, 0, p.y - r.bottom);
        return Math.hypot(dx, dy);
    }
    function pointSeg(p, a, b) {
        const vx = b.x - a.x, vy = b.y - a.y;
        const l2 = vx * vx + vy * vy;
        const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2)) : 0;
        return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
    }
    function crosses(a, b, c, d) {
        const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
        return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
    }
    function segRect(a, b, r) {
        if (!pointRect(a, r) || !pointRect(b, r)) return 0;
        const k = [{ x: r.left, y: r.top }, { x: r.right, y: r.top }, { x: r.right, y: r.bottom }, { x: r.left, y: r.bottom }];
        if (k.some((c, i) => crosses(a, b, c, k[(i + 1) % 4]))) return 0;
        return Math.min(pointRect(a, r), pointRect(b, r), ...k.map((c) => pointSeg(c, a, b)));
    }

    // Open map only, on a fitted or zoomed view, never per frame. Each label sits on its direction's side of the
    // screen (DIRS.side), pinned by its edge nearest the line, beside its checkpoint's entrance or up to
    // CFG.chipBackM further back along its line, and up to CFG.chipOffsetPx away from that point. It is placed
    // clear of every route line on the map (both directions: the drawn width, its offset from the road's centre
    // and CFG.chipLineGapPx more), of the banners, the other labels, the header and footer and the map's edges:
    // the clear place nearest its checkpoint's entrance; failing that, where it spills and overlaps least. Its
    // size is its longest text in the window. It never swaps sides, so To Johor's labels are always on one side
    // and To Singapore's on the other. Playback then changes its words, never its place: a longer text grows away
    // from the line.
    function placeChips(st) {
        if (!st.open || !st.chips.length) return;
        const area = clearArea(st);
        const box = st.mapEl.getBoundingClientRect();
        const z = st.map.getZoom();
        const buf = atZoom(LINE_PAINT.casing, z) / 2 + Math.abs(atZoom(LINE_PAINT.offset, z)) + CFG.chipLineGapPx;
        const at = (lngLat) => {
            const p = st.map.project(lngLat);
            return { x: box.left + p.x, y: box.top + p.y };
        };
        const segs = [];
        for (const r of st.routes) {
            const pts = (r.shape || []).map(([lat, lng]) => at([lng, lat]));
            for (let k = 1; k < pts.length; k++) segs.push([pts[k - 1], pts[k]]);
        }
        const taken = [...st.banners.map((b) => b.btn.getBoundingClientRect()), ...scaleRect(st)];
        const spill = (r) => Math.max(0, area.left - r.left) + Math.max(0, r.right - area.right)
            + Math.max(0, area.top - r.top) + Math.max(0, r.bottom - area.bottom);
        // How deep a label sits in the banners and placed labels: the lesser of each overlap's width and height.
        const clash = (r) => taken.reduce((n, o) => n + Math.max(0, Math.min(Math.min(r.right, o.right) - Math.max(r.left, o.left),
            Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top))), 0);
        const onLine = (r) => segs.reduce((n, [a, b]) => n + Math.max(0, buf - segRect(a, b, r)), 0);
        const offsets = [];
        for (const dx of CFG.chipOffsetPx.x) for (const dy of CFG.chipOffsetPx.y) offsets.push([dx, dy]);
        offsets.sort((p, q) => Math.hypot(...p) - Math.hypot(...q));
        for (const c of st.chips) {
            const shown = [c.main.textContent, c.sub.textContent];
            const widest = ['', ''];
            for (let i = 0; i < st.frames.length; i++) {
                chipLines(frameData(st, i)[c.ri].legs[c.li], c.li).forEach((t, k) => { if (t.length > widest[k].length) widest[k] = t; });
            }
            c.main.textContent = widest[0];
            c.sub.textContent = widest[1] || '\u00a0';
            const side = DIRS[c.dir]?.side || -1;
            const anchor = side < 0 ? 'right' : 'left';
            if (c.anchor !== anchor) {
                c.marker.remove();
                c.marker = new maplibregl.Marker({ element: c.btn, anchor });
                c.anchor = anchor;
            }
            c.marker.setLngLat(pointAt(c.route, c.leg.anchor)).addTo(st.map);
            const w = c.btn.offsetWidth;
            const h = c.btn.offsetHeight;
            const home = at(pointAt(c.route, c.leg.anchor));
            // Every place: each share back along the line, each offset from it; cost first, then distance from the
            // checkpoint's entrance.
            let best = null;
            for (const m of CFG.chipBackM) {
                const f = Math.max(c.leg.from, c.leg.anchor - m / c.route.len);
                const p = at(pointAt(c.route, f));
                // Its side of its own line there: every corner on the same side of the line's direction (over
                // CFG.chipSideM either side, so a checkpoint's loop does not turn it) as a point
                // off to `side` of the screen; not tested where the line runs across the screen (under about 24
                // degrees from level), where neither side of it is the screen's left or right.
                const q0 = at(pointAt(c.route, Math.max(0, f - CFG.chipSideM / c.route.len)));
                const q1 = at(pointAt(c.route, Math.min(1, f + CFG.chipSideM / c.route.len)));
                const cross = (x, y) => (q1.x - q0.x) * (y - p.y) - (q1.y - q0.y) * (x - p.x);
                const dxl = q1.x - q0.x, dyl = q1.y - q0.y;
                const want = Math.abs(dyl) >= 0.4 * Math.hypot(dxl, dyl) ? Math.sign(cross(p.x + side * 100, p.y)) : 0;
                for (const [dx, dy] of offsets) {
                    const ox = side * dx;
                    const x = p.x + ox;
                    const y = p.y + dy;
                    const rect = { left: side < 0 ? x - w : x, right: side < 0 ? x : x + w, top: y - h / 2, bottom: y + h / 2 };
                    if (want && [[rect.left, rect.top], [rect.right, rect.top], [rect.right, rect.bottom], [rect.left, rect.bottom]]
                        .some(([cx, cy]) => Math.sign(cross(cx, cy)) === -want)) continue;
                    const bad = spill(rect) * 4 + onLine(rect) + clash(rect);
                    const far = Math.hypot((rect.left + rect.right) / 2 - home.x, y - home.y);
                    if (!best || bad < best.bad || (bad === best.bad && far < best.far)) best = { f, ox, dy, bad, far, rect };
                }
            }
            if (!best) { // nowhere on its side (a line doubling back on itself): beside the entrance
                const x = home.x + side * 14;
                best = { f: c.leg.anchor, ox: side * 14, dy: 0, rect: { left: side < 0 ? x - w : x, right: side < 0 ? x : x + w, top: home.y - h / 2, bottom: home.y + h / 2 } };
            }
            c.marker.setOffset([best.ox, best.dy]).setLngLat(pointAt(c.route, best.f));
            taken.push(best.rect);
            [c.main.textContent, c.sub.textContent] = shown;
        }
    }

    function renderChips(st, data, focus) {
        for (const c of st.chips) {
            const L = data[c.ri].legs[c.li];
            const [main, sub] = chipLines(L, c.li);
            c.main.textContent = main;
            c.sub.textContent = sub || '\u00a0';
            c.btn.style.setProperty('--q', chipColour(L));
            c.btn.classList.toggle('rm-chip--none', !L);
            c.btn.classList.toggle('rm-chip--off', !!focus && focus !== c.dir);
            const on = !!st.sel && st.sel.ri === c.ri && st.sel.li === c.li;
            c.btn.classList.toggle('rm-chip--on', on);
            c.btn.setAttribute('aria-expanded', String(on));
            c.btn.setAttribute('aria-label', `${DIRS[c.dir]?.label || ''}, ${c.leg.head}: ${queueText(L, c.li)}. Show minutes over time.`);
        }
    }

    // ── Leg card ────────────────────────────────────────────────────────────
    // Tap a label or the line: the leg is outlined, the other direction greyed, and a card docked above the
    // footer gives the leg's minutes now (queue, checkpoint, road) and one bar per reading over the window.
    function openCard(st, ri, li) {
        const r = st.routes[ri];
        if (!r || !r.legs[li]) return;
        st.sel = { ri, li, dir: r.direction };
        st.focus = null;
        st.map.getSource('sel').setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: slice(r, r.legs[li].from, r.legs[li].to) } });
        showFrame(st, st.idx);
    }
    function closeCard(st) {
        if (!st.sel) return;
        st.sel = null;
        st.map?.getSource('sel')?.setData(empty());
        showFrame(st, st.idx);
    }

    function renderCard(st) {
        const card = st.card;
        st.tile.classList.toggle('rm-legopen', !!st.sel && st.open);
        if (!st.sel || !st.open) { card.hidden = true; return; }
        card.style.bottom = `${st.tile.querySelector('.rm-foot').offsetHeight + 8}px`; // above the footer, which is shorter with a card open on phones
        const { ri, li } = st.sel;
        const r = st.routes[ri];
        const leg = r.legs[li];
        const d = DIRS[r.direction] || DIRS.SG_TO_MY;
        const L = frameData(st, st.idx)[ri].legs[li];
        card.hidden = false;
        card.style.setProperty('--c', d.color);
        card.setAttribute('aria-label', `${d.label}, ${leg.title}`);

        const head = el('div', 'rm-leg-head');
        const title = el('div', 'rm-leg-title');
        title.append(el('strong', null, `${d.label} · ${leg.title}`), el('span', null, leg.sub));
        const x = el('button', 'rm-leg-close');
        x.type = 'button';
        x.setAttribute('aria-label', 'Close');
        x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        x.addEventListener('click', () => closeCard(st));
        head.append(title, x);
        const q = el('p', `rm-leg-q${L ? '' : ' rm-chip--none'}`, queueText(L, li));
        q.style.setProperty('--q', chipColour(L));
        card.replaceChildren(head, q);
        if (!L) return;

        const keys = el('p', 'rm-leg-keys');
        keys.append(el('b', 'rm-leg-total', `${minsText(L.min, L.qSec + L.movSec + L.cpSec + L.afterSec)} for this leg`));
        const key = (colour, name, min, sec) => {
            const k = el('span');
            const i = el('i');
            i.style.background = colour;
            k.append(i, `${name} `, el('b', null, minsText(min, sec)));
            keys.append(k);
        };
        if (L.queue) key(queueColour(L.queue), 'Queue', L.qMin, L.qSec);
        if (L.movSec) key(CFG.barColours.moving, 'Moving', L.movMin, L.movSec);
        if (L.cpSec) key(CFG.barColours.cp, 'Checkpoint', L.cpMin, L.cpSec);
        if (L.afterSec) key(CFG.barColours.after, 'Road after', L.afterMin, L.afterSec);
        card.append(keys);
        if (L.queue && L.inCpM >= rule().minM) {
            card.append(el('p', 'rm-leg-note', `${kmText(L.inCpM)} of the queue is inside the checkpoint: the slow line runs on through the booths.`));
        }
        for (const x of L.slow) {
            card.append(el('p', 'rm-leg-note', `Also slow: ${kmText(x.len)} at ${Math.round(x.kmh)} km/h, ${x.where}. It is not counted as this queue.`));
        }
        if (L.back) {
            card.append(el('p', 'rm-leg-note', li
                ? 'The queue fills the road back to the first checkpoint, so a wait there is likely tail-back from this one.'
                : 'The queue reaches the start of the line, so it may be longer than shown.'));
        }
        if (st.frames.length > 1) {
            card.append(legChart(st, ri, li));
            card.append(el('p', 'rm-leg-foot', `Minutes for this leg at each reading, last ${CFG.playbackHours} h. Tap a bar to see the map then.`));
        }
    }

    // One stacked bar per reading (no in-between values made up): queue at the base in its speed colour, then the
    // moving road behind it, the checkpoint and the road after, in the order of the card's keys. The bar on the map now is bright, the rest faded. Built with DOM calls, so no data
    // is parsed as markup.
    function legChart(st, ri, li) {
        const NS = 'http://www.w3.org/2000/svg';
        const make = (tag, attrs, text) => {
            const n = document.createElementNS(NS, tag);
            for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
            if (text != null) n.textContent = text;
            return n;
        };
        const W = 320, H = 136, L0 = 24, B = 18, T = 18;
        const data = st.frames.map((_, i) => frameData(st, i)[ri].legs[li]);
        const most = Math.max(5, ...data.map((x) => (x ? (x.qSec + x.movSec + x.cpSec + x.afterSec) / 60 : 0)));
        const step = [5, 10, 15, 20, 30, 60].find((s) => most / s <= 3) || 120;
        const top = Math.ceil(most / step) * step;
        const y = (m) => T + (H - T - B) * (1 - m / top);
        const svg = make('svg', { class: 'rm-chart', viewBox: `0 0 ${W} ${H}`, role: 'img' });
        svg.setAttribute('aria-label', `Minutes for this leg at each reading over the last ${CFG.playbackHours} hours`);
        svg.append(make('text', { x: L0 - 5, y: 7, 'text-anchor': 'end' }, 'min'));
        for (let v = 0; v <= top; v += step) {
            svg.append(make('line', { x1: L0, x2: W, y1: y(v), y2: y(v), class: v ? 'rm-grid' : 'rm-base' }));
            svg.append(make('text', { x: L0 - 5, y: y(v) + 3, 'text-anchor': 'end' }, String(v)));
        }
        const slot = (W - L0) / data.length;
        const bw = Math.max(6, Math.min(24, slot * 0.68));
        let lastHour = null;
        data.forEach((x, i) => {
            const g = make('g', { class: `rm-bar${i === st.idx ? ' rm-cur' : ''}`, 'data-i': i });
            const bx = L0 + slot * i + (slot - bw) / 2;
            g.append(make('rect', { x: L0 + slot * i, y: 0, width: slot, height: H, fill: 'transparent' }));
            const t = st.frames[i].t;
            g.append(make('title', {}, x ? `${clockOf(t)}: ${minsText(x.min, 1)}, ${queueText(x, li)}` : `${clockOf(t)}: no reading`));
            if (x) {
                let base = 0;
                const B = CFG.barColours;
                for (const [sec, colour] of [[x.qSec, x.queue ? queueColour(x.queue) : null], [x.movSec, B.moving], [x.cpSec, B.cp], [x.afterSec, B.after]]) {
                    if (!sec || !colour) continue;
                    const m = sec / 60;
                    g.append(make('rect', { x: bx, y: y(base + m), width: bw, height: Math.max(0.5, y(base) - y(base + m)), fill: colour }));
                    base += m;
                }
                if (i === st.idx) g.append(make('text', { x: bx + bw / 2, y: y(base) - 3, 'text-anchor': 'middle', class: 'rm-val' }, String(x.min)));
            } else {
                g.append(make('line', { x1: bx, x2: bx + bw, y1: y(0) - 1, y2: y(0) - 1, class: 'rm-gap' }));
            }
            const [hh, mm] = t.slice(11, 16).split(':').map(Number);
            if (mm < 20 && hh !== lastHour) {
                lastHour = hh;
                g.append(make('text', { x: bx + bw / 2, y: H - 4, 'text-anchor': 'middle' }, `${hh % 12 || 12} ${hh < 12 ? 'am' : 'pm'}`));
            }
            svg.append(g);
        });
        svg.addEventListener('click', (e) => {
            const g = e.target.closest('[data-i]');
            if (!g) return;
            stopPlay(st);
            showFrame(st, +g.getAttribute('data-i'));
        });
        return svg;
    }

    // ── Playback ────────────────────────────────────────────────────────────
    // Play from here (from the start if at the end) at CFG.playMinPerSec, one animation frame at a time.
    function togglePlay(st) {
        if (st.timer) return stopPlay(st);
        const end = st.mins[st.mins.length - 1];
        if (st.T >= end) st.T = 0;
        st.play.textContent = 'Pause';
        const stepped = reducedMotion();
        let last = performance.now();
        let since = 0;
        const tick = (now) => {
            if (!st.timer) return;
            const dt = now - last;
            last = now;
            if (stepped) { // one reading per CFG.playStepMs, no blending
                since += dt;
                if (since >= CFG.playStepMs) { since = 0; showFrame(st, st.idx + 1); }
            } else {
                showAt(st, st.T + (dt / 1000) * CFG.playMinPerSec);
            }
            if (st.T >= end) return stopPlay(st);
            st.timer = requestAnimationFrame(tick);
        };
        st.timer = requestAnimationFrame(tick);
        showAt(st, st.T, true);
    }
    // Stopping brings back the card's outline and greying, and (unless the slider is being dragged) settles on the
    // nearest reading, so a paused map shows a real reading.
    function stopPlay(st, settle = true) {
        if (!st.timer) return;
        cancelAnimationFrame(st.timer);
        st.timer = null;
        st.play.textContent = 'Play';
        if (settle) showFrame(st, st.idx); else showAt(st, st.T, true);
    }

    // ── Your location ───────────────────────────────────────────────────────
    // One button on the open map, bottom right above the scale, and a dot; no other panel. Off: a "My location"
    // pill. Tapped: the browser asks once for permission, then the map flies to a dot at the user's GPS position and
    // follows it (solid button). Dragging the map stops following (outlined button: tap to recentre); tapping while
    // following turns location off. The dot glides from fix to fix, with its accuracy as a shaded circle and a cone
    // the way it is heading once moving. The button says what it is doing in a word or two: "Locating…", how far
    // away the crossing is when the user is off the map (tap: turn off), or the other crossing's name when that one
    // is nearer (tap: show it). The position stays in this page: nothing is sent or stored but an on/off choice in
    // localStorage, so a later visit shows the dot again (without moving the map) when the browser still allows
    // it. Location stops when the map closes; it carries over a switch of crossing.
    // Approaching: within CFG.locate.widenM of the crossing (and not nearer the other one), the map's zoom-out limit
    // and pan bounds widen to take the user in, and following keeps both the user and the crossing's core in frame
    // until the user reaches the routes; from there it centres on them. Location off puts the bounds back.
    const LOC_KEY = 'rm-location';
    const geoOk = () => !!(window.isSecureContext && navigator.geolocation);
    const loc = { on: false, follow: false, wantFly: false, watch: null, fix: null, shown: null, anim: null, wake: null,
        st: null, blocked: false };
    const store = (v, k = '') => { try { localStorage.setItem(LOC_KEY + k, v); } catch (_) { /* private mode */ } };
    const stored = (k = '') => { try { return localStorage.getItem(LOC_KEY + k); } catch (_) { return null; } };
    const distText = (m) => (m < 1000 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : kmText(m));

    function locClick(st) {
        if (!loc.on) return startLocate(st, true);
        if (!loc.fix) return; // still finding it
        if (!inView(st)) {
            const near = nearer(st);
            if (near) { loc.follow = true; loc.wantFly = true; return switchTo(st, near.key); }
            return stopLocate(true);
        }
        if (loc.follow) return stopLocate(true);
        setFollow(st, true);
        flyToMe(st, false);
    }

    function startLocate(st, follow) {
        if (!geoOk() || loc.on) return;
        loc.on = true;
        loc.follow = follow;
        loc.wantFly = follow;
        loc.st = st;
        loc.blocked = false;
        loc.watch = navigator.geolocation.watchPosition(onFix, onFixError, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
        if (follow) store('on');
        keepAwake();
        renderLoc(st);
    }

    function stopLocate(byUser) {
        if (loc.watch != null) navigator.geolocation.clearWatch(loc.watch);
        cancelAnimationFrame(loc.anim);
        Object.assign(loc, { on: false, follow: false, wantFly: false, watch: null, fix: null, shown: null });
        if (byUser) store('off');
        keepAwake();
        for (const st of Object.values(tiles)) { detachMe(st); renderLoc(st); }
    }

    function onFix(pos) {
        const c = pos.coords;
        const prev = loc.fix;
        const moving = c.heading != null && !Number.isNaN(c.heading) && (c.speed || 0) * 3.6 >= CFG.locate.headingKmh;
        const heading = moving ? c.heading : prev && Date.now() - prev.t < CFG.locate.headingKeepMs ? prev.heading : null;
        loc.fix = { lng: c.longitude, lat: c.latitude, acc: c.accuracy || 0, heading, t: Date.now() };
        const st = loc.st;
        if (st && st.open) showFix(st);
    }

    function onFixError(err) {
        const st = loc.st;
        if (err.code !== 1) return; // no fix yet or a timeout: the watch keeps trying, the button keeps "Locating…"
        // Permission denied: the button says so for a while, then goes back to off.
        stopLocate(false);
        store('off');
        loc.blocked = true;
        if (st) renderLoc(st);
        setTimeout(() => { loc.blocked = false; if (st) renderLoc(st); }, 6000);
    }

    const inView = (st) => {
        const b = st.map?.getMaxBounds();
        return !!(loc.fix && b && b.contains([loc.fix.lng, loc.fix.lat]));
    };

    // Put the newest fix on this map: glide the dot, follow with the camera, refresh the button and the panel.
    function showFix(st) {
        const fix = loc.fix;
        if (!fix || !st.map) return;
        if (!st.me) {
            const node = el('div', 'rm-me');
            node.append(el('i', 'rm-me-cone'), el('i', 'rm-me-pulse'), el('i', 'rm-me-dot'));
            st.me = new maplibregl.Marker({ element: node, anchor: 'center' }).setLngLat([fix.lng, fix.lat]).addTo(st.map);
            loc.shown = null;
        }
        const node = st.me.getElement();
        node.classList.toggle('rm-me--heading', fix.heading != null);
        node.classList.toggle('rm-me--rough', fix.acc > CFG.locate.roughM);
        if (fix.heading != null) node.style.setProperty('--h', `${Math.round(fix.heading)}deg`);
        const to = [fix.lng, fix.lat];
        widen(st);
        const here = inView(st);
        const smooth = !reducedMotion() && !!loc.shown;
        const ms = smooth ? CFG.locate.glideMs : 0;
        glide(st, to, ms);
        if (here && loc.wantFly) {
            loc.wantFly = false;
            flyToMe(st, true);
        } else if (here && loc.follow) {
            const cam = approach(st);
            if (cam) st.map.easeTo({ ...cam, duration: ms, easing: (t) => t });
            else if (loc.framed) st.map.easeTo({ center: to, zoom: Math.max(st.map.getZoom(), CFG.locate.zoom), duration: smooth ? 1200 : 0 });
            else st.map.easeTo({ center: to, duration: ms, easing: (t) => t });
            loc.framed = !!cam;
        } else if (!here) {
            if (loc.follow || loc.wantFly) { loc.follow = false; loc.wantFly = false; keepAwake(); }
        }
        renderLoc(st);
    }

    function flyToMe(st, first) {
        const fix = loc.fix;
        if (!fix) return;
        const cam = approach(st);
        loc.framed = !!cam;
        if (cam) {
            if (reducedMotion()) st.map.jumpTo(cam); else st.map.flyTo({ ...cam, duration: 1200, essential: true });
            return;
        }
        const zoom = Math.max(st.map.getZoom(), first ? CFG.locate.zoom : CFG.locate.zoom - 1);
        if (reducedMotion()) st.map.jumpTo({ center: [fix.lng, fix.lat], zoom });
        else st.map.flyTo({ center: [fix.lng, fix.lat], zoom, duration: 1200, essential: true });
    }

    // Move the dot (and its accuracy circle) from where it is drawn to `to` over `ms`, in step with the camera.
    function glide(st, to, ms) {
        cancelAnimationFrame(loc.anim);
        const from = loc.shown || to;
        const t0 = performance.now();
        const step = (now) => {
            const k = ms ? Math.min(1, (now - t0) / ms) : 1;
            loc.shown = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
            st.me?.setLngLat(loc.shown);
            if (st.ready) st.map.getSource('me')?.setData(circle(loc.shown, loc.fix?.acc || 0));
            if (k < 1) loc.anim = requestAnimationFrame(step);
        };
        step(t0);
    }

    function circle([lng, lat], m) {
        if (!m) return empty();
        const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
        const ring = [];
        for (let i = 0; i <= 48; i++) {
            const a = (i / 48) * 2 * Math.PI;
            ring.push([lng + (m * Math.cos(a)) / kx, lat + (m * Math.sin(a)) / ky]);
        }
        return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
    }

    function detachMe(st) {
        st.me?.remove();
        st.me = null;
        if (st.ready) st.map.getSource('me')?.setData(empty());
        if (st.wide) { st.wide = null; st.wideAt = null; lock(st); }
    }

    const inBox = (b, [lng, lat]) => lng >= b[0][0] && lng <= b[1][0] && lat >= b[0][1] && lat <= b[1][1];

    // The map's bounds with the user in them, when location is on and the user is within CFG.locate.widenM of this
    // crossing and not nearer the other one; else the routes' own. Re-locked when the user has moved 1 km since.
    function widen(st) {
        const fix = loc.fix;
        const want = !!(fix && loc.on && loc.st === st && st.routes.length
            && crossingDistance(st.key, fix) <= CFG.locate.widenM && !nearer(st));
        if (!want) {
            if (st.wide) { st.wide = null; st.wideAt = null; lock(st); }
            return;
        }
        const p = [fix.lng, fix.lat];
        if (st.wide && st.wideAt && metres([p[1], p[0]], [st.wideAt[1], st.wideAt[0]]) < 1000) return;
        st.wideAt = p;
        st.wide = boxOf([...st.routes.map((r) => slice(r, 0, 1)), [p]], CFG.locate.widenPadM);
        lock(st);
    }

    // Following off the routes: a camera with the user and the crossing's core both in view, clear of the header,
    // the footer and the button stack; null once the user is on the routes (then the camera centres on them).
    function approach(st) {
        const fix = loc.fix;
        const p = [fix.lng, fix.lat];
        if (!st.core || !st.pad || inBox(st.box, p)) return null;
        const b = boxOf([[p], st.core], 150);
        const stack = st.tile.querySelector('.rm-br')?.offsetWidth || 0;
        return st.map.cameraForBounds(b, { padding: { top: st.pad.t, bottom: st.pad.b, left: st.pad.l + 24, right: st.pad.r + Math.min(stack, 80) } }) || null;
    }

    function setFollow(st, on) {
        loc.follow = on;
        keepAwake();
        renderLoc(st);
    }

    // The button: off (a pill with its name), busy (finding a fix), away (the fix is off this map: how far, or the
    // nearer crossing's name), free (tap to recentre) and follow. Its short text is announced when it changes.
    function renderLoc(st) {
        const b = st.locBtn;
        const state = loc.blocked ? 'blocked' : !loc.on || loc.st !== st ? 'off' : !loc.fix ? 'busy' : !inView(st) ? 'away' : loc.follow ? 'follow' : 'free';
        let text = { off: 'My location', busy: 'Locating…', blocked: 'Location blocked' }[state] || '';
        let label = {
            off: 'Show my location. It stays on this device.',
            busy: 'Finding your location',
            blocked: 'Location is blocked for this site. Allow it in your browser’s site settings, then tap again.',
            free: 'Centre the map on me',
            follow: 'Stop showing my location',
        }[state];
        if (state === 'away') {
            const near = nearer(st);
            const here = crossingDistance(st.key, loc.fix);
            if (near) {
                text = `${CROSSINGS[near.key].short} · ${distText(near.m)}`;
                label = `You are ${distText(near.m)} from ${CROSSINGS[near.key].name}, nearer than this crossing. Show it.`;
            } else {
                text = Number.isFinite(here) ? `${distText(here)} away` : 'Off this map';
                label = `You are ${Number.isFinite(here) ? `${distText(here)} from ${CROSSINGS[st.key].name}` : 'off this map'}. Your dot shows when you are on the map. Turn location off.`;
            }
        }
        b.dataset.state = state;
        b.classList.toggle('rm-loc--text', !!text);
        if (b.lastChild.textContent !== text) b.lastChild.textContent = text;
        b.setAttribute('aria-pressed', String(!['off', 'blocked'].includes(state)));
        b.setAttribute('aria-label', label);
        b.title = label;
    }

    // Screen kept on while following a drive, where the browser allows it.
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
        } catch (_) { /* refused (battery saver, iframe): the screen sleeps as usual */ }
    }

    // How far the fix is from a crossing: to the nearest middle of any of its checkpoints.
    function crossingDistance(key, fix) {
        let best = Infinity;
        for (const id of CROSSINGS[key].routes) {
            const r = snapshot?.routes?.[id];
            if (!r?.len) continue;
            for (const z of r.zones || []) {
                const [lng, lat] = pointAt(r, (z.from + z.to) / 2);
                best = Math.min(best, metres([fix.lat, fix.lng], [lat, lng]));
            }
        }
        return best;
    }

    // The other crossing, when the fix is within CFG.locate.nearM of it and clearly nearer to it than to this one.
    function nearer(st) {
        if (!loc.fix) return null;
        const here = crossingDistance(st.key, loc.fix);
        const key = Object.keys(CROSSINGS).find((k) => k !== st.key);
        const m = key ? crossingDistance(key, loc.fix) : Infinity;
        return m <= CFG.locate.nearM && m < here * 0.7 ? { key, m } : null;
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
        if (st.map) { st.map.resize(); lock(st, true); setInteractive(st, true); showFrame(st, st.idx); }
        (st.focusSwitch ? st.tile.querySelector('.rm-switch-btn[aria-pressed="true"]') : st.tile.querySelector('.rm-close')).focus();
        st.focusSwitch = false;
        if (loc.on) {
            loc.st = st;
            loc.shown = null;
            if (loc.fix) showFix(st);
        } else if (geoOk() && stored() === 'on' && navigator.permissions) {
            // Turned on before and still allowed: show the dot again, without moving the map.
            navigator.permissions.query({ name: 'geolocation' })
                .then((p) => { if (p.state === 'granted' && st.open && !loc.on) startLocate(st, false); })
                .catch(() => {});
        }
        renderLoc(st);
    }

    // From one open map to the other in one step: the hash is replaced, not pushed, so Back and the close button
    // still return to the summary.
    function switchTo(st, key) {
        if (!st.open || key === st.key || !tiles[key]) return;
        tiles[key].pushed = st.pushed;
        tiles[key].focusSwitch = true;
        location.replace(`#map/${key}`);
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
        st.sel = null;
        st.map?.getSource('sel')?.setData(empty());
        st.focus = null;
        detachMe(st);
        if (st.map) { setInteractive(st, false); st.map.resize(); showFrame(st, st.frames.length - 1); lock(st); }
        st.tile.focus({ preventScroll: true });
    }

    function syncHash() {
        const m = /^#map\/(woodlands|tuas)$/.exec(location.hash);
        // Close before open, so a switch leaves the page locked for the map now open.
        for (const st of Object.values(tiles)) if (st.open && !(m && m[1] === st.key)) closeMap(st);
        if (m && tiles[m[1]]) openMap(tiles[m[1]]);
        else if (loc.on) stopLocate(false); // no map open: stop the GPS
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
        document.addEventListener('visibilitychange', keepAwake);
        document.addEventListener('click', (e) => {
            const t = e.target.closest('.rm-tile');
            if (t && !t.classList.contains('rm-open')) tiles[t.dataset.crossing].pushed = true;
        }, true);
        document.addEventListener('keydown', (e) => {
            const open = Object.values(tiles).find((s) => s.open);
            if (!open) return;
            if (e.key === 'Escape') { if (open.sel) closeCard(open); else closeMap(open); }
        });
        document.addEventListener('keydown', (e) => {
            const t = (e.key === 'Enter' || e.key === ' ') && e.target.closest?.('.rm-tile');
            if (t && !t.classList.contains('rm-open')) tiles[t.dataset.crossing].pushed = true;
        }, true);
    });
})();
