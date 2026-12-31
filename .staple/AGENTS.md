# Working this repo with staple

This repo tracks its work in **staple**, a local-first tracker. The workspace is
`staple`; its tasks are identified `STA-1`, `STA-2`, …
The database normally lives in the main checkout at `.staple/staple.db`.
This guide travels with the repository so another session can resume the work.

## Supported runtime and recovery

Use the installed `staple` on PATH for live work. Check `staple --version`.
Never use a source checkout against the live database. A branch may contain
an unreleased migration. The old prototype database is retired.

The main checkout and linked Git worktrees normally resolve the same workspace.
Check `staple hub ls --json` on this machine. From a worktree, explicitly target
this repository using CLI `--ws staple` or MCP `ws: "STA"`. Use `--json` with
the CLI. Never guess a path or create a second tracker to resolve a mismatch.

If the runtime and database disagree, run `staple doctor --ws staple --json`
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

## Labs experiments — read them, never switch them

Some staple features are **experiments** a person turns on before they are part of
staple for everybody. Each is on this computer or in this workspace, and **only a
person turns one on or off**, in Settings → Labs or with
`staple labs on|off <id> --person`.

- **Read them** with `show_about` (its `labs` list), `get_setting` with
  `labs.<id>`, or `staple labs --json`.
- **Never toggle one.** Do not pass `--person` to `staple labs` or to
  `staple settings set labs.<id>`: that flag says a person decided. MCP
  `set_setting` refuses every `labs.*` key.
- **Never set `STAPLE_LABS`.** It forces experiments for one process only; the
  person's setting stays what it was for every other member and device.
- **On `feature_off` (exit 22), stop and tell the person.** The command or tool
  belongs to an experiment that is off here. Do not retry it and do not work around it.
  Name the experiment and the exact enable path from `detail.enable`, for example
  `staple labs on exampleFlag --ws staple --person`, or Settings → Labs.

When `labs.pages` is on, `get_task` lists linked pages and their token costs.
Fetch only what you need with `get_page`, passing the link's `revisionId` as
`revision` for a pin. Use `search_pages` to find a reference and `link_page`
to link it live or pinned. For updates, give `put_page` the current
`base_revision`. Pages stay on this computer even when tickets sync.

The person may turn on the web UI's **unified workflow** (`unifiedWorkflow`, on their
computer). It changes only how their web UI is organised: there, *Features* are ideas
and epics (an epic created directly reads *No plan*), *Milestones* are milestones that
are not horizons, and Graph is a lens of Tasks. Kinds, commands and tools are
the same either way (with it on, a person may also schedule a plain epic on a horizon,
which agents are refused), so keep using `idea`, `epic` and `milestone`
on the CLI and over MCP, and read *feature* in a person's request as an idea or an epic.

## The loop

1. `staple queue next --actor <name> --json` — the one actionable leaf, in
   pickup order. Check the leaf and its instructions with `staple show STA-42 --json`.
   Estimate at creation with `--estimate` on `staple new`. Keep an agreed estimate.
   If missing and you can size the work, use `staple estimate STA-42 2h --json`
   before the first worker checkout or dispatch. That checkout saves the original
   estimate and any available forecast. Later edits change only the current plan.
2. `staple checkout STA-42 --json` claims the leaf atomically and moves it to `in_progress`.
   **A conflict means pick a different task. Never retry the same one.** The
   claim is already held; retrying just burns turns. (Exit code 4 / `conflict`.)
3. Record a branch pointer comment immediately. Write the plan with
   `staple doc STA-42 plan --put plan.md --json`. Documents are keyed
   and revisioned — this replaces a scratch `plan.md` nobody else can find.
4. Work. Leave progress as you go: `staple comment STA-42 "…" --json`.
   Checkpoint at each milestone and before handoff, including outside runs.
   Use `staple checkpoint STA-42 --done "..." --next "..." --files "..." --json`.
5. `staple done STA-42 -m "<evidence>" --json` — evidence, not a victory lap. What you
   ran, what passed, what you deliberately left.
6. `staple events --json` — see what your completion unblocked
   (`blockers_resolved`, `children_complete`). Return to `queue next` only for authorized work.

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
   correct without it: `staple new "<title>" --found-in STA-42`. Leave the follow-up detached.
   Do not use `--parent`, `queue add` or `milestone add`. Give security and
   data-integrity findings `high` or `critical` priority according to impact.
   Use `queue next --scope follow-ups` for dedicated pickup. The workspace
   policy controls automatic ordering and optional pickup during scoped runs.
4. **Independent**: an unrelated area. File it without `--found-in` and say in
   its description where it was noticed.
5. **Note only**: a latent risk or tidy-up goes in the worklog, not a ticket.

When unsure between fixing here and a follow-up, and the fix is cheap, fix it
here. Record every finding as one comment on the ticket it was found in,
`finding: <what> -> <disposition> (<where>)`, naming the commit or the new
ticket. A person's ruling on an open ticket never gets its own ticket: record it
as a comment on that ticket and make the change in the same branch and pull
request.

## Correcting a mistake

