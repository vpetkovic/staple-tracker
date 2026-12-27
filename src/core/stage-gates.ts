/**
 * Whether a ticket may leave the stage it is in: each gate of the stage, and each one the
 * workspace's floor adds, asked of what the tracker holds (`flows/gates.ts`).
 *
 * `evaluateStageGates` reads and never writes, waits for nothing and answers null for a ticket on no
 * flow. What it returns is the snapshot of the judgement: every gate with the facts it was judged
 * from, in one order, so the same records give the same bytes on every device and `judgeAgain` gives
 * the same verdicts from the snapshot alone. An outcome keeps it on its line of history, `gates`,
 * `reviewIds` and `evidenceIds` in the columns of those names, and nothing done to a record later
 * changes what was decided there.
 *
 * `checkStageGates` is the one that first loads what a gate would rather not guess: the revisions
 * of the ticket's sources and, given `operations`, its pull request.
 */
import { COORDINATION_FLOW_GATE_BLOCKS, evaluateCoordinationFlowGate, loadCoordinationFlowGates, type CoordinationFlowGateBlock } from "./coordination/flow-gates.js";
import { ticketCriteriaMarks } from "./criterion-marks.js";
import { floorGates } from "./flow-floor.js";
import { flowReviewRecords, stageStamp, type StoredRecord, type TicketRecord } from "./flow-evidence.js";
import { flowRecords, readFlowRow, stageHistory, ticketFlowState, versionEntityId, type FlowPayload, type TicketFlowState, type WithId } from "./flow-records.js";
import { filledFields, isLegible } from "./flows/fields.js";
import type { BuilderStamp, DeclaredFindings, GateAbout, GateEvaluator, GateEvidence, GateVerdict, PullRequestFact, ReviewerFact } from "./flows/gates.js";
import type { Fields, GateBlock, StageBlock } from "./flows/model.js";
import { evaluatorOf, flowBlock, outcomeChecks } from "./flows/registry.js";
import type { IntegrationOperations } from "./integrations/operations.js";
import { FLOWS_UNVERIFIED_SESSIONS } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { ticketBranches } from "./ticket-branch.js";
import { askedAtEntry, factsOf, flowRow, onFlow, readableFlow, sessionOf, type FlowRow } from "./ticket-flow.js";
import type { PersonDecision } from "./types.js";
import { sharedWorklog } from "./worklog-standing.js";

/** A copy of a pull request older than this is too old to go by. */
export const PULL_REQUEST_FRESH_MINUTES = 10;

/** One gate, what it was judged from, and the verdict. */
export interface GateResult extends GateVerdict {
  readonly gate: string;
  /** The workspace's floor asks for it. The version does not. */
  readonly floor?: true;
  /** The outcome being recorded asks it, not the stage. */
  readonly outcome?: true;
  /** Null for a gate this build cannot judge. */
  readonly facts: Readonly<Record<string, unknown>> | null;
}

export interface StageEvaluation extends GateAbout {
  readonly flowId: string;
  readonly versionId: string;
  readonly stage: string;
  readonly stateVersion: number;
  /** When the ticket entered the stage: reviews and checks count from here. */
  readonly since: string | null;
  /** What the conditions of an outcome are asked of. */
  readonly ticket: { readonly kind: string; readonly priority: string; readonly labels: readonly string[] };
  /** The labels it had as it entered the stage and has no more. Absent when it lost none. */
  readonly removedLabels?: readonly string[];
  /** Every gate is met. */
  readonly passed: boolean;
  readonly gates: readonly GateResult[];
  /** The records of this stage the gates could go by. */
  readonly reviewIds: readonly string[];
  readonly evidenceIds: readonly string[];
}

export interface EvaluateOptions {
  /** The person whose decision this is. Only a surface that has a `PersonDecision` names one. */
  readonly decision?: { readonly by: string; readonly person: PersonDecision };
  readonly now?: number;
  /** The kind of outcome being recorded, whose own checks are judged with the gates. */
  readonly outcome?: string;
}

