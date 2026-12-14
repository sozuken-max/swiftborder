// Cameras: LTA traffic cameras at each crossing, refreshed every minute while open.
import { CROSSINGS, TUNING } from './config.js';
import { cameras, refreshCameras, cameraFrames, loadCameraHistory, frameIncomplete } from './data.js';
import { esc, ago, clock, compass, pool } from './util.js';
import { icon, openSheet, crossingSwitch, updated } from './ui.js';

let timer = null;

export function render(root, ctx) {
    const cKey = ctx.state.crossing;
    const cams = cameras(cKey);
    root.innerHTML = `
        <div class="page-head">
            <div><h2 class="page-title">Cameras</h2><p class="page-sub page-upd">LTA${cams.length ? ` · ${updated(Math.max(...cams.map((c) => c.at || 0)) || null, `cameras-${cKey}`)}` : ''}</p></div>
            ${crossingSwitch(cKey, 'cc')}
        </div>
        ${cams.length ? `<div class="cam-grid">${cams.map((c, i) => `
            <button type="button" class="cam-card ${i === 0 ? 'wide' : ''}" data-cam="${c.id}">
                <div class="cam-img"><img src="${esc(c.image)}" alt="LTA camera ${c.id}, ${esc(c.label)}" loading="lazy"><span class="badge">LIVE</span>${frameIncomplete(c.id, c.at) ? ltaNote() : ''}</div>
                <div class="cam-body"><b>${esc(c.label)}</b><small>CAM ${c.id} · ${ago(c.at)}</small></div>
            </button>`).join('')}</div>`
        : `<section class="card empty"><div class="art">${icon('camera')}</div><h3>No camera images</h3><p>data.gov.sg did not return these cameras just now.</p></section>`}
        <p class="card-note" style="text-align:center">Tap a camera to play back its last hour. Images from LTA via data.gov.sg; some cameras go offline from time to time.</p>`;
    root.querySelectorAll('[data-cc]').forEach((b) => b.addEventListener('click', () => ctx.set({ crossing: b.dataset.cc })));
    root.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => ctx.viewCamera(b.dataset.cam)));
}

// LTA sometimes publishes a frame cut off part way (gmapfetcher cameras.js jpegComplete): the browser shows its top
// strip and nothing below. Where the fetcher has marked one, the picture says plainly that the image came from LTA
// that way, so a half-drawn frame is not taken for a fault in the app.
const ltaNote = (hidden = false) => `<div class="lta-note" data-lta${hidden ? ' hidden' : ''}>${icon('info')}<span><b>Incomplete image from LTA</b><small>data.gov.sg published this frame cut off</small></span></div>`;

export function enter(root, ctx) {
    render(root, ctx);
    // The manifest says which current frames LTA cut off; the viewer reuses the load.
    loadCameraHistory().then(() => { if (ctx.state.tab === 'cameras') render(root, ctx); });
    clearInterval(timer);
    timer = setInterval(refreshCameras, TUNING.cameraRefreshMs);
}
export function leave() {
    clearInterval(timer);
    timer = null;
}

// The viewer: the camera's current frame at once, then its last hour (data.js cameraFrames) to scrub through or play.
// The slider starts on the newest frame. Play runs from the oldest (or from where the slider is, if not at the end)
// and stops on the newest; a frame is shown only once its image has loaded, so playback waits for a slow network
// rather than skipping. Images load newest first, two at a time: the ones nearest now matter most. A frame whose LTA
// link fails is shown from the fetcher's copy when there is one; if that fails too, the last good image stays. A frame
// LTA published cut off loads like any other, so the fetcher's mark decides: one or two in the hour are skipped,
// otherwise each is shown with the LTA note over it (playable, ltaNote).
let viewer = null;
// LTA means its frames for the 5-minute marks (7:00, 7:05 PM) and posts them 15-100 s after; a frame is labelled with
// the mark before it. Only the label: "ago" and the order use the real time.
const MARK_MS = 5 * 60000;
const markClock = (t) => clock(Math.floor(t / MARK_MS) * MARK_MS);

export function viewCamera(id) {
    const cam = [...cameras('woodlands'), ...cameras('tuas')].find((c) => c.id === id);
    if (!cam) return;
    const looking = cam.heading == null ? '' : `Looking ${compass(cam.heading)}. `;
    openSheet({
        kicker: `${CROSSINGS[cam.cKey].name} · CAM ${cam.id}`,
        title: cam.label,
        html: `<div class="viewer">
                <div class="viewer-frame"><img data-frame src="${esc(cam.image)}" alt="LTA camera ${cam.id}, ${esc(cam.label)}"><span class="viewer-stamp" data-stamp>${markClock(cam.at)}</span>${ltaNote(!frameIncomplete(cam.id, cam.at))}</div>
                <div class="scrub" data-scrub>
                    <button type="button" class="scrub-play" data-play aria-label="Play the last hour" disabled>${icon('play')}</button>
                    <div class="scrub-track">
                        <input type="range" class="scrub-range" data-range min="0" max="0" value="0" step="1" aria-label="Frame" disabled>
                        <div class="scrub-ends"><span data-first>Loading the last hour…</span><span data-last></span></div>
                    </div>
                </div>
            </div>
            <p class="card-note" style="margin-top:10px" data-note>${looking}Captured ${markClock(cam.at)} (${ago(cam.at)}). LTA traffic camera via data.gov.sg.</p>`,
        onMount: (body) => mountViewer(body, cam, looking),
        close: stopViewer,
    });
}

