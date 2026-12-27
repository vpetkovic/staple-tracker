# Agent flows

The contract behind flows, for people working on staple. The user guide is
[docs/flows.md](../docs/flows.md), the commands are in [docs/cli.md](../docs/cli.md#agent-flows), and
what travels between devices is in [sync.md](sync.md#flows).

A **flow** is the process an agent follows on a ticket: stages, the gates to leave each one, and
outcomes that lead from one to the next. A person publishes it as a **version**. A ticket is pinned to
a version at its first start, and only an outcome or a person takes it from stage to stage.

Six rules hold everywhere on this page.

- **No flow, no change.** A workspace with no flow of its own writes no flow row and no new key in any
  synced payload, and answers no `flow` or `stage` when a ticket is read. A row draws no cue unless a person sets
  `flows.rowCue` to `every`. Staple's own flow is a description that nothing executes.
- **Staple is not an orchestrator.** A flow instructs whoever claims the ticket and refuses what does
  not meet its gates. It starts no session, picks no provider, watches no host and merges nothing.
- **A version never changes.** Its id is the hash of its text, and a ticket is pinned to that id.
- **A verdict keeps its evidence.** Each outcome stores the gates with the facts they were judged from,
  so any device gives the same verdict later.
- **What cannot be told is not a pass.** It is `unverifiable`, and only `met` opens a gate.
- **What agents follow is a person's.** An agent drafts and proposes. It never publishes, moves a ticket
  or changes a `flows.*` setting.

"Stage" is a flow's word. A parent's gate (`awaiting_approval`, `gate_task`, `approve_task`) is another
mechanism, described in [semantics.md](semantics.md), and so are the coordination blocks behind
`staple gate check` ([docs/milestones.md](../docs/milestones.md#coordination-flow-gates)), which three
of a flow's gates ask.

## Where it lives

| Module | What it decides |
|---|---|
| `src/core/flows/` | The model with no database in it: `model.ts`, the block registry (`registry.ts`), the gates' evaluators (`gates.ts`), conditions, independence, the stored form, validation, version ids and Staple's own flow. All of it but `version-id.ts` is free of Node, so the web UI imports it as it stands |
| `flow-records.ts`, `flow-store.ts` | The rows: the only reader and the only writer of the flow tables. Each write is one row and its operation |
| `flow-actions.ts` | What a person or an agent does to a flow: the one service behind `staple flow`, `flow_read`, `flow_write` and `/api/flow…` |
| `flow-resolution.ts` | Which flow a ticket follows |
| `ticket-flow.ts` | How a ticket gets on a flow, what else happens to it there and how its place reads |
| `flow-moves.ts` | A person moving tickets to another version |
| `flow-evidence-store.ts`, `flow-evidence.ts` | Reviews, checks and answers to findings, with the session that wrote each |
| `stage-gates.ts`, `flow-floor.ts` | Judging the gates of a ticket's stage, the workspace's floor included |
| `flow-outcomes.ts` | Recording an outcome: who may, what holds it, where it leads |
| `flow-guard.ts` | The one place a status meets a flow |
| `flow-stage-block.ts` | The stage as every agent surface carries it |
| `flow-tickets.ts`, `flow-rows.ts`, `flow-attention.ts` | The Flows page, the row's cue and the Inbox rows |
| `flow-replay.ts`, `flow-test.ts` | Testing a draft against finished tickets |
| `cloud/flow-fold.ts`, `cloud/apply-flows.ts` | Applying flow rows from another device |

## The model

A flow has a name, three settings (`roundCap`, 3 by default and 1 to 20; `escalationOwner`; `merge`,
`person` or `agent-when-gates-pass`) and a list of stages. A stage has an id, a name, a kind, settings,
gates and outcomes. An outcome has a kind, a target stage and conditions. Every block is a `kind` and the
`fields` that kind describes.

**The registry is the only list of kinds.** The stored form, validation, the editor's palette and
inspector, the gates and the settings all ask it, so a new block is one entry in `registry.ts`. The
registry is this build's own: plugins add nothing to it. Ids and field keys are written into versions,
so they are never renamed or used again. A changed meaning is a new kind.

| Stage kind | Who acts | Notes |
|---|---|---|
| `start` | nobody | Where a claim enters. One per flow. Its paths can carry conditions |
| `agent` | the holder | Instructions and a suggested agent |
| `check` | the holder | A command to run |
| `review` | the holder | One or more reviewers, each with an independence and optional conditions. One of them has to be without conditions |
| `person` | a person | Puts the ticket in the workspace's first status of the review category, held by nobody. `owner` names who decides |
| `end` | nobody | Finishes the ticket as done or cancelled |

| Outcome | At | Line | Begins a round |
|---|---|---|---|
| `pass` | every stage but an end | forward | no |
| `merged` | `agent`, `check`, `review`, `person` | forward | no |
| `changes`, `fail` | `agent`, `check`, `review` | back | yes |
| `send_back` | `person` | back | yes |
| `needs_info`, `escalate` | `agent`, `check`, `review` | exit | no |

`name` gives an outcome another word, and `countsRound` overrides the last column. The line is more than a
drawing: a forward outcome says the stage's work is done, and that is what the gates hold.

A condition asks for the task type (`kind`), a label (`label`), the value of a `prefix:value` label
(`label-value`) or the priority (`priority`). All the conditions of a path must hold. Only `risk:` labels
have an order, so only they take *at least* and *at most*.

The gates are listed for users in [The gates of a stage](../docs/cli.md#the-gates-of-a-stage).
`worklog-current` is mandatory at `agent`, `check` and `review`.

**Validation** (`validate.ts`) is pure and gives problems in the order the diagram reads. A draft is saved
with problems, and publishing refuses them. It refuses, among others, a stage nothing leads to or that
leads to no end, a path an earlier one always takes, a last path with conditions, a person stage in a
workspace with no status in the review category, a stage below the gate floor, and a round cap a ticket
could reach with nobody to wait on.

### Staple's own flow

`staple-default` (`staple-default.ts`) describes today's protocol so it can be drawn and copied. It has
`executes: "legacy"`, is not a row, and is read-only: every write to it is refused with the command that
duplicates it. A ticket that follows it has no flow state. A copy drops `executes` and is an ordinary flow.

A copy of it takes `flows.defaultsForNew`. Its reviewers are then independent by session unless the setting
says otherwise, and unless they are `none` its review stage gets the `independent-review` gate. Without that
gate the independence would be asked for and never judged. A person who makes the copy is its escalation
owner when the setting names nobody.

## Versions

**The stored form is text.** `stored-form.ts` writes canonical JSON: sorted keys, no optional whitespace,
stage and outcome order kept, `schema: 1`. Everything moves and stores that text. A block this build does
not know is kept as its bytes, shown read-only and refused at publishing. A text of a newer schema is held
whole. A text of an older one is migrated as it is read, which changes neither the text nor its id.

**The id is the content.** `fv_` and the SHA-256 of the text. Two devices that publish the same text have
the same version. A pin names this id and never the number. The number is the version's place among its
flow's versions, for people to read, and it can move when another device's versions arrive.

| Row | What it is | Changes |
|---|---|---|
| `flows` | One flow: its scope, its one draft, `headVersionId` (the version in effect), `retiredAt` | yes |
| `flow_versions` | One published text of one flow | never |
| `flow_publications` | One time a version was put in effect: by whom, when and why | never |
| `flow_proposals` | A version somebody suggests | its `decision`, once |

A version and a publication are two rows because a flow can go back to a version it had. The text is the
same row then, and the new publication says who put it in effect this time.

**A draft** is one per flow. Nobody follows it. A save names the `revision` it was made from, a hash of the
head and the draft, and a stale one is refused with `revision_conflict`. An agent cannot write over a
person's draft or another agent's. A draft also names the version it was begun from. When a newer version is
published, the draft is stale and is not published until it is saved again on the version in effect. The
editor does that explicitly: the draft's own changes go on top of the newer version, and a stage both
changed is flagged (`flow-merge.ts`). A stage the newer version removed and the draft changed is kept as a new
one, with an id of its own.

**A proposal** waits beside the draft, any number of them. A person publishes it as it stands, adopts it into
the draft or dismisses it. One made from a version since replaced has to be adopted first.

**Publishing** adds the version and its publication, moves the head, places the flow if a scope was given,
and moves the tickets that were named, in one mutation. If one ticket moved since it was listed, nothing is
published.

**Stage ids carry a ticket across versions**, so an id is never used again for another stage. Otherwise a
ticket left at a removed stage would be taken for one at the new stage. The editor gives a new stage an id that
no version, draft or proposal of the flow ever had. The core holds every surface to it (`assertNoStageReused`):
saving a draft, proposing, adopting and publishing refuse a stage with the id of one a published version had and
a later one removed. Only a person's `restore` brings such a stage back, as the stage it was, and the draft
keeps the version it came from in `restored`.

**Removing** a flow retires it. Its versions stay for the tickets pinned to them, its waiting proposals are
dismissed, and the settings that named it are cleared.

## Which flow a ticket follows

Nearest first: the ticket, its ancestors, its effective milestone, its task type (`flows.byKind`), the
workspace (`flows.default`), Staple's own. The walk over the ticket, its ancestors and its milestone is the
one instruction documents take (`instructions.ts`). Ideas, milestones and horizons hold work and follow no flow.

A voided ticket follows none, and a flow set on something voided reaches nobody.

Only a published version answers. A place that names a flow without one, as two devices working apart can
leave, is passed over and reported under `ignored`. Flows that a nearer one hides are reported under
`shadowed`. Two flows set on one issue by two devices both stay, and the one created first is followed.

## A ticket on a flow

Seven columns on `issues` hold a ticket's place: `flow_id`, `flow_version_id`, `flow_stage`, `flow_round`,
`flow_cap_extra`, `flow_state_version` and `flow_status`. All are null on a ticket that is on no flow.
`flow_state_version` rises with every write to the place, and an outcome judged at an earlier one is refused.
`flow_status` is the status the ticket had as it reached the place, so two devices that disagree choose
between two whole pairs.

`flow_stage_entries` is the history: one append-only line for each thing that happened.
[sync.md](sync.md#flows) has the kinds of line and their `detail`.

| What happens | What becomes of the place |
|---|---|
| Its first start, by a claim or a status in the active or review category | Pinned to the version in effect, at the first path out of the start that it meets, round 1 |
| Its first stage is a person's | The same, but nobody holds it: the ticket waits in the review category at once |
| It was started before the flow applied | On no flow, through any release, reopening or new claim, until a person moves it |
| An outcome | The stage the path leads to, and the next round if the outcome begins one |
| A new version, another parent, task type or scope | Unchanged. Reads carry `flowChanged` when another flow applies now |
| A release, a takeover, a block, a cancel | Unchanged, with a line in the history |
| A person's move | The new version, at the same stage when it has that id, else at the one the person names. The holder reads `flowMoved` |
| Reopened after its end | Back at the last stage an agent worked, or at the person's stage when reopened for review |
| Finished | Unchanged for good. A finished ticket is never moved |

A ticket on a flow does not take its status from the tickets under it, and takes no parent gate. A move goes
to a newer version of the ticket's flow, or to a version of the flow that would apply to it now.

### Voided tickets and retracted evidence

A voided ticket is hidden from what agents read ([semantics.md](semantics.md#voided-records)), and its place and
history with it. `onFlow(store, row)` answers for both, so every reader starts there, and a query over many
tickets filters with `visibleSql` (`visibility.ts`). None writes its own check. That leaves a voided ticket out of
the Flows page, the rows' cues, the Inbox, Analytics, the tickets a publish can move and a draft's test, the kept
results of earlier tests included. A ticket somebody claimed while another device voided it stays in sight.

Nothing is written to its flow. The place is there again when the ticket is restored. A flow whose scope is a
voided issue reads as retired for as long, on every device. A finding filed as a ticket that was voided since
names no ticket.

A retracted comment is no review and a retracted document is no plan, for a gate judged from then on. An outcome
already recorded keeps its snapshot.

## Leaving a stage

`recordOutcome` (`flow-outcomes.ts`) does this, and nothing else takes a ticket on.

1. **Find the paths** of that name and try them in order. The first whose conditions all hold is taken. A
   condition this build cannot read refuses, before any later path is tried.
2. **Ask who.** The holder at `agent`, `check` and `review`. A person at `person`.
3. **Judge the gates.** An outcome on the forward line, or one that finishes the ticket as done, is held to
   every gate of the stage, the floor's, and the outcome's own checks. Any other is held to the mandatory
   gates alone, because a failed check has no passing run to show. All of them are judged and kept either way.
4. **Count the round.** At the cap the ticket takes the stage's `escalate` path. With none it is blocked on the
   escalation owner. Only a person lifts that block. An outcome that finishes the ticket begins no round.
5. **Write** the place, the status, the note and the line of history in one mutation, judged again inside it.

`pass` and `merged` at a review also check `reviewers-pass`: the last verdict of each reviewer asked for is
`pass`. A review written apart from the work is only taken back by one written as far apart.

A refusal changes nothing on the ticket and is a line of its history, so every device counts the same
refusals. The same refusal again, with nothing changed since, is not a second line.

**Merging.** Only a person records `merged`, unless the flow's `merge` is `agent-when-gates-pass`. Then an
agent may, with every gate met, once the pull request on the ticket's branch reads as merged
(`pull-request-merged`). This is the one outcome an agent can record at a `person` stage. A stage that has the
gate `person-decision` still refuses it, since nobody decided. A run that merges this way is not stopped by the
main-line guard ([runs.md](runs.md)).

## Gates and their snapshots

Each evaluator in `gates.ts` has two halves. `read` takes the facts it needs as plain JSON. `judge` sees only
those facts. The outcome keeps every gate as `{gate, state, message, facts}`, so `judgeAgain` gives the same
verdict from the snapshot, on a device that never had the pull request and after the records behind it
changed. Nothing done to a record later changes what was decided.

- **The visit.** Reviews and checks count from when the ticket entered the stage, in this round. Which
  reviewers are asked for is fixed on that line too, so a label added afterwards removes none.
- **Pull requests** are read from this computer's copy, 10 minutes old at most. Recording an outcome reads the
  pull request again, once, when a gate needs it and the provider is connected. `checks-passing` asks every
  open pull request on the ticket's branch, on its head commit. With none open it reads the head commit of the
  newest one that was merged, whose finished checks do not go stale.
- **History that has not synced** makes whatever depends on the visit `unverifiable`. The line of every change
  of place carries the `stateVersion` it made, which is how a missing one is noticed.
- **The floor** (`flows.floor`) adds gates to every stage of a kind. Publishing refuses a version below it. A
  ticket already on one is held to it, and reads `floorChanged`.
- **A stage this build cannot read whole** has the gate `stage`, which is never met.

### Records and independence

`flow_records` holds reviews, checks and answers to findings, append-only. Anyone writes one, on any ticket.
A `review:` or `finding:` comment still reads as one, with no session. Each record is stamped with:

- `session`: the hashed session its harness reports. Codex's is the root session its sub-agents share, which
  `sharedSession` says.
- `process`: the hashed agent program it ran under (machine, pid and start time), found among this process's
  ancestors. It is not read on Windows.

`independence.ts` compares a review with everyone who worked the ticket where an agent builds or checks, in any
round.

1. The same session is the same agent.
2. Two sessions that are both shared (Codex) are two agents, even in one program.
3. The same process is the same agent, because a session id can change under it, as after `/clear` in Claude Code.
4. Otherwise both need a session and a process to be told apart. If either is missing, the answer is `unverified`.

An `unverified` review leaves the gate `unverifiable` while `flows.unverifiedSessions` is `refuse`. Under `allow`
it opens the gate, and the verdict is marked `unverified`. A reviewer can be asked to come from another
provider instead, which compares providers.

## One guard for every status

`flow-guard.ts` is the only place that decides what a status write means on a flow. `staple status`, `update`,
`done` and `cancel`, MCP `update_task` and the HTTP routes pass each one through `throughFlow`. A cancel of many
rows asks `assertFlowSilent`. The stop hook and `run drive` ask `flowSettles` what a run's ticket has to show.

| The write | The answer |
|---|---|
| By a person (`--person`, the web page) | Stands. The history says it was past the flow |
| To the review, done or cancelled category | Recorded as the one outcome that leads there, gates and all. With none or several, refused with the outcomes there are |
| That gives the ticket back or blocks it | Ends the claim and leaves the stage. Refused to an agent while the ticket waits on a person |
| On a ticket blocked at its round cap | Refused to an agent |
| To review or done, on a ticket its first claim will put on a flow | Refused: claim it first |
| On a ticket that neither is on a flow nor will be | None of the guard's business |

A new surface that writes a status calls `throughFlow`. One that writes the store directly would let an agent
past every gate.

## What readers are told

- **The stage block** (`stageBlock`) is put together once and carried unchanged by `show`, `checkout`,
  `queue next`, `run continue` and their MCP tools: instructions, what to fix, each gate, each outcome with its
  command and where it leads. Lists never carry it. The fields are in [docs/cli.md](../docs/cli.md).
- **The Inbox** has a row for each ticket at a person's stage or its round cap, and one for each waiting
  proposal. The key of the first names the entry into the stage, so a ticket that comes back is new.
- **The row's cue** follows `flows.rowCue`: `made` (flows of the workspace's own), `every` or `never`. It is
  one width at every stage and round, and shows no version.
- **Analytics** reads the replicated history alone, so every device draws the same figures. Its lens is
  described in [web-ui.md](web-ui.md).

## Testing a draft

`flow-test.ts` walks finished tickets through the draft (`flow-replay.ts`), through a connection that SQLite
opened read-only. A gate is judged from the facts its outcome kept, or from records that carry their own date.
Where neither says, it is *not testable*, which never counts as passing. A stage the ticket never came to is
taken to have sent it forward, and is marked *(assumed)*. It takes 200 tickets at most. The last results are
files of this computer (`<staple home>/flow-tests/`) and never sync.

## Between devices

Flows need sync protocol 7 and workspace migration 040. Deploy the Worker first: a client goes on syncing with an
older one until a flow, or a ticket's place in one, is queued, and then sends nothing until the service is upgraded.
The six entities, their fields, the fold rules and the conflicts are in [sync.md](sync.md#flows). In short:

- Versions, publications, stage lines and records are create-only. The same row twice is a no-op.
- A ticket's seven flow fields travel together and conflict as one field, `flow`, together with the status that
  came with the place. A person settles it.
- `flow_state_version` never goes back, on any device, a restore of a backup aside.
- A row names its flow and version by id and does not need them to have arrived.
- The Worker refuses a version whose id is not its text's hash.

## What a read costs

Tests pin the number of statements, so a change that adds a read has to say so.

| Read | Cost | Pinned by |
|---|---|---|
| `ls`, `inbox`, `list_tasks` | What it was before flows, whether or not tickets are on one | `flow-read-cost.test.ts` |
| `show`, `get_task`, on no flow | One statement more than before, for the ticket's records | `flow-read-cost.test.ts` |
| `show`, `get_task`, on a flow | A fixed number more, for the place and the stage | `flow-read-cost.test.ts` |
| Resolving, in a workspace with no flow | Two statements | `flow-resolution.test.ts` |
| The rows' cues | One beside the statuses with no flow, the same few for any number of tickets, none under `never` | `flow-rows.test.ts` |
| The Flows page's list, the Inbox rows, a draft's test | The same few for any number of tickets | `flow-tickets.test.ts`, `flow-attention-cost.test.ts`, `flow-replay.test.ts` |

## Trust

Flows stop accidents. They do not stop somebody who means to get past them.

- `--person` on the CLI is self-declared. It records the write under `machine.humanName`, and any process that
  can run the CLI can pass it. The web UI's routes take the page's word: `person: true`, or a status that names no
  agent, from whoever holds the server's token. MCP has no way to say it, so person-only actions are always refused there.
- A stamp is what the harness's environment reports. Anyone who can set a variable can change it.
- A check is recorded by the agent that says it ran it. `checks-passing` reads the provider.
- `flows.publishers` compares names. It narrows who may publish among people, and proves nothing about them.
- The `flows.*` settings are `personOnly` in the settings registry: MCP `set_setting` refuses them, and the CLI
  takes them with `--person`.

## Surfaces

| | Read | Write |
|---|---|---|
| CLI | `staple flow list`, `show`, `gates`, `versions`, `diff`, `moves`, `test` | `duplicate`, `draft`, `discard`, `propose`, `record`, `review`, `evidence`, `finding`; with `--person` also `publish`, `restore`, `adopt`, `dismiss`, `scope`, `remove`, `move`, `allow-round` |
| MCP | `flow_read`, `check_flow_gate`, `get_task` | `flow_write`, `record_flow_outcome`, `record_flow_evidence` |
| HTTP | `/api/flows`, `/api/flow`, `/api/flow/resolve`, `versions`, `version`, `compare`, `moves`, `test`, `tests`, `editor`, `tickets`, `trail`, `/api/flows/waiting`, `/api/flow-settings`, `/api/analytics/flows`, `/api/analytics/flows/tickets` | `/api/flow/write`, `/api/flow/record`, `/api/flow/allow-round` |

Events: `flow_changed` (an action on a flow), `flow_outcome`, `flow_round_allowed`, `flow_moved`, and
`review_recorded`, `evidence_recorded`, `finding_recorded` on the ticket. `flow_history_refused` says a device
gave up its own line for the one the log held first.

## Not built

- A person moving a ticket to any stage by hand. A move is between versions.
- Time limits on a stage.
- Moving finished tickets, or giving a flow's history to work done before it.
- A flow that spans workspaces.
- Reading changed files to decide a route. Conditions ask the ticket.
