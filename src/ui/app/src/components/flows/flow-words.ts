/**
 * What the drawing of a flow says of its parts, in the page's words: a stage's icon and kind, its gates,
 * who it suggests, and a ticket's state. Everything comes from the block registry, so a kind of stage or
 * gate registered later reads here without a change.
 */
import { Bot, Box, CircleCheck, CircleDot, CircleX, ScanEye, SquareTerminal, User, type LucideIcon } from "lucide-react";
import type { FlowTicketState, TrailStep } from "../../../../../core/flow-tickets";
import { conditionTest } from "../../../../../core/flows/conditions";
import type { ConditionBlock, Flow, ListItem, OutcomeBlock, StageBlock } from "../../../../../core/flows/model";
import { flowBlock, REVIEWER_INDEPENDENCE } from "../../../../../core/flows/registry";
import { parseFlow } from "../../../../../core/flows/stored-form";
import { outcomeLine, outcomeName, stageRole } from "../../../../../core/flows/validate";
import { outcomeLabel, type EdgeLine, type FlowLayout } from "./flow-layout";

const ICONS: Readonly<Record<string, LucideIcon>> = { "circle-dot": CircleDot, bot: Bot, "square-terminal": SquareTerminal, "scan-eye": ScanEye, user: User, "circle-check": CircleCheck };

/** A kind of stage's icon; a plain box for one this build does not know. */
export const stageIcon = (kind: string | null): LucideIcon => ICONS[(kind && flowBlock("stage", kind)?.icon) || ""] ?? Box;

/** A stage's own icon: an end that finishes a ticket as cancelled is not the check of one that is done. */
export const iconOf = (stage: StageBlock): LucideIcon => (stage.kind === "end" && !stage.unknown && stage.fields.resolution === "cancelled" ? CircleX : stageIcon(stage.kind));

/** The flow a text says, or null where there is none or a newer Staple wrote it. */
export function readFlow(stored: string | null | undefined): Flow | null {
  if (!stored) return null;
  try {
    const flow = parseFlow(stored);
    return flow.raw === undefined ? flow : null;
  } catch {
    return null;
  }
}

/** The stages where work is done: what a ticket passes, and what a cue has a pip for. */
export const workedStages = (flow: Flow): StageBlock[] => flow.stages.filter((stage) => stageRole(stage) === undefined);

