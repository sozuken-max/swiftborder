// Trips: live tracking (simulated in this preview) and your crossing history.
//
// Design preview only. Tracking moves a dot along today's measured route instead of
// reading GPS, and the history is sample data plus any preview trips saved on this
// device (localStorage). Nothing is sent anywhere.
import { DIRS, CROSSINGS } from './config.js';
import { crossing, recommend, routeGeometry, trafficRuns, updatedAt } from './data.js';
import { esc, fmtDur, clock, dateLabel, sgtHour, level, store, clamp, slice } from './util.js';
import { icon, openSheet, closeSheet, toast, updated } from './ui.js';

const TRIPS_KEY = 'lp.trips';
const TRACK_SECONDS = 40;            // a preview trip plays out in this many seconds
const ZONE_WEIGHT = 5;               // time per share inside a checkpoint vs on the road

let tracker = null;                  // { cKey, dir, start, actual, est, g }
let tick = null;
let rootRef = null, ctxRef = null;

export function render(root, ctx) {
    rootRef = root;
    ctxRef = ctx;
    const trips = allTrips();
    root.innerHTML = `
        <div class="page-head"><div><h2 class="page-title">Your crossings</h2><p class="page-sub page-upd">${updated(updatedAt(Object.keys(CROSSINGS).map((k) => crossing(k, ctx.state.dir))), `crossings-${ctx.state.dir}`) || 'Live tracking and history'}</p></div></div>
        <section class="card track-card" id="track-card">${trackHtml(ctx)}</section>
        ${statsHtml(trips)}
        ${scatterHtml(trips)}
        ${historyHtml(trips)}
        <div class="private">${icon('lock')}<span>Preview: tracking is simulated and trips are kept in this browser only. Nothing is uploaded.</span></div>`;
    bind(root, ctx);
}

function bind(root, ctx) {
    root.querySelector('[data-start]')?.addEventListener('click', () => startSheet(ctx));
    root.querySelector('[data-stop]')?.addEventListener('click', () => finish(false));
    root.querySelector('[data-save]')?.addEventListener('click', () => finish(true));
    root.querySelector('[data-discard]')?.addEventListener('click', () => { tracker = null; ctx.rerender(); });
    root.querySelector('[data-clear]')?.addEventListener('click', () => { store.set(TRIPS_KEY, []); toast('Preview trips cleared'); ctx.rerender(); });
}

export function leave() { /* tracking keeps running in the background */ }

// ── Tracking ────────────────────────────────────────────────────────────────
function startSheet(ctx) {
    const rec = recommend(ctx.state.dir);
    let pick = rec.best?.key || 'woodlands';
    const choice = (c) => `<button type="button" class="choice" role="radio" data-pick="${c.key}" aria-checked="${c.key === pick}">
        <span class="trip-ic ${c.key}">${c.key === 'tuas' ? 'T' : 'W'}</span>
        <span class="trip-main"><b>${esc(c.name)}</b><small>${c.now != null ? `about ${fmtDur(c.now)} now` : 'no live time'}</small></span>
        ${rec.best === c && !rec.same ? '<span class="pill" style="background:#dcfce7;color:#065f46">Best now</span>' : ''}
    </button>`;
    openSheet({
        kicker: `${DIRS[ctx.state.dir].label} · preview`,
        title: 'Start a crossing',
        html: `${choice(rec.w)}${choice(rec.t)}
            <p class="card-note" style="margin:6px 2px 14px">The preview plays your trip along today's route in ${TRACK_SECONDS} seconds. The real app would follow your phone's location.</p>
            <button type="button" class="btn btn-primary btn-block" data-go>${icon('play')}Start tracking</button>`,
        onMount(body) {
            body.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => {
                pick = b.dataset.pick;
                body.querySelectorAll('[data-pick]').forEach((x) => x.setAttribute('aria-checked', x.dataset.pick === pick));
            }));
            body.querySelector('[data-go]').addEventListener('click', () => {
                const g = routeGeometry(pick, ctx.state.dir);
                if (!g) { toast('No route geometry for that crossing yet'); return; }
                const c = crossing(pick, ctx.state.dir);
                const est = c.now ?? g.latest?.min ?? 30;
                tracker = { cKey: pick, dir: ctx.state.dir, start: Date.now(), est, actual: est * (0.88 + Math.random() * 0.3), g };
                closeSheet();
                ctx.go('trips');
                ctx.rerender();
                startTick();
            });
        },
    });
}

