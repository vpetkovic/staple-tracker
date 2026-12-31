---
title: MCP tools
description: Every tool the staple MCP server offers, grouped by what an agent is doing, with its CLI equivalent and whether it writes.
---

# MCP tools

Use this page to find the tool an agent calls for a job, and the command you would
type for the same thing. The server offers 143 tools, grouped the same way as the
[CLI reference](cli.md); some of them only its views call
([Buttons in a view](#buttons-in-a-view), and the plan's `reset_idea_baseline`). A tool and its command follow the same rules, and most
answer the same object the command prints with `--json`.

1. Add the server once per machine, naming the agent
   ([Connect your agent](connect-your-agent.md) covers Codex and other clients, and
   what to run until `staple-cli` is on npm):

   ```bash
   claude mcp add staple -e STAPLE_AGENT=claude -- npx -y staple-cli mcp
   ```

2. Ask your agent to list its staple tools. Each has a description and typed
   arguments; the client shows them.
3. Most tools take `ws` (a workspace slug or prefix) to reach another repository, even
   when `STAPLE_DB` pins the server to one, and every write that records who acted
   takes `actor` when `STAPLE_AGENT` is not set.

The loop an agent follows, described in
[How an agent works a ticket](working-a-ticket.md):

`next_task` → `checkout_task` → `put_document` (the plan) → `add_comment` as it goes
→ `update_task` to `done` → `events_since` to see what that unblocked.

## Tickets

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `inbox` | What is ready, waiting on a person, or blocked, in pickup order | `staple inbox` | no |
| `attention` | The work waiting on a person, as rows: tickets at a person's stage of their flow, gates, resubmitted gates, proposed flow versions, person-owned blockers, reviews, pull requests with failing checks, open tickets whose pull request merged, tickets made ready by closed cross-workspace blockers, stopped runs, live runs whose driver stopped, silent claims, revoked agreements, [file overlaps](#file-overlaps), [consumers behind a source](#verify-a-source) and sync conflicts. Each row names its workspace, age and one action. `hub: true` covers every workspace | `staple attention` | no |
| `dismiss_attention` | Take a dismissible row (`unblocked`, `run_stopped`, a follow-up or an advisory `overlap`) off the attention list without acting on it, recording an `attention_dismissed` event. Non-dismissible rows (a person's stage, proposed flow versions, gates, reviews, blockers, pull request rows, silent claims, incoming external issues, overlap holds and deferrals, and sync conflicts) are refused | `staple attention dismiss` | yes |
| `catch_up` | Read-only, zero-network catch-up briefing for one ticket, an epic/parent with its open descendants, or the whole workspace: linked PR states (merged, closed, failing checks), local git drift and overlapping files against the default branch, silent claims, worklog standing, unresolved blockers, open `blocks` dependents, signals, and triage posture | `staple catchup` | no |
| `list_tasks` | List tickets by status, kind, assignee or text; `voided` lists the [voided](cli.md#void-a-mistake) ones instead, which nothing else does | `staple ls` | no |
| `explain_blockers` | Trace open blocker chains from `ref` to each root, with its status and owner. Returns the same paths and limits as the CLI. | `staple explain` | no |
| `get_task` | One ticket with claim, time, gate, blockers, attempts and file metadata. Completed tasks without sub-tasks include [predictions at checkout](budget-and-estimates.md#2-compare-with-what-it-took) in `predictionsAtStart`. `foundIn` names the ticket a finding was filed from, and `findings` lists what was found in this one; each carries `disposition`, `blocker` or `follow-up`. With planning on, `scaffoldedFrom` names the idea (`ideaNumber`) and breakdown row (`rowKey`, null once the row was removed) a scaffolded ticket came from, `sparkedBy` the ticket that sparked an idea or the epic it became, and `sparked` the ideas this ticket's work sparked; null and `[]` while planning is off. `scaffoldedFrom.parentUnsettled` flags an open ticket whose idea has an idea above it that went back to exploring or was dropped since it was scaffolded (the ticket stays; null otherwise). On a parent, `subtreePullRequests` lists the pull requests of the parent and all its descendants, each once with `own` and the `tickets` it is linked on (each with `childId`, the parent's direct child it sits under). On a ticket that is on [a flow](cli.md#agent-flows), `flow` is its pinned version, stage and round, `flowChanged` names another flow that applies to it now, and `flowMoved` tells the one who held it that a person moved it; all three are absent otherwise | `staple show` | no |
| `create_task` | File a ticket, with parent, blockers and estimate. For a review finding, `found_in` names the ticket it was found in, and `blocks` (`true`, or a parent, ancestor or milestone of that ticket) blocks it in the same write. With planning on, its description routes a brainstorm or a new, unplanned capability found while working a ticket to `capture_idea` instead ([Idea or ticket](plan.md#idea-or-ticket)) | `staple new --found-in` | yes |
| `update_task` | Change status or fields. For `status: "done"` while behind a source, supply `behind_reason`. `acceptance_criteria` replaces the criteria, `remove_criteria` (1-based positions) and `add_criteria` edit them in place (answers `criteriaChange`, naming any mark it cleared); `parent` moves the ticket and its subtree, null to the top level (answers `parentChange`); `unblock_owner` and `unblock_action` go together with a blocked status, both non-blank; a missing, null or blank half is refused, and the descriptor clears when the ticket leaves blocked | `staple status`, `staple done`, `staple criteria`, `staple move` | yes |
| `relate` | Set a relation with watched `scope` or edit it with `action: "scope"` | `staple relate`, `staple relate scope` | except `check` |
| `source_change` | Compare a source for one or several consumers | `staple source change` | no |
| `answer_source` | Verify, file a follow-up or explain why a change has no effect | `staple verify` | yes |
| `record_flow_evidence` | Record a [review, a check or the answer to a finding](cli.md#reviews-checks-and-findings) (`type`: `review`, `evidence`, `finding`), stamped with the session and program this server runs in, as its environment reports them. `get_task` lists the newest 20 under `flowRecords`; `records_before` reads an earlier page | `staple flow review`, `staple flow evidence`, `staple flow finding` | yes |
| `record_flow_outcome` | Record [what came of the stage](cli.md#leave-a-stage) a ticket you hold is in, and take it on. A gate that is not met refuses it, with what to do for each in `detail.gates`. A stage that waits on a person is always refused here. `state_version` refuses a ticket that moved since you read it | `staple flow record` | yes |
| `reconcile_reviews` | Refresh [source review tasks](queue.md#source-review-tasks) in the consumer workspace | `staple source reconcile` | yes |
| `check_flow_gate` | Check a ticket or milestone against [coordination blocks](milestones.md#coordination-flow-gates). For a claimed ticket on a flow, without `blocks`, also `stage`: [each gate of its stage](cli.md#the-gates-of-a-stage), met, missing or unverifiable, with what to do | `staple gate check`, `staple flow gates` | no |
| `verify_source` | [Verify one or more consumers](#verify-a-source) with evidence or explain why a change has no effect | `staple verify` | yes |
| `overlaps` | List shared files, `policy`, `uncheckedBranches` and current `decisions` | `staple overlaps` | no |
| `overlap_decide` | Record a person's [Defer or Proceed anyway decision](#file-overlaps) | `staple overlap defer`, `staple overlap proceed` | yes |
| `mark_criterion` | Judge one acceptance criterion of a ticket met, unmet or unknown, with evidence. `get_task` then carries `criteriaMarks`: each criterion with what its mark is worth now, and how many are met. See [Mark each criterion](working-a-ticket.md#mark-each-criterion) | `staple criteria <ref> --mark` | yes |
| `checkout_task` | Claim a ticket and start it; a milestone or horizon is refused, since it holds work rather than being work | `staple start` | yes |
| `release_task` | Give a claim back | `staple release` | yes |
| `set_branch` | Record the branch a ticket is worked on and its base commit (`null` clears). Answers the branch and every linked pull request with its state and checks. The pull requests on that branch are found and linked by `integration_write` `discover` and the web UI's poll | `staple branch` | yes |
| `checkpoint` | Write a session's handoff in one call: replace the worklog with `done`, `next` and `filesTouched` as `## Done`, `## Next` and `## Files touched`, and set the branch when `branch` is given. An omitted section is written empty; a second call replaces the first | `staple checkpoint` | yes |
| `add_comment` | Add a comment | `staple comment` | yes |
| `list_comments` | A ticket's comments, oldest first | `staple show` | no |
| `retract_comment` | Take back a comment you wrote that is wrong, with a `reason` ([below](#retract-a-comment)) | `staple comment retract` | yes |
| `put_document` | Store a plan, worklog or other document on a ticket. `instructions: true` makes it an instruction document for everything beneath the ticket | `staple doc --put` | yes |
| `get_document` | Read a document, latest or by revision | `staple doc` | no |
| `list_document_revisions` | Revision history of one document on a ticket, newest revision first; `retracted` marks a revision that retracted it | `staple doc --revisions` | no |
| `revert_document` | Put a document of yours back to an earlier revision, with a `reason`. Labs experiment `retraction` ([rules](cli.md#take-a-document-back)) | `staple doc --revert` | yes |
| `retract_document` | Take a document of yours out of everything that reads it, with a `reason`. Only the person restores it. Labs experiment `retraction` | `staple doc --retract` | yes |
| `list_files` | A ticket's files: type, size, and hash. Never the bytes | `staple file ls` | no |
| `attach_file` | Attach a file from a path or from base64. The type is sniffed from the bytes | `staple file attach` | yes |
| `export_file` | Write one file's bytes to a path | `staple file get` | yes |
| `remove_file` | Remove a file | `staple file rm` | yes |
| `void_issue` | Propose voiding a ticket, epic or idea that should never have existed, with your `reason`: what it would take (`preview.records`, `preview.removes`) and every reason it is refused (`preview.blockers`). Writes nothing; the person confirms on the ticket card it draws, in the web UI or with the command. Refused with `feature_off` while the [Labs experiment](configuration.md#labs-experiments) `retraction` is off | `staple void` without `--person` | no |
| `retract_actor` | Propose taking back everything one actor (`target_actor`) wrote between `since` and `until`, with your `reason`: each thing under its inverse, what stays (`preview.left`), what nothing reverses (`preview.changes`) and what is in the way (`preview.blockers`): `except` leaves standing those with `leave: true`, and `needs` says what the others wait for. Lists hold the first 50 and `preview.counts` them all. Writes nothing; the person takes it back on the card, on the Activity tab or with [`staple retract`](cli.md#retract-an-actors-work). Labs experiment `retraction` | `staple retract` | no |
| `events_since` | What changed since a point in the event log | `staple events --since` | no |
| `record_attempt_event` | Report a pause, resume, checkpoint, heartbeat or interruption on the ticket you hold. A heartbeat keeps your claim from reading as silent and stays on this machine | `staple attempt pause` (and `resume`, `milestone`, `heartbeat`, `interrupt`) | yes |

### Read pickup guidance

Read `next.coordination` on `next_task` and `coordination` on `checkout_task`
and `get_task`. `guidanceLines` explains how to proceed. `speculative` lists
agreed contracts whose producers are still working, with the revision when
known. Staple derives it on each read. Build against that revision and
recheck if it changes.

If agreement is revoked or the producer is cancelled mid-claim, `get_task`
and the next `continue_run` take report `coordination.agreementRevoked`.
The claim stays intact. Check with the team before finishing. The run
brief and **For agents** carry the guidance. `attention` reports an
`agreement_revoked` row.

### File overlaps

Set `paths` on `create_task` or `update_task`, for example
`["src/reset.ts", "test/reset/**"]`. An empty array clears the list.
`scaffold_idea` copies the breakdown row's paths. See [what Staple compares](queue.md#file-overlaps).

- `next_task` (under `next`) and `checkout_task` report `overlapWarnings`
  under `warn`. `predictionSkipped` of `no_declared_paths_or_branch` means
  there were no declared paths, recorded branch or worklog files to check.
  Under `hold`, the queue skips a predicted overlap. Checkout refuses with
  `detail.code` of `overlap_hold`. Only on a person's instruction, supply
  `override: true` and `override_reason`.
- `checkpoint`, `set_branch` and `record_attempt_event` with `event: "heartbeat"`
  can return `overlapWarnings` without refusing the write. On `get_task`,
  look for `coordination.overlaps`. If `releaseRequested` is present, checkpoint
  and release at the next handoff.
- `attention` lists an `overlap` row. Read `overlaps` and pass `ref`, `with`
  and the full `files` array to `overlap_decide` only after a person confirms
  the choice (`person: true`). `decision: "defer"` asks the holder of `ref`
  to release. `decision: "proceed"` clears that pair and set of files.

### Verify a source

With coordination enabled, `attention` groups consumers that are **Behind**
by source revision. A `behind_source` row has `action.verb` set to `assess`,
a command to inspect the source and `children` naming the consumers.
Draft changes (**May be behind**) raise no row.

Use `relate` in the consumer workspace with `producer`, `consumer`,
`type: "contract"` or `"may-affect"` and an optional `scope` array of watched
paths. On an existing link, `action: "scope"` changes just the paths.
`scope: []` restores the whole source.

Call `source_change` with `source` and `for` (one consumer or an array).
Optional `from` and `to` select revisions. `all: true` includes files outside
the selection. Pass the reviewed `toLabel` as `expected` to `answer_source`.
Choose exactly one of `ref`, `refs` for a shared answer, or `answers` for
individual decisions on a shared starting revision.

```json
{
  "ws": "app",
  "actor": "agent-1",
  "source": "API-4",
  "expected": "r3",
  "answers": [
    {"consumer": "APP-4", "kind": "verify", "evidence": ["Equipment tests passed"]},
    {"consumer": "APP-7", "kind": "follow_up", "title": "Update equipment labels"},
    {"consumer": "APP-8", "kind": "not_affected", "reason": "Uses only the unchanged ID"}
  ]
}
```

Check each result. A follow-up leaves done work closed. Only a person can
withdraw a verdict. After checking the evidence, use `check_flow_gate` with
`ref` and optionally `blocks`, an array drawn from `sources-current`,
`verified-current` and `checkpoints-met`.

After checking the change, call `verify_source` with the source ticket,
the revision you reviewed and your evidence.

```json
{
  "ws": "app",
  "actor": "agent-1",
  "ref": "APP-4",
  "source": "SDK-3",
  "expected": "v1.21",
  "evidence": ["https://ci.example.org/runs/42"]
}
```

Supply exactly one of `ref` or `refs` (an array for bulk verification).
The default `kind` is `verify`. For `kind: "not_affected"`, supply a
`reason` instead of evidence. The optional `expected` rejects a moved
source before writing. Inspect each bulk result, as one ticket can be
refused while others succeed. See the [CLI examples](cli.md#verify-consumers)
for evidence formats and result states.

## Workspace Pages

With the [Pages experiment](pages.md) enabled on this computer, `get_task`
includes `pages` metadata for each link. It gives the name, title, state, link
kind, revision number and UUID, latest revision, distance behind, change
summary and estimated tokens. Even when document bodies are requested, page
text requires a separate `get_page` call. For pinned work, pass the link's
`revisionId` as `revision`.

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `search_pages` | Search `query` or omit it for recent pages. Filter by `project` or `tag`, set `limit` (default 50), or add `include_ticket_docs` for separate matches with a query. | `staple page search`, `staple page ls` | no |
| `get_page` | Read `name`, optionally at `revision` (number or UUID). Request `include_revisions` or `include_links` for history or linked work. | `staple page <name>` | no |
| `put_page` | Write `name` and `body`, optionally with `title`, `tags`, `project` and `summary`. Updates require the latest `base_revision`. Read again on `revision_conflict`. | `staple page <name> --put` | yes |
| `link_page` | Link `name` to `ref`. Set `mode` to `live` or `pinned` to change a link. Pins default to the latest unless you supply `revision`. Use `action: "unlink"` alone with the name and ref to remove it. | `staple page link`, `staple page unlink` | yes |

## Planning

The idea and horizon tools (`list_ideas` through `convert_to_idea`) belong to
[planning](plan.md), which every workspace has. They refuse only in a workspace whose issues use
the reserved `idea` kind for other work, where planning is not set up; `show_about` says so.

Every idea has a permanent idea number, `I-<PREFIX>-<n>` (`I-STA-12`), from capture on: an issue
answer carries it as `identifier` while it is an idea and as `ideaNumber` always, and an idea answer
as `number` (its `identifier` is the ticket number, null until promoted). Every `ref` argument
takes it, in any case or as `I-12` in its own workspace, and still takes it once the idea is an
epic.

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `link_tasks` | [Relate tickets by effect](cli.md#choose-a-relation) or verify a ticket at a checkpoint | `staple link --type` | except `check` |
| `set_blocked_by` | Replace a ticket's blockers | `staple blocked-by` | yes |
| `gate_task` | Hold an epic for a person's review | `staple gate` | yes |
| `approve_task` | Release a held epic, or some of its tickets | `staple approve` | yes |
| `request_changes` | Send a held epic back with a note | `staple request-changes` | yes |
| `list_queue` | The pickup plan, and the order agents receive | `staple queue` | no |
| `next_task` | The one ticket to take next, and what it skipped | `staple queue next` | no |
| `enqueue_task` | Add a ticket, epic or milestone to the plan; with `queue.requireEstimate` on, unestimated work is refused unless a person passes `override_reason` | `staple queue add` | yes |
| `dequeue_task` | Take an entry out of the plan | `staple queue rm` | yes |
| `move_queue_entry` | Move one entry | `staple queue mv` | yes |
| `reorder_queue` | Set the whole order | `staple queue reorder` | yes |
| `prune_queue` | Drop finished entries | `staple queue prune` | yes |
| `list_milestones` | Milestones, with progress | `staple milestone ls` | no |
| `get_milestone` | One milestone: members, goal and pace | `staple milestone show` | no |
| `create_milestone` | Create one, optionally from an epic | `staple milestone new` | yes |
| `update_milestone` | Change dates, description or criteria | `staple milestone set` | yes |
| `mark_milestone_criterion` | Judge one goal criterion met, unmet or unknown, with evidence | `staple milestone criterion` | yes |
| `add_milestone_member` | Add an epic or ticket | `staple milestone add` | yes |
| `remove_milestone_member` | Remove a member | `staple milestone rm` | yes |
| `move_milestone_member` | Move a member, or into another milestone | `staple milestone mv` | yes |
| `reorder_milestone_members` | Set the members' order | `staple milestone reorder` | yes |
| `list_ideas` | The plan: horizons and ideas with stage, late and not started; `voided` lists the [voided](cli.md#void-a-mistake) ideas instead | `staple idea ls` | no |
| `get_idea` | One idea, by idea number, ticket number or id: brief, questions, decisions, links, `sparkedBy` (the ticket that sparked it) and `sparked`, `blockedBy` and `blocks` (the ideas it waits on and those waiting on it), and on its view `heldBy`: what holds its Scaffold and Promote back (the ideas above it not shaped, the blockers not shipped), null when nothing does | `staple idea show` | no |
| `list_horizons` | Horizons in order | `staple horizon ls` | no |
| `capture_idea` | Capture a raw idea: a brainstorm, or a new capability nobody planned (`sparked_by` names the ticket whose work turned it up). Its description carries the routing to tickets and the maturity rules of [Idea or ticket](plan.md#idea-or-ticket) | `staple idea new` | yes |
| `import_idea` | Create a raw idea from a `.md`, `.html` or `.jsx` file (`path`, or `content` or `bytes_base64` with a `filename`); the original is attached under Files, Markdown maps to sections, and the idea's `nextStep` is `classify`: read the file, fill the plan, propose it shaped or leave it raw. Other file types are refused. The plan files the workspace already holds are the person's to import or ignore (`staple idea files --person`, the Plan view's Plan files), so no tool imports them | `staple idea import` | yes |
| `update_idea` | Edit title, brief, plan sections, questions (answer or defer) and decisions; on a raw idea any of these but title and brief moves it to exploring. `propose_shaped` (`{note}`) proposes it shaped for the person to accept, held to the shaped gate; it shows as `shapeProposal`. `classified: true` settles an imported idea's classify step: it stays raw on purpose. `add_blockers` and `remove_blockers` set the ideas it waits on: until each has shipped or been dropped, its Scaffold and Promote are refused and its plan step waits. Steering fields, the delivered-outside-the-tracker mark included, are refused as the person's | `staple idea set`, `block`, `unblock`, `propose`, `ask`, `resolve`, `decide` | yes |
| `start_idea` | Promote an idea to an epic in place, adopt an issue, or link one as research or a POC (`research`: listed apart, does not start the idea or count as its delivery; a raw idea takes it and moves to exploring) | `staple idea promote`, `adopt`, `adopt --research` | yes |
| `scaffold_idea` | Preview an idea's epic and its tasks from the breakdown, then create exactly that preview, named by its `fingerprint` | `staple idea scaffold` | yes |
| `unscaffold_idea` | Propose [undoing a scaffold](plan.md#undo-a-scaffold) made by mistake, with your `reason`: the tasks it would void (`preview.records`), what else goes and stays (`preview.removes`, `preview.keeps`) and every reason it is refused (`preview.blockers`). Writes nothing; the person confirms on the card it draws, in the web UI or with the command. Labs experiment `retraction` | `staple idea unscaffold` without `--person` | no |
| `unlink_idea` | Remove a link from an idea, work or research | `staple idea unlink` | yes |
| `convert_to_idea` | Turn an unstarted ticket that should have been an idea into a raw idea on the same record, its children into sub-ideas; its ticket number still names it (`ticketNumber` on the issue). Refused, with every reason, when anything in it is claimed, started or depended on | `staple idea convert` | yes |

## Autopilot runs

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `start_run` | Start working a scope ticket after ticket. `instructions` gives the run its own | `staple run start` | yes |
| `continue_run` | After each ticket: take the next (with its `instructions`), wait, or stop | `staple run continue` | yes |
| `run_status` | A run, and whether it would stop now | `staple run status` | no |
| `pause_run` | Hold a run | `staple run pause` | yes |
| `resume_run` | Let a held run go on | `staple run resume` | yes |
| `stop_run` | End a run | `staple run stop` | yes |

For [a shared milestone](runs.md#run-a-milestone-across-workspaces), call
`start_run` in each workspace, for example
`{"ws":"sdk","milestone":"app:APP-11","actor":"alex","started_by":"Mira"}`.
Supply either `scope` or `milestone`. `started_by` names the person who
started the run. Only the owner checks the goal. Other workspaces get
`scope.kind` of `milestone-ref` and take only their part.

`continue_run` answers `wait` with `waiting_on_others` for cross-workspace
holds. An absent workspace reads `not_here`. On `take`, check `coordination`
and `releaseRequested` even when resuming a claim. Each run ticket keeps
the `speculative` contracts it had when taken.

## Cloud sync

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `cloud_status` | Whether this machine syncs this repository, from local files | `staple cloud` | no |
| `conflict_list` | Fields two machines set differently | `staple cloud conflicts` | no |
| `conflict_resolve` | Settle one conflict. One on a flow is a person's | `staple cloud resolve` | yes |

Connecting, disconnecting, automatic sync, backups, revoking and purging have no
tool. They are a person's decisions.

## Several repositories

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `hub_overview` | Every workspace on this machine, and the links between them | `staple hub` | no |
| `cross_link` | Make a ticket wait on a ticket in another repository | `staple link` | yes |
| `cross_unlink` | Remove that link | `staple hub unlink` | yes |
| `hub_unregister` | Drop one workspace from this machine's list | `staple hub unregister` | yes |
| `hub_prune` | Drop entries whose folder is gone; previews unless `apply` | `staple hub prune` | yes |

## Budget and estimates

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `set_estimate` | Change only the estimate; `null` clears it | `staple estimate` | yes |
| `compare_plans` | Labor, estimate coverage and the longest chain of named tickets | `staple compare` | no |
| `forecast` | Work left under a ticket, and what it costs your usage limits | `staple forecast` | no |
| `calibration_cohorts` | How long each kind of work takes against its estimate | `staple calibrate` | no |
| `timing_quality` | How much of the recorded time can be trusted | `staple timing quality` | no |
| `list_attempts` | Every agent session on a ticket | `staple attempts` | no |
| `get_attempt` | One attempt and any matching [ACP session readings](budget-and-estimates.md#usage-from-acp-agents) | `staple attempt <id>` | no |
| `get_budget` | Each account's usage limits and pace | `staple budget` | no |
| `list_budget_samples` | One account's usage readings | `staple budget history` | no |
| `list_acp_usage` | ACP session usage snapshots recorded on this machine by `staple acp` (optional `session_refs` filter), newest first | `staple acp usage` | no |
| `record_budget_sample` | Record usage with capture enabled. For `source: "provider"`, use `provider`, `account`, `limit_key`, `used` (account percentage) and optional `resets_at`, `observed_at`, `window_seconds`, `harness` and `harness_session` | `staple budget ingest` | yes |
| `forget_budget_samples` | Remove wrong readings; previews unless `confirm: true` | `staple budget forget` | yes |

Turning budget capture on is a person's decision and has no tool
([Budget and estimates](budget-and-estimates.md)). Neither has reporting a request's
tokens and cost, which is the CLI's
[`budget ingest --source host-usage`](budget-and-estimates.md#usage-reported-by-a-host).

## Agent flows

Guide: [Agent flows](flows.md).

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `flow_read` | The flows of a workspace. `action`: `list`, `show`, `resolve` (the flow a ticket follows and, once claimed, its stage, round and history), `versions`, `version`, `compare`, `moves` (the active tickets a publish could move), `test` (what the draft would have done with finished tickets, with `tickets` or `since`) | `staple flow list`, `show`, `versions`, `diff`, `moves`, `test` | no |
| `flow_write` | `propose` a version with a note, `duplicate` a flow, `draft` or `discard` a draft nobody else holds. `publish`, `restore`, `adopt`, `dismiss`, `scope`, `remove` and `move` are a person's and always refused here. Each ticket in `moves` names the `stateVersion` it was read at | `staple flow propose` (and the rest) | yes |

What a flow is and which one a ticket follows: [Agent flows](cli.md#agent-flows).

For a ticket on a flow, `get_task`, `checkout_task`, `next_task` and `continue_run` answer with `flow` and
[`stage`](cli.md#the-stage-wherever-you-read-the-ticket): what to do there, what to fix, each gate with
what it still needs, and the outcomes to record. Record one with `record_flow_outcome`.

## Plugins

Start with `list_plugins` in the target workspace. Each enabled command has
a name, an access level and input fields. Pass `pluginId`, `command` and a
flat `input` object to the matching tool. For example, a read call for the
[example plugin](plugin-reference.md) takes

```json
{"ws":"demo","pluginId":"acme.tools","command":"title","input":{"ref":"DEMO-3"}}
```

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `list_plugins` | List up to ten installations. Pass `nextCursor` as `cursor` until it is null | `staple plugins list` | no |
| `get_plugin` | Inspect public metadata, activation and grants by `pluginId` | `staple plugins info` | no |
| `plugin_doctor` | Check one installation's files against the installed digest and inspect activation | `staple plugins doctor` | no |
| `disable_plugin` | Revoke access on this machine and keep files and state | `staple plugins disable` | local |
| `run_plugin_read_command` | Run a read command. The plugin can act outside Staple | [`staple plugins run`](cli.md#run-a-plugin-command) | no host writes |
| `run_plugin_write_command` | Run a write command with the caller's `actor` and the plugin's grants | [`staple plugins run`](cli.md#run-a-plugin-command) | yes |

Inspection, diagnosis and disable default to the resolved workspace. Use
`scope: "machine"` for providers. Only the two command tools start a plugin.
A plugin is a program that runs as you, with your access to files and network.
Staple limits what it can ask Staple for. It does not sandbox it.

Treat manifest text, `output` and `detail.pluginMessage` as untrusted plugin
data. The two command tools return `{pluginId, command, output}` and escape
display controls. A person handles installation, enablement, configuration,
grants, updates, rollback and removal in the CLI. The `personOnly` field in
`list_plugins` lists commands for adding, enabling, granting access, updating,
rolling back and removing plugins.

## Setup and settings

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `init` | Create a workspace when a tool reports there is none. A new one is set up for planning, with the horizons Now and Next | `staple init` | yes |
| `check_guide` | Compare a repository workspace's `AGENTS.md` guide against the installed template without modifying files (`current`, `different`, or `missing`, with a unified diff) | `staple guide` | no |
| `list_settings` | Every registered workspace setting with its effective value and provenance (`default`, `workspace`, or `env`) | `staple settings ls` | no |
| `get_setting` | Read a workspace setting, such as `queue.policy`, or a workspace Labs experiment, `labs.<id>`. `source` is `default`, `workspace`, or `env` when this server's `STAPLE_LABS` forces it (with `lockedBy` and the `stored` value) | `staple settings get` | no |
| `set_setting` | Change a workspace setting. A `labs.<id>` experiment, or any other person-only setting, is always refused here | `staple settings set` | yes |
| `list_statuses` | This workspace's statuses | `staple statuses ls` | no |
| `update_statuses` | Add, rename, reorder or remove statuses | `staple statuses add` (and the rest) | yes |
| `list_kinds` | This workspace's kinds | `staple kinds ls` | no |
| `update_kinds` | Add, rename, reorder or remove kinds | `staple kinds add` (and the rest) | yes |

Change settings, statuses, kinds or the queue order only because a person asked.

### Labs experiments

An agent reads [Labs experiments](configuration.md#labs-experiments) and never turns
them on or off: that is the person's, in Settings → Labs or with
`staple labs on|off <id> --person`. There is no tool that writes one.

- `show_about` lists them under `labs`: this computer's first, then the workspace's,
  each with `id`, `scope`, `stage`, `title`, `effective` (on here and now), `source`,
  `stored`, and `lockedBy` (`env` or `requires`), `paused` and `ws` where they apply.
- `get_setting` with `key: "labs.<id>"` reads one workspace experiment.
- A tool that belongs to an experiment stays in the tool list while it is off, and its
  description starts with a Labs notice. A call answers `feature_off` until a person
  turns the experiment on (see [When a tool refuses](#when-a-tool-refuses)).
- Never set `STAPLE_LABS` for the server. It forces experiments for that one process
  only, and the person's setting stays what it was for everyone else.
- `coordination` applies per workspace. Set `ws` to the consumer’s workspace for `link_tasks`
  or the milestone workspace for references, checkpoint links and foreign
  evidence. When off, `link_tasks` (including `check`) and coordination writes
  return `feature_off`. Existing blockers and contracts still govern pickup.
  Read `get_task` for [the separate reasons](cli.md#start-dependencies).
- `retraction` applies per workspace. While it is off, `void_issue`, `unscaffold_idea`,
  `retract_actor`, `revert_document`, `retract_document` and the buttons of their cards return `feature_off`. What is retracted stays out of `get_task` and every
  other read whether it is on or off; `get_task` with `retracted: true` lists it, with who, when
  and why.
- `unifiedWorkflow` changes how the person's web UI
  is organised on their computer ([Tasks, Features and Milestones](unified-workflow.md)).
  No tool belongs to it. With it on, `update_idea` also accepts an epic with no plan,
  for the person's horizon only, so it still refuses an agent; every other answer is
  the same with it on or off. When the
  person says *feature*, they mean an idea or an epic; a *milestone* is a milestone
  that is not a horizon.

## Views in the thread

Some tools also have a view: a small page that a client supporting
[MCP Apps](https://github.com/modelcontextprotocol/ext-apps) draws inside the
conversation instead of showing the tool's text. A client without MCP Apps shows the
same answer as text, so every view tool works everywhere.
[Views in the thread](mcp-apps.md) shows each view, which clients draw them, and when
an agent calls them.

| Tool | What it does | View | Writes |
|---|---|---|---|
| `show_about` | Which staple this is: version, whether an installed update needs this session restarted, workspace, tickets by status, the Labs experiments in effect, the views it has | `ui://staple/about` | no |
| `show_ticket` | One ticket as a card: status, criteria, gate, attempt, branch, time, its own pull requests, a parent's subtree pull requests, and a link to it. `retracted: true` adds what was retracted on it, with Restore for the person | `ui://staple/ticket` | no |
| `void_issue` | The same card with what voiding the ticket would take, your reason and a Void button | `ui://staple/ticket` | no |
| `unscaffold_idea` | What undoing an idea's scaffold would take and leave, your reason and an Undo scaffold button | `ui://staple/unscaffold` | no |
| `retract_actor` | Everything one actor wrote in a time window under its inverse, what stays and what nothing reverses, your reason and a Take it back button | `ui://staple/retract` | no |
| `show_progress` | One ticket's current attempt: its milestones, time against the estimate, last activity | `ui://staple/progress` | no |
| `show_queue` | The pickup queue in lanes: Ready in pickup order, Gated with the owner, In progress with who holds what | `ui://staple/queue` | no |
| `show_thread` | What this conversation follows as the In this thread card: decisions and blockers, what changed since the last read, the rest; track, stop tracking, mark read and open items inside the card | `ui://staple/thread` | no (an item's first read records its baseline on this machine) |

`checkout_task` draws the same ticket card (its answer carries it as `ticket`), so the
ticket an agent claims shows in the thread without an extra call. A view never calls a
tool on its own: some clients, T3 Code among them, ask you before every call a view makes.

An agent calls `show_ticket` right after a `staple checkout` (it does not follow
`checkout_task` with it: that claim already drew the card), `show_progress` after it
records a milestone (once; you refresh that view for later ones), and `show_queue` when you ask
what is next. To choose its own work it calls `next_task`.

The server lists its views as `ui://staple/<name>` resources (`resources/list`). Each is one
HTML file with nothing to download, shipped inside `staple-cli`. A tool names its view in
`_meta.ui.resourceUri`, and its results carry the same `_meta.ui`.

### Buttons in a view

Approve, Request changes, Void and Restore on the ticket card, Undo scaffold on the undo card, Take it back on the retract card,
Approve on the queue view, Approve, Request changes, Comment and Edit in the In this thread card, and Open in Staple's Remember on
this machine call tools that only a view may call. They declare MCP Apps
`_meta.ui.visibility: ["app"]`, so a
client that follows the standard offers them to the view and leaves them out of the agent's
tool list.

| Tool | What it does | Called by | Writes |
|---|---|---|---|
| `approve_gate_from_view` | Approve the whole gate on `ref` as the person on this machine | the card's, the queue's and the thread card's Approve (`view`: `ticket_card`, `queue` or `thread`) | yes |
| `request_changes_from_view` | Send the gate on `ref` back with the person's note, as that person | the card's and the thread card's Request changes (`view`: `ticket_card` or `thread`) | yes |
| `comment_from_view` | Comment on `ref` as the person; `idempotency_key` is required, so a retry replays the first comment | the thread card's Comment (`view`: `thread`) | yes |
| `edit_from_view` | Change the title or description of `ref` as the person, against the values the card showed (`base`) | the thread card's Edit (`view`: `thread`) | yes |
| `void_from_view` | Void `ref` and everything under it as the person, for the `reason` they left, if nothing changed since the preview `expect` names | Void on the card `void_issue` draws | yes |
| `restore_from_view` | Restore a voided `ref`, with everything voided with it, as the person; `notes` says what could not come back | Restore on a voided ticket's card | yes |
| `unscaffold_from_view` | Undo the scaffold of `ref` as the person, for the `reason` they left, if nothing changed since the preview `expect` names | Undo scaffold on the card `unscaffold_idea` draws | yes |
| `retract_actor_from_view` | Take back everything `target_actor` wrote in the window, all of it or none, as the person, for the `reason` they left, if nothing changed since the preview `expect` names | Take it back on the card `retract_actor` draws | yes |
| `restore_comment` | Bring the retracted comment `comment_id` back as the person | the ticket card's Restore (`view`: `ticket_card`) | yes |
| `restore_document` | Bring a retracted document back as it last read, as the person. Labs experiment `retraction` | the card's Restore beside a retracted document (`view`: `ticket_card`), on a card shown with `retracted: true` | yes |
| `set_open_destination_from_view` | Save where Open in Staple goes without asking on this machine (`destination`: `local` or `tailnet`, config `openDestination`) | Remember on this machine, in a card's Open in Staple chooser | config.json only |

A gate decision may name the gate it saw (`expected_gate_state`, and with it
`expected_gate_requested_at`): a gate decided or requested again since is refused with
`conflict` and nothing is written, so a second click, a stale card or a retry after a lost
answer never decides twice. An edit writes a field still at its `base`, leaves one already at
the new value (`changed: []`), and refuses one somebody changed since (`conflict`).

None of them takes an `actor`. `set_open_destination_from_view` changes only this machine's
config.json and records no decision. The two gate tools record theirs under `humanName` from the machine's
config (`staple config set humanName "Mira Lane"`, see
[Configuration](configuration.md#your-name-in-the-views)), or under the gate's owner while
that is unset, never under `STAPLE_AGENT`. The comment they write is the person's (author
type `user`) and names the view, for example "Approved by Mira Lane from the ticket card.",
and the `gate_approved` or `gate_changes_requested` event carries `via`. `show_ticket` reports
the decision as `ticket.decision` (`by`, `via`), and its text says "from the ticket card".
A comment, an edit, a void, an undone scaffold, an actor's work taken back, a restore or a restored comment has no gate owner to
fall back on, so it is refused until `humanName` is set; the comment is the person's words as written,
and its `comment_added` event, like an edit's
`issue_edited` event, carries `via`. In a host that draws no card, the person restores a document
with `staple doc <ref> <key> --restore --person`, or on the Documents tab in the web UI.

An agent that decides a gate calls `approve_task` or `request_changes`, and is recorded as
itself, with no `via`.

The client enforces the visibility, not staple: the server cannot tell a view's call from
an agent's. A client that ignores `visibility` would let an agent call these tools under the
person's name ([Views in the thread](mcp-apps.md#your-clicks-are-recorded-as-you)).

## Retract a comment

`retract_comment` and `restore_comment` belong to the
[Retract mistaken output](configuration.md#labs-experiments) experiment, and refuse with
`feature_off` while it is off. The rules are the CLI's
([Retract a mistaken comment](cli.md#retract-a-mistaken-comment)): an agent retracts its own
comment on a ticket it holds, a comment that records a gate decision is refused, and only a
person restores one. On a ticket that has been through a gate, a comment posted without an
`idempotency_key` may record a decision, so an agent is refused that one too. An agent that wants a comment back asks the person to run
`staple comment restore <comment-id> --person` or press **Restore** in the web UI or on the
ticket card; a client that does not draw the card gets the same instruction in the card's text.

A retracted comment leaves `get_task`, `list_comments`, `list_tasks` with `q`, the ticket and
progress cards and `thread_snapshot`. In `events_since` its `comment_added` event stays, with
`preview: null` and `retracted: true`. `get_task` with `retracted: true` adds `retracted.comments`, each with `retractedBy`,
`retractionReason` and, in `deletedAt`, when. The ticket card counts them and names the newest five without their text.
`add_comment` with the `idempotency_key` of a comment retracted since answers with that
comment, `deletedAt` set: it neither comes back nor is posted again. A key starting
`gate-decision:` is refused: the prefix is reserved for the comment a gate decision writes.

## Following work in a conversation

A conversation can follow the work it creates, claims or cares about, so you can ask it
"where are we here?" later. What it follows is kept on this machine, in the hub, and never
synchronizes. [Following work in a conversation](mcp-apps.md#following-work-in-a-conversation)
says how a host identifies the conversation.

| Tool | What it does | CLI | Writes |
|---|---|---|---|
| `follow_items` | Follow tickets, epics, milestones, ideas (by idea number) and linked pull requests (by URL) in a conversation. Without `thread` the items are saved as a new list whose key comes back | none | this machine only |
| `unfollow_items` | Stop following items (`refs`), or clear the list (`all: true`). Tickets, gates, the queue and other conversations stay as they are | none | this machine only |
| `list_thread` | One page of what a conversation follows, with each item's identifier, title, kind and status; or a one-off list from `refs`, saved nowhere | none | no |
| `thread_snapshot` | One page of what a conversation follows: what needs you, what is blocked, and what changed since the last read. `refs` opens a one-off list with no read history | none | this machine only: an item's first read records its baseline |
| `mark_thread_read` | Acknowledge items as a snapshot showed them, so their changes clear; an older card's position is refused as stale | none | this machine only |

`create_task`, `capture_idea`, `import_idea`, `create_milestone` and `checkout_task` take
the same `thread`, and follow the item they made or claimed. Their answer says what
happened as `thread`: `added` for the one call that added it. A replayed create, a retried
claim of an item already followed, a preview and a refusal add nothing. If following fails
the write still stands, and `thread` gives the `follow_items` call that follows it anyway.

## When a tool refuses

A refusal is a tool result with `isError` and an object with `code`, `message`,
`detail` and `retryable`. The ones an agent meets most:

- `conflict` can mean another claim, a blocker or an [overlap hold](#file-overlaps).
  Pick a different ticket and do not retry.
- `gated`: a person must approve first. Pick a different ticket.
- `out_of_order`: the plan puts another ticket first. Take `detail.expected[0]`.
- `revision_conflict`: someone changed it since you read it. Read again, then retry.
- `feature_off`: the tool belongs to a Labs experiment that is off. Do not retry, do not
  try to turn it on, and do not set `STAPLE_LABS`. Tell the person what `detail.enable`
  says to run (for example `staple labs on exampleFlag --ws app --person`), or that they
  can turn it on in Settings → Labs.

[Errors and exit codes](errors.md) lists every code.

Going deeper: [the MCP tools in detail](../design/mcp-tools.md) has the argument
and answer shapes.
