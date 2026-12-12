import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCameraHistory } from '../camerarun.js';
import { copyTime } from '../cameras.js';

const MIN = 60000;
const at = (s) => Date.parse(`${s}+08:00`);
const sgt = (ms) => new Date(ms + 8 * 60 * MIN).toISOString().slice(0, 19);

// LTA: every camera posts together, gaps cycling 320, 280, 300 s, from 17:00:10 for three hours.
function ltaTimes() {
  const out = [];
  const gaps = [320, 280, 300];
  for (let t = at('2026-12-12T17:00:10'), i = 0; t < at('2026-12-12T20:00:00'); t += gaps[i++ % 3] * 1000) out.push(t);
  return out;
}
const LTA = ltaTimes();
const IDS = ['2701', '4703'];

// The feed: ?date_time=T -> each camera's newest frame at or before T; no date_time -> the newest before `clock()`.
// Images are a JPEG's start marker, the url and its end marker; `cut(url)` leaves the end marker off, as LTA's
// cut-off frames do.
function fakeFetch(clock, { fail = () => false, cut = () => false } = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    if (fail(url)) return { ok: false, status: 503 };
    if (url.startsWith('https://img/')) {
      const bytes = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from(url), Buffer.from(cut(url) ? [] : [0xff, 0xd9])]);
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
    }
    const m = /date_time=([^&]+)/.exec(url);
    const t = m ? at(m[1]) : clock();
    const f = LTA.filter((x) => x <= t).at(-1);
    return { ok: true, json: async () => ({ items: [{ cameras: IDS.map((id) => ({
      camera_id: id, timestamp: `${sgt(f)}+08:00`, image: `https://img/${id}/${f}.jpg`, image_metadata: { md5: `${id}${f}` },
    })) }] }) };
  };
  return Object.assign(fn, { calls });
}

// An in-memory bucket with the calls camerarun.js makes.
function fakeBucket() {
  const objects = new Map();
  return {
    objects,
    file: (name) => ({
      download: async () => { if (!objects.has(name)) throw Object.assign(new Error('No such object'), { code: 404 }); return [objects.get(name).data]; },
      save: async (data, opts) => { objects.set(name, { data: Buffer.from(data), opts }); },
      delete: async () => { objects.delete(name); },
    }),
    getFiles: async ({ prefix }) => [[...objects.keys()].filter((n) => n.startsWith(prefix)).map((name) => ({ name }))],
  };
}

const opts = { object: 'camera-history.json', ids: IDS, windowMin: 60, probeMin: 4, copyBase: 'https://storage.googleapis.com/b/' };

for (const cadence of [5, 10, 20]) {
  test(`every ${cadence} min: the manifest always holds every LTA frame of the last hour, copies included`, async () => {
    const bucket = fakeBucket();
    let now = at('2026-12-12T18:00:30');
    const fetchFn = fakeFetch(() => now);
    for (; now <= at('2026-12-12T19:59:30'); now += cadence * MIN) {
      const r = await runCameraHistory({ bucket, now, copy: true, fetchFn, ...opts });
      assert.deepEqual(r.errors, []);
      const man = JSON.parse(bucket.objects.get('camera-history.json').data);
      const want = LTA.filter((t) => t >= now - 60 * MIN && t <= now).map((t) => `${sgt(t)}+08:00`);
      for (const id of IDS) {
        assert.deepEqual(man.cameras[id].map((f) => f.t), want, `${sgt(now)} camera ${id}`);
        assert.ok(man.cameras[id].every((f) => f.copy && bucket.objects.has(f.copy)), 'every frame has its copy');
      }
      // No copy outlives the window plus the 30-min grace.
      for (const name of bucket.objects.keys()) {
        if (name.startsWith('cameras/')) assert.ok(copyTime(name) >= now - 90 * MIN, `stale copy ${name}`);
      }
    }
    const man = JSON.parse(bucket.objects.get('camera-history.json').data);
    assert.ok([12, 13].includes(man.cameras['2701'].length)); // 12 or 13 frames an hour, by where it starts
    const saved = bucket.objects.get(man.cameras['2701'][0].copy);
    assert.equal(saved.opts.metadata.cacheControl, 'public, max-age=31536000, immutable');
    assert.equal(bucket.objects.get('camera-history.json').opts.metadata.cacheControl, 'public, max-age=60');
  });
}

test('a later run asks only for the time since its newest frame', async () => {
  const bucket = fakeBucket();
  let now = at('2026-12-12T19:00:30');
  const fetchFn = fakeFetch(() => now);
  const first = await runCameraHistory({ bucket, now, copy: false, fetchFn, ...opts });
  assert.equal(first.asked, 1 + 15); // the current frame and the whole window
  now += 20 * MIN;
  const second = await runCameraHistory({ bucket, now, copy: false, fetchFn, ...opts });
  assert.ok(second.asked <= 1 + 6, `asked ${second.asked}`);
  assert.equal(second.added, 2 * 4); // four new frames for each camera in 20 min
});

test('failures: a failed feed answer is reported, the run goes on; nothing at all writes nothing', async () => {
  const bucket = fakeBucket();
  const now = at('2026-12-12T19:00:30');
  const r = await runCameraHistory({ bucket, now, copy: true, ...opts, fetchFn: fakeFetch(() => now, { fail: (u) => u.includes('T18:40') || u.startsWith('https://img/2701') }) });
  assert.ok(r.errors.some((e) => e.startsWith('feed 2026-12-12T18:40')));
  assert.ok(r.errors.some((e) => e.startsWith('copy 2701')));
  const man = JSON.parse(bucket.objects.get('camera-history.json').data);
  assert.ok(man.cameras['2701'].every((f) => !f.copy) && man.cameras['4703'].every((f) => f.copy));
  // The next run retries the missing copies.
  const again = await runCameraHistory({ bucket, now: now + 5 * MIN, copy: true, ...opts, fetchFn: fakeFetch(() => now + 5 * MIN) });
  assert.ok(again.copied >= man.cameras['2701'].length);

  const empty = fakeBucket();
  const down = await runCameraHistory({ bucket: empty, now, copy: true, ...opts, fetchFn: fakeFetch(() => now, { fail: () => true }) });
  assert.equal(down.frames, 0);
  assert.equal(empty.objects.size, 0);
});

test('a frame LTA cut off is copied and marked incomplete, and stays marked on later runs', async () => {
  const bucket = fakeBucket();
  let now = at('2026-12-12T19:00:30');
  const bad = (url) => url === `https://img/2701/${LTA.filter((x) => x <= at('2026-12-12T18:40:00')).at(-1)}.jpg`;
  const fetchFn = fakeFetch(() => now, { cut: bad });
  const first = await runCameraHistory({ bucket, now, copy: true, fetchFn, ...opts });
  assert.equal(first.incomplete, 1);
  now += 20 * MIN;
  const second = await runCameraHistory({ bucket, now, copy: true, fetchFn, ...opts });
  assert.equal(second.incomplete, 0); // nothing new is cut off; the old frame keeps its mark from the manifest
  const man = JSON.parse(bucket.objects.get('camera-history.json').data);
  const marked = Object.values(man.cameras).flat().filter((f) => f.incomplete);
  assert.equal(marked.length, 1);
  assert.ok(bad(marked[0].url) && marked[0].copy, 'the cut-off frame, with its copy');
  assert.ok(Object.values(man.cameras).flat().filter((f) => !f.incomplete).every((f) => !('incomplete' in f)), 'complete frames carry no field');
});
