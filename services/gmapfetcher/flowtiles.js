// TomTom Traffic Flow vector tiles: URL, decoding and the approach roads. Pure helpers; no network or client
// imports, so tests run without npm install.
//
// A vector flow tile (Traffic API v4, `tile/flow/{style}/{z}/{x}/{y}.pbf`) is a Mapbox Vector Tile with one
// layer, "Traffic flow": every road TomTom covers in the tile, each direction of a two-way road as its own line
// (`traffic_road_coverage` "one_side"), with `road_type`, `traffic_level` and, only when closed, `road_closure`.
// In the `absolute` style traffic_level is km/h. In the `relative` style it is the speed as a share of the road's
// free-flow speed, 0 to 1: how traffic compares with normal, which is what Google Maps' traffic colours show
// (green, orange, red, dark red). Since 1.20.0 LinkPulse colours the Woodlands roads by the relative share, so they
// read like the map users compare them with; km/h stays in the file. Tiles are their own TomTom product with their
// own monthly allowance (200,000 free on 2026-12-11), apart from the Routing calls (20,000) the routes use: 4 tiles
// a run (2 per style) every 10 minutes is about 17,300 a month.

export const FLOW_TILE_URL = 'https://api.tomtom.com/traffic/map/4/tile/flow';

// The zoom 11 tiles that hold every approach road (approach-roads.json: the BKE from just south of the KJE, the
// KJE, SLE and Mandai Road within 4 km of the BKE, Woodlands Road, Woodlands Centre Road, Turf Club Avenue). Two, because every
// zoom from 0 to 10 has a tile edge at latitude 1.4061, between the KJE junction and Mandai Road; zoom 12 needs 2
// too, zoom 13 6. One zoom 9 tile holds the area but lost the KJE and most of the BKE on 2026-12-12 (one tile unit
// is about 19 m, the gap between carriageways). Zoom 11 and 13 agreed at 107 of 130 points on 2026-12-11.
// The Woodlands routes lie inside the same two tiles, so one fetch per style serves both. Tuas (1613/1016) is not
// fetched: its colours stay on km/h.
// levelStep (1.22.0): TomTom's `trafficLevelStep` per style, the smallest difference between traffic_level values.
// Left out, absolute tiles come in steps of 5 km/h (0, 3, 5, 10, 15 ...; not in TomTom's docs, seen on 15 Dec 2026:
// 23 distinct values in tile 1614/1015, 95 with a step of 1). Relative tiles are not stepped by default (0.023,
// 0.078 ...), so they are asked for as they are.
export const APPROACH_TILES = {
  style: 'absolute',
  styles: ['absolute', 'relative'],
  zoom: 11,
  xy: [[1614, 1015], [1614, 1016]],
  levelStep: { absolute: 1 },
};

// A relative traffic_level as a share, 3 decimals (as TomTom sends it; 2 until 1.23.0), within 0-1. At crawling
// speeds the normal speed worked out from it (km/h / share) needs the third: 3 km/h at 0.10 is 30 km/h, at 0.105 29.
export const relativeLevel = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;

// Relative tiles whose levels are not shares (any over 1.5) are refused rather than drawn wrong: the website then
// falls back to the km/h colours. Returns an error string, or null when the features look like shares.
export function checkRelative(features) {
  let max = -Infinity;
  for (const f of features) if (typeof f.props.traffic_level === 'number') max = Math.max(max, f.props.traffic_level);
  if (max === -Infinity) return 'relative tiles have no traffic_level';
  return max > 1.5 ? `relative traffic_level up to ${max}, not a share of free flow` : null;
}

// TomTom's road_type values, by index: the feeds send a road's index here, not its name (1.21.0), so LinkPulse can
// tell a motorway from the roads to the border (its colour rules differ by road class: config.js TRAFFIC.classes).
// The first six are the ones in the Woodlands tiles on 14 Dec 2026; the rest are TomTom's other documented types.
// Append only, never reorder: older readings keep their indexes. A type not listed is sent as null.
export const ROAD_TYPES = ['Motorway', 'International road', 'Major road', 'Secondary road', 'Connecting road',
  'Major local road', 'Local road', 'Minor local road', 'Non public road', 'Parking road'];
