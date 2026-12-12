// SVG charts, drawn as strings. Every chart has a minutes axis from 0 and the two level thresholds as labelled
// reference lines (30 busy, 50 heavy) on a neutral grid; no tinted background bands, which read as the chart's
// own colour.
//
// One line code on every chart (config.js LINE): the crossing's own lines are in its colour (Woodlands blue, Tuas
// plum), solid for today and dashed for the forecast, the only dashed line; a past day to compare with is solid grey.
// The busy and heavy lines and the Now line are 1 px hairlines. Legends and the crosshair readout draw their keys as
// a stretch of the same line (lineKey).
import { monotonePath, hourLabel, fmtDur, clamp, clock } from './util.js';
import { LEVEL } from './config.js';

// Chart width in CSS pixels for a card inside `root` (view padding 16 + card padding 16 each side),
// so text in the SVG stays its set size at every screen width.
export const chartWidth = (root) => Math.max(300, Math.round((root?.clientWidth || 372) - 64));

const HOUR = 3600000;
// Level colours for numbers and their keys (as the app's --lv tokens). Lines are never level-coloured.
export const LV = { ok: '#16a34a', warn: '#d97706', danger: '#dc2626' };

// The patterns, in px of stroke. Dashed is the forecast and nothing else.
const DASH = { solid: '', dash: '7 5' };
const dashAttr = (kind) => (DASH[kind] ? ` stroke-dasharray="${DASH[kind]}"` : '');

// A legend or readout key: a short stretch of the line itself, in its pattern, colour and opacity.
export function lineKey(kind = 'solid', color = '#334155', opacity = 1, width = 22) {
    return `<svg class="lkey" width="${width}" height="8" viewBox="0 0 ${width} 8" aria-hidden="true"><line x1="2" x2="${width - 2}" y1="4" y2="4" stroke="${color}" stroke-opacity="${opacity}" stroke-width="2.6" stroke-linecap="round"${dashAttr(kind)}/></svg>`;
}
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
        out += `<line x1="${x0}" x2="${x1}" y1="${ty}" y2="${ty}" stroke="#64748b" stroke-opacity=".45" stroke-width="1"/>`;
        out += `<text class="thr" x="${x1 + 4}" y="${ty + 3.5}">${name}</text>`;
    }
    out += `<text class="yunit" x="${x0 - 6}" y="${top - 8}" text-anchor="end">min</text>`;
    return out;
}

// Lines go through the points they are given: no averaging and no in-between points (Forecast's past-day line
// arrives already smoothed, smooth.js). A gap of more than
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

// Legend keys for the levels, in the heat map's own colours (lines are never level-coloured).
export const levelLegend = () => `<span class="lvkey"><b style="--c:#22c55e"></b>&lt;${LEVEL.warn} smooth</span><span class="lvkey"><b style="--c:#f59e0b"></b>${LEVEL.warn}–${LEVEL.danger} busy</span><span class="lvkey"><b style="--c:#ef4444"></b>&gt;${LEVEL.danger} heavy</span>`;

