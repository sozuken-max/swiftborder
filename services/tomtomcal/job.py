"""Optional retraining of the TomTom -> Google calibration. Run by hand when you want fresher weights.

gmapfetcher does not need this to run: it ships with a trained model (services/gmapfetcher/models/) and only
reads a newer one from the bucket if one has been uploaded. Nothing schedules this script.

    python job.py                                     # BigQuery -> train -> gs://swiftborder-public/models/...
    python job.py --csv data.csv --out ./run --no-upload   # offline, from a v_provider_compare export
    python job.py --publish runs/<run id>             # upload a saved run (no training)
    python job.py --adjust runs/<run id> --csv data.csv --out runs/<run id>-adj<date>   # add corrections only

One run:
  1. Reads every Woodlands bin from BigQuery `causeway.v_provider_compare` (TomTom and Google minutes side by
     side, raw readings; carried-forward rows are already dropped by the view). Same columns as the training
     export the model was validated on: bin_sgt, route_id, gmaps_min, tomtom_min, tomtom_m.
  2. Walk-forward check (tomtom_to_google.evaluate): the last 3 weeks, each scored by a model trained on what
     came before it.
  3. Fits one model per route on all of it (tomtom_to_google.train), and the fixed corrections for the hours
     the trees miss every week (adjust.py: JB to SG on Saturday and Sunday evenings), from 5 weeks of
     walk-forward residuals. They go in models.json's "adjust" list; gmapfetcher adds them after the trees.
  4. Writes the run to gs://$MODEL_BUCKET/$MODEL_PREFIX/runs/<run id>/ (default
     gs://swiftborder-public/models/tomtom-to-google/, the public bucket the 24-hour JSON is written to):
       models.joblib  the sklearn models (Python: joblib.load, then tomtom_to_google.predict_one/predict_frame)
       models.json    the same trees as JSON (model_json.py), what gmapfetcher runs
       report.json    the walk-forward table, row counts, and whether it was promoted
  5. Promotes it (copies models.json and models.joblib to latest.json / latest.joblib) only if, for every
     route: at least MIN_TRAIN labelled rows, a walk-forward MAE under raw TomTom's, and the JSON trees
     reproduce sklearn's predictions. Otherwise latest.* keeps the last good model and the run exits 3, so
     a scheduled run would show as failed.

Nothing is written to BigQuery: it only reads. Training happens here and nowhere else; gmapfetcher only
loads latest.json (or its bundled copy).
"""
from __future__ import annotations

import argparse
import io
import json
import os
import sys
from datetime import datetime, timedelta, timezone

import joblib
import pandas as pd

import adjust
import model_json
import tomtom_to_google as t2g

SGT = timezone(timedelta(hours=8))
EXIT_NOT_PROMOTED = 3

BQ_PROJECT = os.environ.get("BQ_PROJECT", "swiftborder")
BQ_LOCATION = os.environ.get("BQ_LOCATION", "US")
BQ_VIEW = os.environ.get("BQ_VIEW", "causeway.v_provider_compare")
# The public bucket gmapfetcher writes traffic-24h.json to (its SNAPSHOT_BUCKET). Temporary home for the weights:
# anyone can download them and the report.
MODEL_BUCKET = os.environ.get("MODEL_BUCKET", "swiftborder-public")
MODEL_PREFIX = os.environ.get("MODEL_PREFIX", "models/tomtom-to-google").strip("/")
MIN_TRAIN = int(os.environ.get("MIN_TRAIN", "1000"))  # labelled 20-min bins per route (about 2 weeks)

QUERY = """
SELECT FORMAT_DATETIME('%Y-%m-%dT%H:%M:%S', bin_sgt) AS bin_sgt, route_id, gmaps_min, tomtom_min, tomtom_m
FROM `{project}.{view}`
WHERE route_id IN UNNEST(@routes)
ORDER BY bin_sgt
"""


def load_bigquery() -> pd.DataFrame:
    from google.cloud import bigquery

    client = bigquery.Client(project=BQ_PROJECT, location=BQ_LOCATION)
    cfg = bigquery.QueryJobConfig(query_parameters=[
        bigquery.ArrayQueryParameter("routes", "STRING", list(t2g.ROUTES))])
    sql = QUERY.format(project=BQ_PROJECT, view=BQ_VIEW)
    return client.query(sql, job_config=cfg).to_dataframe(create_bqstorage_client=False)