function startTick() {
    clearInterval(tick);
    tick = setInterval(() => {
        const card = document.getElementById('track-card');
        if (card && ctxRef.state.tab === 'trips') {
            card.innerHTML = trackHtml(ctxRef);
            bind(card, ctxRef);
        }
        if (!tracker || progress() >= 1) clearInterval(tick);
    }, 250);
}

const progress = () => (tracker ? clamp((Date.now() - tracker.start) / (TRACK_SECONDS * 1000), 0, 1) : 0);

// Time share -> distance share, slower inside the checkpoints.
function shareAt(p, zones) {
    const parts = [];
    let s = 0;
    for (const z of zones) {
        if (z.from > s) parts.push({ a: s, b: z.from, w: 1 });
        parts.push({ a: z.from, b: z.to, w: ZONE_WEIGHT });
        s = z.to;
    }
    if (s < 1) parts.push({ a: s, b: 1, w: 1 });
    const total = parts.reduce((t, x) => t + (x.b - x.a) * x.w, 0);
    let left = p * total;
    for (const x of parts) {
        const cost = (x.b - x.a) * x.w;
        if (left <= cost) return x.a + left / x.w;
        left -= cost;
    }
    return 1;
}

function stagesOf(g, dirKey) {
    const z = g.zones;
    const mid = g.id.startsWith('tuas') ? 'Second Link' : 'Causeway';
    if (z.length < 2) return [{ name: 'On the way', a: 0, b: 1 }];
    return [
        { name: 'Approach', a: 0, b: z[0].from },
        { name: z[0].name.replace(' (BSI)', ''), a: z[0].from, b: z[0].to },
        { name: mid, a: z[0].to, b: z[1].from },
        { name: z[1].name.replace(' (BSI)', ''), a: z[1].from, b: 1 },
    ];
}

function trackHtml(ctx) {
    if (!tracker) {
        const rec = recommend(ctx.state.dir);
        const g = routeGeometry(rec.best?.key || 'woodlands', ctx.state.dir);
        return `<div class="track-map">${routeSvg(g, null)}</div>
            <div class="track-status"><div><span class="sheet-kicker">Live tracking</span>
                <div style="font-family:var(--font-head);font-size:20px;font-weight:700;margin-top:2px">Ready when you are</div>
                <p class="card-note">Follow your crossing stage by stage and compare it with the estimate.</p></div>
                <span class="pill pill-sample">Preview</span></div>
            <button type="button" class="btn btn-primary btn-block" data-start style="margin-top:14px">${icon('play')}Start a crossing</button>`;
    }
    const p = progress();
    const share = shareAt(p, tracker.g.zones);
    const elapsed = p * tracker.actual;
    const done = p >= 1;
    const stages = stagesOf(tracker.g, tracker.dir);
    const cur = stages.findIndex((s) => share >= s.a && share < s.b);
    const c = CROSSINGS[tracker.cKey];
    const diff = Math.round(tracker.actual - tracker.est);
    return `<div class="track-map">${routeSvg(tracker.g, share)}</div>
        <div class="track-head">${done ? '<span class="pill" style="background:#dcfce7;color:#065f46">Arrived</span>' : '<span class="pill pill-live">Tracking</span>'}<span>${esc(c.name)} · ${esc(DIRS[tracker.dir].label)}</span></div>
        <div class="track-status">
            <div class="track-big num">${Math.round(elapsed)}<small>min ${done ? 'total' : `of ~${Math.round(tracker.est)}`}</small></div>
            ${done ? `<span class="pill" style="${diff > 0 ? 'background:#fee2e2;color:#b91c1c' : 'background:#dcfce7;color:#065f46'}">${diff === 0 ? 'On estimate' : `${diff > 0 ? '+' : '−'}${Math.abs(diff)} min vs est.`}</span>` : `<span class="pill">${icon('clock')}${clock(Date.now() + (tracker.actual - elapsed) * 60000)} arrival</span>`}
        </div>
        <div class="stages">${stages.map((s, i) => {
            const f = clamp((share - s.a) / (s.b - s.a || 1), 0, 1);
            return `<div class="stage ${i === cur || (done && i === stages.length - 1) ? 'on' : ''}"><i><b style="width:${f * 100}%"></b></i><span>${esc(s.name)}</span></div>`;
        }).join('')}</div>
        ${done
            ? `<div class="btn-row"><button type="button" class="btn btn-ghost" data-discard>Discard</button><button type="button" class="btn btn-primary" data-save>${icon('check')}Save trip</button></div>`
            : `<div class="btn-row"><button type="button" class="btn btn-dark" data-stop>${icon('stop')}End trip</button></div>`}`;
}

