/**
 * The brief `staple run drive` hands each fresh agent session: everything a session that
 * knows nothing needs to work one ticket the way this repository works tickets, and to
 * stop there.
 *
 * It is the only place the driver says anything about branches and merging, and what it
 * says is a prohibition: the session leaves its work on a branch (and a pull request when
 * the repository has a remote) for a person to merge. A ticket on a flow is worked as its
 * stage says instead, and only a flow that has its agent merge lets a session do so, at the
 * stage it names. The driver's own code runs no git
 * at all (`run-driver.ts`; a test holds both halves).
 */

import { type CoordinationBriefContext, renderCoordinationBrief } from "./coordination/brief-lines.js";
import { COORDINATION_GUIDANCE, type InstructionChange, type ResolvedInstruction, renderInstructions, summarizeInstructionChanges } from "./instructions.js";
import { blockText, type Merging, type TicketStage } from "./flow-stage-block.js";
import type { PlanStep } from "./plan-steps.js";
import type { RunGoalReport } from "./run-store.js";

/** Where a finished session moves its ticket. */
export type DriveFinish = "in_review" | "done";

export interface BriefInput {
  ref: string;
  title: string;
  /** The directory the session runs in. */
  workspace: string;
  /** The workspace database the session's staple commands are pinned to (STAPLE_DB). */
  db: string;
  runId: string;
  actor: string;
  finish: DriveFinish;
  /**
   * Extra text from `run drive --run <id> --instructions <file>`, for this driver's sessions
   * only. A drive that starts its run stores the file on the run instead, and it arrives in
   * `ticketInstructions` like every other instruction.
   */
  instructions: string | null;
  /** The take's `instructions`: every instruction the ticket is worked under, nearest first. */
  ticketInstructions?: readonly ResolvedInstruction[];
  /** The take's `instructionsChanged`: what moved since the run's last take. */
  instructionsChanged?: readonly InstructionChange[];
  /** The file the driver wrote `ticketInstructions` to, exported as STAPLE_RUN_INSTRUCTIONS. */
  instructionsFile?: string | null;
  /** An earlier session worked this ticket and ended without finishing it. */
  resumed?: boolean;
  /** A goal run's goal, from the take answer; null on any other run. */
  goal?: RunGoalReport | null;
  followUp?: { foundIn: string; priority: string } | null;
  /** This ticket is the run's own goal check, not work toward the goal. */
  goalCheck?: boolean;
  /** The take's `planSteps`, with planning on: its horizon's planned work that is not tickets yet. */
  planSteps?: readonly PlanStep[];
  /** Where this ticket stands with other work: speculative contracts, overlaps, a revoked agreement, a requested release. */
  coordination?: CoordinationBriefContext | null;
  /** The take's stage, when the ticket is on a flow (`flow-stage-block.ts`): it replaces the steps below. */
  onFlow?: TicketStage | null;
}

/** The coordination blocks (DESIGN-SPEC C8), only when one applies. */
function coordinationSection(input: BriefInput): string {
  const text = renderCoordinationBrief(input.coordination);
  return text ? `
## Coordination

${text}
` : "";
}

/**
 * The plan steps beside the ticket (design/plan.md, "Plan steps"): listed so the session knows
 * the horizon's plan, never as its work. The run stops with `planning_needed` for them once no
 * ticket is left.
 */
function planStepSection(input: BriefInput): string {
  const steps = input.planSteps ?? [];
  if (steps.length === 0) return "";
  return `
## The plan steps beside this ticket

Its horizon also lists planned work that is not tickets yet (the horizon-plan instruction says how it is worked). None of it is this session's work: finish ${input.ref} and end the session. The run stops for these with planning_needed once no ticket is left.
${steps.map((step) => `- ${step.need} · ${step.who} · ${step.title}`).join("\n")}
`;
}

/**
 * The goal section of a goal run's brief (design/runs.md "Goal mode"): the milestone's criteria
 * as the check reads them now, and how the session records a verdict. The tracker never
 * judges a criterion; the session does, through `staple milestone criterion`.
 */
