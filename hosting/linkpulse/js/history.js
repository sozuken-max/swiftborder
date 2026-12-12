// Past 7 days: a day-by-hour grid of crossing times, one row a day, one cell an hour, coloured by level, with the
// hour now outlined down the week.
//
// PLACEHOLDER. LinkPulse has no store of past days yet: the 24 h feed is the only history. Until one exists, the
// cells are a generated pattern (weekday peaks shaped like the crossing's, plus noise), labelled "Sample" on the
// card and in every readout. Swap sampleMin() for real hourly means and drop the label; nothing else changes.
import { CROSSINGS, DIRS, LEVEL } from './config.js';
import { esc, fmtDur, hourLabel, sgtHour, level } from './util.js';
import { levelLegend } from './charts.js';
import { dirTag } from './ui.js';

const HOUR = 3600000, DAY = 24 * HOUR, SGT_MS = 8 * HOUR;
const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', timeZone: 'Asia/Singapore' });
const longFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' });

// Midnight SGT of each of the 7 days before today, oldest first.
function pastDays(now) {
    const today = Math.floor((now + SGT_MS) / DAY) * DAY - SGT_MS;
    return Array.from({ length: 7 }, (_, i) => today - (7 - i) * DAY);
}

// The generated stand-in for one hour's mean crossing time.
function sampleMin(cKey, dirKey, day, h) {
    const wd = new Date(day + SGT_MS).getUTCDay(); // 0 Sun … 6 Sat
    const bump = (centre, width) => Math.exp(-((h - centre) ** 2) / (2 * width * width));
    const weekdayDay = wd >= 1 && wd <= 5;
    let m;
    if (dirKey === 'SG_TO_MY') {
        m = 16 + (weekdayDay ? 12 * bump(7.5, 1.5) : 0) + (wd === 5 ? 52 : wd === 6 ? 24 : 32) * bump(19, 2.2)
            + (wd === 6 ? 36 * bump(10, 2.5) : 0) + 8 * bump(13, 3);
    } else {
        m = 15 + (weekdayDay ? 44 * bump(6.5, 1.4) : 10 * bump(9, 2)) + (wd === 0 ? 46 : 12) * bump(19.5, 2.6) + 8 * bump(13, 3);
    }
    if (cKey === 'tuas') m *= 0.72;
    return m * (0.86 + 0.28 * noise(day / DAY + h * 31 + (cKey === 'tuas' ? 7 : 0) + (dirKey === 'SG_TO_MY' ? 0 : 13)));
}
function noise(n) {
    const x = Math.sin(n * 12.9898) * 43758.5453;
    return x - Math.floor(x);
}

// Two shades inside each level, so the grid shows more than three colours but never crosses a level line
// (as level(): under 30 smooth, 30 to 50 busy, over 50 heavy).
function cellColor(m) {
    const r = Math.round(m);
    if (r < 20) return '#86efac';
    if (r < LEVEL.warn) return '#22c55e';
    if (r < 40) return '#fcd34d';
    if (r <= LEVEL.danger) return '#f59e0b';
    if (r <= 65) return '#ef4444';
    return '#b91c1c';
}

