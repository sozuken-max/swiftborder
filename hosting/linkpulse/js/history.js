// Past 7 days: for each crossing, a day-by-hour grid of crossing times, one row a day, one cell an hour, coloured by
// level, with the hour now outlined down the week. Both crossings in one card, your crossing first.
//
// A day runs from 3am to 3am, as on the Today chart, so each row starts at 3am. The cells are the hourly means the
// fetcher writes to day-history.json (gmapfetcher dayhistory.js `hours`): real readings only. An hour with no reading
// is a blank grey cell; a crossing with no days at all is left out.
import { CROSSINGS, LEVEL } from './config.js';
import { esc, fmtDur, hourLabel, sgtHour, level } from './util.js';
import { levelLegend, lineKey } from './charts.js';
import { dirTag } from './ui.js';

const HOUR = 3600000;
const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', timeZone: 'Asia/Singapore' });
const longFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' });
const NONE = '#eef1f5';

// Two shades inside each level, so the grid shows more than three colours but never crosses a level line
// (as level(): under 30 smooth, 30 to 50 busy, over 50 heavy).
function cellColor(m) {
    if (m == null) return NONE;
    const r = Math.round(m);
    if (r < 20) return '#86efac';
    if (r < LEVEL.warn) return '#22c55e';
    if (r < 40) return '#fcd34d';
    if (r <= LEVEL.danger) return '#f59e0b';
    if (r <= 65) return '#ef4444';
    return '#b91c1c';
}

// One crossing's grid. Returns { svg, grid, read, busiest } or null without data.
function grid(cKey, hours, startHour, width, now, gi) {
    if (!hours.length) return null;
    const cells = hours.map((d) => Array.from({ length: 24 }, (_, h) => ({ day: d.start, h, t: d.start + h * HOUR, min: d.min[h] ?? null })));
    const col = (sgtHour(now) - startHour + 24) % 24;

    const padL = 46, padR = 2, padT = 16, gap = 2;
    const cw = (width - padL - padR) / 24, ch = 20;
    const n = cells.length;
    const height = padT + n * ch + 2;
    let svg = `<svg class="chart heat" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(CROSSINGS[cKey].short)}: crossing time by hour for the past ${n} days">`;
    for (const h of [0, 6, 12, 18]) svg += `<text x="${padL + h * cw + cw / 2}" y="10" text-anchor="middle">${hourLabel(cells[0][0].t + h * HOUR, true)}</text>`;
    cells.forEach((row, r) => {
        const y = padT + r * ch;
        svg += `<text x="${padL - 8}" y="${y + ch / 2 + 4}" text-anchor="end">${dayFmt.format(row[0].day)}</text>`;
        for (const c of row) {
            svg += `<rect class="cell" data-g="${gi}" data-r="${r}" data-h="${c.h}" x="${(padL + c.h * cw + gap / 2).toFixed(1)}" y="${y + gap / 2}" width="${(cw - gap).toFixed(1)}" height="${ch - gap}" rx="3" fill="${cellColor(c.min)}"><title>${longFmt.format(c.day)}, ${hourLabel(c.t)}: ${c.min == null ? 'no reading' : `${Math.round(c.min)} min`}</title></rect>`;
        }
    });
    // This hour, down the week.
    svg += `<rect x="${(padL + col * cw).toFixed(1)}" y="${padT - 1}" width="${cw.toFixed(1)}" height="${n * ch + 2}" rx="4" fill="none" stroke="#0f172a" stroke-width="1.5"/>`;
    svg += '<rect class="pick" fill="none" stroke="#0f172a" stroke-width="2" rx="3" visibility="hidden"/></svg>';

    const now_ = cells.map((row) => row[col].min).filter((m) => m != null);
    const all = cells.flat().filter((c) => c.min != null);
    const busiest = all.length ? all.reduce((a, b) => (b.min > a.min ? b : a)) : null;
    return { svg, grid: cells, now: now_, busiest };
}

// crossings: [{ key, hours: data.dayView().hours, startHour }], your crossing first.
export function historyCard(crossings, dirKey, width, now = Date.now()) {
    const grids = [];
    crossings.forEach((c) => {
        const g = grid(c.key, c.hours, c.startHour, width, now, grids.length);
        if (g) grids.push({ ...g, key: c.key });
    });
    if (!grids.length) return { html: '', grids };

    const range = (xs) => (xs.length ? `<b>${fmtDur(Math.min(...xs))}</b> to <b>${fmtDur(Math.max(...xs))}</b>` : 'no readings');
    const card = `<section class="card hist" data-hist>
        <div class="card-head" style="margin-bottom:6px">
            <div class="card-title">Past 7 days <small>by hour, 3am to 3am</small></div>${dirTag(dirKey)}
        </div>
        ${grids.map((g, i) => `<div class="hist-x">
            <div class="fc-x-head"><span class="fc-x-name">${lineKey('solid', CROSSINGS[g.key].color, 1, 16)}${esc(CROSSINGS[g.key].short)}</span>
                ${g.busiest ? `<span class="hist-busy">Busiest ${esc(longFmt.format(g.busiest.day))}, ${esc(hourLabel(g.busiest.t))} · <b class="lv-${level(g.busiest.min).key} lv-text">${fmtDur(g.busiest.min)}</b></span>` : ''}</div>
            ${g.svg}
            <p class="hist-read" data-read="${i}">Around ${hourLabel(now)} this past week: ${range(g.now)}.</p>
        </div>`).join('')}
        <div class="legend">${levelLegend()}<span class="lvkey"><b style="--c:${NONE}"></b>no reading</span></div>
    </section>`;
    return { html: card, grids };
}

// A tap on a cell outlines it and reads it out, under its own grid.
export function bindHistory(root, hist) {
    const el = root.querySelector('[data-hist]');
    if (!el) return;
    el.querySelectorAll('.hist-x').forEach((box, gi) => {
        const read = box.querySelector('[data-read]'), pick = box.querySelector('.pick');
        box.querySelector('svg.heat').addEventListener('click', (e) => {
            const cell = e.target.closest('.cell');
            if (!cell) return;
            const c = hist.grids[gi].grid[+cell.dataset.r][+cell.dataset.h];
            for (const a of ['x', 'y', 'width', 'height']) pick.setAttribute(a, cell.getAttribute(a));
            pick.setAttribute('visibility', 'visible');
            read.innerHTML = c.min == null
                ? `${esc(longFmt.format(c.day))}, ${esc(hourLabel(c.t))}: no reading`
                : `${esc(longFmt.format(c.day))}, ${esc(hourLabel(c.t))}: <b class="lv-${level(c.min).key} lv-text">${fmtDur(c.min)}</b> · ${esc(level(c.min).text.toLowerCase())}`;
        });
    });
}
