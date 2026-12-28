---
title: Agent flows
description: Set the steps every agent follows on a ticket, what it takes to leave each one, and where you decide.
---

# Agent flows

A flow is the process an agent follows on a ticket. It has stages, the gates to leave each
stage, and outcomes that say where the ticket goes next. You draw it once. From then on every
agent that claims a ticket is told which stage the ticket is at, and Staple refuses to take the
ticket on until that stage's gates are met. It does so for the CLI, MCP, the web UI and
[autopilot runs](runs.md) alike.

Use one when your instructions keep being skipped: agents that finish work nobody reviewed, or
that review their own.

You do not need one. A workspace that makes no flow works as it always has: its tickets carry no
stage, and nothing on this page applies to them.

A flow says what has to happen on a ticket. It does not start sessions, choose a provider, make
worktrees, watch GitHub or merge anything. Those stay with you and your agents.

This page builds one flow, **Build and review**, and follows a ticket through it:

```mermaid
flowchart LR
  claimed([Claimed]) --> build[Build]
  build -- "done, label is security" --> security[Security]
  build -- done --> review[Review]
  security -- pass --> approval{{Approval}}
  review -- pass --> approval
  security -. changes .-> build
  review -. changes .-> build
  approval -- approve --> done([Done])
  approval -. send_back .-> build
```

The commands with `--person` record your own decision, so set your name first:

```bash
staple config set humanName "Sam"
```

