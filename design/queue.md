# The pickup queue

The contract behind the pickup queue, for people working on staple. The user guide is [docs/queue.md](../docs/queue.md).

An explicit, human-ordered plan of what agents pick up next, separate from
status, priority and display grouping. This page covers the plan's storage
(workspace migration 008: the `queue_entries` table, the plan's order and its
revision), the resolver that turns it into an effective order, the
`queue.policy` setting, the human override, the CLI, MCP and HTTP surfaces,
the web UI's Queue view, the agent protocol and the diagnostics. Milestones
plug into it as containers ([milestones.md](milestones.md)). Every rule names
the test that pins it.

## Presentation sort is not the queue

With nothing queued, `inbox` READY is in **presentation sort**: category tier (`active, review,
ready, unstarted`), then priority, then `created_at`, then `rowid`
(`issuesQuery` in `src/core/store.ts`). It is a good default and it stays the
default for everything the queue does not mention. But it is derived from
fields that mean other things — a priority is a judgement about importance,
`created_at` is an accident of when somebody typed — and neither is a
statement that *this comes before that*. The queue is that statement, and it is
its own data: nothing about it is derived from priority, `created_at` or the
configured status order, and reordering statuses never reorders the queue.
(Pinned by `store-queue.test.ts` — *"plan order ignores priority,
created_at and configured status order"*.)

Two orders therefore exist and both are shown. **Plan order** is the rows a
human put in the queue, containers included, in the order they put them — what
the editor edits. **Effective order** is the plan with every container expanded
to leaf work and every row annotated with whether an agent may take it — what
agents receive, and what READY derives from. A row's `planPosition` and its
effective `position` are reported side by side wherever they differ. (Pinned by
`queue-surfaces.test.ts` — *"reports plan position and effective position
separately"*.)

## The resolver — one deterministic next-item algorithm

One function, `store.queue().effectiveQueue({actor?})`, is the only thing that computes
the effective order, and every surface — `inbox`, `queue`, `queue next`, the
checkout guard, MCP, HTTP and the editor's preview — reads it. It combines
plan ranks, the issue tree, milestone membership, statuses, gates, claims
and dependencies with the workspace's pickup and overlap settings.
Even the holder's own claim is never a fresh pickup.

**Start gates.** The queue and checkout share `resolveGates`
(`src/core/coordination/resolver.ts`). Local hard blockers use the store's
batched index and atomic checkout guard. The resolver reads local contracts
from `relations` and portable start gates from the consumer's
`foreign_relations`. It groups foreign reads by producer repository and
resolves repository and issue IDs through the hub. Legacy hub `cross_links`
still use workspace slug and ticket identifier. A missing hub can hide legacy
links, but a saved portable gate still holds if the producer is unreadable.
Stored gates apply even with coordination off.

| Edge | When pickup can start |
|---|---|
| `blocks` | The blocker has resolved (done or cancelled). An unreadable blocker holds pickup. |
| `contract` | The producer has agreed. Completion alone is insufficient. Missing, unreadable, revoked or cancelled producers hold new starts. |
| `verified-with` | Never holds start. It links work to a checkpoint. |
| `may-affect` | Never holds start. It flags possible impact for review. |

Callers such as Inbox can supply the maps from the same read.
(Pinned by `queue-surfaces.test.ts` — *"CLI, MCP, HTTP and
inbox return the same revision and the same order"*; `store-queue.test.ts` —
*"survives restart with a stable total order"*.)

**Step 1 — expand.** Walk the plan in rank order. A leaf is emitted as one
effective row. A **container** — an issue with at least one open child — is
never emitted as itself; it is expanded in place, depth-first, to its open
leaf descendants (the same "nothing open underneath" test gates use, so a
parent a human gave a status to after its children finished is a leaf). A
**milestone** is a container over its MEMBERSHIP rather than over its
children, so one queued milestone reserves one plan position and expands **in
membership order first, then in hierarchy order**: each direct member in rank
order, each member expanded by this rule, then the milestone's own open
children (if a human parented anything under it) by this rule again — what a
milestone is and how its membership is ordered is
[milestones.md](milestones.md). It is never emitted as a row itself, in the
plan or in the unqueued band, because nobody checks out a milestone.
Membership is read on every call and nothing is cached, so a `milestone mv` is
visible on the very next read and no queue write happens or is needed.
Siblings inside a container expand in **presentation sort**, so a queued epic
behaves exactly like the unqueued inbox restricted to that epic; a human who wants
a different order inside it queues the child explicitly. An issue reached
twice — queued directly and via a container, or via two containers — is
emitted once, at its **first** occurrence. (Pinned by
`store-queue-resolver.test.ts` — *"expands a container to open leaves,
depth-first"*, *"never emits a container as a row"*, *"treats a parent
resolved after its children as a leaf, not a container"*, *"emits a
doubly-reached issue once, at its first occurrence"*, *"expands a milestone in
membership order, then each member by the tree rule"*, *"a milestone's own
children follow its members"*, *"reordering membership updates effective order
on the next read"*.)

**Step 2 — detached findings and ordinary pickup.** A finding records the UUID
of its origin before the slash in `origin_id`. An open leaf finding is detached
when the plan did not reach it, neither it nor an ancestor belongs to a milestone,
and it blocks no unresolved ticket. Its `followUp` field gives the origin reference,
priority, proximity and creation time. With `queue.followUps=off` it stays in ordinary
presentation order. With `band` the order is `plan`, `follow_up`, then `unqueued`.
Both later bands have `unqueued: true`. Inbox keeps containers with their children.

Detached findings sort by priority (critical first), then proximity, oldest creation
time and finally immutable UUID. An active commitment means open planned work in the
origin's ancestry, an active or reviewing milestone, or the earliest open horizon.
Open work means an open origin or ancestor epic. Other origins, including missing
ones, count as shipped. The virtual scope `follow-ups` always uses this ordering,
pulls finding blockers of its own rows ahead of their targets so a follow-ups run
never stalls on its own blocker, and excludes planning steps.

A finding blocking open work travels before the earliest target it can unblock.
The resolver follows blocker chains once, expands containers to open leaves and
preserves explicit plan placement. Only a blocked, unclaimed, non-held plan target
can give a rider strict precedence. Riders keep `planPosition` null and identify
the immediate target in `ridesWith` and placement in `ridesBefore` and
`ridesBeforeEntry`. The structural expansion field `via` stays unchanged. An
external finding also holds automatic container completion until the edge is
removed or the finding resolves.

[Source review tasks](../docs/queue.md#source-review-tasks) take precedence
among unclaimed ready or unstarted rows. The resolver keeps other rows in
their slots. Milestone pickup includes reviews of consumers inside the
milestone and of local consumers referenced by it. These checks add nothing
to milestone progress.

**Step 3 — classify.** Each effective row gets one `eligibility`, the first
rule that matches; the ladder is hard constraints only, and rank is not on it:

| # | eligibility | when |
|---|---|---|
| 1 | `resolved` | category `done` or `cancelled` |
| 2 | `unavailable` | voided on another device while it was open here, and nobody holds it (`detail.conflict: "voided_conflict"`, [semantics.md](semantics.md#voided-records)) |
| 3 | `gated` | `queuedBy` non-null, or category `gated` — named before a blocker, as the inbox does |
| 4 | `blocked` | a pickup hold, an unresolved local or foreign blocker, an unresolvable foreign blocker, or category `blocked` |
| 5 | `claimed` | any live claim, including the actor's own ongoing work; `detail.conflict` as above when it was voided meanwhile |
| 6 | `blocked` | a contract still waiting for agreement |
| 7 | `unavailable` | status outside the configured checkout set |
| 8 | `assigned_to_other_member` | pickup with a member list, when assigned to another member |
| 9 | `blocked` | an active deferral or a predicted overlap held by policy |
| 10 | `eligible` | a leaf that passed the checks above |

Every non-eligible row carries a `reason` sentence and a `detail` object saying
why (`queuedBy`, the blocker identifiers, the holder and their `idleSeconds`, or
an unavailable status). Every
effective row also carries `claim`: full holder, activity, and scope metadata
when held, or `null` for a fresh pickup. Rows are **never dropped** for
being ineligible — the plan is shown whole, so a human can see what their order
is waiting on, and a blocked or gated member of a milestone stays where its
milestone put it while the resolver advances past it by the ladder. Milestone
target dates appear as `dueAt` on the row — the day's inclusive `endsAt` bound
(`2026-10-31T23:59:59.999Z`), never the bare day, so comparing it to `now` honours
the whole target day ([milestones.md](milestones.md#dates-calendar-days-utc-inclusive)) —
and are not an input to order or eligibility: a date explains urgency, it never
reorders a plan somebody wrote by hand — change every date in the workspace and the effective answer is
byte-identical but for `dueAt`. The member check applies to pickup only.
`--any-assignee` omits it.
(Pinned by `store-queue-resolver.test.ts` — *"classifies by the ladder, first
match wins"*, *"names the gate before the blocker"*, *"treats an unresolvable
cross-workspace blocker as blocked"*, *"never drops an ineligible row"*, *"a
blocked or gated member stays visible under its milestone"*, *"a milestone date
changes dueAt and nothing else"*, *"changing milestone dates never reorders an
explicit plan"*.)

**Step 4 — say where the row is planned.** Every effective row also carries
two paths, both arrays of identifiers, outermost first, and both `[]` rather
than null when there is nothing to say. **`milestonePath`** is the milestone
the row belongs to — its own membership, else the nearest ancestor's — so a
row reached THROUGH a queued milestone and a row that merely belongs to one
report the same thing, and `via` stays the field that says which container
this row was expanded out of. It holds at most one element, because a
milestone cannot be a member of a milestone. **`epicPath`** is the row's
ANCESTOR epics; a row is never in its own path. Both are facts about the tree
rather than about the plan, so the unqueued band carries them too, and neither
is an input to order or eligibility. `staple queue --effective` prints them as
one `path` column. (Pinned by `store-queue-resolver.test.ts` — *"reports the
milestone and epic path for every effective row"*; `queue-surfaces.test.ts` —
*"reports the milestone and epic path for every effective row on every
surface"*.)

**Next item** is the first `eligible` row; the rows before it are returned as
`skipped`, each with its eligibility, detail, and claim context. A live claim
prevents fresh pickup even for the holder. (Pinned by
`store-queue-resolver.test.ts` — *"next is the first
eligible row and lists what it skipped"*, *"has no eligible row, and no next,
when everything is held"*.)

**Scoped pickup.** `effectiveQueue({actor, scope})` — `staple queue next --scope
<ref>`, `next_task {scope}`, `GET /api/queue/next?scope=` — answers the same
question inside ONE container, for an agent that has been pointed at an epic or a
milestone rather than at the whole queue. The whole order is computed first and
then narrowed, so a scoped row carries exactly the eligibility, reason, `claim`
and `position` the unscoped answer gives it: a scope changes which rows are
considered, never what a row is, and `skipped` still names every stepped-over
row — the ones inside the scope.

- **What a scope is.** An epic or a milestone, whatever it holds today (an empty
  one is an empty scope, not an error), or any other issue with children. A leaf
  is refused with `validation` (exit 2) — there is nothing under it to pick up,
  and "take this one" is `checkout`. A ref from another workspace is
  `validation`, as it is for every plan write; an unknown one is `not_found`
  (exit 3). `--scope` on anything but `queue next` is `validation`.
- **Structural membership.** Exactly what queueing the scope would reach, over the
  whole tree rather than the open one: every child at any depth, and every
  member of any milestone met on the way — the scope's own members (the
  progress rollup's "members plus their descendants"), and the members of a
  milestone parented under the scope — with their descendants. An open leaf
  under a resolved parent is therefore still inside its epic, and a member of a
  child milestone is inside the parent. The scope is never a row of its own
  scope. Pickup also pulls unresolved finding blockers of the scope or any
  member and their open leaves, transitively. This leaves progress and the
  milestone path unchanged. Milestone next uses the same scoped ordering.
- **Order.** The plan first, then the scope's own shape. Rows the plan reaches
  — queued directly or through any queued container — keep their effective
  order. The scope's UNQUEUED work follows in the order queueing the scope would
  give it (a milestone's membership order, then the tree rule; an epic's tree
  rule), not in presentation sort, because a milestone's member order is a
  human's plan even when the milestone itself is not in the queue. That is the
  one place a scoped answer is not a plain filter, and it is why `position` —
  the row's place in the WHOLE effective order, the number `out_of_order`
  speaks — need not rise through the unqueued part of a scoped answer. The
  array order is the answer.
- **Shape.** The answer echoes `scope: {issueId, identifier, title, kind,
  status}`; an unscoped answer has no `scope` key at all. A null `next` with no
  unresolved row in `skipped` means the scope has no open work left; a null
  `next` with unresolved rows means everything inside is held, gated or blocked.
- **Strict.** The order guard in `checkout` is not scoped: under `queue.policy =
  strict` it compares a scoped `next` against the WHOLE plan, so it is refused
  `out_of_order` whenever an eligible plan row outside the scope comes before
  it — whether the scoped row is queued later in the plan or sits in the
  unqueued band. Advisory (the default) never refuses it.

(Pinned by `store-queue-resolver.test.ts` — *"limits next and skipped to rows
inside the epic, in queue order"*, *"answers inside an unqueued milestone: its
members plus their descendants, in membership order"*, *"puts the rows the plan
reaches before the scope's unqueued work"*, *"reaches an open leaf under a
resolved parent inside the scope"*, *"a member of a milestone under the scope is
inside it"*, *"an empty container is an empty scope, and
never offers itself"*, *"refuses an unknown scope as not_found and a leaf or
foreign ref as validation"*; `queue-surfaces.test.ts` — *"scoped next is one
shape on CLI, MCP and HTTP, limited to the scope"*, *"an unknown or leaf scope is
refused the same way on every surface"*.)

**Inbox.** A gate or `queuedBy` puts work in QUEUED first. BLOCKED
includes blocked rows, pickup holds, unresolved blockers and unclaimed
work waiting for agreement. Other tickets go in READY, which can include a
claimed ticket. READY uses effective order and shows each row's
`position`. QUEUED/BLOCKED rows in the plan
carry their `planPosition` as a cue. A container is in READY but is not an
effective row, so it has no `position` of its own and ranks where its earliest
plan-band descendant does; with an EMPTY queue nothing is in the plan band and
the list is byte-identical to the presentation sort. (Pinned by
`queue-surfaces.test.ts` — *"READY is in effective order and carries
positions"*, *"a queued-but-gated row stays in QUEUED with its plan
position"*.)

## Coordination on queue rows

Even an eligible row can carry `detail.coordination`. For an unclaimed
consumer, `waitsOnAgreement` names the producers, workspaces, agreement
states and reasons. Once agreed, each still-open producer appears in
`speculative` with its source name and the revision and commit when known.
The resolver prefers the consumer's pin or latest answer. It derives the
list on each read, so a finished producer drops out without a ticket edit.
Revocation or cancellation during work leaves the claim in place and
surfaces `agreementRevoked` with the actor, time and reason when known.
The next fresh start waits again.

### File overlaps

Migration `037-phase3-scheduling-overlap-runs` adds nullable `issues.paths`.
Tickets and plan rows accept repository-relative paths, directories and
globs. Scaffold copies a row's `paths` onto its ticket. These declarations
sync. Overlap decisions and [run snapshots](runs.md#milestone-runs-across-workspaces)
stay on this machine.

Before pickup, `predictOverlap` compares a candidate with live work in the
same repository, including worktrees and registered workspaces sharing a
Git directory or normalized remote. It combines the recorded branch diff,
**Files touched** from the latest worklog and declared paths. A missing
branch goes in `uncheckedBranches` without a fetch. With no file evidence
and no branch it returns `checked: false` and
`predictionSkipped: "no_declared_paths_or_branch"`. A skipped prediction
says nothing about file safety. Pickup can omit this field in an idle
workspace with coordination off.

The row's `detail.coordination.overlap` describes the first pair, shared
files and whether the match is predicted and held. Pickup and checkout
can return all matches in `overlapWarnings` and guidance in `coordination`.
The workspace setting `queue.overlapPolicy` applies even to an empty plan.

- `warn` (default) keeps the row eligible and includes unmerged branches in review.
- `hold` skips a predicted overlap with live work. Review branches cannot
  hold pickup. Checkout checks again in the claim transaction and exits 10
  with `detail.code` of `overlap_hold`. A person can authorize
  `staple checkout APP-4 --override -m "We agreed to edit separate functions"`.

After pickup, checkpoints, branch updates and attempt heartbeats can report
observed overlaps. Both policies allow the write and keep the claim. Only
a person decides how to proceed. Migration 037 stores that choice in
`overlap_decisions`, keyed by the unordered ticket pair and sorted shared files.

- `defer` asks the holder to checkpoint and release at the next handoff
  (`releaseRequested`). The selected ticket shows `detail.coordination.deferred`
  and waits for the other claim. A later checkout of the other ticket does
  not reactivate the decision.
- `proceed` suppresses that pair for exactly those shared files. A change
  to the set can raise a new warning.

## Policy: advisory or strict

The workspace setting `queue.policy` in `src/core/settings-registry.ts`
controls checkout order independently of file overlaps. Checkout reads it
on every attempt.
**`advisory`** is the default: the queue orders and explains, and checkout is
never refused for order. Upgrading a workspace changes nothing an agent can
observe until a human sets `strict`. (Pinned by `store-settings.test.ts` —
*"queue.policy defaults to advisory"*; `store-queue-resolver.test.ts` —
*"advisory never refuses a checkout for order"*.)

**`strict`** refuses a checkout of issue X when an `eligible` row
exists **earlier** in effective order — earlier meaning a smaller position, or
any position at all when X is in the unqueued band. The refusal has its own
code, **`out_of_order`, exit 10**, non-retryable, and its `detail` names what
the agent should take instead:

```json
{"code":"out_of_order",
 "message":"STA-146 is later in the queue than STA-67, which is ready. Take STA-67, or ask a human to reorder or override.",
 "detail":{"policy":"strict","expected":["STA-67"],"position":14,"expectedPosition":2},
 "retryable":false}
```

It is not `conflict` (somebody else got there first — pick another *now*) and
not `gated` (a person must act) but a third instruction: *the plan says
something else comes first*. Retrying does not clear it; taking the expected
item does. "Earlier" is measured against the PLAN BAND only: the unqueued band
is ordered, but it is not a human's statement that this comes before that, which
is why an empty queue refuses nothing. (Pinned by
`store-queue-resolver.test.ts` — *"strict refuses a later checkout with
out_of_order, naming the earlier eligible rows"*, *"strict allows the head
row"*, *"strict allows a later row once every earlier row is ineligible"*,
*"strict refuses unqueued work while any plan row is eligible"*, *"strict is a
no-op on an empty queue"*; `queue-surfaces.test.ts` — *"exits 10 with the
out_of_order triple"*, *"refuses the same way on MCP and HTTP"*.)

**Where the guard sits.** In `checkoutIssue`, the order check runs after the
crash-recovery re-claim (an agent resuming its own held ticket is mid-flight
work, not a pickup) and after the gate, contract, cross-workspace and file
overlap checks, inside the same immediate transaction as the claiming `UPDATE`. That
placement is what makes strict serializable: two agents racing for the head
row are the ordinary `conflict` case, and the loser's next read sees the row as
`claimed` and gets the second row — so two agents never both pass the same
next-item check. `--steal-if-stale` does not route around it: a stale holder
and a plan are unrelated facts. (Pinned by `queue-concurrency.test.ts` — *"two
processes cannot both pass strict next-item checkout"*, *"a second process is
refused out_of_order rather than jumping the head"*, *"a reorder committed
during a checkout has a deterministic, serializable outcome"*, *"a human
override lands beside a concurrent checkout and records what it stepped over"*,
*"releasing a stale claim re-derives the effective order for the next
process"*;
`store-queue-resolver.test.ts` — *"still lets the existing holder re-claim"*,
*"is not bypassed by --steal-if-stale"*.)

**Hard constraints are never bypassed by rank, in either mode.** A blocker, a
pending or `changes_requested` gate, a live claim and a resolved status all
refuse or skip exactly as they do without a queue; the queue can only order what is
already takeable. Approve, request-changes, `blockers_resolved` and a release
change eligibility on the very next read — no queue write happens or is needed.
(Pinned by `store-queue-resolver.test.ts` — *"rank cannot lift a blocked row"*,
*"rank cannot lift a gated row"*, *"approve re-derives effective order on the
next read"*; `queue-lifecycle.test.ts` — *"gate, request-changes and approve
each land on the next read, with no queue write"*, *"a live claim is skipped, a
steal moves it, and a release hands the head back"* — both of which read the
order back through the CLI, MCP and HTTP and assert the revision never moved,
because a re-derivation that needed a queue write would not be one.)

## Human override

A person can authorize `staple checkout <ref> --override -m "<reason>"`
(MCP `checkout_task {override_reason}`, HTTP `/api/action` with
`overrideReason`). A reason is mandatory. Local hard blockers, approval
gates and another agent's claim still apply.

Checkout records each hold it steps over, including on a takeover.

- `cross_blocker_overridden` records unresolved or unreadable foreign blockers.
- `contract_overridden` records the contracts. Their pins wait for agreement.
- `overlap_overridden` records the deferral or predicted hold and shared work.

A coordination override also emits `queue_overridden` only if it steps over
queue rows. An ordinary order override emits **`queue_overridden`** with
`actor`, `reason`, `policy`, `expected` (the identifiers it stepped over),
`position` and `expectedPosition`. It does not modify the plan: the displaced
rows keep their positions and the next agent still gets them first. In
`advisory` mode the flag is accepted, the event is still written, and nothing
else differs — the audit trail is the point, not the refusal. Queue mutations
themselves need no override: they are actor-attributed events, so an agent that
reorders is visible rather than forbidden, and the agent guide tells
it not to. (Pinned by `store-queue-resolver.test.ts` — *"emits queue_overridden
with actor, reason and the displaced rows"*, *"writes the event under advisory
too, where nothing was refused"*, *"an override does not reorder the plan"*;
`queue-surfaces.test.ts` — *"--override without -m is refused"*, *"an override
with a reason succeeds on every surface and is recorded"*.)

### Queueing work with no estimate

`queue.requireEstimate` (off by default, so a queue behaves as it always has) makes
`queue add` refuse a new entry that has no estimate, with `validation` naming every
unestimated ticket (`detail.unestimated`). "Leaf" is the resolver's word: a ticket
with no open child is judged by its own estimate, and a container (a milestone, or
any issue with an open child) by the leaves STEP 1 of the resolver expands it to, over
the same tree (no plan records, open children only), which are what queueing it hands
to agents. A container's own estimate does not count, a resolved leaf has nothing left
to estimate, and an open leaf under a resolved parent is not reached. A replay or a
move of a queued entry adds no work and is never judged, so turning the setting on
leaves the plan as it is. The rule judges the moment of adding: work later parented
under a queued container, or an estimate cleared afterwards, is not re-judged.

A person queues it anyway with `staple queue add <ref> --override -m "<reason>"`
(MCP `enqueue_task {override_reason}`, HTTP `/api/queue/enqueue` with
`overrideReason`). The reason is mandatory, becomes the entry's note when none is
given, and **`queue_estimate_overridden`** records `actor`, `reason` and the
`unestimated` tickets. It is written only when the override stepped over something.
The web UI offers no override, here as for checkout; it shows the refusal. A null
`overrideReason` on HTTP is no override, and a non-string one is refused. (Pinned by
`queue-require-estimate.test.ts`, and `queue-surfaces.test.ts` — *"an override
queues it on every surface and records who and why"*.)

## Lifecycle of an entry

**Resolved entries are kept, hidden and skipped.** When a queued issue — or a
queued container, by derivation — reaches `done` or `cancelled`, its entry stays
in the table at its rank, is `resolved` in effective order, and is hidden from
the default `queue` listing (`--all` shows it). Nothing removes it
automatically, because the plan is also the record of what was planned, and
because of the next rule. `staple queue prune` removes every resolved entry in
one transaction and emits one `queue_dequeued` per row with `reason: "pruned"`.
(Pinned by `store-queue.test.ts` — *"a resolved entry is kept and hidden"*,
*"prune removes only resolved entries and emits per-row events"*, and being
SKIPPED by `store-queue-resolver.test.ts` — *"classifies by the ladder, first
match wins"*.)

**Reopen restores position.** An issue that comes back out of `done` while its
entry still exists resumes at its rank on the next read — nothing to re-queue.
If the entry was pruned, the reopened issue is unqueued and sits in the
unqueued band. (Pinned by `store-queue.test.ts` — *"a reopened issue resumes its
plan position"* — and `store-queue-resolver.test.ts` — *"a reopened issue whose
entry was pruned lands in the unqueued band"*; both halves end to end, against a
row created after it, in `queue-lifecycle.test.ts` — *"resumes at its rank, and
lands in the unqueued band only after prune"*. Plan positions are numbered over
the entries that REMAIN, so a prune closes the hole rather than leaving one.)

**Duplicate membership.** An issue appears at most once in the plan
(`PRIMARY KEY (issue_id)`). Enqueueing a present issue with no position is
idempotent — the existing entry, `replayed: true`, no event; with a position it
is a move. A container and its descendant may both be queued; the descendant is
emitted at whichever comes first. (Pinned by *"enqueue of a present issue
is a no-op replay"*, *"enqueue with a position of a present issue is a move"*,
*"a container and its descendant may both be queued"*.)

**Deleted issues** cascade out of the table. **Renames, status changes and
re-parenting** do not touch the entry: it references `issues.id`, never the
identifier, title or parent. (Pinned by *"an entry survives rename,
status change and re-parent"*, *"deleting an issue deletes its entry"*.)

**Cross-workspace items.** A queue belongs to one workspace file. Its entries
reference only local issues. Enqueueing a foreign identifier fails with
`validation` naming its workspace. Foreign work affects eligibility through
the start gates above. For a queued milestone, `QueueStore.view` also adds
stream names and keys, showing foreign references beside the local rows
at the milestone's plan position. These rows carry `foreign: true` and
`workspace`. They show the home queue's row when available, otherwise an
unavailable row with `not_here` when the status is unknown. Only the home
queue hands out those tickets. Display rows never enter local `next`,
`skipped` or the strict order check.

`inbox --hub` lists each available registered workspace's issues, workspace by
workspace in slug order, each in presentation sort rather than effective order,
and strict enforcement is per workspace, since a checkout consults the queue of
the file the issue lives in. (Pinned by `store-queue.test.ts` — *"refuses a
foreign identifier and names its workspace"*.)

## Concurrent reorder: revision and CAS

The plan carries a monotonic **`revision`** (`meta.queue_revision`, starting at
`0`), bumped by every mutation including a renumber. Every read that returns the
plan returns it; every mutation accepts an optional `baseRevision` and is
refused with **`revision_conflict`** (exit 7, the one retryable code a tracker write returns) when it
does not match — the same rule revisioned documents follow. A refused reorder
changes nothing: the server order stands, the caller re-reads it and decides
again. The web editor always sends the base; the CLI sends it with `--base N`
and otherwise writes blind, which is the human's own risk to take. Bulk reorder
is one call, one transaction, one revision bump. (Pinned by
`store-queue.test.ts` — *"a stale baseRevision is refused with
revision_conflict and leaves the order unchanged"*, *"bulk reorder is atomic
and bumps the revision once"*; `src/ui/app/src/views/queue/queue-render.test.tsx` —
*"keeps the server order on screen and offers a deliberate Reload and Retry"*;
`src/ui/app/src/lib/api-queue.test.ts` — *"is followed by a retry at the
revision the server named, keeping the other writer's row"*;
`queue-surfaces.test.ts` — *"a stale base is the same revision_conflict triple
on every surface"*.) Checkout does not
bump the revision — it changes eligibility, not the plan — so two reads of one
revision may still differ in eligibility if a claim landed between them.

**A membership reorder does not bump it either.** Effective order is DERIVED
from the plan and the tree on every call, and reordering a milestone's members
writes `milestone_members`, not `queue_entries`: the plan still says exactly
what it said (this milestone, at this position). The revision that moves is
the milestone's own `members_revision`, which is the CAS base a member reorder
is checked against ([milestones.md](milestones.md)). So a queue revision is a
promise about the PLAN, not about the effective order, and any caller that
diffs effective order must compare the order itself. (Pinned by
`store-queue-resolver.test.ts` — *"reordering membership updates effective
order on the next read"*.)

## Storage

One table, added by workspace migration **008** (`008-queue-entries.ts`):

```sql
CREATE TABLE queue_entries (
  issue_id TEXT    PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
  rank     INTEGER NOT NULL UNIQUE,
  added_by TEXT    NOT NULL,
  added_at TEXT    NOT NULL,
  note     TEXT
);
```

The migration creates the table and seeds nothing: every existing issue is
preserved untouched and the initial queue is empty. Milestone membership
gets its own table ([milestones.md](milestones.md#membership-a-relation-not-a-hierarchy)); the queue references the milestone issue only. (Pinned by
`migrations-fixtures.test.ts` — *"the queue migration preserves every issue and
leaves the queue empty"*.)

**Rank encoding: sparse integers.** The first entry takes `1024`; an append
takes `max + 1024`; an insert between neighbours `a` and `b` takes
`(a + b) / 2` rounded down. When the gap is exhausted (`b - a < 2`) the write
renumbers the whole table to multiples of `1024` **in the same transaction** and
then inserts — a plan is tens of rows, so the O(n) rewrite is cheap and rare.
This is the `sort_order` / `SORT_ORDER_STEP` approach migration 004 already uses
for statuses and kinds, with a wider step; fractional-index strings were
rejected because integers compare natively and the renumber keeps every rank
small and readable. `UNIQUE (rank)` plus a midpoint computed inside an immediate
transaction is what makes concurrent inserts unable to collide. (Pinned by `store-queue.test.ts` — *"insert
between neighbours takes the midpoint"*, *"renumbers when the gap is exhausted,
in one transaction"*, and *"concurrent inserts never produce duplicate ranks"* —
which lives with the encoding it is about: two real processes racing one file.)

**Events**, all carrying `actor`; the four plan mutations also carry the
resulting `revision`:

- `queue_enqueued` — `{identifier, rank, position}`
- `queue_dequeued` — `{identifier, position, reason: "removed" | "pruned"}`
- `queue_moved` — `{identifier, fromPosition, toPosition, rank}`
- `queue_reordered` — `{order: [identifiers]}` (bulk reorder, one event)
- `queue_overridden` — on the issue, as above; it changes no plan, so it
  carries no revision

None moves an issue's status, so none joins `STATUS_MOVING_EVENT_KINDS`.
`queue_reordered` is the one with no `issue_id`: it is a fact about the plan
rather than about any one row. (Pinned by `store-queue.test.ts` — *"every
mutation carries the actor and the resulting revision"*.)

## Operations, by surface

| CLI | MCP | HTTP |
|---|---|---|
| `staple queue [ls] [--all] [--effective] [--actor A]` | `list_queue` | `GET /api/queue` |
| `staple queue next [--actor A] [--scope <ref or follow-ups>]` | `next_task {scope}` | `GET /api/queue/next?scope=` |
| `staple queue add <ref> [--before R \| --after R \| --at N] [--base N] [-m note] [--override -m why]` | `enqueue_task {override_reason}` | `POST /api/queue/enqueue` (`overrideReason`) |
| `staple queue rm <ref> [--base N]` | `dequeue_task` | `POST /api/queue/remove` |
| `staple queue mv <ref> (--before R \| --after R \| --at N) [--base N]` | `move_queue_entry` | `POST /api/queue/move` |
| `staple queue reorder <r1,r2,…> [--base N]` | `reorder_queue` | `POST /api/queue/reorder` |
| `staple queue prune [--base N]` | `prune_queue` | `POST /api/queue/prune` |
| `staple checkout <ref> --override -m …` | `checkout_task {override_reason}` | `POST /api/action` (`overrideReason`) |

`queue` prints plan order with the expansion indented under each container and
a `→ n` effective cue per leaf; `--effective` prints effective order with its
eligibility column and a `path` column (the milestone the row is planned
under, then its ancestor epics). Every listing returns `{revision, entries,
effective}` under `--json`, identically on MCP and HTTP; `--at N` is a 1-based
plan position and `rm` of an absent issue is `not_found`. Every mutation on
every surface goes through ONE method, `QueueStore.mutate(verb, input,
actor)`, so the verb set and the refusals cannot drift between them. The two
reads are GET-only: they share a prefix with five POST routes and are still
not writable. (Pinned by `queue-surfaces.test.ts` — *"enqueue, move, reorder,
dequeue and prune agree on all three"*, *"next is one shape on CLI, MCP and
HTTP"*, *"the reads are not writable and the verbs are not readable"*.)

The web page reads a little more than the CLI prints, and only adds to it.
Every HTTP queue answer, read or write, carries the workspace's `policy`.
`GET /api/queue?pickup=1` applies the member rung `queue next` applies, so a
shared workspace's listing marks another member's ticket
`assigned_to_other_member` with the store's reason instead of `eligible`, and
its first eligible row is the next pick. A write body with `all: true` and
`pickup: true` answers with the same reading, which is what the page sends,
because it draws the write's answer until its next read. `GET /api/queues` is
every workspace's plan in hub mode (one workspace when `ws` is named), one
section each as `{workspaces: [{slug, prefix, ...the /api/queue answer}],
failed: [{workspace, message}]}`. Nothing is merged: a plan stays per
workspace and every write names its workspace and base. (Pinned by
`ui-queue-reads.test.ts`.)

`GET /api/queues?summary=1` (also with `ws` and `pickup=1`) answers each plan in
numbers instead, for the page's navigation: `{slug, prefix, planned, ready,
active, waiting, next}`, with `next` `{ref, title, fromPlan, position, ahead}` or null.
The counts are the Queue page's: both call `queueSummary` in
`src/core/queue-summary.ts`, so the rail's "8 ready" and the page's cannot
disagree. `next` is what `/api/queue/next` hands an actor with no scope;
`fromPlan` is false, and `position` null, for a pick from the open work after
the plan. `ahead` counts the plan's unfinished rows before the pick
(`unfinishedAhead`, which the page's own "First in the order" asks too): 0 is
first, whatever finished rows stand above it. The resolver runs once per workspace, and other workspaces' members of
a milestone, which the listing shows and nothing counts, are not read.

## Worked example: STA-31 → STA-66 → STA-146

VP queues three things, in this order: **STA-31** (A1, a task, `done`),
**STA-66** (S, an epic with twelve open children S1–S12), **STA-146** (a leaf,
`backlog`). Policy is `strict`. Among STA-66's children only **STA-67** (S1)
has no blocker; STA-68 (S2) waits on STA-35 and STA-67, and everything else
waits on one of those two.

```
$ staple queue
 1  STA-31   done      A1: characterize current product contracts     → 1  resolved
 2  STA-66   backlog   S: opt-in cloud continuity …                   container
      STA-67   S1: specify the local-first sync …                     → 2  eligible
      STA-68   S2: add clone-safe repository identity …               → 3  blocked STA-35, STA-67
      STA-70   S4: build the repository-scoped Worker …               → 4  blocked STA-67
      …
 3  STA-146  backlog   Flaky under full-suite load …                  → 14 eligible
```

- **Resolved.** STA-31 is a plan row and an effective row, `resolved`, skipped.
  It stays until `queue prune`.
- **Container.** STA-66 is never a checkout target. Its children expand in
  place in presentation sort (all `backlog`, so priority then `created_at`:
  S1, S2, S4, …). `staple checkout STA-66` is refused — an epic with open
  children is not claimable work. Under `strict` the ORDER guard is what speaks
  first, since a container is not an effective row at all and is therefore
  "later" than its own children; an advisory workspace hears the container
  refusal instead. Either way nobody ever holds STA-66.
- **Blocked.** STA-68 sits at effective position 3 and is `blocked` by two
  identifiers, one of them outside the epic. The queue reports it; the queue
  does not move it.
- **Next.** `staple queue next` is STA-67, with `skipped: [STA-31 resolved]`.
- **Strict refusal.** Agent `codex-1` runs `staple checkout STA-146`: exit 10,
  `out_of_order`, `expected: ["STA-67"]`. It takes STA-67 instead. Agent
  `claude-2` then runs `queue next`: STA-67 is now `claimed` (held by codex-1),
  STA-68 and STA-70 are still `blocked`, so next is **STA-146**, and its
  checkout passes the strict check.
- **Override.** Before that, VP had wanted the flake fixed first:
  `staple checkout STA-146 --override -m "CI is red for everyone"` succeeds
  under any policy and writes `queue_overridden {expected: ["STA-67"],
  position: 14, expectedPosition: 2, reason: "CI is red for everyone"}`. The
  plan is unchanged; STA-67 is still the head row for the next agent.
- **Gated.** VP runs `staple gate STA-66 --owner VP`. Every S row becomes
  `gated` (`queuedBy: STA-66`), the parked parent is still a container, and
  next becomes STA-146 (or, if it is claimed, the first unqueued row). Approval
  re-derives the whole thing on the next read; request-changes keeps it.
- **Resolved by derivation.** When S12 lands, STA-66 derives `done`; its entry
  is `resolved` like STA-31's. `queue prune` removes both.
- **Reopened.** A regression reopens STA-31 (`staple status STA-31 todo`)
  before the prune: it is plan row 1 and `eligible`, so it is the next item
  again. After a prune it is unqueued and sits in the unqueued band behind
  every plan row.
- **Cross-workspace.** A second workspace's `WOR-12` is cross-linked as a
  blocker of STA-146 (`staple link WOR-12 STA-146`). STA-146 becomes
  `blocked WOR-12` in this workspace's effective order; if `WOR-12`'s file is
  not on this machine it is `unresolvable` and STA-146 is still blocked.
  `staple queue add WOR-12` here is refused with `validation` — it belongs to
  the WOR queue.

Those transitions are what `queue-lifecycle.test.ts` replays end to end,
against a scratch workspace whose prefix really is `STA` — the transitions are
written about these identifiers, and a replay that renamed them would not be
one. (Pinned by `queue-lifecycle.test.ts`, describe *"replays the STA-31 →
STA-66 → STA-146 sequence"*: *"resolves the plan to the doc's listing: resolved
head, expanded container, blocked children"*, *"hands out STA-67, refuses
STA-146 out_of_order, then hands the second agent STA-146"*, *"takes STA-146 out
of turn under an override, on the record, without touching the plan"*, *"gates
the epic, then approves it, and the whole order re-derives on the next read"*,
*"treats a cross-workspace blocker as blocked, resolvable or not, and refuses to
queue it"*, *"derives the epic done when its last child lands, and prune forgets
both entries"*.)

## Diagnostics

`staple doctor` carries a read-only **`queue`** check over the current
workspace, reporting the plan's `revision` and entry count and warning about the
two states nothing else can show: an **orphaned** entry, whose issue no longer
exists — every ordinary listing JOINs `queue_entries` to `issues`, so such a row
is in no list, is never picked up, and still holds a rank — and an **exhausted
rank gap**, two neighbours less than 2 apart, where the next insert renumbers
the whole plan inside its own transaction. Neither is repairable by `--fix`: a
rank is renumbered by the next ordinary `queue mv`, and an orphan is only
reachable by deleting rows with foreign keys off, which is not something doctor
should silently undo. A workspace older than migration 008 skips the check.
(Pinned by `doctor.test.ts` — *"reports the revision, the entry count and an
open plan"*, *"warns about an orphaned entry and an exhausted rank gap, and
repairs neither"*.)

## What agents are told

The protocol the generated `AGENTS.md` teaches ([working-a-ticket.md](../docs/working-a-ticket.md)) is this
page reduced to what an agent must not get wrong: READY is the effective queue
rather than a suggestion, a queued container stands for its leaf work and is
never a checkout target, `staple queue next` answers before you claim, and
a refusal ends that pickup attempt. On `out_of_order` (exit 10), take the
expected ticket. On `overlap_hold` (also exit 10), ask the queue for another
ticket. Never retry a refused claim or escalate to `--steal-if-stale`.
It also tells an agent not to reorder the plan or send
`--override`: both work for it, both record it as the actor, and both are a
human's decision. `staple queue --help` and the MCP `inbox`, `list_queue`,
`next_task` and `checkout_task` descriptions carry the same distinction between
raw plan order and effective pickup order. (Pinned by `agents-guide.test.ts` —
*"teaches that READY is the effective queue, and how the plan expands"*,
*"teaches that conflict, gated and out_of_order all mean stop, never retry"*.)
