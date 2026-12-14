// Small helpers shared by every screen.
import { SGT, LEVEL, FLOW } from './config.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Feed timestamps without an offset are Singapore wall clock ("2026-12-10T22:00").
export function parseSgt(ts) {
    if (typeof ts !== 'string') return null;
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(ts)) {
        const t = Date.parse(ts);
        return Number.isNaN(t) ? null : t;
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(ts);
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +(m[6] || 0));
}

// "2:15 PM" in Singapore time.
export function clock(t, opts = {}) {
    return new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: opts.noMin ? undefined : '2-digit', timeZone: SGT });
}
// "2 PM" / "2p"
export function hourLabel(t, compact = false) {
    const s = new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', timeZone: SGT });
    return compact ? s.replace(' AM', 'am').replace(' PM', 'pm') : s;
}
export function weekday(t, style = 'long') {
    return new Date(t).toLocaleDateString('en-US', { weekday: style, timeZone: SGT });
}
export function dateLabel(t) {
    return new Date(t).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: SGT });
}
export function sgtHour(t) {
    return +new Date(t).toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: SGT }) % 24;
}

// "28 min", "1 h 10 min"
export function fmtDur(min, { compact = false } = {}) {
    if (min == null || Number.isNaN(min)) return '—';
    const m = Math.round(min);
    if (m < 60) return compact ? `${m}m` : `${m} min`;
    const h = Math.floor(m / 60), r = m % 60;
    if (compact) return r ? `${h}h ${r}m` : `${h}h`;
    return r ? `${h} h ${r} min` : `${h} h`;
}
export function ago(t, now = Date.now()) {
    const m = Math.round((now - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    return `${Math.round(m / 60)} h ago`;
}

export function level(min) {
    if (min == null) return { key: 'none', text: 'No data' };
    const m = Math.round(min);
    if (m > LEVEL.danger) return { key: 'danger', text: 'Heavy' };
    if (m >= LEVEL.warn) return { key: 'warn', text: 'Busy' };
    return { key: 'ok', text: 'Smooth' };
}
// A traffic colour (config FLOW): by share of free flow when there is one, else by km/h; a closure is the slowest.
export const flowColor = ({ share = null, kmh = null, closed = false }) => (closed ? FLOW.at(-1).color
    : share != null ? FLOW.find((s) => share >= s.share)?.color ?? FLOW.at(-1).color
    : FLOW.find((s) => kmh >= s.kmh)?.color ?? FLOW.at(-1).color);

export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Monotone cubic through [x, y] points (Fritsch-Carlson), same as the classic charts.
export function monotonePath(points, move = true) {
    const f = (v) => v.toFixed(1);
    const n = points.length;
    if (!n) return '';
    let d = `${move ? 'M' : 'L'}${f(points[0][0])},${f(points[0][1])}`;
    if (n === 1) return d;
    const h = [], s = [];
    for (let i = 0; i < n - 1; i++) {
        h.push(points[i + 1][0] - points[i][0] || 1e-6);
        s.push((points[i + 1][1] - points[i][1]) / h[i]);
    }
    const m = new Array(n);
    for (let i = 1; i < n - 1; i++) {
        const p = (s[i - 1] * h[i] + s[i] * h[i - 1]) / (h[i - 1] + h[i]);
        m[i] = (Math.sign(s[i - 1]) + Math.sign(s[i])) * Math.min(Math.abs(s[i - 1]), Math.abs(s[i]), 0.5 * Math.abs(p)) || 0;
    }
    const endSlope = (sk, mk) => { const e = (3 * sk - mk) / 2; return Math.sign(e) !== Math.sign(sk) ? 0 : e; };
    m[0] = n > 2 ? endSlope(s[0], m[1]) : s[0];
    m[n - 1] = n > 2 ? endSlope(s[n - 2], m[n - 2]) : s[0];
    for (let i = 0; i < n - 1; i++) {
        const [x0, y0] = points[i], [x1, y1] = points[i + 1], dx = h[i] / 3;
        d += `C${f(x0 + dx)},${f(y0 + m[i] * dx)} ${f(x1 - dx)},${f(y1 - m[i + 1] * dx)} ${f(x1)},${f(y1)}`;
    }
    return d;
}

// Point at share `s` (0..1) along a [lat, lon] polyline, and the cut between two shares.
export function polyMeasure(shape) {
    const cum = [0];
    for (let i = 1; i < shape.length; i++) {
        const [a1, o1] = shape[i - 1], [a2, o2] = shape[i];
        const dx = (o2 - o1) * Math.cos(((a1 + a2) / 2) * Math.PI / 180), dy = a2 - a1;
        cum.push(cum[i - 1] + Math.hypot(dx, dy));
    }
    return { shape, cum, total: cum[cum.length - 1] || 1 };
}
export function pointAt(pm, s) {
    const d = clamp(s, 0, 1) * pm.total;
    let i = 1;
    while (i < pm.cum.length - 1 && pm.cum[i] < d) i++;
    const seg = pm.cum[i] - pm.cum[i - 1] || 1e-9, f = (d - pm.cum[i - 1]) / seg;
    const [a1, o1] = pm.shape[i - 1], [a2, o2] = pm.shape[i];
    return [a1 + (a2 - a1) * f, o1 + (o2 - o1) * f];
}
export function slice(pm, s0, s1) {
    const out = [pointAt(pm, s0)];
    const d0 = s0 * pm.total, d1 = s1 * pm.total;
    for (let i = 0; i < pm.cum.length; i++) if (pm.cum[i] > d0 && pm.cum[i] < d1) out.push(pm.shape[i]);
    out.push(pointAt(pm, s1));
    return out;
}

// localStorage that never throws (private mode, quota).
export const store = {
    get(k, fallback) { try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* preview only */ } },
};

export async function fetchJson(url, timeoutMs = 30000) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
        const res = await fetch(url, { signal: ctl.signal, cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

// A bearing (degrees clockwise from north) as one of eight compass words: 320 -> "north-west".
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

// Epoch ms -> "YYYY-MM-DDTHH:MM:SS", Singapore wall clock (data.gov.sg's date_time).
export const sgtParam = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 19);

// Runs `fn` over `items`, at most `limit` at a time; resolves when all have settled.
export async function pool(items, limit, fn) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) { const i = next++; try { await fn(items[i]); } catch { /* fn reports its own */ } }
    }));
}
