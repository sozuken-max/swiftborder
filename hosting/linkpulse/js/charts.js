// SVG charts, drawn as strings. Every chart has a minutes axis from 0 and faint
// congestion bands (smooth / busy / heavy) so the level can be read off the chart.
import { monotonePath, hourLabel, fmtDur, clamp, clock } from './util.js';
import { LEVEL } from './config.js';

// Chart width in CSS pixels for a card inside `root` (view padding 16 + card padding 16 each side),
// so text in the SVG stays its set size at every screen width.
export const chartWidth = (root) => Math.max(300, Math.round((root?.clientWidth || 372) - 64));

const HOUR = 3600000;
const BANDS = [
    { from: 0, to: LEVEL.warn, color: '#16a34a' },
    { from: LEVEL.warn, to: LEVEL.danger, color: '#d97706' },
    { from: LEVEL.danger, to: Infinity, color: '#dc2626' },
];

// 0..hi in "nice" steps, at most 5 gridlines; always reaches past the busy line.
function yScale(maxVal) {
    const target = Math.max(maxVal * 1.12, LEVEL.danger + 5);
    const step = [10, 15, 20, 30, 60].find((s) => target / s <= 5) || 60;
    const hi = Math.ceil(target / step) * step;
    const ticks = [];
    for (let v = 0; v <= hi; v += step) ticks.push(v);
    return { lo: 0, hi, ticks };
}

// Bands, gridlines and labelled ticks for a plot area.
function yAxis({ x0, x1, y, ticks, top, bottom }) {
    let out = '';
    for (const b of BANDS) {
        const yTop = Math.max(top, y(Math.min(b.to, ticks.at(-1))));
        const yBot = Math.min(bottom, y(b.from));
        if (yBot > yTop) out += `<rect x="${x0}" y="${yTop}" width="${x1 - x0}" height="${yBot - yTop}" fill="${b.color}" opacity=".07"/>`;
    }
    for (const v of ticks) {
        const ty = y(v);
        out += `<line x1="${x0}" x2="${x1}" y1="${ty}" y2="${ty}" stroke="rgba(15,23,42,${v === 0 ? 0.18 : 0.08})"${v === 0 ? '' : ' stroke-dasharray="2 4"'}/>`;
        out += `<text class="ytick" x="${x0 - 6}" y="${ty + 3.5}" text-anchor="end">${v}</text>`;
    }
    out += `<text class="yunit" x="${x0 - 6}" y="${top - 8}" text-anchor="end">min</text>`;
    return out;
}

// Legend chips for the congestion bands, shared by every chart's legend row.
export const levelLegend = () =>
    `<span class="lvkey"><b style="--c:#16a34a"></b>&lt;${LEVEL.warn} smooth</span><span class="lvkey"><b style="--c:#d97706"></b>${LEVEL.warn}–${LEVEL.danger} busy</span><span class="lvkey"><b style="--c:#dc2626"></b>&gt;${LEVEL.danger} heavy</span>`;

