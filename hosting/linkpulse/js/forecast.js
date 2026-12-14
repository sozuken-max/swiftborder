// Forecast and history: both crossings, each on its own chart in one "Today" card, then the past 7 days by hour for
// both in one card. Your crossing comes first; there is no Woodlands | Tuas switch.
//
// Today runs from 3am to 3am (data.js dayView), with three lines per crossing in the one line code every chart uses
// (config.js LINE): today's readings so far (solid, the crossing's colour), the forecast where the crossing has one
// (dashed, Woodlands up to 5.5 h ahead) and one past day to compare with (solid grey), picked with the chooser: yesterday, the same day last week
// ("Last Saturday") or the typical day for this weekday ("Typical Saturday"). The busy and
// heavy lines are the guide to when it is quiet or not; nothing else picks a time for you.
import { CROSSINGS, COMPARE, LINE, SMOOTH } from './config.js';
import { crossing, dataStatus, refreshCurve, dayView, updatedAt } from './data.js';
import { esc, clock } from './util.js';
import { trendChart, chartWidth, bindCharts, lineKey } from './charts.js';
import { icon, dirSwitch, updated } from './ui.js';
import { historyCard, bindHistory } from './history.js';
import { smoothSeries } from './smooth.js';

export function render(root, ctx) {
    const { state } = ctx;
    const order = [state.crossing, state.crossing === 'woodlands' ? 'tuas' : 'woodlands'];
    const cs = order.map((k) => crossing(k, state.dir));
    const views = cs.map((c) => dayView(c.key, state.dir, c.history));
    const compare = COMPARE[state.compare] ? state.compare : 'typical';
    const st = dataStatus();
    const width = chartWidth(root);
    const hist = historyCard(cs.map((c, i) => ({ key: c.key, hours: views[i].hours, startHour: views[i].startHour })), state.dir, width);

    root.innerHTML = `
        <div class="page-head"><div><h2 class="page-title">Forecast and history</h2><p class="page-sub page-upd">${updated(updatedAt(cs), `crossings-${state.dir}`)}</p></div></div>
        <div class="page-head page-row">${dirSwitch(state.dir)}</div>
        ${todayCard(cs, views, compare, st, width)}
        ${hist.html}`;

    bindCharts(root);
    bindHistory(root, hist);
    root.querySelectorAll('[data-compare]').forEach((b) => b.addEventListener('click', () => ctx.set({ compare: b.dataset.compare })));
    root.querySelectorAll('[data-retry]').forEach((b) => b.addEventListener('click', () => { refreshCurve(); ctx.rerender(); }));
}

const compareLabel = (key, weekday) => COMPARE[key].label(weekday);
const HOUR = 3600000, DAY = 24 * HOUR;

function todayCard(cs, views, compare, st, width) {
    const weekday = views[0].weekday;
    const name = compareLabel(compare, weekday);
    const anyForecast = cs.some((c) => c.forecast.length && c.now != null);
    // The window is always 24 h wide, so the hours never squeeze. Most of the day it is 3am to 3am. From about 9:30pm
    // the forecast (5.5 h) runs past 3am: the end moves on to its last point (to the hour) and the start moves
    // up by as much, dropping the quiet early morning first. Both edges stay on the hour, so the axis's first label is
    // the window's start. Both charts share it, so they stay lined up.
    const fcEnd = Math.max(0, ...cs.flatMap((c) => (c.now != null ? c.forecast.map((p) => p.t) : [])));
    const t1 = Math.max(views[0].end, Math.ceil(fcEnd / HOUR) * HOUR);
    const t0 = t1 - DAY;
    const short = (t) => clock(t).replace(':00', '').replace(' AM', 'am').replace(' PM', 'pm');
    const nextDay = new Date(views[0].end).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'Asia/Singapore' });
    const span = t0 > views[0].start ? `${weekday} ${short(t0)} to ${nextDay} ${short(t1)}` : `${weekday}, 3am to 3am`;
    const chooser = `<div class="seg seg-compare" role="group" aria-label="Compare today with">
        ${Object.keys(COMPARE).map((k) => `<button type="button" data-compare="${k}" aria-pressed="${k === compare}">${esc(compareLabel(k, weekday))}</button>`).join('')}</div>`;
    const ink = '#334155';
    const legend = [
        `<span>${lineKey(LINE.today.kind, ink)}${LINE.today.label}</span>`,
        anyForecast ? `<span>${lineKey(LINE.forecast.kind, ink)}${LINE.forecast.label}</span>` : '',
        `<span>${lineKey(LINE.past.kind, LINE.past.color)}${esc(name)}</span>`,
    ].join('');

    return `<section class="card fc-today">
            <div class="card-head" style="margin-bottom:8px"><div class="card-title">Today <small>${esc(span)}</small></div></div>
            ${chooser}
            ${cs.map((c, i) => crossingChart(c, views[i], compare, name, st, width, t0, t1)).join('')}
            <div class="legend">${legend}</div>
        </section>`;
}

