// LinkPulse's camera history: the last CAMERA_WINDOW_MIN of LTA traffic-camera frames for each camera, so the
// site's camera viewer can play the queue back. Pure helpers; index.js runCameras does the fetching and writing.
//
// The feed (data.gov.sg traffic-images) answers `?date_time=T` with each camera's newest frame at or before T. LTA
// posts a frame about every 5 minutes (280-320 s apart on 2026-12-12, all cameras together), so asking at points
// PROBE_MIN apart, PROBE_MIN below the shortest gap, returns every frame between them. Each run asks only for the
// time since the newest frame it already has (read back from its last manifest), so it works the same whether the
// fetcher runs every 5, 10 or 20 minutes; a first run, or one after a long gap, asks across the whole window.
// The ask points sit on a fixed grid (multiples of PROBE_MIN since the epoch), so the same point is never asked
// twice for different minutes and a browser that asks the same points (LinkPulse fills the gap since the last run
// the same way) gets them from its cache.

export const FEED_URL = 'https://api.data.gov.sg/v1/transport/traffic-images';
export const DEFAULTS = {
  windowMin: 60,
  probeMin: 4,
  // The cameras LinkPulse shows (hosting/linkpulse/js/config.js CROSSINGS); the feed carries others.
  ids: ['2701', '2702', '2703', '2704', '2705', '2706', '4703', '4712', '4713', '4714', '4716'],
  // A copy is kept this long past the window, so a page still holding the previous manifest finds its copies.
  copyGraceMin: 30,
};
export const MANIFEST_VERSION = 1;
const MIN = 60 * 1000;
const SGT_MS = 8 * 60 * MIN;

// Epoch ms -> "YYYY-MM-DDTHH:MM:SS", Singapore wall clock, the form the feed's date_time takes.
export function sgtParam(ms) {
  return new Date(ms + SGT_MS).toISOString().slice(0, 19);
}

// The grid points to ask, newest first: every multiple of probeMin after `since` (exclusive) up to `now`, and never
// before now - windowMin. `since` null: the whole window. The current frame (no date_time) is asked separately.
export function probeTimes(now, since, { windowMin = DEFAULTS.windowMin, probeMin = DEFAULTS.probeMin } = {}) {
  const step = probeMin * MIN;
  const floor = Math.max(now - windowMin * MIN, since ?? -Infinity);
  const out = [];
  for (let t = Math.floor(now / step) * step; t > floor; t -= step) if (t < now) out.push(t);
  return out;
}

