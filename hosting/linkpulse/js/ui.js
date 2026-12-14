// Bottom sheets and toasts.
import { $, $$, esc, clock, ago } from './util.js';
import { DIRS, REFRESH } from './config.js';

let toastTimer = null;
export function toast(msg, ms = 2600) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

let onClose = null;
// html: body markup; the sheet adds the grip. `title`/`kicker` build the head.
export function openSheet({ kicker = '', title = '', html = '', onMount, close }) {
    const body = $('#sheet-body');
    body.innerHTML = `
        <div class="sheet-head">
            <div>${kicker ? `<div class="sheet-kicker">${esc(kicker)}</div>` : ''}<h2 id="sheet-title">${esc(title)}</h2></div>
            <button type="button" class="sheet-close" data-close aria-label="Close"><svg class="ic"><use href="#i-x"/></svg></button>
        </div>${html}`;
    $('#sheet').hidden = false;
    $('#sheet-backdrop').hidden = false;
    $('#sheet').scrollTop = 0;
    onClose = close || null;
    onMount?.(body);
    body.querySelector('[data-close]').focus({ preventScroll: true });
}
export function closeSheet() {
    if ($('#sheet').hidden) return;
    $('#sheet').hidden = true;
    $('#sheet-backdrop').hidden = true;
    const fn = onClose;
    onClose = null;
    fn?.();
}
export function initSheets() {
    $('#sheet-backdrop').addEventListener('click', closeSheet);
    $('#sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
}

export const icon = (name, cls = 'ic') => `<svg class="${cls}"><use href="#i-${name}"/></svg>`;

// The small Woodlands | Tuas switch beside a page title. `attr` names the data attribute its buttons carry.
export const crossingSwitch = (cKey, attr) => `<div class="seg seg-mini" role="group" aria-label="Crossing">
    <button type="button" data-${attr}="woodlands" aria-pressed="${cKey === 'woodlands'}">Woodlands</button>
    <button type="button" data-${attr}="tuas" aria-pressed="${cKey === 'tuas'}">Tuas</button></div>`;

// A direction at a glance: the destination's flag, then "To Johor" (or `text`), in the direction's colour.
export const flag = (dirKey) => `<svg class="flag flag-${DIRS[dirKey].flag}" aria-hidden="true"><use href="#f-${DIRS[dirKey].flag}"/></svg>`;
export const dirTag = (dirKey, text = DIRS[dirKey].label) => `<span class="dir-tag" data-dir-tag="${dirKey}">${flag(dirKey)}${esc(text)}</span>`;

// The direction switch: the destination's flag and "To Johor", with a swap icon, filled in the direction's colour.
// A tap switches to the other direction (main.js listens for [data-dir-switch] anywhere on the page). It sits where the
// direction matters: the overview's hero, the Forecast and Live map heads, the full-screen map.
export const dirSwitch = (dirKey) => {
    const other = DIRS[dirKey === 'SG_TO_MY' ? 'MY_TO_SG' : 'SG_TO_MY'];
    return `<button type="button" class="dir-switch" data-dir-switch aria-label="Direction: ${esc(DIRS[dirKey].label)}. Switch to ${esc(other.label)}" title="Switch to ${esc(other.label)}">${flag(dirKey)}<span>${esc(DIRS[dirKey].label)}</span><svg class="ic dir-swap" aria-hidden="true"><use href="#i-swap"/></svg></button>`;
};

// "Updated 10:40 PM" under a page's title (and in the overview's hero), the same on every page. `key` names what the
// time is of ('crossings', 'map', 'cameras'): when a refresh brings a newer time for it, the line flashes once
// (markFresh). While the page reads the feeds, a small spinner sits beside it (css html[data-refreshing]).
export const updText = (at, now = Date.now()) =>
    `Updated ${clock(at)}${now - at > REFRESH.ageAfterMin * 60000 ? ` · ${ago(at, now)}` : ''}`;
export const updated = (at, key) => (at
    ? `<span class="upd" data-upd="${esc(key)}" data-at="${at}"><span class="upd-t">${esc(updText(at))}</span><span class="upd-spin" aria-hidden="true"></span></span>`
    : '');

// The last time each line showed, so a newer one flashes once, on whatever page it is.
const shown = new Map();
export function markFresh(root = document) {
    for (const el of $$('.upd[data-upd]', root)) {
        const key = el.dataset.upd, at = Number(el.dataset.at);
        const before = shown.get(key);
        if (before && at > before) {
            el.classList.remove('upd-new');
            void el.offsetWidth;
            el.classList.add('upd-new');
        }
        if (!before || at > before) shown.set(key, at);
    }
}
// The "· 32 min ago" part moves on between refreshes.
export function tickUpdated(root = document) {
    for (const el of $$('.upd[data-at]', root)) el.querySelector('.upd-t').textContent = updText(Number(el.dataset.at));
}
