---
name: staple
description: Work with the Staple task tracker through MCP or CLI. Use when creating Staple tickets, taking work from its pickup queue, updating task context or progress, resuming interrupted work, or answering questions about Staple tickets and queues.
---

# Work with Staple

Read the target repository's `.staple/AGENTS.md` before working. It is the
repository-specific protocol; this skill helps discover and use it. Follow effective
instruction documents returned with a ticket or run as well. Do not replace project
rules with assumptions from another repository.

## Resolve the workspace and runtime

Use the configured Staple MCP tools or the installed `staple` CLI. For CLI reads
and writes, request `--json`. The global flags `--json`, `--ws`, `--db` and `--agent`
mean the same before or after the command: `staple --json --ws <slug> show <ref>` is
`staple show <ref> --json --ws <slug>`.
If Staple is unavailable, report that and follow the project's setup instructions.
Do not run a source checkout against live tracker data or read its database with SQL.

The workspace is normally discovered from the working directory, including linked
Git worktrees. For another project or an ambiguous location, use MCP's `ws` with
its registered slug or prefix, or CLI `--ws <slug>`. `staple hub ls --json` lists
registered workspaces. Never guess a database path or initialize a second tracker
to work around a missing workspace. When the runtime and a workspace disagree,
`staple doctor --ws <slug> --json` diagnoses that workspace read-only, from any
directory, and prints the repair for each failed check.

Use one agent identity throughout the session. Pass MCP `actor` on writes. For CLI
commands, set `STAPLE_AGENT` or pass `--agent <name>`, which every write accepts
(`staple --agent <name> new "<title>" --json`). Keep the identity used to claim work
when commenting and checkpointing; those writes establish the holder's liveness. A long
interactive session or stretch that writes nothing may run `record_attempt_event` with
`event: "heartbeat"` (CLI `staple attempt heartbeat <ref>`) on your open attempt every few
minutes to keep the claim from reading as silent; a session that `run drive` launches gets
these heartbeats from its driver automatically. It stays on this machine, so another device still
sees only your synced writes.

## Choose the narrow operation