// One crossing's chart: its name and colour, then today from 3am to 3am (its minutes now in the Now bubble).
function crossingChart(c, v, compare, name, st, width, t0, t1) {
    const color = CROSSINGS[c.key].color;
    const hasModel = !!CROSSINGS[c.key].forecast;
    const forecast = c.forecast.length && c.now != null ? [{ t: c.at, min: c.now }, ...c.forecast] : [];
    // The past day is smoothed for display (config.js SMOOTH); today and the forecast are drawn as read.
    const past = smoothSeries(v.past[compare], { sigmaMin: SMOOTH.sigmaMin[compare] ?? 0, maxGapMin: SMOOTH.maxGapMin });

    const series = [{ points: v.today, color, kind: LINE.today.kind, width: LINE.today.width, name: LINE.today.label }];
    if (forecast.length) series.push({ points: forecast, color, kind: LINE.forecast.kind, width: LINE.forecast.width, name: LINE.forecast.label });
    // The past day is drawn under today and the forecast, so where they meet the forecast stays on top.
    if (past.length) series.push({ points: past, color: LINE.past.color, kind: LINE.past.kind, width: LINE.past.width, name, under: true });
    const now = c.now != null && c.at >= v.start ? { t: c.at, min: c.now, color } : { t: Date.now() };
    // Past 3am (a late-night forecast running on), a hairline and the next day's name mark where the day ends.
    const dayBreak = t1 > v.end ? { t: v.end, label: new Date(v.end).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'Asia/Singapore' }) } : null;
    const chart = trendChart({ t0, t1, series, now, height: 210, width, tickEvery: 3, shadeAhead: forecast.length > 0, dayBreak });

    // A forecast on its way says so (Woodlands); a past day the crossing has no readings for, too, as it was asked for.
    let status = '';
    // 'idle': the page's first draw, before the forecast is asked for; it is on its way, not failed.
    if (hasModel && !c.forecast.length && (st.curve === 'idle' || st.curve === 'loading' || st.curve === 'warming')) {
        status = `<div class="warm"><span class="spinner"></span><div>
            <b style="font-size:13px">Loading the forecast…</b>
            ${st.curve === 'warming' ? '<p class="card-note">This can take a minute or two.</p>' : ''}</div></div>`;
    } else if (hasModel && !c.forecast.length) {
        status = `<p class="card-note">The forecast did not load this time. <button type="button" class="link-btn" data-retry>${icon('refresh')}Try again</button></p>`;
    }
    const missing = !past.length && !st.loading ? `<span class="fc-missing">No readings for ${esc(name.charAt(0).toLowerCase() + name.slice(1))}</span>` : '';

    return `<div class="fc-x">
            <div class="fc-x-head">
                <span class="fc-x-name" style="--c:${color}">${lineKey('solid', color, 1, 16)}${esc(c.short)}</span>
                ${missing}
            </div>
            ${status}
            ${chart}
        </div>`;
}
