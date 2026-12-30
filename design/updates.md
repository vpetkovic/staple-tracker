# Updates

How Staple discovers releases, presents structured highlights, verifies and
installs updates on one computer, updates managed agent skills, restarts running
servers safely, and coordinates updates across a person's own computers through
the sync service.

Every outbound call in this document is governed by the network rule in
[sync.md](sync.md#the-network-rule--and-the-test-that-proves-it). Runtime
packaging and the `current.json` pointer live in [packaging.md](packaging.md);
database snapshots and schema upgrades live in
[migration.md](migration.md#schema-upgrades-on-open).

## Invariants

1. **Zero network without explicit consent.** Update checking (`updates.check`)
   and hub policy following (`updates.followHub`) are off by default in
   `<home>/config.json`. `STAPLE_NO_UPDATE_CHECK=1` hard-disables all registry
   checks regardless of config. `GET /api/update` reads local files only and
   makes zero network calls.
2. **Server-side registry access only.** The web browser bundle never contacts
   any non-loopback origin. Every registry lookup and tarball download runs in
   the local Node process against an allowlisted HTTPS registry host (default
   `registry.npmjs.org`).
3. **Managed installs only.** Only a managed installation under
   `<home>/runtime/versions/` self-updates. `npx` runs and source checkouts
   never attempt self-update, show no rail indicator, and print the exact manual
   install or upgrade command instead.
4. **No silent downgrades and no silent channel switches.** Update comparison
   never offers an older build or crosses between `stable` and `nightly` without
   explicit user selection. Two builds with the same 40-character commit SHA are
   treated as the same build regardless of version label.
5. **Independent local cryptographic verification.** Every computer verifies
   tarball `sha512` integrity, npm ECDSA registry signature, and SLSA provenance
   before staging. Download URLs are always constructed locally from the
   allowlisted registry host, never taken from a Worker or fleet payload.
6. **Byte-identical on pre-cutover failure; one automatic rollback after.** Any
   failure before the atomic `current.json` switch leaves the active runtime and
   every SQLite database untouched. A failed `/api/health` check after the
   switch triggers at most one automatic rollback to `previous`.
7. **Database snapshots are never deleted.** Version retention prunes old
   runtime directories only, always keeping `current`, `previous`, and `N`
   newest versions. Pre-upgrade workspace snapshots stay untouched.
8. **No MCP self-update tool.** Long-lived MCP servers report version state and
   guard writes against schema drift, but never expose a tool that installs or
   restarts the runtime.
9. **Personal computers only in fleet.** Coordinated updates are scoped strictly
   to `vocabulary = 'hub'` sync repositories (one person's own computers), never
   shared workspace repositories or teammates.

## Network consent and allowlist

Update checks follow the same opt-in consent discipline as budget live polling:

- **Config key:** `updates.check` in `<home>/config.json`, scope `global`,
  default `false`. Turning it on records the consent timestamp.
- **Hard kill switch:** `STAPLE_NO_UPDATE_CHECK=1` disables all automatic and
  manual registry requests.
- **First-run prompt:** On a managed install where `updates.check` has never
  been answered, the side rail shows a single dashed row (`Check for updates?`)
  that opens a 320px popover naming `registry.npmjs.org`, the daily cadence, and
  that no identifiers or work data are sent, with `No thanks` and `Check daily`.
  Either answer removes the prompt permanently. `staple install --check-updates`
  can opt in at install time.
- **Destination allowlist:** Default `https://registry.npmjs.org`. A custom
  registry may be configured via `updates.registry`, which must be an HTTPS URL
  (non-HTTPS URLs are refused except loopback in test suites). Every packument,
  signing-key, attestation, and tarball fetch is validated against the
  allowlisted registry host.
- **Headers and privacy:** Registry requests send `User-Agent: staple/<version>`
  and `If-None-Match` (ETag). No device ID, workspace ID, repository path, or
  cookie is ever sent.
- **Cadence:** Automatic checks run only on UI server startup and at most once
  every 24 hours during an active UI session, with exponential backoff on errors
  and cached ETag state in `<home>/updates/state.json`. CLI commands and MCP
  servers never run automatic update checks.
- **Explicit one-shot checks:** Clicking `Check now` in Settings or running
  `staple update check` performs one request without changing `updates.check`.

## Build identity, release channels, and structured release notes

### Channels and version formats

Staple publishes from a single `master` trunk via `.github/workflows/release.yml`
using npm OIDC trusted publishing:

| Channel | npm dist-tag | Version format | Trigger | Provenance SAN |
|---|---|---|---|---|
| `stable` | `latest` | `X.Y.Z` | Non-draft, non-prerelease GitHub Release `vX.Y.Z` | `release.yml@refs/tags/v<version>` |
| `nightly` | `nightly` | `X.(Y+1).0-nightly.YYYYMMDD.N` | Daily `02:00 UTC` schedule on `master` (skipped if no new commits) or `workflow_dispatch` | `release.yml@refs/heads/master` |
| `dev` | none | local build (`0.2.0-master.<sha>` or `0.0.0-dev`) | Local build or deploy script | none |

`scripts/build-package.ts` stamps build identity and derived release metadata
into `dist-package/package.json` under `staple`:

```json
{
  "staple": {
    "workspaceSchema": 38,
    "hubSchema": 10,
    "channel": "stable",
    "commit": "9ccb3cec...",
    "release": {
      "date": "2026-12-24",
      "notesUrl": "https://github.com/vpetkovic/staple-tracker/releases/tag/v0.7.0",
      "highlights": [
        {
          "area": "Updates",
          "title": "Update Staple from the app",
          "summary": "Review release highlights and update the CLI, web UI, and skills in one click.",
          "docsPath": "/docs/updates"
        }
      ],
      "manualActions": [],
      "derived": {
        "workspaceSchemaFrom": 36,
        "workspaceSchemaTo": 38,
        "hubSchemaFrom": 10,
        "hubSchemaTo": 10,
        "skillSha256": "...",
        "skillChanged": true,
        "releasedSkillHashes": ["..."],
        "workerProtocolMin": 6,
        "workerCapabilities": ["fleet"],
        "nodeEngine": ">=22.16.0 <23 || >=24"
      }
    }
  }
}
```

`staple --version` keeps printing the bare version string for existing scripts;
`staple --version --json` returns `{ version, commit, channel, workspaceSchema,
hubSchema, installMode }`.

### Structured release notes and workflow integration

- **Canonical pre-tag source:** Each stable release carries a validated
  `release-notes/<version>.md` file committed before tagging:
  - 1 to 5 highlights.
  - Each highlight has a neutral `area` tag (from a fixed vocabulary, e.g.
    `CLI`, `MCP`, `Web UI`, `Plan`, `Queue`, `Autopilot`, `Sync`, `Updates`),
    a plain-text `title` (at most 60 characters, no trailing period), a
    plain-text `summary` (at most 160 characters), and an optional site-relative
    `docsPath` (validated to start with `/` and resolved only against the
    allowlisted docs origin).
  - Optional `manualActions` list for breaking operator steps (such as deploying
    a newer Cloudflare Worker).
- **Drafting helper:** A CLI helper built on `scripts/generate-release-notes.mjs`
  drafts `release-notes/<version>.md` from git and PR history before tagging so
  authors review and commit crisp structured highlights once.
- **Release gate:** `.github/workflows/release.yml` validates
  `release-notes/<version>.md` for stable `vX.Y.Z` releases, fails the build if
  missing or malformed, stamps the parsed object into `dist-package/package.json`
  as `staple.release`, and uses its rendered body for the release.
- **Coexistence with `release-notes.yml`:** `.github/workflows/release-notes.yml`
  checks for `release-notes/<version>.md` at the tag commit and skips automated
  GitHub Release regeneration when that file exists, avoiding duplicate or
  conflicting GitHub Release edits.
- **Derived impact flags:** Every field under `staple.release.derived` is
  computed at build time from the migration lists, `skills/staple/SKILL.md`
  SHA-256, Worker protocol constants, and `package.json` `engines.node`. None of
  these are hand-typed.
- **Offline What's new and untrusted text safety:** Because `staple.release`
  rides inside npm's full packument (`GET {registry}/staple-cli`, never the
  abbreviated `application/vnd.npm.install-v1+json` form which strips custom
  fields) and inside the installed `package.json`, What's new works across every
  skipped release in `(current, target]` without calling the GitHub API and
  works offline after an update. All registry-sourced strings are rendered as
  plain text only (no HTML or Markdown execution), length-capped, and links are
  restricted to the allowlisted docs origin.

### Build comparison (`compareBuilds`)

A pure comparator evaluates `(channel, semver, commit)` for `(current,
candidate)`:

1. **Same commit wins first:** If both sides carry a valid 40-character
   `commit` and they match, the builds are identical (`same`). This stops a
   local master build or nightly cut from the exact tagged commit from offering
   a false update to the matching stable release.
2. **Channel boundary:** Cross-channel candidates are never offered as automatic
   updates. Moving from `stable` to `nightly` or back requires an explicit
   channel selection, and moving from `nightly` to `stable` warns when local
   workspace schemas are ahead of the target stable release.
3. **Monotonic semver within channel:** Candidates compare strictly by semver
   (including nightly prerelease ordering `X.(Y+1).0-nightly.YYYYMMDD.N`).
   Lower versions classify as `downgrade` and are refused by update flows
   (rollback is its own explicit command).
4. **External swap detection:** If `current.json` selects a different version or
   commit than the running server process (for example from a local deploy
   script or manual `staple install`), the running UI surfaces `Restart to load`
   without requiring network access.

## Supply-chain security floor

Every downloaded release passes three mandatory checks before `stagePayload`
touches `<home>/runtime/`:

1. **Local URL construction and bounded download:** The tarball URL is built
   locally from the allowlisted registry origin and package name/version
   (never taken from a Worker payload or untrusted redirect to another host).
   Downloads stream into `<home>/runtime/downloads/` with a hard 50 MB byte cap
   and clean up temp files on error.
2. **Tarball integrity (`sha512`) and npm registry ECDSA signature:** Compute
   `sha512` over the downloaded tarball bytes and confirm an exact match with
   the packument's `dist.integrity`. Verify at least one signature in
   `dist.signatures` over the canonical payload
   `${name}@${version}:${integrity}` using Node's built-in `node:crypto` against
   the registry's public keys fetched from `{registry}/-/npm/v1/keys` (cached
   with key-id lookup and refresh on key rotation). Zero external crypto
   dependencies are added.
3. **SLSA provenance attestation verification:** Fetch `dist.attestations.url`
   from the allowlisted registry host, locate the SLSA provenance predicate
   bundle, confirm its subject digest matches the tarball's `sha512` (or
   `sha256` computed over the exact downloaded bytes), verify the DSSE
   signature against the embedded Fulcio leaf certificate chained to a Fulcio
   root certificate pinned inside the Staple bundle, and assert the certificate
   Subject Alternative Name matches:
   - `https://github.com/vpetkovic/staple-tracker/.github/workflows/release.yml@refs/tags/v<version>` on `stable`;
   - `https://github.com/vpetkovic/staple-tracker/.github/workflows/release.yml@refs/heads/master` on `nightly`.

