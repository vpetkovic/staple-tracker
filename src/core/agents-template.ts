import { writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The onboarding guide `staple init` drops next to a repo workspace, so the next
 * harness to arrive learns the protocol from the repo instead of from whoever
 * happened to brief the last one.
 *
 * Zero runtime deps by construction: a template literal in a source module, not
 * a bundled asset, not a file read at runtime.
 */

export const AGENTS_GUIDE_FILENAME = "AGENTS.md";

/**
 * Where a new piece of work goes, and how an idea matures. The guide renders it under
 * "Idea or ticket"; the shipped skill and docs/plan.md carry the same words, and
 * test/agents-guide.test.ts holds them to it. The CLI column drops the leading `staple `,
 * as the skill's tables do, and its examples run in test/skill-cli-examples.test.ts.
 */
export const IDEA_ROUTING = `Decide what a new piece of work is before you file it. First match wins. The CLI column leaves out the leading \`staple\`.

| You have | File it as | MCP | CLI |
|---|---|---|---|
| What the findings rules fix here: something the ticket you hold needs to meet its criteria or outcome, a defect included | No new record: the fix goes in that ticket's branch and pull request | none | none |
| A defect, a review finding the findings rules file (a blocker, follow-up or independent one), upkeep, or work the ticket's or its epic's plan already calls for | A \`bug\`, \`chore\` or \`task\` ticket; a finding is filed as the findings rules say (\`found_in\`, and \`blocks\` for a blocker) | \`create_task\` with \`kind\`, or with \`found_in\` | \`new <title> --kind bug\`, \`new <title> --found-in <ref>\` |
| Research or a proof of concept for an idea still being worked out | A \`spike\` ticket, linked to the idea as research | \`create_task\` with \`kind: "spike"\`, then \`start_idea\` with \`research\` | \`new <title> --kind spike\`, \`idea adopt <idea> <ref> --research\` |
| A new capability nobody planned, found while working a ticket | An idea sparked by that ticket | \`capture_idea\` with \`sparked_by\` | \`idea new <title> --sparked-by <ref>\` |
| A brainstorm: something to discuss, a "what if", an outcome nobody has settled | A raw idea | \`capture_idea\` | \`idea new <title>\` |
| Settled work: the breakdown of an idea the person marked shaped, or an outcome they asked for as work | Tickets; for a shaped idea, Scaffold makes them | \`scaffold_idea\`, \`create_task\` | \`idea scaffold <idea>\`, \`new <title>\` |

Ask of anything you find while working a ticket: does this ticket need it to meet
its criteria or outcome? If not, is it a defect, a review finding, upkeep, or work
the ticket's or its epic's plan already calls for? Then it is a ticket. If none of these,
it is a new capability: an idea sparked by the ticket, never a ticket filed beside it,
even when it extends what the epic builds. For example, while working one rung of an exercise
catalogue you find that every exercise needs a structural key naming its family.
Nobody planned that, so it is an idea sparked by the rung's ticket. Never file a
ticket to hold a brainstorm. A ticket that should have been an idea and that nobody
has started becomes one with \`convert_to_idea\`.

An idea's maturity is raw, exploring or shaped (or dropped):

- **Raw**: captured for discussion, such as "App supports passkey sign-in".
  Capturing or importing it, and editing its title or brief, leave it raw.
- **Exploring**: being worked until every section is shaped. Writing a plan section
  or a breakdown row, asking, answering or deferring a question, recording a
  decision, or linking research or a POC moves a raw idea to exploring by itself.
  Do that work; never set the stage by hand.
- **Shaped**: brainstormed with the person, the details settled, with enough context
  and a plan for an agent to start. Only the person marks an idea shaped. When its
  plan passes the gate, propose it (\`update_idea\` with \`propose_shaped\`) and it
  waits under their Needs you.
- Dropping an idea, restoring a dropped one and moving a shaped one back to
  exploring are the person's too.
- A shaped sub-idea can sit on any horizon while an idea above it is still
  exploring, but it is not scaffolded until every idea above it is shaped and every
  idea it or one above it waits on has shipped or been dropped. Research and POCs never start an
  idea or count as its delivery.
`;

export interface AgentsGuideContext {
  /** Workspace slug, e.g. `staple`. */
  slug: string;
  /** Identifier prefix minted by the hub, e.g. `STA`. */
  prefix: string;
}

/**
 * Render the guide. Imperative and written for an agent reading it cold: it
 * assumes no prior briefing and no memory of a previous session.
 */
export function renderAgentsGuide({ slug, prefix }: AgentsGuideContext): string {
  const ref = `${prefix}-42`;
  return `# Working this repo with staple

This repo tracks its work in **staple**, a local-first tracker. The workspace is
\`${slug}\`; its tasks are identified \`${prefix}-1\`, \`${prefix}-2\`, …
The database is local to the workspace, normally at \`.staple/staple.db\`.
The guide travels with the repository so that another session can resume the work.

Use the installed \`staple\` CLI with \`--json\` or the configured MCP tools. Set
\`STAPLE_AGENT\` or pass MCP \`actor\` before writing. Keep that identity for the session.
Never open a live tracker with a source build or query its database directly.

Staple normally finds the workspace from the working directory, including linked
Git worktrees. If the target is unclear, check \`staple hub ls --json\` and use the
registered slug or prefix (CLI \`--ws ${slug}\`, MCP \`ws: "${slug}"\`). Never guess a
database path or create a second tracker to work around a missing registration.
Diagnose a mismatch with
\`staple doctor --ws ${slug} --json\`.

## Planning

Every workspace has planning: ideas, horizons and the Plan view. It is set up the
first time the workspace is opened, and nobody turns it on or off. The plan, idea and
horizon tools are available; read their lifecycle actions and respect person-only
steering. Ideas keep their I-<PREFIX>-<n> numbers and are never tasks or pickup work.
Work that shipped outside the tracker is the person's mark (delivered outside the
tracker), never a placeholder ticket an agent files to make an idea read shipped.

In the rare workspace where issues use the reserved \`idea\` kind for other work,
planning is not set up and its commands and tools refuse; those issues are kept as
they are. Work there with ordinary tasks, milestones and the pickup queue.

### Idea or ticket

${IDEA_ROUTING}
### Working a horizon

A pickup answer on a horizon (\`queue next\`, \`next_task\`,
\`run continue\`) carries \`planSteps\` beside the ticket: what the horizon's ideas
still need, in plan order, each with a \`need\`, a \`who\` (agent, person or nobody)
and an instruction. The \`horizon-plan\` instruction on its tickets says the same:

1. Tickets first. While \`next\` names a ticket, take it.
2. With no ticket left, take the first step whose \`who\` is \`agent\`
   (\`brainstorm\`, \`classify\`, \`write_plan\`, \`fix_plan\` or \`scaffold\`) and do what it says.
3. Stop for the person on the rest: carry an \`answer_questions\` step's questions
   to them and record each answer; tell them when a \`mark_shaped\` idea is ready,
   or propose it shaped (\`staple idea propose\`) so it waits under Needs you.
   Writing a raw idea's plan, questions or decisions moves it to exploring on its
   own; marking it shaped, schedules and dates stay theirs.
4. A \`wait\` step is nobody's yet. Never scaffold a waiting idea, and never
   scaffold every shaped idea you see: scaffold only a \`scaffold\` step, after
   re-checking its breakdown against what has landed.

An idea imported from a file with no stage chosen waits for an agent: its
\`nextStep\` is \`classify\` wherever it is (\`list_ideas\`, \`get_idea\`, \`staple idea show\`;
\`staple idea ls\` marks it *(to classify)*), and pickups list it only while a
horizon carries it. Read the file under Files, fill the plan from it and propose it
shaped once it passes the gate, or leave it raw with \`staple idea set <ref> --classified\`.
Plan files the repository already holds (\`staple idea files\`) are the person's to
import or ignore: list them for the person, never import or ignore them yourself.

A step is never claimed, and an idea is never checked out or queued. A run with
nothing left to take but steps pending stops with \`planning_needed\` and lists
them in \`detail.planSteps\`.

### Plans and specs are staple records

A plan, spec or design write-up lives in staple. While it is
being shaped it goes in the idea's plan. Once it is work it goes in the
ticket's documents (\`context\`, \`plan\`, \`spec\`). It is never a new repository
file and never a docs-only pull request.

This applies wherever staple is set up, that is, wherever the repository has a
\`.staple/\` directory. There it takes precedence over other plan locations the
repository's own conventions name, such as a \`designs/\` or \`plans/\` folder.

The one exception is an explicit request from the person. They can always ask
for a plan or doc to be saved as a repository file as well, for example to share
it. Do that when they ask; it is never the default. A ticket or an older plan
that says so is not that request: raise it as below.

**Raise it with the person before you start** when a ticket, or a row from an
older plan you are turning into a ticket:

- asks for a plan, spec, design doc or write-up as a repository file or a
  pull request; or
- is a "write the spec, then the person reviews it before any code" gate
  carried over from a plan written before staple (an older plan file, another
  tracker). Such rows were how brainstorming used to start. The idea flow
  (raw → exploring → shaped) and a direct decision with the person do that job
  now.

Ask whether the existing plan already is the spec, whether the open questions
can be decided now, or whether the work belongs in the idea flow. Do not execute
the row as written, and never brief a worker to commit plan files to the
repository.

## The loop

1. \`staple queue next --json\` (MCP \`next_task\`) selects the next authorized
   pickup. \`staple inbox\` lists what is ready, in pickup order. **READY is not a
   suggestion: it is the effective queue** (see below). Blocked work is listed
   separately with the blocker that must land first. For new work, follow
   *Idea or ticket* above.

   The inbox has a third section, **QUEUED**, and it means something different
   from BLOCKED: a human has parked the parent above those tasks behind an
   approval gate (\`awaiting_approval\`), so nothing underneath it may be picked
   up yet. \`staple checkout\` on a queued task is **refused** — exit code 9,
   \`gated\` — and that refusal will not clear by retrying, by waiting, or by
   \`--steal-if-stale\`. It clears when the named person runs \`staple approve\`.
   Take something from READY instead, and if there is nothing, say so rather
   than working around the gate.

   **Estimate before the first worker checkout.** Use \`--estimate\` on
   \`staple new\`. Keep an agreed estimate. If one is missing and you can size
   the work, use \`staple estimate ${ref} 2h\` (MCP \`set_estimate\`) before claiming
   or dispatching it. The first checkout saves the original estimate and any
   available forecast for the accuracy report. Later estimates change only
   the current plan. \`--clear\` removes the current estimate.
2. \`staple checkout ${ref}\` — atomic claim, moves it to \`in_progress\`.
   **A conflict means pick a different task. Never retry the same one.**
   A held claim gives exit code 4. A predicted overlap can give exit code 10.
   Record the branch and base commit immediately (see *Branch pointer*).
   **Then show the person what you took:** call the MCP tool \`show_ticket\` with
   the ref, once. Skip it after \`checkout_task\`, which already showed that card,
   and in a session without staple's MCP tools (see *Show your work in the
   thread*).
3. Write the plan: \`staple doc ${ref} plan --put plan.md\`. Documents are keyed
   and revisioned — this replaces a scratch \`plan.md\` nobody else can find.
4. Work. Leave progress as you go: \`staple comment ${ref} "…"\`.
   Comment when you finish a step so others can see progress and claim activity.
   Checkpoint at each milestone and before handoff, including outside runs.
   Use \`staple checkpoint ${ref} --done "..." --next "..." --files "..."\`.
   Comments alone cannot satisfy the worklog check.
5. \`staple done ${ref} -m "<evidence>"\` — evidence, not a victory lap. What you
   ran, what passed, what you deliberately left.
6. \`staple events\` — see what your completion unblocked (\`blockers_resolved\`,
   \`children_complete\`). Return to \`queue next\` only for authorized work.

### Speculative work and shared files

Read \`next.coordination\` on \`next_task\` and \`coordination\` on \`checkout_task\`
and \`get_task\`. For speculative work, build against the agreed revision.
The producer is still working. Recheck if the revision changes. If the team
revokes agreement or cancels the producer, you keep your claim. Check with
the team before finishing or save a handoff and release the ticket.

Declare likely \`paths\` with \`--paths\` on \`staple new\` or \`staple update\`.
Keep **Files touched** current in the worklog. Check \`overlapWarnings\` at
pickup and after branch updates, handoffs and heartbeats. Keep shared
edits small and record them. Only a person chooses Defer or Proceed anyway.
On \`releaseRequested\`, save a handoff and release the ticket.

### Tracked sources

With coordination enabled, check Compatibility and Verification before handoff.
**May be behind** means a draft. For **Behind**, review the source change, even
if the ticket is done. Never reopen a done ticket just because a source moved.

Use \`relate\` with \`scope\` for watched paths on Contract or May affect links.
Use \`reconcile_reviews\` to refresh queued checks. A \`source_review\` task
closes when you answer for the consumer. On a Behind notice during a claim,
keep the claim and check the change yourself. Read \`source_change\` with
\`source\` and \`for\` the consumer. Call \`answer_source\` on the consumer
\`ref\` with \`expected\` set to the revision reviewed. Choose \`verify\` with
evidence, \`follow_up\` for linked work or \`not_affected\` with a reason.
Only a person can withdraw a verdict. Read \`check_flow_gate\` for blockers
and skipped checks before advancing a gated flow.

- Record a manual revision with \`staple source bump <source> -m "<change>"\`.
- After checking the work, use \`verify_source\` or
  \`staple verify ${ref} --source <source> --expected <revision> --evidence "<proof>"\`.
  If the source moved, check again. For an unaffected ticket, use
  \`--not-affected -m "<why>"\` instead of evidence.
- To finish while still behind, give \`staple done\` a \`--behind-reason\`
  (MCP \`update_task\` takes \`behind_reason\`). Recheck a **To re-verify**
  checkpoint before marking it met again.

## Tickets on a flow

A **flow** is the process a person set for a ticket: stages, the gates to leave each
one and the outcomes between them. Most tickets are on none, and everything else in this
guide holds for them unchanged. You can tell by the answer: when \`staple show\`,
\`staple checkout\`, \`staple queue next\` or \`staple run continue\` (MCP \`get_task\`,
\`checkout_task\`, \`next_task\`, \`continue_run\`) carries \`flow\` and \`stage\`, the ticket is on
one, and its stage says what to do now in place of the steps you would take otherwise.

| \`stage\` has | What you do |
|---|---|
| \`instructions\`, and \`command\` at a check | That, and no other stage's work |
| \`fix\` | Fix each finding. Classify the ones marked \`unanswered\` first |
| \`gates\` | Each is \`met\`, \`missing\` or \`unverifiable\`, with a \`message\` that says what to do. Only \`met\` opens one |
| \`outcomes\` | What to record when the stage's work is over, the command for it, and where it takes this ticket |
| \`suggestedAgent\`, \`reviewers\` | A suggestion of who does it. You decide |
| \`newSession\` | The review has to come from another session than the work. If you did the work, end your session |
| \`waitsOn\` | A person decides here. Stop and tell them |

1. Do what the stage asks, and record what its gates go by as you do it (MCP
   \`record_flow_evidence\`). Anyone may record these, on any ticket:

   \`\`\`bash
   staple flow evidence ${ref} --command "npm test" --exit 0 --summary "214 passed"
   staple flow review ${ref} --verdict changes --reviewer security --findings 1
   staple flow finding ${ref} --review <review id> --n 1 --disposition fix-here -m "…"
   \`\`\`

   A reviewer records its own review. Each record is stamped with the session that wrote
   it, so a review from your own sub-agent reads as yours. Never set a session variable
   by hand to change that.
2. \`staple flow gates ${ref}\` (MCP \`check_flow_gate\`) says what is still missing.
3. Record what came of the stage: \`staple flow record ${ref} <outcome> -m "…"\` (MCP
   \`record_flow_outcome\`). That takes the ticket on, never a status. A refusal names each
   gate that is not met and leaves the ticket where it is: do that, then record it again.
   Never write a status or use another name to get past a gate.
4. Read the ticket again. You keep your claim between stages an agent works.

\`flowMoved\` says that a person moved the ticket to another version or stage while you held it:
work from where it is now. \`flowChanged\` says that another flow applies to it now, and that it
stays on its own until a person moves it. \`floorChanged\` names gates the workspace adds.

**Merging is the flow's to say.** \`stage.merge\` is \`person\` unless the flow lets its agent
merge. With \`agent-when-gates-pass\` you merge the pull request at this stage, once every
gate of it is met, and then record it as \`merged\`. With \`not-here\` you do that at another stage.

**You cannot change a flow, but you can propose a change.** When one asks for something that does
not work, say so on the ticket and propose a version for a person to publish or dismiss:
\`staple flow propose <flow> --put <file> -m "<why>"\` (MCP \`flow_write\` with \`action: "propose"\`).

## Findings and rulings on open work

A reviewer reports findings; the owner of the ticket they were found in
classifies each one and acts on it before handing on. First match wins:

1. **Fix here**, in the same branch and pull request: the change introduced it;
   it contradicts the ticket's acceptance criteria or outcome; or it is the same
   root cause or defect class on the surface the ticket changes, needs no new
   product decision and fits in about half the ticket's estimate again.
2. **Blocker**: it stands on its own, and the ticket cannot be verified or
   shipped safely without it, the ticket works around it, or it is a security or
   data-integrity problem on a path the ticket touches. File it found in the
   ticket and blocking it: \`staple new "<title>" --found-in ${ref} --blocks\`
   (MCP \`create_task\` with \`found_in\` and \`blocks: true\`). Once the ticket is
   merged, block its parent or milestone instead with \`--blocks <scope>\`. A
   workaround is a stopgap while the blocker is open, never the resolution.
3. **Follow-up**: real and in the same area, but the ticket is complete and
   correct without it: \`staple new "<title>" --found-in ${ref}\`. Leave the follow-up detached.
   Do not use \`--parent\`, \`queue add\` or \`milestone add\`. Give security and
   data-integrity findings \`high\` or \`critical\` priority according to impact.
   Use \`queue next --scope follow-ups\` for dedicated pickup. The workspace
   policy controls automatic ordering and optional pickup during scoped runs.
4. **Independent**: an unrelated area. File it without \`--found-in\` and say in
   its description where it was noticed.
5. **Note only**: a latent risk or tidy-up goes in the worklog, not a ticket.

When unsure between fixing here and a follow-up, and the fix is cheap, fix it
here. Record every finding as one comment on the ticket it was found in,
\`finding: <what> -> <disposition> (<where>)\`, naming the commit or the new
ticket. A person's ruling on an open ticket never gets its own ticket: record it
as a comment on that ticket and make the change in the same branch and pull
request.

## Correcting a mistake

Something you wrote is wrong and should not be read: take it back. The history keeps
it, with who, when and why. This is the Labs experiment \`retraction\`: read whether it is
on with \`show_about\` (its \`labs\`), \`get_setting\` with \`labs.retraction\` or
\`staple labs --json\`. On \`feature_off\` (exit 22), do not retry: tell the person what
is wrong and the enable path the refusal names.

**Yours to take back:** your own comment or document, on a ticket you hold, with a
reason. Do it before you hand the ticket on.

| What is wrong | Command | MCP |
|---|---|---|
| A comment you wrote | \`staple comment retract <comment-id> --reason "<why>"\` | \`retract_comment\` |
| Your latest revisions of a document | \`staple doc ${ref} <key> --revert <N> --reason "<why>"\` | \`revert_document\` |
| A document only you wrote, which should not exist | \`staple doc ${ref} <key> --retract --reason "<why>"\` | \`retract_document\` |

**The person's:** everything below. Ask for it: say what is wrong and why, and give
them the command. The MCP tool, or the command without \`--person\`, shows what would go
and what refuses it, and writes nothing.

| What is wrong | The person runs | You propose it with |
|---|---|---|
| A ticket, epic or idea that should never have existed | \`staple void <ref> --reason "<why>" --person\` | \`void_issue\` |
| A scaffold made from the wrong breakdown | \`staple idea unscaffold <ref> --reason "<why>" --person\` | \`unscaffold_idea\` |
| Much of what one actor wrote in a stretch of time | \`staple retract --actor <name> --since 2h\`, then the confirm command it prints | \`retract_actor\` |

Restoring anything is the person's too, and so is a comment or document on an idea,
which nobody holds.

- **Never cancel a mistake.** Cancelled means decided against, and it stays in sight as
  a decision. Leave the ticket as it is until the person voids it, and do not claim it:
  a ticket that was started cannot be voided.
- **Never take back another actor's output.** Say in a comment what is wrong with it and
  tell the person. Never pass \`--person\` yourself to get past a refusal.
- **When you are told to sync first**, nothing was written. Run \`staple cloud sync\`,
  read the document's revisions again, then decide whether it is still wrong.

## Show your work in the thread

With staple's MCP server connected, four tools show the person what is going
on, inside the conversation. In a client that supports MCP Apps each one draws a
small view in the thread. Other clients get text. These views need no actor
and leave tickets unchanged. They are MCP tools,
not CLI commands: Claude Code and Codex list them as \`mcp__staple__show_ticket\`
and so on. Call them at these moments:

| When | Call | The person sees |
|---|---|---|
| right after you claim with the CLI, \`staple checkout ${ref}\` (not after \`checkout_task\`, which drew the card) | \`show_ticket\` with the ref, once | the ticket card: status, criteria, gate, branch, time against the estimate |
| after you record a milestone (\`staple attempt milestone ${ref} -m "…"\`, MCP \`record_attempt_event\`) | \`show_progress\` with the ref | the attempt's milestones as of now, with a Refresh button |
| a person asks what is next or queued | \`show_queue\` (\`scope\` for one epic or milestone) | the queue in lanes: Ready, Gated, In progress |
| a person asks what this conversation is tracking, what changed, or what needs them here | \`show_thread\` with this conversation's \`thread\` | the In this thread card: decisions and blockers, what changed since their last read, the rest |

- For everything waiting on the person across this workspace, use \`attention\`
  (CLI \`staple attention --json\`). Use \`show_thread\` for this conversation alone.
- **One card per claim.** \`checkout_task\` draws the ticket card by itself, so
  do not follow \`checkout_task\` with \`show_ticket\`: the claim already drew it.
- **One progress view per stretch of work.** The person refreshes it. After a
  milestone, call \`show_progress\` only if you have not shown that ticket's progress
  since the person last wrote. Never call it in a loop.
- **Show what waits on the person.** When you hand a ticket on for review, or
  gate a parent, call \`show_ticket\` on it: the card's Approve and Request
  changes buttons answer the gate.
- **\`show_queue\` answers a person.** To choose work for yourself, ask
  \`staple queue next\` (MCP \`next_task\`), as below.
- **\`Work ${ref}\` is a request.** The queue view's Take button posts that
  message as the person's. Take the ticket it names the usual way.
- **Carry the conversation.** Pass the same \`thread\` on \`create_task\`,
  \`capture_idea\`, \`import_idea\`, \`create_milestone\` and \`checkout_task\`:
  \`binding\` when the host gives you a stable conversation identifier, otherwise the
  \`collection\` key (\`thr_…\`) the first \`follow_items\` returned, kept in the
  conversation. With neither yet, \`follow_items\` without \`thread\` saves the first
  refs and answers with the key. Work you did with the CLI is not followed on its own:
  call \`follow_items\` with its refs.
  Never use your agent name, a path or a session id as the binding.
- **\`show_thread\` answers a person.** Do not show it after each create or claim,
  and never call it to refresh. Without a binding or key, pass the refs the person
  named. That list keeps no read history. The first read of a saved item sets
  a baseline on this machine. Later reads leave it in place until marked read.
  On another machine, use the refs again.
- **No staple MCP server in this session?** Skip this section. The CLI has no
  views.

## The pickup queue — READY is the order, not a suggestion

A human can write down **an explicit sequence** of what gets picked up next, and
it is not derived from priority, from \`created_at\`, or from the order statuses
happen to be configured in. \`staple inbox\`'s READY list is printed in that
sequence, and so is everything the queue commands answer:

\`\`\`bash
staple queue                 # PLAN order — the rows a human queued, expansions indented
staple queue --effective     # EFFECTIVE order — what you actually receive, with eligibility
staple queue next            # the ONE row to take, and every row it stepped over with why
\`\`\`

**Two orders, and the difference matters.** *Plan order* is what a human wrote:
tasks, epics and milestones, in the order they put them. *Effective order* is
that plan with every **container expanded to its leaf work** — a queued epic is
never a checkout target, it stands for its open descendants, depth-first, and a
milestone stands for its members in membership order. So a plan of three rows
can be fourteen rows of effective order, and a row's \`planPosition\` and its
effective \`position\` are reported side by side wherever they differ. Work
nobody queued is not excluded: it follows the plan in the ordinary sort. The
plan is a prefix, not a filter.

**Run \`staple queue next\` before you claim anything.** It answers the row you
are allowed to take, and \`skipped\` tells you why it passed over each row above
it (\`resolved\`, \`gated\`, \`blocked\`, \`claimed\`). Take that row and you will
never be refused for order.

**A checkout refusal is never retryable.**

| exit | code | what it means | what you do |
|---|---|---|---|
| 4 | \`conflict\` | somebody got there first | take a **different** task, now |
| 9 | \`gated\` | a **person** must act (approval gate above it) | take something from READY; if nothing, say so |
| 10 | \`out_of_order\` | the plan says something else comes first | take \`detail.expected[0]\` |
| 10 | \`conflict\` with \`detail.code\` of \`overlap_hold\` | a live claim covers the same files | ask the queue for another task |

**Stop and take what the refusal names.** If it names no alternative, ask the queue.
Do not retry the same ref, do not wait and try again, do not escalate to
\`--steal-if-stale\`.
An \`out_of_order\` in particular is the odd one: the work you asked for is real,
unclaimed and takeable — just not by you, not yet.

\`\`\`console
$ staple checkout ${prefix}-146
error(out_of_order): ${prefix}-146 is later in the queue than ${prefix}-67, which is ready. Take ${prefix}-67, or ask a human to reorder or override.
$ echo $?
10
\`\`\`

Whether the plan BINDS you is the workspace setting \`queue.policy\`
(\`staple settings get queue.policy\`): \`advisory\` orders and explains and never
refuses, \`strict\` refuses with \`out_of_order\`. Read it rather than assuming —
and under either one, the order is what a human meant.

**Do not reorder the plan, and do not override it.** \`staple queue add\`, \`mv\`,
\`reorder\`, \`rm\` and \`prune\` all work for you and all record you as the actor,
which is exactly why you must not use them on work you were told to do: the plan
is the human's statement, not yours. \`staple checkout <ref> --override -m "<why>"\`
steps over the order on the record — it is the human's affordance for "take this
out of turn", never yours for making a refusal go away, and it does not bypass a
blocker, a gate or a live claim anyway.

## Parents close themselves

**An epic's status follows its children. You never have to remember to close
one.** When the last open child of a parent lands, the parent goes \`done\` on its
own — \`cancelled\` only if every child was cancelled, and any mix of done and
cancelled reads \`done\`. Re-open a child and the parent comes back out. A parent
is \`in_progress\` only while a child genuinely is, so an epic can never sit there
claiming work that stopped days ago. An issue with **no children** is untouched
by any of this.

\`\`\`bash
staple done ${ref}          # the last child of an epic…
staple show <epic>          # …and the epic already reads done
\`\`\`

**One exception: an epic with an open review gate does not close itself.** While
its gate is \`pending\` or \`changes_requested\`, the human review IS the remaining
work, so the last child landing leaves the epic open and waiting. It closes on
the next transition after the gate is answered — or the moment \`staple approve\`
is run, if everything underneath had already landed.

What is still yours to do:

- **Write the summary.** The automatic close records *that* the epic finished,
  never *what* shipped. When you see \`children_complete\` on a parent, comment on
  it: \`staple comment <epic> "Shipped X and Y; Z deliberately left, see …"\`.
  That comment is the only account of the epic anyone will read later.
- **\`staple done <epic>\` is still allowed**, and still idempotent — close one by
  hand whenever you mean it, for instance while a child is deliberately being
  abandoned. A status a human or an agent sets on a parent **outranks** the
  derivation from then on: the tracker will not re-open or re-close it behind
  you.

## Act under one identity, all session

Set \`STAPLE_AGENT\` (or pass \`--agent\`, which every write accepts before or after the
command, or MCP \`actor\`) and **use the same value you claimed with for the entire session.**

This is not bookkeeping. Liveness is derived from your claim plus the newest
event, comment, document revision or attempt heartbeat *by the holder*. Write a comment under a different name and it
does not count as your activity: your own task reads as silent, and you look
stealable to the next agent that walks past. Set it once, at the top:

\`\`\`bash
export STAPLE_AGENT=your-name
\`\`\`

## Report your attempt

Every claim you hold is an **attempt**, recorded for you: checkout opens one, and
\`done\`, a status change or \`release\` ends it. Keep the following details accurate.

- **A per-session identity** is better than a shared one:
  \`STAPLE_AGENT=claude-<short session id>\`. Two sessions under one name cannot be
  told apart, so a crashed session's successor re-claims in silence. Staple still
  accepts a shared name.
- **Session attribution.** Staple reads the harness and session from Claude
  Code, Codex and Antigravity shells by itself. Where an assist stop hook is
  installed, your session connects to the ticket you hold when your turn ends, with
  nothing to pair. A ticket finished before that first stop reads \`ended\` and keeps
  its usage, and a session with \`STAPLE_RUN_TICKET\` set never connects. Both are
  normal. With \`staple acp\`, the injected MCP server also supplies the model.
  Keep your writer identity. Leave existing servers, hooks and usage capture settings
  alone. Staple reads token use from the harness, so never estimate it on a ticket.
  Supply only known details on checkout. Never infer the billing provider or account
  from a model. For example, to identify a session explicitly, use
  \`staple checkout ${ref} --harness claude_code --harness-session <session id>\`
  (Codex: the rollout's \`session_meta\` id). It is stored hashed.
- **What happened**, when it is not a status change:

\`\`\`bash
staple attempt pause ${ref} --reason checkpoint_before_reset   # after the worklog, before a usage-limit reset
staple attempt resume ${ref}
staple attempt interrupt ${ref} --reason harness_exit          # your previous session died; then check out again
staple release ${ref} --outcome failed --reason "why"          # only when you conclude you cannot do it
\`\`\`

MCP: \`record_attempt_event\` for attempt updates. On \`checkout_task\`, optional
fields include \`harness\`, \`harness_session\`, \`model\`, \`provider\` and \`account\`.

**A blocker appears while you work:** checkout refuses a blocked issue only on entry,
so your attempt stays open and the wait would read as your work. Yield or pause:

\`\`\`bash
staple release ${ref}                                          # yield: the wait reads as blocked, not as your work
staple attempt pause ${ref} --reason awaiting_input            # or pause, if you keep the claim and wait
\`\`\`

**Coordinating, not claiming:** an orchestrator (dispatching, reviewing a result,
merging) opens its own lane on the issue it coordinates, usually the parent or
epic, and never checks out work it only coordinates. That time is orchestration,
reported apart from agent work:

\`\`\`bash
staple attempt open <epic> --role orchestrator    # at the start of a coordination session
staple attempt end <epic> --role orchestrator     # when you hand off; opening another one also ends it
\`\`\`

MCP: \`record_attempt_event\` with \`event: "open"\` or \`"end"\` and \`role: "orchestrator"\`.
If you hold a worker attempt and an orchestrator attempt on the same issue, pass
\`--role\` on \`attempt pause|resume|milestone|heartbeat|interrupt\`.

## The worklog protocol — checkpoint as you go

Keep a document keyed \`worklog\` on every task you hold, and **revise it at every
milestone**, not at the end.

Handing on is checked, in a run or not. While you hold the ticket, moving it out
of active work (to review, done, blocked, todo or backlog; a cancel is exempt),
or releasing it, is refused (exit 2, \`validation\`) until the worklog was
written since you took it, has content under Done, Next and Files touched, and
you have not kept working for an hour past it. Your comments, documents and
milestones answer with a \`worklog\` field (a \`worklog …\` line on stderr in
the terminal) while it is not: checkpoint then, not at the end. Automated runs
also require it to be written during the current session. Write "none" when a
section has nothing to report. Comments alone do not satisfy this check.

\`\`\`bash
staple checkpoint ${ref} --done "..." --next "..." --files "..." [--branch <name>]
staple doc ${ref} worklog              # read the latest
staple doc ${ref} worklog --revisions  # the history, checkpoint by checkpoint
\`\`\`

\`staple checkpoint\` (MCP \`checkpoint\`) replaces the worklog with the three
sections below in one call, and with \`--branch\` records the branch in the same
write. A section you leave out is stored empty, which prevents handoff.
\`staple doc ${ref} worklog --put worklog.md\` writes the same document from a file.

Three sections, always:

\`\`\`markdown
## Done
- Ported the claim guard; \`store.checkoutIssue\` now CASes on the holder (a1b2c3d).

## Next
- Wire the same guard into the HTTP surface, then re-run \`npm run smoke:mcp\`.

## Files touched
- src/core/store.ts, src/mcp.ts, test/store-claim.test.ts
\`\`\`

Reference commit SHAs where the work is real code — a SHA is the only pointer
that survives a rebase of your working tree.

**Why before, not after:** the checkpoint you write *before* the interruption is
the handoff. A summary written at the end never survives a kill, a usage limit,
or a crashed harness — the whole class of events that make a handoff necessary
are exactly the events that prevent you from writing one. Assume every turn is
your last one and the protocol costs you nothing.

## The vocabulary is this workspace's, not staple's

Statuses and kinds are **configured per workspace**. Do not assume the eight you
have seen elsewhere — read them:

\`\`\`bash
staple statuses ls          # id, category, label, in the configured order
staple kinds ls
\`\`\`

Every status carries a **category** from a fixed set — \`unstarted\`, \`ready\`,
\`active\`, \`review\`, \`gated\`, \`blocked\`, \`done\`, \`cancelled\` — and **all
behaviour keys off the category, never off the id**: checkout claims from
\`ready\`/\`unstarted\`/\`blocked\`, a claim only ever sits in \`active\`, \`done\` and
\`cancelled\` mean resolved, and an epic's status is derived from its children by
their categories — including the automatic close above, which lands in whatever
status this workspace puts in the \`done\` category, and the review gate, which
parks a parent in whatever it puts in the \`gated\` one. So a workspace can rename
\`in_review\`, or call its gate \`needs_signoff\`, and every guard still means what
it meant.

The configured ORDER is the canonical order everywhere — group headers, board
columns, tree sort. Changing it changes what everyone sees:

\`\`\`bash
staple statuses add awaiting_approval --category gated --after in_review
staple statuses reorder backlog,todo,in_progress,in_review,done,blocked,cancelled
staple statuses rm old_status --migrate-to backlog   # --migrate-to is required
                                                     # while issues still use it
\`\`\`

Every issue **declares a kind** — \`epic\`, \`bug\`, \`spike\`, whatever this
workspace configured. Declare it when you file the ticket, because nothing infers
it later:

\`\`\`bash
staple new "Login 500s on retry" --kind bug
staple ls --kind epic          # just the epics
\`\`\`

The default is \`task\`. **Kind is declared, never derived**: a task that grows
subtasks stays a task until somebody says otherwise, so if you break an epic out
into children, set the parent's kind yourself. \`staple ls\` prints the kind only
when it is not \`task\` — a bare row IS a task — while \`staple show\` always names
it.

**Edit the vocabulary only when a human asks.** It is workspace-wide
configuration, not a per-task decision, and a reorder moves every board in the
repo. The MCP tools are \`list_statuses\`, \`list_kinds\`, \`update_statuses\` and
\`update_kinds\`; the two reads cost nothing, so prefer reading over guessing.

## Branch pointer

The task says what; it does not say where. **At checkout, record the branch and
the base commit on the ticket, and comment where the physical work lives** —
branch, worktree path, and the base commit:

\`\`\`bash
staple branch ${ref} feat/${prefix.toLowerCase()}-42 --base a1b2c3d
staple comment ${ref} "Branch pointer: worktree /path/to/wt on branch feat/${prefix.toLowerCase()}-42, base a1b2c3d."
\`\`\`

Without it, the next agent has a perfect description of the work and no idea
which of six worktrees contains it. With the branch recorded, the pull requests
opened for it are found through the local \`gh\` and linked to the ticket by
themselves (the web UI's poll, or \`staple branch ${ref} --discover\`); you do
not link them by hand, though \`staple integrations link\` still works for one on
another branch. \`staple branch ${ref}\` lists them with their state. A merged
pull request does not finish the ticket: mark it done when its completion rules
are met.

## Evidence is a file, not a document

Screenshots, screen recordings, PDFs and logs that prove the work are **files**.
Attach the file itself:

\`\`\`bash
staple file attach ${ref} after.png --caption "after: settings page saved"
staple file attach ${ref} run.log --caption "test run, 0 failed"
\`\`\`

The media type comes from the bytes and the SHA-256 is recorded, so task details
shows an image as an image, plays a video, opens a PDF and renders a log.
A caption or filename with \`before\` or \`after\` gets that label. Over MCP, use the
\`attach_file\` tool.

**Never write a binary into a document as base64.** A document is for writing
(a plan, a worklog, notes). An older ticket may still hold evidence written as a
\`Media type:\` and \`SHA-256:\` header over base64. Task details shows it as the
file when the hash matches and flags it when the hash does not.
\`staple file adopt ${ref}\` turns each matching document into a real file. The
old revision keeps the bytes. The current document becomes a short note naming
the file, unless the file is over 256 KB: its bytes stay on this machine, so
the document keeps them for other machines. A second run creates nothing.

## Instructions — rules a parent hands to everything beneath it

Some rules hold for a whole epic, milestone or run: how to stack branches, what a
review must cover, which gates to run. They are **instruction documents**, and the
tracker hands them to you with the work. You do not need anyone to paste them into
your brief.

\`\`\`bash
staple doc <parent> rules --put rules.md --instructions --json   # make one (put_document instructions: true)
staple instructions ${ref} --json                                # what binds ${ref}, nearest first
\`\`\`

Every surface that gives you a ticket also gives you its \`instructions\`:
\`staple show\` / \`get_task\`, \`checkout\` / \`checkout_task\`, \`queue next\` /
\`next_task\`, and the \`take\` from \`run continue\` / \`continue_run\`. Nearest first:

1. the ticket's own instruction documents,
2. its parents', nearest first,
3. its milestone's (its own membership, else its nearest ancestor's),
4. the run's own (\`staple run start --instructions <file>\`).

On a key two sources share, the nearest wins (\`effective\`). The farther one is listed
anyway, with \`shadowedBy\`. **Follow the effective ones for the whole ticket.**
Editing an instruction document raises \`instructions_changed\`, and a live run lists
the change in its next take (\`instructionsChanged\`). Read the new text before you go
on. A plain \`doc --put\` keeps the flag a document already has, and \`--no-instructions\`
removes it.

## Approval gates — when the next move is a human's

A **gate** parks a parent on a named person. The parent goes
\`awaiting_approval\`, **its claim is cleared** — nobody is working a parked
ticket — and every open task underneath it becomes QUEUED: out of READY, and
refused at checkout until that person answers.

Use it the moment the next move on your ticket belongs to a human — a design
that needs a decision, an epic whose plan needs a read before its children
start:

\`\`\`bash
staple gate ${ref} --owner VP -m "Schema plus the three CLI verbs — ok to build on this?"
\`\`\`

**That is how a design-first ticket ends. Not with a held claim.** Sitting in
\`in_progress\` while you wait on a person is the exact failure this exists to
stop: the ticket bills time against its estimate, it reads as live work to
everyone scanning the board, and it looks stealable to the next agent that
walks past. A gate says the true thing instead — the work stopped, and here is
who it stopped on.

The rules:

- **A gate needs children, and it needs an owner.** On a leaf there is nothing
  to queue, and the refusal points you at \`staple status ${ref} in_review\`,
  which already means "finished, waiting on a human" and still ranks READY.
  \`--owner\` is mandatory: a gate with nobody to chase never opens.
- **Never route around one.** \`staple checkout\` on a queued task exits **9**
  (\`gated\`), and that refusal does not clear by retrying, by waiting, or by
  \`--steal-if-stale\`. Take something from READY instead.
- **Only open work is queued.** A \`done\` or \`cancelled\` task under a gated
  parent is never queued, never listed for approval and never counted — and
  neither is a parent that has nothing open left underneath it, because there is
  nothing there to release.
- **Approving is the reviewer's move, not yours.** \`staple approve ${ref}\`
  resolves the gate, releases the whole subtree, and re-derives the parent from
  its children. \`staple approve ${ref} --children ${prefix}-43,${prefix}-44\`
  releases only those and everything underneath them and leaves the parent
  parked — one thread proceeds, the review carries on.
- **Changes requested returns the parent, not the queue.**
  \`staple request-changes ${ref} -m "…"\` posts the note as a comment on
  ${ref}, returns it to todo for the next agent, and keeps the queued children
  parked until somebody approves. Nobody is re-checked-out — if you want it
  back, check it out like any other task. (The web UI calls this **Send back**;
  the command name is the same.)
- **Re-gating is how you resubmit.** Fix what was asked, then run
  \`staple gate ${ref} --owner VP\` again. A \`changes_requested\` gate is the
  one state \`gate\` deliberately does not refuse, because that second read is
  the whole loop.

## Labs experiments — read them, never switch them

Some staple features are **experiments** a person turns on before they are part of
staple for everybody. Each is on this computer or in this workspace, and **only a
person turns one on or off**, in Settings → Labs or with
\`staple labs on|off <id> --person\`.

- **Read them** with \`show_about\` (its \`labs\` list), \`get_setting\` with
  \`labs.<id>\`, or \`staple labs --json\`.
- **Never toggle one.** Do not pass \`--person\` to \`staple labs\` or to
  \`staple settings set labs.<id>\`: that flag says a person decided. MCP
  \`set_setting\` refuses every \`labs.*\` key.
- **Never set \`STAPLE_LABS\`.** It forces experiments for one process only; the
  person's setting stays what it was for every other member and device.
- **On \`feature_off\` (exit 22), stop and tell the person.** The command or tool
  belongs to an experiment that is off here. Do not retry it and do not work around it.
  Name the experiment and the exact enable path from \`detail.enable\`, for example
  \`staple labs on exampleFlag --ws ${slug} --person\`, or Settings → Labs.

When \`labs.pages\` is on, \`get_task\` lists linked pages and their token costs.
Fetch only what you need with \`get_page\`, passing the link's \`revisionId\` as
\`revision\` for a pin. Use \`search_pages\` to find a reference and \`link_page\`
to link it live or pinned. For updates, give \`put_page\` the current
\`base_revision\`. Pages stay on this computer even when tickets sync.

The person may turn on the web UI's **unified workflow** (\`unifiedWorkflow\`, on their
computer). It changes only how their web UI is organised: there, *Features* are ideas
and epics (an epic created directly reads *No plan*), *Milestones* are milestones that
are not horizons, and Graph is a lens of Tasks. Kinds, commands and tools are
the same either way (with it on, a person may also schedule a plain epic on a horizon,
which agents are refused), so keep using \`idea\`, \`epic\` and \`milestone\`
on the CLI and over MCP, and read *feature* in a person's request as an idea or an epic.

## Continuity — resuming someone else's interrupted task

Every \`in_progress\` task shows its claim: \`ls\` and \`show\` print
\`held 2h · silent 45m\`, and \`--json\` / the MCP \`claim\` object carry \`heldBy\`,
\`lastActivityAt\`, \`heldSeconds\`, \`idleSeconds\`. That is how you tell an agent
that is working from one a usage limit killed hours ago.

Silence counts the holder only: their events, comments and document revisions
on the task, and the heartbeat of their **open** attempt. A long interactive
session or stretch of work that writes nothing (a build, a test run, a long
edit) stays live if you run \`staple attempt heartbeat <ref>\` (MCP
\`record_attempt_event\` with \`event: "heartbeat"\`) every few minutes.
\`staple run drive\` does it for you: while a session it launched is alive, the
driver beats that session's attempt on its poll. When the process exits the
beats stop and the claim goes quiet, which is the point. A heartbeat is machine-local: it
writes no event or transition and does not sync, so another machine still judges
your claim by your synced writes (comments, the worklog). Another actor's
heartbeat or read never refreshes your claim, and an ended attempt's heartbeat
never counts.

**\`claim.scope\` tells you how far that claim reaches, and you must read it.**

- \`scope: "local"\` — **this database only.** The claim is real here: it still
  refuses a second holder on this machine, still refuses through gates and
  blockers, still logs \`claim_stolen\`. It says **nothing about any other
  machine**, and another one may be working the same task right now. This is the
  answer on every workspace that has not been connected to a sync service, which
  is most of them.
- \`scope: "lease"\` — a fenced server lease is held and the claim **is** globally
  exclusive. \`claim.lease\` carries the \`fencingToken\` and the
  \`serverExpiresAt\` the service decided, so you can confirm it rather than take
  the word for it. Your own clock has no say in whether it has expired.

Holding \`local\` and acting as though you held \`lease\` is the specific mistake
this field exists to stop. If you need genuine exclusivity across machines, take
it explicitly with \`staple cloud lease acquire ${ref}\` and check what comes
back — do not infer it from a successful \`checkout\`.

Taking over is **explicit and opt-in**:

\`\`\`bash
staple checkout ${ref} --steal-if-stale 2h    # take over a holder silent >= 2h
staple release ${ref} --if-stale 2h           # or just free the claim
\`\`\`

Durations: \`90s\`, \`30m\`, \`2h\`, \`3d\`, or a bare number of seconds. A takeover
logs \`claim_stolen\` / \`claim_released_stale\` with the previous holder and their
last activity, so the trail shows who took what from whom.

The rules, and they do not bend:

- **Only when a human says "continue."** These flags are affordances for a
  person resuming work, not a policy you apply on your own initiative. Never
  steal because a task looks abandoned and you are idle.
- **Nothing is automatic.** No sweeper, no daemon, no TTL. A claim never expires
  on its own; staleness is information, not a verdict.
- **Blockers still win.** A steal is refused while dependencies are unresolved,
  however dead the holder looks. Stale is not a bypass.
- **A plain checkout of a stale claim is still refused** — by name, with the
  holder's last activity. That refusal is telling you to pick another task, not
  to escalate to \`--steal-if-stale\`.

When you do resume someone's task, read their \`worklog\` and their branch pointer
comment first. That is what they left you. Leave the same for the next one.

If a ticket or epic has sat idle while the repository moved on, run \`staple catchup ${ref} --json\`
(MCP \`catch_up\`) before resuming: it reports merged or closed pull requests, local branch drift
and overlapping files against the default branch, silent claims, worklog standing, and open
\`blocks\` dependents so you can decide whether to drop or modernize the work instead of blindly
continuing from a stale worklog.

## Autopilot runs — the tracker says what is next

A person can set you to work through the whole queue, detached findings
(--scope follow-ups), an epic, or a milestone (a goal run over its acceptance
criteria). Work an optional follow-up against its own acceptance criteria.
Leave the workspace pickup and attention settings to the person. This is a
**run**, and **the tracker decides whether it goes on, never you.** After every
ticket you ask one question and do what the answer says:

\`\`\`bash
staple run continue --json      # MCP: continue_run
\`\`\`

- \`take\` — the ticket in \`ref\` is **already checked out to you**. Do not check
  it out again. Work it the way this guide says, then ask again.
- \`wait\` — nothing to take now (the run is paused, or what is left is held by
  others). Take nothing: end your session, or ask again after
  \`retryAfterSeconds\`.
- \`stop\` — the run is over and \`reason\` says why (\`scope_empty\`, \`goal_met\`,
  \`planning_needed\`, \`budget\`, \`failure_streak\`, \`gate_pending\`, \`vp_blocked\`,
  \`stopped_by_human\`, …). Stop, and tell the person the reason.

It exits 0 for all three: read \`action\`, not the exit code.

A shared milestone has a separate run in each participating workspace.
Only the owner checks the goal. A \`milestone-ref\` run takes local work only.
On \`waiting_on_others\`, take nothing. A workspace marked \`not_here\` may
still have work. On a resumed take, check \`coordination\` and \`releaseRequested\`
again before continuing.

A run is worked in one of three ways:

1. **A: \`staple run drive\`** (the default). A driver starts one fresh headless
   session per ticket (\`--agent claude|codex|custom\`) with a brief. If
   \`STAPLE_RUN_TICKET\` is set, you are one of those sessions: work that one
   ticket, then exit. Do not call any \`staple run\` command; the driver does.
2. **B: a stop hook**, for a session a person is already in, where the agent
   CLI has one. \`staple run hook install claude --print\` prints the settings
   stanza; \`staple run hook bind\` binds this session to the live run. From then
   on, each time you end your turn the hook asks \`run continue\` for you: it
   hands you the next ticket, or holds you to the one you have not finished.
3. **C: these instructions.** No driver and no hook: call
   \`staple run continue --json\` yourself after every ticket you hand on.

An assist hook also works a session bound with \`staple run hook bind\`. For an
unbound session, observation and assist hooks leave continuation to the run's usual
driver or manual commands. Pair a session only to turn on \`--remind\` when a person
asks, or to attach one Staple could not identify. Never guess a session from its
directory, or check out the task again to attach it.

The rules, whichever way the run is worked:

- **Finish before you ask.** Hand the ticket on (\`staple status ${ref} in_review\`
  with the evidence in a comment), or say why you cannot:
  \`staple run continue --outcome failed --reason "…" --json\`. Two failures in
  a row stop the run.
- **Review before you hand on.** An adversarial review, reproduced rather than
  read, by a separate reviewer if you can start one, recorded as a comment that
  starts with \`review:\`. The driver fails a ticket handed on without one
  (\`no_review\`), and the hook sends you back to write it. Green gates are not
  evidence. A ticket on a flow is handed on by its outcomes instead, held to the
  gates of its stage.
- **End your session where the next stage needs a new one.** When an outcome takes
  the ticket to a review that has to come from another session, your work on it is
  done although the run still holds it. The next session gets it back
  (\`resumed: true\`) with the stage it is at.
- **Never merge to master or main**, and never push to them. A merge is a
  deploy and a person's decision: leave your work on a branch (and a draft pull
  request), stacked on the last one. Only a flow that has its agent merge says
  otherwise, at the stage it names.
- **Stop means stop.** On a \`stop\` answer, or a person's \`staple run stop\`, end
  the loop. Never start a new run to keep going.

## Wiring

\`\`\`bash
claude mcp add staple -e STAPLE_AGENT=your-name -- staple mcp
\`\`\`

The MCP tools mirror the CLI: \`inbox\`, \`next_task\` and \`list_queue\` for the
pickup queue, \`checkout_task\` (with \`steal_if_idle_seconds\` and
\`override_reason\`), \`put_document\`, \`add_comment\`, \`set_estimate\`, \`update_task\`,
\`release_task\` (with \`if_idle_seconds\`), \`record_attempt_event\`, \`events_since\`, \`list_statuses\`,
\`list_kinds\`, \`update_statuses\`, \`update_kinds\`, the gate verbs
\`gate_task\` / \`approve_task\` / \`request_changes\`, the views
\`show_ticket\`, \`show_progress\`, \`show_queue\` and \`show_thread\`, and
\`follow_items\` / \`unfollow_items\` for what a conversation follows. When a person asks what is
waiting on them, \`attention\` (\`staple attention\`) lists it; it is not where you
pick work. Writes require an
identity — pass \`actor\` or set \`STAPLE_AGENT\`; there is no silent default.
The Approve and Request changes buttons on those views are the person's: they
are recorded under the person's name, not yours. To decide a gate yourself, call
\`approve_task\` or \`request_changes\`.

---

*Generated by \`staple init\`. Edit it freely — re-running \`init\` will not
overwrite your changes. Use \`staple guide\` to compare with the installed
template and \`staple guide --export <new-file>\` to review a separate copy.*
`;
}

export interface AgentsGuideResult {
  /** Where the guide lives (or would live). */
  path: string;
  /** false when a file was already there and was left exactly as it was. */
  written: boolean;
}

/**
 * Write the guide beside a repo workspace's db, **never clobbering** an existing
 * file. Init runs every time someone re-registers a workspace; an operator's
 * edits to this file outrank the template, always.
 */
export function writeAgentsGuide(workspaceDir: string, context: AgentsGuideContext): AgentsGuideResult {
  const path = join(workspaceDir, AGENTS_GUIDE_FILENAME);
  return { path, written: createGuideFile(path, renderAgentsGuide(context)) };
}

/** Exclusive creation protects local edits, including files created concurrently and dangling links. */
export function createGuideFile(path: string, body: string): boolean {
  try {
    writeFileSync(path, body, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}
