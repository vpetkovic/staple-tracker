---
title: Self-hosting sync
description: Run the Staple sync service on one server, connect devices, back it up and move an existing Cloudflare deployment.
---

# Self-hosting sync

Run one sync service for your workspaces and hub registries. Each computer
keeps a local copy and can work offline. The server orders changes, manages
device access and leases, and holds shared attachments and remote backups.
It runs the same sync protocol as the Cloudflare Worker.

**Whoever runs the sync service at that address can read everything you
sync.** HTTPS protects data in transit. There is no end-to-end encryption.
Protect the server, storage credentials, private volumes and backups accordingly.

You need a server with a persistent local disk, a host name pointing to it
and an HTTPS proxy. Use the root of a dedicated host such as
`https://sync.example.com`. Staple drops URL paths. An address ending in
`/staple` still sends requests to `/v1/...` at the host root.

Already running the Worker? Follow [Move from Cloudflare](#move-from-cloudflare)
before starting a destination server. The import needs an empty directory.

## Quick start with Docker Compose and Caddy

Install Docker with Compose v2. Download the Staple source for your release.
Keep `worker/compose.yaml` and `worker/Caddyfile` together. Allow inbound
TCP ports 80 and 443. Caddy handles certificates and forwards requests to
the private sync container.

From the source directory, replace the example with your DNS name.

```bash
cd worker
export SYNC_DOMAIN=sync.example.com
docker compose up -d --wait
```

The default image is `ghcr.io/vpetkovic/staple-sync-server:latest`.
To pin a version, set `SYNC_IMAGE` to that image with the release version
in place of `latest`. Keep these settings in the same shell or in the
Compose project's private `.env` file for later commands.

Check HTTPS from a client computer. Set `SYNC_DOMAIN` to the same name there.

```bash
curl -fsS "https://$SYNC_DOMAIN/v1/capabilities"
```

Expect JSON with a `protocol` range. If you see HTML, check the proxy
and DNS before sending any credentials. The Compose setup was tested
with a locally built image and Caddy's local CA. Public certificate
issuance depends on your DNS and firewall.

## Create a repository and connect

### First computer

In the workspace, run the following command and find the repository UUID.

```bash
staple cloud status
```

The same UUID is in `.staple/repository.json`. Keep that file in Git.
Give the UUID to the operator. On the server, set `REPO_ID` to it and run
this from the Compose directory.

```bash
docker compose exec -T sync staple-sync repo create --repo-id "$REPO_ID" --vocabulary workspace
```

The one line on standard output is the enrollment secret. The server stores
only its hash. Give it privately to the person connecting the first computer.
Keep it out of command history, Git, logs and chat. On that computer, use
Bash to read it without echoing. Paste the secret when `read` waits for
input. Other processes with enough privileges can read command arguments.

```bash
read -rs TOKEN
staple cloud connect --endpoint https://sync.example.com --token "$TOKEN" --credential-file
unset TOKEN
staple cloud sync
```

Check the address in the preview before agreeing. The example stores the
device credential in a private file. Omit `--credential-file` to use the
system credential store when available. The first device belongs to the
member named `owner`. Connecting starts in manual mode.

### Another computer

Use a clone with the same manifest. Initialize it if needed, then request
access from that workspace.

```bash
staple init --yes
staple cloud join --endpoint https://sync.example.com --credential-file
```

Confirm the preview. Leave the request open and compare the short code
with the person approving it over a trusted channel. On the first computer,
replace `CODE` with that code and choose **one** command.

```bash
staple cloud approve CODE --to owner
staple cloud approve CODE --as Dana
```

The first adds another device to the existing owner. Use the member's
current name if renamed. The second adds a new member and requires the
owner's approval. On the new computer run `staple cloud sync`. With two
or more members automatic sync stays on for everyone. See
[Cloud sync](cloud-sync.md) for sharing links, conflicts and permissions.

### Hub registry

The list of workspaces has its own identity and consent. To share the list,
run `staple hub registry id` on the first computer. Give the operator that
UUID as `HUB_ID`. On the server, create a **separate** repository.

```bash
docker compose exec -T sync staple-sync repo create --repo-id "$HUB_ID" --vocabulary hub
```

Use its secret on the first computer. Check what publishing will share
before agreeing.

```bash
read -rs TOKEN
staple hub registry connect --endpoint https://sync.example.com --token "$TOKEN" --credential-file
unset TOKEN
staple hub registry publish --enable
staple hub registry publish
```

On the second computer, use the same hub ID and hub secret. Review the
preview before applying it. Adoption registers missing workspaces without
copying their files or granting access to their tickets.

```bash
staple hub registry identity "$HUB_ID"
read -rs TOKEN
staple hub registry connect --endpoint https://sync.example.com --token "$TOKEN" --credential-file
unset TOKEN
staple hub registry adopt
staple hub registry adopt --apply
```

### Inspect access and replace a secret

```bash
docker compose exec -T sync staple-sync repo ls
docker compose exec -T sync staple-sync repo ls --json
docker compose exec -T sync staple-sync repo rotate --repo-id "$REPO_ID"
```

Rotation replaces the enrollment secret and leaves connected devices
connected. It works for hubs and workspaces without members. Once a
workspace has members, only approval admits another device. The server
refuses rotation there. To remove a device, use the
[device controls](cloud-sync.md#9-disconnect-revoke-restore-purge).

## Without Docker

Use Node 22.16 or later. From the source root install both dependency
sets and build the server.

```bash
npm ci
npm ci --prefix worker
npm run build:server --prefix worker
```

Copy the whole `worker/dist/` directory to the server as `bundle/`.
Keep `server.mjs` beside `migrations/`. Run it as a dedicated unprivileged
user. Set `DATA_DIR` to a persistent local directory that user owns.

```bash
export DATA_DIR="$PWD/store"
node bundle/server.mjs
```

Look for the `server.listening` event. The default listener is
`127.0.0.1:8787`. Use the same user and environment for operator commands.
Replace `docker compose exec -T sync staple-sync` with `node bundle/server.mjs`.
For example, `node bundle/server.mjs repo ls` lists the repositories.

For a long-running Linux service, this example assumes a user called
`staple-sync`, a bundle installed in `/opt/staple-sync` and a local TLS
proxy that replaces forwarded headers. Adjust the Node path for your
installation. Save as `/etc/systemd/system/staple-sync.service`, reload
systemd and enable and start the service.

```ini
[Unit]
Description=Staple sync
After=network.target

[Service]
User=staple-sync
StateDirectory=staple-sync
StateDirectoryMode=0700
Environment=DATA_DIR=/var/lib/staple-sync
Environment=TRUST_PROXY=1
ExecStart=/usr/bin/node /opt/staple-sync/server.mjs
Restart=on-failure
TimeoutStopSec=35
UMask=0077

[Install]
WantedBy=multi-user.target
```

## Other HTTPS proxies

Keep Node on loopback or an unpublished private network. With
`TRUST_PROXY=1` a direct caller could forge the scheme and client address.
At the public edge replace both forwarded headers and allow both 32 MiB file
uploads and larger sync batches.

### nginx

This configuration was tested on loopback with a local certificate.
Supply your host name, certificate chain and private key.

```nginx
server {
    listen 443 ssl;
    server_name sync.example.com;
    ssl_certificate /etc/nginx/sync/fullchain.pem;
    ssl_certificate_key /etc/nginx/sync/privkey.pem;
    client_max_body_size 101m;
    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_request_buffering off;
    }
}
```

### Tailscale Serve

Untested on a live tailnet. On a dedicated Tailscale node with HTTPS enabled,
use [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)
to proxy the HTTPS root to `http://127.0.0.1:8787`. Check
`tailscale serve --help` for the syntax your version supports. Keep
`TRUST_PROXY` off when using the direct loopback connection. Join requests
then share the proxy's rate limit. Check the capabilities path from a
second tailnet device. Use the full HTTPS machine name shown by Serve.

## Settings

Set these environment variables on the server and its operator commands.
Restart the server after a change. In Compose, pass them through the
`sync` service's `environment` section.

| Variable | Default and effect |
| --- | --- |
| `DATA_DIR` | `./data` on Node, `/data` in the image. Holds SQLite, locks and local attachments. The image runs as UID 1000. |
| `HOST`, `PORT` | `127.0.0.1` on Node, `0.0.0.0` inside the container. Port `8787` on both. |
| `TRUST_PROXY` | Off. Compose sets `1` for Caddy. Trusts the final forwarded protocol and the rightmost client address outside the private proxy chain. |
| `PLAN` | `selfhost`, with the same limits as `paid`. `free` reduces batch sizes. |
| `READ_ONLY` | Off. Set `1` to freeze writes, approved join collection and scheduled catch-up. Reads remain available. |
| `WORKER_COMMIT` | Optional build revision. The release image supplies it. |
| `BLOB_STORE` | `fs` under `DATA_DIR/blobs`. Choose `s3` for a bucket. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | Required for S3. Use the service URL without the bucket, credentials, query or fragment. |
| `S3_FORCE_PATH_STYLE` | Required for S3. `1` puts the bucket in the path, `0` in the host name. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Required for S3. Supply privately to the service and operator commands. |

## S3 storage

Create a dedicated bucket. Grant the service list, read, write and delete
access, including multi-object deletion. Use HTTPS. Signing a request does
not hide the file. Changing the storage settings does not copy existing
objects. Keep the database on the local disk.

Only MinIO was tested. The other rows follow the providers' documentation.

| Provider | Endpoint and signing |
| --- | --- |
| MinIO | Use your installation's S3 API address, usually port 9000. The tests use `us-east-1` and path style `1`. |
| [Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/VirtualHosting.html) | For example, `https://s3.us-east-1.amazonaws.com`, region `us-east-1`, style `0`. Use a bucket name without dots for wildcard TLS. |
| [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/api/) | Use the account's S3 endpoint, region `auto`, style `1`. |
| [Backblaze B2](https://www.backblaze.com/docs/cloud-storage-s3-compatible-api) | Use the S3 endpoint shown for the bucket, its region and style `1`. |
| [DigitalOcean Spaces](https://docs.digitalocean.com/products/spaces/reference/s3-sdk-examples/) | For example, `https://nyc3.digitaloceanspaces.com`, region `nyc3`, style `0`. |

## Back up and restore the server

A server backup covers all repositories, device registrations and remote
backups on this server. Keep it private and store a copy on another machine.
For one workspace without a server, see [Back up a workspace to a file](workspace-backup.md).
A local export saves one unencrypted SQLite file with the attachment bytes
on that computer. Check for missing bytes before relying on it. You can
export while connected. File restore requires both the source and destination
workspaces to be disconnected on this computer. Preview the restore into a
new folder first. The restored workspace starts disconnected, with no pending
changes or sync cursor. It leaves the server and other computers alone.

### Live backup

Use a fresh name for every backup, both inside the container and on the
host. In the Compose directory, set `BACKUP` to a new absolute path on
the Docker host.

```bash
docker compose exec -T sync staple-sync backup /data/nightly
docker compose cp sync:/data/nightly "$BACKUP"
```

Expect `Backup complete. Keep the directory private.` The server copies
`sync.db` first, verifies local attachment hashes, then publishes the
directory with `backup.json`. Avoid purges during the copy. If a file is
missing, resolve the cause and take a new backup. Copy the whole directory
off the host before removing the staged copy from the data volume.

**With S3, back up the bucket separately.** The manifest records the store,
endpoint, bucket and prefix. No objects are copied. Preserve the objects the
database references, including any a later purge might delete. Restore them
to the same location before restoring the server.

For a database-only copy on a Node installation, SQLite can copy the
live database.

```bash
sqlite3 "$DATA_DIR/sync.db" ".backup '$PWD/database-only.db'"
sqlite3 database-only.db 'PRAGMA integrity_check'
```

Expect `ok`. [Litestream](https://litestream.io/) can continuously replicate
SQLite to separate storage. Neither method saves attachment files or the
manifest, and neither produces a directory the restore command accepts.
Never replace a running database or roll it back under connected devices.
Their cursors may skip later changes. Keep full server backups too.

### Offline restore

A restore replaces **every repository**. Pause clients and stop the server.
Make sure UID 1000 can read the private backup, and allow room for the
current data and a staged copy. If you copied the backup to a new server, set
`BACKUP` to its absolute path there. Keep the proxy closed to other users
until you have checked access.

```bash
docker compose stop sync
docker compose run --rm --no-deps -T -v "$BACKUP:/backup:ro" sync restore /backup
docker compose up -d --wait
```

The command checks the format, SQLite integrity, migration history, counts
and local files before installing anything. Older databases migrate forward.
An existing installation moves to `/data/before-restore-<timestamp>/`.
To undo, make a backup with `DATA_DIR` pointing at that safety copy, then
restore it with the original `DATA_DIR`. On a replacement disk, start
with an empty data volume and run restore **before** starting the server.
No safety copy is needed there. If interrupted, repeat the same restore
command with the same path. Leave the lock files and staging directory alone.

Devices reload the restored snapshot on their next sync. Changes sent after
the backup are absent. A device added since then may need to join again,
and a revoked device may have access again. Review membership and revoke
unwanted devices before reopening access. Leases must be acquired again.

## Move from Cloudflare

The import was tested with SQL exported by local Wrangler, without a live
Cloudflare account. The remote Wrangler and R2 steps below describe the
operator procedure. Rehearse on a private copy before scheduling downtime.

Move the whole database, including hub registries. Keep **at most one writable
service** throughout the move. Two copies can assign the same sequence to
different changes, even when their counts match. Devices keep their IDs, credentials, cursors and queued
work. Nobody needs to join again.

Use a release with freeze support on both servers and move support on each
device. Prepare the new HTTPS address, persistent local disk and a private
working directory. Protect the export and objects like a backup. Run the operator
examples from `worker/` with a built Node server and migrations under `dist/`.
Replace the sample database, bucket and endpoint names. In the image,
`staple-sync` runs the same bundle. Mount the export and downloaded objects read-only and give the import
and server the same data volume and storage settings.

### Freeze and drain the old service

1. Pause automatic deployments, operator jobs and client sync. Set
   `READ_ONLY = "1"` beside `PLAN` in the Worker's variables and redeploy to
   **all** traffic. Check the active version on every route and confirm that
   `GET /v1/capabilities` returns `readOnly: true`. Keep the old service readable.
2. **Wait at least 15 minutes after the last possible start of an old scheduled
   invocation.** A cron run already folding the log can finish after deployment.
   Also confirm that every older HTTP request has ended, then allow 30 seconds
   for deferred work. A connected HTTP request has no fixed wall-clock limit.
   Drain or disconnect old connections and verify completion in the deployment
   and request logs. A timer alone cannot prove this. Do not export while an old
   writer may still be active.
3. If old rows still contain attachment bytes, finish the one-off blob migration
   in the [Worker deployment guide](../worker/README.md#deploying) while
   clients stay frozen. It writes directly to D1 and R2. Check its dry run again and stop all direct writers before copying.

### Take one consistent copy

These are **remote Cloudflare commands**. Use the private configuration in
`worker/`, substitute the real database name and keep the output out of Git.
Save both query results. Repeat the queries after copying and compare them
with the import report. If anything changed, find the writer and repeat the
freeze and copy into a fresh destination.

```bash
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --command \
  'SELECT repo_id, epoch, last_seq, last_fencing_token FROM repos ORDER BY repo_id'
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --command \
  'SELECT (SELECT count(*) FROM repos) repositories, (SELECT count(*) FROM ops) operations, (SELECT count(*) FROM devices) devices, (SELECT count(*) FROM members) members, (SELECT count(*) FROM backups) backups, (SELECT count(*) FROM leases) leases'
npx wrangler d1 export staple-sync-dev --remote -c wrangler.local.toml --output export.sql
```

Choose **one** of the following paths. Use a new, empty `DATA_DIR` owned by
the service user. Stop the destination server before importing. If interrupted,
keep the original export and retry in a new directory. The importer holds the
server lock and publishes the database last. Uploads to a separate S3 bucket
can survive an interrupted import.

**Copy the files.** Configure an rclone S3 remote named `source` with the R2
endpoint and read access to the bucket. Download into an empty directory.
Keep the keys under `objects/repos/<repoId>/blobs/<sha256>`. Transfer that
directory and the export privately to the server. Use the default filesystem
store or set the S3 variables above for a dedicated destination bucket.

```bash
rclone copy source:staple-sync-blobs objects
DATA_DIR=./data node dist/server.mjs import --d1 export.sql --r2 objects
```

**Reuse R2.** Set `BLOB_STORE=s3`, `S3_ENDPOINT` to the account's R2 S3
endpoint, `S3_REGION=auto`, `S3_FORCE_PATH_STYLE=1` and `S3_BUCKET` to the
existing bucket name. Supply the S3 key ID and secret privately. The running
server needs permission to read, write, list and delete its objects.

```bash
DATA_DIR=./data node dist/server.mjs import --d1 export.sql
```

### Check the import

The importer checks the schema and migration history. It compares every
imported row with the export, value by value, and stops if anything differs.
Then it applies newer shipped migrations and checks SQLite integrity. Compare the totals and every repository's
ID, epoch, last sequence and fencing token. `copied` counts files verified by
SHA-256, including unreferenced uploads. `referenced` counts distinct keys
named in the log, fold and backups. When reusing R2, `checkedByHead` counts
existence checks, one request at a time with a 30-second timeout per key.
These checks cannot verify the bytes. Require `missing` to be zero. The importer
reports up to ten missing keys and refuses to finish unless you explicitly
accept missing files with `--allow-missing-blobs`. This flag cannot bypass a
checksum failure.

### Verify and switch one device at a time

Start the new server behind the prepared TLS proxy with the same storage settings.

```bash
DATA_DIR=./data READ_ONLY=1 node dist/server.mjs
```

Confirm `readOnly: true` at both HTTPS capability endpoints. On each device,
from each connected workspace, have a person preview the move. Replace the
example address with the new HTTPS origin.

```bash
staple cloud move --to https://sync.example.org
staple cloud move --to https://sync.example.org --yes
```

The preview reads public capabilities and exits with status 2. Check the
address and who operates it **before** confirming. Confirmation sends the
current credential to that operator. It keeps the existing choices for
automatic sync, backups and registry publishing. It checks the repository,
epoch, server position and the device's latest operation. It does not compare
the whole history, so freezing the old service before the copy is what keeps
the two the same. If a device sees an older copy, stop and reconcile
the source before proceeding. Never reset its cursor or discard its outbox.

The connection is shared across local checkouts. If the workspace published
its address, review and commit the change to `.staple/repository.json`.
Check the other checkouts named in the preview for stale published addresses.
For each connected hub registry on that device, also run the separate move.

```bash
staple cloud move --to https://sync.example.org --hub
staple cloud move --to https://sync.example.org --hub --yes
```

After verification, remove `READ_ONLY` **only on the new server** and restart
it. Confirm that its capabilities omit `readOnly`. Resume sync and run
`staple cloud sync` on the moved devices. Check that queued changes arrive
once, files open, leases work and registry publishing resumes. Keep the old
service frozen and readable until every device has moved. Back up the new
database and objects before retiring anything. The owner decides when to
remove the old Worker, D1 database and any unused bucket. **Never delete a
bucket the new service still uses.** With shared storage, a purge on the new
service can also remove objects visible to the old one.

### Going back

Before opening the new server for writes, keep both frozen and repeat the
preview and confirmation with the original address for each moved workspace
and hub. Revert any published address, verify the connections, stop the new
server and reopen only the original.

Once the new server has accepted writes, the old copy may be stale. Freeze
the new server too, drain it, preserve its database and objects, and repair or
restore the latest consistent state before resuming. This importer has no
reverse path into D1. Repointing devices to the old snapshot can lose changes
or create conflicting histories.

## Upgrades

Take a full backup first. Choose a release, update `SYNC_IMAGE` and have
Docker pull that image. Run `docker compose up -d --wait` again. On Node,
stop the service, replace the whole bundle including migrations and restart.
The server applies migrations on startup. Check capabilities and sync a
device before updating the rest of the clients. Keep the old bundle and
backup until verified. An older build may refuse the migrated database.

## Limits

- Run one server process per data directory. Keep it on a local filesystem.
  Network filesystems can break SQLite locking. Never delete a lock file
  to force another instance to start.
- SQLite work runs on one thread. A large push can briefly delay other
  requests. Attachments are limited to 32 MiB each.
- There is no end-to-end encryption. Anyone with access to server storage
  can read synced content.
- Building the image yourself requires Docker Buildx. Running the published
  image only requires Docker and Compose for the setup above.

## Troubleshooting

| Message | What to do |
| --- | --- |
| `Cannot listen on HOST and PORT. Check the address and choose an available port.` | Check the bind address and stop any process using that port. |
| `Another server or restore is already using DATA_DIR. Stop it before trying again.` | Stop the existing instance before restoring. |
| `A restore was interrupted. Run restore again before starting the server.` | Repeat the original restore with the same backup directory. |
| `TLS is required` | Check HTTPS and the proxy headers. Never expose the backend port. |
| `Set S3_ENDPOINT to use S3 storage.` | Supply all six S3 settings to the server and operator commands. |
| `Choose a new or empty directory for the backup.` | Pick a fresh path. A previous backup will never be overwritten. |
| `Secret unchanged. Existing devices stay connected. This workspace requires member approval. Use staple cloud join.` | Approve a join request on a connected device. |
