# Milestones

The contract behind milestones and their goal, for people working on staple. The user guide is [docs/milestones.md](../docs/milestones.md).

A milestone is a dated, human-ordered plan that may contain epics and tasks
from anywhere in the tree **without moving them**. This page covers the store
and its migration, the CLI, MCP and HTTP surfaces, the web UI's Milestones
view, the goal and its criteria, and how milestones sit in the pickup queue.
The pure types and helpers it names live in `src/core/milestones.ts` and are
pinned by `test/milestones.test.ts`; what needs a database is pinned by
`test/store-milestones.test.ts` and `test/contract-milestones.test.ts`,
what needs the queue by `test/store-queue-resolver.test.ts`, and what
needs the whole system at once by `test/milestones-e2e.test.ts` and
`src/ui/app/src/views/milestones/milestones-e2e.test.tsx` — see
[What the tests prove](#what-the-tests-prove) at the end.
The queue it plugs into is [queue.md](queue.md); goal runs, which work a
milestone until its goal is met, are in [runs.md](runs.md).

## Identity: an issue of the `milestone` kind

A milestone **is an issue** — it has an identifier, a title, a description, a
status, comments, documents, events, a place in the tree if somebody gives it
one, and every guard an issue has. What makes it a milestone is its `kind`:
the reserved id **`milestone`** (`MILESTONE_KIND` in `src/core/milestones.ts`).
Nothing else marks it; there is no flag column and no second table of
milestones. `staple milestone show STA-159` and `staple show STA-159` describe
the same row. (Pinned by `store-milestones.test.ts` — *"a milestone is
an ordinary issue with an ordinary history"*.)

**Why a reserved id and not a kind flag.** Kinds are a vocabulary without
categories, and that is deliberate ([semantics.md](semantics.md#kinds--declared-never-derived)):
a status gets its behaviour from a category column, a kind gets none. Giving
kinds a flag column would be inventing categories for kinds so that exactly one
of them could carry a rule — a second vocabulary mechanism for one value. The
gate commands already follow the cheaper pattern: `staple gate` writes "the
first status of the `gated` category", and a workspace that removed that
status has no gate command and is told which `statuses add` brings it back.
Milestones do the same with an id, because an id is all a kind has.

This is the **one documented exception** to "a kind carries no behaviour". An
issue whose kind is `milestone` may own metadata and members; no other kind
may. Everything else about it — checkout, derivation, ordering, gates — is
exactly what any issue gets. The exception is confined to the milestone tables
and the operations on this page, so that adding a seventh kind still adds no
rule.

**Workspace setup.** Initializing a workspace supplies the `milestone` kind.
If the vocabulary lacks it, milestone operations refuse with `validation`
and name `staple kinds add milestone --label Milestone`. The workspace setup
and the store guard are covered separately in `contract-milestones.test.ts`
and `store-milestones.test.ts`.

**Kind changes are guarded in both directions.** Re-declaring a milestone as a
`task` while it has members, references, streams, checkpoint links or dates is refused with `validation` naming the
member count — remove the members first, because an issue that is not a
milestone cannot own them. Re-declaring any issue *as* a milestone is allowed;
its metadata row appears on first write. `staple kinds rm milestone` is refused
outright while any milestone has any of these, exactly as removing the last
status of a required category is: the refusal names the milestones. `--migrate-to`
does not buy a way past it — it re-kinds every milestone at once, which is the
same move the guard above already refuses one at a time.
(Pinned by `store-milestones.test.ts` — *"refuses to re-kind a milestone that
still has members"* and *"refuses to remove the milestone kind while milestones
exist"*.)

## Metadata: two dates in a table, everything else reused

A milestone's metadata is **target date, start date, state, owner, details,
notes**. Only the dates need new storage; the rest already exists on every
issue and is reused rather than duplicated:

| field | lives in | why |
|---|---|---|
| target date | `milestone_meta.target_date` | new; nullable |
| start date | `milestone_meta.start_date` | new; nullable |
| state | **derived**, never stored | see below |
| owner | `issues.assignee` | the person who owns the plan is its assignee; a second owner column would be two fields that disagree |
| details | `issues.description` | what the milestone is for; `milestone new`/`set -d`, or wherever a description is edited |
| goal | `issues.acceptance_criteria` | the milestone's definition of done, see [Goal](#goal); `milestone new`/`set --criteria` |
| notes | the `notes` document | revisioned, restorable, already keyed per issue ([semantics.md](semantics.md#revisioned-documents)) |

```sql
CREATE TABLE milestone_meta (
  issue_id         TEXT    PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
  target_date      TEXT,             -- YYYY-MM-DD or NULL
  start_date       TEXT,             -- YYYY-MM-DD or NULL
  members_revision INTEGER NOT NULL DEFAULT 0,
  updated_at       TEXT    NOT NULL
);
```

**Why a table and not columns on `issues`.** The dates are meaningful on one
kind and null on every other row; columns on `issues` would put milestone-only
fields into `Issue`, into every `show` payload the contract tests characterise,
and into every surface that serialises an issue. A table keyed by `issue_id`
keeps the exception where the exception is, and `ON DELETE CASCADE` gives
deletion its semantics for free. The row is created lazily — on the first
`milestone set`, `milestone add`, or `create-from-epic` — so a milestone with
no dates and no members is just an issue of the `milestone` kind, and
`milestone ls` still lists it. Workspace migration **007**
(`007-milestones.ts`) creates the two tables and seeds nothing. (Pinned by
`migrations-fixtures.test.ts` — *"the milestone migration preserves every issue
and every configured kind and creates no rows"*.)

**State is derived, never stored.** A stored state would drift from the issue's
status the way a stored parent status drifts from its children. `milestoneState`
reads the milestone's own status category, its dates and its progress, first
match wins:

| state | when |
|---|---|
| `done` | category `done` |
| `cancelled` | category `cancelled` |
| `overdue` | a target date is set and UTC today is past it |
| `active` | the start date has arrived, or any counted leaf has left the pre-work band (`active`, `review` or `done`) |
| `planned` | otherwise |

A milestone whose last member lands closes itself, as a parent does (below),
unless a gate is open on it. Blocked and gated are not
milestone states — they are facts about members, which the view shows per row
from the queue's eligibility. (Pinned by `milestones.test.ts` — *"milestoneState:
resolved first, then overdue, then active, then planned"*; by
`views/milestones/milestones-model.test.ts` — *"reads overdue from the state and
blocked/gated from the queue's eligibility"*; and end to end by
`views/milestones/milestones-e2e.test.tsx` — *"counts blocked and gated members
from the queue's eligibility, not from status categories"*.)

**Milestone status is derived from its members, like any parent's.** The
derived ladder in
[semantics.md](semantics.md#a-parents-status-is-derived-from-its-children)
reads a milestone's members as well as its children: a member's status reports
upward exactly as a child's does, with the same reversibility law and the same
gate immunity. So a milestone goes `in_progress` when work starts anywhere
under a member, `in_review` or `blocked` when that is where its open members
stand, and back to `backlog` when nothing is in flight. The walk reaches a
milestone through `milestone_members`, after the whole parent chain of the
issue that moved, so a milestone that holds an epic and a task under it reads
the epic's fresh status. Joining, leaving and moving a member re-derive the
milestones involved in the same transaction. (Pinned by `store-milestones.test.ts`
— *"status derived from members"*.)

That includes the closing rungs: when the last member lands the milestone
closes itself, and a member reopening reopens it — unless a person moved it by
hand, or a gate is open on it, exactly as for an epic. Its owner gets the same
`children_complete` wake first. A membership EDIT never closes it, though:
adding a member that already landed, or removing the last open one, moves it
between the open rungs only, so a milestone being built out does not close
between two adds, and descoping is not finishing. Because a milestone can be a
child of the epic that holds its members, the walk re-derives its whole upward
closure until nothing changes, so the order it reaches holders in never leaves
one reading another's old status. A milestone filed under an issue it also
holds does not read that issue back: the ancestor already reads the milestone
as a child, and reading both ways would let the two hold each other `active`
after the work beneath them landed. (Pinned by *"never closes on a membership
edit, only when a member lands"*, *"wakes the milestone's owner before it
closes"* and *"closes a parent whose milestone child is reached at the same
depth"*.) (Pinned by
`store-milestones.test.ts` — *"the last member landing closes the milestone,
and a member reopening reopens it"* and *"lands where its members say when a
gate on it is approved"*.)

A workspace upgraded from a build that did not derive milestones gets them
re-derived once. On a workspace that has never synchronized and is not
connected, the first mutating command the new build runs does it; a read never
does. On any other workspace — connected, or one that has synchronized before,
whose queued writes will go out on a later sync — the first sync whose pull
reaches the head of the log does it, in that sync and after any reconcile a
restore left owed, so it derives from the members every other device already
holds and not from whatever this device last pulled. The rule is the journal's
own test for a queue that will be sent: a write-time repair there would go out
too, derived from members that may be stale by then.

A known limitation follows: a workspace that synchronized and was then
disconnected for good (or a copy of one) never runs the repair. Its milestones
keep the status the older build left until a member moves, which re-derives
them as usual; reconnecting and syncing runs the repair. A device that pulls another's repair
first finds nothing left to move. The `meta` key `milestone_status_rederived`
records that the repair has run. A repair that fails is logged and skipped for
the rest of the process, and the command that ran it goes ahead.

Every move is an ordinary derived `status_changed`, with the actor and the
member of the input that moved last, and a journaled operation, so it syncs
like any other derived move. The parent rules decide what it may write:

- the pre-work band (`backlog`, `todo`) belongs to derivation, as on any
  parent, so a milestone set there by hand is re-derived;
- a status set by hand outside that band stays, and so does a gate, pending or
  sent back;
- a milestone whose members have all landed closes as `done`;
- the repair never writes `cancelled`: a milestone whose members were all
  cancelled keeps its status until a member moves.

(Pinned by `store-milestones.test.ts` — *"an upgraded workspace re-derives
every milestone once, at its first mutation"*, *"an upgrade's repair leaves a
gate on the milestone as it stands, pending or sent back"*, *"an upgrade's
repair never cancels a milestone whose members were all cancelled"* and *"an
upgrade's repair that throws is logged and skipped, and the write that ran it
lands"*; and by `cloud-milestone-rederive.test.ts`.)

## Dates: calendar days, UTC, inclusive

A milestone date is a **calendar day**, written and stored as `YYYY-MM-DD`,
with no time and no zone. It is interpreted in **UTC**, and a day is
**inclusive of its whole extent**:

- target date `D` means the milestone is due by the end of `D`: the interval
  `[D 00:00:00.000Z, D 23:59:59.999Z]`, which `milestoneDateBounds(D)` returns
  as `{startsAt, endsAt}`.
- It is **overdue** from `D+1 00:00:00.000Z` — that is, when the UTC calendar
  date of *now* is greater than `D` (`isOverdue`). On `D` itself, at any hour,
  it is not overdue.
- `daysUntil(D, now)` is the whole-day difference between UTC today and `D`:
  `0` on the day, positive before, negative after — a whole number, never a
  fraction of a day.
- start date `S` means work is planned to begin on `S`; `S` must be on or
  before the target when both are set (`assertMilestoneDates`), and a start
  with no target is allowed.
- an invalid string — wrong shape, or a day that does not exist such as
  `2026-02-30` — is refused with `validation`; `none` on the CLI clears a date.

**Why UTC.** Every timestamp the store writes is already UTC (`nowIso()`), and
a workspace is opened by whoever's machine has the file: two agents in two
zones asking "is STA-159 overdue?" must get the same answer, and a hub
aggregating workspaces must not have one milestone overdue in one pane and not
in the next. The web UI may *display* a date however it likes; it computes with
the same helpers (the browser keeps a hand mirror of `milestoneDateBounds` and
`isOverdue`, as it does for `KIND_RANK`). Lexicographic comparison of two
`YYYY-MM-DD` strings is chronological, which is why the column is TEXT and the
listing can `ORDER BY target_date`. (Pinned by `milestones.test.ts` —
*"parseMilestoneDate accepts a real calendar day and nothing else"*,
*"milestoneDateBounds is the inclusive UTC day"*, *"isOverdue turns over at
the UTC midnight after the target"*, *"daysUntil is 0 on the day, negative
after"*, *"assertMilestoneDates refuses a start after the target"*.)

On the queue, a target date surfaces as `dueAt` — the `endsAt` bound
(`2026-10-31T23:59:59.999Z`, not the bare day), so that sorting by `dueAt` and
comparing to `now` both honour the inclusive day — and is not an input to order
or eligibility ([queue.md](queue.md#the-resolver--one-deterministic-next-item-algorithm)).
(Pinned by `milestones-e2e.test.ts` — *"emits dueAt as the inclusive endsAt
bound, not the bare calendar day"*.)

## Membership: a relation, not a hierarchy

Membership is a **separate table**. Joining a milestone changes nothing about
the member: `parent_id`, `depth`, its `blocks` edges, its status, its claim and
its gate all stay exactly as they were. That is the whole reason membership is
not re-parenting — an epic can belong to the Q4 milestone *and* remain the
child of the programme that owns it, and a task can be pulled into a milestone
without leaving its epic.

```sql
CREATE TABLE milestone_members (
  issue_id     TEXT    PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
  milestone_id TEXT    NOT NULL    REFERENCES issues(id) ON DELETE CASCADE,
  rank         INTEGER NOT NULL,
  added_by     TEXT    NOT NULL,
  added_at     TEXT    NOT NULL,
  note         TEXT,
  UNIQUE (milestone_id, rank)
);
CREATE INDEX milestone_members_milestone_idx ON milestone_members(milestone_id, rank);
```

(Pinned by `store-milestones.test.ts` — *"adding a member leaves its
parent, depth, blockers and status untouched"*.)

**One direct milestone per issue.** `PRIMARY KEY (issue_id)` says an issue is a
*direct* member of at most one milestone. Adding it to a second is refused with
`validation` naming the milestone it is already in; `milestone mv <ref> --to
<milestone>` is the move. The alternative — an issue in several milestones —
was rejected because every consumer wants *the* milestone of an issue: the
ungrouped list's milestone cue is one cue, the resolver reports one milestone
path per row, and a progress percentage that the same task can move in two
places is a percentage nobody trusts. An issue still *reaches* a second
milestone indirectly when its ancestor is a member there; see nesting.
(Pinned by `milestones.test.ts` — *"assertMembershipAllowed refuses a second
direct milestone and names the first"*.)

**Duplicate membership.** Adding a present member with no position is an
idempotent replay — the existing row, `replayed: true`, no event. With a
position it is a move. This is the queue's rule, verbatim. (Pinned by
`store-milestones.test.ts` — *"add of a present member is a no-op replay"*,
*"add with a position of a present member is a move"*.)

**Nested membership.** An epic and its own descendant may both be direct
members of the same milestone. This is allowed, not refused, because it is how
a human pulls one child forward in the plan without queueing the whole epic
first. Progress counts the descendant once (below); the queue emits it once, at
whichever occurrence comes first ([queue.md](queue.md#the-resolver--one-deterministic-next-item-algorithm)).
`milestone show` lists both rows and marks the descendant `nestedUnder:
<epic>` so the view can indent it. (Pinned by `store-milestones.test.ts`
— *"an epic and its child may both be members, and the child is marked
nestedUnder"*.)

**The effective milestone of an issue** is its nearest direct membership,
looking at the issue itself first and then up its ancestors: an issue that is a
direct member of M2 while its epic is a member of M1 belongs to M2. This is
the `milestone` cue on the ungrouped list and the milestone half of the path
the resolver reports. (Pinned by `milestones.test.ts` — *"nearestMilestone:
self before ancestor, nearest ancestor first"*.)

**Eligible members.** Membership stays local. A milestone cannot contain itself,
another milestone or an idea. Adding a foreign ticket takes the reference path
below. The milestone itself must resolve in the selected workspace.

**Create from an epic.** `staple milestone new --from-epic <epic>` creates a
milestone titled after the epic and adds **the epic** as its one member. The
epic's children come along by descent — through progress and through
expansion — and are not copied into the table, so the epic's hierarchy is the
milestone's structure and re-parenting is impossible by construction.
`--preview` returns the exact plan and writes nothing:

```json
{"preview": true,
 "milestone": {"title": "S: opt-in cloud continuity", "targetDate": null, "startDate": null},
 "members": [{"identifier": "STA-66", "position": 1}],
 "hierarchyChanges": []}
```

`hierarchyChanges` is always empty and is returned anyway, so that the test —
and the human reading the preview — can see the promise rather than infer it.
(Pinned by `store-milestones.test.ts` — *"create-from-epic previews one
membership and no hierarchy change, and writes nothing"*;
`contract-milestones.test.ts` — *"the preview and the commit name the same
changes on every surface"*.)

### Coordination across workspaces

The workspace flag `labs.coordination` defaults to off. It guards edits in the
workspace that owns each record. The store checks the flag even for a request
from an already open editor. A refusal is `feature_off` with the owner in
`detail.ws`. Web editing also requires this computer's `unifiedWorkflow`.
Turning either experiment off preserves stored data and sync.

* A milestone owns its `milestone_refs`, `milestone_streams` and
  `milestone_checkpoint_links`. A foreign ticket number, including a provisional
  number like `SDK-3+1`, selects a reference. For a local ticket, pass
  `--reference` explicitly. References follow repository and issue IDs through
  renumbering. Missing work stays visible with its last known number.
* Streams group members and references by workspace or epic. Their display
  order leaves member order intact. Only home membership determines progress,
  queue expansion and inherited milestone instructions. A reference grants no
  authority over a ticket or its descendants.
* Checkpoint links connect tickets to criteria without marking them. New
  foreign ticket citations and writes by stable criterion ID require the
  milestone's flag. Ordinary local marks and local membership remain available.
* A consumer owns its typed dependencies. The producer owns its source and
  agreement. The [shared dependency verdicts](mcp-tools.md#coordination) use
  stored blockers and contracts even with editing off. References, streams,
  checkpoint links and advisory relations never hold pickup on their own.

### In the unified workflow

With the `unifiedWorkflow` Labs experiment on, the web UI reads membership on two axes without
changing what is stored: a row's horizon (`PlanStore.horizonsOf(…, { decoupled: true })`) and its
plain milestones (`MilestoneStore.milestonesOf`), so a member put in a plain milestone still shows
the horizon above it. `/api/milestones` uses `list({ horizons: "unified" })`. A plain milestone
has `roadmap: null`. A roadmap milestone carries its rank, archive and reopen state and feature
counts. Open includes dated roadmap milestones and undated ones with a feature, a visible member,
a queue position or goal criteria. Empty undated placeholders stay on Roadmap. Unused archives
stay in History. Shipped includes finished roadmap milestones even after archival, and a reopened
one returns to Open.

The Work list labels derived members **From plan**. Remove and reorder apply only to manual
members, with the same revision check as before. Setting or clearing a roadmap target uses
`horizon-update` in the list, drawer and record page.

Membership itself, progress, the queue's expansion, status derivation and gate holders read
`MILESTONE_MEMBERSHIP` exactly as below. The milestone page and its progressive disclosure
(streams, sources, Readiness) are described in [web-ui.md](web-ui.md#the-unified-workflow).

## Order: sparse ranks and a per-milestone revision

Members are ordered by `rank` within their milestone, and the encoding is the
queue's, verbatim ([queue.md](queue.md#storage)): the first member takes
`1024`, an append takes `max + 1024`, an insert between neighbours takes their
midpoint rounded down, and when the gap is exhausted (`b - a < 2`) the write
renumbers that milestone's members to multiples of `1024` in the same
transaction and then inserts (`MEMBER_RANK_STEP`, `rankBetween`,
`renumberedRanks`). `UNIQUE (milestone_id, rank)` plus a midpoint computed inside
an immediate transaction is what makes concurrent inserts unable to collide.
Order is **durable** — it is a column, not a sort — and **independent**: it is
not derived from priority, `created_at`, status order, or the members' tree
positions, and none of those reorder it. (Pinned by `milestones.test.ts` —
*"rankBetween: first, append, midpoint, exhausted"*; pinned by
`store-milestones.test.ts` — *"member order ignores priority, created_at and
tree order"*, *"renumbers when the gap is exhausted, in one transaction"*.)

**Reorder is CAS.** Each milestone carries its own `members_revision`, bumped by
every membership mutation on it (add, remove, move, bulk reorder, renumber).
Every read of the members returns it; every mutation accepts an optional
`baseRevision` and is refused with `revision_conflict` (exit 7, retryable)
when it does not match, leaving the order untouched. Per-milestone rather than
the queue's single global counter because two humans reordering two milestones
are not in conflict. The web editor always sends the base; the CLI sends it
with `--base N` and otherwise writes blind. (Pinned by
`store-milestones.test.ts` — *"a stale baseRevision is refused and the order
stands"*, *"bulk reorder is atomic and bumps the revision once"*;
`views/milestones/milestones-e2e.test.tsx` — *"shows a genuinely stale reorder as
a conflict, in the store's own words, with the order untouched"*.)

## Progress: count each leaf once

Progress is a rollup over **leaves** — issues with no children — reachable from
the milestone's members, each leaf counted **once** no matter how many ways it
is reached. A parent is never counted: its status is derived from its children,
so counting the epic *and* its tasks would count the same work twice, once as
itself and once as the report of itself. This is the whole rule; the rest is
consequences.

`milestoneProgress(members, descendantsByMember)` takes the direct members
(each with its `id`, `parentId` and status `category`) and, per member, every
descendant of it at any depth, and returns:

```ts
interface MilestoneProgress {
  total: number;                          // leaves counted, cancelled included
  countable: number;                      // total minus cancelled
  counts: Record<StatusCategory, number>; // leaves per category
  percent: number | null;                 // floor(done * 100 / countable); null when countable is 0
  complete: boolean;                      // countable > 0 and every countable leaf is done
}
```

- **Nested membership counts once.** Milestone M has members E (an epic with
  tasks T1 `done`, T2 `todo`), T2 again as a direct member, and a standalone
  task S (`done`). The reachable set is {E, T1, T2, T2, S}; E is a parent and
  is dropped, T2 is deduplicated by id, so the leaves are {T1, T2, S}:
  `total 3, countable 3, done 2, percent 66, complete false`. Not 4 of 5, not
  3 of 4. (Pinned by `milestones.test.ts` — *"counts a task reached through
  its epic and as a direct member once"*, *"never counts a parent"*.)
- **A member with no children is its own leaf.** An epic with nothing under it
  counts as one unit — there is no other work to stand for it. A member with
  children counts for nothing on its own. (*"a childless member is one leaf"*.)
- **Cancelled leaves leave the denominator.** Cancelled work is neither
  delivered nor pending: counted as done it would inflate the number, counted
  as pending the milestone could never reach 100. So `countable = total −
  cancelled`, and `percent` is `null` — not 0, not 100 — when nothing is
  countable, because a plan of cancelled work has no completion to report.
  `counts.cancelled` still says how much was abandoned. (*"excludes cancelled
  leaves from the denominator"*, *"percent is null when nothing is countable"*.)
- **A resolved ancestor does not hide its descendants.** A cancelled or done
  epic whose child is still `todo` still has an open leaf, and it counts: the
  child's status is the child's own, exactly as the inbox still lists it. A
  human who means the whole subtree cancelled cancels the children. (*"a
  cancelled parent does not hide an open leaf"*.)
- **Reopening a member is just a category change.** Membership rows are never
  removed by status, so a leaf that leaves `done` moves from `counts.done` back
  to whatever it now is and `complete` turns false again on the next read.
  Nothing is re-added. (*"a reopened leaf lowers the count on the next read"*.)
- **`percent` rounds down**, so 199 of 200 reads `99`, not `100`: a hundred is
  reserved for `complete`. (*"percent rounds down"*.)

The categories are read from the workspace's configured statuses at read time,
never from the status ids, so a renamed `done` still counts. (Pinned by
`store-milestones.test.ts` — *"progress reads categories, not status ids"*;
the fixture case in `milestones-e2e.test.ts` — *"counts a member epic's
child that is also a direct member once, and drops the cancelled leaf from the
denominator"*.)

## Goal

A milestone's **goal** is its own description and acceptance criteria: the
issue fields every issue has, so they replicate, show on every issue surface,
and need no new storage. `staple milestone new` and `set` take them
(`-d`, `--criteria "a;b"`, split and trimmed as `staple new` splits them;
`-d ""` and `--criteria ""` clear), and so do `create_milestone` /
`update_milestone` (`description`, `acceptance_criteria`) and
`POST /api/milestone/create|update`.

**The goal check** is every view's `goal` (`show`, `get_milestone`, every
mutation's answer; not `ls`, which stays cheap): each criterion with a verdict,
`met`, `unmet` or `unknown`, and the evidence it rests on. The tracker never
judges a criterion; an agent marks it and the tracker weighs the mark at every
read (`src/core/milestone-goal.ts`):

```
staple milestone criterion <ref> <n> (--met | --unmet | --unknown) [--evidence E]... [-m note]
                          [--follow-up "<title>" [--follow-up-description D]] [--run <run-id>]
```

MCP `mark_milestone_criterion`, HTTP `POST /api/milestone/criterion`. An
unmarked criterion is `unknown`; a criterion reworded after it was marked is
`unknown` (the mark keeps the text it judged); a `met` mark whose cited ticket is
not done, or whose cited document is gone, is `unknown` until it holds again. Its `why`
says which: "does not hold yet" when no piece has held since the mark (a ticket cited
while still in review), "no longer holds" when one did and lapsed (a ticket done since the
mark and reopened, a cited ticket or document deleted); each piece says so as `lapsed`.
A ticket's lapse is read from its `status_changed` events after the mark.
Evidence is a ticket (`ABC-12`), a document on one (`ABC-12:plan`) or text; `met`
needs some. Documents must exist in this workspace. With coordination on in Labs,
a ticket can be in any registered workspace. New citations then record repository
and issue IDs so a ticket keeps its identity across renumbering. An unavailable
workspace shows “Not on this computer” until the ticket can be checked.
Cite the current ticket number. With coordination on, provisional numbers
such as `ABC-12+1` also identify tickets. With coordination off, a new
foreign number still requires coordination, even with a provisional suffix.
Existing text notes keep their original interpretation. Upgrade all devices before editing coordinated marks, since
older clients can discard saved identities when they move a mark.
The position is 1-based, in the criteria's order. `--follow-up` files the work an
unmet criterion needs through the marker's live goal run
([runs.md](runs.md#goal-mode)), attributed to it and counted against its cap; without a goal run
it is refused. Marks replicate (workspace migration 016 stores them in
`milestone_criterion_marks`): each is the milestone's field `criterion<n>` on the
wire, so concurrent marks of one criterion are a field conflict, preserved until
someone decides, and marks of two criteria never collide ([sync.md](sync.md)). The runs
that usually make them stay machine-local; a mark's `runId` is a label.

With coordination enabled, a **Verified with** link names a ticket to check at
a checkpoint. Adding one leaves the judgment and home membership unchanged.

```
staple milestone checkpoint add APP-3 1 LIB-4
staple milestone checkpoint rm APP-3 1 LIB-4
staple milestone checkpoint relink APP-3 2 LIB-4 --from <previous-criterion-id>
```

The HTTP equivalent is `POST /api/milestone/checkpoint` with `ref`, `action`,
`checkpoint` (number or ID), `ticket` and, for relinking, `from`. The response
and `milestone show --json` include saved links. Use the saved issue ID for
offline removal, plus `--repository-id` if two repositories share that ID.
Checkpoint IDs follow the words and their occurrence among identical criteria.
Earlier links use exact text and then position to break ties. When a match
disappears the old link stays available under “Checkpoint changed, relink”.
The Overview and checkpoint popover show open tickets as “Waits on LIB-4”.
Only citing a ticket as evidence makes its completion part of the judgment.

A mark is stored by position but reads by its words (`placeCriterionMarks`), because a
criteria edit moves only the marks the editing device holds: a mark judged at the same
time on another device arrives by its old position. It reads on its own position while
that still holds its words, else on the first position that holds them and no other
mark. When its words are a criterion that already holds a mark, it is a second judgement
of that criterion made concurrently elsewhere (the two sit in different fields, so the
sync sees no conflict): the later one (`markedAt`) reads, and the earlier one is
`superseded`. It is never read as a reword of another criterion. A mark whose words are
no criterion now reads on its own position as a reword (unknown) while that position is
in the list and holds no other mark; else it is `removed`. A superseded or removed mark
counts for nothing and is reported in `goal.cleared` (criterion, verdict, who, when and
`reason`), present only while one exists. The next criteria edit clears it and names it
in its `marks.cleared`. Which of the last two a mark is can depend on arrival order: one
that arrives after an edit has put a new criterion at its position reads there as a
reword rather than as removed. Every device still reads the same once they hold the
same rows, and the verdict is `unknown` either way. A mark written on a position that
holds a mark reading elsewhere first stores every mark where it reads, journaled with
it, so the write cannot land on a mark that moved. Any other mark write touches its own
field only, so it cannot conflict with a judgement of another criterion. The rule is a
function of the stored rows alone, so every device and a fresh one read the same goal
once they hold the same rows. (Pinned by `milestone-goal.test.ts` — *"where a stored
mark reads"*; `milestone-goal-sync.test.ts` — *"a mark judged while another device
edits the criteria"*.)

### Marks on a ticket's criteria

Any issue's acceptance criteria take the same mark (`src/core/criterion-marks.ts`):
`staple criteria <ref> --mark N met|unmet|unknown [--evidence E]... [-m note]`, MCP
`mark_criterion`. The evidence, what a mark is worth at each read, and where it goes
when the criteria are edited are as above. On a milestone the call is the milestone's
own mark. A ticket has no pace, goal run, follow-up or checkpoint.

`show --json` and `get_task` carry `criteriaMarks` (`criteria`, `counts`, `met`, and
`cleared` while a mark counts for nothing) once a criterion was marked. A ticket nobody
marked reads as it always did, without the field. A milestone's `get_task` is unchanged
too: its marks are its `goal`.

Marking is a `criterion_marked` event on the ticket: `{identifier, position, criterion,
verdict, evidence}`. It changes no field of the ticket, needs no claim and moves no
status. `ticketCriteriaMarks(store, issueId)` answers a gate that asks for every
criterion: `{met, total, unmet}`, where `unmet` lists each position that does not read
met, for whatever reason. (Pinned by `ticket-criterion-marks*.test.ts`.)

**Pace** is `goal.pace`: done work, the remaining estimate and the days to the
target date, from the same certified plans `staple compare` reads. One plan per
member that is not nested under another member; `laborSeconds` adds their
`labor`, `remainingSeconds` their `remainingPath` (0 for a landed member): the
members worked one after another, each member's own work as its critical path.
`partial` says an open member is unplanned or partly planned (the figures are
lower bounds; `unplannedRefs` names them). `daysToTarget` is whole UTC days, 0
on the day. The verdict, first match wins: `done` (every countable leaf
landed), `no_target`, `overdue`, `no_estimate`, `behind` (the remaining
estimate exceeds the time to the end of the target day even worked around the
clock: a certain miss, not a forecast) and `on_track` (it fits; that says
nothing about whether anyone will work it). Every field but the verdict is a
function of the UTC day and the plan, and the payload carries no seconds-left
figure, so two reads a moment apart agree on them; the `behind`/`on_track`
verdict alone compares the remaining estimate with the seconds left to the end
of the target day at the moment of the read, so it can flip from `on_track` to
`behind` during that day with nothing else changed. `show` prints it as the
`pace` line. The web UI shows the whole check on the milestone's detail
([runs.md](runs.md#in-the-web-ui)) and under the Goal line of its section on the
Milestones page ([web-ui.md](web-ui.md#milestones)), both with `goal.cleared` as quiet
lines under the criteria, drawn by one component.

### Gating a milestone

`staple gate` accepts a milestone that has members (or children); one with
neither is refused naming `milestone add`. Its gate is a person's sign-off on
the goal and is what keeps the milestone from closing itself when its last
member lands (the gate immunity above). It **queues nothing through
membership**: a gate holds the tree beneath its issue by `parent_id`, as every
gate does, and members are planned, not parented. So a gated milestone's
members stay eligible, and only issues somebody parented under the milestone
itself are held. Approving the gate lands the milestone where its members say
(done when they all landed).

A **goal run's gate** (`gate_requested_by` `goal-run:<actor>`,
[runs.md](runs.md#goal-mode)) differs in exactly two ways: it holds nothing beneath the milestone,
parented children included, so the run can work all of it; and it may stand on a
milestone that holds nothing yet. It still holds the close, which is its whole
purpose.

## Lifecycle

**Deleting a milestone** is deleting an issue: `ON DELETE CASCADE` removes its
metadata row and every membership row; the members themselves are untouched —
parent, blockers, status, claim, queue entry. Its own queue entry cascades out
with it, as any issue's does. (Pinned by `store-milestones.test.ts` —
*"deleting a milestone frees its members and changes nothing about them"*.)

**Deleting a member** cascades its membership row out; the other members keep
their ranks (the encoding is sparse, so no renumber is needed), and the
milestone's progress shrinks on the next read. (*"deleting a member leaves the
other ranks alone"*.)

**A resolved member stays a member.** When a member lands or is cancelled, its
row stays at its rank: it is the numerator of the progress, and the plan is
also the record of what was planned. There is no `milestone prune`, and a
member is only ever removed by a human (`milestone rm`). (*"a done member is
kept and counted"*.)

**Reopening a member** (`done` → anything open) needs no milestone write: the
row never left. Progress and state re-derive on the next read.

**Re-parenting, renaming and status changes** do not touch a membership row:
it references `issues.id`, never the identifier, title or parent. Moving a task
out of a member epic and into an unrelated one does not change *which
milestone it is directly in*, only whether it is also reached by descent.
(*"a membership survives rename, status change and re-parent"*.)

**Cancelling a milestone** (`staple cancel`) is an ordinary status transition:
the members are not cancelled, released or removed — they are other people's
work, and a plan being abandoned says nothing about the tasks it pointed at.
The state reads `cancelled` and `milestone ls` hides it without `--all`.
(*"cancelling a milestone leaves its members open"*.)

## In the pickup queue

A milestone joins the queue as one plan row: `staple queue add STA-159`
reserves one position, and that position is **the milestone's order** — there
is no separate ranking of milestones. Two milestones' relative precedence is
where a human put them in the plan, and `milestone ls` sorts by plan position
first, then by target date, then by identifier. A milestone not in the queue
is still a milestone: its members simply fall wherever the queue's other rules
place them.

In effective order the milestone is a **container** and is never emitted as
itself, even when it has no children of its own ([queue.md](queue.md#the-resolver--one-deterministic-next-item-algorithm)
step 1). It expands **in membership order first, then in hierarchy order**:
each direct member in rank order, each member expanded by the tree rule
(depth-first, siblings in presentation sort), then the milestone's own open
children — if it has any — by the same tree rule. An issue reached twice —
as a direct member and through a member epic, or through two rows — is emitted
once, at its first occurrence. A milestone with no members and no children
expands to nothing and is simply a plan row with no effective rows under it.
Every effective row carries `milestonePath` — the milestone it belongs to, by
its own membership or its nearest ancestor's — beside `epicPath`, the ancestor
epics it came through; both are arrays of identifiers, outermost first, and both
are `[]` rather than null when there is nothing to say
([queue.md](queue.md#the-resolver--one-deterministic-next-item-algorithm)
step 4). (Pinned by `store-queue-resolver.test.ts` — *"expands a milestone in
membership order, then each member by the tree rule"*, *"a milestone's own
children follow its members"*, *"emits a doubly-reached issue once, at its first
occurrence"*, *"reports the milestone and epic path for every effective row"*.)

Reordering members **is** reordering the effective queue: the resolver reads
`milestone_members` on every call, so a `milestone mv` is visible on the next
`queue next` with no queue write — and therefore with **no queue revision
bump**. The revision that moves is the milestone's own `members_revision`; the
plan still says exactly what it said. A caller that watches `queue.revision` for
"did the order change" is watching the PLAN, not the effective order. A date
change moves neither: it changes `dueAt` on the rows and nothing else, so
swapping two milestones' target dates leaves an explicit plan byte-identical.
Eligibility is untouched by all of this — a member that is blocked, gated,
claimed or resolved is classified exactly as
[queue.md](queue.md#the-resolver--one-deterministic-next-item-algorithm)
says, and is shown rather than dropped. (Pinned by
`store-queue-resolver.test.ts` — *"reordering membership updates effective order
on the next read"*, *"a milestone date changes dueAt and nothing else"*,
*"changing milestone dates never reorders an explicit plan"*, *"a blocked or
gated member stays visible under its milestone"*.)

## Events

All carry `actor`; membership events carry the milestone's resulting
`revision`:

- `milestone_updated` — on the milestone: `{targetDate, startDate}` after the
  write, with the previous values under `previous`
- `milestone_member_added` — on the milestone: `{identifier, rank, position}`
- `milestone_member_removed` — on the milestone: `{identifier, position}`
- `milestone_member_moved` — on the milestone: `{identifier, fromPosition,
  toPosition, rank}`, also used for a move between milestones: the source
  first gets a `milestone_member_removed` carrying `movedTo`, then the
  destination gets `milestone_member_moved` with `from` and `to` milestone
  identifiers
- `milestone_members_reordered` — on the milestone: `{order: [identifiers]}`
- `milestone_joined` — on the **member**: `{milestone}`, so the member's own
  timeline says when and by whom it was planned; `milestone_left` is its twin
- `milestone_criterion_marked` — on no issue: `{milestone, position, criterion,
  verdict, evidence, runId}`, this device's note of a judgement; it is never
  transported (the mark itself replicates, see [Goal](#goal))

None moves an issue's status, so none joins `STATUS_MOVING_EVENT_KINDS`.

## Operations, by surface

| CLI | MCP | HTTP |
|---|---|---|
| `staple milestone ls [--all]` | `list_milestones` | `GET /api/milestones` |
| `staple milestone show <ref>` | `get_milestone` | `GET /api/milestone?ref=` |
| `staple milestone new "<title>" [-d D] [--criteria "a;b"] [--target D] [--start D] [--from-epic <ref>] [--preview]` | `create_milestone` | `POST /api/milestone/create` |
| `staple milestone set <ref> [-d D] [--criteria "a;b"] [--target D\|none] [--start D\|none]` | `update_milestone` | `POST /api/milestone/update` |
| `staple milestone criterion <ref> <n> (--met\|--unmet\|--unknown) [--evidence E]… [-m note] [--follow-up T [--follow-up-description D]] [--run <id>]` | `mark_milestone_criterion` | `POST /api/milestone/criterion` |
| `staple milestone add <milestone> <ref> [--before R \| --after R \| --at N] [--base N] [-m note]` | `add_milestone_member` | `POST /api/milestone/add` |
| `staple milestone rm <milestone> <ref> [--base N]` | `remove_milestone_member` | `POST /api/milestone/remove` |
| `staple milestone add` or `rm` with `--reference` | `add_milestone_member` or `remove_milestone_member` with `reference: true` | `POST /api/milestone/add` or `/api/milestone/remove` with `reference: true` |
| `staple milestone stream ls` | `get_milestone` | `GET /api/milestone` |
| `staple milestone stream add`, `mv`, `rm` | — | — |
| `staple milestone checkpoint add` or `rm` | `link_tasks` with `type: "verified-with"` | `POST /api/milestone/checkpoint` |
| `staple milestone mv <ref> (--before R \| --after R \| --at N \| --to <milestone>) [--base N]` | `move_milestone_member` | `POST /api/milestone/move` |
| `staple milestone reorder <milestone> <r1,r2,…> [--base N]` | `reorder_milestone_members` | `POST /api/milestone/reorder` |

`ls` prints identifier, state, target date, `done/countable` and percent, the
title, and the next eligible row from the resolver; `--all` includes resolved milestones.
`show` returns one shape everywhere under `--json`:

```json
{"milestone": {"identifier": "STA-159", "title": "…", "status": "in_progress",
               "kind": "milestone", "assignee": "VP", "targetDate": "2026-10-31",
               "startDate": null, "state": "active", "planPosition": 2},
 "progress": {"total": 12, "countable": 11, "percent": 45, "complete": false,
              "counts": {"done": 5, "active": 1, "ready": 3, "unstarted": 2, "cancelled": 1,
                         "review": 0, "gated": 0, "blocked": 0}},
 "revision": 7,
 "members": [{"identifier": "STA-66", "kind": "epic", "position": 1, "rank": 1024,
              "status": "in_progress", "parent": "STA-156", "nestedUnder": null},
             {"identifier": "STA-68", "kind": "task", "position": 2, "rank": 2048,
              "status": "todo", "parent": "STA-66", "nestedUnder": "STA-66"}],
 "next": {"identifier": "STA-67", "position": 4}}
```

The example is trimmed: the view's `milestone` also carries `id` (the issue
id), `description` and `acceptanceCriteria`, the view carries `goal` (see
[Goal](#goal)), and each member row also carries `issueId`, `title`,
`addedBy`, `addedAt` and `note`, which the web UI's Milestones view renders.
`planPosition` and `next` are the QUEUE's two fields on this shape and the
resolver fills them: `planPosition` is the milestone's
own row in the pickup plan, `null` when it is not queued, and `next` is the
first `eligible` effective row that reports this milestone in its
`milestonePath`, taken in the order a pickup scoped to the milestone uses
(`queue next --scope`, `run continue`): rows the plan reaches in effective
order first, then the milestone's unqueued work in its own order, members by
rank. It is the real next work under this plan, carried with the position an
agent sees it at, and `null` when nothing under the milestone is takeable. A
milestone that is not queued still has next work: its members are in the
unqueued band and are still work, just later, and a `milestone mv` reorders
them for `next` as it does for a scoped pickup. `ls` returns the same object without `members`
and `goal`, plus `memberCount`, sorted by plan position first. (Pinned by
`store-milestones.test.ts` — *"fills planPosition and next from the resolver"*,
*"sorts the list by plan position first, then by date"*, *"an unqueued
milestone's next follows its member order, as a pickup scoped to it does"*;
`contract-milestones.test.ts` — *"a queued milestone reports its plan position
and its next eligible row everywhere"*.) The service behind every surface
is `src/core/milestone-store.ts` (`store.milestones()`), and every membership
mutation returns this same view, so a writer redraws from its result exactly
as a reader does.

Title, assignee and status are edited with the ordinary issue commands; `set`
takes the dates and the goal.

The view's `milestone` carries `closedAt`: its `completedAt` when its status is
in the done category, its `cancelledAt` when cancelled, and `null` otherwise. A
reopened milestone is open, whatever stamp it kept.

The view (and every `ls` row) carries `remaining`, the work still open in the
milestone from its estimates, derived on every read:
`{"estimated": 4, "unestimated": 1, "unknown": 1, "estimateSeconds": 39600, "forecastSeconds": 9300}`.
It is over the milestone's open leaves (not done, not cancelled; the tasks
`progress` counts). `estimateSeconds` sums their own estimates. `forecastSeconds`
sums each one's remaining work exactly as `staple forecast` adds its units into
the labor: the estimate scaled by its class's calibrated ratio for work nobody
has started, the expected remainder once work has started, and nothing for
work waiting in review. `unknown` counts the open tasks the forecast cannot
weigh (no estimate, no samples for its class, or beyond its class's range); they
are in neither figure, which is then a lower bound. `forecastSeconds` is `null`
when no open task can be weighed. It is a sum, not the critical path
`goal.pace.remainingSeconds` reads. The web UI projects a due date from it while
no target is set (now plus `forecastSeconds`, labelled an estimate, "no earlier
than" when `unknown` is not 0); the projection is never stored. The calibration
population behind it is read once per store and reused while nothing at all is
written to the workspace file (SQLite's own write counters, so no write path can
leave it stale).

A non-milestone
identifier given where a milestone is expected is refused with `validation`
naming its kind (`STA-66 is an epic, not a milestone`); an unknown identifier
is `not_found`; `--at N` is a 1-based position; `rm` of a non-member is
`not_found`. (Pinned by `contract-milestones.test.ts` — *"every operation
has the same shape and refusal on every surface"*, *"round-trips dates, order
and removal"*.)

## Worked example

VP has an epic, S (STA-66, twelve children S1–S12), under a larger parent
epic (STA-156), and a flake ticket (STA-146) with no epic at all. They want both
shipped by the end of October, and S2 done before anything else in S.

```
$ staple milestone new "October cut" --target 2026-10-31 --from-epic STA-66 --preview
would create  October cut  (milestone, target 2026-10-31)
  + member  STA-66  at 1
hierarchy changes: none
$ staple milestone new "October cut" --target 2026-10-31 --from-epic STA-66
STA-190 · October cut
…
$ staple milestone add STA-190 STA-146                    # the flake, no epic
$ staple milestone add STA-190 STA-68 --before STA-66     # S2, pulled forward
$ staple queue add STA-190
```

- **Nothing moved.** STA-66 is still the child of STA-156; STA-68 is still the
  child of STA-66; STA-146 still has no parent. `staple tree` is unchanged.
- **Order.** STA-66 took `1024` as the first member and STA-146 appended at
  `2048`; `--before STA-66` took the midpoint of `0` and `1024`, so the members
  are STA-68 (`512`), STA-66 (`1024`), STA-146 (`2048`) and `show` prints
  positions 1, 2, 3. The ranks are an encoding; nobody types them.
- **Progress.** Leaves reachable: S1–S12 through STA-66, STA-68 again directly
  (counted once), STA-146: thirteen leaves. With S1 done and S3 cancelled:
  `total 13, countable 12, done 1, percent 8`.
- **Queue.** STA-190 is plan row 1, a container. Effective order: STA-68 first
  (member 1, a leaf — `blocked STA-35, STA-67`, shown, skipped), then STA-66's
  open children in presentation sort with STA-68 omitted because it was already
  emitted, then STA-146. `queue next` is STA-67. `staple milestone mv STA-146
  --at 1` makes it STA-146 on the very next read.
- **Dates.** On `2026-10-31T23:59:59Z` the milestone is `active`; at
  `2026-11-01T00:00:00Z` it is `overdue`, in every zone, and `daysUntil` reads
  `-1`. `queue` shows `dueAt: 2026-10-31T23:59:59.999Z` on all thirteen rows.
- **Landing.** When S12 lands and STA-146 is fixed, `progress.complete` is
  true and STA-190 closes itself with its last member, as a parent does —
  unless VP moved its status by hand or a gate is open on it, in which case
  `staple done STA-190` (or the approval) closes it. Its queue row then reads
  `resolved` and `queue prune` removes it. The members stay in `milestone_members` as the record.

Those transitions are what `milestones-e2e.test.ts` replays end to end, on its own fixture, in
`test/milestones-e2e.test.ts` — *"commits exactly the previewed plan and leaves
the epic's hierarchy byte-identical"*, *"a reorder changes the next read and does
not touch the plan revision"*.

## What the tests prove

The unit, store, contract and resolver tests each pin one rule on the
smallest workspace that rule needs. The two end-to-end suites add one
realistic workspace — `test/fixtures/milestones-scenario.ts` — and replays
the whole feature over it through the real surfaces, so that the places where
the rules MEET are covered and not merely implied.

**The fixture.** A programme epic over three child epics (`Q`, `M`, `S`), two
loose tasks, an approval gate on `M` owned by a human, a blocker inside `Q`, one
done leaf, one cancelled leaf, and two dated milestones that OVERLAP: October
owns the epic `Q` while November owns `Q`'s own child. Nothing in it is a
special case invented for a test; it is the shape a real quarter has. It is
written in-process into the database `staple init --global` makes, so the CLI,
the MCP server and the HTTP server all open one file.

**`test/milestones-e2e.test.ts`** — a real HTTP server, a real MCP server over
stdio, and the real CLI in child processes. Every milestone and queue read that
carries a claim goes through all three at once.

- *Conversion.* `--preview` over the browser's own route returns one membership,
  `hierarchyChanges: []`, and writes nothing — no milestone, no membership, not
  even an identifier. The commit then makes exactly that plan, and the epic's
  subtree — identifier, parent, depth, kind, status and unresolved blockers for
  every descendant — is compared as one value before and after and is unchanged.
- *Cross-epic membership.* A task whose epic is in October and which is itself in
  November reports November: self beats ancestor. Adding it to a second milestone
  is refused naming the first and naming the `mv --to` that is the move; the move
  keeps its note and does not touch its parent.
- *Progress.* October reaches five leaves, not six: the member that is also a
  member epic's child is counted once. The cancelled leaf leaves the denominator
  (`countable` 4 of `total` 5) and the done leaf is the numerator. Landing a leaf
  moves only the numerator; reopening it moves it back, with no membership write.
- *Order.* A reorder under `--base` changes the effective pickup order on the very
  next read while `queue.revision` does not move — the plan still says what it
  said. A stale base is refused with `revision_conflict` on all three surfaces,
  and the order stands. Rank never lifts a blocker.
- *Expansion.* Milestone, then member, then descendant, with an issue reachable
  twice emitted once at its first occurrence — proved on two such issues.
- *Dates.* A boundary table over month end, year end, a leap day, the day before
  a leap day, and two `now`s written in zones whose local calendar date disagrees
  with UTC's: the turnover is the UTC midnight after the target, every time. Every
  dated queue row carries the day's inclusive `endsAt` bound as `dueAt`, and an
  undated one carries null, so a consumer's own `new Date(dueAt) < now` turns over
  at the same instant `isOverdue` does. A target edit moves `dueAt` on every row
  the milestone reaches and reorders nothing; `none` clears a date; an impossible
  day and a start after the target are refused identically everywhere.
- *Gates, claims and landing.* Gated members stay visible at the head of the plan
  and are never takeable; `request-changes` keeps them there and `approve`
  releases them, both on the next read with no queue write. A live claim is
  skipped for everyone but its holder. A plan whose work has all landed reads
  `complete` and closes itself with its last member; closing takes it out of
  `milestone ls`, `queue prune` forgets its plan row, and its members keep their
  ranks as the record.

**`src/ui/app/src/views/milestones/milestones-e2e.test.tsx`** — the same server,
serving the same fixture, into the real view components rendered with
`react-dom/server`. No jsdom, no screenshot harness, no new dependency: a
"browser test" here is the real HTTP routes plus the real markup. It pins the
outline's sections and their work drawn entirely from the wire; the accessible
row order equalling the server's member order; a name on every reorder control
with only the true edges disabled; each state legible as a word with the glyph
hidden from a screen reader; the conflict notice after a genuinely stale
`baseRevision`, showing the store's sentence verbatim while the server keeps the
other writer's order; and the facts and flags counting the fixture's one
genuinely blocked leaf and two genuinely gated ones off `GET /api/queue`'s
`eligibility`, where the status categories read zero.
`test/ui-milestones-page.test.ts` presses the same page in Chromium.
