// Build approach-roads-my.json: the roads the To Singapore route at Woodlands (jb_to_woodlands) drives, from its start
// on the JB highway, through JB CIQ, along the Causeway and through Woodlands Checkpoint to its end on the BKE, as
// an OpenStreetMap road network (the lines LinkPulse's base map draws) in chains cut into sections of at most 100 m,
// each pointing the way the route goes. The To Singapore twin of approach-roads.json (scripts/build_approach_roads.mjs,
// To Johor): LinkPulse draws every section, gmapfetcher matches the same TomTom flow tiles onto it every run.
// Only the route's own road: no side roads.
//
// Run once, offline, and commit the result:
//   node scripts/build_route_roads.mjs ROUTE_MAP.json OFM_TILES_DIR [route_id]
// writes services/gmapfetcher/approach-roads-my.json and the same file to hosting/linkpulse/data/.
//
// ROUTE_MAP: a saved gs://swiftborder-public/route-map-tomtom.json; the route's `shape` (TomTom's line) places the
//   waypoints. OFM_TILES_DIR: OpenFreeMap vector tiles at zoom 14 over the route, named {z}_{x}_{y}.pbf, from the
//   tile URL in https://tiles.openfreemap.org/planet.
//
// How: TomTom's line is map-matched onto the tiles' `transportation` lines (one per carriageway; service and minor
// roads included, as the checkpoints' car lanes are mapped as service roads, at a cost so the main road wins where
// both are near). Every STEP_M along TomTom's line, each OpenStreetMap line within SNAP_M heading the route's way
// (a one-way line only in its own direction) is a candidate, at its nearest point. A Viterbi pass picks one per
// step, staying on one line, moving to a line that connects to it (ends within JOIN_M) at a small cost and jumping
// to an unconnected one at a large cost, or none. The chosen points, on the base map's own lines, become the
// network: a run of steps matched to none breaks it. Routing on the road graph (build_approach_roads.mjs) was tried
// first: the checkpoints' lanes are not connected in OpenStreetMap, so 22 of 73 hops found no route.

import fs from 'node:fs';
import crypto from 'node:crypto';
import { decodeTile } from '../services/gmapfetcher/flowtiles.js';
import { ROUTES } from '../services/gmapfetcher/routes.js';

const MAIN = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const SIDE = new Set(['minor', 'service']); // checkpoint car lanes
const STEP_M = 10;
const SNAP_M = 30;
const SNAP_DEG = 45;
const SIGMA_M = 8;
const SIDE_COST = 2;   // added to a side road's cost per step
const SWITCH = 1;      // to a connected line
const JUMP = 8;        // to an unconnected one
const TO_NONE = 4;
const JOIN_M = 6;
const SIMPLIFY_M = 0.5;
const BRIDGE_STEPS = 3; // a run of up to this many unmatched steps is bridged straight, not a break
const SECTION_M = 100;

const R = 6371000;
const xy = ([lat, lng]) => [((lng * Math.PI) / 180) * Math.cos((1.45 * Math.PI) / 180) * R, ((lat * Math.PI) / 180) * R];
const dist = (a, b) => { const A = xy(a), B = xy(b); return Math.hypot(A[0] - B[0], A[1] - B[1]); };
const unit = (a, b) => { const A = xy(a), B = xy(b), n = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1; return [(B[0] - A[0]) / n, (B[1] - A[1]) / n]; };
function proj(p, a, b) {
  const P = xy(p), A = xy(a), B = xy(b);
  const dx = B[0] - A[0], dy = B[1] - A[1], l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l2));
  return { d: Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy), t };
}
const cosOf = (deg) => Math.cos((deg * Math.PI) / 180);

const [routeMapPath, tilesDir, routeId = 'jb_to_woodlands'] = process.argv.slice(2);
if (!routeMapPath || !tilesDir) { console.error('usage: node scripts/build_route_roads.mjs ROUTE_MAP.json OFM_TILES_DIR [route_id]'); process.exit(2); }
const shape = JSON.parse(fs.readFileSync(routeMapPath, 'utf8')).routes?.[routeId]?.shape;
if (!Array.isArray(shape) || shape.length < 2) { console.error(`no shape for ${routeId} in ${routeMapPath}`); process.exit(2); }