If the workspace is shared through [cloud sync](cloud-sync.md#before-you-start), upgrade the sync
service and then every computer before you make a flow. An older service takes no flow, and a computer
that has one to send waits until the service is upgraded.

## 1. Start from Staple's own flow

Open **Flows**, under *Queue* in the rail. With no flow of your own, it draws **Staple default**:
claimed, worked, reviewed, done. That is how Staple works without a flow. It is protected, so you
cannot edit or remove it. Open a stage, press **Duplicate to edit**, call the copy *Build and
review* and leave **Applies to** at *Nothing yet*.

```bash
staple flow duplicate staple-default --name "Build and review" --person
```

```text
23c1797d  Build and review · not published · applies nowhere · draft by Sam 2026-12-25
```

The copy is a draft. No agent sees a draft.

A copy of Staple's own flow asks for a review from another session than the work, and its review
stage has the **Independent review** gate that checks it. You can
[change what copies start with](#7-set-the-rules-for-the-whole-workspace). A copy of any other flow
keeps what that flow says.

## 2. Draw the stages

In edit mode the canvas is the same diagram, with the blocks you can add in the row above it. Drag
one in or press it. Draw a line from a stage's handle to where an outcome goes. Select a stage or a
line to change its settings in the panel. Everything can be done from the panel alone, and on a
phone the stages are a list.

For *Build and review*:

| Stage | Kind | To leave it | Where it goes |
|---|---|---|---|
| **Build** | Agent work | Worklog current, Branch recorded | `done` to Security when the ticket has the label `security`, otherwise to Review. `cancel` to Cancelled |
| **Review** | Review | Worklog current, Independent review, Findings classified | `pass` to Approval, `changes` back to Build |
| **Security** | Review | The same | The same |
| **Approval** | Person | A person approved | `approve` to Done, `send_back` to Build |

Three things in it are worth knowing:

- **Remove the shortcut.** The copy has a way from the work stage straight to *Done*, because that
  is what Staple allows without a flow. Remove it, or an agent can skip the review.
- **A condition decides the route.** Two paths can have one name. They are tried in order, and the
  first whose conditions all hold is taken, so leave the last one without any. A condition asks for
  the task type, a label, the value of a label such as `risk:high`, or the priority.
- **An outcome can have your word for it.** The way out of Build is a *Pass* named `done`. The name
  is what an agent records.

The problem count beside the palette says what still keeps the flow from being published, such as a
stage nothing leads to. **Save draft** works with problems. **Publish…** does not.

From a terminal, print the draft, change the text and save it on the revision you read:

```bash
staple flow show "Build and review"                          # prints its revision
staple flow show "Build and review" --stored --draft > flow.json
staple flow draft "Build and review" --put flow.json --base fr_5b5acaeff85e7fad --person
```

[The gates of a stage](cli.md#the-gates-of-a-stage) says when each gate is met.

## 3. Publish it and say where it applies

**Publish…** asks what changed and where the flow applies. It makes version 1:

```bash
staple flow publish "Build and review" --base fr_55e3a8eb2b1dd422 \
  -m "Review before I approve" --scope workspace --person
```

A ticket follows the nearest flow set for it:

1. on the ticket itself (`--scope APP-12`)
2. on its parent, or the parent above that
3. on its milestone
4. for its task type (`--scope kind:bug`)
5. for the workspace (`--scope workspace`)
6. Staple's own

`staple flow scope` changes the place later. `staple flow show APP-12` says which flow a ticket
follows and which ones it hides.

A ticket joins its flow the first time it is started. Work that was already started, even once, stays
as it was until you [move it onto the flow](#5-change-it-without-surprising-anyone).

## 4. A ticket goes through it

### What the agent does

A claim hands over the stage with the ticket:

```console
$ staple checkout APP-12
claimed ◐  APP-12    in_progress Export the invoices as CSV @claude

its flow (do what the stage asks, then record what came of it):
  flow       Build and review v1 · workspace default
  stage      Build · round 1 of 3
  do         Work on the ticket's branch. Keep the worklog current.
  to leave   ○ Worklog current
             ○ Branch recorded
  record     staple flow record APP-12 done    goes to Review
               Security when label is security
               Review otherwise
             staple flow record APP-12 cancel  goes to Cancelled
```

An outcome takes the ticket on, never a status. Recorded too early, it is refused, and the refusal
says what is missing:

```console
$ staple flow record APP-12 done
error(validation): Staple refused done: 2 gates are not met. APP-12 stays at Build.
  worklog-current (missing): APP-12 has no worklog since it was claimed. Write one: staple checkpoint APP-12 --done "..." --next "..." --files "..."
  branch-set (missing): APP-12 names no branch. Record it: staple branch APP-12 <name>
```

The agent does what it says and records it again:

```console
$ staple flow record APP-12 done -m "The export keeps every row"
APP-12  done · Build -> Review · round 1 of 3 · in_progress · held by claude
```

`staple done APP-12` is no way around it. On a ticket with a flow, a status that hands the work on is
recorded as the outcome that leads there, gates and all. Where none leads there it is refused, with the
outcomes the stage has.

### Another session reviews it

Review wants another session than the one that built it. The agent checkpoints, releases the ticket
and ends. A second session claims it, and records its review and what came of it:

```bash
staple flow review APP-12 --verdict changes --reviewer reviewer --findings 1 \
  -m "Refunds are left out of the total"
staple flow record APP-12 changes -m "Refunds are left out of the total"
```

```text
APP-12  changes · Review -> Build · round 2 of 3 · in_progress · held by claude-review
```

A reviewer can also record a review without claiming the ticket. Its holder then records the outcome.

Had the building session, or a sub-agent of it, written the review, the gate would have said so:

```text
missing       independent-review · The review by Reviewer comes from the session that did the work. Have another session review it: staple flow review APP-12 --reviewer reviewer --verdict <pass|changes> --findings <N>
```

Back at Build, the stage lists what to fix. The agent answers each finding, so the next reviewer sees
what became of it:

```bash
staple flow finding APP-12 --review aa507f53 --n 1 --disposition fix-here -m "Fixed in 7c1d9ab"
```

A `run drive` session does the same by itself: it ends where a review needs a new session, and the
next session gets the ticket back at that stage.

[Leave a stage](cli.md#leave-a-stage) has the full rules, and
[Reviews, checks and findings](cli.md#reviews-checks-and-findings) what each record takes. Over MCP the
tools are `record_flow_outcome` and `record_flow_evidence`.

### You decide

When the ticket reaches Approval it is `in_review`, nobody holds it, and no agent is offered it. It is
the first thing in your Inbox, under **At your stage**. With notifications on for the Inbox, you are
told once for each time a ticket gets there. Open the row to see what the stage asks of you, its
gates and the pull request. **Approve** it, or **Send back** with a note that says what to change.

```console
$ staple attention
AT YOUR STAGE (1)
  APP-12  app    1s  Export the invoices as CSV
                     reached Approval · Review passed in round 2, by claude-review
                     Decide: staple flow record APP-12 approve --person --ws app
$ staple flow record APP-12 approve --person -m "Ship it"
APP-12  approve · Approval -> Done · round 2 of 3 · done
```

An agent that tries is refused:

```text
error(validation): APP-12 waits at Approval on a decision by Sam. An agent cannot make it. A person records it: staple flow record APP-12 approve --person
```

This is not an [approval gate](approval-gates.md#a-gate-or-a-stage-of-a-flow), which holds an epic.

**At the round cap.** Sending work back begins another round, and a flow has a *Round cap*, three
unless you change it. Work sent back in the last round takes the stage's *Escalate* path if it has one.
Otherwise the ticket is blocked on the person the flow names, and is a row under **At your stage** too.
Press **Allow one more round**, or run `staple flow allow-round APP-12 --person`.

**When you want to step in.** A status you set yourself on the web page, or with `--person`, stands.
The ticket's history says it was written past the flow.

## 5. Change it without surprising anyone

Say that Build should have a plan to review. Open the stage, press **Edit** and tick *Plan document*.
Agents go on following version 1 while you edit.

**Test the draft.** **Test draft** walks tickets you finished on this flow through the draft, from what
was recorded of them:

```console
$ staple flow test "Build and review"
The draft of Build and review, tested against 1 finished ticket · 2026-12-25 17:47. Nothing was written.
Finished on this flow since 2026-11-25, the last 30 days.
0 same path · 0 not testable · 1 refused · 0 different route

Would be refused (1)
  APP-12  Export the invoices as CSV
    Build
    At Build, round 1: Plan document was missing. APP-12 has no plan document.
```

*Not testable* means nothing recorded says whether a gate was met. It never counts as a pass. A flow
nobody has finished a ticket on yet has nothing to test. See [Test a draft](cli.md#test-a-draft).

**Publish, and choose who moves.** A ticket on version 1 stays on version 1 when you publish version
2. The publish dialog lists the active tickets and lets you move all, some or none. From a terminal,
`staple flow moves` lists them:

```console
$ staple flow moves "Build and review"
APP-13  Rotate the signing keys · Build in Build and review v1 · held by claude
  keeps Build: --move APP-13@1
$ staple flow publish "Build and review" --base fr_00bd896198343de5 -m "Build needs a plan" --move APP-13@1 --person
APP-13 moved from Build in Build and review v1 to Build in Build and review v2 · claude holds it and is told
```

A ticket keeps its stage and its round. If the new version no longer has that stage, you choose
another one. Tickets that are finished never move. Later, move one from its details or with
`staple flow move APP-13 --to-version 2 --person`. That is also how work begun before the flow gets
onto it, with `--stage` to say where it is.

**Go back.** Versions never change once published. **Versions** compares any two and brings an old one
back as a draft:

```console
$ staple flow versions "Build and review"
v2  fv_61f26dcbebbf · Sam · 2026-12-25 · Build needs a plan · current
v1  fv_bcf289635a32 · Sam · 2026-12-25 · Review before I approve
```

**If a newer version came first**, published from another computer for example, your draft says it is
older. It is not published until you take that version in, which keeps your changes and flags a stage
both of you changed. Over the CLI, change the text of the version in effect and save the draft again.

## 6. Let agents suggest changes

An agent cannot publish. When a stage does not work, it proposes a version and says why:

```bash
staple flow propose "Build and review" --put flow.json -m "Reviews go faster with a plan to read"
```

You see it in the Inbox under **Flow versions proposed**, and on the flow as a strip over the
diagram, with what it changes in words. **Review and publish…** makes it the next version. **Dismiss**
turns it down, with a reason if you give one. A proposal made from a version that has since been
replaced is opened as a draft first.

Nothing an agent proposes or drafts changes what anyone follows.

## 7. Set the rules for the whole workspace

**Settings → Flows** has nine settings in six groups. They are a person's to change: an agent that tries
to loosen the rules it is held to is refused.

| In Settings | What it decides | Default |
|---|---|---|
| Which flow applies | The flow the workspace and each task type follow | Staple's own |
| New flows start with | Round cap, who a ticket waits on there, who merges and how independent reviewers are, in a copy of Staple's own flow | Reviews from a new session |
| Gates every flow keeps | Gates every stage of a kind must have, whatever a flow says | None beyond *Worklog current* |
| Reviews without a session | Whether an independent review counts when nothing shows which session wrote it | It does not |
| Ticket rows | Which rows show the stage: flows you made, every ticket or none | Flows you made |
| Publishing | Who may publish, whether agents may draft or propose, and whether publishing offers to move active tickets | Every person, yes, yes |

[Workspace settings](configuration.md#workspace-settings) lists the keys. A gate you add under *Gates
every flow keeps* holds tickets that are already on their way, too.

**Merging** is set on each flow. A person merges unless you choose *The agent may merge once every
gate passes*. Then an agent may merge the pull request at the stage with the *Merged* outcome and record
it, once every gate there is met. It is the agent that holds the ticket, or any agent where that is a
person's stage and nobody holds it. With the gate *A person approved* on that stage, it still waits for you.
Staple reads the pull request to check that it is merged. It never merges one.

## 8. See where everything is

- **Flows** draws the flow and lists its tickets: *Needs you*, *Blocked*, *Working*, *Waiting* and
  *Finished today*. Select a ticket to light the way it took, with every round, refusal and finding.
  Use **Expand flow graph** or press **F** to fill the page body. Press **F** again to bring the
  list back. On a phone, switch from **List** to **Graph** and tap a stage to open its details.
  **Full screen** hides the app navigation on either device. On a desktop use **Shift+F** to
  enter full screen. **Esc** closes details first, then returns to the previous layout.
  Drag to move around, pinch to zoom, or choose **Fit** to see the whole flow. **Key** explains
  the lines. Use **View** to hide tickets or outcome labels. On wider screens, **More** also
  offers a minimap.
- **A ticket's row** shows a dot for each stage, the stage's name, and `r2` from the second round.
  Point at it for what the stage still takes, or click it for the diagram. The ticket's **Overview**
  has the same.
- **Analytics**, on the *Flows* lens, shows the time spent in each stage, rounds, which gate
  refuses most, and what has waited longest. Every figure opens its tickets. Tickets on Staple's own flow
  keep no stage history, so they are not in it.
- `staple flow show APP-12` prints the whole history of a ticket in a terminal.

## What Staple can and cannot know

Flows keep honest agents from skipping steps. They are not a security boundary.

- **`--person` is taken at its word.** On the CLI it says a person is deciding, and Staple records it
  under the `humanName` of this computer. Any process that can run `staple` can pass it, an agent's
  shell included. The guide Staple gives agents tells them to stop where a person decides. The MCP
  tools have no such option, and refuse everything that is a person's.
- **A session is what the agent's program reports.** Independence compares sessions, and the program
  each one ran under. It catches an agent that reviews its own work by accident. Someone who sets
  the variables by hand can get past it. Where nothing is reported the gate says `unverifiable` and
  stays shut, unless you allow it in Settings.
  For provider independence, Staple uses the bridge's explicit provider, then a recognized model
  name, then the default for a single-provider harness. When an Antigravity shell reports only a
  conversation ID, Staple assumes `google` and can miss a same-provider review. An unrecognized
  model on a multi-provider harness leaves the gate `unverifiable` by default.
- **A check's result is what the agent recorded.** Staple did not run the command. To go by the
  provider's own result, use *Pull request checks pass*, which reads the checks on the head commit of
  the ticket's pull request, also once it is merged.
- **Anyone can change a label.** A condition reads the labels as the outcome is recorded. The ticket's
  history keeps what they were then, and names those taken off during the stage.

## When a ticket was a mistake

A ticket you [void](cli.md#void-a-mistake) follows no flow, and a flow set on a voided ticket or epic reaches
nobody. The Flows page, the Inbox, Analytics and a draft's test leave voided tickets out. Restore the ticket or
the epic, and its flow is back with it.

A `review:` comment or a plan document you retract no longer counts at a gate. An outcome that was already
recorded stands.

## Next

- [How an agent works a ticket](working-a-ticket.md#on-a-flow): the loop, with and without a flow.
- [Agent flows on the CLI](cli.md#agent-flows): every command and rule.
- [Approval gates](approval-gates.md): hold an epic for your review.
- [Autopilot runs](runs.md): let an agent take tickets through a flow by itself.
- How it is built: [design/flows.md](../design/flows.md).
