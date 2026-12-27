---
title: Autopilot runs
description: Let one agent work an epic, a milestone or the whole queue ticket after ticket, watch it, pause or stop it, and know why it stopped.
---

# Autopilot runs

Use a run to let an agent keep going without you: every ticket in an epic, a milestone
or the whole queue, one after another, until the work is done, a budget runs out, or
something needs you. After each ticket, staple decides whether the run goes on, not
the prompt. A run never merges: it leaves branches and draft pull requests for you.

The examples use the audit log epic from [The pickup queue](queue.md): APP-7, with its tickets APP-8 and APP-9 (APP-9 waits on APP-8).

## 1. Start a run

```bash
staple run start --scope APP-7 --max-tickets 5 --until 4h    # MCP start_run
```

`--scope` is an epic (or any ticket with children), a milestone, or `queue` for the
whole [pickup queue](queue.md). The run takes tickets in queue order. The budget is
optional: `--max-tickets`, `--until` (`90m`, `4h`, or a date and time), and
`--ceiling 80` to stop once your provider's usage limit is 80% used.

### Work on follow-ups

Use `staple run start --scope follow-ups` to work through detached findings
directly. This scope skips planning steps and takes findings even when other
runs leave them parked.

An epic, parent or milestone run always includes finding blockers. It leaves
optional findings parked by default. For example, to take up to two critical or
high priority findings when no primary work is ready, use
`staple run start --scope APP-7 --followups drain_high --followup-cap 2`.
Use `drain_all` for all priorities or `park` to leave them for later.
The cap defaults to 3 and accepts 0 through 50. Each new finding also counts
toward `--max-tickets`. A milestone run only takes optional findings while
waiting on others. Check `staple run status` for drained and parked counts.

## 2. Choose how it is driven

Something has to open a session for each ticket. Pick one:

| Way | Use it when | How |
|---|---|---|
| **`run drive`** | You want it unattended. Each ticket gets a fresh headless session and a clean context | `staple run drive --scope APP-7 --agent claude` (or `codex`, or `custom --command "…"`); it starts the run too |
| **Stop hook** | You are in a Claude Code, Codex, Antigravity, Gemini CLI, Cursor, Copilot CLI, Droid or Qwen Code session and want it to carry on there | Once: `staple run hook install <client> --print`, paste into your settings. An Assist hook you already have works too. Then `run start`, and `staple run hook bind --provider <client>` in the session. [Example](#pairing-a-task-or-driving-a-run) |
| **Instructions only** | Your agent has neither | `run start`, then tell the agent: "after each ticket, call `staple run continue` and do what it says" |

`run drive` prints each step:

```text
take     APP-8 Record sign-ins
ended    APP-8 exited 0 after 1s -> the tracker reads the outcome
recorded APP-8 done
wait     waiting_on_others: Nothing in scope is workable for this run now; APP-8 (unavailable), APP-9 (blocked) still open. (again in 60s)
```

Sessions finish by moving their ticket to `in_review`, and review counts as open work.
Here APP-9 waits on APP-8, so the run waits for your review. Close reviewed tickets as
the run goes, or pass `--finish done` to let sessions close their own.

Each session is told to work on its own branch, keep a plan and worklog on the ticket,
run the repository's checks, and record an adversarial review before handing on.
The driver also checks the latest `worklog`: it must be written during that session
and contain Markdown headings **Done**, **Next**, and **Files touched**, each with
content. Write "none" when appropriate. Comments do not substitute for a worklog.
A missing, older or incomplete checkpoint fails the session as `no_worklog`.
On a ticket that is on [a flow](cli.md#leave-a-stage) the flow's gates decide instead: a session hands it
on by an outcome, and one handed on by a status past its flow fails as `past_flow`. Its brief is
[the stage the ticket is at](cli.md#the-stage-wherever-you-read-the-ticket). A session goes on through the
stages it can work, and ends where an outcome takes the ticket to a review that has to come from another
session. The next session gets the same ticket back with that stage, and it counts as one ticket.
Where a person decides, the ticket waits in their Inbox and counts as handed on: the run works the rest
of its scope, and waits when that ticket is all that is left. It starts every session with the agent you chose: a stage that
wants another provider's review needs a run, or a session, of that provider.
Interactive run hooks ask for the same checkpoint before advancing, using the
current ticket tenure as the cutoff. Human stop and loop-limit escapes still apply.

While a session's process is alive, the driver sends a heartbeat on its ticket's attempt
on every poll (at most every 10 seconds), so a session that reads and thinks for an hour
without writing is never mistaken for a dead one and `checkout --steal-if-stale` refuses it.
When the process exits, the heartbeats stop and the claim goes quiet on its own.
`--instructions <file>` adds your repository's rules. Sessions get the permissions your
Claude Code or Codex setup allows, no more. `--dry-run` prints the next ticket, the
command and the brief, and starts nothing.

### Pairing a task or driving a run

A session that checks out its own ticket needs no pairing. With an assist
installation it connects on its next stop. Use
[`run hook pair`](agent-hooks.md#request-reminders-or-pair-a-session-by-hand)
to request checkpoint prompts, or to attach a session Staple could not
identify. Pairing leaves the current attempt and saved forecast in place.
Use `run hook bind` with an assist or the default Autopilot installation to let
a session advance a run. Observation leaves run bindings alone. Install and bind with
the same [client name](agent-hooks.md#choose-what-a-stop-should-do). This is Codex.

```bash
staple run hook install codex --user      # once, unless an assist hook is installed
staple run start --scope APP-7
staple run hook bind --provider codex     # from the session that will do the work
```

Without `--provider`, `bind` assumes `claude`. In any other client it then waits for a
Claude Code session, and yours does not advance the run.

### Scale workers within one initiative

For independent tickets under one epic or parent, prepare a separate checkout
or Git worktree for each worker. Pass its directory once per extra worker.

```bash
staple run drive --scope APP-7 --agent claude --cwd /work/a --worker-cwd /work/b --dry-run
```

Check the directories and actors, then remove `--dry-run` to start. The second
worker uses your actor name with `-2` appended. Both share the workspace tracker
and claim different ready tickets. If APP-9 depends on APP-8, only APP-8 starts.
An idle worker waits without a provider session and can take a ticket when the
dependency clears. It stays within APP-7. Each directory adds capacity for one
session and must already exist, outside the other directories. The driver
refuses a worker name that already holds a ticket in the initiative. Each
session checks its branch base for prerequisite commits before making changes.
If it cannot verify them, it leaves a comment and exits.

This option starts a new team. Existing runs, the workspace queue, milestone
goals and runs with `--max-tickets` use the single-worker command. A failure
streak, a change to the main branch or a driver error stops the team started by
this command. After an interruption, resume each worker with its own run ID and
original `--cwd`.

## 3. Watch it

```bash
staple run status          # MCP run_status
```

```text
run 888bc3df-1f29-4ac7-bf25-4b7cc74ccf41  active  claude over issue APP-7
  started 2026-09-29T14:44:36.749Z · 1/5 tickets, until 2026-09-29T18:44:36.749Z · 0 done, 0 failed, 1 open
    1  APP-8     open
  continues: 1 workable in scope
```

In the web UI, the **Autopilot** page (`g` then `a` with the
[unified workflow](unified-workflow.md) on) lists every run and shows one in full: what
it is working on, its limits, each ticket it took and what is next, with **Pause**,
**Resume** and **Stop**. *Autopilot*'s row in the sidebar says how many are live and what
they are doing, and lists them on demand. Workers on one initiative are one line there and
are listed apart on the page.
The **Autopilot** page counts each current leaf ticket once, excludes cancelled
tickets and shows review separately from done. **History** brings together
attempts, failures and retries across workers. Use **Pause all**, **Resume all**
or **Stop all** to control every live worker on that initiative, including those
started separately. The ticket a run holds wears an *Autopilot* badge. When a run stops, open pages say why and link to
what needs you and to the run. On a phone, the chip in the top bar opens what every live run is doing.

## 4. Pause, resume or stop

```bash
staple run pause                             # MCP pause_run
staple run resume                            # MCP resume_run
staple run stop -m "Reviewing APP-8 first"   # MCP stop_run, or Stop in the UI
```

**Pause** lets the current session finish and takes nothing new until you resume.
**Stop** ends the run now: the session is ended within seconds, and the ticket it held is
recorded as failed and released, with your note, so it can be taken again. A stopped
run stays stopped; start a new one to carry on.

## 5. Why it stopped

| Reason | Meaning |
|---|---|
| `scope_empty` | Everything in scope is done or cancelled |
| `planning_needed` | No ticket is left, but the horizon's ideas still need planning (with planning on); the steps are listed ([plan steps](plan.md#what-agents-do-with-the-ideas-that-are-not-tickets-yet)) |
| `stopped_by_human` | Someone ran `run stop` or pressed Stop; the note says why |
| `budget` | It reached `--max-tickets`, `--until` or `--ceiling`, or sent one ticket to a fresh session for review too often (`sessions`): more than twice for each round its flow allows, and at least 4 times |
| `failure_streak` | Two tickets in a row failed; read their comments and logs |
| `gate_pending` | What is left waits on an [approval gate](approval-gates.md) |
| `vp_blocked` | A ticket is blocked on a person, or its flow begins with one: the run puts it in their Inbox and works the rest |
| `touched_main_line` | A session moved `master` or `main` |
| `scope_gone` | The epic or milestone was deleted, or holds nothing any more |
| `goal_met` | A goal run's criteria are all met (below) |

Work only others can move (a review, another agent's claim, a dependency) makes the
run wait, not stop.

## Run a milestone across workspaces

Suppose `app` owns APP-11 and it [references SDK-3](milestones.md#reference-work-across-workspaces)
in `sdk`. Start a run in each workspace you want to work. Each needs its
own agent session or driver.

```bash
staple run start --milestone APP-11 --ws app --started-by Mira
staple run start --milestone app:APP-11 --ws sdk --started-by Mira
```

`--ws` selects the queue the agent takes work from. `--milestone` names the
same milestone in both commands. Use it in place of `--scope` on `run start`
or when starting a run with `run drive`. `--started-by` records the person
starting the run and defaults to the configured human name. The agent
still claims tickets under its own name.

- In `sdk`, the scope is `milestone-ref`. The agent takes SDK-3 and any
  tickets under it in local queue order. When its part is complete, the
  run can end with `scope_empty`.
- In `app`, the run works the milestone's local members and waits for open
  references elsewhere. Only this run checks the goal. Pass `--gate-owner`
  and `--goal-cap` here.

When the only work left waits on another workspace, agreement, an overlap
hold or a deferral, `run continue` answers `wait` with `waiting_on_others`.
The run stays live. An unreadable workspace appears as `not_here` and still
counts as open. If the owner is already unreadable when you try to start
the `sdk` run, start is refused with `detail.code` of `not_here`.

In **Autopilot**, expand the milestone to see live runs by stream, including
runs on an epic in a stream. **Pause all** and **Stop all** apply across
the group. The **Overlap** panel lists [shared files](queue.md#file-overlaps).
The run brief names any agreed, unfinished producer. **Tickets taken**
keeps that snapshot even after the live **Speculative** label clears.

## Goal runs over a milestone

A run in the [milestone's own workspace](milestones.md) works toward its goal criteria.

```bash
staple run start --scope APP-11 --gate-owner VP --goal-cap 5
```

1. It [gates](approval-gates.md) the milestone to `--gate-owner`, so the milestone
   cannot close without that person's sign-off.
2. It works the milestone's tickets like any run.
3. When they are done and every criterion is marked met, it stops `goal_met`, with the
   milestone waiting for approval.
4. Otherwise it files a *Goal check* ticket. That session judges each criterion
   against the evidence, marks it, and files follow-up tickets for the unmet ones,
   which the run then works. `--goal-cap` limits the tickets it may file (5); at the
   cap it stops `budget` for you to decide.

## Instructions for everything in scope

Rules that hold for the whole run (how to stack branches, what a review must cover, which
gates to run) go on the scope's epic or milestone as an **instruction document**:

```bash
staple doc APP-7 rules --put rules.md --instructions    # MCP put_document instructions: true
staple instructions APP-8                               # what binds APP-8, and from where
```

Every ticket beneath APP-7 now carries `rules` wherever an agent picks it up: `show`,
`checkout`, `queue next`, and the `take` a run hands over. For a milestone that means its
members and everything inside them. You can also give one run instructions of its own:

```bash
staple run start --scope APP-7 --instructions gates.md    # keyed "gates", for this run only
```

They apply nearest first: the ticket's own, its parents', its milestone's, then the run's.
When two set the same key, the nearest wins, and the other is shown as overridden. `run drive`
puts them in every session's brief. The ticket's Details tab in the web UI lists them
with their sources.

During a run, `run status` and the next take report instruction edits and changes in
inheritance in `instructionsChanged`. An edit names the document's owner. A parent or
milestone move names each affected ticket and the keys whose effective text changed.
If a ticket loses a key entirely, the entry has `instructions: false` and `revision: null`.
Moving between sources with identical rules raises no alert. The next take acknowledges
the pending changes.

## A run never merges

Each ticket's work stays on its own branch (`autopilot/app-8`), with a draft pull
request when there is a remote. Sessions are told never to merge or push to `master`
or `main`, and `run drive` checks: if either moves, the run stops with
`touched_main_line`. Landing the work is your call.

The exception is a flow you published with merging set to the agent. At the stage that records
`merged`, once every gate is met, a session may merge the pull request and record it. When `master` or
`main` moved to that merge and no further, `run drive` reports it and goes on. A merge at another stage,
before the gates were met, or recorded as anything else stops the run as above.

Runs stay on the machine that started them. The tickets, comments and statuses they
produce sync like any other.

## Next

- [How an agent works a ticket](working-a-ticket.md): what each session does.
- [Milestones and goals](milestones.md): write the criteria a goal run works toward.
- [Handoff and resume](handoff.md): when a session dies mid-ticket.
- [Agent flows](flows.md): the steps and gates each session is held to.
