---
title: Milestones and goals
sidebar_label: Milestones and goals
description: Put a target date and a goal on work from one or more epics, order it, track progress, and mark each goal criterion with evidence.
---

# Milestones and goals

Use a milestone when a set of work has a date or a purpose of its own: a beta, a
release, the end of a quarter. A milestone gathers epics and tickets from anywhere in
the tree without moving them, gives them an order, a target date and a goal, and tells
you how far along it is and whether the goal is met.

The example turns the password reset epic from
[Plans become tickets](plans-to-tickets.md) (APP-1) and the flaky test filed on
[The pickup queue](queue.md) (APP-10) into an "Account recovery beta" due on 30 October.

## 1. Choose the workspace

New workspaces include milestones. Create the milestone in the workspace that
owns the goal. Its members contribute to progress and pickup. You can also
[reference work](#reference-work-across-workspaces) that belongs elsewhere.

## 2. Create the milestone with its goal

The goal is a list of criteria: what must be true for the milestone to count as
reached. `--from-epic` makes an epic its first member. `--preview` shows what would
happen and writes nothing:

```bash
staple milestone new "Account recovery beta" --from-epic APP-1 --target 2026-10-30 \
  --criteria "A user can reset a forgotten password from the email link;Reset tokens expire after 30 minutes;The user guide documents the flow" \
  --preview
```

```text
would create  Account recovery beta  (milestone, target 2026-10-30)
  + member  APP-1  at 1
hierarchy changes: none
```

Run it again without `--preview` to create it (MCP `create_milestone`). It becomes
APP-11. Dates are calendar days in UTC; `--start` sets an optional start day, and
`staple milestone set` changes dates and criteria later.

## 3. Add work from anywhere

```bash
staple milestone add APP-11 APP-10   # MCP add_milestone_member
staple milestone mv APP-10 --at 1    # first in line: MCP move_milestone_member
```

Joining a milestone changes nothing about a ticket: it keeps its epic, its
dependencies and its status. The epic's tickets come along with it, and tickets you add
to the epic later join the milestone too. A ticket belongs directly to at most one
milestone; `staple milestone mv <ref> --to <milestone>` moves it to another.

### Reference work across workspaces

Suppose the reset flow needs a library that the SDK team owns. In **Settings →
Labs**, a person can turn on **Cross-workspace coordination** in the milestone
workspace (`app`). It starts off. The web controls also require the
[unified workflow](unified-workflow.md) on this computer.

```bash
staple milestone add APP-11 SDK-3 --ws app
staple milestone add APP-11 APP-12 --reference --ws app
staple milestone stream add APP-11 --workspace sdk --name "Reset library" --ws app
staple milestone checkpoint add APP-11 2 SDK-3 --ws app
staple milestone show APP-11 --ws app --json
```

A foreign number creates a reference automatically. Use `--reference` for
a local ticket that should keep its current home. References leave progress,
pickup order and inherited instructions unchanged. Streams group existing work
by workspace or epic. Open **Work** to see the groups and **Map** to inspect
[dependencies](epics-and-dependencies.md#choose-a-dependency).

**Verified with** links SDK-3 to the second checkpoint. The link itself
leaves the verdict unchanged. To cite the finished ticket as evidence, run
`staple milestone criterion APP-11 2 --met --evidence SDK-3 --ws app`.
Ticket evidence follows renumbering. Document evidence stays local.

Turning coordination off leaves saved references, links and evidence visible.
Edits to these links return `feature_off`. Ordinary local membership and marks
remain available. If the SDK workspace is unavailable, the reference reads
**Not on this computer**. To remove it while offline, use its saved `issueId`
from `references` with `staple milestone rm APP-11 <issueId> --reference --ws app`
while coordination is on.

### Track source revisions

Suppose APP-4 uses the reset library from SDK-3. You want to know when a
release needs another compatibility check, even after APP-4 ships. Enable
**Cross-workspace coordination** in both workspaces. Declare the source in
`sdk` and link the consumer in `app`.

```bash
staple source set SDK-3 --ws sdk --name "Reset library" --kind tags \
  --repo github.com/example/reset --pattern 'v*' --next-release v1.21
staple link SDK-3 APP-4 --type may-affect --ws app
staple source show SDK-3 --ws sdk --json
```

Use **May affect** for an advisory link. Choose a
[contract](cli.md#producer-contracts) instead if pickup must wait for agreement.
Both links pin the revision the consumer started against. Checkout records
the time immediately, and Staple resolves the pin when it can read the source.
A link added after work started gets an assumed pin at link time. It supplies
no proof that anyone checked the work.

Choose what counts as a revision with `staple source set`.

| Kind | What advances the source |
|---|---|
| Repository paths (`paths`) | Use `--repo` and repeat `--path` for files, directories or patterns. `rN` counts first-parent commits touching those paths. A merge counts once. Staple compares a SHA-256 digest of matching `git ls-tree -r` entries, so a revert to identical content reads **Current** again. |
| Release tags (`tags`) | The latest matching tag reachable from the tracked branch defines the release. Prereleases are excluded unless you pass `--prereleases`. Optional `--path` filters changes. `--next-release` names the draft. Only a tag publishes it. |
| Ticket outcome (`outcome`) | Each transition into a done status counts, including completion after a reopen. A linked pull request with a recorded merge time after the first completion also adds a revision. |
| Manual (`manual`) | For a policy or specification outside Git, record each change on its producer, for example `staple source bump SDK-8 --ws sdk -m "Tokens expire after 30 minutes"`. The first bump is `r1`. |

**What this computer can see.** Staple reads local Git refs and never fetches.
For a global workspace, map the remote to a clone in
[`sources.repositories` in config.json](configuration.md#local-clones-for-tracked-sources).
Staple tries `--branch` first, then the remote's default branch, remote
`main` or `master`, then local `main` or `master`. Checking out a feature
branch or editing files leaves the tracked ref unchanged. With no usable
clone or ref, the source reads **Not tracked here**.

`source show` reports the last fetch from the modification time of `FETCH_HEAD`
when available. A shallow clone shows a short commit ID in place of a path
revision number. If the recorded commit is missing, **Ahead of this computer**
means you need to fetch to compare. The ticket can show **Current** with a
hint about the other computer. Fetch the branch and tags yourself, deepen
the clone if needed, then check again. Inconclusive ancestry reads **Unknown**.

### Review watched paths

Suppose API-4 tracks `schemas/`. The invoice page uses `schemas/invoice/`
and the meter uses `schemas/usage/`. In **Relate**, give each **Contract**
or **May affect** link the paths that consumer watches. An empty scope
watches the whole source. Paths must fit inside the source's tracked paths.

If r2 and r3 change only invoices, the meter stays **Current** without a
verdict. The page gets one **Behind** review from r1 to r3. An answer
already recorded at r2 leaves only r2 to r3 to check. Matching a path says
where to look. Only a person or agent can judge compatibility.

Open **See what changed** from the ticket, Inbox or milestone. The Source
Review dialog shows the revision range, affected tickets and matching files.
Expand files outside the watched paths for context. A comparison lists up
to 300 files and opens up to 20, with a limit of 2,000 lines or 256 KB per
file. Inspect larger files in the repository. If the clone is missing,
**Not tracked here** means the comparison is unavailable.

Select tickets with the same starting revision for a bulk answer. Review
other starting revisions separately. If the source moves while the dialog
is open, refresh and check the new revision. If another reviewer answered
first, inspect their decision. Retry only the tickets that were refused.

| Decision | What happens |
|---|---|
| **Verify at rN** | Record evidence such as a CI run, ticket, attachment or test note at the revision checked. |
| **File follow-up** | Create a linked task in the consumer's workspace. It inherits the relation and watched paths and joins coordinated milestones that hold the consumer. The original stays done. |
| **Not affected** | Record who decided and why. This clears the review without claiming a test ran. |

A follow-up takes its own pin at checkout. The consumer stays behind with a
link to the follow-up and leaves the decision count. Once the follow-up is
done and verified at that revision or later, the consumer shows **Verified
via** the linked ticket. Cancellation or completion without verification
brings the review back. A person can [withdraw a mistaken answer](cli.md#verify-consumers).
See [review tasks](queue.md#source-review-tasks) for agent pickup.

### Verify a source change

Read **Compatibility** and **Verification** separately in Readiness. A ticket
can be **Current** and **Not verified**. A pin records where work started,
whereas verification records what someone checked.

1. APP-4 shipped against v1.20. New commits on the tracked branch make it
   **May be behind**. A draft raises no Inbox row. Before the first release,
   the source reads **No release yet** and verification must wait.
2. Once v1.21 is tagged and visible here, APP-4 reads **Behind**. A previous
   verification now reads **Re-verify**. The Inbox groups affected tickets by
   source revision. Inspect the changes and run the relevant checks.
3. Record the result on the consumer. **Done tickets stay done.** Staple
   never reopens them automatically when a source moves.

```bash
staple verify APP-4 --ws app --source SDK-3 --expected v1.21 \
  --evidence https://ci.example.org/runs/42
```

This records the actor, revision and evidence, clears **Behind** for this
source and shows **Verified**. If the change cannot affect the ticket,
explain why instead.

```bash
staple verify APP-4 --ws app --source SDK-3 --expected v1.21 \
  --not-affected -m "Only the desktop client uses the changed method"
```

This clears the warning without adding a verification. If closing a ticket
while it is still behind, explain why with `--behind-reason`.
See [single and bulk verification](cli.md#verify-consumers) and
[MCP verification](mcp-tools.md#verify-a-source).

## 4. Put it in the queue

```bash
staple queue add APP-11 --at 1
```

A milestone in the [pickup queue](queue.md) takes one place and expands to its members
in the order you gave them. Reorder the members and agents feel it on their next ask.

A foreign stream says *taken from the sdk queue* when `sdk` owns the work.
Its tickets stay there. To work both parts of APP-11, start a
[run in each workspace](runs.md#run-a-milestone-across-workspaces).

Within each stream, `blocks` waits for the producer to finish or be cancelled.
`contract` waits for agreement. If the producer workspace cannot be read,
either link holds pickup. `verified-with` and `may-affect` never hold a start.
A stream card marked **Speculative** means work can proceed against an
agreed contract while the producer finishes. See [the pickup rules](queue.md#when-dependencies-hold-pickup).

## 5. Mark each criterion with evidence

staple never decides on its own that a criterion is met. An agent or a person marks it
and says why (MCP `mark_milestone_criterion`):

```bash
staple milestone criterion APP-11 2 --met --evidence APP-2 -m "The expiry test passes"
staple milestone criterion APP-11 3 --met --evidence APP-5
```

Evidence is a ticket (`APP-2`), a document on a ticket (`APP-2:plan`) or plain text.
Staple reads a standalone number such as `iOS-17` as a ticket, regardless of case.
For a note, add context, for example `--evidence "Tested on iOS-17"`.
A ticket counts only while it is done, so a mark made early waits for the work (below).
If that ticket is reopened, the criterion reads `unknown` until it is done again. If
the criterion is reworded, mark it again. Use `--unmet` with a note to record what is
missing.

With coordination on, marking a checkpoint met in the web UI saves the
readable source revisions of its **Verified with** tickets. A confirmed
change since that snapshot can put the checkpoint under **To re-verify**
in Readiness. A draft alone cannot. Check the evidence and mark the
checkpoint again. Verifying a consumer and judging the checkpoint are
separate decisions.

For example, a checkpoint met at r1 reads **To re-verify** after a confirmed
move to r3. Its verdict is `unknown`, which prevents a goal run from reaching
`goal_met`. Check the linked work and mark it met again with fresh evidence
to replace the snapshot. To reopen it explicitly, give a reason.

```bash
staple milestone criterion APP-11 2 --unmet -m "The receipt omits the new currency"
staple milestone criterion APP-11 2 --met --evidence sdk:SDK-3
```

A ticket from another workspace counts when done. An open ticket waits,
and a workspace missing on this computer leaves the evidence unknown.

Two devices can disagree while they are apart. A criterion marked on one device and
removed on another, or marked on both at once, leaves a mark that counts for nothing:
the removed one's, or the earlier of the two. The goal lists it under the criteria as
cleared (`goal.cleared`), and the next edit of the criteria drops it.

### Coordination flow gates

Use `staple gate check APP-11 --json` on a milestone or a ticket. Read
`passed` and each result's `blocking` and `notes` before continuing. The
command checks all three blocks by default. Select a subset with
`--blocks sources-current,verified-current`.

| Block | What it checks |
|---|---|
| `sources-current` | No confirmed **Behind** change or outstanding follow-up. A draft alone can pass. |
| `verified-current` | Tracked work has a current verification, verified follow-up or **Not affected** answer. A pin alone is insufficient. |
| `checkpoints-met` | All linked checkpoints on the ticket, or every criterion on the milestone, are met. **To re-verify** blocks this gate. |

Sources unavailable here are noted. With coordination off the blocks pass
with an explanation. Existing pickup dependencies still apply. MCP
`check_flow_gate` and `GET /api/flow-gates/check?ref=APP-11&blocks=checkpoints-met`
return the same assessment.

## 6. See where it stands

```bash
staple milestone show APP-11      # MCP get_milestone
```

```text
APP-11 · Account recovery beta
state active · status backlog · target 2026-10-30 · start none · revision 3
progress 2/6 33% · 6 leaves
pace     no_estimate: 2/6 leaves done; nothing open is estimated, 31 day(s) to 2026-10-30. (labor 2h, remaining —, partly planned)
goal     1/3 met
   1. unknown A user can reset a forgotten password from the email link
   2. met     Reset tokens expire after 30 minutes  [APP-2]
   3. unknown The user guide documents the flow  [APP-5]  (marked met, but its evidence does not hold yet: APP-5 is backlog, not done)
members
   1. APP-10    backlog     Login test is flaky on CI · bug
   2. APP-1     backlog     Password reset · epic
next     APP-10 (queue position 1)
```

- **progress** counts the tickets that do the work, each once; epics are not counted
  on top of their tickets, and cancelled work leaves the count.
- **pace** compares the open work's estimates with the days left. Estimate the open
  tickets to get `on_track` or `behind` instead of `no_estimate`.
- **state** is `planned`, `active`, `overdue` (the day after the target), `done` or
  `cancelled`.
- **next** is the ticket an agent would take first inside this milestone, with its
  position in the pickup queue (`staple queue`), not its place among the members.
  Queued work comes first; after it, the milestone's own work in the member order
  you set.

`staple milestone ls` lists every open milestone on one line each. In the web UI, the
**Milestones** page shows each open milestone as a section with the same progress,
pace and next ticket, then its goal and its work in order, where you reorder, add and
remove members. Finished ones wait on its **Finished** line
([Web UI tour](web-ui.md#6-milestones-dated-plans)). A milestone's details show the
goal with its evidence, and **Show in Milestones** opens its section there. A link
names the milestone: `?view=milestones&focus=APP-11`.

With the [unified workflow](unified-workflow.md#milestones-open-and-shipped) Labs
experiment on, **Open** lists plain and roadmap milestones together. Undated
milestones appear under **No date**. An empty undated roadmap milestone appears
there once it has features, work, a queue position or goal criteria. **Shipped**
includes finished roadmap milestones. Unused archives stay in Roadmap history.

Click a milestone's name for Overview, Work and Map. Roadmap milestones add
**Features** and **Show on Roadmap**. In Work, **From plan** marks rows managed
through their feature. You can reorder and remove the members you added yourself.
A milestone whose work spans
workspaces, tracks a source or has a checkpoint edge also shows its streams, sources
and a Readiness tab. A task's row shows its horizon (`◇ Now`) beside its milestone chip,
so putting it in a milestone no longer hides the horizon its epic is on.

## 7. Sign it off

A milestone closes itself when the last of its work is done, the way an epic does. To
sign it off yourself first, [gate](approval-gates.md) it:

```bash
staple gate APP-11 --owner VP
```

The gate holds the milestone's close until you
[approve it](approval-gates.md#4-decide). Unlike a gate on an epic, it does not hold
the members: agents keep working them.

> [!NOTE]
> Leave this step out if you plan an [autopilot goal run](runs.md#goal-runs-over-a-milestone)
> over the milestone: the run opens its own gate for you. A gate you open yourself
> stops a goal run; approve it, then start a new run.

## Next

- [Autopilot runs](runs.md): let an agent work the milestone until its goal is met.
- [The pickup queue](queue.md): how milestones and epics share one order.
- [Planning](plan.md): horizons are milestones whose members come from the ideas on them.
