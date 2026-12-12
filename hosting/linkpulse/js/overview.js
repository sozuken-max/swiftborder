// Overview: how long each crossing takes now, Woodlands and Tuas side by side over the destination's photo.
// Below, both crossings side by side with no verdict (a still map that opens the live map, a row each), and one
// chart of both crossings' last three hours and the next three that opens the detailed forecast.
import { DIRS, CROSSINGS } from './config.js';
import { crossing, dataStatus } from './data.js';
import { esc, fmtDur, clock, level } from './util.js';
import { trendChart, chartWidth, bindCharts } from './charts.js';
import { icon, openSheet, flag, dirTag } from './ui.js';
import * as thumb from './mapthumb.js';

const HOUR = 3600000;

export function render(root, ctx) {
    const { state } = ctx;
    const w = crossing('woodlands', state.dir), t = crossing('tuas', state.dir);
    const st = dataStatus();

    root.innerHTML = `
        ${heroHtml(w, t, state.dir, st)}
        ${routesHtml(w, t, st, state.dir)}
        ${trendHtml(w, t, st, chartWidth(root), state.dir)}
        <p class="foot">Times cover each crossing's road stretch, not door to door.${everyText(w, t)}</p>`;
    thumb.mount(root.querySelector('[data-thumb]'));
    bindCharts(root);
    root.querySelector('[data-info]')?.addEventListener('click', () => infoSheet(w, t));
}

// "72" min reads as "1 h 12 min", as the rows and charts write it.
function bigTime(min) {
    const m = Math.round(min), h = Math.floor(m / 60), r = m % 60;
    if (!h) return `<span class="hero-num">${m}</span><span class="hero-unit">min</span>`;
    return `<span class="hero-num">${h}</span><span class="hero-unit">h</span>${r ? `<span class="hero-num">${r}</span><span class="hero-unit">min</span>` : ''}`;
}

// The answer people open the app for: both crossings, their direction, the minutes now. Each crossing has its level
// and queue on one line under the minutes; trend and the gap to usual are left out, as from a reading every 20
// minutes they are more often wrong than helpful. "Updated" is the older of the two readings, so neither is
// fresher than it says.
function heroHtml(w, t, dirKey, st) {
    const times = [w.at, t.at].filter(Boolean);
    const at = times.length ? Math.min(...times) : null;
    const col = (c) => {
        const lv = level(c.now);
        const big = c.now != null ? bigTime(c.now) : `<span class="hero-none">${st.loading ? 'Checking…' : 'No live time'}</span>`;
        return `<div class="hero-col" role="group" aria-label="${esc(c.name)}, ${esc(DIRS[dirKey].label.toLowerCase())}: ${c.now != null ? `${fmtDur(c.now)}, ${lv.text.toLowerCase()}, ${queueText(c).toLowerCase()}` : 'no live time'}">
            <div class="hero-name">${esc(c.short)}</div>
            <div class="hero-time" aria-hidden="true">${big}</div>
            ${c.now != null ? `<div class="hero-meta" aria-hidden="true"><span class="hero-lv lv-${lv.key}">${esc(lv.text)}</span><span class="hero-q">${esc(queueText(c))}</span></div>` : ''}
        </div>`;
    };
    return `<section class="hero" aria-live="polite">
        <div class="hero-top">
            <p class="hero-what"><span class="hero-dir">${flag(dirKey)}${esc(DIRS[dirKey].label)}</span></p>
            <p class="hero-upd">${at ? `Updated ${clock(at)}` : ''}<button type="button" class="info" data-info aria-label="How these numbers work">${icon('info')}</button></p>
        </div>
        <div class="hero-duo">${col(w)}${col(t)}</div>
    </section>`;
}

// The map preview over both crossings, one row each: minutes and queue. A row opens the
// live map zoomed to that crossing, where its time splits into the two clearances and their queues.
const queueText = (c) => (c.queueM >= 100 ? `${(c.queueM / 1000).toFixed(1)} km queue` : 'No queue');

function routesHtml(w, t, st, dirKey) {
    const row = (c) => {
        const lv = level(c.now);
        const bits = c.now != null ? [queueText(c)] : [];
        const min = c.now != null ? fmtDur(c.now, { compact: true }) : st.loading ? '…' : '—';
        return `<a class="route-row" href="#/map/${c.key}" aria-label="${esc(c.name)}, ${esc(DIRS[dirKey].label.toLowerCase())}: ${c.now != null ? fmtDur(c.now) : 'no live time'}. ${esc(bits.join(', '))}. Show it on the map.">
            <span class="route-dot lv-${lv.key}"></span>
            <span class="route-main"><span class="route-name">${esc(c.name)}</span><span class="route-meta">${esc(bits.join(' · '))}</span></span>
            <span class="route-min"><b class="lv-${lv.key}">${min}</b><small class="route-to">to ${DIRS[dirKey].toShort}</small></span>
            ${icon('chev-right', 'ic route-chev')}
        </a>`;
    };
    return `<section class="card routes">
        <div data-thumb></div>
        <div class="route-list">${row(w)}${row(t)}</div>
    </section>`;
}

