// Overview: how long each crossing takes now, Woodlands and Tuas side by side over the destination's photo, each
// with its level and queue (a tap opens the live map on that crossing). Below, a still map of both crossings in this
// direction that opens the live map, and "Forecast and history": one chart of both crossings' last three hours and
// the next three, its title a link to that section.
import { DIRS, CROSSINGS, LINE } from './config.js';
import { crossing, dataStatus } from './data.js';
import { esc, fmtDur, clock, level } from './util.js';
import { trendChart, chartWidth, bindCharts, lineKey } from './charts.js';
import { icon, openSheet, dirTag, dirSwitch } from './ui.js';
import * as thumb from './mapthumb.js';

const HOUR = 3600000;

export function render(root, ctx) {
    const { state } = ctx;
    const w = crossing('woodlands', state.dir), t = crossing('tuas', state.dir);
    const st = dataStatus();

    root.innerHTML = `
        ${heroHtml(w, t, state.dir, st)}
        <section class="card routes"><div data-thumb></div></section>
        ${trendHtml(w, t, st, chartWidth(root), state.dir)}
        <p class="foot">Times cover each crossing's road stretch, not door to door.${everyText(w, t)}</p>`;
    thumb.mount(root.querySelector('[data-thumb]'), state.dir);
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
// fresher than it says. The direction chip is the switch (ui.js dirSwitch), at the right as on every page, in
// reach of a thumb; each crossing opens the live map on it,
// where its time splits into the two clearances and their queues.
function heroHtml(w, t, dirKey, st) {
    const times = [w.at, t.at].filter(Boolean);
    const at = times.length ? Math.min(...times) : null;
    const col = (c) => {
        const lv = level(c.now);
        const big = c.now != null ? bigTime(c.now) : `<span class="hero-none">${st.loading ? 'Checking…' : 'No live time'}</span>`;
        return `<a class="hero-col" href="#/map/${c.key}" aria-label="${esc(c.name)}, ${esc(DIRS[dirKey].label.toLowerCase())}: ${c.now != null ? `${fmtDur(c.now)}, ${lv.text.toLowerCase()}, ${queueText(c).toLowerCase()}` : 'no live time'}. Show it on the map.">
            <div class="hero-name">${esc(c.short)}${icon('chev-right')}</div>
            <div class="hero-time" aria-hidden="true">${big}</div>
            ${c.now != null ? `<div class="hero-meta" aria-hidden="true"><span class="hero-lv lv-${lv.key}">${esc(lv.text)}</span><span class="hero-q">${esc(queueText(c))}</span></div>` : ''}
        </a>`;
    };
    return `<section class="hero" aria-live="polite">
        <div class="hero-top">
            <p class="hero-upd">${at ? `Updated ${clock(at)}` : ''}<button type="button" class="info" data-info aria-label="How these numbers work">${icon('info')}</button></p>
            <p class="hero-what">${dirSwitch(dirKey)}</p>
        </div>
        <div class="hero-duo">${col(w)}${col(t)}</div>
    </section>`;
}

const queueText = (c) => (c.queueM >= 100 ? `${(c.queueM / 1000).toFixed(1)} km queue` : 'No queue');

// Both crossings on one minutes axis, in the line code every chart uses (config.js LINE): each crossing in its colour,
// the last 3 hours solid, Woodlands' forecast dashed ahead of now (Tuas has none yet). Each line is named at its
// latest reading; the crosshair reads any point.
function trendHtml(w, t, st, width, dirKey) {
    const now = Math.max(w.at || 0, t.at || 0) || Date.now();
    const t0 = now - 3 * HOUR, t1 = now + 3 * HOUR;
    const cw = CROSSINGS.woodlands.color, ct = CROSSINGS.tuas.color;
    const series = [
        { points: t.history, color: ct, kind: LINE.today.kind, width: LINE.today.width, name: 'Tuas' },
        { points: w.history, color: cw, kind: LINE.today.kind, width: LINE.today.width, name: 'Woodlands' },
    ];
    const hasFc = w.forecast.length && w.now != null;
    if (hasFc) series.push({ points: [{ t: w.at, min: w.now }, ...w.forecast], color: cw, kind: LINE.forecast.kind, width: LINE.forecast.width, name: 'Woodlands forecast' });
    const marks = [w, t].filter((c) => c.now != null).map((c) => ({ t: c.at, min: c.now, color: CROSSINGS[c.key].color, label: `${c.short} ${fmtDur(c.now, { compact: true })}` }));
    const note = hasFc ? '' : st.curve === 'warming' || st.curve === 'loading' ? 'Forecast loading…' : 'Forecast unavailable';
    const chart = trendChart({ t0, t1, series, now: { t: now }, marks, futureNote: note, width, height: 190, bubble: false, shadeAhead: !!hasFc });
    const next = hasFc ? w.forecast.reduce((a, b) => (Math.abs(b.t - (now + HOUR)) < Math.abs(a.t - (now + HOUR)) ? b : a)) : null;
    return `<section class="card">
        <div class="card-head" style="margin-bottom:6px">
            <a class="card-title card-link" href="#/forecast" aria-label="Forecast and history: today from 3am against a past day, and the past 7 days, for both crossings">Forecast and history${icon('chev-right')}<small>3 h back · 3 h ahead</small></a>
            ${dirTag(dirKey)}
        </div>
        <div class="legend" style="margin:0 0 4px">
            <span>${lineKey('solid', cw)}Woodlands</span>
            <span>${lineKey('solid', ct)}Tuas</span>
            <span>${lineKey(LINE.forecast.kind, '#334155')}${LINE.forecast.label}</span>
        </div>
        ${chart}
        ${next ? `<p class="card-note" style="margin-top:8px">Woodlands in an hour: <b class="lv-${level(next.min).key} lv-text">${fmtDur(next.min)}</b> at ${clock(next.t)}</p>` : ''}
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
            <div class="sheet-sec"><h3>${icon('forecast')}Reading the charts</h3><p>Every chart uses the same lines. Colour is the crossing: Woodlands blue, Tuas purple. Solid is today and dashed is the forecast. A thicker grey line is a past day to compare with (on Forecast and history: yesterday, the same day last week, or the typical day for this weekday). The hairlines mark busy (30 min) and heavy (50 min). Late in the evening the forecast runs past 3am: the chart stays 24 hours wide, so it starts later and runs into the next morning, with the past day running on under the forecast. A day runs from 3am to 3am.</p></div>
            <div class="sheet-sec"><h3>${icon('map')}Live map</h3><p>Colour is speed along the road, drawn for the direction you have picked, with arrows the way it goes. Tap a crossing to see it as a straight line, Malaysia at the top and Singapore at the bottom: its time splits into the Singapore and Malaysia clearances, with the queue into each. The map can show your location; it stays on this device.</p></div>
            <div class="sheet-sec"><h3>${icon('info')}Not door to door</h3><p>Both are times for each crossing's road stretch, including the queue and checks the road data can see. The two crossings are measured a little differently, so compare them as a guide.</p></div>`,
    });
}
