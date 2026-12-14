// LinkPulse mobile preview: state, routing between sections, the header (shortcuts and menu), the direction switch
// and the about sheet.
//
// Sections are #/overview, #/forecast, #/map, #/cameras and #/trips: Live map and Forecast from the header's
// shortcuts, all of them from the menu. #/map/woodlands and #/map/tuas open the map zoomed to that crossing.
import { DIRS, CROSSINGS, PHOTO, COMPARE, REFRESH, AUTO_DIR } from './config.js';
import { refreshAll, onData, dataStatus, feedTime, feedsNewest, crossing } from './data.js';
import { $, $$, esc, store, clock, ago } from './util.js';
import { initSheets, openSheet, icon, toast, markFresh, tickUpdated } from './ui.js';
import { nextRefresh } from './refresh.js';
import { detectDir, shouldDetect } from './autodir.js';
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
    // The crossing the person uses: the overview's headline, and Forecast and Cameras open on it. Most drivers keep
    // to one, so it is saved.
    crossing: CROSSINGS[saved.crossing] ? saved.crossing : 'woodlands',
    // The past day Forecast sets beside today (config.js COMPARE), saved like the rest.
    compare: COMPARE[saved.compare] ? saved.compare : 'typical',
    mapFocus: null,           // crossing the map zooms to when it next draws (#/map/<crossing>)
};

const ctx = {
    state,
    set(patch, rerender = true) {
        Object.assign(state, patch);
        store.set(PREFS_KEY, { dir: state.dir, crossing: state.crossing, compare: state.compare });
        if (rerender) renderCurrent();
    },
    go(tab) { location.hash = `#/${tab}`; },
    rerender: () => renderCurrent(),
    viewCamera: (id) => camerasView.viewCamera(id),
};

function renderCurrent() {
    syncHeader();
    VIEWS[state.tab].render($(`#view-${state.tab}`), ctx);
    markFresh($(`#view-${state.tab}`));
}

function route() {
    const [, tab, sub] = location.hash.match(/^#\/(\w+)(?:\/(\w+))?/) || [];
    const next = VIEWS[tab] ? tab : 'overview';
    if (next === 'map' && CROSSINGS[sub]) state.mapFocus = sub;
    const prev = state.tab;
    if (prev !== next) VIEWS[prev].leave?.();
    state.tab = next;
    $('#app').dataset.tab = next;
    $$('.view').forEach((v) => { v.hidden = v.dataset.view !== next; });
    $$('#menu [data-tab], .top [data-nav]').forEach((a) => ((a.dataset.tab || a.dataset.nav) === next ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    if (prev !== next) window.scrollTo(0, 0);
    const view = VIEWS[next];
    if (view.enter) { syncHeader(); view.enter($(`#view-${next}`), ctx); }
    else renderCurrent();
}

// ── Direction and menu ─────────────────────────────────────────────────────
// Every section takes the direction's look (css html[data-dir]: photo, colour, the browser bar's tint), so the app
// reads the same way throughout. The switch is the direction chip itself (ui.js dirSwitch), where the direction
// changes what is shown: the overview, Forecast and the live map.
function syncHeader() {
    document.documentElement.dataset.dir = state.dir;
    $('#theme-color').content = DIRS[state.dir].theme;
    framePhoto(PHOTO[DIRS[state.dir].photo]);
}

const otherDir = () => (state.dir === 'SG_TO_MY' ? 'MY_TO_SG' : 'SG_TO_MY');

// The hero photo's framing from config.js PHOTO, as css variables on the page (css .scene).
function framePhoto(p) {
    const css = document.documentElement.style;
    css.setProperty('--photo-size', `${p.size}%`);
    css.setProperty('--photo-x', `${p.x}cqw`);
    css.setProperty('--photo-y', `${p.y}cqw`);
    css.setProperty('--photo-h', `${p.height}px`);
    css.setProperty('--photo-shade', String(p.shade));
    css.setProperty('--photo-fade', `${p.fade}%`);
    css.setProperty('--photo-wx', `${p.wide.x}px`);
    css.setProperty('--photo-wy', `${p.wide.y}px`);
}

function setMenu(open) {
    const menu = $('#menu'), btn = $('#menu-btn');
    if (open === !menu.hidden) return;
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) (menu.querySelector('[aria-current]') || menu.querySelector('[role="menuitem"]')).focus();
}

function initHeader() {
    // Any direction chip. The page redraws, so focus goes to the new chip and a keyboard user can switch back.
    document.addEventListener('click', (e) => {
        if (!e.target.closest('[data-dir-switch]')) return;
        const hadFocus = !!document.activeElement?.closest('[data-dir-switch]');
        ctx.set({ dir: otherDir() });
        toast(DIRS[state.dir].label);
        if (hadFocus) $$(`#view-${state.tab} [data-dir-switch]`).find((b) => b.offsetParent)?.focus({ preventScroll: true });
    });
    $('#menu-btn').addEventListener('click', (e) => { e.stopPropagation(); setMenu($('#menu').hidden); });
    $('#menu').addEventListener('click', (e) => {
        const item = e.target.closest('[role="menuitem"]');
        if (!item) return;
        setMenu(false);
        if (item.hasAttribute('data-about')) aboutSheet();
    });
    // Closes on a tap outside, Escape (focus back on the button) and Tab out; arrow keys move through it.
    document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) setMenu(false); });
    $('#menu').addEventListener('keydown', (e) => {
        const items = $$('#menu [role="menuitem"]');
        const i = items.indexOf(document.activeElement);
        if (e.key === 'Escape') { setMenu(false); $('#menu-btn').focus(); }
        else if (e.key === 'Tab') setMenu(false);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
        }
    });
}

