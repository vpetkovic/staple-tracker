/**
 * What the holder of a ticket on a flow is told of the stage it is in: where it is, what to do there,
 * what to fix, what it takes to leave and the commands that record how it went.
 *
 * `stageBlock` is the one place this is put together. Every surface that hands a ticket to an agent
 * carries what it returns as it is: `show`, `checkout` and `queue next`, their MCP tools, and what a
 * run takes. `stageLines` is the same as text, for a terminal and for the brief of a driven session.
 * A ticket on no flow has none, and costs no read.
 */
import { agentMerges, choicePastCap, outcomeChoices, readPlace, type OutcomePlace } from "./flow-outcomes.js";
import { flowReviewRecords } from "./flow-evidence.js";
import { flowVersions, stageHistory } from "./flow-records.js";
import type { FlowSource } from "./flow-resolution.js";
import type { ConditionTest } from "./flows/registry.js";
import { REVIEWER_INDEPENDENCE, flowBlock } from "./flows/registry.js";
import type { GateState, ReviewerFact } from "./flows/gates.js";
import type { ListItem, Stage, StageBlock as AuthoredStage } from "./flows/model.js";
import { outcomeName, pathTests } from "./flows/validate.js";
import type { MainLineMove } from "./main-line-guard.js";
import { evaluateStageGates, PULL_REQUEST_GATES } from "./stage-gates.js";
import type { WorkspaceStore } from "./store.js";
import { arrives, askedAtEntry, capWords, decisionWords, flowRow, onFlow, placeWords, readTicketFlow, readableFlow, stays, versionWords, type FlowChanged, type FlowRow, type StageLine, type TicketFlowRead } from "./ticket-flow.js";

type StageName = { readonly id: string; readonly name: string };

export type Merging = "person" | "agent-when-gates-pass" | "not-here";

export interface StageReviewer {
  /** What a review names as its `--reviewer`. */
  readonly id: string;
  readonly name: string;
  readonly suggestedAgent: string | null;
  /** `session`: from another session than the work. `provider`: from another provider. `none`: from anyone. */
  readonly independence: string;
}

/** An outcome its holder, or a person, can record here. */
export interface StageOutcome {
  readonly outcome: string;
  readonly command: string;
  /** Where it takes this ticket as it is now; null when it goes nowhere until a person answers, or no path takes it. */
  readonly to: StageName | null;
  /** A person records it. */
  readonly person: boolean;
  /** It would begin a round past the cap. `waitsOn`: who the ticket is blocked on then; null when the stage has a path for it. */
  readonly pastCap?: { readonly waitsOn: string | null };
  /** Its paths in the order they are tried, when what the ticket is decides between them. Null: this build cannot read the condition. */
  readonly paths?: ReadonlyArray<{ readonly to: StageName | null; readonly when: ReadonlyArray<string | null> }>;
}

/** A finding of the reviews that sent the ticket back, which is to be fixed here or still has to be answered. */
export interface StageFinding {
  readonly review: string;
  readonly number: number;
  readonly reviewer: string;
  readonly note: string | null;
  /** Nobody has said yet what becomes of it. */
  readonly unanswered?: true;
}

/** The stage a ticket is in, for whoever holds it. */
export interface StageTold {
  readonly id: string;
  /** Null, with `kind`, while this computer cannot read the ticket's version. */
  readonly name: string | null;
  readonly kind: string | null;
  readonly instructions: string | null;
  /** At a check: what to run. */
  readonly command?: string;
  readonly suggestedAgent: string | null;
  /** At a review: who the stage asks for this ticket. Null when this build cannot read which. */
  readonly reviewers?: readonly StageReviewer[] | null;
  /** A review here counts only from another session, or another provider, than did the work. */
  readonly newSession: boolean;
  /** Why no agent takes it on: a person decides here, or the ticket is at its round cap. */
  readonly waitsOn: string | null;
  readonly fix: readonly StageFinding[];
  /** What it takes to leave, as it stands now. Only `met` opens a gate. */
  readonly gates: ReadonlyArray<{ readonly gate: string; readonly label: string; readonly state: GateState; readonly message: string; readonly floor?: true }>;
  readonly outcomes: readonly StageOutcome[];
  /** Who merges the ticket's work. `agent-when-gates-pass`: its holder, at this stage. `not-here`: its holder, but at another stage. */
  readonly merge: Merging;
}