Something you wrote is wrong and should not be read: take it back. The history keeps
it, with who, when and why. This is the Labs experiment `retraction`: read whether it is
on with `show_about` (its `labs`), `get_setting` with `labs.retraction` or
`staple labs --json`. On `feature_off` (exit 22), do not retry: tell the person what
is wrong and the enable path the refusal names.

**Yours to take back:** your own comment or document, on a ticket you hold, with a
reason. Do it before you hand the ticket on.

| What is wrong | Command | MCP |
|---|---|---|
| A comment you wrote | `staple comment retract <comment-id> --reason "<why>"` | `retract_comment` |
| Your latest revisions of a document | `staple doc STA-42 <key> --revert <N> --reason "<why>"` | `revert_document` |
| A document only you wrote, which should not exist | `staple doc STA-42 <key> --retract --reason "<why>"` | `retract_document` |

**The person's:** everything below. Ask for it: say what is wrong and why, and give
them the command. The MCP tool, or the command without `--person`, shows what would go
and what refuses it, and writes nothing.

| What is wrong | The person runs | You propose it with |
|---|---|---|
| A ticket, epic or idea that should never have existed | `staple void <ref> --reason "<why>" --person` | `void_issue` |
| A scaffold made from the wrong breakdown | `staple idea unscaffold <ref> --reason "<why>" --person` | `unscaffold_idea` |
| Much of what one actor wrote in a stretch of time | `staple retract --actor <name> --since 2h`, then the confirm command it prints | `retract_actor` |

Restoring anything is the person's too, and so is a comment or document on an idea,
which nobody holds.

- **Never cancel a mistake.** Cancelled means decided against, and it stays in sight as
  a decision. Leave the ticket as it is until the person voids it, and do not claim it:
  a ticket that was started cannot be voided.
- **Never take back another actor's output.** Say in a comment what is wrong with it and
  tell the person. Never pass `--person` yourself to get past a refusal.
- **When you are told to sync first**, nothing was written. Run `staple cloud sync`,
  read the document's revisions again, then decide whether it is still wrong.

## Show your work in the thread

With staple's MCP server connected, four tools show the person what is going
on, inside the conversation. In a client that supports MCP Apps each one draws a
small view in the thread. Other clients get text. These views need no actor
and leave tickets unchanged. They are MCP tools,
not CLI commands: Claude Code and Codex list them as `mcp__staple__show_ticket`
and so on. Call them at these moments:

| When | Call | The person sees |
|---|---|---|
| right after you claim with the CLI, `staple checkout STA-42` (not after `checkout_task`, which drew the card) | `show_ticket` with the ref, once | the ticket card: status, criteria, gate, branch, time against the estimate |
| after you record a milestone (`staple attempt milestone STA-42 -m "…"`, MCP `record_attempt_event`) | `show_progress` with the ref | the attempt's milestones as of now, with a Refresh button |
| a person asks what is next or queued | `show_queue` (`scope` for one epic or milestone) | the queue in lanes: Ready, Gated, In progress |
| a person asks what this conversation is tracking, what changed, or what needs them here | `show_thread` with this conversation's `thread` | the In this thread card: decisions and blockers, what changed since their last read, the rest |

- For everything waiting on the person across this workspace, use `attention`
  (CLI `staple attention --json`). Use `show_thread` for this conversation alone.
- **One card per claim.** `checkout_task` draws the ticket card by itself, so
  do not follow `checkout_task` with `show_ticket`: the claim already drew it.
- **One progress view per stretch of work.** The person refreshes it. After a
  milestone, call `show_progress` only if you have not shown that ticket's progress
  since the person last wrote. Never call it in a loop.
- **Show what waits on the person.** When you hand a ticket on for review, or
  gate a parent, call `show_ticket` on it: the card's Approve and Request
  changes buttons answer the gate.
- **`show_queue` answers a person.** To choose work for yourself, ask
  `staple queue next` (MCP `next_task`), as below.
- **`Work STA-42` is a request.** The queue view's Take button posts that
  message as the person's. Take the ticket it names the usual way.
- **Carry the conversation.** Pass the same `thread` on `create_task`,
  `capture_idea`, `import_idea`, `create_milestone` and `checkout_task`:
  `binding` when the host gives you a stable conversation identifier, otherwise the
  `collection` key (`thr_…`) the first `follow_items` returned, kept in the
  conversation. With neither yet, `follow_items` without `thread` saves the first
  refs and answers with the key. Work you did with the CLI is not followed on its own:
  call `follow_items` with its refs.
  Never use your agent name, a path or a session id as the binding.
- **`show_thread` answers a person.** Do not show it after each create or claim,
  and never call it to refresh. Without a binding or key, pass the refs the person
  named. That list keeps no read history. The first read of a saved item sets
  a baseline on this machine. Later reads leave it in place until marked read.
  On another machine, use the refs again.
- **No staple MCP server in this session?** Skip this section. The CLI has no
  views.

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

## Report your attempt

Every claim you hold is an **attempt**, recorded for you: checkout opens one, and
`done`, a status change or `release` ends it. Keep the following details accurate.

