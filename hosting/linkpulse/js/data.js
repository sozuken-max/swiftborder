// Data layer: fetches the public feeds (read-only) and turns them into one model per
// crossing and direction. Nothing here writes anywhere.
import { API, CROSSINGS, DIRS, TUNING } from './config.js';
import { parseSgt, fetchJson, mean, polyMeasure } from './util.js';

const raw = { traffic: null, routes: null, curve: null, baseline: null, cameras: null };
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

// Travel times, routes, the typical day and the cameras together; the forecast curve on
// its own, because a cold forecast-api can take a minute and a half to answer.
export async function refreshAll() {
    status.loading = true;
    await Promise.all([
        grab('traffic', API.traffic),
        grab('routes', API.routes),
        grab('baseline', `${API.forecast}?baseline=profile&hours=24`, 60000),
        grab('cameras', API.cameras),
    ]);
    status.loading = false;
    status.fetchedAt = Date.now();
    emit();
    refreshCurve();
}

export async function refreshCameras() {
    await grab('cameras', API.cameras);
    emit();
}

let curveInFlight = null;
export function refreshCurve() {
    if (curveInFlight) return curveInFlight;
    status.curve = 'loading';
    const slow = setTimeout(() => { if (status.curve === 'loading') { status.curve = 'warming'; emit(); } }, 4000);
    curveInFlight = grab('curve', `${API.forecast}?curve=forecast&hours=5`, TUNING.curveTimeoutMs)
        .then(() => { status.curve = raw.curve ? 'ready' : 'error'; })
        .finally(() => { clearTimeout(slow); curveInFlight = null; emit(); });
    return curveInFlight;
}

// ── Series ──────────────────────────────────────────────────────────────────
function gmapsSeries(dirKey) {
    const s = raw.traffic?.series?.[DIRS[dirKey].gmaps];
    if (!s) return [];
    return s.points
        .map(([ts, sec]) => ({ t: parseSgt(ts), min: sec == null ? null : sec / 60 }))
        .filter((p) => p.t != null && p.min != null);
}

function tomtomRoute(routeId) {
    const r = raw.routes?.routes?.[routeId];
    if (!r) return null;
    const readings = (r.readings || [])
        .map((x) => ({
            t: parseSgt(x.t),
            min: x.sec != null ? x.sec / 60 : null,
            typical: x.typical_sec != null ? x.typical_sec / 60 : null,
            free: x.free_sec != null ? x.free_sec / 60 : null,
            distanceM: x.distance_m,
            segs: x.segs || [],
            queues: x.queues || [],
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
        .filter((p) => !Number.isNaN(p.t) && p.min != null);
}

function baselineFor(dirKey) {
    const d = raw.baseline?.directions?.[dirKey];
    if (!Array.isArray(d)) return [];
    return d.map((b) => ({ t: Date.parse(b.bin_start), min: b.forecast_min })).filter((b) => !Number.isNaN(b.t) && b.min != null);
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

const queueMetres = (reading) =>
    reading ? reading.queues.reduce((a, q) => a + Math.max(0, q.to - q.from) * (reading.distanceM || 0), 0) : 0;

// ── Model ───────────────────────────────────────────────────────────────────
// One crossing in one direction: the minutes shown everywhere in the app for it.
export function crossing(cKey, dirKey, now = Date.now()) {
    const c = CROSSINGS[cKey];
    const route = tomtomRoute(c.routes[dirKey]);
    const latest = route?.readings.at(-1) || null;
    let history, usual = null, forecast = [], typicalAhead = [], typicalPast = [];

    if (cKey === 'woodlands') {
        history = gmapsSeries(dirKey);
        forecast = curveFor(dirKey);
        typicalAhead = baselineFor(dirKey);
        const b = typicalAhead.find((x) => Math.abs(x.t - now) <= 15 * 60000) || null;
        const f = forecast[0];
        usual = b ? { min: b.min, label: 'typical' } : f?.base != null ? { min: f.base, label: 'typical' } : null;
    } else {
        history = route ? route.readings.map((r) => ({ t: r.t, min: r.min })) : [];
        typicalPast = route ? route.readings.filter((r) => r.typical != null).map((r) => ({ t: r.t, min: r.typical })) : [];
        usual = latest?.typical != null ? { min: latest.typical, label: 'typical' } : null;
    }

    const last = history.at(-1) || null;
    const stale = !last || now - last.t > TUNING.staleAfterMin * 60000;
    return {
        key: cKey,
        name: c.name,
        short: c.short,
        source: c.source,
        dir: dirKey,
        now: stale ? null : last.min,
        at: last?.t ?? null,
        stale,
        history,
        forecast,
        typicalAhead,
        typicalPast,
        usual,
        trend: last ? trendOf(history, last.t) : { key: 'flat', text: 'Steady' },
        queueM: queueMetres(latest),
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

// LTA cameras for one crossing: [{ id, label, image, at, lat, lon }].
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
            };
        })
        .filter(Boolean);
}
export const heroCamera = (cKey) => cameras(cKey).find((c) => c.id === CROSSINGS[cKey].hero) || cameras(cKey)[0] || null;

// Every TomTom route with its geometry measured, for the map and the trip preview.
export function routeGeometry(cKey, dirKey) {
    const r = tomtomRoute(CROSSINGS[cKey].routes[dirKey]);
    if (!r || r.shape.length < 2) return null;
    return { ...r, pm: polyMeasure(r.shape), latest: r.readings.at(-1) || null };
}

export const feedTime = () => parseSgt(raw.traffic?.updated_at_sgt) || parseSgt(raw.routes?.updated_at_sgt);
