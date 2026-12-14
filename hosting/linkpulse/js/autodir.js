// The direction the app opens on (config.js AUTO_DIR): on a first visit, or after a while away, the way out of the
// country the person is in. Asks the sources in order; the first naming Singapore or Malaysia wins. Never throws:
// no answer keeps the direction the page has.
import { AUTO_DIR } from './config.js';

export const dirForCountry = (cc, cfg = AUTO_DIR) => cfg.byCountry[String(cc || '').toUpperCase()] || null;

export const shouldDetect = (lastSeen, now, cfg = AUTO_DIR) =>
    cfg.enabled && (!lastSeen || now - lastSeen >= cfg.idleHours * 3600000);

async function ipCountry(cfg, fetchFn) {
    const res = await fetchFn(cfg.url, { signal: AbortSignal.timeout(cfg.timeoutMs), cache: 'no-store' });
    return res.ok ? (await res.json())?.[cfg.countryField] : null;
}

function zoneCountry(cfg) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return cfg.byTimeZone[tz] || null;
}

export async function detectDir(cfg = AUTO_DIR, { fetchFn = fetch, zone = zoneCountry } = {}) {
    for (const source of cfg.sources) {
        try {
            const cc = source === 'ip' ? await ipCountry(cfg, fetchFn) : source === 'timeZone' ? zone(cfg) : null;
            const dir = dirForCountry(cc, cfg);
            if (dir) return dir;
        } catch { /* next source */ }
    }
    return null;
}