/** A ticket's place in its flow, what changed under its holder, and the stage it is in. */
export interface TicketStage extends Omit<TicketFlowRead, "stored"> {
  readonly stage: StageTold;
}

/** Null on no flow. */
export function stageBlock(store: WorkspaceStore, issue: string | FlowRow): TicketStage | null {
  const row = typeof issue === "string" ? flowRow(store.db, issue) : issue;
  if (!row.flow_id) return null;
  return store.readScope(() => {
    const read = readTicketFlow(store, row);
    if (!read) return null;
    const { stored: _, ...place } = read;
    return { ...place, stage: told(store, row, read) };
  });
}

/** The ticket is finished with its flow, or this computer cannot read where it is: nothing is asked of its holder. */
const NOTHING = { instructions: null, suggestedAgent: null, newSession: false, waitsOn: null, fix: [], gates: [], outcomes: [], merge: "person" } as const;

function told(store: WorkspaceStore, row: FlowRow, read: TicketFlowRead): StageTold {
  const place = readPlace(store, row, read);
  const here = { id: read.flow.stage, name: place?.stage.name ?? null, kind: place?.stage.kind ?? null };
  if (store.isResolvedStatus(row.status)) return { ...here, ...NOTHING };
  const gates = evaluateStageGates(store, row.id)!.gates.map(({ gate, state, message, floor }) => ({ gate, label: gateLabel(gate), state, message, ...(floor ? { floor } : {}) }));
  if (!place) return { ...here, ...NOTHING, gates };
  const { stage, flow, capped } = place;
  const history = stageHistory(store.db, row.id);
  const arrival = arrivalAt(history, stage.id);
  const reviewers = stage.kind === "review" ? reviewersAsked(place, arrival) : undefined;
  return {
    ...here, instructions: setting(stage, "instructions"), ...(stage.kind === "check" ? { command: setting(stage, "command") ?? "" } : {}),
    suggestedAgent: setting(stage, "suggestedAgent"), ...(reviewers === undefined ? {} : { reviewers }), newSession: apart(reviewers ?? []),
    waitsOn: capped ? capWords(row.identifier, capped) : stage.kind === "person" ? decisionWords(row.identifier, stage) : null,
    fix: toFix(store, row, stage, history, arrival), gates, outcomes: outcomesOf(place),
    merge: !agentMerges(flow) ? "person" : merges(stage) ? "agent-when-gates-pass" : "not-here",
  };
}

/** A stage its flow merges at has an outcome that says so. */
const merges = (stage: AuthoredStage): boolean => stage.outcomes.some(({ kind }) => kind === "merged");
const gateLabel = (gate: string): string => flowBlock("gate", gate)?.label ?? gate;
const setting = ({ fields }: Pick<ListItem, "fields">, key: string): string | null => String(fields[key] ?? "").trim() || null;

/** The line that brought the ticket to the stage it is in. */
const arrivalAt = (history: readonly StageLine[], stage: string): StageLine | undefined =>
  history.filter((line) => arrives(line) && (line.toStage ?? line.stage) === stage && !stays(line)).at(-1);

/** Fixed as the ticket came, as its gates have it. */
function reviewersAsked({ stage, facts }: Pick<OutcomePlace, "facts"> & { readonly stage: Stage }, arrival: StageLine | undefined): StageReviewer[] | null {
  const asked = (arrival?.detail?.reviewers === undefined ? askedAtEntry(stage, facts).reviewers : arrival.detail.reviewers) as readonly ReviewerFact[] | null | undefined;
  if (!asked) return null;
  const items = Array.isArray(stage.fields.reviewers) ? (stage.fields.reviewers as readonly ListItem[]) : [];
  return asked.map(({ id, name, independence }) => {
    const item = items.find((each) => each.id === id);
    return { id, name, suggestedAgent: item ? setting(item, "suggestedAgent") : null, independence };
  });
}

const apart = (reviewers: readonly Pick<StageReviewer, "independence">[]): boolean => reviewers.some(({ independence }) => independence !== "none");

/**
 * At a stage of work that the ticket was sent back to: the findings of the reviews it was sent back
 * over, that were kept to be fixed here or that nobody has answered. Those are the ones its history
 * names between the last time it left the stage and its return. No other stage has any to fix.
 */