def run(df: pd.DataFrame, run_id: str, trained_at: str, min_train: int = MIN_TRAIN) -> dict:
    """Evaluate, train and export. Returns {"models", "json", "report", "promote"}; writes nothing."""
    reasons = []
    try:
        ev = t2g.evaluate(df)
    except ValueError as err:  # e.g. a fold with nothing before it to train on (under ~4 weeks of history)
        reasons.append(f"walk-forward check failed: {err}"[:300])
        ev = pd.DataFrame(columns=["direction", "mae_model", "mae_raw_tomtom", "within_5min_%"])
    models = t2g.train(df)

    d = t2g.clean(df)
    check_X = {}
    for rid, g in d.groupby("route_id"):
        X = t2g.build_features(g)
        check_X[rid] = X[X["tt_lag0"].notna()].tail(7 * 72)  # the last week of bins
    summary = ev.groupby("direction")[["mae_model", "mae_raw_tomtom", "within_5min_%"]].mean().round(2)
    evaluation = {"method": "walk-forward, 3 weekly folds, mean absolute error vs Google (min)",
                  "folds": json.loads(ev.to_json(orient="records", date_format="iso")),
                  "mean": json.loads(summary.to_json(orient="index"))}
    doc = model_json.export(models, check_X, id=run_id, trained_at_sgt=trained_at, evaluation=evaluation)
    doc["adjust"] = fit_adjust(df)

    for rid, name in t2g.ROUTES.items():
        m = models.get(rid)
        if m is None:
            reasons.append(f"{rid}: no model (no rows)")
            continue
        if m.n_train_ < min_train:
            reasons.append(f"{rid}: {m.n_train_} labelled rows < MIN_TRAIN {min_train}")
        if name not in summary.index or not summary.loc[name, "mae_model"] < summary.loc[name, "mae_raw_tomtom"]:
            reasons.append(f"{rid}: walk-forward MAE not under raw TomTom's")
        for c in doc["routes"][rid]["checks"]:
            if abs(model_json.predict_row(doc["routes"][rid], c["x"]) - c["y"]) > 1e-9:
                reasons.append(f"{rid}: JSON trees do not reproduce sklearn")
                break

    report = {"id": run_id, "trained_at_sgt": trained_at, "promoted": not reasons, "not_promoted_because": reasons,
              "rows_read": int(len(df)), "routes": {rid: {"n_train": m.n_train_, "trained_until": m.trained_until_}
                                                     for rid, m in models.items()},
              "evaluation": evaluation, "adjust": doc["adjust"], "sklearn": doc["sklearn"],
              "model_params": {k: v for k, v in t2g.MODEL_PARAMS.items()}}
    return {"models": models, "json": doc, "report": report, "promote": not reasons}


def fit_adjust(df: pd.DataFrame) -> list[dict]:
    """adjust.py's corrections for this data; [] when there is too little history for its walk-forward."""
    try:
        return adjust.fit(adjust.walk_forward_residuals(df))
    except ValueError:
        return []


def add_adjust(run_dir: str, df: pd.DataFrame, out_dir: str) -> dict:
    """A saved run with corrections fitted on df and nothing else changed (same trees, same checks): the quick way
    to fix a systematic miss without retraining. The new id is <run id>-adj<last bin date>."""
    with open(os.path.join(run_dir, "models.json")) as f:
        doc = json.load(f)
    with open(os.path.join(run_dir, "report.json")) as f:
        report = json.load(f)
    last = pd.to_datetime(t2g.clean(df)["ts"]).max()
    new_id = f"{report['id']}-adj{last:%Y%m%d}"
    doc["adjust"] = fit_adjust(df)
    doc["id"] = new_id
    report.update(id=new_id, adjust=doc["adjust"], adjust_fitted_on=f"walk-forward residuals to {last:%Y-%m-%d %H:%M} SGT",
                  adjusted_from=report["id"])
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "models.json"), "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    with open(os.path.join(out_dir, "report.json"), "w") as f:
        json.dump(report, f, indent=1)
    with open(os.path.join(run_dir, "models.joblib"), "rb") as a, open(os.path.join(out_dir, "models.joblib"), "wb") as b:
        b.write(a.read())
    return {"id": new_id, "adjust": doc["adjust"], "written": [os.path.join(out_dir, n) for n in RUN_FILES]}


def _joblib_bytes(models: dict) -> bytes:
    buf = io.BytesIO()
    joblib.dump(models, buf, compress=3)
    return buf.getvalue()


RUN_FILES = {"models.json": "application/json", "models.joblib": "application/octet-stream",
             "report.json": "application/json"}


