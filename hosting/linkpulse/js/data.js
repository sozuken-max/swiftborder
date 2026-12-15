// Data layer: fetches the public feeds (read-only) and turns them into one model per
// crossing and direction. Nothing here writes anywhere.
import { API, CROSSINGS, DIRS, TUNING, QUEUE_RULE, CHECKPOINT_COUNTRY, CAMERA_HEADING, DAY_START_HOUR, SGT, TRAFFIC } from './config.js';
import { scoreOf, scoreParts, heldScore, scoreColor, classOf } from './traffic.js';
import { parseSgt, fetchJson, mean, polyMeasure, sgtParam, pool } from './util.js';

const raw = { traffic: null, routes: null, approaches: null, approachShapes: null, approachShapesMy: null, curve: null, days: null, cameras: null };
const status = { loading: true, curve: 'idle', errors: {}, fetchedAt: 0 };
const listeners = new Set();

export const onData = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
export const dataStatus = () => status;

async function grab(key, url, timeout) {
    try {
        raw[key] = await fetchJson(url, timeout);
        delete status.errors[key];
    } catch (err) {
        console.warn(`${key} feed failed:`, err);
        status.errors[key] = err.message || 'failed';
    }
}

// Travel times, routes, the day history and the cameras together; the forecast curve on
// its own, because a cold forecast-api can take a minute and a half to answer.
export async function refreshAll() {
    const before = feedsNewest();
    status.loading = true;
    await Promise.all([
        grab('traffic', API.traffic),
        grab('routes', API.routes),
        grab('approaches', API.approaches),
        raw.approachShapes ? null : grab('approachShapes', API.approachShapes),
        raw.approachShapesMy ? null : grab('approachShapesMy', API.approachShapesMy),
        grab('days', API.dayHistory),
        grab('cameras', API.cameras),
    ]);
    status.loading = false;
    status.fetchedAt = Date.now();
    emit();
    // The forecast follows the readings: asked again when a new run came in (or it is not there yet), not on a retry
    // that found nothing new.
    if (feedsNewest() !== before || status.curve !== 'ready') refreshCurve();
}

// The newest run time among the travel-time, route and approach feeds: when the fetcher last wrote. main.js times
// the next read from it (refresh.js).
export const feedsNewest = () => Math.max(0, ...[raw.traffic, raw.routes, raw.approaches].map((f) => parseSgt(f?.updated_at_sgt) || 0)) || null;

// "Updated" on a page: the older of the times it shows, so none is fresher than it says. Crossings: their minutes
// (the overview, Forecast, Trips). The map: each crossing's latest road reading in the direction.
export const updatedAt = (cs) => {
    const ts = cs.map((c) => c.at).filter(Boolean);
    return ts.length ? Math.min(...ts) : null;
};
export const mapUpdatedAt = (dirKey) => {
    const ts = Object.values(CROSSINGS).map((c) => routeFeed(c.routes[dirKey])?.readings.at(-1)?.t).filter(Boolean);
    return ts.length ? Math.min(...ts) : null;
};

export async function refreshCameras() {
    await grab('cameras', API.cameras);
    emit();
}

let curveInFlight = null;
export function refreshCurve() {
    if (curveInFlight) return curveInFlight;
    status.curve = 'loading';
    const slow = setTimeout(() => { if (status.curve === 'loading') { status.curve = 'warming'; emit(); } }, 4000);
    // hours=6: the model runs to 5.5 h (forecast-api CURVE_MODEL_MAX_MIN, 330 min); the 6 h point is the typical-day
    // profile, which curveFor leaves out, so the dashed line is the model's alone.
    curveInFlight = grab('curve', `${API.forecast}?curve=forecast&hours=6`, TUNING.curveTimeoutMs)
        .then(() => { status.curve = raw.curve ? 'ready' : 'error'; })
        .finally(() => { clearTimeout(slow); curveInFlight = null; emit(); });
    return curveInFlight;
}

// ── Series ──────────────────────────────────────────────────────────────────
// Real readings only. The file also carries straight-line points between readings (4th field `interpolated`
// true) to keep the classic dashboard's old 5-minute grid; LinkPulse skips them, so every point it draws or
// reads out was fetched. A point without the field (an older file) counts as real.
function gmapsSeries(dirKey) {
    const s = raw.traffic?.series?.[DIRS[dirKey].gmaps];
    if (!s) return [];
    return s.points
        .filter((p) => p[3] !== true)
        .map(([ts, sec]) => ({ t: parseSgt(ts), min: sec == null ? null : sec / 60 }))
        .filter((p) => p.t != null && p.min != null);
}

// How often a series is read, in minutes: the median gap between its recent readings, so the copy follows the
// feed if its schedule changes. null with fewer than 3 readings.
export function cadenceMin(points) {
    const gaps = points.slice(-13).map((p, i, a) => (i ? (p.t - a[i - 1].t) / 60000 : null)).slice(1).sort((a, b) => a - b);
    return gaps.length >= 2 ? Math.round(gaps[gaps.length >> 1]) : null;
}

