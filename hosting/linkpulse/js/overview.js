// Overview: which crossing to take now, how it compares, the live trend and cameras.
import { DIRS, CROSSINGS } from './config.js';
import { recommend, heroCamera, cameras, dataStatus, routeGeometry } from './data.js';
import { $, esc, fmtDur, clock, level, ago } from './util.js';
import { trendChart, levelLegend, chartWidth } from './charts.js';
import { icon, openSheet } from './ui.js';

const HOUR = 3600000;

export function render(root, ctx) {
    const { state } = ctx;
    const dir = DIRS[state.dir];
    const rec = recommend(state.dir);
    const st = dataStatus();
    const focusKey = state.focus || rec.best?.key || 'woodlands';
    const focus = focusKey === 'woodlands' ? rec.w : rec.t;
    const other = focusKey === 'woodlands' ? rec.t : rec.w;

    updateScene(rec.best?.key || focusKey, ctx);

    root.innerHTML = `
        <div class="hero-spacer"></div>
        ${heroHtml(rec, st)}
        ${statsHtml(focus, other, dir)}
        ${routesHtml(rec, focusKey)}
        ${trendHtml(focus, state, st, chartWidth(root))}
        ${camsHtml(focusKey)}
        ${footHtml()}`;

    root.querySelector('[data-nav]')?.addEventListener('click', () => navigate(rec.best, state.dir));
    root.querySelectorAll('[data-focus]').forEach((b) => b.addEventListener('click', () => ctx.set({ focus: b.dataset.focus })));
    root.querySelector('[data-typical]')?.addEventListener('click', () => ctx.set({ showTypical: !state.showTypical }));
    root.querySelector('[data-info]')?.addEventListener('click', () => infoSheet(focus, other));
    root.querySelector('[data-go-forecast]')?.addEventListener('click', () => { ctx.set({ fcCrossing: focusKey }, false); ctx.go('forecast'); });
    root.querySelector('[data-go-cams]')?.addEventListener('click', () => { ctx.set({ camCrossing: focusKey }, false); ctx.go('cameras'); });
    root.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => ctx.viewCamera(b.dataset.cam)));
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
    tag.innerHTML = `<span class="live"></span>LIVE · ${esc(CROSSINGS[cKey].short)} · CAM ${cam.id} · ${clock(cam.at)}`;
    tag.onclick = () => ctx.viewCamera(cam.id);
}

function heroHtml(rec, st) {
    if (!rec.best) {
        if (st.loading) {
            return `<section class="hero"><div class="hero-chip"><i></i>Checking both crossings…</div>
                <div class="skeleton" style="height:34px;width:80%;opacity:.5"></div>
                <div class="skeleton" style="height:16px;width:55%;margin-top:10px;opacity:.4"></div></section>`;
        }
        return `<section class="hero"><div class="hero-chip same"><i></i>No live times</div>
            <h1>Live travel times are unavailable</h1><p>The feeds did not answer. Pull down or try again shortly.</p></section>`;
    }
    const { best, other, same, diff } = rec;
    if (same) {
        return `<section class="hero">
            <div class="hero-chip same"><i></i>Either way · now</div>
            <div class="hero-row"><h1>Both crossings are about the same</h1>
            <button type="button" class="nav-btn" data-nav aria-label="Navigate to ${esc(best.name)}">${icon('nav')}</button></div>
            <p>${esc(rec.w.short)} ${fmtDur(rec.w.now)} · ${esc(rec.t.short)} ${fmtDur(rec.t.now)}</p>
        </section>`;
    }
    const sub = diff != null ? `${fmtDur(diff)} faster than ${esc(other.short)}` : `${esc(other.short)} has no live time right now`;
    return `<section class="hero">
        <div class="hero-chip"><i></i>Best choice · now</div>
        <div class="hero-row"><h1>Take ${esc(best.name)}</h1>
        <button type="button" class="nav-btn" data-nav aria-label="Navigate to ${esc(best.name)}">${icon('nav')}</button></div>
        <p>${sub}</p>
    </section>`;
}

