// Cameras: LTA traffic cameras at each crossing, refreshed every minute while open.
import { CROSSINGS, TUNING } from './config.js';
import { cameras, refreshCameras } from './data.js';
import { esc, ago, clock } from './util.js';
import { icon, openSheet } from './ui.js';

let timer = null;

export function render(root, ctx) {
    const cKey = ctx.state.camCrossing || ctx.state.focus || 'woodlands';
    const cams = cameras(cKey);
    root.innerHTML = `
        <h2 class="page-title">Cameras</h2>
        <p class="page-sub">LTA traffic cameras · updated every minute</p>
        <div class="seg seg-sm" role="tablist" aria-label="Crossing">
            ${Object.values(CROSSINGS).map((c) => `<button type="button" role="tab" data-cc="${c.key}" aria-selected="${c.key === cKey}">${esc(c.short)}</button>`).join('')}
        </div>
        ${cams.length ? `<div class="cam-grid">${cams.map((c, i) => `
            <button type="button" class="cam-card ${i === 0 ? 'wide' : ''}" data-cam="${c.id}">
                <div class="cam-img"><img src="${esc(c.image)}" alt="LTA camera ${c.id}, ${esc(c.label)}" loading="lazy"><span class="badge">LIVE</span></div>
                <div class="cam-body"><b>${esc(c.label)}</b><small>CAM ${c.id} · ${ago(c.at)}</small></div>
            </button>`).join('')}</div>`
        : `<section class="card empty"><div class="art">${icon('camera')}</div><h3>No camera images</h3><p>data.gov.sg did not return these cameras just now.</p></section>`}
        <p class="card-note" style="text-align:center">Images from LTA via data.gov.sg. Some cameras go offline from time to time.</p>`;
    root.querySelectorAll('[data-cc]').forEach((b) => b.addEventListener('click', () => ctx.set({ camCrossing: b.dataset.cc })));
    root.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => ctx.viewCamera(b.dataset.cam)));
}

export function enter(root, ctx) {
    render(root, ctx);
    clearInterval(timer);
    timer = setInterval(refreshCameras, TUNING.cameraRefreshMs);
}
export function leave() {
    clearInterval(timer);
    timer = null;
}

export function viewCamera(id) {
    const cam = [...cameras('woodlands'), ...cameras('tuas')].find((c) => c.id === id);
    if (!cam) return;
    openSheet({
        kicker: `${CROSSINGS[cam.cKey].name} · CAM ${cam.id}`,
        title: cam.label,
        html: `<div class="viewer"><img src="${esc(cam.image)}" alt="LTA camera ${cam.id}"></div>
            <p class="card-note" style="margin-top:10px">Captured ${clock(cam.at)} (${ago(cam.at)}). LTA traffic camera via data.gov.sg.</p>`,
    });
}