export interface StageFacts {
  /** "Agent work", "Review". */
  readonly kind: string;
  readonly gates: readonly { readonly id: string; readonly label: string; readonly description: string }[];
  readonly instructions: string;
  readonly command: string;
  /** Who decides at a person stage. */
  readonly owner: string;
  readonly suggested: readonly string[];
  readonly independence: readonly string[];
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const unique = (words: readonly string[]): string[] => [...new Set(words.filter(Boolean))];

export function stageFacts(stage: StageBlock): StageFacts {
  const gates = stage.gates.map((gate) => {
    const known = gate.unknown ? undefined : flowBlock("gate", gate.kind);
    return { id: gate.kind, label: known?.label ?? (gate.unknown ? gate.label : gate.kind), description: known?.description ?? "A newer Staple added this gate." };
  });
  if (stage.unknown) return { kind: stage.label, gates, instructions: "", command: "", owner: "", suggested: [], independence: [] };
  const { fields } = stage;
  const reviewers = Array.isArray(fields.reviewers) ? (fields.reviewers as readonly ListItem[]) : [];
  const options = REVIEWER_INDEPENDENCE.type === "select" ? REVIEWER_INDEPENDENCE.options : [];
  return {
    kind: flowBlock("stage", stage.kind)?.label ?? stage.kind, gates, instructions: text(fields.instructions), command: text(fields.command), owner: text(fields.owner),
    suggested: unique([text(fields.suggestedAgent), ...reviewers.map((reviewer) => text(reviewer.fields.suggestedAgent))]),
    independence: unique(reviewers.map((reviewer) => options.find(({ value }) => value === reviewer.fields.independence)?.label ?? "")),
  };
}

/** The line under a stage's name: its gates, and who or what works it. */
export function stageLine(facts: StageFacts): string {
  const count = facts.gates.length;
  return [`${count === 0 ? "no" : count} ${count === 1 ? "gate" : "gates"}`, facts.owner || facts.command || facts.suggested[0] || ""].filter(Boolean).join(" · ");
}

export interface OutcomeFacts {
  readonly key: string;
  readonly label: string;
  readonly line: EdgeLine;
  /** The stage it goes to; null while a draft has not said. */
  readonly to: string | null;
  readonly countsRound: boolean;
  /** "label is security", for a path taken only then. */
  readonly when: string;
}

export function outcomeFacts(flow: Flow, stage: StageBlock): OutcomeFacts[] {
  return stage.outcomes.map((outcome, index) => {
    const target = flow.stages.find(({ id }) => id === outcome.to);
    return {
      key: `${outcome.kind}:${index}`, label: outcomeLabel(outcome), line: outcomeLine(outcome, target), to: target?.name ?? null,
      countsRound: !outcome.unknown && (outcome.fields.countsRound ?? flowBlock("outcome", outcome.kind)?.countsRound) === true && (!target || stageRole(target) !== "exit"), when: whenWords(outcome),
    };
  });
}

export function whenWords(outcome: OutcomeBlock): string {
  const when = outcome.unknown || !Array.isArray(outcome.fields.when) ? [] : (outcome.fields.when as readonly ConditionBlock[]);
  return when.map((block) => {
    const test = conditionTest(block);
    if (!test) return block.unknown ? block.label : (flowBlock("condition", block.kind)?.label ?? block.kind).toLowerCase();
    return `${test.of === "kind" ? "task type" : test.of} is ${test.not ? "not " : ""}${test.anyOf.join(" or ")}`;
  }).join(" and ");
}

/** When a stage's outcome is taken: its conditions, or "otherwise" for the last of several paths. Nothing for one that is always taken. */
export function pathWords(stage: StageBlock, index: number): string {
  const outcome = stage.outcomes[index]!;
  const when = whenWords(outcome);
  if (when || stage.outcomes.findIndex((other) => outcomeName(other) === outcomeName(outcome)) === index) return when;
  return "otherwise";
}

// ----------------------------------------------------------------------- tickets

export const STATE_WORDS: Readonly<Record<FlowTicketState, string>> = { needs_you: "Needs you", working: "Working", blocked: "Blocked", waiting: "Waiting", finished: "Finished today" };

/** A session, as short as a commit. */
export const shortSession = (session: string): string => session.slice(0, 4);

/** The stages a ticket left the way forward, the last time it was at each. */
export function stagesPassed(steps: readonly TrailStep[]): ReadonlySet<string> {
  const last = new Map(steps.filter(({ kind }) => kind === "outcome").map(({ stage, line }) => [stage.id, line]));
  return new Set([...last].flatMap(([stage, line]) => (line === "forward" ? [stage] : [])));
}

/** What of a step the drawing goes by. */
export interface WayStep extends Pick<TrailStep, "kind" | "line"> {
  readonly stage: { readonly id: string };
  readonly to: { readonly id: string } | null;
  /** The ticket never came to this stage: that it went on from there is taken for granted. */
  readonly assumed?: boolean;
}

/** The lines a ticket has gone along, the ones it is only taken to have, and the stages it has been at. */
export function wayTaken(layout: FlowLayout, ticket: { readonly stage: { readonly id: string } }, steps: readonly WayStep[]): { readonly [Of in "edges" | "assumed" | "stages"]: ReadonlySet<string> } {
  const edges = new Set<string>();
  const assumed = new Set<string>();
  const stages = new Set<string>([ticket.stage.id]);
  const first = steps[0]?.stage.id ?? ticket.stage.id;
  for (const edge of layout.edges) if (edge.to === first && layout.stages.find(({ id }) => id === edge.from)?.role === "entry") edges.add(edge.id);
  for (const { kind, stage, to, line, assumed: untold } of steps) {
    stages.add(stage.id);
    if (to === null || kind === "refused" || kind === "move" || kind === "override") continue;
    stages.add(to.id);
    const between = layout.edges.filter((edge) => edge.from === stage.id && edge.to === to.id);
    // An outcome at the round cap goes the way out, and not its own.
    const taken = between.find((edge) => edge.line === line) ?? between.find((edge) => edge.line === "exit") ?? between[0];
    if (taken) (untold ? assumed : edges).add(taken.id);
  }
  return { edges, assumed: new Set([...assumed].filter((id) => !edges.has(id))), stages };
}