| Request | MCP | CLI |
|---|---|---|
| Show the queue or what is next to a person | `show_queue` | `inbox --json` |
| Show what is waiting on a person (gates, reviews, their blockers, stopped or stalled runs, silent claims, merged PRs, conflicts) | `attention` | `attention --json` (`--hub` for every workspace) |
| Catch up on stale or drifted work (PR state, branch drift, file overlap, silent claims, open dependents) | `catch_up` | `catchup --json`, `catchup <ref> --json` |
| Show a ticket to a person | `show_ticket` | `show <ref> --json` |
| Show progress | `show_progress` | `show <ref> --json` |
| Show what this conversation is tracking, what changed or what needs the person here | `show_thread` with the conversation's `thread` (or `refs`) | none |
| Follow or stop following work in this conversation | `follow_items`, `unfollow_items` | none |
| Check version and workspace | `show_about` | `--version`, then `hub ls --json` |
| Check whether this machine's stop hooks deliver, and which sessions they connected | none | `run hook status --json` |
| Read what ACP sessions on this machine used (totals for every agent are on the web UI's Usage page) | `list_acp_usage` | `acp usage --json` |
| Check which Labs experiments are on | `show_about` (its `labs`), `get_setting` with `labs.<id>` | `labs --json` |
| Select authorized work internally | `next_task` | `queue next --json` |
| Read full context for a named ticket | `get_task` | `show <ref> --json` |
| Search for existing work | `list_tasks` with `q` | `ls -q <query> --json` |

Use the native display tools for person-facing questions when available. Preserve
their complete results so MCP Apps hosts can render the views. If rendering or the
tool is unavailable, say so and provide the useful text fallback. A queue question
does not authorize claiming work. Do not fetch a whole workspace tree for one ticket.

Carry the conversation on every MCP create and claim (`create_task`, `capture_idea`,
`import_idea`, `create_milestone`, `checkout_task`) as `thread`: `binding` when the host
gives a stable conversation identifier, otherwise the `collection` key (`thr_…`) the first
`follow_items` returned, kept in the conversation; with neither yet, `follow_items` without
`thread` saves the first refs and answers with the key. Never use an agent name, a path or a session id as a
binding. Work done with the CLI is not followed on its own: call `follow_items` with its
refs. Show `show_thread` when the person asks, not after each create or claim, and never
to refresh; without a binding or key, pass the refs they named.

## Decide idea or ticket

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

## Record, claim and work

1. Search for an existing ticket that owns the requested outcome. Decide idea or
   ticket first (above). Before durable changes, create one if needed
   with context, acceptance criteria, a plan-time estimate and the appropriate kind.
   Use `bug` for observed incorrect behavior, `chore` for upkeep, `spike` for
   investigation and `task` for other defined outcomes.
   An epic groups independently completable tickets; agents claim its leaves.
   Keep an agreed estimate. If one is missing and you can size the work, use
   `set_estimate` before the first worker checkout or dispatch. That checkout
   saves the original estimate and any available forecast for accuracy reporting.
   Later edits change only the current plan.
2. For queue pickup, use `next_task` and respect its order. Read the candidate's
   full context, blockers, instructions and existing worklog before claiming it
   once with `checkout_task`. A named task still has to satisfy the claim guards.
3. Record the branch and base commit on the ticket with `set_branch` (CLI `staple
   branch <ref> <name> --base <sha>`), and the checkout path in a comment. Store the plan
   and relevant context as keyed documents using `put_document`. Include the
   material needed to resume the work, rather than only pointing to a past chat.
4. Comment at meaningful milestones and keep a `worklog` document current with
   Done, Next and Files touched: `checkpoint` (CLI `staple checkpoint <ref> --done
   ... --next ... --files ... [--branch <name>]`) replaces it in one call and can
   record the branch with it. Use `base_revision` when replacing another document;
   re-read and merge after `revision_conflict`.
5. Verify the outcome and record concrete evidence, including pending checks. To show
   which acceptance criteria hold, mark each one met with a ticket, `ref:document`, URL or
   text that shows it, or unmet with a note: `mark_criterion` (CLI `staple criteria <ref>
   --mark 1 met --evidence "CI passed"`).
   Attach screenshots and logs as files, not base64 in documents. Use the project's
   review status while a PR awaits merge. Mark done only when its completion rules
   are met; tracking work never grants permission to commit, merge or deploy it.
6. Before interruption or handoff, `checkpoint` the worklog and branch and
   leave ownership explicit. Resume from that context rather than starting over.
   The holder's handoff (any move out of active work except a cancel, and
   `release_task`) is refused with `validation` until its worklog was written since
   it took the ticket, has content under Done, Next and Files touched, and the
   holder has not kept working for an hour past it. Its comments, documents and
   milestones carry a `worklog` field while it is not: checkpoint then. Write "none" for an empty section. Automated runs also require
   the worklog to be written during the current session; a headless session fails as
   `no_worklog` without it, and interactive hooks ask for the checkpoint before
   advancing, subject to the usual human-stop and loop-limit controls.

## Session attribution and usage

Staple records which agent session holds a ticket, and what that session used, by
itself. Your part is to check the ticket out from your own session.

- **Checkout names the session.** It reads `CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`
  (or `CODEX_SESSION_ID`) or `ANTIGRAVITY_CONVERSATION_ID` from the shell and stores
  only a hash. An MCP checkout does the same when the client passes the
  variable to its servers. The holder's comment or checkpoint fills in a session the
  checkout did not know. `--harness` with `--harness-session` (MCP `harness`,
  `harness_session`) always win. An environment that names two sessions names none, so
  a worker started inside another agent passes both explicitly.
