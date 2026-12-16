# Working this repo with staple

This repo tracks its work in **staple**, a local-first tracker. The workspace is
`staple`; its tasks are identified `STA-1`, `STA-2`, …  State lives in
`.staple/staple.db` next to this file. Nothing here is optional politeness — the
protocol below is what makes an interrupted task resumable by whoever comes next.

Read this before you touch the repo. It takes a minute.

## Supported runtime and recovery

Use the installed `~/.local/bin/staple` for live work. It is deployed from this
repository's `master` and is the runtime whose schema is known to match the
live workspace. Do not run a checkout through `npx tsx` against the live database;
a branch can contain an unreleased migration. The old prototype checkout is
retired and its `.tasks/tasks.db` is not this workspace.

From this repository's main checkout, the default database is
`/Users/vpetkovic/VPDrive/Workshop/personal/projects/oss-libs/staple-tracker/.staple/staple.db`.
From a worktree, pass `--ws staple` (or that absolute path as `--db`), before or
after the command. Use `--json` for every live tracker read and write.

If the runtime and database disagree, run `~/.local/bin/staple doctor --ws staple --json`
from anywhere, worktrees included. Doctor is read-only.
Read the `schema` check's `data.database`, `data.running`, `data.selected`, and
`data.repair` fields. When `data.repair.command` is present, use that exact
command only after checking its named runtime understands the database schema.
An installed compatible runtime may direct you back to the launcher; a retained
compatible runtime may direct `staple install --rollback --yes`. If no local
runtime can open the database, doctor names the required schema and prints
`staple install --from <dir|tarball> --yes`; replace the placeholder with a
verified compatible payload. Do not run `doctor --fix --only schema`: schema
repair is an install choice, not a doctor fix.

## Planning

Every workspace has planning: ideas, horizons and the Plan view. It is set up the
first time the workspace is opened, and nobody turns it on or off. The plan, idea and
horizon tools are available; read their lifecycle actions and respect person-only
steering. Ideas keep their I-<PREFIX>-<n> numbers and are never tasks or pickup work.
Work that shipped outside the tracker is the person's mark (delivered outside the
tracker), never a placeholder ticket an agent files to make an idea read shipped.

In the rare workspace where issues use the reserved `idea` kind for other work,
planning is not set up and its commands and tools refuse; those issues are kept as
they are. Work there with ordinary tasks, milestones and the pickup queue.

### Idea or ticket

Decide what a new piece of work is before you file it. First match wins. The CLI column leaves out the leading `staple`.

| You have | File it as | MCP | CLI |
|---|---|---|---|
| What the findings rules fix here: something the ticket you hold needs to meet its criteria or outcome, a defect included | No new record: the fix goes in that ticket's branch and pull request | none | none |
| A defect, a review finding the findings rules file (a blocker, follow-up or independent one), upkeep, or work the ticket's or its epic's plan already calls for | A `bug`, `chore` or `task` ticket; a finding is filed as the findings rules say (`found_in`, and `blocks` for a blocker) | `create_task` with `kind`, or with `found_in` | `new <title> --kind bug`, `new <title> --found-in <ref>` |
| Research or a proof of concept for an idea still being worked out | A `spike` ticket, linked to the idea as research | `create_task` with `kind: "spike"`, then `start_idea` with `research` | `new <title> --kind spike`, `idea adopt <idea> <ref> --research` |
| A new capability nobody planned, found while working a ticket | An idea sparked by that ticket | `capture_idea` with `sparked_by` | `idea new <title> --sparked-by <ref>` |
| A brainstorm: something to discuss, a "what if", an outcome nobody has settled | A raw idea | `capture_idea` | `idea new <title>` |
| Settled work: the breakdown of an idea the person marked shaped, or an outcome they asked for as work | Tickets; for a shaped idea, Scaffold makes them | `scaffold_idea`, `create_task` | `idea scaffold <idea>`, `new <title>` |

Ask of anything you find while working a ticket: does this ticket need it to meet
its criteria or outcome? If not, is it a defect, a review finding, upkeep, or work
the ticket's or its epic's plan already calls for? Then it is a ticket. If none of these,
it is a new capability: an idea sparked by the ticket, never a ticket filed beside it,
even when it extends what the epic builds. For example, while working one rung of an exercise
catalogue you find that every exercise needs a structural key naming its family.
Nobody planned that, so it is an idea sparked by the rung's ticket. Never file a
ticket to hold a brainstorm. A ticket that should have been an idea and that nobody
has started becomes one with `convert_to_idea`.

