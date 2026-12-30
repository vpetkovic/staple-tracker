#!/usr/bin/env bash
# Run the worker tests against an isolated, throwaway S3 service.
set -euo pipefail
name="staple-sync-minio-$(openssl rand -hex 8)"
image=bitnamilegacy/minio:2025.7.23-debian-12-r5@sha256:6dabb4a2088c9a79908de3bc05f4586c23ad2182c8908e7e3acbf61c1467fb20
export MINIO_ROOT_USER MINIO_ROOT_PASSWORD
MINIO_ROOT_USER=$(openssl rand -hex 10)
MINIO_ROOT_PASSWORD=$(openssl rand -hex 24)
docker run -d --rm --name "$name" -p 127.0.0.1::9000 --tmpfs /data:uid=1001 \
  -e MINIO_ROOT_USER -e MINIO_ROOT_PASSWORD --entrypoint /opt/bitnami/minio/bin/minio \
  "$image" server /data >/dev/null
trap 'docker rm -f "$name" >/dev/null' EXIT
export STAPLE_TEST_S3_ENDPOINT STAPLE_TEST_S3_ACCESS_KEY_ID="$MINIO_ROOT_USER" STAPLE_TEST_S3_SECRET_ACCESS_KEY="$MINIO_ROOT_PASSWORD"
unset MINIO_ROOT_USER MINIO_ROOT_PASSWORD
STAPLE_TEST_S3_ENDPOINT="http://$(docker port "$name" 9000/tcp)"
curl --silent --fail --retry 15 --retry-delay 1 --retry-all-errors "$STAPLE_TEST_S3_ENDPOINT/minio/health/ready" || { echo "MinIO did not become ready." >&2; exit 1; }
CI_REQUIRE_S3=1 "$@"
