---
title: Handoff and resume
description: Pick up a ticket after an agent session dies, hits a usage limit or changes hands, exactly where it stopped.
---

# Handoff and resume

Use this page when an agent session ends in the middle of a ticket: it hit the
five-hour limit, the weekly quota ran out, or someone closed the terminal. The ticket
still shows who held it and how long they have been silent, and the worklog says
where to continue. Another session, or another agent in a different harness, takes
it over and carries on.

The example continues [Plans become tickets](plans-to-tickets.md). A later ticket
under the password reset epic, APP-12 "Lock the account after five failed resets",
is in Claude's hands when its session dies. Codex picks it up.

## 1. Before the interruption: checkpoint as you go

A handoff is only as good as what the last session left. Agents that follow the
protocol (see [How an agent works a ticket](working-a-ticket.md)) leave two things:

- a **branch pointer** comment at claim time:
  `staple comment APP-12 "Branch pointer: branch feat/reset-lockout, base 7d1e2f3."`
- a **worklog** replaced after every step, with *Done*, *Next* and *Files touched*:
  `staple checkpoint APP-12 --done "..." --next "..." --files "..."` (MCP `checkpoint`)
  writes all three in one call, and `--branch feat/reset-lockout` records the branch
  in the same write.

Both must be written before the interruption, because an interruption gives no warning.
A summary planned for the end of the session never gets written.

Staple holds the holder to it, through the CLI and MCP alike:

- While the holder's worklog is missing (nothing written since it took the ticket; a
  previous holder's does not count), incomplete (Done, Next or Files touched empty) or
  behind (the holder has kept writing on the ticket for an hour since it; silence such
  as a long build or a usage-limit pause does not count), its checkout, comments,
  documents and attempt milestones answer with a `worklog` field (and a `worklog …`
  line on stderr in the terminal) that says so and gives the checkpoint command.
- The holder handing the ticket on (any move out of active work, to review, done,
  blocked, todo or backlog, and a release) is refused with exit 2 `validation` until
  its worklog is current. A cancel is not checked. Neither is anyone who is not the
  holder: a person closing an agent's ticket, or freeing a silent holder's claim with
  `release --if-stale`. A person who claimed the ticket through the CLI or MCP is its
  holder and checkpoints like an agent; the web UI's actions are not checked.

### Get a reminder before the session stops

