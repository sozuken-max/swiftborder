// Build approach-roads.json: the approach roads to Woodlands Checkpoint as one connected OpenStreetMap road network
// (the lines LinkPulse's base map draws), in chains cut into sections of at most 100 m, each pointing the way
// traffic drives toward the checkpoint. LinkPulse draws every section (the base layer); gmapfetcher matches TomTom's
// flow tiles onto the chains every run and sends a speed per section (the traffic overlay).
//
// Run once, offline, and commit the result:
//   node scripts/build_approach_roads.mjs LTA_CRAWL.json[.gz] OFM_TILES_DIR
// writes services/gmapfetcher/approach-roads.json and the same file to hosting/linkpulse/data/.
//
// LTA_CRAWL: a saved LTA DataMall v4/TrafficSpeedBands crawl (pages {raw: {value: [link]}} or links). Used only to
//   place waypoints along each approach road, in its direction toward the checkpoint.
// OFM_TILES_DIR: OpenFreeMap vector tiles at zoom 14 over the area, named {z}_{x}_{y}.pbf, from the tile URL in
//   https://tiles.openfreemap.org/planet. Their `transportation` lines are OpenStreetMap's: one per carriageway,
//   `oneway` where traffic goes one way, ramps as `ramp`.
//
// How: (1) a directed road graph from those lines (motorway, trunk, primary, secondary, tertiary, ramps included); tiles
// share their margin vertices exactly, and a line a tile cut at its margin is joined to the neighbour's. (2) Each
// approach is waypoints about every WAYPOINT_M along its LTA links, routed hop by hop on the graph (shortest path,
// so the selection follows the network, junctions and ramps included, and never leaves a gap). (3) Each road is
// joined to the network it feeds. (4) The selected edges become chains (runs without a fork), cut into sections.
// Kept as .mjs outside services/gmapfetcher/: a .py file there made the buildpack build the fetcher as Python.

import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { decodeTile } from '../services/gmapfetcher/flowtiles.js';

// The trunk first: the other roads are joined onto what is already selected.
const ROADS = ['BUKIT TIMAH EXPRESSWAY', 'KRANJI EXPRESSWAY', 'SELETAR EXPRESSWAY', 'MANDAI ROAD', 'WOODLANDS ROAD',
  'TURF CLUB AVENUE', 'WOODLANDS CENTRE ROAD'];
// Woodlands Checkpoint's car arrival, the point every approach drives toward.
const CK = [1.4440, 103.7680];
// How much of each road: at peak the queues toward Woodlands reach a few km up the roads feeding the BKE, so the
// KJE, SLE and Mandai Road keep 4 km round their BKE junctions, and the BKE and Woodlands Road start just south of
// the KJE junction. The rest are kept whole.
const NEAR_KM = { 'KRANJI EXPRESSWAY': [[1.3907, 103.7659], 4], 'SELETAR EXPRESSWAY': [[1.4250, 103.7761], 4], 'MANDAI ROAD': [[1.4056, 103.7728], 4] };
const FROM_LAT = { 'BUKIT TIMAH EXPRESSWAY': 1.37, 'WOODLANDS ROAD': 1.37 };
// Where each road leads its traffic: a link counts when it ends nearer this point than it starts. The roads that
// feed the BKE lead to their BKE junction (both halves of Mandai Road head inward); the rest lead to the checkpoint.
const LEADS_TO = {
  'KRANJI EXPRESSWAY': [1.3907, 103.7659], 'SELETAR EXPRESSWAY': [1.4250, 103.7761], 'MANDAI ROAD': [1.4056, 103.7728],
  'TURF CLUB AVENUE': [1.4248, 103.7757],
};
// The fetcher's two zoom 11 flow tiles: nothing outside them can get a speed.
const TILES = { lngMin: 103.7109, lngMax: 103.8867, latMin: 1.2304, latMax: 1.5818 };
const CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']); // tertiary: some interchange ramps (KJE/BKE) connect through it
const WAYPOINT_M = 700;  // waypoints along each road about this far apart
const SNAP_M = 25;       // a waypoint snaps to a graph edge this close, heading its way (within SNAP_DEG)
const SNAP_DEG = 45;
const HOP_DETOUR = 2.5;  // a hop whose route is longer than this times the straight line (+300 m) is skipped
const JOIN_M = 2000;     // a road's last waypoint joins the network already selected within this route length
const JUNCTION_M = 500;  // a feeder road places no waypoint this close to its junction: LTA's links there fan out onto
                         // every ramp, so the router picks the ramp onto the selected road instead
