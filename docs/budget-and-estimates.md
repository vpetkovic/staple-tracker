---
title: Budget and estimates
description: Estimate work when you plan it, compare it with what it took, forecast what is left, watch your provider limits, and see the tokens and cost each agent session used.
---

# Budget and estimates

Use this page to answer three questions: *how long will this take?*, *will my
subscription last?* and *what did the agents use?* You estimate tickets when you plan them, staple measures the
agent work that actually went into them, and over time it learns how far off your
estimates run. On the budget side, it records your provider's usage limits on
this machine and warns when your pace eats into a reserve. Beside that it keeps the
tokens and cost each agent session reported.

The examples continue the password reset epic (APP-1) from
[Plans become tickets](plans-to-tickets.md).

## 1. Estimate when you plan

Give each ticket an estimate as you file it, not when it is finished:

```bash
staple new "Reset form sets the new password" --parent APP-1 --blocked-by APP-2 --estimate 3h
```

Durations are `90s`, `30m`, `2h`, `3d`, or a number of seconds. Agents pass
`estimate_seconds` to `create_task`. To change an estimate later:

```bash
staple estimate APP-4 2h        # MCP set_estimate; --clear removes it
```

```text
◌  APP-4     backlog     Reset form sets the new password  est 3h -> 2h
```

## 2. Compare with what it took

Here an agent has finished APP-2:

```bash
staple show APP-2
```

```text
◇ APP-2 · Issue single-use reset tokens
status done (v2) · kind task · priority medium · @claude
attempts 1
  last #1 claude completed (done) · ran 5s · timing-floor (timing_floor)
time   est 2h · ran 5s
```

The estimate is compared with **agent work**: the time agents actually spent on
the ticket, from their checkout to their `done`, with pauses and orchestration
left out. Each figure carries a quality word. `exact` can be trusted;
`timing-floor` (under a minute, as here), `approximate` and `missing` are shown
but kept out of what staple learns from, and `reconstructed` (rebuilt from older
history) is used only when you ask for it.

Open a finished task’s **Time** tab in the [web UI](web-ui.md) and look under
**Accuracy at completion**. The bar above compares the current plan with time
in progress. Accuracy compares measured agent work across attempts with two
values saved at the first worker checkout, the original estimate and Staple’s
calibrated forecast. For example, 25 minutes of work is 35 minutes under a
one-hour estimate (58%) and 5 minutes over a 20-minute forecast (25%).
Each percentage uses its own prediction as the baseline.

Later edits and new calibration samples leave those predictions unchanged.
Older tasks may have only an estimate. No forecast is saved when there is
no estimate or the available history yields no numeric prediction. Staple
shows differences only for exact work time. Tasks with sub-tasks keep their
rollup because the work comes from multiple tasks.

`staple timing quality` (MCP `timing_quality`) counts how many finished tickets
in the workspace have trustworthy figures.

## 3. Size an epic

```bash
staple compare APP-1            # MCP compare_plans
```

```text
APP-1 · Password reset (epic, backlog)
  labor 8h (descendants) · 4 of 4 units planned
  planned path 6h · APP-2 > APP-3 > APP-5
  remaining path 4h · APP-3 > APP-5
```

**Labor** is the total work planned. The **path** is the longest chain of
dependent work: with enough agents in parallel, the epic still takes at least that
long. The **remaining path** is that chain for the work not yet done. Name several
refs to compare plans side by side.

## 4. Learn how far off your estimates run

```bash
staple calibrate                # MCP calibration_cohorts
```

```text
1 eligible (done, own estimate) of 5 issues · minimum 5 samples per cohort
exact         0 samples (0.0% of 1) in 0 cohorts · not samples: timing-floor 1
items: no_samples
```

Calibration groups finished tickets by kind, priority and similar traits, and
reports how long each group really takes against its estimate: *bug fixes
usually take about a fifth of the estimate*. A group needs at least five finished,
estimated tickets with exact figures, so a new workspace reports `no_samples` like
this one. Keep estimating and it fills in.

The **Estimates** lens of [Analytics](analytics.md) in the web UI is the same
report made easy to read: one sentence, a box to try an estimate in, and one row
per kind of work on a shared scale, with how confident each figure is.

## 5. Forecast what is left

```bash
staple forecast APP-1           # MCP forecast
```

```text
completion  4 units · 1 done · 0 awaiting review · 3 to forecast, 0 known · unknown APP-3, APP-4, APP-5
  labor     expected ≥unknown · no_forecast · plan 8h (descendants)
  confidence low · unknown_units, small_sample, no_samples
budget      this machine · reserve 20.0% (provisional default, until the admission policy defines one) · work ≥unknown, serial from now
  no account: source_unavailable
```

