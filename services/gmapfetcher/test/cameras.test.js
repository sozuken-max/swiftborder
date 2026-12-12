import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULTS, askSince, jpegComplete, buildManifest, copyName, copyTime, framesFromManifest, mergeFrames, parseFeed, parseIds,
  parseMinutes, probeTimes, pruneFrames, sgtParam, staleCopies,
} from '../cameras.js';

const MIN = 60000;
const at = (s) => Date.parse(`${s}+08:00`); // Singapore wall clock -> epoch ms

// LTA's posting times for one camera on 2026-12-12 between 19:00 and 20:00 SGT (280-320 s apart).
const LTA = ['18:56:15', '19:01:35', '19:06:15', '19:11:15', '19:15:56', '19:21:16', '19:26:36', '19:31:16',
  '19:35:56', '19:41:16', '19:45:57', '19:51:17', '19:56:37'].map((s) => at(`2026-12-12T${s}`));
// What the feed answers for date_time T: the newest frame at or before T.
const frameAt = (t) => LTA.filter((f) => f <= t).at(-1);

test('sgtParam is Singapore wall clock', () => {
  assert.equal(sgtParam(at('2026-12-12T19:56:37')), '2026-12-12T19:56:37');
});

test('probeTimes: grid points after `since`, inside the window, newest first, never now itself', () => {
  const now = at('2026-12-12T20:00:00');
  const all = probeTimes(now, null);
  assert.equal(all.length, 14); // 19:04 ... 19:56 every 4 min (20:00 is now: the current frame is asked apart)
  assert.equal(sgtParam(all[0]), '2026-12-12T19:56:00');
  assert.equal(sgtParam(all.at(-1)), '2026-12-12T19:04:00');
  assert.ok(all.every((t, i) => i === 0 || all[i - 1] - t === 4 * MIN));
  const since = probeTimes(now, at('2026-12-12T19:41:16'));
  assert.deepEqual(since.map(sgtParam), ['2026-12-12T19:56:00', '2026-12-12T19:52:00', '2026-12-12T19:48:00', '2026-12-12T19:44:00']);
  assert.deepEqual(probeTimes(now, now - MIN), []);
});

test('every LTA frame is found from any run cadence (5, 10, 20, 60 min), with no frame lost between runs', () => {
  for (const cadence of [5, 10, 20, 60]) {
    const found = new Set();
    let since = null;
    for (let now = at('2026-12-12T19:00:30'); now <= at('2026-12-12T20:00:30'); now += cadence * MIN) {
      const asks = [now, ...probeTimes(now, since)];
      for (const t of asks) { const f = frameAt(t); if (f && f > now - 60 * MIN) found.add(f); }
      since = Math.max(since ?? -Infinity, ...[...found]);
    }
    const expected = LTA.filter((f) => f > at('2026-12-12T19:00:30') - 60 * MIN && f <= at('2026-12-12T20:00:30'));
    for (const f of expected) assert.ok(found.has(f), `cadence ${cadence}: missed ${sgtParam(f)}`);
  }
});

test('parseFeed keeps the wanted cameras with an https image and a time', () => {
  const json = { items: [{ cameras: [
    { camera_id: '2701', timestamp: '2026-12-12T19:56:37+08:00', image: 'https://images.data.gov.sg/a.jpg', image_metadata: { md5: 'abc' } },
    { camera_id: '4798', timestamp: '2026-12-12T19:56:37+08:00', image: 'https://images.data.gov.sg/b.jpg' },
    { camera_id: '2702', timestamp: 'nope', image: 'https://images.data.gov.sg/c.jpg' },
    { camera_id: '2704', timestamp: '2026-12-12T19:56:37+08:00', image: 'http://insecure/d.jpg' },
  ] }] };
  assert.deepEqual(parseFeed(json), [{ id: '2701', t: at('2026-12-12T19:56:37'), url: 'https://images.data.gov.sg/a.jpg', md5: 'abc' }]);
  assert.deepEqual(parseFeed({}), []);
  assert.deepEqual(parseFeed(null), []);
});

