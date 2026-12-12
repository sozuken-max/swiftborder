// Bottom sheets and toasts.
import { $, esc } from './util.js';
import { DIRS } from './config.js';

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
