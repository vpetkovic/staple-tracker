# The MCP tools in detail

The argument and answer shapes behind the MCP tools, for people working on staple: milestones, gates, the queue, settings, execution telemetry, plans, timing quality, calibration and forecasts. The user reference, with every tool in one list, is [docs/mcp-tools.md](../docs/mcp-tools.md).

```bash
claude mcp add staple -e STAPLE_AGENT=claude -- npx -y staple-cli mcp
```

Any MCP client can launch `npx -y staple-cli mcp` the same way, with
`STAPLE_AGENT` naming the agent. There is no separate MCP binary — `staple mcp`
is the same entrypoint as the CLI.

The usual loop with the stdio tools is

`inbox` (or `next_task`) → `checkout_task` (a conflict means pick another, never
retry; `out_of_order` means take the one it names) → `put_document` the plan and
`set_estimate` the estimate → work, `add_comment` progress → `update_task` done →
`events_since` to see what your completion unblocked. `cross_link` +
`hub_overview` cover cross-repository dependencies.

Common tools by area

| Area | Tools |
|---|---|
| Issues and claims | `inbox`, `list_tasks`, `get_task`, `create_task`, `update_task`, `set_estimate`, `mark_criterion`, `checkout_task`, `release_task`, [`link_tasks`](../docs/cli.md#choose-a-relation), `set_blocked_by`, `record_attempt_event`, `record_flow_evidence`, `record_flow_outcome` |
| Comments, documents, events | `add_comment`, `list_comments`, `put_document` (`instructions` flags an instruction document), `get_document`, `events_since`, `revert_document`, `retract_document` and the app-only `restore_document` ([semantics.md](semantics.md#taking-a-document-back)) |
| Approval gates | `gate_task`, `approve_task`, `request_changes` |
| Pickup queue | `list_queue`, `next_task`, `enqueue_task`, `dequeue_task`, `move_queue_entry`, `reorder_queue`, `prune_queue` |
| Milestones | `list_milestones`, `get_milestone`, `create_milestone`, `update_milestone`, `mark_milestone_criterion`, `add_milestone_member`, `remove_milestone_member`, `move_milestone_member`, `reorder_milestone_members` |
| The plan | `list_ideas`, `get_idea`, `list_horizons`, `capture_idea`, `update_idea`, `start_idea`, `scaffold_idea`, `unlink_idea`, and the app-only `reset_idea_baseline`; the contract is [plan.md](plan.md#surfaces) |
| Autopilot runs ([runs.md](../docs/runs.md)) | `start_run`, `continue_run`, `run_status`, `pause_run`, `resume_run`, `stop_run` |
| Vocabulary and settings | `list_statuses`, `list_kinds`, `update_statuses`, `update_kinds`, `get_setting`, `set_setting` |
| Plans and forecasts | `compare_plans`, `timing_quality`, `calibration_cohorts`, `forecast` |
| Execution telemetry and budget | `list_attempts`, `get_attempt`, `get_budget`, `list_budget_samples`, `record_budget_sample`, `forget_budget_samples` |
| [Cloud sync](../docs/cloud-sync.md) | `cloud_status`, `conflict_list`, `conflict_resolve` |
| Workspaces and the hub | `init`, `hub_overview`, `cross_link`, `cross_unlink`, `hub_unregister`, `hub_prune` |
| [Plugins](#plugin-tools) | `list_plugins`, `get_plugin`, `plugin_doctor`, `disable_plugin`, `run_plugin_read_command`, `run_plugin_write_command` |
| [MCP Apps views](#mcp-apps-views) | `show_about`, `show_ticket`, `show_progress`, `show_queue`, `show_thread` |

## Plugin tools

Register six fixed tools at startup. Package metadata never contributes tool
names, descriptions or schemas. Discovery starts no executable. The CLI and
MCP share [command operations](../src/core/plugins/operations.ts) and the
[workspace session](../src/core/plugins/session.ts) that validates fields,
checks current consent and binds host calls to an invocation.

- `list_plugins {ws?, cursor?}` returns `{items, nextCursor, personOnly}`.
  Read up to ten manifests per page, keeping whole command schemas together
  within a 512 KiB metadata budget. A broken installation has its own
  `problem`. Only enabled workspace commands appear in `commands`.
- `get_plugin` and `plugin_doctor` take `{pluginId, ws?, scope?}`. The first
  reads metadata. The second verifies the artifact tree too. Neither returns
  local paths, configuration values or the consent record.
- `disable_plugin` adds `actor?` to those arguments. Scope defaults to
  `workspace`. Use `machine` for a provider. Revoke consent and retire the
  matching process. This is a machine-local write, excluded from auto-sync.
- Both dispatchers take `{pluginId, command, input?, ws?}`. They reject the
  wrong access level before launch. Both set `openWorldHint` because even a
  read command can affect files or the network. The read tool sets
  `readOnlyHint` and denies all host writes. The write tool sets
  `destructiveHint`, resolves `actor` or `STAPLE_AGENT`, and alone requests
  post-write sync on success. The plugin remains the author of host writes.

The [CLI envelope and limits](../docs/cli.md#run-a-plugin-command) apply to
both dispatchers. MCP escapes display controls in keys and values and puts
plugin diagnostics in `detail.pluginMessage`. The server shares a pool across
calls. It releases idle processes, checks approval before each request and
host callback, and disposes the pool on disconnect or stdin EOF.

## Changing an estimate

**`set_estimate`** `{ref, estimate_seconds}` changes only the estimate. You do
not restate the status, and you do not need the claim: like a status write, any
actor may re-estimate, and the `estimate_changed` event records who.
`estimate_seconds` is required. A number of seconds sets it, `null` clears it,
and omitting or mistyping it is the SDK's `-32602` input-validation error (an
`isError` result), not a clear. It answers the issue plus
`estimateChange: {from, to, changed}`. The identical repeat is a no-op
(`changed: false`, no event, nothing to sync), which is why it is annotated
`idempotentHint: true`. A value that is not an estimate (zero, a fraction, over
365 days) is `validation` with the store's sentence. An unknown ref is
`not_found`. It is the same store method as `staple estimate <ref> <dur>` and
the UI server's `estimate` action ([cli.md](cli.md#changing-an-estimate-staple-estimate)).
`update_task`'s `estimate_seconds` still works, but `set_estimate` is the form
to use.

## The milestone tools

Nine tools over dated, human-ordered plans ([milestones.md](../docs/milestones.md)),
usable only in a workspace whose vocabulary has the reserved `milestone` kind —
otherwise every one refuses with `validation` naming `staple kinds add
milestone`. All of them return **one shape**, the same object `staple milestone
show --json` prints and `GET /api/milestone` answers:
`{milestone: {id, identifier, title, status, kind, assignee, description,
acceptanceCriteria, targetDate, startDate, state, planPosition}, progress:
{total, countable, counts, percent, complete}, revision, members: [{issueId,
identifier, title, kind, status, position, rank, parent, nestedUnder, addedBy,
addedAt, note}], next, goal: {criteria, counts, met, pace}}`.

- **`list_milestones`** `{all?}` and **`get_milestone`** `{ref}` — read-only.
  A non-milestone `ref` is `validation` naming its kind; unknown is `not_found`.
- **`create_milestone`** `{title?, description?, acceptance_criteria?,
  target_date?, start_date?, from_epic?, preview?}`. With `from_epic` the epic becomes the ONE member and
  its children come along by descent — nothing is re-parented. `preview: true`
  writes nothing and returns `{preview: true, milestone: {title, targetDate,
  startDate}, members: [{identifier, position}], hierarchyChanges: []}`; the
  commit returns the view plus `hierarchyChanges: []`, naming the same changes.
- **`update_milestone`** `{ref, target_date?, start_date?, description?,
  acceptance_criteria?}` — the two dates (`YYYY-MM-DD`, UTC calendar days;
  `null` clears one) and the goal: `description` (`null` clears it) and
  `acceptance_criteria` (the whole list; `[]` clears them). Title, assignee and
  status are `update_task`.
- **`mark_milestone_criterion`** `{ref, position, verdict, evidence?, note?,
  follow_up?, run_id?}` — judge one acceptance criterion `met`, `unmet` or
  `unknown`, with evidence (a ticket, a document or free text; `met` needs at
  least one). The tracker records your verdict and never judges a criterion
  itself; a criterion reworded since, or a `met` one whose cited ticket is not
  done, reads `unknown` again. `follow_up` (on `unmet`) files a ticket through
  your live goal run over the milestone ([milestones.md](milestones.md#goal)).
  `mark_criterion` `{ref, position, verdict, evidence?, note?}` is the same mark on
  any issue's criteria ([milestones.md](milestones.md#marks-on-a-tickets-criteria)).
- **`add_milestone_member`** `{milestone, ref, before? | after? | at?,
  base_revision?, note?, reference?}`, **`remove_milestone_member`** `{milestone, ref, reference?,
  base_revision?}`, **`move_milestone_member`** `{ref, before? | after? | at? |
  to?, base_revision?}`, **`reorder_milestone_members`** `{milestone, order,
  base_revision?}`. Membership never changes an issue's parent, blockers,
  status or claim. Pass `base_revision` from your last read: a stale one is
  `revision_conflict` (`retryable: true`, `detail.currentRevision`) and the
  order stands. Adding a present member with no position is a replay
  (`replayed: true`, no event); with a position it is a move.

## Coordination

The optional `references`, `streams` and `checkpointLinks` on a milestone
describe work across workspaces. In `add_milestone_member` and
`remove_milestone_member`, pass the milestone workspace as `ws`. A foreign
number selects a reference automatically. Set `reference: true` for a local
reference or to remove an offline reference by saved `issueId`. Omit member
positions. Use `base_revision` to protect against a stale edit. References
leave membership, progress, instructions and pickup unchanged.
`mark_milestone_criterion` accepts foreign ticket evidence with coordination
on. Document references remain local.

**`link_tasks`** takes `producer`, `consumer`, `type` and the consumer's `ws`.
Use `action: "check"` to preview, `"set"` (default) to write or `"remove"` to
unlink. Supply `replace` with the prior ticket relation type to change it.
For example, this call previews a contract.

```json
{"ws":"app","producer":"SDK-3","consumer":"APP-4","type":"contract","action":"check"}
```

* `blocks` waits for the producer to finish or be cancelled.
* `contract` waits for agreement in the producer's workspace. An existing
  claimant keeps the claim if agreement is withdrawn.
* `may-affect` is advisory.
* `verified-with` takes the ticket as producer, the milestone as consumer and
  `checkpoint` as a one-based number or stable ID. The milestone owns the
  link. It changes neither the verdict nor pickup. For removal after a change
  use the saved `criterionId`, and for an offline ticket use its saved `issueId`.

`labs.coordination` defaults to off per workspace. It gates `link_tasks`
(including checks) and the coordination writes on shared milestone tools.
On `feature_off`, report `detail.ws` and `detail.enable` to the person.
Agents must never enable the experiment. The web workflow setting has no
effect on these tools.

**`get_task`** includes `coordination` when enabled or when typed start gates
are stored. Read `execution` separately from `dependencies` (`Clear`, `Waiting`
or `Blocked`). `waitingOn` lists hard blockers. `contracts` gives agreement
hold reasons. A missing producer can still hold pickup. Always follow queue
and checkout decisions, even with the experiment off. A clear dependency
verdict alone gives no permission to claim work.

## The gate verbs

Three write tools park work on a human and release it again. All three take
`ref` plus the usual `actor` / `ws`, and all three return the **parent issue
plus its `gate`** — no bespoke result shape, so a caller handles them exactly
like `update_task`.

- **`gate_task`** — `{ref, owner, comment?}`. Moves the parent to
  `awaiting_approval`, clears its claim, and queues every open descendant.
  `owner` is required. Refused on an issue with no children (use status
  `in_review` for a leaf awaiting a human) and while a gate is already
  `pending`; re-gating after `request_changes` is how you resubmit. A milestone
  with members is gateable too: its gate holds the milestone's own close and
  queues nothing through membership.
  `destructiveHint: true` — it takes a whole subtree out of circulation.
- **`approve_task`** — `{ref, children?, comment?}`. Without `children`: the
  gate resolves, the subtree is released, and the parent is re-derived from its
  children. With `children` (each must be a descendant): only those are
  released and the parent stays parked. `destructiveHint: false` — approving
  only ever widens what may be worked on.
- **`request_changes`** — `{ref, comment}`. `comment` is required and is stored
  as a real comment. The parent returns to `todo` with no automatic
  re-checkout; **the children stay queued.**

**An open gate outranks the automatic close.** A parent normally closes itself
when its last child resolves; one whose gate is `pending` or
`changes_requested` does not, because the review is the remaining work. Answer
the gate and the ordinary rule resumes — `approve_task` on a subtree that has
already finished closes the parent then and there.

None is idempotent: a second whole-gate call is refused rather than absorbed.

The read side carries a **pair**, `gate` and `queuedBy`, as siblings of the
issue on `get_task`, `list_tasks` and every `inbox` entry — the same rule
`claim` and `timing` follow:

- `gate` = `{state, owner, requestedBy, requestedAt, resolvedBy, resolvedAt}`,
  where `state` is `pending | approved | changes_requested`. Non-null means this
  row **holds** a queue. It survives resolution, so a caller re-reading a ticket
  still sees that VP approved it an hour ago.
- `queuedBy` = `{identifier, owner}` — the nearest ancestor holding an active
  gate. Non-null means this row **stands in** a queue, and `checkout_task` on it
  will be refused.

At most one of the two is ever non-null, and which one it is changes the advice
completely: chase the owner, or wait for the row above you.

`inbox` returns three arrays — `ready`, `queued`, `blocked`. An entry in
`queued` with a `gate` and no `queuedBy` *is* the gate; one with `queuedBy` is
behind it. Nothing gated is ever `ready`.

`checkout_task` on a queued issue fails with code **`gated`**, `retryable:
false`, and
`detail: {currentStatus, queuedBy: {identifier, owner}}` — the same triple the
CLI prints and exits `9` on. `steal_if_idle_seconds` does not open it: only the
named human does, via `approve_task`.

The UI server's read routes mirror this exactly, and `/api/agent-context` is
expression-for-expression identical to `get_task`, so the [agent-view pane](../docs/working-a-ticket.md#what-the-agent-actually-receives)
shows the gate the agent will actually receive.

## The queue tools

Seven tools over the pickup plan ([queue.md](../docs/queue.md)) — an explicit,
human-ordered sequence of what to take next, separate from status, priority and
display grouping.

**Two reads.** **`list_queue`** `{all?, actor?, ws?}` answers
`{revision, entries, effective}`: `entries` is PLAN order — what a human queued,
containers and milestones included — and `effective` is what you actually
receive, with every container expanded depth-first to its open leaf work, the
unqueued band after it in presentation sort, and every row classified
`resolved | gated | blocked | claimed | unavailable | eligible` with a reason
(`unavailable` is a status checkout cannot claim from). Resolved entries are
hidden unless you pass `all`. Every row also
says where it is PLANNED — `milestonePath` (the milestone it belongs to) and
`epicPath` (its ancestor epics), both outermost first and both `[]` when there
is nothing to say — so you can report what you are working towards without a
second lookup.
**`next_task`** `{actor?, scope?, ws?}` answers `{revision, next, skipped}`:
the one row you should take and everything it stepped over. `scope` (an epic, a
milestone or any issue with children) limits the answer to the work inside it.
Call it before `checkout_task` and you will never see `out_of_order`; under
`strict` a scoped `next` is still checked against the whole plan.

**Five verbs**, all attributed and all answering the same view:
**`enqueue_task`** `{ref, before?|after?|at?, base_revision?, note?}`,
**`dequeue_task`** `{ref, base_revision?}`, **`move_queue_entry`** `{ref,
before?|after?|at?, base_revision?}`, **`reorder_queue`** `{order,
base_revision?}` (every entry, once, atomically) and **`prune_queue`**
`{base_revision?}` (drop the resolved entries). Each also takes `all?`, which
includes resolved entries in the view it answers. A stale `base_revision` is
refused with `revision_conflict` — the one retryable code a tracker write returns — and the server order
stands. **Reordering the plan is a human's job**: a queue mutation is an
actor-attributed event, so an agent that reorders is visible rather than
forbidden, and you should not reorder work you were told to do.

**`out_of_order` is a THIRD instruction.** With `queue.policy = strict`,
`checkout_task` refuses a row the plan puts later than an eligible one:

```json
{"code":"out_of_order",
 "message":"STA-146 is later in the queue than STA-67, which is ready. Take STA-67, or ask a human to reorder or override.",
 "detail":{"policy":"strict","expected":["STA-67"],"position":14,"expectedPosition":2},
 "retryable":false}
```

A `conflict` means somebody got there first, so pick a different task RIGHT NOW.
A `gated` means a person must act. An `out_of_order` means the work is real,
unclaimed and takeable — just not by you, not yet. **Take
`detail.expected[0]`.** Retrying never clears it; nor does waiting; nor does
`steal_if_idle_seconds`. `checkout_task`'s `override_reason` exists for the
human who decides to step over the plan and is recorded as a `queue_overridden`
event — do not send it on your own initiative, and never to make a refusal go
away.

`inbox`'s READY list is derived from the same resolver, so its order already IS
the effective queue: every entry carries its `position`, and a row the plan
reaches carries `planPosition` too.

## Workspace settings

Two tools read and write the registered workspace settings
([configuration.md](configuration.md#the-settings-registry)). **`get_setting`**
`{key, ws?}` is read-only and answers one value with its provenance —
`{key, scope, value, source, version}`, where `source` is `default` until
someone stores a value and `workspace` after. **`set_setting`**
`{key, value, actor?, ws?}` validates through the registry, logs a
`setting_changed` event with actor, previous and new value, and answers the
same shape with the new value. The setting an agent most needs to read is
**`queue.policy`** (`advisory | strict`, default `advisory`): whether the
pickup queue merely orders work or refuses an out-of-order checkout — read it
before assuming the inbox's order is optional, and change it only because a
human asked. Both tools answer the exact object `staple settings get --json`
prints and `/api/settings` serves under `values`, so no surface disagrees
about a value or where it came from.

## Execution telemetry

Four read-only tools over what execution cost
([execution-telemetry.md](execution-telemetry.md#surfaces)). Each answers the
object the matching CLI command prints with `--json`, because both call one
method:

| Tool | CLI | Returns |
|---|---|---|
| `list_attempts {ref, limit?, cursor?, ws?}` | `staple attempts <ref>` | The issue's attempts, oldest first, each as it reads now: `state`, `outcome` and `endReason` are the effective values, with `storedState` beside them |
| `get_attempt {attempt_id, limit?, cursor?, ws?}` | `staple attempt <id>` | `{attempt, transitions, chain, burn}` |
| `get_budget {account?, reserve?}` | `staple budget` | Per account, each limit's current window, latest sample, `status`, high-water `remainingPercent`, `missing`, and its provisional `pressure` (observed and sustainable pace, ratio, `unsafe`/`within` state, exhaustion and reserve reach at the pace; `safeConcurrency` always `null` with `missing` reason `policy_not_defined`) |
| `list_budget_samples {account, since?, limit?, cursor?}` | `staple budget history` | One account's readings, oldest first, each with a derived `regression` flag |

`get_task` carries `attempts: {current, last, count}` beside `claim` and
`timing`: the effectively open attempt, the newest ended one and the number of
attempts, for the worker lane. A held claim with `attempts.current: null` and
`attempts.last.outcome: "interrupted"` means the holder reported an
interruption and has not resumed.

Rules that hold on all four:

- **Bounded.** `limit` defaults to 50 and is clamped to 500. `truncated` is
  stated, never inferred from a full page. `nextCursor` is a keyset position:
  rows added between two pages never shift a page, and a cursor replayed
  against other arguments is refused with `validation`.
- **Coverage.** `coverage: {from, to, itemCount, gaps}` names the span a page
  speaks for and, in `gaps`, the spans nobody was capturing, each with a
  reason: `before_capture_began` for attempts, `stale` (no reading and no
  heartbeat for more than 10 minutes) or `no_sample_yet` for budget readings.
- **Unknown is never 0.** A value that cannot be known is `null` with a reason
  in `missing`. `burn` in particular is `null` with `no_provider_binding` (the
  attempt names no account), `not_on_this_device` (another device opened it,
  and budget data does not replicate), `no_sample_yet`, `source_unavailable`,
  `stale` or `sliding_window`. A measured zero reads `0`.
- **Burn** is, per limit of the attempt's account, the high-water usage at the
  attempt's end minus the usage at its start inside each window instance,
  summed across a reset. A window counts only with a reading inside the
  attempt. Otherwise its delta is `null` with `stale`. A window that began
  inside the attempt starts from `0`, and a moved reset starts from the
  instance it superseded. When no reading precedes the attempt in its window,
  the first reading inside is the start, and `lowerBound: true` says the burn
  is at least that much. The CLI prints it as `≥`. `attribution` is
  `sole_known` only when every count this machine recorded says no other
  attempt ran on the account meanwhile, and `shared` when one did. An unknown
  count gives `null` with a reason. It never claims the usage was the
  attempt's alone.
- **Reads write nothing.** Not the journal, not a stored orphan end and not
  `hub.db`. The attempt tools take `ws`. The budget tools read this machine's
  hub and take none, like `record_budget_sample`.

Collecting budget readings is the operator's decision, not an agent's. There is
no MCP tool for `staple budget setup`, `unsetup` or `collect`: they turn on a
consent and edit files outside the staple home (`settings.json`, a launch agent),
so they run only when a person types `--yes` or presses the web Settings button.
An agent that finds `get_budget` empty can read `staple budget status --json`
(capture, each source's newest reading, and `problems` with codes such as
`capture_off`, `statusline_not_installed`, `watcher_stale`) and tell the operator
what is missing, and must not work around it
([execution-telemetry.md](execution-telemetry.md#automatic-collection)).

Removing a wrong reading is the operator's decision too.
`forget_budget_samples {ids, confirm?}` calls the same method as
`staple budget forget` and `POST /api/budget/forget`
([execution-telemetry.md](execution-telemetry.md#removing-a-reading)). Without
`confirm: true` it only returns the preview (`applied: false`): each reading
and its window, what the window becomes, and each limit's current window and
reading before and after. Show that preview to the operator, and send
`confirm: true` (the boolean) only when they say so. A removal cannot be
undone: a forgotten reading is never read back, not even from a Codex rollout.
An unknown id is refused with `not_found`, and a prefix under 8 characters or an
ambiguous one with `validation`. Either way nothing is removed. If the audit
line cannot be written, the removal still stands and `warnings` says so. The
tool is `destructiveHint: true`.

## Comparing plans

`compare_plans {refs, ws?}` (1 to 20 refs) is `staple compare <ref> ... --json`.
For each named issue it returns:

- `labor`: total labor, with every planned unit counted once. An issue's own
  estimate counts instead of its descendants', never both. A cancelled issue's
  own estimate is excluded, but live work beneath it still counts.
- `coverage`: planned units out of all units, with the unplanned ones named.
- `criticalPath`: the planned path. This is the longest `blockedBy` chain
  inside the subtree, weighted by estimate, with done work included. Blockers
  from outside the subtree are listed separately.
- `remainingPath`: the longest chain over the same graph, with done units weighing 0.
  It can follow a different chain from the planned path.

`overlaps` names a ref that lies inside another ref. `exceedsLabor` flags a
path longer than an own estimate. `partial: true` means a lower bound, never a
silent 0. Use this tool to compare two epics instead of fetching their trees and
adding estimates by hand. For a parent, `get_task` carries the same object as
`planSummary` (null for a leaf). The rules are in
[cli.md](cli.md#comparing-plans-staple-compare).

## Timing quality

`timing_quality {kind?, parent?, since?, include?, exclude?, exclude_reasons?, limit?, cursor?, ws?}`
is `staple timing quality --json`. It answers how much of a population's timing
can be trusted, before you calibrate anything on it:

- Every record has exactly one quality state with its `reasons`. On `get_task`
  they are `timing.quality.work` and `timing.quality.wall`; on an attempt, its
  `quality` beside `effortSeconds`; on a budget sample, reading or burn, its
  `quality` (`provider-unavailable` when the provider does not expose the
  figure, `missing` when capture did not see it).
- Counts and coverage are over the **eligible** population: the done leaves
  in the filter. `ratio.exact` is the estimate ratio over exact records only.
- A record is kept only when its state and the level of every reason it
  carries are kept. `exclude: ["approximate"]` drops every record with an
  approximate reason, reconstructed-and-sparse ones included;
  `include: ["exact"]` is exact records only, the calibration default;
  `include: ["exact", "reconstructed"]` adds clean reconstructed history;
  `exclude_reasons: ["sparse"]` drops records carrying that code. Unknown
  states and codes are refused. Dropped records leave `items` and
  `ratio.admitted`, and `excluded` says how many went. The counts never move,
  and nothing is dropped unless you ask, so `timing-floor` records stay listed.
- The ratio population is the done issues with their own estimate and no
  estimated descendant, so no seconds are summed twice.

The rules are in [cli.md](cli.md#timing-quality-staple-timing-quality).

## Calibration cohorts

`calibration_cohorts {kind?, priority?, parent?, since?, include?, list?, limit?, cursor?, for?, model?, ws?}`
is `staple calibrate --json`. Use it to see how long a class of work takes
against its estimate, from trusted samples only:

- Samples are done issues with their own estimate whose work is `exact`.
  `include: ["reconstructed"]` adds backfilled history as its own set, never
  pooled with exact. Nothing approximate is ever a sample.
- A cohort key is `kind`, `priority`, `workType` (label `type:<x>`), `area`
  (label `area:<x>`) and `model` (pass `--harness` and `--model` on checkout
  so your work lands under the right model). A key with fewer than 5 samples
  falls back to a broader class, and says which and why (`level`, `path`).
- Each cohort gives `samples`, `coverage` with its denominator, the median,
  pooled ratio and range of the ratio, the median `workSeconds`, and
  `rangeConfidence` (how often the range covers the median). `snapshot.id` names the data it
  came from; quote it when you cite a figure.
- Each cohort also gives the ratio's and the work's quantiles (p10 … p90),
  an interval for each and `bounds` for one more sample, aiming at 90%. Read
  `confidence` and `reached` before quoting a range: below 19 samples the
  bounds are the sample range at less than 90%, and the report says so.
  `tail.heavy` means several samples sit far out; `ratio.expected` is then
  clipped at the fences and reads low, and it is never a mean. `floors` lists
  the work under a minute that is never a sample. Check `warnings`
  (`small_sample`, `bounds_below_confidence`, `quantile_below_confidence`,
  `fallback_used`, `heavy_tail`, `floor_dominated`, `floors_excluded`,
  `reconstructed_only`, `no_samples`) before trusting a figure.
- `for: ["STA-42"]` forecasts an issue's duration from the cohort its key
  reads: `seconds` (p10 … p90), `bounds` and `expected`, per evidence set.
  An issue nobody has started matches any model; pass `model` when you know
  the one it will run on. `state: "floor"` means that class's work is mostly
  under a minute (`expected` is the 60-second bound), and `no_estimate` means
  set an estimate first. Quote the forecast with its warnings and the
  snapshot id.
- Along a plan, add only `expected.seconds`. Quantiles and bounds of a chain
  are not the sums of its links' quantiles or bounds.

The rules are in [cli.md](cli.md#calibration-staple-calibrate).

## Forecasts

`forecast {ref, reserve?, account?, model?, ws?}` is `staple forecast <ref> --json`.
Use it before committing to a piece of work, and quote the figures with the
snapshot ids:

- `completion` is how much work is left under `ref`: every plan unit once,
  each from its calibrated duration less the work already done on it.
  `labor.expectedSeconds` adds the units; `path.expectedSeconds` is the longest
  chain of remaining work (effort, not calendar time). Read the band
  (`simulated.band`, 90% under a model that treats units as independent) and
  `confidence.achieved` together: the band is no surer than its classes.
- `partial: true` (or `unknown_units` in `warnings`) means some unit has no
  forecast: estimate it, or say the figure is a lower bound. Units in review
  weigh 0 as work but leave the subtree `settled: false` (`review` lists them):
  do not report such a subtree as finished. `few_admissible` means a unit in
  progress has only a handful of longer samples left to draw from.
- `budget` is this machine's provider limits, never blended into completion:
  per limit, what is left, when it resets, how fast it is going, the work
  rate with its `confidence`, and for this work `remainingAtResetPercent` and
  `reserve.breachProbability` (the work alone, through every window it runs
  in; `withOtherUse` adds the account's other use). Pass `reserve` when you
  have one; without it a provisional 20% applies and `reserve.source` says so.
  A null figure has its reason in `missing`: do not read it as 0 or as room
  to spare, and treat a `low`-confidence breach figure as a guess.

The rules are in [cli.md](cli.md#forecasts-staple-forecast) and
[timing-semantics.md](timing-semantics.md#forecasts).

## MCP Apps views

A view is a `ui://staple/<name>` resource (`text/html;profile=mcp-app`) that an MCP Apps
host renders in a sandboxed frame in the thread when a tool that declares it is called.
`src/mcp-views.ts` lists the views; `npm run build:views` builds each `src/views/<name>/`
into one HTML file with its script and styles inlined (the frame has no network), and
`build:package` ships them as `views/<name>.html` beside `staple.mjs`.

- A tool declares its view with `_meta: viewToolMeta("<name>")`. The `registerTool` wrapper
  in `src/mcp.ts` refuses a URI that names no view, adds the legacy `ui/resourceUri` key,
  and puts `_meta.ui.resourceUri` on every result too.
- The wrapper also refuses a tool without `annotations.readOnlyHint`, and a write without
  `annotations.destructiveHint`. A view's button calls tools through the host, and the
  host prompts a person from these hints.
- A view tool's text content is the whole answer for a host without MCP Apps, so it is
  prose, not JSON. The view reads `structuredContent`.
- Views share `src/views/shared/runtime.ts`: connect with the ext-apps `App`, apply the
  host theme, style variables and fonts, render each result (an error result as an
  error), call tools and post messages through the host, report size, and set
  `<body data-ready>` once painted.
- `npm run test:views` renders each view from the packaged payload in a minimal reference
  host (Chromium) at 360px, light and dark, and fails if it does not paint.

When an agent shows a view is agent guidance, kept in two places that must agree: the
generated `.staple/AGENTS.md` (section "Show your work in the thread" in
`src/core/agents-template.ts`) and the descriptions of `show_ticket`, `show_progress`,
`checkout_task`, `record_attempt_event`, `update_task` and `gate_task`, for agents that never
read the guide.
After a claim, `show_ticket` follows a CLI checkout only, because `checkout_task` and `get_task` already
draw the card; `show_progress` follows a milestone unless the ticket's progress was shown
since the person last wrote, because the view is live; `show_queue` answers a person,
and `next_task` answers the agent. `test/agents-guide.test.ts` pins the guide's rules,
the moments each description names, and the view declarations they rely on. The user-facing page is
[docs/mcp-apps.md](../docs/mcp-apps.md).

`show_about {ws?}` answers `{server: {name, version}, update: {running, selected | null,
restartRequired, available?}, workspace: {slug, prefix, total,
statuses: [{id, label, category, count}]} | null, views: [{name, uri, title}]}`. The
workspace is null when none resolves and no `ws` was given; an explicit `ws` that does not
resolve is a `not_found` error. `update` is read from files in the staple home, never the
network ([updates.md](updates.md#long-lived-process-safety-and-mcp-boundaries)). While
`restartRequired` is true, every tool's answer ends with a text block saying so.

`show_ticket {ref, ws?}` answers `{ticket}`, built by `ticketCard` in
`src/mcp-ticket-card.ts`: `{workspace, identifier, title, status: {id, label, category},
kind: {id, label}, priority, assignee, criteria: [{text, mark: met|unmet|open}], gate,
queuedBy, attempt: {ordinal, agent, state, current, startedAt, endedAt, outcome} | null,
branch: {name, base, author, at} | null, timing: {estimatedSeconds, elapsedSeconds}, url,
actions: {approve, requestChanges}}`. Its text is the same card as prose.

- Criterion marks: a milestone's come from its goal check; any other ticket's are `met`
  once its status is in the done category and `open` before, as the web UI reads them.
- `branch` is the newest comment whose first line is `Branch pointer: branch <name>, base
  <base>.` or `working on branch <name> (off <base>)`.
- `timing.estimatedSeconds` is the subtree plan's estimate, else the ticket's own;
  `elapsedSeconds` is `activeSeconds`, the figure every surface prints as "ran".
- `url` is `<base>?ws=<slug>&issue=<REF>`, the link form the web UI opens one ticket from.
  The base is `STAPLE_UI_URL` (`off`, `none`, `false`, `0` or a non-http value give null),
  else `http://127.0.0.1:<config port>/`. A `token` parameter and any fragment are
  removed: the URL is in the agent's context.
- `actions.approve` and `actions.requestChanges` are true only while the gate is
  `pending`. The view's buttons call the app-only `approve_gate_from_view {ref, view:
  "ticket_card"}` and `request_changes_from_view {ref, comment, view: "ticket_card"}`
  through the host (see "A person's decision from a view" below). The host asks the
  person first, because both tools are writes.
- `decision` is `{state, by, via, at}` from `store.gateDecision`, while the gate stands
  decided; null while it is pending or was never decided. `state`, `by` and `at` are the
  gate's own (synced) columns. `via` is the view a person clicked in, read off the
  `gate_approved` / `gate_changes_requested` event only when that event has the same
  actor and instant as the gate's resolution (events do not sync, so a decision pulled
  from another device reads `via: null`). Null for an agent's `approve_task` /
  `request_changes`, the CLI or the web UI. The card
  shows it as "Gate approved by Mira Lane · from the card", the text as "Gate approved by
  Mira Lane from the ticket card (owner ...)".
- `checkout_task` declares the ticket view too, and its answer carries the claimed
  ticket's card as `ticket`, so the view draws it without a second call. `get_task` is
  the agent's own read and declares no view.
- A view never calls a tool on its own. Hosts such as T3 Code ask the person before every
  call a view makes, reads included, so a view that read data back after it rendered
  prompted the person once per draw (and the progress view once per poll). Every view
  draws from the result it was given; only a person's click (Refresh, Approve, Request
  changes) calls through the host.

`show_progress {ref, ws?}` answers `{progress}`, built by `ticketProgress` in
`src/mcp-progress.ts`: `{workspace, identifier, title, status: {id, label, category},
assignee, attempt: {id, ordinal, agent, state, current, startedAt, endedAt, outcome,
endReason} | null, timeline: [{kind, at, actor, text, detail}], earlier, milestoneCount,
timing: {estimatedSeconds, elapsedSeconds}, lastActivityAt, live, asOf,
url}`. Its text is the status, the time and the milestones as prose.

- The attempt is the open worker attempt, else the newest ended one, as on the card.
- `timeline` is oldest first: the attempt's transitions (`started`, `milestone` with its
  label, `paused`, `resumed`, `interrupted`, `ended`) and the comments posted on the
  ticket while it ran (`comment`, the first line). A milestone that points at a comment
  carries that comment's first line in `detail` (a document: `document <key> r<n>`), and
  the comment is not listed again. An end the read derives (an orphaned claim) has no
  transition: it is added at the attempt's `endedAtBound`, and comments after the end are
  left out. At the same instant an end sorts last. Comments come from the ticket's newest
  200. Only the newest 20 entries are sent; `earlier` counts the rest.
- `timing` is the card's; `lastActivityAt` is the attempt's last activity or its newest
  entry, whichever is later.
- `live` is true while an attempt is open (running or paused).
- The view does not poll. Refresh reads `show_progress` once through the host on a
  click, passing on the call's `ws`; one read is in flight at most. A refused or failed
  read is shown in the host's words with the time of the last good read. There is no
  Refresh after `ui/resource-teardown` or when the host's handshake offers no
  `serverTools`. A read that comes back after the host handed the view another ticket
  is dropped.
- The store read behind the timeline is `attemptTransitions(attemptId)`, a pure read.

`show_queue {scope?, ws?}` answers `{queue}`, built by `queueLanes` in `src/mcp-queue.ts`:
`{workspace, revision, scope: {identifier, title, kind} | null, policy, expected:
{identifier, title, position} | null, next, ready: [{identifier, title, position,
planPosition, path, takeable}], gated: [{identifier, title, state, owner, requestedBy,
requestedAt, resolvedBy, resolvedVia, behind, holds: [row], heldTotal, approve}], inProgress: [{...row,
heldBy, idleSeconds, attempt:
{ordinal, state, startedAt} | null, milestoneCount, lastMilestone, timing}], blocked:
[{identifier, title, blockers}], unavailable: [{identifier, title, status}], totals,
asOf, url, destinations}`. `url` is the queue page (`<base>?ws=<workspace>&view=queue`) on
the preferred destination, and `destinations` the page on every one, as on `show_ticket`. Its
text lists the lanes as prose, then every Open in Staple link.

- The lanes are `store.queue().effectiveQueue({scope})`, the resolver `next_task` and
  `staple queue next` read, split by eligibility and kept in effective order: `ready` is
  every `eligible` row (its head is `next`), `gated` every `gated` row grouped under the
  gate that holds it (`detail.queuedBy`; a ticket awaiting approval itself is its own
  group, with the owner from its gate), `inProgress` every `claimed` row, `blocked` and
  `unavailable` the rest. Resolved rows never reach the resolver's answer. Each lane
  carries at most 20 entries, and a gate group at most 20 held rows (`heldTotal` counts
  them all); `totals` has the full counts in tickets, with `gates` the number of groups.
- A gate group's `state` is `pending` (waiting on its owner) or `changes_requested` (sent
  back; `resolvedBy` says by whom, `resolvedVia` the view a person sent it back from, null
  for an agent). Approve is offered for both, since an approval ends either. The resolver names the NEAREST gate a row waits behind; `behind` is the
  outer gate that gate's own ticket waits behind, if any, so approving the inner one moves
  its rows under the outer one rather than into Ready.
- `inProgress` reads each row's open attempt: its milestones (`attemptTransitions`, kind
  `attempt_milestone`), the newest label, and the card's `timing`.
- `policy` is `queue.policy`. Under `strict`, `expected` is the first eligible PLAN row of
  the WHOLE queue, scope or not, because checkout checks the whole plan
  (`queueOrderCheck`); a ready row is `takeable` only when it is `expected`, or when no
  plan row is eligible. Under `advisory` every ready row is takeable and `expected` is null.
- Take on a takeable ready row posts `Work <REF>` into the thread through the host
  (`ui/message`, which the host confirms), as the person's message. The view claims
  nothing itself; the agent that reads the message takes the ticket. Approve on a gated
  group calls the app-only `approve_gate_from_view {ref: <gate>, view: "queue", scope?}`
  through the host with the call's `scope` and `ws`, says "Approved <REF> by <person> ·
  from the queue", and redraws from the lanes in its answer. Refresh reads them again on a click,
  and stays usable while a Take or an Approve waits on the host; the view does not poll.
  A Sent mark lasts until the lanes are read again: a ticket nobody took offers Take again.
- Only `show_queue` declares the queue view. `inbox` and `list_queue` are the agent's
  reads and declare none.

`show_thread {thread? | refs?, after?, limit?, ws?}` answers `{thread}`, built by `threadCard`
in `src/mcp-thread-snapshot.ts`: the `thread_snapshot` page (`{asOf, workspace, kind,
collection, page, counts, items, unresolved}`, `src/core/thread-snapshot.ts`) plus `url` and
`destinations`, the workspace's web UI page (`<base>?ws=<workspace>`) on every configured
destination, token-free, as the other cards carry them. Its text is the snapshot's text, the
Open in Staple lines and how to inspect an item.

- The read is `thread_snapshot`'s: one bounded page, a saved item's first read records its
  write-once baseline in this machine's hub, nothing else is written and no provider is
  called. `readOnlyHint: true`, like `thread_snapshot`.
- The view groups the page as Decisions and blockers (`needs_you`, `blocked`), Changed,
  Unchanged (Other items on a one-off list) and Not readable (`missing`), folding a group
  past six rows over rows it already holds. Load more calls `show_thread` with `after:
  page.next` and appends.
- Everything else goes through the host on a click: Refresh (`show_thread`, first page), the
  + field (`follow_items {thread, refs: [ref]}`, then a refresh when it added), Stop tracking
  (`unfollow_items {thread: {collection}, refs: [id]}`; the row leaves the list, nothing
  else changes), Mark read (`mark_thread_read` with each shown item's `position`). Writes
  name the saved selection by its key; an unbound conversation's first Track names its
  `binding` and the card carries the key it returns.
- A row opens its item inside the card from the loaded facts; a ticket then reads
  `show_ticket {ref}` once for its criteria, gate and figures (reused on Back and reopen; the
  item's snapshot time reads it again), and an item with unacknowledged changes is marked
  read (`mark_thread_read`). Back restores the selected row, its focus, and the groups and
  disclosures the person opened. A refused read shows Try again, Stop tracking and Back.
- Without `serverTools` the card is read-only (rows still open from what was loaded); after
  `ui/resource-teardown` its buttons go and it says to ask for a fresh card. A failed
  refresh keeps the snapshot on screen with its unread changes; a refused first read (a key
  that names nothing here) says why and offers Try again. Opening an item acknowledges its
  changes only once its read succeeded: a declined or refused read marks nothing.
- Only `show_thread` declares the thread view. `thread_snapshot` and `list_thread` are the
  agent's reads and declare none.

### A person's decision from a view

`approve_gate_from_view {ref, view, scope?, ws?}` and `request_changes_from_view {ref,
comment, view, ws?}` (`src/mcp-view-actions.ts`) are what the views' gate buttons call.
`view` is `ticket_card` or `queue`. Both answer the issue with `gate` and `decision: {by,
source, via}`, like `approve_task` / `request_changes` plus the decision, and with
`ticket`, the card as it now stands. `approve_gate_from_view` also answers `queue`: the
lanes for `scope` after the approval when `view` is `queue`, else null. The views redraw
from these, so a decision costs the person one host prompt, not two.

- They declare `_meta.ui.visibility: ["app"]` and no `resourceUri`. A host that follows
  the MCP Apps spec lets a view of this server call them and leaves them out of the
  model's tool list.
- They take no `actor`. The actor is `humanName` from the machine's config.json
  (`machine.humanName`, `staple config set humanName <name>`), else the gate's owner
  (`source` says which). Never `STAPLE_AGENT`. An unreadable config is refused, not read
  as unset. A ticket with no gate is refused with `conflict`.
- The store call is the ordinary `approveGate` / `requestChanges` with `person: {via}`:
  the comment is written with author type `user`, and the `gate_approved` /
  `gate_changes_requested` (and `gate_child_approved`) event payload carries `via`. The
  comment names the view: "Approved by Mira Lane from the ticket card." for an approval,
  the note followed by "Sent back by Mira Lane from the ticket card." for a send-back.
- `void_from_view {ref, reason, expect, ws?}` and `restore_from_view {ref, ws?}` follow the
  same rules, recorded under `humanName` alone (refused while it is unset) with `via:
  ticket_card`. `void_issue {ref, reason, ws?}` is the agent's half: read-only, it draws the
  ticket view with the preview, whose `fingerprint` is the `expect` the button sends back.
- The agent's `approve_task` / `request_changes` are unchanged: the agent's actor, an
  `agent` comment, no `via`.
- Trust: the server cannot tell a view's call from the model's. The guarantee that an
  agent cannot decide under the person's name is the host's visibility enforcement.