An idea's maturity is raw, exploring or shaped (or dropped):

- **Raw**: captured for discussion, such as "App supports passkey sign-in".
  Capturing or importing it, and editing its title or brief, leave it raw.
- **Exploring**: being worked until every section is shaped. Writing a plan section
  or a breakdown row, asking, answering or deferring a question, recording a
  decision, or linking research or a POC moves a raw idea to exploring by itself.
  Do that work; never set the stage by hand.
- **Shaped**: brainstormed with the person, the details settled, with enough context
  and a plan for an agent to start. Only the person marks an idea shaped. When its
  plan passes the gate, propose it (`update_idea` with `propose_shaped`) and it
  waits under their Needs you.
- Dropping an idea, restoring a dropped one and moving a shaped one back to
  exploring are the person's too.
- A shaped sub-idea can sit on any horizon while an idea above it is still
  exploring, but it is not scaffolded until every idea above it is shaped and every
  idea it or one above it waits on has shipped or been dropped. Research and POCs never start an
  idea or count as its delivery.

### Working a horizon

A pickup answer on a horizon (`queue next`, `next_task`,
`run continue`) carries `planSteps` beside the ticket: what the horizon's ideas
still need, in plan order, each with a `need`, a `who` (agent, person or nobody)
and an instruction. The `horizon-plan` instruction on its tickets says the same:

1. Tickets first. While `next` names a ticket, take it.
2. With no ticket left, take the first step whose `who` is `agent`
   (`brainstorm`, `classify`, `write_plan`, `fix_plan` or `scaffold`) and do what it says.
3. Stop for the person on the rest: carry an `answer_questions` step's questions
   to them and record each answer; tell them when a `mark_shaped` idea is ready,
   or propose it shaped (`staple idea propose`) so it waits under Needs you.
   Writing a raw idea's plan, questions or decisions moves it to exploring on its
   own; marking it shaped, schedules and dates stay theirs.
4. A `wait` step is nobody's yet. Never scaffold a waiting idea, and never
   scaffold every shaped idea you see: scaffold only a `scaffold` step, after
   re-checking its breakdown against what has landed.

An idea imported from a file with no stage chosen waits for an agent: its
`nextStep` is `classify` wherever it is (`list_ideas`, `get_idea`, `staple idea show`;
`staple idea ls` marks it *(to classify)*), and pickups list it only while a
horizon carries it. Read the file under Files, fill the plan from it and propose it
shaped once it passes the gate, or leave it raw with `staple idea set <ref> --classified`.
Plan files the repository already holds (`staple idea files`) are the person's to
import or ignore: list them for the person, never import or ignore them yourself.

A step is never claimed, and an idea is never checked out or queued. A run with
nothing left to take but steps pending stops with `planning_needed` and lists
them in `detail.planSteps`.

### Plans and specs are staple records

A plan, spec or design write-up lives in staple. While it is
being shaped it goes in the idea's plan. Once it is work it goes in the
ticket's documents (`context`, `plan`, `spec`). It is never a new repository
file and never a docs-only pull request.

This applies wherever staple is set up, that is, wherever the repository has a
`.staple/` directory. There it takes precedence over other plan locations the
repository's own conventions name, such as a `designs/` or `plans/` folder.

The one exception is an explicit request from the person. They can always ask
for a plan or doc to be saved as a repository file as well, for example to share
it. Do that when they ask; it is never the default. A ticket or an older plan
that says so is not that request: raise it as below.

**Raise it with the person before you start** when a ticket, or a row from an
older plan you are turning into a ticket:

- asks for a plan, spec, design doc or write-up as a repository file or a
  pull request; or
- is a "write the spec, then the person reviews it before any code" gate
  carried over from a plan written before staple (an older plan file, another
  tracker). Such rows were how brainstorming used to start. The idea flow
  (raw → exploring → shaped) and a direct decision with the person do that job
  now.

Ask whether the existing plan already is the spec, whether the open questions
can be decided now, or whether the work belongs in the idea flow. Do not execute
the row as written, and never brief a worker to commit plan files to the
repository.

### Features and Milestones in the web UI

The person may turn on the web UI's **unified workflow** (`unifiedWorkflow`, a Labs
experiment on their computer; only a person turns it on or off). It changes only how
their web UI is organised: there, *Features* are ideas and epics (an epic created
directly reads *No plan*), *Milestones* are milestones that are not horizons, and Graph
is a lens of Tasks. Kinds, commands and tools are the same either way (with it on, a
person may also schedule a plain epic on a horizon, which agents are refused), so keep
using `idea`, `epic` and `milestone` on the CLI and over MCP, and read
*feature* in a person's request as an idea or an epic.

