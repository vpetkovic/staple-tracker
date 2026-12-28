---
title: The pickup queue
sidebar_label: Pickup queue
description: Set the order agents take work in, see what comes next and why, and choose whether that order is advice or a rule.
---

# The pickup queue

Use the queue to tell agents what comes first. Without it, agents take ready work by
status and priority. With it, you put epics, milestones and single tickets in the order
you want them done, and every agent that asks what to take next gets the first ticket
in that order it can actually work.

The examples use the password reset epic (APP-1) from
[Plans become tickets](plans-to-tickets.md), plus an audit log epic (APP-7, with APP-8
and APP-9, which waits on APP-8) and a flaky test (APP-10), filed the same way.

## 1. Queue work in order

```bash
staple queue add APP-10     # the flaky test first
staple queue add APP-1      # then password reset
staple queue add APP-7      # then the audit log
```

MCP: `enqueue_task`. In the web UI, open the **Queue** view and use *Add to queue*,
or a row's `⋯` menu. *Queue* in the rail says how much of the plan is ready ("8 ready"),
or *none ready* with an amber dot when the plan holds work and nothing in it can be taken;
hover it with the rail as icons to read the next pick. With the [unified workflow](unified-workflow.md) on, a started
feature's page has **Queue** too.

## 2. Read the order

```bash
staple queue        # MCP list_queue
```

```text
queue revision 3
  1  APP-10    backlog     Login test is flaky on CI                      → 1   eligible
  2  APP-1     backlog     Password reset                                 container (4)
      APP-6     Rate-limit reset requests per address          → 2   eligible
      APP-3     Send the reset email                           → 3   eligible
      APP-4     Reset form sets the new password               → 4   eligible
      APP-5     Document the reset flow                        → 5   blocked APP-3, APP-4, APP-6
  3  APP-7     backlog     Audit log                                      container (2)
      APP-8     Record sign-ins                                → 6   eligible
      APP-9     Show the audit log to admins                   → 7   blocked APP-8
```

The numbers on the left are your plan. An epic or milestone in the plan stands for the
open tickets under it, listed beneath it; agents are handed those tickets, never the epic.
The `→` numbers are the order agents actually receive, and the word after each says whether
a ticket can be taken now.

The queue never lifts a blocker, a gate or another agent's claim. A blocked ticket
keeps its place and is skipped until it is free. A finding that blocks a ticket can
appear just ahead of it. The `blocks` label names the ticket it holds up.

### Follow-ups

File a separate finding with `staple new "Improve error details" --found-in APP-8`.
Leave it out of the plan, parent hierarchy and milestone. If APP-8 cannot finish
without it, add `--blocks`. Scoped pickup includes these blockers automatically.

Use `staple queue next --scope follow-ups` to pick a detached finding by priority,
then proximity to active work, then oldest first. By default these findings stay
among ordinary unqueued tickets. A person can set `queue.followUps` to `band` to
show them between the plan and other unqueued work. Urgent findings and those
waiting at least 14 days appear in Attention by default.

## 3. Ask what is next

```bash
staple queue next                  # MCP next_task
staple queue next --scope APP-7    # only inside one epic or milestone
```

```text
next     APP-10 (position 1) Login test is flaky on CI
```

This is what agents ask before they claim anything. When the answer passes over
tickets, it says why: held by another agent, blocked, or waiting on a gate.

### When dependencies hold pickup

The queue, checkout and [autopilot runs](runs.md) check the same links.
Suppose the reset form needs a library from SDK-3. Choose the link by
what the form needs before work can start.

| Link | When the form can start |
|---|---|
| `blocks` | Once SDK-3 is done. Cancelling the blocker also clears this hold. |
| `contract` | Once the SDK team agrees to the contract. Finishing SDK-3 alone does not count as agreement. |
| `verified-with` | This link never holds a start. It names work to check at a milestone checkpoint. |
| `may-affect` | This link never holds a start. It flags changes to check. |