function toFix(store: WorkspaceStore, row: FlowRow, stage: Stage, history: readonly StageLine[], arrival: StageLine | undefined): StageFinding[] {
  // A round allowed past the cap takes the ticket on where its outcome was sending it.
  const sentBack = arrival?.kind === "cap" || (arrival !== undefined && flowBlock("outcome", kindTaken(arrival))?.line === "back");
  if (!arrival || !sentBack || stage.kind === "review" || stage.kind === "person") return [];
  const back = history.indexOf(arrival);
  const left = history.slice(0, back).map((line) => line.kind !== "refused" && line.stage === stage.id && line.toStage !== null && line.toStage !== stage.id).lastIndexOf(true);
  const over = new Set(history.slice(left + 1, back + 1).flatMap((line) => (line.kind === "refused" ? [] : line.reviewIds ?? [])));
  if (over.size === 0) return [];
  const { reviews, findings } = flowReviewRecords(store.db, row.id);
  return reviews.filter(({ id }) => over.has(id)).flatMap((review) => Array.from({ length: review.findings ?? 0 }, (_, index) => index + 1).flatMap((number): StageFinding[] => {
    const answer = findings.filter((finding) => finding.reviewId === review.id && finding.number === number).at(-1);
    if (answer && answer.disposition !== "fix-here") return [];
    return [{ review: review.id, number, reviewer: review.reviewer, note: answer?.note ?? null, ...(answer ? {} : { unanswered: true as const }) }];
  }));
}

/** The last path that was tried is the one it took. */
const kindTaken = ({ conditions }: StageLine): string => String(conditions?.at(-1)?.kind);

function outcomesOf(place: OutcomePlace): StageOutcome[] {
  const { row, stage, flow } = place;
  const named = (id: string | null): StageName | null => {
    const found = flow.stages.find((each) => each.id === id);
    return found ? { id: found.id, name: found.name } : null;
  };
  // A ticket nobody holds is read by whoever may claim it, so it says what its holder can record.
  const holder = row.checkout_agent ?? "holder";
  return outcomeChoices({ ...place, row: { ...row, checkout_agent: holder } }, { actor: holder }).map(({ name, to, person }) => {
    const paths = stage.outcomes.filter((path) => outcomeName(path) === name).map((path) => ({ to: named(path.to), when: pathTests(path).map((test) => test && conditionWords(test)) }));
    const past = choicePastCap(place, name);
    return {
      outcome: name, command: `staple flow record ${row.identifier} ${name}${person ? " --person" : ""}`, to: named(past ? past.to?.id ?? null : to?.id ?? null), person,
      ...(past ? { pastCap: { waitsOn: past.waitsOn } } : {}), ...(paths.some(({ when }) => when.length > 0) ? { paths } : {}),
    };
  });
}

const ASKED = { kind: "task type", priority: "priority", label: "label" } as const;
const conditionWords = ({ of, anyOf, not }: ConditionTest): string => `${ASKED[of]} is ${not ? "not " : ""}${anyOf.join(" or ")}`;

// ------------------------------------------------------------------------ for a run

/** The stage a take hands out with its ticket; null on no flow. */
export const stageOf = ({ flow, stage, flowChanged, flowMoved, floorChanged }: Partial<TicketStage>): TicketStage | null =>
  (flow && stage ? { flow, stage, ...(flowChanged ? { flowChanged } : {}), ...(flowMoved ? { flowMoved } : {}), ...(floorChanged ? { floorChanged } : {}) } : null);

/**
 * The stage an outcome recorded from `since` on took the ticket to, when it is still there and its
 * review has to come from another session than the work: what whoever holds the ticket had to do is
 * done, and the next session takes it from there. Null otherwise.
 */
export function nextSessionStage(store: WorkspaceStore, issueId: string, since: string): string | null {
  const row = flowRow(store.db, issueId);
  const read = readTicketFlow(store, row);
  const place = read && !store.isResolvedStatus(row.status) ? readPlace(store, row, read) : null;
  if (place?.stage.kind !== "review") return null;
  const arrival = arrivalAt(stageHistory(store.db, row.id), place.stage.id);
  return arrival?.kind === "outcome" && arrival.at >= since && apart(reviewersAsked(place, arrival) ?? []) ? place.stage.name : null;
}