Any failure (non-HTTPS or unallowlisted host, size cap exceeded, digest
mismatch, invalid ECDSA signature, unknown signing key, missing or mismatched
SLSA provenance, wrong workflow or ref SAN, untrusted root) deletes the
downloaded tarball immediately and aborts before staging, leaving `current.json`
and all databases byte-identical.

**Private registry escape hatch:** Self-hosted npm registries that do not emit
npm registry signatures or Sigstore attestations require an explicit CLI-only
configuration key (`updates.requireSignatures = false`), never exposed as a
one-click web toggle.

## Local update engine, migration rehearsal, and retention

### Single-flight lock and detached runner

All mutating update operations acquire `<home>/runtime/update.lock` containing
`{ pid, host, startedAt, operation, targetVersion }`. A lock held by a dead PID
or older than 30 minutes is broken cleanly and recorded. Contested attempts fail
fast with `conflict`.

HTTP-initiated updates run in a detached child process (`staple update --yes
--json --progress-file <home>/updates/progress.json`) so the update outlives
the restarting UI server cleanly. Open tabs poll progress through `/api/poll`
and `GET /api/update/progress` without WebSockets or SSE.

### Preview-then-consent contract

Mirroring `src/core/cloud/consent.ts`:

- **CLI:** Running `staple update` or `staple update rollback` without `--yes`
  computes and prints the full preflight preview (and returns it in `--json`
  error detail) and exits `2` without downloading or changing anything.
