#!/usr/bin/env bash
# Requires Docker with Buildx and Compose v2, git, curl, jq and OpenSSL.
# Run from any directory. The ports, image, network, CA and volumes belong to this run.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
docker buildx version >/dev/null 2>&1 || { echo "Install Docker Buildx to build the server image." >&2; exit 1; }
tmp=$(mktemp -d)
project="staple-sync-smoke-$(openssl rand -hex 8)"
export SYNC_IMAGE="$project:local" SYNC_DOMAIN=localhost
export SYNC_HTTP_BIND=127.0.0.1:0 SYNC_HTTPS_BIND=127.0.0.1:0
compose() { docker compose --env-file /dev/null -p "$project" -f worker/compose.yaml "$@"; }
cleanup() {
  docker rm -f "$project-bind" >/dev/null 2>&1 || true
  compose down --volumes --remove-orphans || true
  docker image rm "$SYNC_IMAGE" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

revision=$(git rev-parse HEAD)
docker build -f worker/Dockerfile -t "$SYNC_IMAGE" --build-arg REVISION="$revision" .
docker image inspect "$SYNC_IMAGE" --format 'Server image size {{.Size}} bytes'
# Docker creates the missing bind source as root. The service must not chown it.
if docker run --rm --name "$project-bind" --read-only -v "$tmp/locked:/data" \
  --entrypoint timeout "$SYNC_IMAGE" 10 staple-sync >"$tmp/bind" 2>&1; then
  echo "Expected the server to refuse an unwritable bind mount." >&2
  exit 1
fi
grep -q 'DATA_DIR.*UID 1000' "$tmp/bind"

start() {
  compose up -d --wait --wait-timeout 90 --pull missing
  server=$(compose ps -q sync)
  port=$(compose port caddy 443 | cut -d: -f2)
  origin="https://localhost:$port"
  for _ in {1..30}; do
    if compose cp caddy:/data/caddy/pki/authorities/local/root.crt "$tmp/ca.crt" 2>/dev/null; then break; fi
    sleep 1
  done
  https --retry 5 --retry-all-errors --fail "$origin/v1/capabilities" |
    jq -e --arg sha "$revision" '.commit == $sha and .blobs.maxBytes == 33554432' >/dev/null
}
https() {
  curl --silent --show-error --max-time 60 --noproxy '*' --resolve "localhost:$port:127.0.0.1" \
    --cacert "$tmp/ca.crt" "$@"
}
start
test "$(docker exec "$server" id -u)" = 1000
test "$(docker exec "$server" stat -c "%a %u:%g" /data)" = "700 1000:1000"
test "$(docker exec "$server" cat /proc/1/comm)" = node
test "$(docker inspect "$server" --format '{{.HostConfig.ReadonlyRootfs}}')" = true
test -z "$(docker port "$server")"
docker exec "$server" node -e '
  fetch("http://sync:8787/v1/capabilities", {headers:{host:"localhost"}})
    .then(r => { if (r.status !== 403) process.exit(1); })'

# The proxy must replace both spoofed headers. Plain HTTP would get 403.
# If the supplied addresses survived, none would hit the 120 request limit.
repo=$(docker exec "$server" node -p "crypto.randomUUID()")
for i in {1..121}; do
  code=$(https -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: 192.0.2.$i" \
    -H 'X-Forwarded-Proto: http' "$origin/v1/repos/$repo/join-requests/check")
  expected=401
  if ((i == 121)); then expected=429; fi
  if [[ $code != "$expected" ]]; then
    echo "Expected HTTP $expected on proxy request $i, received $code." >&2
    exit 1
  fi
done

# A second peer behind Caddy still has a fresh allowance.
docker exec -i "$server" node -e '
  const ca = require("node:fs").readFileSync(0);
  require("node:https").get({
    hostname:"caddy", servername:"localhost", ca, headers:{host:"localhost"},
    path:"/v1/repos/check/join-requests/check"
  }, r => { r.resume(); if (r.statusCode !== 401) process.exit(1); })' <"$tmp/ca.crt"

# Neither credential appears in a command line, build context or log.
docker exec "$server" staple-sync repo create --repo-id "$repo" --vocabulary workspace |
  sed 's/^/Authorization: Bearer /' >"$tmp/enroll"
https --fail -H "@$tmp/enroll" -H 'Content-Type: application/json' \
  --data '{"deviceId":"smoke"}' "$origin/v1/repos/$repo/connect" |
  jq -er 'select(.token != null) | "Authorization: Bearer " + .token' >"$tmp/auth"
dd if=/dev/urandom of="$tmp/upload" bs=1048576 count=32 2>/dev/null
sha=$(openssl dgst -sha256 "$tmp/upload" | awk '{print $NF}')
blob="/v1/repos/$repo/blobs/$sha"
https --fail -H "@$tmp/auth" --upload-file "$tmp/upload" "$origin$blob" -o /dev/null
check_blob() {
  https --fail -H "@$tmp/auth" "$origin$blob" -o "$tmp/download"
  cmp "$tmp/upload" "$tmp/download"
}
check_blob

refused() {
  if "$@" >"$tmp/refused" 2>&1; then
    echo "Expected the running server to refuse exclusive access." >&2
    exit 1
  fi
  grep -q 'already using DATA_DIR' "$tmp/refused"
}
refused docker exec "$server" staple-sync
docker exec "$server" staple-sync backup /data/live
docker cp "$server:/data/live" "$tmp/backup"
test -s "$tmp/backup/sync.db"
jq -e '.counts.repositories == 1 and .counts.blobs == 1' "$tmp/backup/backup.json" >/dev/null
cmp "$tmp/upload" "$tmp/backup/blobs/repos/$repo/blobs/$sha"
refused docker exec "$server" staple-sync restore /data/live

docker kill -s KILL "$server" >/dev/null
docker start "$server" >/dev/null
start
check_blob
compose down
start
check_blob
echo "TLS, proxy headers, streaming, process locks, backup and restart passed."