## The loop

1. `staple queue next --actor <name> --json` — the one actionable leaf, in
   pickup order. Blocked and gated work is skipped with a reason. Do not invent
   work that is not a task; make a task.
2. `staple show STA-42 --json`, then `staple checkout STA-42 --json` — verify
   the leaf and claim it atomically, moving it to `in_progress`.
   **A conflict means pick a different task. Never retry the same one.** The
   claim is already held; retrying just burns turns. (Exit code 4 / `conflict`.)
3. Record a branch pointer comment immediately. Write the plan with
   `staple doc STA-42 plan --put plan.md --json`. Documents are keyed
   and revisioned — this replaces a scratch `plan.md` nobody else can find.
4. Work. Leave progress as you go: `staple comment STA-42 "…" --json`.
5. `staple done STA-42 -m "<evidence>" --json` — evidence, not a victory lap. What you
   ran, what passed, what you deliberately left.
6. `staple events --json` — see what your completion unblocked
   (`blockers_resolved`, `children_complete`). Then go back to `queue next`.

## Findings and rulings on open work

A reviewer reports findings; the owner of the ticket they were found in
classifies each one and acts on it before handing on. First match wins:

1. **Fix here**, in the same branch and pull request: the change introduced it;
   it contradicts the ticket's acceptance criteria or outcome; or it is the same
   root cause or defect class on the surface the ticket changes, needs no new
   product decision and fits in about half the ticket's estimate again.
2. **Blocker**: it stands on its own, and the ticket cannot be verified or
   shipped safely without it, the ticket works around it, or it is a security or
   data-integrity problem on a path the ticket touches. File it found in the
   ticket and blocking it: `staple new "<title>" --found-in STA-42 --blocks`
   (MCP `create_task` with `found_in` and `blocks: true`). Once the ticket is
   merged, block its parent or milestone instead with `--blocks <scope>`. A
   workaround is a stopgap while the blocker is open, never the resolution.
3. **Follow-up**: real and in the same area, but the ticket is complete and
   correct without it: `staple new "<title>" --found-in STA-42`. Security and
   data-integrity follow-ups are high priority and queued next.
4. **Independent**: an unrelated area. File it without `--found-in` and say in
   its description where it was noticed.
5. **Note only**: a latent risk or tidy-up goes in the worklog, not a ticket.

When unsure between fixing here and a follow-up, and the fix is cheap, fix it
here. Record every finding as one comment on the ticket it was found in,
`finding: <what> -> <disposition> (<where>)`, naming the commit or the new
ticket. A person's ruling on an open ticket never gets its own ticket: record it
as a comment on that ticket and make the change in the same branch and pull
request.

## Act under one identity, all session

Set `STAPLE_AGENT` (or pass `--agent`, which every write accepts before or after the
command, or MCP `actor`) and **use the same value you claimed with for the entire session.**

This is not bookkeeping. Liveness is derived from your claim plus the newest
event, comment, document revision or attempt heartbeat *by the holder*. Write a comment under a different name and it
does not count as your activity: your own task reads as silent, and you look
stealable to the next agent that walks past. Set it once, at the top:

```bash
export STAPLE_AGENT=your-name
```

## The worklog protocol — checkpoint as you go

Keep a document keyed `worklog` on every task you hold, and **revise it at every
milestone**, not at the end.

```bash
staple checkpoint STA-42 --done "..." --next "..." --files "..." [--branch <name>] --json
staple doc STA-42 worklog --json              # read the latest
staple doc STA-42 worklog --revisions --json  # checkpoint history
```

`staple checkpoint` (MCP `checkpoint`) replaces the worklog with the three
sections below in one call, and with `--branch` records the branch in the same
write. A section you leave out is stored empty, which the run's check refuses.
`staple doc STA-42 worklog --put worklog.md --json` writes the same document from a file.

Three sections, always:

```markdown
## Done
- Ported the claim guard; `store.checkoutIssue` now CASes on the holder (a1b2c3d).

## Next
- Wire the same guard into the HTTP surface, then re-run `npm run smoke:mcp`.

## Files touched
- src/core/store.ts, src/mcp.ts, test/store-claim.test.ts
```