/** The outcome from `since` on by which the ticket's holder said its work is merged, where its flow has them merge and every gate was met. */
function mergeRecorded(store: WorkspaceStore, history: readonly StageLine[], since: string): StageLine | undefined {
  return history.filter((line) => line.kind === "outcome" && line.at >= since && line.detail?.person === undefined && kindTaken(line) === "merged").find(({ flowId, versionId, stage, gates }) => {
    const flow = readableFlow(flowVersions(store.db, flowId).find((each) => each.versionId === versionId)?.stored ?? "");
    return flow !== null && agentMerges(flow) && flow.stages.some((each) => each.id === stage && merges(each)) && (gates ?? []).every(({ state }) => state === "met");
  });
}

/**
 * Whether the main line moved because the ticket's flow has its holder merge: they recorded it as
 * merged from `since` on, at a stage that has that outcome, with every gate met, and the main line is
 * at that merge, put there after the ticket came to the stage. Anything else is not the flow's doing.
 */
export function landsByFlow(store: WorkspaceStore, issueId: string, since: string, { commits, at }: MainLineMove): boolean {
  if (!onFlow(store, flowRow(store.db, issueId))) return false;
  const history = stageHistory(store.db, issueId);
  const line = mergeRecorded(store, history, since);
  if (!line) return false;
  const facts = line.gates!.find(({ gate }) => gate === "pull-request-merged")?.facts as { headSha?: string | null; mergeCommit?: string | null } | null | undefined;
  const merged = [facts?.mergeCommit, facts?.headSha].filter(Boolean);
  const came = history.filter((each) => arrives(each) && !stays(each) && each.stateVersion < line.stateVersion).at(-1);
  return commits.every((commit) => merged.includes(commit)) && came !== undefined && at >= Date.parse(came.at);
}

/**
 * Asked as the main line is seen to move: whether it is certain that the flow does not have its holder
 * merge yet, because the ticket is at another stage or a gate there is missing. A gate that goes by a
 * pull request is not asked: the copy here can be older than what the holder merged on.
 */
export function landsTooEarly(store: WorkspaceStore, issueId: string, since: string): boolean {
  const row = flowRow(store.db, issueId);
  if (!onFlow(store, row) || mergeRecorded(store, stageHistory(store.db, issueId), since)) return !onFlow(store, row);
  const { merge, gates } = stageBlock(store, row)!.stage;
  return merge !== "agent-when-gates-pass" || gates.some(({ gate, state }) => state === "missing" && !PULL_REQUEST_GATES.includes(gate));
}

/**
 * How often a run has handed the ticket to a fresh session for a review since `since`, and how often it
 * may: twice for each round the ticket has, or once for each such review its flow has where that is more.
 */
export function sessionsHanded(store: WorkspaceStore, issueId: string, since: string): { readonly handed: number; readonly limit: number } | null {
  const row = flowRow(store.db, issueId);
  const read = readTicketFlow(store, row);
  if (!read) return null;
  const handed = stageHistory(store.db, issueId).filter(({ kind, at, toStage, stage, detail }) =>
    kind === "outcome" && at >= since && toStage !== stage && Array.isArray(detail?.reviewers) && apart(detail.reviewers as ReviewerFact[])).length;
  const reviews = (readableFlow(read.stored ?? "")?.stages ?? []).filter(({ kind }) => kind === "review").length;
  return { handed, limit: Math.max(4, Math.max(2, reviews) * (read.flow.cap ?? 1)) };
}

// ---------------------------------------------------------------------- the words

const LABEL_WIDTH = 11;
const lines = (label: string, words: readonly string[]): string[] => words.map((line, index) => `${(index === 0 ? label : "").padEnd(LABEL_WIDTH)}${line}`);
const MARK: Readonly<Record<GateState, string>> = { met: "✓", missing: "○", unverifiable: "?" };

export const sourceWords = ({ kind, ref }: FlowSource): string =>
  (kind === "kind" ? `task type ${ref}` : kind === "workspace" ? "workspace default" : kind === "built-in" ? "built in" : `${kind} ${ref}`);

