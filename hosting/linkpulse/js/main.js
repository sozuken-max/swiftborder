// LinkPulse mobile preview: state, routing between tabs, header controls and sheets.
import { DIRS, MODES, TUNING } from './config.js';
import { refreshAll, onData, dataStatus, feedTime } from './data.js';
import { $, $$, esc, store, clock, ago } from './util.js';
import { initSheets, openSheet, toast, icon } from './ui.js';
import * as overview from './overview.js';
import * as forecast from './forecast.js';
import * as mapView from './map.js';
import * as camerasView from './cameras.js';
import * as trips from './trips.js';

const VIEWS = { overview, forecast, map: mapView, cameras: camerasView, trips };
const PREFS_KEY = 'lp.prefs';

const saved = store.get(PREFS_KEY, {});
const state = {
    tab: 'overview',
    dir: DIRS[saved.dir] ? saved.dir : 'SG_TO_MY',
    mode: 'car',
    focus: null,              // crossing picked on the overview; null = the recommended one
    fcCrossing: null,
    camCrossing: null,
    showTypical: saved.showTypical ?? true,
};

const ctx = {
    state,
    set(patch, rerender = true) {
        Object.assign(state, patch);
        store.set(PREFS_KEY, { dir: state.dir, showTypical: state.showTypical });
        if (rerender) renderCurrent();
    },
    go(tab) { location.hash = `#/${tab}`; },
    rerender: () => renderCurrent(),
    viewCamera: (id) => camerasView.viewCamera(id),
};

function renderCurrent() {
    syncControls();
    const view = VIEWS[state.tab];
    view.render($(`#view-${state.tab}`), ctx);
}

function route() {
    const tab = (location.hash.match(/^#\/(\w+)/) || [])[1];
    const next = VIEWS[tab] ? tab : 'overview';
    const prev = state.tab;
    if (prev !== next) VIEWS[prev].leave?.();
    state.tab = next;
    $('#app').dataset.tab = next;
    $$('.view').forEach((v) => { v.hidden = v.dataset.view !== next; });
    $$('.tabbar a').forEach((a) => (a.dataset.tab === next ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    window.scrollTo(0, 0);
    const view = VIEWS[next];
    if (view.enter) { syncControls(); view.enter($(`#view-${next}`), ctx); }
    else renderCurrent();
}

function syncControls() {
    $$('#seg-dir button').forEach((b) => b.setAttribute('aria-selected', b.dataset.dir === state.dir));
    $$('#seg-mode button').forEach((b) => b.setAttribute('aria-selected', b.dataset.mode === state.mode));
    $('#brand-sub').textContent = `${DIRS[state.dir].short} crossing`;
}

function initControls() {
    $$('#seg-dir button').forEach((b) => b.addEventListener('click', () => {
        if (b.dataset.dir === state.dir) return;
        ctx.set({ dir: b.dataset.dir, focus: null });
    }));
    $$('#seg-mode button').forEach((b) => {
        const mode = MODES.find((m) => m.key === b.dataset.mode);
        b.addEventListener('click', () => {
            if (!mode.ready) { toast(`${mode.label} times are on the roadmap. Showing car times for now.`); return; }
            ctx.set({ mode: mode.key });
        });
    });
    $('#btn-alerts').addEventListener('click', alertsSheet);
    $('#btn-settings').addEventListener('click', settingsSheet);
    if (store.get('lp.seenAlerts', false)) $('#alerts-dot').hidden = true;
}

// ── Sheets ──────────────────────────────────────────────────────────────────
const ALERTS = [
    { key: 'woodlands-under', title: 'Woodlands drops under 30 min', sub: 'When the Causeway clears' },
    { key: 'surge', title: 'Evening surge heads-up', sub: '30 min before the usual peak' },
    { key: 'leave', title: 'Best time to leave', sub: 'From the forecast, on days you cross' },
    { key: 'switch', title: 'Other crossing is faster', sub: 'When Tuas beats Woodlands by 15 min' },
];
function alertsSheet() {
    store.set('lp.seenAlerts', true);
    $('#alerts-dot').hidden = true;
    const on = store.get('lp.alerts', { 'woodlands-under': true });
    openSheet({
        kicker: 'Smart alerts',
        title: 'Tell me when…',
        html: `${ALERTS.map((a) => `<div class="switch-row"><div><b>${esc(a.title)}</b><small>${esc(a.sub)}</small></div>
                <button type="button" class="switch" role="switch" aria-checked="${!!on[a.key]}" data-alert="${a.key}" aria-label="${esc(a.title)}"></button></div>`).join('')}
            <div class="private" style="margin-top:6px">${icon('info')}<span>Preview: choices are saved on this device and no notifications are sent yet.</span></div>`,
        onMount(body) {
            body.querySelectorAll('[data-alert]').forEach((b) => b.addEventListener('click', () => {
                const v = b.getAttribute('aria-checked') !== 'true';
                b.setAttribute('aria-checked', v);
                on[b.dataset.alert] = v;
                store.set('lp.alerts', on);
            }));
        },
    });
}

function settingsSheet() {
    const st = dataStatus();
    const row = (name, key, note) => `<div class="sheet-sec"><h3>${icon(st.errors[key] ? 'x' : 'check')}${esc(name)}</h3><p>${esc(note)}${st.errors[key] ? ` <b style="color:var(--lv-danger)">Not answering (${esc(st.errors[key])}).</b>` : ''}</p></div>`;
    const ft = feedTime();
    openSheet({
        kicker: 'About this preview',
        title: 'LinkPulse',
        html: `
            <div class="sheet-sec"><h3>${icon('spark')}What this is</h3><p>A mobile-first design preview built on live crossing data. It only reads public data; trips, alerts and settings stay in this browser.</p></div>
            ${row('Woodlands travel times', 'traffic', 'Both directions, every 5 minutes.')}
            ${row('Road speeds and queues', 'routes', 'Woodlands and Tuas: live time, speeds along the road and queues, every 20 minutes.')}
            ${row('Forecast and typical day', 'baseline', 'Exploratory model for Woodlands and the typical-day profile.')}
            ${row('LTA traffic cameras', 'cameras', 'data.gov.sg, refreshed every minute on the Cameras tab.')}
            <div class="sheet-sec"><h3>${icon('map')}Maps</h3><p>Map data © OpenStreetMap contributors, tiles by OpenFreeMap, drawn with MapLibre.</p></div>
            <div class="sheet-sec"><h3>${icon('info')}Sample and preview parts</h3><p>Trip tracking is simulated, trip history is sample data, alerts send nothing, and motorbike and bus modes have no data yet.</p></div>
            <p class="card-note" style="margin:8px 2px 14px">${ft ? `Feeds updated ${clock(ft)} (${ago(ft)}).` : ''}</p>
            <a class="btn btn-ghost btn-block" href="../">${icon('ext')}Open the classic dashboard</a>`,
    });
}

// ── Boot ────────────────────────────────────────────────────────────────────
initSheets();
initControls();
onData(() => renderCurrent());
window.addEventListener('hashchange', route);
let resizeTimer = null, lastW = innerWidth;
window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (innerWidth !== lastW && state.tab !== 'map') { lastW = innerWidth; renderCurrent(); } }, 200);
});
route();
refreshAll();
setInterval(refreshAll, TUNING.refreshMs);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - dataStatus().fetchedAt > 120000) refreshAll();
});