def upload(result: dict, bucket_name: str = MODEL_BUCKET, prefix: str = MODEL_PREFIX) -> list[str]:
    files = {
        "models.json": json.dumps(result["json"], separators=(",", ":")).encode(),
        "models.joblib": _joblib_bytes(result["models"]),
        "report.json": json.dumps(result["report"], indent=1).encode(),
    }
    return upload_files(files, result["report"]["id"], result["promote"], bucket_name, prefix)


def publish(run_dir: str, bucket_name: str = MODEL_BUCKET, prefix: str = MODEL_PREFIX) -> list[str]:
    """Upload a run folder already written with --out (e.g. a committed one under runs/), as if just trained."""
    files = {}
    for name in RUN_FILES:
        with open(os.path.join(run_dir, name), "rb") as f:
            files[name] = f.read()
    report = json.loads(files["report.json"])
    if json.loads(files["models.json"]).get("id") != report["id"]:
        raise ValueError(f"{run_dir}: models.json and report.json are from different runs")
    return upload_files(files, report["id"], bool(report["promoted"]), bucket_name, prefix)


def upload_files(files: dict[str, bytes], run_id: str, promote: bool, bucket_name: str = MODEL_BUCKET,
                 prefix: str = MODEL_PREFIX) -> list[str]:
    """files: name in RUN_FILES -> bytes. Writes runs/<run_id>/ and, if promote, latest.*."""
    from google.cloud import storage

    bucket = storage.Client(project=BQ_PROJECT).bucket(bucket_name)
    run_dir = f"{prefix}/runs/{run_id}"
    files = {name: (body, RUN_FILES[name]) for name, body in files.items()}
    written = []

    def put(path, body, ctype):
        blob = bucket.blob(path)
        blob.cache_control = "no-cache"  # a public bucket otherwise lets caches keep an old model for an hour
        blob.upload_from_string(body, content_type=ctype)
        written.append(f"gs://{bucket_name}/{path}")

    for name, (body, ctype) in files.items():
        put(f"{run_dir}/{name}", body, ctype)
    if promote:
        # report.json last in the run folder, latest.json last of all: a reader never sees a half-written pair.
        put(f"{prefix}/latest.report.json", *files["report.json"])
        put(f"{prefix}/latest.joblib", *files["models.joblib"])
        put(f"{prefix}/latest.json", *files["models.json"])
    return written


def write_local(result: dict, out_dir: str) -> list[str]:
    os.makedirs(out_dir, exist_ok=True)
    paths = {name: os.path.join(out_dir, name) for name in ("models.json", "models.joblib", "report.json")}
    with open(paths["models.json"], "w") as f:
        json.dump(result["json"], f, separators=(",", ":"))
    joblib.dump(result["models"], paths["models.joblib"], compress=3)
    with open(paths["report.json"], "w") as f:
        json.dump(result["report"], f, indent=1)
    return list(paths.values())


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--csv", help="read a v_provider_compare export instead of BigQuery")
    ap.add_argument("--out", help="also write the run's files to this folder")
    ap.add_argument("--no-upload", action="store_true", help="do not write to Cloud Storage")
    ap.add_argument("--publish", metavar="RUN_DIR", help="upload a saved run folder instead of training")
    ap.add_argument("--adjust", metavar="RUN_DIR", help="refit only the corrections of a saved run (needs --out)")
    args = ap.parse_args(argv)

    if args.adjust:
        if not args.out:
            ap.error("--adjust needs --out")
        df = pd.read_csv(args.csv) if args.csv else load_bigquery()
        print(json.dumps(add_adjust(args.adjust, df, args.out)))
        return 0
    if args.publish:
        print(json.dumps({"published": publish(args.publish)}))
        return 0

    now = datetime.now(SGT)
    run_id = "tt2g-" + now.strftime("%Y%m%dT%H%M")
    df = pd.read_csv(args.csv) if args.csv else load_bigquery()
    result = run(df, run_id, now.strftime("%Y-%m-%dT%H:%M:%S"))

    written = []
    if args.out:
        written += write_local(result, args.out)
    if not args.no_upload:
        written += upload(result)

    rep = result["report"]
    print(json.dumps({"id": rep["id"], "promoted": rep["promoted"], "not_promoted_because": rep["not_promoted_because"],
                      "routes": rep["routes"], "mean": rep["evaluation"]["mean"], "written": written}))
    return 0 if result["promote"] else EXIT_NOT_PROMOTED


if __name__ == "__main__":
    sys.exit(main())