Once calibration has data, the forecast scales the remaining estimates by how
long similar work really took, and gives a range of hours of work rather than
one figure. The budget
line says what that work would cost against your provider limits on this
machine. The ticket's **Time** tab shows the same forecast.

## 6. Watch your provider budget

Staple records account limits from provider reports. Claude Code and Codex also
have built-in collectors. The readings stay on this machine. No limit is read until
you name an account, and setup shows its plan first:

```bash
staple budget setup --claude-account work
```

```text
error(validation): Refusing to set up budget collection without --yes. Nothing was changed. The plan:
  + capture         Turn budget capture on, including local token counts from Claude transcripts and Codex rollouts.
  + claude_binding  Bind ~/.claude to work (anthropic).
  + statusline      ~/.claude/settings.json does not exist; it will be created with a status line that records readings and prints nothing.
  - codex_binding   No account for ~/.codex: pass --codex-account to collect from it.
  + watcher         Install and load a launch agent that runs `~/.local/bin/staple budget collect` every 5 min, logging to ~/.staple/logs/budget-collect.agent.log.
Re-run with --yes to apply it.
```

That is the plan on macOS. If `staple install` already turned capture on, its line
starts with `=` and changes nothing. With `--yes`, setup turns capture on, names the account
each harness spends from and puts a small recording step in front of your Claude
status line (your settings file is backed up first).

It also installs a watcher that runs `staple budget collect` every five minutes,
whichever accounts you name. Each run reads new Claude Code transcripts and Codex
session files for tokens. Codex plan limits still need `--codex-account`. Pass
`--no-watcher` to leave the watcher out. Off macOS setup installs none and prints a
cron line to add instead.

`staple budget unsetup --yes` puts all of it back exactly. **Settings → Usage** in
the web UI does the same with a confirmation at each step.

Then read it:

```bash
staple budget                   # MCP get_budget
staple budget status            # what is collected, and what needs fixing
```

```text
reserve 20% (provisional default); pressure is provisional
no accounts (capture off; staple budget bind names one)
```

That is a machine with nothing set up yet. Once readings come in, each limit
shows what is left, when it resets, and whether your recent pace keeps
a reserve (20% until you choose another with `--reserve`). Nothing is sent
anywhere unless you also turn on live checks (`staple budget live on`), which ask
the provider for your current usage. The **Usage** view in
the web UI shows the same per limit, with a gauge and a plain verdict.
[Autopilot runs](runs.md) can stop themselves at a ceiling with
`run start --ceiling`.

### Report a provider limit

An adapter with an actual account percentage can call MCP
`record_budget_sample` with `source: "provider"` or run the following command
using the provider's values. Both paths require capture to be on.

```bash
staple budget ingest --source provider --provider google --account studio \
  --limit-key daily --used "$USED_PERCENT" --resets-at "$RESET_ISO" \
  --window-seconds 86400 --observed-at "$OBSERVED_ISO" \
  --harness opencode --harness-session "$SESSION_ID"
staple forecast APP-4 --account studio --model "$MODEL_ID"
```

Use the same provider, account and session as checkout. Use absolute timestamps
with a time zone. Omit unknown optional values. The observation defaults to
capture time. Include the original time for replay. Without a known reset,
Staple cannot project the next window. Without a matching session, it cannot
link a reading to one attempt with confidence.

Duration forecasts learn from completed work with trustworthy timing and
use the selected model when there are enough samples. Account forecasts need
a measured rate of spending against that limit. A session with a half-full
context window gives no evidence that half the subscription has been spent.

## 7. See what agents used

With capture on, Staple also keeps the tokens and cost each agent session reports.
It needs no account name and works without section 6.

`staple install --yes` turns capture on unless you have already set it or pass
`--no-telemetry`. Turn it on or off yourself with:

```bash
staple budget capture on        # or off
```

