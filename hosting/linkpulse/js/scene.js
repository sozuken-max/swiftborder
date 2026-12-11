// The overview's header scene: traffic driving across the crossing's deck at dusk. The near lane is the direction
// picked (SG → MY drives left to right, MY → SG right to left), the far lane the other way. Each lane's live level
// sets its pace: smooth traffic is sparse and quick, heavy traffic close together and crawling. It is a picture of
// the level, not of real vehicles.
//
// Vehicles are rebuilt only when the direction, a level or the width changes, so a data refresh leaves the
// animation running. With reduced motion they stand still where they are.
import { $ } from './util.js';

const WIDTH = { car: 46, moto: 30, truck: 88, bus: 76 };
// Share of each kind, in draw order (cars most, then motorbikes, as at the crossing).
const MIX = [['car', 0.5], ['moto', 0.22], ['truck', 0.16], ['bus', 0.12]];
// px per second and px between vehicles, per level. The gap stays above the longest vehicle plus its jitter.
const PACE = {
    ok: { speed: 95, gap: 240 },
    warn: { speed: 46, gap: 160 },
    danger: { speed: 20, gap: 120 },
    none: { speed: 60, gap: 220 },
};

let last = '';

export function updateScene(dirKey, nearLevel, farLevel) {
    const width = $('#scene')?.clientWidth || innerWidth;
    const key = [dirKey, nearLevel, farLevel, Math.round(width / 40)].join('|');
    if (key === last) return;
    last = key;
    const rtl = dirKey === 'MY_TO_SG';
    fill($('#lane-near'), nearLevel, rtl, width, 11);
    fill($('#lane-far'), farLevel, !rtl, width / 0.72, 29);
}

function fill(lane, lv, rtl, width, seed) {
    if (!lane) return;
    const { speed, gap } = PACE[lv] || PACE.none;
    const run = width + 120;
    const dur = run / speed;
    const n = Math.max(3, Math.round(run / gap));
    const rnd = rng(seed + n * 7);
    let html = '';
    for (let i = 0; i < n; i++) {
        const kind = pick(rnd());
        const at = (i + (rnd() - 0.5) * 0.16) / n;
        html += `<div class="veh${rtl ? ' rtl' : ''}" style="--dur:${dur.toFixed(1)}s;--delay:${(-at * dur).toFixed(2)}s">`
            + `<svg class="v" width="${WIDTH[kind]}" height="24" viewBox="0 0 ${WIDTH[kind]} 24"><use href="#v-${kind}"/></svg></div>`;
    }
    lane.innerHTML = html;
}

function pick(r) {
    for (const [kind, share] of MIX) {
        if (r < share) return kind;
        r -= share;
    }
    return 'car';
}

// Small seeded generator, so a lane looks the same from one visit to the next.
function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}
