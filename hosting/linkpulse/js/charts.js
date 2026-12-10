// SVG charts, drawn as strings.
import { monotonePath, hourLabel, fmtDur, clamp } from './util.js';

const HOUR = 3600000;

// Time-series chart with a "now" marker and bubble.
// series: [{ points: [{ t, min }], color, kind: 'solid'|'dash'|'dot', area }]
export function trendChart({ t0, t1, series, now, width = 340, height = 150, futureNote = '', bubble = true, tickEvery }) {
    const padL = 6, padR = 6, padT = bubble ? 36 : 10, padB = 22;
    const W = width - padL - padR, H = height - padT - padB;
    const all = series.flatMap((s) => s.points.filter((p) => p.t >= t0 && p.t <= t1).map((p) => p.min));
    if (now?.min != null) all.push(now.min);
    if (!all.length) return `<svg class="chart" viewBox="0 0 ${width} ${height}"><text x="${width / 2}" y="${height / 2}" text-anchor="middle">No readings in this window</text></svg>`;
    const lo0 = Math.min(...all), hi0 = Math.max(...all);
    const lo = Math.max(0, lo0 - Math.max(6, (hi0 - lo0) * 0.5)), hi = hi0 + Math.max(4, (hi0 - lo0) * 0.15);
    const x = (t) => padL + ((t - t0) / (t1 - t0)) * W;
    const y = (m) => padT + H - ((m - lo) / (hi - lo || 1)) * H;
    const base = padT + H;
    let out = `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img">`;
    out += `<defs><linearGradient id="cg-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#10b981" stop-opacity=".28"/><stop offset="1" stop-color="#10b981" stop-opacity="0"/></linearGradient></defs>`;
    out += `<line x1="${padL}" x2="${width - padR}" y1="${base}" y2="${base}" stroke="rgba(15,23,42,.1)"/>`;

    if (now && futureNote) {
        const nx = x(now.t);
        out += `<text class="soft" x="${(nx + width - padR) / 2}" y="${padT + H / 2}" text-anchor="middle">${futureNote}</text>`;
    }
    for (const s of series) {
        const pts = s.points.filter((p) => p.t >= t0 - 15 * 60000 && p.t <= t1 + 15 * 60000).map((p) => [x(p.t), y(p.min)]);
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
        if (now && Math.abs(t - now.t) < 30 * 60000) continue;
        const tx = x(t);
        if (tx < padL + 12 || tx > width - padR - 12) continue;
        out += `<text x="${tx}" y="${height - 4}" text-anchor="middle">${hourLabel(t, true)}</text>`;
    }

    if (now?.min != null) {
        const nx = x(now.t), ny = y(now.min);
        out += `<line x1="${nx}" x2="${nx}" y1="${bubble ? 30 : padT}" y2="${base}" stroke="#059669" stroke-width="1.5" stroke-dasharray="3 3"/>`;
        out += `<circle cx="${nx}" cy="${ny}" r="9" fill="#10b981" opacity=".18"/><circle cx="${nx}" cy="${ny}" r="5" fill="#fff" stroke="#059669" stroke-width="3"/>`;
        out += `<text class="now-lbl" x="${nx}" y="${height - 4}" text-anchor="middle">Now</text>`;
        if (bubble) {
            const label = `Now `, val = fmtDur(now.min);
            const bw = 22 + (label.length + val.length) * 6.6;
            const bx = clamp(nx - bw / 2, 2, width - bw - 2);
            out += `<g filter="drop-shadow(0 4px 8px rgba(15,23,42,.15))"><rect x="${bx}" y="2" width="${bw}" height="26" rx="13" fill="#fff"/></g>`;
            out += `<text class="bubble-t" x="${bx + bw / 2}" y="19.5" text-anchor="middle">${label}<tspan class="v">${val}</tspan></text>`;
        }
    }
    return out + '</svg>';
}