// Both crossings on one minutes axis: the last 3 hours solid, Woodlands' forecast dashed ahead of now (Tuas has
// none yet). Each line is named at its latest reading; the crosshair reads any point.
function trendHtml(w, t, st, width, dirKey) {
    const now = Math.max(w.at || 0, t.at || 0) || Date.now();
    const t0 = now - 3 * HOUR, t1 = now + 3 * HOUR;
    const cw = CROSSINGS.woodlands.color, ct = CROSSINGS.tuas.color;
    const series = [
        { points: t.history, color: ct, kind: 'solid', width: 2.25, name: 'Tuas' },
        { points: w.history, color: cw, kind: 'solid', width: 2.25, name: 'Woodlands' },
    ];
    const hasFc = w.forecast.length && w.now != null;
    if (hasFc) series.push({ points: [{ t: w.at, min: w.now }, ...w.forecast], color: cw, kind: 'dash', width: 2.25, name: 'Woodlands forecast' });
    const marks = [w, t].filter((c) => c.now != null).map((c) => ({ t: c.at, min: c.now, color: CROSSINGS[c.key].color, label: `${c.short} ${fmtDur(c.now, { compact: true })}` }));
    const note = hasFc ? '' : st.curve === 'warming' || st.curve === 'loading' ? 'Forecast loading…' : 'Forecast unavailable';
    const chart = trendChart({ t0, t1, series, now: { t: now }, marks, futureNote: note, width, height: 190, bubble: false });
    const next = hasFc ? w.forecast.reduce((a, b) => (Math.abs(b.t - (now + HOUR)) < Math.abs(a.t - (now + HOUR)) ? b : a)) : null;
    return `<section class="card">
        <div class="card-head" style="margin-bottom:6px">
            <div class="card-title">Both crossings <small>3 h back · 3 h ahead</small></div>
            ${dirTag(dirKey)}
        </div>
        <div class="legend" style="margin:0 0 4px">
            <span><i style="--c:${cw}"></i>Woodlands</span>
            <span><i style="--c:${ct}"></i>Tuas</span>
            <span><i class="dash" style="--c:${cw}"></i>Forecast</span>
        </div>
        ${chart}
        ${next ? `<p class="card-note" style="margin-top:8px">Woodlands in an hour: <b class="lv-${level(next.min).key} lv-text">${fmtDur(next.min)}</b> at ${clock(next.t)}</p>` : ''}
        <a class="card-more" href="#/forecast">${icon('forecast')}<span>Forecast and history<small>Best time to go, today against a typical day, the past 7 days</small></span>${icon('chev-right')}</a>
    </section>`;
}

// "Both update every 20 min" (or each one's own), from the readings' spacing (data.cadenceMin), so the
// copy follows the feeds when their schedules change.
function everyText(w, t) {
    if (w.everyMin && w.everyMin === t.everyMin) return ` Both update every ${w.everyMin} min.`;
    const parts = [w, t].filter((c) => c.everyMin).map((c) => `${c.short} every ${c.everyMin} min`);
    return parts.length ? ` Updates: ${parts.join(', ')}.` : '';
}

function infoSheet(w, t) {
    const every = (c) => (c.everyMin ? `, a new reading every ${c.everyMin} minutes` : '');
    const src = (c) => c.key === 'woodlands'
        ? `Live travel time from Mandai Rd, through Woodlands Checkpoint and over the Causeway to past the JB CIQ (and back)${every(c)}.`
        : `Live travel time along the AYE, through Tuas Checkpoint and over the Second Link to past the Sultan Abu Bakar CIQ (and back)${every(c)}.`;
    openSheet({
        kicker: 'How to read this',
        title: 'Where the numbers come from',
        html: `
            ${[w, t].map((c) => `<div class="sheet-sec"><h3>${icon('car')}${esc(c.name)}</h3><p>${src(c)}${c.at ? ` Latest: ${clock(c.at)}.` : ''}</p></div>`).join('')}
            <div class="sheet-sec"><h3>${icon('flat')}Trend</h3><p>The last 30 minutes against the hour before: 10% lower reads "Clearing", 10% higher "Building up".</p></div>
            <div class="sheet-sec"><h3>${icon('clock')}Usual</h3><p>Woodlands compares with the typical-day profile for this day and time. Tuas compares with the usual time for the route at this hour.</p></div>
            <div class="sheet-sec"><h3>${icon('map')}Live map</h3><p>Colour is speed along the road. Both directions are drawn side by side, each on its own side of the road, with arrows the way it goes. Tap a crossing to see it as a straight line, Malaysia at the top and Singapore at the bottom: each direction's time splits into the Singapore and Malaysia clearances, with the queue into each. The direction at the top of the page picks which one is highlighted. The map can show your location; it stays on this device.</p></div>
            <div class="sheet-sec"><h3>${icon('info')}Not door to door</h3><p>Both are times for each crossing's road stretch, including the queue and checks the road data can see. The two crossings are measured a little differently, so compare them as a guide.</p></div>`,
    });
}
