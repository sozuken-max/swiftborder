# forecastapi

Public HTTP read of the Woodlands 30-minute Maps-duration forecast, served from local models that the service fits itself, once per SGT day, on the same rows and settings as the evaluation harness ([ADR 0004](../../docs/adr/0004-serve-local-models.md)).

- **Callable ids:** `served` (per-direction selection), `mix[fcm_mlp+xgb]`, `persistence`, `xgb[maps]`, `ridge[maps]`, `xgb_bq[daily]`, `lin_bq[daily]`, `xgb_bq[frozen]` and `lin_bq[frozen]`. Other ids in `GET /?list=models` are harness results and answer 400.
- **CI/CD:** [cloudbuild.yaml](cloudbuild.yaml) runs tests (`services/forecastapi` + `eval/tests/test_forecastapi_models.py`), builds the image (`--path=services/forecastapi`), deploys a no-traffic candidate, smoke-tests it, then promotes it (trigger `949ff029`, `main` only; `services/forecastapi/README.md` and `services/forecastapi/tests/**` are ignored).
- **Scope:** it is not `camdetect`, and it does not deploy `swiftbackend`.

Runbook: [docs/runbooks/forecast-api.md](../../docs/runbooks/forecast-api.md).

## Response

Top-level `model` is the id the caller asked for (`served` by default). Each direction, and each point on `?curve=forecast`, has its own `model`: the id that produced that value. A single-model value omits `components`. A blend adds `components`, a list of `{model, weight}` whose weights sum to 1. The service does not fill in weights.

`served` at 30 minutes is `mix[fcm_mlp+xgb]` in both directions: half Fuzzy C-Means MLP and half daily-refit `xgb[maps]`. That is the lowest measured September mean absolute error on the Maps series, and the weights were chosen after that window was scored. It is not a pre-registered Holm result, not a 24-hour forecast, and not a crossing-time error. On the forecast curve the model changes with lead time: the mix at 30 minutes, `xgb[maps]` at 60 minutes, `xgb[maps+prof]` from 90 minutes through 5.5 hours, then `profile`.

```json
{
  "model": "served",
  "version": "mix-equal-20261010T080013Z",
  "horizon_min": 30,
  "directions": {
    "SG_TO_MY": {"forecast_min": 19.9, "model": "mix[fcm_mlp+xgb]"},
    "MY_TO_SG": {"forecast_min": 35.5, "model": "mix[fcm_mlp+xgb]"}
  }
}
```

A blend point (not what `served` returns) looks like `"model": "mean[models]"` plus `"components": [{"model": "lin_bq[frozen]", "weight": 0.5}, {"model": "persistence", "weight": 0.5}]`.

## Commute Buddy (`?advice=commute`)

Feeds the Commute Buddy card on the Hosting forecast page. Code: [`commute_advisor.py`](commute_advisor.py); calendar: [`holidays_sg_my.csv`](holidays_sg_my.csv); tests: [`tests/test_commute_advisor.py`](tests/test_commute_advisor.py). Generated text, not a measured result; not part of the evaluated forecast.

- **Input:** none from the caller. It uses the same cached 5-hour curve as `?curve=forecast&hours=5` (`cached_curve`), plus the latest reading in the public `traffic-24h.json`.
- **Facts, in code:** for each direction, the best window to leave from now to 5 h ahead. Leaving now counts as a slot (the latest Maps reading, if under 20 min old). The window is the run of slots within 2 min of the best one. Also the worst time, `vs_typical_avg_min`, `biggest_gap_vs_typical`, and every slot's time and forecast for the page's clock. Calendar: SG/MY public holidays, eves, SG long weekends, school holidays, and public holidays in the next 21 days.
- **Leave-home times:** each route slot (`forecast_for`, the start of the measured Causeway route) minus `APPROACH_MIN` (30 min, env `APPROACH_MIN`), the drive to get there. So the first slot is "leave now", and every time on the card and in `facts` is when to leave home. The latest route reading (`now`) is context only. The card says so in one footnote line; it never shows the arithmetic.
- **Recommendation (`decide`), what the card says.** All times are leave-home times. Every tested scenario, worked through: [`commute_buddy_recommendation.md`](commute_buddy_recommendation.md).

  | Step | Rule |
  | --- | --- |
  | 1. Candidates | Forecast slots you can still make: leave-home time at or after now, so the route itself is at least 30 min away. |
  | 2. Good enough | The **earliest** candidate with trip time at or below 30 min (`GOOD_ENOUGH_MIN`) is taken at once, even if later slots are faster. `basis: "good_enough"`. |
  | 3. Worth the wait? | Otherwise each candidate scores `trip + wait / WAIT_PER_MIN_SAVED` (default 6: every 6 min of waiting must save at least 1 min, so 30 min must save more than 5 and 3 h more than 30). The lowest score wins, and the earliest wins a tie. `basis: "soonest"` or `"worth_the_wait"`. If this picks a slot earlier than step 2's, it wins. |
  | 4. Span | From the pick through the next slots within 2 min of it (`GOOD_WINDOW_MIN`), or still at or below 30 min for a good-enough pick. "N min expected" (`crossing_min`) is the pick's own trip time. |
  | Card | Labelled "Best time to leave": "3:10–4:40 PM" (or "Now – 4:40 PM" if the span has started), "N min expected" = the span's mean, and one cyan arc on the span. A two-sentence intro under the card title says the times are for leaving home or the office (about 30 min to the checkpoint), come from the forecast, and that the insight and tips are AI estimates. |

