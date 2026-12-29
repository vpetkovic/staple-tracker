# Cloud sync

Optional, repository-scoped synchronization so two machines share one Staple
workspace and coordinate agent claims. Local SQLite stays the working database:
every read and every write a command performs still goes to `.staple/staple.db`,
and sync moves *operations* between that file and a sync service out of band.
The same code in `worker/` runs as a Cloudflare Worker with D1 and R2 or as
a [self-hosted Node server](../docs/self-hosting.md) with SQLite and local
files or S3. The shared protocol and fold rules below apply to both. Nothing on this page changes
what a command does when it is not asked to sync.

This page describes the shipped behaviour: the journal seam, the operation
envelope, identity, the service, connect, manual and automatic sync, conflicts,
leases, backup and restore, and the hub registry. Most rules name the test that
pins them.

## In brief

- **What it is.** Each device keeps its own database and journals every change as an
  operation. The service puts every operation in one order (the log); each device
  pushes its own and applies everyone else's in that order. No database file ever
  travels.
- **Off until you turn it on.** A workspace that has never been connected makes no
  network call at all ([the network rule](#the-network-rule--and-the-test-that-proves-it)).
- **Turning it on.** `staple cloud connect --endpoint <url> --token <secret>` shows what
  it is about to do and connects once you agree; `staple cloud sync` then synchronizes
  (the first run uploads what the workspace already holds, or hydrates a fresh clone).
  `staple cloud connect --all` and `staple cloud sync --all` do the same for every
  workspace the hub knows. `staple cloud status` reports where things stand without a
  request.
- **Three separate consents.** Connecting leaves sync manual. `staple cloud auto on`
  lets this device sync by itself; `staple cloud backup enable` lets it keep backups.
  Each is per device and revocable alone ([Three consents](#three-consents)). Publishing
  the hub registry (`staple hub registry publish --enable`) is a fourth.
- **Conflicts are kept, never guessed.** Two devices setting one field to different
  values produce a record with both sides; `staple cloud conflicts` lists them and
  `staple cloud resolve` settles one. Nothing is last-write-wins.
- **Claims.** A plain `checkout` is local to this database (`scope: "local"`).
  `staple cloud lease acquire` takes a fenced server lease that is exclusive across
  devices (`scope: "lease"`).
- **Recovery.** `staple cloud backup create` and `staple cloud restore` put the
  repository back to a point in time; every device follows. `staple cloud disconnect`
  is local; `staple cloud purge` destroys the remote copy and is separately named.
- **Not encrypted end to end.** Whoever operates either service can read
  everything you sync ([Trust boundaries](#trust-boundaries)).

## The support boundary

What this page promises holds for a fleet inside these three lines, and is not promised
outside them:

- **Upgrade the service first.** The release workflow verifies the configured
  Cloudflare deployment and publishes the Node image. Operators of other
  deployments must upgrade their own service before clients use new features.
  Both use the same additive migrations and keep `PROTOCOL_MIN = 1`. Workspace sync
  can negotiate below `CLIENT_PROTOCOL` (currently 7) when the service folds changes
  compatibly and every pending operation fits. See [Protocol evolution](#protocol-evolution).
- **Every device runs a build that understands workspace schema 40.** The rules on this page
  that name an older build describe what the current build does when it meets data one
  wrote, and are kept and tested as they stand; nothing further is promised for a fleet that
  still runs one.
- **A backup whose entities carry no place in the log is not guaranteed to restore
  identically.** It restores, but a service that did not record each entity's place in the log
  (`claimSeq`) nor its create's time and actor could not put them in the backup, so what a
  restore of it stages can differ from what the devices that followed the old log held, in
  the order of claims and vocabulary entries above all. A backup captured by a service that
  records them restores as this page describes.

Inside those lines, every synchronized value a device holds is a function of the log, and of
the snapshot it hydrated from — never something the device chose locally and kept past the
acknowledgement: an order, a stand-in, a time, an author.

## Two invariants the rest of the page serves

**A workspace that has not been connected makes no Staple-owned network call.**
Not on install, not on `init`, not on `open`, not on CLI startup, not on an MCP
tool call, not on UI startup. No telemetry, no unconsented update check, no
discovery probe, no crash report, no silent "is a newer version available".
Every outbound feature — sync, budget live polling, and update checks — is off
by default behind its own explicit consent, and
[the network rule](#the-network-rule--and-the-test-that-proves-it) specifies the
test that says so.

**Connect, automatic sync and backup are three separate consents.** Storing a
credential does not start synchronizing. Synchronizing does not start backing up.
Each is a distinct explicit decision, each writes its own state, and each is
revocable without the other two. See [Three consents](#three-consents).

Everything else here — the envelope, the ordering, the tombstones, the leases —
exists to make those two survivable rather than aspirational.

## Identity is the UUID, never the identifier

`issues.id` is a `randomUUID()` and is the **sync identity of an issue**. It is
generated locally, never reissued, and is the only thing an operation names.

`issues.identifier` (`STA-42`) is a **display allocation**, and it is the single
hardest value in the schema to replicate. It comes from `meta.next_issue_number`,
a per-database counter consumed by an atomic `INSERT … ON CONFLICT DO UPDATE …
RETURNING`, and it carries a `UNIQUE` index. Two devices creating issues offline
both mint `STA-250`. Last-writer-wins on that column loses an issue.

**The counter is local; the log is the allocator.** `meta.next_issue_number` never
synchronizes: it is each database's own allocator, and `staple new` makes no network
call, so creating offline keeps working and two devices can mint the same number. What
settles them is the one order every device agrees on — the log — by the rule in
[Identifiers and other unique values](#identifiers-and-other-unique-values): the earlier
claim keeps the number, and the device that made the later claim renumbers its own issue.

Two alternatives do not exist, on purpose: a server-side allocator (the push response
carrying a canonical number) and per-device number ranges. The allocator needs a counter on the
Worker, a push response that changes shape and a renumber-on-acceptance path on every
client; ranges need a round trip before the first offline create. The log already orders
every claim for every device, and a `renumber` already travels, so settling by log order
needs neither: no new server state, no change to the wire.

### Identifiers and other unique values

An identifier is one of five values a workspace database holds `UNIQUE`: an issue's
identifier, its retry key (`idempotency_key`), a live external origin (`origin_kind`,
`origin_id` on an open issue), a comment's retry key within its issue, and a project's
slug. Each can be claimed on two devices that have not heard from each other — both mint
`STA-5`, both create a project called `web`, both import the same GitHub issue — and a
receiver cannot write the second claim as it arrived. The code is
`src/core/cloud/claims.ts` and the applier (`src/core/cloud/apply.ts`).

**The earlier claim in the log keeps the value, and the later claim's own device settles
it.** On a device applying an operation, whoever holds the value made its claim either

- **before this operation in the log** — another device's, or this device's own and
  already sent. The arriving claim is the later one: it is applied with a stand-in (an
  issue as `STA-5+<seq>`, a project as `web-2`, a retry key or origin cleared) and nothing is
  dropped. **An issue's stand-in is the claim's place in the log**: `<number>+<seq>`, the seq
  of the write that claimed the number — read from the operation on the tail and from the
  fold's record of that write when hydrating — so it is the same identifier, naming the same
  issue, on every device, and no other claim can be given it. A counter of each device's own
  gave `+2` on a device that had passed `+1` before and `+1` on one that joined afterwards,
  and `comment STA-5+1` reached different issues on the two
  (`test/cloud-stand-in-determinism.test.ts`). A claim with no place in the log yet — this
  device's own, unsent — is on this device alone and takes the first free suffix. For an identifier the stand-in is also recorded as an `identifier` conflict,
  so it is on the record until it is settled; or
- **after it** — this device's own claim, not yet sent, or sent and given a later seq.
  The holder is the later claim: it takes the stand-in, and because it is this device's,
  this device owes the repository the settlement.

Only the device that made a later claim ever settles it, so exactly one device does, with
an ordinary operation journaled in the same transaction as the page that revealed the
collision and sent in the same sync: a `renumber` to a number its own allocator has
never handed out, with a system comment on the issue saying what moved and why; a slug
`update`; an `update` clearing the retry key or the origin. Every other device applies it
like any operation, the stand-in's record is closed when it arrives, and a device that
hydrates afterwards reads the settled value from the fold. **Nobody is asked to resolve
anything and no conflict stays open.** A settlement can itself collide with a number a
third device minted meanwhile; that is a fresh claim, settled the same way.

- **A `renumber` a person decides is a decision**, and moves whoever holds its target
  aside: it is how a conflict resolution swaps two numbers. When the issue moved aside is
  this device's own, this device settles where it goes. **A settlement's `renumber` is a
  claim** on the number it chose (written by `staple`, `settleOne`): the earlier claim in
  the log keeps that number too, and a settlement that loses it is settled again by its
  device. As a decision, a settlement queued before a restore and sent into the new epoch
  took its number from the issue the new epoch had given it to, on every device reading the
  tail and on none hydrating; and the conflict screen does not read one as an edit, which
  left a record open that nothing closed.
- **A snapshot read decides by the log's order, not by what this device holds.** A value
  held here by an entity the read has not placed yet — and not this device's own later claim
  — was written by an operation the epoch does not hold (a settlement or decision a restore
  rewound) or placed by an older applier: it is moved aside, and the entity the log gives it
  to takes it (`heldAheadOfRead`, `apply.ts`). An issue the read placed earlier keeps a number
  a later one in the read asks for, and the later one takes a stand-in on the record — as on
  a device hydrating fresh — and, when it is this device's own, **its settlement is owed
  again**: the epoch holds none — a restore rewound the one it sent — and every device holds
  the stand-in until it arrives (`laterClaimInRead`). A row nothing ever journaled or applied
  is this workspace's own and keeps its values, as before.
- **This device's own operation coming back on the next pull is a claim like any
  other.** It can still carry an identifier the device has since given up, and applying
  it as written would take the number back from the issue every other device gave it to;
  the earlier claim keeps it.
- **A hydrating device applies competing claims in log order.** The snapshot is paged
  by entity key, which is a function of the UUIDs, so the fold carries where each claim
  sits — the seq of the entity's create (`createdSeq`) and of each later field write
  (`fieldWrites[…].seq`) — and the device orders issues and projects by it before
  applying; milestones too, by their membership's last write, because an issue is in one
  milestone at most and two lists naming it leave it in the one the log wrote last
  (`test/cloud-milestone-concurrent-membership.test.ts`). A device hydrating from a Worker too old to say applies them in key order,
  and is put right when the later claim's settlement arrives: a number freed is given
  back to the issue whose open record asks for it.
- **A device on a build that does not settle claims** degrades to the older behaviour: its
  later claim stays on a stand-in on the other devices, with an
  open identifier conflict that resolution settles as it always could. As a receiver it
  applies a settlement but leaves the stand-in's record open (reported as "1
  unresolved conflict" about an issue every device agrees on); its first sync on this
  build closes every identifier record whose issue has moved off its stand-in since.
- **One record's own number, written on two devices, is the last write in the log.** An
  idea promoted on two devices offline takes a number on each ([plan](plan.md#idea-numbers-their-own-counter-and-no-ticket-number-until-promotion)):
  two `update`s of one field of one issue. The service's fold keeps the later, so every device
  does too: a device whose own write of that identifier sits later in the log than the arriving
  one keeps its value and lets the arriving one name nothing (it displaces no holder), and
  otherwise the arriving one is applied like any claim, moving the record and freeing the
  number it held for whoever waits on it. The conflict screen does not read such an `update`
  as an edit, and keeps its place in the log (`seq`) on what it passes on, so it is decided
  by order and never left open for a person (`test/cloud-plan-promotion-identity.test.ts`).
- **A settled number keeps every allocator clear of it.** It reaches the other devices as
  a renumber of an issue they already hold, so the applier advances the local allocator
  on that path exactly as it does for a create — without it, the next `staple new` on a
  receiving device would mint the settled number again.

**An identifier that moved keeps resolving.** Every change of an existing issue's
identifier — a settlement, a stand-in, a resolution, a joining workspace yielding a
number — is recorded in the workspace (`src/core/identifier-moves.ts`, device-local
`meta` rows, never synchronized) and the old identifier resolves to the issue it meant
whenever no issue holds it now: a `STA-5+1` copied into a handoff still finds its issue
after it is settled at `STA-9`. An identifier another issue holds now means that issue.
A stand-in itself resolves too, although a `+` is not in the `PREFIX-N`
grammar, locally and through the hub from any directory. And this machine's hub
cross-links, which name issues by identifier, follow each move made before the link
was ([The hub registry](#the-hub-is-a-repository-and-that-is-the-whole-mechanism)).

Three things keep that true for good. A link made through an old identifier or a
stand-in (`staple link STA-5+1 OTH-3`) is stored under the identifier the issue holds
*now*: stored as typed, it named no issue anybody keys on, so the issue read as having
no cross blocker. A stand-in is never handed out twice: its suffix is a seq no other claim
has, and a `+n` an issue has held and moved off stays that issue's — a suffix that would
reuse one (a local stand-in) takes the next free one instead of inheriting the old one's links. And a search whose text is
exactly an old identifier (`staple ls -q STA-5`, `list_tasks` with `q`) finds the issue
it meant as well as whichever issue holds that number now. Stored identifiers are only a
hub concern: relations, the plan and milestone membership store issue UUIDs
(`test/cloud-hub-links-follow.test.ts`, "a hub link made through a stand-in").

**The other unique values settle the same way, and only a claim is a claim.** For a live
external origin, the claim is the write that makes the issue a live holder — its create,
a change of its origin, or a reopen from done or cancelled. A move between two open
statuses is not: taken for one, the earlier holder's backlog-to-todo beat a later import
elsewhere, and both gave the origin up. A reopen says so in its own operation (`reopens`):
inferred from the device's own outbox, a reopen of an issue another device had closed was
not counted, and the devices never agreed who held the origin
(`test/cloud-unique-claims.test.ts`).

**"Live" has one definition: a status other than `done` and `cancelled`**
(`ORIGIN_RELEASING_STATUSES`, `holdsLiveOrigin` in `src/core/types.ts`). It is the one the
unique index `issues_live_origin_uq` enforces in every database, and the settlement, a
reopen, the seed and the service's fold all read it. A reopen once read the status
CATEGORY instead, so an issue in a custom cancelled-category status (`wontfix`) still held
its origin by the index, moving it out counted as a later claim, and it and a later import
both gave the origin up on every device. A category cannot be the definition without a
migration — a partial index cannot read the statuses table — and a migration moves the
schema every operation carries, which every device on an older build refuses
(`schema_ahead`); so `wontfix` holds its origin as the index says
(`test/cloud-live-origin.test.ts`).

**A device hydrating from a snapshot settles by where each claim sits in the log.** The
holder's claim is the last write of its origin, or its last reopen, else its create —
read from the snapshot's per-field provenance, not from this device's outbox, which a fresh
device does not have. The service's fold records a reopen as a write of `reopens` whether
or not the operation said so (`reopensOrigin`, `worker/src/fold.ts`, and the tail fold): a
reopen by an older build does not say so, and without the rule a device hydrating afterwards
would give the origin to whichever issue it applied first, while every device reading the
tail gives it to the earlier claim. A holder that yields this way on a hydrating device is cleared there and
owes nothing — only the device that made a later claim settles it.

**A number that moved under a caller.** A settlement moves this device's issue off a number
another device claimed first, and the number then names that other issue. Something that
learned the number before and uses it after would reach the other issue without knowing.
So:

- **A process that resolved the number once keeps what it resolved.** `staple wait` resolves
  its argument once and waits on that issue by its id, answering with the identifier it
  holds now (and `renumberedWhileWaiting` in `--json`). The UI's open issue is pinned to its
  id once loaded, and its buttons and the palette's commands post the id.
- **The guarantee: within a day of a move, or while any issue that left the number is held, a
  write by that number never lands on an issue other than the one the caller meant, however
  many issues have passed through the number. It is refused instead.** Outside the day, with
  nothing held, the write goes through with the notice below.

  The guard reads **every issue that has left the number on this device** — kept with when
  it left (`identifier_holders:<number>` in `meta`, `formerHolders`), not only the last one,
  and not only this device's own: a number can be left by this device's issue, then held and
  left by another device's, and a write through it by somebody who learned it while the first
  held it must not land on the second. So the guard can fire on a device whose own issues
  never moved. An issue **a restore removed** is one of them ([below](#a-restore-rewinds)): its
  number, and every number it left here before, keep it as a holder that left when it was
  removed, with its title and who had it checked out, because a restore that vacated a number
  without a trace would hand the issue that takes the number next every write meant for the
  removed one — an agent's `done` included — with no notice (`test/cloud-restore-identity.test.ts`,
  and the restoring seeds of `test/cloud-learned-writes.test.ts`). Who is writing proves nothing — the actor is `--agent`, or `$STAPLE_AGENT`, or
  `$USER`, and the step that learned the number and the step that writes need not agree — so
  the rule reads only what those issues say about themselves. The write is refused, naming
  each of them and the issue the number resolves to (identifier, title and id), and nothing
  is written, when any issue that left the number, other than the one it resolves to:
  - is **checked out by any agent, or leased by this device**; or
  - left it **less than a day ago** (`RENUMBER_GUARD_MS`, 24 hours, measured from when this
    device moved it): a day covers the work that learned the number before the move — an
    agent between `checkout` and `done`, a handoff written that morning, a script's
    variable.

  An issue a restore removed refuses **only inside that day**, and the refusal says who had it
  checked out when it went. Nobody is holding it after that: its checkout went with its row,
  and the rewind forgot this device's lease on it and gives the lease back to the service at
  the end of that sync — or at the next sync, if the service could not be reached
  (`forgetRemovedIssueLease`, `sync_lease_releases_owed` in `meta`). A release by its **id** —
  `release`, MCP `release_task`, `cloud lease release` — has nothing left to give back, and
  says what the restore removed and when instead of failing; any other write by its id is
  `not_found` with the same sentence.

  Every write a number can reach is covered: `done`, `cancel`, `status`, `release`,
  `checkout`, comments, documents, blockers, gates and approvals, a child's parent, the plan,
  milestones, a project filing, a hub cross-link (`link`, MCP `cross_link`, both ends) and the
  lease verbs (`WorkspaceStore.requireTarget` and `writeTarget`, `Hub.validateCrossLink`,
  `leasedIssue` in `cloud/lease.ts`). The write goes through when the caller names the issue
  by its **id**, which no renumber changes — for a link, `<slug>:<id>` — or **acknowledges the
  move**: `--ack-renumber` on the CLI, `acknowledgeRenumber: true` on an MCP write, where it
  holds for that call alone, across its awaits (`AsyncLocalStorage`). It then goes to the
  issue the number resolves to now, with the notice below. `done`, `cancel`, `status` and
  `release` take `--agent` as `checkout` does.

  **The page writes by id, so it never meets the guard.** Every row it shows carries its id,
  and every write it makes — a comment, a document restore, the plan and a milestone's
  members, a gate's children, a new task's parent and relations — names the id of the row the
  reader acted on; a number typed or pasted is looked up among the rows it holds, and a task
  in another workspace is `<slug>:<id>` (`src/ui/app/src/lib/write-ref.ts`).
  `test/cloud-learned-writes.test.ts` holds the guarantee over 20 seeded runs of three devices
  and a peer on an older build creating, synchronizing, losing push answers, moving numbers and
  writing through numbers they learned.
- **Anything else by that number is answered with what happened**: "TRA-2 was renumbered here
  at `<time>`; your earlier TRA-2 is now TRA-4, and TRA-2 now names another issue." For a
  number a restore emptied: "TRA-2's earlier issue "A's task" (`<id>`) was removed by a restore
  here at `<time>`; TRA-2 now names "B's issue" (`<id>`)." — with `nowIdentifier: null`,
  `removedByRestore` and `nowNames` in the record. On a read, an acknowledged write and a
  write after the window alike: on the CLI's stdout, as `renumbered` in its `--json`, and on
  MCP in the tool result itself (a text block, and `renumbered` on an object result), never
  on stderr alone (`RenumberNotice` in `identifier-moves.ts`,
  `test/cloud-restore-removed-holder.test.ts`).

A settlement comment is worded to be true on every device, however many created the number:
the repository keeps the one created first, every other is renumbered by the device that
created it, and a reference made before the move on the device where the issue was created
means this issue. `staple hub unlink` accepts an old number or a stand-in as `link` does, and
a published link naming a stand-in this machine cannot place is skipped for that reason
(`test/cloud-renumber-holders.test.ts`, `test/cloud-hub-links-follow.test.ts`).

### The prefix is the repository's; the slug is the machine's

**The prefix synchronizes, once, at join.** It is in every identifier, so a repository
whose devices numbered issues under two prefixes holds two namespaces: `TRA-4` on one
machine and `STA-4` on another are different issues, and nothing in the identifier
rules above compares across them. Two prefixes are what you get by default, because a
prefix is derived from the directory a clone was initialised in — `tracker/` is `TRA`,
`staple-tracker/` is `STA`. The code is `src/core/cloud/repository-prefix.ts`.

- **It travels as a setting**, `setting:repository.prefix`, an entity every build
  already applies. A build from before this one stores it as a setting key it has no
  definition for, which preserves it unread: such a build reads the declaration in its ordered tail and in a snapshot, applies both pages, and ends with its
  cursor at the head. It rides the snapshot like any setting.
- **The first device to seed declares its own prefix.** A device seeding a repository
  that has issues but no declaration — one from before this — declares the prefix most of
  those issues carry. It is never declared again.
- **A joining workspace takes it**, inside its seed: the workspace is re-stamped, and each
  issue it numbered before joining is renumbered into the repository's namespace above
  every number the repository uses, through the same identifier-move machinery as any
  renumber — the old identifier resolves here, this machine's hub cross-links follow, a
  system comment on the issue says what happened, and the seed report and the sync output
  list every one. A fresh clone that numbered nothing just takes the prefix, and nothing
  is said: no identifier anybody has seen changed.
- **Refused, before anything is written, when another workspace on this machine holds
  it.** A prefix names one workspace per machine — it is how an identifier typed anywhere
  on the machine finds its workspace — and no verb renames a prefix. The refusal names the
  other workspace and the one real way out, `staple hub unregister <slug>`, which releases
  the prefix and leaves that workspace's files untouched.
- **The hub row it re-stamps is its own by the gate `Hub.register` uses.** A hub row with
  no path — an adopted registry's, for a repository this machine has not got — takes its
  identity only from the `repository_id` the hub recorded, so sharing this workspace's slug
  does not make it this workspace's (`absentRowRefusal` in `src/core/hub.ts`). One that
  records another identity counts as another workspace: holding the repository's prefix,
  it refuses the join as above, naming its identity; holding another, it is left as it was
  and the workspace joins (`test/cloud-repository-prefix.test.ts`).
- **After that it never changes.** Nothing re-stamps a workspace later, because its
  prefix is in every identifier it has printed. A workspace whose prefix and its
  repository's disagree — one that joined on a build that did not take it, or raced
  another first device — is reported by `staple doctor` (`repository-prefix`), with both
  prefixes, not silently repointed.

**The slug does not synchronize.** It is this machine's name for a directory, unique only
among this machine's workspaces (`hub.workspaces.slug`), and derived from the directory
name, so two machines holding one repository routinely call it different things. The
[hub registry](#the-hub-registry-is-a-set-not-a-map) already treats it as per-machine —
names are create-only there, and "this machine calls it X; the registry calls it Y" is
reported, not overwritten. Synchronizing it would rename a workspace on every other
machine, into a name that can collide with an unrelated workspace there, with no rename
verb to resolve it.

## What synchronizes

### Entity operations

These tables replicate as field-level operations on a single entity, keyed by the
entity's own primary key.

| Table | Key | Fields that travel |
|---|---|---|
| `issues` | `id` | `identifier`, `title`, `normalized_title`, `description`, `status`, `status_version`, `priority`, `parent_id`, `depth`, `assignee`, `created_by`, `labels`, `acceptance_criteria`, `block_parent_until_done`, `unblock_owner`, `unblock_action`, `origin_kind`, `origin_id`, `idempotency_key`, `estimated_seconds`, `kind`, `project_id`, `source`, `gate_state`, `gate_owner`, `gate_requested_by`, `gate_requested_at`, `gate_resolved_by`, `gate_resolved_at`, `gate_released`, `started_at`, `blocked_transition_at`, `completed_at`, `cancelled_at`, `created_at`, `updated_at`, `derived_status`, and the plan fields `plan_maturity`, `plan_horizon_id`, `plan_start`, `plan_target`, `plan_baseline_start`, `plan_baseline_target`, `plan_rank` (workspace migration 020; left out of a create while null, so a task's create is unchanged; new fields on an existing entity, so no protocol change, see [plan](plan.md#storage-twelve-columns-on-issues-three-tables-no-new-entity)), and the [retraction](#retractions) fields `voided_at`, `voided_by`, `void_reason`, `void_root`, `void_prior` (JSON), `scaffold_generation`, `scaffold_promoted` (workspace migration 039; left out of a create while null, for the same reason), and a ticket's flow state `flow_id`, `flow_version_id`, `flow_stage`, `flow_round`, `flow_cap_extra`, `flow_state_version`, `flow_status` (workspace migration 040; left out of a create while all are null, otherwise always written together, and conflicting as one field, see [flows](#flows)) |
| `comments` | `id` | `issue_id`, `author`, `author_type`, `body`, `idempotency_key`, `deleted_at`, `created_at`, and `retracted_by`, `retraction_reason` (workspace migration 039; left out of a create while null, [below](#retractions)) |
| `documents` | `(issue_id, key)` | `current_revision`, `title`, `updated_at` |
| `document_revisions` | `(issue_id, key, revision)` | `body`, `author`, `change_summary`, `created_at`, `instructions` (workspace migration 019), `retracted` (workspace migration 039; named only when true) — immutable once written, except that its number is where the log places it ([below](#conflicts-are-preserved-never-resolved-silently)) |
| `relations` | `(blocker_id, blocked_id, type)` | `created_by`, `created_at` — `relations.id` is a local `AUTOINCREMENT` and does **not** travel |
| `projects` | `id` | `slug`, `name`, `kind`, `source_kind`, `source`, `created_at`, `updated_at` |
| `workspace_statuses` | `id` | `label`, `category`, `sort_order`, `is_builtin` (as `isBuiltin` on a create, below) |
| `workspace_kinds` | `id` | `label`, `sort_order`, `is_builtin` (as `isBuiltin` on a create, below) |
| `milestone_meta` | `issue_id` | `target_date`, `start_date`, `updated_at` — `members_revision` is derived, see below |
| `milestone_criterion_marks` | `(milestone_id, position)` | `criterion`, `verdict`, `evidence`, `revisions`, `note`, `marked_by`, `run_id`, `marked_at` — as the milestone's field `criterion<position>` (a JSON object; null clears it), one field per criterion, so concurrent marks of one criterion are a field conflict and of two criteria are not. No new entity and no protocol change: the service folds a milestone's keys one by one, as it always has ([milestones](milestones.md#goal)). `milestone_id` is the id of the issue whose criterion it is: a ticket's marks travel the same way, as the `milestone` entity under the ticket's id, and write no `milestone_meta` row ([marks on a ticket's criteria](milestones.md#marks-on-a-tickets-criteria)) |
| `plan_links` | `(idea_id, issue_id)` | `linked_by`, `linked_at` — as the idea's `milestone` entity field `planLink.<issue id>` (`{ linkedBy, linkedAt }`; null unlinks), one field per link, the criterion-mark shape: two devices linking different work to one idea both arrive, and linking and unlinking one issue is a field conflict. No new entity and no protocol change ([plan](plan.md#links-and-breakdown-rows-one-synced-field-each)) |
| `attempts` | `id` | `issue_id`, `agent`, `role` (workspace migration 014; a create without it is a `worker` attempt), `opened_by`, `resumes_attempt_id`, `started_at`, `device_id`, `claim_scope`, `claim_fencing_token`, `harness`, `provider_binding`, `estimate_at_start`, `idempotency_key`, `provenance`, `missing` on the create; then only the end: `state`, `outcome`, `end_reason`, `end_detection`, `ended_by`, `ended_at`, `ended_at_source`, always all seven together — protocol 3, see [execution telemetry](execution-telemetry.md#where-it-lives-and-what-synchronizes) |
| `attempt_transitions` | `id` | `attempt_id`, `kind`, `at`, `actor`, `detection`, `reason`, `detail`, `concurrency` — immutable once written, like a document revision; protocol 3 |
| `source_verdicts` | `id` | One immutable [source verdict](#source-verdicts-and-revision-snapshots) per UUID, replicated as a `verdict` create (protocol 6) |
| `flows` | `id` | `scope`, `draft`, `headVersionId`, `protected`, `settings`, `retiredAt`, `createdBy`, `createdAt`, `updatedAt` — the `flow` entity, protocol 7, see [flows](#flows) |
| `flow_versions` | `(flow_id, version_id)` | `number`, `stored`, `author`, `note`, `publishedAt` — the `flowVersion` entity, immutable, protocol 7 |
| `flow_publications` | `id` | `flowId`, `versionId`, `author`, `note`, `publishedAt` — one append-only row for each time a version was put in effect, the `flowPublication` entity, immutable, protocol 7 |
| `flow_proposals` | `id` | `flowId`, `baseVersionId`, `stored`, `note`, `proposedBy`, `createdAt` on the create; then only `decision` — the `flowProposal` entity, protocol 7 |
| `flow_stage_entries` | `id` | One append-only row of a ticket's stage history — the `flowStage` entity, immutable, protocol 7 |
| `flow_records` | `id` | One append-only review, evidence or finding record — the `flowRecord` entity, immutable, protocol 7 |
| `attachments` | `id` | `issue_id`, `filename`, `media_type`, `size`, `sha256`, `author`, `caption`, `byte_sync`, `created_at` — protocol 4. `create` and `delete` only. When `byte_sync` is `inline` the bytes travel inside the create as base64 `bytes`. `attachment_bytes` is not an entity: a `local` file's bytes stay on the device that attached it, and another device can say they are not here |
| `meta` | `key` | **only** rows matching `setting:*` — the repository's prefix travels as one of them, `setting:repository.prefix` ([above](#the-prefix-is-the-repositorys-the-slug-is-the-machines)); `slug` and `prefix` themselves are this workspace's own |

**`derived_status` travels like any other column** (workspace migration 017): it says the
row's status is one derivation wrote, and the schema clears it when anything else moves the
status or the claim, so the clear travels too, as a changed column of that mutation. A
device migrating from 16 backfills it from its own event log, a value no operation in the log
carries; its next sync, once the pull reaches the head, sends each backfilled value as
an `issue` update of that one field, so a device that hydrates afterwards holds it
([semantics](semantics.md#a-parents-status-is-derived-from-its-children)). Two devices that
backfill one row send one value, which is no conflict. The service stores the field as it
stores every field, verbatim, with no rule of its own for it.

<a id="retractions"></a>**A retraction is ordinary fields and an ordinary revision** (workspace
migration 039), so it needs no new entity, no Worker change and no new protocol. A comment is
retracted by `deleted_at`, the soft-delete mark it always had, and `retracted_by` and
`retraction_reason` say who and why. A document is retracted while its head revision has
`retracted` set. A record is voided by `voided_at`, and `voided_by`, `void_reason`, `void_root`
and `void_prior` describe that void. Everything a restore needs is in these columns and in the
revisions, because a device that joined from a snapshot has no events. Neither the client nor the
service compares `retracted` when identifying a revision. Both compare `instructions`.

A comment a gate decision wrote cannot be retracted, since that would leave the decision
standing without its words, and every device has to know which those are. The gate's columns
name only the newest decision and its events stay where it was made, so the comment says it
itself: its `idempotency_key` is `gate-decision:<uuid>`, a prefix no caller may post under. A
comment from before the key says nothing. The device that decided still refuses it, and so does
any device for the decision the gate stands on; elsewhere, on a ticket whose gate columns or
events show it was ever gated, a comment with no key is refused to an agent, and a person is
warned that the decision stands before it is retracted.

The mark and what describes it are **one unit** (`MARKED_UNITS`, `src/core/cloud/apply.ts`),
whole wherever they go. An update that touches any of a void's fields carries all of them, nulls
included, whichever changed: a second void by the same person that sent only its new reason would
land under somebody else's name. A receiver reads a companion that an operation naming the mark
leaves out as null. Two devices that void one record offline hold one conflict, on `voided_at`,
and each keeps its own void whole until it is decided. `cancelled_at`, which a void sets too, is
withheld and settled with it there, and is an ordinary field anywhere else. The record keeps both
sides' companions, and the decision writes back the chosen side's on every device. A comment's
`deleted_at` works the same way. `scaffold_promoted` is a fact of
its own, and is contested on its own.

**`scaffold_generation` only goes up.** It counts how often a scaffold was undone and is part of the
ids of the next one's tasks, so a lower count arriving later writes nothing and is no conflict
(`keepHighestGeneration`, `src/core/cloud/apply.ts`). The service folds the last write, so the
device whose lower write is last in the log states the higher count again once it reads it
(`settleOne`, `claims.ts`), and a device that joins reads what every other holds. A restored
backup's count is taken as it stands.

The event feed keeps no second copy of a retraction: the `comment_added` row is never changed,
and every read of the feed blanks the preview of a comment that is retracted at that moment
(`toEvents`, `src/core/store.ts`), so a restore gives it back.

A restore of a backup taken before the retraction [rewinds](#a-restore-rewinds) it: the epoch's
row does not name these fields, so each device clears them, a unit at a time. A unit with
anything still to be sent stays whole.

`meta` is the one table that cannot take a single classification, so it is an
allowlist and the default is deny. `setting:*` includes keys this build has no
definition for: `unknownSettingKeys()` already preserves them unread, and sync
carries them through unchanged for the same reason — an older device round-tripping
a workspace must not delete a newer device's settings.

**A status or kind's create says whether it is a built-in** (`isBuiltin`). Every device
holds the built-ins from its own migrations, so one removed and added back arrived, on a
device hydrating afterwards, over the built-in it already had — and stayed a built-in there
alone, while the device that did it and every device that read the removal in the tail held
the one added back as the workspace's own. The store sends `isBuiltin: false` on every add,
the seed sends each row's own value (and treats a built-in as implied only while it still
is one), and the applier writes it over the row it holds. A create from a build before this
one says nothing, so the service's fold says `isBuiltin: false` for a status or kind created
after its delete, and so do the tail fold and the test service
(`test/cloud-builtin-readd.test.ts`, and the registry in `test/sync-mutation-convergence.test.ts`).

`projects.source` is **redacted per row, keyed on its sibling column**. When
`source_kind = 'local'` it holds an absolute filesystem path, which discloses the
device's directory layout and, on macOS and Linux, the account name out of
`/Users/<name>`. That value is replaced with `null` on the way out and the local
value is preserved on the way in. When `source_kind = 'github'` it is a public URL
and replicates unchanged. This is the only column-level redaction on the wire,
and it is conditional — stripping it unconditionally would break GitHub-sourced
projects for no privacy gain.

**Attribution is disclosed, deliberately.** `issues.checkout_agent`,
`comments.author` and the `actor` on every event are agent identity strings that
often derive from `$STAPLE_AGENT` or a hostname. They replicate, because sharing
claims and attribution is the entire point of a multi-device tracker — and they
are named here so that nobody discovers later that a machine name travelled.
`comments.body` and `document_revisions.body` are unbounded free text and are the
highest-value content in the database; see [Trust boundaries](#trust-boundaries)
for what that means when it is stored in D1.

`issues.checkout_agent` and `issues.checkout_at` travel, but never as a plain
field write — they are the projection of a lease and are covered by
[Claims](#claims-a-local-checkout-is-not-a-global-lease).

### Ordered collections replicate whole, not row by row

`queue_entries` and `milestone_members` both carry a `rank INTEGER NOT NULL
UNIQUE` (globally unique, and per-milestone unique respectively). Two devices
reordering offline produce colliding ranks that no row-level merge can repair
without inventing an order neither human asked for.

So they do not replicate row by row. Each is one operation carrying the **entire
ordered list of entity ids**, checked against **the base revision it was computed
from**:

- `queue.replace` — payload `{ order: [issueId…], entries: {…} }`, on the singleton
  plan entity
- `milestone.replace` — payload `{ members: [issueId…], entries: {…} }`, on the
  milestone, which the envelope already names in `entityId`

**There is no per-row queue or membership operation.** No `queue.insert`, no
`milestone.addMember` on the wire. Membership changes only ever travel as a whole
replaced list, which is what makes the `UNIQUE` rank constraints unreachable: rank
is never transported, it is recomputed densely from list order inside the same
transaction that applies the list. A concurrent insert on two devices cannot
violate a constraint, because neither device ever sends a rank.

**The base revision is the envelope's `baseVersion`, and is not repeated in the
payload.** It is the entity's version from `sync_entity_versions` — **not**
`meta.queue_revision` or `milestone_meta.members_revision`. Those two are
device-local cache-invalidation and CAS counters for the local editor; they are
derived, they merge as `max()` so the local optimistic-concurrency checks stay
monotonic, and they are bumped on apply like any other local write. Two counters,
deliberately: one is what this database has seen, the other is what the
repository agreed. The existing local editor keeps using the local one and needs
no change ([queue.md](queue.md)).

A `baseRevision` key inside the payload would be a second copy of a number the
envelope already carries for every operation — a second thing that can be wrong,
and one that `screenForConflicts` would additionally have to special-case, since
a payload key on an ordered collection is otherwise a contestable field of that
collection and this one is not. One token, in the one place every operation
already puts it. Likewise `milestoneId`: the envelope's `entityId` is the
milestone, and a payload copy is a second name for it that can disagree.

A `replace` whose `baseVersion` is behind the applied version is a conflict on
the *plan*, recorded whole — both orderings preserved — and never merged. A human
reordered a plan; the machine does not get to average two plans.

**That check is unconditional, and the wording matters.** Field-scoped detection
elsewhere additionally requires the incoming payload to name a field some *local
operation in between* also named, which keeps *"Disjoint field sets are not a
conflict"* true. An ordered collection has no disjoint field sets: it is one
pseudo-field carrying the whole list, so `baseVersion` being behind is already
proof that this device has seen a change to that list which the sender had not.
The extra condition adds nothing here, and reading it off the outbox would cost
the guarantee outright in two ordinary situations — a device holding an order it
*applied* rather than authored has no outbox row and never will, and outbox
compaction routinely prunes the row of a device that did author one. Detection
that expires with housekeeping is not detection. So the comparison stands on the
version alone, on every device, whether or not it can name the operation that
produced the order it is defending.

When it cannot, the conflict record's `localOpId` is `null`. Both orderings are
still retained in full, which is what a human is being asked to choose between;
what is unavailable is only the attribution of the incumbent side. One
consequence follows and is deliberate: a conflict id is derived from the two
operation ids, so a record with an unattributable side has an id no other device
computes. **A resolution therefore settles every open record on that device for
the same `(entity, entityId, field)`**, not only the one whose id it names —
otherwise a decision everyone converged on would leave a device still reporting
an open conflict about a plan that was decided. A closed record keeps its
decision unless a later decision explicitly names that record.

**Who put each entry there, when, and the note they left ride beside the list**, in
`entries`, keyed by issue id: `{ addedBy, addedAt, note }` for every entry of the plan
and of a milestone. Beside it and never inside it, because the order is the contested
value and is compared whole — a note written on one device must not make two identical
orders disagree. A receiver writes each entry's own facts, and an operation that says
nothing about an entry (a conflict resolution, which carries only the order, or a build
from before `entries`) leaves what the receiver already holds for it. Without per-entry facts a note
would never leave the device it was written on, and every device that applied a list would write the
applying operation's actor and time over every entry, so a reorder on one machine would erase
every other machine's record of who queued what (`test/cloud-entry-notes.test.ts`).

**A status or kind added after another is placed there on every device.** A `create`
says nothing about position, and a receiver puts an entry it has never seen at the end.
So an entry added anywhere but the end also journals the whole vocabulary order, as the
`@order` update a reorder sends; an entry added at the end sends none, because the end is
where every receiver already puts it, and an order sent for nothing would contest another
device's concurrent, unrelated reorder. An order is applied as the entries it names, in
its order, then every entry it does not name, in the order they had — which is where an
entry added since the order was written belongs, on the device that wrote the order as on
every other (`test/cloud-vocabulary-lifecycle.test.ts`).

**An entry created again after it was deleted has no place in an earlier order.** An older
build removes and re-adds a status with a delete and a create and no order; a device reading
the log puts the new one at the end, where it puts an entry it has never seen. So the
service's fold forgets an entry's place in the order when a create brings it back
(`forgetPlace`,
`worker/src/fold.ts`, and the tail fold), and a device hydrating from a snapshot that did
not leaves out of the order every entry created after the order's last write
(`withoutStalePlaces`, `hydrate.ts`); an order written after the create names it again, and
places it (`test/cloud-vocabulary-readd-order.test.ts`).

**A create puts its entry last — one this device already holds too.** The rule is the same
on every device: a create of a status or kind puts it after every other entry, whether the
device held it (a built-in, from its migrations) or not; an order written after the create
places it (`applyVocabulary`), because a built-in that stays where its migration put it
lands in one place on a device that held it and in another on a device that joins. A
genuine create only: what a restore stages is not one. **This device's own create coming
back is placed the same way**: where the device put it was its own choice, and without the
rule two devices that each added an entry offline would hold their own first, while every
other device and a fresh one hold them in the log's order
(`test/cloud-vocabulary-concurrent-adds.test.ts`). Nothing a device chose locally outlives
the acknowledgement; an order the device wrote with the create, later in the log, places it
again as it does everywhere. The seed's order accounts for it:
a built-in the seed sends is last on a fresh device, and the seed sends an order when that is
not this device's (`test/cloud-builtin-readd.test.ts`).

**The numbers behind the order are each device's own.** What travels is the order, never
a `sort_order` value, so each device holds numbers of its own making — the store places an
entry at the midpoint of its neighbours, the applier appends at `MAX + 1000` and writes an
order as multiples of 1000, migration 006 put `awaiting_approval` at `in_review + 5` —
and on a mixed fleet the numbers differed while every displayed order matched. Every
reader is relative: `ORDER BY sort_order, id` in the store, the applier, the seed and the
conflict screen; the store's midpoint between two neighbours on this device; `MAX` for
"after the last". None compares a number with another device's, and `sortOrder` on a
status or kind a surface returns is a sort key, not a position. What must hold is that
the store reads the numbers the applier wrote: it memoizes the vocabulary on
`meta.settings_revision`, which the applier and the seed move too, so a store on a synced
database never places an entry by the numbers from before the sync
(`test/cloud-vocabulary-sort-order.test.ts`).

### Events are re-derived, never transported

`events` does not synchronize. **`events.seq` is a device-local `AUTOINCREMENT`
and must never be used as a sync cursor**, in either direction — it orders one
database's history and nothing else.

Instead, **applying an operation emits the same local event the original mutation
emitted**, with the originating `actor` and a `deviceId` in the payload. The
audit trail converges in content while every device keeps its own monotonic
sequence, so `staple events --follow` keeps working, `--since N` keeps meaning
what it meant, and the UI timeline and timing replay reconstruct from a log whose
ordering is locally coherent. `blockers_resolved` and `children_complete` are
produced locally on apply, not replicated.

**Which events, and when they are dated.** Built for the events the timing replay
reads ([timing semantics](timing-semantics.md#multi-device)): the status-moving
events (`issue_created`, `status_changed`, `checkout`, `claim_stolen`, `release`,
`claim_released_stale`) and `blockers_changed`. A local mutation notes each one it
writes, and the `issue` or `relation` operation it journals carries them as
`originEvents` (kind, actor, payload, instant) — not a column, so the applier
writes nothing from it but the events. They are written **dated at the origin's
instant**, never at the apply: an event dated by the apply would put the
transition at the moment this device synchronized. The device's own operations
coming back are skipped, and a status a conflict withheld narrates nothing. An
operation without `originEvents` narrates only a pristine birth (an
`issue_created` for a create never edited); the rest of what it changed has no
history, and the timing replay reads `replay_unavailable`. A pulled
delete narrates the `blockers_changed` of every dependent that lost a blocker, at
the delete's own time. Attempt transitions were already re-emitted this way, by
their own `at`. The replay orders by that instant, then `seq`, because a
re-emitted event can hold a higher `seq` than a later local one: every reader that replays
history orders by `(created_at, origin_device, origin_seq or seq)` (workspace migration 014),
which every device that holds the same events computes alike, and the UI's issue feed shows
them in that order.

**Retraction events are re-emitted too**: `comment_retracted`, `document_reverted`,
`document_retracted`, `issue_voided`, `idea_unscaffolded` and `retraction_restored`
(`RETRACTION_EVENT_KINDS`, `src/core/journal.ts`), so a consumer on another device learns to drop
what it read. Each rides on the operation of the thing its payload names: a comment's on the
`comment` operation (`commentId`), a document's on the `documentRevision` it wrote (`key`,
`revision`), a record's on its `issue`. A `comment` or `documentRevision` operation carries
`originEvents` only when it has such an event, and its absence means nothing to narrate. A
document's event is about the revision a device holds for the operation: it names the number the
log placed that revision at, on the device that wrote it too, and `document_retracted` is not
written where the log took the retraction for an earlier empty text by the same author, which is
not retracted. An event waits where a conflict withheld what it narrates, the mark or the status
that moved with it: it is kept beside the record (`src/core/cloud/withheld-events.ts`) and
written, dated at its origin, if the conflict is decided for its side.

**Every `issue` and `relation` operation says what it narrates**, an empty list included: a
seed, a heal, a republish after a restore, a vocabulary migration and a settlement narrate
nothing, and no receiver invents a birth or a move for them. Only an operation with no
`originEvents` key, from a build before this one, is narrated from itself, and then only as
the birth of a create never edited since (`createdAt` equal to `updatedAt`). A status
conflict's resolution writes a canonical `status_changed` at the decision, carried on the
`conflict` operation and written by every device that applies it (whatever its own record
says), with `conflictStartedAt`; the replay reads the span it names as the decision
([timing semantics](timing-semantics.md#clarifications-from-building-it)). An operation is
dated at its mutation's instant, the same instant as its rows and events. A rewind narrates each blocker set it changed at the instant the restore committed,
which the service reports on the snapshot (`restoredAt`). No fold keeps `originEvents` as
state, and no field write records it.

**Hooks see other devices' changes.** Because re-emitted events are local rows, `staple
events --follow --exec` fires on every device for a status move or a blocker change another
device made, once per event, with the origin's `deviceId` in the payload. A hook that should
act only on this device's own changes compares it.

**Every event carries a `dedup_key`.** All four stores write events through one
writer, `insertEvent` in `src/core/event-log.ts`, which takes the key from the caller
when it has one (the level-triggered `blockers_resolved` and `children_complete`),
else from the enclosing journal scope: an applied remote operation derives its keys
from the operation id, so a redelivered operation re-derives the same keys and
`INSERT OR IGNORE` absorbs the second write. Re-derivation plus the `sync_applied`
ledger already makes double emission impossible, so this is belt and braces rather
than the primary defence — but an at-least-once transport with an unkeyed event
table is one retry away from a duplicated timeline.

`events` is deliberately not a synchronized table. Transporting it would mean
merging rows across devices into a table whose primary key is a local counter and
whose unique index is a level-triggered wake mechanism. Re-derivation gets the same
converged content for free, because the operation that caused the event is already
being replicated and the event is a pure function of it. (Pinned by the "echo
suppression" tests in `test/journal-seam.test.ts` — an applied operation emits the
event and does **not** journal a new outbound operation.)

## What never leaves the machine

An exhaustive list. Anything not on it and not in the tables above is a bug in
this page, not a judgement call for an implementer.

| Value | Where it lives | Why it stays |
|---|---|---|
| `workspaces.path`, `workspaces.last_seen_at` | `~/.staple/hub.db` | An absolute filesystem path, and an observation this machine made about its own disk. Neither means anything on another machine. Re-resolved by adoption; see [The hub registry](#the-hub-registry-is-a-set-not-a-map). |
| `hub_events`, `registry_optouts`, hub `meta.schema_version` | `~/.staple/hub.db` | `hub_events` is level-triggered and re-derived from the edges. `registry_optouts` is this machine's decision about its own list and is meaningless elsewhere — that is what makes an unregister local. The schema version stays for the same reason the workspace one does, one row above. |
| `attempt_presence` | `~/.staple/hub.db` | The index of attempts this machine started, one indexed query for a transition's machine-wide counts. A cache of the workspace rows, written after they commit and outside the journal seam; meaningless on another machine ([execution telemetry](execution-telemetry.md#concurrency-context)). |
| `limit_windows`, `budget_samples`, `budget_forgotten` | `~/.staple/hub.db` | A provider subscription belongs to an account, and an account spans every repository on the machine. Sending samples through a repository log would copy one person's usage to every repository they connect and to everyone else connected to them. A second machine on the same account therefore sees none of this one's samples ([execution telemetry](execution-telemetry.md)). |
| `thread_collections`, `thread_items` | `~/.staple/hub.db` | What each conversation on this machine follows: an opaque key scoped to the workspace, the local user and this host, a digest of the host's conversation identity, stable item ids and read positions (hub migration 009, `src/core/thread-selections.ts`). Thread membership is deliberately not shared across devices; another machine reopens a list from explicit references. |
| `meta.next_issue_number` | workspace db | Per-database counter; see [Identity](#identity-is-the-uuid-never-the-identifier). |
| `meta.settings_revision`, `meta.queue_revision` | workspace db | Derived cache-invalidation and CAS counters. Merged as `max()` so local optimistic concurrency stays monotonic. |
| `meta.schema_version` | workspace db | **Correctness, not privacy.** It describes the format *this binary* understands. Replicating it lets an older build be told it is newer than it is, defeating the `assertNotNewer` upgrade guard that exists precisely because version and file must travel together. |
| `meta` keys outside `setting:*` | workspace db | Default-deny. A local counter added later must not start synchronizing because nobody updated this page. `slug` and `prefix` are among them: the slug is this machine's name, and the repository's prefix travels as a setting, `setting:repository.prefix`, which a joining workspace adopts once ([above](#the-prefix-is-the-repositorys-the-slug-is-the-machines)). `identifier_alias:*`, `identifier_holders:*` and `identifier_moves_pending` are this machine's record of the identifiers it moved; `sync_tail_survey` is a tail read part-way through. |
| `projects.source` where `source_kind = 'local'` | workspace db | An absolute filesystem path; discloses directory layout and the OS account name. Redacted per row, see above. |
| `events` (whole table) | workspace db | Re-derived on apply, see above. |
| `runs`, `run_tickets`, and the goal columns on `runs` | workspace db | An autopilot run is a machine-local driver: which agent on which machine is looping over the work (workspace migrations 015 and 016). Another device sees its effect — the claims, statuses and attempts its tickets produce — never the run. |
| `plan_members` | workspace db | A horizon's derived membership, rebuilt on every device from the plan's synchronized fields and links after each plan write and each pull (workspace migration 020). Sending it would make it an ordered list two devices rewrite, so two offline moves would conflict; see [plan](plan.md#membership-derived-from-the-plan-never-typed-twice). |
| `relations.id` | workspace db | Local `AUTOINCREMENT` surrogate. The natural key is `(blocker_id, blocked_id, type)`, which the `UNIQUE` constraint already declares. |
| `sqlite_sequence` | workspace db | SQLite's own `AUTOINCREMENT` high-water marks. Rebuilt by SQLite. |
| `.staple/snapshots/*.db` | workspace directory | Pre-migration snapshots — full copies of an older database. Replicating one would be catastrophic. |
| `queue_entries.rank`, `milestone_members.rank` | workspace db | Positional, recomputed from list order. |
| Cloud credentials | staple home, OS keychain or `0600` file | See [Trust boundaries](#trust-boundaries). |
| Device id and device token | staple home (`cloud/device-id`) and the credential store | A device identifies itself; it is not a property of the repository. |
| `auto`, `backup`, `registry` consent flags | the connection record, `<home>/cloud/<id>.json` | Per-device by design, see [Three consents](#three-consents). |
| Sync cursors, outbox rows, applied-op ledger | workspace db, sync tables | Local bookkeeping about a shared log; not part of the shared log. |
| Absolute paths, hostnames, usernames | anywhere | Staple never *adds* one to a payload. Text a human typed into a title or a comment body is that human's to control. |

**The connection itself is machine-local.** Credentials and consent flags live in
the staple home, never in `.staple/staple.db` and never in the repository. This is
not tidiness: the workspace database synchronizes, so a credential stored there
would replicate itself to every device, and an `auto` flag stored there would
mean one device enabling automatic sync silently enabled it for everybody — which
is exactly the consent this page promises not to spend on someone's behalf.

## The local sync tables

Sync bookkeeping is **additive**: it lives in its own tables in the workspace
database (the sync parts of workspace migrations 010 to 014; 013 and 014 also add the
replicated attempt records, which are not bookkeeping). The one domain table it touches is `events`,
which gains `origin_device` and `origin_seq` (migration 014) so that every device orders two
events of one issue in the same millisecond alike; events never replicate, so those columns
are this device's own record too. Nothing here replicates — it is this device's record of its relationship to a shared log.

| Table | Key | Holds |
|---|---|---|
| `sync_entity_versions` | `(entity, entity_id)` | `version` — bumped once per journaled mutation, in the same transaction as the domain write. This is the `baseVersion` an envelope carries. |
| `sync_outbox` | `op_id` | `client_seq`, `entity`, `entity_id`, `verb`, `base_version`, `payload`, `actor`, `created_at`, `acknowledged_seq` — `NULL` until the server accepts it |
| `sync_applied` | `op_id` | `seq`, `applied_at` — the deduplication ledger that makes re-delivery a no-op |
| `sync_field_writes` | `(entity, entity_id, field)` | `base_version`, `op_id`, `device_id`, `written_at` — the NEWEST write of one field, whoever made it. Written by the journal seam, by the apply path and by a bootstrap, so a relayed value and an inherited one both have provenance and a create-time default has none. Only the newest is kept, which bounds the table by live entities rather than by history — so nothing time-based prunes it, and detection cannot expire with housekeeping. |
| `sync_tombstones` | `(entity, entity_id)` | `deleted_at`, `device_id`, `op_id` |
| `sync_conflicts` | `id` | `entity`, `entity_id`, `field`, `base_value`, `local_value`, `remote_value`, `local_op_id`, `remote_op_id`, `local_device_id`, `remote_device_id`, `local_at`, `remote_at`, `detected_at`, `resolved_at`, `resolved_by`, `resolution`, `decided_seq` — the log position of the decision the record holds, including when it named a different record for the same field |
| `sync_leases` | `entity_id` | `fencing_token`, `holder`, `device_id`, `server_expires_at`, `acquired_at`, `renewed_at` |
| `sync_devices` | `device_id` | `label`, `last_seen_at`, `revoked_at` — a read cache of the server's device list, never authoritative |
| `sync_state` | single row | `repository_id`, `epoch`, `cursor`, `head_seq`, `last_sync_at`, `bootstrap_cursor`, `client_seq_high_water`, `origin_host` ([below](#a-copied-home-is-not-a-second-device)), and `head_reached_cursor` / `head_reached_at` — the cursor at which the last pull reached the head of the log, read as "the cursor has not moved since" by the stored orphan end ([execution telemetry](execution-telemetry.md#orphaned-attempts-are-closed-at-read-time)) |

One piece of sync bookkeeping is deliberately not a table: the record that a
database has [seeded](#a-workspaces-history-reaches-the-service-when-it-first-synchronizes)
its repository is a device-local `meta` row, `sync_seed`, because a table would be a
migration and a migration moves the `schema` every operation carries.

The entity version lives in a side table rather than as a `version` column on
each synchronized table for one reason: it is sync metadata, not domain state,
and putting it beside the domain rows would make every existing schema-equivalence
and fixture test negotiate a change that has nothing to do with what an issue is.

### `client_seq_high_water` is allocated, never derived

`sync_state.client_seq_high_water` is a persisted monotonic counter, bumped on
allocation inside the same transaction as the domain write and the outbox row.
`sync_outbox.client_seq` is the per-row record of what was allocated. The two are
not the same thing, and the counter is **never** recomputed from the outbox.

**Deriving the next `clientSeq` from `MAX(sync_outbox.client_seq)` is forbidden.**
It is the obvious optimization — the value is right there, and the extra column
looks redundant — and it silently destroys data twice over:

- **Outbox compaction rewinds it.** Pruning acknowledged rows is a routine,
  correct operation, and it drops exactly the rows the maximum was reading. The
  counter restarts, the device re-mints operation ids the server already holds,
  the server deduplicates them and returns each original `seq`, and the client
  marks genuinely new work as acknowledged. The write is gone, no error is raised
  anywhere, and the two databases disagree from then on.
- **Re-bootstrap rewinds it.** A device that hydrates after a restore starts with
  an empty outbox and the same collision follows, against a log that explicitly
  still contains the originals because epoch bumps do not truncate.

Both failures are silent, which is what makes them worth this much prose. A
counter that only ever moves forward, stored where nothing prunes it, costs one
column.

`sync_state` holds the `repository_id` as well as the manifest, deliberately. The
manifest is the git-recoverable copy; `sync_state` is what the database itself
believes it is, and `staple doctor` compares the two. They disagree exactly when a
directory was copied or a manifest was hand-edited, which is the case worth
naming.

**Credentials are not in this list.** They live in the staple home. This database
synchronizes.

## Repository identity

A connected repository is identified by a UUID that survives cloning, because the
thing being shared is the repository, not the directory or the database file.

`.staple/repository.json` is checked in:

```json
{ "repositoryId": "0e77fa01-…", "format": 1 }
```

Non-secret by construction — an id and a format number, nothing else. It carries
no endpoint, no account, no token, and no membership. Publishing it discloses that
a repository *may* be connected and nothing about what is in it or who can read
it. `.staple/.gitignore` ignores `staple.db*` and deliberately does not ignore
this file, the same way it deliberately does not ignore `AGENTS.md`.

A fresh clone therefore recovers the identity from git alone, with no database
and no secret, which is what makes `staple cloud sync` on a bare clone able to
hydrate rather than to guess.

**A copied directory is indistinguishable from a clone, and converges.** Both
carry the same `repositoryId`, both push the same entity ids, and identical
content merges to itself. That is the correct outcome for a clone and a
surprising one for a fork, so forking is explicit: `staple cloud fork-id` mints a
new `repositoryId`, drops the local cursors and outbox, and leaves the original
repository untouched. A repository whose manifest names an id the server does not
know, or one the device is not a member of, fails closed with `forbidden` — it
never auto-creates a repository to make the error go away.

Two different repositories presenting the same `repositoryId` is a manifest that
was copied without forking. The server cannot detect it and does not try; the
diagnostic is local — `staple doctor` reports when a workspace's manifest id is
also registered to a different workspace path in the hub.

### A workspace does not have to be a repository

Nothing in the identity path invokes git. The manifest is a plain JSON file, and
version control is only how a *repository-backed* workspace carries its id to a
machine that has no database yet. A workspace created with
`staple init --global <slug>` is never cloned, so it needs no recovery from a tree — it simply needs
somewhere of its own to keep the file.

That somewhere is `<home>/workspaces/<slug>/repository.json`, a directory named
for the workspace, beside the `<slug>.db` it belongs to. Not
`<home>/workspaces/repository.json`: that directory is shared by every global
workspace on the machine, and one manifest there would give all of them one
identity. The database does not move to get this, so an existing global
workspace gains an identity by gaining a sibling directory — no data rewritten,
no registered path changed.

The same is true of a workspace in a plain directory — one that is not in the
staple home and not in a version control checkout either. It keeps its manifest
in its own `.staple/` beside its database, exactly as a repository does, and it
falls under the same rule as a global workspace for the same reason: nothing will
ever clone it, so nothing will ever run `init` in it a second time.

`staple init` mints it, and so does every `openWorkspace` of a workspace that is
not checkout-backed. The asymmetry with a checkout is deliberate: a checkout gets
its identity from `init`, which is the first command anybody runs in a fresh
clone, and minting a file inside somebody's checkout on a read path would be a
surprise — the manifest there is a *committed* file, so an untracked one is a
diff nobody asked for. Every other workspace has no second ritual, so open is the
only door it has.

Whether a workspace is checkout-backed is a bounded walk for a `.git` marker
above its identity directory. It is a file test and never a subprocess, and it
gates nothing about identity — both answers mint one. It decides only which
*copy* story applies, which is the subject of the next section.

### A copied home is not a second device

A global workspace lives at a fixed path inside the staple home, so restoring a
backup of `~/.staple` onto a second machine puts the same identity at the *same*
absolute path on both. There is no clone to tell them apart, and the copy is
worse than a clone in the way that matters: it carries the database, the cursors,
the device credential and `client_seq_high_water`. Two machines allocating client
sequences from one copied counter mint deterministic operation ids for *different*
work, and the server's dedup — the thing that makes a lost acknowledgement safe —
discards the loser silently.

So a home-resident workspace records `sync_state.origin_host`: a digest of the
machine that minted its identity. The digest is the one thing a restore cannot
bring with it, because it is derived from the machine and not from the home.
Detection needs no version control, no network and no second machine to compare
against.

The value is NULL for every checkout-backed workspace, and that is the
semantics rather than an omission. One repository id at two machines is what a
clone *is*, and clones are required to converge. `STAPLE_HOST_ID` overrides the
detection for environments where the heuristic is wrong in either direction;
setting it wrongly defeats the check.

**It is not only the home.** A workspace in a plain directory is in the same
position in every respect that matters: a copy of it — a restored backup, an
rsync, a folder a file-sync service put on a second machine — arrives carrying
the database, the cursors and `client_seq_high_water`, and there is no clone to
tell the two machines apart. So every workspace that is not checkout-backed
records `origin_host`, and the section heading is kept as it was only because
three modules cite it by name.

The binding is to the MACHINE and never to the path, which is what keeps a
*moved* workspace from being read as a *copied* one. Renaming a directory,
re-nesting it, or dragging it across this disk changes nothing and says nothing.
Two copies at two paths on ONE machine are still not detected here — they have
the same fingerprint — and remain the business of the hub collision diagnostic
above.

When the recorded host is not this machine:

- `staple cloud sync` refuses before it opens a session, so nothing is sent and
  no credential is read. The refusal is inside `syncRepository`, which is also
  the only path automatic sync takes.
- `staple cloud lease acquire` refuses, for the same reason: an exclusive claim
  taken under a shared identity is the same hazard.
- `staple cloud status` reports it as a warning rather than dying of it, so
  somebody trying to find out what is wrong gets an answer.
- `staple cloud fork-id` is the way out: a new identity, the positions dropped,
  and the workspace re-bound to this machine. Removing the copy is the other way
  out, and the diagnostic names both because only a person knows which machine
  should keep the identity.

## The journal seam and what it owes

There was **no write chokepoint to hook**. Mutation is spread across roughly 45
functions and 52 independent `db.prepare(…).run()` sites, and the only transaction
wrappers are `tx()` in `src/core/db.ts` — which is not re-entrant — and
`WorkspaceStore.atomically()`, which nests via savepoints. So the seam is a funnel
built for the purpose, `src/core/journal.ts`: each logical mutation declares what it
did, once, and the declaration is what replicates.

Every replicated mutation passes through that seam, which guarantees, per logical
mutation:

1. **One transaction.** The domain rows, the `sync_entity_versions` bump, the
   `sync_outbox` row and the event are committed together or not at all. A failed
   mutation leaves no changed domain state and no orphaned outbox row.
2. **Exactly one operation.** One logical mutation journals one envelope, not one
   per table touched. `checkoutIssue` writes several columns and emits an event;
   it journals a single `issue.update`.
3. **A deterministic `opId`.** Derived, never random, so a retry regenerates it —
   see [the envelope](#the-operation-envelope). The `clientSeq` it is derived from
   is allocated from `sync_state.client_seq_high_water` in the same transaction,
   never read back out of the outbox.
4. **Echo suppression.** Applying a pulled operation performs the same domain
   write through the same seam and **must not** journal a new outbound operation.
   Without this, two devices synchronize forever.
5. **Idempotency-key respect.** `issues.idempotency_key` and
   `comments.idempotency_key` already exist and already deduplicate at the
   surface. A replayed key must produce no second outbound operation, not merely
   no second row.
6. **A `dedup_key` on every event.** See [above](#events-are-re-derived-never-transported).
7. **Nothing outside the boundary.** Schema migrations, snapshot writes and hub
   writes go nowhere near the seam. They are not repository state.

Re-entrancy is the trap. A seam that opens its own transaction while
`atomically()` already holds a savepoint will either deadlock or silently split a
mutation into two operations, and the second is worse because it converges
wrongly instead of failing loudly.

**The seam is disarmed until the machine has a device id**, which only `connect`
mints, so a workspace journals nothing until then — and a journal is a record of what
changed, never of what exists. What a workspace held before it was armed reaches the
service by [the seed](#a-workspaces-history-reaches-the-service-when-it-first-synchronizes),
not by the seam.

### The journal records what changed, by row

Each mutation declares its operation (`Journal.record`), but that declaration is not the
list of what travels, because a column a path wrote and did not name would stay on the
device that wrote it (a release's `status_version`, a partial approval's `gate_released`,
an assignment's `updated_at` are such columns). The journal does not depend on paths
remembering. While a local mutation runs, a TEMP trigger on this connection keeps each
synchronized row's image from before its first change (`src/core/cloud/row-diff.ts`), and
when the mutation ends every synchronized column that differs from it joins the entity's
operation, with the value the row holds: the operation the mutation declared, or a new
`update` — a `create` for a row it inserted — attributed to the mutation's actor. The
tables read this way are the ones whose columns replicate one for one: `issues`,
`comments`, `projects`, `milestone_meta`. The vocabulary, settings, relations, documents
and the ordered lists travel as whole values the store states in full.

The declaration still decides the verb and still carries what a row cannot say — a
`reopens`, a `blockedBy`, the `entries` beside a list, a document's revision. An applied
remote operation is somebody else's change and is never captured. The triggers are
per-connection and write nothing to the file: no schema a migration, a backup or another
device sees changes. `test/sync-mutation-convergence.test.ts` holds it to that: a registry
of every public mutation of the four stores (a new one fails until listed) and of the
lease verbs, each run on one device and compared column for column, over every synchronized
table, with a device that read it in the tail and one that hydrated from the snapshot; and
every conflict kind, resolved either way, compared the same way.

**Derived columns are never journaled.** They are computed from other synchronized
columns, and every applier of this build computes them from what it writes, ignoring any
value an operation carries:

| Column | Derived from |
|---|---|
| `issues.normalized_title` | `title` (`normalizeTitle`) |
| `issues.depth` | the parent's `depth` + 1, 0 without one |

They are left out of the row diff, never recorded as provenance and never contested. What
an issue operation does carry, computed from the row, is a copy for builds before this rule,
whose applier reads it: the normalized title beside any `title`, and the depth on a create,
so that a conflict resolution never leaves a losing device with the losing title's
normalization, which duplicate detection reads. Local counters are not derived
columns and never leave the machine: `members_revision`, `queue_revision`,
`settings_revision`, the vocabulary's `sort_order` numbers, the ranks.

**A synchronized time comes from the log, never from the clock at apply.** A milestone's
`updated_at` is written by the device that changed it and travels as `updatedAt`; an older
build's operation, which carries none, is dated by its own time in the tail, and by its last
write's time in a snapshot (`lastWriteAt`), never by the moment a fresh device hydrated. A
conflict resolution is a write, and an issue, a project or a milestone it settles says so at
the decision (`updatedAt`) on every device, rather than each side keeping its own edit's
time. An applier generation raised for these (`APPLIER_VERSION` 3)
re-reads the snapshot once on every device, which repairs what an older applier wrote; 4
does the same for [revision numbers](#conflicts-are-preserved-never-resolved-silently).

## The operation envelope

One shape, for every mutation, on the wire and in the outbox.

```json
{
  "opId":      "sha256-hex-32",
  "repoId":    "0e77fa01-…",
  "protocol":  7,
  "schema":    39,
  "entity":    "issue",
  "entityId":  "3f2b…",
  "verb":      "update",
  "baseVersion": 7,
  "payload":   { "status": "in_progress", "assignee": "opus-s1" },
  "deviceId":  "d41c…",
  "actor":     "opus-s1",
  "clientSeq": 412,
  "createdAt": "2026-09-05T12:23:31.876Z"
}
```

`entity` is one of `issue`, `comment`, `document`, `documentRevision`, `relation`,
`project`, `status`, `kind`, `setting`, `milestone`, `queue`, `lease`, `conflict` at
protocol 1, plus `registration` and `crossLink` at protocol 2 — the hub registry, and
the reason the vocabulary is version-scoped rather than merely growing — and
`attempt` and `attemptTransition` at protocol 3. Protocol 4 adds `attachment`,
5 adds `externalResource`, `externalLink` and `externalStack`, 6 adds `verdict`, and 7 adds
`flow`, `flowVersion`, `flowPublication`, `flowProposal`, `flowStage` and `flowRecord`. See
[The hub is a repository](#the-hub-is-a-repository-and-that-is-the-whole-mechanism)
and [Protocol evolution](#protocol-evolution). `verb` is `create`, `update`,
`delete`, `replace` (ordered collections only), or `renumber` (issues only).

`opId` is **deterministic**:
`sha256(repoId + "\n" + epoch + "\n" + deviceId + "\n" + clientSeq)`, first 32 hex
characters. A replayed or retried push regenerates byte-identical ids and the
server's uniqueness check absorbs it. An operation id is never random, because a
random one cannot be deduplicated after a lost acknowledgement.

**The `epoch` is in the derivation, and it has to be.** Operation ids are scoped
to an epoch exactly as `seq` and cursors already are. Without it, a device that
re-bootstraps after a restore re-mints ids that collide with operations still
present in the log — the epoch bump is non-truncating, so the originals are
*definitely* still there — and the collision happens in precisely the path the
epoch mechanism exists to make safe.

**The hub registry derives its ids differently, and has to.** `clientSeq` lives in
`sync_state`, and `hub.db` has no `sync_state` — so a hub operation id is derived from
the operation itself:
`hub:<epoch>:<entity>:<32 hex of entityId, verb, baseVersion and payload>`, where `baseVersion` is the number of operations the service has already folded
into that entity. It keeps the property that matters, which is that a retry regenerates a
byte-identical id.

**The `baseVersion` term is load-bearing, and it is not this machine's number.** Keyed on
the entity alone the id would be unique per entity per epoch rather than per operation, and
a second write to one registration would be absorbed as a duplicate and read as an
acknowledgement. Hashing the payload closes that and opens the same hole displaced in time:
a registry value can legitimately return to a value it held before — a workspace renamed
back, an edge retracted and re-added — so a slug going `alpha → beta → alpha` re-derives the
first id, collides with its own earlier appearance, and the write is dropped while the push
reports success. `baseVersion` is monotonic in the number of operations folded into the
entity, so no two operations on one entity can share an id however often the content cycles.

Which means the id *does* depend on a counter — the service's, not one nothing allocates.
The Worker's fold counts operations per entity (`entry.version += 1` per row in
`worker/src/fold.ts`), `GET /snapshot` reports that count as the entity's `version`, and the
publishing client reads it back off the snapshot it already fetches in order to compute the
diff, then carries it on the operation as `baseVersion` — 0 for a `create`, because nothing
has been folded yet. The allocation is remote and the read is local, which is exactly what
keeps retries safe: a retry re-reads the snapshot, re-derives the same diff, and so derives
the same base version and a byte-identical id.

The dedupe role of the id is a **backstop rather than the mechanism**, which is worth saying
because the version that hashed only the content was designed as though it were the
mechanism. Idempotency comes from `publishRegistry` re-reading `GET /snapshot` and
re-deriving the diff: an operation that already landed is excluded before an id is computed
at all. The id only has to be unique; being reproducible is what makes a retried batch cheap.

`clientSeq` is a per-device monotonic counter allocated inside the same
transaction as the domain write. Its home is
`sync_state.client_seq_high_water`, and the rules for it are in
[The local sync tables](#the-local-sync-tables). **It is never derived from the
outbox.**

Server-side, operation uniqueness is scoped **`(repoId, epoch, opId)`**, not
`opId` alone. The client derivation already makes ids epoch-unique, so this is
defence in depth: a client that gets the derivation wrong is *rejected* rather
than silently deduplicated. That distinction is the whole point — a wrong id that
deduplicates is indistinguishable from success, and loses the write.

`payload` carries **only the fields the mutation actually changed**, not the whole
row. Full-row writes would turn every concurrent edit into a conflict on fields
nobody touched.

**`payload` is a JSON object, for every verb on every entity.** Never an array, a
scalar or null; the service refuses the whole batch with `validation`, naming the
operation. A list travels as the value of a key: the plan is `queue.replace` with
`{ order }`, a milestone's membership `milestone.replace` with `{ members }`, a
blocker set `relation.update` with `{ blockedBy }`. The fold merges a payload's keys,
and an array has none, so an array the service admitted would take a sequence number
and fold into nothing. No emitter sends one: `test/cloud-emitter-payloads.test.ts`
drives every emitter and checks, and `worker/test/push.test.ts` pushes what they send
through the Worker.

`baseVersion` is the entity's local version immediately before the mutation. Each
synchronized entity has a monotonic `version` in `sync_entity_versions`, bumped once
per journaled mutation. `baseVersion` is `null` for `create`.

**Unknown fields are preserved, never dropped.** A device receiving an entity
field it has no column for stores it verbatim and re-emits it unchanged on its own
later operations for that entity. This is the same discipline the settings
registry already applies to `setting:*` meta rows it has no definition for —
preserved, never read — and it is what lets a fleet run mixed versions through a
schema upgrade without the older device silently deleting the newer one's data.

## Routes and limits

One versioned prefix, `/v1`. Every repository-scoped route carries the
`repoId` in the path so authorization can be decided before the body is parsed,
and every repository-scoped request carries `Authorization: Bearer <token>`,
`Staple-Protocol: <n>` and `Staple-Device: <deviceId>`.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/v1/capabilities` | Unauthenticated discovery before negotiation. Omit `Staple-Protocol`. Returns the protocol range, fold version and limits. |
| `POST` | `/v1/repos/{repoId}/connect` | Bind this device, mint a repository-scoped credential |
| `POST` | `/v1/repos/{repoId}/ops` | Push a batch |
| `GET` | `/v1/repos/{repoId}/ops` | Pull a page — `?cursor=&limit=` |
| `GET` | `/v1/repos/{repoId}/snapshot` | Bootstrap: materialized state plus the cutoff cursor |
| `POST` | `/v1/repos/{repoId}/leases` | Acquire a lease |
| `POST` | `/v1/repos/{repoId}/leases/{entityId}/renew` | Heartbeat |
| `DELETE` | `/v1/repos/{repoId}/leases/{entityId}` | Release — presents the fencing token |
| `GET` | `/v1/repos/{repoId}/devices` | List devices |
| `DELETE` | `/v1/repos/{repoId}/devices/{deviceId}` | Revoke a device |
| `PUT` | `/v1/repos/{repoId}/backup` | Set the server-side half of the backup consent |
| `GET` | `/v1/repos/{repoId}/backups` | List backups |
| `POST` | `/v1/repos/{repoId}/backups` | Create a backup |
| `DELETE` | `/v1/repos/{repoId}/backups/{backupId}` | Delete one backup — retention |
| `POST` | `/v1/repos/{repoId}/backups/{backupId}/restore` | Restore — resumable; call until `done` |
| `DELETE` | `/v1/repos/{repoId}` | Purge — body `{ "confirm": "<repoId>" }`, the id typed back; refused without it |

`PUT /backup` exists because the backup consent below has a server-side half, and a
consent recorded only in a file on the device is not the two-sided consent described
there. `DELETE /backups/{backupId}` exists because
backup has "its own retention", and retention without a delete is not retention — the
alternative, an expiry job, would destroy a human's backups on a schedule nobody typed.

**Restore is one route called in a loop.** It answers with `staged`, `entityCount` and
`done`; a caller keeps calling with the `restoreId` it was given until `done` is true.
Which phase runs — take the pre-restore snapshot, stage the next chunk, or commit — is
decided from durable state rather than from anything the caller asks for, so a client
that lost its place recovers by calling again and being told where it actually got to.
Staging is chunked — 200 entities a turn on the free plan, 1,000 on paid — because a
request's CPU and queries are bounded and a restore writes an operation per entity.

**A restore stages in the order the claims sat in the log.** A backup keeps, per entity,
where its claim sat in the log it was folded from — the last write of its identifier or
slug, or of a vocabulary's order, else its create (`claimSeq`, `forBackup`) — and a
restore stages in that order (`restoreOrder`, `worker/src/backups.ts`); what the log holds
no claim of, a built-in only ever edited, goes first. Staged by key, as they were, the later
of two claims on one number could come first in the new epoch, and every device hydrating
it gave the number to the claim that had lost it. A backup from before `claimSeq` is staged
as it was stored (`worker/test/backups.test.ts`, "stages a backup in the order its claims
sat in the log"; `test/cloud-restore-identity.test.ts`).

Push takes `{ protocol, deviceId, ops: [envelope…] }` and returns a per-operation
status, never a bare accepted/rejected split:

```jsonc
{
  "protocol":            6,
  "epoch":               7,
  "serverHighWatermark": 1042,
  "results": [
    { "opId": "…", "status": "applied",   "seq": 1039 },
    { "opId": "…", "status": "duplicate", "seq": 812  },
    { "opId": "…", "status": "applied",   "seq": 1041 }
  ]
}
```

**A `duplicate` carries the `seq` of its original application, not a new one.**
That is the whole point: a client that lost an acknowledgement reconciles from
this response without re-deriving anything. `duplicate` is a success, not an
error.

Because the batch is atomic, "partially applied" only ever means "some of these
were already here from an earlier *successful* attempt". It never means this
attempt half-succeeded.

### Limits

**The server advertises its limits and the client sizes batches from them.** Not
from a constant compiled into the client — the ceilings differ by plan, and a
client that hardcodes the paid number fails permanently on the free one.
`/v1/capabilities` returns `{ protocol: {min,max}, foldVersion, commit?, maxBatchSize, maxOpBytes,
maxPullLimit, defaultPullLimit, maxSnapshotPageSize, orphanEndReasons }`
(`capabilities` in `worker/src/limits.ts`).

| Limit | Value | Why that number |
|---|---|---|
| Operations per push batch | **200** paid, **25** free | A push costs `N + 4` D1 statements, against a queries-per-Worker-invocation ceiling of 1,000 paid and **50** free |
| Single operation payload | **512 KiB** | Well under D1's 2 MB maximum row size, with headroom for the envelope |
| Pull page `limit` | default 200, maximum **500**, and at most **6 ms** of estimated isolate time to send, the first operation always | A page cut by work is shorter than its limit and says `hasMore` |
| Requests per device | 120 per 60 s, answered with `Retry-After: 60` | Policy, not a platform limit — the `SYNC_LIMITER` binding in `worker/wrangler.toml`, keyed on repository and device |
| Snapshot page `limit` | default 200, maximum **500** entities, at most **1 MiB** of their state, and at most **6 ms** of estimated isolate time to send | A page cut by bytes or work is shorter than its limit and says `hasMore` |
| Fold work in one request | **6 ms** of estimated isolate time free, shared with the page it serves or the batch it took; at most two steps, 500 operations and 1 MiB of payload a step | The free plan's 10 ms of CPU and 50 queries. A step is cut by what its operations cost to fold, not by how many there are. See [the fold checkpoint](#the-service-keeps-its-fold-and-folds-it-a-request-at-a-time) |
| Entities one restore turn stages | **200** free, **1,000** paid, at most **1 MiB** of state and **1.5 ms** of estimated isolate time | CPU again: an operation id, a payload and a row each, and the fold of them in the rest of the turn |

A batch of 500 would exceed the free plan's queries-per-invocation ceiling and fail
outright, which is why the batch size is advertised rather than fixed.

Body size is checked from `Content-Length` and rejected **before** the body is
parsed. The free plan allows 10 ms of CPU per request, so a limit enforced after
`await request.json()` is enforced too late to help.

Exceeding a limit is `payload_too_large` or `rate_limited` — never a silent
truncation, and never a partially accepted batch.

**An operation larger than the payload cap is refused at journal time**, on the
device, with the same code and nothing written, so the failure surfaces where the human
is rather than three hours later in a background sync. A document revision above it, a
comment, a description: the service refuses an oversized payload for the whole batch,
so one of them in the outbox would fail the same push on every sync and nothing queued
behind it would ever leave. The refusal applies to a workspace whose operations are going
somewhere — connected on this machine, or synchronized before (its queue is sent, as it
stands, the next time it is). A workspace that has never been connected is left alone,
even though its journal is armed whenever the machine has connected something else: its
first sync replaces that journal with a seed, and the seed names an oversized revision or
comment and leaves it behind.

An outbox written before the refusal existed, or a service advertising a smaller cap than
the journal's, is handled at push time. A document revision or a comment is taken out of
the queue and named in the sync report (`withheld`): nothing refers to one revision, and a
comment is written once and named by nothing, so leaving either behind costs its text on
the other devices and nothing else. An issue cannot be left behind — every edit, child,
comment and blocker of it would name something no other device receives — and the queued
operation provably never landed, so it is rebuilt from the issue as it stands; editing the
issue below the cap (the UI, or the MCP `update_task` tool) is the way out, and the refusal
says so. Anything else still too large is refused by name (`test/cloud-oversize.test.ts`).

## Ordering, cursors and epochs

**The server assigns the order.** On accepting a batch it stamps each operation
with a `seq`, and that total order is the only order any device replays. Client
timestamps are metadata: they are recorded, they break ties where a tie-break is
needed, and they are never trusted for ordering or for expiry.

**`seq` is strictly increasing. It is not dense, and gaps are legal.** Sequence
numbers are reserved for a whole batch before the rows are written, so an
operation that turns out to be a duplicate leaves its reserved slot unused.
`…1039, 1041…` is a correct sequence. **A client must never assert
`next == last + 1`**, never treat a gap as data loss, and never derive a count
from a range. Pull is `WHERE seq > cursor ORDER BY seq`, which is gap-tolerant by
construction. The high-water mark only ever increases and is never recomputed from
`MAX(seq)`, so compaction and tombstone removal cannot rewind it.

**Pull is cursor-paged.** A cursor is an opaque string; clients treat it as bytes,
never parse one, and never synthesise one. It encodes four fields — a format
version, the repository id, the epoch, and the exclusive lower bound `seq` — and
it is **not signed**, because every field is re-validated against the
authenticated session and a forged cursor can only ask for rows the caller is
already entitled to. Signing would add a secret to rotate and remove no threat.

`GET /v1/repos/{repoId}/ops?cursor=…&limit=…` returns operations strictly after
the cursor, in ascending `seq`, within the current epoch, bounded by `limit`, plus
the next cursor and whether more remain. `hasMore` is computed by fetching
`limit + 1` and trimming — never by a `COUNT(*)`, which scans. A cursor naming a
different repository or a superseded epoch is rejected with `cursor_invalid` or
`epoch_changed` — never silently reset to the beginning, because a silent reset
replays the entire history into a live database.

**Apply is one transaction per page**, and idempotent: every applied `opId` is
recorded, and a re-delivered operation is a no-op. Within a page, operations apply
in `seq` order; an operation whose referent does not exist yet is deferred to the
end of the page and retried once. If it is still unresolvable when the page ends, it is
set aside (see [No entity can stop a sync](#no-entity-can-stop-a-sync)) and the rest of the page commits. Causality across
devices is mostly self-enforcing — a device cannot edit an entity it has never
seen, so the edit necessarily sorts after the create — but "mostly" is not a
guarantee to build an apply loop on.

It was not true of one kind of device: one on a build before
[the seed](#a-workspaces-history-reaches-the-service-when-it-first-synchronizes),
which edited issues it had never uploaded. Those edits sit in the log with no create
behind them until some device seeds or heals, and the create then lands at the END
of the log — arbitrarily many pages later, beyond the end-of-page retry. An operation
on an entity this database does not hold, carrying none of the fields only a create
carries (an issue's identifier, a comment's issue, a project's slug, a status's
category), is therefore a missing referent — it is never inserted with invented
values: it is set aside until its create arrives, and then dropped, because the create —
sent by a heal or a seed at the end of the log — is the whole entity as its device holds it,
the edit included.

### No entity can stop a sync

An entity that names what this device does not hold — a
comment on an issue the repository lacks, an edit of an issue whose create is nowhere, in a
page of the tail or in a snapshot — is **set aside**, because failing its page whole would
make every later sync meet the same page and fail again: one device's write would stop every
other device, and every join, for good (a device that followed a restore under an older
build and edited a row the restore had rewound produces exactly such an entity). The entity is
stored in `sync_quarantine` in `meta` (`src/core/cloud/quarantine.ts`), everything else
applies, and the position moves on. Whatever was set aside is tried again after every page
and every snapshot read, in the order it was set aside:

- one that waited on something else it names applies once that arrives;
- an edit of an entity this device did not hold, whose create a later operation brings, is
  dropped — that create carries the whole entity as its author held it, after the edit — and
  so is a snapshot's older state of an entity the tail has since created;
- **never over a later write.** Applied late, it would land after operations that come after
  it in the log. So a field one of those already wrote here — placed by where that write sits
  in the log (`sync_applied`, the outbox, or a snapshot's cutoff), or, where this device cannot
  place it, written since the entity was set aside — keeps the later value. A blocker set, the
  plan's order and a milestone's members go with their per-entry facts, and the entity's
  last-change time is never set back. What has nothing left to write is dropped, as the log's
  order would have dropped it. The same rule holds for an operation a page defers to its end
  (`withoutLaterWrites`), and for everything that can be set aside, from the tail or a
  snapshot (`test/cloud-quarantine-superseded.test.ts`).

`staple cloud status` shows how many are waiting (`quarantined` in `--json`, and on the
page), a sync says so, and `staple doctor` lists each with what it names
(`test/cloud-quarantine.test.ts`). A fresh device always joins. **A wait nothing will end is
a divergence, never a quiet wait:** an entity still waiting after a restore's rewind was read
here — that read kept and sent everything unsent work named, so what is still missing is on
no timeline — or waiting longer than a week (`QUARANTINE_DIVERGENCE_MS`), fails `staple doctor`
(`divergedQuarantine`), naming what is missing and since when.

### Bootstrap is a snapshot cutoff plus the ordered tail

A hydrating device reads
a materialized snapshot taken at `seq = C`, then pulls from cursor `C` forward.
Writes concurrent with the snapshot are in the tail, so nothing is missed and
nothing is applied twice. A re-bootstrap — the one an epoch change forces — reads
the snapshot whole too, because it reconciles to it before applying any of it
([A restore rewinds](#a-restore-rewinds)); a death during that read costs a re-read and
leaves nothing half-applied. A database's
FIRST synchronization reads the snapshot whole before it writes anything, because
[the seed](#a-workspaces-history-reaches-the-service-when-it-first-synchronizes)
has to know everything the repository holds before it decides what to upload; a
death during that read costs a re-read and leaves nothing half-written. The tail
after it resumes from its cursor like any other.

**A snapshot is paged for resuming, not for applying.** Pages are ordered by entity
key, `"<entity> <entityId>"`, which is a stable order a cursor can resume from and
not a dependency order: `comment …` and `documentRevision …` sort before `issue …`,
a child issue sorts before its parent whenever its UUID does, and `status @order`
sorts before every status it orders. So a device applies what it holds in
dependency order — definitions, then issues parents first, then what names an
issue, then the collections and orders last — and an entity whose referent is on a
later page is **parked** rather than failed. Parked entities are stored with the
bootstrap position, in the same transaction as the page that delivered them, so a
process that dies between pages resumes still holding them. Only when the whole
snapshot is in hand does a missing referent fail, whole and loudly, exactly as the
pull loop fails a page. A vocabulary order is parked until then regardless: applied
before the last status of its class arrives it would silently skip the ids it
cannot find, and there is no referent check that could catch that. Without that, a
fresh device could not hydrate a repository with a single comment in it — the
comment arrives ahead of its issue on every attempt.

**A snapshot entity carries what its create said, beside the fold.** `createdSeq`,
`createdAt` and `createdBy` are the seq, client time and actor of the `create` its state
descends from (null when the log holds none), and each `fieldWrites` entry carries its
write's `seq`. The seqs let a hydrating device settle two claims on one identifier or
slug in log order ([above](#identifiers-and-other-unique-values)). The time and actor are
what a device reading that create in the tail uses for every column the payload does not
carry: a comment or document revision written by a build from before its payload
carried its own `createdAt` (and, for a revision, `author`) reads the same on every
device, rather than being stamped on a hydrating device with the moment it hydrated and
attributed to nobody. A backup keeps the time and actor and a restore writes them back as
the restored operation's, so the restored epoch's fold carries them too
(`test/cloud-old-build-times.test.ts`). All four fields are additive; an older client
ignores them.

**An older build's comment is dated by its create, and a restore's create dates
nothing.** A comment or revision whose payload carries no `createdAt` (and a revision no
`author`) — everything written by a build whose payloads did not carry them — is canonically dated by its create's own
envelope time and attributed to its actor, when that create is a genuine device operation.
Every device converges on those, the one that wrote it included: that build's store dated
the row, then journaled the operation with a second reading of the clock a millisecond
later, and the applier catch-up re-dates the
writer's row once. A restore is not a genuine create. A backup captured by a service that
did not record create time or actor keeps neither, so restoring it — by either Worker — stages
every entity as a `create` by `restore:<id>` at the moment it ran; the fold emits no
`createdAt` or `createdBy` for such a create, and a device that already holds the row
keeps its own values — read as the create's, the restore instant had replaced the true
time of every old comment, and the restore became the author of every old revision, on
every device. **So after such a restore, the true time of a row whose payload carried no
`createdAt` survives only on the devices that held it, and can differ between them** (the writer's
millisecond among them): the server never had it, and cannot know better. A device
hydrating the restored epoch cannot learn what the backup never kept, and is not told the
restore wrote it (`test/cloud-old-build-times.test.ts`, worker `backups.test.ts`).

#### The service keeps its fold, and folds it a request at a time

An older Worker folded the whole log inside each snapshot, backup and restore request, and refused past 20,000
operations. Even under that limit, a request cost more CPU and more D1 queries than the free
plan allows. This Worker keeps the fold in D1 as a checkpoint (`worker/src/fold-store.ts`).
On the free plan a request folds what fits 6 ms of isolate time, estimated from what the
operations cost to fold rather than from how many there are: long in small edits, short in
large or quote-heavy ones, and never loading more than a new revision can collide with, however
many revisions its document holds (`worker/src/fold-revisions.ts`). It can read any cutoff the
checkpoint has reached, however old, so no repository is too large to snapshot, back up or
restore. Every push moves the checkpoint on with what its own batch leaves of the request's budget,
every pull that finds it 500 or more seqs behind with what its page leaves, and a Cron Trigger every
two minutes with a whole budget on the repositories furthest behind — so on a repository anyone is
using, writing or reading, the checkpoint trails the head by a few hundred operations. Each of them
folds nothing rather than going over. What a device can see of it:

- **A snapshot, a backup, and a restore's first turn wait for it.** A snapshot's first page
  is pinned at the head, as it always was. Later pages use the cutoff their cursor pinned,
  including a cursor an older Worker handed out. A snapshot short of the head would not
  always be whole: a restore stages entities in the order of their claims, so part of a
  restored epoch can hold a comment whose issue comes after it, and a device refuses a
  snapshot that names something it never delivered. So each of these requests needs the
  checkpoint at its cutoff, and a restore also needs it at its backup's cutoff. Until the
  checkpoint gets there, the request folds its budget and answers `unavailable`, with
  `foldedSeq` (how far it got), `cutoffSeq` (how far it has to go) and `Retry-After: 1`. It
  changes nothing else. A request never folds more than one budget. `foldedSeq` climbs from
  one answer to the next, including when a restore folds an older epoch and then the current
  one. This client asks again while `foldedSeq` climbs (`whileFolding`,
  `src/core/cloud/client.ts`), says so on stderr, and stops the first time it does not climb.
  An older client reports the retryable error, and its next sync or command carries on from
  there. An unfolded 100,000-operation log takes a few hundred such answers on the free plan,
  more when its operations are large (`test/cloud-fold-checkpoint.test.ts`). A request that
  folded and then has no room for the first entity of its page answers the same way, with
  `foldedSeq` at the cutoff, and the next request serves the page.
- **An entity that re-sends its whole state on every write is slower to fold than to write.** The
  plan is one entity holding an ordered list, and its emitter sends the whole order on every
  enqueue: at three thousand entries that is a 120 KB payload per enqueue, and the service has to
  load and rewrite that state to fold each one, which costs more than the push that carried it can
  pay inside one request's budget. So on a repository written that way the checkpoint falls behind,
  and what needs it at a cutoff — a backup, a restore's first turn — waits while pushes, pulls and
  the service's own two-minute catch-up close the gap. Measured on workerd: of a
  100,000-operation log's 690 MB, 480 MB was that one entity; the checkpoint ended 50,000
  operations behind; the backup took 2,586 requests. Nothing else in the same log behaved that way,
  and a joining device does not wait for it at all (below). The remedy is for the emitter to journal
  the entry rather than the order; until then this is the cost.
- **A joining device does not wait for it.** A snapshot page asks again for five answers or five
  seconds and then stops (`SNAPSHOT_FOLD_PATIENCE`, `src/core/cloud/client.ts`): the bootstrap
  reads the ordered tail instead and folds it here, which needs no fold on the service — the same
  path a Worker too old to fold a large log sends it down. Every refusal does move the fold on, so
  waiting would finish eventually, but a log written faster than requests fold it left a fresh
  device waiting twenty minutes on workerd. A backup and a restore have no such alternative and
  keep asking while `foldedSeq` climbs.
- **A backup is a point in the fold, not a copy of it.** It records the epoch, the cutoff
  and the fold's counts there, so no backup has a size limit. A restore pages the entities
  back out of the checkpoint in `restoreOrder`: by claim, then by key. A backup the Worker
  before the checkpoint took holds its entities in its own row and restores as it always did.
- **The limits a device can see are the Worker's, and the test service mirrors them.** A
  snapshot page holds at most `limit` entities, at most 1 MiB of their state and field writes
  counted in UTF-8 bytes, and at most 6 ms of estimated isolate time to send. A pull page holds
  at most `limit` operations and 6 ms of estimated isolate time, the first always. A restore
  turn stages at most 200 entities (1,000 on paid), 1 MiB of state and 1.5 ms of estimated
  isolate time. A page cut short says `hasMore`. The estimate counts bytes and, above all,
  quotes and backslashes, which are what JSON costs to parse and write
  (`worker/src/fold-work.ts`). `worker/test/fold-parity-fixture.ts` records what the Worker
  answers on a log where those limits bind, including a worklog of contested revisions, and
  both the Worker and `test/fixtures/fake-sync-server.ts` are held to it.

**A log too large for an older service to fold is folded here.** A Worker from before the
checkpoint folds at most 20,000 operations (`MAX_SNAPSHOT_FOLD_OPS`) for a snapshot and
refuses past it, so on a large repository a new device could not join, a clone with work of
its own could not seed, and a device whose applier generation moved failed every sync after its push
and pull had landed, because its re-read is a snapshot. The operations are all there, and
the pull route serves them in pages with no fold. So when the service refuses a snapshot as
too large (`maxSnapshotFoldOps` in the refusal), the device pulls the whole ordered tail and
folds it itself by the Worker's rules (`src/core/cloud/tail-fold.ts`), and applies the result
exactly as a snapshot — the same hydration, claims in log order, the same screen on a re-read
— with the cutoff at the last operation read. The refusal is not retried, and it never fails
a sync (`test/cloud-large-log.test.ts`). A Worker with the checkpoint never refuses so.

**A tail read that stops part-way is kept, and the next sync goes on from it.** Twenty
thousand operations are dozens of pull pages — more than an automatic sync's 2–10 s budget
and more than the service's 120 requests a minute allow one run. The command line waits a
rate limit out; automatic sync never waits inside a run, so a run that began again from the
first page every time would stop part-way, report a failure and push its backoff out, and an
automatic-only device would never get there. So the fold so far, the cursor to go on from and
the epoch are kept in `meta` (`sync_tail_survey`, device-local) every ten pages and whenever
the read is stopped — by the budget, the rate limit, or the network — and the next sync's
read resumes from there; a moved epoch drops it, and applying the read clears it. A run of
automatic sync that moved this device's reading of the log on is reported as `progressed`,
not failed: the backoff is not pushed out, and the next run waits only as long as the
service asked (`test/cloud-auto-sync-large-log.test.ts`).

**A newer applier re-reads the snapshot once.** Nothing re-sends an operation a device
has already applied, so what an older build's applier dropped — who queued each plan
entry and its note, a built-in deleted elsewhere, the record a settlement closes —
would stay dropped after upgrading: a status every other device had deleted would stay,
and every plan entry's author would read `sync`. So the database records the applier generation that last wrote it
(`sync_applier_version` in `meta`, device-local), and the first sync by a build whose
applier is newer reads the snapshot once on the timeline the device is already on — the
same read a stuck tail recovers with, under ledger ids of its own so an entity already
applied at that cutoff is applied again — and says so. A database this applier hydrated
records the generation as it goes and is never re-read
(`test/cloud-applier-catch-up.test.ts`). Generation 4 re-reads every document revision into
the log's placement: a device that joined from a fold that merged two revisions into one row,
one whose older build dated what it applied by the operation, and one an earlier re-read gave
copies under new numbers, all hold what a fresh device holds after it.
Generation 5 recovers instruction toggles present in the snapshot that the previous applier
skipped as duplicates (`test/cloud-document-revisions.test.ts`).

**The re-read waits for the Worker that folds creates.** The client ships within minutes
of a merge and the Worker whenever it is deployed. A Worker that does not record
`createdSeq` folds a delete as final even after a re-create, so its snapshot deletes a
status removed and added back — and a re-read of it would delete that status on every
upgraded device, then record the catch-up as done, so the current Worker would never get
to repair it. So the
generation is recorded only when what the database holds came through the new fold: a
snapshot whose entities carry `createdSeq` (which the new fold always sends and the old
one never does). A device that owes the re-read asks for one snapshot entity per sync
until the answer carries it, then re-reads; a device that hydrated, joined or re-read
from the old fold owes it again (`servedByCurrentFold` in `src/core/cloud/sync.ts`;
`test/cloud-applier-catch-up.test.ts`, "waits for the Worker that folds creates").

**The re-read leaves alone what a conflict here is still about.** The fold holds the last
write of every value — for anything contested on this device, the other side. Applied
as it came, it replaced the value this device holds while the record went on asking
which to keep. So a re-read withholds what an open record is about, as the screen
withholds it from an operation: a field on its own, a plan or a milestone's members
whole. And a plan's record keeps each side's entries (`conflict_entries:<id>` in `meta`,
device-local, forgotten once the record closes), so a resolution writes back who queued
each entry, when and why from the side it chose — resolved from the order alone, "keep
mine" put the entries back without their notes on every device. Every chosen entry has
one; only an issue a custom value adds, which neither side held, is the resolver's, at the
decision. A resolved status carries its `status_version` — the resolver's plus one — as
every status write does; written as the status alone, the resolver kept its own token while
a fresh device took the last one the log carried (`test/cloud-resolution-status-version.test.ts`).
The decision's own `conflict` operation carries the same `entries`, `statusVersion` and
`updatedAt`, and a device writes them even where the decided value already stands: a device
with its own record open withholds the resolving write and closes its record by the
decision, and from the value alone it wrote the resolver as the author of every entry of a
list and kept its own token, where a fresh device held the log's
(`test/cloud-resolution-entry-provenance.test.ts`); and a device already holding the decided
value — a renumber applies while a record about the number is open — kept its own
`updated_at` (`test/cloud-resolution-decision-stamp.test.ts`).

**An epoch is a discontinuity.** `epoch` is an integer stamped on the repository
and embedded in every cursor. A restore that moves remote state backwards
increments it. A device presenting a cursor from an older epoch gets
`epoch_changed`, which is not retryable: it must re-bootstrap before it may push
again. This exists so a restore can never quietly move the log out from under a
device that has already read past the restore point.

**An epoch bump is non-truncating.** The old operations stay, the high-water mark
keeps climbing, and `seq` is therefore a permanent identifier that is never reused
within a repository's lifetime. The alternative — delete everything and reset the
counter — is simpler and cheaper in storage, and is rejected because the fenced
lease tokens depend on a monotonic value that never restarts, and because a
restore is exactly the moment somebody wants the pre-restore rows for forensics.

**Non-truncating means the rows are retained, not that a snapshot spans epochs.**
A snapshot folds only operations stamped with the *current* epoch, and that is
correct: the current epoch is the timeline every connected device is on. The
obligation this places on restore is absolute, and it is the trap in this whole
mechanism — **a restore that bumps the epoch must also materialise the restored
state as operations in the new epoch.** Bumping alone leaves the new epoch empty,
and a device that re-bootstraps into it hydrates nothing while the old rows sit
there being retained for forensics that nobody asked for. The two options a
restore may take are *append compensating operations* or *bump the epoch and
re-materialise*; "bump the epoch" on its own is not one of them.

### A restore rewinds

A restore puts the repository back to a backup, and every device follows it there. The new
epoch's snapshot says what the repository holds; what it does not say is everything pushed
to the old epoch after the backup. A device that kept such a row through its re-bootstrap,
while a device joining afterwards never had it, would give one repository two answers for
good. So a device **reconciles to the epoch's fold** (`src/core/cloud/rewind.ts`): it
reads the snapshot whole and, before applying any of it, removes what the epoch does not hold
and nothing keeps; then it applies the snapshot, all in one transaction. Removed first, so
nothing it rewinds — a number, a slug, a retry key — is in the way of the epoch's own; and a
re-bootstrap killed part-way leaves nothing half-applied, and reads again on the next sync.

- **What was pushed after the backup is gone.** A row the epoch does not hold, that was
  pushed — this device's own, acknowledged, or one it applied from the log — is removed on
  every device, with what hangs off it: an issue's comments, documents, blockers, milestone
  and plan entries; its open conflict records are closed. That is the rewind, which is what
  a restore is for — undoing damage. An issue removed stays a former holder of its number
  ([above](#identifiers-and-other-unique-values)): a write by that number is refused inside
  the day, or while it was checked out. A built-in status or kind the epoch says nothing
  about is put back as every device's migrations install it, and the vocabulary is in the
  order a device hydrating the epoch holds it. Document revisions are settled by the read
  itself ([above](#conflicts-are-preserved-never-resolved-silently)).
  A milestone the epoch holds with no `members` key — one made on a connected device reaches
  the log as its dates alone, and a restore stages it so until its membership is written —
  holds no members, as it does on a fresh device: the rewind clears its member rows, unless
  this device's unsent membership of it is still to be sent
  (`test/cloud-restore-milestone-members.test.ts`). The plan and a blocker set have no such
  shape; each reaches the log only as its whole list. An open record about the plan or a
  milestone's members is about the list, not the issues in it, so it outlives the issues the
  rewind removes: each side loses them, as the list does, and a record whose sides then
  agree closes (`test/cloud-restore-open-list-record.test.ts`). Kept whole, resolving to the
  side that named a removed issue failed for ever.
  An attempt the epoch holds takes the epoch's end fields, all seven together, unless this
  device still has to send an operation on it: its `attempt` update, or the
  `attemptTransition` that tells the end. When only the transition is left, the update the
  restore rewound is sent again after the read, so no device reads the transition over an
  open attempt. The apply rule keeps an end over a
  state that is not an end (a stale pause must not reopen an attempt a steal ended), which
  is right for the log but not for a restore: under that rule an attempt that ended after
  the backup would stay ended on every device that had pulled the end, while a fresh device
  read it running or paused. The restore therefore takes the epoch's end fields as they are
  (`test/cloud-restore-attempt-end.test.ts`).
- **What the rewind removed claims nothing afterwards.** The provenance a re-bootstrap puts
  back is this device's unsent work only: an acknowledged operation is in the log, whose
  snapshot says who wrote each field, and one a restore rewound wrote nothing this device
  still holds. Put back too, a member add the restore rewound went on claiming the membership
  and withheld one written into the new epoch. Nor is an empty list nobody here wrote
  contested by the version alone — a device still counts the operations it rewound — so a
  membership sent again into the epoch lands where it was rewound
  (`test/cloud-restore-resent-membership.test.ts`). And a blocker set the epoch does not hold
  loses its version: an issue's create carries the blockers it was made with, and applies
  them only when the log holds no set of its own for the issue, which a fresh device applies
  after the issue whatever the order; sent again after the set, the create replaced it on
  every device reading the tail (`test/cloud-restore-resent-create-blockers.test.ts`).
- **Work that was never pushed is kept, and reaches every device.** An entity with an
  operation in this device's outbox that no service acknowledged is kept, with whatever it
  names that the epoch lacks — a comment's issue, an issue's parent, project, status and
  kind. So is whatever **every** unsent operation names, create or edit alike, transitively:
  an unsent edit of an issue the backup holds, naming a status, kind or project made after
  the backup, a blocker set naming a later issue, the plan or a milestone's members naming
  one (`test/cloud-restore-unsent-referents.test.ts`). Kept only through the entity, those
  were removed while the edit was still sent. All of it is sent into the epoch: its queued operations as they are, and a `create` of each
  kept entity the queue holds no create of, the whole entity as this device holds it, as a
  heal sends one ([below](#a-workspaces-history-reaches-the-service-when-it-first-synchronizes)).
  Built-ins are never sent: every device installs them. A kept entity's `create` is journaled
  after the queued work that kept it, so the queue is then put in an order every receiver can
  apply as it goes: each operation after the pending `create` of whatever it names (an unsent
  comment after its issue's create sent again). Otherwise the queued order stands; the
  operations trade the client sequences they hold, and keep their ids. A device that made
  the restore has moved its epoch already, so its next sync reads the epoch before it pushes,
  and the rewind sees that work before it is sent. What a restore rewound can leave an issue kept here on a
  stand-in with its number now free: it takes the number back.
- **Work already done in the epoch on a row it lacks is kept too.** A device that followed
  the restore on a build that did not rewind held every rewound row, and could edit one —
  its operations in the epoch then name entities the epoch does not hold. Rather than drop
  that work everywhere, a device reconciling keeps whatever the epoch's own entities name and
  do not hold — the issue an edit with no create is of, the issue a comment is on — when it
  holds it, and sends it as a `create`: the same rule as unsent work, because both are work
  a person did that the epoch has no row for, and dropping it would discard it silently on
  every device at once. Until a device that holds it reconciles, other devices set the
  dangling entities aside (see
[No entity can stop a sync](#no-entity-can-stop-a-sync)).
- **A restore an older build followed is noticed after the upgrade.** The database records
  the epoch this build last reconciled it against (`sync_reconciled_epoch`). A device whose
  epoch is not that one — it followed a restore under a build that did not reconcile, which
  hydrated the new epoch on top of everything it held — reconciles on its first sync by
  this build, the applier's catch-up re-read included; so does every database this build has not yet reconciled.

Every device, and a fresh one, then holds the same on every synchronized column — pinned as
a test by the property registry's restore step (`test/sync-mutation-convergence.test.ts`), and
by `test/cloud-restore-rewind.test.ts`, `test/cloud-restore-identity.test.ts` and
`test/cloud-restore-older-build.test.ts`, in the service's fold and the tail fold. A row
nothing ever journaled or applied, and one whose operation was withheld as larger than the
service takes, is this workspace's own and never on any timeline: a reconcile leaves it, and
the heal is what sends the first.

### What the server cannot do

Three platform facts the protocol is shaped around, so that nothing is designed
against a capability that does not exist:

- **There is no cross-request transaction.** None. A batched set of statements is
  a real SQL transaction and rolls back whole on any failure, and that is the only
  atomicity primitive available. Any design needing a transaction to span two HTTP
  requests — a multi-request bootstrap, a lock held across a round trip — is
  unimplementable and must be redesigned rather than approximated.
- **There is no separate coordinator, and none is needed.** The database is
  single-threaded and processes queries one at a time, which is exactly the
  serialization a coordinator would add. Sequence assignment is done in SQL: one
  statement reserves `N` slots by incrementing the high-water mark, and the
  inserts compute their own positions from the reserved window, all inside the one
  atomic batch. Nothing reads a number into application code and writes it back —
  that is the lost update this design exists to avoid.
- **`RETURNING` is not relied on.** The push response is derived from the
  pre-push watermark plus each statement's own applied/not-applied result, so the
  response is correct whether or not `RETURNING` is available. Deriving the response
  with `op_id IN (…)` is also forbidden: bound parameters are capped at 100 per
  query and that lookup would break at the batch sizes above.

**Sync never transports a database file.** No `staple.db`, no `-wal`, no `-shm`,
no `VACUUM INTO` output, in either direction, for sync or for backup. Operations
only. A SQLite file copied between machines carries page-level state that has
nothing to do with what the two repositories agree about.

## A workspace's history reaches the service when it first synchronizes

Every workspace that existed before it connected was written while the journal was
disarmed — no device id on the machine, so
[no outbox rows and no version rows](#the-journal-seam-and-what-it-owes). The outbox
is a record of what changed after arming, not of what exists, so without more a
connected workspace uploaded none of its history: the first sync reported *"Pushed
nothing"*, a second device hydrated an empty repository, and the first edit to a
pre-connect issue reached that device as an operation on an entity it had never
received, which the pull loop deferred for ever. That is every real workspace,
because every real workspace predates its connection.

So a database **seeds** the repository: it uploads the state it already holds as
ordinary operations. The code is `src/core/cloud/seed.ts`; the tests are
`test/cloud-seed.test.ts`, whose pre-connect data is made through the real CLI in a
home that has never connected.

**When.** At the first `staple cloud sync` after connecting — by a human, or by
automatic sync a human turned on — and never at `connect`. Connecting is the
consent to upload this repository's data, but it is not consent to synchronize now:
[a successful connection leaves sync manual](#three-consents), and a connected
workspace in manual mode stays exactly as silent as before. The seed runs inside
`syncRepository`, which is the only path either kind of sync takes, so it follows
the same consent rules as every other upload and needs none of its own. `connect`
says, before anything is sent, what the first sync will upload.

**Exactly once per repository per database.** The seed is one local transaction:
the operations and a record that it happened commit together, so however the
process dies it has either seeded or not. The record is a device-local `meta` row,
`sync_seed`, holding the repository id and what was done. Not a column: a column is
a workspace migration, the migration number is what every operation carries as
`schema`, and a device receiving a page stamped above its own schema refuses it
with `schema_ahead` — one bookkeeping column would make every device on an older
build refuse every operation this build emits. `meta` keys outside `setting:*` never
replicate, so the row never leaves the machine. It names the
repository because `staple cloud fork-id` mints a new one, and a fork has received
nothing, so it owes a seed of its own — which is also what finally makes a fork's
outbox, dropped by `fork-id`, reach the new repository.

**Resumable.** The upload is the ordinary outbox push: acknowledged operations drop
out, and a batch whose acknowledgement was lost is re-sent with byte-identical ids
and absorbed as `duplicate`. Deciding the seed takes one read of the snapshot and
writes nothing, so a death there costs a re-read.

**What travels.** Everything the repository does not already hold, in an order a
receiver can apply: settings, statuses and their order, kinds and theirs, projects,
issues parents first, blocker sets, comments, document revisions, milestones, and
the plan. A built-in status or kind still carrying the label and category it was
installed with is not sent — every device holds it already, by construction — and
a vocabulary order is sent only when it differs from the one a receiver would build
by appending, which is where a receiver puts an entry it has never seen. A built-in this
workspace **removed** before connecting is sent as a `delete` when it seeds an empty
repository; a repository that holds data and says nothing about that built-in implies
it, and what the repository holds it keeps, so on joining such a repository the
built-in comes back and the sync reports that it replaced the removal.

**"Empty" means no data, and the prefix declaration is not data.** Every first device
declares the repository's prefix, an empty one too. Counted as an item, it would make a
repository an empty laptop joined first look like one holding data, and the workstation
that joins next — the one with the real work — would give up its own kind order and its
removals of built-ins, on its own machine, and every device would converge on that
(`test/cloud-vocabulary-lifecycle.test.ts`, "a repository an empty device joined first").

**A blocker set carries each edge's own author and time** (`edges`, beside `blockedBy`),
from the seed, a create and `setBlockedBy`. The applier writes each edge from them, else
keeps an edge it already holds as it holds it, else takes the operation's, because
deleting and re-inserting the whole set with the operation's actor and time would make the
seeding device rewrite the times of its own edges when its seed comes back, and every other
device date all of an issue's edges with one instant. A set
from a build that sends no `edges` is given its facts by the device that applies it in the
ordered tail — the operation's actor and time for an edge it added — and that device
journals the edges as it now holds them, so the fold carries them to a device that
hydrates, which has no operation to take them from (`test/cloud-relation-provenance.test.ts`).

**An edge a create adds to another issue's set is an addition, never a set.** A child made
to block its parent until done, and a blocker finding (`foundInBlocks`, the scope it was filed
to block), carry their one edge in their own create; every applier adds it to the target's set
and never journals or replaces that set. Two devices filing blockers against one ticket offline
both keep their edges. A set written to the target earlier in the log does not drop the edge
(`keepChildEdgeAgainstEarlierSet`, and `keepChildEdgesInLogOrder` for a device that hydrates);
one written later does (`test/cloud-finding-sync.test.ts`).

**Every field travels in one spelling, and every write of a status move travels whole.**
The journal names each field once, by its field name (`oneSpelling`), and the fold treats
`updated_at` and `updatedAt` as one field, keeping the one written last; a device reading
an older Worker's snapshot keeps the spelling written last by its provenance, so a stale
`updated_at` never wins on a fresh device after a vocabulary migration.

**Where nothing says which spelling came last, the column's wins.** An older build
journaled a create by field name and each later edit by column, and the Worker before this
one kept both keys, so a backup it made — and every epoch restored from one — holds both
spellings of an edited field with no provenance at all. Applying them by field name would
put the value at creation back — an edited estimate reverted, an edited criterion restored,
a finished issue's `completed_at` lost — on every device and every fresh one. The column's spelling is the later value in every such entity written while the
Worker of this build was live, or before any client of this build synchronized: until this
build only an edit wrote that spelling, and from this build on the Worker's fold drops the
other spelling whenever one is written. The one exception is a window no deployment should
open — a client of this build editing a field (it journals the field name) while the Worker
before this build is still live (it keeps both keys), followed by a backup and a restore:
that edit is then the field name's, with no history, and is lost on every build. So **the
Worker is deployed before the client** (`worker/README.md`), which leaves the window empty.
The column's spelling is kept wherever both arrive without history: the service's fold and this device's tail
fold drop the field name's (`columnSpellingWins`), the snapshot reader prefers the column's
in a tie (`latestSpelling`), and so does the applier and the seed's survey.

A status move — derived for an ancestor, a gate, an approval, a send-back, a checkout —
journals every column it wrote, `status_version` and `updated_at` included; journaled as
`{ status, derived }` those changed on the moving device only. A project's create and
updates carry its own `createdAt` and `updatedAt` (`test/cloud-field-spelling.test.ts`,
`test/cloud-derived-moves.test.ts`, `test/cloud-project-times.test.ts`). Since then no path
names its columns at all: see [The journal records what changed, by row](#the-journal-records-what-changed-by-row).

**The first device and a device joining a repository that has data are one rule:**
*upload every local entity the repository does not hold, and take the repository's
state for everything it does.* On an empty repository that is everything this
device holds. Entity ids are UUIDs, so two independent histories share no issue,
comment or project; what they can share is a name, and names are settled like this:

- **The repository's names win, and this device's yield.** The repository's issue
  is already `STA-5` on every connected device; this device's `STA-5` has never been
  seen by anybody. So a local issue whose identifier the repository uses is
  renumbered to the next number above both — and gets a comment saying so, because
  the old number is already in somebody's commit message: on this machine the old
  number keeps resolving and hub cross-links follow it
  ([Identifiers](#identifiers-and-other-unique-values)), a search for the old identifier
  (`staple ls -q`, `list_tasks`'s `q`) finds the issue through the same alias, and the
  comment is the record every other device receives, which `staple show` prints. It is
  worded to be true on every device that reads it: it names the workspace the issue was
  created in, never "this machine". Before any of that, a workspace whose prefix differs from the
  repository's takes the repository's and moves its issues into that numbering
  ([The prefix](#the-prefix-is-the-repositorys-the-slug-is-the-machines)). A project slug the repository uses gets a free
  suffix. An issue retry key (`idempotency_key`) or a live external origin the
  repository already holds is cleared on the local duplicate. Each of these happens
  before anything is applied or uploaded, which keeps every `UNIQUE` index on both
  sides reachable: a collision left for a receiver would be a constraint failure
  that fails its page for ever. Without the renumbering, the incoming repository
  issue took the provisional `STA-5+1` and an identifier conflict opened for a
  disagreement no two devices were having.
- **What the repository holds, it keeps.** A status, kind or setting of the same
  name, and anything a copied database shares by id, takes the repository's value.
  Every local value that replaces is reported by name, before and after, in the sync
  output and in `sync_seed`; a value this device never chose — a built-in label
  still at its default — is not a replacement and is not reported.
- **What this device adds to a repository collection, it keeps.** A local issue in
  this device's plan is appended to the repository's plan, and the same for a
  milestone's members and an issue's blocker set. Those are ordinary `replace` and
  `update` operations against the repository's version of the collection.
- **The pre-join journal is replaced by the seed.** A workspace can have been armed
  for part of its life — any other repository connected on the same machine mints
  the device id every workspace arms with — and its outbox then holds updates to
  rows whose create was never journaled, allocated before the creates they need. A
  push sends in allocation order, so that journal cannot be sent as it stands. The
  seed carries every local entity's current state, which already contains every
  effect those operations described, so they are dropped, together with the
  versions and the field record they counted.

The sync reports which case happened, in these words: *"Uploaded N existing items
(…). The repository was empty, so this workspace's history is now the
repository's."* or *"This repository already had data (N items); bootstrapped from
it, and N items of this workspace's were added (…)."*, followed by every
renumbering, cleared token, merge and replaced value.

**The operations are ordinary operations**, and fit [the envelope](#the-operation-envelope)
unchanged: each takes a `client_seq` from `client_seq_high_water` and an id derived
from the repository, the epoch the database is on, the device and that sequence. The
seed's operations are `create`s, and a create records no provenance, so a seeded
entity has no `sync_field_writes` rows — the same line the journal and the server's
fold draw. Its version is **set** to the number of operations the service will hold
for it, not bumped: conflict detection compares every device's counter for an
entity, and only works when they count the same operations, so a counter carried
from a pre-connect journal or a forked repository would leave this device
permanently ahead of every device that hydrates the entity, and a counter that is
ahead stops seeing concurrent edits as conflicts. After a seed, disjoint edits on two
devices converge and an edit to the same field is contested on both, as anywhere
else.

**Chunked like any push.** Batches are sized from `capabilities().maxBatchSize`, as
for every push. D1's 100-bound-parameter cap does not reach them: the Worker binds
one statement per operation and looks duplicates up through one `json_each`
parameter.

**What cannot go, and says so.** The service refuses a payload over `maxOpBytes`
(512 KiB) for the whole batch, so one oversized operation would fail the same push
on every sync and nothing behind it would ever leave. The seed decides instead. A
document revision is immutable and nothing names it, and a comment is written once and
named by nothing, so an oversized one is left behind and named. Anything else is a row
other rows depend on; the seed refuses, names it, writes nothing, and the fix is to
shorten it and sync again. A revision
whose issue no longer exists (see Known limits) is named and left behind, because no
device could place it.

**A database that synchronized under a build that did not seed** is healed once, on
its first sync by a build that does. It has been synchronizing, so an entity it
holds and the repository does not may be one a restore rolled back — which the
restore meant, and re-uploading would undo. A heal therefore sends only what is
provably this device's and provably missing: an entity nothing ever journaled or
applied, an entity the repository holds only as updates with no create, and an
entity with unsent operations and no create anywhere in the outbox. A repository
issue that arrived while a local one sat on its number gets the number back, its open
identifier conflict closed on the record. A device that stopped on the old build's
edits — ones naming rows nobody had uploaded — gets past them on its next sync by
[reading the snapshot](#ordering-cursors-and-epochs), which the heal has made complete.

**A heal sends what is already queued first, under the ids it was queued with, and
never gives an operation a new id.** Any unacknowledged operation may have landed
with its acknowledgement lost — a dropped connection, a killed process, automatic
sync's budget aborting the request — and only its own id comes back `duplicate`; the
same operation under a new id is applied a second time, at a later `seq`, over
whatever landed in between. For example, if A's edit lands with its acknowledgement
lost, Y sets a newer title, and A heals under a new id, the log reads A, Y, A, and every
device that hydrates afterwards gets A's older title. Sending the queue first
also means the survey the heal decides from already counts it. The cost is that a
queued edit can reach the service ahead of the create the heal sends for the entity it
names; a receiver that meets it there recovers from the snapshot, and out of order is
recoverable where applied twice is not.

**Two syncs of one database at once seed once.** A manual `staple cloud sync` can
overlap an automatic one started by an MCP write or the UI, and nothing but the
database's write lock serializes them. So the seed decides whether it is owed — and
whether this is a join or a heal — inside its own transaction, under that lock, and
the second sync to reach it finds the record and does not seed, because a second seed
from state the first had replaced would create every entity twice on the service and
leave this device's counters never agreeing with anyone's again.

## Deletion is a tombstone

**No surface deletes an issue or a comment** — not the CLI, not MCP, not HTTP. Their
rows leave only by `ON DELETE CASCADE` when a parent goes, or by a restore's rewind
([A restore rewinds](#a-restore-rewinds)), and `comments.deleted_at` is the schema's
only soft delete. For them, the rules below are what a delete surface has to meet
if one is added: a replicated system that acquires deletion without tombstones
acquires resurrection at the same time. For the entities that are deleted today
(below), they are how it works.

Nothing synchronized is ever hard-deleted as a replicated act.

A `delete` verb writes a tombstone row — `(entity, entityId, deletedAt,
deviceId, opId)` — and the local row is removed only after the tombstone is
durable in the same transaction. Applying an `update` for a tombstoned entity is
a **no-op, not a resurrection**: the tombstone wins regardless of arrival order,
which is what makes convergence order-independent.

What is deleted today are the entities keyed by a name rather than a UUID — statuses,
kinds, settings (a reset is a `delete`) — and projects. Each is tombstoned on every
device that applies the delete **and on the device that made it**, at once: until its
own delete comes back, that is its only record that the entity is gone. Built-ins
included: removing a built-in status or kind is allowed locally, under the same guards
as any other, so it is removed on every device, and the issues its `--migrate-to` moved
travel as their own `issue.update`s — the receiver never re-runs a migration.

**A removal and a move into it.** Locally an issue never holds a status or kind its
workspace does not define: removing one an issue holds is refused without `--migrate-to`.
Across devices the removal and a concurrent move into what it removes were each legal
where they were made, and the issue ended on a status no device defined. So every removal
names a target — the `--migrate-to` it was given, or, when nothing held it where it was
removed, the first remaining status of the same category (the first remaining kind) — and
carries it as `migrateTo`. Any device that finds an issue on a removed status or kind moves
it there: applying the removal while an issue holds it, or applying a move into one it
has already removed. The device whose own write was involved — the removal or the move —
journals where the issue went, so the log agrees and a device hydrating later reads it
from the fold. A device that knows a removal only from a snapshot, which drops a delete's
payload, uses the same rule on the category the snapshot still shows, until that
settlement arrives. A voided ticket is the exception: wherever the removal sends the rest, it
stays in a cancelled status ([semantics.md](semantics.md#voided-records)) (`src/core/vocabulary-targets.ts`;
`test/cloud-vocabulary-removal-race.test.ts`).

**A `create` is the one thing a tombstone yields to.** A key reused after a delete —
a status removed and added back, a setting reset and set — is somebody deciding, after
the delete, that the entity exists again; it is not a late edit. So a `create` lifts the
tombstone and the entity begins again from its payload, in the service's fold and in
every applier alike. Everything after the delete that is not a create stays turned away.
To make that true end to end, a set that follows a reset is journaled as a `create`, and
a delete followed by a re-create inside one mutation (a batched remove-and-add) is sent
as that create rather than merged into a delete. Without that rule the fold would treat the
tombstone as final: every device that hydrated from the snapshot would keep the entity
deleted while every device that read the ordered tail applied the second create
(`test/cloud-vocabulary-lifecycle.test.ts`, `worker/test/snapshot.test.ts`).

Tombstones are retained for the compaction horizon (below) and no less. A
tombstone dropped while any device's cursor is still behind it is exactly how a
deleted issue comes back to life, so compaction is bounded by the oldest live
device cursor and by nothing else.

`comments.deleted_at` is a soft delete that already exists and stays a field
update, not a tombstone — a redacted comment is still a comment. Hard deletion of
a comment row is a tombstone like anything else.

**Compaction preserves**: every unacknowledged outbox operation, every tombstone
newer than the oldest live cursor, every operation newer than the oldest live
cursor, and the conflict records referenced by any unresolved or recently
resolved conflict. A device that has not synced for longer than the horizon is
not silently broken — its next pull returns `epoch_changed` and it re-bootstraps.

Pruning **acknowledged** outbox rows is routine and safe, and it is safe only
because `client_seq_high_water` lives outside the outbox
([above](#client_seq_high_water-is-allocated-never-derived)). Compaction must
never be the thing that decides what the next operation id will be.

## Conflicts are preserved, never resolved silently

**A resolution converges on every device, for every field that can conflict** — an issue
field, the plan, a milestone's members and dates, a status or kind label, the status and
kind order, a setting, a project name — resolved either way. A setting's record holds the
setting's value, not the envelope it is stored in (otherwise a "local" resolution would
write the envelope back and every device would hold it twice wrapped), and a resolution
writes a field under its field name (`targetDate`, which the milestone applier reads; under
the column's spelling, a milestone date resolved on one device would change on none)
(`test/cloud-conflict-resolution-matrix.test.ts`).

**Two revisions written as one number both survive, placed by the log.** A document
revision is immutable once written, and its number is its document's next, decided on the
device that writes it — so two devices that each write revision N before seeing the other's
send two different revision N's. If each device kept the first to arrive and the service's
fold the last, one writer's text would exist only on its own device, and no record would say
so. So there is one placement, and every reader of the log uses it — the applier, the
service's fold, the tail fold and the test service share the rules in
`src/core/cloud/revision-placement.ts`. The Worker also applies them to its indexed
checkpoint reads (`worker/src/fold-revisions.ts`).

- **Taken in log order, each revision is the first free number from the one it claimed
  upward.** Its body, author and time are kept, and when it moved, "renumbered from rN to rM:
  written at the same time as another rN, which the repository's log holds first" is added to
  its change summary.
- **A revision the log already holds is not a second one.** It is the same revision when it
  has the same body and `instructions` flag, and the same author where both have one.
  An absent flag means false. A concurrent edit that only toggles the flag gets its own
  number. Time is ignored because older builds could stamp the same revision a millisecond
  apart. Comparing timestamps would give each of those revisions a second number.
  A revision is matched at or above the number it was written as (a
  revision sent again under the number it moved to says that number in its summary); below
  it is an earlier revision, and a document put back to an earlier text is a new revision.
- **Only this device's own revisions the log has not reached yield** — written here and not
  sent, or sent and given a later seq. When an earlier revision in the log takes a number
  one of them holds, every one of them is placed again after it, in the order they were
  written, by the same rule, and each that moved is sent again under its new number, so a
  device on an older build, which keeps whatever reached it first under a number, receives
  the text too. Moving only the one in the way past the highest would leave a writer with
  two revisions in flight holding them backwards, its older text as the current document.
- **A snapshot is the log's placement.** Joining, re-bootstrapping or re-reading, a
  revision's number is the one the log settled on, and it replaces what this device held
  there: a revision it holds that matches by content moves to that number and takes the
  log's time, author and summary, with no copy and no renumber. Once the read is complete,
  its own revisions the log has not reached are placed after the log's, and one it holds
  that the log does not is dropped (not by a join, whose rows are the workspace's own, nor
  from a fold before this build), so a device that joined from a fold which had merged two
  same-number revisions into one row does not keep that row on its re-read and move the
  log's earlier text up as if it were the newer. A revision of this device's own the log has not
  reached keeps its own time and author, but where the log holds that very revision it takes
  the log's summary, so a writer whose r1 the log placed at r2, with the answer lost, that
  restores a backup holding it and sets its own aside to r2 for the log's r1, says what every
  other device says of the move (`test/cloud-restore-renumbered-revision.test.ts`).
- **The head is the highest revision, dated by it.** `documents.updated_at` is the highest
  revision's time, not the last one applied: a revision sent again under its new number
  arrives after the ones above it, and would otherwise stamp the document with its older
  time on every device reading the tail.

Nothing is dropped, and every device and a fresh one hold the same numbers
(`test/cloud-document-revisions.test.ts`, worker `snapshot.test.ts`, and the registry in
`test/sync-mutation-convergence.test.ts`).

**No path applies last-write-wins.** Not for `updated_at`, not for `seq`, not for
"the server is authoritative". A conflict is data, and resolving it is a decision
a human or an agent makes on the record.

Detection is field-scoped: an incoming operation conflicts when its `baseVersion`
is behind the local entity version **and** its payload field set intersects the
fields changed by the local operations in between. Disjoint field sets are not a
conflict — two devices setting `priority` and `estimated_seconds` on one issue
both apply, and the version bumps twice.

The second condition is read off `sync_field_writes`, which holds **the newest
write of each field of each entity** — the version it moved off, and the
operation and device that made it. Every path that can change a field writes it:
a locally journaled mutation from the journal seam, an applied remote operation
from the apply path, and a value folded into a
[bootstrap snapshot](#per-field-provenance-through-a-snapshot). For ordered collections the condition is still
[dropped](#ordered-collections-replicate-whole-not-row-by-row), because there is
one field and the version comparison already carries the whole answer.

It is not read off the outbox, because the outbox is the wrong witness. It is a
queue of what this device has to *send*, and the question is what this device
*holds*:

- **A relayed value was never in it.** A device that applied another device's
  `title` journals nothing — that is [obligation 4](#the-journal-seam-and-what-it-owes) —
  so it would hold a title somebody had chosen with no row naming it, and hand it
  to the next stale write in silence.
- **It is emptied.** [Compaction](#deletion-is-a-tombstone) prunes acknowledged
  rows as routine, after which even the *author* can no longer defend its own
  edit.

**Detection that expires with housekeeping is not detection.** The field record
does not expire: only the newest write per field is kept, so it is bounded by
live entities rather than by history and nothing time-based ever prunes it.
Compaction removes rows for **tombstoned entities only** — an update to a
tombstoned entity is a no-op regardless of arrival order, so those rows could
never have been evidence for anything.

One limit is real and it is not hidden: a database upgraded to schema 11 whose
outbox had already been compacted has nothing to backfill from. There `localOpId`
is `null`, both values are still retained in full, and the
[settle rule](#ordered-collections-replicate-whole-not-row-by-row) is what closes
a record whose id no other device computes.

### Per-field provenance through a snapshot

A device that **bootstrapped from a snapshot** holds values it neither authored
nor relayed. Held with no provenance at all, they would let the next stale write
to an inherited field be accepted in silence.

Recording the snapshot's fields wholesale would have been *wrong*, not merely
incomplete. A `create` carries the entity's whole field inventory, defaults
included, so under that rule a later `priority` edit would contest a `medium`
nobody ever chose — manufacturing conflicts out of defaults, which is worse than
silence.

So the fold carries it. Each snapshot entity ships `fieldWrites`: for every key a
**non-`create`** operation touched, the version that write moved off, the
operation id, and its timestamp. Keys only a `create` carried are absent, which is
the whole distinction — a key present is one somebody set, a key absent is one
that arrived carrying its default. That is the same line the journal seam draws
for local writes, so a bootstrapped device ends up holding field-for-field what a
device present for the entire log holds, and the two answer detection identically.

`fieldWrites` is a sibling of `state`, not a transformation of it: a collection
still arrives identically whichever half of a bootstrap carried it (see
[Bootstrap is a snapshot cutoff plus the ordered tail](#bootstrap-is-a-snapshot-cutoff-plus-the-ordered-tail)). It is bounded by fields written per
entity — a subset of the state's own keys — so the fold grows with live data and
with no term in history, the same bound the field record itself has.

A **backup** stores the fold without it. A restore materialises into a new epoch
that restarts entity versions and re-mints operation ids, so provenance from the
old epoch would name a timeline that no longer exists.

The restored epoch then carries whatever its own materialised operations leave,
and that is not nothing. An entity materialised as a `create` leaves no claim at
all; an ordered collection materialises as a `replace` — that is what
`materializedVerb` is for — and leaves one. So the guarantee is not "no
provenance". It is that **a restore leaves no claim that can outrank a later
write**: a materialised operation is its entity's first in the epoch, so the claim
sits at `baseVersion 0`, and every device hydrates the restored epoch at version 1
before it can write anything, so `base_version >= 1` can never select it. What the
claim buys is attribution — a plan contested after a restore names the restore
operation, which every device computes identically, instead of naming nobody.

There is no cheaper rule that would exclude it. "Skip the entity's first
operation" looks like the tidy generalisation of the create exclusion and is
wrong: an ordered collection's first operation *is* a `replace` in ordinary use,
because `QueueStore.recordPlan` never journals a create. That rule would strip
provenance from the first plan anybody actually chose.

**A re-bootstrap clears the field record.** Every row in it is denominated in the
epoch being left behind — a `base_version` on that epoch's counter and an `op_id`
minted in it — and an epoch bump makes both worthless. Keeping them is not
conservative: a re-bootstrapped device would contest an ordinary post-restore edit
using a row from the discarded timeline, while the device that made the edit
recorded no conflict at all. `beginBootstrap` therefore clears it for the same
reason it already clears `sync_applied`. The versions still stay, because they
govern what this device will go on to *emit*; a field write is never emitted, only
read, and a stale answer to "have I written this since version X" is worse than no
answer. What clearing would lose on its own — provenance for operations still
sitting in the outbox — is replayed back from the outbox once the snapshot half
completes, since that is the one thing a re-bootstrap deliberately preserves.

A conflict record retains both sides in full: entity, field, base value, local
value, remote value, both `opId`s, both `deviceId`s, both timestamps — except
that `localOpId` is `null` when the operation that produced the incumbent value
is not nameable here. Unrelated operations keep flowing while it sits unresolved
— one contested field does not stop the repository.

Resolution emits a **new** write and a `conflict` operation carrying the decision.
The client pushes the write through its decision in one atomic batch, including
any intervening operations such as an attempt end and its own decision. Otherwise
another device could push between them and the last write in the snapshot could
disagree with the last decision in the log. If the group exceeds the service's
batch limit or a member exceeds its byte limit, the resolution stays queued
intact and sync reports `payload_too_large`.
Both sides of the record survive resolution and compaction. The journal deduplicates
replays by operation id.

**Explicit decisions about the same field follow log order.** A and B can each
disagree with C and decide independently, one from A–C and one from B–C. C closes
both records on the first decision and saves its `seq` on both. When the second
decision arrives, C can tell it is later even though its record is already closed.
A device deciding locally fills in the positions when it pulls its own decision.
Until then, an earlier decision for a record it just closed cannot displace its
choice. Older clients left the position empty on sibling records even after
sync. A decision is pending only if the journal shows this device made it
and the record it named still lacks a position. The journal's field writes
survive outbox compaction and show which other fields the decision settled.
Equal timestamps don't order decisions, and an equal choice can still
change the field if another decision intervened. This keeps the devices reading
the log in agreement with a fresh snapshot (`test/cloud-competing-decisions.test.ts`).

Ordered collections conflict whole ([above](#ordered-collections-replicate-whole-not-row-by-row)):
both plans are retained and the human picks one, or edits a third.

## Claims: a local checkout is not a global lease

[semantics.md](semantics.md#claims-liveness-and-takeover) describes the local model — an explicit claim, no
sweeper, no TTL, no expiry, takeover only when a human says "continue". None of
that changes when a repository is connected. What connection adds is a way to make
a claim globally exclusive; a disconnected repository cannot, and does not imply
that it does.

**Offline, a checkout is local-only.** It still refuses a fresher holder on this
machine, it still refuses through gates and blockers, and it still records
`claim_stolen`. It says nothing about the other machine. So the claim payload
grows a scope, and every surface reports it:

- `claim.scope: "local"` — this database only. No global exclusivity is claimed.
- `claim.scope: "lease"` — a server lease is held; the claim is globally exclusive.
- `claim.lease` — `{ fencingToken, serverExpiresAt }` when the scope is `lease`,
  and `null` when it is `local`. The two facts a local checkout cannot supply, so
  a reader can **confirm** the distinction instead of trusting the word. Both are
  the server's values; rendering `serverExpiresAt` is allowed, deciding from it
  is not.

`scope` is reported by the everyday read surfaces — `ls`, `show` and `inbox`, and
their MCP and HTTP projections — not only by the lease commands. A field visible
only to a reader who already thought to ask about leases does not prevent the
mistake it exists to prevent, because the agent about to make that mistake is
running `inbox`.

An agent that reads `local` and behaves as though it read `lease` is the failure
this field exists to prevent. Offline acquisition is **allowed** — refusing to
work without a network would be a worse tracker — and it is *labelled*, not
silently upgraded on the next sync.

**Connected, exclusivity comes from a fenced server lease.** Acquisition is a
server round trip; two devices racing produce one winner and one `conflict` that
is not retryable. Every lease carries a monotonically increasing fencing token and
a server-authoritative expiry. Renewal is a bounded, observable heartbeat.
Completing or releasing a remote task presents the fencing token, and a holder
that was expired, stolen or revoked is rejected — a stale token can never write,
however convinced its holder is. Client clocks have no authority over expiry.

Pulled lease operations project deterministically onto `checkout_agent` and
`checkout_at`, so `ls`, `show` and `inbox` keep rendering the fields they already
render; the token and the server expiry live in the sync tables, not in new
`issues` columns.

Takeover stays explicit. `--steal-if-stale` and `--if-stale` still mean what
[semantics.md](semantics.md#claims-liveness-and-takeover) says they mean; connected, they additionally
require the server to agree the lease is stale. There is still **no sweeper and
no automatic takeover**, on either side of the wire.

## The hub registry is a set, not a map

Two reasons keep the hub machine-local by default: `workspaces.path` is an absolute
filesystem path, and cross-repository topology is not a repository's business. Both
hold, and neither is weakened here.

What the registry separates is the **paths** from the **set**. Which workspaces
exist, what they are called, what prefix each one holds and which of them block
each other are facts about the person's work, not about this computer's disk.
Where each one happens to sit is a fact about the disk and stays on it.

So the hub publishes a set:

| In a hub backup | Not in a hub backup |
|---|---|
| `repository_id`, `slug`, `prefix`, `kind`, `added_at` per workspace | `path` — the original objection, and it stands |
| `cross_links`, each end by its workspace's `repository_id` and the issue identifier, with the slugs for display | `last_seen_at`, `hub_events`, `registry_optouts`, `cross_link_changes`, `meta.schema_version` |
| The hub's own id | **Any task. There is no issues table in `hub.db`.** |

That last row is the one to say out loud, because a person will reasonably assume
that backing up "the hub" backs up their work. It does not. Issues, comments,
documents and attachments live in each workspace and are backed up per workspace,
under that workspace's own backup consent. Every surface that offers a hub backup
has to say so in those words.

**Topology still does not ride in a repository's channel.** A hub backup is not
reachable from any workspace's sync or backup; it travels under the hub's own
identity and its own consent or it does not travel. When it does travel, the
disclosure is real: a machine that publishes its registry tells the service the
names, prefixes and identities of every workspace on it, and that they sit
together. So it is paid for explicitly — a separate consent, granted by itself,
with that sentence in front of it.

### The hub is a repository, and that is the whole mechanism

The service is repository-scoped end to end: a credential resolves to exactly one
`repo_id`, a backup is a fold of one repository's operation log, and a restore
materialises that fold into a new epoch of the same log. There is no second storage
shape and no route that accepts a blob.

So the hub is a repository, scoped by its own identity, and **its operation log
carries the registry**. Backup is then the existing fold and restore is the existing
snapshot. The registry adds no persistence mechanism at all, which is why this shape
was chosen over inventing one.

Two entity kinds, at protocol 2:

| Entity | Key | Payload |
|---|---|---|
| `registration` | the workspace's `repository_id` | `format`, `slug`, `prefix`, `kind`, `addedAt`, all on the `create` only |
| `crossLink` | `rid/` + the blocker's `repository_id`, blocker identifier, blocked `repository_id`, blocked identifier, each percent-encoded, joined with `/` | on the `create`: `format`, `blockerWs`, `blockerIdentifier`, `blockedWs`, `blockedIdentifier`, `type`, `present: true`; on an `update`: `format` and `present` only |

**A link follows its issue when the issue's identifier moves.** A link names each end by
identifier, here and in `cross_links`, and an identifier can move after the link was made:
sync settles two devices' claims on one number, a joining workspace yields numbers its
repository uses or takes its repository's prefix, a resolution moves an incumbent aside.
Every such move is recorded in the workspace and carried to this machine's hub at the end
of each sync and after each resolution (`src/core/hub-follow.ts`). Each link made before
the move is rewritten to the new identifier — one made after it, naming the old number,
means the issue that holds that number now and is left alone — and the move is recorded
as this machine's acts on the registry, the link under its old key removed and under its
new key added, so a publish retracts the stale key rather than leaving it for another
machine to adopt (`test/cloud-hub-links-follow.test.ts`).

They are two entities rather than one blob because the fold is per entity and is
last-write-wins: one entity holding the whole registry would make every publish
rewrite every workspace, so two machines editing two different workspaces would each
supersede the other's row. **The granularity of the entity is the granularity of the
conflict.**

`replace` and `renumber` are refused for both, by name and not merely by falling
outside the ordered-collection allowlist. Neither is an ordered collection, and
`renumber` is about identifiers the hub does not own.

The cross-link key is an **encoding, not a hash**: `encodeURIComponent` escapes the
separator, so distinct four-tuples cannot collide, and a log row stays readable. It
follows the `document` precedent, whose key is already `"<issueId>/<key>"`. The edge
`type` is deliberately not in the key, so changing an edge's type is an update rather
than a delete plus an unrelated create.

**The key contains no slug.** A slug comes from a directory name, so two
machines holding the same repositories under different directory names disagree about
every slug. Keyed on slugs, their links were unrelated entities, and neither machine
could adopt the other's. Keyed on the two repositories' identities, a link is the same
entity on both. The slugs stay in the create's payload so a person reading the log can
tell what the link is. They are the first publisher's names, never updated.

An older build keyed links on the four slugs and identifiers. Those entities can still
be in logs it wrote. They have four components and this key has five, so they can never
be misread as this build's. Publishing ignores them. Adoption reports each one as
skipped, saying the machine that has the link publishes it again under the new key on
its next publish. Neither side crashes on one or loops over it.

**A `registration` with no `repository_id` is not publishable.** The entity id *is*
the adoption key, and minting one locally is the fork the manifest exists to prevent
— the real repository would record its own id later and the registry would hold two
rows for one workspace. Such an entry is reported by name, never invented and never
silently dropped.

**This wire emits no `delete`, for either entity, and the Worker refuses the verb.**
A tombstone is final in the fold, which is right for an `issue` whose id is minted once
and wrong for an entity whose id is **derived from its content**. Removing a cross-link
and adding it back produces the same entity id, lands on the tombstone, and is discarded
while the push reports success — and a restore carries the tombstone into the new epoch,
so the epoch bump is not an escape. Retraction is therefore a field: an `update` to
`present: false`, and linking again is an `update` back to `present: true`, which the
fold's plain merge already handles. A missing `present` reads as present, so edges
published before the field existed are not lost. The `opId` includes the entity's base
version, so a link removed and linked again any number of times never collides with
its own earlier operations.

**`workspaces.repository_id` is written by `staple init`**, from the manifest that is its
authority — measured, not assumed: after clearing the column, `staple ls` and
`staple ls --ws <slug>` both leave it null and `staple init` restores it. It is the adoption key, and before `init` wrote it nothing on a user-facing
path did: `Hub.register()` runs before the manifest exists and `connect` never
touched it. So publish uploaded an empty registry and adoption could not recognise a
workspace this machine already had. A row whose workspace has not been re-inited since is
reconciled at publish, adopt and restore. A row adopted from the registry and not yet on
this machine is left alone: it has no path and no manifest, so the id it was adopted with
is its identity. Its stored path is `""`, which every path function reads as the current
directory, so nothing resolves it. When it was resolved, a stray `repository.json` in the
parent of wherever the command ran replaced the recorded id, and links between such rows
were skipped. An identity held by two rows is **reported, not
published** — two clones or two worktrees of one repository legitimately share one, and
publishing both would make the registered name flip between them on every pass.

### Publishing is a union: any number of machines, one converged registry

Any number of machines can publish to one registry. They converge on the same set, and
a machine that is behind can publish safely. A publish never refuses a machine for
lacking something the service holds, because no publish path is destructive: a publish
only ever adds:

- **Names are create-only.** A registration's `slug`, `prefix`, `kind` and `addedAt`
  are sent once, on the `create`, and never updated. That is correct, not merely
  convenient: staple has no rename operation. No statement in `src` updates
  `workspaces.slug`, and a workspace's stored slug beats its directory name. So two
  machines disagree about a name only when they chose different directory names at
  `staple init`, and the first name the registry learned is the right one to keep.
  (If two machines' very first publishes cross in flight, the fold keeps the create it
  applies last. Either way, nothing changes the names afterwards.) A machine that calls a
  workspace something else is told so in `renamed` ("this machine calls it
  `alpha-clone`; the registry calls it `alpha`"), and nothing is sent. Without this rule,
  two machines alternating publishes would emit one operation per pass for ever; with it,
  the first machine's creates go out and then nothing from either.
- **A registration is never deleted.** `staple hub unregister` is local. See below.
- **A cross-link is retracted only by the machine that removed it.** `Hub.removeCrossLink`,
  which is what `staple hub unlink` and MCP's `cross_unlink` both call, records
  the removal in `cross_link_changes` (hub migration 004), keyed on the link's portable
  identity. The next publish sends `present: false` for a recorded removal the service
  holds as present, once. A machine that merely *lacks* a link sends nothing. It may never
  have adopted the link, or it may have parked the workspace at one end, and absence is
  not a decision. That authority rule is why a publish cannot destroy anyone's link.
- **A retracted link is put back only by a machine that linked it again.**
  `Hub.addCrossLink` (`staple link`, MCP's `cross_link`, and the UI's cross-workspace
  blockers) records a (re)link. The next publish
  sends `present: true` for it if the service holds the link as retracted, and then
  forgets the record. A machine that still holds a link another machine retracted has a
  copy older than the retraction. It sends nothing, and says so: `adopt --apply` removes
  the copy, and `staple link` followed by a publish shares it again.

**Once holds through a failed publish, too.** A publish can fail after its operation
landed: a later chunk fails, or the Worker commits and the response is lost. Each
recorded act is stamped with the epoch and entity version it is sent against just before
its chunk is pushed, and settled as soon as the chunk lands. On the next publish, an
entity still at the stamped epoch and version means the operation never landed, so it is
sent again against the same version, with the same opId. An entity that has moved means it
landed, or something newer happened after this machine read it. Either way the act is
settled and **not** sent again, so a retry can never overrule a decision another machine
made after seeing this one. Measured against real workerd (`scripts/hub-registry-live.ts`,
step 1.8): a retraction whose response was lost, followed by another machine linking it
again, leaves the link linked. With the check removed, the retry retracted it a second time.

The stamp is kept only for an act that **may** have landed. A push the service refused
with a 4xx rolled back whole (the Worker's batch is atomic, and every 4xx is decided
before it or by its predicate), so the stamp is cleared. A 5xx is ambiguous, because a
step after the commit can still fail, so the publish re-reads once: an entity still at
the stamped version never took the act, and its stamp is cleared. A cleared act is owed
like one never tried, and goes out on the next publish, after a restore too. Only a
possibly-delivered act keeps its stamp through a restore, and then it is settled rather
than replayed into the new epoch. If it did land, another machine may have seen it and
decided otherwise, and the restored backup may hold that newer decision.

A removal record is kept after it is published. It is this machine's standing refusal to
take the link back: an adopt that finds the link present in the registry leaves it removed
here and says so (`kept_removed`). It is never re-sent, either. If another machine links it
again later, that is a newer decision, so it stands in the registry, and this machine keeps
its own copy removed. `staple link` on this machine is what takes it back.

What the service holds that this machine lacks is left alone and **reported**:
`unadopted` on the publish report, printed as "the service holds N entries this machine
doesn't have — `staple hub registry adopt` previews taking them on". An identity this
machine unregistered, and a link it removed, are not counted, because those absences are
this machine's own decisions.

Adoption carries a removal the other way. A link the registry holds as `present: false`
that this machine still has is removed here by `adopt --apply` (`removed`), unless this
machine linked it again since and has not published that yet (`kept_linked`). Taking a
retraction on does not record a removal here, so if another machine links it again later,
the next adopt brings it back.

The whole cycle, measured against real workerd with two homes and two real clones under
different directory names (`scripts/hub-registry-live.ts`, walk 2): A's link reaches B
between B's own names; A's `hub unlink` reaches B, and B's stale copy is neither
re-published nor brought back by a second adopt; A's re-link reaches B; B's unlink
reaches A; A linking it again after that stands in the registry while B keeps its own
removal; and B, while behind, publishes without touching anything of A's.

**A link lands on this machine only where it can.** Adoption matches each end to a local
workspace **by `repository_id`**, never by slug. The identifier must then carry the prefix
this machine holds that repository under. A repository initialised separately on two
machines can get two prefixes, because a prefix is derived from the directory name when
the workspace is first initialised: a clone in `tracker/` gets `TRA` and a clone in
`staple-tracker/` gets `STA`. Then the registry's `TRA-3` names no issue here. A clone that
joins its repository through sync takes the repository's prefix when it does
([The prefix](#the-prefix-is-the-repositorys-the-slug-is-the-machines)), so this is the case
of a workspace that has not — never connected, or joined on a build from before that. **That is a fact about the data, not a defect, and it is the rule:** the
link is reported as skipped with that reason, and staple does not renumber a prefix to
make it fit. The same holds for an identifier the local workspace does not contain, an
end whose workspace did not land here, and a link that would close a cycle. Each is
skipped with its own sentence, and the preview runs the same checks as the apply.

### Adoption, not duplication

A new machine matches an incoming entry on `repository_id`, the clone-surviving
UUID from the tracked `.staple/repository.json`. Slugs and prefixes are names,
and names are exactly what two machines can independently disagree about.

Every adoption begins by filling `workspaces.repository_id` in from each
workspace's own manifest, so a clone this machine has registered is recognised by
identity before any name is compared.

- **Already registered here under that identity** — adopted. This machine's name
  and path stay as they are.
- **Not here at all** — the row lands with **no path**. It states that the
  workspace is registered elsewhere; nothing is invented for it, because a registry
  that points at the wrong directory is believed. If you already have the
  workspace, `staple hub registry locate <slug> --path <dir>` attaches it — and
  **refuses** unless that directory's own `repository.json` holds the row's
  identity, because the one moment somebody offers the wrong directory is the
  moment they are unsure where it went. If you do not have it yet, clone it and run
  `staple init`, which registers the real row against the identity the placeholder
  is holding. A workspace database that is already stamped with the row's slug and
  prefix is attached by any command run inside it, by `staple discover`, by
  `staple init` and by `staple add`, under `locate`'s rule: only when its
  `repository.json` holds the row's identity. `add`'s preview names the row and
  says so. Otherwise the row is left exactly as it was and the command is refused
  with both identities named, because a registration keyed on the slug alone would
  take over a row that belongs to another repository and overwrite its identity.
  `staple doctor`'s hub-link check reports the same verdict.
- **Prefix or slug already held by a different identity** — the entry is parked
  and named, and **nothing is renumbered**. A prefix is stamped into the workspace
  database and into every `PREFIX-N` that database ever emitted, including in
  commit messages and handoffs no migration can reach. The hub is derived state
  and does not overrule a stamp. There is no rename verb and no re-stamp verb, so
  the parked entry has exactly two resolutions and the refusal names both: keep
  what you have and leave the published entry out for good with
  `staple hub registry ignore <repositoryId>`, or give up the local row with
  `staple hub unregister <slug>` and adopt again.
- **Previously removed here** — declined, because `registry_optouts` says this
  machine does not want it back. Undone with
  `staple hub registry unignore <repositoryId>`. A **live local row always wins
  over an opt-out**, and re-recording a workspace's identity retires the opt-out:
  the two are contradictory records of one fact, and the row is the one backed by a
  file on disk. Everything currently opted out is listed by
  `staple hub registry status`, because a suppression nobody can see is worse than
  one they can.

There is no outcome in which adoption goes looking for a workspace by scanning the
filesystem. That is `staple discover`'s job, and an adoption that guessed would be
a registry pointed at a directory nobody checked.

Adoption **never deletes a local row**. An incoming set is another machine's
knowledge, not an instruction about what this machine should stop having. The one thing
it removes is a cross-link another machine retracted, and only when this machine has
not linked it again since. See "Publishing is a union" above for the link rules.

### Unregistering is local, and deliberately does not propagate

`staple hub unregister` removes a row here and nowhere else. It is already the
soft half of a pair — the hub is derived state, the authoritative slug and prefix
live in the workspace file, and the next command run inside that repository
re-registers it. Propagating it would turn a reversible local act into an
irreversible remote one: on the other machine there is no repository to
re-register from, so the row would be gone for good.

To keep the removal from being undone by the next adoption, the machine records
the identity in `registry_optouts`, which never leaves. The entry remains on every
other machine, and the surface says so rather than implying otherwise. Removing
an entry from a shared registry is a purge-shaped operation and is **not** offered:
no verb does it.

`--with-links` (and `staple hub prune --with-links`) removes the links naming that
workspace from this hub, and does **not** record them as removals. They go because the
row went, not because anyone decided the links should stop existing. So they stay in the
published registry, and they come back here if the workspace is registered here again and
this machine adopts. `staple hub unlink` is the verb that removes a link everywhere.

### Every limitation of the hub registry, in one place

The rule this list exists to keep: a limitation is either **refused in code, with a message
naming what to do instead**, or **stated here and at the point of consent**. Anything in
neither category is a bug. Each entry below says which it is.

1. **A workspace keeps the first name the registry learned.** Names are create-only, so a
   machine that calls a workspace something else never changes the published name.
   *Reported* on every publish (`renamed`: "this machine calls it X; the registry calls it
   Y"), and *stated* at the point of consent. Nothing is overwritten and nothing is billed
   for it: two machines alternating publishes emit no operations after their creates.
2. **A link lands on a machine only where its identifiers mean something there.** Each end
   is matched by `repository_id`. If this machine holds that repository under a different
   prefix, or its workspace has no such issue, the link is *reported* as skipped with that
   reason on adopt. Staple never renumbers a prefix to make it fit. See "Publishing is a
   union".
3. **A workspace with no `.staple/repository.json` cannot be published**, and neither can
   a link with an end in one. *Refused*, per entry, naming `staple init` in that workspace —
   measured to be the only command that records the identity.
4. **Two local rows sharing one identity** (two clones or worktrees of one repository) are
   parked rather than published, because one identity is one registry entry. *Refused*,
   naming `staple hub unregister`.
5. **A prefix or slug collision on adoption is never resolved by renumbering or renaming.**
   *Refused*, naming the only two performable resolutions:
   `staple hub registry ignore <repositoryId>`, or `staple hub unregister <slug>` followed by adopting again. There is
   no rename verb and no re-stamp verb, and the refusal says so rather than implying one.
   It no longer blocks publishing: the parked entry is reported as one this machine
   doesn't have.
6. **A workspace removal never propagates; a link removal propagates from the machine that
   made it.** `staple hub unregister` stays local, for the reason above. `staple hub unlink`
   is recorded and published once, and a machine that merely lacks a link never retracts
   it. *Stated* here and at consent, and *reported* on the publish that sends it
   (`retracted`) and on the adopt that applies it (`removed`, `kept_removed`, `kept_linked`).
7. **An edge tombstoned by a pre-`present` build cannot be resurrected.** *Reported* as
   unpublishable, naming a restore from a backup taken before the deletion as the only
   route.
8. **A link an older build published under slug names can't be placed.** *Reported* by
   adopt as skipped, naming what fixes it: the machine that has the link re-publishes it
   under the repositories' identities on its next publish. Publishing ignores the old
   entity, so it never loops.
9. **A repository holds a hub's registry or a workspace's data, never both.**
   `repos.vocabulary` is claimed by the repository's first write, or set when it is
   provisioned. After that, a push or a restore of the other vocabulary is *refused* with
   `conflict`, before anything is written, and the client names the remedy: the other
   vocabulary needs its own repository. Registry operations that reached a workspace's log
   before migration `0005` are still there. The recovery recipe in `worker/README.md` is
   what an operator uses to remove them. *Refused*, plus *stated* for the pre-`0005` case.
10. **Provisioning is out of band.** Staple cannot create the hub's `repos` row: there is
   no provisioning route and no account model. *Refused* with a message that names the
   step and points at `worker/README.md`, rather than failing as a permission error —
   which is what the wire genuinely returns.
11. **Adoption never searches the filesystem.** A workspace the hub does not know about
    lands `absent`; attaching it is `staple hub registry locate <slug> --path <dir>`, which
    refuses unless the directory's own identity matches. *Refused*, naming the verb.

## Three consents

Three decisions, three pieces of state, three revocations. None implies another.

| Consent | Granted by | Writes | Revoked by |
|---|---|---|---|
| **Connect** | `staple cloud connect` | credential in the OS keychain or a `0600` file, plus the connection record `<home>/cloud/<repositoryId>.json` (endpoint, device id, consents); its presence is what "connected" means | `staple cloud disconnect` |
| **Automatic sync** | `staple cloud auto on` | `auto: true` in the connection record | `staple cloud auto off` |
| **Backup** | `staple cloud backup enable` | `backup: true` in the connection record, plus the server-side flag (`PUT /v1/repos/{repoId}/backup`) | `staple cloud backup disable` |

All three are **per-device**. Enabling automatic sync on a laptop does not enable
it on a build machine, because the flag is machine-local and consent given on one
machine is not consent given on another.

**Connect shows before it asks.** It prints the service, the `repositoryId`, the
device id and label, and where the credential will be stored, and performs **no
remote mutation** before the answer. Without `--yes` and without a terminal it
prints the preview, exits 2 and sends nothing. A declined connect leaves no credential, no config key and no server-side
record.

**A successful connection leaves sync manual.** Manual is the default and stays
the default; the only thing that synchronizes is `staple cloud sync`, run by a
human or an agent that decided to. Automatic mode is a second, separately named
decision, and turning it off does not disconnect.

What a surface may do at each stage:

- **Before connect** — render "not connected" and a static hint naming
  `staple cloud connect`. Static text. No probe, no reachability check, no "we
  noticed you might want to connect". The UI does not prompt.
- **After connect, manual** — offer a sync action and report cursor, pending
  count, epoch, device and mode. Ordinary commands still make no request; a
  `staple ls` on a connected repository in manual mode is as silent as a `staple
  ls` on a disconnected one, and that is a tested assertion, not an intention.
- **After automatic** — bounded triggers only: startup, post-write and
  long-running session. Coalesced, jittered backoff, cancellable, bounded
  timeout. **A tracker command never blocks indefinitely on the sync service**; sync
  failure degrades to manual and reports, it does not hang `staple checkout`.

  **There is deliberately no pre-checkout trigger.** It is refused, and the
  reason is what it would mean rather than what it would cost. A pull
  immediately before a local claim returns a view already stale by the time the
  claim is written, and it would read to a human as *"checkout is coordinated
  now"* when the only thing that coordinates a checkout across devices is a
  [lease](#claims-a-local-checkout-is-not-a-global-lease). Global exclusivity is
  a separately named `cloud` verb precisely so nothing on the
  everyday path depends on a service being reachable; a pre-checkout sync is
  that dependency wearing a better name. `checkout` is a mutation, so it fires
  `post-write` — the claim is pushed promptly once it has been taken, which is
  the half of the value that is true.
- **After backup** — export and retention commands appear. They do not touch
  cursors and cannot change convergence.

### The fourth consent: publishing the hub registry

The heading above says three because three is the number of **per-repository**
consents, and that has not changed. This one is **per-machine**, and it is a
different kind of decision, which is why it is a subsection rather than a fourth row
in that table.

| Consent | Granted by | Writes | Revoked by |
|---|---|---|---|
| **Publish the registry** | `staple hub registry publish --enable` | `registry: true` on the HUB's connection record, `<home>/cloud/<hubId>.json` | `staple hub registry publish --disable` |

**Connect, automatic sync and backup do not imply it, and it implies none of them.**
It is its own consent because it discloses something none of the other three does:

> a machine that publishes its registry tells the service the names, prefixes and
> identities of every workspace on it, and that they sit together.

That sentence appears **verbatim** wherever the consent is granted and wherever it is
refused. It is not reworded per surface: a disclosure with a different wording on
each screen is a disclosure whose strongest wording is whichever screen the person
did not read.

Connecting one repository says nothing about any other repository. Automatic sync
says nothing about *what* is synchronized. Backup says a copy may be **kept**, not
that the shape of the machine may be **described**. Describing it is a disclosure
the other three never make, so it is paid for explicitly.

What it does not upload is stated at the same moment, because a person will
reasonably get it wrong about a thing called "the hub": no filesystem paths, no
tasks, and not the list of workspaces this machine has removed —
`registry_optouts` never leaves, which is what keeps `staple hub unregister` local.
`cross_link_changes` never leaves either: a link this machine unlinked or linked again
reaches the registry as that link's `present` flag, and the record of who did it stays
here.

The same block says what publishing from more than one machine does: names are sent once
and never overwritten, nothing another machine published is removed, a link leaves the
registry only when the machine that removed it publishes, and adopt takes on whatever this
machine lacks.

Granting it requires the caller to hand the disclosure back to the setter, verbatim, as
evidence that it rendered one. That is not authentication — the constant is exported and
anyone can look it up — it removes the case where a surface writes the flag having never
had the sentence in hand, which is how a disclosure actually goes missing. Withdrawing
requires no acknowledgement; making it harder to turn off than on would be the wrong
asymmetry in a revocation that has to work offline.

There is **no server-side half** to this consent, unlike backup. There is no wire
spelling for "this machine may describe itself" and no route that takes one, and
inventing a flag would mean the service storing a permission it cannot enforce —
every operation the consent gates is an ordinary push the credential already
authorizes. So it is enforced entirely client-side, by every egress path on that leg
beginning with the check.

Turning it off stops this machine publishing. It does not delete what has already
been published; removing an entry from a shared registry is a purge-shaped operation
and is not offered.

Keeping point-in-time copies of the registry is a **further** decision, and reuses
the ordinary backup consent on the hub's own connection record. A person may
reasonably want the registry replicated and no history of it kept.

## The network rule — and the test that proves it

The runtime has three outbound call sites, and every one is behind a named
consent: the sync client (`src/core/cloud/client.ts`, which only a connected
workspace or hub reaches, including the hub-scoped fleet routes), budget live
polling (`src/core/telemetry/polling/`, off by default, below), and the update
client (`src/core/updates/`, off by default, below). `src/ui/server.ts` is an
inbound listener bound to `127.0.0.1`; the browser bundle
(`src/ui/app/src/lib/api.ts`) calls its own origin on a relative path; `staple
install` stages a local payload and downloads nothing. For a fresh install with
no workspace connected and no optional consent enabled, the invariant is a floor
to be held, and the assertion is literally zero rather than an allowlist.

### What counts as a violation

**Any attempted outbound call to a non-loopback destination, from the Staple
process, is a violation** — attempted, not succeeded. A DNS lookup that fails is
a violation. A socket that is refused is a violation. Intent is what is being
tested, so the spy counts calls, not results.

Not violations:

- `server.listen(port, "127.0.0.1")` — an inbound loopback listener is how
  `staple open` works.
- A connection whose destination is `127.0.0.1`, `::1`, `localhost` or a unix
  socket path.
- A subprocess the user explicitly invoked (`--exec` hooks under `staple events
  --follow` run the user's own command).

### Where the test lives and what it spies on

`test/network-silence.test.ts`, with the harness in
`test/fixtures/network-spy.ts`. The harness installs its spies **before the code
under test is imported**, and patches, at minimum:

| Target | Members |
|---|---|
| `globalThis.fetch` | the function itself |
| `node:net` | `connect`, `createConnection`, `Socket.prototype.connect` |
| `node:tls` | `connect`, `TLSSocket.prototype.connect` |
| `node:dns` and `node:dns/promises` | `lookup`, `resolve`, `resolve4`, `resolve6`, `resolveAny`, `resolveSrv`, `resolveTxt` |
| `node:http` | `request`, `get`, `Agent.prototype.createConnection` |
| `node:https` | `request`, `get`, `Agent.prototype.createConnection` |
| `node:http2` | `connect` |
| `node:dgram` | `createSocket` — UDP is still egress |
| `globalThis.WebSocket` | the constructor |

The list is a minimum, not a ceiling. It is written as "every egress primitive
Node exposes", so code that reaches for one not named here adds it to the
harness rather than concluding it is permitted.

Each spy records `(target, member, destination, stack)` and then **throws** rather
than proceeding, so a violation fails loudly at its call site instead of being
counted and forgotten.

The harness self-checks: it makes one sentinel call to a non-loopback address and
asserts the spy recorded it. A network-silence test that passes because the spy
was never installed is worse than no test, and this is the assertion that
distinguishes the two.

### The trap: `wrangler dev` runs remote by default

**`wrangler dev` defaults to remote execution.** `--local` is `false` unless
passed. A script that starts a dev Worker without `--local` reaches Cloudflare,
runs against real infrastructure, and does it silently.

This is the most likely way the zero-network invariant gets violated by accident,
and the violation would be invisible: the offending call happens in a `wrangler`
subprocess, not in the Staple process the spy is watching, so a network-silence
test could pass at the exact moment the suite was talking to the internet.

Every local invocation passes `--local` explicitly — the Worker package's `dev`
and `migrate:local` scripts (`worker/package.json`) and the live harness
(`scripts/hub-registry-live.ts`) all do. No exceptions, and no convenience wrapper
that omits it, rather than trusting a default that has already changed once.

### Where the Worker's own tests live

The Worker is a self-contained package under `worker/`, with its own
`package.json` and its own test runner pinned to the version its Cloudflare
tooling requires. The repository root keeps its existing runner and its existing
suite, and root `npm test` neither runs nor is affected by the Worker's tests.
Two runners in one repository is the deliberate cost of not dragging the root
suite through a major-version upgrade to satisfy one package.

### The scenarios that must assert zero

Disconnected, on a workspace with no `repository.json` and no credential:

`install` · `init` · `new` · `ls` · `show` · `status` · `checkout` · `release` ·
`comment` · `doc --put` · `queue` · `inbox` · `events` · `tree` · `board` ·
`doctor` · `migrate` · `hub ls` · an MCP `initialize` handshake plus one call of
every mutating tool · `staple open` startup plus one authenticated API request.

Budget live polling is a second call out outside the sync service, off by
default behind its own consent (`telemetry.livePolling`,
[execution-telemetry.md](execution-telemetry.md#live-polling)): when on,
`staple budget collect` and the Usage page's Refresh may ask the bound
providers' usage hosts (`api.anthropic.com`, `chatgpt.com`) and nobody else.
With it off (the default), `budget collect` and every page route assert zero;
with it on, the spy asserts every destination is a bound provider's host.

Update checking and verified release downloads are a third call out outside the
sync service, off by default behind their own machine-local consent
(`updates.check` in `<home>/config.json`, [updates.md](updates.md#network-consent-and-allowlist)).
`STAPLE_NO_UPDATE_CHECK=1` hard-disables update checks regardless of config.
With `updates.check` off (the default) or `STAPLE_NO_UPDATE_CHECK=1` set, every
command, MCP session, UI startup, and `GET /api/update` asserts zero. When
enabled (or on an explicit user-triggered check, preview, or update), outbound
requests run server-side only (never from the browser bundle) and may contact
only the allowlisted HTTPS registry host: `registry.npmjs.org` by default, or
the host of a configured HTTPS `updates.registry`, and nobody else. Requests
send `User-Agent: staple/<version>` with no device identifier and no cookies.
Automatic checks run only on UI server startup and at most once per 24 hours on
an active UI session, never on CLI or MCP startup. Tarball and attestation URLs
are always constructed locally from the allowlisted registry host, never read
from a Worker or fleet response.

Connected in manual mode, the same list asserts zero. Only `staple cloud sync`,
`staple cloud connect`, `staple cloud status --refresh`, `staple cloud lease
acquire|renew|release`, the explicitly named backup and purge commands, and the
hub-scoped fleet routes (`PUT /v1/repos/{hub}/fleet/devices/self`,
`GET /v1/repos/{hub}/fleet`, `PUT /v1/repos/{hub}/fleet/policy`, gated on a
connected `vocabulary = 'hub'` registry and `capabilities.fleet`, with
autonomous following behind the separate machine-local consent
`updates.followHub` in [updates.md](updates.md#coordinated-updates-across-your-computers))
may call out, and each is exercised separately with the spy asserting the
destination is the configured sync endpoint and nothing else.

The lease commands deserve naming rather than being folded into "the cloud
commands", because of what they are next to. `staple cloud lease acquire` is the
only verb in the tree that both talks to the service and changes an issue's
claim, and the reason `checkout` is still in the zero list above is that the two
are separate commands rather than one command with a flag. The connected
assertions are therefore run on a repository that is connected **and** holds a
row in `sync_leases`: without the row, "`checkout` made no call" could be true
merely because there was no lease to consult, which is the shape of a test that
passes for the wrong reason. `staple cloud lease status` asserts zero on both
sides of the connection, and `staple cloud lease acquire` asserts zero on a
*disconnected* repository — where it still succeeds, claims locally, and says
`scope: "local"`, because offline acquisition is allowed and labelled rather
than refused.

The browser bundle is out of a Node process spy's reach, so it is covered
separately: the built asset is asserted to contain no absolute origin other than
the loopback one it is served from.

**No telemetry, no unconsented update check, no discovery request, ever.** Not
"anonymous", not opt-out. Every outbound call site lives in this section behind
an explicit, off-by-default consent and a destination allowlist verified by the
spy. A new feature that needs outbound network access adds it to this section
first, with its own consent, or it does not ship.

## Trust boundaries

**The server is trusted for exactly two things**: assigning the total order of
operations, and arbitrating leases with an authoritative clock. It is trusted for
nothing else. Content it returns is schema-validated on arrival like any other
input, and a client never executes, resolves or path-joins anything it received.

**The server is not trusted for confidentiality against its own operator.**
Both deployments store operation payloads in plaintext. Whoever runs the
sync service at that address can read everything you sync, including issue
titles, descriptions, comments, documents and attachments. On Cloudflare,
that includes people with access to D1 and R2. On Node, protect the
TLS proxy, local data directory, any S3 bucket and every backup. Trust
forwarded headers only from a proxy that replaces them and prevents direct
access to the backend. **If you cannot trust the operator with the content,
do not connect that repository.**

**Credentials are repository-scoped bearer tokens.** Possession is membership, so
compromise is bounded to one repository — a token for one repository is rejected
for another, and an operation whose `repoId` does not match the credential's is
rejected before it is parsed. Tokens are least-privilege, stored on the device in
OS-protected storage with a `0600` file fallback, and never written to the
workspace database, the repository manifest, or git.

**The server stores only a hash of the token, never the token.** A database
disclosure therefore does not yield working credentials. `repoId` is bound into
every server statement from the authenticated session and never from the request
body, which makes cross-repository access structurally impossible rather than
merely checked; a body-supplied `repoId` that disagrees with the token's scope is
`forbidden`.

**Redaction is total.** No token, in whole or in part, appears in logs, events,
error messages, `--json` output, `staple doctor`, or the UI. Server logs redact on
the way in, not on the way out.

**TLS is required.** No plaintext transport, no certificate-validation escape
hatch, no `NODE_TLS_REJECT_UNAUTHORIZED` accommodation. A non-HTTPS endpoint is
refused at connect time, so it cannot be configured and discovered later.

**Every request is authorized before it is interesting.** Membership is checked
on every request, not at connection time; a revoked device fails its very next
request server-side, without disturbing other devices. Requests are bounded by
documented batch, payload and rate limits, and exceeding one is a stable typed
error rather than a truncation.

## Source verdicts and revision snapshots

A consumer records its pin and later decisions in `source_verdicts` (workspace
migration 036). Each row produces one protocol 6 `verdict` operation. Its
`entityId` is the row's UUID. The Worker accepts only `create`. The payload
includes every field below, with explicit `null` for unused nullable values.

| Wire fields | Meaning |
|---|---|
| `consumerIssueId` | Local ticket UUID. Apply waits for this issue if it has yet to arrive. |
| `sourceRepositoryId`, `sourceIssueId`, `sourceIdentifier` | Portable repository and ticket IDs plus the display number. The producer can live in another workspace. |
| `kind` | `pin`, `verify`, `not_affected`, `follow_up`, `withdraw` or `assessing` |
| `commit`, `digest`, `number`, `tag` | Nullable Git SHA (stored as `commit_sha`), content digest, integer revision and release tag. All four can be null on a pending pin. |
| `evidence`, `reason` | Nullable array of strings and nullable text. Verification requires evidence. A not-affected answer requires a reason. |
| `followUpIssueId`, `supersedes` | Nullable IDs of the follow-up ticket and the earlier verdict being replaced or withdrawn |
| `actor`, `at`, `expiresAt`, `assumed` | Actor, timestamp, optional expiry (null if absent) and a boolean marking an assumed pin |

The journal records the row, event and operation together. A retried `opId`
gets the original sequence. On replay or snapshot hydration an existing verdict
UUID is a no-op, and the timeline event is keyed by that same UUID. Two devices
judging the same consumer and source offline create distinct UUIDs. Both rows
and both events survive in either delivery order, without a field conflict.
Readers order the log by `at`, then `id`, exclude withdrawn answers and
superseded pins, and use the latest applicable answer at or after the current
pin. Resolving a pending pin appends a pin naming the old one in `supersedes`.
If two devices resolve it, the same ordering selects the current pin on both.

Two related records travel on existing entities.

- `milestone_criterion_marks.revisions` travels as the optional `revisions`
  array inside the milestone's `criterion<n>` field. Each snapshot has
  `sourceRepositoryId`, `sourceIssueId`, `sourceIdentifier`, `commit`, `digest`,
  `number` and `tag`. Empty snapshots are omitted. The mark and its snapshots
  move and conflict together, so readers can flag a met checkpoint for
  re-verification against the same baseline.
- A manual revision appends `{ number, note, actor, at }` to `issues.source.bumps`.
  The producer journals the whole `source` field in an `issue` update. Concurrent
  edits follow the usual field conflict rules. Git clones, fetch times and
  the local `sources.repositories` map stay on each computer.

## Flows

A flow is the process an agent follows on a ticket ([flows.md](flows.md)). Six entities carry flows between devices
(protocol 7, workspace migration 040), and a ticket's place in its flow travels on the ticket.
A workspace that defines no flow writes none of this: no entity, and no new key in any payload.

| Entity | `entityId` | Verbs | Holds |
|---|---|---|---|
| `flow` | UUID | `create`, `update` | `scope` (`{ kind: "issue" \| "kind" \| "workspace", id }`, or null while none is chosen), `draft` (`{ stored, baseVersionId, author, person, savedAt }` or null; `person` when a person's decision saved it; `restored`, only after a restore, the older version brought back, whose stages keep their ids), `headVersionId` (the published version in effect, or null), `protected`, `settings` (a JSON object or null), `retiredAt`, `createdBy`, `createdAt`, `updatedAt` |
| `flowVersion` | `<flow id>/<version id>` | `create` | `flowId`, `versionId`, `number`, `stored`, `author`, `note`, `publishedAt` |
| `flowPublication` | UUID | `create` | `flowId`, `versionId`, `author`, `note`, `publishedAt` |
| `flowProposal` | UUID | `create`, `update` | `flowId`, `baseVersionId`, `stored`, `note`, `proposedBy`, `createdAt`, `updatedAt`, and `decision` (`{ state: "adopted" \| "published" \| "dismissed", by, at, note }`, or null while it waits; the note of a dismissal is why) |
| `flowStage` | UUID | `create` | `issueId`, `flowId`, `versionId`, `stage`, `round`, `kind` (`enter`, `claim`, `outcome`, `refused`, `move`, `override`, `release` or `cap`), `outcome`, `toStage`, `stateVersion`, `actor`, `session` (the holder's hashed session ref), `gates` and `conditions` (what was judged, as it read then), `evidenceIds`, `reviewIds`, `note`, `detail`, `at` |
| `flowRecord` | UUID | `create` | `issueId`, `type` (`review`, `evidence` or `finding`), `flowId`, `versionId`, `stage`, `round`, `actor`, `session`, `provider`, `model`, `data`, `at` |

A record's `data` depends on its type: `{ reviewer, verdict: "pass" | "changes", findings, note }`
for a review, `{ command, exitCode, summary }` for evidence, and `{ reviewId, number, disposition,
ticket, note }` for a finding, with a disposition of `fix-here`, `blocker`, `follow-up`,
`independent` or `note-only`. A finding classified again is another record. `ticket` is the id of
the ticket it was filed as, which no renumber changes, and readers show the number it has now.
`session` is the hashed ref of the harness session that wrote the record
(`src/core/session-identity.ts`), never the raw id, and null with `provider` and `model` when none
is known. `data` also carries `process`, the hashed ref of the agent program it ran under
(`src/core/harness-process.ts`: machine, pid and start time), or null, and
`sharedSession`, whether the harness gives that session to every sub-agent under one root. A
`flowStage` entry carries both in `detail`, with `provider`, and the one that brings a ticket to a review stage also carries `reviewers`, those the stage asks for as the ticket entered. `gates` holds each gate with the `facts` it was judged from, so any device reads the same verdict from it (`src/core/stage-gates.ts`), a pull request's checks included, which only the judging computer has a copy of. A ticket whose `flowStateVersion` is past its last entry's has history still to come, and what depends on its stage is unverifiable until then. Independence is judged on the three, all self-reported. Writing a record puts `review_recorded`, `evidence_recorded` or `finding_recorded` on the
ticket's timeline. A device that applies it writes the same event, keyed and dated by the record.

A create carries every field, with an explicit null for an unused one. A flow is retired, never
deleted, so there is no tombstone for a late operation to meet.

**The stored form travels as text.** `stored` is the canonical text of a flow
(`src/core/flows/stored-form.ts`) and is never parsed and written again on the way: a block this
build does not know survives only as its bytes. The version id is `fv_` and the SHA-256 of that
text, and a receiver checks it. Two flows can hold one text, so a version is keyed by its flow
and its id.

**A flow's name is not a field of its own.** It is part of the stored form, so a rename is a new
version. Every reader takes it from the version in effect, or from the draft while nothing is
published, and the two cannot disagree.

**A pin is a version id, never a number.** `number` is what the publishing device counted. Two
devices publishing offline can count the same one, so the number shown is the version's place
among its flow's versions ordered by `(number, publishedAt, versionId)`: the same on every device
that holds the same versions, and free to move without touching a pin. Two offline publishes of
different texts are two versions, and both stay. Which one is in effect is `headVersionId`, and
two devices that set it differently hold a conflict.

**A flow can go back to a version it had.** The version is the same text under the same id, so its
row says nothing of the second time. Each time a version is put in effect is a `flowPublication`,
and the latest of a version's (`publishedAt`, then id) says who put it in effect, when and why.

**The create-only entities never change once written.** A row sent again is a no-op.

- The same text published twice for one flow is one version. The two creates can differ in
  author, note, time and number, and the earlier publication stands (`publishedAt`, then the
  payload's own text), whichever reaches the log first.
- A `flowPublication`, `flowStage` or `flowRecord` id is a UUID, so a second create of it with
  other content is not a race but an error. The first in the log stands on every device: a device
  whose own row the log holds later replaces it, and puts `flow_history_refused` on the ticket's
  timeline, when the row has a ticket, as its own comes back. A device writing over a row it holds is refused. The same content at another instant
  is the same row, and takes the first one's time.

An update changes only what is meant to change: `scope`, `draft`, `headVersionId`, `protected`,
`settings`, `retiredAt` and `updatedAt` on a flow, `decision` and `updatedAt` on a proposal. Any
other field it carries is dropped.

The applier, the service's fold, the tail fold and the test service share these rules
(`src/core/cloud/flow-fold.ts`, which the Worker imports as it stands). A row names its flow and
version by id without requiring them, so neither has to arrive first. A `flowStage` or
`flowRecord` waits for its ticket, and an edit of a flow or a proposal for its create; a create
later in the log than the edit carries the whole entity, and the edit is dropped.

**The service refuses a version that is not its text's.** It hashes the `stored` of every
`flowVersion` pushed to it and answers `validation` when the id differs. A device that meets one in
a log anyway sets it aside ([no entity can stop a sync](#no-entity-can-stop-a-sync)).

**A ticket's flow state is one value.** `flowId`, `flowVersionId`, `flowStage`, `flowRound`,
`flowCapExtra`, `flowStateVersion` and `flowStatus` are fields of `issue`. A write that touches any
of them sends all seven, a first upload included, so no reader can hold one device's stage with
the other's round. They are screened as one field, `flow`: two devices that move one ticket
differently get one conflict holding both states, and both stage-history rows. `collectionBases`
names the write each move was made from, so a second offline move is caught as the first was.

`flow_state_version` rises by one with each write and orders a ticket's history. It never goes
back: every reader keeps the higher of the one held and the one that arrives, also when it
withholds the move that carried it, so it is the highest in the log on every device. Two states that
differ in it alone do not conflict, and a resolution writes one higher than either side's. A
restore is the exception: it puts back the state the backup held, version included.

**A place and its status are decided together.** `flowStatus` is the status the ticket had when it
reached its place, written by the journal once the mutation has left the status it leaves. When a
place is contested, the status that came with it is withheld too, without a record of its own, so
each device goes on holding the pair it wrote. A status the other side sets after its move goes
into the open record. Deciding the `flow` conflict then writes the chosen place and the status that
goes with it as one decision, closes any open `status` record of the ticket, and settles the
attempt end those two moves made. Two devices that decide it opposite ways end, everywhere, with
the pair of the decision later in the log. The one status that outlives the choice is one set since
by somebody who knew of both moves: on the deciding device with the record open, or on a third
device after both. A voided ticket stays cancelled ([retractions](#retractions)), whichever place
is chosen.

The record can also go without a decision: the other device moves on and ends at the place this one
holds. The last status withheld on its way is kept beside the record (`withheld_status:<id>` in
`meta`) and is then screened as the write it was. It is applied where nobody else changed the
status, and is a `status` conflict where somebody did, under the id the other device gives it too.

A `status` conflict with no contested place is an ordinary one. On a ticket that is on a flow only a
person settles either, since the status says how far the work was taken as the place does.

A `flow` conflicts field by field (`scope`, `draft`, `headVersionId`, `protected`, `settings`,
`retiredAt`), a draft whole, on its text and base. A proposal conflicts on what was decided: two
devices that both dismissed it agree. `updatedAt` is bookkeeping, as everywhere. Settling either
kind takes a person's decision and one of the two sides: anything else would put a version in
effect that nobody published.

**Where a flow applies** is its own `scope` for an issue, and the settings `flows.byKind` and
`flows.default` for a task type and the workspace. A flow whose issue is gone or voided reads as retired on
every device, and nothing is written to say so: no write reaches it and no place can name it. A
place that names a flow without a version to give, as one device's removal and another's setting
can leave, is passed over, and the answer says so. Two flows set on one issue apart both stay: the one
created first is followed, and the other is reported as hidden.

**What puts a line in a ticket's history.** `stage` and `round` are where the ticket is as the line
is written, `stateVersion` the version of that place, `session` that of whoever held it, or null.

| `kind` | Written when | `detail` |
|---|---|---|
| `enter` | The first start pins a version and enters its first stage: a claim, or a status in the active or review category | null for a claim, else `from` (null for a ticket born so) and `to`, the statuses |
| `release` | A claim ends with no outcome: released, stolen, or put back to a ready, unstarted, blocked or gated status by its holder | `from` and `to`, the statuses, and `holder` |
| `override` | Any other status written past the flow: finished, cancelled, reopened (by a claim too), sent back, or given back with nobody holding it. One that reopens a ticket at the end of its flow, or finished past it as it waited on a person, takes it back, `stage` where it was and `toStage` the last stage it left that an agent works, or for a review status that waits on a person | the same and `toCategory`; `done` and `cancelled` end the stage. `person` when it was a person's decision, and for a reopened ticket what is fixed for its stage |
| `outcome` | What came of the stage was recorded. `stage` and `round` are the ones it leaves, `outcome` its name there, `toStage` where it went | `ticket` (what the conditions were asked of) and `removedLabels` (the labels it had as it entered the stage and has no more), `person` when a person's decision, `allowed` when a person who sent the ticket back allowed the round, the cap there is now, `cap` (`rounds`, and `to`, where it was leading) when it took the escalate path at the round cap, the rest of the recorder's stamp, and what is fixed for the next stage: `labels`, `reviewers` |
| `refused` | An outcome was refused. `toStage` is where it would have gone, and `stateVersion` that of the place it stays at. The same refusal by the same actor and session, with the same verdicts and nothing moved since, is not written again | as `outcome` |
| `cap` | The round cap blocked the ticket (`toStage` null), or a person allowed one more round (`outcome` null, `toStage` where a blocked ticket went) | `cap` with `waitsOn` as well, or `allowed`, the cap there is now, and `person` |
| `move` | A person moves the ticket to another version. `versionId` is the new one, `stage` the one it left and `toStage` the one it is at. Deciding a contested place writes one too, from the place turned down | `from`, the `{ flowId, versionId, stage }` it left, null when it was on no flow, `holder`, and `settled` for a decision |
| `claim` | An agent takes the ticket after its first start: another one, a takeover, or its holder in another session | null, or the session's stamp |

Every line about a holder carries what is known of its session: `process`, `sharedSession` and
`provider`. `enter`, `outcome`, `cap`, `move` and an `override` that reopens write the ticket's flow state, `cap` at a place that may be the
same, so that another device's outcome is contested with the status that came with it. `conditions`
holds each path that was tried: its `outcome`, `kind`, `to`, whether it `holds` (null where this build
cannot read a condition) and what each condition said. An `enter` or `move` line also has the `labels`
the ticket had. A ticket on a flow takes no status from the tickets under it. A
new parent, another task type and a blocker leave no line either. Two devices that start a ticket
apart each keep their line, and agree on the place. A ticket was started before when it has a
`started_at`, is in the active or review category, or its timeline names a status in the review
category, which stamps nothing. Whether a holder is told of a move is read off the order of these
lines and the `holder` they name, never off a clock.

`refused` rows replicate like any other stage row. A local event does not travel, so without them
no other device could count refusals.

## Protocol evolution

**Discovery** starts with `GET /v1/capabilities`, without credentials or a
`Staple-Protocol` header. The Worker answers before negotiating a version.
It advertises `protocol: { min: 1, max: 7 }`, `foldVersion`, limits and optional
features. Release deployments also advertise their full Git commit.

**`protocol`** governs the routes, verbs and envelopes. The client refuses a
server minimum above `CLIENT_PROTOCOL`. Otherwise it uses
`min(CLIENT_PROTOCOL, server max)` in the request header and every outgoing
envelope if the fold is compatible and the entire pending outbox fits. It
checks the queue again before pushing because seeding or reconciliation can
add operations. An incompatible session stops with `protocol_unsupported`
before sending a batch, even if only a later batch needs the newer protocol.

**`foldVersion`** tracks how the Worker reconstructs state from the log. Protocol 6
Workers already understood milestone `streamContext` and `foldFields` before this
field existed. A Worker below the client's protocol ceiling must explicitly
advertise `foldVersion >= 2` to negotiate down. When folding changes without a
new entity kind, bump `WORKER_FOLD_VERSION` and raise `MIN_WORKER_FOLD_VERSION`
for clients that depend on the change. **Deploy Worker fold version 4 before or with the
client release.** Earlier Workers can discard a concurrent instruction toggle and disagree
with the client about every subsequent revision number on that document.

**Release order** keeps `PROTOCOL_MIN = 1` and D1 migrations additive so earlier
isolates can finish their requests. Before applying migrations, the release job
checks live capabilities and commit ancestry. It keeps a compatible deployment
at or ahead of the release and refuses to overwrite an unrelated or newer Worker.
After deployment it verifies the exact release commit, protocol range, fold version,
members, fleet and all supported orphan end reasons before `npm publish`. The
[release gate](../RELEASING.md#sync-worker-release-gate) describes the optional
skip when deployment credentials are incomplete.

Protocol 2 adds the two hub registry entities and nothing else. `min` stays at 1,
so at that release the workspace client kept `CLIENT_PROTOCOL` at 1 and only
the hub registry leg declared 2.
A client that declared 2 for everything would be refused outright by any Worker
not yet redeployed, which would turn a hub feature into a total sync outage on
every repository on the machine.

Protocol 3 adds the execution attempts, `attempt` and `attemptTransition`, and this
time the workspace client moves: `CLIENT_PROTOCOL` moved to 3, because every mutation that
opens or ends an attempt journals one, so there is no leg to confine them to. **Every
device upgrades together, and the Worker goes first.** The Worker that understands the
new entities is deployed before any client built with them; a client at 3 talking to a
Worker still at `{ min: 1, max: 2 }` is refused at the handshake, before anything is
sent. An older client stops converging as soon as an upgraded device pushes anything at
all, not only an attempt: the same release adds workspace migration 013, every operation
an upgraded device journals is stamped `schema: 13`, and an older client refuses the whole
page that holds one with `schema_ahead` (below). A page or fold that holds an attempt is
also refused to it with `protocol_unsupported` and `requiredProtocol: 3`. A workspace
backup taken after the first attempt operation records `backups.protocol` 3, so a Worker
rolled back to 2 cannot restore it. The Worker admits `create` and `update` on an attempt
and `create` alone on a transition. The rules every reader of the log shares for attempts
— a stored orphan end never overwrites a real end, and a stale pause never reopens an end
— are in `src/core/cloud/attempt-ends.ts`, which the Worker imports as it stands, like
revision placement.

Protocol 4 adds `attachment`. A file's metadata is one entity, created and deleted,
never updated. Bytes at or under 256 KiB travel inside the create when that payload
stays under the 512 KiB operation cap (`byteSync: inline`, base64). A larger file, up
to 32 MiB, syncs its metadata only (`byteSync: local`); the bytes stay on the device
that attached it. Past 32 MiB nothing is written. `attachment_bytes` is not an entity.
That release raised `CLIENT_PROTOCOL` to 4 and required a Worker upgrade first.
A client at 4 talking to a Worker still at `{ min: 1, max: 3 }` is refused at the
handshake, before anything is sent. An older client is refused a page or a fold that
holds an attachment with `protocol_unsupported` and `requiredProtocol: 4`. The same
release stamps operations `schema: 18`. The Worker admits `create` and `delete` only.

Protocol 5 adds `externalResource`, `externalLink` and `externalStack` for provider integrations.

Protocol 6 adds the create-only [`verdict` entity](#source-verdicts-and-revision-snapshots).
**Deploy the protocol 6 Worker before any protocol 6 client emits verdicts.**
Upgrade all devices sharing the workspace. An older client can still push its
own supported entities and read compatible pages. If it declares a protocol
below 6 and pushes a `verdict`, requests an operations page containing one, or
requests a snapshot whose fold contains one, the Worker refuses the operation
with HTTP 426 `protocol_unsupported` and `requiredProtocol: 6`. It never filters
verdicts out of the log. Upgrade the client before retrying. Even a page
without verdicts can stop an older client with `schema_ahead`.

Protocol 7 adds the six [flow entities](#flows): `flow`, `flowVersion`, `flowPublication`,
`flowProposal`, `flowStage` and `flowRecord`. **Deploy the protocol 7 Worker before anybody uses flows.** A client
at 7 talking to a Worker still at 6 negotiates down and goes on syncing, until a flow is queued.
Then it sends nothing and says the service is the one to update. A ticket's place in a flow counts
as a queued flow, although it travels on `issue`. Worker fold version 3 introduced the rule
that keeps `flowStateVersion` from going backwards. An older client stops at the
first page holding any operation of an upgraded device, whether or not it is about a flow: the
same release adds workspace migration 040, so it is stamped `schema: 40` and refused with
`schema_ahead`. A page or a fold that holds a flow entity is refused to it earlier, by the
service, with `protocol_unsupported` and `requiredProtocol: 7`. Either way it is refused whole and
unfiltered: its cursor stays before that page, so it reads those operations once it is upgraded.
Upgrade every device that shares the workspace together. The Worker admits `create` and
`update` on a `flow` and a `flowProposal`, and `create` alone on the other four. A backup that
holds a flow entity records `backups.protocol` 7.

**`schema`** is the workspace migration number, currently 40
(`WORKSPACE_LATEST_VERSION`). The latest migrations are `038-phase4-relation-scope`,
`039-retraction` and `040-flows`.
A device receiving operations stamped with a schema newer than it understands
refuses with `schema_ahead` and says which version to upgrade to. It never applies
part of a page and never guesses at a column it does not have. This mirrors the
refusal the migration runner already performs on a database written by a newer
build ([migration.md](migration.md)).

Within a protocol version, change is **additive only**: new optional fields.
Removing a field, renaming one, or changing the meaning of an existing one requires
a new protocol integer. Unknown fields are preserved and re-emitted
([the envelope](#the-operation-envelope)), which is what makes additive change safe
on a mixed fleet.

**A new entity kind is NOT additive.** An unknown *field* is stored verbatim and re-emitted; an unknown *entity*
is not ignored — `applyToDatabase` throws `Operation names entity "…", which this
build does not know`, and the pull loop defers only an unresolvable referent. So an
older device handed an entity added after its release fails the page and stops
converging, reporting something that reads like corruption rather than like
"upgrade".

Making the client ignore unknown entities instead would be worse: a skipped
operation still advances the cursor, so it would be skipped for ever rather than
deferred — the same silent non-synchronization that filtering a batch client-side
was already reverted for. A refusal is right; it just belongs at the request
boundary rather than inside a fold.

Therefore a new entity kind takes a protocol integer, and the vocabulary is
version-scoped on the server. A protocol-1 client cannot push a protocol-2 entity,
and `GET /ops` and `GET /snapshot` **refuse a page or a fold containing one**, with
`protocol_unsupported`, the supported range, `requiredProtocol`, and the entity
name so the client can say which feature the upgrade is for. A snapshot is refused
over the whole fold rather than per page, because a device that applied the
admissible pages and failed on a later one would be left holding a partial
hydration.

`backups.protocol` records **the lowest protocol that can replay that backup**, not
the ceiling of the Worker that took it. A backup containing a verdict requires 6.
A backup containing only protocol 1 entities still requires just 1. A restore is
also refused when the backup needs a protocol the *request* cannot read — otherwise the epoch moves, the pre-restore capture is
spent, and the device that asked is left on a timeline it cannot hydrate.

### Error taxonomy

Errors reuse the shape the CLI already returns —
`{ code, message, retryable }` — and extend the existing vocabulary rather than
inventing a parallel one.

| Code | HTTP | Retryable | Means |
|---|---|---|---|
| `validation` | 400 | no | Malformed envelope, unresolvable referent, bad field |
| `auth` | 401 | no | Missing or invalid credential |
| `forbidden` | 403 | no | Not a member of this repository, or cross-repository `repoId` |
| `revoked` | 403 | no | This device was revoked; re-connect required |
| `not_found` | 404 | no | Unknown repository or entity |
| `conflict` | 409 | no | Lease lost, or a `baseVersion` conflict the server refused |
| `epoch_changed` | 409 | no | Cursor is from a superseded epoch; re-bootstrap |
| `cursor_invalid` | 400 | no | Cursor is unparseable or from another repository |
| `payload_too_large` | 413 | no | Batch or single payload exceeds the documented cap |
| `schema_ahead` | 422 | no | Operation stamped with a schema this device cannot apply |
| `protocol_unsupported` | 426 | no | Client protocol outside the supported range or too old for the requested entities |
| `rate_limited` | 429 | **yes** | Bounded backoff, honour `Retry-After` |
| `unavailable` | 503 | **yes** | Transient server or transport failure |
| `offline` | — | **yes** | Client-side: no connectivity. Local work continues. |

Only `rate_limited`, `unavailable` and `offline` are retried. Everything else is a
decision for a human, and retrying it is how a client turns one bad request into a
sustained one.

**The client surfaces every one of these as itself.** Each code is a
`StapleErrorCode` member. A sync failure's envelope `code` is the service's code,
its `retryable` is the column above, and the CLI exits with the code's own number:
`validation` 2, `not_found` 3 and `conflict` 4, shared with the tracker, then 11 to
21 in this table's order ([cli.md](cli.md#exit-codes)). A refusal the client makes
before sending has the same shape as the service's. Examples are the handshake's
`protocol_unsupported`, a pulled operation's `schema_ahead`, an oversized seed row's
`payload_too_large` and the backup consent's `forbidden`. `src/core/cloud/errors.ts`
builds all of them. `detail.cloudCode` and `detail.retryable` repeat the code and the
bit for `--json` consumers that read them from before this. A code the client does not
know is `unavailable`, and so is an `offline` sent by a server, because `offline` is
the client's own condition.

**`conflict` also answers a write in the wrong vocabulary.** A repository holds
a hub's registry (`registration`, `crossLink`) or a workspace's data, never both. The
service records which in `repos.vocabulary` and claims it with the repository's first
write. After that, a push or a restore of the other vocabulary is refused before anything
is written, as `conflict` with `repositoryVocabulary` and `requestVocabulary` in the body.
`requestVocabulary` is `"mixed"` for a backup captured before the rule existed that holds
both. It reuses `conflict` rather than adding a code on purpose: a client maps a code it
does not know to `unavailable`, which is retried, so a new code would have made every
released client retry a permanent refusal. The client names the remedy, which is that the
other vocabulary needs its own repository, and `isVocabularyRefusal` in
`src/core/cloud/client.ts` separates this refusal from a lease race. Provisioning and the
cleanup for a repository contaminated before the rule existed are in `worker/README.md`.

**`Retry-After` is honoured.** The Worker sends it with every
`rate_limited` (`Retry-After: 60`, at 120 requests a minute per device), and the client
reads it — delta-seconds or an HTTP date — into `detail.retryAfter` and acts on it:

- **Within one sync, a `rate_limited` is waited out and the request sent again**,
  without spending one of the three transient-failure attempts, because being told "not
  yet" is not a failure. This is what carries the first sync of a large workspace, which
  uploads its whole history in batches of `maxBatchSize` and can run past the limit, to
  the end in one command instead of stopping halfway. `staple cloud sync` says on stderr
  that it is waiting and for how long.
- **Bounded twice**, so an absurd or hostile value cannot hang a command: no single wait
  over two minutes, and no more than ten minutes of waiting in one sync. A service asking
  for longer is reported at once, as `rate_limited` with its `retryAfter`, rather than
  asked again in 200 ms; everything already acknowledged stays acknowledged, and the next
  sync sends the rest exactly once.
- **Any other retryable answer carrying `Retry-After`** — an `unavailable` 503 — still
  spends an attempt, and waits at least what the service asked for within the same bounds,
  instead of the `min(2s, 200ms · 2ⁿ)` default.
- **Automatic sync does not wait inside a run** — a run has a budget — and schedules its
  next run no sooner than the service asked: its jittered backoff (five seconds, doubling,
  capped at five minutes) or the `Retry-After`, whichever is later — the `Retry-After`
  bounded at fifteen minutes, because taken as given `Retry-After: 31536000` would put the next
  run a year out and anything past about 1e14 seconds would throw inside the scheduler. A wait
  it is keeping shows in `staple cloud status` and, per workspace, in `staple cloud status
  --all` (`autoWaitingUntil`), and any sync that works ends it.

The tests drive the real client against the fake service with the Worker's limit switched
on, on a clock the test moves by exactly what the client sleeps
(`test/cloud-rate-limit.test.ts`).

## Backup, disconnect and purge are three different things

Conflating them is the most expensive mistake available here, so they are named
apart and behave apart.

**Disconnect** is local. `staple cloud disconnect` removes this device's
credential, stops all later cloud traffic, and preserves the entire local
database including pending outbox operations. Remote state is untouched, other
devices are unaffected, and reconnecting later resumes from the preserved cursor
or re-bootstraps.

**Purge** is remote, separately named, and never a flag on disconnect.
`staple cloud purge` deletes the repository's remote operations, materialized
state and backups. It requires typed confirmation, prints a retention disclosure
first — what is stored, where, for how long, and who can read it — and does not
touch the local database. Every other device's next request fails `not_found` and
they keep their local state.

**The typed confirmation goes on the wire, and the service checks it.** The command
demands the repository id typed back (`--confirm <repositoryId>`) and sends what was
typed as the DELETE's JSON body, `{ "confirm": "<repositoryId>" }`. The service
purges only when `confirm` is exactly the repository the credential belongs to, so a
device token on its own cannot destroy the repository. Otherwise it answers
`validation` (400, not retryable) with a `confirmation` detail and deletes nothing:

| `confirmation` | When | What the person is told |
|---|---|---|
| `missing` | no body, an empty body, or no `confirm` key | the request carried no typed confirmation; update staple and run the command again |
| `mismatch` | `confirm` is anything but the repository id | `confirm` does not match this repository's id |

`missing` is what every client released before this rule gets, because those builds
send the purge with no body. They print the service's message as it is, so that
message says to update staple. The current client never sends a purge without
`confirm`; if the service still reports `missing`, something between the machine and
the service dropped the DELETE's body, and the command says so. It reports both
refusals as `NOTHING WAS PURGED`, exits 2, and keeps the local credential.

**Why a JSON body and not a header.** Restore already takes its typed confirmation as
`confirm` in a JSON body, so both destructive routes spell it the same way. The client
already sends a JSON body on a DELETE with its `Content-Length` (lease release), and
the Worker already reads one there, so nothing new was needed on either side. The
Worker caps the purge body from `Content-Length` before reading it, with the same cap
a push gets. A header would have needed a per-call header option on the transport
that nothing else uses. Both refusals are pinned once, in
`worker/test/purge-fixture.ts`, which the Worker's suite and the fake service the
client is tested against both answer to.

There is no purge over MCP and none in the page. The check on the wire proves the
caller knew the repository id. It cannot prove that a person read the disclosure, and
a model or a page script can read the id as easily as it can read anything else.

**Backup** is a third opt-in and is disaster recovery, not convergence. It is a
point-in-time export with its own retention and its own commands. Creating,
retaining or deleting a backup changes no cursor and no convergence state. The service
keeps it as a point in its fold of the log — the epoch, the cutoff, and the fold's counts
there — rather than as a copy, so a backup costs one row whatever the size of the
repository ([the service keeps its fold](#the-service-keeps-its-fold-and-folds-it-a-request-at-a-time)).

**Restore is epoch-safe or it is not a restore.** It either appends compensating
operations that move the log forward, or it increments the epoch and forces every
device through a bounded re-bootstrap. It never moves remote state behind an
active cursor within the same epoch, it requires confirmation and a compatibility
check, and it takes a recoverable pre-restore snapshot first. It never merges
database files.

**How the epoch-changing form is built**, because "bump the epoch" on its own is
not one of the two options and the difference is invisible from outside. The
server *stages* the backup's folded state as operations stamped with `epoch + 1`
while the repository is still on `epoch`, and only then moves `repos.epoch` in
one guarded statement. Both `GET /ops` and `GET /snapshot` filter on the
session's epoch, so until that flip no device can see a single staged row, and
after it every device re-bootstraps into an epoch that is *already fully
materialised*. Staging before flipping is what makes the cutover atomic across
several requests; flipping first would leave a window in which a device
re-bootstraps into a half-materialised epoch and hydrates half a repository.

The pre-restore snapshot is an ordinary backup with `kind: "pre-restore"`,
restorable by the same route. That is what "recoverable" has to mean: not a
record that a restore happened, but a thing you can restore.

## What this is not: external tracker sync

Cloud sync replicates **Staple to Staple**. Every device runs the same schema, the
same vocabulary and the same semantics, so an operation means the same thing
everywhere and the only hard problems are ordering, exclusivity and consent.

External tracker integration — GitHub Issues, ClickUp, TaskLink field ownership —
is a different problem, and cloud sync does not do it. It maps Staple's model onto a
foreign one that has its own ids, its own statuses, its own permissions and its
own idea of what a comment is. It needs field ownership rules (which side wins for
which field), provider mapping, per-provider credentials and per-provider rate
limits. **None of that is defined here, and nothing here should be read as
defining it.**

What the two could share, at most, is the journal: the journal seam records every
local mutation once, and an adapter could *read* that journal instead of
re-discovering changes by polling. What they must not share is a second
reconciliation engine. If an adapter appears to need its own outbox, its own
conflict table and its own retry loop, that is the signal to generalize this one —
not a licence to build a parallel one alongside it.

**No adapter exists, and as built none can read the journal**, for two reasons
that are both small and both load-bearing:

- **The seam is armed by cloud connection.** `Journal.armed()` requires a device
  id *and* `sync_state.repository_id`, and `flush()` returns early without both —
  so on a machine that has never run `staple cloud connect` there are no outbox
  rows and no version rows at all. That is the correct privacy posture for cloud
  sync and the wrong one for an adapter, because it makes external-tracker sync
  depend on cloud sync being connected, which is precisely the coupling this
  section exists to prevent. Journalling has to become armed by *any* enabled
  replication consumer, not by this one. And arming alone would not be enough: the
  journal records what changed after arming, never what already existed, which is
  why cloud sync [seeds](#a-workspaces-history-reaches-the-service-when-it-first-synchronizes)
  its repository from the database's rows at the first sync. An adapter needs the
  same first step, reading rows rather than the journal.
- **The outbox has one consumer.** `sync_outbox.acknowledged_seq` is a single
  column, written only by the cloud push path; `pending()` means "not yet sent to
  the cloud", and `compact()` deletes rows the cloud has acknowledged. A second
  reader has nowhere to record its own progress and would have its queue pruned by
  the first reader's routine housekeeping. Per-consumer delivery state is the
  missing piece, and no sync table carries a provider or remote discriminator to
  hang it on.

So the boundary holds in the direction that matters — **the replication
infrastructure is built and must not be built twice** — while the one thing this
page offered to share needs a bounded generalization first. What an adapter should
reuse rather than reimplement: the outbox and the seam once generalized, the
conflict record and its resolution and settle rules, the per-field detection and
merge engine and its `sync_field_writes` provenance, the credential store's
keychain / `secret-tool` / `0600` mechanism selection, the retryable-code taxonomy,
and both backoff mechanisms. What it must add on top: a field-*ownership* policy,
which does not exist here in any form — arbitration in cloud sync is version and
provenance based and its answer to a genuine collision is to withhold the field and
escalate, never to declare a winner.

One obligation is easy to miss and expensive to miss. Migration 011's invariant is
that **every** path which can change a field records provenance — the journal
flush, the apply path and a bootstrap all do. An adapter writing Staple rows from
an external system is a *fourth* such path, and one that does not write
`sync_field_writes` silently reopens the relay hole that migration exists to have
closed.

Concretely, this page defines no TaskLink field, no external id column, no
provider adapter and no field-ownership policy. It does not reserve names for
them either.

## Known limits

Honest gaps, so nobody discovers them the hard way.

- **No end-to-end encryption.** The Cloudflare or self-hosted operator
  can read every issue body and attachment. Stated in
  [Trust boundaries](#trust-boundaries) and repeated here because it is the single
  most important thing to know before connecting.
- **One Node process per local data directory.** SQLite locking requires a
  local filesystem. A large push can briefly block the event loop. Cloudflare
  instead enforces platform limits on Worker invocations, D1 and R2.
- **The hub does not synchronize by itself.** Cross-workspace `blocks` edges and the
  identifier-prefix registry are machine-local until a person publishes them with
  `staple hub registry publish` and another machine adopts them with
  `staple hub registry adopt --apply`, both explicit, under the fourth consent (see
  ["The hub registry is a set, not a map"](#the-hub-registry-is-a-set-not-a-map)).
  A blocker's *status* lives in its workspace, so a cross-workspace blocker resolved on
  one machine is visible on another only once that workspace has synced there too.
  `unresolvable → treat as blocked` ([architecture.md](architecture.md)) is still the
  behaviour for a blocker whose workspace is not on this machine.

  `staple cloud connect --all` does **not** change this, and the distinction is
  worth stating because the command reads as though it might. It is a **fan-out
  over locally registered workspaces**, not a synced hub: one gesture on one
  machine, visiting each registered workspace in turn and performing the
  per-repository connect that already existed. Each workspace keeps **its own
  credential**, so revoking one does not disconnect the others; the device id is
  shared, because it always was — one machine is one device in every repository
  it is enrolled in. Nothing in the wire format can say that two repositories sit
  in one hub, so the service never learns that they do. `status --all` and
  `sync --all` are the same shape, and `sync --all` reports a **per-workspace
  outcome**: one workspace failing does not stop the others, and an aggregate
  "sync failed" is not a thing it can print.

  There is deliberately **no `cloud auto --all`**. Connecting in twelve places is
  one decision made twelve times; agreeing that a machine may talk to a service
  *without being asked again* is a different kind of decision, and it stays
  per-workspace so that a hub-wide connect cannot become hub-wide background
  traffic by adding one word.
- **An identifier two devices minted alike changes once, on the device that minted it
  second.** Its issue is renumbered by that device when the earlier claim reaches it
  ([Identifiers and other unique values](#identifiers-and-other-unique-values)). The old
  number keeps resolving on that machine, and a comment on the issue says what it was;
  a number written into a commit message before then names the other device's issue on
  every machine but that one.
- **`document_revisions` has no foreign key to `issues`.** Orphaned revisions are
  already reachable locally today; sync does not introduce the hazard and does not
  fix it either.
- **`cross_links` is repository state kept in a machine-local file.** A
  cross-workspace dependency is a fact about two repositories, but it lives in the
  hub. The hub registry is how it leaves the machine: published and adopted
  explicitly, never ridden along in either repository's own sync.
- **Ordered-collection conflicts are all-or-nothing.** Two humans reordering the
  queue offline get two whole plans and pick one. There is no per-row merge, on
  purpose.
- **A device offline longer than the compaction horizon re-bootstraps.** Its
  pending local work survives — the outbox is never compacted — but it pays a full
  hydration to rejoin.
- **Attachments and binary content are out of scope.** Documents are text; the
  payload cap is a text cap.
- **The free plan ceiling is roughly 50,000 operations per day, and it is a hard
  failure.** As of 2026-09-01 the free-tier daily quotas are enforced rather than
  advisory: queries return errors until midnight UTC once the account exceeds
  100,000 rows written per day. The operations table writes about two rows per
  operation — one to the table, one to its unique index — plus one per batch for
  the high-water mark. **This is the scale to design for.** A two-machine tracker
  will not approach it, and nothing here is optimized as though it might.
- **Ten milliseconds of CPU per request on the free plan.** Enough to parse a
  200-operation batch and hash a token; not enough to parse a multi-megabyte body.
  It is why the size check reads `Content-Length` instead of measuring the parsed
  body.
- **One repository per connection.** There is no cross-repository transaction and
  no operation spanning two repositories, by design.