/** The one line for a ticket another flow applies to now. */
export const changedWords = ({ from, to, source }: FlowChanged): string => `keeps ${versionWords(from)}; ${versionWords(to)} applies now · ${sourceWords(source)}`;

/** What changed under whoever holds the ticket, a line each. */
export const noticeLines = ({ flowMoved, flowChanged, floorChanged }: Omit<TicketFlowRead, "stored" | "flow">): string[] => [
  ...(flowMoved ? [`${flowMoved.by} moved it ${flowMoved.from ? `from ${placeWords(flowMoved.from)} ` : ""}to ${placeWords(flowMoved.to)}`] : []),
  ...(flowChanged ? [changedWords(flowChanged)] : []),
  ...(floorChanged ? [`this workspace also asks for ${floorChanged.gates.map(({ label }) => label).join(", ")} here`] : []),
];

/** What the stage asks and how to leave it, for a reader who was told where the ticket is. */
export function stageLines({ stage }: TicketStage): string[] {
  const wide = Math.max(0, ...stage.outcomes.map(({ command }) => command.length)) + 2;
  return [
    ...lines("do", (stage.instructions ?? "").split("\n").filter((line) => line.trim())),
    ...lines("run", stage.command ? [stage.command] : []),
    ...lines("fix", stage.fix.map(({ note, number, reviewer, unanswered }) => (unanswered ? `Finding ${number} by ${reviewer}, which nobody has classified` : note ?? `Finding ${number}`))),
    ...lines("suggested", suggestions(stage)),
    ...lines("waits", stage.waitsOn ? [stage.waitsOn] : []),
    ...lines("to leave", stage.gates.map(({ label, state }) => `${MARK[state]} ${label}`)),
    ...lines("record", stage.outcomes.flatMap((outcome) => [`${outcome.command.padEnd(wide)}${goesWords(outcome)}`.trimEnd(), ...pathWords(outcome)])),
    ...lines("merging", stage.merge === "person" ? [] : [stage.merge === "not-here" ? "yours, but not at this stage" : "yours, once every gate here is met"]),
  ];
}

function goesWords({ to, pastCap }: StageOutcome): string {
  if (pastCap) return pastCap.waitsOn ? `is past the round cap, so it waits on ${pastCap.waitsOn}` : `goes to ${to!.name}, past the round cap`;
  return to ? `goes to ${to.name}` : "";
}

const pathWords = ({ paths }: StageOutcome): string[] =>
  (paths ?? []).map(({ to, when }) => `  ${to?.name ?? "nowhere"}${when.length ? ` when ${when.map((words) => words ?? "a condition this Staple cannot read holds").join(" and ")}` : " otherwise"}`);

/** Who the stage suggests, and how far from the work a reviewer has to be. */
function suggestions({ suggestedAgent, reviewers }: StageTold): string[] {
  if (suggestedAgent) return [`${suggestedAgent} (your call)`];
  const options = REVIEWER_INDEPENDENCE.type === "select" ? REVIEWER_INDEPENDENCE.options : [];
  return (reviewers ?? []).map(({ name, suggestedAgent: agent, independence }) =>
    [`${agent ?? name} (your call)`, options.find(({ value }) => value === independence && value !== "none")?.label.toLowerCase()].filter(Boolean).join(" · "));
}

const originWords = (source: FlowSource): string | null =>
  (source.kind === "built-in" ? null : source.kind === "kind" || source.kind === "workspace" ? sourceWords(source) : `set on ${source.ref}`);

/** All of it as text. */
export function blockText(block: TicketStage): string {
  const { flow, stage } = block;
  const origin = flow.source && originWords(flow.source);
  return [
    ...lines("flow", [`${versionWords(flow)}${origin ? ` · ${origin}` : ""}`]),
    ...lines("stage", [`${stage.name ?? stage.id} · round ${flow.round}${flow.cap === null ? "" : ` of ${flow.cap}`}`]),
    ...lines("note", noticeLines(block)),
    ...stageLines(block),
  ].join("\n");
}

/** {@link blockText} of a ticket by its id. Null on no flow, and where this computer cannot read the ticket's version. */
export function stageBlockText(store: WorkspaceStore, issueId: string): string | null {
  const block = stageBlock(store, issueId);
  return block?.stage.kind ? blockText(block) : null;
}
