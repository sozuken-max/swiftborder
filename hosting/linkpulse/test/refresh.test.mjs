// Refresh timing (js/refresh.js) and the starting direction (js/autodir.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRefresh } from '../js/refresh.js';
import { detectDir, dirForCountry, shouldDetect } from '../js/autodir.js';
import { AUTO_DIR } from '../js/config.js';

const cfg = { everyMin: 10, afterSec: 30, retrySec: 30, retries: 3 };
const T = Date.parse('2026-12-14T14:40:04Z');            // the newest run's time (updated_at_sgt)
const S = 1000, M = 60000;

test('next read is 30 s after the next run is due, from the feed, not the page', () => {
    assert.deepEqual(nextRefresh({ now: T + 3 * M, newest: T, cfg }), { at: T + 10 * M + 30 * S, attempt: 0 });
    assert.deepEqual(nextRefresh({ now: T + 9 * M + 59 * S, newest: T, cfg }), { at: T + 10 * M + 30 * S, attempt: 0 });
});

test('a run not in yet is asked again every 30 s, three times, then the run after', () => {
    const now = T + 10 * M + 31 * S;
    let p = nextRefresh({ now, newest: T, attempt: 0, cfg });
    assert.deepEqual(p, { at: now + 30 * S, attempt: 1 });
    p = nextRefresh({ now: now + 90 * S, newest: T, attempt: 3, cfg });
    assert.deepEqual(p, { at: T + 20 * M + 30 * S, attempt: 0 });
});

test('a fetcher hours behind keeps its phase; nothing loaded waits a full interval', () => {
    const now = T + 125 * M;
    assert.deepEqual(nextRefresh({ now, newest: T, attempt: 3, cfg }), { at: T + 130 * M + 30 * S, attempt: 0 });
    assert.deepEqual(nextRefresh({ now, newest: null, cfg }), { at: now + 10 * M, attempt: 0 });
});

test('country to direction, and when to ask', () => {
    assert.equal(dirForCountry('SG'), 'SG_TO_MY');
    assert.equal(dirForCountry('my'), 'MY_TO_SG');
    assert.equal(dirForCountry('ID'), null);
    assert.equal(dirForCountry(undefined), null);
    const now = Date.now();
    assert.equal(shouldDetect(0, now), true);
    assert.equal(shouldDetect(now - 119 * M, now), false);
    assert.equal(shouldDetect(now - 120 * M, now), true);
    assert.equal(shouldDetect(0, now, { ...AUTO_DIR, enabled: false }), false);
});

const answer = (body, ok = true) => async () => ({ ok, json: async () => body });

test('the connection country first, the time zone after, none keeps the direction', async () => {
    const zone = (c) => c.byTimeZone['Asia/Kuala_Lumpur'];
    assert.equal(await detectDir(AUTO_DIR, { fetchFn: answer({ country: 'SG' }), zone }), 'SG_TO_MY');
    assert.equal(await detectDir(AUTO_DIR, { fetchFn: answer({ country: 'US' }), zone }), 'MY_TO_SG');
    assert.equal(await detectDir(AUTO_DIR, { fetchFn: answer({}, false), zone }), 'MY_TO_SG');
    assert.equal(await detectDir(AUTO_DIR, { fetchFn: async () => { throw new Error('offline'); }, zone }), 'MY_TO_SG');
    assert.equal(await detectDir(AUTO_DIR, { fetchFn: answer({ country: 'US' }), zone: () => null }), null);
    const zoneFirst = { ...AUTO_DIR, sources: ['timeZone', 'ip'] };
    assert.equal(await detectDir(zoneFirst, { fetchFn: answer({ country: 'SG' }), zone }), 'MY_TO_SG');
});

test('map scale: the longest 1-2-5 distance that fits, in halves or fifths', async () => {
    const { niceScale } = await import('../js/scale.js');
    const s = niceScale(12, 100);                 // 1,200 m fit: 1 km over 83 px
    assert.equal(s.metres, 1000);
    assert.equal(Math.round(s.px), 83);
    assert.deepEqual(s.labels.map((l) => l.text), ['0', '0.5', '1 km']);
    assert.equal(niceScale(3, 100).metres, 200);  // 300 m fit
    assert.deepEqual(niceScale(3, 100).labels.map((l) => l.text), ['0', '100', '200 m']);
    const five = niceScale(60, 100);              // 6 km fit: 5 km in five 1 km segments
    assert.deepEqual([five.metres, five.segs, five.labels.map((l) => l.text)], [5000, 5, ['0', '5 km']]);
    assert.deepEqual(niceScale(0.6, 100).labels.map((l) => l.text), ['0', '50 m']);
    for (const mpp of [0.3, 1, 7, 33, 150, 400]) {
        const x = niceScale(mpp, 100);
        assert.ok(x.px <= 100 && x.px >= 40, `${mpp}: ${x.px}`);
    }
});