// ---- (1) OpenStreetMap lines ----
const lines = []; // { c: [[lat, lng]], oneway, side }
for (const f of fs.readdirSync(tilesDir).filter((n) => n.endsWith('.pbf')).sort()) {
  const [z, x, y] = f.slice(0, -4).split('_').map(Number);
  for (const g of decodeTile(new Uint8Array(fs.readFileSync(`${tilesDir}/${f}`)), z, x, y, { clip: false })) {
    if (g.layer !== 'transportation' || !(MAIN.has(g.props.class) || SIDE.has(g.props.class)) || g.c.length < 2) continue;
    const one = g.props.oneway === 1 ? 1 : g.props.oneway === -1 ? -1 : 0;
    lines.push({ c: one === -1 ? [...g.c].reverse() : g.c, oneway: one !== 0, side: SIDE.has(g.props.class) });
  }
}
const cell = 0.002;
const grid = new Map();
lines.forEach((l, li) => {
  for (let i = 0; i + 1 < l.c.length; i++) {
    const [a1, o1] = l.c[i], [a2, o2] = l.c[i + 1];
    for (let gi = Math.floor(Math.min(a1, a2) / cell) - 1; gi <= Math.floor(Math.max(a1, a2) / cell) + 1; gi++) {
      for (let gj = Math.floor(Math.min(o1, o2) / cell) - 1; gj <= Math.floor(Math.max(o1, o2) / cell) + 1; gj++) {
        const k = `${gi},${gj}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push([li, i]);
      }
    }
  }
});
// Two lines connect when an end of one is within JOIN_M of any vertex of the other (tiles cut lines at their
// margins and junctions join mid-line).
const connCache = new Map();
function connected(a, b) {
  if (a === b) return true;
  const k = a < b ? `${a},${b}` : `${b},${a}`;
  if (connCache.has(k)) return connCache.get(k);
  const touch = (x, y) => [lines[x].c[0], lines[x].c.at(-1)].some((p) => lines[y].c.some((q) => dist(p, q) <= JOIN_M));
  const v = touch(a, b) || touch(b, a);
  connCache.set(k, v);
  return v;
}

// ---- (2) Steps along TomTom's line, matched ----
const cum = [0];
for (let i = 1; i < shape.length; i++) cum.push(cum[i - 1] + dist(shape[i - 1], shape[i]));
const total = cum.at(-1);
const pointAt = (d) => {
  let i = 1;
  while (i < shape.length - 1 && cum[i] < d) i++;
  const t = Math.min(1, Math.max(0, (d - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
  return { p: [shape[i - 1][0] + t * (shape[i][0] - shape[i - 1][0]), shape[i - 1][1] + t * (shape[i][1] - shape[i - 1][1])], u: unit(shape[i - 1], shape[i]) };
};
function candidates({ p, u }) {
  const best = new Map();
  for (const [li, i] of grid.get(`${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`) || []) {
    const l = lines[li], a = l.c[i], b = l.c[i + 1];
    const eu = unit(a, b);
    const c = eu[0] * u[0] + eu[1] * u[1];
    if ((l.oneway ? c : Math.abs(c)) < cosOf(SNAP_DEG)) continue;
    const { d, t } = proj(p, a, b);
    if (d > SNAP_M || d >= (best.get(li)?.d ?? Infinity)) continue;
    best.set(li, { li, d, q: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], side: l.side });
  }
  return [...best.values()].sort((x, y) => x.d - y.d).slice(0, 6);
}
const steps = [];
for (let d = 0; d < total; d += STEP_M) steps.push(pointAt(d));
steps.push(pointAt(total));
const states = steps.map((s) => [...candidates(s), null]);
const emit = (s) => (s ? (s.d / SIGMA_M) ** 2 + (s.side ? SIDE_COST : 0) : (SNAP_M / SIGMA_M) ** 2);
let prevCost = states[0].map(emit);
const back = [];
for (let k = 1; k < states.length; k++) {
  const cost = [], bk = [];
  for (const s of states[k]) {
    let best = Infinity, arg = 0;
    states[k - 1].forEach((p, pi) => {
      const tr = !s && !p ? 0 : !s || !p ? TO_NONE : s.li === p.li ? 0 : connected(s.li, p.li) ? SWITCH : JUMP;
      if (prevCost[pi] + tr < best) { best = prevCost[pi] + tr; arg = pi; }
    });
    cost.push(best + emit(s));
    bk.push(arg);
  }
  prevCost = cost;
  back.push(bk);
}
const pick = new Array(states.length);
let si = prevCost.indexOf(Math.min(...prevCost));
for (let k = states.length - 1; k >= 0; k--) {
  pick[k] = states[k][si];
  if (k) si = back[k - 1][si];
}
// Runs of matched steps, each a line on OpenStreetMap's geometry: the chosen point per step, plus the lines' own
// vertices passed between two steps on the same line (so a bend is not cut).
const runs = [];
let run = null;
const nextMatched = (k) => { let j = k; while (j < pick.length && !pick[j]) j++; return j; };
for (let k = 0; k < pick.length; k++) {
  const s = pick[k];
  if (!s) {
    const j = nextMatched(k);
    if (run && j < pick.length && j - k <= BRIDGE_STEPS) { k = j - 1; continue; } // bridged: the next point joins this run
    run = null;
    continue;
  }
  if (!run) { run = [s.q]; runs.push(run); continue; }
  const prev = pick[k - 1];
  if (prev && prev.li === s.li) {
    const c = lines[s.li].c;
    const at = (q) => { let bi = 0, bd = Infinity; for (let i = 0; i + 1 < c.length; i++) { const { d, t } = proj(q, c[i], c[i + 1]); if (d < bd) { bd = d; bi = i + t; } } return bi; };
    const i0 = at(prev.q), i1 = at(s.q);
    for (let i = Math.floor(i0) + 1; i <= i1; i++) run.push(c[i]);
  }
  run.push(s.q);
}
// Drop points within SIMPLIFY_M of the straight line between their neighbours.
function simplify(c) {
  if (c.length < 3) return c;
  let maxD = 0, at = 0;
  for (let i = 1; i < c.length - 1; i++) { const { d } = proj(c[i], c[0], c.at(-1)); if (d > maxD) { maxD = d; at = i; } }
  return maxD <= SIMPLIFY_M ? [c[0], c.at(-1)] : [...simplify(c.slice(0, at + 1)).slice(0, -1), ...simplify(c.slice(at))];
}
const matched = pick.filter(Boolean).length;
const meanD = pick.filter(Boolean).reduce((n, s) => n + s.d, 0) / (matched || 1);
const sideSteps = pick.filter((s) => s?.side).length;

// ---- (3) Chains and sections ----
const chains = runs.map((c) => simplify(c.filter((p, i) => !i || dist(p, c[i - 1]) > 0.05))).filter((c) => c.length >= 2);
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const lengthOf = (c) => c.slice(1).reduce((s, p, i) => s + dist(c[i], p), 0);
const sections = [];
const chainIds = [];
for (const c of chains) {
  const len = lengthOf(c);
  const parts = Math.max(1, Math.round(len / SECTION_M));
  const step = len / parts;
  const first = sections.length;
  let cur = [c[0]], acc = 0, k = 1;
  for (let i = 0; i + 1 < c.length; i++) {
    let a = c[i];
    const b = c[i + 1];
    let seg = dist(a, b);
    while (k < parts && acc + seg >= k * step) {
      const t = (k * step - acc) / seg;
      const cut = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      cur.push(cut);
      sections.push(cur);
      cur = [cut];
      acc += dist(a, cut);
      seg = dist(cut, b);
      a = cut;
      k++;
    }
    cur.push(b);
    acc += seg;
  }
  sections.push(cur);
  chainIds.push([first, sections.length - first]);
}

// Sections inside a checkpoint (routes.js `checkpoints`, placed on TomTom's line): the fetcher gives them a second,
// wider pass onto TomTom's checkpoint carriageway (flowtiles.js CHECKPOINT_MATCH).
const alongOf = (p) => {
  let best = { d: Infinity, at: 0 };
  for (let i = 0; i + 1 < shape.length; i++) {
    const { d, t } = proj(p, shape[i], shape[i + 1]);
    if (d < best.d) best = { d, at: cum[i] + t * (cum[i + 1] - cum[i]) };
  }
  return best.at;
};
const spans = (ROUTES.find((r) => r.route_id === routeId)?.checkpoints || []).map((c) => {
  const a = alongOf([c.start.lat, c.start.lng]), b = alongOf([c.end.lat, c.end.lng]);
  return { name: c.name, from: Math.min(a, b), to: Math.max(a, b) };
});
const checkpointSections = [];
sections.forEach((c, i) => {
  const m = alongOf(c[Math.floor(c.length / 2)]);
  if (spans.some((z) => m >= z.from && m <= z.to)) checkpointSections.push(i);
});

const roads = [routeId];
const body = sections.map((c) => [0, c.map(([a, o]) => [r6(a), r6(o)])]);
const version = crypto.createHash('sha1').update(JSON.stringify([roads, body, chainIds, checkpointSections])).digest('hex').slice(0, 10);
const out = {
  about: `The roads the ${routeId} route drives (To Singapore at Woodlands), in its direction: an OpenStreetMap road `
    + 'network (OpenFreeMap tiles, © OpenStreetMap contributors, ODbL) following TomTom\'s route line. Built by '
    + 'scripts/build_route_roads.mjs. sections: [road index, [[lat, lng], ...]], a section id is its index; chains: '
    + '[first section id, count], sections that follow each other end to end with no fork between them; '
    + 'checkpoint_sections: the section ids inside a checkpoint.',
  version,
  direction: 'MY_TO_SG',
  roads,
  checkpoints: spans.map((z) => z.name),
  checkpoint_sections: checkpointSections,
  chains: chainIds,
  sections: body,
};
const json = JSON.stringify(out);
for (const p of ['services/gmapfetcher/approach-roads-my.json', 'hosting/linkpulse/data/approach-roads-my.json']) {
  fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true });
  fs.writeFileSync(p, json);
}
const km = sections.reduce((s, c) => s + lengthOf(c), 0) / 1000;
console.error(`${lines.length} OpenStreetMap lines; route ${Math.round(total)} m in ${steps.length} steps, ${matched} matched `
  + `(mean ${meanD.toFixed(1)} m from TomTom's line; ${sideSteps} on service/minor roads); version ${version}: `
  + `${chains.length} chains, ${sections.length} sections, ${km.toFixed(2)} km, ${(json.length / 1024).toFixed(0)} KB`);
const gaps = [];
for (let k = 0, g = null; k < pick.length; k++) {
  if (!pick[k]) { if (!g) { g = [k]; gaps.push(g); } g[1] = k; } else g = null;
}
for (const [a, b] of gaps) console.error(`  not matched: ${a * STEP_M}-${(b + 1) * STEP_M} m along the route, near ${steps[a].p.map((v) => v.toFixed(5))}`);
