// Display-only smoothing for the past-day lines on Forecast and history. It works on the points LinkPulse has
// already read and returns new ones; the feeds, the fetcher's files and BigQuery are never touched.
//
// Method: a local-linear Gaussian kernel smoother. Each reading is replaced by a weighted straight-line fit through
// its neighbours, the weights falling off as a bell curve of the time between them (sigma in minutes). Compared with
// a moving average it does not lag (it looks both ways, which a finished day allows), the ends do not bend toward
// the middle, and uneven spacing (a fetch every 15 to 20 minutes, a late one) needs no resampling. A gap wider
// than `maxGapMin` splits the series, so no curve is drawn across hours nobody read.
//
// smoothSeries(points, { sigmaMin, maxGapMin }) -> [{ ...p, min }] at the same times. sigmaMin <= 0 returns points as is.
export function smoothSeries(points, { sigmaMin = 0, maxGapMin = 60 } = {}) {
    if (!(sigmaMin > 0) || points.length < 3) return points;
    const out = [];
    for (const run of splitAtGaps(points, maxGapMin * 60000)) out.push(...smoothRun(run, sigmaMin * 60000));
    return out;
}

function splitAtGaps(points, maxGap) {
    const runs = [[points[0]]];
    for (let i = 1; i < points.length; i++) {
        if (points[i].t - points[i - 1].t > maxGap) runs.push([]);
        runs.at(-1).push(points[i]);
    }
    return runs;
}

function smoothRun(run, sigma) {
    if (run.length < 3) return run;
    const reach = 3 * sigma;
    let lo = 0;
    return run.map((p, i) => {
        while (run[lo].t < p.t - reach) lo++;
        let s0 = 0, s1 = 0, s2 = 0, t0 = 0, t1 = 0;
        for (let j = lo; j < run.length && run[j].t <= p.t + reach; j++) {
            const dx = (run[j].t - p.t) / sigma;
            const w = Math.exp(-0.5 * dx * dx);
            s0 += w; s1 += w * dx; s2 += w * dx * dx;
            t0 += w * run[j].min; t1 += w * dx * run[j].min;
        }
        const det = s0 * s2 - s1 * s1;
        // A straight-line fit needs spread on both sides; with too little (a lone point) it falls back to the weighted mean.
        const min = det > 1e-9 * s0 * s0 ? (s2 * t0 - s1 * t1) / det : t0 / s0;
        return { ...p, min: Math.max(0, min) };
    });
}