| Agent | Where the figures come from | Tokens | Cost |
|---|---|---|---|
| Claude Code | Its session transcripts, subagents included | Per request, with cache reads and writes | Claude Code's own running total for the session, at API prices |
| Codex CLI | Its session files, current and archived | Per request where Codex logs it, otherwise from its running counter | Not reported |
| [ACP agents](#usage-from-acp-agents) | What the agent reports to its host | Per turn | When the agent reports it |
| Antigravity and other agents | [Usage reported by the host](#usage-reported-by-a-host) | Per request | When the host reports it |

Claude Code and Codex need nothing more. When a turn ends, their
[stop hook](agent-hooks.md) starts a short read of the newest session files in the
background. `staple budget collect` reads whatever changed since the last time, up
to 100 files for each agent, including sessions from before you turned capture on.

You see the result in two places.

- **Usage** in the web UI adds up the last 7 days for each agent. It shows tokens,
  the split between fresh input, cache reads and output, and cost.
- The session line in **Task → Details** and on an active **Autopilot** run shows
  what the current attempt used. **Shared across tickets** means the session held
  another ticket at the same time, so do not add the two together. Staple never
  splits one request between tickets.

Each cost says where it came from.

| Label | Meaning |
|---|---|
| **Reported** | The agent or its host stated this amount. |
| **API-equivalent** | What the tokens would cost at API prices. On a subscription this is not a bill. |
| **Estimated** | The host priced the tokens from the model's rates. |

**Session cost** covers the whole session, including other tickets it worked.
Staple keeps currencies apart and converts nothing. A dash means nobody measured
the figure. It never means zero.

When several sources describe the same work, Staple counts it once and prefers what
the host reported. Reading a file twice adds nothing. Tokens never tell you how much
of an account limit is left. Only the readings in section 6 do.

Staple keeps counts, costs, times, model names and hashed ids. It discards prompts,
replies and paths as it reads, and none of this leaves the machine.
`staple budget capture off` stops all of it, turn counts included. The earlier
figures stay on disk. The **Usage** page and the session line on a ticket or run hide
them until you turn capture back on. Earlier [ACP readings](#usage-from-acp-agents)
are the exception. `staple acp usage`, `staple attempt` and their MCP twins
`list_acp_usage` and `get_attempt` still return those with capture off.

### Usage from ACP agents

Once you [connect an ACP agent](connect-your-agent.md#use-an-installed-acp-agent),
turn on capture on the machine running it. Skip this step if you only need
attempt timing and model-based estimates.

```bash
staple budget capture on
staple acp usage --json
staple attempt <attempt-id> --json
```

The **Usage** page lists recent ACP sessions separately from account limits.
`acp usage` lists the latest 100 sessions with measurements. The attempt
read and MCP `get_attempt` include matching `acpSessions` on this machine.
Several tickets can share a session, so adding those sessions across tickets
can count the same work twice.

| Reading | What it measures |
|---|---|
| Context | Latest tokens held in the context window and its capacity. Compaction can lower this value. ACP v2 can report or clear either figure independently. |
| Cost | Last reported cumulative session cost and currency. Repeated updates replace the previous amount. |
| Tokens | Sum of reported turn totals during capture, with a count of those turns and the last breakdown. Missing turns leave gaps. |
| Account budget | Percentage of a provider limit used and its reset, supplied separately by a collector or adapter. |

ACP usage fields are optional. Missing measurements stay unknown. Staple stores
the readings locally, with a hashed session id. It discards prompts, tool
content and arbitrary metadata. `staple budget capture off` stops collection
and leaves existing readings in place, where the commands above still read them.

### Usage reported by a host

An app that runs an agent can report each request itself. This is how tokens and
cost reach Staple for Antigravity, and for any agent Staple cannot read. Send one
JSON object for each request on stdin, with capture on.

```bash
staple budget ingest --source host-usage <<'JSON'
{
  "schemaVersion": 1,
  "harness": "antigravity",
  "sessionId": "<conversation id>",
  "requestId": "<request id>",
  "observedAt": "2026-12-24T12:00:00Z",
  "model": "gemini-4",
  "inputTokens": 25,
  "cacheReadTokens": 40,
  "outputTokens": 10,
  "costAmount": 0.02,
  "costCurrency": "USD",
  "costProvenance": "model_priced"
}
JSON
```

Use the session id the agent checked out with, so the usage lands on its ticket.
To retry, send the same event again with its original `requestId` and `observedAt`.
Staple keeps one row. A new `requestId` counts the request twice, and a later
`observedAt` moves it to that time, which can take it off its ticket. `inputTokens`
leaves out cached tokens. `costProvenance` is `reported`, `api_equivalent` or
`model_priced`, the three labels above in that order. Send token counts, a complete cost, or both.
[Host usage on stdin](../design/execution-telemetry.md#host-usage-on-stdin) defines
every field.

## Next

- [Analytics](analytics.md): the Estimates lens, and what the work delivered and cost.
- [Agent hooks](agent-hooks.md): connect sessions to the tickets they work.
- [Web UI tour](web-ui.md): the Usage view and the Time tab.
- [CLI reference](cli.md#budget-and-estimates): every estimate, timing and budget
  command.
- [Configuration](configuration.md): budget capture settings.

Going deeper: [timing semantics](../design/timing-semantics.md) defines every time
number and how calibration and forecasts are computed.