function goalSection(input: BriefInput): string {
  if (input.followUp) return `
Follow-up from ${input.followUp.foundIn} (${input.followUp.priority}). Work to this ticket’s acceptance criteria.
`;
  const goal = input.goal;
  if (!goal) return "";
  const m = goal.milestone.identifier;
  const criteria =
    goal.criteria.length === 0
      ? "  (none: the goal is that its members land)"
      : goal.criteria.map((criterion) => `  ${criterion.position}. [${criterion.verdict}] ${criterion.text}${criterion.why && criterion.marked !== null ? ` (${criterion.why})` : ""}`).join("\n");
  const mark = `  staple milestone criterion ${m} <n> --met --evidence <evidence>
  staple milestone criterion ${m} <n> --unmet --evidence "<what is missing>"${input.goalCheck ? ` --follow-up "<title of the work that meets it>" [--follow-up-description "<what to do>"]` : ""}

Evidence is a ticket (${input.ref}: it counts once the ticket is done), a document on a ticket (${input.ref}:plan), or plain text. A met criterion needs evidence; unknown is the default and is always honest.`;
  if (input.goalCheck) {
    const review = input.onFlow
      ? `Steps 1 and 6 below do not apply (no branch, no commit). Review your verdicts`
      : `Steps 1 and 6 below do not apply (no branch, no commit). Step 5 does, on your verdicts: review them`;
    const held = input.onFlow ? "" : " (the driver fails a ticket handed on without one, a goal check included)";
    const close = input.onFlow ? "record what came of its stage (step 4)" : `close it: \`staple done ${input.ref} --json\``;
    return `
## This ticket is the goal check of ${m} "${goal.milestone.title}"

Every ticket in ${m} is resolved, but not every criterion of its goal is met yet. This ticket changes no code: judge each criterion that is not met against the evidence (the members' done comments and documents, the repository itself), and record each verdict:

${mark}

For every criterion you judge unmet, file the work that would meet it with --follow-up: it becomes a member of ${m} and the run takes it next. The run may create ${goal.children.left} more ticket(s) (this goal check already counted; every follow-up counts); past that a follow-up is refused, so say in a comment what is still missing instead. Do not mark a criterion met because a ticket says it should be: read the evidence.

The criteria now:
${criteria}

${review} as a skeptic whose job is to find a criterion marked met that the evidence does not show, or an unmet one whose follow-up would not meet it; re-read the evidence rather than the tickets' claims, and correct any mark it overturns. Record it as \`staple comment ${input.ref} "review: ..."\`${held}. Then comment your verdicts and ${close}.
`;
  }
  return `
## The goal: milestone ${m} "${goal.milestone.title}"

This ticket is part of a goal run over ${m}. Its acceptance criteria are the run's definition of done:
${criteria}

When your work is evidence that a criterion is met, record it after you finish the ticket:

${mark}

Mark only what your work shows. The run checks the goal itself once every ticket in ${m} is resolved.
`;
}

/**
 * The instructions a ticket is worked under, from the tracker (`core/instructions.ts`): the
 * ticket's own instruction documents, its parents', its milestone's, then the run's.
 */
function instructionSection(input: BriefInput): string {
  const list = input.ticketInstructions ?? [];
  const changed = input.instructionsChanged ?? [];
  if (list.length === 0 && changed.length === 0) return "";
  const changedText =
    changed.length === 0
      ? ""
      : `\nChanged since the run's last ticket: ${summarizeInstructionChanges(changed, input.ref)}. The text below is the current one.\n`;
  const file = input.instructionsFile ? ` The same list, as JSON, is in $STAPLE_RUN_INSTRUCTIONS (${input.instructionsFile}).` : "";
  return `
## Instructions for this ticket

These come from the tracker, nearest first: the ticket's own instruction documents, its parents', its milestone's, then this run's. They bind you for the whole ticket, alongside the steps above; where one contradicts a step, the instruction wins. On a key two sources share, the nearer one is the one in effect. \`staple instructions ${input.ref}\` prints them again.${file}
${changedText}
${renderInstructions(list) || "No instructions currently apply to this ticket."}
`;
}

/** The branch a ticket's work goes on. Sessions run one after another in one checkout, so each branches off the last: a stack. */
export function ticketBranch(ref: string): string {
  return `autopilot/${ref.toLowerCase()}`;
}

