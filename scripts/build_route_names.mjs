// Build hosting/backend/route-names.json: the road name along each crossing route (TomTom's route lines in the route
// feed), for the backend's road colours page (hosting/backend/colours.html). Not used by LinkPulse or the fetcher.
//
// Run once, offline, and commit the result; again if a route's line changes:
//   node scripts/build_route_names.mjs ROUTE_MAP.json TILES_DIR
// ROUTE_MAP: a saved gs://swiftborder-public/route-map-tomtom.json. TILES_DIR: a folder for OpenFreeMap vector tiles at
// zoom 14 (`{z}_{x}_{y}.pbf`); tiles over the routes that are missing are downloaded into it from the URL in
// https://tiles.openfreemap.org/planet.
//
// How: every STEP_M along a route's line, the nearest named road line in the tiles' `transportation_name` layer
// (OpenStreetMap names, as the base map labels them) within SNAP_M whose direction is within SNAP_DEG of the route's
// either way. The name is the road's `name` (its `ref` added in brackets, e.g. "Bukit Timah Expressway (BKE)"). Runs
// of one name are joined; a run shorter than MIN_RUN_M takes its neighbours' name when they agree, and a step with no
// named road nearby is left blank. Output, per route: [from, to, name] in shares of the route's line (0-1), so it
// does not depend on the reading's distance.
import fs from 'node:fs';
import { decodeTile } from '../services/gmapfetcher/flowtiles.js';

const Z = 14;
const STEP_M = 20;
const SNAP_M = 35;
const SNAP_DEG = 35;
const MIN_RUN_M = 80;

const R = 6371000;
const xy = ([lat, lng]) => [((lng * Math.PI) / 180) * Math.cos((1.4 * Math.PI) / 180) * R, ((lat * Math.PI) / 180) * R];
const dist = (a, b) => { const A = xy(a), B = xy(b); return Math.hypot(A[0] - B[0], A[1] - B[1]); };
const unit = (a, b) => { const A = xy(a), B = xy(b), n = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1; return [(B[0] - A[0]) / n, (B[1] - A[1]) / n]; };
function proj(p, a, b) {
    const P = xy(p), A = xy(a), B = xy(b);
    const dx = B[0] - A[0], dy = B[1] - A[1], l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l2));
    return Math.hypot(P[0] - A[0] - t * dx, P[1] - A[1] - t * dy);
}
const tileOf = ([lat, lng]) => {
    const n = 2 ** Z, r = (lat * Math.PI) / 180;
    return [Math.floor(((lng + 180) / 360) * n), Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)];
};

const [routeMapPath, tilesDir] = process.argv.slice(2);
if (!routeMapPath || !tilesDir) { console.error('usage: node scripts/build_route_names.mjs ROUTE_MAP.json TILES_DIR'); process.exit(2); }
const feed = JSON.parse(fs.readFileSync(routeMapPath, 'utf8'));
fs.mkdirSync(tilesDir, { recursive: true });

// The tiles under every route's line (and their neighbours, for roads near a tile edge).
const need = new Set();
for (const r of Object.values(feed.routes)) {
    for (const p of r.shape || []) {
        const [x, y] = tileOf(p);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) need.add(`${Z}_${x + dx}_${y + dy}`);
    }
}
let template = null;
for (const k of need) {
    const f = `${tilesDir}/${k}.pbf`;
    if (fs.existsSync(f)) continue;
    template ??= (await (await fetch('https://tiles.openfreemap.org/planet')).json()).tiles[0];
    const [z, x, y] = k.split('_');
    const res = await fetch(template.replace('{z}', z).replace('{x}', x).replace('{y}', y));
    if (!res.ok) { console.error(`tile ${k}: HTTP ${res.status}`); process.exit(1); }
    fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
}

// Named road lines.
const lines = [];
for (const k of need) {
    const [z, x, y] = k.split('_').map(Number);
    for (const g of decodeTile(new Uint8Array(fs.readFileSync(`${tilesDir}/${k}.pbf`)), z, x, y, { clip: false })) {
        if (g.layer !== 'transportation_name' || g.c.length < 2) continue;
        const base = g.props['name:en'] || g.props.name_en || g.props.name;
        if (!base) continue;
        const ref = g.props.ref && !String(base).includes(g.props.ref) ? ` (${g.props.ref})` : '';
        lines.push({ c: g.c, name: `${base}${ref}` });
    }
}

function nameAt(p, dir) {
    let best = null;
    for (const l of lines) {
        for (let i = 0; i + 1 < l.c.length; i++) {
            const d = proj(p, l.c[i], l.c[i + 1]);
            if (d > SNAP_M || (best && d >= best.d)) continue;
            const u = unit(l.c[i], l.c[i + 1]);
            if (Math.abs(u[0] * dir[0] + u[1] * dir[1]) < Math.cos((SNAP_DEG * Math.PI) / 180)) continue;
            best = { d, name: l.name };
        }
    }
    return best?.name ?? null;
}

const out = { about: 'Road names along each crossing route, from OpenStreetMap via OpenFreeMap tiles (scripts/build_route_names.mjs). For hosting/backend/colours.html only. [from, to, name] in shares of the route line.', built: new Date().toISOString().slice(0, 10), routes: {} };
for (const [id, r] of Object.entries(feed.routes)) {
    const s = r.shape || [];
    const cum = [0];
    for (let i = 1; i < s.length; i++) cum.push(cum[i - 1] + dist(s[i - 1], s[i]));
    const L = cum.at(-1);
    if (!L) continue;
    const steps = [];
    for (let m = STEP_M / 2, i = 0; m < L; m += STEP_M) {
        while (i + 1 < s.length - 1 && cum[i + 1] < m) i++;
        const t = (m - cum[i]) / (cum[i + 1] - cum[i] || 1);
        const p = [s[i][0] + t * (s[i + 1][0] - s[i][0]), s[i][1] + t * (s[i + 1][1] - s[i][1])];
        steps.push(nameAt(p, unit(s[i], s[i + 1])));
    }
    // Runs, then short runs between two of the same name take that name.
    let runs = [];
    steps.forEach((n, k) => { const last = runs.at(-1); if (last && last.name === n) last.n++; else runs.push({ name: n, n: 1 }); });
    for (let changed = true; changed;) {
        changed = false;
        for (let k = 1; k + 1 < runs.length; k++) {
            if (runs[k].n * STEP_M < MIN_RUN_M && runs[k - 1].name === runs[k + 1].name) {
                runs[k - 1].n += runs[k].n + runs[k + 1].n;
                runs.splice(k, 2);
                changed = true;
                break;
            }
        }
    }
    let at = 0;
    const total = steps.length;
    out.routes[id] = runs.map((x) => { const a = at; at += x.n; return [+(a / total).toFixed(4), +(at / total).toFixed(4), x.name]; }).filter((x) => x[2]);
    console.log(id, `${Math.round(L)} m`, out.routes[id].map(([a, b, n]) => `${Math.round(a * L)}-${Math.round(b * L)} ${n}`).join(' | '));
}
const target = new URL('../hosting/backend/route-names.json', import.meta.url);
fs.writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`);
console.log(`wrote ${target.pathname}`);