- **A per-session identity** is better than a shared one:
  `STAPLE_AGENT=claude-<short session id>`. Two sessions under one name cannot be
  told apart, so a crashed session's successor re-claims in silence. Staple still
  accepts a shared name.
- **Session attribution.** Staple reads the harness and session from Claude
  Code, Codex and Antigravity shells by itself. Where an assist stop hook is
  installed, your session connects to the ticket you hold when your turn ends, with
  nothing to pair. A ticket finished before that first stop reads `ended` and keeps
  its usage, and a session with `STAPLE_RUN_TICKET` set never connects. Both are
  normal. With `staple acp`, the injected MCP server also supplies the model.
  Keep your writer identity. Leave existing servers, hooks and usage capture settings
  alone. Staple reads token use from the harness, so never estimate it on a ticket.
  Supply only known details on checkout. Never infer the billing provider or account
  from a model. For example, to identify a session explicitly, use
  `staple checkout STA-42 --harness claude_code --harness-session <session id>`
  (Codex: the rollout's `session_meta` id). It is stored hashed.
- **What happened**, when it is not a status change:

```bash
staple attempt pause STA-42 --reason checkpoint_before_reset   # after the worklog, before a usage-limit reset
staple attempt resume STA-42
staple attempt interrupt STA-42 --reason harness_exit          # your previous session died; then check out again
staple release STA-42 --outcome failed --reason "why"          # only when you conclude you cannot do it
```

MCP: `record_attempt_event` for attempt updates. On `checkout_task`, optional
fields include `harness`, `harness_session`, `model`, `provider` and `account`.

**A blocker appears while you work:** checkout refuses a blocked issue only on entry,
so your attempt stays open and the wait would read as your work. Yield or pause:

```bash
staple release STA-42                                          # yield: the wait reads as blocked, not as your work
staple attempt pause STA-42 --reason awaiting_input            # or pause, if you keep the claim and wait
```

**Coordinating, not claiming:** an orchestrator (dispatching, reviewing a result,
merging) opens its own lane on the issue it coordinates, usually the parent or
epic, and never checks out work it only coordinates. That time is orchestration,
reported apart from agent work:

```bash
staple attempt open <epic> --role orchestrator    # at the start of a coordination session
staple attempt end <epic> --role orchestrator     # when you hand off; opening another one also ends it
```

MCP: `record_attempt_event` with `event: "open"` or `"end"` and `role: "orchestrator"`.
If you hold a worker attempt and an orchestrator attempt on the same issue, pass
`--role` on `attempt pause|resume|milestone|heartbeat|interrupt`.

## The worklog protocol — checkpoint as you go

Keep a document keyed `worklog` on every task you hold, and **revise it at every
milestone**, not at the end.

Handing on is checked, in a run or not. While you hold the ticket, moving it out
of active work (to review, done, blocked, todo or backlog; a cancel is exempt),
or releasing it, is refused (exit 2, `validation`) until the worklog was
written since you took it, has content under Done, Next and Files touched, and
you have not kept working for an hour past it. Your comments, documents and
milestones answer with a `worklog` field (a `worklog …` line on stderr in
the terminal) while it is not: checkpoint then, not at the end. Automated runs
also require it to be written during the current session. Write "none" when a
section has nothing to report. Comments alone do not satisfy this check.

```bash
staple checkpoint STA-42 --done "..." --next "..." --files "..." [--branch <name>] --json
staple doc STA-42 worklog --json              # read the latest
staple doc STA-42 worklog --revisions --json  # checkpoint history
```

`staple checkpoint` (MCP `checkpoint`) replaces the worklog with the three
sections below in one call, and with `--branch` records the branch in the same
write. A section you leave out is stored empty, which prevents handoff.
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

If a ticket or epic has sat idle while the repository moved on, run `staple catchup STA-42 --json`
(MCP `catch_up`) before resuming: it reports merged or closed pull requests, local branch drift
and overlapping files against the default branch, silent claims, worklog standing, and open
`blocks` dependents so you can decide whether to drop or modernize the work instead of blindly
continuing from a stale worklog.

## Autopilot runs — the tracker says what is next

A person can set you to work through the whole queue, detached findings
(--scope follow-ups), an epic, or a milestone (a goal run over its acceptance
criteria). Work an optional follow-up against its own acceptance criteria.
Leave the workspace pickup and attention settings to the person. This is a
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

An assist hook also works a session bound with `staple run hook bind`. For an
unbound session, observation and assist hooks leave continuation to the run's usual
driver or manual commands. Pair a session only to turn on `--remind` when a person
asks, or to attach one Staple could not identify. Never guess a session from its
directory, or check out the task again to attach it.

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

Use the installed CLI for MCP. Leave the database unpinned so the same server
can serve multiple repositories. Set the actor on each write.

```bash
claude mcp add staple -s user -- staple mcp
codex mcp add staple -- staple mcp
```

Keep an existing registration. Use the workspace selector above and the same
`actor` throughout the session. MCP writes need an explicit identity.

---

This repository maintains its own instructions. Use `staple guide` to compare
with the installed template. Merge only relevant changes from a separate
`staple guide --export <new-file>` copy. Re-running `init` keeps this file.
