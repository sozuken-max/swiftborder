// Forecast and history for your crossing: one "Today" card, then the past 7 days by hour (a sample until past days
// are stored: history.js). Woodlands and Tuas get the same card from the same rules, and a part with no data is left
// out rather than explained: the chart reaches back as far as the crossing's readings go (up to 6 h) and ahead as far
// as its forecast or typical day goes (up to 5 h); the forecast line, the typical line, the quieter window and their
// legend entries show only where there is data. Today Tuas has about 3 h of readings with a typical time for each,
// and no forecast model (CROSSINGS[...].forecast).
import { CROSSINGS } from './config.js';
import { crossing, dataStatus, refreshCurve } from './data.js';
import { fmtDur, clock, level } from './util.js';
import { trendChart, chartWidth, bindCharts } from './charts.js';
import { icon, crossingSwitch, dirSwitch } from './ui.js';
import { historyCard, bindHistory } from './history.js';

const HOUR = 3600000, MIN = 60000;
const BACK_H = 6, AHEAD_H = 5;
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

    // The title on its own row; under it the crossing at the left and the direction at the right, where the
    // direction sits on every page.
    root.innerHTML = `
        <div class="page-head"><h2 class="page-title">Forecast and history</h2></div>
        <div class="page-head page-row">
            ${crossingSwitch(cKey, 'fc')}
            ${dirSwitch(state.dir)}
        </div>
        ${today(c, st, width)}
        ${hist.html}`;

    bindCharts(root);
    bindHistory(root, hist);
    root.querySelectorAll('[data-fc]').forEach((b) => b.addEventListener('click', () => ctx.set({ crossing: b.dataset.fc })));
    root.querySelector('[data-retry]')?.addEventListener('click', () => { refreshCurve(); ctx.rerender(); });
}

// The quieter window: the forecast points within QUIET_MIN of the lowest in the next 5 h, as one run around it.
// Null without a forecast; { isNow } when nothing ahead beats now.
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
    return { from, to, low: low.t, min: low.min, saves: c.now - low.min, label };
}

// "6 h back · 5 h ahead", "3 h back": the span the chart shows, to the nearest hour.
function spanText(back, ahead) {
    const h = (ms) => Math.max(1, Math.round(ms / HOUR));
    return [`${h(back)} h back`, ahead > 30 * MIN ? `${h(ahead)} h ahead` : ''].filter(Boolean).join(' · ');
}

function today(c, st, width) {
    const now = c.at || Date.now();
    const hasModel = !!CROSSINGS[c.key].forecast;
    const forecast = c.forecast.length && c.now != null ? [{ t: c.at, min: c.now }, ...c.forecast] : [];
    const typical = [...c.typicalPast, ...c.typicalAhead];

    // How far back and ahead there is anything to draw, within 6 h back and 5 h ahead.
    const first = c.history.find((p) => p.t >= now - BACK_H * HOUR)?.t ?? now - HOUR;
    const lastAhead = Math.max(now, ...forecast.map((p) => p.t), ...c.typicalAhead.map((p) => p.t));
    const t0 = Math.max(now - BACK_H * HOUR, Math.floor(first / HOUR) * HOUR);
    const t1 = Math.min(now + AHEAD_H * HOUR, lastAhead > now ? lastAhead : now + 15 * MIN);

    // A forecast that is on its way says so (Woodlands); one the crossing does not have is simply not there.
    let status = '';
    if (hasModel && !c.forecast.length && (st.curve === 'loading' || st.curve === 'warming')) {
        status = `<div class="warm"><span class="spinner"></span><div>
            <b style="font-size:14px">${st.curve === 'warming' ? 'Waking the forecast model…' : 'Loading the forecast…'}</b>
            <p class="card-note">${st.curve === 'warming' ? 'A cold start retrains the model first and can take one to two minutes. The rest of the app works meanwhile.' : ''}</p></div></div>`;
    } else if (hasModel && !c.forecast.length) {
        status = `<p class="card-note">The forecast did not load this time. <button type="button" class="link-btn" data-retry>${icon('refresh')}Try again</button></p>`;
    }

    const q = quieterWindow(c);
    const series = [{ points: c.history, color: INK, levelColor: true, kind: 'solid', area: true, name: 'Live' }];
    if (forecast.length) series.push({ points: forecast, color: INK, levelColor: true, kind: 'dash', name: 'Forecast' });
    if (typical.length) series.push({ points: typical, color: TYPICAL, kind: 'dot', width: 2.2, name: 'Typical' });
    const windows = q && !q.isNow ? [{ from: q.from - 15 * MIN, to: q.to + 15 * MIN, title: 'Quiet window', sub: clock(q.low) }] : [];
    const chart = trendChart({ t0, t1, series, windows, now: c.now != null ? { t: c.at, min: c.now } : null, height: 230, width, tickEvery: 2 });

    // The window in words too, so it never depends on reading the chart.
    const headline = !q ? '' : q.isNow
        ? `<p class="fc-head"><b>Now is as quiet as it gets</b> in the next 5 hours: about <b class="lv-${level(c.now).key} lv-text">${fmtDur(c.now)}</b>.</p>`
        : `<p class="fc-head">Quieter <b>${q.label}</b>: about <b class="lv-${level(q.min).key} lv-text">${fmtDur(q.min)}</b>, ${fmtDur(q.saves)} less than now.</p>`;
    const legend = [
        `<span><i style="--c:${INK}"></i>Live</span>`,
        forecast.length ? `<span><i class="dash" style="--c:${INK}"></i>Forecast</span>` : '',
        typical.length ? `<span><i class="dot" style="--c:${TYPICAL}"></i>Typical day</span>` : '',
    ].join('');

    return `<section class="card">
            <div class="card-head" style="margin-bottom:2px"><div class="card-title">Today <small>${spanText(now - t0, t1 - now)}</small></div></div>
            ${headline}${status}
            ${chart}
            <div class="legend">${legend}</div>
        </section>`;
}