test('merge, prune, askSince and the manifest round trip', () => {
  const now = at('2026-12-12T20:00:00');
  const byId = new Map();
  const added = mergeFrames(byId, [
    { id: '2701', t: at('2026-12-12T18:50:00'), url: 'https://x/old.jpg', md5: null },
    { id: '2701', t: at('2026-12-12T19:51:17'), url: 'https://x/1.jpg', md5: 'm1' },
    { id: '4703', t: at('2026-12-12T19:41:16'), url: 'https://x/2.jpg', md5: null },
  ]);
  assert.equal(added.length, 3);
  assert.equal(mergeFrames(byId, [{ id: '2701', t: at('2026-12-12T19:51:17'), url: 'https://x/1.jpg' }]).length, 0);
  pruneFrames(byId, now);
  assert.equal(byId.get('2701').size, 1);
  assert.equal(askSince(byId), at('2026-12-12T19:41:16')); // the camera furthest behind
  byId.get('2701').get(at('2026-12-12T19:51:17')).copy = copyName('2701', at('2026-12-12T19:51:17'));
  const man = buildManifest(byId, { now, copyBase: 'https://storage.googleapis.com/swiftborder-public/' });
  assert.equal(man.updated_at, '2026-12-12T20:00:00+08:00');
  assert.deepEqual(man.cameras['2701'], [{ t: '2026-12-12T19:51:17+08:00', url: 'https://x/1.jpg', md5: 'm1', copy: 'cameras/2701/20261212-195117.jpg' }]);
  const back = framesFromManifest(JSON.parse(JSON.stringify(man)));
  assert.deepEqual([...back.keys()], ['2701', '4703']);
  assert.equal(back.get('2701').get(at('2026-12-12T19:51:17')).copy, 'cameras/2701/20261212-195117.jpg');
  assert.equal(framesFromManifest({ version: 99, cameras: {} }).size, 0);
  assert.equal(framesFromManifest(null).size, 0);
  assert.equal(askSince(new Map()), null);
});

test('copy names carry the frame time; stale copies are those past the window and the grace', () => {
  const t = at('2026-12-12T19:05:09');
  assert.equal(copyName('4713', t), 'cameras/4713/20261212-190509.jpg');
  assert.equal(copyTime('cameras/4713/20261212-190509.jpg'), t);
  assert.equal(copyTime('cameras/4713/readme.txt'), null);
  const now = at('2026-12-12T20:40:00'); // cut: 19:10 with the 60-min window and 30-min grace
  assert.deepEqual(staleCopies(['cameras/4713/20261212-190509.jpg', 'cameras/4713/20261212-191500.jpg', 'other/x.jpg'], now),
    ['cameras/4713/20261212-190509.jpg']);
});

test('env parsing', () => {
  assert.deepEqual(parseIds(undefined), DEFAULTS.ids);
  assert.deepEqual(parseIds(' 2701, 4703 '), ['2701', '4703']);
  assert.throws(() => parseIds('2701,abc'));
  assert.equal(parseMinutes('X', '', 60, 10, 180), 60);
  assert.equal(parseMinutes('X', '90', 60, 10, 180), 90);
  assert.throws(() => parseMinutes('X', '4.5', 4, 1, 4));
  assert.throws(() => parseMinutes('X', '5', 4, 1, 4));
});

test('jpegComplete: a JPEG ends with FF D9 (padding after it allowed); a cut-off one does not', () => {
  const jpeg = (...tail) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x12, 0xff, 0x00, 0x34, ...tail]);
  assert.equal(jpegComplete(jpeg(0xff, 0xd9)), true);
  assert.equal(jpegComplete(jpeg(0xff, 0xd9, 0x00, 0x00)), true);
  assert.equal(jpegComplete(jpeg(0x56, 0x78)), false);       // LTA's 8192-byte frames end mid-picture like this
  assert.equal(jpegComplete(Buffer.from('<html>')), false);  // not a JPEG at all
  assert.equal(jpegComplete(Buffer.alloc(0)), false);
});