function routeFeed(routeId) {
    const r = raw.routes?.routes?.[routeId];
    if (!r) return null;
    const readings = (r.readings || [])
        .map((x) => ({
            t: parseSgt(x.t),
            min: x.sec != null ? x.sec / 60 : null,
            rawMin: x.sec_raw != null ? x.sec_raw / 60 : null,   // TomTom's own time, before calibration
            typical: x.typical_sec != null ? x.typical_sec / 60 : null,
            free: x.free_sec != null ? x.free_sec / 60 : null,
            distanceM: x.distance_m,
            segs: x.segs || [],
            queues: Array.isArray(x.queues) ? x.queues : null,   // null: a file from before the fetcher sent queues
            slow: x.slow || [],
            // share of free flow along the line (Woodlands), with km/h and road type from 1.21.0
            rel: Array.isArray(x.rel) && x.rel.length ? x.rel : null,
        }))
        .filter((x) => x.t != null && x.min != null)
        .sort((a, b) => a.t - b.t);
    return { id: routeId, name: r.name, shape: r.shape || [], zones: r.zones || [], readings };
}

function curveFor(dirKey) {
    const d = raw.curve?.directions?.[dirKey];
    if (!d?.points) return [];
    return d.points
        .map((p) => ({ t: Date.parse(p.forecast_for), min: p.forecast_min, base: p.baseline_min, model: p.model, status: p.status }))
        .filter((p) => !Number.isNaN(p.t) && p.min != null && p.model !== 'profile');
}

function trendOf(series, at) {
    const R = TUNING.trendRecentMin * 60000, P = TUNING.trendPriorMin * 60000;
    const recent = series.filter((p) => p.t > at - R).map((p) => p.min);
    const prior = series.filter((p) => p.t <= at - R && p.t > at - R - P).map((p) => p.min);
    if (!recent.length || !prior.length) return { key: 'flat', text: 'Steady' };
    const pct = ((mean(recent) - mean(prior)) / mean(prior)) * 100;
    if (pct <= -TUNING.trendStablePct) return { key: 'down', text: 'Clearing', pct };
    if (pct >= TUNING.trendStablePct) return { key: 'up', text: 'Building up', pct };
    return { key: 'flat', text: 'Steady', pct };
}

// A route's queue length in metres: every checkpoint's queue by the colours (colourQueues).
const queueMetres = (route) => {
    const reading = route?.readings.at(-1);
    return reading ? colourQueues(route).reduce((a, q) => a + (q ? (q.to - q.from) * (reading.distanceM || 0) : 0), 0) : 0;
};

// ── Model ───────────────────────────────────────────────────────────────────
// One crossing in one direction: the minutes shown everywhere in the app for it.
export function crossing(cKey, dirKey, now = Date.now()) {
    const c = CROSSINGS[cKey];
    const route = routeFeed(c.routes[dirKey]);
    const latest = route?.readings.at(-1) || null;
    let history, forecast = [];

    if (cKey === 'woodlands') {
        history = gmapsSeries(dirKey);
        forecast = curveFor(dirKey);
    } else {
        history = route ? route.readings.map((r) => ({ t: r.t, min: r.min })) : [];
    }

    const last = history.at(-1) || null;
    const stale = !last || now - last.t > TUNING.staleAfterMin * 60000;
    return {
        key: cKey,
        name: c.name,
        short: c.short,
        dir: dirKey,
        now: stale ? null : last.min,
        at: last?.t ?? null,
        stale,
        history,
        forecast,
        trend: last ? trendOf(history, last.t) : { key: 'flat', text: 'Steady' },
        everyMin: cadenceMin(history),
        queueM: queueMetres(route),
        route,
        latest,
    };
}

// Which crossing to take now, or null when neither has data.
export function recommend(dirKey, now = Date.now()) {
    const w = crossing('woodlands', dirKey, now), t = crossing('tuas', dirKey, now);
    const both = [w, t].filter((x) => x.now != null);
    if (!both.length) return { best: null, other: null, w, t, diff: null, same: false };
    if (both.length === 1) return { best: both[0], other: both[0] === w ? t : w, w, t, diff: null, same: false };
    const [best, other] = w.now <= t.now ? [w, t] : [t, w];
    const diff = other.now - best.now;
    return { best, other, w, t, diff, same: diff < TUNING.sameWithinMin };
}

// ── Day history (day-history.json) ──────────────────────────────────────────
// A day runs from 3am SGT to 3am (the file's day_start_hour), named by the date it starts. Points in the file are
// [minute of the day, sec]; here every past day is laid on today's axis by its minute of the day, so 6pm yesterday
// sits over 6pm today.
const HOUR_MS = 3600000, DAY_MS = 24 * HOUR_MS, SGT_MS = 8 * HOUR_MS;
const dayHistory = () => (raw.days?.version === 1 && raw.days.crossings ? raw.days : null);
const startHour = () => (Number.isInteger(dayHistory()?.day_start_hour) ? dayHistory().day_start_hour : DAY_START_HOUR);

// The start (epoch ms) of the day `t` falls in.
export function dayStartOf(t = Date.now()) {
    const off = SGT_MS - startHour() * HOUR_MS;
    return Math.floor((t + off) / DAY_MS) * DAY_MS - off;
}
const dateOf = (start) => new Date(start + SGT_MS).toISOString().slice(0, 10);

