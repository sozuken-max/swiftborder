// LinkPulse's road network To Johor (1.22.0): every road whose traffic flows into the BKE toward Woodlands
// Checkpoint, drawn on TomTom's own flow-tile lines, the way Google Maps' traffic layer draws a road. Pure helpers;
// no network or client imports, so tests run without npm install.
//
// Why: approach-roads.json is a hand-picked list of 7 roads (OpenStreetMap lines) that the zoom 11 tiles are matched
// onto. Roads not on the list are never drawn, zoom 11 drops or simplifies ramps, and each 100 m section takes the
// road type of whatever tile line it matched, so neighbouring sections can change colour. Here nothing is named and
// nothing is matched: the lines are the tiles' own, and a road is in because it is connected.
//
// How:
//   1. The spine: the BKE toward the checkpoint (approach-roads.json's BUKIT TIMAH EXPRESSWAY chains, which already
//      run from just south of the KJE to the checkpoint). Tile lines that run along it, the same way, are "main".
//   2. A reverse search over the tile lines: a line joins the spine when its end lies on the spine heading the
//      spine's way; any line joins a line already reached when its end lies on that line heading a compatible way.
//      Each line's distance is the driving distance from its end to the spine. Lines are kept up to `reachM` (2 km)
//      upstream, the one crossing the limit trimmed at it.
//   3. Only the road types up to `maxRoadType` (Major local road) take part; local streets and car parks do not.
//
// Assumption, as in approachSpeeds: a tile line's point order is its direction of travel. A two-way road with
// traffic_road_coverage "one_side" comes as two copies of one line, one per direction; LinkPulse offsets those to
// the left of travel (Singapore drives on the left), so both show.

import { ROAD_TYPES, roadTypeCode } from './flowtiles.js';

export const NETWORK = {
  zoom: 13,
  styles: ['absolute', 'relative'],
  reachM: 2000,        // how far up each road feeding the spine is drawn, by road
  maxRoadType: 5,      // ROAD_TYPES index: Motorway ... Major local road; Local road and below are left out
  spineRoad: 'BUKIT TIMAH EXPRESSWAY',
  mainM: 25,           // a tile line within this of the spine, heading its way, is the spine itself
  spineM: 30,          // a line ending this close to the spine, heading its way, joins it
  joinM: 12,           // a line ending this close to another line joins it
  marginM: 300,        // tiles cover the spine plus reachM plus this
};

const R = 6371000;
const LAT0 = 1.4;
const KX = (Math.PI / 180) * Math.cos((LAT0 * Math.PI) / 180) * R;
const KY = (Math.PI / 180) * R;
const toXY = ([lat, lng]) => [lng * KX, lat * KY];

// The spine as polylines of [lat, lng] in travel order, from approach-roads.json.
export function spineLines(shapes, road = NETWORK.spineRoad) {
  const r = shapes.roads.indexOf(road);
  if (r < 0) throw new Error(`no ${road} in the approach roads`);
  const out = [];
  for (const [first, count] of shapes.chains) {
    const secs = shapes.sections.slice(first, first + count);
    if (!secs.every(([ri]) => ri === r)) continue;
    const c = [];
    secs.forEach(([, pts], k) => c.push(...pts.slice(k ? 1 : 0)));
    out.push(c);
  }
  return out;
}

// [x, y] tile of a point at zoom z.
export function tileOf([lat, lng], z) {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const s = Math.sin((lat * Math.PI) / 180);
  const y = Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
  return [x, y];
}