/**
 * The gate judged of a stage this build cannot read, in place of what it cannot know: a version not
 * synced yet, a kind of stage or a setting of a newer Staple. Never met, so such a stage never passes.
 */
export const UNREAD_STAGE = "stage";

export function evaluateStageGates(store: WorkspaceStore, issueId: string, options: EvaluateOptions = {}): StageEvaluation | null {
  return store.readScope(() => {
    const row = flowRow(store.db, issueId);
    if (!onFlow(store, row)) return null;
    const at = ticketFlowState(store.db, row.id)!;
    const stage = stageIn(store, at.flowId!, at.flowVersionId!, at.flowStage!);
    const round = at.flowRound!;
    const history = stageHistory(store.db, row.id);
    const visit = visitOf(history, at);
    const records = flowReviewRecords(store.db, row.id);
    const here = <R extends Written>(all: readonly R[]): R[] => all.filter((each) => visit?.covers(each));
    const [reviews, checks] = [here(records.reviews), here(records.evidence)];

    const about = { ref: row.identifier, stageName: stage?.name ?? at.flowStage!, round };
    const unread = !stage ? "version" : isWhole(stage) ? null : "stage";
    const gates: GateResult[] = unread ? [judged(UNREAD_STAGE, { unread }, about)] : [];
    if (stage) {
      const evidence = evidenceOf(store, row, { stage, at: { flowId: at.flowId!, versionId: at.flowVersionId!, stage: stage.id, round }, history, visit, reviews, checks }, options);
      gates.push(
        ...stage.gates.map((gate) => ask(gate, evidence, about)),
        ...floorGates(store, stage).map((kind): GateResult => ({ ...ask({ kind, fields: {} }, evidence, about), floor: true })),
        ...(options.outcome === undefined ? [] : outcomeChecks(options.outcome, stage.kind, options.decision !== undefined))
          .map(({ id, evaluator }): GateResult => ({ ...judged(id, evaluator.read(evidence, {}) as Record<string, unknown>, about), outcome: true })),
      );
    }
    const { kind, priority, labels } = factsOf(row);
    const had = visit?.detail?.labels;
    const removed = Array.isArray(had) ? had.filter((label): label is string => typeof label === "string" && !labels.includes(label)) : [];
    return {
      ...about, flowId: at.flowId!, versionId: at.flowVersionId!, stage: at.flowStage!, stateVersion: at.flowStateVersion!, since: visit?.since ?? null,
      ticket: { kind, priority, labels: [...labels].sort() }, ...(removed.length ? { removedLabels: removed } : {}),
      passed: gates.every(({ state }) => state === "met"), gates,
      reviewIds: reviews.map(({ id }) => id), evidenceIds: checks.map(({ id }) => id),
    };
  });
}

/** Undefined when this device does not hold the version, or cannot read it, or it has no such stage. */
function stageIn(store: WorkspaceStore, flowId: string, versionId: string, stage: string): StageBlock | undefined {
  return readableFlow(readFlowRow(store.db, "flowVersion", versionEntityId(flowId, versionId))?.stored ?? "")?.stages.find(({ id }) => id === stage);
}

/** Whether this build knows the kind of stage and what all of its settings mean. */
export function isWhole(stage: StageBlock): boolean {
  const definition = stage.unknown ? undefined : flowBlock("stage", stage.kind);
  return !stage.unknown && !!definition && Object.keys(stage.extra ?? {}).length === 0 && isLegible(definition.fields, stage.fields);
}

type Line = WithId<FlowPayload<"flowStage">>;
type Written = Pick<TicketRecord, "source" | "at" | "stage" | "round">;

interface Visit {
  readonly since: string;
  readonly detail: Line["detail"];
  readonly covers: (record: Written) => boolean;
}