// Time-series chart with a "now" line. now: { t, min?, color? }; with a minute value it also gets a dot in `color`
// (the crossing's) and (bubble) a "Now 32 min" bubble, the minutes in their level's colour. marks: [{ t, min, color,
// label }] are dots with a direct label to their right, for charts that carry more than one crossing.
// series: [{ points: [{ t, min }], color, kind: 'solid'|'dash', width, opacity, name }] (config.js LINE); a
// named series shows in the crosshair readout (bindCharts); `under: true` draws a series beneath the others (a past
// day, so the forecast stays on top where they cross).
// shadeAhead: a faint neutral wash right of now, so where the forecast takes over reads at a glance.
// dayBreak: { t, label }: where the day ends inside the plot (3am, when a late forecast runs on), a hairline with the
// next day's name at its top.
export function trendChart({ t0, t1, series, now, marks = [], width = 340, height = 170, futureNote = '', bubble = true, tickEvery, shadeAhead = false, dayBreak = null }) {
    const hasBubble = bubble && now?.min != null;
    // padR leaves room for the threshold names ("busy", "heavy") right of the plot, clear of every line.
    const padL = 30, padR = 38, padB = 22;
    const W = width - padL - padR;
    const x = (t) => padL + ((t - t0) / (t1 - t0)) * W;
    // The "Now" bubble sits above the plot.
    const bub = hasBubble ? (() => { const bw = 22 + (4 + fmtDur(now.min).length) * 6.6; const bx = clamp(x(now.t) - bw / 2, padL, width - bw - 2); return { bx, bw }; })() : null;
    const padT = hasBubble ? 40 : 22;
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
    out += yAxis({ x0: padL, x1: width - padR, y, ticks, top: padT, bottom: base });

    if (now && shadeAhead && now.t < t1) {
        const nx = clamp(x(now.t), padL, width - padR);
        out += `<rect class="ahead" x="${nx}" y="${padT}" width="${width - padR - nx}" height="${base - padT}" fill="#64748b" fill-opacity=".07"/>`;
    }
    if (dayBreak && dayBreak.t > t0 && dayBreak.t < t1) {
        const bx = x(dayBreak.t);
        out += `<line x1="${bx}" x2="${bx}" y1="${padT}" y2="${base}" stroke="#334155" stroke-opacity=".18" stroke-width="1"/>`;
        out += `<text class="daybreak" x="${bx + 4}" y="${padT + 11}">${dayBreak.label}</text>`;
    }
    if (now && futureNote) {
        const nx = x(now.t);
        out += `<text class="soft" x="${(nx + width - padR) / 2}" y="${padT + 14}" text-anchor="middle">${futureNote}</text>`;
    }
    for (const s of [...series.filter((x) => x.under), ...series.filter((x) => !x.under)]) {
        const w = s.width || 2.4;
        const op = s.opacity != null && s.opacity < 1 ? ` stroke-opacity="${s.opacity}"` : '';
        for (const seg of segments(s.points.filter((p) => p.t >= t0 - 15 * 60000 && p.t <= t1 + 15 * 60000))) {
            const pts = seg.map((p) => [clamp(x(p.t), padL, width - padR), y(p.min)]);
            if (pts.length < 2) continue;
            out += `<path d="${monotonePath(pts)}" fill="none" stroke="${s.color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${dashAttr(s.kind)}${op}/>`;
        }
    }

    // Time axis: a label and a tick every `tickEvery` hours (2 by default), counted from the chart's first whole hour,
    // so the first label sits at the start ("7am" on a chart from 7am), and a short tick every hour between. Nothing
    // gives way to "now", which is said above the plot (the bubble, or a label at the top of its line).
    const every = (tickEvery || 2) * HOUR;
    const first = Math.ceil(t0 / HOUR) * HOUR; // SGT is a whole number of hours from UTC
    for (let t = first; t <= t1; t += HOUR) {
        const tx = x(t);
        if (tx < padL - 0.5 || tx > width - padR + 0.5) continue;
        const major = (t - first) % every === 0;
        out += `<line class="xtick" x1="${tx}" x2="${tx}" y1="${base}" y2="${base + (major ? 5 : 3)}"${major ? '' : ' stroke-opacity=".55"'}/>`;
        if (major) out += `<text x="${tx}" y="${height - 4}" text-anchor="middle">${hourLabel(t, true)}</text>`;
    }

    if (now) {
        const nx = x(now.t);
        out += `<line x1="${nx}" x2="${nx}" y1="${hasBubble ? 32 : padT - 4}" y2="${base}" stroke="#334155" stroke-opacity=".35" stroke-width="1"/>`;
        if (!hasBubble) out += `<text class="now-lbl" x="${clamp(nx, padL + 12, width - padR - 12)}" y="${padT - 8}" text-anchor="middle">Now</text>`;
    }
    if (now?.min != null) {
        const nx = x(now.t), ny = y(now.min);
        const nc = lvColor(now.min), dc = now.color || '#334155';
        out += `<circle cx="${nx}" cy="${ny}" r="9" fill="${dc}" opacity=".18"/><circle cx="${nx}" cy="${ny}" r="5" fill="#fff" stroke="${dc}" stroke-width="3"/>`;
        if (hasBubble) {
            const label = 'Now ', val = fmtDur(now.min);
            const { bw, bx } = bub;
            out += `<g filter="drop-shadow(0 4px 8px rgba(15,23,42,.15))"><rect x="${bx}" y="2" width="${bw}" height="26" rx="13" fill="#fff"/></g>`;
            out += `<text class="bubble-t" x="${bx + bw / 2}" y="19.5" text-anchor="middle">${label}<tspan class="v" style="fill:${nc}">${val}</tspan></text>`;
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
                + rows.map(({ s, p }) => `<circle cx="${meta.x(p.t)}" cy="${meta.y(p.min)}" r="4" fill="${s.color}" fill-opacity="${s.opacity ?? 1}" stroke="#fff" stroke-width="2"/>`).join('');
            tip.replaceChildren();
            const head = document.createElement('div');
            head.className = 'tip-h';
            head.textContent = clock(snap.t);
            tip.append(head);
            for (const { s, p } of rows) {
                const row = document.createElement('div');
                const key = document.createElement('span');
                key.innerHTML = lineKey(s.kind, s.color, s.opacity ?? 1, 16);
                const v = document.createElement('b');
                v.textContent = `${Math.round(p.min)} min`;
                row.append(key.firstChild, v, ` ${s.name}`);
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