// The tiles at zoom z that hold every point within bufferM of the lines: each point of the lines every 100 m, as a
// square of bufferM round it. Sorted by x, then y.
export function tilesFor(lines, bufferM, z) {
  const dLat = bufferM / KY;
  const dLng = bufferM / KX;
  const set = new Map();
  const add = (lat, lng) => {
    const [x0, y0] = tileOf([lat + dLat, lng - dLng], z);
    const [x1, y1] = tileOf([lat - dLat, lng + dLng], z);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) set.set(`${x},${y}`, [x, y]);
  };
  for (const c of lines) {
    for (let i = 0; i + 1 < c.length; i++) {
      const steps = Math.max(1, Math.ceil(Math.hypot((c[i + 1][0] - c[i][0]) * KY, (c[i + 1][1] - c[i][1]) * KX) / 100));
      for (let k = 0; k <= steps; k++) add(c[i][0] + ((c[i + 1][0] - c[i][0]) * k) / steps, c[i][1] + ((c[i + 1][1] - c[i][1]) * k) / steps);
    }
  }
  return [...set.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

// A polyline in metres with its cumulative lengths.
function measure(c) {
  const P = c.map(toXY);
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  return { P, cum, len: cum.at(-1) };
}

// The nearest point of a polyline to p: { d, s (metres from its start), ux, uy (unit heading there) }.
function nearest(m, p, i0 = 0, i1 = m.P.length - 1) {
  let best = null;
  for (let i = i0; i < i1; i++) {
    const A = m.P[i];
    const B = m.P[i + 1];
    const dx = B[0] - A[0];
    const dy = B[1] - A[1];
    const l = Math.hypot(dx, dy);
    if (l < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / (l * l)));
    const d = Math.hypot(p[0] - A[0] - t * dx, p[1] - A[1] - t * dy);
    if (!best || d < best.d) best = { d, s: m.cum[i] + t * l, ux: dx / l, uy: dy / l };
  }
  return best;
}

// Unit heading of a polyline's last metres (its last segment longer than 1 m).
function endHeading(m) {
  for (let i = m.P.length - 1; i > 0; i--) {
    const dx = m.P[i][0] - m.P[i - 1][0];
    const dy = m.P[i][1] - m.P[i - 1][1];
    const l = Math.hypot(dx, dy);
    if (l > 1) return [dx / l, dy / l];
  }
  return null;
}

// The point at distance s along a polyline, as [lat, lng], and the index of the segment it is on.
function pointAt(c, m, s) {
  let i = 1;
  while (i < m.cum.length - 1 && m.cum[i] < s) i++;
  const l = m.cum[i] - m.cum[i - 1] || 1;
  const u = Math.min(1, Math.max(0, (s - m.cum[i - 1]) / l));
  return { p: [c[i - 1][0] + u * (c[i][0] - c[i - 1][0]), c[i - 1][1] + u * (c[i][1] - c[i - 1][1])], i };
}

// A grid of cells `cell` metres wide, for points and segments.
function grid(cell) {
  const g = new Map();
  const k = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  return {
    addPoint(p, v) { const key = k(p[0], p[1]); if (!g.has(key)) g.set(key, []); g.get(key).push(v); },
    addSeg(A, B, v, pad) {
      const x0 = Math.floor((Math.min(A[0], B[0]) - pad) / cell);
      const x1 = Math.floor((Math.max(A[0], B[0]) + pad) / cell);
      const y0 = Math.floor((Math.min(A[1], B[1]) - pad) / cell);
      const y1 = Math.floor((Math.max(A[1], B[1]) + pad) / cell);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const key = `${x},${y}`;
        if (!g.has(key)) g.set(key, []);
        g.get(key).push(v);
      }
    },
    at(p) { return g.get(k(p[0], p[1])) || []; },
  };
}

// A minimal binary heap on [key, value].
function heap() {
  const a = [];
  return {
    get size() { return a.length; },
    push(k, v) {
      a.push([k, v]);
      let i = a.length - 1;
      while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
    },
    pop() {
      const top = a[0];
      const last = a.pop();
      if (a.length) {
        a[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1; const r = l + 1; let m = i;
          if (l < a.length && a[l][0] < a[m][0]) m = l;
          if (r < a.length && a[r][0] < a[m][0]) m = r;
          if (m === i) break;
          [a[m], a[i]] = [a[i], a[m]];
          i = m;
        }
      }
      return top;
    },
  };
}

