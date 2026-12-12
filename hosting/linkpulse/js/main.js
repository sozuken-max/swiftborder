// LinkPulse mobile preview: state, routing between sections, the header (direction and menu) and the about sheet.
//
// Sections are #/overview, #/forecast, #/map, #/cameras and #/trips, picked from the menu. #/map/woodlands and
// #/map/tuas open the map zoomed to that crossing.
import { DIRS, CROSSINGS, TUNING, PHOTO } from './config.js';
import { refreshAll, onData, dataStatus, feedTime, crossing } from './data.js';
import { $, $$, esc, store, clock, ago } from './util.js';
import { initSheets, openSheet, icon, toast } from './ui.js';
import * as overview from './overview.js';
import * as forecast from './forecast.js';
import * as mapView from './map.js';
import * as camerasView from './cameras.js';
import * as trips from './trips.js';

const VIEWS = { overview, forecast, map: mapView, cameras: camerasView, trips };
const PREFS_KEY = 'lp.prefs';
// The direction changes no numbers on these sections, so the header hides its switch there; they still wear its
// photo and colour. (On the map it only picks which direction is highlighted when a crossing is opened.)
const NO_SWITCH = new Set(['cameras']);

const saved = store.get(PREFS_KEY, {});
const state = {
    tab: 'overview',
    dir: DIRS[saved.dir] ? saved.dir : 'SG_TO_MY',
    // The crossing the person uses: the overview's headline, and Forecast and Cameras open on it. Most drivers keep
    // to one, so it is saved.
    crossing: CROSSINGS[saved.crossing] ? saved.crossing : 'woodlands',
    mapFocus: null,           // crossing the map zooms to when it next draws (#/map/<crossing>)
};

const ctx = {
    state,
    set(patch, rerender = true) {
        Object.assign(state, patch);
        store.set(PREFS_KEY, { dir: state.dir, crossing: state.crossing });
        if (rerender) renderCurrent();
    },
    go(tab) { location.hash = `#/${tab}`; },
    // Out of a full-screen section (the map's close button, Escape): to the section the person came from, or the
    // overview when they landed here from a link. It replaces the entry, so it never leaves LinkPulse.
    back() { location.replace(`#/${prevTab && prevTab !== state.tab ? prevTab : 'overview'}`); },
    rerender: () => renderCurrent(),
    viewCamera: (id) => camerasView.viewCamera(id),
};

function renderCurrent() {
    syncHeader();
    VIEWS[state.tab].render($(`#view-${state.tab}`), ctx);
}

// The section open before this one, for back().
let prevTab = null;

function route() {
    const [, tab, sub] = location.hash.match(/^#\/(\w+)(?:\/(\w+))?/) || [];
    const next = VIEWS[tab] ? tab : 'overview';
    if (next === 'map' && CROSSINGS[sub]) state.mapFocus = sub;
    const prev = state.tab;
    if (prev !== next) { VIEWS[prev].leave?.(); prevTab = prev; }
    state.tab = next;
    $('#app').dataset.tab = next;
    $$('.view').forEach((v) => { v.hidden = v.dataset.view !== next; });
    $$('#menu [data-tab]').forEach((a) => (a.dataset.tab === next ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    if (prev !== next) window.scrollTo(0, 0);
    const view = VIEWS[next];
    if (view.enter) { syncHeader(); view.enter($(`#view-${next}`), ctx); }
    else renderCurrent();
}

// ── Header: direction and menu ─────────────────────────────────────────────
// Every section takes the direction's look (css html[data-dir]: photo, colour, the browser bar's tint), so the app
// reads the same way throughout.
function syncHeader() {
    document.documentElement.dataset.dir = state.dir;
    $('#theme-color').content = DIRS[state.dir].theme;
    framePhoto(PHOTO[DIRS[state.dir].photo]);
    const btn = $('#dir-btn'), other = DIRS[otherDir()];
    btn.hidden = NO_SWITCH.has(state.tab);
    btn.setAttribute('aria-label', `Direction: ${DIRS[state.dir].label}. Switch to ${other.label}`);
    btn.title = `Switch to ${other.label}`;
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
    $('#dir-btn').addEventListener('click', () => {
        ctx.set({ dir: otherDir() });
        toast(DIRS[state.dir].label);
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
            ${row('Forecast and typical day', 'baseline', 'Exploratory model for Woodlands and the typical-day profile.')}
            ${row('LTA traffic cameras', 'cameras', 'data.gov.sg, refreshed every minute on Cameras.')}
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
// Escape closes the map's crossing panel, then leaves the map, unless a sheet or the menu is what it closes.
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.tab === 'map' && $('#sheet').hidden && $('#menu').hidden && !mapView.escape()) ctx.back();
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
refreshAll();
setInterval(refreshAll, TUNING.refreshMs);
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - dataStatus().fetchedAt > 120000) refreshAll();
});
