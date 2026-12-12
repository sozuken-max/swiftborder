# tomtomcal — Cloud Run Job `tomtom-calibration-train`

The weekly refit of the TomTom -> Google model that `gmap-woodlands-fetcher` uses to calibrate TomTom times
for the website. This folder trains. [`services/gmapfetcher`](../gmapfetcher/README.md) only runs inference. **BigQuery
keeps the raw numbers**: this job only reads it, and the fetcher writes TomTom's reply as sent.

**Status (2026-12-12): in git, not yet in project `swiftborder`.** The bucket, job, scheduler and trigger below
do not exist until someone runs [Setup](#setup-once). Until then the fetcher finds no model and shows TomTom's own times.

## The model

[`tomtom_to_google.py`](tomtom_to_google.py) is the model we agreed on. Its docstring holds the algorithm, the
"Do NOT" list and the validation. In short: one `HistGradientBoostingRegressor` (absolute error) per Woodlands
route (`jb_to_woodlands`, `mandai_to_shell_jb`). Features are the last 9 TomTom readings on the 20-minute grid (t back
to t-160m), hour of day (sin, cos) and day of week. The label is Google's `duration_in_traffic` at t.

Walk-forward (3 weekly folds, 21 Nov to 12 Dec 2026, `v_provider_compare` export of 12 Dec), mean absolute error
against Google, in minutes. Reproduced with `python job.py --csv <export> --no-upload` on 2026-12-12:

| Route | Raw TomTom | This model | Within ±5 min |
| --- | --- | --- | --- |
| JB to SG | 7.87 | 3.58 | 74% |
| SG to JB | 7.98 | 4.18 | 68% |

The target is Google's estimate, not a measured crossing. One change from the file as agreed:
`early_stopping=False` is now explicit. With sklearn's default (`"auto"`), early stopping would switch on by itself once a route
passes 10,000 rows (about 20 weeks of data) and change the model without anyone choosing to. Today's results are
the same either way.

## One run ([`job.py`](job.py))

1. Reads every Woodlands bin from `causeway.v_provider_compare` (BigQuery, location US): `bin_sgt`, `route_id`,
   `gmaps_min`, `tomtom_min`, `tomtom_m`. These are the columns of the export the model was validated on.
2. Walk-forward check: each of the last 3 weeks is scored by a model trained on everything before it.
3. Fits one model per route on all of it.
4. Writes `gs://$MODEL_BUCKET/$MODEL_PREFIX/runs/<run id>/`:

   | File | What | Read by |
   | --- | --- | --- |
   | `models.joblib` | the sklearn models (dict route_id -> model) | Python: `joblib.load`, then `tomtom_to_google.predict_one` / `predict_frame` |
   | `models.json` | the same trees as JSON, about 0.8 MB ([`model_json.py`](model_json.py), format `swiftborder-hgb-v1`) | gmapfetcher ([`gbm.js`](../gmapfetcher/gbm.js)) |
   | `report.json` | walk-forward table, row counts, promoted or not and why | people |

5. **Promotes** the run by copying it to `latest.json` and `latest.joblib`, but only if every route has at least
   `MIN_TRAIN` labelled bins, a walk-forward MAE under raw TomTom's, and JSON trees that reproduce sklearn's predictions.
   If not, `latest.*` keeps the last good model and the job exits 3, so the execution shows as failed.

The run id is `tt2g-<YYYYMMDDTHHMM>` (SGT). Old runs stay in `runs/` so any week's model can be reloaded.

### Recall a saved model

```python
import joblib, pandas as pd, tomtom_to_google as t2g
models = joblib.load("latest.joblib")      # gcloud storage cp gs://swiftborder-models/tomtom-to-google/latest.joblib .
t2g.predict_one(models["jb_to_woodlands"], [31.2, 30.8, None, 29.5, 28.0, 27.1, 26.9, 26.0, 25.4],
                pd.Timestamp("2026-12-12T18:40"))
```

`models.joblib` loads only on the pinned scikit-learn (1.9.1, [`requirements.txt`](requirements.txt)). `models.json`
does not depend on a sklearn version.

### Why JSON, and how it stays exact

gmapfetcher is Node.js, and Python must stay out of its folder (its buildpack then picks Python; build `21e28a42`).
So the trees are exported as plain JSON and walked in JS. Three things keep the two exact:

- Feature indices and `dow` category codes are mapped back from sklearn's internal order (sklearn 1.9 moves
  categorical columns first and ordinal-encodes them).