// The network from one style's tile features (decodeTile) and the spine (spineLines). Returns
// [{ c: [[lat, lng], ...] in travel order, fi: feature index, main: bool, d: metres from the line's end to the spine,
//   kmh, closed, rt (ROAD_TYPES index), one (one_side) }].
// `features` should be the absolute style's, so `kmh` is km/h; relative shares are joined on after (joinShares).
export function feederNetwork(features, spine, opts = {}) {
  const o = { ...NETWORK, ...opts };
  const lines = [];
  features.forEach((f, fi) => {
    if (f.c.length < 2) return;
    const rt = roadTypeCode(f.props.road_type);
    if (rt == null || rt > o.maxRoadType) return;
    const m = measure(f.c);
    if (m.len < 1) return;
    lines.push({ fi, f, m, rt, h: endHeading(m) });
  });

  // Spine: segments in a grid, for "is this point on the spine, heading its way".
  const spines = spine.map(measure);
  const sg = grid(100);
  spines.forEach((m, si) => { for (let i = 0; i + 1 < m.P.length; i++) sg.addSeg(m.P[i], m.P[i + 1], [si, i], o.spineM); });
  const onSpine = (p, maxD) => {
    let best = null;
    for (const [si, i] of sg.at(p)) {
      const n = nearest(spines[si], p, i, i + 1);
      if (n && n.d <= maxD && (!best || n.d < best.d)) best = n;
    }
    return best;
  };

  // Main: the line's points at a quarter, half and three quarters are on the spine, heading its way.
  for (const L of lines) {
    L.main = [0.25, 0.5, 0.75].every((q) => {
      const s = q * L.m.len;
      let i = 1;
      while (i < L.m.cum.length - 1 && L.m.cum[i] < s) i++;
      const A = L.m.P[i - 1];
      const B = L.m.P[i];
      const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
      const u = (s - L.m.cum[i - 1]) / l;
      const n = onSpine([A[0] + u * (B[0] - A[0]), A[1] + u * (B[1] - A[1])], o.mainM);
      return n && ((B[0] - A[0]) / l) * n.ux + ((B[1] - A[1]) / l) * n.uy > 0.8;
    });
  }

  // Line ends in a grid, for "which lines end on this one".
  const eg = grid(100);
  lines.forEach((L, li) => eg.addPoint(L.m.P.at(-1), li));

  // Distance from each line's end to the spine, by driving. Main lines are the spine: 0 all along.
  const best = new Array(lines.length).fill(Infinity);
  const q = heap();
  lines.forEach((L, li) => {
    if (L.main) { best[li] = 0; q.push(0, li); return; }
    const n = L.h && onSpine(L.m.P.at(-1), o.spineM);
    if (n && L.h[0] * n.ux + L.h[1] * n.uy > 0.5) { best[li] = 0; q.push(0, li); }
  });
  const done = new Set();
  while (q.size) {
    const [d, mi] = q.pop();
    if (done.has(mi) || d > best[mi]) continue;
    done.add(mi);
    const M = lines[mi];
    // A motorway (or the spine) is joined only at a shallow angle, as a slip road merges; any other road also at a
    // junction. The opposite carriageway never qualifies.
    const minDot = M.main || M.rt === 0 ? 0.5 : -0.5;
    const seen = new Set();
    for (let i = 0; i + 1 < M.m.P.length; i++) {
      const A = M.m.P[i];
      const B = M.m.P[i + 1];
      const cells = new Set();
      const steps = Math.max(1, Math.ceil(Math.hypot(B[0] - A[0], B[1] - A[1]) / 50));
      for (let k = 0; k <= steps; k++) {
        const x = A[0] + ((B[0] - A[0]) * k) / steps;
        const y = A[1] + ((B[1] - A[1]) * k) / steps;
        for (const dx of [-o.joinM, 0, o.joinM]) for (const dy of [-o.joinM, 0, o.joinM]) cells.add(`${Math.floor((x + dx) / 100)},${Math.floor((y + dy) / 100)}`);
      }
      for (const key of cells) {
        const [cx, cy] = key.split(',').map(Number);
        for (const li of eg.at([cx * 100 + 1, cy * 100 + 1])) {
          if (li === mi || seen.has(li) || done.has(li)) continue;
          const L = lines[li];
          if (!L.h) continue;
          const n = nearest(M.m, L.m.P.at(-1));
          if (!n || n.d > o.joinM) continue;
          seen.add(li);
          if (L.h[0] * n.ux + L.h[1] * n.uy <= minDot) continue;
          const at = M.main ? 0 : d + (M.m.len - n.s);
          if (at < o.reachM && at < best[li]) { best[li] = at; q.push(at, li); }
        }
      }
    }
  }

  const out = [];
  lines.forEach((L, li) => {
    const d = best[li];
    if (!Number.isFinite(d) || d >= o.reachM) return;
    let c = L.f.c;
    if (!L.main && L.m.len > o.reachM - d) {
      // Keep the last (reachM - d) metres: from the point at that distance before the end.
      const { p, i } = pointAt(c, L.m, L.m.len - (o.reachM - d));
      c = [p, ...c.slice(i)];
    }
    const kmh = L.f.props.traffic_level;
    out.push({
      c, fi: L.fi, main: L.main, d: Math.round(d),
      kmh: typeof kmh === 'number' ? kmh : null,
      closed: L.f.props.road_closure === true,
      rt: L.rt,
      one: L.f.props.traffic_road_coverage === 'one_side',
    });
  });
  return out;
}