/** A line that brought the ticket to a stage. A refusal names where it would have gone. */
const arrives = (line: Line): boolean => line.kind === "enter" || (line.toStage !== null && line.kind !== "refused");
/** Moved to another version that has the stage too, a ticket never left it. */
const stays = (line: Line): boolean => line.kind === "move" && line.stage === line.toStage;

/**
 * The ticket's time at the stage it is in: since when, what was fixed as it came, and which records
 * are of it. A record says its stage and round itself, so the clocks of two devices are compared only
 * where the ticket left the stage and came back within the round, and for a comment, which says
 * neither. Null while a line of its history has not reached this device: the line of every change of
 * place carries the `stateVersion` it made.
 */
function visitOf(history: readonly Line[], { flowStage: stage, flowRound: round, flowStateVersion }: TicketFlowState): Visit | null {
  const arrivals = history.filter(arrives);
  // Two devices can each have taken it somewhere from the same place: the line that led here is the one.
  const here = arrivals.filter((line) => (line.toStage ?? line.stage) === stage);
  const last = here.at(-1);
  if (!last || last.stateVersion < arrivals.at(-1)!.stateVersion || history.at(-1)!.stateVersion < flowStateVersion!) return null;
  const entry = here.filter((line) => !stays(line)).at(-1) ?? last;
  const left = arrivals.some((line) => line.kind !== "enter" && line !== entry && line.stage === stage && line.toStage !== stage && line.round === round);
  return {
    since: entry.at, detail: last.detail,
    covers: (record) => (record.source === "comment" ? record.at >= entry.at : record.stage === stage && record.round === round && (!left || record.at >= entry.at)),
  };
}

/** A gate's evaluator with its settings, or null where this build does not know the gate, or what all of its settings mean. */
export function readGate(gate: GateBlock): { readonly evaluator: GateEvaluator; readonly settings: Fields } | null {
  const definition = gate.unknown ? undefined : flowBlock("gate", gate.kind);
  if (gate.unknown || !definition || Object.keys(gate.extra ?? {}).length || !isLegible(definition.fields, gate.fields)) return null;
  return { evaluator: definition.evaluator, settings: filledFields(definition.fields, gate.fields) };
}

function ask(gate: GateBlock, evidence: GateEvidence, about: GateAbout): GateResult {
  const read = readGate(gate);
  return judged(gate.kind, read ? read.evaluator.read(evidence, read.settings) as Record<string, unknown> : null, about);
}

const judged = (gate: string, facts: GateResult["facts"], about: GateAbout): GateResult => ({ gate, facts, ...judge(gate, facts, about) });

/** The verdict facts give. Of a gate this build cannot read there are none, and the message says so. */
export function judge(gate: string, facts: GateResult["facts"], about: GateAbout): GateVerdict {
  if (gate === UNREAD_STAGE) {
    return { state: "unverifiable", message: facts?.unread === "version"
      ? `The version of the flow ${about.ref} is on has not synced to this computer, or a newer Staple wrote it. Sync, or update Staple.`
      : `This Staple cannot read all that ${about.stageName} asks for. Update Staple.` };
  }
  const evaluator = evaluatorOf(gate);
  if (!evaluator || facts === null) return { state: "unverifiable", message: `This Staple does not know the gate ${gate} as the flow has it. Update Staple.` };
  return evaluator.judge(facts as never, about);
}

/** The verdicts of a judgement, from the snapshot it left. */
export const judgeAgain = ({ gates, ...about }: GateAbout & Pick<StageEvaluation, "gates">): Array<{ readonly gate: string } & GateVerdict> =>
  gates.map(({ gate, facts }) => ({ gate, ...judge(gate, facts, about) }));

/**
 * `evaluateStageGates` once what it reads is loaded. With `operations`, as when an outcome is
 * recorded, a pull request that does not open its gates from the copy here is read again, once, and
 * so is one an outcome says is merged. A
 * provider that is not connected, or does not answer, leaves the copy to speak for itself.
 */
