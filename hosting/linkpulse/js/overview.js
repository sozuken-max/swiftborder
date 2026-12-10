// Overview: the one answer (which crossing now), both crossings side by side, the live map of the one picked and
// its trend. The section has three parts: #ov-top and #ov-bottom are drawn here; between them, #route-map-grid
// holds the shared route map tile (map.js), which is never redrawn, so the map keeps its state.
import { DIRS, CROSSINGS } from './config.js';
import { recommend, heroCamera, dataStatus, routeGeometry } from './data.js';
import { $, esc, fmtDur, clock, level } from './util.js';
import { trendChart, chartWidth } from './charts.js';
import { icon, openSheet } from './ui.js';
import { ensureRouteMap, showTile } from './map.js';

const HOUR = 3600000;
let tileWatch = null;

export function render(root, ctx) {
    const { state } = ctx;
    const rec = recommend(state.dir);
    const st = dataStatus();
    const focusKey = state.focus || rec.best?.key || 'woodlands';
    const focus = focusKey === 'woodlands' ? rec.w : rec.t;

    updateScene(rec.best?.key || focusKey, ctx);

    const top = root.querySelector('#ov-top'), bottom = root.querySelector('#ov-bottom');
    top.innerHTML = `
        <div class="hero-spacer"></div>
        ${heroHtml(rec, st)}
        ${compareHtml(rec, focusKey, state.dir)}`;
    bottom.innerHTML = `
        ${trendHtml(focus, state, st, chartWidth(root))}
        <p class="foot">Times cover each crossing's road stretch, not door to door. Woodlands every 5 min, Tuas every 20 min.</p>`;

    top.querySelector('[data-nav]')?.addEventListener('click', () => navigate(rec.best, state.dir));
    top.querySelectorAll('[data-focus]').forEach((b) => b.addEventListener('click', () => ctx.set({ focus: b.dataset.focus })));
    top.querySelector('[data-info]')?.addEventListener('click', () => infoSheet(rec));
    bottom.querySelector('[data-typical]')?.addEventListener('click', () => ctx.set({ showTypical: !state.showTypical }));
    bottom.querySelector('[data-go-forecast]')?.addEventListener('click', () => { ctx.set({ fcCrossing: focusKey }, false); ctx.go('forecast'); });

    showTile(focusKey);
    watchTile(root);
}

// The map tile loads its libraries when it comes near the screen, to save data on phones.
function watchTile(root) {
    const host = root.querySelector('#route-map-grid');
    if (tileWatch || !host) return;
    host.hidden = false;
    tileWatch = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        tileWatch.disconnect();
        ensureRouteMap().catch(() => { host.hidden = true; });
    }, { rootMargin: '300px' });
    tileWatch.observe(host);
}

// Live LTA frame of the recommended crossing behind the header.
let sceneSrc = null;
function updateScene(cKey, ctx) {
    const cam = heroCamera(cKey);
    const img = $('#scene-img'), tag = $('#scene-tag');
    if (!cam) { tag.hidden = true; return; }
    if (cam.image !== sceneSrc) {
        sceneSrc = cam.image;
        img.classList.remove('loaded');
        img.onload = () => img.classList.add('loaded');
        img.onerror = () => img.classList.remove('loaded');
        img.src = cam.image;
    }
    tag.hidden = false;
    tag.innerHTML = `<span class="live"></span>${esc(CROSSINGS[cKey].short)} · ${clock(cam.at)}`;
    tag.setAttribute('aria-label', `Live camera ${cam.id}, ${CROSSINGS[cKey].short}, ${clock(cam.at)}. Open it.`);
    tag.onclick = () => ctx.viewCamera(cam.id);
}

function heroHtml(rec, st) {
    if (!rec.best) {
        if (st.loading) {
            return `<section class="hero"><div class="hero-chip"><i></i>Checking both crossings…</div>
                <div class="skeleton" style="height:34px;width:80%;opacity:.5"></div></section>`;
        }
        return `<section class="hero"><div class="hero-chip same"><i></i>No live times</div>
            <h1>Live travel times are unavailable</h1><p>The feeds did not answer. Try again shortly.</p></section>`;
    }
    const { best, other, same, diff } = rec;
    const nav = `<button type="button" class="nav-btn" data-nav aria-label="Directions to ${esc(best.name)}">${icon('nav')}</button>`;
    if (same) {
        return `<section class="hero">
            <div class="hero-chip same"><i></i>Either way</div>
            <div class="hero-row"><h1>Both about the same</h1>${nav}</div>
            <p>${esc(rec.w.short)} ${fmtDur(rec.w.now)} · ${esc(rec.t.short)} ${fmtDur(rec.t.now)}</p>
        </section>`;
    }
    const sub = diff != null ? `${fmtDur(diff)} faster than ${esc(other.short)}` : `${esc(other.short)} has no live time`;
    return `<section class="hero">
        <div class="hero-chip"><i></i>Best now</div>
        <div class="hero-row"><h1>Take ${esc(best.short)} <span class="hero-min lv-${level(best.now).key}">${fmtDur(best.now)}</span></h1>${nav}</div>
        <p>${sub}</p>
    </section>`;
}