const MIN_RUN_M = 300;   // shorter runs of LTA links are not routed (bits of junctions)
const HEAL_M = 10;       // a dead end this close to an edge heading its way (within HEAL_DEG) is joined to it
const HEAL_DEG = 40;     // (tile lines are simplified, so a ramp can stop short of the road it merges into)
const SECTION_M = 100;

const R = 6371000;
const xy = ([lat, lng]) => [((lng * Math.PI) / 180) * Math.cos((1.42 * Math.PI) / 180) * R, ((lat * Math.PI) / 180) * R];
const dist = (a, b) => { const A = xy(a), B = xy(b); return Math.hypot(A[0] - B[0], A[1] - B[1]); };
const unit = (a, b) => { const A = xy(a), B = xy(b), n = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1; return [(B[0] - A[0]) / n, (B[1] - A[1]) / n]; };
function proj(p, a, b) {
  const P = xy(p), A = xy(a), B = xy(b);
  const dx = B[0] - A[0], dy = B[1] - A[1], l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l2));
  return { d: Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy), t };
}
const cosOf = (deg) => Math.cos((deg * Math.PI) / 180);
const inTiles = ([lat, lng]) => lng > TILES.lngMin && lng < TILES.lngMax && lat > TILES.latMin && lat < TILES.latMax;

const [crawlPath, tilesDir] = process.argv.slice(2);
if (!crawlPath || !tilesDir) { console.error('usage: node scripts/build_approach_roads.mjs LTA_CRAWL.json[.gz] OFM_TILES_DIR'); process.exit(2); }