const NEVER_MERGE = "NEVER merge anything into master or main, never push to master or main, and never run `git merge`, `gh pr merge` or anything else that lands work on them. Merging is a person's decision; leave the branch (and its pull request) for them.";

const WORKLOG_RULE = 'Before handing on, store a worklog written during THIS session with Done, Next, and Files touched sections, each with content (say "none" when appropriate). A missing, old or incomplete worklog fails the session as no_worklog, even for a goal check. Comments alone do not count.';

/** What a session is told that gets a ticket on a flow which earlier ones worked. */
export const resumedAt = (ref: string, { stage }: TicketStage): string =>
  `an earlier session took ${ref} to ${stage.name ?? stage.id}, and you go on from there. ${stage.newSession ? "You did none of its work, which is why you are asked to review it: judge what is there, and build nothing at this stage. " : ""}Read its comments, plan and worklog first, and check its branch for what is already done. A review from the stage's last round does not count.`;

/** Who merges, for a session at a stage of a flow. */
export const mergeRule = (merge: Merging): string => ({
  person: "Never merge to master or main, never push to them.",
  "agent-when-gates-pass": "This flow has you merge the pull request at the stage you are at, once every gate of it is met (`staple flow gates`), and then record it as `merged`, not by another outcome. If you bring your local master or main up to date, bring it to that merge and no further. Until then, and at any other stage, merge nothing and never push to master or main.",
  "not-here": "This flow has you merge the pull request, but at another stage: the one whose `merging` in `staple show` says it is yours, once every gate of it is met. Until you are there merge nothing, and never push to master or main.",
})[merge];

/** The steps of a session on a ticket that is on a flow: its stage says what the work is, and an outcome takes it on. */
function flowSteps({ ref }: BriefInput, block: TicketStage, branch: string): string {
  return `## Its flow

${ref} is on a flow, which says what to do now and how the ticket goes on:

${blockText(block)}

## Steps

1. Branch. Verify the intended base and that it contains the prerequisite commits, using the dependency tickets and their recorded work. If you cannot, comment why on ${ref} and end the session without making changes. The work is on its own branch: the one ${ref} names (\`staple branch ${ref}\`), else \`${branch}\`, created from the verified base and recorded: \`staple branch ${ref} ${branch}\`.
2. Do what the stage asks, and no other stage's work. Reproduce, do not read. Fix what is listed under fix. Keep a worklog (Done / Next / Files touched) and store it after each step and before you record an outcome: \`staple checkpoint ${ref} --done "..." --next "..." --files "..."\`.
3. Record what the gates go by, as you do it: a check with \`staple flow evidence ${ref} --command "..." --exit <n> --summary "..."\`, a review with \`staple flow review ${ref} --verdict pass|changes --reviewer <id> --findings <n>\`, how each finding is dealt with by \`staple flow finding ${ref} --review <id> --n <k> --disposition <d>\`. \`staple flow gates ${ref}\` says what is still missing and what to do about it.
   File a separate follow-up with \`staple new "<title>" --found-in ${ref}\`. Leave it detached (no --parent, queue add or milestone add). Use high or critical for urgent findings. Add --blocks only for a blocker.
4. Record what came of the stage with one of its commands above, and never move ${ref} by a status. A refusal names each gate that is not met: do that, then record it again.
5. Read it again: \`staple show ${ref}\`. If it is still yours, go on with the stage it is at now, from step 2. End the session instead when it is finished, when it waits on a person, or when its review has to come from a new session: that is a good end, and the run gives it to a fresh one.
6. Commit your work on the branch. If the repository has a remote you may push the branch and open a draft pull request against the branch you started from.
   ${block.stage.merge === "person" ? NEVER_MERGE : mergeRule(block.stage.merge)}
   If you cannot finish a stage and it has no outcome that says so, comment exactly why and what is left, leave the ticket where it is, and end the session: the run records it failed and a person looks.`;
}