// Time-series chart with a "now" line. now: { t, min? }; with a minute value it also gets a dot and (bubble) a
// "Now 32 min" bubble. marks: [{ t, min, color, label }] are dots with a direct label to their right, for
// charts that carry more than one crossing.
// series: [{ points: [{ t, min }], color, kind: 'solid'|'dash'|'dot', area, width, name }]; a named series shows
// in the crosshair readout (bindCharts).
export function trendChart({ t0, t1, series, now, marks = [], width = 340, height = 170, futureNote = '', bubble = true, tickEvery }) {
    const hasBubble = bubble && now?.min != null;
    const padL = 30, padR = 6, padT = hasBubble ? 40 : 22, padB = 22;
    const W = width - padL - padR, H = height - padT - padB;
    const all = series.flatMap((s) => s.points.filter((p) => p.t >= t0 && p.t <= t1).map((p) => p.min));
    if (now?.min != null) all.push(now.min);
    marks.forEach((m) => all.push(m.min));
    if (!all.length) return `<svg class="chart" viewBox="0 0 ${width} ${height}"><text x="${width / 2}" y="${height / 2}" text-anchor="middle">No readings in this window</text></svg>`;
    const { lo, hi, ticks } = yScale(Math.max(...all));
    const x = (t) => padL + ((t - t0) / (t1 - t0)) * W;
    const y = (m) => padT + H - ((m - lo) / (hi - lo)) * H;
    const base = padT + H;
    const id = register({ t0, t1, width, padL, padR, padT, base, x, y, series: series.filter((s) => s.name) });
    let out = `<div class="chart-wrap" data-cid="${id}"><svg class="chart" viewBox="0 0 ${width} ${height}" role="img">`;
    out += `<defs><linearGradient id="cg-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#10b981" stop-opacity=".22"/><stop offset="1" stop-color="#10b981" stop-opacity="0"/></linearGradient></defs>`;
    out += yAxis({ x0: padL, x1: width - padR, y, ticks, top: padT, bottom: base });

    if (now && futureNote) {
        const nx = x(now.t);
        out += `<text class="soft" x="${(nx + width - padR) / 2}" y="${padT + 14}" text-anchor="middle">${futureNote}</text>`;
    }
    for (const s of series) {
        const pts = s.points.filter((p) => p.t >= t0 - 15 * 60000 && p.t <= t1 + 15 * 60000).map((p) => [clamp(x(p.t), padL, width - padR), y(p.min)]);
        if (pts.length < 2) continue;
        const d = monotonePath(pts);
        if (s.area) out += `<path d="${d} L${pts.at(-1)[0].toFixed(1)},${base} L${pts[0][0].toFixed(1)},${base}Z" fill="url(#cg-area)"/>`;
        const dash = s.kind === 'dash' ? ' stroke-dasharray="5 5"' : s.kind === 'dot' ? ' stroke-dasharray="1.5 4.5"' : '';
        const w = s.width || (s.kind === 'solid' ? 3 : 2.4);
        out += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
    }

    // Hour ticks; one near "now" gives way to the "Now" label.
    const every = (tickEvery || (t1 - t0 > 10 * HOUR ? 3 : 1)) * HOUR;
    const sgOffset = 8 * HOUR;
    for (let t = Math.ceil((t0 + sgOffset) / every) * every - sgOffset; t <= t1; t += every) {
        if (now && Math.abs(t - now.t) < 45 * 60000) continue;
        const tx = x(t);
        if (tx < padL + 10 || tx > width - padR - 12) continue;
        out += `<text x="${tx}" y="${height - 4}" text-anchor="middle">${hourLabel(t, true)}</text>`;
    }

    if (now) {
        const nx = x(now.t);
        out += `<line x1="${nx}" x2="${nx}" y1="${hasBubble ? 32 : padT - 6}" y2="${base}" stroke="#334155" stroke-opacity=".45" stroke-width="1.25" stroke-dasharray="3 3"/>`;
        out += `<text class="now-lbl" x="${nx}" y="${height - 4}" text-anchor="middle">Now</text>`;
    }
    if (now?.min != null) {
        const nx = x(now.t), ny = y(now.min);
        out += `<circle cx="${nx}" cy="${ny}" r="9" fill="#10b981" opacity=".18"/><circle cx="${nx}" cy="${ny}" r="5" fill="#fff" stroke="#059669" stroke-width="3"/>`;
        if (hasBubble) {
            const label = 'Now ', val = fmtDur(now.min);
            const bw = 22 + (label.length + val.length) * 6.6;
            const bx = clamp(nx - bw / 2, padL, width - bw - 2);
            out += `<g filter="drop-shadow(0 4px 8px rgba(15,23,42,.15))"><rect x="${bx}" y="2" width="${bw}" height="26" rx="13" fill="#fff"/></g>`;
            out += `<text class="bubble-t" x="${bx + bw / 2}" y="19.5" text-anchor="middle">${label}<tspan class="v">${val}</tspan></text>`;
        }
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
                + rows.map(({ s, p }) => `<circle cx="${meta.x(p.t)}" cy="${meta.y(p.min)}" r="4" fill="${s.color}" stroke="#fff" stroke-width="2"/>`).join('');
            tip.replaceChildren();
            const head = document.createElement('div');
            head.className = 'tip-h';
            head.textContent = clock(snap.t);
            tip.append(head);
            for (const { s, p } of rows) {
                const row = document.createElement('div');
                const key = document.createElement('i');
                key.className = s.kind === 'dash' ? 'dash' : s.kind === 'dot' ? 'dot' : '';
                key.style.setProperty('--c', s.color);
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

// One bar per hour, coloured by level, on the same minutes axis.
// bars: [{ t, min }], the first is "now".
export function barChart({ bars, width = 340, height = 150, color }) {
    const padL = 30, padR = 6, padT = 22, padB = 22;
    const W = width - padL - padR, H = height - padT - padB;
    const { lo, hi, ticks } = yScale(Math.max(...bars.map((b) => b.min)));
    const y = (m) => padT + H - ((m - lo) / (hi - lo)) * H;
    const base = padT + H;
    const slot = W / bars.length, bw = Math.max(3, slot - 3);
    let out = `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img">`;
    out += yAxis({ x0: padL, x1: width - padR, y, ticks, top: padT, bottom: base });
    bars.forEach((b, i) => {
        const bx = padL + i * slot + (slot - bw) / 2, by = y(b.min);
        out += `<rect x="${bx}" y="${by}" width="${bw}" height="${Math.max(2, base - by)}" rx="${Math.min(4, bw / 2)}" fill="${color(b.min)}" opacity="${i === 0 ? 1 : 0.82}"><title>${hourLabel(b.t)}: ${Math.round(b.min)} min</title></rect>`;
        if (i === 0) out += `<rect x="${bx - 1.5}" y="${by - 1.5}" width="${bw + 3}" height="${base - by + 1.5}" rx="5" fill="none" stroke="#0f172a" stroke-width="1.5"/>`;
        if (i % 6 === 0 || i === bars.length - 1) {
            out += `<text ${i === 0 ? 'class="now-lbl" ' : ''}x="${bx + bw / 2}" y="${height - 4}" text-anchor="middle">${i === 0 ? 'Now' : hourLabel(b.t, true)}</text>`;
        }
    });
    return out + '</svg>';
}
