// Traffic colour classification (V1): a piece of road's score, 0 (green) to 4 (dark red), or null (unknown), from
// its share of normal speed, its km/h and its road class, by the rules and numbers in config.js TRAFFIC. Pure: no
// feeds, no DOM; data.js gathers the inputs (route line and approach roads alike) and the map draws the colours.
//
//   motorway / border_road:  max(A, B). A: the share of normal speed against TRAFFIC.relative. B: km/h against
//                            TRAFFIC.absolute[class]. Without a share, B alone (or unknown with requireShare).
//   immigration:             C alone: time against normal time (normal speed / speed) against
//                            TRAFFIC.immigration.timeRatio, never below floorScore (0 since 15 Dec 2026; at the normal
//                            speed, a ratio of 1, it is yellow).
//   closed:                  4 on any class.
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

// The same, with its parts, for the backend's road colours page: { a, b, ratio, score }. a: the share's score (A),
// b: the km/h score (B), ratio: time against normal time inside a checkpoint (C); null where not used.
export function scoreParts(input, lean = 0, cfg = TRAFFIC) {
    const none = { a: null, b: null, ratio: null, score: null };
    if (!input) return none;
    if (input.closed) return { ...none, score: 4 };
    let cls = input.cls;
    const h = cfg.hysteresis || {};
    let share = num(input.share);
    let kmh = num(input.kmh);
    if (share != null && (share < 0 || share > MAX_SHARE)) share = null;
    if (kmh != null && kmh < 0) kmh = null;
    if (lean) {
        if (share != null) share = Math.max(0, share + lean * (h.share || 0));
        if (kmh != null) kmh = Math.max(0, kmh + lean * (h.kmh || 0));
    }
    if (cls === 'immigration') {
        const im = cfg.immigration;
        // Against a fixed normal speed, faster than it counts as the normal time (a ratio of 1), as TomTom's share
        // through a checkpoint never goes over 1.
        const fixed = (normal) => (kmh > 0 ? Math.max(1, normal / kmh) : Infinity);
        let ratio = null;
        if (im.normalKmh && kmh != null) ratio = fixed(im.normalKmh);
        else if (share != null) ratio = share > 0 ? 1 / share : Infinity;
        if (ratio != null) {
            return { ...none, ratio, score: Math.min(4, im.floorScore + im.timeRatio.filter((t) => ratio >= t).length) };
        }
        // No share (Tuas): the km/h alone, on another class's B rules.
        if (!im.noShareClass) return none;
        cls = im.noShareClass;
    }
    const floors = cfg.absolute[cls];
    if (!floors) return none; // a class with no rules: unknown, never a guess
    const a = share != null ? byFloor(share, cfg.relative) : null;
    const b = kmh != null ? byFloor(kmh, floors) : null;
    if (a == null && (b == null || cfg.requireShare)) return { ...none, a, b };
    return { ...none, a, b, score: Math.max(a ?? 0, b ?? 0) };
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
