# Cloud Run Job tomtom-calibration-train: the weekly TomTom -> Google refit (job.py). Built by cloudbuild.yaml.
# Same base image as services/camdetect (python:3.11-slim, digest resolved 2026-10-08 from mirror.gcr.io).
FROM mirror.gcr.io/library/python:3.11-slim@sha256:0dd364ba7e10242f07755449e3a3d0e35f9efd987952737b90def6709ab0c5ce

ENV PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_ROOT_USER_ACTION=ignore

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY tomtom_to_google.py model_json.py job.py ./

# No arguments: read BigQuery, train, write to gs://$MODEL_BUCKET/$MODEL_PREFIX/. Exit 3 = trained, not promoted.
ENTRYPOINT ["python", "job.py"]