- **The first stop connects it.** With an assist hook installed (`claude`, `codex`,
  `antigravity`), the ticket reads *Identified* after checkout and *Connected* once a turn
  ends with the ticket still held. A ticket finished before that first stop reads *Last
  session* (`ended`) and keeps its measured usage. A driven session (`STAPLE_RUN_TICKET`
  is set) never connects. Both are normal. Never pair a session as a routine step.
  *Observation only* means the hook just records turns, and *Session not reported* means
  the checkout named no session. Neither blocks work.
- **Many sessions are normal.** Each stop connects only the tickets its own session
  holds, so parallel workers in sibling worktrees stay apart. After a takeover or a
  second claim the newer session is shown, and a late stop from the old one changes
  nothing. A manual pairing on the same attempt wins over a second claim until it is
  unpaired or expires.
- **Reminders are opt-in.** Only when a person asks for checkpoint prompts, run
  `staple run hook pair <ref> --provider codex --remind` (or `claude`, `antigravity`) from
  the session's own shell, within 15 minutes of its last stop. Without `--remind` it
  attaches a session Staple could not identify. An assist hook also serves a session
  bound to an Autopilot run with `run hook bind`.
- **Usage is measured, never typed in.** With capture on, Staple reads tokens from Claude
  Code transcripts (subagents included) and Codex rollouts (archived ones included), from
  the ACP bridge, and from hosts that report each request with `budget ingest --source
  host-usage`, which is how Antigravity usage arrives. It counts the same request once.
  Never estimate tokens or cost in a comment or worklog, and never read them as what is
  left of a subscription. A dash means unmeasured, not zero.
- Installing or changing hooks and turning capture on or off (`staple budget capture`)
  are the person's decisions.

## Classify review findings

A reviewer reports findings; the owner of the ticket they were found in classifies
each one before handing on. First match wins:

1. **Fix here**, in the same branch and pull request: a regression, a contradiction
   of the ticket's criteria or outcome, or the same root cause or defect class on the
   surface it changes that needs no new product decision and fits in about half its
   estimate again.
2. **Blocker**: stands on its own, and the ticket cannot be verified or shipped safely
   without it, works around it, or exposes a security or data-integrity problem on a
   path it touches. File it with `create_task` `found_in` and `blocks: true` (CLI
   `new "<title>" --found-in <ref> --blocks`). For merged work, block its parent or
   milestone instead (`blocks: "<scope>"`, `--blocks <scope>`). A workaround is a
   stopgap while the blocker is open, never the resolution.
3. **Follow-up**: real, same area, but the ticket is correct without it: `found_in`
   only (`new "<title>" --found-in <ref>`). Leave the follow-up detached.
   Do not use `--parent`, `queue add` or `milestone add`. Give security and
   data-integrity findings `high` or `critical` priority according to impact.
   Use `queue next --scope follow-ups` for dedicated pickup. The workspace
   policy controls automatic ordering and optional pickup during scoped runs.
4. **Independent**: an unrelated area. No `found_in`; say where it was noticed.
5. **Note only**: latent risk or tidy-up goes in the worklog, not a ticket.

Record each finding on the ticket it was found in as one comment,
`finding: <what> -> <disposition> (<where>)`. `get_task` shows `foundIn` on a finding
and `findings` on its origin. A person's ruling on an open ticket never gets its own
ticket: comment it there and make the change in the same branch and pull request.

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
| Your latest revisions of a document | `staple doc <ref> <key> --revert <N> --reason "<why>"` | `revert_document` |
| A document only you wrote, which should not exist | `staple doc <ref> <key> --retract --reason "<why>"` | `retract_document` |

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

## Link provider issues and pull requests

Staple can link a ticket to a GitHub issue or pull request, a Linear issue, an Azure DevOps work
item, a ClickUp task, a monday.com item or a Jira issue and keep a read-only copy of its title and state beside the ticket. It never writes to the
provider, and a link never changes the ticket's status.

