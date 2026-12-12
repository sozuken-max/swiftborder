// SVG charts, drawn as strings. Every chart has a minutes axis from 0 and the two level thresholds as labelled
// reference lines (30 busy, 50 heavy) on a neutral grid; no tinted background bands, which read as the chart's
// own colour. A crossing's live and forecast line takes the colour of its level as it crosses each threshold
// (levelColor), so a heavy hour looks heavy at a glance.
import { monotonePath, hourLabel, fmtDur, clamp, clock } from './util.js';
import { LEVEL } from './config.js';

// Chart width in CSS pixels for a card inside `root` (view padding 16 + card padding 16 each side),
// so text in the SVG stays its set size at every screen width.
export const chartWidth = (root) => Math.max(300, Math.round((root?.clientWidth || 372) - 64));

const HOUR = 3600000;
// Level colours for lines and their keys (as the app's --lv tokens).
export const LV = { ok: '#16a34a', warn: '#d97706', danger: '#dc2626' };
export const lvColor = (m) => (Math.round(m) > LEVEL.danger ? LV.danger : Math.round(m) >= LEVEL.warn ? LV.warn : LV.ok);

// 0..hi in "nice" steps, at most 5 gridlines; always reaches past the heavy line.
function yScale(maxVal) {
    const target = Math.max(maxVal * 1.12, LEVEL.danger + 5);
    const step = [10, 15, 20, 30, 60].find((st) => target / st <= 5) || 60;
    const hi = Math.ceil(target / step) * step;
    const ticks = [];
    for (let v = 0; v <= hi; v += step) ticks.push(v);
    return { lo: 0, hi, ticks };
}

// Gridlines, labelled ticks and the two threshold lines for a plot area.
function yAxis({ x0, x1, y, ticks, top, bottom }) {
    let out = '';
    for (const v of ticks) {
        const ty = y(v);
        out += `<line x1="${x0}" x2="${x1}" y1="${ty}" y2="${ty}" stroke="rgba(15,23,42,${v === 0 ? 0.2 : 0.06})"/>`;
        out += `<text class="ytick" x="${x0 - 6}" y="${ty + 3.5}" text-anchor="end">${v}</text>`;
    }
    for (const [v, name] of [[LEVEL.warn, 'busy'], [LEVEL.danger, 'heavy']]) {
        const ty = y(v);
        if (ty < top || ty > bottom) continue;
        out += `<line x1="${x0}" x2="${x1}" y1="${ty}" y2="${ty}" stroke="#64748b" stroke-opacity=".55" stroke-width="1" stroke-dasharray="4 3"/>`;
        out += `<text class="thr" x="${x1 + 4}" y="${ty + 3.5}">${name}</text>`;
    }
    out += `<text class="yunit" x="${x0 - 6}" y="${top - 8}" text-anchor="end">min</text>`;
    return out;
}