function dayPoints(list, start) {
    return (Array.isArray(list) ? list : [])
        .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(([m, sec, days]) => ({ t: start + m * 60000, min: sec / 60, ...(days ? { days } : {}) }));
}

// Today for one crossing and direction, from 3am to 3am, with the past days to set beside it:
//   { start, end, weekday, today, past: { yesterday, last_week, typical }, hours }
// `today` joins the file's readings since 3am with any newer live reading (`live`, e.g. crossing().history). A past
// day with no readings is []. Right after 3am, until the fetcher's next run, the file still names the day before as
// today: its readings are then yesterday's, and last week and the typical day wait for the next run.
// `hours`: the 7 days before the file's today, hour by hour from 3am: [{ start, min: [24 values or null] }].
export function dayView(cKey, dirKey, live = [], now = Date.now()) {
    const start = dayStartOf(now), end = start + DAY_MS;
    const f = dayHistory();
    const d = f?.crossings?.[cKey]?.directions?.[dirKey] || null;
    const fresh = !!d && f.today === dateOf(start);
    const behind = !!d && f.today === dateOf(start - DAY_MS);
    const byMin = new Map();
    for (const p of fresh ? dayPoints(d.today?.points, start) : []) byMin.set(Math.round(p.t / 60000), p);
    for (const p of live) if (p.t >= start && p.t < end) byMin.set(Math.round(p.t / 60000), { t: p.t, min: p.min });
    const today = [...byMin.values()].sort((a, b) => a.t - b.t);
    const past = {
        yesterday: fresh ? dayPoints(d.yesterday?.points, start) : behind ? dayPoints(d.today?.points, start) : [],
        last_week: fresh ? dayPoints(d.last_week?.points, start) : [],
        typical: fresh ? dayPoints(d.typical?.points, start) : [],
    };
    const fileStart = fresh ? start : behind ? start - DAY_MS : null;
    const hours = fileStart != null && Array.isArray(d.hours)
        ? d.hours.map((h) => ({ start: Date.parse(`${h.date}T00:00:00+08:00`) + startHour() * HOUR_MS, min: (h.sec || []).map((v) => (Number.isFinite(v) ? v / 60 : null)) }))
            .filter((h) => Number.isFinite(h.start) && h.start < (fileStart ?? 0))
        : [];
    return {
        start,
        end,
        startHour: startHour(),
        weekday: new Date(start).toLocaleDateString('en-US', { weekday: 'long', timeZone: SGT }),
        today,
        past,
        hours,
    };
}

// Forecast metadata for the Forecast tab's footnote.
export function forecastMeta() {
    const c = raw.curve;
    if (!c) return null;
    const anyDir = Object.values(c.directions || {})[0];
    return {
        generatedAt: Date.parse(c.generated_at),
        status: c.status,
        model: anyDir?.points?.[0]?.model,
        stepMin: c.step_min,
        label: c.label,
    };
}

// LTA cameras for one crossing: [{ id, label, image, at, lat, lon, heading }] (heading: CAMERA_HEADING, or null).
export function cameras(cKey) {
    const items = raw.cameras?.items?.[0]?.cameras || [];
    const names = CROSSINGS[cKey].cameras;
    return Object.keys(names)
        .map((id) => {
            const cam = items.find((x) => x.camera_id === id);
            return cam && {
                id,
                cKey,
                label: names[id],
                image: cam.image,
                at: Date.parse(cam.timestamp),
                lat: cam.location?.latitude,
                lon: cam.location?.longitude,
                heading: CAMERA_HEADING[id] ?? null,
            };
        })
        .filter(Boolean);
}
export const heroCamera = (cKey) => cameras(cKey).find((c) => c.id === CROSSINGS[cKey].hero) || cameras(cKey)[0] || null;

// ── Camera history: the last hour of each camera's frames, for the viewer's playback ─────────────────────────────
// Three sources, merged by frame time: the fetcher's manifest (API.cameraHistory, written every fetcher run); the
// feed's grid points since the manifest's newest frame (the fetcher may run only every 20 min), asked the same way
// the fetcher asks (gmapfetcher cameras.js), so no frame falls between; and the current frame (raw.cameras). With no
// manifest, the grid points cover the whole hour. A frame is always shown from its LTA link, the same address
// whichever source found it, so the browser keeps each image once and only new frames are downloaded; the fetcher's
// copy (if any) stands in when that link fails. Past grid points never change, so they are asked with force-cache.
const MIN_MS = 60000;
const hist = { byId: new Map(), copyBase: null, checkedAt: 0, loading: null, asked: new Set(), completeTo: null };