- A pull request opened from the ticket's recorded branch links itself: the web UI's
  poll, `integration_write` with `action: "discover"`, or `staple branch <ref>
  --discover` find it through the local `gh` in the mapped repositories. `set_branch`
  and `staple branch <ref>` list every linked pull request with its state (draft,
  open, merged, closed) and checks. A merged one never finishes the ticket; a failing
  check or a merged pull request on an open ticket is on the person's attention list.
- For a pull request on another branch, or a ticket that exists because of an issue
  the person named, link it: `integration_write` with `action: "link"`, the ticket
  `ref`, the exact `url` and `confirmed: true`. Read the ticket first; `confirmed`
  states that you checked the target.
- `integration_read` answers the questions: `preview` (what a URL is and which
  tickets already link it), `list` (a ticket's links), `mapping` (what this workspace
  searches), `connections` and `health`. Prefer an exact URL to `search`.
- A workspace links only the repositories, teams, projects, spaces and lists mapped to it. On
  `outside_scope`, or when a connection is not ready, relay what the answer says to
  the person. Signing in, configuring connections, mapping sources and sharing a
  saved copy with other devices are their decisions.
- Stacked pull requests are explicit: set the parent with `action: "stack"`. Numbers
  and branch names never imply ancestry.

## Catch up on stale work

When a person asks to catch up on an old ticket, epic or thread — or before resuming a claim that has been silent for a long stretch — verify whether the work is still needed before continuing:

1. **Read the briefing first.** Run `catch_up` (CLI `staple catchup <ref> --json`, or omit `<ref>` for the workspace) and `get_task` with `include_documents: true`. Read the ticket's `branch` and `base`, linked pull requests, `plan`, `worklog` (`Files touched`), unresolved blockers and open `blocks` dependents.
2. **Check live reality against the default branch.** Fetch `origin` and inspect changes since `base` for **conceptual conflicts** (changed APIs, invariants, moved/deleted files, overlapping files), not only whether a git rebase applies cleanly. Check live pull requests and the default branch to see whether the problem is already fixed, merged or superseded by a teammate's work.
3. **Choose DROP or CONTINUE:**
   - **DROP** only when the evidence is clear (already merged, fixed, or superseded). Confirm before closing external pull requests or deleting branches, and never close or merge a teammate's pull request. Once authorized, cancel or finish the ticket with a one-line reason, free any silent claim, and check its open `blocks` dependents and parent epic so nothing is left orphaned or falsely blocked.
   - **CONTINUE** when the goal still holds or the call is borderline. If the implementation no longer fits, stop before coding or pushing and state the smallest credible rework. Otherwise, once authorized to rebase/push, update `set_branch` with the new base commit and `checkpoint` the refreshed `worklog`.
4. **End with a 15-second ELI5** in four short parts:
   - **What this is:** one sentence on the problem and why it still matters.
   - **Where it's at:** ticket/PR links, what is built, drift or rework status, and live CI/review state.
   - **What's left:** 1–3 bullets on real blockers, dependents or remaining work.
   - **Next step:** one concrete action or single decision, recommendation first.

## Read coordination before starting work

When `get_task` or `staple show <ref> --json` includes `coordination`, read
`execution` and `dependencies` separately. Check `waitingOn` for hard blockers
and `contracts` for agreement holds. A missing producer still matters. Follow
the queue and checkout result even when dependencies read `Clear`.

Read `next.coordination.guidanceLines` on `next_task` and `coordination` on
`checkout_task` and `get_task`. **Speculative** means the producer agreed
to a contract and has yet to finish. Use the named revision and recheck if
it changes. If agreement is revoked or the producer is cancelled, your
claim stays intact. Check with the team before finishing or save a
handoff and release the ticket. A new start needs agreement again.

For an authorized link, choose the effect with `staple link --questions`.
Use `link_tasks` with `ws` set to the consumer workspace. Preview with
`action: "check"`. Use `blocks` to wait for completion, `contract` to wait for
agreement and `may-affect` for a heads-up. Only the producer workspace records
agreement. For `verified-with`, use the milestone as consumer and specify the
checkpoint. Verify the evidence separately before marking a criterion.