function statsHtml(focus, other, dir) {
    const lv = level(focus.now);
    let cmp = '<span>&nbsp;</span>';
    if (focus.now != null && other.now != null) {
        const d = Math.round(other.now - focus.now);
        cmp = d >= 0
            ? `<b class="good">${icon('down')} ${fmtDur(d)}</b> vs ${esc(other.short)}`
            : `<b class="bad">${icon('up')} ${fmtDur(-d)}</b> vs ${esc(other.short)}`;
    }
    const tr = focus.trend;
    const trIcon = tr.key === 'down' ? 'down' : tr.key === 'up' ? 'up' : 'flat';
    let usual = `<div class="stat-big num" style="font-size:30px;color:var(--faint)">—</div><div class="stat-sub">No typical time</div>`;
    if (focus.usual && focus.now != null) {
        const extra = focus.now - focus.usual.min;
        const scale = Math.max(focus.now, focus.usual.min) * 1.08;
        const basePct = (Math.min(focus.now, focus.usual.min) / scale) * 100;
        const extraPct = (Math.max(0, extra) / scale) * 100;
        usual = `
            <div class="stat-big num ${extra > 2 ? 'lv-warn lv-text' : 'good'}" style="font-size:34px;margin-top:6px">${extra >= 0 ? '+' : '−'}${fmtDur(Math.abs(extra))}</div>
            <div class="stat-sub">vs ${esc(focus.usual.label)}: ${fmtDur(focus.usual.min)}</div>
            <div class="usual-bar"><span class="base" style="width:${basePct}%"></span><span class="extra ${extra > 15 ? 'heavy' : ''}" style="width:${extraPct}%"></span></div>`;
    }
    return `<section class="card stats">
        <div>
            <div class="stat-label">${icon('car')}${esc(focus.short)} to ${dir.to}</div>
            <div class="stat-big num lv-${lv.key} ${focus.now != null ? '' : 'lv-text'}">${focus.now != null ? Math.round(focus.now) : '—'}<small>min</small></div>
            <div class="stat-sub">${cmp}</div>
        </div>
        <div class="divider"></div>
        <div>
            <div class="stat-label"><span class="trend-${tr.key}" style="display:flex">${icon(trIcon)}</span>${esc(tr.text)}
                <button type="button" class="info" data-info aria-label="How these numbers work">${icon('info')}</button></div>
            ${usual}
        </div>
    </section>`;
}

function routesHtml(rec, focusKey) {
    const row = (c) => {
        const lv = level(c.now);
        const cam = heroCamera(c.key);
        const meta = [c.queueM >= 100 ? `${(c.queueM / 1000).toFixed(1)} km queue` : c.trend.text, c.at ? clock(c.at) : null].filter(Boolean).join(' · ');
        return `<button type="button" class="route-row" role="radio" aria-checked="${c.key === focusKey}" data-focus="${c.key}">
            ${cam ? `<img class="route-thumb" src="${esc(cam.image)}" alt="" loading="lazy">` : '<span class="route-thumb ph"></span>'}
            <span class="route-main"><span class="route-name">${esc(c.name)}</span><span class="route-meta">${esc(meta)}</span></span>
            <span class="route-min lv-${lv.key}">${c.now != null ? fmtDur(c.now, { compact: true }) : '—'}</span>
            <span class="radio">${icon('check')}</span>
        </button>`;
    };
    const order = rec.best ? [rec.best, rec.best === rec.w ? rec.t : rec.w] : [rec.w, rec.t];
    return `<section class="card routes" role="radiogroup" aria-label="Crossing">${order.map(row).join('')}</section>`;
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
    const typLabel = isW ? 'Typical day' : 'Typical';
    const next = isW && c.forecast.length ? c.forecast.reduce((a, b) => (Math.abs(b.t - (now + HOUR)) < Math.abs(a.t - (now + HOUR)) ? b : a)) : null;
    return `<section class="card">
        <div class="card-head" style="margin-bottom:4px">
            <div class="card-title">Live Trend <small>(${esc(c.short)})</small></div>
            <button type="button" class="toggle-pill" data-typical aria-pressed="${state.showTypical}">${typLabel}${icon('chev-down')}</button>
        </div>
        ${chart}
        <div class="legend">
            <span><i style="--c:#10b981"></i>Live</span>
            ${isW ? '<span><i class="dash" style="--c:#10b981"></i>Forecast</span>' : ''}
            ${state.showTypical ? `<span><i class="dot" style="--c:#0284c7"></i>${typLabel}</span>` : ''}
        </div>
        <div class="legend">${levelLegend()}</div>
        ${next ? `<div class="card-head" style="margin:12px 0 0">
            <span class="card-note">In an hour: <b class="lv-${level(next.min).key} lv-text">${fmtDur(next.min)}</b> at ${clock(next.t)} <span class="pill pill-exp">Exploratory</span></span>
            <button type="button" class="link-btn" data-go-forecast>Forecast${icon('chev-right')}</button></div>` : ''}
        ${!isW ? `<div class="card-head" style="margin:12px 0 0"><span class="card-note">Readings every 20 min, last 3 h.</span>
            <button type="button" class="link-btn" data-go-forecast>Details${icon('chev-right')}</button></div>` : ''}
    </section>`;
}