export function buildBrief(input: BriefInput): string {
  const branch = ticketBranch(input.ref);
  const finishStep =
    input.finish === "done" || input.goalCheck === true
      ? `\`staple done ${input.ref} --json\``
      : `\`staple status ${input.ref} in_review --json\` (a person closes it after reviewing)`;
  const extra = input.instructions?.trim()
    ? `\n## This repository's instructions\n\n${input.instructions.trim()}\n`
    : "";
  const { onFlow } = input;
  const resumed =
    input.resumed === true && onFlow
      ? `
RESUMING: ${resumedAt(input.ref, onFlow)}
`
    : input.resumed === true
      ? `
RESUMING: an earlier session worked ${input.ref} and ended without finishing it. Read its comments, plan and worklog first, check ${branch} for what it already did, and carry on from there rather than starting over. A review recorded before this session does not count: post a fresh one (step 5).
`
      : "";
  const steps = onFlow ? flowSteps(input, onFlow, branch) : `## Steps

1. Branch. Other workers may have used different checkouts. Verify the intended base and that it contains the prerequisite commits using the dependency tickets and their recorded work. If you cannot verify the base or a prerequisite is missing, comment why on ${input.ref} and end the session without making changes. From the verified base, put the work on its own branch: \`git switch -c ${branch}\` (or \`git switch ${branch}\` if it exists). Record it: \`staple comment ${input.ref} "working on branch ${branch}"\`.
2. Plan. Write a short plan to a file and store it: \`staple doc ${input.ref} plan --put <file>\`.
3. Work. Keep a worklog (Done / Next / Files touched) and store it after each step and before handoff: \`staple checkpoint ${input.ref} --done "..." --next "..." --files "..."\` (or \`staple doc ${input.ref} worklog --put <file>\`). Comment milestones on the ticket as you go.
4. Gates. Run this repository's own checks (build, typecheck, tests, whatever its README or CONTRIBUTING names). Read the counts, not only the exit code. Green gates are not evidence on their own.
5. Adversarial review, before you finish. Review your change as a skeptic whose job is to find where it fails the acceptance criteria. Reproduce, do not read: run the thing and observe each criterion hold, including an edge case. If you can start a separate reviewer (a sub-agent), give it this instruction and act on its findings; otherwise do the review yourself. Fix what it finds and review again. Record the findings and what you did about each as a comment: \`staple comment ${input.ref} "review: ..."\`.
   File a separate follow-up with \`staple new "<title>" --found-in ${input.ref}\`. Leave it detached (no --parent, queue add or milestone add). Use high or critical for urgent findings. Add --blocks only for a blocker.
6. Commit your work on ${branch}. If the repository has a remote you may push ${branch} and open a draft pull request against the branch you started from.
   ${NEVER_MERGE}
7. Finish. Comment the evidence (what you ran and what it showed, the branch and commit), then move the ticket: ${finishStep}.
   If you cannot finish, comment exactly why and what is left, leave the ticket where it is, and end the session: the run records it failed and a person looks.`;
  return `You are one fresh session of a staple autopilot run. Work exactly ONE ticket, ${input.ref}, to a finished, evidenced state, then end your session.
${resumed}
Ticket:    ${input.ref} "${input.title}"
Workspace: ${input.workspace}
Database:  ${input.db}
Run:       ${input.runId} (actor ${input.actor})

## The tracker

- \`STAPLE_AGENT=${input.actor}\` and \`STAPLE_DB=${input.db}\` are already exported in your environment, so every \`staple\` command acts as ${input.actor} on this workspace and no other. Work only inside ${input.workspace}. Never pass --db or --ws, and never touch any other staple workspace or database.
- The run has ALREADY CHECKED OUT ${input.ref} to you. Do not run \`staple checkout\`, do not release it, and do not take, start or edit any other ticket.
- Read the ticket first: \`staple show ${input.ref} --json\` (description, acceptance criteria, comments, documents). Its acceptance criteria are the definition of done.
- ${COORDINATION_GUIDANCE}
- ${onFlow ? "An outcome is refused until the worklog has Done, Next and Files touched, each with content (say \"none\" when appropriate), and was written since the ticket was claimed. Comments alone do not count." : WORKLOG_RULE}
- Do not call \`staple run continue\`, \`run stop\` or any other \`staple run\` command: the driver that started you does that when you exit.
${coordinationSection(input)}
${steps}
${goalSection(input)}${instructionSection(input)}${planStepSection(input)}${extra}`;
}
