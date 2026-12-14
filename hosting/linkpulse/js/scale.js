// The map's scale bar (map.js renderScale, config.js MAP.scale): the longest round distance (1, 2 or 5 times a
// power of ten) that fits in maxPx at the map's centre, drawn as a bar of alternating segments with labels at its
// ticks, so a queue on the map can be measured by eye. Pure.
//
// metresPerPx: ground metres per screen pixel. Returns { metres, px, segs, labels: [{ at: 0-1, text }] }: 1 and 2
// split in halves with a middle label ("0", "0.5", "1 km"); 5 in five 1-unit segments, labelled at the ends.
export function niceScale(metresPerPx, maxPx = 100) {
    const maxM = metresPerPx * maxPx;
    const p = 10 ** Math.floor(Math.log10(maxM));
    const lead = maxM / p >= 5 ? 5 : maxM / p >= 2 ? 2 : 1;
    const metres = lead * p;
    const km = metres >= 1000;
    const num = (m) => String(+(km ? m / 1000 : m).toFixed(3));
    const unit = km ? 'km' : 'm';
    const labels = [{ at: 0, text: '0' }];
    if (lead !== 5) labels.push({ at: 0.5, text: num(metres / 2) });
    labels.push({ at: 1, text: `${num(metres)} ${unit}` });
    return { metres, px: metres / metresPerPx, segs: lead === 5 ? 5 : 2, labels };
}