// Both crossings, one row each: minutes, trend, queue and the gap to usual. A tap picks the map and chart below.
function compareHtml(rec, focusKey, dirKey) {
    const row = (c) => {
        const lv = level(c.now);
        const bits = [c.trend.text];
        if (c.queueM >= 100) bits.push(`${(c.queueM / 1000).toFixed(1)} km queue`);
        if (c.usual && c.now != null) {
            const d = Math.round(c.now - c.usual.min);
            bits.push(Math.abs(d) < 2 ? 'as usual' : `${d > 0 ? '+' : '−'}${fmtDur(Math.abs(d))} vs usual`);
        }
        return `<button type="button" class="route-row" role="radio" aria-checked="${c.key === focusKey}" data-focus="${c.key}">
            <span class="route-dot lv-${lv.key}"></span>
            <span class="route-main"><span class="route-name">${esc(c.name)}</span><span class="route-meta">${esc(bits.join(' · '))}</span></span>
            <span class="route-min lv-${lv.key}">${c.now != null ? fmtDur(c.now, { compact: true }) : '—'}</span>
        </button>`;
    };
    const order = rec.best ? [rec.best, rec.best === rec.w ? rec.t : rec.w] : [rec.w, rec.t];
    const at = Math.max(rec.w.at || 0, rec.t.at || 0);
    return `<section class="card routes">
        <div class="routes-head"><span>${esc(DIRS[dirKey].label)}${at ? ` · ${clock(at)}` : ''}</span>
            <button type="button" class="info" data-info aria-label="How these numbers work">${icon('info')}</button></div>
        <div role="radiogroup" aria-label="Crossing">${order.map(row).join('')}</div>
    </section>`;
}

function trendHtml(c, state, st, width) {
    const now = c.at || Date.now();
    const isW = c.key === 'woodlands';
    const t0 = now - 3 * HOUR, t1 = now + (isW ? 3 : 2) * HOUR;
    const series = [{ points: c.history, color: '#10b981', kind: 'solid', area: true }];
    if (isW && c.forecast.length && c.now != null) series.push({ points: [{ t: c.at, min: c.now }, ...c.forecast], color: '#10b981', kind: 'dash' });
    if (state.showTypical) {
        const typ = isW ? c.typicalAhead : c.typicalPast;
        if (typ.length) series.push({ points: typ, color: '#0284c7', kind: 'dot', width: 2.2 });
    }
    const note = !isW ? 'No Tuas forecast yet' : st.curve === 'warming' || st.curve === 'loading' ? 'Forecast loading…' : !c.forecast.length ? 'Forecast unavailable' : '';
    const chart = trendChart({ t0, t1, series, now: c.now != null ? { t: c.at, min: c.now } : null, futureNote: note, width });
    const next = isW && c.forecast.length ? c.forecast.reduce((a, b) => (Math.abs(b.t - (now + HOUR)) < Math.abs(a.t - (now + HOUR)) ? b : a)) : null;
    return `<section class="card">
        <div class="card-head" style="margin-bottom:4px">
            <div class="card-title">Trend <small>${esc(c.short)}</small></div>
            <button type="button" class="link-btn" data-go-forecast>${isW ? 'Forecast' : 'Details'}${icon('chev-right')}</button>
        </div>
        ${chart}
        <div class="legend">
            <span><i style="--c:#10b981"></i>Live</span>
            ${isW ? '<span><i class="dash" style="--c:#10b981"></i>Forecast</span>' : ''}
            <button type="button" class="legend-toggle" data-typical aria-pressed="${state.showTypical}"><i class="dot" style="--c:#0284c7"></i>Typical</button>
        </div>
        ${next ? `<p class="card-note" style="margin-top:8px">In an hour: <b class="lv-${level(next.min).key} lv-text">${fmtDur(next.min)}</b> at ${clock(next.t)} <span class="pill pill-exp">Exploratory</span></p>` : ''}
    </section>`;
}

// Directions to the end of the crossing's route: the phone's own maps app where there
// is one (geo: on Android, the system maps link on iOS), OpenStreetMap elsewhere.
function navigate(best, dirKey) {
    if (!best) return;
    const end = routeGeometry(best.key, dirKey)?.shape.at(-1);
    if (!end) return;
    const [lat, lon] = end, ua = navigator.userAgent;
    const url = /Android/i.test(ua) ? `geo:${lat},${lon}?q=${lat},${lon}(${encodeURIComponent(best.name)})`
        : /iPhone|iPad|iPod/i.test(ua) ? `https://maps.apple.com/?daddr=${lat},${lon}&dirflg=d`
        : `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=%3B${lat}%2C${lon}`;
    window.open(url, '_blank', 'noopener');
}

function infoSheet(rec) {
    const src = (c) => c.key === 'woodlands'
        ? 'Live travel time from Mandai Rd, through Woodlands Checkpoint and over the Causeway to past the JB CIQ (and back), updated every 5 minutes.'
        : 'Live travel time along the AYE, through Tuas Checkpoint and over the Second Link to past the Sultan Abu Bakar CIQ (and back), updated every 20 minutes.';
    openSheet({
        kicker: 'How to read this',
        title: 'Where the numbers come from',
        html: `
            ${[rec.w, rec.t].map((c) => `<div class="sheet-sec"><h3>${icon('car')}${esc(c.name)}</h3><p>${src(c)}${c.at ? ` Latest: ${clock(c.at)}.` : ''}</p></div>`).join('')}
            <div class="sheet-sec"><h3>${icon('flat')}Trend</h3><p>The last 30 minutes against the hour before: 10% lower reads "Clearing", 10% higher "Building up".</p></div>
            <div class="sheet-sec"><h3>${icon('clock')}Usual</h3><p>Woodlands compares with the typical-day profile for this day and time. Tuas compares with the usual time for the route at this hour.</p></div>
            <div class="sheet-sec"><h3>${icon('map')}Live map</h3><p>Colour is speed along the road. Each direction's label splits its time into the Singapore and Malaysia clearances, with the queue into each. Tap the map to zoom, play back the last 3 hours or show your location.</p></div>
            <div class="sheet-sec"><h3>${icon('info')}Not door to door</h3><p>Both are times for each crossing's road stretch, including the queue and checks the road data can see. The two crossings are measured a little differently, so a gap under 5 minutes is shown as "about the same".</p></div>`,
    });
}