Use `relate` with `scope` to narrow a Contract or May affect link to the
paths the consumer uses. Keep them within the source's tracked paths.
An empty array watches the whole source.

Check **Compatibility** and **Verification** before handoff. A draft (**May
be behind**) can wait. For **Behind**, inspect the source and the consumers
grouped under `attention` → `assess`. A source change never reopens done
tickets. Leave them done while you check the new revision.

Use `reconcile_reviews` in the consumer workspace to refresh the queue.
On a `source_review` task, answer for the named consumer. The verdict
closes the review. For a Behind notice on work you hold, keep the claim
and assess it yourself. Read `source_change` with `source` and `for` the
consumer. Pass the reviewed revision as `expected` to `answer_source`
with the consumer `ref`. Choose `verify` with evidence, `follow_up` to
file linked work or `not_affected` with a reason. Check each bulk result.
Only a person can withdraw a verdict. Before advancing a gated flow,
read `check_flow_gate` for blockers and skipped checks.

- For a manual source, record an actual change in its workspace with
  `staple source bump <source> -m "Reset tokens now expire after 30 minutes"`.
- After checking the consumer, use `verify_source` with evidence or
  `staple verify <ref> --source <source> --expected r1 --evidence "Expiry test passed"`.
  Supply the revision you checked. If it moved, review again.
- If the change cannot affect the consumer, explain why with
  `staple verify <ref> --source <source> --not-affected -m "Only uses sign-in"`.
  If closing while still behind, supply `--behind-reason` (`update_task`
  takes `behind_reason`). Recheck any **To re-verify** checkpoint separately.

A foreign ticket added to a milestone is a reference. Use `reference: true`
for a local reference. Follow the ticket's home instructions. References
supply no instructions, progress or pickup rights. If `labs.coordination`
is off in the owning workspace, stored gates still apply. Respect
`feature_off` below and never substitute a different link to get around it.

## Follow a ticket's flow

A flow is the process a person set for a ticket: stages, gates to leave each one and the
outcomes between them. Most tickets are on none, and everything else here holds for them.
When `get_task`, `checkout_task`, `next_task` or `continue_run` (or their CLI commands) answers
with `flow` and `stage`, the ticket is on one. `stage` then says what to do now:

- Do its `instructions` (at a check, run its `command`) and no other stage's work. Fix what
  is under `fix`, and classify a finding marked `unanswered` first.
- `gates` says what it takes to leave, each `met`, `missing` or `unverifiable`, with a
  `message` that says what to do. Only `met` opens a gate. `check_flow_gate` reads them again.
- `outcomes` lists what to record when the stage is over and where each one leads.
  `suggestedAgent` and `reviewers` are suggestions; who does it is your call.
- `waitsOn` means a person decides here: stop and say so. `newSession` means the review has to
  come from another session than the work. If you did the work, end your session there.

| To | MCP | CLI |
|---|---|---|
| Record a check you ran | `record_flow_evidence`, `type: "evidence"` | `flow evidence <ref> --command "npm test" --exit 0 --summary "214 passed"` |
| Record a review, as its reviewer | `record_flow_evidence`, `type: "review"` | `flow review <ref> --verdict pass --reviewer security --findings 0` |
| Say what becomes of a finding | `record_flow_evidence`, `type: "finding"` | `flow finding <ref> --review <review> --n 1 --disposition fix-here` |
| See what is still missing | `check_flow_gate` | `flow gates <ref>` |
| Record what came of the stage | `record_flow_outcome` | `flow record <ref> pass -m "<why>"` |
| Suggest a change to the flow | `flow_write`, `action: "propose"` | `flow propose <flow> --put <file> -m "<why>"` |

An outcome takes the ticket on, never a status. A refusal names each gate still missing: do
that and record it again. Do not write a status or use another name to get past one. Then
read the ticket again; you keep your claim between stages an agent works.