- **HTTP:** `POST /api/update/preview` computes the plan and returns
  `{ plan, ticket }` where `ticket` is a single-use, 5-minute token bound to a
  digest of the preview facts (target version, channel, schema upgrades, skill
  actions, live runs). `POST /api/update/apply` accepts `{ ticket, when,
  skillChoices? }` and carries **no version field**. If local facts changed
  since preview (another update ran, a workspace schema changed, a skill was
  edited, or the ticket expired), redemption fails with a mismatch refusal and
  the UI re-previews.

### Preflight and migration rehearsal

Preflight inspects:
- install mode (`managed`, `npx`, `source`), launcher version (`v1` or `v2`),
  and writable permissions on `<home>/runtime` and the launcher path;
- free disk space needed for tarball, extracted runtime, and rehearsal copies;
- `process.version` against candidate `engines.node`;
- live autopilot drivers (`run drive` processes) and recent host claim or
  heartbeat activity (for idle detection: no live drivers and no host activity
  for 15 minutes);
- registered running UI servers (`<home>/runtime/servers/*.json`);
- every registered workspace's schema version and the hub's schema version
  against candidate `staple.workspaceSchema` and `staple.hubSchema`;
- connected sync Workers' advertised `protocol` and `capabilities` against
  `staple.release.derived.workerProtocolMin` / `workerCapabilities`;
- agent skill discovery and classification across global harness roots.

Preflight reads local state only. A capability response from an already
consented cloud operation updates `<home>/updates/worker-status.json` with the
normalized origin, protocol range, capability names and observation time.
Explicit per-repository status wins, followed by the latest observation for
that origin, then the connection's enrollment protocol. An unconfirmed
required capability or a protocol ceiling below the release minimum defers
`auto_idle` and fleet installs. Manual review shows a warning.