// A vertical gradient in plot space with hard stops at the thresholds: a line stroked with it is green below 30,
// amber to 50 and red above.
function levelGradient(id, y, top, base) {
    const f = (v) => clamp((base - y(v)) / (base - top), 0, 1).toFixed(4);
    const w = f(LEVEL.warn), d = f(LEVEL.danger);
    return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${base}" x2="0" y2="${top}">
        <stop offset="0" stop-color="${LV.ok}"/><stop offset="${w}" stop-color="${LV.ok}"/>
        <stop offset="${w}" stop-color="${LV.warn}"/><stop offset="${d}" stop-color="${LV.warn}"/>
        <stop offset="${d}" stop-color="${LV.danger}"/><stop offset="1" stop-color="${LV.danger}"/></linearGradient>`;
}

// Lines go through the readings as they are: no averaging and no in-between points. A gap of more than
// 2.5 times the series' usual spacing (a missed fetch) breaks the line, so the curve never draws a stretch
// nobody read. The spacing comes from the series itself, so a 10- or 20-minute feed both work.
function segments(points) {
    if (points.length < 3) return [points];
    const gaps = points.slice(1).map((p, i) => p.t - points[i].t).sort((a, b) => a - b);
    const limit = Math.max(2.5 * gaps[gaps.length >> 1], 30 * 60000);
    const out = [[points[0]]];
    for (let i = 1; i < points.length; i++) {
        if (points[i].t - points[i - 1].t > limit) out.push([]);
        out.at(-1).push(points[i]);
    }
    return out;
}

// Legend keys for the levels. 'line': short strokes, for charts whose line takes the level colour; 'cell': swatches
// in the grid's own colours (history).
export const levelLegend = (style = 'line') => style === 'cell'
    ? `<span class="lvkey"><b style="--c:#22c55e"></b>&lt;${LEVEL.warn} smooth</span><span class="lvkey"><b style="--c:#f59e0b"></b>${LEVEL.warn}–${LEVEL.danger} busy</span><span class="lvkey"><b style="--c:#ef4444"></b>&gt;${LEVEL.danger} heavy</span>`
    : `<span><i style="--c:${LV.ok}"></i>smooth &lt;${LEVEL.warn}</span><span><i style="--c:${LV.warn}"></i>busy ${LEVEL.warn}–${LEVEL.danger}</span><span><i style="--c:${LV.danger}"></i>heavy &gt;${LEVEL.danger}</span>`;

// Time-series chart with a "now" line. now: { t, min? }; with a minute value it also gets a dot and (bubble) a
// "Now 32 min" bubble. marks: [{ t, min, color, label }] are dots with a direct label to their right, for
// charts that carry more than one crossing.
// series: [{ points: [{ t, min }], color, kind: 'solid'|'dash'|'dot', area, width, name }]; a named series shows
// in the crosshair readout (bindCharts).
// windows: [{ from, to, title, sub }] shade a stretch of time (the quiet window) with a one-line label on top
// (title, then sub in ink).
export function trendChart({ t0, t1, series, now, marks = [], windows = [], width = 340, height = 170, futureNote = '', bubble = true, tickEvery }) {
    const hasBubble = bubble && now?.min != null;
    // padR leaves room for the threshold names ("busy", "heavy") right of the plot, clear of every line.
    const padL = 30, padR = 38, padB = 22;
    const W = width - padL - padR;
    const x = (t) => padL + ((t - t0) / (t1 - t0)) * W;
    // The "Now" bubble and each window label sit above the plot; a label that would touch the bubble takes a
    // second row.
    const bub = hasBubble ? (() => { const bw = 22 + (4 + fmtDur(now.min).length) * 6.6; const bx = clamp(x(now.t) - bw / 2, padL, width - bw - 2); return { bx, bw }; })() : null;
    const winBoxes = windows.map((wdw) => {
        const wx0 = clamp(x(wdw.from), padL, width - padR), wx1 = clamp(x(wdw.to), padL, width - padR);
        const lw = 18 + wdw.title.length * 6.1 + (wdw.sub ? 4 + wdw.sub.length * 6.6 : 0);
        const lx = clamp((wx0 + wx1) / 2 - lw / 2, padL, width - lw - 2);
        const row = bub && lx < bub.bx + bub.bw + 6 && lx + lw > bub.bx - 6 ? 1 : 0;
        return { ...wdw, wx0, wx1, lw, lx, row };
    }).filter((b) => b.wx1 - b.wx0 >= 2);
    const rows = winBoxes.some((b) => b.row) ? 2 : hasBubble || winBoxes.length ? 1 : 0;
    const padT = rows === 2 ? 66 : rows ? 40 : 22;
    const H = height - padT - padB;
    const all = series.flatMap((s) => s.points.filter((p) => p.t >= t0 && p.t <= t1).map((p) => p.min));
    if (now?.min != null) all.push(now.min);
    marks.forEach((m) => all.push(m.min));
    if (!all.length) return `<svg class="chart" viewBox="0 0 ${width} ${height}"><text x="${width / 2}" y="${height / 2}" text-anchor="middle">No readings in this window</text></svg>`;
    const { lo, hi, ticks } = yScale(Math.max(...all));
    const y = (m) => padT + H - ((m - lo) / (hi - lo)) * H;
    const base = padT + H;
    const id = register({ t0, t1, width, padL, padR, padT, base, x, y, series: series.filter((s) => s.name) });
    let out = `<div class="chart-wrap" data-cid="${id}"><svg class="chart" viewBox="0 0 ${width} ${height}" role="img">`;
    out += `<defs><linearGradient id="${id}-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#64748b" stop-opacity=".14"/><stop offset="1" stop-color="#64748b" stop-opacity="0"/></linearGradient>${levelGradient(`${id}-lv`, y, padT, base)}</defs>`;
    out += yAxis({ x0: padL, x1: width - padR, y, ticks, top: padT, bottom: base });

    // Quiet window: a soft column under the lines; its label is drawn with the bubble below.
    for (const wb of winBoxes) {
        out += `<rect x="${wb.wx0}" y="${padT}" width="${wb.wx1 - wb.wx0}" height="${base - padT}" fill="${LV.ok}" opacity=".1"/>`;
        out += `<line x1="${wb.wx0}" x2="${wb.wx0}" y1="${padT}" y2="${base}" stroke="${LV.ok}" stroke-opacity=".35"/><line x1="${wb.wx1}" x2="${wb.wx1}" y1="${padT}" y2="${base}" stroke="${LV.ok}" stroke-opacity=".35"/>`;
    }
    if (now && futureNote) {
        const nx = x(now.t);
        out += `<text class="soft" x="${(nx + width - padR) / 2}" y="${padT + 14}" text-anchor="middle">${futureNote}</text>`;
    }
    for (const s of series) {
        const dash = s.kind === 'dash' ? ' stroke-dasharray="5 5"' : s.kind === 'dot' ? ' stroke-dasharray="1.5 4.5"' : '';
        const w = s.width || (s.kind === 'solid' ? 3 : 2.4);
        for (const seg of segments(s.points.filter((p) => p.t >= t0 - 15 * 60000 && p.t <= t1 + 15 * 60000))) {
            const pts = seg.map((p) => [clamp(x(p.t), padL, width - padR), y(p.min)]);
            if (pts.length < 2) continue;
            const d = monotonePath(pts);
            if (s.area) out += `<path d="${d} L${pts.at(-1)[0].toFixed(1)},${base} L${pts[0][0].toFixed(1)},${base}Z" fill="url(#${id}-area)"/>`;
            out += `<path d="${d}" fill="none" stroke="${s.levelColor ? `url(#${id}-lv)` : s.color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
        }
    }

    // Time axis: a label and a tick every `tickEvery` hours (2 by default) on the clock's even hours, a short tick
    // every hour between, so the spacing is the same on every chart and nothing gives way to "now". "Now" is said
    // above the plot, by the bubble or a label at the top of its line.
    const every = (tickEvery || 2) * HOUR;
    const sgOffset = 8 * HOUR;
    for (let t = Math.ceil((t0 + sgOffset) / HOUR) * HOUR - sgOffset; t <= t1; t += HOUR) {
        const tx = x(t);
        if (tx < padL - 0.5 || tx > width - padR + 0.5) continue;
        const major = (t + sgOffset) % every === 0;
        out += `<line class="xtick" x1="${tx}" x2="${tx}" y1="${base}" y2="${base + (major ? 5 : 3)}"${major ? '' : ' stroke-opacity=".55"'}/>`;
        if (major) out += `<text x="${tx}" y="${height - 4}" text-anchor="middle">${hourLabel(t, true)}</text>`;
    }

    if (now) {
        const nx = x(now.t);
        out += `<line x1="${nx}" x2="${nx}" y1="${hasBubble ? 32 : padT - 4}" y2="${base}" stroke="#334155" stroke-opacity=".45" stroke-width="1.25" stroke-dasharray="3 3"/>`;
        if (!hasBubble) out += `<text class="now-lbl" x="${clamp(nx, padL + 12, width - padR - 12)}" y="${padT - 8}" text-anchor="middle">Now</text>`;
    }
    if (now?.min != null) {
        const nx = x(now.t), ny = y(now.min);
        const nc = lvColor(now.min);
        out += `<circle cx="${nx}" cy="${ny}" r="9" fill="${nc}" opacity=".18"/><circle cx="${nx}" cy="${ny}" r="5" fill="#fff" stroke="${nc}" stroke-width="3"/>`;
        if (hasBubble) {
            const label = 'Now ', val = fmtDur(now.min);
            const { bw, bx } = bub;
            out += `<g filter="drop-shadow(0 4px 8px rgba(15,23,42,.15))"><rect x="${bx}" y="2" width="${bw}" height="26" rx="13" fill="#fff"/></g>`;
            out += `<text class="bubble-t" x="${bx + bw / 2}" y="19.5" text-anchor="middle">${label}<tspan class="v" style="fill:${nc}">${val}</tspan></text>`;
        }
    }
    // Window labels: a one-line pill over the window, joined to it by a short stem.
    for (const wb of winBoxes) {
        const ly = 3 + wb.row * 30;
        const cx = clamp((wb.wx0 + wb.wx1) / 2, wb.lx + 10, wb.lx + wb.lw - 10);
        out += `<line x1="${cx}" x2="${cx}" y1="${ly + 24}" y2="${padT}" stroke="${LV.ok}" stroke-opacity=".45"/>`;
        out += `<rect x="${wb.lx}" y="${ly}" width="${wb.lw}" height="24" rx="12" fill="#ecfdf3" stroke="${LV.ok}" stroke-opacity=".45"/>`;
        out += `<text class="win-t" x="${wb.lx + wb.lw / 2}" y="${ly + 16}" text-anchor="middle">${wb.title}${wb.sub ? ` <tspan class="win-s">${wb.sub}</tspan>` : ''}</text>`;
    }
    // Dots with their labels to the right, nudged apart so two close values never overlap.
    const placed = marks.filter((m) => m.min != null && m.t >= t0 && m.t <= t1)
        .map((m) => ({ ...m, cx: x(m.t), cy: y(m.min), ly: y(m.min) }))
        .sort((p, q) => p.cy - q.cy);
    for (let i = 1; i < placed.length; i++) placed[i].ly = Math.max(placed[i].ly, placed[i - 1].ly + 15);
    const over = placed.length ? placed.at(-1).ly - (base - 4) : 0;
    if (over > 0) placed.forEach((p) => { p.ly -= over; });
    for (const p of placed) {
        out += `<circle cx="${p.cx}" cy="${p.cy}" r="5" fill="${p.color}" stroke="#fff" stroke-width="2"/>`;
        if (p.label) out += `<text class="mark-lbl" x="${p.cx + 9}" y="${p.ly + 4}">${p.label}</text>`;
    }
    out += '<g class="xh"></g></svg><div class="chart-tip" hidden></div></div>';
    return out;
}

