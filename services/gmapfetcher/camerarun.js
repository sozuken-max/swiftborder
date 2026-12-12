// One camera-history run (cameras.js), with the bucket and fetch passed in so tests run it without Google clients.
import {
  FEED_URL, askSince, buildManifest, copyName, framesFromManifest, mergeFrames, parseFeed, probeTimes, pruneFrames,
  jpegComplete, sgtParam, staleCopies,
} from './cameras.js';

// Runs `fn` over `items`, at most `limit` at a time.
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

// Reads its own last manifest to know what it has, asks the feed for the current frame and for the grid points
// since its newest frame, copies the new frames if `copy` (marking any LTA cut off: cameras.js jpegComplete), deletes copies past the window and writes the manifest.
// Never throws: like the approach roads, the cameras are a picture beside the routes. A feed answer that fails leaves
// its frame out (the viewer shows what there is); nothing found at all writes nothing, so the site keeps the last
// manifest. `bucket` is a @google-cloud/storage Bucket (file().download/save/delete, getFiles).
export async function runCameraHistory({ bucket, now, object, ids, windowMin, probeMin, copy, copyBase, fetchFn = fetch }) {
  const errors = [];
  const note = (where, err) => errors.push(`${where}: ${String(err?.message || err).slice(0, 200)}`);
  try {
    let byId = new Map();
    try {
      const [buf] = await bucket.file(object).download();
      byId = framesFromManifest(JSON.parse(buf.toString('utf8')));
    } catch (err) {
      if (err?.code !== 404) note('manifest read', err); // a first run has none
    }
    pruneFrames(byId, now, windowMin);
    const asks = [null, ...probeTimes(now, askSince(byId), { windowMin, probeMin })];
    const answers = await pool(asks, 4, async (t) => {
      const url = t == null ? FEED_URL : `${FEED_URL}?date_time=${sgtParam(t)}`;
      try {
        const res = await fetchFn(url, { signal: AbortSignal.timeout(10000) });
        if (!res.ok) throw new Error(`HTTP_${res.status}`);
        return parseFeed(await res.json(), ids);
      } catch (err) {
        note(t == null ? 'feed now' : `feed ${sgtParam(t)}`, err);
        return [];
      }
    });
    const added = mergeFrames(byId, answers.flat());
    pruneFrames(byId, now, windowMin);
    if (!byId.size) return { asked: asks.length, added: 0, frames: 0, errors };

    let copied = 0, deleted = 0, incomplete = 0;
    if (copy) {
      // Every frame in the window without a copy: the new ones, and any whose copy failed last time.
      const todo = [...byId.entries()].flatMap(([id, m]) => [...m.values()].filter((f) => !f.copy).map((frame) => ({ id, frame })));
      await pool(todo, 4, async ({ id, frame }) => {
        try {
          const res = await fetchFn(frame.url, { signal: AbortSignal.timeout(15000) });
          if (!res.ok) throw new Error(`HTTP_${res.status}`);
          const name = copyName(id, frame.t);
          const bytes = Buffer.from(await res.arrayBuffer());
          // Kept and copied all the same (the copy is what LTA sent); the manifest says it is cut off.
          frame.incomplete = !jpegComplete(bytes);
          await bucket.file(name).save(bytes, {
            contentType: 'image/jpeg',
            resumable: false,
            // One name per frame, never rewritten: a browser may keep it as long as it likes.
            metadata: { cacheControl: 'public, max-age=31536000, immutable' },
          });
          frame.copy = name;
          copied++;
          if (frame.incomplete) incomplete++;
        } catch (err) {
          note(`copy ${id}`, err);
        }
      });
      try {
        const [files] = await bucket.getFiles({ prefix: 'cameras/' });
        const stale = staleCopies(files.map((f) => f.name), now, { windowMin });
        await pool(stale, 8, (name) => bucket.file(name).delete({ ignoreNotFound: true }).then(() => { deleted++; }, (err) => note('delete', err)));
      } catch (err) {
        note('list copies', err);
      }
    }

    const manifest = buildManifest(byId, { now, windowMin, probeMin, copyBase: copy ? copyBase : null });
    await bucket.file(object).save(JSON.stringify(manifest), {
      contentType: 'application/json',
      resumable: false,
      gzip: true, // about 16 KB of JSON, a few KB gzipped; the next run's download() unzips it
      // Short: the site asks again on every viewer open, and only new frames are fetched after it.
      metadata: { cacheControl: 'public, max-age=60' },
    });
    const frames = [...byId.values()].reduce((n, m) => n + m.size, 0);
    return { asked: asks.length, added: added.length, frames, cameras: byId.size, copied, incomplete, deleted, errors };
  } catch (err) {
    note('cameras', err);
    console.error('[cameras] failed:', errors.at(-1));
    return { errors };
  }
}