function finish(save) {
    if (!tracker) return;
    const p = progress();
    if (save || p > 0.2) {
        const trips = store.get(TRIPS_KEY, []);
        trips.unshift({ t: Date.now(), cKey: tracker.cKey, dir: tracker.dir, min: Math.round(p * tracker.actual), est: Math.round(tracker.est), device: true });
        store.set(TRIPS_KEY, trips.slice(0, 50));
        toast('Saved on this device');
    }
    tracker = null;
    clearInterval(tick);
    ctxRef.rerender();
}

// The route drawn small, in the latest traffic colours (data.js trafficRuns, as the map), with the traveller's dot.
function routeSvg(g, share) {
    const W = 400, H = 170, pad = 22;
    if (!g) return `<svg viewBox="0 0 ${W} ${H}"></svg>`;
    const lats = g.shape.map((p) => p[0]), lons = g.shape.map((p) => p[1]);
    const k = Math.cos((lats.reduce((a, b) => a + b, 0) / lats.length) * Math.PI / 180);
    const minX = Math.min(...lons) * k, maxX = Math.max(...lons) * k, minY = Math.min(...lats), maxY = Math.max(...lats);
    const s = Math.min((W - 2 * pad) / (maxX - minX || 1e-6), (H - 2 * pad) / (maxY - minY || 1e-6));
    const ox = (W - (maxX - minX) * s) / 2, oy = (H - (maxY - minY) * s) / 2;
    const P = ([a, o]) => [ox + (o * k - minX) * s, H - (oy + (a - minY) * s)];
    const path = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${P(p)[0].toFixed(1)},${P(p)[1].toFixed(1)}`).join('');
    let out = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">`;
    out += `<path d="${path(g.shape)}" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>`;
    for (const [from, to, color] of trafficRuns(g)) {
        if (to - from <= 0) continue;
        out += `<path d="${path(slice(g.pm, from, to))}" fill="none" stroke="${color}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" opacity="${share == null ? 0.9 : 0.55}"/>`;
    }
    if (share != null && share > 0) out += `<path d="${path(slice(g.pm, 0, share))}" fill="none" stroke="#0f172a" stroke-width="3" stroke-linecap="round" stroke-dasharray="1 6"/>`;
    for (const z of g.zones) {
        const [x, y] = P(slice(g.pm, (z.from + z.to) / 2, (z.from + z.to) / 2)[0]);
        out += `<g><rect x="${x - 4}" y="${y - 4}" width="8" height="8" rx="2" fill="#0f172a" opacity=".75"/><text x="${x + 8}" y="${y - 6}" font-size="11" font-weight="700" fill="#334155" font-family="Plus Jakarta Sans, sans-serif">${esc(z.name.replace(' (BSI)', ''))}</text></g>`;
    }
    const [sx, sy] = P(g.shape[0]), [ex, ey] = P(g.shape.at(-1));
    out += `<circle cx="${sx}" cy="${sy}" r="6" fill="#fff" stroke="#0f172a" stroke-width="2.5"/><circle cx="${ex}" cy="${ey}" r="6" fill="#0f172a"/>`;
    if (share != null) {
        const [x, y] = P(slice(g.pm, share, share)[0]);
        out += `<circle cx="${x}" cy="${y}" r="16" fill="#10b981" opacity=".2"><animate attributeName="r" values="10;20;10" dur="1.6s" repeatCount="indefinite"/></circle><circle cx="${x}" cy="${y}" r="8" fill="#10b981" stroke="#fff" stroke-width="3"/>`;
    }
    return out + '</svg>';
}

// ── History ─────────────────────────────────────────────────────────────────
// Sample history: fixed pseudo-random trips over the last eight weeks, so the screen
// has something to show. Marked "Sample" wherever it appears.
function sampleTrips() {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const day = 86400000, now = Date.now();
    const out = [];
    for (let i = 0; i < 14; i++) {
        const back = Math.round(2 + i * 4 + rnd() * 3);
        const peak = rnd() < 0.55;
        const hour = peak ? (rnd() < 0.5 ? 7 + Math.floor(rnd() * 2) : 17 + Math.floor(rnd() * 3)) : 10 + Math.floor(rnd() * 5);
        const base = new Date(now - back * day);
        const t = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour - 8, Math.floor(rnd() * 6) * 10);
        const cKey = rnd() < 0.7 ? 'woodlands' : 'tuas';
        const min = Math.round((peak ? 42 : 22) + rnd() * (peak ? 30 : 14) - (cKey === 'tuas' ? 6 : 0));
        out.push({ t, cKey, dir: i % 2 ? 'MY_TO_SG' : 'SG_TO_MY', min, est: Math.round(min + (rnd() - 0.5) * 14), sample: true });
    }
    return out;
}
const allTrips = () => [...store.get(TRIPS_KEY, []), ...sampleTrips()].sort((a, b) => b.t - a.t);

