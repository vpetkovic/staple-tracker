---
title: Agent hooks
description: Check that a client sends stop events, see which session holds a task, and get a reminder before a handoff.
---

# Agent hooks

A stop hook runs when an agent is about to end a turn. If the agent
forgot to record its work, Staple can ask for a checkpoint while the
session is still open. A stop can also mean the agent needs your input.
Your usual [handoff checks](handoff.md) and review still apply, even if
the client crashes or misses an event.

## Choose what a stop should do

- **Check delivery.** Install with `--observe` to record delivery times
  and errors locally. Tickets and runs stay unchanged.
- **Connect sessions to their tasks.** Install with `--assist`. A session that
  checks out a ticket is connected to it on its next stop. Nothing interrupts a
  turn unless you [pair it for reminders](#request-reminders-or-pair-a-session-by-hand).
- **Work through a queue.** Install with `--assist` or without either flag, and
  bind the session to an [Autopilot run](runs.md#2-choose-how-it-is-driven).
  The session can take the next ticket under the run’s rules.

Every client below supports observation and Autopilot. **Claude Code, Codex CLI
and Antigravity** also support assistance.
[`staple install`](getting-started.md#2-put-staple-on-your-path-optional) sets up
a hook for each client it finds, in Assist mode for those three and Observe mode
for the rest. A client connected
through [ACP or MCP](connect-your-agent.md) can still work tickets without
a native hook.

| Client | CLI name | Event |
| --- | --- | --- |
| Claude Code | `claude` | `Stop` |
| Codex CLI | `codex` | `Stop` |
| Antigravity | `antigravity` | `Stop` |
| Gemini CLI | `gemini` | `AfterAgent` |
| Cursor | `cursor` | `stop` |
| GitHub Copilot CLI | `copilot` | `agentStop` |
| Factory Droid | `droid` | `Stop` |
| Qwen Code | `qwen` | `Stop` |

## Check delivery

Open **Settings → Usage → Agent hooks** on the machine running Staple.
Expand a client for setup and recovery steps. The app shows user settings.
From the repository, check user and project settings separately.

```bash
staple run hook status --check
staple run hook status --project
```

The offline check exercises each adapter without sending an event, taking
a ticket or advancing a run. To confirm delivery, end a real turn in the
client and check **Last delivery**. Managed entries report delivery for that
installation. Older Autopilot entries share the client’s delivery history.
Trust remains unknown to Staple.
In Codex, review the command in `/hooks` before trusting it.

If you only want to test delivery, preview an observer for Gemini CLI.

```bash
staple run hook install gemini \
  --user --observe --print
```

Review the proposed entry. Run the command without `--print` to install it.
End a turn in Gemini, then run `staple run hook status gemini`. Look for
`active` and the time of that turn.

## See which session holds a task

With an assist hook there is nothing to pair. The agent checks the ticket out,
Staple records which session did it, and that session's next stop connects the
two while the worker still holds the ticket.

Two cases never show **Connected**, and neither needs fixing.

- A worker that finishes or releases the ticket before its first stop. The ticket
  shows **Last session** (`ended`) with that session's code and the usage measured
  while it held the ticket.
- A session [`staple run drive`](runs.md#2-choose-how-it-is-driven) started, which has
  `STAPLE_RUN_TICKET` set. The driver looks after it, so an assist hook ignores its
  stops. The next `staple budget collect` reads its usage.

Staple reads the session id each client exports to its shells when the agent runs
`staple checkout`, or when the holder comments or writes a checkpoint. It stores
only a hash.

| Client | Variable |
| --- | --- |
| Claude Code | `CLAUDE_CODE_SESSION_ID` |
| Codex CLI | `CODEX_THREAD_ID`, or `CODEX_SESSION_ID` in some builds |
| Antigravity | `ANTIGRAVITY_CONVERSATION_ID` |

Explicit `--harness` and `--harness-session` always win. If the environment names
two sessions, such as one agent started inside another, Staple records neither
and the checkout goes ahead.

**Task → Details** and the active **Autopilot** run say where the session stands.

| Session | Meaning |
| --- | --- |
| **Connected** | Its stop hook has reported a turn, or you paired it by hand. |
| **Identified · waiting for first stop** | Staple knows the session. It connects when the turn ends. |
| **Identified** | Staple knows the session, but no assist hook is installed to connect it, or the client has none. |
| **Observation only** | The installed hook only records delivery. For a client that supports assistance, switch it to Assist to connect sessions. |
| **Session not reported** | A person holds the ticket, or the shell named no session. |
| **Paused** | The attempt or its run is paused. |
| **Last session** | Nobody holds the ticket now. The last session's usage stays on it. |

If another session claims the ticket, that newer session is the one shown. A late
stop from the old session does not take the ticket back.

A session you [paired by hand](#request-reminders-or-pair-a-session-by-hand) is the
exception. When the same agent claims the ticket again from a new session, the attempt
continues, and the paired session stays the one shown until you unpair it or the
pairing expires. A takeover by another agent starts a new attempt, which the old
pairing does not cover.

Sessions working in parallel, each on its own ticket and in its own worktree, stay
apart. Each stop connects only the tickets its own session checked out.
`staple run hook status` counts them all under **Active**, with nothing for you to
choose between.

With [usage capture](budget-and-estimates.md#7-see-what-agents-used) on, the same
line shows the tokens and cost measured for the session.

## Request reminders or pair a session by hand

You need this section for two things only. Reminders are off until you pair a
session with `--remind`, and a session Staple could not identify has to be
attached by hand.

This example uses Codex. Replace `codex` with `claude` or `antigravity` for
those clients. Use one mode per installation. If you already installed an observer for
that client, [remove it](#turn-it-off) before switching modes.

### 1. Preview and install

```bash
staple run hook install codex \
  --user --assist --print
```

Check the proposed entry, then apply it with the scoped installer.
Pasting a managed preview into settings skips the local installation record.

```bash
staple run hook install codex \
  --user --assist
```

Use `--project` in place of `--user` for a repository or `--local` for
Claude’s local project settings. Managed entries belong to this machine.
Keep the CLI and the client on the same [Staple home](configuration.md#agent-hooks).

### 2. Find the right session

Check out the ticket as usual or use the ticket your run already took.
**Do not check it out again.** After checkout, finish a turn in the
intended session and run the following command.

```bash
staple run hook status codex
```

Match the delivery time to your turn. Copy the eight characters after
the ellipsis. If you cannot tell two sessions apart, end another turn in
the intended session and check again. A directory alone cannot identify
a task pairing.

### 3. Pair within 15 minutes

Replace `APP-9` and `1234abcd` with your ticket and code. Use the same
workspace and actor that hold the checkout. Pass `--ws` and `--actor`
if the current shell has different defaults.

```bash
staple run hook pair APP-9 \
  --provider codex \
  --code 1234abcd --remind
```

Omit `--remind` for identity alone. You can use an exact `--session` ID
instead of `--code`. Inside the session’s own shell you can leave out both.

The pairing lasts up to 24 hours and applies only to this attempt.
The original checkout time and saved forecast stay in place. If the
ticket changes hands, the new holder pairs their own session.

### 4. Check the next handoff

Open **Task → Details** or the active **Autopilot** run. Check the
masked code and **Reminders on**. The hook can prompt at the end of a
turn if any of these conditions apply.

- **Missing** means nobody has recorded a checkpoint since this checkout.
- **Incomplete** means Done, Next or Files touched is empty or absent.
- **Behind** means the holder kept updating the ticket an hour or more
  after the checkpoint. A long, silent build alone does not count.

Write what actually happened, including what remains. For example, after
adding a test you might record the following checkpoint.

```bash
staple checkpoint APP-9 \
  --done "Added a sign-in test" \
  --next "Run the suite" \
  --files "signin.test.ts"
```

A current checkpoint needs no prompt. Pausing the worker suspends
reminders. They resume with the worker while the pairing is valid.
By default the hook can ask twice in a row before it lets the session
stop. It never writes evidence or marks a task done.

A stop says nothing about remaining quota. With usage capture on, a Claude Code or
Codex stop also starts a short local read of that client's newest session files.
[See what agents used](budget-and-estimates.md#7-see-what-agents-used) covers what
is read and how to turn it off.

## Troubleshoot a missed stop

| What you see | What to do |
| --- | --- |
| **Not installed** or **Unavailable** | Check the scope. Only Claude supports `--local`. |
| **Ready** or **Needs trust** | No turn has arrived yet. Check trust, finish a turn and check the time again. |
| **Active** without a code | Check for `--assist`. End a fresh turn in the main session. Observation alone never offers a code. |
| **Active** with several codes | Several sessions stopped recently, which is normal. To pair one, match the latest stop to your session. |
| **Paired** without a reminder | Check the worklog, the reminder setting and whether the worker is paused. A driver handles its own sessions. |
| **Manual** | The hook was not installed as a managed one. Adopt it in Settings to manage its mode. |
| **Failing**, **Changed outside Staple** or **Invalid settings** | Expand the client, inspect its command and settings, and follow the suggested next step. Use `staple run hook status codex --json` for details. |
| **Invalid settings** naming `hook-pairings.json` | The local session list is damaged. Move the file out of the Staple home and end a turn. Sessions connect again. Repeat any pairing you made by hand. |
| Pairing refused | Check the holder and attempt. If another workspace may own the session, make it reachable and check its worker before retrying. |

If the client stopped unexpectedly, inspect the ticket with `staple show APP-9`.
Follow [Handoff and resume](handoff.md) to recover the work. For a manually
driven run, check `staple run status` before continuing. A driver still
owns its own loop.

## Turn it off

- **Silence reminders** by pairing the same session again without
  `--remind` after a fresh turn.
- **End the pairing** with `staple run hook unpair --provider codex --code 1234abcd`.
  This stops its reminders across scopes and keeps attempt history. A session
  that checked the ticket out itself still shows as connected.
- **Clear delivery history** with `staple run hook clear codex`. It clears
  timestamps and errors for that provider and keeps sessions and pairings.
- **Detach an Autopilot session** with `staple run hook unbind --run <run-id>`.
  The run itself stays in place.

To remove an observation or assist installation, use the original scope.
Preview the removal first.

```bash
staple run hook remove codex --user
```

If the preview identifies the entry you want to remove, confirm it.

```bash
staple run hook remove codex \
  --user --yes
```

Staple backs up the settings file and removes only the managed entry.
Review manual, edited or older Autopilot entries in the client’s settings.
