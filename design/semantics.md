# Semantics

What an issue is, and what the store guarantees about it. Every rule here is
covered by a test in `test/`.

## Statuses and guards

A workspace starts with `backlog → todo → in_progress → in_review → done`, plus
`blocked`, `cancelled`, and `awaiting_approval` — the parked state a review gate
puts a parent in, and the one seeded status no caller may write directly (see
[Approval gates](#approval-gates)). But that list is a **seed, not the law**.
Statuses live in `workspace_statuses` and can be added, renamed, reordered and
removed (`staple statuses`, MCP `list_statuses`/`update_statuses`).

These are enforced as **guards, not a transition table**: `in_progress`
requires an assignee **and** zero unresolved blockers; a transition that
violates a guard is refused with a `validation` error naming what is missing.
Timestamps (`startedAt`, `completedAt`, the blocked-cycle stamp) are written
automatically as a side effect of the transition, never by a caller.

## Kinds — declared, never derived

Every issue carries a `kind` (`issues.kind`, NOT NULL, default `task`). The
default is the registered workspace setting `kinds.default` (see
[configuration.md](configuration.md#the-settings-registry)): `task` until a
workspace chooses otherwise, and a chosen kind that is later removed resets it.
Like statuses, the vocabulary is data: it lives in `workspace_kinds` and is edited
with `staple kinds` or MCP `update_kinds`, so validation asks the workspace what
it has rather than consulting a compile-time list. That is why enabling
milestones is `staple kinds add milestone` rather than a code change, and why the MCP schemas type `kind` as a string
rather than an enum — an enum would silently strip a configured kind on output.

Unlike a status, a kind carries **no category and therefore no behaviour**.
Nothing branches on it: an epic is not checked out differently, does not derive
its status differently, and is not ordered differently. It is a label for humans
and for filtering, and keeping it inert is deliberate — the moment a kind
implied a rule, adding one would mean adding a rule nobody had tested. The one
documented exception is the reserved `milestone` kind, which may own dates,
members and a goal
([milestones.md](milestones.md#identity-an-issue-of-the-milestone-kind)).

The name is the whole design: **kind is declared, not derived**. A `task` that
gains children stays a `task`. Surfaces may *suggest* promoting it to an `epic`,
but nothing recomputes the field, because a value that rewrites itself is a
value nobody can rely on having set. Migration 005 marked every issue that
already had children as an `epic` exactly once, at upgrade time, to give
existing backlogs a sensible starting shape; it has not run since.

## Categories — why a configurable status set is still safe

Every status carries a **category** from a fixed, non-configurable set:

`unstarted` · `ready` · `active` · `review` · `gated` · `blocked` · `done` · `cancelled`

**All behaviour keys off the category, never off the status id.** Checkout
claims from `ready`/`unstarted`/`blocked`; a claim only ever sits in `active`;
`done` and `cancelled` are what "resolved" means; the derived parent ladder
reads its children's categories; `release` returns work to `ready`. A custom
status therefore inherits a behaviour that already has tests, instead of
arriving as a string nothing knows what to do with — and the guards above stay
exactly as strict in a workspace that renamed all eight built-ins.

The categories themselves are deliberately **not** data. Making them editable
would mean making the guards editable, which is a rules engine rather than a
tracker.

Two orders are derived from the configuration, and configured order only ever
breaks ties **within** a category tier — so reordering statuses reorders the
tree and the board, but can never lift `done` above `in_progress`:

- list/board rank: `active, review, gated, blocked, ready, unstarted, done, cancelled`
- inbox pickup: `active, review, ready, unstarted`

The pickup **queue** ([queue.md](queue.md)) sits in front of the inbox order:
a human-ordered plan READY is derived from, with these tiers ordering only what
the plan does not mention.

**Removal is guarded twice.** A status that issues still carry needs
`--migrate-to <status>`, and every such row moves in the same transaction (as a
vocabulary rename, not as N status transitions — the event log is history and
is never rewritten). A status that is the last member of a category staple
writes into — `unstarted`, `ready`, `active`, `blocked`, `done`, `cancelled` —
is refused outright, however unused it is: emptying one leaves a workspace that
cannot complete a task. `review` may be emptied, because nothing can enter a
category with no members.

`gated` may be emptied too, and the consequence is stated rather than hidden:
`staple gate` writes the FIRST status of that category, so a workspace with no
gated status has no gate command — the refusal names the `statuses add` that
brings it back. Removing `awaiting_approval` is a legitimate configuration for a
team that does not do approvals; it is not a way to keep the command and lose
the status.

Issue **kinds** (`epic`, `task`, `bug`, `chore`, `spike`) are the same kind of
list without the categories: they label what a ticket *is* and carry no
behaviour. `milestone`, which a workspace adds itself, is the exception above.

## A parent's status is derived from its children

**A parent does not have a status of its own to maintain.** An issue with
children reports what its children are doing, recomputed on every child
transition, in the same transaction as the transition itself — there is no
window where a child has moved and its epic still says the old thing.

A milestone reads its **members** the same way it reads its children, whatever
their kind, every rung included ([milestones.md](milestones.md)).

The ladder, stated in categories (so it survives any renaming):

| # | children | the parent reads |
|---|----------|------------------|
| 0 | **no children at all** | nothing — a leaf is untouched by every rule here |
| 1 | any open child `active` | `active` |
| 2 | else any open child `review` | `review` |
| 3 | else any open child `unstarted`/`ready` | the workable band |
| 4 | else all open children `blocked`/`gated` | `blocked` |
| 5 | nothing open, **every** child `cancelled` | `cancelled` |
| 6 | nothing open, at least one child `done` | `done` |

Rungs 5 and 6 have exactly one exception: **a parent whose gate is still open
does not auto-close.** See [Approval gates](#approval-gates).

Three consequences worth stating out loud:

- **The last child to land closes the parent**, with `completedAt` stamped, and
  a child that comes back out of `done` re-opens it to whatever rung its
  children now imply. Nothing needs to remember to close an epic — unless a
  human was asked to look at it first, which is what a gate is.
- **A parent is `in_progress` only while a child genuinely is.** Rung 1 is the
  only way in, so an epic whose children have all stopped falls back to what is
  actually true underneath it — review, blocked, workable, or finished.
- **`blocked` is exclusive** (rung 4 is last of the open rungs): one blocked
  child beside one workable child is not a blocked parent, because there is
  still work an agent can pick up. A derived-blocked parent carries no unblock
  descriptor of its own — the fact belongs to the blocking child, and the UI
  borrows it from there.

**Derivation may only change what derivation set.** The pre-work band is the
*absence* of a statement, so derivation writes into it freely; everything else —
`in_progress`, `in_review`, `blocked`, `done`, `cancelled` — only when derivation
itself wrote the current value. So an epic a human closed by hand, cancelled,
parked in `blocked` with an unblock descriptor, or genuinely checked out is
immune until that human moves it. `staple done <epic>` therefore still works, is
idempotent, and sticks.

"Derivation wrote it" is a fact on the row, `derived_status`: the status
derivation last wrote, which the schema clears the moment anything else moves
the status or the claim — a status write from the CLI, MCP or the web UI, a
gate, a checkout, a steal, a release (workspace migration 017). It replicates as
the issue field `derivedStatus`, so it holds on every device alike, including
one that joined with a seed or hydrated from a snapshot and so holds no events
for what it pulled. Read from the event log instead, a device with no events
would take every derived parent as set by hand, and work landing there would
never close its epic or its milestone. The migration backfills the column from
that event-log rule, and each upgraded device sends what it backfilled after its
next pull.

Every derived transition is a `status_changed` event carrying `derived` (the
rung that fired) and `derivedFrom` (the child that caused it). That marker is
what tells the timeline it was a report rather than a person, and what makes
the **timing** numbers honest: an interval opened by a derived flip is never
billed, so an epic has no stopwatch of its own — its actual is its children's.

Estimates roll up the other way round, and to any depth: an issue contributes
its **own estimate if it has one, otherwise the sum of its children's
contributions** — never both. That one rule is what lets a middle epic nobody
estimated pass its children's plan up to its parent while a parent's plan and
its descendants' are never counted twice in one ancestor total. The depth-1
`childrenEstimatedSeconds` keeps its meaning beside it; the recursive figure is
`subtreePlan` (see [Estimates vs actuals](cli.md#estimates-vs-actuals)).

A **voided** child is no child ([Voided records](#voided-records)): it is on no rung. A
parent whose only children were voided is back at rung 0, but it holds a status
derivation gave it from work that should never have existed, so it returns to the start
of the workable band, as when its last child moves away. A status a person set stays.

The automatic close does not replace the summary. `children_complete` still
fires when the last child lands (before the close, so the wake is never
swallowed), and it is the cue to write what shipped.

## Atomic checkout and release

A checkout is one statement:

```sql
UPDATE issues SET ... WHERE id = ? AND status IN (…) RETURNING *
```

Two agents racing for the same issue means exactly one `UPDATE` matches. The
loser gets a `conflict` error whose message says *pick a different task* — it
is not a retryable condition, and treating it as one is the classic way to
build a livelock. A re-claim by the agent that already holds the issue is
idempotent, which is what makes crash recovery work.

Release is the inverse and returns the issue to `todo`.

## Claims, liveness and takeover

The user guide is [Handoff and resume](../docs/handoff.md). This section is the
contract behind it.

### Claims carry liveness

Every held issue carries a `claim`: `heldBy`, `lastActivityAt`, `heldSeconds`,
`idleSeconds`. Those are derived at read time from the checkout plus the newest
event, comment or document revision *by that holder* (a comment deleted later still
counts), so a caller can tell a working agent from one a usage limit killed three
hours ago. Comments and revisions replicate, so a device that pulled them reads the
same liveness as the one they were written on
([timing-semantics.md](timing-semantics.md#every-timing-field-one-meaning)).

`ls` and `show` print `held 2h · silent 45m` on `in_progress` rows, and `--json`
carries the same numbers under `claim`.

### Takeover is explicit and opt-in

`staple checkout <ref> --steal-if-stale <dur>` takes over a claim whose holder has
been silent at least `<dur>`; `staple release <ref> --if-stale <dur>` just frees it.
Over MCP the same two affordances are `checkout_task`'s `steal_if_idle_seconds` and
`release_task`'s `if_idle_seconds`. Both refuse a fresher holder, by name
(`Checkout refused: held by opus-x, active 3m ago. Pick a different task.`). A
successful takeover logs `claim_stolen` / `claim_released_stale` with the previous
holder and their last activity, so the audit trail survives.

There is **no sweeper, no daemon, no TTL, and nothing automatic**. A claim never
expires on its own. Staleness is information plus an affordance you invoke when a
human says "continue". Blockers still win: a steal is refused while dependencies
are unresolved, however dead the holder looks.

Gates win too. `--steal-if-stale` cannot route around a review gate above the issue:
checkout is refused with `gated` (exit 9) however dead the holder looks, because a
stale holder and a closed gate are unrelated facts. The inverse is also true and is
why the guard sits *after* the crash-recovery re-claim: an agent that was already
holding a ticket when a gate went up above it can still resume its own work.

A held claim on work that is really waiting on a person is the failure mode
takeover exists for, and `staple gate` is the honest way to end it: parking a parent
**clears its claim**, so it stops accruing time and stops reading as live work
somebody should steal (see [Approval gates](#approval-gates)).

### A claim change is not a plan change

A live claim is a hard constraint on pickup ([queue.md](queue.md)): a row
held by somebody else is `claimed` in effective order and the next agent is handed
the row after it. A steal, a release and a stale-claim takeover therefore move what
agents take, and **none of them writes to the queue**. Each changes one column on
one issue; the effective order is derived on every read, so the very next `inbox`,
`queue` or `next_task` reflects it with nothing re-queued, nothing recomputed in
advance and the plan's `revision` exactly where it was. Releasing the head hands the
head back; stealing it moves who may take it, not where it sits. That is also why a
stale claim never silently promotes later work permanently: the moment it is freed,
the human's order is back in force. (Pinned by `queue-lifecycle.test.ts`, *"a live
claim is skipped, a steal moves it, and a release hands the head back"*, and across
two processes by `queue-concurrency.test.ts`, *"releasing a stale claim re-derives
the effective order for the next process"*.)

### Waking on someone else's completion

`staple wait <ref> [--timeout s] [--interval ms]` blocks until the issue is ready or
finished, so an orchestrator can block on a blocker instead of polling. `staple
events --follow [--since N] [--max N] [--exec CMD]` runs a command per event with
the event JSON as the last argument and in `$STAPLE_EVENT`, so hooks fire the moment
`blockers_resolved` / `children_complete` land. A failing hook is logged, never
fatal.

### The takeover drill

The handoff is proven with two different harnesses:

1. In harness one (say Claude Code), have it `checkout` a task, comment the branch
   pointer, and `put_document … worklog` a *Done / Next / Files touched* checkpoint
   after the **first** step of real work. Then kill the session: no release, no
   goodbye.
2. In harness two (say `codex`), in a fresh thread, say only: **"continue"**. It
   should run `staple inbox` and `staple ls --status in_progress` (the row reads
   `held 2h · silent 2h`; `inbox` does not print liveness), `staple checkout
   <ref> --steal-if-stale 1h`, then `staple show <ref>` plus `staple doc <ref>
   worklog`, and pick up from the `Next` it finds there.
3. Afterwards, check three things: the *artifact* is finished (not just the ticket),
   `staple show <ref>` names the second harness as assignee, and `staple events`
   carries `claim_stolen` with the first harness as `previousHolder`. If the second
   harness had to ask a question to continue, the checkpoint was too thin: that is
   the drill failing, not the agent.

`test/takeover-drill.test.ts` is the executable version of exactly this: agent
`drill-claude` works a scratch repo over the **CLI** and dies mid-task, agent
`drill-codex` finishes it over a real **MCP** server, and its resume is a pure
function of one `get_task` payload, so the test cannot pass on anything the tracker
did not carry.

## The `blocks` dependency graph

- **Cycle detection** is a BFS over the whole graph on every write: adding a
  proposed blocker may not create a path from the issue back to that blocker.
- **Writes are set replacement**, never incremental add: `blocked-by A,B`
  means the blocker set *is* `{A, B}` afterwards. There is no "remove one
  blocker" call to get wrong.
- **`blockers_resolved` is level-triggered.** The dedup key is
  `sha256(sorted blocker ids + blocked-cycle stamp)`, so the wake fires once
  per (dependent, exact blocker set, blocked cycle). Re-blocking mints a new
  cycle stamp and therefore a new key, which re-arms the wake.
- Parents get `children_complete` when the last child lands — and then close
  themselves (see the derived ladder above); the wake is the cue to write the
  summary, not to remember to close anything.
  `blockParentUntilDone` is a real edge in the graph, not a computed view. It
  gates *starting* the parent, and if the blocking child is also the parent's
  last open child the parent finishes rather than becoming startable; a human
  who has follow-up work of their own says so by giving the parent a status,
  which derivation then leaves alone.
- The unblock descriptor (`unblockOwner` and `unblockAction`; MCP
  `update_task`'s `unblock_owner` / `unblock_action`, allowed only with status
  `blocked`) makes blocked work actionable: it names **who** must act and
  **what** clears it. A blocked ticket with no descriptor is a dead end.

## Approval gates

A **gate** parks a parent on a named human while its subtree waits. It is the
counterpart of the graph above: a blocker is work waiting on other *work*, a
gate is work waiting on a *person*. Any parent with children can be gated, not
only an epic, and so can a milestone with members, whose gate holds its close
and queues nothing through membership
([milestones.md](milestones.md#gating-a-milestone)).

`staple gate <ref> --owner <who>` moves the parent to **`awaiting_approval`**
and **clears its claim** — nobody is working a parked ticket, and leaving
`checkoutAgent` set would make it accrue idle time and read as a stale claim
somebody should steal, which is the exact misreading gates exist to end. The
assignee is left alone: who owns the work is still true while it waits.
(`store-gates.test.ts` — *"moves the parent to awaiting_approval with the owner
recorded"*, *"clears the claim, because nobody is working a parked parent"*.)

**`awaiting_approval` is never ready**, and it is never ready BY CATEGORY: the
inbox pickup tiers are `active, review, ready, unstarted`, and `gated` is not one
of them — so any status a workspace files under `gated` inherits the rule.
`inbox()` routes both the parked parent and everything queued
behind it into a third bucket — `ready` / `queued` / `blocked`. The parent lands
there by its *status*; the children land there by their derived `queuedBy`. The
parent has no `queuedBy` of its own — it is not standing in a queue, it *is* the
queue — and putting it in `blocked` would render it as "? must act", because a
parked parent has no unblock descriptor and deliberately never gets one. A
queued issue that also has unresolved blockers is reported as queued: the
blocker cannot be worked either way, and the gate is the more actionable fact.
(`store-gates.test.ts` — *"puts queued children and the parked parent in
`queued`, never in `ready`"*, *"prefers the gate over a blocker"*, *"returns
them to `ready` on approval"*; `gates-surfaces.test.ts` — *"prints QUEUED
between READY and BLOCKED in `inbox`"* and its MCP twin *"puts the whole gated
set in the inbox `queued` bucket, never `ready`"*.)

**`queuedBy` is derived at read time, never stored.** Walking up from an issue,
the first ancestor holding an **active** gate is the answer, and active means
`pending` **or** `changes_requested` — asking for changes does not drain the
queue. The walk starts at the parent, so a gate holder is never queued behind
itself. Per-child release is a property of the *subtree*: any node on the path
carrying the release flag frees everything below it from the **next** gate
encountered, after which the flag is spent and the climb continues, because a
release granted by one reviewer says nothing about an outer gate somebody else
is holding. The walk is bounded by `MAX_TREE_DEPTH` with a `seen` set, and the
batched read is one scan shared by the whole page rather than a walk per row.
(`store-gates.test.ts` — *"queues every open descendant, not just direct
children"*, *"does not queue the gate holder itself"*, *"names the NEAREST gate
when two are open above"*, *"falls through to the OUTER gate once the inner one
releases it"*, *"carries a release down the whole released subtree"*, *"batches
identically to the single-issue read"*.)

**Only OPEN work can stand in a queue, and only work that has something to
release.** Two eligibility rules run before the ancestor walk, and neither is an
optimisation — each closes a way the review screen would otherwise mislead a
reviewer:

- **(a) A resolved issue is never queued.** `done` and `cancelled` carry no
  `queuedBy`, never appear in a gate's checklist, and are never counted in it. A
  queue is a queue of work still to do; holding back something finished releases
  nobody, and a done row reading *"Queued · awaiting VP on STA-119"* is a claim
  the reader cannot act on.
- **(b) A parent that has children but nothing open underneath is not queued
  either.** It has nothing to release, so approving it is a no-op — and a
  reviewer who ticks a no-op, approves it and finds the row unchanged concludes
  the gate is broken. An open **leaf** is unaffected: it has no subtree to be
  empty, and it is the work the gate exists to hold.

Both rules apply everywhere `queuedBy` does, because every surface reads the
same `queuedByFor`: the inbox `queued` bucket, the tree's row captions, the
checkout guard and the reviewer's checklist. (`store-gates.test.ts` — *"never
queues a RESOLVED issue"*, *"does not queue a parent whose open subtree is
EMPTY"*, *"still queues an open LEAF"*, *"queues a parent whose only open
descendant is under a DONE child"*, *"obeys the same eligibility rule: no
resolved rows, no empty-subtree parents"*.)

**The reviewer's checklist is that same derivation read from the gate's end.**
`store.gateQueueOf(<ref>)` answers *standing at this gate, what am I deciding
about?* — a flat, pre-ordered list of the open descendants this gate still holds
and has not released, each carrying the `depth` to indent by. Two more rules:

- **(c) A per-child approve removes the row and its whole subtree at once.** The
  release flag propagates down the subtree inside `queuedByFor`, so every
  released row stops carrying `queuedBy` and leaves the list on the very next
  read, with no reload. Releasing a branch and leaving its subtasks queued would
  release nothing anyone could actually work.
- **(d) The list stops at an inner gate.** `queuedBy` names the *nearest* gate,
  so a subtree parked behind a gate of its own is that reviewer's decision.
  `approve --children` would not refuse it — it is a descendant — but offering
  it would be offering to overrule somebody.

A row whose real parent is not in the list (it was resolved, or had nothing open
under it) is re-parented onto the nearest listed ancestor, so `depth` is always
safe to indent by directly: no row is ever indented under a row that is not on
screen. (`store-gates.test.ts` — the *"gateQueueOf: the rows this gate is
holding, as a tree"* suite.)

**Checkout of a queued issue is refused with its own code, `gated` (exit 9),**
and the position of the guard is the design. It sits *after* the crash-recovery
re-claim, so an agent already holding a ticket when a gate went up above it can
still resume mid-flight work; and *before* everything else, so
`--steal-if-stale` cannot route around it — a stale holder and a closed gate are
unrelated facts. The code is non-retryable on purpose: the instruction is not
"pick a different task right now" but "this one opens when a human opens it".
`wait` will not call a queued issue ready either. The pickup queue adds a third
non-retryable code to this family, `out_of_order` (exit 10) — see
[queue.md](queue.md#policy-advisory-or-strict). (`store-gates.test.ts` —
*"refuses with code `gated`, naming the gate and its owner"*, *"is not bypassed
by --steal-if-stale"*, *"still lets the EXISTING holder re-claim after a
crash"*, *"lets a released child be claimed while its siblings stay queued"*,
*"refuses the parked parent itself"*; `gates-surfaces.test.ts` — *"refuses
checkout of a queued child with exit 9 and a sentence naming both"*, *"projects
the canonical `gated` triple in --json"*, *"`wait` does not call a queued issue
ready"*, and the MCP twin *"refuses checkout_task of a queued issue with the
SAME triple the CLI gives"*.)

**Approval is granular.** With no `--children`, the gate becomes `approved`,
every per-child release flag under it is reset (a stale one would leak into the
next cycle), and the parent's status is **re-derived from its children** by the
ordinary ladder — all-backlog children give `backlog`, a child that kept working
through the gate gives `in_progress`, and a subtree that finished while the
reviewer was reading it closes the parent (rungs 5 and 6), because the open
gate only deferred the automatic close. With
`--children`, each named ref must be a **descendant** of the gated issue; those
are released, the parent stays parked and the gate stays active — the reviewer
is letting one thread proceed, not ending the review. A `changes_requested` gate
can be approved, which is one of the two ways the queue ends.
(`store-gates.test.ts` — *"re-derives the parent from its children and drains
every queue"*, *"closes the parent when everything underneath has already
landed"*, *"derives
in_progress when a child kept working through the gate"*, *"clears per-child
release flags so they cannot leak into the next cycle"*, *"per-child approve
keeps the parent parked and the gate pending"*, *"refuses to release a ref that
is not underneath the gate"*, *"refuses a second whole-gate approve"*;
`gates-surfaces.test.ts` — *"approve --children releases only what it names"*,
*"approve with no --children drains the whole queue"*.)

**Request-changes returns the parent and keeps the queue.** One sentence says
all three consequences, and it is the sentence the CLI's `--help`, the MCP
`request_changes` description and the web UI's "Send back" button all carry
verbatim:

> Posts your note as a comment on `<ref>`, returns it to todo for the next
> agent, and keeps the queued children parked until you approve.

The web UI calls the action **Send back** and prints that sentence above the
note field, before a word is typed — a reviewer is entitled to know that the
note is stored, that the parent moves, and that the queue does not, *before*
deciding to write one. The command names are unchanged: `staple request-changes`
and the MCP `request_changes` tool. Renaming a shipped verb to improve a button
label would break every script and agent that calls it, and the label was the
thing that was wrong.

The comment is
mandatory and is stored as a **real comment**, not only as event payload — a
reviewer's objection is the first thing the next agent needs, and event payloads
are not where anyone reads. The parent goes to `todo`, pickable by anyone, with
its claim cleared and **no automatic re-checkout** of whoever last held it. The
children **stay queued**: "changes requested" is not "released", and draining
the queue on an objection is the opposite of what the reviewer asked for. The
subtree leaves the queue on a later `approve`, or on a fresh gate cycle.
(`store-gates.test.ts` — *"returns the parent to todo with the comment stored as
a comment"*, *"keeps the children queued — VP's explicit decision"*, *"leaves
the parent itself pickable, by anyone, with no auto re-checkout"*, *"requires a
comment"*, *"can still be approved afterwards — that is how the queue ends"*;
`gates-surfaces.test.ts` — *"request-changes needs a message and says what stays
queued"*.)

The guards, all `validation` or `conflict` errors that name the way out:

- **No leaf gates.** A gate exists to queue the work underneath it; on a leaf
  there is nothing to queue, and the refusal points at `in_review`, which
  already means "finished, waiting on a human" and still ranks READY. Two
  statuses that mean review with no way to tell which one you need is the
  confusion this prevents. (*"refuses a leaf — there would be nothing to
  queue"*; `gates-surfaces.test.ts` *"refuses a gate on a leaf, pointing at the
  status that means leaf-in-review"*.)
- **No owner-less gates.** `--owner` is required — a gate with nobody to chase
  never opens. (*"refuses an owner-less gate: a gate with nobody to chase is a
  dead end"*.)
- **No second gate while one is `pending`**, which would move the owner out from
  under a reviewer who has not answered. Re-gating after `changes_requested` is
  explicitly **allowed** — that is the resubmit loop — and so is a new cycle
  after `approved`. Finished work cannot be gated at all. (*"refuses a second
  gate while one is still PENDING"*, *"ALLOWS re-gating after request-changes —
  that is the resubmit loop"*, *"allows a NEW cycle once the previous gate was
  approved"*, *"refuses to gate work that is already finished"*.)
- **Only the gate commands cross the `gated` boundary**, in both directions —
  the boundary is the CATEGORY, so it holds for a renamed or a second gated
  status just as well. Into it, because a status written without a gate would be
  a parked parent with no owner and no way to approve it; out of it — including
  `done` and `cancelled` — because `status <ref> todo` must not become a quieter
  `approve` that leaves the gate saying `pending` forever while the queue
  silently drains. Non-status edits while parked are fine. (*"refuses a direct
  status write INTO awaiting_approval"*, *"refuses a direct status write OUT of
  it, and names the way out"*, *"refuses `done` too"*, *"still allows a
  non-status edit while parked"*; `gates-surfaces.test.ts` *"refuses to move a
  parked parent with `status`, and names the way out"*.)

**Derivation may not speak over a gate.** A parked parent is immune to the "a
child moved, so recompute the parent" pass, in both directions — otherwise a
child still in flight would un-park it and silently discard the review. The
immunity is stated as the `gated` category, not as the id. Upward, a gated child
is an ordinary rung-4 input: a grandparent whose only open child is parked reads
`blocked`, because an approval nobody has given is not work an agent can pick up.
A workable sibling still derives normally past the gate. (`store-gates.test.ts` —
*"a child moving does not un-park the parent"*, *"a sibling that is still
workable still derives normally past the gate"*, *"lets derivation speak again
once the parent is back in the pre-work band"*.)

**An open gate outranks the automatic close.** Rungs 5 and 6 close a parent when
its last child lands; a parent whose gate is `pending` or `changes_requested`
is exempt, because the review IS the remaining work and closing it would answer
the question the gate was asked to put to a person. `pending` is already covered
by the category immunity above. `changes_requested` is the case that matters:
that parent is back in the workable band with an unanswered gate on it, so
without the rule the last child landing again would close it out from under the
reviewer who asked for the changes — skipping the resubmit loop entirely. Only
the CLOSING rungs are refused; rungs 1-4 still report what is happening
underneath. Once the gate is `approved` the parent follows the normal rule, and
`approve` itself lands the parent on whatever the ladder says — including `done`,
when the whole subtree finished while the reviewer was reading it.
(`store-gates.test.ts` — *"does not auto-close a parent whose gate is still
PENDING"*, *"does not auto-close a parent whose gate is CHANGES_REQUESTED"*,
*"auto-closes normally once the gate is approved"*, *"closes the parent when
everything underneath has already landed"*.)

**Events.** Every gate transition emits two: the semantic one, plus a plain
`status_changed`, so the timing replay keeps explaining the row instead of
degrading it to `approximate`.

- `gate` → `status_changed`, then `gate_requested` (`owner`, `previousStatus`,
  `previousHolder`).
- `approve` → `status_changed`, then `gate_approved` (`owner`,
  `releasedDescendants`, `to`).
- `approve --children` → `gate_child_approved` **on each child**, not on the
  parent, and no status event: partial approval is not resolution.
- `request-changes` → `status_changed`, then `gate_changes_requested` (`owner`,
  `comment`).

Parked time is not billed as active time, and a gated ticket's timing stays
exact rather than `approximate`. (`store-gates.test.ts` — *"emits status_changed
AND gate_requested, in that order"*, *"emits status_changed and gate_approved"*,
*"emits gate_child_approved on the CHILD, not on the parent"*, *"gate, approve
and request-changes all keep timing exact"*, *"parked time is not billed as
active time"*.)

## Voided records

Cancelled means decided against, and stays readable as context. **Voided** means the
record should never have existed: a person takes it, and everything under it, out of
what agents read, in one write with a reason, and can put all of it back
(`src/core/void-store.ts`, workspace migration 039). [What readers show](#what-readers-show)
says what "out of what agents read" means.

- **One write, one root.** Every row of the subtree gets `voided_at`, `voided_by`,
  `void_reason` and `void_root`, the id of the record that was named. Work cancelled
  before goes with it. A record voided on its own before keeps its own void.
- **Status.** A ticket or an epic moves to the first status of the cancelled category. An
  idea's status never moves, so a voided idea keeps it. Horizons and milestones are refused.
- **What it was is on the row.** `void_prior` holds the status, whether derivation owned it,
  the blocked descriptor, its assignee, and everything elsewhere that named the record: `blocks` edges,
  its queue entry, milestone memberships and references, criterion evidence that cites it,
  plan links and idea blockers in both directions, its horizon, and its cross-workspace
  links. Each is taken out where it was, and kept once. Restoring reads these columns and
  never `events`, which do not replicate, so any device can restore, one that joined by
  snapshot included.
- **Only what nobody acted on.** Refused with `validation`, naming every reason on every
  record, when anything in the subtree is claimed, leased here, started (`started_at`, or an
  active or review status), done, behind a pending or sent-back gate, under a stand-in `+`
  number, on a branch (recorded, or named by a branch-pointer comment), linked to an external
  issue or pull request, in a live run (its scope, or a ticket it took), or has an open
  attempt. So is anything with a typed dependency or a source agreement, and anything a
  ticket or a milestone checkpoint of another workspace on this machine depends on, which is
  named. The whole subtree is asked, a record voided on its own before and the work under it
  included, though that record keeps its own void. One voided on another device and open again
  here is in the way too: it is in sight, and would stay so under a voided parent.
- **A flow set on it rests.** It reads as retired while the record is voided and is back with it.
  That is read off the record, so nothing of the flow is taken out or kept ([flows](sync.md#flows)).
- **Nothing writes to it but a restore.** `requireTarget`, the one door every write goes
  through, refuses a voided record, always. So do the writes that never asked it (a
  branch, an external link, a run over it, an overlap decision, evidence that cites it), and
  so does a new link to it from another workspace. The exceptions take a leftover away rather
  than write to the record: removing its row from a queue or a milestone another device added
  it to, and giving up a claim or a lease on it, which is also how a run that holds it stops.
- **Restoring** takes the record that was named, not one beneath it, and brings back every
  row with that root. Statuses come back, a removed one as where its tickets went; epics
  re-derive. Everything taken out returns where both ends still stand, and the answer names
  what could not. An edge whose other end is voided too passes to that record, and comes back
  with it. An epic of the plan comes back under the idea it sat under. Refused: a scaffolded task whose idea is an idea again, or whose scaffold has been
  [undone](plan.md#undoing-a-scaffold). That is decided by the generation in the task's origin
  against the idea's `scaffold_generation` (`undoneScaffoldOf`), never by what is voided now.
  Restoring the idea, or the epic scaffolded from it again, passes such tasks over, although they
  share its root. A claim that lost to the void leaves nothing: the claim, its
  start and its assignee go, and the assignee it had comes back.
- **What it counts for.** Nothing. A parent whose only children were voided is an individual
  ticket again: it may be held, and there is nothing under it to gate; converting it into an
  idea leaves them behind, voided. In the plan a voided idea counts as a dropped one does, for
  its umbrella, the shaped gate and its horizon's status and progress
  ([plan.md](plan.md#accounting)).
- **Its status stays a cancelled one.** Removing or recategorizing the status a void moved it
  to sends it to the workspace's first cancelled status that remains, whatever
  `--migrate-to` says of the rest, on every device.
- **The hub is another database**, so its links are removed and restored after the write,
  at best effort, and what failed is said.
- **A person's.** Voiding and restoring need a person (`--person`, the web UI, the ticket
  card's buttons) and the `retraction` experiment. The refusal of writes, the sync of these
  columns and `doctor` never depend on the experiment.
- **Two devices.** Who, why and what it was travel with `voided_at` as one decision
  ([sync.md](sync.md#retractions)). One device voiding what another claims offline leaves
  `voided_at` on an open row: that is shown, never hidden (`voidConflictSql`), refuses writes,
  and is named by `staple doctor` until a person settles it. Nobody is handed it: pickup,
  strict order and runs step over it as `voided_conflict` ([queue.md](queue.md)), and a run
  that was working it records it as failed and gives the claim back.

`issue_voided` and `retraction_restored` name the status they left the record on, so its
timing replays exactly.

### What readers show

One predicate decides it, `visibleSql` in `src/core/visibility.ts`: a row is hidden when
`voided_at` is set and it reads as voided, that is, nobody holds a claim on it and it is an
idea or in a status of the cancelled category. Every core reader filters on it inside the query it already makes, so it
costs no statement of its own, and none writes its own `voided_at IS NULL`.

- **Always on.** It never asks whether the `retraction` experiment is on. Turning that off
  brings nothing back.
- **Left out of** lists and searches, the tree, graphs and boards, the inbox, attention, the
  queue (plan, effective order, scopes) and gate checklists; of what is
  read with another ticket: its ancestors, children, blockers, dependents, findings and origin,
  sparked ideas, timing, plan, connections and source users, branch and pull requests; of the instructions a ticket inherits (a
  voided ancestor is passed over, the one above it still reaches); of milestones (members,
  progress, pace, references, criterion evidence) and runs (the scope, and the tickets a goal
  run created, whose place under its cap comes back); of what a run says it took, stopped on or
  is over (a list leaves the record out, a sentence says "a voided record"); of thread cards, project counts,
  `show_about`, usage by harness, the poll fingerprint's count, and the check for work an
  external issue already has; of the plan (its records, rollups, horizons and their steps,
  features, and the plan files, where a voided import reads as never imported) and of plan
  comparison, forecasts, calibration, timing quality and analytics, which take a voided ticket's
  attempts, comments, documents and files out with it.
- **An open or claimed row is shown.** `voided_at` beside an open status is two devices
  disagreeing, and somebody may be working on it. It is listed like any other and handed to
  nobody. A claim shows it whatever its status: where the void won the status, the ticket stays
  in sight until its holder releases it, or anyone does with `--if-stale`, which leaves the
  status as it is.
- **What sits under a voided record is shown.** Filed there on another device, it is not voided
  itself. The tree, the plan, the queue's scopes, runs and a milestone's members put it under the
  nearest ancestor shown, or at the top. It adds nothing to that ancestor's status, estimates or time.
- **By its own ref it still reads.** `show`, `idea show`, `get_task`, `get_idea`, `/api/issue`,
  `/api/plan-idea` and the ticket card answer
  for a voided record that is named, lead with the void, and offer the restore: hiding it
  there would leave a person no way back. What they list beside it is filtered as anywhere else.
- **`--voided` asks for them.** `ls`, `tree`, `board` and `inbox`, and `voided` on `list_tasks`,
  list the voided records instead of the rest, whatever their status and ideas included, each
  with who, when, why and with which record. `idea ls --voided` and `voided` on `list_ideas` list
  the voided plan records; `/api/issues?voided=1` the voided tickets and `/api/plan?voided=1` the
  voided plan records (and with the unified workflow the voided plain epics, `voidedEpics`), which
  is what the web UI's **Show voided** draws. `--all` keeps its
  meaning, done and cancelled work, and never lists one.
- **Feeds keep the void.** `events`, `events_since` and `/api/events` leave out what happened to
  a voided record, all but `issue_voided`, which tells a reader that already took it in to drop
  it. The rows stay, and a record's own timeline shows them. **An event of a record that stands is
  never filtered or rewritten, and may name a voided one**: `idea_blocked`, `blockers_changed`,
  `idea_linked` and `milestone_member_added` say what was done to the record they are about, and
  are its audit trail. The hub's feed holds no such trail of its own, so it and the hub's list of
  links leave out what names one.
- **Positions count what is shown.** An entry or a member left over from another device has no
  position, a reorder does not ask for it, and removing it (or pruning the queue) still works.
- **Older databases.** A sibling workspace opened read-only may predate `voided_at`. The
  predicate is then true of every row: nothing there is voided.

`test/voided-read-channels.test.ts` holds every reader to this at once: what it names, and the
figures it shows, which are the same after a void as before the mistake was made. It takes the
commands with their verbs, every tool and every GET route from the code, so a new one fails it until
it is classified there, and it runs each command that writes with nothing to write, so a read inside
one is found.

What counts rows to protect them still counts these: how many tickets hold a status or a kind,
before one is removed.

## Revisioned documents

Documents are keyed per issue (`plan`, `notes`, `worklog`, …) and revisioned.
Writes take a `baseRevision` for optimistic concurrency; a stale base is a
`revision_conflict`, the one tracker-write error worth retrying (the others are
cloud sync's `rate_limited`, `unavailable` and `offline`; see
[sync.md](sync.md#error-taxonomy)). Any revision can be restored: its body and its
`instructions` flag are written forward as a new revision.

This is the `plan.md` replacement: the plan lives *with* the ticket, so the
agent that inherits the ticket inherits the plan.

### Taking a document back

Revert, retract and restore (`src/core/document-retraction.ts`, the Labs experiment
`retraction`) each write **one new revision and change no old one**. Every read and every device
learns of them as it learns of any revision, and the history keeps what was wrong.

- **Revert** copies revision N's body and `instructions` flag forward, with a reason.
- **Retract** writes an empty body with `retracted = 1` and `instructions = 0`; the change summary is
  the reason. **A document is retracted while its head revision is**, and then it reads as absent:
  no `get_document`, no list, no search, no plan section, no milestone evidence, no instruction
  for anything beneath. A scaffold writes a retracted `plan` anew. Reading an old revision by its
  number still works, and says the document is retracted.
- **Restore** copies the newest revision that is not a retraction, forward. The record may have
  changed under it (a ticket became an idea, whose `questions` are a checklist): a text that no longer
  fits is refused and stays retracted. Retracting one is always allowed. It reads the revisions,
  never the events: a device that joined from a snapshot has none.

**Sync first.** Connected, a device refuses one of these (`validation`, `assertPlaced`) while its own
work on the key is unplaced: not sent, or sent and not read back past
([Two revisions written as one number](sync.md#conflicts-are-preserved-never-resolved-silently)).
It may not name such a revision, whose number can still move. And it may not write the body and
author one already has: the log takes the two for one sent twice, and every retraction by one person
is the same empty body, so a second retraction was dropped and the text instructed again.
`sameRevision` stays as it is, on the client and in the service.

A later write on the key is a new head, so it takes the retracted document's place. It is a new
document: it starts without the old one's title, sent as `""` because a null title keeps the title
a device holds. That holds
across devices too: of a retraction and a revision written at the same time, the one the log
places last is the head on every device.

**Whose it is.** The person may do all three; a restore is only theirs. An agent may revert or
retract on a ticket it holds, when it wrote the head revision, and never undo another's work: every
revision a revert would pass over, or every revision of a retracted key, must be its own. Nobody
holds an idea, so an idea's documents are the person's. The keys the plan layer writes itself are
refused for everybody (`PlanStore.assertDocumentWrite`).

**The experiment gates the writes only.** Reading, hiding, sync and `--retracted` are the same
with it off, so turning it off never shows a retracted document again. The plain restore of an
old revision, which takes no reason, predates the experiment and is behind none; it refuses a
document that is retracted.

### Retracting an actor's work

`src/core/actor-retraction.ts`, the same experiment: everything one actor wrote in a time window,
taken back in one write. **It is a composition and adds no inverse of its own.** A record they created
(`issues.created_by`) is voided, a comment (`comments.author`) retracted, a document whose head is
theirs from the window (`document_revisions.author`) reverted or retracted, a scaffold they confirmed
undone. There is no batch record: each piece is restored by its own restore, on any device.

- **Found in replicated rows, never in `events`**, so a device that joined from a snapshot finds the
  same. A scaffold is theirs when every task of the idea's current generation was created by them in the
  window; one task that was not leaves the scaffold standing and their own tasks are voided one by one.
  An epic with no task of its own, above sub-ideas scaffolded with it, is told by the `plan` revision
  that scaffold wrote (`scaffold_promoted`, `scaffoldScope`).
- **Covered once.** What is under a voided record goes with it, and so do comments and documents on it:
  they are counted, not taken back again, so a restore of the record brings it back whole. Each root is a
  void of its own (`VoidStore.writeEach`): `void_root` never names a batch. What they wrote on an undone
  scaffold's tasks is counted apart (`onTasks`): those tasks are never restored, so it does not come back.
- **What else is hidden is said** (`hidden`): every comment, document and file on a record that goes that is
  not theirs from the window.
- **A document goes back to the newest revision that is not theirs from the window.** A revision by
  somebody else inside the window stays, and so does their own from before it. When that revision is a
  retraction, or there is none, the document is retracted.
- **Left, with why:** a head somebody else wrote since, their own head from after the window, a head that
  is itself a retraction, the keys the plan layer writes, a comment that records a gate decision, a
  milestone and a horizon. These have no inverse here and are not in the way.
- **In the way:** every refusal of the void and unscaffold guards, a document that must sync first, a record
  two devices disagree on. All are named by record, and any one refuses the write. A record under a
  scaffold's task is one, whoever filed it, the actor included: voided with that task, no restore would
  reach it.
- **Left standing.** `except` names records that stand, one two devices disagree on included. What is above
  one stands too. A scaffold is one thing they confirmed: when a task it made stands, wherever that was
  moved, or a record under it does, all of it stands, what it wrote on its epic and tasks with it, and
  so does what its other tasks sit under now. Each blocker says whether `except` clears it (`leave`), and
  otherwise what has to happen first (`needs`): a refusal of a document or a comment is about writing to
  the record, which leaving it standing does not change. A surface offers only what clears.
- **One transaction.** The window is read again inside the write and compared with the preview's
  fingerprint, which covers every item and its inverse; each record that goes or is an idea again as it
  stands (`updated_at`, `status_version`), with every comment, document head, file, criterion mark and
  recorded review on it, whoever wrote them; what blocks, what is left and the changes listed. A difference is `revision_conflict`; an empty fingerprint never passes.
  Order: comments, documents, voids, scaffolds, because an epic that is an idea again takes no document
  write in every state. The hub is another database, so its links are cut after the commit, best effort.
- **`changes` is this device's event log** and says so in the answer (`CHANGES_DISCLOSURE`): only the kinds
  a sync re-emits ([sync.md](sync.md#retractions)) reach another device, and none from before a snapshot.
  A change made in the same instant as a record that goes is that record's own making, taken back with it.
- **The person's**, like a void. An agent previews it (`retract_actor`).

## Duplicate and replay guards

- **Idempotency-key replay on create.** Re-sending a create with the same key
  returns the original issue with `replayed: true` rather than a second issue.
  `add_comment` takes one too.
- **Normalized-title duplicate guard** among open siblings, so two agents
  planning the same subtask produce one ticket.
- **One live machine-origin issue per source**, enforced by a partial unique
  index — an importer that runs twice does not fork the backlog.
