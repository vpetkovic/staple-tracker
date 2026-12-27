/**
 * What the holder of a ticket on a flow is told of the stage it is in, as text: where it is, what to
 * do, what to fix, what it takes to leave and the commands that record how it went.
 */
import { flowReviewRecords } from "./flow-evidence.js";
import { outcomeChoices, outcomePlace } from "./flow-outcomes.js";
import type { FlowSource } from "./flow-resolution.js";
import type { ListItem, StageBlock } from "./flows/model.js";
import { REVIEWER_INDEPENDENCE, flowBlock } from "./flows/registry.js";
import { evaluateStageGates } from "./stage-gates.js";
import type { WorkspaceStore } from "./store.js";
import { versionWords } from "./ticket-flow.js";

const LABEL_WIDTH = 11;

/** Null on no flow. Refused as `unavailable` where this device cannot read the ticket's version. */
export function stageBlockText(store: WorkspaceStore, issueId: string): string | null {
  const place = outcomePlace(store, issueId);
  if (!place) return null;
  const { row, at, stage } = place;
  const evaluation = evaluateStageGates(store, issueId)!;
  const choices = outcomeChoices(place, { actor: row.checkout_agent ?? "" });
  const command = choices.map(({ name, to, person }) => [`staple flow record ${row.identifier} ${name}${person ? " --person" : ""}`, to ? `goes to ${to.name}` : ""] as const);
  const wide = Math.max(0, ...command.map(([words]) => words.length)) + 2;
  const lines = (label: string, words: readonly string[]) => words.map((line, index) => `${(index === 0 ? label : "").padEnd(LABEL_WIDTH)}${line}`);
  return [
    ...lines("flow", [[versionWords(at), sourceWords(at.source)].filter(Boolean).join(" · ")]),
    ...lines("stage", [`${stage.name} · round ${at.round}${at.cap === null ? "" : ` of ${at.cap}`}`]),
    ...lines("do", String((!stage.unknown && stage.fields.instructions) || "").split("\n").filter((line) => line.trim())),
    ...lines("run", !stage.unknown && stage.fields.command ? [String(stage.fields.command)] : []),
    ...lines("fix", toFix(store, issueId, at.round)),
    ...lines("suggested", suggestions(stage)),
    ...lines("to leave", evaluation.gates.map(({ gate, state }) => `${state === "met" ? "✓" : "○"} ${flowBlock("gate", gate)?.label ?? gate}`)),
    ...lines("record", command.map(([words, goes]) => `${words.padEnd(wide)}${goes}`.trimEnd())),
  ].join("\n");
}

function sourceWords(source: FlowSource | null): string | null {
  if (!source) return null;
  if (source.kind === "workspace") return "workspace default";
  if (source.kind === "kind") return `task type ${source.ref}`;
  return source.kind === "built-in" ? null : `set on ${source.ref}`;
}

/** The findings of the round before this one that were kept to be fixed here. */
function toFix(store: WorkspaceStore, issueId: string, round: number): string[] {
  if (round < 2) return [];
  const { reviews, findings } = flowReviewRecords(store.db, issueId);
  const before = new Set(reviews.filter((review) => review.round === round - 1).map(({ id }) => id));
  const newest = new Map(findings.filter(({ reviewId }) => reviewId !== null && before.has(reviewId)).map((finding) => [`${finding.reviewId}#${finding.number}`, finding]));
  return [...newest.values()].filter(({ disposition }) => disposition === "fix-here").map(({ note, number }) => note ?? `Finding ${number}`);
}

/** Who the stage suggests, and how far from the build a reviewer has to be. */
function suggestions(stage: StageBlock): string[] {
  if (stage.unknown) return [];
  const agent = String(stage.fields.suggestedAgent ?? "").trim();
  if (agent) return [`${agent} (your call)`];
  const reviewers = Array.isArray(stage.fields.reviewers) ? (stage.fields.reviewers as readonly ListItem[]) : [];
  const options = REVIEWER_INDEPENDENCE.type === "select" ? REVIEWER_INDEPENDENCE.options : [];
  return reviewers.map(({ fields }) => [
    `${String(fields.suggestedAgent ?? "").trim() || String(fields.name ?? "")} (your call)`,
    options.find(({ value }) => value === fields.independence && value !== "none")?.label.toLowerCase(),
  ].filter(Boolean).join(" · "));
}
