// TomTom Traffic Flow vector tiles: URL, decoding and the approach roads. Pure helpers; no network or client
// imports, so tests run without npm install.
//
// A vector flow tile (Traffic API v4, `tile/flow/{style}/{z}/{x}/{y}.pbf`) is a Mapbox Vector Tile with one
// layer, "Traffic flow": every road TomTom covers in the tile, each direction of a two-way road as its own line
// (`traffic_road_coverage` "one_side"), with `road_type`, `traffic_level` and, only when closed, `road_closure`.
// In the `absolute` style traffic_level is km/h; the route feed's road speeds are km/h too, so both can share
// LinkPulse's colour scale. Tiles are their own TomTom product with their own monthly allowance (200,000 free on
// 2026-12-11), apart from the Routing calls (20,000) the routes use.

export const FLOW_TILE_URL = 'https://api.tomtom.com/traffic/map/4/tile/flow';

// The zoom 11 tiles that hold every approach road (approach-roads.json: the BKE from just south of the KJE, the
// KJE, SLE and Mandai Road within 4 km of the BKE, Woodlands Road, Woodlands Centre Road, Turf Club Avenue). Two, because every
// zoom from 0 to 10 has a tile edge at latitude 1.4061, between the KJE junction and Mandai Road; zoom 12 needs 2
// too, zoom 13 6. One zoom 9 tile holds the area but lost the KJE and most of the BKE on 2026-12-12 (one tile unit
// is about 19 m, the gap between carriageways). Zoom 11 and 13 agreed at 107 of 130 points on 2026-12-11.
export const APPROACH_TILES = {
  style: 'absolute',
  zoom: 11,
  xy: [[1614, 1015], [1614, 1016]],
};

export function flowTileUrl(style, z, x, y, key) {
  return `${FLOW_TILE_URL}/${style}/${z}/${x}/${y}.pbf?key=${encodeURIComponent(key)}`;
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
// one by one with the same props.
export function decodeTile(buf, z, x, y) {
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
      for (const l of clip(lines(geom), extent)) out.push({ layer: name, props, c: l.map(([px, py]) => toLatLng(z, x, y, extent, px, py)) });
    }
  }
  return out;
}

// ---- Matching tile lines to the approach roads ----

const R = 6371000;
const xy = (lat, lng, lat0) => [((lng * Math.PI) / 180) * Math.cos((lat0 * Math.PI) / 180) * R, ((lat * Math.PI) / 180) * R];

function segDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

// `ref` is approach-roads.json: { roads: { NAME: [[lat1, lng1, lat2, lng2], ...] } }, each segment pointing the
// way traffic drives toward the checkpoint. A piece of a tile line belongs to the road of the nearest reference
// segment within `maxM` metres whose heading is within `maxDeg` of the piece's; other pieces are dropped. So the
// opposite carriageway (about 20 m away and heading the other way) never matches.
export function approachLines(features, ref, { maxM = 15, maxDeg = 45, lat0 = 1.4 } = {}) {
  const cell = 0.005;
  const grid = new Map();
  const segs = [];
  for (const [road, list] of Object.entries(ref.roads)) {
    for (const [a1, o1, a2, o2] of list) {
      const A = xy(a1, o1, lat0);
      const B = xy(a2, o2, lat0);
      const n = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (n < 1) continue;
      const s = { road, A, B, ux: (B[0] - A[0]) / n, uy: (B[1] - A[1]) / n };
      segs.push(s);
      const i0 = Math.floor(Math.min(a1, a2) / cell) - 1;
      const i1 = Math.floor(Math.max(a1, a2) / cell) + 1;
      const j0 = Math.floor(Math.min(o1, o2) / cell) - 1;
      const j1 = Math.floor(Math.max(o1, o2) / cell) + 1;
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const k = `${i},${j}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(s);
      }
    }
  }
  const cos = Math.cos((maxDeg * Math.PI) / 180);
  const out = [];
  for (const f of features) {
    const kmh = f.props.traffic_level;
    if (typeof kmh !== 'number') continue;
    let run = null;
    for (let i = 0; i + 1 < f.c.length; i++) {
      const [a1, o1] = f.c[i];
      const [a2, o2] = f.c[i + 1];
      const P = xy(a1, o1, lat0);
      const Q = xy(a2, o2, lat0);
      const n = Math.hypot(Q[0] - P[0], Q[1] - P[1]);
      let road = null;
      if (n >= 0.5) {
        const mid = [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2];
        const cand = grid.get(`${Math.floor((a1 + a2) / 2 / cell)},${Math.floor((o1 + o2) / 2 / cell)}`) || [];
        let best = maxM;
        for (const s of cand) {
          if (((Q[0] - P[0]) * s.ux + (Q[1] - P[1]) * s.uy) / n < cos) continue;
          const d = segDist(mid, s.A, s.B);
          if (d <= best) { best = d; road = s.road; }
        }
      }
      if (road && run && run.road === road) {
        run.c.push(f.c[i + 1]);
      } else {
        run = road ? { road, kmh, closed: f.props.road_closure === true, c: [f.c[i], f.c[i + 1]] } : null;
        if (run) out.push(run);
      }
    }
  }
  return out;
}

const r5 = (v) => Math.round(v * 1e5) / 1e5;

// The approaches feed LinkPulse reads (`approaches-tomtom.json`). `lines` are [road index, km/h, closed 0/1,
// [[lat, lng], ...]] at 5 decimals (about 1 m), one per stretch of one TomTom line on one road.
export function buildApproaches({ lines: ls, updatedAtSgt, tilesOk, tilesAsked }) {
  const roads = [...new Set(ls.map((l) => l.road))].sort();
  return {
    updated_at_sgt: updatedAtSgt,
    unit: 'km/h',
    direction: 'SG_TO_MY',
    tiles: { style: APPROACH_TILES.style, zoom: APPROACH_TILES.zoom, ok: tilesOk, asked: tilesAsked },
    roads,
    lines: ls.map((l) => [roads.indexOf(l.road), Math.round(l.kmh), l.closed ? 1 : 0, l.c.map(([a, o]) => [r5(a), r5(o)])]),
  };
}