Reference commit SHAs where the work is real code — a SHA is the only pointer
that survives a rebase of your working tree.

**Why before, not after:** the checkpoint you write *before* the interruption is
the handoff. A summary written at the end never survives a kill, a usage limit,
or a crashed harness — the whole class of events that make a handoff necessary
are exactly the events that prevent you from writing one. Assume every turn is
your last one and the protocol costs you nothing.

## Branch pointer

The task says what; it does not say where. **At checkout, record the branch and
the base commit on the ticket, and comment where the physical work lives** —
branch, worktree path, and the base commit:

```bash
staple branch STA-42 feat/sta-42 --base a1b2c3d --json
staple comment STA-42 "Branch pointer: worktree /path/to/wt on branch feat/sta-42, base a1b2c3d." --json
```

Without it, the next agent has a perfect description of the work and no idea
which of six worktrees contains it. With the branch recorded, the pull requests
opened for it are found through the local `gh` and linked to the ticket by
themselves (the web UI's poll, or `staple branch STA-42 --discover`); you do
not link them by hand, though `staple integrations link` still works for one on
another branch. `staple branch STA-42` lists them with their state. A merged
pull request does not finish the ticket: mark it done when its completion rules
are met.

## Evidence is a file, not a document

Screenshots, screen recordings, PDFs and logs that prove the work are **files**.
Attach the file itself:

```bash
staple file attach STA-42 after.png --caption "after: settings page saved"
staple file attach STA-42 run.log --caption "test run, 0 failed"
```

The media type comes from the bytes and the SHA-256 is recorded, so task details
shows an image as an image, plays a video, opens a PDF and renders a log.
A caption or filename with `before` or `after` gets that label. Over MCP, use the
`attach_file` tool.

**Never write a binary into a document as base64.** A document is for writing
(a plan, a worklog, notes). An older ticket may still hold evidence written as a
`Media type:` and `SHA-256:` header over base64. Task details shows it as the
file when the hash matches and flags it when the hash does not.
`staple file adopt STA-42` turns each matching document into a real file. The
old revision keeps the bytes. The current document becomes a short note naming
the file, unless the file is over 256 KB: its bytes stay on this machine, so
the document keeps them for other machines. A second run creates nothing.

## Instructions — rules a parent hands to everything beneath it

Some rules hold for a whole epic, milestone or run: how to stack branches, what a
review must cover, which gates to run. They are **instruction documents**, and the
tracker hands them to you with the work. You do not need anyone to paste them into
your brief.

```bash
staple doc <parent> rules --put rules.md --instructions --json   # make one (put_document instructions: true)
staple instructions STA-42 --json                                # what binds STA-42, nearest first
```

Every surface that gives you a ticket also gives you its `instructions`:
`staple show` / `get_task`, `checkout` / `checkout_task`, `queue next` /
`next_task`, and the `take` from `run continue` / `continue_run`. Nearest first:

1. the ticket's own instruction documents,
2. its parents', nearest first,
3. its milestone's (its own membership, else its nearest ancestor's),
4. the run's own (`staple run start --instructions <file>`).

On a key two sources share, the nearest wins (`effective`). The farther one is listed
anyway, with `shadowedBy`. **Follow the effective ones for the whole ticket.**
Editing an instruction document raises `instructions_changed`, and a live run lists
the change in its next take (`instructionsChanged`). Read the new text before you go
on. A plain `doc --put` keeps the flag a document already has, and `--no-instructions`
removes it.

## Continuity — resuming someone else's interrupted task

Every `in_progress` task shows its claim: `ls` and `show` print
`held 2h · silent 45m`, and `--json` / the MCP `claim` object carry `heldBy`,
`lastActivityAt`, `heldSeconds`, `idleSeconds`. That is how you tell an agent
that is working from one a usage limit killed hours ago.

Silence counts the holder only: their events, comments and document revisions
on the task, and the heartbeat of their **open** attempt. A long interactive
session or stretch of work that writes nothing (a build, a test run, a long
edit) stays live if you run `staple attempt heartbeat <ref>` (MCP
`record_attempt_event` with `event: "heartbeat"`) every few minutes.
`staple run drive` does it for you: while a session it launched is alive, the
driver beats that session's attempt on its poll. When the process exits the
beats stop and the claim goes quiet, which is the point. A heartbeat is machine-local: it
writes no event or transition and does not sync, so another machine still judges
your claim by your synced writes (comments, the worklog). Another actor's
heartbeat or read never refreshes your claim, and an ended attempt's heartbeat
never counts.