Anyone may record a review, a check or a finding, on any ticket. Each is stamped with the
session and program its environment reports, so a review from your own sub-agent reads as
yours. That guards against accidental self-review. It is not proof, so never set a session
variable by hand. A finding you file as a ticket still needs `create_task` with `found_in`;
name that ticket in the finding's `ticket`.

`flowMoved` says a person moved the ticket while you held it: work from where it is now.
`flowChanged` says another flow applies to it now, and it stays on its own until a person
moves it. `floorChanged` names gates the workspace adds.

Merge only where `stage.merge` is `agent-when-gates-pass`, once every gate there is met, and then
record it as `merged`. `person` means a person merges, and `not-here` that you do at another
stage. Only a person publishes, moves a ticket between versions or decides at a person's stage.

## Check shared files

- Declare likely `paths` on `create_task` or `update_task`, for example
  `staple update <ref> --paths src/reset.ts,test/reset.test.ts`. Scaffold
  carries paths from the breakdown row. Record your branch and keep **Files
  touched** in the worklog current, one repository-relative path per line.
- Read `overlapWarnings` at pickup and after a checkpoint, branch update
  or heartbeat. Inspect `staple overlaps --json` (MCP `overlaps`), keep
  edits to shared files small and mention them in the worklog. A skipped
  prediction (`no_declared_paths_or_branch`) gives no assurance.
- Only a person chooses **Defer** or **Proceed anyway**. On
  `releaseRequested`, save a handoff and release the ticket. A run's
  `continue_run` answer carries the same request.

## Respect refusals and human decisions

- For `detail.code` of `overlap_hold` (exit 10), take another ticket.
  Never override a hold on your own.
- A `conflict` can mean another holder owns it. Take different eligible work
  without retrying.
  Takeover requires an explicit human request and a fresh stale-claim check.
- `gated`: the named person must approve. Neither waiting nor a takeover bypasses it.
- `out_of_order`: take the expected eligible ticket; do not send an override yourself.
- Blocked work remains blocked until its real dependency resolves. Do not mark the
  blocker done or rewrite the queue just to make a checkout pass.
- Every workspace has planning; nobody turns it on or off. Where issues use the reserved
  `idea` kind for other work it is not set up and plan tools refuse: use tickets there and tell
  the person. Ideas are plans, not claimable tickets; name one by its number (`I-STA-12`). If pickup returns `planSteps`, take only
  steps whose `who` is `agent`; surface person-owned decisions and questions.
- `feature_off` (exit 22): the command or tool belongs to a Labs experiment that is off
  here. Only a person turns experiments on or off. Read them (`show_about`'s `labs`,
  `get_setting` with `labs.<id>`, `staple labs --json`), never toggle them, never pass
  `--person` for them, and never set `STAPLE_LABS`. Do not retry; tell the person the exact
  enable path from `detail.enable` (such as `staple labs on <id> --person`) or Settings → Labs.
- The web UI's unified workflow (`unifiedWorkflow`, a computer experiment) only changes how
  the person's web UI is organised: there *Features* are ideas and epics and *Milestones* are
  milestones that are not horizons. Kinds, commands and tools are unchanged (with it on, a
  person may also schedule a plain epic on a horizon, which agents are refused); read *feature*
  in a request as an idea or an epic and keep using `idea`, `epic` and `milestone`.
- For an authorized autopilot run, call `continue_run` after each ticket and obey
  `take`, `wait` or `stop`. Do not turn ordinary ticket work into an unrequested run.
  A `milestone-ref` run takes only this workspace's part. Only the owner checks
  the goal. On `waiting_on_others`, take nothing. A workspace marked `not_here`
  may still have work.
- Cloud connection, restore, purge, device revocation and registry adoption are
  separate human decisions. Never use them as an automatic repair for a failed call.
- Keep credentials and private data out of ticket text, attachments and public Git
  history. Use narrow tools instead of direct database access.

Consult the running tool schemas or `staple help` for arguments not shown here.
Keep this skill aligned with the Staple version in use; do not assume newer tools
exist on an older server.
