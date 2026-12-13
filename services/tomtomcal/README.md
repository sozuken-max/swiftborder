# tomtomcal — TomTom -> Google calibration: training (optional, by hand)

Trains the model `gmap-woodlands-fetcher` uses to show a Google Maps-equivalent time for the Woodlands routes from
TomTom alone. **Training is separate and optional.** The fetcher ships with a trained model
([`../gmapfetcher/models/tomtom-to-google.json`](../gmapfetcher/models/tomtom-to-google.json)) and only runs it:
no job, bucket object or schedule is needed for calibration to work. Retrain here when you want fresher weights.
**BigQuery keeps the raw numbers**: this folder only reads it, and the fetcher writes TomTom's reply as sent.

## The model

[`tomtom_to_google.py`](tomtom_to_google.py) is the model we agreed on. Its docstring holds the algorithm, the
"Do NOT" list and the validation. In short: one `HistGradientBoostingRegressor` (absolute error) per Woodlands
route (`jb_to_woodlands`, `mandai_to_shell_jb`). Features are the last 9 TomTom readings on the 20-minute grid (t back
to t-160m), hour of day (sin, cos) and day of week. The label is Google's `duration_in_traffic` at t. One change from the
agreed file: `early_stopping=False` is explicit. With sklearn's default (`"auto"`), early stopping would switch on by
itself past 10,000 rows (about 20 weeks of data) and change the model unasked. Results today are the same.

## Weekend-evening correction: `tt2g-20261212T1111-adj20261214` (the model in use)

The same trees as the first calibration below, plus one fixed correction ([`adjust.py`](adjust.py)): **JB to SG,
Saturday and Sunday evenings 20:00 to 01:00, +4.39 min.** In predictions made on weeks the model had not seen
(walk-forward, 9 Nov to 14 Dec), JB to SG ran under Google on every Saturday evening (-4.6 to -8.5 min) and
on most Sunday evenings, averaging -4.75 min over those 150 bins; weekday evenings and SG to JB stayed within about
1-2 min. The correction is that mean, sign flipped and shrunk by n / (n + 12); a route gets one only if it is at
least 1 min (SG to JB's would be +0.12). gmapfetcher adds it after the trees; every other bin is unchanged.

Checked the same way, each week corrected only from earlier weeks' residuals, on the last 3 weeks to 14 Dec:
JB to SG weekend evenings 6.71 -> 5.45 min MAE, bias -5.45 -> -1.94; all JB to SG bins 3.72 -> 3.64; SG to JB
unchanged. 5 of 7 evenings improved; the two light evenings (6 Dec, the tail of 22 Nov) got about 1-3 min worse,
since the correction is the same whatever the traffic. Changing the model instead (a weekend-evening feature,
recency weights, squared-error loss) moved that bias by under 1.5 min.

Made with `python job.py --adjust runs/tt2g-20261212T1111 --csv <14 Dec export> --out
runs/tt2g-20261212T1111-adj20261214`, which refits only the corrections and keeps the trees. A full retrain
(`python job.py`) fits them too, into `adjust` in `models.json` and `report.json`.

## First calibration: `tt2g-20261212T1111` (the trees in use)

Trained 12 Dec 2026 11:11 SGT from a `causeway.v_provider_compare` export (30 Oct to 12 Dec 00:40 SGT, 3,022
labelled 20-minute bins per route), with `python job.py --csv <export> --out runs/tt2g-20261212T1111 --no-upload`.
Files: [`runs/tt2g-20261212T1111/`](runs/tt2g-20261212T1111/) holds `models.joblib`, `models.json` and `report.json`.
Its trees are the ones in use; the bundled model is the corrected run above.

Walk-forward check (each week scored by a model trained on everything before it), mean absolute error against
Google, in minutes:

| Route | Test week | Model | Raw TomTom | Bias | Within ±5 min |
| --- | --- | --- | --- | --- | --- |
| JB to SG | 21-28 Nov | 3.39 | 7.89 | -1.46 | 76.0% |
| JB to SG | 28 Nov - 5 Dec | 3.39 | 8.06 | -0.95 | 76.0% |
| JB to SG | 5-12 Dec | 3.95 | 7.67 | -0.66 | 70.6% |
| **JB to SG** | **mean** | **3.58** | **7.87** | | **74.2%** |
| SG to JB | 21-28 Nov | 3.49 | 7.58 | -0.75 | 74.4% |
| SG to JB | 28 Nov - 5 Dec | 4.32 | 8.30 | -0.77 | 68.5% |
| SG to JB | 5-12 Dec | 4.73 | 8.05 | -0.01 | 62.5% |
| **SG to JB** | **mean** | **4.18** | **7.98** | | **68.5%** |

The target is Google's estimate, not a measured crossing. The biggest misses are Google peaks over 60 min that
TomTom does not see. The same numbers travel with the model: `evaluation` in `models.json`, `report.json`, and
`calibration.walk_forward_mae_min` in the fetcher's public `traffic-24h-tomtom.json` and `route-map-tomtom.json`.

## Retrain (optional)

```bash
pip install -r requirements-dev.txt
python job.py                                         # BigQuery -> train -> gs://swiftborder-public/models/tomtom-to-google/
python job.py --csv export.csv --out runs/<id> --no-upload   # or offline, from a v_provider_compare export
```

One run ([`job.py`](job.py)):

1. Reads every Woodlands bin from `causeway.v_provider_compare` (BigQuery, location US): `bin_sgt`, `route_id`,
   `gmaps_min`, `tomtom_min`, `tomtom_m`.
2. Runs the walk-forward check above, then fits one model per route on all of it.
3. Writes `runs/<id>/` with `models.joblib` (sklearn), `models.json` (the same trees as JSON,
   [`model_json.py`](model_json.py)) and `report.json`. The id is `tt2g-<YYYYMMDDTHHMM>` SGT.
4. **Promotes** the run to `latest.json`, `latest.joblib` and `latest.report.json` only if every route has at least
   `MIN_TRAIN` labelled bins, beats raw TomTom on the walk-forward check, and its JSON trees reproduce sklearn's
   predictions. If not, `latest.*` stays as it was and the script exits 3.

Where the fetcher picks it up: with `CALIBRATION_MODEL_URI=gs://swiftborder-public/models/tomtom-to-google/latest.json`
(set in [`../gmapfetcher/cloudbuild.yaml`](../gmapfetcher/cloudbuild.yaml)), the next run uses the new
`latest.json`. It downloads again only when the object's generation changes. Until an upload exists, or if an
upload fails its checks, the fetcher uses its bundled model. To make a retrain the bundled default as well,
commit its `runs/<id>/` and copy its `models.json` to `../gmapfetcher/models/tomtom-to-google.json`. A test checks
that the newest committed run and the bundled file match.

### Publish a saved run to the bucket

The weights live, for now, in the public bucket the fetcher writes `traffic-24h.json` to (`swiftborder-public`,
under `models/tomtom-to-google/`). Anyone can download them and the report. The first run is committed but **not
yet uploaded**. This session had no GCP credentials. To upload it (no retraining), from this folder, with ADC that
can write to the bucket:

```bash
python job.py --publish runs/tt2g-20261212T1111
```

That writes `runs/tt2g-20261212T1111/{models.json,models.joblib,report.json}` and `latest.{json,joblib,report.json}`
with `Cache-Control: no-cache`. The fetcher switches from its bundled copy to the bucket's on its next run. It is the
same model, so nothing on the site changes.

### Recall saved weights

```python
import joblib, pandas as pd, tomtom_to_google as t2g
models = joblib.load("runs/tt2g-20261212T1111/models.joblib")   # or latest.joblib from the bucket
t2g.predict_one(models["jb_to_woodlands"], [31.2, 30.8, None, 29.5, 28.0, 27.1, 26.9, 26.0, 25.4],
                pd.Timestamp("2026-12-12T18:40"))
```

`models.joblib` loads only on the pinned scikit-learn (1.9.1, [`requirements.txt`](requirements.txt)). `models.json`
does not depend on a sklearn version: `model_json.predict_row` reads it in Python, and gmapfetcher's
[`gbm.js`](../gmapfetcher/gbm.js) reads it in Node.js.

## Why JSON, and how it stays exact

gmapfetcher is Node.js, and Python must stay out of its folder (its buildpack then picks Python; build `21e28a42`).
So the trees are exported as plain JSON and walked in JS. Three things keep the two exact:

- Feature indices and `dow` category codes are mapped back from sklearn's internal order (sklearn 1.9 moves
  categorical columns first and ordinal-encodes them).