Taking over is **explicit and opt-in**:

```bash
staple checkout STA-42 --steal-if-stale 2h    # take over a holder silent >= 2h
staple release STA-42 --if-stale 2h           # or just free the claim
```

Durations: `90s`, `30m`, `2h`, `3d`, or a bare number of seconds. A takeover
logs `claim_stolen` / `claim_released_stale` with the previous holder and their
last activity, so the trail shows who took what from whom.

The rules, and they do not bend:

- **Only when a human says "continue."** These flags are affordances for a
  person resuming work, not a policy you apply on your own initiative. Never
  steal because a task looks abandoned and you are idle.
- **Nothing is automatic.** No sweeper, no daemon, no TTL. A claim never expires
  on its own; staleness is information, not a verdict.
- **Blockers still win.** A steal is refused while dependencies are unresolved,
  however dead the holder looks. Stale is not a bypass.
- **A plain checkout of a stale claim is still refused** — by name, with the
  holder's last activity. That refusal is telling you to pick another task, not
  to escalate to `--steal-if-stale`.

When you do resume someone's task, read their `worklog` and their branch pointer
comment first. That is what they left you. Leave the same for the next one.

## Autopilot runs — the tracker says what is next

A person can set you to work a scope ticket after ticket: the whole queue, an
epic, or a milestone (a goal run over its acceptance criteria). That is a
**run**, and **the tracker decides whether it goes on, never you.** After every
ticket you ask one question and do what the answer says:

```bash
staple run continue --json      # MCP: continue_run
```

- `take` — the ticket in `ref` is **already checked out to you**. Do not check
  it out again. Work it the way this guide says, then ask again.
- `wait` — nothing to take now (the run is paused, or what is left is held by
  others). Take nothing: end your session, or ask again after
  `retryAfterSeconds`.
- `stop` — the run is over and `reason` says why (`scope_empty`, `goal_met`,
  `planning_needed`, `budget`, `failure_streak`, `gate_pending`, `vp_blocked`,
  `stopped_by_human`, …). Stop, and tell the person the reason.

It exits 0 for all three: read `action`, not the exit code.

A run is worked in one of three ways:

1. **A: `staple run drive`** (the default). A driver starts one fresh headless
   session per ticket (`--agent claude|codex|custom`) with a brief. If
   `STAPLE_RUN_TICKET` is set, you are one of those sessions: work that one
   ticket, then exit. Do not call any `staple run` command; the driver does.
2. **B: a stop hook**, for a session a person is already in, where the agent
   CLI has one. `staple run hook install claude --print` prints the settings
   stanza; `staple run hook bind` binds this session to the live run. From then
   on, each time you end your turn the hook asks `run continue` for you: it
   hands you the next ticket, or holds you to the one you have not finished.
3. **C: these instructions.** No driver and no hook: call
   `staple run continue --json` yourself after every ticket you hand on.

The rules, whichever way the run is worked:

- **Finish before you ask.** Hand the ticket on (`staple status STA-42 in_review`
  with the evidence in a comment), or say why you cannot:
  `staple run continue --outcome failed --reason "…" --json`. Two failures in
  a row stop the run.
- **Review before you hand on.** An adversarial review, reproduced rather than
  read, by a separate reviewer if you can start one, recorded as a comment that
  starts with `review:`. The driver fails a ticket handed on without one
  (`no_review`), and the hook sends you back to write it. Green gates are not
  evidence.
- **Never merge to master or main**, and never push to them. A merge is a
  deploy and a person's decision: leave your work on a branch (and a draft pull
  request), stacked on the last one.
- **Stop means stop.** On a `stop` answer, or a person's `staple run stop`, end
  the loop. Never start a new run to keep going.

## Wiring

```bash
claude mcp add staple \
  -e STAPLE_AGENT=your-name \
  -e STAPLE_DB=/Users/vpetkovic/VPDrive/Workshop/personal/projects/oss-libs/staple-tracker/.staple/staple.db \
  -- /Users/vpetkovic/.local/bin/staple mcp
```

The MCP tools mirror the CLI: `inbox`, `checkout_task` (with
`steal_if_idle_seconds`), `put_document`, `add_comment`, `update_task`,
`release_task` (with `if_idle_seconds`), `events_since`. Writes require an
identity — pass `actor` or set `STAPLE_AGENT`; there is no silent default.

---

*Generated by `staple init`. Edit it freely — re-running `init` will not
overwrite your changes.*