// ── Crosshair ───────────────────────────────────────────────────────────────
// Pointer over a trend chart: a hairline snaps to the nearest reading and a readout lists every named series
// there. A tap does the same on a phone. The values it shows are also on the page (rows, labels, forecast list).
const charts = new Map();
let nextId = 0;
function register(meta) {
    const id = `c${++nextId}`;
    charts.set(id, meta);
    if (charts.size > 24) charts.delete(charts.keys().next().value);
    return id;
}

const NEAR = 25 * 60000;
function nearest(points, t) {
    let best = null;
    for (const p of points) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    return best && Math.abs(best.t - t) <= NEAR ? best : null;
}

export function bindCharts(root) {
    root.querySelectorAll('.chart-wrap[data-cid]').forEach((wrap) => {
        const meta = charts.get(wrap.dataset.cid);
        if (!meta || !meta.series.length) return;
        const svg = wrap.querySelector('svg'), g = svg.querySelector('.xh'), tip = wrap.querySelector('.chart-tip');
        const hide = () => { g.innerHTML = ''; tip.hidden = true; };
        const show = (e) => {
            const r = svg.getBoundingClientRect();
            const k = meta.width / r.width;
            const px = (e.clientX - r.left) * k;
            if (px < meta.padL - 4 || px > meta.width - meta.padR + 4) return hide();
            const t = meta.t0 + ((px - meta.padL) / (meta.x(meta.t1) - meta.padL)) * (meta.t1 - meta.t0);
            // Snap to the reading closest to the pointer, across every series.
            const inWin = meta.series.flatMap((s) => s.points.filter((p) => p.t >= meta.t0 && p.t <= meta.t1));
            const snap = nearest(inWin, t);
            if (!snap) return hide();
            const rows = meta.series.map((s) => ({ s, p: nearest(s.points, snap.t) })).filter((r) => r.p);
            const sx = meta.x(snap.t);
            g.innerHTML = `<line x1="${sx}" x2="${sx}" y1="${meta.padT - 6}" y2="${meta.base}" stroke="#0f172a" stroke-opacity=".35" stroke-width="1"/>`
                + rows.map(({ s, p }) => `<circle cx="${meta.x(p.t)}" cy="${meta.y(p.min)}" r="4" fill="${s.levelColor ? lvColor(p.min) : s.color}" stroke="#fff" stroke-width="2"/>`).join('');
            tip.replaceChildren();
            const head = document.createElement('div');
            head.className = 'tip-h';
            head.textContent = clock(snap.t);
            tip.append(head);
            for (const { s, p } of rows) {
                const row = document.createElement('div');
                const key = document.createElement('i');
                key.className = s.kind === 'dash' ? 'dash' : s.kind === 'dot' ? 'dot' : '';
                key.style.setProperty('--c', s.levelColor ? lvColor(p.min) : s.color);
                const v = document.createElement('b');
                v.textContent = `${Math.round(p.min)} min`;
                row.append(key, v, ` ${s.name}`);
                tip.append(row);
            }
            tip.hidden = false;
            const left = sx / k, w = tip.offsetWidth;
            tip.style.left = `${clamp(left - w / 2, 0, r.width - w)}px`;
        };
        svg.addEventListener('pointermove', show);
        svg.addEventListener('pointerdown', show);
        svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
    });
}
