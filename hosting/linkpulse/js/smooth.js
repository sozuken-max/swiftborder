// Display-only smoothing for the past-day lines on Forecast and history. It works on the points LinkPulse has
// already read and returns new ones; the feeds, the fetcher's files and BigQuery are never touched.
//
// Method: a local-polynomial Gaussian kernel smoother. Each reading is replaced by a weighted fit through its
// neighbours, the weights falling off as a bell curve of the time between them (sigma in minutes). It looks both
// ways (a finished day allows it), so it does not lag like a moving average, and uneven spacing (a fetch every 15
// to 20 minutes, a late one) needs no resampling. A gap wider than `maxGapMin` splits the series, so no curve is
// drawn across hours nobody read.
//
// degree 2 (a local parabola, the idea behind a Savitzky-Golay filter) follows the curve of a rush hour, so for the
// same smoothness its peaks and dips stay closer to the readings than a straight-line fit (degree 1). On the live
// Woodlands days (12 Dec 2026, six series) degree 2 at 30 min and degree 1 at 25 min both removed over 90% of the
// reading-to-reading zigzag; degree 2 kept each peak about 1 min closer to its reading (mean peak shortfall 1.1 to
// 3.0 min against 1.7 to 4.0). No smoother keeps a single reading that jumps above both neighbours: that spike is
// what the smoothing takes out.
//
// smoothSeries(points, { sigmaMin, degree, maxGapMin }) -> [{ ...p, min }] at the same times. sigmaMin <= 0 returns
// points as is.
export function smoothSeries(points, { sigmaMin = 0, degree = 2, maxGapMin = 60 } = {}) {
    if (!(sigmaMin > 0) || points.length < 3) return points;
    const out = [];
    for (const run of splitAtGaps(points, maxGapMin * 60000)) out.push(...smoothRun(run, sigmaMin * 60000, degree));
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

function smoothRun(run, sigma, degree) {
    if (run.length < 3) return run;
    const reach = 3 * sigma;
    let lo = 0;
    return run.map((p) => {
        while (run[lo].t < p.t - reach) lo++;
        // Weighted sums of dx^k (k = 0..4) and y * dx^k (k = 0..2), dx in sigmas from this reading.
        const s = [0, 0, 0, 0, 0], t = [0, 0, 0];
        for (let j = lo; j < run.length && run[j].t <= p.t + reach; j++) {
            const dx = (run[j].t - p.t) / sigma, w = Math.exp(-0.5 * dx * dx), y = run[j].min;
            let x = w;
            for (let k = 0; k < 5; k++) { s[k] += x; if (k < 3) t[k] += x * y; x *= dx; }
        }
        return { ...p, min: Math.max(0, fit(s, t, degree)) };
    });
}

// The fitted value at dx = 0 (the intercept). With too little spread for the degree asked (a run's first or last
// readings, a lone point) it steps down: parabola, then straight line, then the weighted mean.
function fit(s, t, degree) {
    const eps = 1e-9 * s[0] ** 3;
    if (degree >= 2) {
        const det = det3(s[0], s[1], s[2], s[1], s[2], s[3], s[2], s[3], s[4]);
        if (Math.abs(det) > eps) return det3(t[0], s[1], s[2], t[1], s[2], s[3], t[2], s[3], s[4]) / det;
    }
    const det = s[0] * s[2] - s[1] * s[1];
    if (degree >= 1 && det > 1e-9 * s[0] * s[0]) return (s[2] * t[0] - s[1] * t[1]) / det;
    return t[0] / s[0];
}

const det3 = (a, b, c, d, e, f, g, h, i) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
