// SVG charts, drawn as strings. Every chart has a minutes axis from 0 and faint
// congestion bands (smooth / busy / heavy) so the level can be read off the chart.
import { monotonePath, hourLabel, fmtDur, clamp } from './util.js';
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

// Time-series chart with a "now" marker and bubble.
// series: [{ points: [{ t, min }], color, kind: 'solid'|'dash'|'dot', area }]
export function trendChart({ t0, t1, series, now, width = 340, height = 170, futureNote = '', bubble = true, tickEvery }) {
    const padL = 30, padR = 6, padT = bubble ? 40 : 22, padB = 22;
    const W = width - padL - padR, H = height - padT - padB;
    const all = series.flatMap((s) => s.points.filter((p) => p.t >= t0 && p.t <= t1).map((p) => p.min));
    if (now?.min != null) all.push(now.min);
    if (!all.length) return `<svg class="chart" viewBox="0 0 ${width} ${height}"><text x="${width / 2}" y="${height / 2}" text-anchor="middle">No readings in this window</text></svg>`;
    const { lo, hi, ticks } = yScale(Math.max(...all));
    const x = (t) => padL + ((t - t0) / (t1 - t0)) * W;
    const y = (m) => padT + H - ((m - lo) / (hi - lo)) * H;
    const base = padT + H;
    let out = `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img">`;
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

    if (now?.min != null) {
        const nx = x(now.t), ny = y(now.min);
        out += `<line x1="${nx}" x2="${nx}" y1="${bubble ? 32 : padT}" y2="${base}" stroke="#059669" stroke-width="1.5" stroke-dasharray="3 3"/>`;
        out += `<circle cx="${nx}" cy="${ny}" r="9" fill="#10b981" opacity=".18"/><circle cx="${nx}" cy="${ny}" r="5" fill="#fff" stroke="#059669" stroke-width="3"/>`;
        out += `<text class="now-lbl" x="${nx}" y="${height - 4}" text-anchor="middle">Now</text>`;
        if (bubble) {
            const label = 'Now ', val = fmtDur(now.min);
            const bw = 22 + (label.length + val.length) * 6.6;
            const bx = clamp(nx - bw / 2, padL, width - bw - 2);
            out += `<g filter="drop-shadow(0 4px 8px rgba(15,23,42,.15))"><rect x="${bx}" y="2" width="${bw}" height="26" rx="13" fill="#fff"/></g>`;
            out += `<text class="bubble-t" x="${bx + bw / 2}" y="19.5" text-anchor="middle">${label}<tspan class="v">${val}</tspan></text>`;
        }
    }
    return out + '</svg>';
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
