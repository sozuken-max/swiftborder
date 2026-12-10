// Forecast: when to cross. Woodlands has the forecast-api model; Tuas has none yet.
import { DIRS } from './config.js';
import { crossing, forecastMeta, dataStatus, refreshCurve } from './data.js';
import { esc, fmtDur, clock, level, hourLabel, sgtHour, weekday } from './util.js';
import { trendChart } from './charts.js';
import { icon } from './ui.js';

const HOUR = 3600000;

export function render(root, ctx) {
    const { state } = ctx;
    const cKey = state.fcCrossing || state.focus || 'woodlands';
    const c = crossing(cKey, state.dir);
    const st = dataStatus();

    root.innerHTML = `
        <h2 class="page-title">When to cross</h2>
        <p class="page-sub">${esc(DIRS[state.dir].label)} · ${weekday(Date.now())}</p>
        <div class="seg seg-sm" role="tablist" aria-label="Crossing">
            <button type="button" role="tab" data-fc="woodlands" aria-selected="${cKey === 'woodlands'}">Woodlands</button>
            <button type="button" role="tab" data-fc="tuas" aria-selected="${cKey === 'tuas'}">Tuas</button>
        </div>
        ${cKey === 'woodlands' ? woodlands(c, st, state) : tuas(c, state)}`;

    root.querySelectorAll('[data-fc]').forEach((b) => b.addEventListener('click', () => ctx.set({ fcCrossing: b.dataset.fc })));
    root.querySelector('[data-retry]')?.addEventListener('click', () => { refreshCurve(); ctx.rerender(); });
}

function woodlands(c, st, state) {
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
    const series = [{ points: c.history, color: '#10b981', kind: 'solid', area: true }];
    if (c.forecast.length && c.now != null) series.push({ points: [{ t: c.at, min: c.now }, ...c.forecast], color: '#10b981', kind: 'dash' });
    if (c.typicalAhead.length) series.push({ points: c.typicalAhead, color: '#0284c7', kind: 'dot', width: 2.2 });
    const chart = trendChart({ t0: now - 6 * HOUR, t1: now + 5 * HOUR, series, now: c.now != null ? { t: c.at, min: c.now } : null, height: 170, tickEvery: 2 });

    const meta = forecastMeta();
    return `${top}
        <section class="card">
            <div class="card-head" style="margin-bottom:4px"><div class="card-title">Forecast vs typical</div><span class="pill">${icon('clock')}−6 h · +5 h</span></div>
            ${chart}
            <div class="legend"><span><i style="--c:#10b981"></i>Google Maps</span><span><i class="dash" style="--c:#10b981"></i>Model forecast</span><span><i class="dot" style="--c:#0284c7"></i>Typical day</span></div>
        </section>
        ${typicalBars(c)}
        <section class="card">
            <div class="card-head" style="margin-bottom:8px"><div class="card-title">About this forecast</div></div>
            <dl class="meta-list">
                <dt>Model</dt><dd>${esc(meta?.model || '—')}</dd>
                <dt>Status</dt><dd>${esc(meta?.status || '—')}</dd>
                <dt>Updated</dt><dd>${meta?.generatedAt ? clock(meta.generatedAt) : '—'}</dd>
                <dt>Predicts</dt><dd>Google Maps travel time, Woodlands</dd>
            </dl>
            <p class="card-note" style="margin-top:10px">Not yet scored against measured crossings, so treat it as a guide. Points after the first 30 minutes are exploratory.</p>
        </section>`;
}

// The typical-day profile for the next 24 h, one bar per hour.
function typicalBars(c) {
    if (!c.typicalAhead.length) return '';
    const start = c.typicalAhead[0].t;
    const hours = [];
    for (let h = 0; h < 24; h++) {
        const bin = c.typicalAhead.filter((b) => b.t >= start + h * HOUR && b.t < start + (h + 1) * HOUR);
        if (bin.length) hours.push({ t: start + h * HOUR, min: bin.reduce((a, b) => a + b.min, 0) / bin.length });
    }
    if (!hours.length) return '';
    const max = Math.max(...hours.map((h) => h.min));
    const peak = hours.reduce((a, b) => (b.min > a.min ? b : a));
    const calm = hours.filter((h) => { const hr = sgtHour(h.t); return hr >= 6 && hr <= 22; }).reduce((a, b) => (b.min < a.min ? b : a), hours[0]);
    return `<section class="card">
        <div class="card-head"><div class="card-title">Typical next 24 h</div><span class="pill">Calendar profile</span></div>
        <div class="bars">${hours.map((h, i) => `<span class="lv-${level(h.min).key} ${i === 0 ? 'now' : ''}" style="height:${Math.max(6, (h.min / max) * 100)}%" title="${hourLabel(h.t)}: ${Math.round(h.min)} min"></span>`).join('')}</div>
        <div class="bars-x">${[0, 6, 12, 18, 23].map((i) => `<span>${hours[i] ? (i === 0 ? 'Now' : hourLabel(hours[i].t, true)) : ''}</span>`).join('')}</div>
        <p class="card-note" style="margin-top:10px">Usually busiest around <b>${hourLabel(peak.t)}</b> (${fmtDur(peak.min)}); calmest daytime slot around <b>${hourLabel(calm.t)}</b> (${fmtDur(calm.min)}).</p>
    </section>`;
}

function tuas(c, state) {
    const now = c.at || Date.now();
    const series = [{ points: c.history, color: '#10b981', kind: 'solid', area: true }];
    if (c.typicalPast.length) series.push({ points: c.typicalPast, color: '#0284c7', kind: 'dot', width: 2.2 });
    const chart = trendChart({ t0: now - 3 * HOUR, t1: now + 15 * 60000, series, now: c.now != null ? { t: c.at, min: c.now } : null, height: 160 });
    return `<section class="card empty">
            <div class="art">${icon('forecast')}</div>
            <h3>Tuas forecast is on the way</h3>
            <p>The model learns from the Google Maps series, which covers Woodlands only. Tuas has TomTom readings from the last three hours, shown below.</p>
        </section>
        <section class="card">
            <div class="card-head" style="margin-bottom:4px"><div class="card-title">Last 3 hours <small>Tuas</small></div><span class="pill">TomTom</span></div>
            ${chart}
            <div class="legend"><span><i style="--c:#10b981"></i>TomTom live</span><span><i class="dot" style="--c:#0284c7"></i>TomTom typical</span></div>
        </section>`;
}
