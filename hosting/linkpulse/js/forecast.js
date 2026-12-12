// Forecast and history for your crossing: one chart of today, 6 h back and 5 h ahead, with the quieter window
// marked on it and said in words above it (Woodlands; Tuas has no forecast yet and shows its last 3 h), then the
// past 7 days by hour (a sample until past days are stored: history.js).
import { DIRS } from './config.js';
import { crossing, dataStatus, refreshCurve } from './data.js';
import { esc, fmtDur, clock, level, weekday } from './util.js';
import { trendChart, levelLegend, chartWidth, bindCharts } from './charts.js';
import { icon, crossingSwitch, dirTag } from './ui.js';
import { historyCard, bindHistory } from './history.js';

const HOUR = 3600000;
// Legend keys for the live and forecast lines, which take their level's colour on the chart; the typical day stays
// a quiet grey so it never reads as a level.
const INK = '#334155', TYPICAL = '#64748b';

export function render(root, ctx) {
    const { state } = ctx;
    const cKey = state.crossing;
    const c = crossing(cKey, state.dir);
    const st = dataStatus();
    const width = chartWidth(root);
    const hist = historyCard(cKey, state.dir, width);

    root.innerHTML = `
        <div class="page-head">
            <div><h2 class="page-title">Forecast and history</h2><p class="page-sub">${dirTag(state.dir)}<span>${weekday(Date.now())}</span></p></div>
            ${crossingSwitch(cKey, 'fc')}
        </div>
        ${cKey === 'woodlands' ? woodlands(c, st, width) : tuas(c, width)}
        ${hist.html}`;

    bindCharts(root);
    bindHistory(root, hist);
    root.querySelectorAll('[data-fc]').forEach((b) => b.addEventListener('click', () => ctx.set({ crossing: b.dataset.fc })));
    root.querySelector('[data-retry]')?.addEventListener('click', () => { refreshCurve(); ctx.rerender(); });
}

// The quieter window: the forecast points within QUIET_MIN of the lowest in the next 5 h, as one run around it.
// Null while the forecast is missing; { isNow } when nothing ahead beats now.
const QUIET_MIN = 3;
function quieterWindow(c) {
    if (!c.forecast.length || c.now == null) return null;
    const pts = c.forecast;
    const low = pts.reduce((a, b) => (b.min < a.min ? b : a));
    if (low.min >= c.now - 1) return { isNow: true };
    let i = pts.indexOf(low), j = i;
    while (i > 0 && pts[i - 1].min <= low.min + QUIET_MIN) i--;
    while (j < pts.length - 1 && pts[j + 1].min <= low.min + QUIET_MIN) j++;
    const from = pts[i].t, to = pts[j].t;
    const a = clock(from), z = clock(to);
    const label = from === to ? `around ${a}` : `${a.slice(-2) === z.slice(-2) ? a.slice(0, -3) : a}–${z}`;
    return { from, to, min: low.min, saves: c.now - low.min, label };
}

function woodlands(c, st, width) {
    let status = '';
    if (!c.forecast.length && (st.curve === 'loading' || st.curve === 'warming')) {
        status = `<div class="warm"><span class="spinner"></span><div>
            <b style="font-size:14px">${st.curve === 'warming' ? 'Waking the forecast model…' : 'Loading the forecast…'}</b>
            <p class="card-note">${st.curve === 'warming' ? 'A cold start retrains the model first and can take one to two minutes. The rest of the app works meanwhile.' : ''}</p></div></div>`;
    } else if (!c.forecast.length) {
        status = `<p class="card-note">The forecast did not load this time. <button type="button" class="link-btn" data-retry>${icon('refresh')}Try again</button></p>`;
    }

    const q = quieterWindow(c);
    const now = c.at || Date.now();
    const series = [{ points: c.history, color: INK, levelColor: true, kind: 'solid', area: true, name: 'Live' }];
    if (c.forecast.length && c.now != null) series.push({ points: [{ t: c.at, min: c.now }, ...c.forecast], color: INK, levelColor: true, kind: 'dash', name: 'Forecast' });
    if (c.typicalAhead.length) series.push({ points: c.typicalAhead, color: TYPICAL, kind: 'dot', width: 2.2, name: 'Typical' });
    const windows = q && !q.isNow ? [{ from: q.from - 15 * 60000, to: q.to + 15 * 60000, title: 'Quieter window', sub: `${q.label} · ~${fmtDur(q.min)}` }] : [];
    const chart = trendChart({ t0: now - 6 * HOUR, t1: now + 5 * HOUR, series, windows, now: c.now != null ? { t: c.at, min: c.now } : null, height: 230, width, tickEvery: 2 });

    // The window in words too, so it never depends on reading the chart.
    const headline = !q ? '' : q.isNow
        ? `<p class="fc-head"><b>Now is as quiet as it gets</b> in the next 5 hours: about <b class="lv-${level(c.now).key} lv-text">${fmtDur(c.now)}</b>.</p>`
        : `<p class="fc-head">Quieter <b>${q.label}</b>: about <b class="lv-${level(q.min).key} lv-text">${fmtDur(q.min)}</b>, ${fmtDur(q.saves)} less than now.</p>`;

    return `<section class="card">
            <div class="card-head" style="margin-bottom:2px"><div class="card-title">Today <small>6 h back · 5 h ahead</small></div><span class="pill pill-exp">Exploratory</span></div>
            ${headline}${status}
            ${chart}
            <div class="legend"><span><i style="--c:${INK}"></i>Live</span><span><i class="dash" style="--c:${INK}"></i>Forecast</span><span><i class="dot" style="--c:${TYPICAL}"></i>Typical day</span>${windows.length ? '<span><b class="win-key"></b>Quieter window</span>' : ''}</div>
            <div class="legend legend-lv"><span class="legend-cap">Line colour</span>${levelLegend()}</div>
            <p class="card-note" style="margin-top:8px">Tap the chart for any half hour. The forecast is not yet scored against measured crossings, so treat it as a guide. The typical day is the usual pattern for this day and time.</p>
        </section>`;
}

function tuas(c, width) {
    const now = c.at || Date.now();
    const series = [{ points: c.history, color: INK, levelColor: true, kind: 'solid', area: true, name: 'Live' }];
    if (c.typicalPast.length) series.push({ points: c.typicalPast, color: TYPICAL, kind: 'dot', width: 2.2, name: 'Typical' });
    const chart = trendChart({ t0: now - 3 * HOUR, t1: now + 15 * 60000, series, now: c.now != null ? { t: c.at, min: c.now } : null, height: 190, width });
    return `<section class="card empty">
            <div class="art">${icon('forecast')}</div>
            <h3>Tuas forecast is on the way</h3>
            <p>Forecasts start with Woodlands. Until Tuas has its own, here are its live readings from the last three hours.</p>
        </section>
        <section class="card">
            <div class="card-head" style="margin-bottom:4px"><div class="card-title">Last 3 hours <small>Tuas</small></div><span class="pill">Every 20 min</span></div>
            ${chart}
            <div class="legend"><span><i style="--c:${INK}"></i>Live</span><span><i class="dot" style="--c:${TYPICAL}"></i>Typical</span></div>
            <div class="legend legend-lv"><span class="legend-cap">Line colour</span>${levelLegend()}</div>
        </section>`;
}