// ---- (1) The road graph ----
const V = new Map(); // key -> { p, out: Map(key -> length) }
const key = ([a, o]) => `${a.toFixed(6)},${o.toFixed(6)}`;
const vtx = (p) => { const k = key(p); if (!V.has(k)) V.set(k, { k, p, out: new Map(), in: new Set() }); return V.get(k); };
const addEdge = (a, b) => { const A = vtx(a), B = vtx(b); if (A === B) return; A.out.set(B.k, dist(A.p, B.p)); B.in.add(A.k); };
for (const f of fs.readdirSync(tilesDir).filter((n) => n.endsWith('.pbf')).sort()) {
  const [z, x, y] = f.slice(0, -4).split('_').map(Number);
  for (const g of decodeTile(new Uint8Array(fs.readFileSync(`${tilesDir}/${f}`)), z, x, y, { clip: false })) {
    if (g.layer !== 'transportation' || !CLASSES.has(g.props.class)) continue;
    const one = g.props.oneway === 1 ? 1 : g.props.oneway === -1 ? -1 : 0;
    for (let i = 0; i + 1 < g.c.length; i++) {
      if (one >= 0) addEdge(g.c[i], g.c[i + 1]);
      if (one <= 0) addEdge(g.c[i + 1], g.c[i]);
    }
  }
}
// Edges as a list, with a grid for nearest-edge look-ups.
const cell = 0.002;
let grid;
function indexEdges() {
  grid = new Map();
  for (const A of V.values()) for (const bk of A.out.keys()) {
    const B = V.get(bk), e = { a: A, b: B };
    const i0 = Math.floor(Math.min(A.p[0], B.p[0]) / cell), i1 = Math.floor(Math.max(A.p[0], B.p[0]) / cell);
    const j0 = Math.floor(Math.min(A.p[1], B.p[1]) / cell), j1 = Math.floor(Math.max(A.p[1], B.p[1]) / cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const k = `${i},${j}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(e); }
  }
}
const near = (p) => {
  const i = Math.floor(p[0] / cell), j = Math.floor(p[1] / cell), out = [];
  for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) out.push(...(grid.get(`${a},${b}`) || []));
  return out;
};
indexEdges();
// A tile cuts a long line at its margin, and its neighbour cuts the same line at its own margin: two pieces that
// overlap but share no vertex. And tile lines are simplified, so a ramp can stop a few metres short of the road
// it merges into. Join each dead end to the nearest edge heading its way.
let healed = 0;
for (const A of [...V.values()]) {
  const deadOut = A.out.size === 0, deadIn = A.in.size === 0;
  if (!deadOut && !deadIn) continue;
  const dir = deadOut ? [...A.in].map((k) => unit(V.get(k).p, A.p))[0] : [...A.out.keys()].map((k) => unit(A.p, V.get(k).p))[0];
  if (!dir) continue;
  let best = HEAL_M, hit = null;
  for (const e of near(A.p)) {
    if (e.a === A || e.b === A) continue;
    const u = unit(e.a.p, e.b.p);
    if (u[0] * dir[0] + u[1] * dir[1] < cosOf(HEAL_DEG)) continue;
    const { d } = proj(A.p, e.a.p, e.b.p);
    if (d <= best) { best = d; hit = e; }
  }
  if (hit) { if (deadOut) addEdge(A.p, hit.b.p); else addEdge(hit.a.p, A.p); healed++; }
}
indexEdges();

// ---- (2) Waypoints from LTA, routed on the graph ----
const raw = JSON.parse((crawlPath.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(crawlPath)) : fs.readFileSync(crawlPath)).toString());
const ltaLinks = raw.length && raw[0].raw ? raw.flatMap((p) => p.raw.value) : raw;
const byRoad = Object.fromEntries(ROADS.map((r) => [r, []]));
for (const v of ltaLinks) {
  const road = v.RoadName;
  if (!byRoad[road] || v.RoadCategory === '6') continue; // waypoints on main carriageways, not slip roads
  const a = [+v.StartLat, +v.StartLon], b = [+v.EndLat, +v.EndLon];
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (NEAR_KM[road] && dist(mid, NEAR_KM[road][0]) > NEAR_KM[road][1] * 1000) continue;
  if (FROM_LAT[road] && Math.min(a[0], b[0]) < FROM_LAT[road]) continue;
  const to = LEADS_TO[road] || CK;
  if (!(dist(b, to) < dist(a, to)) || dist(a, b) < 5 || !inTiles(a) || !inTiles(b)) continue;
  if (LEADS_TO[road] && dist(mid, to) < JUNCTION_M) continue;
  byRoad[road].push({ a, b, mid, u: unit(a, b), len: dist(a, b) });
}
// A road's links in order: LTA links meet end to start, so follow them into runs. Ordering by distance to the
// checkpoint instead mixed the two halves of a road that crosses the BKE (Mandai Road), and the router looped.
function runsOf(links) {
  const k = (p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
  const from = new Map();
  for (const l of links) { const s = k(l.a); if (!from.has(s)) from.set(s, []); from.get(s).push(l); }
  const ends = new Set(links.map((l) => k(l.b)));
  const used = new Set();
  const out = [];
  const follow = (l) => {
    const run = [];
    while (l && !used.has(l)) {
      used.add(l);
      run.push(l);
      const nx = (from.get(k(l.b)) || []).filter((m) => !used.has(m));
      l = nx.sort((x, y) => (y.u[0] * l.u[0] + y.u[1] * l.u[1]) - (x.u[0] * l.u[0] + x.u[1] * l.u[1]))[0];
    }
    return run;
  };
  for (const l of links) if (!ends.has(k(l.a))) out.push(follow(l));
  for (const l of links) if (!used.has(l)) out.push(follow(l));
  return out.map((run) => ({ run, len: run.reduce((s, l) => s + l.len, 0) })).filter((r) => r.len >= MIN_RUN_M).sort((x, y) => y.len - x.len);
}
// Snap a point to the downstream end of the nearest edge heading its way.
function snap(p, u) {
  let best = SNAP_M, hit = null;
  for (const e of near(p)) {
    const eu = unit(e.a.p, e.b.p);
    if (eu[0] * u[0] + eu[1] * u[1] < cosOf(SNAP_DEG)) continue;
    const { d } = proj(p, e.a.p, e.b.p);
    if (d <= best) { best = d; hit = e.b; }
  }
  return hit;
}
// Shortest route from `from` to any vertex in `to` (a Set of keys), up to `maxM`; null if none.
function route(from, to, maxM) {
  const D = new Map([[from.k, 0]]), prev = new Map(), done = new Set();
  const heap = [[0, from.k]];
  while (heap.length) {
    heap.sort((x, y) => x[0] - y[0]);
    const [d, k] = heap.shift();
    if (done.has(k)) continue;
    done.add(k);
    if (to.has(k) && k !== from.k) { const path = [k]; while (prev.has(path[0])) path.unshift(prev.get(path[0])); return { path, d }; }
    if (d > maxM) return null;
    for (const [nk, w] of V.get(k).out) {
      const nd = d + w;
      if (nd < (D.get(nk) ?? Infinity)) { D.set(nk, nd); prev.set(nk, k); heap.push([nd, nk]); }
    }
  }
  return null;
}
const chosen = new Map(); // "a|b" -> road
const chosenV = new Set();
const take = (path, road) => {
  for (let i = 0; i + 1 < path.length; i++) { const e = `${path[i]}|${path[i + 1]}`; if (!chosen.has(e)) chosen.set(e, road); chosenV.add(path[i]); chosenV.add(path[i + 1]); }
};
const report = [];
const ckV = snap(CK, unit([1.4400, 103.7684], CK)) || [...V.values()].sort((x, y) => dist(x.p, CK) - dist(y.p, CK))[0];
for (const road of ROADS) for (const [ri, { run }] of runsOf(byRoad[road]).entries()) {
  // Waypoints about every WAYPOINT_M along the run, its first and last link included.
  const pts = [];
  let acc = 0, next = 0;
  for (const l of run) { if (acc >= next) { pts.push(l); next = acc + WAYPOINT_M; } acc += l.len; }
  if (pts.at(-1) !== run.at(-1)) pts.push(run.at(-1));
  const vs = pts.map((l) => snap(l.mid, l.u)).filter(Boolean);
  if (vs.length < 2) { report.push(`${road} run ${ri + 1}: fewer than 2 waypoints on the graph`); continue; }
  // Hop by hop. Near an interchange a waypoint can snap onto a ramp going elsewhere, so a hop with no short route
  // is retried past that waypoint to the next one.
  let skipped = 0;
  let last = vs[0];
  for (let i = 0; i + 1 < vs.length; i++) {
    let done = false;
    for (let j = i + 1; j < Math.min(vs.length, i + 3) && !done; j++) {
      if (vs[j] === last) { done = true; i = j - 1; break; }
      const r = route(last, new Set([vs[j].k]), HOP_DETOUR * dist(last.p, vs[j].p) + 300);
      if (r) { take(r.path, road); last = vs[j]; i = j - 1; done = true; }
    }
    if (!done) skipped++;
  }
  // Join the road's last reached waypoint to what is already selected (the trunk, for the roads that feed it), or
  // to the checkpoint; the router picks the ramp.
  const onNet = chosenV.has(last.k) && [...(chosen.keys())].some((e) => e.startsWith(`${last.k}|`) && chosen.get(e) !== road);
  const target = chosenV.size && road !== ROADS[0] ? new Set([...chosenV].filter((k) => k !== last.k)) : new Set([ckV.k]);
  const j = onNet ? null : route(last, target, road === ROADS[0] ? 1500 : JOIN_M);
  if (j) take(j.path, road);
  report.push(`${road} run ${ri + 1}: ${vs.length}/${pts.length} waypoints, ${skipped} skipped, ${onNet ? 'ends on the network' : j ? `joined (${Math.round(j.d)} m)` : 'not joined'}`);
}

// ---- (3) Chains and sections ----
const outSel = new Map(), inSel = new Map();
for (const e of chosen.keys()) {
  const [a, b] = e.split('|');
  if (!outSel.has(a)) outSel.set(a, []); outSel.get(a).push(b);
  if (!inSel.has(b)) inSel.set(b, []); inSel.get(b).push(a);
}
const deg = (m, k) => (m.get(k) || []).length;
const used = new Set();
const chains = [];
const walk = (a, b) => {
  const ks = [a, b];
  used.add(`${a}|${b}`);
  let cur = b;
  while (deg(outSel, cur) === 1 && deg(inSel, cur) === 1) {
    const nx = outSel.get(cur)[0];
    if (used.has(`${cur}|${nx}`)) break;
    used.add(`${cur}|${nx}`);
    ks.push(nx);
    cur = nx;
  }
  return ks;
};
for (const e of chosen.keys()) {
  const [a] = e.split('|');
  if (deg(outSel, a) === 1 && deg(inSel, a) === 1) continue; // starts only at forks, merges and ends
  if (!used.has(e)) chains.push({ road: chosen.get(e), ks: walk(...e.split('|')) });
}
// Edges left over form closed loops (roundabouts the routes clipped): not drawn, as they lead nowhere.
const r6 = (v) => Math.round(v * 1e6) / 1e6;
const lengthOf = (c) => c.slice(1).reduce((s, p, i) => s + dist(c[i], p), 0);
const sections = [];
const chainIds = [];
for (const ch of chains) {
  const c = ch.ks.map((k) => V.get(k).p);
  if (ch.ks[0] === ch.ks.at(-1)) continue; // a closed loop (a roundabout the routes clipped) leads nowhere
  const total = lengthOf(c);
  const parts = Math.max(1, Math.round(total / SECTION_M));
  const step = total / parts;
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
      sections.push({ road: ch.road, c: cur });
      cur = [cut];
      acc += dist(a, cut);
      seg = dist(cut, b);
      a = cut;
      k++;
    }
    cur.push(b);
    acc += seg;
  }
  sections.push({ road: ch.road, c: cur });
  chainIds.push([first, sections.length - first]);
}

const roads = ROADS.filter((r) => sections.some((s) => s.road === r));
const body = sections.map((s) => [roads.indexOf(s.road), s.c.map(([a, o]) => [r6(a), r6(o)])]);
const version = crypto.createHash('sha1').update(JSON.stringify([roads, body, chainIds])).digest('hex').slice(0, 10);
const out = {
  about: 'Approach roads to Woodlands Checkpoint, toward the checkpoint only: one connected OpenStreetMap road network '
    + '(OpenFreeMap tiles, © OpenStreetMap contributors, ODbL), waypoints placed from LTA DataMall TrafficSpeedBands. '
    + 'Built by scripts/build_approach_roads.mjs. sections: [road index, [[lat, lng], ...]], a section id is its index; '
    + 'chains: [first section id, count], sections that follow each other end to end with no fork between them.',
  version,
  checkpoint: CK,
  roads,
  chains: chainIds,
  sections: body,
};
const json = JSON.stringify(out);
for (const p of ['services/gmapfetcher/approach-roads.json', 'hosting/linkpulse/data/approach-roads.json']) {
  fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true });
  fs.writeFileSync(p, json);
}
const km = {};
for (const s of sections) km[s.road] = (km[s.road] || 0) + lengthOf(s.c) / 1000;
console.error(`graph: ${V.size} vertices, ${healed} margin cuts joined; version ${version}: ${chains.length} chains, ${sections.length} sections, ${(json.length / 1024).toFixed(0)} KB`);
for (const line of report) console.error(`  ${line}`);
for (const r of roads) console.error(`  ${r}: ${km[r].toFixed(1)} km`);
