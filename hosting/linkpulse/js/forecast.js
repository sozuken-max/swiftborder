// Forecast and history for your crossing: the best time to go in the next 5 h and the forecast against a typical
// day (Woodlands; Tuas has no forecast yet and shows its last 3 h), then the past 7 days by hour (a sample until
// past days are stored: history.js).
import { DIRS } from './config.js';
import { crossing, dataStatus, refreshCurve } from './data.js';
import { esc, fmtDur, clock, level, weekday } from './util.js';
import { trendChart, levelLegend, chartWidth, bindCharts } from './charts.js';
import { icon, crossingSwitch } from './ui.js';
import { historyCard, bindHistory } from './history.js';

const HOUR = 3600000;

export function render(root, ctx) {
    const { state } = ctx;
    const cKey = state.crossing;
    const c = crossing(cKey, state.dir);
    const st = dataStatus();
    const width = chartWidth(root);
    const hist = historyCard(cKey, state.dir, width);

    root.innerHTML = `
        <div class="page-head">
            <div><h2 class="page-title">Forecast and history</h2><p class="page-sub">${esc(DIRS[state.dir].label)} · ${weekday(Date.now())}</p></div>
            ${crossingSwitch(cKey, 'fc')}
        </div>
        ${cKey === 'woodlands' ? woodlands(c, st, width) : tuas(c, width)}
        ${hist.html}`;

    bindCharts(root);
    bindHistory(root, hist);
    root.querySelectorAll('[data-fc]').forEach((b) => b.addEventListener('click', () => ctx.set({ crossing: b.dataset.fc })));
    root.querySelector('[data-retry]')?.addEventListener('click', () => { refreshCurve(); ctx.rerender(); });
}

function woodlands(c, st, width) {
    let top;
    if (c.forecast.length && c.now != null) {
        const pts = [{ t: c.at, min: c.now, isNow: true }, ...c.forecast];
        const best = pts.reduce((a, b) => (b.min < a.min - 0.5 ? b : a));
        const saves = c.now - best.min;
        top = `<section class="card best-card">
            <div class="card-head" style="margin-bottom:6px"><span class="sheet-kicker">${icon('spark', 'ic')} Best time to go · next 5 h</span><span class="pill pill-exp">Exploratory</span></div>
            <div class="best-row">
                <div class="best-time">${best.isNow ? 'Now' : clock(best.t).replace(/ (AM|PM)/, '<small>$1</small>')}</div>
                <div class="best-side"><b class="lv-${level(best.min).key} lv-text">${fmtDur(best.min)}</b>${best.isNow ? 'it only gets slower' : saves >= 1 ? `${fmtDur(saves)} less than now` : 'about the same as now'}</div>
            </div>
            <div class="hours">${pts.map((p) => `
                <div class="hour lv-${level(p.min).key} ${p === best ? 'best' : ''}">
                    <div class="h">${p.isNow ? 'Now' : clock(p.t).replace(':00', '').replace(' AM', 'a').replace(' PM', 'p')}</div>
                    <div class="m">${Math.round(p.min)}</div><div class="u">min</div><div class="lvbar"></div>
                </div>`).join('')}
            </div>
        </section>`;
    } else if (st.curve === 'loading' || st.curve === 'warming') {
        top = `<section class="card"><div class="warm"><span class="spinner"></span><div>
            <b style="font-size:14px">${st.curve === 'warming' ? 'Waking the forecast model…' : 'Loading the forecast…'}</b>
            <p class="card-note">${st.curve === 'warming' ? 'A cold start retrains the model first and can take one to two minutes. The rest of the app works meanwhile.' : ''}</p></div></div></section>`;
    } else {
        top = `<section class="card empty"><div class="art">${icon('forecast')}</div><h3>Forecast unavailable</h3>
            <p>forecast-api did not answer this time.</p><button type="button" class="btn btn-ghost" data-retry style="margin-top:12px">${icon('refresh')}Try again</button></section>`;
    }

    const now = c.at || Date.now();
    const series = [{ points: c.history, color: '#10b981', kind: 'solid', area: true, name: 'Live' }];
    if (c.forecast.length && c.now != null) series.push({ points: [{ t: c.at, min: c.now }, ...c.forecast], color: '#10b981', kind: 'dash', name: 'Forecast' });
    if (c.typicalAhead.length) series.push({ points: c.typicalAhead, color: '#0284c7', kind: 'dot', width: 2.2, name: 'Typical' });
    const chart = trendChart({ t0: now - 6 * HOUR, t1: now + 5 * HOUR, series, now: c.now != null ? { t: c.at, min: c.now } : null, height: 200, width, tickEvery: 2 });

    return `${top}
        <section class="card">
            <div class="card-head" style="margin-bottom:4px"><div class="card-title">Today <small>6 h back · 5 h ahead</small></div><span class="pill pill-exp">Exploratory</span></div>
            ${chart}
            <div class="legend"><span><i style="--c:#10b981"></i>Live</span><span><i class="dash" style="--c:#10b981"></i>Forecast</span><span><i class="dot" style="--c:#0284c7"></i>Typical day</span></div>
            <div class="legend">${levelLegend()}</div>
            <p class="card-note" style="margin-top:8px">The forecast is not yet scored against measured crossings, so treat it as a guide. The typical day is the usual pattern for this day and time.</p>
        </section>`;
}

function tuas(c, width) {
    const now = c.at || Date.now();
    const series = [{ points: c.history, color: '#10b981', kind: 'solid', area: true, name: 'Live' }];
    if (c.typicalPast.length) series.push({ points: c.typicalPast, color: '#0284c7', kind: 'dot', width: 2.2, name: 'Typical' });
    const chart = trendChart({ t0: now - 3 * HOUR, t1: now + 15 * 60000, series, now: c.now != null ? { t: c.at, min: c.now } : null, height: 190, width });
    return `<section class="card empty">
            <div class="art">${icon('forecast')}</div>
            <h3>Tuas forecast is on the way</h3>
            <p>Forecasts start with Woodlands. Until Tuas has its own, here are its live readings from the last three hours.</p>
        </section>
        <section class="card">
            <div class="card-head" style="margin-bottom:4px"><div class="card-title">Last 3 hours <small>Tuas</small></div><span class="pill">Every 20 min</span></div>
            ${chart}
            <div class="legend"><span><i style="--c:#10b981"></i>Live</span><span><i class="dot" style="--c:#0284c7"></i>Typical</span></div>
            <div class="legend">${levelLegend()}</div>
        </section>`;
}
