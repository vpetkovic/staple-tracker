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
import { checkCoordinationFlowGates, COORDINATION_FLOW_GATE_BLOCKS, evaluateCoordinationFlowGate, type CoordinationFlowGateBlock } from "./coordination/flow-gates.js";
import { ticketCriteriaMarks } from "./criterion-marks.js";
import { floorGates } from "./flow-floor.js";
import { flowReviewRecords, stageStamp } from "./flow-evidence.js";
import { flowRecords, flowVersions, stageHistory, ticketFlowState, type FlowPayload, type WithId } from "./flow-records.js";
import { filledFields, undescribed } from "./flows/fields.js";
import type { BuilderStamp, DeclaredFindings, GateAbout, GateEvidence, GateVerdict, PullRequestFact, ReviewerFact } from "./flows/gates.js";
import type { Flow, GateBlock, StageBlock } from "./flows/model.js";
import { flowBlock } from "./flows/registry.js";
import type { IntegrationOperations } from "./integrations/operations.js";
import { FLOWS_UNVERIFIED_SESSIONS } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { ticketBranches } from "./ticket-branch.js";
import { askedAtEntry, factsOf, flowRow, onFlow, readableFlow, sessionOf, type FlowRow } from "./ticket-flow.js";
import { StapleError, type PersonDecision } from "./types.js";
import { holderWorklog } from "./worklog-standing.js";

/** A copy of a pull request older than this is too old to go by. */
export const PULL_REQUEST_FRESH_MINUTES = 10;

/** One gate, what it was judged from, and the verdict. */
export interface GateResult extends GateVerdict {
  readonly gate: string;
  /** The workspace's floor asks for it. The version does not. */
  readonly floor?: true;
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
}

export function evaluateStageGates(store: WorkspaceStore, issueId: string, options: EvaluateOptions = {}): StageEvaluation | null {
  return store.readScope(() => {
    const row = flowRow(store.db, issueId);
    if (!onFlow(row)) return null;
    const at = ticketFlowState(store.db, row.id)!;
    const flow = readableFlow(flowVersions(store.db, at.flowId!).find(({ versionId }) => versionId === at.flowVersionId)?.stored ?? "");
    const stage = flow?.stages.find(({ id }) => id === at.flowStage);
    if (!flow || !stage) {
      throw new StapleError("unavailable", `This computer cannot read the version of the flow ${row.identifier} is on. Sync, or update Staple, and try again.`, { ref: row.identifier, flowId: at.flowId, versionId: at.flowVersionId });
    }
    const round = at.flowRound!;
    const history = stageHistory(store.db, row.id);
    // A refusal names where it would have gone. Every other line with a `toStage` went there.
    const entry = history.filter((line) => line.kind === "enter" || (line.toStage !== null && line.kind !== "refused")).at(-1);
    const records = flowReviewRecords(store.db, row.id, entry?.at);
    const here = <R extends { source: string; stage: string | null; round: number | null }>(all: readonly R[]): R[] =>
      entry ? all.filter((each) => each.source === "comment" || (each.stage === stage.id && each.round === round)) : [];
    const [reviews, checks] = [here(records.reviews), here(records.evidence)];

    const about = { ref: row.identifier, stageName: stage.name, round };
    const evidence = evidenceOf(store, row, { flow, stage, round, history, asked: entry?.detail?.reviewers as ReviewerFact[] | null | undefined, reviews, checks }, options);
    const gates = [
      ...stage.gates.map((gate) => ask(gate, evidence, about)),
      ...floorGates(store, stage).map((kind): GateResult => ({ ...ask({ kind, fields: {} }, evidence, about), floor: true })),
    ];
    const { kind, priority, labels } = factsOf(row);
    return {
      ...about, flowId: at.flowId!, versionId: at.flowVersionId!, stage: stage.id, stateVersion: at.flowStateVersion!, since: entry?.at ?? null,
      ticket: { kind, priority, labels: [...labels].sort() },
      passed: gates.every(({ state }) => state === "met"), gates,
      reviewIds: reviews.map(({ id }) => id), evidenceIds: checks.map(({ id }) => id),
    };
  });
}

function ask(gate: GateBlock, evidence: GateEvidence, about: GateAbout): GateResult {
  const definition = gate.unknown ? undefined : flowBlock("gate", gate.kind);
  if (gate.unknown || !definition || undescribed(definition.fields, gate.fields).length || Object.keys(gate.extra ?? {}).length) {
    return { gate: gate.kind, facts: null, ...judge(gate.kind, null, about) };
  }
  const facts = definition.evaluator.read(evidence, filledFields(definition.fields, gate.fields)) as Record<string, unknown>;
  return { gate: gate.kind, facts, ...judge(gate.kind, facts, about) };
}

function judge(gate: string, facts: Readonly<Record<string, unknown>> | null, about: GateAbout): GateVerdict {
  const evaluator = flowBlock("gate", gate)?.evaluator;
  if (!evaluator || facts === null) return { state: "unverifiable", message: `This Staple does not know the gate ${gate} as the flow has it. Update Staple.` };
  return evaluator.judge(facts as never, about);
}