- **LLM:** OpenAI Chat Completions (`OPENAI_MODEL`, default `gpt-4o-mini`, temperature 0.6) gets `for_llm(facts)`: per direction the recommended leave-home window as SGT text (`recommended_leave_sgt`, e.g. "4:00–5:00 PM"), its trip time, the comparison with usual, the latest reading and the leave-home forecast, plus the calendar. `SYSTEM_PROMPT` asks for a radio-DJ-style summary in Singaporean English: `insight` (up to 3 short sentences, about 45 words: the day's vibe on a Causeway minutes scale, a hedged guess at why beyond the day of the week, one line per direction) and at most 2 `tips` (up to 18 words) consistent with the recommended times. Causes may come from the model's general knowledge of the Causeway and SG/MY holidays, worded as guesses; it may not invent events, accidents, weather or checkpoint conditions. No events or incident APIs are read.
- **Cost:** one cached answer per forecast origin (10 min) per instance. A failed OpenAI call is retried after 60 s, not per visit.
- **Key:** `OPENAI_API_KEY` if set (local runs), else Secret Manager secret `openai-api-key` in `BQ_PROJECT`, read at run time with the instance's metadata token and cached for an hour. The key is **not** mounted at deploy, so a missing secret or permission cannot fail a deploy. The response then has `facts`, `advice: null` and `advice_error`, and the card shows the clocks without AI text.
- **Errors:** `400` for another `advice` value, `503` when there is no servable curve, `502` on an unexpected failure. The other endpoints are unchanged.
- **School holidays** are filled in for 2026 only. For other years the service treats them as unknown and says nothing, rather than "none". Add 2027 terms before January 2027.

`200` body (abridged):

```json
{"kind": "commute advice", "llm_model": "gpt-4o-mini",
 "facts": {"directions": {"SG_TO_MY": {"best": {"window": "15:10-15:40", "window_start_iso": "...", "window_end_iso": "...",
                                                "crossing_min": 32.1, "leave_now": false},
                                       "vs_typical_avg_min": 8.2, "biggest_gap_vs_typical": {...}, "forecast": [...], "now": {...}},
                          "MY_TO_SG": {...}},
           "calendar": {"weekday": "Friday", "sg_school_holidays": "start 2026-11-21 (in 8 days)", ...}},
 "advice": {"insight": "To Johor runs about 8 min slower than usual, peaking at 5:40 PM, likely the Friday evening rush.",
            "tips": ["...", "..."]}}
```

**One-time setup (project owner).** Nothing here changes the deploy; until it is done the card shows the clocks without AI text.

```bash
gcloud services enable secretmanager.googleapis.com --project=swiftborder
```

```bash
read -rs OPENAI_KEY && printf '%s' "$OPENAI_KEY" | gcloud secrets create openai-api-key --data-file=- --replication-policy=automatic --project=swiftborder; unset OPENAI_KEY
```

```bash
gcloud secrets add-iam-policy-binding openai-api-key --member=serviceAccount:forecast-api@swiftborder.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor --project=swiftborder
```

A new key version is picked up within an hour, or on the next instance start.

## Backend history (`?history=daily`, password)

Feeds the backend data page [`hosting/backend/`](../../hosting/backend/index.html) (`/backend/` on Hosting). It is not linked from the dashboard and tells crawlers not to index it (`noindex` meta tag and `X-Robots-Tag` header), but the path is in this public repo, so the protection is the password below. Code: [`traffic_history.py`](traffic_history.py); tests: [`tests/test_traffic_history.py`](tests/test_traffic_history.py). A data view, not a forecast and not an error metric.

- **Request:** `GET ?history=daily&from=YYYY-MM-DD&to=YYYY-MM-DD` (SGT days, inclusive, at most 120; default the last 28 ending today) with header `Authorization: Bearer <password>`. A password in the query string is ignored, because Cloud Run logs URLs.
- **Reads:** `causeway.travel_times` (Google, Woodlands) and `causeway.travel_times_tomtom` (TomTom, Woodlands and Tuas: `duration_in_traffic_sec` raw, and for Woodlands also `calibrated_sec`, the fetcher's TomTom -> Google estimate), one query per range, cached 5 minutes per instance. Only real readings are averaged (`status = 'OK'`, carried-forward copies excluded).
- **Response:** one series per route and provider (`gmaps:`, `tomtom:` and `tomtom_cal:` Woodlands, `tomtom:` Tuas), each with `days` (per SGT day, 144 ten-minute means in minutes, `null` where there is no real reading) and `health` (per day: real, carried-forward, `OFF_ROUTE` and failed row counts). `tomtom_cal` counts a raw OK row with no estimate as `NO_ESTIMATE`, not failed. If the table has no `calibrated_sec` column yet, the query runs again without it, the `tomtom_cal` series are empty and `calibrated_available` is `false`. The page resamples, averages days, and draws the average day, the weekday panels, the daily heatmap and the health table in the browser, one direction at a time. Every filter is kept in the address bar (a refresh or a shared link shows the same view) and in the browser's `localStorage` (the next visit starts where it left off); **Reset filters** goes back to the defaults. Explanations of the data are in the page's **About** dialog; it works on a phone (tap or drag a chart for its tooltip). The password is not: it stays in `sessionStorage`, this tab only. **Forecasts never read TomTom**: this data view is the only reader of `travel_times_tomtom` in forecast-api (a test checks it).
- **Password:** `BACKEND_PASSWORD` if set (local runs), else Secret Manager secret `backend-password` (`BACKEND_PASSWORD_SECRET`), read at run time with the instance's metadata token and re-read every 5 minutes, so a new version applies without a deploy. With neither, the endpoint answers `503` (closed, never open). The compare is constant-time. After 10 wrong passwords in 5 minutes an instance answers `429` to everyone, the right password included, until the window passes. Use a long random password: this is one shared secret, not per-user accounts.
- **Errors:** `401` missing or wrong password, `429` throttled, `503` no password configured, `400` bad `history` value or range, `502` query failure. Responses are `Cache-Control: private, no-store`.

One-time setup (the first command generates a 24-character password and prints it once; keep it in a password manager):

```bash
PW=$(openssl rand -base64 18) && printf '%s' "$PW" | gcloud secrets create backend-password --data-file=- --replication-policy=automatic --project=swiftborder && echo "$PW"; unset PW
```

```bash
gcloud secrets add-iam-policy-binding backend-password --member=serviceAccount:forecast-api@swiftborder.iam.gserviceaccount.com --role=roles/secretmanager.secretAccessor --project=swiftborder
```

To change it, add a version (`gcloud secrets versions add backend-password --data-file=-`); instances pick it up within 5 minutes.

## Model cards

`GET /?list=cards` (same body as `GET /?view=cards`) returns a JSON array the frontend can render as cards. `GET /?list=models` is unchanged. A card's `callable` flag matches the forecast allow-list. `timesfm` is a card only. `fcm_mlp` is not its own query id; the mix calls that network as one half.

```json
[
  {
    "id": "served",
    "name": "Served default",
    "summary": "Predicts Maps travel time. At 30 minutes both directions use mix[fcm_mlp+xgb].",
    "kind": "mix",
    "callable": true,
    "default_for": "request with no model parameter; public curve (?curve=forecast)",
    "members": ["mix[fcm_mlp+xgb]", "xgb[maps]", "xgb[maps+prof]", "profile"]
  },
  {
    "id": "profile",
    "name": "Typical day",
    "summary": "What the Hosting chart labels Typical. It is the calendar profile, a single baseline.",
    "kind": "single",
    "callable": true,
    "default_for": "Hosting typical-day line (?baseline=profile); public curve after 5.5 h"
  }
]
```
