// The map's scale bar (map.js renderScale, config.js MAP.scale), as on Google Maps: the longest round distance (1, 2
// or 5 times a power of ten) that fits in maxPx at the map's centre, so a queue on the map can be measured by eye.
// Pure. metresPerPx: ground metres per screen pixel. Returns { metres, px, text } ("500 m", "1 km").
export function niceScale(metresPerPx, maxPx = 120) {
    const maxM = metresPerPx * maxPx;
    const p = 10 ** Math.floor(Math.log10(maxM));
    const lead = maxM / p >= 5 ? 5 : maxM / p >= 2 ? 2 : 1;
    const metres = lead * p;
    const text = metres >= 1000 ? `${+(metres / 1000).toFixed(3)} km` : `${metres} m`;
    return { metres, px: metres / metresPerPx, text };
}