/** The verdicts of a judgement, from the snapshot it left. */
export const judgeAgain = ({ gates, ...about }: GateAbout & Pick<StageEvaluation, "gates">): Array<{ readonly gate: string } & GateVerdict> =>
  gates.map(({ gate, facts }) => ({ gate, ...judge(gate, facts, about) }));

/**
 * `evaluateStageGates` once what it reads is loaded. With `operations`, as when an outcome is
 * recorded, a pull request that does not open its gates from the copy here is read again, once. A
 * provider that is not connected, or does not answer, leaves the copy to speak for itself.
 */
export async function checkStageGates(store: WorkspaceStore, issueId: string, options: EvaluateOptions & { readonly operations?: Pick<IntegrationOperations, "discover"> } = {}): Promise<StageEvaluation | null> {
  const { operations, ...rest } = options;
  const first = evaluateStageGates(store, issueId, rest);
  if (!first) return null;
  const sources = COORDINATION_FLOW_GATE_BLOCKS.filter((block) => first.gates.some(({ gate }) => gate === block));
  if (sources.length) await checkCoordinationFlowGates(store, issueId, sources);
  const waiting = first.gates.some(({ gate, state }) => state !== "met" && (gate === "pr-linked" || gate === "checks-passing"));
  if (operations && waiting) await operations.discover({ ref: first.ref }).catch(() => undefined);
  return evaluateStageGates(store, issueId, rest);
}

// ------------------------------------------------------------------- the evidence

type Line = WithId<FlowPayload<"flowStage">>;
interface Place {
  readonly flow: Flow;
  readonly stage: StageBlock;
  readonly round: number;
  readonly history: readonly Line[];
  /** The reviewers fixed as the ticket entered. Undefined on an entry written before they were. */
  readonly asked: readonly ReviewerFact[] | null | undefined;
  readonly reviews: ReturnType<typeof flowReviewRecords>["reviews"];
  readonly checks: ReturnType<typeof flowReviewRecords>["evidence"];
}

function evidenceOf(store: WorkspaceStore, row: FlowRow, { flow, stage, round, history, asked, reviews, checks }: Place, { decision, now = Date.now() }: EvaluateOptions): GateEvidence {
  const { db } = store;
  const definition = stage.unknown ? undefined : flowBlock("stage", stage.kind);
  return {
    settings: stage.unknown || !definition ? {} : filledFields(definition.fields, stage.fields),
    worklog: () => {
      const standing = holderWorklog(store, row.id, row.checkout_agent);
      return standing && { state: standing.state, writtenAt: standing.writtenAt };
    },
    branch: () => ticketBranches(store, [row.id]).get(row.id)?.name ?? null,
    documentWrittenAt: (key) => {
      if (!store.listDocuments(row.id).some((document) => document.key === key)) return null;
      const { body, createdAt } = store.getDocument(row.id, key);
      return body.trim() === "" ? null : createdAt;
    },
    reviews: () => reviews,
    checks: () => checks,
    declaredFindings: () => declaredFindings(store, row.id),
    reviewers: () => (asked === undefined ? askedAtEntry(stage, factsOf(row)).reviewers ?? null : asked),
    builders: () => builders(store, row.id, flow, history, round),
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

/**
 * Who did the work this round: everyone who held the ticket at a stage where an agent works, by the
 * lines and the records they wrote there. A round that never went back to one (a person's note
 * answered in review) is judged by the last one that did.
 */
function builders(store: WorkspaceStore, issueId: string, flow: Flow, history: readonly Line[], current: number): BuilderStamp[] {
  const working = new Set(flow.stages.flatMap((stage) => (stage.kind === "agent" && !stage.unknown ? [stage.id] : [])));
  const lines = history.filter((line) => working.has(line.stage) && ["enter", "outcome", "refused", "release"].includes(line.kind));
  const holder = (line: Line) => (line.kind === "release" ? line.detail?.holder : line.actor);
  const records = flowRecords(store.db, issueId).filter((record) => record.stage !== null && working.has(record.stage));
  for (let round = current; round > 0; round -= 1) {
    const own = lines.filter((line) => line.round === round);
    const holders = new Set(own.map(holder));
    const stamps: BuilderStamp[] = [
      ...own.map((line) => {
        const stamp = stageStamp(line);
        // A claim a run made for the session it started: the attempt names the session once it is known.
        const session = stamp.session ?? (line.kind === "enter" ? sessionOf(store.db, issueId, line.actor, line.at) : null);
        return { ...stamp, session, provider: typeof line.detail?.provider === "string" ? line.detail.provider : null };
      }),
      ...records.filter((record) => record.round === round && holders.has(record.actor))
        .map(({ session, provider, data }) => ({ session, sharedSession: data.sharedSession === true, process: data.process ?? null, provider })),
    ];
    // A stamp that knows only its session says nothing one that also knows its program does not.
    const known = stamps.filter((one) => one.process !== null || !stamps.some((other) => other.process !== null && other.session === one.session && one.session !== null));
    if (known.length) return [...new Map(known.map((stamp) => [JSON.stringify(stamp), stamp])).values()];
  }
  return [];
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
      return {
        key, url, state, branch: head?.headBranch ?? null, headSha: head?.headSha ?? null, checks: checks && { state: checks.state, failing: checks.failing },
        fetchedAt, staleMinutes: minutes >= PULL_REQUEST_FRESH_MINUTES ? minutes : null,
      };
    });
}