// `incomplete`: the fetcher found LTA's file cut off (gmapfetcher cameras.js jpegComplete). Only the manifest knows;
// a frame found by this page's own asks is unchecked until the fetcher's next run has copied it.
function addFrame(id, t, url, copy = null, incomplete = false) {
    if (!Number.isFinite(t) || typeof url !== 'string' || !/^https:\/\//.test(url)) return;
    if (!hist.byId.has(id)) hist.byId.set(id, new Map());
    const m = hist.byId.get(id), had = m.get(t);
    m.set(t, { t, url, copy: copy || had?.copy || null, incomplete: incomplete || !!had?.incomplete });
}
const feedFrames = (json) => (json?.items?.[0]?.cameras || []).forEach((c) => addFrame(c.camera_id, Date.parse(c.timestamp), c.image));

// Up to when the history is known to be complete: the manifest's newest frame for the camera furthest behind (as
// gmapfetcher cameras.js askSince), or the end of this page's last sweep in which every ask answered, whichever is
// later. The live frame alone says nothing about the frames before it, so it does not count. null: nothing yet.
function manifestSince(man) {
    let since = null;
    for (const list of Object.values(man?.cameras || {})) {
        const t = Date.parse(list?.at?.(-1)?.t);
        if (Number.isFinite(t) && (since == null || t < since)) since = t;
    }
    return since;
}

// Brings the history up to date (at most once a minute; callers share one load). Never rejects.
export function loadCameraHistory() {
    if (hist.loading) return hist.loading;
    if (Date.now() - hist.checkedAt < MIN_MS) return Promise.resolve();
    hist.loading = (async () => {
        const now = Date.now(), win = TUNING.cameraWindowMin * MIN_MS, step = TUNING.cameraProbeMin * MIN_MS;
        let since = hist.completeTo;
        try {
            const man = await fetchJson(API.cameraHistory, 15000);
            if (man?.version === 1 && man.cameras) {
                hist.copyBase = typeof man.copy_base === 'string' ? man.copy_base : null;
                for (const [id, list] of Object.entries(man.cameras)) for (const f of list || []) addFrame(id, Date.parse(f.t), f.url, f.copy, f.incomplete === true);
                const ms = manifestSince(man);
                if (ms != null && (since == null || ms > since)) since = ms;
            }
        } catch (err) {
            console.warn('camera history manifest failed:', err);
        }
        const floor = Math.max(now - win, since ?? -Infinity);
        const asks = [];
        for (let t = Math.floor(now / step) * step; t > floor; t -= step) if (t < now && !hist.asked.has(t)) asks.push(t);
        feedFrames(raw.cameras);
        let failed = 0;
        await pool(asks, 4, async (t) => {
            try {
                const res = await fetch(`${API.cameras}?date_time=${sgtParam(t)}`, { cache: 'force-cache' });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                feedFrames(await res.json());
                hist.asked.add(t);
            } catch (err) {
                failed++;
                console.warn('camera history ask failed:', sgtParam(t), err);
            }
        });
        if (!failed) hist.completeTo = Math.floor(now / step) * step;
        hist.checkedAt = Date.now();
    })().finally(() => { hist.loading = null; });
    return hist.loading;
}

// One camera's frames in the last hour, oldest first: [{ t, url, fallback, incomplete }]. The current frame is always last
// (from the live feed even before the history loads).
export function cameraFrames(id) {
    feedFrames(raw.cameras);
    const cut = Date.now() - TUNING.cameraWindowMin * MIN_MS;
    return [...(hist.byId.get(id)?.values() || [])]
        .filter((f) => f.t >= cut)
        .sort((a, b) => a.t - b.t)
        .map((f) => ({ t: f.t, url: f.url, fallback: f.copy && hist.copyBase ? hist.copyBase + f.copy : null, incomplete: f.incomplete }));
}

// Whether the fetcher found this frame cut off at LTA (false when unknown: not in the manifest yet).
export const frameIncomplete = (id, t) => !!hist.byId.get(id)?.get(t)?.incomplete;

// Every route with its geometry measured, for the map and the trip preview.
export function routeGeometry(cKey, dirKey) {
    const r = routeFeed(CROSSINGS[cKey].routes[dirKey]);
    if (!r || r.shape.length < 2) return null;
    return { ...r, pm: polyMeasure(r.shape), latest: r.readings.at(-1) || null };
}

// The roads beside the Woodlands route, in the page's direction, in two layers. To Johor: the approach roads to
// Woodlands (data/approach-roads.json), toward the checkpoint only. To Singapore: the route's own roads from JB
// through both checkpoints (data/approach-roads-my.json, the feed's `directions.MY_TO_SG`).
//   base:    every section of the network (the same file the fetcher matches onto), drawn continuously in the
//            unknown grey (config APPROACH_BASE) under the traffic colours, so a section with no reading shows as no
//            data;
//   overlay: runs of sections with traffic from approaches-tomtom.json, each run one colour (traffic.js on the
//            section's share of normal, km/h and class: a `checkpoint_sections` section is immigration, else its
//            road's name or TomTom road type decides, config TRAFFIC.classes), joined along their chain so a colour
//            changes only where the traffic does. The feed's `previous` run (1.21.0) holds a colour that only
//            wavers at a threshold (TRAFFIC.hysteresis). A section scored unknown is left to the base.
// Nothing at all (no base either) when the speeds are missing, older than TUNING.staleAfterMin or belong to another
// version of the shapes.
// Returns { base: [[[lat, lng], ...]], overlay: [{ score, color, c }] } with each line in travel order.
export function approachLayers(dirKey, now = Date.now()) {
    const feed = raw.approaches;
    const pick = (f) => (dirKey === 'SG_TO_MY' ? f : dirKey === 'MY_TO_SG' ? f?.directions?.MY_TO_SG : null);
    const a = pick(feed);
    const s = dirKey === 'SG_TO_MY' ? raw.approachShapes : dirKey === 'MY_TO_SG' ? raw.approachShapesMy : null;
    const none = { base: [], overlay: [] };
    if (!Array.isArray(s?.sections) || !Array.isArray(s?.chains)) return none;
    const base = [];
    for (const [first, count] of s.chains) {
        const c = [];
        for (let k = 0; k < count; k++) c.push(...s.sections[first + k][1].slice(k ? 1 : 0));
        base.push(c);
    }
    const t = parseSgt(feed?.updated_at_sgt);
    // No current data for this direction (none sent, stale, or for another version of the shapes): draw nothing, not
    // a bare base that could be read as a clear road.
    if (!Array.isArray(a?.speeds) || a.shapes !== s.version || !t || now - t > TUNING.staleAfterMin * 60000) return none;
    const types = feed.road_types || [];
    const checkpoint = new Set(s.checkpoint_sections || []);
    const inputsOf = (d) => {
        const m = new Map(d.speeds.map(([id, kmh, closed, rt]) => [id, { kmh, share: null, closed: closed === 1, rt }]));
        for (const [id, share, closed, rt] of d.relative || []) {
            const v = m.get(id);
            m.set(id, { kmh: v?.kmh ?? null, share, closed: closed === 1, rt: rt ?? v?.rt });
        }
        for (const [id, v] of m) {
            v.cls = classOf({ inCheckpoint: checkpoint.has(id), roadName: s.roads?.[s.sections[id]?.[0]], roadType: types[v.rt] ?? null });
        }
        return m;
    };
    const cur = inputsOf(a);
    // The run before, when it is for the same shapes and recent enough to count as the reading before this one.
    const H = TRAFFIC.hysteresis;
    const p = pick(feed.previous);
    const pt = parseSgt(feed.previous?.updated_at_sgt);
    const prev = H.readings > 1 && Array.isArray(p?.speeds) && p.shapes === s.version && pt && t - pt > 0 && t - pt <= H.maxGapMin * 60000
        ? inputsOf(p) : null;
    const overlay = [];
    for (const [first, count] of s.chains) {
        let run = null;
        for (let k = 0; k < count; k++) {
            const id = first + k, v = cur.get(id), c = s.sections[id][1];
            const score = v ? heldScore(v, prev?.has(id) ? scoreOf(prev.get(id)) : null) : null;
            if (score == null) { run = null; continue; }
            if (run && run.score === score) { run.c.push(...c.slice(1)); continue; }
            run = { score, color: scoreColor(score), c: [...c] };
            overlay.push(run);
        }
    }
    return { base, overlay };
}

export const feedTime = () => parseSgt(raw.traffic?.updated_at_sgt) || parseSgt(raw.routes?.updated_at_sgt);

// ── Queues and the line, by the classic route map's rules ───────────────────
// The queues come from the fetcher (services/gmapfetcher/routemap.js queuesAndSlowdowns): the slow line reaching a
// checkpoint, yellow included. LinkPulse draws and splits what the feed holds; it works out no queue of its own.
const queueRule = () => ({ ...QUEUE_RULE, ...(raw.routes?.queue_rule || {}) });

// One part's length (m) and time (s) from a reading's stretches between two shares of the route.
function partOf(reading, from, to) {
    const L = reading.distanceM || 0;
    let len = 0, sec = 0;
    for (const [f0, f1, kmh] of reading.segs) {
        const a = Math.max(f0, from), b = Math.min(f1, to);
        if (b <= a) continue;
        len += (b - a) * L;
        sec += ((b - a) * L) / (Math.max(kmh, 0.5) / 3.6);
    }
    return { len, sec };
}

// The line for one reading as [from, to, kmh] runs, by the rule's step 1 (classic routemap.js runsOf): a stretch
// shorter than minM is folded into its longer neighbour; a moving gap between two slow stretches, gapM or shorter
// and under gapKmh on average (or under 2 x minM at any speed), takes the faster neighbour's speed (the motorcycle
// lane moving beside a still car queue), unless the slow stretch behind it reaches into a checkpoint (traffic
// leaving the booths); neighbours in the same colour band are joined by the map.
export function lineRuns(reading, zones = []) {
    const L = reading.distanceM || 0;
    const R = queueRule();
    const p = reading.segs.filter(([a, b]) => b > a).map(([a, b, kmh]) => {
        const len = (b - a) * L;
        return { a, b, len, sec: len / (Math.max(kmh, 0.5) / 3.6) };
    });
    for (;;) {
        if (p.length < 2) break;
        let k = -1;
        for (let i = 0; i < p.length; i++) if (p[i].len < R.minM && (k < 0 || p[i].len < p[k].len)) k = i;
        if (k < 0) break;
        const j = k === 0 ? 1 : k === p.length - 1 ? k - 1 : (p[k - 1].len >= p[k + 1].len ? k - 1 : k + 1);
        const [x, y] = j < k ? [j, k] : [k, j];
        p.splice(x, 2, { a: p[x].a, b: p[y].b, len: p[x].len + p[y].len, sec: p[x].sec + p[y].sec });
    }
    for (const q of p) q.shown = (q.len / q.sec) * 3.6;
    const slow = (i) => p[i].shown < R.slowKmh;
    for (let i = 1; i < p.length; i++) {
        if (slow(i) || !slow(i - 1)) continue;
        let j = i;
        while (j < p.length && !slow(j)) j++;
        if (j === p.length) break;
        if (zones.some((z) => p[i - 1].a < z.to && p[i - 1].b > z.from)) { i = j; continue; }
        let len = 0, sec = 0;
        for (let k = i; k < j; k++) { len += p[k].len; sec += p[k].sec; }
        if (len < 2 * R.minM || (len <= R.gapM && (len / sec) * 3.6 < R.gapKmh)) {
            const shown = Math.max(p[i - 1].shown, p[j].shown);
            for (let k = i; k < j; k++) p[k].shown = shown;
        }
        i = j;
    }
    return p.map((q) => [q.a, q.b, q.shown]);
}

// One reading's line as pieces with their traffic inputs: [[from, to, { share, kmh, cls }]], shares of the route.
// share, the tiles' km/h and TomTom's road type come from `rel` (Woodlands; a gap up to TRAFFIC.fillGapM takes the
// piece before it); the route's km/h from lineRuns (the classic line: short stretches folded in, short moving gaps
// filled). km/h is the tiles' or the route's by TRAFFIC.speedSource, each falling back to the other. The class:
// inside a checkpoint zone immigration, else traffic.js classOf (route overrides by metres, road type, default).
function readingPieces(reading, zones, routeId) {
    const L = reading.distanceM || 0;
    const kmhRuns = lineRuns(reading, zones);
    const types = raw.routes?.reading_format?.road_types || [];
    const rel = [];
    if (reading.rel) {
        const gap = L ? TRAFFIC.fillGapM / L : 0;
        for (const r of [...reading.rel].sort((x, y) => x[0] - y[0])) {
            const prev = rel.at(-1);
            if (prev && r[0] > prev[1] && r[0] - prev[1] <= gap) prev[1] = r[0];
            rel.push([...r]);
        }
    }
    const overrides = L ? (TRAFFIC.classes.routes?.[routeId] || []).flatMap((o) => [o.fromM / L, o.toM / L]) : [];
    const cuts = [...new Set([0, 1, ...kmhRuns.flatMap(([a, b]) => [a, b]), ...rel.flatMap(([a, b]) => [a, b]),
        ...zones.flatMap((z) => [z.from, z.to]), ...overrides])]
        .filter((x) => x >= 0 && x <= 1).sort((x, y) => x - y);
    const out = [];
    for (let i = 1; i < cuts.length; i++) {
        const a = cuts[i - 1], b = cuts[i], m = (a + b) / 2;
        const r = rel.find(([x, y]) => m >= x && m < y);
        const k = kmhRuns.find(([x, y]) => m >= x && m < y);
        const tileKmh = typeof r?.[3] === 'number' ? r[3] : null;
        const routeKmh = k ? k[2] : null;
        const kmh = TRAFFIC.speedSource === 'route' ? routeKmh ?? tileKmh : tileKmh ?? routeKmh;
        const roadType = typeof r?.[4] === 'number' ? types[r[4]] ?? null : null;
        const cls = classOf({ inCheckpoint: zones.some((z) => m >= z.from && m <= z.to), routeId, m: m * L, roadType });
        // tileKmh, routeKmh and roadType ride along for the backend's road colours page; scoring reads share, kmh, cls.
        out.push([a, b, { share: r ? r[2] : null, kmh, cls, tileKmh, routeKmh, roadType }]);
    }
    return out;
}

// The route's line in traffic colours for its latest reading: [[from, to, color]], neighbours in the same colour
// joined. Each piece is scored by traffic.js (config TRAFFIC). The colour is held over the last
// TRAFFIC.hysteresis.readings readings: each one's score at a point starts from the one before it there
// (heldScore), so a value wavering at a threshold keeps its colour. `g` is routeGeometry's route.
export function trafficRuns(g) {
    return trafficScores(g).map(([a, b, score]) => [a, b, scoreColor(score)]);
}

// The same as [[from, to, score]] (score 0-4, or null for unknown), neighbours with the same score joined.
export function trafficScores(g) {
    return g?.latest ? joinRuns(heldPieces(g, g.latest)) : [];
}

// One reading's pieces, each [from, to, shown score, input], its score held over the readings before it (up to
// TRAFFIC.hysteresis.readings, none more than maxGapMin apart).
function heldPieces(g, latest) {
    const H = TRAFFIC.hysteresis;
    const chain = [latest];
    for (let i = g.readings.indexOf(latest) - 1; i >= 0 && chain.length < H.readings; i--) {
        if (chain[0].t - g.readings[i].t > H.maxGapMin * 60000) break;
        chain.unshift(g.readings[i]);
    }
    let shown = null;
    for (const r of chain) {
        shown = readingPieces(r, g.zones, g.id).map(([a, b, input]) => {
            const m = (a + b) / 2;
            const before = shown?.find(([x, y]) => m >= x && m < y);
            return [a, b, heldScore(input, before ? before[2] : null), input];
        });
    }
    return shown;
}

// ── Backend: road colours, piece by piece ───────────────────────────────────
// For hosting/backend/colours.html: the route feed (and Woodlands' Google times) alone, without the rest of the app.
export async function loadRoutes() {
    await Promise.all([grab('routes', API.routes), grab('traffic', API.traffic)]);
    status.fetchedAt = Date.now();
    return { ok: !!raw.routes, error: status.errors.routes || null, updated: parseSgt(raw.routes?.updated_at_sgt) };
}

// Every reading of a crossing in a direction from the last `windowMin` minutes of the feed, newest first, with each
// piece of road as LinkPulse colours it: its inputs (tile km/h, route km/h, share of normal, the normal speed they
// imply, TomTom road type, class, checkpoint), the parts of its score (A share, B km/h), its score on
// this reading alone and the score shown after the hold. The same code as the site's line (readingPieces,
// heldPieces), so the page cannot drift from it.
// TomTom's normal (free-flow) speed, tile km/h / share, with the range the rounding of both allows (for the
// tooltip): the km/h to 1 (gmapfetcher 1.22.0) or, on older readings, in steps of 5 (`kmhStep`); the share to 3
// decimals (1.23.0) or 2 (`shareStep`). None where either is 0 or missing: a standing road says nothing about its
// normal speed.
export function normalSpeed(tileKmh, share, kmhStep = 1, shareStep = 0.001) {
    if (!(tileKmh > 0) || !(share > 0)) return null;
    const e = kmhStep / 2, s = shareStep / 2;
    return { kmh: tileKmh / share, lo: Math.max(0, tileKmh - e) / Math.min(1, share + s), hi: (tileKmh + e) / Math.max(0.0001, share - s) };
}
// A reading's km/h step: 5 when every tile km/h in it sits on TomTom's old steps (0, 3, 5, 10 ...), else 1.
const kmhStepOf = (inputs) => {
    const v = inputs.map((i) => i.tileKmh).filter((k) => typeof k === 'number');
    return v.length && v.every((k) => k % 5 === 0 || k === 3) ? 5 : 1;
};
// A reading's share step: 0.001 when any share in it has a third decimal, else 0.01.
const shareStepOf = (inputs) => (inputs.some((i) => typeof i.share === 'number' && Math.abs(i.share * 100 - Math.round(i.share * 100)) > 1e-6) ? 0.001 : 0.01);
// One reading's pieces for the backend's road colours page (colourDetail): each piece's inputs, the parts of its score
// and the score shown, neighbours that differ only in the route's own km/h joined. `g` is routeGeometry's route.
export function detailPieces(g, r) {
    const L = r.distanceM || 0;
    // Pieces that differ only in the route's own km/h (cut at its stretches, not used while the tile has a
    // speed) are joined. `sections` keeps each stretch, { fromM, toM, routeKmh } in the order driven (neighbours
    // at the same km/h as one), for the page to list; routeKmh / routeKmhMax are their lowest and highest.
    const same = ['zone', 'roadType', 'cls', 'tileKmh', 'kmh', 'share', 'a', 'b', 'score', 'shown'];
    const pieces = [];
    const held = heldPieces(g, r);
    const step = kmhStepOf(held.map((h) => h[3])), shareStep = shareStepOf(held.map((h) => h[3]));
    for (const [a, b, shown, input] of held) {
        const m = (a + b) / 2;
        const parts = scoreParts(input);
        const share = typeof input.share === 'number' ? input.share : null;
        const p = {
            fromM: a * L, toM: b * L,
            zone: g.zones.find((z) => m >= z.from && m <= z.to)?.name || null,
            roadType: input.roadType, cls: input.cls,
            tileKmh: input.tileKmh, routeKmh: input.routeKmh, routeKmhMax: input.routeKmh, kmh: input.kmh, share,
            normalKmh: normalSpeed(input.tileKmh, share, step, shareStep)?.kmh ?? null,
            normalLo: normalSpeed(input.tileKmh, share, step, shareStep)?.lo ?? null,
            normalHi: normalSpeed(input.tileKmh, share, step, shareStep)?.hi ?? null,
            a: parts.a, b: parts.b, score: parts.score, shown,
            sections: [{ fromM: a * L, toM: b * L, routeKmh: input.routeKmh }],
        };
        const last = pieces.at(-1);
        if (last && same.every((k) => last[k] === p[k])) {
            last.toM = p.toM;
            const s = last.sections.at(-1);
            if (s.routeKmh === p.routeKmh) s.toM = p.toM;
            else last.sections.push(p.sections[0]);
            if (p.routeKmh != null) {
                last.routeKmh = last.routeKmh == null ? p.routeKmh : Math.min(last.routeKmh, p.routeKmh);
                last.routeKmhMax = last.routeKmhMax == null ? p.routeKmh : Math.max(last.routeKmhMax, p.routeKmh);
            }
        } else pieces.push(p);
    }
    return pieces;
}

export function colourDetail(cKey, dirKey, windowMin = 30) {
    const g = routeGeometry(cKey, dirKey);
    if (!g?.latest) return null;
    const google = cKey === 'woodlands' ? gmapsSeries(dirKey) : [];
    const from = g.latest.t - windowMin * 60000;
    const readings = g.readings.filter((r) => r.t > from).reverse().map((r) => {
        const L = r.distanceM || 0;
        const gp = google.filter((p) => Math.abs(p.t - r.t) <= 10 * 60000).sort((x, y) => Math.abs(x.t - r.t) - Math.abs(y.t - r.t))[0];
        const pieces = detailPieces(g, r);
        return { t: r.t, min: r.min, rawMin: r.rawMin, free: r.free, typical: r.typical, distanceM: L, google: gp ? { t: gp.t, min: gp.min } : null, pieces };
    });
    return { id: g.id, name: g.name, zones: g.zones, readings };
}

// Each checkpoint's queue on a route's latest reading, by the colours (config TRAFFIC.queue): from its tail back up
// the road to its exit, as { cp, from, to, back } in shares of the route, or null with no queue. The tail: walking
// back from the checkpoint's entry over pieces scored queue.minScore or worse (yellow and worse) to the first green
// or grey piece, or the previous checkpoint's exit (then `back`: a tailback to it) or the route's start. With no
// queue outside, the first piece inside the checkpoint scored queue.checkpointMinScore or worse (orange and worse),
// yellow there being normal processing. The checkpoint itself, booths included, is part of the same wait. `route`:
// routeFeed's (readings, zones, id).
export function colourQueues(route) {
    const latest = route?.readings?.at(-1);
    if (!latest || !route.zones?.length) return [];
    const runs = trafficScores({ ...route, latest });
    const Q = TRAFFIC.queue, eps = 1e-6;
    const zones = [...route.zones].sort((a, b) => a.from - b.from);
    return zones.map((z, i) => {
        const legStart = i ? zones[i - 1].to : 0;
        let tail = z.from;
        for (let k = runs.length - 1; k >= 0; k--) {
            const [a, b, score] = runs[k];
            if (a >= z.from - eps) continue;      // inside or past the checkpoint
            if (b <= legStart + eps) break;       // before this leg
            if (Math.min(b, z.from) < tail - eps) break; // not touching the queue so far
            if (score == null || score < Q.minScore) break;
            tail = Math.max(a, legStart);
        }
        if (tail < z.from - eps) return { cp: z.name, from: tail, to: z.to, back: tail <= legStart + eps && i > 0 };
        const inside = runs.find(([a, b, score]) => b > z.from + eps && a < z.to - eps && score != null && score >= Q.checkpointMinScore);
        return inside ? { cp: z.name, from: Math.max(inside[0], z.from), to: z.to, back: false } : null;
    });
}

function joinRuns(runs) {
    const out = [];
    for (const [a, b, color] of runs) {
        const last = out.at(-1);
        if (last && last[2] === color && Math.abs(last[1] - a) < 1e-9) last[1] = b;
        else out.push([a, b, color]);
    }
    return out;
}

// Whole minutes that add up to `total`: `secs` shared out by largest remainder.
function splitMinutes(secs, total) {
    const sum = secs.reduce((a, b) => a + b, 0);
    if (!sum || total <= 0) return secs.map(() => 0);
    const exact = secs.map((x) => (x / sum) * total);
    const out = exact.map(Math.floor);
    let left = total - out.reduce((a, b) => a + b, 0);
    exact.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
    return out;
}

// The queue breakdown for one crossing and direction, as on the classic map: two clearances, from the start of
// the line to the first checkpoint's exit, then on to the end, each with its checkpoint's country, the queue into
// it (by the colours, colourQueues) and its minutes. All from the route reading (TomTom), as on the classic map: `min` is the reading's trip
// time, and each clearance's minutes are its share of it by the reading's time on each part, so they add up to
// `min`. For Woodlands this is not the Google travel time the rest of LinkPulse shows (a different provider;
// LinkPulse moves to the route feed everywhere later). null without geometry, or a reading older than
// TUNING.staleAfterMin.
export function breakdown(cKey, dirKey, now = Date.now()) {
    const r = routeFeed(CROSSINGS[cKey].routes[dirKey]);
    const reading = r?.readings.at(-1);
    if (!reading || !r.zones.length || now - reading.t > TUNING.staleAfterMin * 60000) return null;
    const zones = [...r.zones].sort((a, b) => a.from - b.from);
    const legs = [{ from: 0, to: zones[0].to, cp: zones[0] }];
    if (zones[0].to < 1) legs.push({ from: zones[0].to, to: 1, cp: zones[1] || null });
    const total = Math.round(reading.min);
    const mins = splitMinutes(legs.map((l) => partOf(reading, l.from, l.to).sec), total);
    const queues = colourQueues(r);
    return {
        min: total,
        at: reading.t,
        known: true,
        legs: legs.map((l, i) => {
            const span = l.cp ? queues.find((q) => q?.cp === l.cp.name) || null : null;
            return {
                country: l.cp ? CHECKPOINT_COUNTRY[l.cp.name] || l.cp.name : '',
                checkpoint: l.cp?.name || null,
                queueM: span ? partOf(reading, span.from, span.to).len : 0,
                queue: span,
                back: !!span?.back && i > 0,
                min: mins[i],
            };
        }),
    };
}