// One feed answer -> [{ id, t (epoch ms), url, md5 }] for the cameras in `ids`. Bad entries are skipped.
export function parseFeed(json, ids = DEFAULTS.ids) {
  const cams = json?.items?.[0]?.cameras;
  if (!Array.isArray(cams)) return [];
  const want = new Set(ids);
  const out = [];
  for (const c of cams) {
    const t = Date.parse(c?.timestamp);
    if (!want.has(c?.camera_id) || !Number.isFinite(t) || typeof c.image !== 'string' || !/^https:\/\//.test(c.image)) continue;
    out.push({ id: c.camera_id, t, url: c.image, md5: c.image_metadata?.md5 ?? null });
  }
  return out;
}

// The previous manifest -> Map id -> Map t -> frame. Anything unreadable starts empty (a full-window run).
export function framesFromManifest(manifest) {
  const byId = new Map();
  if (manifest?.version !== MANIFEST_VERSION || typeof manifest.cameras !== 'object' || !manifest.cameras) return byId;
  for (const [id, list] of Object.entries(manifest.cameras)) {
    if (!Array.isArray(list)) continue;
    const m = new Map();
    for (const f of list) {
      const t = Date.parse(f?.t);
      if (Number.isFinite(t) && typeof f.url === 'string') m.set(t, { t, url: f.url, md5: f.md5 ?? null, copy: f.copy ?? null, incomplete: f.incomplete === true });
    }
    if (m.size) byId.set(id, m);
  }
  return byId;
}

// Adds new frames (parseFeed output) to `byId`; a frame already there keeps its copy. Returns the frames added.
export function mergeFrames(byId, frames) {
  const added = [];
  for (const f of frames) {
    if (!byId.has(f.id)) byId.set(f.id, new Map());
    const m = byId.get(f.id);
    if (m.has(f.t)) continue;
    const frame = { t: f.t, url: f.url, md5: f.md5, copy: null, incomplete: false };
    m.set(f.t, frame);
    added.push({ id: f.id, frame });
  }
  return added;
}

// Drops frames older than the window, in place.
export function pruneFrames(byId, now, windowMin = DEFAULTS.windowMin) {
  const cut = now - windowMin * MIN;
  for (const [id, m] of byId) {
    for (const t of m.keys()) if (t < cut) m.delete(t);
    if (!m.size) byId.delete(id);
  }
}

// Where to ask from: the newest frame of the camera that is furthest behind, so no camera misses one. Cameras that
// have never had a frame do not hold the others back (the feed may not carry them at all). null: nothing yet.
export function askSince(byId) {
  let since = null;
  for (const m of byId.values()) {
    const newest = Math.max(...m.keys());
    if (since == null || newest < since) since = newest;
  }
  return since;
}

// Whether a JPEG's bytes run to its end-of-image marker (FF D9). LTA sometimes publishes a frame cut off part way
// (camera 2702 at 22:01 and 22:21 SGT on 2026-12-12: exactly 8192 bytes, the top strip of the picture, and the feed's
// md5 is of the cut-off file, so it is broken at the source and no re-download mends it). A browser still fires `load`
// for such a file, so the site cannot tell; the fetcher, which holds the bytes, marks the frame `incomplete` in the
// manifest and the viewer says so. The marker is looked for in the last 32 bytes, as some encoders pad after it;
// inside the picture data FF is always followed by 00 or a restart marker, so FF D9 means the end.
export function jpegComplete(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return false;
  for (let i = buf.length - 2; i >= Math.max(2, buf.length - 32); i--) if (buf[i] === 0xff && buf[i + 1] === 0xd9) return true;
  return false;
}

// The copy's object name: cameras/<id>/<YYYYMMDD-HHMMSS>.jpg (the frame's Singapore time), one per frame.
export function copyName(id, t) {
  const s = sgtParam(t);
  return `cameras/${id}/${s.slice(0, 10).replaceAll('-', '')}-${s.slice(11).replaceAll(':', '')}.jpg`;
}

// The frame time a copy's name stands for (epoch ms), or null for a name this module did not write.
export function copyTime(name) {
  const m = /^cameras\/[^/]+\/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.jpg$/.exec(name);
  return m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+08:00`) : null;
}

// Copies to delete: those whose frame is older than the window plus the grace.
export function staleCopies(names, now, { windowMin = DEFAULTS.windowMin, copyGraceMin = DEFAULTS.copyGraceMin } = {}) {
  const cut = now - (windowMin + copyGraceMin) * MIN;
  return names.filter((n) => {
    const t = copyTime(n);
    return t != null && t < cut;
  });
}

// The manifest the site reads: each camera's frames oldest first, times as Singapore ISO strings.
export function buildManifest(byId, { now, windowMin = DEFAULTS.windowMin, probeMin = DEFAULTS.probeMin, copyBase = null }) {
  const cameras = {};
  for (const id of [...byId.keys()].sort()) {
    cameras[id] = [...byId.get(id).values()]
      .sort((a, b) => a.t - b.t)
      .map((f) => ({ t: `${sgtParam(f.t)}+08:00`, url: f.url, ...(f.md5 ? { md5: f.md5 } : {}), ...(f.copy ? { copy: f.copy } : {}), ...(f.incomplete ? { incomplete: true } : {}) }));
  }
  return { version: MANIFEST_VERSION, updated_at: `${sgtParam(now)}+08:00`, window_min: windowMin, probe_min: probeMin, ...(copyBase ? { copy_base: copyBase } : {}), cameras };
}

// Comma list of camera ids from an env var; unset or empty: the defaults.
export function parseIds(value) {
  if (value == null || value.trim() === '') return DEFAULTS.ids;
  const ids = value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.every((s) => /^\d{4}$/.test(s))) throw new Error(`CAMERA_IDS must be 4-digit LTA camera ids, got ${value}`);
  return ids;
}

// A whole number of minutes in [lo, hi] from an env var; unset or empty: the fallback.
export function parseMinutes(name, value, fallback, lo, hi) {
  if (value == null || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name} must be a whole number of minutes from ${lo} to ${hi}, got ${value}`);
  return n;
}