The stable and nightly `deploy-worker` gate verifies the live
`GET /v1/capabilities` before npm publication. Discovery precedes negotiation
and uses no protocol header by default. The Worker keeps protocol 1 and uses
additive D1 migrations. Clients select the lower of the two protocol ceilings,
checking the entire pending queue before upload. A newer service minimum calls
for a client upgrade. A queued entity above the service ceiling calls for a
Worker deployment.

**Migration rehearsal:** Whenever the candidate raises `workspaceSchema` or
`hubSchema` above any registered database on this computer:
1. After staging the verified candidate into `<home>/runtime/staging/`, the
   engine copies each affected database via SQLite `VACUUM INTO` into
   `<home>/runtime/staging/rehearsal/` (reading through the WAL without locking
   out readers or mutating live files).
2. The engine executes the **staged** runtime's hidden command
   `migrate-check --db <copy> --json`, which opens the copy, applies pending
   migrations, and runs `PRAGMA integrity_check`.
3. Rehearsal copies are always removed afterwards. Any rehearsal failure aborts
   the update before cutover: `current.json` and every live database remain
   byte-identical.

### Cutover, deferral, and history

The update proceeds through seven named phases written to
`<home>/updates/progress.json`:

1. `download` — fetch tarball from allowlisted registry (bounded 50 MB).
2. `verify` — `sha512`, npm ECDSA signature, and SLSA provenance.
3. `stage` — unpack and verify payload manifest via `stagePayload`.
4. `rehearse` — `VACUUM INTO` copies and staged `migrate-check` (skipped when no
   schema rises).
5. `switch` — atomic `current.json` cutover via `installRuntime`.
6. `skills` — atomic update of selected managed/adoptable/confirmed-modified
   agent skills (failure here is recorded as a warning and never rolls back the
   runtime).
7. `restart` — restart registered UI servers and verify `/api/health`.

Cancel is accepted through phase 4 (`rehearse`). Once phase 5 (`switch`)
begins, the update completes or rolls back.

**Live autopilot deferral:** If any schema rises while one or more autopilot
drivers are live, the engine downloads, verifies, stages, and rehearses up front
and then pauses before phase 5 (`waiting` state) until the live runs finish or
pause at a ticket boundary.

Every completed, failed, cancelled, or rolled-back update appends one JSON line
to `<home>/updates/history.jsonl` with timestamp, trigger (`settings`, `rail`,
`cli`, `policy`, `rollback`), from/to version and commit, duration, outcome,
migrated workspace list, and error detail if any.

### Version retention and pruning

After a successful update (and via `staple update prune --yes` or Settings),
old directories under `<home>/runtime/versions/` may be removed subject to:
- **Never prune `current`.**
- **Never prune `previous`.**
- Keep the `N` newest remaining versions by install time (`updates.retainVersions`,
  default `5`).
- On Windows, if a version directory is locked by another running process
  (`EBUSY` / `EPERM`), skip it cleanly and retry on the next prune without
  failing the update.
- **Never delete database snapshots** under `.staple/snapshots/`.

## Hybrid Launcher v2 and restart protocol

### Hybrid Launcher v2 (`staple-launcher/v2`)

Because `src/install/launcher.ts` loads `staple.mjs` in-process via dynamic
`import()` for fast CLI startup, an in-process ESM module cannot unload itself
to switch runtimes on exit. Launcher v2 preserves the fast path and adds
supervision where restarts happen:

- **Short-lived commands (CLI, `mcp`, `--version`, `--help`):** keep direct
  in-process dynamic `import()` of `current.json`'s entrypoint with zero extra
  process spawn overhead.
- **Supervised long-lived server (`open`, `ui`, or `STAPLE_SUPERVISE=1`,
  whatever global flags come before the command):** launcher sets `STAPLE_LAUNCHER=2` and runs the entrypoint as a child process
  with inherited stdio and signal forwarding (`SIGINT`, `SIGTERM`, `SIGHUP`,
  matching the platform signal table in [packaging.md](packaging.md)).
- **Reserved exit code `75`:** When the child exits with code `75`, Launcher v2
  re-reads `<home>/runtime/current.json` and respawns the same argv under the
  same supervisor PID with `STAPLE_UPDATE_RESTART=1`. Systemd (`Restart=always`),
  launchd, and Windows service wrappers see one uninterrupted process and never
  restart-loop. More than 5 such exits within 10 seconds stop the supervisor with
  exit `70`.
- **Waiting for a rollback:** For 90 seconds after an update restart, a runtime
  that dies does not end the supervisor. It waits for `current.json` to move and
  starts what it names; if it does not move, the supervisor exits with the
  runtime's own status. A runtime that hangs is stopped 5 seconds after the
  pointer goes back to the version it replaced. A runtime that never answers can
  therefore still be rolled back under the same PID.