- The file carries the 72 hour-of-day `[sin, cos]` pairs as training computed them. `Math.sin` is 1 ulp off numpy at
  16:00 and 19:40, and the trees split between symmetric hours (16:00 and 20:00 share a sine) on exactly that ulp.
  Before this fix, 61 of 6,044 bins moved by up to 2 min.
- Every file carries check rows with sklearn's own predictions. The fetcher refuses a file it cannot reproduce.

On the 12 Dec 2026 export, the fetcher's calibrator rebuilt features from TomTom rows and gave the same estimate
as `predict_frame` in all 6,044 bins, to the second. The committed fixture
[`../gmapfetcher/test/fixtures/tt2g-model.json`](../gmapfetcher/test/fixtures/tt2g-model.json) (synthetic data,
[`make_gbm_fixture.py`](make_gbm_fixture.py)) keeps that true in both test suites. Re-run the script after changing
features, binning or the JSON format.

## Configuration

| Env var | Default |
| --- | --- |
| `MODEL_BUCKET` | `swiftborder-models` |
| `MODEL_PREFIX` | `tomtom-to-google` |
| `MIN_TRAIN` | `1000` (labelled 20-minute bins per route, about 2 weeks) |
| `BQ_PROJECT` / `BQ_LOCATION` / `BQ_VIEW` | `swiftborder` / `US` / `causeway.v_provider_compare` |

## Setup (once)

These are proposed commands, not yet run. The job and the fetcher both run as the default compute service account
`1095552466513-compute@developer.gserviceaccount.com` ([services/README.md](../README.md)).

```bash
# 1. A private bucket for models (not swiftborder-public: nothing here is for the website)
gcloud storage buckets create gs://swiftborder-models --project=swiftborder --location=asia-southeast1 \
  --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets add-iam-policy-binding gs://swiftborder-models \
  --member=serviceAccount:1095552466513-compute@developer.gserviceaccount.com --role=roles/storage.objectAdmin
```

```bash
# 2. Build, test and create the job (later: a push trigger on ^main$, included files services/tomtomcal/**)
gcloud builds submit --project=swiftborder --region=asia-southeast1 \
  --config=services/tomtomcal/cloudbuild.yaml --substitutions=SHORT_SHA=$(git rev-parse --short HEAD) .
```

```bash
# 3. First model now, rather than next Monday
gcloud run jobs execute tomtom-calibration-train --project=swiftborder --region=asia-southeast1 --wait
```

```bash
# 4. Weekly: Mondays 03:17 SGT, after a full week of labels
gcloud run jobs add-iam-policy-binding tomtom-calibration-train --project=swiftborder --region=asia-southeast1 \
  --member=serviceAccount:1095552466513-compute@developer.gserviceaccount.com --role=roles/run.invoker
gcloud scheduler jobs create http tomtom-calibration-weekly --project=swiftborder --location=asia-southeast1 \
  --schedule="17 3 * * 1" --time-zone=Asia/Singapore --http-method=POST \
  --uri=https://run.googleapis.com/v2/projects/swiftborder/locations/asia-southeast1/jobs/tomtom-calibration-train:run \
  --oauth-service-account-email=1095552466513-compute@developer.gserviceaccount.com
```

After setup, refresh [docs/inventory.md](../../docs/inventory.md) and [services/README.md](../README.md) from a fresh query.

The fetcher picks up a new `latest.json` on its next run. It reads the object's metadata each run and downloads
only when the generation changes. Labels keep coming from its Google calls (`causeway.travel_times`, every 20 minutes).
If those calls ever slow down, the job still trains on whatever bins have both providers.

## Local

```bash
pip install -r requirements-dev.txt
python -m pytest -q                                   # also: scripts/run_tests.sh tomtomcal
python job.py --csv export.csv --out ./run --no-upload   # offline run from a v_provider_compare export
python tomtom_to_google.py evaluate export.csv           # the agreed module's own CLI still works
```