function statsHtml(trips) {
    if (!trips.length) return '';
    const avg = trips.reduce((a, b) => a + b.min, 0) / trips.length;
    const fastest = trips.reduce((a, b) => (b.min < a.min ? b : a));
    return `<div class="tiles">
        <div class="tile"><div class="k">Crossings</div><div class="v">${trips.length}</div><div class="s">last 8 weeks</div></div>
        <div class="tile"><div class="k">Average</div><div class="v">${Math.round(avg)}<small style="font-size:13px"> min</small></div><div class="s">all trips</div></div>
        <div class="tile"><div class="k">Fastest</div><div class="v">${fastest.min}<small style="font-size:13px"> min</small></div><div class="s">${esc(CROSSINGS[fastest.cKey].short)} · ${clock(fastest.t).replace(':00', '')}</div></div>
    </div>`;
}

// Your trips by time of day: one dot per trip.
function scatterHtml(trips) {
    if (!trips.length) return '';
    const W = 340, H = 140, pl = 28, pr = 8, pt = 10, pb = 22;
    const max = Math.max(60, ...trips.map((t) => t.min)) * 1.1;
    const x = (h) => pl + (h / 24) * (W - pl - pr), y = (m) => pt + (1 - m / max) * (H - pt - pb);
    let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}">`;
    for (const m of [0, 30, 60]) svg += `<line x1="${pl}" x2="${W - pr}" y1="${y(m)}" y2="${y(m)}" stroke="rgba(15,23,42,.08)"/><text x="${pl - 6}" y="${y(m) + 4}" text-anchor="end">${m}</text>`;
    for (const h of [0, 6, 12, 18, 24]) svg += `<text x="${x(h)}" y="${H - 4}" text-anchor="middle">${h === 0 || h === 24 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`}</text>`;
    svg += `<rect x="${x(7)}" y="${pt}" width="${x(9.5) - x(7)}" height="${H - pt - pb}" fill="#f59e0b" opacity=".08" rx="6"/><rect x="${x(17)}" y="${pt}" width="${x(20.5) - x(17)}" height="${H - pt - pb}" fill="#f59e0b" opacity=".08" rx="6"/>`;
    for (const t of trips) {
        const d = new Date(t.t), hr = sgtHour(t.t) + d.getUTCMinutes() / 60;
        svg += `<circle cx="${x(hr)}" cy="${y(t.min)}" r="6" fill="${CROSSINGS[t.cKey].color}" fill-opacity=".85" stroke="#fff" stroke-width="2"/>`;
    }
    svg += '</svg>';
    return `<section class="card">
        <div class="card-head" style="margin-bottom:6px"><div class="card-title">By time of day</div><span class="pill pill-sample">Sample</span></div>
        ${svg}
        <div class="legend"><span class="lvkey"><b style="--c:${CROSSINGS.woodlands.color};border-radius:50%"></b>Woodlands</span><span class="lvkey"><b style="--c:${CROSSINGS.tuas.color};border-radius:50%"></b>Tuas</span><span>Shaded: usual peaks</span></div>
    </section>`;
}

function historyHtml(trips) {
    const hasDevice = trips.some((t) => t.device);
    return `<section class="card">
        <div class="card-head" style="margin-bottom:2px"><div class="card-title">History</div>
            <span style="display:flex;gap:10px;align-items:center">${hasDevice ? '<button type="button" class="link-btn" data-clear>Clear mine</button>' : ''}<span class="pill pill-sample">Sample</span></span></div>
        <div class="trip-list">${trips.slice(0, 12).map((t) => {
            const d = t.min - t.est;
            return `<div class="trip">
                <span class="trip-ic ${t.cKey}">${t.cKey === 'tuas' ? 'T' : 'W'}</span>
                <span class="trip-main"><b>${esc(CROSSINGS[t.cKey].short)} · ${esc(DIRS[t.dir].label)}</b>
                    <small>${dateLabel(t.t)} · ${clock(t.t)} · ${t.device ? 'This device' : 'Sample'}</small></span>
                <span class="trip-dur"><b class="lv-${level(t.min).key} lv-text">${fmtDur(t.min)}</b>
                    <small class="${d > 0 ? 'bad' : 'good'}">${d === 0 ? 'on estimate' : `${d > 0 ? '+' : '−'}${Math.abs(d)} vs est.`}</small></span>
            </div>`;
        }).join('')}</div>
    </section>`;
}

export const isTracking = () => !!tracker;