- **Environment:** `STAPLE_LAUNCHER`, `STAPLE_UPDATE_RESTART` and
  `STAPLE_SUPERVISE` describe one process. The launcher and the server take them
  off their own environment, so a command started from inside a server is neither
  supervised nor mistaken for a restarted server.
- **Fallback under Launcher v1:** If `STAPLE_LAUNCHER` is not `2` (an older
  launcher not yet refreshed), on POSIX with Node `>=22.15` the server may fall
  back to `process.execve` against the new entrypoint (only a runtime under
  `<home>/runtime/versions/` does); otherwise the server keeps running, and the
  update completes `current.json` cutover and reports `Restart Staple to finish`
  honestly.

### Server registry, same-port rebind, and zero-DB health check

- **Server registry:** Each running `staple open` server writes
  `<home>/runtime/servers/<pid>.json` (`src/ui/running-server.ts`) recording
  `pid`, `port`, `mode`, `version`, `commit`, `channel`, and `startedAt`.
- **Zero-DB health route:** `GET /api/health` (`src/ui/server.ts`,
  token-authenticated over loopback) opens zero workspace or hub databases and
  returns `{ app: "staple", version, commit, channel, mode, pid, host,
  startedAt }`. Checking health before any workspace is opened guarantees that
  a failed new runtime rolls back before migrating any live database.
- **Same-port rebind on restart:** When restarted after an update (signaled by
  `STAPLE_UPDATE_RESTART=1` or supervisor respawn), `staple open` retries
  binding its previous port for up to 30 seconds on `EADDRINUSE` without falling
  back to an OS-assigned port and without launching a new browser tab. The
  stopping server leaves its port in `<home>/runtime/servers/<supervisor pid>.port`,
  because a server on `--port 0` or a fallback port is on one that no flag names.
- **No database before the health check:** A restarted server resolves no
  workspace at startup and answers every other API route `503` (`starting`,
  retryable) until `/api/health` has been answered once, or for 10 seconds when
  nobody asks.

### Restart announcement, health verification, and single automatic rollback

1. After phase 5 (`switch`) and phase 6 (`skills`), the update engine reads
   live server records from `<home>/runtime/servers/`, checks that each answers
   `/api/health` with the recorded pid, and posts `POST /api/update/restart` over
   loopback with the home's `X-Staple-Token`.
2. Each UI server answers `202 { ok, supervised, restarting, pid }` and records
   `restartAnnounced = { targetVersion, targetCommit, startedAt }` so
   `/api/poll` immediately informs connected tabs to show the calm Updating
   overlay instead of Reconnecting. The announcement stands for 1.75 seconds, one
   poll interval and a little more. The server then stops accepting requests, lets
   the ones in progress finish (at most a second), closes DB handles, and exits
   with code `75`. A server that cannot restart itself answers `restarting: false`,
   announces nothing and keeps serving; the update reports `Restart Staple to
   finish`.
3. The update engine polls `GET /api/health` on each server's port for up to 30
   seconds waiting for `{ version, commit }` to match the newly selected runtime.
4. **If health passes:** the update finishes, writes `history.jsonl`, and open
   tabs detect the new `{ version, commit }` in `/api/poll` and reload onto the
   new bundle automatically.
5. **If health fails (timeout, non-200, or wrong version):** the engine performs
   **exactly one** automatic rollback to `previous` via `rollbackRuntime`, signals
   restart again, verifies `/api/health` on `previous`, records `rolled_back`
   in `history.jsonl`, and surfaces the post-rollback recovery strip honestly
   noting whether any workspace was migrated (and that database migrations are
   not undone). `state.json` keeps the same facts as `lastRollback` until an update
   installs. If `previous` also fails health, the engine stops without looping and
   names `staple install status`.

## Long-lived process safety and MCP boundaries

Because `src/core/open.ts` validates schemas on open while `src/mcp.ts`,
`src/ui/server.ts`, and autopilot drivers keep SQLite handles open across long
sessions, a concurrent self-update can migrate a workspace under a live handle:

- **Write-time schema guard (`assertSchemaCurrent(db)`):** Every write in a
  long-lived handle, right after `BEGIN IMMEDIATE` takes the write lock and
  before its first statement, checks `PRAGMA data_version`. Checking under the
  lock leaves no gap for a migration to land in. Only when another connection
  has committed to the database does the guard re-read `meta.schema_version`. If
  the on-disk schema is higher than the process's compiled
  `WORKSPACE_LATEST_VERSION` (or `HUB_LATEST_VERSION`), the write is refused
  immediately with `conflict` before mutating any row, naming the installed
  version from `current.json` and instructing a session restart.
- **MCP version surfacing:** `show_about` includes `update: { running, selected,
  restartRequired, available? }`. When `current.json` selects a newer version or
  commit than the running MCP server, tool responses attach a single
  non-intrusive restart notice naming the new version.