With Claude Code, Codex or Antigravity, [pair the session with the ticket](agent-hooks.md#request-reminders-or-pair-a-session-by-hand)
and add `--remind` when pairing. A stop can then prompt the holder for
a missing, incomplete or behind worklog. The agent still writes the
checkpoint. If a session dies before the hook runs, use the steps below.

## 2. See which claims have gone quiet

`staple ls` and `staple show` print how long each claim has been held, and how long
since its holder last wrote anything:

```bash
staple ls --status in_progress
```

```text
◆ ◐  APP-1     in_progress Password reset · epic
◇ ◐  APP-12    in_progress Lock the account after five failed resets @claude · held 2m · silent 2m
```

A working agent comments and updates its worklog, so its *silent* stays short.
During a long stretch that writes nothing, it sends `staple attempt heartbeat APP-12`
(MCP `record_attempt_event`, `event: "heartbeat"`) on its open attempt, which keeps
*silent* short too; `staple run drive` sends it for the sessions it launches, while their
process is alive. A dead session stops beating and goes on being silent. Only the
holder's own writes and heartbeats count; a heartbeat stays on the machine that sent
it, so another machine sees the holder's synced comments and worklog only. Agents read the same numbers from the `claim`
object in MCP `get_task`. In a real handoff the silence is usually hours; this
example uses minutes.

## 3. Take over the claim

A plain claim is refused while someone else holds the ticket:

```text
error(conflict): Checkout refused: status is "in_progress" (held by claude), expected one of todo, backlog, blocked. Pick a different task — do not retry.
```

To take it over, say how long the holder must have been silent:

```bash
# MCP: checkout_task with steal_if_idle_seconds
staple start APP-12 --steal-if-stale 2m
```

```text
stole ◐  APP-12    in_progress Lock the account after five failed resets @codex (was claude, silent 2m)
```

If the holder has written anything within that time, the takeover is refused by name,
so a live agent is never pushed off its work:

```text
error(conflict): Checkout refused: held by claude, active 0s ago. Pick a different task.
```

The takeover is on the record. `staple events` shows who took what from whom:

```text
64  2026-09-29T14:10:09  claim_stolen  {"identifier":"APP-12","previousHolder":"claude",…,"previousIdleSeconds":126,…}
```

## 4. Continue from the worklog

The new holder reads the ticket and the worklog, and picks up at *Next*:

```bash
staple show APP-12           # MCP get_task, include_documents: true
staple doc APP-12 worklog     # MCP get_document, key "worklog"
```

```text
## Done
- Failed-attempt counter on the reset form (b7c8d9e).

## Next
- Lock after the fifth failure and email the owner.
```

The branch pointer comment says where the code is. From here it is the ordinary
[loop](working-a-ticket.md).

## On a ticket that is on a flow

A ticket on a [flow](flows.md) keeps its place through all of this. A release, a takeover or a dead session
leaves its stage and round as they were, and the next session is told the stage when it claims the ticket.

- **Handing on is an outcome.** Moving to the next stage is `staple flow record`, which asks for a current
  worklog like any other handoff, and for the stage's other gates. The agent keeps its claim between stages
  it can work.
- **Some handoffs are asked for.** Where a review has to come from another session, the session that did the
  work checkpoints, releases the ticket and stops. The next one claims it for the review.
- **The ticket can move under its holder.** When a person puts it on another version, the holder reads
  `flowMoved` on it, and works from where it is now.

## Just saying "continue"

With the protocol in the repository, a new session needs no briefing. In Claude Code,
Codex or any connected agent, say:

> continue

The agent reads the inbox, lists the claims in progress (`staple ls --status
in_progress`), finds the silent one, takes it over, reads the worklog and carries on. If it has to ask you where to start, the last worklog was too thin.
That is worth fixing in the protocol, not in the prompt.

## Catching up on work that sat idle

When a ticket or epic has been paused for days while the default branch moved on, run a
read-only catch-up briefing before continuing:

```bash
staple catchup                  # open tickets in this workspace with drift or staleness signals
staple catchup APP-12           # one ticket, or an epic with its open descendants
staple catchup APP-12 --json    # MCP: catch_up
```

It inspects saved pull requests (merged, closed without merging, failing checks), local
git drift since the ticket's recorded `base`, files changed on the default branch that
overlap with the ticket's worklog or branch, silent claims, worklog standing, and open
`blocks` dependents (the blast radius if you decide to drop the ticket). Like `attention`,
it is read-only and never touches GitHub, git, or ticket status.

## Free a claim without taking it

To hand a dead session's ticket back to the queue instead of working it yourself:

```bash
staple release APP-12 --if-stale 2h    # MCP release_task with if_idle_seconds
```

The ticket returns to `todo` and the next agent to ask takes it.

## What staple never does on its own

- **Nothing expires.** No timer frees a claim. Silence is information, and takeover
  is a step someone chooses. Agents are told to take over only when a person asks
  them to continue, never because a ticket looks abandoned.
- **Dependencies and gates still apply.** A takeover is refused while the ticket
  waits on unfinished work or on an [approval gate](approval-gates.md), however long
  the holder has been silent.
- **A claim covers this machine.** Another computer that shares the workspace through
  [cloud sync](cloud-sync.md) can hold the same ticket at the same time, unless the
  agent takes a lease with `staple cloud lease acquire APP-12`.

Durations take `90s`, `30m`, `2h`, `3d` or a number of seconds.

## Next

- [How an agent works a ticket](working-a-ticket.md): the loop, and the worklog in it.
- [Agent flows](flows.md): the stages a ticket goes through, and who may review it.
- [Autopilot runs](runs.md): one agent works a scope ticket after ticket.
- [Cloud sync](cloud-sync.md): hand work between two machines.