If this computer cannot read the producer workspace for a `blocks` or
`contract` link, pickup waits. Saved gates still apply with coordination off.
A [milestone stream](milestones.md#reference-work-across-workspaces) from
another workspace says *taken from the sdk queue*. Only that queue hands
out its tickets.

### Speculative work

**Waits on agreement** becomes **Ready · speculative, against SDK-3** when
the SDK team agrees and the other holds have cleared. The agent can build
against the agreed revision while SDK-3 is still open. Staple derives this
label on each read from all agreed, unfinished producers. There is no ticket
flag to set or clear.

If the team revokes agreement or cancels SDK-3 during a claim, the row reads
**Working · alex · agreement revoked**. The agent keeps the claim and sees
[what changed](working-a-ticket.md#when-something-gets-in-the-way). An
**Agreement revoked** row appears in Inbox. A fresh start waits again.

### Source review tasks

After a confirmed source change, run `staple source reconcile --ws app`
or call MCP `reconcile_reviews` in the consumer workspace. Repeating it
updates the same open task for each affected consumer and source. It also
retires checks that no longer apply. [Watched paths](milestones.md#review-watched-paths)
can spare a consumer entirely.

- For done or unclaimed work, Queue puts a review ahead of unstarted work.
  This is a real task with `origin_kind = 'source_review'` (`originKind` in
  JSON). It links back to the consumer and adds nothing to milestone progress.
- For work in flight, the claimant sees **Behind** in the next handoff or
  resumed run. Keep the claim and inspect the named revision. No second
  worker needs to pick it up.

Answer on the **consumer** using [`staple verify`](cli.md#verify-consumers) or
MCP `answer_source`. Recording the verdict closes the review automatically.
Trying to mark the review done first is refused. To close the consumer
itself while still behind, explain why with `--behind-reason` or MCP
`behind_reason`. The explanation leaves the source review unresolved.

### File overlaps

Two tickets can be ready and still change the same file. To give the queue
an early warning, name the paths you expect to change.

```bash
staple update APP-4 --paths src/reset.ts,test/reset.test.ts
staple overlaps --json
```

Staple compares tickets in the same repository, including sibling worktrees
and nested workspaces. It recognises a shared Git directory or a matching
normalised remote URL. It reads the recorded branch first
(`git diff --name-only <base>...<branch>`), then adds paths from **Files
touched** in the latest worklog and the ticket's declared `paths`. A branch
on another machine that has not been fetched here appears in
`uncheckedBranches`. Staple never fetches it for this check.

**Before pickup.** `queue next` and `checkout` predict overlaps when the
candidate has declared paths, a recorded branch or files in its worklog.
Otherwise `predictionSkipped` reads `no_declared_paths_or_branch`. A skipped
check tells you nothing about which files the agent will change.

The Queue tag shows the workspace's [overlap policy](configuration.md#workspace-settings).

- **Overlaps: warn** is the default. **Ready · overlaps APP-3** can be
  taken. The warning includes unmerged branches still in `in_review`.
- **Overlaps: hold** skips **Held · overlaps APP-3** while the other claim
  is live. Work in review does not hold pickup. Checkout exits 10 with
  `detail.code` set to `overlap_hold`. A person can authorise
  `staple start APP-4 --override -m "We agreed to edit separate functions"`.

**During work.** A checkpoint, a branch update or an attempt heartbeat
checks for observed overlaps. Both policies let the write through and keep
the work running. `overlapWarnings` names the other ticket and shared files.
In **Inbox → Updates → Overlap**, shared paths on several branches can
appear as one update. Choose **View evidence** to compare any pair. The
details show both tickets, claims and where each path came from. A linked
PR is shown when its cached head matches the local branch. A branch the
computer cannot read is labelled unavailable when other evidence still
identifies a match.

Several branches can carry the same change after a squash merge or from
a parent PR. Staple checks whether those paths already match the default
branch. A match with an open stack parent counts as inherited only when
the other ticket represents that parent at the verified commit. A third
branch editing the same file still gets a warning. A worklog or declared path is independent
evidence of intent. These explanations leave the pickup policy unchanged.

The warning goes away when the paths stop overlapping or a ticket leaves the
comparison, for example after completion or a verified merge of a reviewed
branch. **Mark read** moves the update to this browser's **Read** list.
Unrelated commits leave it there. New direct matches or changed shared
paths can bring it back to **Unread**.
A real hold on a queued ticket appears in **Needs you → Coordination decisions**.
You can wait for the other claim to end or review the exact pair. In **Waiting**
you can check a requested release. The **Overlap** panel in Autopilot also
shows coordination details.

Only a person can [decide what to do](cli.md#file-overlaps). The Inbox asks
you to confirm the tickets and file set. If the claim changed, review it again.

- **Defer** asks one agent to checkpoint and release at the next handoff
  (`releaseRequested`). **Held · deferred for APP-3** keeps that ticket
  out of pickup while APP-3 holds the files.
- **Proceed anyway** clears the warning for this pair of tickets and this
  set of files on this computer, including later checkouts. A changed set of
  shared files can raise a new warning.

## 4. Change the order

```bash
staple queue mv APP-7 --before APP-1    # MCP move_queue_entry
staple queue rm APP-10                  # MCP dequeue_task
staple queue prune                      # MCP prune_queue: drop finished
```

In the Queue view, drag an entry by its number, use Alt-↑ and Alt-↓ (Alt-Home and Alt-End
for the ends), or the row's `⋯` menu. Finished work stays in the plan,
skipped, until you prune it, so a ticket that is reopened gets its old place back.

Leave the plan to people: `.staple/AGENTS.md` tells agents to follow the queue, not
edit it.

## 5. Choose advisory or strict

Choose how closely agents must follow the order you set.

- **Advisory** (the default): the queue orders the ready list and answers
  `queue next`, but an agent can still claim any ready ticket. Use it while you are
  the one steering, and the order is a strong hint.
- **Strict**: claiming a ticket is refused while an earlier ticket in your plan can be
  taken. Use it when several agents work unattended and the order matters, for
  example when later work builds on earlier work in ways the dependencies do not
  capture.

```bash
staple settings set queue.policy strict     # MCP set_setting
```

Under strict, an agent that reaches past the plan gets exit code 10 and the ticket to
take instead:

```text
error(out_of_order): APP-3 is later in the queue than APP-10, which is ready. Take APP-10, or ask a human to reorder or override.
```

An empty plan never refuses a ticket for order. The overlap policy applies
even to work outside the plan.

## 6. Take something out of turn

When you need one ticket done now, you do not have to reorder the plan. Claim it with
a reason:

```bash
staple start APP-3 --override -m "The email provider trial ends Friday"
```

The claim goes through, the reason is recorded on the ticket, and the plan is
unchanged. The next agent still gets APP-10 first. An override never gets past
a local blocker, an approval gate or another agent's claim.

## 7. Queue only estimated work

To keep unsized work out of the plan, turn on `queue.requireEstimate`:

```bash
staple settings set queue.requireEstimate true     # MCP set_setting
```

From then on `queue add` refuses a ticket with no estimate, and an epic or milestone
whose open tickets include one with no estimate, naming each:

```text
error(validation): APP-7 has open work with no estimate: APP-9, APP-12. queue.requireEstimate is on; estimate them first (staple estimate, MCP set_estimate), or ask a person to queue it anyway with an override and a reason.
```

The check runs when work is added. Entries already in the plan stay, and a ticket
added later under a queued epic is not checked. To queue unsized work anyway, give a
reason from the CLI or MCP (the web UI shows the refusal and offers no override):

```bash
staple queue add APP-7 --override -m "Sizing it after the spike"
```

The reason becomes the entry's note, and the ticket's history records who did it.

## Next

- [Milestones and goals](milestones.md): queue a dated plan that spans several epics.
- [Autopilot runs](runs.md): let one agent work the queue ticket after ticket.
- [Planning](plan.md): queue a whole horizon and set how far agents take it.
- [Configuration](configuration.md): the `queue.policy` and `queue.requireEstimate` settings.
