# Execution telemetry

What agent execution costs, recorded so a scheduler can reason about it. Staple
keeps three records for this: the **execution attempt** (one tenure of one agent
on one issue), the **limit window** (one instance of a provider usage limit,
bounded by an absolute reset instant) and the **budget sample** (one reading of
how much of that window is used). This page describes their identifiers, fields,
units, timestamps, lifecycle, provenance and missingness, and the surfaces that
write and read them.

The [ACP bridge](../docs/connect-your-agent.md#use-an-installed-acp-agent)
also keeps local session measurements in `hub.db` (`acp_usage`, migration
010) when capture is enabled. Session setup creates a temporary link in the
Staple home with the hashed reference and attempt defaults. The bridge removes
it on session close or normal exit. A hard kill can leave a link behind.
A new session setup always generates a new link key.

ACP `usage_update` replaces the latest context and any reported cumulative
cost. V1 prompt results and v2 idle updates contribute their reported
`totalTokens` once per observed completion. The last breakdown preserves
optional cache and reasoning fields. Summing those categories again would
overcount. The bridge ignores replayed completions without an outstanding
prompt. `acp usage` and the optional `acpSessions` on an attempt read these
session-wide values. Only account-limit readings enter budget forecasts.

## Local request usage

Hub migration 011 adds two machine-local tables behind
`telemetry.budgetCapture`. With capture off, Staple skips native collection
and host ingestion, and Usage and ticket detail hide measurements. Turning
capture off keeps previously stored rows. The separate `acp_usage` snapshots stay
readable through `staple acp usage`, `staple attempt` and MCP either way. Account
bindings select the account for plan-limit readings. Request measurement works
without one.

- `usage_requests` holds one row per request. For Claude Code the key is
  SHA-256 of `claude_code:<message.id>`. A copied message in a fork keeps
  its original session attribution. Other harnesses use SHA-256 of
  `harness:sessionRef:requestId`, with the hashed [session reference](#privacy).
  For a matching key, host measurements take precedence over ACP, then
  native data. A cost-only event preserves counts and permits later token
  and model updates. Each source's streaming counts keep their maxima.
  Higher-priority token measurements can correct those counts downwards.
- Within a session, explicit native requests and host corrections supersede
  ACP turn totals. Synthetic Codex deltas are a fallback when neither a host
  nor ACP measures tokens. Hook turns and legacy ACP totals fill gaps only
  for sessions without ledger counts.
- `usage_session_costs` keeps the newest cumulative amount for each harness,
  session reference, source and currency. Usage selects one cost source per
  session across currencies. A higher-priority source can replace a lifetime
  snapshot with request costs only when it prices every request. The UI marks
  lifetime amounts as session totals, which can include earlier work.
- `reported` means the provider supplied the price, `api_equivalent` is an API
  price equivalent (including Claude's known-model `totalCostUSD`), and
  `model_priced` is a host estimate. Each currency and provenance stays
  separate. A missing measurement appears as a dash. No token count implies
  a subscription percentage.
- Usage covers today and the previous six UTC days through the read time.
  Ticket detail selects requests with a matching session reference observed
  between the attempt's start and end, inclusive. If another attempt held
  that session at the same instant, the count is marked shared. It is not
  divided among tickets. Only request costs enter the attempt total. The
  separate session cost follows the latest lifetime snapshot even after
  the attempt ends.

Claude Code collection walks `projects/**/*.jsonl` under `CLAUDE_CONFIG_DIR`
(default `~/.claude`) and bound config directories. Each assistant
`message.id` identifies one request, including streaming updates. Subagent
requests contribute tokens. Only parent transcripts supply cumulative
`cost-state` snapshots, using file modification time when the timestamp is
absent. A newer snapshot with an unknown model cost clears the native total.
Codex collection walks both `sessions/` and `archived_sessions/` under
`CODEX_HOME` (default `~/.codex`) and bound homes. It uses
`token_usage_record.response_id` when available. Before the first response
record, it differences cumulative `total_token_usage` readings. Later
cumulative mirrors add nothing. Copied fork history supplies a baseline
only. Where ancestor readings are available, matching a copied counter
requires equal token counts as well as equal rate limits. A counter decrease starts
a new baseline. Replaying a rewritten rollout replaces its native projection.

A delivered Claude or Codex Stop starts a detached local scan of up to four
changed files for that provider after writing the verdict. It never invokes
live polling. The regular `budget collect` run also picks up long turns and
late cost updates. Both scans keep private cursors in
`telemetry/claude-cursor.json` and `telemetry/codex-cursor.json`, keyed by
file digest. Size, modification time, byte offsets and head and tail hashes
allow incremental reads. The Codex cursor also carries the hashed session
reference, model, version, binding label and numeric counter state.

### Host usage on stdin

A host can pipe one JSON object to `staple budget ingest --source host-usage`.
For `claude_code`, set `requestId` to the exact assistant `message.id` and
`sessionId` to the originating session. The message ID alone identifies the
request within Claude Code, including across forks. For `codex`, use the
rollout session ID and `token_usage_record.response_id` as `requestId`.

```json
{
  "schemaVersion": 1,
  "harness": "claude_code",
  "sessionId": "example-session",
  "requestId": "example-message",
  "observedAt": "2026-12-23T12:00:00.000Z",
  "model": "sonnet",
  "inputTokens": 25,
  "cacheReadTokens": 40,
  "cacheWriteTokens": 5,
  "outputTokens": 10,
  "totalTokens": 80,
  "costAmount": 0.02,
  "costCurrency": "USD",
  "costProvenance": "api_equivalent"
}
```

The first five fields are required. Provide token counts or a complete
cost triple. Counts are nonnegative integers. Input is fresh, excluding
cache reads and writes. Reasoning tokens (`reasoningTokens`) are part of
output and never added again. A provider total takes precedence. Hosts may
omit it when they send both fresh input and output. Costs require a finite
nonnegative amount, a three-letter uppercase currency and explicit provenance.
The schema rejects unknown fields. Only hashes of the two identifiers persist.

## In brief

- **Attempts** open and end as side effects of the claim verbs: `checkout`
  (MCP `checkout_task`), `status`/`done` (`update_task`) and `release`
  (`release_task`). Pass `--harness`, `--harness-session`, `--model`, `--provider` and
  `--account` to say which harness and account did the work. Left out, the harness
  and session come from the ACP bridge, else from the session variable the agent
  CLI exports (`src/core/session-identity.ts`), unless it names more than one agent.
- An agent reports on the attempt it holds with `staple attempt
  pause|resume|milestone|heartbeat|interrupt` (MCP `record_attempt_event`). A coordinator
  opens an orchestrator attempt with `staple attempt open <ref> --role
  orchestrator`. `staple attempt reconstruct` rebuilds attempts from older events.
- Read attempts with `staple show` (`attempts: {current, last, count}`),
  `staple attempts <ref>` (MCP `list_attempts`) and `staple attempt <id>`
  (MCP `get_attempt`). The web UI's task detail shows them on its Analytics tab.
- **Limit windows and budget samples** are machine-local, in the staple home's
  `hub.db`, and never replicate. Every reading needs an account, from a binding or
  given explicitly. Collected and reported readings also need capture (`staple budget
  capture on`, or `staple install --yes` where `telemetry` was never set). A reading
  the operator types at the CLI, `staple budget ingest --source manual`, is stored
  even with `budgetCapture` false. `staple budget setup --yes` is the single
  consent for capture and bindings. Live polling is never part of it unless `--live`
  is passed.
- Readings arrive through `staple budget ingest` (the Claude Code status line, a
  Codex rollout file, a provider report or a typed reading; MCP `record_budget_sample`), through
  `staple budget collect` (the local watcher), and, with its own consent, through
  live polling of the provider's usage endpoint (`staple budget live on --yes`).
- Read budget with `staple budget` (MCP `get_budget`, `GET /api/budget`),
  `staple budget history` (MCP `list_budget_samples`) and `staple budget status`,
  or the web UI's Usage view. `staple budget forget` removes a bad reading.
- `staple forecast <ref>` (MCP `forecast`) and `staple calibrate` (MCP
  `calibration_cohorts`) read attempts and samples to forecast remaining work and
  what it costs a provider limit.
- Runtime is never converted into quota, and an unknown value is never shown as
  `0`: every missing figure is `null` with a reason.

The reason for these records is one separation. A scheduler has to make two
predictions, and they come from different data:

- **Completion latency**: how long the work will take. That comes from estimates
  and measured runtime, which staple already records ([cli.md](cli.md#estimates-vs-actuals)).
- **Provider-budget consumption**: how much of a subscription window the work
  will burn. That can only come from what the provider reports. **Runtime is
  never converted into quota.** Fourteen agents that finish fourteen
  fifteen-minute tasks in fifteen minutes can still exhaust a five-hour window in
  thirty.

Staple records both kinds of fact and keeps them apart. The records decide
nothing: forecasting, the provisional [pressure](#pressure) read and the Usage
view consume them. No admission policy exists in staple; nothing refuses or
admits work on budget.

## What this builds on

Nothing below is redefined here. Each row is an existing rule the telemetry
reads, and the column on the right is the whole of what it adds.

| Existing rule | Where it is specified | What telemetry does with it |
|---|---|---|
| Issue identity: `issues.id` (UUID), `identifier` for display | [sync.md](sync.md#identity-is-the-uuid-never-the-identifier) | An attempt names its issue by `issueId`. `identifier` is copied into read payloads for display only, never used as a key. |
| The claim: `checkout_agent`, `checkout_at`, and the derived `claim` payload (`heldBy`, `lastActivityAt`, `idleSeconds`, `scope`, `lease`) | [semantics.md](semantics.md#claims-liveness-and-takeover), [sync.md](sync.md#claims-a-local-checkout-is-not-a-global-lease) | An attempt is the **history of a claim tenure**. The claim stays the only concurrency mechanism; attempts never grant or refuse anything. |
| Checkout semantics: atomic claim, idempotent re-claim by the holder, `--steal-if-stale`, `release --if-stale`, no sweeper | [semantics.md](semantics.md#atomic-checkout-and-release), [semantics.md](semantics.md#claims-liveness-and-takeover) | Attempt boundaries are placed on exactly these mutations, in the same transaction. No timer, sweeper or TTL opens or closes an attempt. |
| Status categories (`active`, `review`, `blocked`, `gated`, `done`, `cancelled`, …) and derived parent flips | [semantics.md](semantics.md#categories--why-a-configurable-status-set-is-still-safe) | Attempt outcomes key off the **category** an issue leaves `active` for, never a status id. Derived flips never open an attempt: a parent that is `in_progress` only because a child is has no attempt, as it has no stopwatch. A parent that is itself checked out does. |
| Timing: `activeSeconds`, `reviewSeconds`, `countedThrough`, `approximate`, replayed from events at read time | [cli.md](cli.md#estimates-vs-actuals) | Unchanged. Attempt durations are derived the same way (clamped at `lastActivityAt`, never stored). Attempts do not change what `activeSeconds` means. |
| Estimates: `estimatedSeconds`, `subtreePlan`, the duration vocabulary (`90s`, `30m`, `2h`) | [cli.md](cli.md#estimates-vs-actuals) | The only estimate. An attempt records a **reading** of it at start (see [below](#the-estimate-reading)), never a second estimate. |
| Agent identity: `STAPLE_AGENT` / the `actor` on every write | [working-a-ticket.md](../docs/working-a-ticket.md) | The attempt's `agent`. Harness details are an optional, self-reported addition, not a new identity. |
| The events log and its `dedup_key`; events re-derived on apply, never transported | [sync.md](sync.md#events-are-re-derived-never-transported) | Every attempt transition also emits one local event, keyed from the transition id, so `events --follow` hooks keep working. |
| Idempotency keys on create | [semantics.md](semantics.md#duplicate-and-replay-guards) | Attempt-opening writes accept one; a replay returns the original attempt. |
| Sync: entity operations, the envelope, deterministic `opId`, protocol integers, "what never leaves the machine" | [sync.md](sync.md) | Attempts are synchronized entities (protocol 3). Limit windows and budget samples are on the never-leaves list. |
| The actionable pickup set (`inbox`, `next_task`, the queue resolver) | [queue.md](queue.md) | Not consumed here. The scheduler ranks from that set; telemetry never decides what is actionable. |
| The error envelope and exit codes | [cli.md](cli.md#machine-readable-output) | Reused as they stand. Telemetry adds no error code. |

## Terms

Six words, each naming one thing. The rest of the page uses them strictly.

- **Task**: an issue. The logical unit of work, with one identity for its whole
  life however many times it is worked.
- **Execution attempt**: one agent's tenure on one issue, from the moment
  staple records that agent starting work to the moment that tenure ends. An
  issue has zero or more attempts.
- **Claim**: the existing `checkout_agent`/`checkout_at` pair (and, connected,
  its lease). The mechanism that makes an attempt exclusive.
- **Harness session**: one conversation or process of an agent harness: a Claude
  Code session, a Codex thread. Harness sessions come and go inside and across
  attempts; staple only ever sees an opaque reference to one.
- **Limit window**: one instance of a provider usage limit for one account,
  ending at an absolute reset instant: "this account's five-hour limit that
  resets at 19:00Z". What scheduling discussions call a *provider session* is a
  limit window. It is **not** a harness session, and the two are never joined by
  time alone.
- **Budget sample**: one reading of a limit window's usage, with its source,
  unit, method and confidence.

## Execution attempts

### An issue has many attempts

Work on one issue can start, die at a usage limit, be resumed by a different
harness, go to review, come back with changes and be picked up again. The
issue row records only the latest claim and the event log records the
transitions; nothing names the tenures. An attempt does.

- An attempt belongs to exactly one issue. An issue has any number of attempts.
- An attempt belongs to exactly one agent identity. A different agent is a
  different attempt, always.
- **At most one attempt per issue is effectively open** (`running` or `paused`)
  at a time, because at most one claim is held at a time. Stored rows can
  disagree after a merge or an unobserved claim change. The
  [read-time rule](#orphaned-attempts-are-closed-at-read-time) leaves one
  effectively open attempt per issue, evaluated only from replicated rows. After
  two offline checkouts the answer is marked `contested` and is provisional
  until the claim conflict is resolved.
- Attempts exist on whatever issue was claimed. Checkout has no leaf-only rule,
  so a parent can be checked out, and that tenure is an attempt like any other.
  A parent that reads `in_progress` only because a child does has no attempt of
  its own. This is the rule timing already follows: an interval opened by a
  derived flip is never billed.

### The attempt record

```json
{
  "id": "0b6f2c1e-6d0a-4f7e-9d38-2f3b8a1c9e44",
  "issueId": "3f2b8c1a-…",
  "agent": "opus-s1",
  "state": "ended",
  "outcome": "interrupted",
  "endReason": "claim_stolen",
  "endDetection": "inferred",
  "endedBy": "sonnet-s2",
  "openedBy": "checkout",
  "resumesAttemptId": null,
  "startedAt": "2026-09-24T14:09:31.710Z",
  "endedAt": "2026-09-24T15:02:10.004Z",
  "endedAtSource": "last_activity",
  "deviceId": "d41c…",
  "claim": { "scope": "local", "fencingToken": null },
  "harness": {
    "name": "claude_code",
    "version": "2.1.281",
    "sessionRef": "9c1d4be07a51f2e3",
    "model": "claude-opus-…",
    "provenance": "self_reported"
  },
  "providerBinding": { "provider": "anthropic", "accountRef": "personal-max", "source": "machine_binding" },
  "estimateAtStart": { "estimatedSeconds": 10800, "source": "own" },
  "idempotencyKey": null,
  "provenance": "recorded",
  "missing": {}
}
```

Stored fields:

| Field | Meaning |
|---|---|
| `id` | UUID v4, minted locally by the device that opens the attempt, never reissued. The attempt's only key, on every surface and on the wire. |
| `issueId` | The issue's UUID. |
| `agent` | The actor that opened the attempt: the same string as `checkout_agent` and the event `actor`. |
| `role` | The lane: `worker` or `orchestrator` (workspace migration 014). Every attempt a checkout, a steal, a re-claim or a status write opens is `worker`; only `staple attempt open <ref> --role orchestrator` opens an `orchestrator` one. Every rule on this page is the worker lane's, and the orchestrator lane has its own ([timing semantics](timing-semantics.md#the-orchestrator-lane)). |
| `state` | `running`, `paused` or `ended`. See [Lifecycle](#lifecycle). |
| `outcome` | `null` while open. On `ended`: `completed`, `yielded`, `failed` or `interrupted`. Reads can also show `orphaned`, which is derived and never stored ([below](#orphaned-attempts-are-closed-at-read-time)). |
| `endReason` | A reason code from the [lifecycle tables](#how-an-attempt-ends), `null` while open. One more code is written only by reconstruction: `capture_began`, on a reconstructed attempt whose tenure went on as the same agent's first recorded attempt ([History before capture](#history-before-capture)). It is `yielded`, never an interruption. The orchestrator lane adds `coordination_ended` (a real end, `yielded`, from `staple attempt end`) and the orphan reasons `issue_resolved` and `superseded_by_newer`. |
| `endDetection` | Who knew the attempt ended. `reported`: the attempt's own agent made the ending mutation. `by_other`: a different actor made it (another agent, a human, a script calling `status` or `release` with no agent). `inferred`: staple concluded it from a later mutation, such as a steal or a stale release. `reconstructed`: backfilled from the event log. `null` while open. The `derived` value never appears in storage; it exists only on reads ([below](#orphaned-attempts-are-closed-at-read-time)). |
| `endedBy` | The actor on the ending mutation, or `null` when it had none. `status` and `release` have no holder check, and `release` skips the ownership check entirely when no agent is given, so the actor is recorded rather than assumed. |
| `openedBy` | `checkout`, `steal`, `reclaim`, `status`, `reconstructed` or `orchestrate` (an orchestrator attempt). Which mutation opened it. |
| `resumesAttemptId` | The attempt this one continues after an interruption, or `null`. The link that makes an interruption boundary reconstructable. See [the resume rule](#the-resume-rule). |
| `startedAt`, `endedAt` | UTC instants, written by the device that made the mutation and carried in the attempt operation. `endedAt` is `null` while open. |
| `endedAtSource` | `mutation` (the time of the ending mutation) or `last_activity` (an inferred end, dated at the agent's last activity rather than at the moment somebody noticed). |
| `deviceId` | The sync device that opened the attempt, or `null` on an unconnected workspace. |
| `claim` | `scope` (`local`, `lease` or `none`) and the lease's `fencingToken` when `scope` is `lease`, copied at open for correlation only. It proves nothing: the service checks fencing tokens on lease renew and release, not on push. `none` means the attempt was opened by a status write with no claim. |
| `harness` | Optional agent metadata from a report, ACP session or recognized MCP client. Harness `name` is a stable id such as `claude_code`, `codex` or `opencode`, alongside `version`, a hashed `sessionRef` ([Privacy](#privacy)) and `model`. `null` when not supplied, with a `missing` entry. Later harness sessions on the same attempt arrive as `attempt_session_added` transitions. |
| `providerBinding` | Which provider account the attempt spends from: `{provider, accountRef, source}`, where `source` is `flag` (passed explicitly) or `machine_binding` (resolved from the [source binding](#source-bindings-produce-the-account)). `null` when neither applies. The join key to limit windows. |
| `estimateAtStart` | A reading of the issue's effective plan at open. See [The estimate reading](#the-estimate-reading). |
| `idempotencyKey` | Optional retry key on the opening write, as on `new`. |
| `provenance` | `recorded` (written live by the mutation) or `reconstructed` (backfilled from events; see [History](#history-before-capture)). |
| `missing` | The [missingness map](#missingness). Empty when every nullable field that should have a value has one. |

Derived at read time and **never stored**, for the reason [cli.md](cli.md#estimates-vs-actuals)
gives for `activeSeconds`: a reading frozen onto an entity is wrong the instant
it is written.

| Field | Derivation |
|---|---|
| `ordinal` | 1-based position among the issue's attempts ordered by `startedAt`, then `id`. Display only (`ABC-42 attempt 3`); never a key, never allocated, so two devices can never contest one. |
| `lastActivityAt` | For an open attempt, the newest event or comment by the **attempt's agent** on the issue, floored at `startedAt`. This is the same query the claim uses (`lastActivityOf(issueId, agent, since)`), with the attempt's agent and `startedAt` substituted for `checkout_agent` and `checkout_at`, so it is defined even for an attempt opened by a status write with no claim. For an ended one, `endedAt`. |
| `activeSeconds` | `startedAt` to `endedAt` (open: to `lastActivityAt`), minus paused intervals. Never `null`: an attempt exists only once it has started, and `0` means it ran for under a second. |
| `pausedSeconds` | Sum of paused intervals. `0` when there were none. That is a measured zero, not a missing value. |
| `countedThrough` | Where the clock stopped for an open attempt, as in timing. |
| `idleSeconds` | For an open attempt, seconds since `lastActivityAt`. It is information. It is not a verdict: staple does not declare an attempt dead on a threshold. |
| `state`, `outcome`, `endReason`, `endDetection` on read | The stored values, unless the [orphan rule](#orphaned-attempts-are-closed-at-read-time) applies. In that case they are the derived end, and `storedState` shows what the row holds. |
| `chain` | The attempts linked by `resumesAttemptId`, oldest first, so one read shows every interruption boundary of one piece of work. Each entry carries `resumeGapSeconds`: from its end to the start of the attempt that resumed it, `null` until one has ([timing-semantics.md](timing-semantics.md#where-the-numbers-appear)). |
| `contested` | `true` when the [contested case](#orphaned-attempts-are-closed-at-read-time) applies to this attempt, otherwise `false`. A `contested` state is provisional. |

An attempt's `activeSeconds` and the issue's `timing.activeSeconds` measure
different things and are **not required to agree**. Timing replays status
intervals, including an active status nobody claimed. Attempts measure claim
tenures. [timing-semantics.md](timing-semantics.md) describes how the two
relate (`workSeconds` sums worker attempts); both stay derivable.

### The estimate reading

`estimateAtStart` records what the issue's effective plan was when the attempt
opened: `timing.subtreePlan.estimatedSeconds` and its `source` (`own`,
`descendants`, `none`). The reading stays fixed when the current plan changes.

On a leaf’s first worker checkout, an own estimate and a calibrated point
prediction also give the reading a `forecastSeconds` field. It holds expected
total work in seconds from the exact calibration population at checkout,
using the incoming model when known. A floor bound or missing prediction
leaves the field absent. The reading travels with the attempt through sync.

For a completed leaf, `show --json`, `get_task` and `/api/issue` return
`predictionsAtStart` with `estimateSeconds` and `forecastSeconds` taken from
that first worker reading. A missing value is null. The Time tab compares
each positive prediction with exact `timing.workSeconds` across attempts.
The relative error is (work − prediction) / prediction. Reopening or editing
a task preserves the baseline. Historical forecasts are never reconstructed
from later outcomes.

It exists because the estimate is overwritten in place. `estimated_seconds`
keeps only its newest value, and sync keeps only the newest write of a field.
Calibration needs to compare an attempt against the estimate the agent was
working to, not the one somebody set afterwards. Every change emits an
`estimate_changed` event carrying the old and new value, whether it came from
`staple estimate` (MCP `set_estimate`) or a status write carrying `--estimate`.
Neither path touches an open attempt's reading. The reading stays anyway,
because an imported or restored workspace has no event log to replay.

### How an attempt opens

Every rule is a side effect of a **local** claim or status mutation, in the
same transaction, like `startedAt`. No caller writes an attempt directly, and
**applying a pulled operation never runs these side effects**. A pulled
operation applies under a suppressed journal scope, so any attempt row it
changed would change on the applying device alone and never reach the others.
Attempt state therefore arrives on other devices only as `attempt` and
`attemptTransition` operations, carrying the originating device's own
timestamps. It is never re-derived from the applied issue change, and never
dated by the local event an apply re-emits, whose `created_at` is the apply
time.

| Local mutation | Result |
|---|---|
| `checkout` succeeds and creates a new claim | A new attempt, `openedBy: "checkout"`. |
| `checkout --steal-if-stale` succeeds (`claim_stolen`) | If the previous holder has an open attempt, it ends (`interrupted`, `claim_stolen`, `inferred`, `endedAt` = the previous holder's `lastActivityAt`, `endedAtSource: "last_activity"`). Either way a new attempt opens with `openedBy: "steal"`, and [the resume rule](#the-resume-rule) sets `resumesAttemptId`. |
| The holder re-claims an issue it already holds with an open attempt (the crash-recovery path, which returns the row and emits nothing), with the same `sessionRef` or none | Nothing. The open attempt is returned. Re-claim stays idempotent. |
| The same re-claim with a different `sessionRef` | The open attempt stays open and gains an `attempt_session_added` transition. **No interruption is inferred** (see below). |
| The holder re-claims an issue it still holds but whose latest attempt has ended (a reported interruption, or an [orphaned](#orphaned-attempts-are-closed-at-read-time) attempt) | A new attempt, `openedBy: "reclaim"`, with `resumesAttemptId` set by the resume rule. |
| A non-derived `status` write moves an issue into the `active` category without a checkout | A new attempt, `openedBy: "status"`, `claim.scope: "none"`, agent = the actor. |

A derived flip, a gate, an approval or a queue change never opens an attempt.
Every opening write accepts an optional idempotency key, and a replay returns
the original attempt.

**Why a new harness session is not an interruption.** A change of `sessionRef`
under one agent identity would mean the old session died only if every
identity ran one session at a time. It does not: the MCP setup in
[mcp-tools.md](mcp-tools.md) names every Claude Code install
`STAPLE_AGENT=claude`, and the CLI falls back to `$USER` when no identity is set,
so two live sessions routinely share one identity. Staple records the
second session and concludes nothing. Interruptions become visible through a
per-session identity: a second session under a different name is refused by
the claim and has to steal. Or the resuming session reports
the old attempt's end first (`staple attempt interrupt <ref> --reason
harness_exit`) and then re-claims.

The honest limit: **most interruptions are inferred, not reported.** A harness
killed by a usage limit or a closed terminal cannot say so. The interruption
becomes visible only when someone steals the claim, releases it as stale, or the
resuming agent reports it. Until then the attempt reads `running` with a growing
`idleSeconds`, which is exactly what the claim already says about a dead holder.

### The resume rule

One rule, applied whenever any attempt opens on an issue by any path: **if the
issue's latest attempt (by `startedAt`, then `id`) has effectively ended
`interrupted` or `orphaned`, the new attempt's `resumesAttemptId` names it.**
The rule is evaluated by the opening device, and the value is stored, so it does
not change afterwards. If the latest attempt read `contested: true` at that
moment, the link is still written, and the `attempt_started` transition's
`detail` records `resumeBasis: "contested"`. `resumeBasis` replicates as part
of that transition record. The `contested` flag itself is derived at read time
and never replicates.
Otherwise `resumesAttemptId` is `null`. The rule covers every sequence the
individual rows would miss: a stale release followed by a fresh checkout, a
reported interruption followed by another agent's checkout, and a steal from a
holder whose attempt had already ended. An attempt that ended `completed`,
`yielded` or `failed` is never resumed. Work picked up after review, a block or
a failure is a new attempt with no link, and `ordinal` still orders it.

### How an attempt ends

The default outcome is set by the local mutation that clears or moves the claim,
keyed on the category the issue enters. `endDetection` is `reported` when the
mutation's actor is the attempt's agent and `by_other` otherwise. `endedBy`
records the actor either way.

| Mutation | `outcome` | `endReason` | `endDetection` |
|---|---|---|---|
| Leaves `active` for `review` or `done` | `completed` | `review` / `done` | `reported` / `by_other` |
| Leaves `active` for `blocked` | `yielded` | `blocked` | `reported` / `by_other` |
| Parked by a gate. The claim is cleared, and a gate can only be put on a parent, so this ends an attempt on a checked-out parent. | `yielded` | `gated` | `reported` / `by_other` |
| Leaves `active` for `cancelled` | `yielded` | `cancelled` | `reported` / `by_other` |
| Leaves `active` for `ready` or `unstarted` by a status write | `yielded` | `returned` | `reported` / `by_other` |
| `release` | `yielded` | `released` | `reported` / `by_other` |
| `release --if-stale` (`claim_released_stale`) | `interrupted` | `released_stale` | `inferred` |
| `claim_stolen` | `interrupted` | `claim_stolen` | `inferred` |
| Explicit interruption report ([below](#lifecycle)) | `interrupted` | the reported reason | `reported` / `by_other` |
| Reconstruction only: a pre-capture tenure the same agent's first recorded attempt continued ([History before capture](#history-before-capture)) | `yielded` | `capture_began` | `reconstructed` |

`failed` is never inferred. It means *the agent concluded it could not do the
work*, and only the agent can say that. It is passed as an optional `outcome`
(with a `reason`) on the claim-clearing mutation that accompanies it (`release`,
`status`), which overrides the default row. A `failed` outcome with no
claim-clearing mutation is refused with `validation`. A failed attempt that kept
the claim would be a claim nobody is working.

The claim and the attempt can briefly disagree in one direction, and it is
legal: **a claim may be held with no open attempt** after the holder reported an
interruption (for example, a harness hook that fires when the provider refuses
a request for a usage limit) and before it resumes. The read surfaces show this
as `attempts.current: null` beside a live `claim`, with `attempts.last.outcome:
"interrupted"`. The reverse, an open attempt with no claim behind it, is closed
by the mutation that cleared the claim when that mutation is one of the rows
above. When it is not, it is closed by the next rule.

### Orphaned attempts are closed at read time

A claim can be cleared or moved by a path that runs none of the side effects
above:

- **An applied remote operation.** Another device's release, steal, status
  change or lease projection moves `checkout_agent` here under a suppressed
  journal scope.
- **A merge of two offline devices**, each of which opened its own attempt on
  one issue.
- **A status recategorized** out of `active` in the vocabulary (`staple
  statuses`), which moves every issue carrying it with no event and no claim
  change per issue.
- **`statuses remove --migrate-to`**, which moves the rows as a vocabulary rename,
  not as status transitions.
- **A cloud restore or rewind**, which deletes and re-stages issue rows.
- **Hand edits and imports.**

Enumerating these as write-time hooks would leave the next unlisted path
uncovered, so the rule is derived at read time. It reads only **replicated
data**: the issue row and the attempt rows, which every device holds after
applying the same operations. It never reads the local conflict table. A
conflict record exists only on a device whose own write overlapped the incoming
one, detection is never journaled, and a device that bootstrapped after the
disagreement never detects it. A rule that switched on the conflict table would
therefore give a third device a different answer.

> An attempt whose stored `state` is `running` or `paused` is **effectively
> ended** when any of these holds:
>
> 1. its issue no longer exists (`issue_removed`);
> 2. the issue's status is not in the `active` category (`left_active`);
> 3. the issue's `checkout_agent` is non-null and is not the attempt's agent
>    (`claim_moved`). This applies to every attempt, including one with
>    `claim.scope: "none"`;
> 4. the attempt has `claim.scope` other than `none` and the issue's
>    `checkout_agent` is null (`claim_cleared`);
> 5. a later attempt on the same issue is effectively open
>    (`superseded_by_merge`). This applies to every attempt.
>
> Attempts are evaluated newest first (by `startedAt`, then `id`), so clause 5
> is well founded: of two stored-open attempts that survive clauses 1 to 4, the
> newer one stays open.

**The contested case.** Two offline checkouts of one issue leave two
stored-open attempts, with different agents and `claim.scope` other than
`none`. They also leave a conflict on the claim pair, and until a human
resolves it each device keeps its own `checkout_agent`, because the contested
field is stripped from incoming operations and from the snapshot re-read
([conflict preservation](sync.md#conflicts-are-preserved-never-resolved-silently)).
Clauses 3 and 4 would then orphan a different attempt on each device. So the
trigger is the replicated shape itself:

> When an issue has **two or more stored-open attempts with different agents and
> `claim.scope` other than `none`**, clauses 3 and 4 are not evaluated for those
> attempts. Clauses 1, 2 and 5 still are, so the newest of them stays open and
> the others read orphaned with `superseded_by_merge`. Every one of them,
> open and orphaned alike, reads `contested: true`.

Only the clauses whose input can diverge are skipped. Status is not part of the
trigger, so an issue another device moved to review or done still ends the
attempts on it through clause 2. If `status` is itself under an open conflict,
clause 2 can differ between the devices that hold the conflict. That affects
reads only, and it settles when the conflict is resolved. The contested case
ends when the attempts it covers are down to one stored-open attempt, which
happens through the stored end below.

Two offline checkouts under the **same identity** (for example `claude` on two
machines) do not trigger the contested case, because the agents do not differ.
Clause 3 cannot tell the two attempts apart either, so they fall through to
clause 5. The newest one survives, deterministically on every device. The
losing attempt's device still waits for its own claim conflict to be resolved
before it writes that attempt's end.

An effectively ended attempt reads `state: "ended"`, `outcome: "orphaned"`,
`endDetection: "derived"`, the clause's `endReason`, and `storedState` equal to
the stored value. It has `endedAt: null` with reason `end_not_observed`, and a
derived `endedAtBound` equal to its `lastActivityAt`.

**The orphan is written down once, by the device that opened it.** A
derivation is not monotonic. A status recategorized out of `active` and back
in, a restore, or a conflict resolution can make the clauses stop holding, and
a purely derived orphan would then revive as `running` with the gap counted as
active time. So the device that opened the attempt (`deviceId`, or the only
device of an unconnected workspace) journals a **stored orphan end** when all of
these hold:

- it is running a **mutating** command in that workspace: a write through the
  CLI, MCP or HTTP, or a sync. The end is journaled at the start of that
  command. Read-only surfaces never write it (`show`, `ls`, `inbox`, `events`,
  MCP `get_task` and the other read tools, HTTP `GET`), so a read never writes
  to the journal;
- on a connected workspace, its last pull reached the head of the log.
  `sync_state` records the cursor at which a pull last reached the head, and
  when (`head_reached_cursor`, `head_reached_at`, workspace migration 013); the
  condition holds while the cursor has not moved since, so a pull stopped
  part-way, or a re-bootstrap that resets the cursor, clears it. This narrows the window in which the real end is still in
  flight. It does not close it, because the other device may not have pushed
  yet. The [apply rule](#a-stored-orphan-end-never-overwrites-a-real-end) is
  the actual protection;
- it has no open conflict of its own on the issue's claim pair. After the
  conflict is resolved, the loser's device sees the winner's `checkout_agent`,
  clause 3 holds for its own attempt, and it writes that attempt's end. That is
  what ends the contested case. For this write the device evaluates all five
  clauses against its own rows, and the contested-case skip does not apply. The
  skip exists to keep reads from diverging, and a device with no open conflict
  of its own holds the settled claim.

The stored orphan end is `outcome: "interrupted"`, `endReason` set to the
clause's reason, `endDetection: "inferred"`, `endedAt` equal to the attempt's
`lastActivityAt` and `endedAtSource: "last_activity"`. It is an ordinary
`attempt.update`. From then on the stored row says `ended`, the derivation
agrees with it, and nothing can revive it.

#### A stored orphan end never overwrites a real end

A remote steal or release journals its `issue.update` and its `attempt.update`
from one scope, but push batches and pull pages are bounded, so the two can
arrive separately, and an orphan end can be written in the gap. A stored orphan
end is recognizable: `endDetection: "inferred"` with one of the orphan reasons
(`claim_moved`, `claim_cleared`, `left_active`, `superseded_by_merge`,
`issue_removed`, and the orchestrator lane's `issue_resolved` and
`superseded_by_newer`). Any other stored end is a **real end**.

Choosing between the two is an **apply rule**, not a conflict-detection rule.
Conflict screening runs only on a device whose own write overlapped. A third
device applies both operations in log order, and so does the Worker's
per-key fold behind `/snapshot` and backups. Only a rule that every reader
of the log applies makes them all hold the same end:

> When an `attempt` operation that sets end fields is applied, an **orphan end
> never overwrites a real end** that the row already holds, and a **real end
> always overwrites an orphan end**. A **state that is not an end** (a pause or a
> resume) **never overwrites any end** the row already holds, and any end always
> overwrites it. Otherwise the ordinary rules apply.

The third clause exists because a pause is also an `attempt.update`. A holder that
paused offline while another device stole the claim sends its pause after the steal's
end in the log, and without the clause the pause reopened the attempt everywhere the
fold was read, after which the holder's own stored orphan end replaced the steal's.

The rule compares the incoming end fields (`state`, `outcome`, `endReason`,
`endDetection`, `endedBy`, `endedAt`, `endedAtSource`) with the stored ones as
one unit. So **any `attempt` operation that sets end fields carries all seven**,
never only the ones that changed. Attempts are not among the row-diff tables,
so the store writes this payload itself. When a reader drops an incoming orphan
end or a stale state under this rule, it records none of those keys in its field-write
provenance (the Worker fold's `fieldWrites`, the client's
`sync_field_writes`). Otherwise a device hydrated from that fold would inherit
provenance for a write it never took. Every reader of the log implements it: the client applier, the
Worker fold (and with it `/snapshot` hydration and backups), the tail fold and
the test service. This is the same arrangement as revision placement, where
[every reader of the log uses one rule](sync.md#conflicts-are-preserved-never-resolved-silently).
A pair of an orphan end and a real end, or of an end and a state that is not
one, is settled by this rule, in either direction and in either order of
arrival, and **records no conflict**. Conflict screening skips the end fields
for exactly those pairs. The opening device does not write a stored orphan end
while it holds an open conflict on that attempt's end. Two real ends that disagree still conflict as usual, and so
do two orphan ends that disagree.

The bounded exception is the interval before the opening device next runs a
mutating command. A revival inside that window reads as `running`, and a
device that never runs again leaves the attempt to the derivation for good.
The contested case has the same limit. If the losing device never runs again,
the contested case stays in place permanently. The newest of the attempts
survives, which is not necessarily the one whose agent holds the claim, and
every attempt in the case keeps reading `contested: true`. All of this is
visible: `storedState` shows that no end has been written. An attempt
whose stored end is `interrupted`, whether real or orphan, is resumable by
[the resume rule](#the-resume-rule).

### Lifecycle

```
            open (checkout | steal | reclaim | status)
                              │
                              ▼
   ┌──── pause ─────────  running  ◄──── resume ────┐
   │                        │  ▲                    │
   ▼                        │  └── milestone        │
 paused ────────────────────┼───────────────────────┘
   │                        │
   └──── end ──────►  ended (completed | yielded | failed | interrupted)
                              │
                              └── if interrupted (or read as orphaned),
                                  the next attempt names it in resumesAttemptId
```

Transitions, each stored as one immutable **attempt transition** record and
each emitting one local event of the same name:

| Transition | From → to | Written by | Carries |
|---|---|---|---|
| `attempt_started` | none → `running` | the opening mutation | `openedBy`, `resumesAttemptId`, concurrency |
| `attempt_milestone` | `running` → `running` | the holder | `label` (one line), optional `commentId` and/or `document: {key, revision}` pointing at the checkpoint it summarizes |
| `attempt_paused` | `running` → `paused` | the holder | `reason`: `checkpoint_before_reset`, `awaiting_reset`, `awaiting_input`, `operator`, `other` |
| `attempt_resumed` | `paused` → `running` | the holder | `reason`, optional |
| `attempt_interrupted` | `running`/`paused` → `ended` | a report (`staple attempt interrupt`) or an inferring mutation | `reason`. A report may give only `provider_limit`, `harness_exit`, `operator_stop` or `unknown`. `claim_stolen` and `released_stale` are written only by the mutations they name, and a report that gives one is refused with `validation`. The orphan reasons are written only by the [stored orphan end](#orphaned-attempts-are-closed-at-read-time). |
| `attempt_session_added` | `running`/`paused` → unchanged | a re-claim by the same agent from a different harness session; the holder's comment, checkpoint or `run hook pair` when the attempt has no session yet | the new `sessionRef`. Not an interruption: see [How an attempt opens](#how-an-attempt-opens) |
| `attempt_ended` | `running`/`paused` → `ended` | the claim-clearing mutation | `outcome`, `endReason` |

**Pause and interruption are different on purpose.** A pause is planned, keeps
the claim and the harness session, and resumes the same attempt: paused time is
not attempt active time. An interruption is the end of a tenure. Whatever
continues the work afterwards is a new attempt with `resumesAttemptId`, because
it may be another harness, another agent, another device or a later limit
window, and each of those is a fact a scheduler has to be able to see. This is
what lets the lifecycle reconstruct interruption boundaries: every boundary is
an `ended`/`interrupted` attempt followed by one that names it.

A milestone does not duplicate the checkpoint text. The worklog stays a
revisioned document and the progress note stays a comment. The transition
points at them, so "resume reads the latest checkpoint" is one lookup.

Transition record:

```json
{
  "id": "c7e1…",
  "attemptId": "0b6f2c1e-…",
  "kind": "attempt_paused",
  "at": "2026-09-24T14:51:00.000Z",
  "actor": "opus-s1",
  "detection": "reported",
  "reason": "checkpoint_before_reset",
  "detail": { },
  "concurrency": { "…": "see below" }
}
```

Transitions are ordered by `at`, then `id`. They carry no per-attempt counter,
for the same reason `ordinal` is derived: a counter two devices can both
allocate is a counter they will both allocate. The local event is emitted with
an explicit content key in the shape `ids.ts` uses for its level-triggered keys,
`<kind>:<entityId>:<count>:<32 hex>`:
`attempt_transition:<attemptId>:1:<32 hex of sha256(transition id)>`. The
count is always the literal `1`, because exactly one id is hashed. It is never a
counter. Because
the key is derived from the transition id, re-applying a pulled transition
re-derives the same key and cannot duplicate the timeline.

### Heartbeat

`staple attempt heartbeat <ref>` (MCP `record_attempt_event`, `event:
"heartbeat"`) says the session working an open attempt is still alive. It is
accepted only from the attempt's own agent, on an attempt that is running or
paused, and refused (`conflict`) for anyone else and for an ended attempt.

It is **not a transition**. It is not evidence of work and moves nothing in the
attempt's timing (`activeSeconds`, the attempt's `idleSeconds`, the orphan
bound). It records the newest instant on the attempt's one row in
`attempt_heartbeats` (workspace migration 025), upserted and never moved back,
and writes no event, no transition and no operation: it is **machine-local**,
like `runs`. One beat per minute for a day stays one row, the timeline stays
quiet, and nothing travels.

What reads it is the claim. A held issue's `lastActivityAt` is the newest of the
holder's events, comments and document revisions on it and the heartbeat of the
holder's open attempt on it (`HOLDER_LAST_ACTIVITY` in `store.ts`, the one
definition `claimActivityFor` and `claimActivity` share), floored at the
checkout. A session that works without writing stays live, and one whose
process exited stops beating and goes quiet. Every reader of the claim agrees:
`show`/`get_task`, attention's silent claims, the queue, the stale badge,
`checkout --steal-if-stale` and `release --if-stale`. Because the heartbeat
stays on the machine that wrote it, the rule holds where the attempt lives;
another device judges the claim by the holder's synced writes, as claims
themselves are local to a database unless a lease is held.

Who sends it: an interactive session that works for a long time without writing
runs the verb itself (the agent guide says so), and `staple run drive` sends it
for the sessions it launches. The take checked the ticket out to the run's actor,
which opened the worker attempt, so the driver beats that attempt (`role:
worker`) on the poll tick it already has while the session's process is alive, no
more often than every 10 s. The heartbeat never fails the driver: a `conflict`
(the session handed the ticket on, released it, or lost it to a steal) is the
claim leaving the session's hands and is skipped in silence, and any other
refusal is reported once per session as `attempt_heartbeat_failed`. When the
process exits the beats stop, so a ticket a dead session left held goes quiet.

### Concurrency context

Every transition records what else was running when it happened, because a
burn rate means nothing without the number of agents producing it:

```json
"concurrency": {
  "observedAt": "2026-09-24T14:51:00.000Z",
  "scope": "device",
  "openAttemptsInWorkspace": 3,
  "openAttemptsInWorkspaceByRole": { "worker": 3, "orchestrator": 0 },
  "storedOpenAttemptsStartedHere": 5,
  "storedOpenAttemptsStartedHereByRole": { "worker": 4, "orchestrator": 1 },
  "storedOpenAttemptsOnAccountStartedHere": 4,
  "workspaceSyncedThrough": "2026-09-24T14:50:12.000Z",
  "missing": {}
}
```

| Field | Meaning |
|---|---|
| `scope` | Always `device`. The counts are what this machine's databases know, and no field claims otherwise. |
| `openAttemptsInWorkspace` | Effectively open attempts in this workspace database, including any pulled from other devices. Both lanes count, because both spend provider budget. |
| `openAttemptsInWorkspaceByRole` | The same count split by lane, `{worker, orchestrator}`. |
| `storedOpenAttemptsStartedHereByRole` | `storedOpenAttemptsStartedHere` split by lane, from the presence index's `role` (hub migration 007); `null` with `source_unavailable` when there is no index. |
| `storedOpenAttemptsStartedHere` | **Approximate.** Attempts opened on this machine that the presence index (below) holds as open, across the reachable workspaces in the hub registry. Pulled attempts are excluded, because they run elsewhere. The index stores open/ended. It cannot evaluate the [orphan rule](#orphaned-attempts-are-closed-at-read-time), so it can over-count until its next refresh. |
| `storedOpenAttemptsOnAccountStartedHere` | The subset of the previous count whose `providerBinding` names the same account as this attempt. `null` with reason `no_provider_binding` when this attempt has none. Approximate in the same way. |
| `workspaceSyncedThrough` | The workspace's `last_sync_at`, or `null` with reason `not_connected`. How stale the "other devices" part of the first count may be. |

**How the machine-wide counts stay cheap.** Computing them by opening every
registered workspace database on every transition would make one transition
cost as much as the number of repositories. Instead, `hub.db` keeps a
machine-local **presence index**, the `attempt_presence` table (hub migrations
006 and 007): one row per attempt opened on this machine (`workspace`,
`attempt_id`, `provider`, `account_ref`, `session_refs`, `started_at`,
`ended_at`, `role`). That makes
both counts one indexed query on one file. The index is a cache, and its rules
reflect that:

- It is written **after** the workspace transaction commits, as a best-effort
  step outside the journal seam. [Sync obligation 7](sync.md#the-journal-seam-and-what-it-owes)
  keeps hub writes away from the seam, and a hub write cannot be atomic with a
  workspace transaction anyway. A failed or skipped write loses no telemetry:
  the workspace rows are the record.
- It is updated from **every** change to an attempt this machine opened,
  including a pulled `attempt.update` that ended one and a stored orphan end.
  Hub state is machine state and is not journaled, so applying an operation may
  write to it.
- Rows for workspaces that are unregistered, moved, or whose database cannot be
  opened are excluded from the counts. Any command in a workspace can refresh
  that workspace's rows, and a full rebuild reads every reachable workspace.
- Because it stores ended/open and not the derived orphan state, the counts are
  **approximate and can be too high**. The field names say `storedOpen` for that
  reason.

Agents on another machine against the same subscription, and interactive or
headless sessions that never touch staple, are invisible here. Their usage
still shows up in the account's percentages. The counts therefore neither bound
the account's real concurrency from below nor from above. They describe what
this machine started through staple, approximately.

### History before capture

Attempts can be **reconstructed** for work done before attempts were recorded,
from the events that already exist: `checkout` opens, `claim_stolen` interrupts
and reopens, `release` / `claim_released_stale` / a `status_changed` out of the
active category end. A reconstructed attempt carries `provenance:
"reconstructed"`, `openedBy: "reconstructed"`, `endDetection: "reconstructed"`,
`harness: null` and `providerBinding: null`, each with a `before_capture_began`
reason in `missing`. Crash-recovery re-claims left no event, so a reconstructed
history under-counts interruptions and says so. Analytics exclude reconstructed
attempts from trusted samples unless asked, as they exclude `approximate`
timing.

Reconstruction is a command (`staple attempt reconstruct`), because reconstructed
attempts replicate and a migration never journals. It is idempotent: a reconstructed attempt's
id is a UUID-shaped digest of its issue and the event that opened it. It reads an issue's
events up to its **first recorded attempt**, where capture began, and writes no
transitions. A tenure still open at that point is ended by the rule that fits:

- **The first recorded attempt is a steal.** The tenure was interrupted:
  `interrupted` / `claim_stolen`, dated at the holder's last activity as the
  steal's own event recorded it. The recorded steal keeps the `resumesAttemptId`
  its device stored when it opened (the resume rule saw no attempt then, and a
  stored value never changes), so this boundary reads by adjacency, not by link.
- **The first recorded attempt is the same agent's re-claim.** The tenure went on
  as that attempt. It ends at the boundary as `yielded` / `capture_began`, a
  reason only reconstruction writes. It is never read as an interruption, and no
  later orphan rule sees the two as a merge.
- **Anything else, or no recorded attempt at all.** The claim was cleared or moved
  by an operation another device made, which re-emits no event locally, so the
  issue's replicated row decides. Done and cancelled end at `completed_at` and
  `cancelled_at`. Any other category ends by the ending table at the row's
  `updated_at`, an upper bound, so a claim cleared by a remote release reads as
  `yielded` / `returned`, the label a status write back to ready also gets. A
  claim now held by another agent reads as `yielded` / `released`, dated at that
  agent's `checkout_at`: the row cannot tell a release followed by a checkout
  from a steal, and reconstruction never claims an interruption it has no event
  for, so a remote steal is recorded as a release. A tenure the row shows still
  held by its agent stays open.

## Limit windows

### A reset is an absolute instant

Every reset is stored as a UTC instant, never as a duration. "Resets in 3h" is
converted at capture time, `capturedAt + 3h`, and marked as converted. The
reason is that a relative value is only true at the instant it was read. Stored
as-is, it becomes wrong as soon as it is read again.

```json
{
  "id": "e0a4…",
  "provider": "openai",
  "accountRef": "codex-plus",
  "limitKey": "codex.primary",
  "label": "5h",
  "windowSeconds": 18000,
  "windowSecondsSource": "observed",
  "anchor": "unknown",
  "resetsAt": "2026-09-24T19:04:29.000Z",
  "resetsAtSource": "observed_absolute",
  "startsAt": "2026-09-24T14:04:29.000Z",
  "firstSampleAt": "2026-09-24T14:10:02.114Z",
  "lastSampleAt": "2026-09-24T14:51:00.310Z",
  "planTier": "plus",
  "supersededBy": null,
  "supersededReason": null,
  "status": "current",
  "missing": {}
}
```

| Field | Meaning |
|---|---|
| `id` | UUID v4, minted when the first sample of a new window instance is ingested. |
| `provider` | `anthropic`, `openai`, or another lowercase provider slug. |
| `accountRef` | The operator's label for the account ([Privacy](#privacy)). |
| `limitKey` | The provider's own name for the limit, lowercased and dotted: `five_hour`, `seven_day`, `spend_limit` from Claude Code. `<limit_id>.primary` and `<limit_id>.secondary` from Codex. Positional Codex keys are **not** renamed to `five_hour` by assumption. The window length is its own field. |
| `label` | A display string derived at read from `windowSeconds` when known (`5h`, `7d`). Never a key, never stored. |
| `windowSeconds` | The window's length. `windowSecondsSource`: `observed` (the provider reported it, as Codex's `window_minutes` does) or `documented` (taken from the provider's published description, lower confidence). `null` with a reason when neither exists. |
| `anchor` | How the provider places the window: `first_use` (starts at first activity after the previous reset), `fixed_schedule`, `sliding` or `unknown`. **`unknown` unless the source states it.** No source staple reads states it, so every window this build writes has `anchor: "unknown"`. |
| `resetsAt` | UTC instant. `resetsAtSource`: `observed_absolute` (the provider gave an instant) or `derived_from_relative` (the provider gave a duration and staple added it to the capture instant; precision is the source's rounding). |
| `startsAt` | `resetsAt − windowSeconds` **only when** `windowSeconds` is `observed`. Otherwise `null` with reason `not_reported_by_source`. |
| `firstSampleAt`, `lastSampleAt` | Derived at read from the window's samples: the bounds of what was actually observed. `lastSampleAt` is part of the staleness test. |
| `planTier` | The provider's plan name when the source reports one (Codex `plan_type`), otherwise `null` with reason `not_reported_by_source` (Claude Code reports none). Optional. Explains a limit and identifies nobody ([Privacy](#privacy)). |
| `supersededBy`, `supersededReason` | Stored. The id of the window instance that replaced this one before it reset, and why: `reset_moved` or `usage_reset` ([Window identity](#window-identity)); otherwise both `null`. Windows are machine-local rows, so these mutable fields are safe to write in place. |

Derived at read: `status`. It is `superseded` when `supersededBy` is set, otherwise
`current` (`now < resetsAt`) or `elapsed` (`now ≥ resetsAt`). "Superseded" is
stored exactly once, as `supersededBy`. `status` only reads it.

### Fixed, first-use and sliding windows

- A **fixed or first-use** window has one reset instant. Both are represented
  the same way, a `resetsAt`, and differ only in `anchor`. The scheduler needs
  the reset. It needs the anchor only to predict the *next* window's reset, and
  it must treat `unknown` as "the next reset cannot be predicted until the
  first sample after this one".
- A **sliding** window (usage ages out continuously, with no single reset) has
  `resetsAt: null` with reason `sliding_window`. No provider surface staple
  reads reports one. The encoding exists so that a source which does is not
  forced into a fake reset.

### Window identity

Samples join an existing window instance when `provider`, `accountRef` and
`limitKey` match and `|resetsAt − window.resetsAt| ≤ tolerance`. The default
tolerance is 120 seconds, to absorb a provider that recomputes or rounds its reset
between readings (`WINDOW_TOLERANCE_SECONDS` in
`src/core/telemetry/budget-store.ts`). The largest jitter seen in recorded
samples is 17 seconds.
Otherwise:

- A sample whose `resetsAt` is later than a window that has elapsed opens the
  next window instance.
- A sample whose `resetsAt` differs beyond tolerance from a window that is still
  current (a provider-side reset, a changed plan) opens a new instance and sets
  the old one's `supersededBy`, with reason `reset_moved`. Staple does not decide
  which reading was right. It keeps both.
- **While a window holds authoritative readings** (`usage_poll`: the
  provider's own account-wide figure), the provider governs it. Which readings
  COUNT toward the window's high-water mark, pace and burn:
  - A **passive** reading (status line, rollout, typed) that a later poll
    **confirms** (reads no more than one point below it) counts.
  - One that later polls all **contradict** does not: a status line
    re-rendering an old cache after a reset, a rollout line the provider has
    since overruled. A reading from before the window's **first** poll needs
    two contradicting polls, so one outlier first answer (a 0 during a provider
    hiccup) cannot hide what the status line had been saying.
  - One taken **after the latest poll and above it** is **held back** while
    live polling is on and that poll is fresh (at most `POLL_FRESH_SECONDS`,
    600 s, twice the 5-minute schedule, before the read); the next poll
    confirms or contradicts it. With live polling off, or the latest poll
    older than that (every poll failing, the agent unloaded), it counts at
    once, as it would with no poll at all, so a stopped poller never hides
    real usage.
  - A poll stamped more than 60 s after the read's instant (this machine's
    clock has since stepped back) governs nothing until its stamp is within a
    minute of now: it neither contradicts nor holds back a reading.
  - Every read and preview applies the same rule at its own instant: Usage,
    `staple budget`, history, forecasts and the `forget` preview's before and
    after.
  - A window with no poll counts every reading, as before. Every reading stays
    exactly as stored. `staple budget history` (and `list_budget_samples`)
    marks each with `counted` and, when a poll overruled it, `contradictedBy`
    (that poll's id); `regression` is derived among counted readings only, and
    the human listing says *not counted* in plain words.
  - **The trade-off:** while polls arrive, genuine fast growth that only the
    status line has seen shows up one poll late (up to 5 minutes), because the
    provider's figure is the one trusted while it is fresh. That is the price
    of never letting a stale cache raise the figure.
  - A poll **closes the window** (`usage_reset`: the provider reset or refunded
    usage without moving `resetsAt`) only when it AND the window's previous
    poll are both more than one point below the counted high-water mark,
    judged with the new poll counted. One outlier answer (a transient 0, two
    backends a couple of points apart) never closes a window. The reading
    opens the successor instance, which the closed one's `supersededBy` points
    at. A reset that moves `resetsAt` is `reset_moved`, above.
  - A reading **taken before** the poll that opened a `usage_reset` successor
    (a rollout scanned late, a status line observed before the reset) goes to
    the closed instance, never to the successor.
- A sample with **no `resetsAt`** (older Codex builds, below) joins no window. It
  is stored with `windowId: null` and reason `reset_not_reported`, is usable as
  historical evidence of usage and window length, and never feeds a current
  reading.

## Budget samples

### What providers actually expose

Staple reads only fields that have been observed. The table lists what was
checked, and how. Confidence refers to the
*surface's stability*, not to whether the numbers are accurate: staple has no
means of auditing a provider's arithmetic.

| Provider surface | What it reports | How verified | Confidence |
|---|---|---|---|
| **Claude Code status line input** (JSON on the configured `statusLine` command's stdin) | `rate_limits.five_hour`, `rate_limits.seven_day` and, behind a gateway, `rate_limits.spend_limit`, each `{used_percentage (0–100; spend_limit may exceed 100), resets_at (Unix epoch seconds)}`. Documented as present only for subscribers, only after the first API response, and each window only while its reset has not passed. No window length, no plan tier, no account, no observation timestamp. Values carry one decimal place. | The schema text bundled in Claude Code 2.1.281 | High for that version's shape. Medium across versions. See [the status-line caveats](#status-line-readings-are-cached-re-reads). |
| Claude Code `/usage` | Session and weekly percentages and reset times, including per-model weekly limits | Interactive screen only | Not a machine source. An operator may type a reading in (`operator_manual`). The endpoint behind it is a live-polling source (below). |
| **Claude OAuth usage endpoint** (`GET https://api.anthropic.com/api/oauth/usage`, `Authorization: Bearer <Claude Code's OAuth access token>`, `anthropic-beta: oauth-2025-04-20`) | `five_hour` and `seven_day`, each `{utilization (0–100), resets_at (ISO-8601 with microseconds)}`, the same limits the status line reports; `resets_at` is null while no window is running. Also per-model and codenamed limits, spend, and a breakdown, none of which staple reads | The path, the header and the three URL variants in the Claude Code 2.1.283 binary (the `/usage` fetch); one read-only GET with the author's own sign-in, 2026-09-28 | Medium: undocumented. Read only with [live polling](#live-polling) on. |
| Anthropic `anthropic-ratelimit-unified-*` response headers (`5h-utilization`, `5h-reset`, `7d-…`) | Utilization and reset per window | Header names appear in the Claude Code 2.1.281 binary. Undocumented. | Low. Staple never sees these responses and never makes the request, and no ingestion path reads them. |
| Codex CLI rollout files (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, `event_msg` lines with `payload.type = "token_count"`) | `payload.rate_limits.limit_id`, `primary` and `secondary` each `{used_percent, window_minutes, resets_at (Unix epoch seconds)}`, `plan_type`, `credits`. The line's own `timestamp` is ISO-8601 UTC. Observed windows: 300 and 10080 minutes. A second limit id (`premium`) was observed with `primary: null, secondary: null`. Older builds (lines from a 0.45 alpha on the same machine) write `limit_id: null`, `resets_at: null` and windows of 299 and 10079 minutes. **No file on the machine carries a relative `resets_in_seconds`** (the parser handles one anyway: [Codex rollout rules](#codex-rollout-rules)). Values are whole numbers. | codex-cli 0.156.1 files, and every older rollout on the author's machine | Medium. The file format is undocumented. See [Codex rollout rules](#codex-rollout-rules) for forks and old lines. |
| Codex `/status` | Same percentages, interactive | Interactive screen only | `operator_manual` only. The endpoint behind it is a live-polling source (below). |
| **Codex usage endpoint** (`GET https://chatgpt.com/backend-api/wham/usage`, `Authorization: Bearer <tokens.access_token>`, `ChatGPT-Account-Id: <tokens.account_id>`, both from `<codex home>/auth.json`) | `plan_type` and `rate_limit.primary_window` / `secondary_window`, each `{used_percent, limit_window_seconds, reset_after_seconds, reset_at (Unix epoch seconds)}`; `additional_rate_limits` entries `{limit_name, metered_feature, rate_limit}`. Also the account's email and ids, which staple never reads into anything kept. A window not yet started reads `used_percent: 0` with `reset_after_seconds` equal to the window, so its `reset_at` moves on every request | The `/wham/usage` path and the response structs in the codex-cli 0.158.0 binary; one read-only GET with the author's own sign-in, 2026-09-28 | Medium: undocumented. Read only with [live polling](#live-polling) on. |
| Token counts in harness transcripts (Claude Code session transcripts, Codex `info.total_token_usage`) | Tokens per request or per session | Present in the files | High as token counts. **Not normalizable**: neither provider publishes a subscription limit in tokens. |
| Other provider usage endpoints reached with the user's OAuth credential | Used by some community tools | Not examined | Not read. Staple has pollers for the two endpoints above only ([Live polling](#live-polling)). |

API-key usage without a subscription has request and token rate limits, not
subscription windows. It is out of scope. The reason code `not_subscriber`
names that case; no source in this build produces it.

### The sample record

```json
{
  "id": "5d2a…",
  "windowId": "e0a4…",
  "provider": "openai",
  "accountRef": "codex-plus",
  "limitKey": "codex.primary",
  "unit": "percent_of_limit",
  "usedPercent": 6.0,
  "remainingPercent": 94.0,
  "exceeded": false,
  "resetsAt": "2026-09-24T19:04:29.000Z",
  "method": "observed",
  "confidence": "medium",
  "source": {
    "kind": "codex_rollout",
    "harnessVersion": "0.156.1",
    "field": "payload.rate_limits.primary"
  },
  "observedAt": "2026-09-24T14:51:00.310Z",
  "observedAtSource": "provider",
  "recordedAt": "2026-09-24T14:51:01.002Z",
  "attemptId": "0b6f2c1e-…",
  "sessionRef": "4be07a51f2e39c1d",
  "heartbeat": false,
  "dedupKey": "9f0e…",
  "missing": {}
}
```

### Units

`unit` names what the number counts, and only one unit normalizes. Every
source staple reads reports `percent_of_limit`; the other units are the closed
set a reading can carry, and no ingestion path in this build writes them:

| `unit` | Normalizes to `remainingPercent` | Example |
|---|---|---|
| `percent_of_limit` | Yes | Claude `used_percentage`, Codex `used_percent` |
| `tokens` | No: `limit_not_published` | Transcript token totals |
| `usd` | Only when the source also reports the limit in `usd` | A gateway spend limit reported in currency |
| `requests` | No: `limit_not_published` | Request counts |

Normalization is arithmetic on the reported value and nothing else:
`remainingPercent = max(0, 100 − usedPercent)`, `exceeded = usedPercent ≥ 100`.
`usedPercent` is always kept as reported, including values above 100 and
fractional values. It is never rounded. Resolution differs by source: Claude Code
values carry one decimal place, and Codex values have all been whole numbers,
so a Codex burn below one percent between two samples cannot be measured.
Staple stores what arrives and assumes no resolution. Forecasting has to
allow for the quantization of each source.

There is no conversion between units. In particular, **no sample ever converts
runtime or tokens into a percentage**. That conversion is the error these
records exist to prevent.

### Provenance

Every sample says where its number came from:

| Field | Values | Meaning |
|---|---|---|
| `method` | `observed` | The provider reported the value and staple read it verbatim. |
| | `estimated` | A value computed from local evidence (for example, tokens against an assumed limit). Reads treat it as approximate and never as a measurement. No ingestion path in this build writes one: every source stores `observed`. |
| `source.kind` | `claude_code_statusline`, `codex_rollout`, `usage_poll`, `operator_manual`, `provider_report` | The ingestion path (`BudgetSourceKind` in `src/core/telemetry/formats.ts`). `usage_poll` is [live polling](#live-polling), the provider's own figure, asked for just before `observedAt`. `operator_manual` is `budget ingest --source manual`. `provider_report` is an explicit quota observation from an adapter with capture enabled. |
| `source.harnessVersion` | string or `null` | The harness build that produced the input, because field shapes change between builds. |
| `source.field` | string | The path of the value inside its input. |
| `confidence` | `high`, `medium`, `low` | Assigned by rule, never by judgement: `high` = observed through a surface its harness documents; `medium` = observed through an undocumented surface, or typed by an operator from a provider screen; `low` = estimated, or `resetsAt` derived from a relative value. |
| `observedAt` | UTC instant | When the provider's value was true, as far as the source says. |
| `observedAtSource` | `provider`, `capture` | `provider`: the source carries its own timestamp for the reading (a Codex line's `timestamp`, from a line that is not [fork-copied](#codex-rollout-rules)). `capture`: the source carries none, so `observedAt` is the capture instant. That is an upper bound on how fresh the value is, not a claim about it (the Claude Code status line is always `capture`). |
| `sessionRef` | hashed id or `null` | The harness session that produced the reading: the status-line `session_id`, or the Codex rollout's thread id: the first `session_meta` line's `payload.id`, which is also the tail of the rollout's file name and the value a fork's `forked_from_id` names. Not `payload.session_id`, which newer builds set to the root thread of a fork tree (it differs from `payload.id` in every fork and in sub-agent rollouts), so hashing it would merge a fork or sub-agent with its parent. An attempt reported from a Codex thread hashes the same `payload.id`. Hashed as for attempts ([Privacy](#privacy)). `null` for `operator_manual`. |
| `recordedAt` | UTC instant | When staple stored it. A large gap between `observedAt` and `recordedAt` identifies a late ingestion, such as a backfill from rollout files. |

There is no `derived` method. A value staple computes (an interpolation, a burn
rate, a forecast) exists only in read payloads and in the scheduler's decision
records, and is never written back as a sample. Stored samples are always
readings.

### Linking samples to attempts

`attemptId` is set at ingestion when exactly one effectively open attempt on this device
matches the sample's `providerBinding` and harness `sessionRef` (the status-line
input carries its session id). Otherwise it is `null` with reason
`no_matching_attempt` or `ambiguous_attempt`. Burn per attempt is derived at
read time from the samples that bracket it inside one window instance (using
the [high-water rule](#regressions-within-a-window)), summed across instances
when it spans a reset. It is reported with `attribution: "sole_known"` when
`storedOpenAttemptsOnAccountStartedHere` was 1 throughout and `"shared"` otherwise.
If any count is unknown (`null`) and nothing shows a second attempt,
`attribution` is `null` with that count's reason. An unknown count is never
read as "alone".

The read brackets each window instance separately:

- A window counts only if it holds **at least one reading inside the
  attempt**. A reading from before the attempt says nothing about what the
  attempt burned. With none inside, the window's delta is `null` with
  `stale`, never a measured `0`.
- The **end** is the window's high-water at or before the attempt's end (for
  an open attempt, now).
- The **start** (`baseline`) is the window's high-water at or before the
  attempt's start (`window`). If the window holds no such reading, the start
  is one of three things. It is `0` when the limit's previous instance reset
  inside the attempt, because a reset is the provider's statement that usage
  restarts (`reset`). It is the high-water at the start of the instance this
  one superseded, when this one's readings continue from it: a moved reset
  (`superseded_window`). Otherwise it is the first reading inside the attempt
  (`first_reading`). In that last case usage before it was not seen, so the
  window, and the limit's sum, carry `lowerBound: true`.
- A superseded instance is not summed beside the one that replaced it. Doing
  so would count one usage twice. There is one exception: when the
  replacement holds no reading inside the attempt, or does not reach it at
  all, the superseded instances' readings during the attempt are the measure.
  They are reported with the `superseded_window` baseline, or as a
  `first_reading` lower bound when none of them was read before the attempt.
`sole_known` means only that no *other attempt this machine knows of* ran on the
account. Usage from another machine, from an interactive session or from a
headless run outside staple lands in the same percentage and cannot be excluded,
so the read never calls a delta exclusive. With a shared account, a delta
belongs to every agent that ran during it, and the read makes no claim that it
can be divided among them.

### Source bindings produce the account

Neither automated source says which account it measures: the status-line JSON
has no account field, and a rollout line has only a plan name. The account
therefore comes from a **machine-local source binding** in the staple home's
`config.json`, never from the input:

```json
"telemetry": {
  "budgetCapture": false,
  "bindings": [
    { "source": "claude_code_statusline", "configDir": "~/.claude", "provider": "anthropic", "accountRef": "personal-max" },
    { "source": "codex_rollout", "home": "~/.codex", "provider": "openai", "accountRef": "codex-plus" }
  ]
}
```

A Claude Code binding is keyed by its config directory (`CLAUDE_CONFIG_DIR`, or
`~/.claude` when unset), which is how one machine runs two Claude accounts. A
Codex binding is keyed by `CODEX_HOME` (or `~/.codex`), and a rollout file
belongs to the binding whose home contains it. At ingestion the status-line path
resolves the binding from the `CLAUDE_CONFIG_DIR` it inherits from the Claude Code
process. `--account` overrides the binding, and a source with no binding and no
flag is refused with `validation` naming the missing binding. Nothing is stored
under a guessed account. The same resolution gives an attempt its default
`providerBinding` at checkout when the agent reports its harness and passes no
`--account` (`source: "machine_binding"`). With no binding it is `null` with reason
`no_binding_configured`.

### Status-line readings are cached re-reads

The Claude Code status line does not measure anything. Each Claude Code process
keeps the `rate_limits` from its **own last API response** and re-sends that
object every time it renders the status line, including on a timer when a
refresh interval is configured. Three consequences are binding on ingestion:

- A status-line sample is always `observedAtSource: "capture"`. A re-send of an
  unchanged value proves that the process is alive. It does not prove the provider
  measured again.
- Two concurrent sessions on one account hold caches of different ages and
  alternate between them, so a later sample can show lower usage than an
  earlier one. That is handled by [the regression rule](#regressions-within-a-window),
  not treated as a refund.
- Headless runs (`claude -p`) and SDK-driven sessions may never render a status
  line. Their usage appears only when some interactive session on the same
  account next receives a response. For those sessions the source is
  `source_unavailable`, while their burn still shows up in the account's
  percentage.

### Codex rollout rules

- **Fork-copied history is skipped, and only at the start of the file.** A
  rollout whose first `session_meta` line carries `payload.forked_from_id`
  begins with its parent's history copied in, re-stamped at or just after the
  fork instant. One file on the author's machine has all 388 lines at a single
  timestamp, with `used_percent` rising from 36 to 83 under one `resets_at`.
  Other forks stamp their copies 1 to 3 ms after the `session_meta` line, so a
  timestamp-equality rule misses them. Let the **fork instant** be the outer
  `timestamp` of that `session_meta` line (not `payload.timestamp`). Walking the
  file's token-count lines from the first one, a line is a copy when either
  test holds:
  1. **Pre-fork content match.** Its `rate_limits` (`limit_id`, `primary`,
     `secondary`, compared whole) equals a reading stamped **before the fork
     instant** in an ancestor rollout. The parent is found by `forked_from_id`,
     which is the tail of every rollout file name, then its parent, and so on
     up the chain, because a fork of a fork copies copies. Ancestor readings
     from after the fork instant are excluded: the parent keeps running after
     the fork, both processes see the same account-level percentages, and the
     fork's own later readings often equal them.
  2. **Opening burst, a heuristic.** It follows the previous **token-count
     line** (for the first one, the fork instant) by no more than 1,000 ms.
     This catches copies whose ancestor is missing or was itself trimmed. It
     can also drop the fork's own first reading when that lands inside the
     burst. That loses one reading and never mis-dates one.
  Skipping covers only the **leading contiguous run**. The walk stops at the
  first token-count line that passes neither test, and nothing after it is
  skipped, whatever it matches. Skipped lines are reported by ingestion as
  `{stored: false, reason: "fork_copied"}` and never reach the dedup key.
- **Old lines without `limit_id` or `resets_at`** get `limitKey`
  `unlabelled.primary` / `unlabelled.secondary`, `windowSeconds` exactly as
  reported (299 × 60, not rounded to 300), `resetsAt: null` with
  `reset_not_reported`, and `confidence: "low"`. They [join no
  window](#window-identity).
- **Relative resets.** None has been seen in a rollout. A line that carries
  `resets_in_seconds` and no `resets_at` is converted at the line's own
  `timestamp` (not at ingestion) and marked `derived_from_relative`, with
  `confidence: "low"`. A typed reading's relative reset
  (`budget ingest --source manual --resets-at 3h`) is converted at capture.

### Regressions within a window

Usage inside one window instance can read lower than an earlier reading from
the same account. Causes include status-line caches of different ages, parallel
Codex sessions, and provider-side corrections. Across the rollouts on the
author's machine, merged across files and ordered by line timestamp, 98
readings fall below the window's running high-water mark, by up to 9 points,
once fork copies are removed by the leading-run rule above (887 lines skipped).
Other copy-detection rules tried during review gave between roughly 60 and 100
readings, with a maximum of 8 or 9 points, so the figure depends on the rule
and not on the provider. With the copied lines
included it is 945 readings, by up to 42 points, so most apparent regressions
in raw rollouts are fork copies and not provider behaviour. Staple does not
pick the right one:

- Every sample is stored as reported. Nothing is clamped or rewritten.
- A read marks a sample `regression: true` (derived) when its `usedPercent` is
  below the highest earlier `usedPercent` in the same window instance, by
  `observedAt`.
- Current pressure and per-attempt burn use the window's **high-water** value,
  the highest `usedPercent` observed so far, which is the conservative reading
  for a budget. Reads report `regressionCount` beside it so a noisy window is
  visible.
- High-water errs in one direction only. If a provider resets or refunds usage
  **without moving `resetsAt`**, high-water keeps reporting the old, higher
  figure until the window ends, unless [live polling](#live-polling) is on: the
  provider's own readings then govern the window, discount passive readings
  they contradict, and close it (`usage_reset`) after two lower answers in a
  row ([Window identity](#window-identity)). The scheduler then under-admits, which is the
  safe failure, and `regressionCount` makes it visible. A window instance that
  closes with a large regression is evidence for that case, and staple does not
  act on it silently.
- High-water is **undefined for a sliding window** (`resetsAt: null`,
  `sliding_window`), because there is no window instance to take the maximum
  over. For such a limit, current pressure is the latest sample by `observedAt`
  and burn is `null` with reason `sliding_window`. No rule for sliding windows
  exists, because no source staple reads has one.

### Ingestion cadence

Claude Code renders the status line often, so ingestion compares each reading
with the **latest stored sample for the same window and the same harness
`sessionRef`**. "Latest" means the greatest `observedAt` that is not after the
incoming reading's own, not the most recently recorded, so a backfill ingested
out of order compares against its real neighbour and not against a later
reading. The age that makes a heartbeat is measured the same way, from that
neighbour's `observedAt` to the incoming reading's, within one session and so on
one clock. The comparison is per session because concurrent sessions on one
account alternate between caches of different ages. Compared per window
alone, every render would differ from the last and be stored. A sample is
stored only when `usedPercent` differs from that latest sample, or when
`resetsAt` differs from it by more than the window tolerance (a sub-tolerance
jitter is the same reading), or when that latest sample is older than 300
seconds. The last kind is stored with `heartbeat: true`. A heartbeat shows
that capture was running. With `observedAtSource: "capture"` it does not show a
fresh provider observation, so coverage reports capture gaps and never presents
heartbeats as measurements. `dedupKey` is the first 32 hex characters of
`sha256` over the tuple `(source.kind, accountRef, limitKey, sessionRef,
resetsAt, usedPercent, observedAt)`. For `provider_report` only, insert `provider` immediately after `source.kind` to distinguish matching account labels and readings across providers.
Replaying the same rollout file therefore stores nothing twice. Fork-copied lines
never reach the key, because they are skipped, not deduplicated. Samples live
in `hub.db`, not in the events table, so the key is a plain digest and not an
event key.

### Removing a reading

A reading that should never have been stored can be removed:
`staple budget forget <reading-id>... [--yes]`, the MCP tool
`forget_budget_samples {ids, confirm?}` and `POST /api/budget/forget`
(`{ids, confirm?}`), all through one store method, `BudgetStore.forget`. The
case it exists for is a synthetic status-line payload piped through the live
ingest. Its reset was about 1.5 hours before the real one, so it opened a
window of its own. That window was first observed after the real window's
first reading, so it superseded the real one under [Window
identity](#window-identity). The fake window then read as current, and the real
readings kept joining a window marked superseded.

- **Consent.** Without `--yes` or `confirm: true` nothing is removed. The
  answer is a preview, and the preview is the removal run and rolled back in
  one transaction, so it is exactly what consent would do. It lists each
  reading and its window, and what the window becomes. It also shows each
  affected limit's current window and latest reading before and after, as
  `get_budget` reads them. The CLI exits 2 with the preview in
  `detail.preview`. MCP and HTTP answer it with `applied: false`.
- **Ids.** A full id, or a prefix of at least 8 characters that names exactly
  one reading. An unknown id is `not_found`. A shorter prefix is `validation`
  (`id_too_short`), and an ambiguous one is `validation` (`ambiguous_id`). A
  prefix is hex digits and dashes, so it never reaches `LIKE` as a wildcard.
  Nothing is removed on a refusal: all or nothing.
- **Windows.** A window instance exists because a reading opened it, so one left
  with no reading is removed. A window left with readings is kept. If the
  reading that opened it is among those removed, the window takes `resetsAt`,
  `windowSeconds` and `startsAt` from the earliest-recorded reading left, as if
  that reading had opened it (`rederivedFrom`). A sample carries no plan tier,
  so `planTier` becomes `null` with reason `opening_reading_removed`.
  The windows a removed window had superseded are released. Each one's overlap
  with the windows still standing is then settled again by the rule a new
  window meets: of two overlapping instances, the one first observed earlier is
  superseded by the other. So a real window a false one displaced stands
  again, unless a later real instance displaced it too. `status`, high-water
  and `regression` are read-time derivations and follow without a write.
- **It cannot be undone.** A forgotten reading is never stored again from the
  same input. In particular, a forgotten Codex reading is never re-read from its
  rollout. Nothing restores one. Every answer carries this as `note`, the
  preview first.
- **Replays.** The removed readings' `dedupKey`s are kept in `budget_forgotten`
  (hub migration 008). A reading whose key is there is skipped with reason
  `forgotten`, so re-reading the same rollout, or the same input in any form,
  does not bring it back. A new observation has a new `observedAt`, so a new
  key, and is stored. A status-line render is captured when it arrives, so
  the same payload sent again later is a new observation.
- **Audit.** One JSON line, `{at, action: "forget", via, readings, windows}`,
  is appended to `logs/budget-collect.log` after the commit. A log that cannot
  be written does not undo or hide the removal. The answer succeeds with
  `auditLog: null` and a plain `warnings` entry, so a caller does not retry a
  removal that already happened.
- **Machine-local.** It writes `hub.db` and the staple home's log, never a
  workspace, and nothing replicates. The HTTP route is token-gated,
  Origin-checked and POST-only, and never arms the post-write sync trigger. Its
  body must be a JSON object; anything else is 400 `invalid_body`.

### Automatic collection

`telemetry.budgetCapture` is false until something sets it. `staple install --yes`
sets it to true when `config.json` has no `telemetry` key and `--no-telemetry` was not
passed. It never changes a `telemetry` block that is already there. That turns on
request measurement and nothing else. It binds no account, so no plan limit is
collected, and it leaves the status line, the watcher and live polling alone.

Automatic collection makes the rest **one explicit action** rather than five manual
steps: `staple budget setup … --yes` (or, from the web Settings, the consent ticket
`POST /api/budget/collection/plan` returned with the plan, sent back to
`POST /api/budget/collection/setup`). Without that, no binding, wrapper or watcher
below is installed, and `staple budget setup` alone only prints its plan.

Setup does four things, each only when it is not already so, and records what
it changed in the staple home (`telemetry/collection.json`):

- **Capture on, and the two bindings** (`--claude-account`, `--codex-account`,
  for the homes `--claude-config-dir` and `--codex-home` name or their
  defaults), exactly as `budget capture on` and `budget bind` would.
- **A status-line wrapper** in the Claude config directory's `settings.json`
  (skipped with `--no-statusline`).
  The existing `statusLine` command keeps running unchanged, as the tail of a
  plain POSIX command list that first hands staple its own copy of the input in
  the background: the [rollback-safe recipe](cli.md#provider-budget) plus a
  marker (`: staple-statusline-wrapper/v2;`) so it is never wrapped twice. No
  shell is nested, so the command means what it meant in the shell Claude Code
  runs it with. Nothing waits on staple and nothing it prints reaches the
  status line. Every edit is computed and checked when the plan is made: the
  file is refused if it is not valid JSON or not writable, a symlink is
  followed to the file it points at, the file is copied to
  `backups/claude-settings/` in the staple home first and written as a
  temporary file renamed over the original, changing only the `command` string
  (or inserting one `statusLine` member when there was none). A status line
  that already runs `staple budget ingest` (the hand-installed recipe or the
  `--tee` pipeline) is left alone.
- **A local usage watcher** (skipped with `--no-watcher`): on macOS a user launch agent
  (`~/Library/LaunchAgents/com.staple.budget-collect.plist`) that runs
  `staple budget collect --quiet` every 5 minutes (`--interval`). Elsewhere
  setup prints the equivalent cron line and installs nothing. A collect run
  checks the Claude transcripts and active and archived Codex rollouts
  described under [Local request usage](#local-request-usage) and
  ingests only those that are new or whose size or mtime changed since the last
  successful run, newest first and
  at most 100 per provider per run (`--max-files`), so a backlog drains over several runs.
  A grown file is read from where the last read stopped when its first bytes and
  the bytes just before that point are both unchanged. A Codex rollout must also
  have ended any leading fork-copy run (the copy rule needs nothing before that
  point). Otherwise it is read whole.
  Replays store nothing twice, so a lost cursor costs one re-read. One run at a
  time per provider (`telemetry/claude-collect.lock` and `telemetry/collect.lock`
  for Codex). Each Codex scan appends one line to
  `logs/budget-collect.log`, rotated at 256 KiB. A launch agent another staple
  home loaded under the same label is never touched: setup refuses at plan
  time and names the `launchctl bootout` that frees it.

`staple budget unsetup --yes` reverses exactly what setup did: the original
`statusLine` command comes back byte for byte (or the member or file staple
added is removed), the agent is unloaded and its plist deleted, and capture and
each binding go back to what they were **before** setup, but only while they
still hold what setup wrote. A later change by hand is left alone. Readings
already stored are kept. `staple budget status` reports capture, each source's
newest reading and its age, the wrapper and watcher state, and the problems
among them. The web page's consent is a single-use ticket bound to a digest of
the plan it showed, so what is applied is what was read.

Everything here is machine-local and makes no network call. The UI routes are
excluded from the post-write sync trigger for that reason. The one exception is
live polling, below, which has a consent of its own.

### Live polling

The passive sources only produce a reading while the harness runs: the status
line inside a terminal Claude Code session, a rollout while Codex works. On a
machine where the operator mostly works in other front-ends, readings go hours
stale. **Live polling** asks each bound provider for the account's current
usage instead, the same way Claude Code's `/usage` and Codex's `/status` do.

- **Its own consent, off by default.** `telemetry.livePolling` in
  `config.json`, absent (read as `false`) until the operator opts in with
  `staple budget live on --yes` (without `--yes` it prints what would be asked
  and exits 2), `staple budget setup --live --yes` (one more planned step that
  `unsetup` reverses), or the web Settings' *Live checks* toggle, which says the
  same before it is pressed. Capture must be on as well. With either off, no
  sign-in is read and no request is made. `staple budget live off` needs no
  `--yes` and removes the key.
- **When.** `staple budget collect` (what the 5-minute launch agent runs, so no
  second agent) runs the passive scan and then one poll, and the Usage page's
  Refresh runs the same (`POST /api/budget/collection/refresh`). A bound home is
  asked at most once per 4 minutes from the schedule and once a minute from
  Refresh, never before a 429's `Retry-After` has passed, with a 10-second
  timeout and no redirects. One run at a time (`telemetry/poll.lock`; a second
  run answers `busy`). What was last asked and how it went is kept per binding
  in `telemetry/usage-poll.json`, and each run that asked anybody appends one
  line to `logs/budget-collect.log` (per binding: outcome, readings stored,
  a failure's code).
- **What is asked, and with what.** One poller per provider
  (`src/core/telemetry/polling/`), behind one interface (`id`,
  `isAvailable(binding)`, `poll(binding) → readings | plain failure`) and a
  registry; adding a provider is one module and one line. Claude
  (`claude_code_statusline` bindings, provider `anthropic`): the OAuth usage
  endpoint above, with the access token Claude Code keeps for that config
  directory, read in Claude Code's own order: the keychain item in the current
  keychain search list (service `Claude Code-credentials`; for a non-default
  directory `Claude Code-credentials-<first 8 hex of sha256(directory)>`, never
  the default login), then `<config dir>/.credentials.json`. A keychain is never
  named by path, so a sandbox with its own HOME never reads the user's login. Codex (`codex_rollout` bindings, provider
  `openai`): the usage endpoint above, with `<codex home>/auth.json`.
- **Readings like every other.** Each window becomes a reading under the limit
  key the passive source uses (`five_hour`, `seven_day`; `codex.primary`,
  `codex.secondary`), with the documented or observed window length and
  `source.kind: "usage_poll"`, `observedAtSource: "capture"` (the answer
  carries no timestamp of its own, so `observedAt` is this machine's clock when
  it arrived), confidence
  `medium` (undocumented endpoints), stored through the same store method as
  every source, so Usage, forecasts and pressure read them unchanged. A window
  with nothing running (Claude: no `resets_at`; Codex: not started) stores
  nothing, like a passive source with no window, and the page says the
  allowance is full rather than unknown. The provider's readings govern the
  window they are in ([Window identity](#window-identity)).
- **Honest failure.** A failed poll stores nothing, keeps its plain reason
  (`signed_out`, `expired`, `unsupported_login`, `rejected`, `rate_limited`,
  `timeout`, `network`, `provider_error`, `unexpected_response`, each with a
  sentence such as "Sign in to Claude Code again"), and the Usage page shows it
  above that account's cards, so an old figure never appears without its
  reason. An expired sign-in is reported and never refreshed: the provider's
  own tool renews it the next time it runs. `staple budget status` lists a
  failure as a `poll_failed` problem.
- **Credentials.** Read at call time into memory, sent only to that provider's
  usage host, never logged, printed, stored, returned, synced or written back.
  A failure carries only the poller's own sentence, never a response body or
  an error message that could echo the token. The keychain is read through
  `/usr/bin/security`, the tool Claude Code itself uses, so a scheduled run in
  the user's launchd session reads it without a prompt.

### CLIProxyAPI hubs

A CLIProxyAPI hub pools
subscription sign-ins (Claude, Codex, Antigravity, Gemini) behind one address.
A hub saved under Settings → Usage is a third source of readings: staple asks
the hub's Management API for each pooled account's limits, so no harness home
on this machine needs binding.

- **Where it is kept.** `telemetry.proxySources` in `config.json` holds
  `{ id, kind: "cliproxy", label, url, enabled }` per hub. The management key
  is never there: it is in `<home>/secrets/<id>.key` (mode 0600, directory
  0700), is never returned by any read (a hub only says `hasKey`), and is
  deleted with the hub. A saved key is only sent to the address it was entered
  for: changing a hub's address, or testing another one, needs the key again.
- **Its own consent.** Saving a hub with its key is the consent to ask that
  hub, so it does not wait for `telemetry.livePolling`. `staple budget collect`
  asks the enabled hubs while capture is on; the Usage page's Refresh and
  `POST /api/budget/proxies/refresh` ask them either way. A hub whose last
  check succeeded is asked at most once per 4 minutes from the schedule and
  once a minute from Refresh; one whose last check failed is asked again at
  once. One run at a time (`telemetry/cliproxy.lock`).
- **What is asked.** `GET /v0/management/auth-files` lists the pooled sign-ins
  (on a 404, `GET /v8/management/credentials`). For each one that is not
  disabled, `POST /v0/management/api-call` has the hub call the provider's
  usage endpoint with `$TOKEN$` where the sign-in goes, which the hub fills in:
  no provider token reaches this machine. Claude and Codex answers go through
  the parsers live polling uses, under the same limit keys. Antigravity and
  Gemini answer per model (`fetchAvailableModels`); models are grouped into at
  most five limits (`<family>.claude`, `.gemini-pro`, `.gemini-flash`,
  `.gemini`, `.other`), each reading as its most used member, with no window
  length reported. Readings are `source.kind: "usage_poll"`.
- **Accounts.** Each pooled sign-in is an account named
  `<hub id>-<provider>-<8 hex>`, the hash taken from the hub's own name for the
  sign-in: stable, unique among accounts of one provider, and never an email.
  The page shows the hub's label for it when that is not an email, else
  "<provider> #n", under the hub's label. `GET /api/usage` and `GET /api/budget`
  give every plan-limit account a `display`: `{ label, providerLabel, family,
  sourceKind ("cliproxy" | "local"), sourceId, sourceLabel, ordinal, listed,
  duplicateOf }`, so a page never has to show a ref. `listed: false` is a
  sign-in the hub no longer lists (or a removed hub's): its readings stay until
  their windows end. `duplicateOf` names the account an entry is the same
  subscription as (one ChatGPT account id, else one sign-in email, signed in
  twice on the hub), whose readings it repeats: not a second allowance. The
  email and account id are compared in memory and never kept.
- **State and failure.** `telemetry/cliproxy-state.json` keeps, per hub, when
  it was last asked and each account's ref, label, provider and outcome: never
  a key, a token, an email or a response body. A hub that cannot be asked
  (wrong key, unreachable, not a hub) keeps its reason on its row; one account
  its provider refused is that account's failure, and the others are still
  read. An account a provider rate-limited is left alone until its
  `Retry-After` (5 minutes when none was given).
- **Routes.** `GET /api/budget/proxies` reads; `POST /api/budget/proxies/save`,
  `/delete`, `/test` and `/refresh` write, are Origin-checked and never arm the
  sync trigger. `GET /api/usage` carries the same hub list as `proxySources`.

## Missingness

An unknown value is never zero, never the previous value and never an
estimate. The encoding is the same for every record on this page:

1. **Every measurable field is nullable, and `null` never means `0`.** Zero means
   measured zero, the same distinction [cli.md](cli.md#estimates-vs-actuals)
   draws for `activeSeconds` and for estimate sums.
2. **Every `null` measurable field has an entry in the record's `missing`
   object**, `{ "<field>": "<reason code>" }`. A field with a value never appears
   there. A consumer can therefore tell "not applicable" from "not known" without
   guessing from field names.
3. **An absent sample is a gap, not a row.** Staple never writes a placeholder
   sample. Gaps are reported by the read that spans them (see
   [coverage](#bounded-reads-coverage-and-truncation)).
4. **Nothing carries forward across a reset.** Once a window has elapsed, its
   last sample says nothing about the next window, and the current reading for
   that limit is `null` with reason `window_elapsed` until a new sample arrives.

Reason codes (a closed set; an unknown code from a newer build is preserved and
shown verbatim). `not_subscriber`, `limit_not_published` and
`unit_not_normalizable` are in the set and classified by the quality rules, but
no source in this build writes them, because every source reports a percentage:

| Code | Meaning |
|---|---|
| `not_reported_by_source` | The source ran and has no such field, or reported it as `null` (Codex's `premium` limit) |
| `source_unavailable` | No ingestion path is configured for this account or harness |
| `not_subscriber` | The account has no subscription windows (API-key usage) |
| `no_sample_yet` | Ingestion is configured and nothing has arrived |
| `stale` | The latest sample is older than the heartbeat interval allows |
| `window_elapsed` | The only samples belong to a window that has reset |
| `sliding_window` | The limit has no single reset instant |
| `limit_not_published` | The unit cannot be normalized because the provider publishes no limit in it |
| `unit_not_normalizable` | Any other unit without a matching limit |
| `not_on_this_device` | The value exists on the device that captured it, and budget data does not replicate |
| `no_provider_binding` | The attempt names no account, so budget cannot be joined to it |
| `no_binding_configured` | No [source binding](#source-bindings-produce-the-account) matches the harness, and no `--account` was passed |
| `reset_not_reported` | The source gave usage without a reset instant (old Codex lines), so the sample joins no window |
| `opening_reading_removed` | The reading that opened a window was removed ([Removing a reading](#removing-a-reading)) and the readings left do not carry the field (a window's `planTier`) |
| `end_not_observed` | An attempt read as `orphaned`: no device recorded when it actually stopped |
| `no_matching_attempt`, `ambiguous_attempt` | A sample could not be linked to exactly one attempt |
| `not_connected` | The workspace is not synchronized, so there is no sync horizon |
| `before_capture_began` | The record predates attempt capture (a [reconstructed](#history-before-capture) attempt, or a span before the first recorded one) |
| `not_supplied` | An optional self-reported field the agent did not send |
| `parse_error` | The source was read and the field could not be parsed. The raw value is not kept. |
| `input_missing` | A derived value with at least one missing input. It is accompanied by `missingInputs` |
| `never_started` | `workSeconds`, `leadSeconds` and `wall` of an issue that never entered `active` and has no worker attempt ([timing semantics](timing-semantics.md#missingness-for-the-new-fields)) |
| `not_applicable_cancelled` | `workSeconds` of a cancelled issue; `ownWorkSeconds` still reports what ran |
| `no_worker_attempt` | The issue started and has no worker attempt: work before capture, or a capture gap |
| `no_orchestrator_attempt` | `orchestrationSeconds` when no issue in the subtree has an orchestrator attempt |
| `replay_unavailable` | `wall` on a device whose event replay does not reach the row's status |
| `policy_not_defined` | A figure only an admission policy could define (`pressure.safeConcurrency`). Staple has no admission policy |
| `reserve_reached` | `pressure.ratio` when the remaining figure is already at or under the reserve: no pace is sustainable, so there is nothing to divide by |
| `no_eligible_records` | A cohort coverage figure or ratio aggregate over a population with no eligible record ([timing semantics](timing-semantics.md#cohort-coverage)) |

**Propagation.** Any value derived from a missing input is itself `null`, with
`input_missing` and the list of the inputs that were missing. A sum over a set
is `null` when no member contributed, and otherwise carries `coverage: {known,
total}` and `partial: true` when `known < total`. This is the rule that already
makes `childrenEstimatedSeconds` `null` rather than `0`. Consumers must not
replace a `null` with a default. What missing telemetry should mean for
admitting agents is a policy question, and staple has no admission policy. The
records' job is to keep missing values from looking like measurements.

**Quality states.** Every record on this page that carries a figure also has
exactly one quality state, `{state, reasons}` ([timing semantics](timing-semantics.md#quality-states)):
a sample, a limit's current reading, each window's part of a burn, a limit's
burn and an attempt's burn. A `null` figure is `provider-unavailable` when its
reason says the provider does not expose it (`not_reported_by_source`,
`not_subscriber`, `sliding_window`, `limit_not_published`,
`unit_not_normalizable`, `reset_not_reported`) and `missing` for any other
reason. A known figure is `approximate` when it is `estimated`, `low`
confidence, a sample that joined no window, a stale current reading, a lower
bound, partial, or a burn not known to be the attempt's alone; otherwise
`exact`. An attempt carries `effortSeconds` and its own state.

## Formats

| Kind | Format |
|---|---|
| Instant | ISO-8601 UTC with milliseconds and `Z` (`new Date().toISOString()`, `nowIso()`), as every staple timestamp already is. Lexicographic order is chronological order. Provider epoch seconds are converted on ingest. The conversion is exact, so the epoch is not kept. |
| Duration | Integer seconds in a field ending `Seconds`. Input accepts the existing vocabulary (`90s`, `30m`, `2h`, `3d`). |
| Percent | A JSON number on a 0–100 scale (not a 0–1 fraction), as reported. `usedPercent` may exceed 100. |
| Identifier | UUID v4 (`randomUUID()`) for attempts, transitions, windows and samples. Display handles (`ABC-42 attempt 3`, a window's `label`) are derived and never keys. |
| Hash input | Every `sha256` on this page hashes UTF-8 bytes. A tuple is serialized as a compact JSON array in the order written (`JSON.stringify([...])`, no whitespace). Strings are JSON strings, instants are their ISO-8601 strings, numbers are JSON numbers exactly as stored, and a missing value is JSON `null`. A single value (a transition id) is hashed as its bare string. `sessionRef`'s `harness name + ":" + session id` is a plain string, not a tuple. |
| Dedup key | Event keys for attempt transitions use the `ids.ts` level-triggered shape, `<kind>:<entityId>:<count>:<32 hex>` ([Lifecycle](#lifecycle)). Budget samples are not events, so their `dedupKey` is a bare 32-hex digest, the form the journal scope keys already take. |
| Enum | Lowercase `snake_case`, a closed set per field. The harness name is an open identifier matching `[a-z0-9][a-z0-9_.-]{0,95}`. A value from a newer build is preserved and shown verbatim, never coerced, following the unknown-field rule in [sync.md](sync.md#the-operation-envelope). |
| `accountRef` | Operator-chosen slug, `[a-z0-9][a-z0-9-]{0,63}`. |

Clocks: `startedAt`, `endedAt`, transition `at` and `recordedAt` come from the
local clock. `observedAt` and `resetsAt` come from the provider. Lease expiry
comes from the sync service. Nothing compares a local-clock value against a
provider instant without saying so. Reset countdowns are measured on `resetsAt`.
Staleness is measured on `observedAt`, the instant the value was true, because
it is the value's age that matters. A reading backfilled from a rollout a
minute ago can be two hours old. For a `capture`-sourced sample `observedAt`
is the local capture instant, so the comparison stays on one clock. For a
`provider`-sourced one it compares the local clock with the provider's
timestamp, and that is said here. `get_budget`'s `stale` and the history's
coverage gaps apply this one rule.

## Where it lives and what synchronizes

**Attempts and their transitions are repository state.** (An attempt's
[heartbeat](#heartbeat) is not: it is machine-local and never replicates.) They live in the
workspace database beside the issues they describe (the `attempts` and
`attempt_transitions` tables) and, when the repository is connected, replicate
as two entity kinds:

- `attempt`, keyed by `id`, with `create` and `update`. The fields that can
  change after creation are `state`, `outcome`, `endReason`, `endDetection`,
  `endedBy`, `endedAt` and `endedAtSource`.
- `attemptTransition`, keyed by `id`, `create` only and immutable once written,
  like `documentRevision`.

[sync.md](sync.md#protocol-evolution) is explicit that **a new entity kind is not
additive**, which is why attempts needed protocol 3. Both kinds go through the journal seam with its existing
obligations. The seam journals one operation per entity per mutation scope, so a
local steal journals the `issue.update` it already journals, an `attempt.update`
for the ended attempt, an `attempt.create` for the new one, and one
`attemptTransition.create` per transition, all in the same transaction. Applying
them runs none of the attempt side effects ([How an attempt
opens](#how-an-attempt-opens)). Each applied transition re-emits its local event
under its transition-derived key, as every applied operation already does.

**What protocol 3 means for a fleet.** It follows the standing decision that no
release stays compatible with old builds and the Worker is deployed first:

- The Worker that understands `attempt` and `attemptTransition` is deployed before
  any client that journals them. It advertises `{ min: 1, max: 4 }` now
  (`PROTOCOL_MAX` in `worker/src/limits.ts`); protocol 4 added `attachment`
  ([sync.md](sync.md#protocol-evolution)). Attempts still require protocol 3.
- The workspace client's `CLIENT_PROTOCOL` is 4 (`src/core/cloud/client.ts`). It was
  3 when attempts shipped. The hub-registry leg declares 2 (`REGISTRY_PROTOCOL`).
- A device that has not upgraded **stops converging** on that repository as soon
  as an upgraded device pushes anything, not only an attempt. Attempts are stored
  by a workspace migration (013), so every operation an upgraded device journals
  carries the newer `schema`, and an older client refuses a page holding one with
  `schema_ahead`. A page or fold that holds an attempt is also refused to it at
  the service, with `protocol_unsupported` and `requiredProtocol: 3`. Both are the
  existing refusals, working as designed: every device upgrades together, the
  Worker first, and upgrading the device is the only remedy.
- A workspace backup taken after the first attempt operation records
  `backups.protocol` 3, the lowest protocol that can replay it. A Worker rolled
  back to protocol 2 cannot restore it.

Two offline devices can each open an attempt on the same issue. Offline claims
are `local` and never implied exclusivity, and that does not change. After a
merge, both attempts exist and both are shown. Neither is deleted. The
[orphan rule](#orphaned-attempts-are-closed-at-read-time) leaves one of them
effectively open. While both attempts are stored-open, every device takes the
newer one as the survivor from the replicated rows alone, and marks both
`contested: true`. Once the claim conflict is resolved, the losing attempt's
opening device writes its end down, and the contested case is over. A contradictory stored end (one device completed, the other
recorded an interruption) is a field conflict on `attempt` and follows
[conflict preservation](sync.md#conflicts-are-preserved-never-resolved-silently),
never silent last-writer-wins. No part of this relies on the fencing token. The
service checks it on lease renew and release, not on push, and releasing a
superseded claim still clears it locally, so an attempt write from a stale holder
is not refused by the wire.

**Limit windows and budget samples are machine state.** They live in the staple
home's `hub.db`, because a subscription belongs to an account, and an account
spans every repository on the machine. They **do not replicate**, and join the
[never-leaves list](sync.md#what-never-leaves-the-machine). Replicating them
through a repository log would copy one person's subscription usage into every
repository they connect, and to anyone else connected to those repositories.
The consequence is stated rather than hidden: a second machine using the same
account sees none of the first machine's samples, and a replicated attempt read
on another device reports its burn as `null` with `not_on_this_device`.

Ingestion is local and **makes no network call**: it reads stdin (the status-line
pass-through) and local files (Codex rollouts), and nothing else. The one
exception is [live polling](#live-polling), which has its own consent.

Storage is additive: new tables and new columns with defaults, nothing altered
or dropped.

| Migration | What it adds |
|---|---|
| Workspace 013 (`execution-attempts`) | `attempts`, `attempt_transitions`; `sync_state.head_reached_cursor` and `head_reached_at` |
| Workspace 014 (`lifecycle-capture`) | `attempts.role` (default `worker`), plus event ordering and conflict columns used by timing and sync |
| Hub 005 (`budget-samples`) | `limit_windows`, `budget_samples` |
| Hub 006 (`attempt-presence`) | `attempt_presence`, the [presence index](#concurrency-context) |
| Hub 007 (`presence-role`) | `attempt_presence.role` |
| Hub 008 (`budget-forgotten`) | `budget_forgotten`, the keys of [removed readings](#removing-a-reading) |

Each workspace migration moves the `schema` number every operation carries.
Stored columns are the snake_case form of the stored fields on this page
(`issue_id`, `claim_scope`, `source_kind`, `observed_at`, …); derived fields have no column.

## Surfaces

### One shape on every surface

Every read and write below is one store method called by the CLI, the MCP tool
and, where one exists, the HTTP route alike. That rule is what keeps the queue's
verbs identical across surfaces ([queue.md](queue.md#operations-by-surface)), and
it is how the CLI and MCP give the same telemetry JSON structurally rather than
by tests catching drift. Attempts have no HTTP route of their own: the web UI
reads `attempts` from the issue payload (`GET /api/issue`, `GET /api/agent-context`)
and the attempt a write returns.

| CLI | MCP | Returns |
|---|---|---|
| `staple show <ref>` | `get_task` | Adds `attempts: {current, last, count}` beside `timing` and `claim`, derived at read |
| `staple attempts <ref> [--limit N] [--cursor C]` | `list_attempts` | `{items, truncated, nextCursor, coverage}`. Items carry the effective (read-time) state and `storedState`. |
| `staple attempt <attempt-id> [--limit N] [--cursor C]` | `get_attempt` | The attempt, its transitions (bounded), its `chain` and its derived burn |
| `staple attempt pause\|resume\|milestone\|interrupt <ref> [--reason R] [-m label] [--role R \| --attempt ID]` | `record_attempt_event` | The updated attempt. `--role` or `--attempt` is required when the actor holds an attempt in each lane |
| `staple attempt open\|end <ref> --role orchestrator` | `record_attempt_event` with `event: "open"`/`"end"`, `role: "orchestrator"` | The orchestrator attempt ([timing semantics](timing-semantics.md#the-orchestrator-lane)). The only way to set a role; `checkout`, `status`, `done`, `release` and the MCP claim tools refuse one |
| `checkout`, `status`, `done` take optional `--harness-session`, `--harness ID`, `--model`, `--provider`, `--account`, `--attempt-key K` (the attempt's idempotency key), and the claim-clearing verbs (`release`, `status`, `done`) take `--outcome failed --reason R` | the same fields on `checkout_task`, `release_task`, `update_task` (`harness_session`, `harness`, `model`, `provider`, `account`, `attempt_idempotency_key`, `outcome`, `reason`) | Unchanged payloads, plus `attempt` |
| `staple budget [--account A] [--reserve P]` (HTTP `GET /api/budget?account=&reserve=`) | `get_budget` | Per account, each current window with its latest sample, `status`, `missing`, and each limit's provisional [pressure](#pressure) |
| `staple budget history --account A [--since T] [--limit N]` | `list_budget_samples` | `{items, truncated, nextCursor, coverage}` |
| `staple budget forget <reading-id>... [--yes]` (HTTP `POST /api/budget/forget {ids, confirm?}`) | `forget_budget_samples {ids, confirm?}` | `{applied, asOf, readings, windows, limits, auditLog, warnings, note}`: without consent the [preview](#removing-a-reading), with it what was removed |
| `staple forecast <ref> [--reserve P] [--account A] [--model M]` (HTTP `GET /api/forecast?ref=&reserve=&account=&model=`) | `forecast` | `{asOf, subject, filter, snapshot, method, completion, budget}`: remaining work from calibrated durations and, apart from it, what that work costs each provider limit on this machine ([timing semantics](timing-semantics.md#budget)) |
| `staple timing quality [--kind K] [--parent REF] [--since T] [--include S] [--exclude S] [--exclude-reason R]` | `timing_quality` | Counts and coverage of the timing quality states over the eligible population, the ratio aggregates, and the eligible records, bounded ([timing semantics](timing-semantics.md#cohort-coverage)). HTTP `GET /api/timing/quality` |
| `staple calibrate [--kind K] [--priority P] [--parent REF] [--since T] [--include reconstructed] [--samples] [--for REF [--model M]]` | `calibration_cohorts` | Calibration cohorts over exact samples (reconstructed as its own set on request), each with its fallback level, coverage, medians, quantiles, intervals and bounds, heavy-tail test, timing floors, warnings and a snapshot id; or the samples, bounded; `--for` adds per-issue duration forecasts ([timing semantics](timing-semantics.md#calibration-cohorts), [confidence ranges](timing-semantics.md#confidence-ranges)). HTTP `GET /api/calibration` |
| `staple budget ingest --source host-usage` (stdin) | none | `{source: "host", storedCount: 1}` ([host usage](#host-usage-on-stdin)) |
| `staple budget ingest --source claude-statusline [--tee] [--account A] [--config-dir D]` (stdin), `--source codex-rollout <file> [--account A]`, `--source manual --account A --limit-key K --used P [--resets-at T] [--provider P]` | `record_budget_sample` | The stored sample, or `{stored: false, reason: "unchanged" \| "forgotten" \| "fork_copied"}` |

`--tee` passes the status-line input through to stdout unchanged, so staple can
sit in front of a status-line command the operator already uses.

Field names are the camelCase names on this page on every surface. `--json`
emits the store objects unformatted, and errors use the existing envelope and
exit codes: an event on an attempt that is not open is `conflict`, and a
malformed reading or report is `validation` (exit 2).

### Pressure

`get_budget` gives every limit a `pressure` block: how fast the current window
is being used against how fast it could be used and still keep the protected
reserve at the reset. It reads this machine's readings of the window and
nothing else (no workspace, no attempt), so it is the same on every surface
and in every workspace, and it never synchronizes.

**Everything here is provisional.** Sustainable burn, pressure and safe
concurrency are an admission policy's to define, and staple has no admission
policy. The read states one provisional definition of the first two and says so
on every report (`pressureRule: {provisional: true, unsafeAtRatio: 1, note}`),
the way the budget forecast states its provisional reserve, and every limit's
block carries `provisional: true` of its own. The three provisional rules (at or
under the reserve, the sustainable pace, the unsafe threshold) live in one
module, `src/core/telemetry/budget-pressure.ts`. The reserve is a
parameter (`--reserve P`, MCP `reserve`, HTTP `reserve=`), and without one the
same provisional 20% as the forecast applies, named on `reserve.source`.

| Field | Kind | Meaning |
|---|---|---|
| `observed` | measured | The window's pace: its high-water rise from the instance's first reading to its latest, per hour of wall clock ([the forecast's pace](timing-semantics.md#budget)). Needs two readings |
| `lastReadingAgeSeconds` | measured | How old the latest reading's value is at `asOf` (judged on `observedAt`) |
| `secondsToReset` | measured | From `asOf` to the reset the provider reported |
| `sustainablePercentPerHour` | forecast | `max(0, remaining − reserve) / hours to reset`: the pace that lands exactly on the reserve at the reset |
| `ratio` | forecast | `observed / sustainable`. Null with `reserve_reached` when the remaining figure is at or under the reserve |
| `state` | forecast | `unsafe` when the ratio is 1 or over (the pace reaches the reserve before the reset) or the remaining figure is at or under the reserve; `within` otherwise; null with the reason when either side is unknown |
| `exhaustion`, `reserveReach` | forecast | When the pace uses up what is left, and what is left above the reserve: `before_reset`, `after_reset`, `never` (a pace of 0), or for the reserve `already` |
| `safeConcurrency` | policy | Always null, `policy_not_defined`. How many agents a pressure admits is an admission policy's decision, and a number here would read as one |
| `confidence` | of `observed` | `low` with any warning, `medium` otherwise (never `high`: the rule is provisional). `small_sample` under 5 readings, `short_span` under 30 minutes, `regressions` when the provider's figure went down inside the window |

Unknown is never 0 and never `within`. A reading that is not current (the
window elapsed, the reading reported no reset) or a sliding window makes every
figure null with the reading's reason. A stale reading keeps `observed` (it
describes the window's past) and makes every forecast figure null with
`stale`, with one exception: a remaining figure already at or under the reserve
reads `unsafe` however old the reading, because a current window's high-water
only rises until its reset (only `exhaustion` then reads `stale`). One reading makes `observed` null (`input_missing`, `second_reading`)
and everything that needs it null (`input_missing`, `observed`), while
`sustainablePercentPerHour` still reads.

### Bounded reads, coverage and truncation

Every list is bounded: default `limit` 50, maximum 500. Every list returns:

```json
{
  "items": [ ],
  "truncated": true,
  "nextCursor": "opaque",
  "coverage": {
    "from": "2026-09-24T09:00:00.000Z",
    "to": "2026-09-24T15:00:00.000Z",
    "itemCount": 50,
    "gaps": [
      { "from": "2026-09-24T11:10:00.000Z", "to": "2026-09-24T12:40:00.000Z", "reason": "stale" }
    ]
  }
}
```

`gaps` lists spans in which capture did not run (no sample and no heartbeat),
each with a reason from the [missingness table](#missingness), so a consumer can
tell "capture saw no change" from "nobody was looking". A gap is a span of more
than **600 seconds**, two heartbeat intervals, with no stored sample, measured
on `observedAt`. One interval is not enough: an unchanged reading is stored
again only once the previous one is 300 seconds old, so a live session's
heartbeats land a little over 300 seconds apart. `stale` in `get_budget` uses
the same 600 seconds. Budget history reports a gap before the account's first
reading as `no_sample_yet`, and every other gap as `stale`. An attempt list
reports the span of an issue worked before any attempt was recorded in the
workspace as `before_capture_began`. When a page speaks for no span at all,
`from` and `to` are `null`, and `coverage.missing` gives the reason, as on
every other record. For budget history that reason is `no_sample_yet` or
`source_unavailable`. For an issue with no attempts it is one of the
[timing semantics](timing-semantics.md#missingness-for-the-new-fields) codes:
`never_started`, or `no_worker_attempt` when the issue has a start and no
attempt.

The cursor is a keyset position `(instant, id)`. The id breaks ties, because
one status-line render stores one sample per limit at the same `observedAt`.
Rows written between two pages never shift a page. A relative `since` (`2h`)
is resolved against the clock once, on the first page. A cursor is already
past it, so a later page never resolves it again. For `capture`-sourced
samples, "no change" still does not mean the provider measured again (see
[the status-line caveats](#status-line-readings-are-cached-re-reads)). `truncated` is never inferred from
`itemCount == limit`: it is stated.

## Privacy

- **Credentials are read only by live polling, and only after its consent.**
  Ingestion does not open `~/.claude/.credentials.json`, the macOS keychain,
  `~/.codex/auth.json` or any file or endpoint that needs them. With
  [live polling](#live-polling) on, a poller reads its provider's sign-in at
  call time and sends it to that provider's usage host and nowhere else. No
  OAuth token, API key, cookie or session secret is stored, logged or echoed,
  in whole or in part, by either. This matches [sync.md's redaction
  rule](sync.md#trust-boundaries).
- **Local transcript and rollout reads project only usage metadata.**
  The retained fields are numeric counts and costs, timestamps, safe model and
  version labels, hashed identifiers and the existing rate-limit fields.
  Fork detection uses the same fields in ancestor rollouts. JSONL lines may
  contain prompts, responses, workspace paths or repository data. These are
  discarded in memory and never enter the ledger, collection log or cursors.
  The status line's `cwd`, `transcript_path` and session name are discarded too.
  Host integrations use the [stdin contract](#host-usage-on-stdin). Staple
  does not inspect T3 Code's private caches or Antigravity's protobuf databases.
- **Accounts are labels, not identities.** `accountRef` is a name the operator
  chooses (`personal-max`). No email address, organization id or account UUID is
  stored. `plan_type` is kept as the optional `planTier` field of the
  machine-local [window record](#a-reset-is-an-absolute-instant), because it is
  not identifying and it explains a limit. Source bindings name config
  directories on this machine and stay in the staple home.
- **Harness session ids are hashed.** `sessionRef` is the first 16 hex characters
  of `sha256(harness name + ":" + session id)`. The harness name is the
  `harness.name` identifier. A provider report supplies the harness alongside the session id. For native samples it comes from `source.kind`
  (`claude_code_statusline` → `claude_code`, `codex_rollout` → `codex`), so a
  sample's `sessionRef` equals the `sessionRef` of an attempt reported from the
  same session, and the two can be joined. It is enough to tell "same
  session" from "new session", which is all the attempt rules need, and it does
  not reveal the transcript file name when the attempt replicates.
- **Attribution travels, as it already does.** The attempt's `agent`, harness
  name, version and model replicate with the attempt, like `checkout_agent` and
  the event `actor` ([sync.md](sync.md#entity-operations)). They are named here so
  that nobody finds out later that a model name travelled.
- **Budget data does not leave the machine** (above).

## Which features read which sections

| Feature | Sections it reads |
|---|---|
| The attempt lifecycle (`checkout`, `status`, `release`, `staple attempt`) | [The attempt record](#the-attempt-record), [How an attempt opens](#how-an-attempt-opens), [The resume rule](#the-resume-rule), [How an attempt ends](#how-an-attempt-ends), [Orphaned attempts](#orphaned-attempts-are-closed-at-read-time), [Lifecycle](#lifecycle), [Concurrency context](#concurrency-context), [Where it lives](#where-it-lives-and-what-synchronizes) |
| Budget ingestion and collection (`staple budget ingest`, `collect`, `setup`, `live`) | [Limit windows](#limit-windows), [Budget samples](#budget-samples) (source bindings, status-line caveats, Codex rollout rules, regressions), [Missingness](#missingness), [Privacy](#privacy) |
| Agent-facing telemetry JSON (CLI `--json`, MCP tools) | [Surfaces](#surfaces), [Bounded reads](#bounded-reads-coverage-and-truncation), [Missingness](#missingness) |
| Timing semantics and quality states ([timing-semantics.md](timing-semantics.md)) | Attempt `activeSeconds` vs issue `timing` ([The attempt record](#the-attempt-record)), pause vs interruption ([Lifecycle](#lifecycle)), `provenance`/`endDetection` and [History before capture](#history-before-capture) as quality inputs |
| Calibration and forecasting (`staple calibrate`, `staple forecast`) | `estimateAtStart`, outcomes, `chain`, per-attempt burn and `attribution`, the no-conversion rule ([Units](#units)), resolution caveat |
| The Usage view and `staple budget` | `get_budget` shape and its provisional [`pressure`](#pressure) block, `missing` reasons shown as unknown, [live polling](#live-polling) failures, [removing a reading](#removing-a-reading) |

## Design decisions

Each of these had an alternative. The records above follow the choice listed.

1. **Budget samples never replicate.** They are machine-local, and a second
   machine on the same subscription is blind to the first. Cross-machine burn
   would need a separate, opt-in, account-scoped channel (not the repository
   log), which would be a new consent in the sense of
   [Three consents](sync.md#three-consents). No such channel exists.
2. **An account is an operator label, not a derived fingerprint.** It stores
   nothing identifying, but two machines only agree on an account if the
   operator gives it the same name on both.
3. **Agent guidance recommends a per-session identity.** A shared identity
   (`STAPLE_AGENT=claude` on every install, or the `$USER` fallback) means a
   crashed session's successor re-claims silently, and the interruption is
   visible only if the successor reports it. The agent guidance staple writes
   recommends a per-session identity (for example `claude-<short session id>`),
   asks a resuming session to report the previous attempt's interruption, and
   asks every checkout to pass its harness session. The store accepts all three
   being absent.
4. **A status write into `active` with no checkout opens an attempt**, with
   `claim.scope: "none"`, so the work is not lost from telemetry. The
   alternative, refusing attempts without a claim, would leave that work
   unmeasured.
5. **Estimate history is kept twice.** `estimateAtStart` is recorded on every
   attempt, and every estimate change also emits `estimate_changed` with the
   old and new value. The event alone would not cover imported workspaces.
6. **Budget capture is one machine setting** (`telemetry.budgetCapture`) that is
   false when unset. `staple install --yes` turns it on when `telemetry` was never
   set, unless `--no-telemetry` is passed. Nothing is read from a harness while it is
   false. A reading typed with `budget ingest --source manual` is the operator's own
   and is stored either way. Plan limits also need an account binding or an explicit
   account, and live polling needs a separate consent that install never gives.
7. **Attempts shipped with protocol 3**, local tables and replicated entities
   together, with the Worker deployed first, following the support boundary
   sync already has. Local-only attempts would have left a history to seed
   later.
8. **Readings are kept until removed.** Heartbeats every five minutes are about
   2,000 rows per limit per week for each harness session that stays open all
   week, plus one row per change, and many sessions multiply that. Staple does
   not downsample or prune samples; only `staple budget forget` removes one.
