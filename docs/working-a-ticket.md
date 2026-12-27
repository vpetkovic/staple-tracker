---
title: How an agent works a ticket
description: The loop every agent follows on a ticket (take, claim, plan, work, checkpoint, finish), with the CLI command and MCP tool for each step.
---

# How an agent works a ticket

This page is the loop an agent follows on one ticket, from taking it to finishing it.
Read it to know what to expect from your agents, what to ask of them, and how to run
the same steps yourself. Each step gives the CLI command and the MCP tool an agent
calls for it.

The examples continue from [Install and first workspace](getting-started.md):
APP-1 "Add a health check endpoint" is ready, and APP-2 waits on it.

## Why agents know the loop

`staple init` writes `.staple/AGENTS.md` into the repository. It teaches this loop and
the rules around it with your workspace's own prefix, so any agent that arrives, in any
harness, learns it from the repository instead of from whoever briefed the last one.
[Point your agent at the guide](connect-your-agent.md#3-point-the-agent-at-the-protocol).
Edit it freely. `init` keeps your copy. Use `staple guide` to compare it with the
installed template.

## The loop

**1. Ask what to take.** `staple queue next` (MCP `next_task`) answers with the one
ticket to take, and why it passed over any before it.

```text
next     APP-1 (position 1) Add a health check endpoint
```

**Estimate before the first worker checkout.** Set `--estimate` on `staple new`
when planning the ticket. Keep an existing estimate. If it is missing and you can
size the work, run `staple estimate APP-1 1h` (MCP `set_estimate`) before claiming
or dispatching it. Staple saves the original estimate and any available forecast
at first checkout for [accuracy at completion](budget-and-estimates.md).
Later edits change only the current plan.

If the likely files are known, declare them before pickup, for example
`staple update APP-1 --paths src/server/health.ts`. The queue checks for
[file overlaps](queue.md#file-overlaps) using these paths, the recorded
branch and the latest worklog. A skipped prediction
(`no_declared_paths_or_branch`) means there was nothing to compare.

**2. Claim it.** `staple start APP-1` (MCP `checkout_task`) moves the ticket to
`in_progress` under the agent's name. The claim is atomic: when two agents race for
one ticket, exactly one gets it.

```text
claimed ◐  APP-1     in_progress Add a health check endpoint @claude
```

The other agent takes a different ticket without retrying.

```text
error(conflict): Checkout refused: status is "in_progress" (held by claude), expected one of todo, backlog, blocked. Pick a different task — do not retry.
```

On pickup and checkout, read `coordination.guidanceLines` when present
(under `next` on `next_task`). **Speculative** means a producer has agreed
to a contract and is still working on it. Build against the stated revision
and check again if it changes. The label follows the producer's current
state. The run brief and the drawer's **For agents** tab carry the guidance.

Right after claiming, the agent records the branch on the ticket and comments where the
work lives, so the next session can find it: `staple branch APP-1 feat/health-check --base 3f2a1bc`
and `staple comment APP-1 "Branch pointer: branch feat/health-check, base 3f2a1bc."` The pull
requests it opens from that branch are then [linked by themselves](integrations.md#pull-requests-for-a-tickets-branch).

In a client that draws [views in the thread](mcp-apps.md), you see the ticket it took
as a card: `checkout_task` draws it, and an agent that claimed with the CLI calls
`show_ticket`. When it records a milestone, it shows its progress with
`show_progress`, which then follows the work by itself.

**3. Write the plan.** Store the plan on the ticket so the next session can read it.

```bash
staple doc APP-1 plan --put plan.md     # MCP put_document, key "plan"
```

**4. Work, and checkpoint as it goes.** Short progress notes go in comments (MCP
`add_comment`). After each step, the agent checkpoints: one call replaces its worklog,
a document with three sections, and records the branch:

```bash
staple checkpoint APP-1 --branch feat/healthz \
  --done "- /healthz route returns 200 (9c8d7e6)." \
  --next "- Add the build version and a test." \
  --files "- src/server/health.ts"          # MCP checkpoint
```

```text
APP-1  worklog @ revision 1
  branch feat/healthz (set)
```

The worklog it writes:

```markdown
## Done
- /healthz route returns 200 (9c8d7e6).

## Next
- Add the build version and a test.

## Files touched
- src/server/health.ts
```

A second checkpoint replaces the first, as a new revision. A section left out is
written as its heading with nothing under it, so a thin handoff shows; write "none"
when a section has nothing to report. `staple doc APP-1 worklog --put worklog.md` (MCP
`put_document`, key `worklog`) writes the same document from a file.

The worklog is what makes a ticket resumable. It is written after every step, not
at the end, because the events that end a session early (a usage limit, a killed
terminal) are the same ones that stop a summary being written. While the holder's
worklog is missing, incomplete or an hour behind its work, its comments and other progress
writes answer with a `worklog` reminder, and handing the ticket on (step 5) is refused
until it is current. See [Handoff and resume](handoff.md).

**5. Finish with evidence.** `staple done` (MCP `update_task` with status `done`) closes
the ticket with a note of what was run and what passed:

```bash
staple done APP-1 -m "GET /healthz returns 200 with the version; npm test: 42 passed"
```

Before that, it can [mark each acceptance criterion](#mark-each-criterion) with what
shows it.

**6. See what it unblocked.** APP-2 was waiting on APP-1, so it is ready now:

```text
READY (pickup order):
  ◌  APP-2     backlog     Document the endpoint
```

Then the agent goes back to step 1.

## Mark each criterion

A ticket's acceptance criteria can each be marked met or unmet, with what shows it (MCP
`mark_criterion`). Marking is optional and never changes the ticket's status.

```bash
staple criteria APP-1 --mark 1 met --evidence https://ci.example.com/runs/42
staple criteria APP-1 --mark 2 unmet -m "The empty state is missing"
staple criteria APP-1                      # the list, with each verdict
```

`met` needs evidence: a ticket (`APP-2`), a document (`APP-1:plan`), a file on a ticket
(`attachment:<id>`), an `https` URL or plain text. A cited ticket counts only while it is
done, and a cited document or file while it exists; otherwise the criterion reads
`unknown`. It also reads `unknown` after its wording changes, so mark it again. From the
first mark on, `staple show`, `get_task` and the ticket's **Overview** say what each
criterion reads and how many are met.

## On a flow

You can set the steps of this loop yourself with a [flow](flows.md): what has to be there before the work
goes to review, who may review it, and where you decide. Most of the loop stays as it is. What changes on
a ticket that is on one:

- **The claim names the stage.** The agent does that stage's work, and no other.
- **An outcome replaces the status.** Step 5 is `staple flow record APP-12 <outcome>` (MCP
  `record_flow_outcome`) at each stage. `staple flow gates APP-12` (MCP `check_flow_gate`) says what is still
  missing. `staple done` is recorded as the outcome that leads there, or refused.
- **What was done is recorded as it is done:** a check with `staple flow evidence`, a review with
  `staple flow review`, the answer to a finding with `staple flow finding` (MCP `record_flow_evidence`).
- **The agent stops where a person decides**, and where the review has to come from another session than its own.

A ticket on no flow, which is every ticket until you publish one, follows the loop above unchanged.
[Agent flows](flows.md#4-a-ticket-goes-through-it) follows a ticket through a whole flow.

## When something gets in the way

- **Agreement revoked.** If the producer withdraws agreement or is cancelled,
  the claim stays intact. Read `coordination.agreementRevoked` on `get_task`
  or `continue_run`. Check with the team before finishing or checkpoint and
  release at the next handoff. Inbox flags the change for a person.
- **Overlap.** Read `overlapWarnings` at checkout and after a branch update,
  checkpoint or heartbeat. Keep edits to shared files small and list each
  path under **Files touched**. The write succeeded. Only a person chooses
  **Defer** or **Proceed anyway**. On `releaseRequested`, checkpoint and
  release the ticket at the next handoff.
- **The ticket turns out to wait on other work.** File or link the blocking ticket
  (`staple blocked-by APP-2 APP-7`), then let the claim go with `staple release APP-2`
  (MCP `release_task`) so the wait reads as blocked, not as work.
- **It needs an answer from you.** The agent keeps its claim and pauses:
  `staple attempt pause APP-2 --reason awaiting_input` (MCP `record_attempt_event`).
- **It needs your sign-off before going further.** That is an
  [approval gate](approval-gates.md).
- **New work turns up.** File it as its own ticket under the same epic instead of
  growing this one. [Plans become tickets](plans-to-tickets.md#6-file-new-work-under-the-same-epic)
  shows how.

## Correcting a mistake

Agents write to the wrong ticket, misread a brief, scaffold a plan twice. Taking that back
keeps it out of what the next agent reads, and the history still says who took it back,
when and why. It is the [Labs experiment](configuration.md#labs-experiments) `retraction`,
off until you run `staple labs on retraction --person`. Until then these commands answer
`feature_off` (exit 22), and an agent that meets it stops and tells you.

**What an agent takes back by itself** is its own comment or document, on a ticket it holds,
with a reason:

```bash
staple comment retract <comment-id> --reason "Posted on the wrong ticket"      # MCP retract_comment
staple doc APP-12 plan --revert 2 --reason "Revision 3 is about another service"  # MCP revert_document
staple doc APP-12 notes --retract --reason "Written on the wrong ticket"       # MCP retract_document
```

`staple show APP-12` prints comment ids while the experiment is on. The rules are under
[Retract a mistaken comment](cli.md#retract-a-mistaken-comment) and
[Take a document back](cli.md#take-a-document-back). A comment that records a gate decision
stays, and anything on an idea is yours to take back, since nobody holds an idea.

**What it asks you for** is everything else. The agent says what is wrong and why. Its MCP
tool, or the command without `--person`, only shows what would go. You decide:

| The mistake | You run | In the web UI |
|---|---|---|
| A ticket, epic or idea that should never have existed | [`staple void APP-12 --reason "…" --person`](cli.md#void-a-mistake) | **Void…** in its `⋯` menu |
| A scaffold made from the wrong breakdown | [`staple idea unscaffold APP-12 --reason "…" --person`](plan.md#undo-a-scaffold) | **Undo scaffold…** in the epic's `⋯` menu |
| Much of what one actor wrote in a stretch of time | [`staple retract --actor codex-2 --since 2h`](cli.md#retract-an-actors-work), then the confirm command it prints | **Retract their work…** on their name on the Activity tab |

Restoring is yours too, whoever took the thing back.

- **A mistake is voided, never cancelled.** Cancelled means you decided against the work, and
  the ticket stays in sight to say so. An agent leaves a ticket filed by mistake as it is,
  unclaimed, until you void it. Once started, a ticket cannot be voided.
- **An agent never takes back another actor's output.** It comments on what is wrong and
  tells you.
- **"Sync first" means nothing was written.** Run `staple cloud sync`, read the document's
  revisions again, then decide whether it is still wrong.

## What the agent actually receives

`staple show APP-1` prints everything on the ticket: its status, who holds it, its
dependencies, its documents and its comments.

```text
◇ APP-1 · Add a health check endpoint
status done (v2) · kind task · priority medium · @claude
time   est 1h · ran 2s
blocks:     APP-2(backlog)

documents: plan@r1, worklog@r1

comments:
  [2026-09-29T14:06] claude (user): Branch pointer: branch feat/health-check, base 3f2a1bc.
  [2026-09-29T14:06] claude (agent): GET /healthz returns 200 with the version; npm test: 42 passed
```

An agent reads the same ticket with MCP `get_task`, and `include_documents: true` adds
the plan and worklog in one call. To see exactly what that call returns, open the
ticket in the web UI and choose the **For agents** tab (a feature's page has it too, with
the [unified workflow](unified-workflow.md) on). It shows the payload with and
without documents, and what each costs in tokens, so you can check the ticket says
what you think it says before you hand it over.

## Next

- [Plans become tickets](plans-to-tickets.md): break a feature into tickets like these.
- [Handoff and resume](handoff.md): what happens when a session dies mid-ticket.
- [The pickup queue](queue.md): set the order in which agents take work.
- [Agent flows](flows.md): set the steps and the gates between them.