export const roadTypeCode = (t) => {
  const i = ROAD_TYPES.indexOf(t);
  return i < 0 ? null : i;
};

// `step`: TomTom's trafficLevelStep, left out when null.
export function flowTileUrl(style, z, x, y, key, step = null) {
  const s = step != null ? `&trafficLevelStep=${step}` : '';
  return `${FLOW_TILE_URL}/${style}/${z}/${x}/${y}.pbf?key=${encodeURIComponent(key)}${s}`;
}

// ---- Protocol buffers, just what a vector tile uses ----

function reader(buf) {
  let pos = 0;
  const varint = () => {
    let v = 0;
    let mul = 1;
    for (;;) {
      if (pos >= buf.length) throw new Error('truncated varint');
      const b = buf[pos++];
      v += (b & 0x7f) * mul;
      if (b < 0x80) return v;
      mul *= 128;
    }
  };
  const bytes = () => {
    const n = varint();
    if (pos + n > buf.length) throw new Error('truncated field');
    const out = buf.subarray(pos, pos + n);
    pos += n;
    return out;
  };
  const skip = (wire) => {
    if (wire === 0) varint();
    else if (wire === 1) pos += 8;
    else if (wire === 2) bytes();
    else if (wire === 5) pos += 4;
    else throw new Error(`unsupported wire type ${wire}`);
  };
  // Yields [field, wire] for each key; the caller reads or skips the value.
  function* fields() {
    while (pos < buf.length) {
      const k = varint();
      yield [Math.floor(k / 8), k & 7];
    }
  }
  return { varint, bytes, skip, fields, view: () => new DataView(buf.buffer, buf.byteOffset + pos, buf.length - pos), advance: (n) => { pos += n; }, pos: () => pos };
}

const zigzag = (n) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

function packed(buf) {
  const r = reader(buf);
  const out = [];
  while (r.pos() < buf.length) out.push(r.varint());
  return out;
}

function decodeValue(buf) {
  const r = reader(buf);
  for (const [f, w] of r.fields()) {
    if (f === 1 && w === 2) return new TextDecoder().decode(r.bytes());
    if (f === 2 && w === 5) { const v = r.view().getFloat32(0, true); r.advance(4); return v; }
    if (f === 3 && w === 1) { const v = r.view().getFloat64(0, true); r.advance(8); return v; }
    if ((f === 4 || f === 5) && w === 0) return r.varint();
    if (f === 6 && w === 0) return zigzag(r.varint());
    if (f === 7 && w === 0) return r.varint() !== 0;
    r.skip(w);
  }
  return null;
}

// Tile pixel (px, py) to [lat, lng]; py counts down from the tile's top edge, as the format defines.
function toLatLng(z, x, y, extent, px, py) {
  const n = 2 ** z;
  const lng = ((x + px / extent) / n) * 360 - 180;
  const yy = (y + py / extent) / n;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * yy))) * 180) / Math.PI;
  return [lat, lng];
}

// Lines in a geometry command stream (MoveTo 1, LineTo 2, ClosePath 7), as [px, py] arrays.
function lines(cmds) {
  const out = [];
  let i = 0;
  let cx = 0;
  let cy = 0;
  let cur = null;
  while (i < cmds.length) {
    const id = cmds[i] & 7;
    const count = cmds[i] >> 3;
    i++;
    if (id === 7) continue;
    for (let k = 0; k < count; k++) {
      cx += zigzag(cmds[i++]);
      cy += zigzag(cmds[i++]);
      if (id === 1) {
        cur = [[cx, cy]];
        out.push(cur);
      } else if (cur) {
        cur.push([cx, cy]);
      }
    }
  }
  return out.filter((l) => l.length > 1);
}

// Tiles repeat a margin of their neighbours' roads, so a road near an edge would come out twice. Keep the pieces
// whose midpoint lies inside this tile's own square; the neighbour keeps the rest.
function clip(ls, extent) {
  const out = [];
  for (const l of ls) {
    let cur = null;
    for (let i = 0; i + 1 < l.length; i++) {
      const mx = (l[i][0] + l[i + 1][0]) / 2;
      const my = (l[i][1] + l[i + 1][1]) / 2;
      if (mx >= 0 && mx < extent && my >= 0 && my < extent) {
        if (!cur) { cur = [l[i]]; out.push(cur); }
        cur.push(l[i + 1]);
      } else {
        cur = null;
      }
    }
  }
  return out;
}