- **No MCP update mutation:** No MCP tool checks for updates on the network,
  downloads releases, switches runtimes, or restarts servers.

## Agent skill discovery and safe updates

Staple bundles its portable agent skill at `skills/staple/SKILL.md` inside the
published package. In v1, self-update manages global harness roots only:

- `~/.claude/skills` (respecting `CLAUDE_CONFIG_DIR`)
- `~/.codex/skills` (respecting `CODEX_HOME`)
- `~/.agents/skills`

Repo-local skill directories inside registered workspaces are discovered and
listed read-only; Staple never writes to committed repository files.

### Discovery and classification

1. Scan each global root for any subdirectory whose `SKILL.md` YAML frontmatter
   declares `name: staple`, regardless of directory casing (`staple`, `Staple`,
   etc.) so case-insensitive filesystems (macOS, Windows) never create sibling
   collisions.
2. Call `lstat` on every path segment from the root down to `SKILL.md` so
   symlinked directories and symlinked files are both detected.
3. Classify every discovered location into one of five states:

| Classification | Condition | Default update action | UI chip |
|---|---|---|---|
| `managed` | Regular directory/file, `.staple-skill.json` present, current `SKILL.md` SHA-256 matches recorded hash | Atomic replace (temp dir + rename) and update `.staple-skill.json` | Managed (ok) |
| `adoptable` | Regular directory/file, no `.staple-skill.json`, current `SKILL.md` SHA-256 matches an embedded released Staple `SKILL.md` hash | Atomic replace and write `.staple-skill.json` | Not managed (neutral) |
| `modified` | `.staple-skill.json` present, current `SKILL.md` SHA-256 differs from recorded hash | Kept untouched by default; person may view diff and opt in to replace with backup (`SKILL.md.bak-<timestamp>`) | Modified (warn) |
| `foreign` | Any path segment is a symlink, path is read-only, or content hash is unknown with no marker | Never touched; no replace action offered | Linked elsewhere (neutral) |
| `conflict` | More than one `name: staple` match inside the same harness root | Never touched; reported for manual cleanup | Conflict (danger) |

Staple never writes through symlinks, never deletes backup files, and always
reminds the user that active agent sessions must restart to load updated skills.
CLI surface: `staple skill status`, `staple skill install`, `staple skill update`.

## Coordinated updates across your computers

A person running Staple on multiple computers connected to the same sync
service can inspect every computer's version and optionally apply one update
policy across them.

### Strict hub-vocabulary boundary and Worker contract

- **Hub repos only:** Fleet routes accept only sync repositories whose
  `repos.vocabulary = 'hub'`. Any workspace-vocabulary repository is refused
  with `conflict`. A hub registry belongs to one person's own computers and has
  no teammates or members.
- **Additive migration `worker/migrations/0011_fleet.sql`:** Adds two `STRICT`
  D1 tables: `device_runtime` (per-device runtime report) and `fleet_policy`
  (single revisioned policy row per hub repo). Migration `0010` is occupied by
  `0010_incoming_policy.sql`.
- **Capability-gated, zero protocol bump:** `/v1/capabilities` advertises
  `capabilities.fleet = true`. `PROTOCOL_MIN` (1), `PROTOCOL_MAX` (6),
  `ENTITIES_BY_PROTOCOL`, and the existing error taxonomy remain untouched.
  Older Workers and older clients continue operating without disruption.
- **Routes (all authenticated with the hub device bearer token):**
  - `PUT /v1/repos/{hub}/fleet/devices/self` — strict field and enum validation
    (version, commit, channel, installMode, workspaceSchema, hubSchema,
    platformFamily, nodeMajor, updateState, targetVersion?, errorCode?,
    schemaAheadWorkspaces? as `[{ slug, count? }]`, following), server-stamped
    `reported_at`. Rejects unknown fields, free-form paths, extra hostnames, or
    oversized strings.
  - `DELETE /v1/repos/{hub}/fleet/devices/self` — withdraws this computer's own
    report, for one that stops sharing its version. Idempotent; the computer stays
    listed with no runtime. Revoking a device deletes its report too, so the same
    device reconnecting later never brings the old one back.
  - `GET /v1/repos/{hub}/fleet` — returns `{ policy, devices }` joined with
    non-revoked rows from `devices` (`label`, `last_seen_at`). Revoked devices
    are excluded.
  - `PUT /v1/repos/{hub}/fleet/policy` — requires `If-Match` matching the
    current policy `revision` (cas conflict on stale write) and validates
    `mode` (`off` | `notify` | `auto`), `channel` (`stable` | `nightly`),
    `target` (`latest` | pinned semver), `installWindow` (`{ start, end }` in
    `HH:MM`), `priorityDeviceId?` (for `Update this one first`), and
    `triggerNonce?` (for `Update all now`). The body replaces the whole policy,
    except that a `triggerNonce` left out keeps its value. `If-Match: "0"` creates
    the first one; the response carries the new revision as its `ETag`.