export function historyCard(cKey, dirKey, width, now = Date.now()) {
    const days = pastDays(now);
    const grid = days.map((day) => Array.from({ length: 24 }, (_, h) => ({ day, h, t: day + h * HOUR, min: sampleMin(cKey, dirKey, day, h) })));
    const hNow = sgtHour(now);

    const padL = 46, padR = 2, padT = 16, gap = 2;
    const cw = (width - padL - padR) / 24, ch = 22;
    const height = padT + 7 * ch + 2;
    let svg = `<svg class="chart heat" viewBox="0 0 ${width} ${height}" role="img" aria-label="Crossing time by hour for the past 7 days (sample data)">`;
    for (const h of [0, 6, 12, 18]) svg += `<text x="${padL + h * cw + cw / 2}" y="10" text-anchor="middle">${hourLabel(days[0] + h * HOUR, true)}</text>`;
    grid.forEach((row, r) => {
        const y = padT + r * ch;
        svg += `<text x="${padL - 8}" y="${y + ch / 2 + 4}" text-anchor="end">${dayFmt.format(row[0].day)}</text>`;
        for (const c of row) {
            svg += `<rect class="cell" data-r="${r}" data-h="${c.h}" x="${(padL + c.h * cw + gap / 2).toFixed(1)}" y="${y + gap / 2}" width="${(cw - gap).toFixed(1)}" height="${ch - gap}" rx="3" fill="${cellColor(c.min)}"><title>${longFmt.format(c.day)}, ${hourLabel(c.t)}: ${Math.round(c.min)} min (sample)</title></rect>`;
        }
    });
    // This hour, down the week.
    svg += `<rect x="${(padL + hNow * cw).toFixed(1)}" y="${padT - 1}" width="${cw.toFixed(1)}" height="${7 * ch + 2}" rx="4" fill="none" stroke="#0f172a" stroke-width="1.5"/>`;
    svg += '<rect class="pick" fill="none" stroke="#0f172a" stroke-width="2" rx="3" visibility="hidden"/></svg>';

    const col = grid.map((row) => row[hNow].min);
    const all = grid.flat();
    const busiest = all.reduce((a, b) => (b.min > a.min ? b : a));
    const day = all.filter((c) => c.h >= 7 && c.h <= 22);
    const calmest = day.reduce((a, b) => (b.min < a.min ? b : a));

    const card = `<section class="card hist" data-hist>
        <div class="card-head" style="margin-bottom:6px">
            <div class="card-title">Past 7 days <small>${esc(CROSSINGS[cKey].short)}</small></div>${dirTag(dirKey)}
            <span class="pill pill-sample">Sample</span>
        </div>
        ${svg}
        <p class="hist-read" data-read>Around ${hourLabel(now)} this past week: <b>${fmtDur(Math.min(...col))}</b> to <b>${fmtDur(Math.max(...col))}</b>. Tap an hour for its time.</p>
        <div class="legend">${levelLegend('cell')}</div>
        <dl class="hist-sum">
            <dt>Busiest</dt><dd>${longFmt.format(busiest.day)}, ${hourLabel(busiest.t)} · <b class="lv-${level(busiest.min).key} lv-text">${fmtDur(busiest.min)}</b></dd>
            <dt>Calmest daytime</dt><dd>${longFmt.format(calmest.day)}, ${hourLabel(calmest.t)} · <b class="lv-${level(calmest.min).key} lv-text">${fmtDur(calmest.min)}</b></dd>
        </dl>
        <p class="card-note" style="margin-top:10px">Placeholder: LinkPulse doesn't keep past days yet, so this grid is a generated pattern, not measured. Real hourly times replace it once they are stored.</p>
    </section>`;
    return { html: card, grid, geom: { padL, padT, cw, ch, gap } };
}

// A tap on a cell outlines it and reads it out.
export function bindHistory(root, hist) {
    const el = root.querySelector('[data-hist]');
    if (!el) return;
    const read = el.querySelector('[data-read]'), pick = el.querySelector('.pick');
    el.querySelector('svg').addEventListener('click', (e) => {
        const cell = e.target.closest('.cell');
        if (!cell) return;
        const c = hist.grid[+cell.dataset.r][+cell.dataset.h];
        for (const a of ['x', 'y', 'width', 'height']) pick.setAttribute(a, cell.getAttribute(a));
        pick.setAttribute('visibility', 'visible');
        read.innerHTML = `${esc(longFmt.format(c.day))}, ${esc(hourLabel(c.t))}: <b class="lv-${level(c.min).key} lv-text">${fmtDur(c.min)}</b> · ${esc(level(c.min).text.toLowerCase())} <span class="pill pill-sample">Sample</span>`;
    });
}