// Every line feature in a tile: { layer, props, c: [[lat, lng], ...] }. Lines in a multi-line feature come out
// one by one with the same props. `clip: false` keeps the margin a tile repeats from its neighbours (whole lines,
// for a caller that removes the duplicates itself).
export function decodeTile(buf, z, x, y, { clip: doClip = true } = {}) {
  const out = [];
  const tile = reader(buf);
  for (const [f, w] of tile.fields()) {
    if (f !== 3 || w !== 2) { tile.skip(w); continue; }
    const lr = reader(tile.bytes());
    let name = '';
    let extent = 4096;
    const keys = [];
    const values = [];
    const feats = [];
    for (const [lf, lw] of lr.fields()) {
      if (lf === 1 && lw === 2) name = new TextDecoder().decode(lr.bytes());
      else if (lf === 2 && lw === 2) feats.push(lr.bytes());
      else if (lf === 3 && lw === 2) keys.push(new TextDecoder().decode(lr.bytes()));
      else if (lf === 4 && lw === 2) values.push(decodeValue(lr.bytes()));
      else if (lf === 5 && lw === 0) extent = lr.varint();
      else lr.skip(lw);
    }
    for (const fb of feats) {
      const fr = reader(fb);
      let tags = [];
      let type = 0;
      let geom = [];
      for (const [ff, fw] of fr.fields()) {
        if (ff === 2 && fw === 2) tags = packed(fr.bytes());
        else if (ff === 3 && fw === 0) type = fr.varint();
        else if (ff === 4 && fw === 2) geom = packed(fr.bytes());
        else fr.skip(fw);
      }
      if (type !== 2) continue; // lines only
      const props = {};
      for (let t = 0; t + 1 < tags.length; t += 2) props[keys[tags[t]]] = values[tags[t + 1]];
      for (const l of doClip ? clip(lines(geom), extent) : lines(geom)) out.push({ layer: name, props, c: l.map(([px, py]) => toLatLng(z, x, y, extent, px, py)) });
    }
  }
  return out;
}

// ---- Speeds for the approach stretches ----

const R = 6371000;
const xy = (lat, lng, lat0) => [((lng * Math.PI) / 180) * Math.cos((lat0 * Math.PI) / 180) * R, ((lat * Math.PI) / 180) * R];

function segDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