export async function checkStageGates(store: WorkspaceStore, issueId: string, options: EvaluateOptions & { readonly operations?: Pick<IntegrationOperations, "discover"> } = {}): Promise<StageEvaluation | null> {
  const { operations, ...rest } = options;
  const row = flowRow(store.db, issueId);
  if (!onFlow(store, row)) return null;
  const at = ticketFlowState(store.db, row.id)!;
  const stage = stageIn(store, at.flowId!, at.flowVersionId!, at.flowStage!);
  const asked = stage ? [...stage.gates.map(({ kind }) => kind), ...floorGates(store, stage)] : [];
  if (asked.some((kind) => (COORDINATION_FLOW_GATE_BLOCKS as readonly string[]).includes(kind))) await loadCoordinationFlowGates(store, issueId);
  const evaluation = evaluateStageGates(store, issueId, rest);
  const waiting = evaluation?.gates.some(({ gate, state }) => gate === "pull-request-merged" || (state !== "met" && (gate === "pr-linked" || gate === "checks-passing")));
  if (!operations || !waiting) return evaluation;
  await operations.discover({ ref: evaluation!.ref }).catch(() => undefined);
  return evaluateStageGates(store, issueId, rest);
}

// ------------------------------------------------------------------- the evidence

interface Context {
  readonly stage: StageBlock;
  readonly at: At;
  readonly history: readonly Line[];
  readonly visit: Visit | null;
  readonly reviews: ReturnType<typeof flowReviewRecords>["reviews"];
  readonly checks: ReturnType<typeof flowReviewRecords>["evidence"];
}

function evidenceOf(store: WorkspaceStore, row: FlowRow, { stage, at, history, visit, reviews, checks }: Context, { decision, now = Date.now() }: EvaluateOptions): GateEvidence {
  // Fixed as the ticket entered. Undefined on an entry written before they were.
  const asked = visit?.detail?.reviewers as ReviewerFact[] | null | undefined;
  const complete = completer(history, flowRecords(store.db, row.id));
  const definition = stage.unknown ? undefined : flowBlock("stage", stage.kind);
  return {
    settings: stage.unknown || !definition ? {} : filledFields(definition.fields, stage.fields),
    synced: () => visit !== null,
    worklog: () => sharedWorklog(store, row.id),
    branch: () => ticketBranches(store, [row.id]).get(row.id)?.name ?? null,
    documentWrittenAt: (key) => {
      if (!store.listDocuments(row.id).some((document) => document.key === key)) return null;
      const { body, createdAt } = store.getDocument(row.id, key);
      return body.trim() === "" ? null : createdAt;
    },
    reviews: () => reviews.map((review) => {
      const [{ sharedSession, process, provider }, another] = complete(review) as [BuilderStamp, BuilderStamp?];
      return another ? review : { ...review, sharedSession, process, provider };
    }),
    checks: () => checks,
    declaredFindings: () => declaredFindings(store, row.id),
    reviewers: () => (asked === undefined ? askedAtEntry(stage, factsOf(row)).reviewers ?? null : asked),
    builders: () => buildersOf(store, row, history, at, complete),
    unverifiedSessions: () => store.getSetting(FLOWS_UNVERIFIED_SESSIONS) as "refuse" | "allow",
    pullRequests: () => pullRequests(store, row.id, now),
    criteria: () => ticketCriteriaMarks(store, row.id),
    decidedBy: () => decision?.by ?? null,
    coordination: (gate) => {
      const { passed, reason, blocking, notes } = evaluateCoordinationFlowGate(store, row.id, gate as CoordinationFlowGateBlock);
      return { passed, reason, blocking: blocking.map(({ ref, state }) => ({ ref, state })), notes };
    },
  };
}

