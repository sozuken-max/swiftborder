// Traffic colour classification: a piece of road's score, 0 (green) to 4 (dark red), or null (unknown), from its
// share of normal speed, its km/h and its road class, by the rules and numbers in config.js TRAFFIC. Pure: no feeds,
// no DOM; data.js gathers the inputs (route line and approach roads alike) and the map draws the colours.
//
//   every class:  A: the share against TRAFFIC.rules[class].kmh / normalKmh. B: km/h against TRAFFIC.rules[class].kmh.
//                 The lighter of the two (TRAFFIC.combine 'lighter'; 'darker' takes the worse). Without a share,
//                 B alone (or unknown with requireShare); without km/h, A alone.
//   closed:       4 on any class.
// A share outside 0-1.5 or a negative or non-numeric km/h counts as missing.
import { TRAFFIC } from './config.js';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// The score for a value against floors, best first: the index of the first floor it reaches, else floors.length.
const byFloor = (v, floors) => {
    const i = floors.findIndex((f) => v >= f);
    return i < 0 ? floors.length : i;
};

// Shares above this are not shares (TomTom's are 0-1); the fetcher clamps them, this only guards the site.
const MAX_SHARE = 1.5;

// `input`: { share, kmh, closed, cls }. `lean`: -1, 0 or +1: the values moved by the hysteresis margins toward slower
// (-1) or faster (+1), for heldScore.
export function scoreOf(input, lean = 0, cfg = TRAFFIC) {
    return scoreParts(input, lean, cfg).score;
}

// The share floors for a class: its km/h floors at its assumed normal speed.
export const shareFloors = (rule) => rule.kmh.map((k) => k / rule.normalKmh);

// The same, with its parts, for the backend's road colours page: { a, b, score }. a: the share's score (A), b: the
// km/h score (B); null where not used.
export function scoreParts(input, lean = 0, cfg = TRAFFIC) {
    const none = { a: null, b: null, score: null };
    if (!input) return none;
    if (input.closed) return { ...none, score: 4 };
    const h = cfg.hysteresis || {};
    let share = num(input.share);
    let kmh = num(input.kmh);
    if (share != null && (share < 0 || share > MAX_SHARE)) share = null;
    if (kmh != null && kmh < 0) kmh = null;
    if (lean) {
        if (share != null) share = Math.max(0, share + lean * (h.share || 0));
        if (kmh != null) kmh = Math.max(0, kmh + lean * (h.kmh || 0));
    }
    const rule = cfg.rules[input.cls];
    if (!rule) return none; // a class with no rules: unknown, never a guess
    const a = share != null ? byFloor(share, shareFloors(rule)) : null;
    const b = kmh != null ? byFloor(kmh, rule.kmh) : null;
    if (a == null && (b == null || cfg.requireShare)) return { ...none, a, b };
    const pick = cfg.combine === 'darker' ? Math.max : Math.min;
    return { a, b, score: a == null ? b : b == null ? a : pick(a, b) };
}

// The score with the colour held: when the reading before showed `prev` and the new values are within the margins
// of the threshold between them (the score at the faster and slower edge of the margins still spans `prev`),
// `prev` stays. Otherwise the new score.
export function heldScore(input, prev, cfg = TRAFFIC) {
    const now = scoreOf(input, 0, cfg);
    if (now == null || prev == null || now === prev) return now;
    const fast = scoreOf(input, +1, cfg);
    const slow = scoreOf(input, -1, cfg);
    return fast != null && slow != null && prev >= fast && prev <= slow ? prev : now;
}

export const scoreColor = (score, cfg = TRAFFIC) => (score == null ? cfg.unknown : cfg.colors[score] ?? cfg.unknown);

// A piece's class: inside a checkpoint immigration; else a route override by metres, an approach road's name, its
// TomTom road type, and the default, in that order. `at`: { routeId, m } for the route line; `roadName` for an
// approach road; `roadType`: TomTom's name for it.
export function classOf({ inCheckpoint = false, routeId = null, m = null, roadName = null, roadType = null }, cfg = TRAFFIC) {
    if (inCheckpoint) return 'immigration';
    const c = cfg.classes;
    if (routeId && m != null) {
        const o = (c.routes?.[routeId] || []).find((s) => m >= s.fromM && m < s.toM);
        if (o) return o.cls;
    }
    if (roadName && c.roadNames?.[roadName]) return c.roadNames[roadName];
    if (roadType && c.roadTypes?.[roadType]) return c.roadTypes[roadType];
    return c.defaultClass;
}