// `shapes` is approach-roads.json (scripts/build_approach_roads.mjs): one connected OpenStreetMap road network in
// chains (runs without a fork), cut into sections of at most 100 m, each pointing toward the checkpoint. Only the
// speed crosses over from the tiles, never their shape, so their simplified lines and the tile edge do not show.
//
// Matching uses the network, not distance alone. Along each chain, every section's candidates are the tile lines
// within `maxM` of its middle that head its way (within `maxDeg`; the opposite carriageway never qualifies). A
// Viterbi pass then picks one candidate per section, or none: staying on the same tile line costs nothing,
// moving to a tile line that connects to it (ends within `joinM`) costs a little, jumping to an unconnected one
// costs a lot. So a chain follows one TomTom line along its road and does not borrow a parallel slip road's or a
// nearby road's speed for one section. A section matched to none gets no speed (LinkPulse's base layer shows).
// Returns [[section id, level, closed 0/1, road type], ...]: the tile's traffic_level through `level` (km/h, rounded,
// for the absolute style; relativeLevel for the relative one) and the matched line's road_type as a ROAD_TYPES index
// (1.21.0; null for a type not listed).
export function approachSpeeds(features, shapes, { maxM = 35, maxDeg = 45, joinM = 20, sigmaM = 10, lat0 = 1.4, level = Math.round } = {}) {
  const cell = 0.005;
  const grid = new Map();
  const ends = [];
  features.forEach((f, fi) => {
    const kmh = f.props.traffic_level;
    if (typeof kmh !== 'number' || f.c.length < 2) return;
    ends[fi] = [xy(...f.c[0], lat0), xy(...f.c.at(-1), lat0)];
    for (let i = 0; i + 1 < f.c.length; i++) {
      const [a1, o1] = f.c[i];
      const [a2, o2] = f.c[i + 1];
      const A = xy(a1, o1, lat0);
      const B = xy(a2, o2, lat0);
      const n = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (n < 0.5) continue;
      const s = { fi, A, B, ux: (B[0] - A[0]) / n, uy: (B[1] - A[1]) / n, kmh, closed: f.props.road_closure === true };
      const i0 = Math.floor(Math.min(a1, a2) / cell) - 1;
      const i1 = Math.floor(Math.max(a1, a2) / cell) + 1;
      const j0 = Math.floor(Math.min(o1, o2) / cell) - 1;
      const j1 = Math.floor(Math.max(o1, o2) / cell) + 1;
      for (let gi = i0; gi <= i1; gi++) for (let gj = j0; gj <= j1; gj++) {
        const k = `${gi},${gj}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(s);
      }
    }
  });
  const connected = (a, b) => {
    if (a === b) return true;
    for (const p of ends[a]) for (const q of ends[b]) if (Math.hypot(p[0] - q[0], p[1] - q[1]) <= joinM) return true;
    return false;
  };
  const cos = Math.cos((maxDeg * Math.PI) / 180);
  // A section's middle point and heading.
  const middle = (c) => {
    const P = c.map(([a, o]) => xy(a, o, lat0));
    const cum = [0];
    for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    const want = cum.at(-1) / 2;
    let i = 1;
    while (i < P.length - 1 && cum[i] < want) i++;
    const a = P[i - 1];
    const b = P[i];
    const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const u = Math.min(1, Math.max(0, (want - cum[i - 1]) / n));
    const lat = c[i - 1][0] + u * (c[i][0] - c[i - 1][0]);
    const lng = c[i - 1][1] + u * (c[i][1] - c[i - 1][1]);
    return { p: [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1])], ux: (b[0] - a[0]) / n, uy: (b[1] - a[1]) / n, lat, lng };
  };
  // Candidates for a section: the nearest piece of each tile line that qualifies, best 4.
  const candidates = (c) => {
    const q = middle(c);
    const best = new Map();
    for (const s of grid.get(`${Math.floor(q.lat / cell)},${Math.floor(q.lng / cell)}`) || []) {
      if (s.ux * q.ux + s.uy * q.uy < cos) continue;
      const d = segDist(q.p, s.A, s.B);
      if (d <= maxM && d < (best.get(s.fi)?.d ?? Infinity)) best.set(s.fi, { fi: s.fi, d, kmh: s.kmh, closed: s.closed });
    }
    return [...best.values()].sort((x, y) => x.d - y.d).slice(0, 4);
  };
  const NONE = (maxM / sigmaM) ** 2; // a section matched to none costs as much as a line at maxM
  const SWITCH = 1;                   // to a connected tile line
  const JUMP = 6;                     // to an unconnected one
  const TO_NONE = 2;                  // into or out of "none"
  const out = [];
  for (const [first, count] of shapes.chains) {
    const states = [];
    for (let k = 0; k < count; k++) states.push([...candidates(shapes.sections[first + k][1]), null]);
    // Viterbi: cost[k][s] = best total cost ending in state s at section k.
    let prevCost = states[0].map((s) => (s ? (s.d / sigmaM) ** 2 : NONE));
    const back = [states[0].map(() => -1)];
    for (let k = 1; k < count; k++) {
      const cost = [];
      const bk = [];
      states[k].forEach((s, si) => {
        const emit = s ? (s.d / sigmaM) ** 2 : NONE;
        let best = Infinity;
        let arg = 0;
        states[k - 1].forEach((p, pi) => {
          let tr;
          if (!s && !p) tr = 0;
          else if (!s || !p) tr = TO_NONE;
          else if (s.fi === p.fi) tr = 0;
          else tr = connected(s.fi, p.fi) ? SWITCH : JUMP;
          const c = prevCost[pi] + tr;
          if (c < best) { best = c; arg = pi; }
        });
        cost.push(best + emit);
        bk.push(arg);
      });
      prevCost = cost;
      back.push(bk);
    }
    let si = prevCost.indexOf(Math.min(...prevCost));
    for (let k = count - 1; k >= 0; k--) {
      const s = states[k][si];
      if (s) out.push([first + k, level(s.kmh), s.closed ? 1 : 0, roadTypeCode(features[s.fi].props.road_type)]);
      si = back[k][si];
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

// The approaches feed LinkPulse reads (`approaches-tomtom.json`): speeds only. `shapes` names the approach-roads.json
// version they belong to; LinkPulse draws them on its copy of that file and shows nothing if the versions differ.
// `relative` (1.20.0) is the same sections' share of free flow, [[section id, share, closed]], present only when
// the relative tiles came back; LinkPulse colours by it and falls back to `speeds`.
// `directions` (1.20.0): other networks matched from the same tiles, by direction: { MY_TO_SG: { shapes, speeds,
// relative } } for approach-roads-my.json (the To Singapore route's own roads). The top level stays To Johor, so an
// older LinkPulse reads the file as before.
// 1.21.0: every speeds and relative row has a 4th value, the matched line's road type (`road_types` names them), and
// `previous` (previousApproaches) holds the last run's rows, so LinkPulse can hold a colour that only wavers at a
// threshold between two runs (config.js TRAFFIC.hysteresis).
export function buildApproaches({ speeds, relative = null, shapesVersion, updatedAtSgt, tilesOk, tilesAsked, relativeOk = 0, directions = null, previous = null }) {
  return {
    updated_at_sgt: updatedAtSgt,
    unit: 'km/h',
    direction: 'SG_TO_MY',
    tiles: { style: APPROACH_TILES.style, zoom: APPROACH_TILES.zoom, ok: tilesOk, asked: tilesAsked, relative_ok: relativeOk },
    shapes: shapesVersion,
    road_types: ROAD_TYPES,
    speeds,
    ...(relative ? { relative_unit: 'share of free-flow speed (0-1)', relative } : {}),
    ...(directions ? { directions } : {}),
    ...(previous ? { previous } : {}),
  };
}

// The rows of an earlier approaches file, for the next file's `previous`: its time, shapes, speeds and relative, per
// direction, without its own `previous` (one run back only). null when the file has no speeds.
export function previousApproaches(file) {
  if (!file || !Array.isArray(file.speeds) || !file.updated_at_sgt) return null;
  const rows = (d) => ({ shapes: d.shapes, speeds: d.speeds, ...(Array.isArray(d.relative) ? { relative: d.relative } : {}) });
  const dirs = {};
  for (const [k, d] of Object.entries(file.directions || {})) if (Array.isArray(d?.speeds)) dirs[k] = rows(d);
  return { updated_at_sgt: file.updated_at_sgt, ...rows(file), ...(Object.keys(dirs).length ? { directions: dirs } : {}) };
}

// ---- Relative levels along a route line ----

const haversine = (a, b) => {
  const rad = Math.PI / 180;
  const h = Math.sin(((b[0] - a[0]) * rad) / 2) ** 2
    + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const round4 = (v) => Math.round(v * 10000) / 10000;

// The route's own line ([lat, lng] in travel order) cut into pieces of at most `stepM`, as one chain in
// approach-roads.json's shape, with each piece's start and end as shares of the line (routemap.js's shares:
// straight lines between points, haversine).
export function routeSections(line, stepM = 50) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + haversine(line[i - 1], line[i]));
  const total = cum.at(-1);
  if (!(total > 0)) return { chains: [], sections: [], shares: [] };
  const n = Math.max(1, Math.ceil(total / stepM));
  const at = (d) => {
    let i = 1;
    while (i < line.length - 1 && cum[i] < d) i++;
    const len = cum[i] - cum[i - 1] || 1;
    const u = Math.min(1, Math.max(0, (d - cum[i - 1]) / len));
    return { i, p: [line[i - 1][0] + u * (line[i][0] - line[i - 1][0]), line[i - 1][1] + u * (line[i][1] - line[i - 1][1])] };
  };
  const sections = [];
  const shares = [];
  for (let k = 0; k < n; k++) {
    const d0 = (total * k) / n;
    const d1 = (total * (k + 1)) / n;
    const a = at(d0);
    const b = at(d1);
    const c = [a.p];
    for (let i = a.i; i < b.i; i++) if (cum[i] > d0 && cum[i] < d1) c.push(line[i]);
    c.push(b.p);
    sections.push([0, c]); // [road index, line], as approach-roads.json
    shares.push([d0 / total, d1 / total]);
  }
  return { chains: [[0, n]], sections, shares };
}

// Inside a checkpoint TomTom's lines and the route's car lane part: on 14 Dec 2026 (14:30 SGT tiles) the route ran
// 30-55 m from every tile line through Woodlands Checkpoint, so 148 m (To Johor) and 548 m (To Singapore) matched
// nothing at maxM. TomTom draws the checkpoint's carriageway there as road_type "International road" (0.62 and 0.23
// that minute, beside 0.03-0.09 on the queue before it) and the side halls as "Connecting road" (a flat 1.00). So a
// piece inside a checkpoint that the first pass leaves out gets a second pass: up to CHECKPOINT_MATCH.maxM, on the
// carriageway's road type only, so a side hall never paints the checkpoint green. Everywhere else on both routes
// (the Causeway and both CIQs included) the first pass matched.
export const CHECKPOINT_MATCH = { maxM: 60, roadType: 'International road' };

// Relative flow along a route line: the relative tiles matched onto the line's own pieces (approachSpeeds, so the
// same carriageway and the same continuity rule as the approach roads), as [[from_share, to_share, share, kmh,
// road type]] runs, a closure as share 0 and km/h 0. `abs` (1.21.0): this run's absolute (km/h) tiles, matched the
// same way, for the piece's km/h (null without them or where they match nothing); road type is the relative line's
// ROAD_TYPES index. `zones` (routemap.js: checkpoints as { from, to } shares of this line) get the second pass above.
// Pieces the relative tiles leave out are left out: the website shows them as no data or, for a short gap, as the
// piece before.
export function routeLevels(features, line, { stepM = 50, zones = [], abs = null, ...opts } = {}) {
  const net = routeSections(line, stepM);
  if (!net.sections.length) return [];
  const inZone = net.shares.map(([a, b]) => zones.some((z) => (a + b) / 2 >= z.from && (a + b) / 2 <= z.to));
  const checkpointIds = inZone.flatMap((v, k) => (v ? [k] : []));
  const got = new Map(networkLevels(features, net, { ...opts, level: relativeLevel, checkpointIds })
    .map(([k, v, closed, rt]) => [k, [closed ? 0 : v, closed ? 0 : null, rt ?? null]]));
  if (abs?.length) {
    for (const [k, v, closed] of networkLevels(abs, net, { ...opts, level: Math.round, checkpointIds })) {
      const g = got.get(k);
      if (g && g[1] == null) g[1] = closed ? 0 : v;
    }
  }
  const out = [];
  for (const k of [...got.keys()].sort((a, b) => a - b)) {
    const [a, b] = net.shares[k];
    const v = got.get(k);
    const prev = out.at(-1);
    if (prev && prev[2] === v[0] && prev[3] === v[1] && prev[4] === v[2] && Math.abs(prev[1] - a) < 1e-9) prev[1] = b;
    else out.push([a, b, ...v]);
  }
  return out.map(([a, b, ...v]) => [round4(a), round4(b), ...v]);
}

// approachSpeeds, plus the checkpoint pass (CHECKPOINT_MATCH) for the sections in `checkpointIds` the first pass
// left out. Same [[section id, level, closed 0/1, road type]] as approachSpeeds. Used for the route line and for a road network
// that runs through a checkpoint (approach-roads-my.json `checkpoint_sections`).
export function networkLevels(features, shapes, { checkpointIds = [], ...opts } = {}) {
  const got = new Map(approachSpeeds(features, shapes, opts).map((s) => [s[0], s]));
  const missing = checkpointIds.filter((k) => !got.has(k));
  if (missing.length) {
    const want = new Set(missing);
    const carriageway = features.filter((f) => f.props.road_type === CHECKPOINT_MATCH.roadType);
    for (const s of approachSpeeds(carriageway, shapes, { ...opts, maxM: CHECKPOINT_MATCH.maxM })) if (want.has(s[0])) got.set(s[0], s);
  }
  return [...got.values()].sort((a, b) => a[0] - b[0]);
}