type At = Pick<Line, "flowId" | "versionId" | "stage" | "round">;
const placeKey = ({ flowId, versionId, stage, round }: At): string => JSON.stringify([flowId, versionId, stage, round]);

/** One time the ticket was at a stage, and who had it there. */
interface Stay {
  /** Whether the stage's work is what a review is of. */
  readonly work: boolean;
  /** The places its records name: a move to a version that has the stage too is a second one. */
  readonly places: Set<string>;
  readonly holders: Set<string>;
  readonly worked: Set<string>;
  /** Lines that only say who had it: a claim that ended, or somebody else's status or move. */
  readonly had: Array<{ readonly holder: string; readonly stamp: BuilderStamp; readonly brought: boolean }>;
}

const lineStamp = (line: Line): BuilderStamp => ({ ...stageStamp(line), provider: typeof line.detail?.provider === "string" ? line.detail.provider : null });
const recordStamp = ({ session, provider, data }: Pick<StoredRecord, "session" | "provider" | "data">): BuilderStamp =>
  ({ session, sharedSession: data.sharedSession === true, process: data.process ?? null, provider });

/**
 * Who did the work a review is of: the stamp of every session that worked the ticket where an agent
 * builds or checks, in any round. A claim there, an outcome tried or taken, a status its holder wrote and
 * the holder's records are work. A line that only says who had the ticket counts too, but not for one
 * who brought it along from another stage, such as the review that sent it back, and did none of
 * those. Null when a line is of a version or a stage this build cannot read: whether it was work
 * cannot be told.
 */
function buildersOf(store: WorkspaceStore, row: FlowRow, history: readonly Line[], now: At, complete: Completer): BuilderStamp[] | null {
  const read = new Map<string, StageBlock | undefined>();
  const isWork = ({ flowId, versionId }: At, stage: string): boolean | null => {
    const key = JSON.stringify([flowId, versionId, stage]);
    if (!read.has(key)) read.set(key, stageIn(store, flowId, versionId, stage));
    const found = read.get(key);
    return !found || found.unknown || !flowBlock("stage", found.kind) ? null : found.kind === "agent" || found.kind === "check";
  };
  const stamps: BuilderStamp[] = [];
  const visits: Stay[] = [];
  const begin = (work: boolean): Stay => {
    const stay: Stay = { work, places: new Set(), holders: new Set(), worked: new Set(), had: [] };
    visits.push(stay);
    return stay;
  };

  let stay: Stay | undefined;
  let held: { readonly by: string; readonly since: Stay } | null = null;
  for (const line of history) {
    // A move is written at the version it goes to, and names the place it leaves; null on no flow, where any work was the build.
    const left = line.kind === "move" ? line.detail?.from as Omit<At, "round"> | null : line;
    const work = left ? isWork({ ...left, round: line.round }, left.stage) : true;
    if (work === null) return null;
    stay ??= begin(work);
    if (left) stay.places.add(placeKey({ ...left, round: line.round }));

    const holder = line.detail?.holder as string | null | undefined;
    const claims = line.kind === "claim" || (line.kind === "enter" && line.detail?.to === undefined);
    const own = claims || ["outcome", "refused", "cap"].includes(line.kind) || (line.kind === "override" && holder === line.actor);
    if (claims) held = { by: line.actor, since: stay };
    if (own && line.detail?.person === undefined) {
      const stamp = lineStamp(line);
      stay.holders.add(line.actor);
      stay.worked.add(line.actor);
      // A run claims before the session that does the work begins. The attempt names it once it has.
      if (stay.work) stamps.push(claims && stamp.session === null ? { ...stamp, session: sessionOf(store.db, row.id, line.actor, line.at) } : stamp);
    } else if (holder) {
      stay.holders.add(holder);
      stay.had.push({ holder, stamp: lineStamp(line), brought: held?.by === holder && held.since !== stay });
    } else if (line.kind === "enter" && stay.work && line.session !== null) {
      // Started by a status alone, for the one it was assigned to.
      stamps.push(lineStamp(line));
    }
    if (line.kind === "release" || (line.kind === "override" && line.detail?.toCategory !== "active")) held = null;
    if (arrives(line) && line.kind !== "enter" && !stays(line)) {
      const next = isWork(line, line.toStage!);
      if (next === null) return null;
      stay = begin(next);
      if (held) stay.holders.add(held.by);
    }
  }
  stay?.places.add(placeKey(now));

  const records = flowRecords(store.db, row.id);
  for (const { places, holders, worked, had } of visits.filter(({ work }) => work)) {
    for (const record of records) {
      if (record.stage === null || !holders.has(record.actor) || !places.has(placeKey(record as At))) continue;
      worked.add(record.actor);
      stamps.push(recordStamp(record));
    }
    for (const { holder, stamp, brought } of had) {
      const says = stamp.session !== null || stamp.process !== null;
      if (worked.has(holder) ? says : !brought) stamps.push(stamp);
    }
  }
  return [...new Map(stamps.flatMap(complete).map((stamp) => [JSON.stringify(stamp), stamp])).values()];
}

