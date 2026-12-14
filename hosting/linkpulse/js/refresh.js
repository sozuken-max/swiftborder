// When to read the feeds next (config.js REFRESH). Pure: main.js keeps the timer.
//
// `newest` is the newest feed time the page holds (data.js feedsNewest), `now` the clock, `attempt` how many quick
// retries have been made for the run now due. The next run is due everyMin after `newest`; its files are read
// afterSec later. If that run is due and still not in, it is asked for again after retrySec, up to `retries` times;
// then the page waits for the run after (a fetcher that skipped a run, or is down, is not asked every 30 s). With no
// feed time at all (nothing loaded) it tries again after everyMin.
export function nextRefresh({ now, newest, attempt = 0, cfg }) {
    const every = cfg.everyMin * 60000, after = cfg.afterSec * 1000;
    if (!newest) return { at: now + every, attempt: 0 };
    const due = newest + every + after;
    if (now >= due && attempt < cfg.retries) return { at: now + cfg.retrySec * 1000, attempt: attempt + 1 };
    let at = due;
    while (at <= now) at += every;
    return { at, attempt: 0 };
}