- The file carries the 72 hour-of-day `[sin, cos]` pairs as training computed them. `Math.sin` is 1 ulp off numpy at
  16:00 and 19:40, and the trees split between symmetric hours (16:00 and 20:00 share a sine) on exactly that ulp.
  Before this fix, 61 of 6,044 bins moved by up to 2 min.
- Every file carries check rows with sklearn's own predictions. The fetcher refuses a file it cannot reproduce.

On the 12 Dec export, the fetcher's calibrator, rebuilding features from TomTom rows as BigQuery returns them, gave
the same estimate as `predict_frame` in all 6,044 bins, to the second. The committed fixture
[`../gmapfetcher/test/fixtures/tt2g-model.json`](../gmapfetcher/test/fixtures/tt2g-model.json) (synthetic data,
[`make_gbm_fixture.py`](make_gbm_fixture.py)) keeps that true in both test suites. Re-run the script after changing
features, binning or the JSON format.

## Configuration

| Env var | Default |
| --- | --- |
| `MODEL_BUCKET` | `swiftborder-public` (temporary: the public bucket of the 24-hour JSON) |
| `MODEL_PREFIX` | `models/tomtom-to-google` |
| `MIN_TRAIN` | `1000` (labelled 20-minute bins per route, about 2 weeks) |
| `BQ_PROJECT` / `BQ_LOCATION` / `BQ_VIEW` | `swiftborder` / `US` / `causeway.v_provider_compare` |

## Later, if wanted: run it on a schedule

[`Dockerfile`](Dockerfile) and [`cloudbuild.yaml`](cloudbuild.yaml) can build the same script as a Cloud Run Job
(`tomtom-calibration-train`, `asia-southeast1`). Cloud Scheduler could then run it weekly; Monday 03:17 SGT would
follow a full week of labels. **None of this exists in project `swiftborder`, and nothing depends on it.** Nothing
triggers the build file.

## Tests

```bash
python -m pytest -q      # also: scripts/run_tests.sh tomtomcal; runs in GitHub Actions (tests.yml)
```