type Completer = (stamp: BuilderStamp) => BuilderStamp[];

/** What a stamp leaves out, from the other lines and records of its session: once for each program the session ran under. */
function completer(history: readonly Line[], records: readonly StoredRecord[]): Completer {
  const all = [...history.map(lineStamp), ...records.map(recordStamp)];
  return ({ session, sharedSession, process, provider }) => {
    const same = session === null ? [] : all.filter((each) => each.session === session);
    const from = provider ?? same.find((each) => each.provider !== null)?.provider ?? null;
    const programs = process === null ? same.filter((each) => each.process !== null) : [];
    return programs.length ? programs.map((each) => ({ session, sharedSession: each.sharedSession, process: each.process, provider: from })) : [{ session, sharedSession, process, provider: from }];
  };
}

function declaredFindings(store: WorkspaceStore, issueId: string): DeclaredFindings[] {
  const { reviews, findings } = flowReviewRecords(store.db, issueId);
  const blockers = new Set(store.blockersOf(issueId).map(({ identifier }) => identifier));
  return reviews.filter((review) => (review.findings ?? 0) > 0).map((review) => {
    const newest = new Map(findings.filter((finding) => finding.reviewId === review.id).map((finding) => [finding.number!, finding]));
    return {
      review: review.id, findings: review.findings!,
      answers: [...newest.values()].sort((a, b) => a.number! - b.number!)
        .map(({ id, number, disposition, ticket }) => ({ id, number: number!, disposition: disposition!, ticket, blocks: ticket !== null && blockers.has(ticket) })),
    };
  });
}

function pullRequests(store: WorkspaceStore, issueId: string, now: number): PullRequestFact[] {
  const links = store.externalLinks();
  return (links.pullRequests([issueId]).get(issueId) ?? [])
    .sort((a, b) => (a.linkedAt === b.linkedAt ? (a.key < b.key ? -1 : 1) : a.linkedAt < b.linkedAt ? -1 : 1))
    .map(({ resourceId, key, url, state, checks, fetchedAt }) => {
      const head = links.resource(resourceId).pullRequest;
      const minutes = fetchedAt === null ? 0 : Math.floor((now - Date.parse(fetchedAt)) / 60_000);
      // The head of a merged one moves no more: checks that ended stay as they were read.
      const settled = state === "merged" && (checks?.state === "passing" || checks?.state === "failing");
      return {
        key, url, state, branch: head?.headBranch ?? null, headSha: head?.headSha ?? null, checks: checks && { state: checks.state, failing: checks.failing }, noChecks: checks ? null : head?.noChecks ?? null,
        fetchedAt, staleMinutes: !settled && minutes >= PULL_REQUEST_FRESH_MINUTES ? minutes : null,
      };
    });
}