- **D1 query and CPU budget:** Every route stays within free-tier D1 query and
  10 ms CPU limits.

### Client exchange and autonomous following

- **Local consent (`updates.followHub`):** Machine-local boolean in
  `<home>/config.json`, default `false`, never replicated. Requires only the
  hub registry connection (never requires `hub registry publish`). A computer
  with `updates.followHub = false` does not upload version details and appears
  as `Not following` with no version shared.
- **Cadence:** Rides existing consented sync triggers (startup, 5-minute active
  session interval) plus explicit user refresh (`Ask again` / `staple update
  fleet status`), caching the last response in `<home>/updates/fleet.json`.
- **Policy evaluation:**
  - `off`: report status only; take no action.
  - `notify`: surface the policy target locally as an available update.
  - `auto`: trigger the local update engine with `when: idle` inside the
    computer's local `installWindow` (or immediately when idle if `Update all
    now` bumped the policy revision or `priorityDeviceId` names this computer).
- **Local sovereignty:** The Worker never supplies tarball bytes or download
  URLs. Each computer independently resolves the target on its allowlisted npm
  registry, verifies `sha512`, npm ECDSA signature, and SLSA provenance, refuses
  downgrades (reporting `newer_than_target`), defers schema-raising updates
  while autopilot drivers are live, and checks Worker capabilities before
  upgrading.
- **`schema_ahead` visibility:** When one computer upgrades a shared workspace
  schema and another lags behind with sync paused on `schema_ahead`, Settings →
  Sync & sharing → Your computers surfaces an inline amber callout with
  `Update this one first`.

## Settings, CLI, and HTTP surfaces

### Machine-local settings (`<home>/config.json`)

| Key | Values | Default | Notes |
|---|---|---|---|
| `updates.check` | `true`, `false` | `false` | Opt-in consent for registry update checks |
| `updates.channel` | `stable`, `nightly` | `stable` | Active release channel |
| `updates.mode` | `notify`, `download_then_ask`, `auto_idle` | `download_then_ask` | Behavior once `updates.check` is on |
| `updates.idleWindow` | `{ start: "HH:MM", end: "HH:MM" }` or `null` | `null` | Optional local maintenance window for `auto_idle` |
| `updates.followHub` | `true`, `false` | `false` | Opt-in to share runtime status and follow hub update policy |
| `updates.retainVersions` | integer `1..50` | `5` | Retained versions beyond `current` and `previous` |
| `updates.registry` | HTTPS URL | `https://registry.npmjs.org` | Allowlisted npm registry origin |
| `updates.requireSignatures` | `true`, `false` | `true` | CLI-only escape hatch for unsigned private registries |

### CLI commands

- `staple update status [--json]` — local files only, zero network; 1:1 with
  the web UI state model.
- `staple update check [--json]` — explicit one-shot registry check.
- `staple update [--to <v>] [--channel stable|nightly] [--no-restart] [--no-skills] [--when-idle] [--replace-modified] [--yes] [--json]` —
  previews and exits `2` without `--yes`; executes full update with `--yes`.
- `staple update history [--json]` — reads `<home>/updates/history.jsonl`.
- `staple update rollback [--yes] [--json]` — previews or rolls back to `previous`.
- `staple update skip <v>` / `staple update snooze [--for 1d]` — per-computer
  dismissal state.
- `staple update fleet status [--json]` / `staple update fleet policy set ...` —
  hub fleet inspection and policy updates.
- `staple skill status|install|update` — agent skill inspection and updates.
- `staple doctor` — checks stale `update.lock`, running vs selected runtime
  mismatch, skill classifications/conflicts, and version retention.

### HTTP routes

All mutating routes enforce the existing loopback-Origin or `X-Staple-Token`
write rule (allowing tailnet phones to inspect and trigger updates while naming
the target host computer clearly):

