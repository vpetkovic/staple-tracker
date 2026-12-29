# staple-sync — the Cloudflare Worker and its D1 operation log

The server half of [cloud sync](../design/sync.md). It stores an ordered operation log per
repository, assigns the total order every device replays, and arbitrates leases. It is
trusted for exactly those two things and nothing else.

**This directory is deployed infrastructure, not shipped library code.** It is excluded
from the published `staple-cli` package — see [Packaging](#packaging) — and it is a
self-contained npm package with its own `package.json`, its own lockfile and its own
test runner.

---

## Quick start

```bash
cd worker
npm install --legacy-peer-deps   # see "Why --legacy-peer-deps" below
npm test                          # 309 tests, in the Workers runtime, no network
npm run typecheck
npm run lint:logs                 # no console.* outside src/log.ts
```

`npm test` needs no Cloudflare account, no credentials and no network. It runs inside
`workerd` against Miniflare's D1, with the real `migrations/*.sql` applied.

---

## Layout

```
worker/
  migrations/          D1 migrations, numbered 0001+ (see "Migration numbering")
  src/
    index.ts           router; the order of its checks is the security design
    http.ts            TLS, protocol negotiation, body size, rate limiting
    auth.ts            credential lookup by digest, token minting
    envelope.ts        envelope shape and scope validation
    push.ts            sequence reservation and idempotent insert
    pull.ts            cursor-paged read
    snapshot.ts        bootstrap; serves the fold at a pinned cutoff
    blobs.ts           attachment bytes in R2: the blob routes, push offload, purge
    leases.ts          fenced, server-expired leases
    devices.ts         connect, list, revoke
    fleet.ts           a hub's computers: what each runs, and their one update policy
    backups.ts         backup, epoch-safe restore, purge
    vocabulary.ts      a repository holds a hub registry or a workspace, never both
    fold.ts            the fold's rule: how one operation changes the fold
    fold-store.ts      the fold kept in D1, advanced in steps bounded by their work
    fold-revisions.ts  placing a revision through indexes, not through its document
    fold-work.ts       what folding, paging and staging cost, estimated from sizes
    catch-up.ts        the Cron Trigger: folds the repositories furthest behind
    cursor.ts          opaque cursors
    errors.ts          the error taxonomy
    limits.ts          everything /v1/capabilities advertises
    log.ts             THE ONLY console.* in this Worker
  test/                309 tests
  scripts/lint-logs.mjs
  scripts/migrate-blobs.mjs   operator one-off: attachment bytes already in D1 -> R2
  scripts/blob-migration.js   its work, shared with test/blob-migration.test.ts
  wrangler.toml        COMMITTED. Placeholders only.
  wrangler.local.toml  GITIGNORED. Real account and database ids.
```

## Routes

| Method | Path | Auth |
|---|---|---|
| `GET` | `/v1/capabilities` | none — the only unscoped route |
| `POST` | `/v1/repos/{repoId}/connect` | enrollment credential |
| `POST` | `/v1/repos/{repoId}/ops` | device token |
| `GET` | `/v1/repos/{repoId}/ops?cursor=&limit=` | device token |
| `GET` | `/v1/repos/{repoId}/snapshot?cursor=&limit=` | device token |
| `PUT` | `/v1/repos/{repoId}/blobs/{sha256}` | device token; raw bytes, at most 32 MiB |
| `GET` | `/v1/repos/{repoId}/blobs/{sha256}` | device token |
| `POST` | `/v1/repos/{repoId}/leases` | device token |
| `POST` | `/v1/repos/{repoId}/leases/{entityId}/renew` | device token |
| `DELETE` | `/v1/repos/{repoId}/leases/{entityId}` | device token |
| `GET` | `/v1/repos/{repoId}/devices` | device token |
| `DELETE` | `/v1/repos/{repoId}/devices/{deviceId}` | device token |
| `GET` | `/v1/repos/{hub}/fleet` | device token; a hub's repository only |
| `PUT` | `/v1/repos/{hub}/fleet/devices/self` | device token; a hub's repository only |
| `DELETE` | `/v1/repos/{hub}/fleet/devices/self` | device token; a hub's repository only |
| `PUT` | `/v1/repos/{hub}/fleet/policy` | device token and `If-Match`; a hub's repository only |
| `PUT` | `/v1/repos/{repoId}/backup` | device token |
| `POST` | `/v1/repos/{repoId}/backups` | device token |
| `GET` | `/v1/repos/{repoId}/backups` | device token |
| `DELETE` | `/v1/repos/{repoId}/backups/{backupId}` | device token |
| `POST` | `/v1/repos/{repoId}/backups/{backupId}/restore` | device token |
| `DELETE` | `/v1/repos/{repoId}` | device token, plus `{ "confirm": "<repoId>" }` in the body |

Three of those are **additive** to the route table in `design/sync.md`, which names create,
list and restore but nothing that writes the backup consent flag and nothing that removes
a backup. `PUT /backup` exists because the contract grants backup with "a server-side
flag" and names no route that sets one; `DELETE /backups/{backupId}` exists because "its
own retention" is not implementable without a delete, and the alternative — an automatic
expiry job — would destroy a human's backups on a schedule nobody typed.

The four fleet routes are specified in `design/updates.md`, "Coordinated updates across your
computers".

### Backup, restore and purge

See `src/backups.ts`; the short version, because getting it wrong is unrecoverable:

- **Every backup route requires two consents**, one on each side. `sync.backup` in the
  device's machine config, and `repos.backup_enabled` here. The device's half cannot
  stand alone — it is a file on the device — so the server keeps its own.
- **A backup is a fold of the log, not a copy of it.** Storing a range of `ops` rows
  would mean restoring by replaying ids the dedupe index already holds. Storing the fold
  means a restore mints fresh operations, which is the only shape that can be re-applied.
- **A backup is a row naming a point in the fold, not a copy of the fold.** The fold is
  kept ([The fold checkpoint](#the-fold-checkpoint)) and nothing at or below a cutoff ever
  changes, so a backup records `(epoch, cutoff_seq)` and the fold's counts there, and a
  restore reads the entities from the checkpoint. Taking one copies nothing, and no backup
  has a size limit. The Worker before this one copied the whole fold into the row; those
  backups (`content = 'inline'`) still restore exactly as they did.
- **A restore stages, then flips.** It writes the backup's entities into `epoch + 1`
  while the repository is still on `epoch`, and only then moves `repos.epoch`. Both
  `pull` and `snapshot` filter on the session's epoch, so nothing is visible until the
  flip and the cutover is atomic across three requests without a transaction spanning
  them.
- **Bumping the epoch alone would be total data loss.** `GET /snapshot` folds the CURRENT
  epoch, so a device re-bootstrapping into a freshly bumped, empty epoch hydrates an
  empty repository while the old rows sit there being retained for forensics nobody
  asked for. Non-truncating means rows are RETAINED; it does not mean a snapshot spans
  epochs, and it must not be made to. `test/backups.test.ts` asserts the restored
  content is visible through `/snapshot` for exactly this reason — a bump-only
  implementation passes every other test in that file.
- **Restore is chunked**, 200 entities a turn on the free plan and 1,000 on paid, and no more
  than 1.5 ms of estimated isolate time, written with packed statements and folded into the new
  epoch's checkpoint as they are staged, so
  the epoch is fully folded by the time it goes live. It is driven by calling the one route
  in a loop until it answers `done`. Its first turn needs the checkpoint to have reached
  the backup's cutoff and the head; until it has, the turn folds its budget and refuses,
  retryably and changing nothing (see below).
- **Purge requires the repository id typed back, on the wire.** The body is
  `{ "confirm": "<repoId>" }` and `confirm` must be exactly the repository the credential
  belongs to; a device token alone does not purge. No body, an empty body or no `confirm`
  is refused `validation` with `confirmation: "missing"` and a message telling the person to
  update staple — that is the bare DELETE every client from before this rule sends. Any
  other value is `confirmation: "mismatch"`. Both are 400, not retryable, and delete
  nothing; `worker/test/purge-fixture.ts` pins the two bodies for this suite and for the
  client's fake. A JSON body rather than a header because restore already takes `confirm`
  that way and the client already sends a DELETE body for lease release. The router's
  body-size check skips DELETE (a bare DELETE has no `Content-Length`), so the purge route
  applies the same cap itself before it reads the body.
- **Purge deletes `devices` last**, so a batch that fails halfway leaves the repository
  still reachable to try again rather than leaving data nobody can reach or delete.

---

## The designs worth knowing before you edit anything

### Sequence assignment happens in SQL, and there is no Durable Object

A D1 database is backed by a single Durable Object and processes queries one at a time,
and `batch()` is a real SQL transaction that rolls back whole on any failure. That is
exactly the serialization a coordinator in front would add — so adding one would charge
$0.15/M requests plus duration for a guarantee D1 hands over for free, add a hop, and
put an irreversible `new_sqlite_classes` class migration in a public repository.

So a push is one `batch()`:

```
[0]        SELECT last_seq AS prior_high, epoch, vocabulary FROM repos WHERE repo_id = ?
[1]        UPDATE repos SET last_seq = last_seq + N, vocabulary = :v
             WHERE repo_id = ? AND epoch = :e AND (vocabulary IS NULL OR vocabulary = :v)
[2..N+1]   INSERT INTO ops (...) SELECT ?, r.last_seq - N + j, r.epoch, ... FROM repos r
             WHERE r.repo_id = ? AND r.epoch = :e AND r.vocabulary = :v
               AND NOT EXISTS (... o.epoch = r.epoch AND o.op_id = ?)
```

Each insert computes its own slot from the reserved window. **Nothing reads a number
into JavaScript and writes it back** — that is the lost update this shape exists to
avoid. `RETURNING` is not used: it is undocumented across the entire D1 doc set and
`results` is documented as empty for writes.

`:v` is the batch's vocabulary (see [A repository holds one vocabulary](#a-repository-holds-one-vocabulary))
and `:e` the epoch read at authentication. **Every insert is conditioned on the
reservation having happened**: its `WHERE` is `[1]`'s predicate as it reads after `[1]`
ran, so an insert lands exactly when `[1]` matched. D1 has no conditional abort, so a
batch that fails the predicate does not raise — it writes nothing, and `[0]`, read inside
the same transaction, says why: another vocabulary (a `conflict`) or another epoch
(`epoch_changed`).

Consequences you must not undo:

- **`seq` is strictly increasing and gaps are legal.** A deduplicated operation's
  reserved slot goes unused, so `…1039, 1041…` is correct. Never assert
  `next == last + 1`, never treat a gap as data loss, never derive a count from a range.
- **`repos.last_seq` is never recomputed from `MAX(ops.seq)`.** Deriving it would let
  compaction rewind it, and every cursor in the fleet is a promise that it cannot.
  There is a test for this.
- **The dedupe index is `(repo_id, epoch, op_id)`**, scoped by epoch. See below.

### Why the uniqueness index carries `epoch`

`opId` derives from `sha256(repoId, epoch, deviceId, clientSeq)`. `deviceId` lives in
machine config and survives a client-side database rebuild; `clientSeq` lives only in
the workspace database, which a re-bootstrap rebuilds from zero. An epoch bump forces
exactly that re-bootstrap and is explicitly **non-truncating**, so the pre-restore
operations are still in the table.

Without `epoch` in the index, a restored client re-mints ids identical to its own
pre-restore operations, the dedupe absorbs genuinely new work as a duplicate, and the
push response returns the seq of the **original** application — which the client reads
as an acknowledgement. Silent data loss, in precisely the restore path the epoch
mechanism exists to make safe.

The amended derivation already makes cross-epoch collisions impossible. The index is
scoped anyway, because a client on an older build must be rejected by the database
rather than silently deduplicated into data loss. Defence in depth on the side where
the damage is unrecoverable.

### A payload is a JSON object, for every verb

`envelope.ts` refuses any `payload` that is not a JSON object — an array, a scalar or
null — with `validation` naming the operation, and the whole batch with it. The fold merges
a payload's keys and an array has none, so before this refusal (STA-262) an array was
stored, took a sequence number and folded into nothing, gone from every snapshot and backup
while the push said `applied`. `typeof [] === "object"` is how it got through.

No emitter sends one. Every list on the wire is the value of a key — `{ order }` for the
plan and the status and kind orders, `{ members }` for a milestone, `{ blockedBy }` for a
blocker set. `worker/test/emitted-payloads.ts` holds one real payload per entity and verb
the client emits, recorded and re-checked by the root suite from the emitters themselves,
and `test/push.test.ts` pushes every one through this Worker.

### A repository holds one vocabulary

A hub's log holds only `registration` and `crossLink`; a workspace's holds only the other
thirteen entities. `repos.vocabulary` (migration `0005`, STA-290) records which one:
`'hub'`, `'workspace'`, or `NULL` for a repository nothing has been written to yet.

- **The first write claims it**, atomically. A push claims it in the `[1]` statement above,
  in the same batch that reserves its sequence numbers. A restore claims it when it
  begins. Two concurrent first pushes of different vocabularies are serialized by D1 and
  exactly one of them writes anything; the other writes no row, reserves no slot and
  claims nothing. `test/vocabulary.test.ts` holds both batches at a gate until both have
  passed every earlier check, then releases them.
- **The other vocabulary is refused at ingest**: registry operations into a workspace
  repository, workspace operations into a hub repository, and a restore of a backup in
  the other vocabulary. The answer is `409 conflict`, not retryable, with
  `repositoryVocabulary` and `requestVocabulary` in the body. A restore of a backup that
  holds both (only a repository contaminated before `0005` can produce one — captured
  before it, or after it but before the recovery recipe below was run) is refused the same way, with
  `requestVocabulary: "mixed"`. Every refusal happens before anything is written; a
  restore refuses before its undo is captured.
- **`conflict` rather than a new code** because every client already released maps a code
  it does not know to `unavailable`, which is retryable. A new code would have turned a
  permanent refusal into a retry loop on every installed build.
- **Set once.** No statement in this Worker changes a vocabulary that is already set.
  Only an operator can, by hand, and the recovery recipe below says when to.
- **A push pays no extra query.** The vocabulary arrives with the credential in the
  authentication query, which lets a push refuse early, and the race-free check rides
  the statements the batch already had. A restore pays one query per call: begin and each
  stage turn count the backup's registry entities in SQL, and an unclaimed repository
  costs begin one more statement to claim.

Before `0005` there was no such rule, so a `registration` pushed at a workspace's
`repoId` was accepted, and every protocol-1 client of that workspace was then refused at
`/ops` and `/snapshot` with a permanent 426. [If a registry operation lands in a
WORKSPACE's log](#if-a-registry-operation-lands-in-a-workspaces-log) is the cleanup for a
repository that was contaminated before the migration ran.

---

### Attachment bytes live in R2, never in D1

An attachment create used to carry its file, base64, inside the operation. `ops` keeps every
operation and `fold_versions` keeps a full copy of every create, so each file was stored twice
in the database the free plan caps at 500 MB, and it filled. Now the bytes are one R2 object per
file per repository, at `repos/<repoId>/blobs/<sha256>` (`src/blobs.ts`), and D1 holds only
metadata:

- **The blob routes.** `PUT` streams the body to R2 with its SHA-256 as R2's own integrity
  check, so the Worker never hashes a file inside its CPU budget and bytes that do not match
  their name are refused and stored nowhere. It is sized from `Content-Length` before
  authentication, like every body, but against the 32 MiB file ceiling. `GET` streams the
  object back, or answers `not_found`. A credential reads only its own repository's prefix.
- **Capabilities.** `blobs: { maxBytes }` appears only when the `BLOBS` binding exists; without
  it the blob routes answer `unavailable`, never `not_found`, so no client takes a file for gone. A
  client uploads every file before pushing its create, sends the create without bytes, and
  fetches the bytes of creates it receives, only from a service that says this. Against any
  other it sends inline bytes as every earlier build did.
- **Push offload.** A create that still arrives with `payload.bytes` (an older client) has the
  bytes written to R2 and is stored without them. Its size is checked here and its hash by R2.
  Bytes that do not match are dropped and the create is stored as `local` with its metadata,
  and logged as `blob.mismatch`: refusing the batch would refuse it on every retry and wedge
  that device's outbox.
- **No delete on detach.** An object stays when an attachment is deleted: another attachment
  may name the same hash, and a backup restored later names it again. A purge deletes the
  repository's whole prefix first, 5,000 objects a request, and answers `unavailable` until
  none are left, so a repository with more files stays reachable for the next try. **An
  interrupted purge must be finished**: run the same `staple cloud purge` again until it
  answers `purged`. Until then the repository's rows are all still there and some of its files
  are not, and its devices see those files as missing.
- **A full database says so.** D1's "Exceeded maximum DB size" (and the account-wide limit, and
  SQLite's `SQLITE_FULL`) is logged as `code: "storage_full"`, still without the message, and
  answered with a message saying the service is out of storage. The wire code stays
  `unavailable`: a new code would be unknown to every released client.

### The fold checkpoint

`src/fold-store.ts` holds the design; this is what an operator needs.

**Why it exists.** Snapshot, backup and restore all read the fold of an epoch at a cutoff.
The Worker before this one computed that fold inside the request, from the whole log, for
every snapshot page, every backup and every restore's undo, and refused past 20,000
operations (`MAX_SNAPSHOT_FOLD_OPS`). Because a restore takes a backup first, a repository
past that size could not be backed up or restored. Even under the cap it did not fit the free
plan. Measured per request on workerd (`wrangler dev --local`), with the cap lifted so the
cost shows rather than the refusal, on `worker/test/log-generator.ts` logs:

| Operations | Queries | Rows read | Rows handed to the isolate | Isolate time |
|---|---|---|---|---|
| 20,000 | 42 (backup 44) | 20,003 | 7.3 MB | 21–31 ms |
| 50,000 | 102 (backup 104) | 50,003 | 19.6 MB | 51–57 ms |
| 100,000 | 202 (backup 204) | 100,003 | 44.2 MB | 117–121 ms |

The free plan allows 50 queries per invocation and 10 ms of CPU. The old fold passed the
CPU limit before 20,000 operations and the query limit near 25,000, and every page of every
snapshot read the whole log again. It also copied the fold into the backup row, which D1
caps at 2 MB.

**What is kept.** `fold_versions` holds each entity as the fold left it at the end of each
fold step that changed it. `fold_marks` holds the seq each step ended at, with the fold's
counts there. A step folds operations after the newest mark, and writes its versions and its
mark in one D1 batch. At a mark, every entity is its newest version at or below it. At any
other cutoff, the fold is the newest mark below it plus the operations after it. Rows are only
ever added, never updated, so concurrent steps and a push landing mid-step cannot tear the
checkpoint. A revision's rows also carry its document, its number and a key for its body, which
two indexes read (below).

**What bounds a step.** Its work, not its operation count. A step reads at most 500
operations and 1 MiB of payload, and folds the longest run of them whose estimated isolate time
fits 4 ms (`src/fold-work.ts`). The estimate comes from sizes SQLite measures before anything
large is read: each payload's bytes, the stored size of each entity the run names, and the size
each entity will be written back at. It counts escapes (quotes and backslashes) as well as
bytes, because V8 copies plain text through `JSON.parse` and `JSON.stringify` almost for free
and pays for every character it escapes. Measured on workerd, per megabyte of JSON text:

| Content | parse | serialize, then pack into a statement |
|---|---|---|
| ASCII letters, `é`, CJK | 0.05–0.2 ms | 0.2–0.5 ms |
| a third `\n` | 1.5 ms | 3.1 ms |
| `\"` | 3.7 ms | 8.4 ms |

A step always folds its first operation when the request has done nothing else, so one
operation larger than any budget still folds, alone. A request that has folded or served
something folds nothing it has no room for. Checked against isolate time: on logs from
`test/log-generator.ts`, steps measured 0.7 to 0.9 of their estimate, at about 270 operations
a step.

**A revision is placed through two indexes, never through its document.** A
`documentRevision` create settles against its document's revisions: it is dropped when a live
revision at or above its floor holds the same body, and otherwise takes the first number from
its claim upward that no live revision holds. The step before this one loaded every revision of
the document to decide that, so a step of k saves on a document of R revisions cost k × R, and
a worklog saved a few thousand times could no longer be folded by any request. Now a step reads
the runs of held numbers from each document's lowest claim (`fold_versions_revisions`, one row
for 5,000 consecutive revisions) and the live revisions holding the same body key
(`fold_versions_revision_bodies`), confirming a match on the stored body. It overlays what the
step itself has folded (`src/fold-revisions.ts`). When a placement needs more than the step has
read, the step reads again up to four times, then ends before that operation.

**Who moves it on.** Four things, each inside one request's budget:

- **Every push**, with what its own batch left of the request's 6 ms, one step. The writer pays
  for what it wrote, which is what keeps a repository being written hard from falling behind: pulls
  alone left a 100,000-operation run's checkpoint 30,000 operations behind, because a device
  writing pushes far more than it pulls.
- **Every pull** that finds the fold 500 or more seqs behind, with what its page left, and nothing
  rather than more.
- **A snapshot's first page, a backup, and a restore's first turn**, up to their own cutoff, which
  they need; each answers "still folding" until the fold has reached it. A snapshot stays pinned at
  the head, as it always was, and a backup's cutoff is always a mark. Each restore turn stages no
  more than 1.5 ms of work and folds what it staged with the rest; the commit folds whatever is
  left, or refuses until it can, so the restored epoch is folded by
  the time it goes live.
- **A Cron Trigger every two minutes** (`src/catch-up.ts`), one request's budget a run, over the
  repositories furthest behind. This is the floor under the fold's progress for a repository whose
  devices went quiet mid-catch-up; it is not a way to fold a large log quickly, because a scheduled
  invocation has the same ten milliseconds and fifty queries as a request.

**A joining device never waits on it.** A snapshot page asks again while the fold climbs, but only
for five answers or five seconds (`SNAPSHOT_FOLD_PATIENCE`, `src/core/cloud/client.ts`). Past that
the client reads the ordered tail and folds it itself, the path a Worker too old to fold a large log
already sent it down. So a device joins a repository in bounded time whatever the checkpoint is
doing, and pays for it in pull pages rather than in waiting.

**Statements.** A request folds at most two steps (`foldStepsPerRequest`), and a step issues at
most fifteen: the operations it reads, two sizing, three loading, up to four its placements need,
and its writes. So a pull costs about 33 statements at worst, a snapshot page 37, a restore turn 42,
and a push 45 including its own N + 4 — against the free plan's fifty an invocation. A step that
ends early at its placement reads costs almost no work, so without that cap a single request could
have taken hundreds of cheap steps.

**Pages are cut by work too.** A pull page and a snapshot page stop at 6 ms of estimated isolate
time to send, the first entry always, and say `hasMore`. A page of 30 KB quote-heavy issues used to
cost 13 ms of isolate time to send before any fold ran. They are cut no smaller than the CPU asks
for: a device joining from the ordered tail reads the whole log in pull pages, and every page it
does not need is a request against the per-device rate limit.

**A backup is a row.** It records the epoch, the cutoff and the fold's counts there. A
restore pages the backup's entities out of the checkpoint in the order `restoreOrder` stages
them (`claimSeq`, then key), read off the `fold_versions_stage` index. A backup taken by the
Worker before this one (`content = 'inline'`) keeps its entities in its own row and restores
as it did. A restore turn counts its progress from the staged rows it has not counted yet
(`restores.staged_seq`), never the whole restore again.

**Measured.** Real devices (this repository's built CLI) syncing through this Worker on workerd
(`wrangler dev --local`), with every request metered: queries are D1 statements, each statement of a
batch counted as one; rows are D1 rows read; the time is isolate time, wall time less the time spent
waiting on D1. Each run syncs an author and a second device as it writes, joins a fresh device
through `GET /snapshot`, takes a backup, writes more, restores the backup, joins another fresh
device, and finally deletes the whole checkpoint and joins a third. In all three every device ended
identical, table for table, including the one that joined with nothing folded at all.

The step before this one, on a worklog saved 1,500 times with a sync every 100 saves: a pull cost
87 ms and a restore turn 39 ms. A pull asking for one operation on a document of 4,000 revisions cost
152 ms; the same probe now measures 9, 7 and 4 ms over three pulls, the first against a cold isolate,
and 20 queries.

Most and 99th percentile isolate time, most queries, most rows read, and how many requests of that
kind the run made:

| Request | A worklog saved 5,000 times, syncing every 100 | 500 issues with 30 KB quote-heavy descriptions | 100,000 mixed operations, syncing every 2,500 |
|---|---|---|---|
| `GET /ops` | 5 ms · p99 3 · 20 q · 11,112 rows (226) | 4 ms · p99 3 · 14 q · 4,374 rows (143) | 191 ms · p99 8 · median 5 · 21 q · 105,211 rows (2,689) |
| `GET /snapshot`, first page | 5 ms · 19 q · 10,532 rows (11) | 5 ms · 13 q · 5,216 rows (15) | 7 ms · 17 q · 105,417 rows (15) |
| `GET /snapshot`, later page | 2 ms · 5 q · 1,819 rows (48) | 4 ms · 5 q · 1,006 rows (87) | 3 ms · 5 q · 1,949 rows (309) |
| `POST /backups` | 1 ms · 5 q · 5 rows (1) | 5 ms · 14 q · 4,243 rows (32) | 46 ms · p99 6 · 20 q · 5,706 rows (2,592) |
| a restore turn | 8 ms · 38 q · 9,633 rows (36) | 5 ms · p99 4 · 24 q · 893 rows (256) | 8 ms · p99 7 · 25 q · 44,313 rows (441) |
| `POST /ops` (its own cost unchanged) | 4 ms · p99 3 · 38 q (206) | 5 ms · 38 q (45) | 14 ms · p99 7 · 39 q (4,009) |

Thirty-nine queries is the most any request made, against the free plan's fifty. Not one request of the
1,376 in the first two runs measured over 10 ms.

**The maximums in the third run, and what they are.** 18 of its 10,240 requests measured over 10 ms.
Fourteen were pushes, whose own parsing and validation of a 175 KB batch this change does not touch —
this file has named that as the free plan's binding constraint on batch size since before the
checkpoint existed, and those pushes folded nothing. The other four are the host, not this design:
each traced 1 ms or less inside the fold and the page it bounds and spent the rest outside them, on a
machine that was also running the devices and a 692 MB database. They are a pull at 191 ms, two at
10 ms, and one backup refusal of 2,592 at 46 ms whose step was estimated at 0.3 ms. The medians and
99th percentiles are what the design produces: pulls median 5 ms and p99 8, backups p99 6, restore
turns p99 7.

**What a joining device waits.** After writing 100,000 operations the checkpoint was 50,000
operations behind: the mixture's plan entity re-sends its whole order on every enqueue, which is
480 MB of that log's 690 MB, and folding one of those costs more than the push that wrote it can pay.
A fresh device joined anyway, in 66 seconds — five answers of "still folding", then the ordered tail
in 784 pull pages — and its tables are identical to the author's. With the whole checkpoint deleted,
142,462 operations and nothing folded, a fresh device joined in 13 seconds. The same with the worklog
(45 seconds) and the wide issues (6 seconds). Before this, that join waited twenty minutes on the
fold and about a thousand refusals.

What still waits on the fold is a backup, which has no alternative: it must record a cutoff the fold
has reached. In the earlier measurement with 200 ms retries, that 100,000-operation log took
2,592 requests and 12 minutes. The current client waits at least one second between fold retries,
so a long catch-up stays below the device limiter's 120 requests per minute. Those earlier timings
are historical, rather than a promise for the current retry policy. On the worklog it took one
request and on the wide issues 32. Pushes folding what they write is what keeps the count down — with
pulls alone the same run left the checkpoint 30,000 operations behind after writing, and with neither
it was the whole log — and on the worklog run, where a push can pay for what it wrote, the checkpoint
finished at the head.

**An entity whose every write carries its whole state costs the fold more than the push that
wrote it.** This is the one shape that outruns everything above, and it is worth naming because a
client can create it without noticing. The plan is stored as one entity holding an ordered list, and
its emitter re-sends the WHOLE order on every enqueue, so a plan of three thousand entries writes a
120 KB payload per enqueue — and the fold has to load that entity's stored state and write it back
each time, which costs more than the push that wrote the 120 KB can pay out of the same 6 ms. So the
checkpoint falls behind while such a repository is written, and what has to reach the head — a
backup, a restore's first turn — waits for the pushes, the pulls and the cron to catch up.

Measured on the 100,000-operation run: 480 MB of its 690 MB was that one entity, the checkpoint
finished 50,000 operations behind after the writing stopped, and the backup that had to reach the head
took 2,586 requests. Joining does not wait for any of it (a device reads the ordered tail instead),
and the same run's worklog and issue entities fold faster than they are written — the worklog run
ended with the checkpoint at the head.

The fix belongs in the emitter, not here: an enqueue should journal the entry it added rather than the
order it produced, which is a client change and a wire change, and not one to make while the fold is
being repaired. The service's side of it is already bounded — a step of those payloads is one or two
operations long, and every request stays inside its budget.

**Deploying onto a large log.** Migration `0006` adds the tables empty, and `0007` adds the
revision columns and their indexes and clears whatever `0006` had built, keeping the floor mark of
a restore still staging. The checkpoint of
every existing epoch, including an epoch an older Worker restored, is built from `ops` by
the requests above, and nothing needs running. Until the checkpoint is built, a snapshot's
first page, a backup and a restore's first turn answer `503 unavailable` with `foldedSeq`
(how far it got), `cutoffSeq` (how far it must go) and `Retry-After: 1`. Each such answer
has moved the fold on by the request's budget. A 100,000-operation log takes several hundred
of them on the free plan, more when its operations are large, and fewer the more devices are
syncing. `foldedSeq` climbs
from one answer to the next, including across a restore of an older epoch's backup, which
folds that epoch and then the current one. A client of this build asks again while
`foldedSeq` climbs, and says so on stderr. An older client reports the retryable error, and
running the sync or command again carries on from there. Pulls are served throughout.

**Why a snapshot is never pinned short of the head.** A snapshot at an earlier cutoff would
be a true snapshot of the log up to that point, but that part of the log is not always
whole. A restore stages entities in the order of their claims, not in the order they name
each other, so part of a restored epoch can hold a comment whose issue comes after it. A
device refuses a snapshot that names something it never delivered, and asks again for the
same page at the same cutoff for ever.

**What it costs.** One version row per entity per step that changed it, plus a mark per
step. That grows no faster than the log, and usually much slower, because a step writes an
entity once however often it changed. Pushes are untouched: still `N + 4` statements and
the same rows written.

**Clearing it is safe.** Every row is derived from `ops`, and `purge` deletes it with the
rest. If you ever edit `ops` by hand (the recovery recipe below does), clear the
repository's checkpoint in the same sitting and it is rebuilt:

```sql
DELETE FROM fold_versions WHERE repo_id = '<repo id>';
DELETE FROM fold_marks WHERE repo_id = '<repo id>';
```

A restore in flight survives this: its turns fold the source back as they need it.

## The batch-statement-counting experiment

**Question** (marked `[inferred]` in the Cloudflare research brief, and unresolvable
from the docs): does each statement inside a `d1.batch()` count individually toward
D1's *queries per Worker invocation* limit — 1,000 paid, **50** free?

It matters because it was believed to set the maximum push batch size: a push costs
`N + 2` batch statements plus a couple of standalone queries, so on the free plan
`N + 4 ≤ 50` would have capped N at 46.

**Method.** Against the deployed dev Worker, over real HTTPS, push batches of
increasing N and find where it breaks.

**Result** — every batch succeeded, including one well past the *paid* ceiling:

| N (ops) | statements in the `batch()` | "queries" if counted individually | status |
|---|---|---|---|
| 25 | 27 | 29 | 200 OK |
| 46 | 48 | 50 | 200 OK |
| 60 | 62 | 64 | 200 OK |
| 200 | 202 | 204 | 200 OK |
| 500 | 502 | 504 | 200 OK |
| 998 | 1000 | 1002 | 200 OK |
| **1100** | **1102** | **1104** | **200 OK** |

**Answer: no.** Statements inside a `batch()` do **not** count individually toward the
queries-per-invocation limit — a batch is charged as one. 1,102 statements in a single
invocation exceeds even the paid ceiling of 1,000, so this holds regardless of which
plan the account is on, which is what makes it decisive rather than merely suggestive.

**What this changes, and what it deliberately does not.**

The research brief's stated *reason* for the batch sizes — "`N + 4` against a ceiling of
50 or 1,000" — is wrong in its mechanism. The queries-per-invocation limit is not the
binding constraint on batch size. A push costs about **four** queries against that
ceiling no matter how large N is: one authenticate, one batch, one range read-back, and
one duplicate lookup when something deduplicated.

The advertised sizes stay at **25 free / 200 paid** anyway. They are in the committed
wire contract, this lane implements that contract rather than redesigning it, and the
constraints that actually bind are ones this experiment did not remove:

- **CPU: 10 ms per request on the free plan.** Parsing and validating a large batch is
  real work, and it is now the first thing that would break.
- **Rows written: 100,000/day on the free plan, enforced as a hard failure since
  2026-09-01.** The `ops` table writes ~2 rows per operation (one to the table, one to
  its unique index) plus one per batch for the watermark — roughly **50,000 operations
  per day**. That, not batch size, is the real ceiling, and it is the number to design
  against.
- **30 seconds** of query duration, which applies to the whole batch call.
- **100 bound parameters per query** — not SQLite's usual 999. The insert binds 17, well
  under. This is why the duplicate lookup uses `json_each(?)` with the id list as ONE
  bound parameter instead of `op_id IN (?, ?, …)`, which would break at these sizes.

If the batch size is ever raised, raise it against CPU and the write budget, and
re-measure both. Do not raise it because this table says 1,100 worked.

---

## Local development

```bash
npm run dev        # wrangler dev --local --persist-to ./.wrangler/state
```

**`--local` is mandatory and is NOT the default.** In Wrangler v4 `wrangler dev` runs in
**remote** mode unless `--local` is passed, which means a script that omits it reaches
real Cloudflare infrastructure — silently, in a subprocess, where the repository's
network-silence spy cannot see it. Every invocation in this package passes it
explicitly. Do not add a convenience wrapper that omits it.

```bash
npm run migrate:local   # wrangler d1 migrations apply staple-sync-dev --local
```

Local commands work off the **committed** `wrangler.toml` with its placeholder database
id: Miniflare keys its SQLite file by that id, so local dev, the vitest integration and
`wrangler types` all work with no secrets present anywhere.

---

## Self-hosted server variables

- `DATA_DIR` defaults to `./data`. Use a persistent local directory for the database,
  server lock and filesystem attachments. Network filesystems may not honor the OS
  lock that keeps two servers from using the same directory.
- `HOST` and `PORT` default to `127.0.0.1` and `8787`. In a container, use
  `HOST=0.0.0.0` to listen on the container network.
- `TRUST_PROXY=1` trusts the last `X-Forwarded-Proto` value and the rightmost
  untrusted `X-Forwarded-For` address. Enable it only behind a TLS proxy that sets
  both headers, replacing any client-supplied values at the public edge. Bind to
  loopback or an unpublished private network so clients cannot reach Node directly.
  By default the server ignores forwarded headers and allows plain HTTP only on loopback.
- `PLAN` defaults to `selfhost`, with the same limits as `paid`. `READ_ONLY=1`
  freezes writes and scheduled catch-up while keeping reads available.
- `BLOB_STORE` defaults to `fs` for attachments under `DATA_DIR`. Set it to `s3`
  for an existing bucket. Set `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and `S3_FORCE_PATH_STYLE` (`1` for
  the bucket in the path, `0` for the bucket in the hostname). Use HTTPS. Signing
  the payload hash does not hide attachment bytes or headers sent over HTTP.

---

## Moving a Cloudflare deployment to your own server

Move the whole database, including hub registries. Keep **at most one writable
service**. Two copies can assign the same sequence to different changes, even
when their counts match. Devices keep their IDs, credentials, cursors and queued
work. Nobody needs to join again.

Use a release with freeze support on both servers and move support on each
device. Prepare the new HTTPS address, persistent local disk and a private
working directory. Protect the export and objects like a backup. The examples
use the database and bucket names from this directory and a built Node server
with its migrations under `dist/`. In the image, `staple-sync` runs the same
bundle. Mount the export and downloaded objects read-only and give the import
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
   in [Deploying](#deploying) while clients stay frozen. It writes directly to
   D1 and R2. Check its dry run again and stop all direct writers before copying.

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

The importer checks the schema and migration history, applies newer shipped
migrations and checks SQLite integrity. Compare the totals and every repository's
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
epoch and server position. If a device sees an older copy, stop and reconcile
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

---

## Deploying

Both stable and nightly releases run `deploy-worker` before `npm publish`.
The [release setup](../RELEASING.md#sync-worker-release-gate) lists the
Cloudflare secrets, optional variables and `DEPLOY_SYNC_WORKER=true` switch.
The job migrates D1 first, deploys, then verifies the live capability response.
Keep D1 schema changes additive while earlier isolates drain. Dropping or
renaming tables or columns can break a request already in flight.

Keep `PROTOCOL_MIN = 1`. After the TLS check, `GET /v1/capabilities` answers
before protocol negotiation, even for a future client. New clients omit the
header on discovery so older Workers can answer too. Workspace sync uses the
highest common protocol if it covers the pending queue. A new entity needs a
protocol tier in the shared vocabulary and a case in
`test/backwards-compat.test.ts`. Older readers receive HTTP 426 for incompatible
entities before advancing a cursor or restoring a backup. Advertise optional
routes such as members and fleet independently.

**Deploy the Worker before the client.** A release that changes both ships the Worker
first, and the client after it is live. The order is load-bearing, not tidiness: the
Worker's fold and the client's appliers agree on rules each side assumes the other already
follows — among them that a field is folded under one spelling, and that a payload naming a
field in both spellings keeps the column's (`columnSpellingWins`, `src/fold.ts`). A client of
a newer build editing a field while an older Worker is live, followed by a backup and a
restore, writes an edit that no build can recover (`design/sync.md`, "Every field travels in
one spelling"). With the Worker deployed first, that window is empty.

**Deploying the fold checkpoint** (migrations `0006` and `0007`) needs no step after the migrations;
[The fold checkpoint](#the-fold-checkpoint) says what devices see while it is built on a
large existing log.

**The lifecycle release (orchestrator lane, re-emitted events)** — the checklist, in order:

1. `npm run test:worker` green on the release commit.
2. `npx wrangler deploy -c wrangler.local.toml`. **No D1 migration**: `role`, `originEvents`
   and `restoredAt` need no table change (`restoredAt` reads the existing `restores`
   table). The protocol stays 3.
3. Confirm the Worker is live: `GET /v1/capabilities` lists `orphanEndReasons` with
   `issue_resolved` and `superseded_by_newer`. Its fold then treats an orchestrator
   attempt's stored orphan end as subordinate to a real `coordination_ended`, and drops
   `originEvents` from the state it folds.
4. Only then merge the client, which auto-deploys to devices; every device upgrades
   together (workspace schema 14).

A client before step 3 is safe on its own: it writes no stored orchestrator orphan end to a
service whose capabilities do not list both reasons, and reads the end at read time
instead. An older Worker would otherwise take such an end for a real one and could keep it
over `coordination_ended` in its snapshots and, for good, in its backups.

**Attachment bytes in R2 (the blob store)** — once per account, in order:

1. Create the bucket. Its name is the one `wrangler.toml` binds; it is not a secret.

   ```bash
   export CLOUDFLARE_ACCOUNT_ID=<your account id>
   npx wrangler r2 bucket create staple-sync-blobs
   ```

2. Add the binding to `wrangler.local.toml`, exactly as `wrangler.toml` has it (the migration
   script finds the two bindings by these lines):

   ```toml
   [[r2_buckets]]
   binding = "BLOBS"
   bucket_name = "staple-sync-blobs"
   ```

3. `npm run test:worker` green, then `npx wrangler deploy -c wrangler.local.toml`. No D1
   migration. Confirm `GET /v1/capabilities` lists `blobs: { "maxBytes": 33554432 }`. From here
   no push stores attachment bytes in D1, and an older client's inline bytes go to R2.
4. Move what D1 already holds. A dry run first: it reads, verifies and counts, and writes
   nothing.

   ```bash
   npm run migrate:blobs -- -c wrangler.local.toml --remote            # dry run
   npm run migrate:blobs -- -c wrangler.local.toml --remote --apply    # write
   ```

   For each attachment create in `ops`, each attachment in `fold_versions` and each attachment
   inside an inline backup that still carries bytes, it checks them against the size and
   SHA-256 the create claims, writes them to R2, and only then rewrites the row without them.
   It prints the rows, files and an estimate of the payload MB removed per table (what the
   rewritten rows no longer hold, not the size D1 reports). A row whose bytes do not match is left as it is
   and named. It is idempotent and resumable: stop it anywhere and run it again, and it finds
   only what is left. `--repo <repositoryId>` limits it to one repository. `--remote` writes a
   copy of the config with `remote = true` on the two bindings beside it, and deletes it on
   exit. Without `--remote` it runs against local state (`npm run dev`'s), which is how to
   rehearse it.
5. Merge the client. Devices then upload before they push and fetch the bytes they lack after
   each sync, 20 files or 64 MiB a sync, the rest on the next one. A file the service does not
   serve is asked for again on later syncs and taken for local after three misses.

**Automatic sync and large files.** An automatic run has a budget of a few seconds, so it moves
no file over 1 MiB either way: its push stops before the first create whose file is larger,
leaving that create and everything queued behind it pending, and its download leaves large
files for later. `staple cloud sync` and the UI's Sync now have no budget and move everything.
A long-running surface (the UI or MCP server) runs such an unbudgeted sync by itself on its
session tick when its budgeted run left a file behind. A machine that only ever runs CLI
commands has no session tick: there the pending count says a create is waiting, and
`staple cloud sync` sends it.

D1 reports the freed pages: deleting about 9,000 rows from the production database dropped its
reported size from 498.93 MB to 496.21 MB, so the size after the migration shows what it moved.

A restore of a backup that still holds attachment bytes is refused with `conflict` until the
migration has run: staging writes a backup's states straight into `ops`, past the push's
offload, and would put the bytes back.

**There is no per-repository quota on the bucket.** Objects are named by their SHA-256 and only
an enrolled device can upload, so the bucket grows only with distinct files a repository's own
devices attach; a client uploading distinct junk is the case nothing bounds. Watch the bucket's
size in the dashboard alongside the database's.

The repository is **public**. No account id, no database id, no token and no
`workers.dev` URL containing the account subdomain may enter a committed file.

`account_id` is supplied by environment variable. `database_id` cannot be: it is a
required field, there is no environment variable for it, and **Wrangler supports no
`${VAR}` interpolation anywhere in its config file** — a config written that way deploys
with the literal string as the id. So the real values live in a gitignored override
selected with `-c`.

**First time only** — create the database and record its id:

```bash
export CLOUDFLARE_ACCOUNT_ID=<your account id>
npx wrangler d1 create staple-sync-dev          # prints database_id
cp wrangler.toml wrangler.local.toml            # then edit: add account_id,
                                                # replace the placeholder database_id
```

`wrangler.local.toml` is gitignored. Confirm before you go further:

```bash
git check-ignore -v wrangler.local.toml         # must print a match
```

To freeze writes before moving the service, set `READ_ONLY = "1"` beside `PLAN` under
`[vars]` and redeploy. Reads stay available. Writes and approved join collections return
a retryable 503, and scheduled catch-up pauses. Remove the variable and redeploy to resume writes.

**Every remote operation** goes through the override:

```bash
export CLOUDFLARE_ACCOUNT_ID=<your account id>
npx wrangler d1 migrations apply staple-sync-dev --remote -c wrangler.local.toml
npx wrangler deploy -c wrangler.local.toml
```

Migrations are addressed **by database name**, not by binding name — binding names change
and database names do not.

### Provisioning a repository

`design/sync.md` defines no provisioning route and no account model, so this Worker does
not invent one. A repository and its first enrollment secret are created out of band:

```sql
-- enroll_sha256 is SHA-256 of the enrollment secret. Store only the hash.
-- vocabulary: 'workspace' for a workspace's repository. See below.
INSERT INTO repos (repo_id, epoch, last_seq, last_fencing_token, enroll_sha256, created_at, vocabulary)
VALUES ('<repository uuid>', 1, 0, 0, X'<sha256 hex>', <unix millis>, 'workspace');
```

```bash
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --file seed.sql
```

**Set `vocabulary` when you know what the repository is for.** A repository holds a
workspace's data (`'workspace'`) or a hub's registry (`'hub'`), never both — see [A
repository holds one vocabulary](#a-repository-holds-one-vocabulary). Provisioned with the
column set, the repository refuses the other vocabulary from its very first push. Left
`NULL` (or omitted from the `INSERT`), it is claimed by whichever vocabulary is written
first, which is correct as long as the first writer is the one you provisioned it for.
Setting it explicitly is what makes a mistyped id at the first connect a refusal instead of
a claim. The column has a `CHECK`, so a typo such as `'Hub'` refuses the `INSERT` itself.

The first device then calls `POST /v1/repos/{repoId}/connect` presenting the enrollment
secret as its bearer, and receives a device token. Later devices may present either the
enrollment secret or an existing device token. An unknown `repoId` fails closed with
`forbidden` and is **never** auto-created — an unknown id is far more likely to be a
copied manifest than a new repository, and auto-creating turns that into a silently
forked workspace.

**Members (migration 0008).** In a repository that is not a hub, that first accepted
connect also creates the repository's owner member, named `owner`, in the same batch.
From then on the repository admits devices only through approved join requests
(`staple cloud join`, then a member approves the short code), and `connect` refuses
both the enrollment secret and device tokens with `forbidden`. Migration 0008 backfilled
an `owner` member for every workspace repository that already had devices. A hub has no
members, so later hub devices may still present the enrollment secret or an existing
device token. `src/members.ts` covers the routes and who may do what.

### Provisioning a HUB

A hub is a repository. There is no hub table and no separate route. Provisioning one is
the `INSERT` above with the hub's id in place of a workspace's, and `vocabulary = 'hub'`:

```sql
-- The hub id comes from `hub.db`'s meta table: `staple hub registry id` prints it.
-- It is minted locally by the FIRST machine and adopted by every later one.
INSERT INTO repos (repo_id, epoch, last_seq, last_fencing_token, enroll_sha256, created_at, vocabulary)
VALUES ('<hub id>', 1, 0, 0, X'<sha256 hex>', <unix millis>, 'hub');
```

`vocabulary` is the one thing that tells a hub's repository from a workspace's
([A repository holds one vocabulary](#a-repository-holds-one-vocabulary)). Set to `'hub'`,
the repository refuses workspace operations from its first push, and a workspace can never
be pointed at it by mistake. Left `NULL`, the hub's first publish claims it, which is
equally final once it has happened. Either way, after the first write a `registration`
can no longer land in a workspace's log, and a workspace operation can no longer land in a
hub's.

Two things follow from there being no provisioning route, and both have to be visible
in the product rather than discovered:

**1. `forbidden` on a hub's first connect means "not provisioned", and the product must
say so.** It is the same wire answer as "you are not a member", and it always will be —
`devices.ts` answers `forbidden` for an unknown `repoId` precisely so that a caller
cannot enumerate which repository ids this server knows about. What makes the
translation safe for a hub specifically is that a hub id is minted locally and never
typed by a human, so "you fat-fingered the id" is not one of the readings. The client
maps it to a named state that spells out this `INSERT` (`HUB_NOT_PROVISIONED` in
`src/core/cloud/hub-registry-service.ts`). Do not replace that with a generic failure;
it reads as a bug in Staple, and the remedy is an operator action nobody would guess.

**2. The hub id has to reach the second machine out of band, alongside the enrollment
secret.** A replacement machine mints its own hub id on first use, and a machine scoped
to a freshly minted id reads an empty repository — so "restorable after a machine is
lost" would be false however good the rest of the mechanism was. The id is not a secret
and the enrollment secret is, but neither is derivable from anything, and losing either
costs the same recovery. Keep them together.

The hub's log contains only `registration` and `crossLink` operations, which require
**protocol 2**. Consequences worth knowing before you deploy:

- A hub backup is stamped `protocol = 2`, and `POST /backups/{id}/restore` refuses it
  when the request negotiated protocol 1 — otherwise the epoch moves, the pre-restore
  capture is spent, and the device that asked is left on a timeline it cannot hydrate.
- An ordinary workspace backup is still stamped `protocol = 1`, because the stamp is
  the lowest protocol that can REPLAY the backup rather than the ceiling of the Worker
  that took it. A Worker rolled back one version can still restore one.
- `GET /ops` and `GET /snapshot` on a hub refuse a protocol-1 request outright, rather
  than filtering the registry entities out of it. Filtering would advance the cursor
  past operations that were never delivered.

### If a registry operation lands in a WORKSPACE's log

**This recipe is for contamination that happened BEFORE migration `0005` ran, and only
for that.** Since `0005` a repository holds one vocabulary and refuses the other at ingest
([A repository holds one vocabulary](#a-repository-holds-one-vocabulary)): a push of
registry operations into a workspace repository is a `409 conflict` that writes nothing,
and so is a restore of a backup that carries them. No route this Worker serves can put a
`registration` or `crossLink` into a workspace's log any more.

Before `0005` there was no such rule. A `registration` or `crossLink` pushed at a
workspace's `repoId` **was accepted**, and from that moment every protocol-1 client of that
workspace was refused at `/ops` and `/snapshot` with a non-retryable 426. Rows that landed
then are still there after the migration, and the migration does not remove them: it only
classifies the repository. Its backfill calls a log holding both vocabularies
`'workspace'`, because the registry rows are the contamination, so the workspace's own
devices can keep pushing while the rows wait for this recipe. What they cannot do is read:
the 426 on `/ops` and `/snapshot` lasts until the rows are gone.

To find the repositories that need it:

```bash
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --command \
  "SELECT DISTINCT repo_id FROM ops WHERE entity IN ('registration','crossLink')
      AND repo_id IN (SELECT repo_id FROM repos WHERE vocabulary = 'workspace');"
```

A workspace whose log held ONLY registry rows when `0005` ran — a mistyped hub id that
reached a freshly provisioned workspace before its own first push — was classified
`'hub'`, because its log gave the migration nothing else to go on. Its own devices are then
refused with `conflict` on their first push. For that case, run the recipe below and then
step 5.

What made this worth a recipe is that it was **irreversible by the one remedy a user has**.
A restore materialised the fold into the new epoch, so the protocol-2 entity was
re-materialised and survived. Since `0005` a restore refuses a backup carrying the other
vocabulary, or both, before it captures its undo, so a contaminated backup can no longer
put the rows back. It can no longer be restored at all, though, which is why step 4
deletes it.

The remedy is operator-side, and it is surgical rather than a purge.

**Step 0 — check for an in-flight restore, and stop if there is one.**

```bash
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --command \
  "SELECT restore_id, from_epoch, to_epoch, staged_count, status
     FROM restores WHERE repo_id = '<workspace repo id>' AND status = 'staging';"
```

If that returns a row, **do not delete anything yet, and do not delete the `restores` row.**

**That `SELECT` is a fence in name only, and the recipe does not pretend otherwise.** It is a
point-in-time read and nothing in this service locks a repository: `beginRestore` refuses only
while a `status = 'staging'` row already exists, so any device holding a valid credential can
start a restore in the gap between your `SELECT` and your `DELETE`, and the answer you read is
stale the moment you have it. Treat it as information rather than protection — re-run it
immediately before you delete, revoke the device credentials for the duration if the repository
is live (`DELETE /v1/repos/{repoId}/devices/{deviceId}`, which holds until somebody re-connects
with the enrollment secret), and rely on the epoch predicate in step 3, which is the part that
stays correct even if a restore begins mid-recipe.

`stage` resumes from `stagedCount`, a count of the rows in the target epoch above the
restore's `guard_seq`, rather than a per-restore ledger. Two consequences:

- **Deleting the `restores` row alone blocks the next restore.** The staged rows it leaves
  are in the epoch the next restore would fill, so `beginRestore` refuses with `conflict`
  naming that epoch, and changes nothing, until they are gone. (It used to count them as its
  own progress, skip that many entities and commit as though it had staged them all.)
  Abandon a restore the way [Abandoning a restore](#abandoning-a-restore) says.
- **Deleting contaminated `ops` out of a staging epoch wedges the restore permanently.** The
  count drops below what was staged and the next turn resumes after the last entity it
  wrote, so the deleted one is never written again: every poll inserts nothing, `staged`
  never reaches `entityCount`, and `repos.last_seq` climbs unbounded. And because nothing
  writes `'abandoned'`, the wedged row then blocks every future `beginRestore` with
  `conflict`, for ever.

**So: drive the restore to completion first** — call the restore route until it answers
`done` — and only then continue with the steps below. That is the remedy that loses nothing,
**and it is only available while the commit can still apply.** `commitRestore`'s second guard
is `guard_seq`: if any operation landed in `from_epoch` after the restore began, the commit
refuses, and it refuses for good — the intruding row is in neither the backup being restored
nor the pre-restore fold, so nothing can make committing safe later. Nothing gates writes while
a restore stages, either: `POST /ops` has no in-flight check at all, so on a repository with a
live device `done` can be unreachable however many times you poll for it.

**When `done` is unreachable, abandon the restore rather than driving it** — the staged
operations in `to_epoch` and the `restores` row deleted in the same sitting, never the row on
its own ([Abandoning a restore](#abandoning-a-restore)). Stop the writers before you retry or the next
attempt ends the same way: revoking the device credentials is the only fence this service
actually offers. Then take a fresh backup and begin the restore again, which is what the commit
refusal itself tells the caller to do. Abandoning deletes nothing that a device wrote: the
repository stays on `from_epoch` with the concurrent operations intact. What it gives up is the
restore — the state you were rolling back to is reachable again only once the writers are quiet
long enough for one begin-to-commit round to finish.

**Step 1 — capture the rows to a file before deleting anything.** `SELECT *`, not a
four-column projection: a mistyped `repo_id` deletes rows that cannot be reconstructed from
`epoch, seq, entity, entity_id` alone, because `payload`, `actor`, `client_seq`,
`created_at` and `server_ts` are gone with them.

```bash
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --json --command \
  "SELECT * FROM ops
    WHERE repo_id = '<workspace repo id>' AND entity IN ('registration','crossLink')
    ORDER BY epoch, seq;" > contaminated-ops.json
```

Read it and confirm the `repo_id` is the one you meant before going further.

**Step 2 — find the contaminated BACKUPS.** There will usually be several: every restore
auto-creates a `pre-restore` backup, so any repository that has been restored since the
operations landed has captured them.

```bash
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --command \
  "SELECT backup_id, kind, epoch, protocol, created_at
     FROM backups WHERE repo_id = '<workspace repo id>' AND protocol >= 2;"
```

`protocol >= 2` is the marker — `captureBackup` stamps the lowest protocol that can replay
the fold, so a workspace backup carrying a registry entity is the only reason a workspace
repository would have one stamped 2.

**Step 3 — delete the operations, in every epoch a device can read them from:**

```sql
DELETE FROM ops
 WHERE repo_id = '<workspace repo id>'
   AND entity IN ('registration', 'crossLink')
   AND epoch <= (SELECT epoch FROM repos WHERE repo_id = '<workspace repo id>');
```

**The epoch predicate is what keeps this delete out of an epoch a restore is filling**, and it
is not a belt-and-braces addition to step 0 — it is the part that holds when step 0's read went
stale. `repos.epoch` is the live epoch and a restore stages into `repo.epoch + 1`, so
`epoch <= (SELECT epoch …)` covers every epoch a device can read and excludes exactly the one
under construction. Without it the delete punches a hole in `stagedCount`, a count of the
target epoch rather than a per-restore ledger, while `stage` resumes past the entities it has
written — so the deleted position is never written again, `staged` never reaches
`entity_count`, `commitRestore` is therefore never reached at all, and the
`status = 'staging'` row that survives answers every future `beginRestore` with `conflict`.
One `DELETE` run at the wrong moment is a repository that can never be restored again.

Contamination inside a staging epoch is not left behind by excluding it: those rows are
materialised from the backup, so they become reachable only if that restore commits, and once
it has, `repos.epoch` has moved and running this same statement again removes them.

**Step 3b — clear the repository's fold checkpoint**, in the same sitting:

```sql
DELETE FROM fold_versions WHERE repo_id = '<workspace repo id>';
DELETE FROM fold_marks WHERE repo_id = '<workspace repo id>';
```

The checkpoint was folded from the rows step 3 removed: it still holds the registry
entities, and its marks still say the fold holds registry kinds, which is what
`GET /snapshot` answers a protocol-1 device's 426 from. Cleared, it is rebuilt from `ops` as
devices sync ([The fold checkpoint](#the-fold-checkpoint)).

`seq` gaps are legal and expected — a slot reserved for a deduplicated operation already
goes unused, and `WHERE seq > cursor` is gap-tolerant by construction — so removing rows
does not disturb cursors, and `repos.last_seq` is deliberately left alone so no `seq` is
ever reused. Devices that had already applied the operations are unaffected: they are the
only clients that could read them, and a protocol-2 client tolerates their absence.

**Step 4 — delete every backup step 2 found**, rather than restoring from it:

```sql
DELETE FROM backups WHERE repo_id = '<workspace repo id>' AND backup_id = '<id>';
```

Do this in the same sitting. Since `0005` a restore refuses every one of these with
`conflict` before it touches anything, so none of them can put the rows back, but none of
them can be restored at all either. A backup nobody can restore is clutter that looks like
a rollback point.

Two things to know before you run it. **Some of these will be `kind = 'pre-restore'`, which
is the documented undo for a restore somebody ran.** That undo already stopped working when
`0005` was deployed, and there is no keeping it: step 2 cannot have returned a backup that
predates the contamination. `captureBackup` stamps `protocolForEntities` over the fold it
captured, and a fold holding no registry entity stamps `1`, so `protocol >= 2` selects
exactly the backups that carry the rows. Every one of them was captured after the operations
landed. So the price is explicit: any restore whose `pre-restore` undo appears in step 2's
list is not reversible. Note each `created_at` and tell whoever ran that restore. The
backups worth keeping are the ones step 2 does NOT return — the protocol-1 captures from before
the contamination, which this recipe leaves untouched and which are what a rollback should
use. And this bypasses `DELETE /backups/{id}`'s in-flight
guard, which is another reason step 0 has to be settled first: deleting the backup a staging
restore is reading makes the next `stage` fail with `not_found` and leaves the restore wedged
exactly as above.

**Step 5 — confirm the repository's vocabulary.** After step 3 the log holds only workspace
entities, and `repos.vocabulary` must say so:

```bash
npx wrangler d1 execute staple-sync-dev --remote -c wrangler.local.toml --command \
  "SELECT vocabulary FROM repos WHERE repo_id = '<workspace repo id>';"
```

`'workspace'` is the usual answer, because `0005` classified a log holding both
vocabularies that way. If it says `'hub'`, the log held nothing but the contamination when
the migration ran, and the workspace's own devices are being refused on every push. Correct
it by hand. This is the one write to the column this service leaves to an operator:

```sql
UPDATE repos SET vocabulary = 'workspace'
 WHERE repo_id = '<workspace repo id>'
   AND NOT EXISTS (SELECT 1 FROM ops
                    WHERE repo_id = '<workspace repo id>'
                      AND entity IN ('registration', 'crossLink'));
```

The `NOT EXISTS` makes the statement a no-op until step 3 has actually removed the rows, so
a correction run too early changes nothing.

A restore that BEGAN before `0005` and is still staging is caught too. Every stage turn
repeats begin's check, so one staging a contaminated backup into a workspace is refused with
`conflict` on its next turn and stays `staging`. Abandon it
([Abandoning a restore](#abandoning-a-restore)).

Only if the rows cannot be identified is the answer `DELETE /v1/repos/{repoId}` (purge, with
`{ "confirm": "<repo id>" }` as its body, which `staple cloud purge --confirm` sends) and
a re-provision from a device that still holds the data. That is the outcome this recipe
exists to avoid; "no remedy short of a purge" with no documented purge is the difference
between an incident and a dead repository.

### Abandoning a restore

There is no abandon route, and `status = 'abandoned'` exists in the schema but nothing writes
it or honours it. To give up on a restore that cannot reach `done`, delete its staged
operations and its `restores` row in the same sitting — never the row on its own:

```sql
DELETE FROM ops WHERE repo_id = '<repo id>' AND epoch = <to_epoch>;
DELETE FROM restores WHERE repo_id = '<repo id>' AND restore_id = '<restore id>';
```

Deleting only the row leaves the staged operations in the epoch the next restore would fill,
and `beginRestore` refuses with `conflict` until they are gone. The fold checkpoint of that
epoch may still hold rows folded from them; the next `beginRestore` clears those itself,
because an epoch with no operations has nothing for them to describe.

### Never

No `wrangler delete`, no `wrangler d1 delete`, no destructive subcommand against any
Cloudflare resource — not to clean up, not to retry a failed create.

---

## Migration numbering

Worker migrations are `0001`, `0002`, … and are numbered **independently of the
workspace SQLite migrations** in `src/core/migrations/workspace`, which are heading for
`010`. They describe two different databases. Do not number the next Worker migration
`010` to "line up" with the workspace series; there is nothing to line up with.

---

## Secret redaction

Workers Logs documents **no** redaction mechanism. The platform's only redaction
guarantee — `REDACTED` for header names containing `auth`, `key`, `secret`, `token`,
`jwt` or `cookie` — applies to Tail Worker events, not to anything you `console.log`
yourself. So redaction here is by construction:

1. `src/log.ts` is the only file that may call `console.*`. Its `LogFields` type is a
   closed record of primitives — no spread, no rest parameter, no `unknown` — so a
   credential cannot be logged because there is no parameter it would fit in.
2. Credentials are accepted **only** from the `Authorization` header, never from a URL
   or query parameter. The invocation log's message is `<Method> <URL>`.
3. `invocation_logs = false` in `wrangler.toml`.
4. Correlation uses a 4-byte fingerprint of the SHA-256 already computed for the lookup
   — never a prefix of the token. "The first few characters" is a real disclosure.
5. Error paths log only the error's **class name**. A D1 failure can echo the failing
   statement; every statement here is parameterised and the credential lookup binds a
   digest, so a dump would expose only a hash — which is not a reason to emit one.

Both halves are gated: `npm run lint:logs` is the static check, and
`test/redaction.test.ts` spies on the real console during real authenticated requests.

---

## Packaging

`worker/` **cannot** reach the published `staple-cli` tarball, and this is structural
rather than a matter of remembering. `scripts/build-package.ts` deletes `dist-package/`,
then writes into it only (a) one esbuild bundle whose single entrypoint is
`src/package/staple.ts`, (b) the Vite UI assets, and (c) README, LICENSE and notices.
The generated `package.json` has an explicit `files` allowlist, and `verifyNoSourceLeaks()`
throws if anything unexpected appears in the output directory.

Verified empirically: `npm run pack:package` produces an 11-file tarball containing
`staple.mjs`, `assets/`, `package.json`, `README.md`, `LICENSE` and
`THIRD-PARTY-NOTICES.md`, and nothing matching `worker`, `wrangler`, `node_modules` or
`*.test.*`.

---

## Testing

```bash
npm test              # from worker/
npm run test:worker   # from the repository root — delegates in here
```

Root `npm test` neither runs these tests nor is affected by them: the root
`vitest.config.ts` excludes `worker/**`.

**Why two runners.** `@cloudflare/vitest-plugin` (and its predecessor
`@cloudflare/vitest-pool-workers`) require vitest 4.1+. The repository root pins vitest 3
across 173 test files. Dragging that suite through a major-version upgrade to satisfy a
directory that did not exist last week is the wrong trade, so `worker/` carries its own
dependency tree.

**Why `--legacy-peer-deps`.** npm 10.9.7 fails with `Cannot read properties of null
(reading 'edgesOut')` while resolving this peer graph — an npm bug, not a broken
dependency set. The flag installs the intended tree (vitest 4.1.11,
`@cloudflare/vitest-plugin` 1.1.4, wrangler 4.129.0).

**There is no `isolatedStorage` option** in `@cloudflare/vitest-plugin@1.x`. The key
appears in older `vitest-pool-workers` documentation and is **silently ignored** by this
version rather than rejected. Setting it and trusting it produced exactly the failure
you would expect — sequence numbers accumulating across tests, every test passing alone
and the suite failing as a whole. `test/setup.ts` truncates in a global `beforeEach`
instead.

**Never run `npm install` at the repository root.** Its `node_modules` is a symlink
shared with other worktrees and other sessions; installing there corrupts them. Inside
`worker/` it is fine and expected.