// The relative style's share for each network line. The two styles are the same lines in the same tiles, so a line
// is found by its exact points first; failing that, the relative line whose middle is within 5 m of the absolute
// line's middle, heading the same way. Returns the shares (0-1, `level`ed) by the line's feature index.
export function joinShares(network, absFeatures, relFeatures, { level = (v) => v } = {}) {
  const keyOf = (c) => c.map(([a, b]) => `${a.toFixed(6)},${b.toFixed(6)}`).join(';');
  const exact = new Map();
  const mids = grid(50);
  relFeatures.forEach((f) => {
    if (typeof f.props.traffic_level !== 'number' || f.c.length < 2) return;
    exact.set(keyOf(f.c), f.props.traffic_level);
    const m = measure(f.c);
    const s = m.len / 2;
    let i = 1;
    while (i < m.cum.length - 1 && m.cum[i] < s) i++;
    const A = m.P[i - 1];
    const B = m.P[i];
    const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
    const u = (s - m.cum[i - 1]) / l;
    mids.addPoint([A[0] + u * (B[0] - A[0]), A[1] + u * (B[1] - A[1])], { v: f.props.traffic_level, ux: (B[0] - A[0]) / l, uy: (B[1] - A[1]) / l, p: [A[0] + u * (B[0] - A[0]), A[1] + u * (B[1] - A[1])] });
  });
  const out = new Map();
  for (const n of network) {
    const f = absFeatures[n.fi];
    let v = exact.get(keyOf(f.c));
    if (v == null) {
      const m = measure(f.c);
      const s = m.len / 2;
      let i = 1;
      while (i < m.cum.length - 1 && m.cum[i] < s) i++;
      const A = m.P[i - 1];
      const B = m.P[i];
      const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
      const u = (s - m.cum[i - 1]) / l;
      const p = [A[0] + u * (B[0] - A[0]), A[1] + u * (B[1] - A[1])];
      let bestD = 5;
      for (const dx of [-50, 0, 50]) for (const dy of [-50, 0, 50]) {
        for (const r of mids.at([p[0] + dx, p[1] + dy])) {
          const dd = Math.hypot(r.p[0] - p[0], r.p[1] - p[1]);
          if (dd <= bestD && r.ux * ((B[0] - A[0]) / l) + r.uy * ((B[1] - A[1]) / l) > 0.9) { bestD = dd; v = r.v; }
        }
      }
    }
    if (v != null) out.set(n.fi, level(v));
  }
  return out;
}

const r5 = (v) => Math.round(v * 1e5) / 1e5;

// The network as the approaches file's `network` (LinkPulse draws it To Johor in place of the approach roads):
// rows of [points as [lat, lng] to 5 decimals (about 1 m), km/h, share or null, closed 0/1, road type, one_side 0/1,
// main 0/1]. `road_types` in the same file names the road types.
export function buildNetwork(network, shares, { reachM = NETWORK.reachM, zoom = NETWORK.zoom, tilesOk, tilesAsked, relativeOk = 0 } = {}) {
  return {
    direction: 'SG_TO_MY',
    spine: NETWORK.spineRoad,
    reach_m: reachM,
    tiles: { zoom, ok: tilesOk, asked: tilesAsked, relative_ok: relativeOk },
    row_format: ['points', 'kmh', 'share', 'closed', 'road_type', 'one_side', 'main'],
    rows: network.map((n) => [
      n.c.map(([a, b]) => [r5(a), r5(b)]),
      n.kmh == null ? null : Math.round(n.kmh),
      shares.has(n.fi) ? shares.get(n.fi) : null,
      n.closed ? 1 : 0,
      n.rt,
      n.one ? 1 : 0,
      n.main ? 1 : 0,
    ]),
  };
}

export { ROAD_TYPES };