function camsHtml(cKey) {
    const cams = cameras(cKey);
    if (!cams.length) return '';
    return `<section>
        <div class="card-head" style="padding:0 4px;margin-bottom:10px">
            <div class="card-title">Cameras <small>${esc(CROSSINGS[cKey].short)}</small></div>
            <button type="button" class="link-btn" data-go-cams>See all${icon('chev-right')}</button>
        </div>
        <div class="cam-strip">${cams.map((c) => `
            <button type="button" class="cam-mini" data-cam="${c.id}">
                <img src="${esc(c.image)}" alt="LTA camera ${c.id}, ${esc(c.label)}" loading="lazy">
                <span>${esc(c.label)}</span><small>CAM ${c.id} · ${ago(c.at)}</small>
            </button>`).join('')}
        </div>
    </section>`;
}

function footHtml() {
    return `<footer class="foot">
        <p>Times cover each checkpoint's road stretch, not door to door. Woodlands updates every 5 min, Tuas every 20 min. Cameras: LTA via data.gov.sg. Maps: © OpenStreetMap contributors.</p>
        <p><a href="../">Open the classic dashboard</a></p>
    </footer>`;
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

function infoSheet(focus, other) {
    const src = (c) => c.key === 'woodlands'
        ? 'Live travel time from Mandai Rd, through Woodlands Checkpoint and over the Causeway to past the JB CIQ (and back), updated every 5 minutes.'
        : 'Live travel time along the AYE, through Tuas Checkpoint and over the Second Link to past the Sultan Abu Bakar CIQ (and back), updated every 20 minutes.';
    openSheet({
        kicker: 'How to read this',
        title: 'Where the numbers come from',
        html: `
            <div class="sheet-sec"><h3>${icon('car')}${esc(focus.name)}</h3><p>${src(focus)}${focus.at ? ` Latest: ${clock(focus.at)}.` : ''}</p></div>
            <div class="sheet-sec"><h3>${icon('car')}${esc(other.name)}</h3><p>${src(other)}${other.at ? ` Latest: ${clock(other.at)}.` : ''}</p></div>
            <div class="sheet-sec"><h3>${icon('flat')}Trend</h3><p>The last 30 minutes against the hour before: 10% lower reads "Clearing", 10% higher "Building up".</p></div>
            <div class="sheet-sec"><h3>${icon('clock')}Usual</h3><p>Woodlands compares with the typical-day profile for this day and time. Tuas compares with the usual time for the route at this hour.</p></div>
            <div class="sheet-sec"><h3>${icon('info')}Not door to door</h3><p>Both are times for each crossing's road stretch, including the queue and checks the road data can see. The two crossings are measured a little differently, so a gap under 5 minutes is shown as "about the same".</p></div>`,
    });
}