// ── About and data sources ─────────────────────────────────────────────────
function aboutSheet() {
    const st = dataStatus();
    const row = (name, key, note) => `<div class="sheet-sec"><h3>${icon(st.errors[key] ? 'x' : 'check')}${esc(name)}</h3><p>${esc(note)}${st.errors[key] ? ` <b style="color:var(--lv-danger)">Not answering (${esc(st.errors[key])}).</b>` : ''}</p></div>`;
    const ft = feedTime();
    openSheet({
        kicker: 'Data and about',
        title: 'LinkPulse preview',
        html: `
            <div class="sheet-sec"><h3>${icon('spark')}What this is</h3><p>A mobile-first design preview built on live crossing data. It only reads public data; trips and settings stay in this browser.</p></div>
            ${row('Woodlands travel times', 'traffic', `Both directions${(() => { const m = crossing('woodlands', 'SG_TO_MY').everyMin; return m ? `, every ${m} minutes` : ''; })()}. Real readings only.`)}
            ${row('Road speeds and queues', 'routes', 'Woodlands and Tuas: live time, speeds along the road and queues.')}
            ${row('Approach roads', 'approaches', 'Road speeds toward Woodlands on the BKE, the last few km of the KJE, SLE and Mandai Rd, Woodlands Rd, Woodlands Centre Rd and Turf Club Ave, To Johor only.')}
            ${row('Forecast', 'curve', 'Woodlands, up to 5½ hours ahead.')}
            ${row('Past days', 'days', 'Both crossings: today from 3am, yesterday, the same day last week, the typical day for this weekday, and the past 7 days by hour.')}
            ${row('LTA traffic cameras', 'cameras', 'data.gov.sg, refreshed every minute on Cameras.')}
            ${AUTO_DIR.enabled ? `<div class="sheet-sec"><h3>${icon('pin')}Starting direction</h3><p>When you open LinkPulse for the first time, or after ${AUTO_DIR.idleHours} hours away, it starts on the way out of the country you are in${AUTO_DIR.sources.includes('ip') ? ', which country.is reads from your connection' : ''}. The direction switch changes it any time.</p></div>` : ''}
            <div class="sheet-sec"><h3>${icon('map')}Maps</h3><p>Map data © OpenStreetMap contributors, tiles by OpenFreeMap, drawn with MapLibre. Your location, if you turn it on in the map, stays on this device.</p></div>
            <div class="sheet-sec"><h3>${icon('info')}Sample parts</h3><p>Trip tracking is simulated and trip history is sample data.</p></div>
            <p class="card-note" style="margin:8px 2px 0">${ft ? `Feeds updated ${clock(ft)} (${ago(ft)}).` : ''}</p>`,
    });
}

// ── Boot ────────────────────────────────────────────────────────────────────
initSheets();
initHeader();
onData(() => renderCurrent());
window.addEventListener('hashchange', route);
// Escape closes the map's crossing panel, then its full screen, unless a sheet or the menu is what it closes.
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.tab === 'map' && $('#sheet').hidden && $('#menu').hidden) mapView.escape();
});
// The header is clear over the photo and turns to glass once the page scrolls.
const onScroll = () => $('.top').classList.toggle('scrolled', scrollY > 8);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();
let resizeTimer = null, lastW = innerWidth;
window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (innerWidth !== lastW && state.tab !== 'map') { lastW = innerWidth; renderCurrent(); } }, 200);
});
route();

// ── Refresh ─────────────────────────────────────────────────────────────────
// The feeds are read again just after the fetcher's next run is due (refresh.js, config.js REFRESH), and at once on
// coming back to the page once that time has passed (a phone freezes timers in the background).
let refreshTimer = null, refreshAt = 0, attempt = 0, refreshing = null;
function refresh() {
    if (refreshing) return refreshing;
    clearTimeout(refreshTimer);
    document.documentElement.dataset.refreshing = '';
    refreshing = refreshAll().finally(() => {
        delete document.documentElement.dataset.refreshing;
        refreshing = null;
        const plan = nextRefresh({ now: Date.now(), newest: feedsNewest(), attempt, cfg: REFRESH });
        attempt = plan.attempt;
        refreshAt = plan.at;
        refreshTimer = setTimeout(refresh, Math.max(1000, refreshAt - Date.now()));
    });
    return refreshing;
}
refresh();
// "· 32 min ago" keeps up between refreshes.
setInterval(() => tickUpdated(), 60000);

// ── Starting direction ──────────────────────────────────────────────────────
// On a first visit, or back after AUTO_DIR.idleHours away (the page closed, or in the background), the direction is
// the way out of the country the person is in (autodir.js). Time on the page counts as seen, so a direction picked
// by hand stays while the page is in use.
const SEEN_KEY = 'lp.seen';
const markSeen = () => store.set(SEEN_KEY, Date.now());
async function startingDir() {
    const away = shouldDetect(store.get(SEEN_KEY, 0), Date.now());
    markSeen();
    if (!away) return;
    const dir = await detectDir();
    if (dir && DIRS[dir] && dir !== state.dir) {
        ctx.set({ dir });
        toast(DIRS[dir].label);
    }
}
startingDir();
setInterval(() => { if (document.visibilityState === 'visible') markSeen(); }, 60000);
window.addEventListener('pagehide', markSeen);

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { markSeen(); return; }
    startingDir();
    if (Date.now() >= refreshAt) { attempt = 0; refresh(); }
});