- `GET /api/update` — local state only, zero network. Besides the state it carries
  `installedReleases` (the notes of every release the last update crossed, for
  What's new after it) and `docsOrigin`: the page resolves a highlight's
  `docsPath` against that, so the browser bundle holds no external origin.
- `POST /api/update/check` — explicit one-shot registry check.
- `POST /api/update/consent` — records `updates.check` decision (`No thanks` or
  `Check daily`).
- `POST /api/update/preview` — computes preflight plan and mints a single-use
  consent ticket.
- `POST /api/update/apply` — redeems `{ ticket, when, skillChoices? }` (no
  version field) and spawns detached update runner.
- `GET /api/update/progress` — reads `<home>/updates/progress.json`. While
  downloading it has `receivedBytes` and, when the registry sent a length,
  `totalBytes`.
- `POST /api/update/cancel`, `POST /api/update/skip`, `POST /api/update/snooze`.
- `POST /api/update/rollback/preview`, `POST /api/update/rollback/apply`.
- `POST /api/update/restart` — loopback + UI token only; announces restart and
  exits `75`.
- `GET /api/update/skills`, `POST /api/update/skills/scan`,
  `GET /api/update/skills/diff`.
- `GET /api/update/fleet`, `POST /api/update/fleet/refresh`,
  `PUT /api/update/fleet/policy`, `POST /api/update/fleet/trigger`. The first two
  name this computer in the list as `selfDeviceId`.
- `GET /api/poll` — extended with
  `runtime: { version, commit, selected, state, restartAnnounced }` for reload
  and overlay coordination.

## Web UI state machine and surface contract

One state per computer, owned by the server and read by every connected tab and
tailnet phone:

| State | Enters from | Rail row | Settings status | Dialog opens on |
|---|---|---|---|---|
| `unmanaged` | `npx` or source checkout | none | version + exact manual command | none |
| `unasked` | managed install, consent never answered | dashed `Check for updates?` | consent switch off | consent popover |
| `off` | `No thanks` or consent turned off | none | `Staple does not check` + `Check now` | none |
| `current` | check found nothing newer | none | `Up to date` | none |
| `available` | check found newer verified release | `Update available` · `vX.Y.Z` | `Update available`, What's new, Update… | What's new |
| `skipped` | Skip version | none | `vX.Y.Z skipped`, Update anyway | What's new |
| `downloading` | download in progress | `Downloading…` · `NN%` | progress | Progress |
| `preparing` | verify, stage, or rehearse in progress | `Preparing update…` · `N of 7` | progress | Progress |
| `ready` | prepared (or external `current.json` swap), awaiting restart | `Restart to update` (or `Restart to load`) + accent dot | `Ready to install` | Progress with Restart now |
| `waiting` | prepared, schema rises, live autopilot runs | `Waiting on N runs` · `vX.Y.Z` | `Waiting on N runs` | Progress paused before Switch |
| `switching` / `restarting` / `checking_health` | cutover and restart in progress | Updating overlay on all tabs | n/a | Updating overlay |
| `updated` | health passed, tab reloaded | `Updated to vX.Y.Z` (24h or until opened) | `Up to date` | What's new (read-only) |
| `failed` | failure before cutover | `Update failed` · `vX.Y.Z` | reason + Try again | Progress (failed) |
| `rolled_back` | health failed after cutover | `Rolled back to vX.Y.Z` + recovery strip | reason + Retry | Progress (failed) |
| `check_failed` | registry unreachable | silent (no change) | `Could not check` + Retry | none |
| `blocked` | Node too old or unwritable launcher | `Update available` | exact requirement | Review with blocker first |

### Surface rules

- **Naming:** The UI says `Your computers`, `Update policy`, and `Follow my
  update policy`, never `hub` or `fleet`.
- **Rail placement:** First row of `data-nav-group="machine"` ("This computer")
  at the top of the bottom-anchored rail foot, above `Workspaces` and `Usage`,
  so destinations below never shift. Zero chrome when `current`, `off`,
  `skipped`, or `unmanaged`. Add `data-nav-update` to `railFocusSelector` in
  `components/nav/nav-shared.tsx`.
- **Narrow 52px rail:** 36px raised icon button with right tooltip; `CornerDot`
  appears only on `ready` (`Restart to update`).
- **No unsolicited modals:** First sighting of a release shows one corner notice
  card (sharing the `RunStopNotices` region) with `What's new` and dismiss.
  Afterwards only the rail row remains.
- **Three-step 920px dialog:** Top-edge anchored, height follows content (so
  Step 1 `Review & update` and Step 2 `Update now` never sit under the same
  cursor position). Left column shows release / download / 7 phases; right
  column shows `On this computer` / workspaces and running processes / live
  phase detail. Multi-version What's new lists newest first, up to 5 highlights
  per release, folding releases past the newest 3 into title-only rows.
- **Updating overlay vs Reconnecting:** Server-announced restart renders a calm
  420px centered card over a blurred `inert` scrim (`ConnectionStatus` stays
  quiet) and auto-reloads on the new version (adding `Taking longer than usual`
  after 45 seconds). Failures before cutover add no page chrome; post-cutover
  rollbacks render one neutral top recovery strip under the top bar stating
  honestly whether any workspace migrated and that database migrations are not
  undone.
- **Settings sections:** `Settings → This computer → Updates` (after General)
  and `Settings → Sync & sharing → Your computers` (last, after Workspace list
  backup). Add `info` tone to `StateChip`.
- **Phone / tailnet:** The `More` tab shows a dot whenever any row inside More
  carries a mark; `More → This computer` places the update row first; mobile
  What's new names the host computer (`Installs on <host>, the computer this
  page is served from`); controls keep 32px visual height with invisible 44px
  coarse-pointer tap areas and 16px text inputs.