// Which frames to play. One or two cut-off frames in the hour are left out, as a gap of a frame or two goes
// unnoticed; three or more stay in, each with the LTA note, as leaving them out would show a gappy hour. The newest
// frame always stays, with the note if LTA cut it off: it is what the camera shows now.
const SKIP_UP_TO = 2;
function playable(frames) {
    const bad = frames.filter((f) => f.incomplete).length;
    if (!bad || bad > SKIP_UP_TO) return frames;
    return frames.filter((f, i) => !f.incomplete || i === frames.length - 1);
}

function stopViewer() {
    if (!viewer) return;
    clearTimeout(viewer.timer);
    viewer.closed = true;
    viewer = null;
}

function mountViewer(body, cam, looking) {
    stopViewer();
    const v = viewer = { frames: [], i: 0, playing: false, timer: 0, closed: false, loaded: new Map() };
    const $ = (sel) => body.querySelector(sel);
    const img = $('[data-frame]'), stamp = $('[data-stamp]'), range = $('[data-range]'), play = $('[data-play]');
    const note = $('[data-note]'), first = $('[data-first]'), last = $('[data-last]'), scrub = $('[data-scrub]'), lta = $('[data-lta]');

    // The address that works for a frame (its LTA link, else the copy), once loaded; null while loading or if both fail.
    const load = (f) => {
        if (v.loaded.has(f.t)) return v.loaded.get(f.t);
        const p = new Promise((resolve) => {
            const tryUrl = (url, next) => { const im = new Image(); im.onload = () => resolve(url); im.onerror = () => (next ? tryUrl(next, null) : resolve(null)); im.src = url; };
            tryUrl(f.url, f.fallback);
        });
        v.loaded.set(f.t, p);
        return p;
    };
    const show = async (i) => {
        const f = v.frames[i];
        if (!f) return;
        v.i = i;
        range.value = String(i);
        stamp.textContent = markClock(f.t);
        const isLast = i === v.frames.length - 1;
        stamp.classList.toggle('now', isLast);
        range.setAttribute('aria-valuetext', `${markClock(f.t)}, ${ago(f.t)}`);
        note.textContent = `${looking}Captured ${markClock(f.t)} (${ago(f.t)}). ${f.incomplete ? 'LTA published this frame incomplete, so only its top part shows. ' : ''}LTA traffic camera via data.gov.sg.`;
        const url = await load(f);
        if (v.closed || v.i !== i) return;
        if (url) { img.src = url; lta.hidden = !f.incomplete; } // both addresses failed: the last good image stays
    };
    const setPlaying = (on) => {
        v.playing = on;
        clearTimeout(v.timer);
        play.innerHTML = icon(on ? 'pause' : 'play');
        play.setAttribute('aria-label', on ? 'Pause' : 'Play the last hour');
        if (on) step();
    };
    // Waits for the next frame's image, then holds each frame TUNING.cameraFrameMs; stops on the newest.
    const step = async () => {
        if (!v.playing || v.closed) return;
        if (v.i >= v.frames.length - 1) { setPlaying(false); return; }
        const next = v.i + 1;
        await load(v.frames[next]);
        if (!v.playing || v.closed) return;
        show(next);
        v.timer = setTimeout(step, TUNING.cameraFrameMs);
    };

    play.addEventListener('click', () => {
        if (v.playing) { setPlaying(false); return; }
        if (v.i >= v.frames.length - 1) show(0);
        setPlaying(true);
    });
    range.addEventListener('input', () => { setPlaying(false); show(Number(range.value)); });

    loadCameraHistory().then(() => {
        if (v.closed) return;
        v.frames = playable(cameraFrames(cam.id));
        const n = v.frames.length;
        if (n < 2) { scrub.hidden = true; return; }
        range.max = String(n - 1);
        range.disabled = false;
        play.disabled = false;
        first.textContent = markClock(v.frames[0].t);
        last.textContent = 'Now';
        show(n - 1);
        // Newest first, two at a time, while the viewer is open.
        const order = v.frames.map((_, k) => n - 1 - k);
        pool(order, 2, (k) => (v.closed ? null : load(v.frames[k])));
    });
}
