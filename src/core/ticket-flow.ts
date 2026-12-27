/**
 * A ticket on a flow: how it gets on one, what else happens to it there, and how it reads.
 *
 * - **Its first start puts it on**, whoever starts it and however: a claim, or a status in the active
 *   or the review category. It pins the version in effect and enters that version's first stage. A
 *   ticket that follows Staple's own flow is on none, and writes nothing. Neither does one that was
 *   ever started before a flow applied: a person moves that one (`flow-moves.ts`). One whose first
 *   stage waits on a person is in review there at once, and whoever claimed it holds it no more.
 * - **Nothing but an outcome or a person's move changes its place**, and a reopen, which takes a
 *   finished ticket back to work. A release, a steal, a block, a cancel, a new parent or another task
 *   type leaves the version, the stage and the round as they were. A claim, one that ends and a status
 *   written past the flow are one line of history each, with the session of whoever held the ticket:
 *   who did the work is read from them.
 * - **The tickets under it do not give it its status**, and it takes no parent gate.
 *
 * The store calls the first half inside the mutation it describes; the reads are the second half.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import { floorGates } from "./flow-floor.js";
import { flowRecords, flowVersions, stageHistory, ticketFlowState, type FlowPayload, type TicketFlowState, type WithId } from "./flow-records.js";
import { BUILT_IN_FLOW, resolveFlow, type FlowSource, type ResolvedFlow } from "./flow-resolution.js";
import { addStageEntry, setTicketFlow } from "./flow-store.js";
import { conditionTest, testHolds, type TicketFacts } from "./flows/conditions.js";
import { fieldValue, filledFields, hasFieldType } from "./flows/fields.js";
import type { ReviewerFact } from "./flows/gates.js";
import type { ConditionBlock, Flow, ListItem, StageBlock } from "./flows/model.js";
import { flowBlock, FLOW_FIELDS } from "./flows/registry.js";
import { FlowFormatError, parseFlow } from "./flows/stored-form.js";
import { pathTests, stageRole } from "./flows/validate.js";
import type { SessionStamp } from "./session-identity.js";
import type { WorkspaceStore } from "./store.js";
import { attemptsOfIssue, laneOf, latestSessionOf, transitionsOf } from "./telemetry/attempt-records.js";
import { StapleError, type PersonDecision } from "./types.js";
import { isHidden } from "./visibility.js";

/** The columns of an issue's row this file reads. */
export interface FlowRow {
  readonly id: string;
  readonly identifier: string;
  readonly kind: string;
  readonly priority: string;
  readonly labels: string;
  readonly status: string;
  readonly checkout_agent: string | null;
  readonly assignee: string | null;
  readonly started_at: string | null;
  readonly flow_id?: string | null;
  readonly voided_at?: string | null;
}
/** What a line of history needs of the row. */
type LineRow = Omit<FlowRow, "priority" | "labels">;

/**
 * On a flow, and shown: a voided ticket's place and history are hidden with it, and one somebody
 * claimed while another device voided it is in sight (`visibility.ts`). Everything here starts with
 * this, so a ticket on no flow costs no read.
 */
export function onFlow(store: WorkspaceStore, row: LineRow): boolean {
  if (!row.flow_id || !row.voided_at) return !!row.flow_id;
  const voided = { at: row.voided_at, by: null, reason: null, root: row.id };
  return !isHidden({ kind: row.kind, voided, checkoutAgent: row.checkout_agent }, store.categoryOf(row.status));
}

export function flowRow(db: DatabaseSync, issueId: string): FlowRow {
  return stmt(db, "SELECT * FROM issues WHERE id = ?").get(issueId) as unknown as FlowRow;
}

// -------------------------------------------------------------- what the store calls

export const factsOf = ({ kind, priority, labels }: FlowRow): TicketFacts => ({ kind, priority, labels: JSON.parse(labels) as string[] });

/**
 * What is fixed as a ticket enters a stage, on the line of its history that brought it there: its
 * labels, which tell the ones taken off it since, and the reviewers whose conditions it met then.
 * Null: this build cannot read which. A condition it cannot judge leaves its reviewer asked for.
 * Neither is there for a ticket without labels, or a stage that names no reviewers.
 */
export function askedAtEntry(stage: StageBlock | undefined, ticket: TicketFacts): { labels?: string[]; reviewers?: ReviewerFact[] | null } {
  return { ...(ticket.labels.length ? { labels: [...ticket.labels].sort() } : {}), ...reviewersAsked(stage, ticket) };
}

function reviewersAsked(stage: StageBlock | undefined, ticket: TicketFacts): { reviewers?: ReviewerFact[] | null } {
  const list = stage && !stage.unknown ? flowBlock("stage", stage.kind)?.fields.find((field) => field.key === "reviewers") : undefined;
  if (!stage || stage.unknown || list?.type !== "list") return {};
  const items = fieldValue(list, stage.fields);
  if (!hasFieldType(list, items)) return { reviewers: null };
  const asked = (items as readonly ListItem[]).map(({ id, fields }) => ({ id, ...filledFields(list.fields, fields) }) as unknown as ReviewerFact & { when: readonly ConditionBlock[] });
  return {
    reviewers: asked.filter(({ when }) => !Array.isArray(when) || when.map(conditionTest).every((test) => test === null || testHolds(test, ticket)))
      .map(({ id, name, independence }) => ({ id, name: String(name), independence: String(independence) })),
  };
}

const starts = (store: WorkspaceStore, status: string): boolean => ["active", "review"].includes(store.categoryOf(status)!);

/**
 * Whether anyone ever started the ticket. Going straight to review stamps no `started_at`, so that
 * is read off the ticket's status now and the ones its timeline names.
 */
export function everStarted(store: WorkspaceStore, row: Pick<FlowRow, "id" | "status" | "started_at">): boolean {
  if (row.started_at || starts(store, row.status)) return true;
  const review = store.getStatuses().filter(({ category }) => category === "review").map(({ id }) => id);
  return stmt(store.db, `SELECT 1 FROM events WHERE issue_id = ? AND kind IN ('status_changed', 'issue_created')
      AND COALESCE(json_extract(payload, '$.to'), json_extract(payload, '$.status')) IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .get(row.id, JSON.stringify(review)) !== undefined;
}

/**
 * Call it before a write that leaves the ticket in `to`; null for one that is not being created. What
 * it returns puts the ticket on its flow once the write is made, when that was its first start, and
 * says whether it did. `stamp`: what the program of a claim says of its session, asked for only then.
 */
export function watchStart(store: WorkspaceStore, before: FlowRow | null, to: string): (issueId: string, actor: string | null, stamp?: () => SessionStamp) => boolean {
  if (!starts(store, to) || before?.flow_id || (before && everStarted(store, before))) return () => false;
  return (issueId, actor, stamp) => enter(store, flowRow(store.db, issueId), actor, before?.status ?? null, stamp);
}

function enter(store: WorkspaceStore, row: FlowRow, actor: string | null, from: string | null, stamp?: () => SessionStamp): boolean {
  const { flow } = resolveFlow(store, row.id);
  if (!flow || flow.flowId === BUILT_IN_FLOW.flowId) return false;
  const text = readableFlow(flow.stored);
  const stage = firstStage(text, factsOf(row));
  if (stage === null) {
    throw new StapleError("conflict", `A newer Staple published ${flow.name ?? "the flow"} v${flow.number}, which ${row.identifier} follows, and this one cannot read where it starts. Update Staple to start it, or pick a different task.`, { flowId: flow.flowId, versionId: flow.versionId });
  }
  const person = text?.stages.find(({ id }) => id === stage)?.kind === "person" && store.categoryOf(row.status) !== "review";
  const status = person ? store.updateIssue(row.id, { status: store.primaryStatusFor("review") }, actor, undefined, { flowOutcome: true }).status : row.status;
  const held = ticketFlowState(store.db, row.id)!;
  setTicketFlow(store, row.id, { flowId: flow.flowId, flowVersionId: flow.versionId, flowStage: stage, flowRound: 1, flowCapExtra: null }, held.flowStateVersion, actor ?? "unknown");
  const said = stamp?.();
  const detail = {
    ...(row.checkout_agent === null ? { from, to: status } : {}), ...(said ? stampDetail(said) : {}),
    ...askedAtEntry(text?.stages.find(({ id }) => id === stage), factsOf(row)),
  };
  addLine(store, row.id, "enter", actor, row.checkout_agent ?? row.assignee, Object.keys(detail).length ? detail : null, said?.session ? { session: said.session } : {});
  return true;
}

/** Where a started ticket goes: the first path out of the start that it meets. Null when this build cannot tell. */
function firstStage(flow: Flow | null, ticket: TicketFacts): string | null {
  // A text of a newer schema has no stage this build knows the role of.
  const start = flow?.stages.find((stage) => stageRole(stage) === "entry");
  for (const path of start?.outcomes ?? []) {
    const tests = pathTests(path);
    if (tests.includes(null)) return null;
    if (tests.every((test) => testHolds(test!, ticket))) return path.to;
  }
  return null;
}

/** What a line says of the session it is about, beside its `session` (`stageStamp`). */
export const stampDetail = ({ process, sharedSession, provider, run }: Omit<SessionStamp, "session" | "model">) => ({ process, sharedSession, provider, ...(run ? { run } : {}) });

/** The claim on a ticket ended with no outcome recorded: `actor` released it, or took it over. With no claim to end, a status was written. */
export function noteRelease(store: WorkspaceStore, before: LineRow, to: string, actor: string | null): void {
  if (before.checkout_agent === null) return noteStatusWrite(store, before, to, actor);
  if (onFlow(store, before)) addHeldLine(store, before, "release", actor, { from: before.status, to });
}

/** What a surface knows of who wrote a status: that it was a person's decision, or what an agent's program says of its session. */
export interface StatusWriter {
  readonly person?: PersonDecision;
  readonly stamp?: () => SessionStamp;
}

/**
 * A status written with no outcome behind it. The holder putting its ticket back, or setting it
 * aside, is giving up the claim; anything else is somebody deciding past the flow, a `person` where
 * the surface says so. One that reopens a finished ticket takes it back into the flow, and is a line
 * of whoever reopened it: nobody held the ticket.
 */
export function noteStatusWrite(store: WorkspaceStore, before: LineRow, to: string, actor: string | null, { person, stamp }: StatusWriter = {}): void {
  if (!onFlow(store, before)) return;
  const toCategory = store.categoryOf(to);
  const holder = before.checkout_agent;
  if (holder !== null && actor === holder && ["ready", "unstarted", "blocked", "gated"].includes(toCategory!)) return noteRelease(store, before, to, actor);
  const back = store.isResolvedStatus(before.status) && !store.isResolvedStatus(to) ? stageToReopen(store, before.id, toCategory === "review") : null;
  if (back) {
    const { flowStateVersion, ...held } = ticketFlowState(store.db, before.id)!;
    setTicketFlow(store, before.id, { ...held, flowStage: back.to.id }, flowStateVersion, actor ?? "unknown");
  }
  const said = back && !person ? stamp?.() : undefined;
  addHeldLine(store, before, "override", actor, {
    from: before.status, to, toCategory, ...(person ? { person: person.via } : {}), ...(back ? askedAtEntry(back.to, factsOf(flowRow(store.db, before.id))) : {}), ...(said ? stampDetail(said) : {}),
  }, { ...(back ? { stage: back.from, toStage: back.to.id } : {}), ...(said?.session ? { session: said.session } : {}) });
}

/**
 * Where a ticket at the end of its flow goes when it is reopened: the stage it left last where an
 * agent works, or, reopened for review, where a person decides. One a person finished past its flow
 * as it waited on them goes back to work alike: no agent claims it there. Null for any other finished
 * past its flow, which never left its stage, and where this build cannot read the flow.
 */
function stageToReopen(store: WorkspaceStore, issueId: string, forReview: boolean): { from: string; to: StageBlock } | null {
  const at = ticketFlowState(store.db, issueId)!;
  const { flow } = placeOf(store.db, at.flowId!, at.flowVersionId!, at.flowStage!);
  const stageOf = (id: string) => flow?.stages.find((stage) => stage.id === id);
  const end = stageOf(at.flowStage!);
  if (!end || (stageRole(end) !== "exit" && (end.kind !== "person" || forReview))) return null;
  const left = stageHistory(store.db, issueId).filter((line) => line.kind !== "refused" && line.toStage !== null && line.toStage !== line.stage)
    .flatMap(({ stage }) => stageOf(stage) ?? []).filter((stage) => stageRole(stage) === undefined).reverse();
  const to = left.find((stage) => (stage.kind === "person") === forReview) ?? left[0];
  return to ? { from: end.id, to } : null;
}

export type StageLine = WithId<FlowPayload<"flowStage">>;

/** A line that brought the ticket to a stage. A refusal names where it would have gone. */
export const arrives = (line: StageLine): boolean => line.kind === "enter" || (line.toStage !== null && line.kind !== "refused");
/**
 * Moved to another version of its flow that has the stage too, a ticket never left it. One that came
 * from no flow, or from another that has a stage of the same id, did not have this one.
 */
export const stays = ({ kind, stage, toStage, flowId, detail }: StageLine): boolean =>
  kind === "move" && stage === toStage && (detail?.from as { flowId?: unknown } | null | undefined)?.flowId === flowId;

/** What a ticket blocked at its round cap waits on, and the stage its outcome was leading to. */
export interface CapBlock {
  readonly waitsOn: string;
  readonly to: string;
}

/**
 * The round cap's block, while it stands: the last thing that happened to the ticket, with it blocked
 * as it was then. Only a person lifts it, and any line since says that one did: agents are refused a
 * claim (`checkoutIssue`) and every status (`flow-guard.ts`). A line of a device that had not seen the
 * block is of an earlier state, and so before it. One who settled a contested place on the block has
 * put it back, whatever the other device did meanwhile (`settlePlace`).
 */
export function capBlock(store: WorkspaceStore, row: FlowRow): CapBlock | null {
  if (!onFlow(store, row) || store.categoryOf(row.status) !== "blocked") return null;
  const at = ticketFlowState(store.db, row.id)!;
  return capBlockIn({ stage: at.flowStage, stateVersion: at.flowStateVersion }, stageHistory(store.db, row.id));
}

/** The same, of a blocked ticket whose place and history are read already: a list reads them for all its tickets at once. */
export function capBlockIn(at: { readonly stage: string | null; readonly stateVersion: number | null }, history: readonly Pick<FlowPayload<"flowStage">, "kind" | "stage" | "toStage" | "stateVersion" | "detail">[]): CapBlock | null {
  const lines = history.filter(({ kind }) => kind !== "refused");
  const last = lines.at(-1);
  if (!last || last.stateVersion !== at.stateVersion) return null;
  const settled = (line: typeof last) => line.kind === "move" && line.detail?.settled === true;
  const before = settled(last) ? lines.filter((line) => !settled(line)) : [last];
  const block = before.find((line) => line.kind === "cap" && line.toStage === null && line.stage === at.stage && line.stateVersion === before.at(-1)!.stateVersion);
  return (block?.detail?.cap as CapBlock | undefined) ?? null;
}

export const capWords = (ref: string, { waitsOn }: CapBlock): string =>
  `${ref} is at its round cap and waits on ${waitsOn}. Only a person takes it on: staple flow allow-round ${ref} --person`;

/** A claim of a ticket that is not its first start, a takeover included. One that reopens a finished ticket is a status past the flow too. */
export function noteClaim(store: WorkspaceStore, before: FlowRow, to: string, agent: string, stamp?: () => SessionStamp): void {
  if (!onFlow(store, before)) return;
  if (store.isResolvedStatus(before.status)) noteStatusWrite(store, before, to, agent, { stamp });
  addClaim(store, before.id, agent, stamp?.());
}

/** The holder claimed its own ticket again: a line when another session or program does. */
export function noteReclaim(store: WorkspaceStore, row: FlowRow, agent: string, stamp?: () => SessionStamp): void {
  const now = onFlow(store, row) ? stamp?.() : undefined;
  if (!now || (now.session === null && now.process === null)) return;
  const last = claimOf(stageHistory(store.db, row.id), agent);
  if (last?.session !== now.session || last.detail?.process !== now.process) addClaim(store, row.id, agent, now);
}

function addClaim(store: WorkspaceStore, issueId: string, agent: string, stamp: SessionStamp | undefined): void {
  addLine(store, issueId, "claim", agent, agent, stamp ? stampDetail(stamp) : null, stamp?.session ? { session: stamp.session } : {});
}

const claimOf = (history: ReturnType<typeof stageHistory>, holder: string) =>
  history.filter(({ kind, actor }) => (kind === "enter" || kind === "claim") && actor === holder).at(-1);

/** Call it before a write that can bring a ticket under another flow. What it returns says, after the write, whether it did. */
export function watchFlow(store: WorkspaceStore, before: FlowRow): () => FlowChanged | null {
  if (!onFlow(store, before) || store.isResolvedStatus(before.status)) return () => null;
  const followed = resolveFlow(store, before.id).flow?.flowId;
  return () => {
    if (store.isResolvedStatus(flowRow(store.db, before.id).status)) return null;
    const { flow } = resolveFlow(store, before.id);
    return flow?.flowId === followed ? null : flowChanged(store.db, ticketFlowState(store.db, before.id)!, flow);
  };
}

/** At most this many tickets are named in one answer; the total says how many there were. */
const CHANGES_LISTED = 50;
export type FlowChangedTicket = { readonly ref: string } & FlowChanged;

/** {@link watchFlow} for many. */
export function watchFlows(store: WorkspaceStore, rows: readonly FlowRow[]): () => { tickets: FlowChangedTicket[]; total: number } {
  const watched = rows.map((row) => ({ ref: row.identifier, change: watchFlow(store, row) }));
  return () => {
    const tickets = watched.flatMap(({ ref, change }) => {
      const changed = change();
      return changed ? [{ ref, ...changed }] : [];
    });
    return { tickets: tickets.slice(0, CHANGES_LISTED), total: tickets.length };
  };
}

export const flowsBelow = (db: DatabaseSync, issueId: string): FlowRow[] =>
  stmt(db, `WITH RECURSIVE below(id) AS (
      SELECT id FROM issues WHERE parent_id = ? UNION SELECT i.id FROM issues i JOIN below b ON i.parent_id = b.id
    ) SELECT * FROM issues WHERE id IN (SELECT id FROM below) AND flow_id IS NOT NULL ORDER BY created_at, rowid`).all(issueId) as unknown as FlowRow[];

/** A line about whoever held the ticket, written by them or not. */
function addHeldLine(store: WorkspaceStore, before: LineRow, kind: "release" | "override" | "move", actor: string | null, detail: Record<string, unknown>, more: { stage?: string; toStage?: string; session?: string } = {}): void {
  const holder = before.checkout_agent;
  const { session, ...stamp } = holder === null ? {} : heldStamp(store.db, before.id, holder);
  addLine(store, before.id, kind, actor, holder, { ...detail, holder, ...stamp }, { ...more, ...(session ? { session } : {}) });
}

/**
 * The stamp of a ticket's holder: that of its claim, unless its attempt has gone on in another session
 * since. The rest of that one is on any line or record it wrote. Only the session is known where none is.
 */
function heldStamp(db: DatabaseSync, issueId: string, holder: string): { session?: string | null } & Partial<ReturnType<typeof stampDetail>> {
  const history = stageHistory(db, issueId);
  const claim = claimOf(history, holder);
  const attempt = holdersAttempt(db, issueId, holder);
  const latest = attempt ? latestSessionOf(attempt.harness, transitionsOf(db, attempt.id))?.sessionRef ?? null : null;
  const session = claim?.session && latest === (attempt?.harness?.sessionRef ?? null) ? claim.session : latest;
  if (session === null) return claim?.detail?.process === undefined ? {} : stampDetail(claim.detail as unknown as SessionStamp);
  const known = [...(claim ? [claim] : []), ...history, ...flowRecords(db, issueId).map(({ session, provider, data }) => ({ session, detail: { ...data, provider } }))]
    .find((each) => each.session === session && typeof each.detail?.process === "string");
  return { session, ...(known ? stampDetail(known.detail as unknown as SessionStamp) : {}) };
}

/** One line of a ticket's history, at the place it is in now. `session` is that of whoever held it. */
function addLine(store: WorkspaceStore, issueId: string, kind: FlowPayload<"flowStage">["kind"], actor: string | null, holder: string | null, detail: Record<string, unknown> | null, more: { stage?: string; toStage?: string; session?: string } = {}): void {
  const at = ticketFlowState(store.db, issueId)!;
  addStageEntry(store, {
    issueId, flowId: at.flowId!, versionId: at.flowVersionId!, stage: at.flowStage!, round: at.flowRound!, kind, outcome: null, toStage: null,
    stateVersion: at.flowStateVersion!, session: sessionOf(store.db, issueId, holder),
    gates: null, conditions: null, evidenceIds: null, reviewIds: null, note: null, detail, ...more,
  }, actor ?? "unknown");
}

/** The session `holder` worked the ticket in last, by `until` when it is given, as its attempt recorded it. */
export function sessionOf(db: DatabaseSync, issueId: string, holder: string | null, until?: string): string | null {
  const attempt = holder === null ? undefined : holdersAttempt(db, issueId, holder, until);
  return attempt ? latestSessionOf(attempt.harness, transitionsOf(db, attempt.id))?.sessionRef ?? null : null;
}

const holdersAttempt = (db: DatabaseSync, issueId: string, holder: string, until?: string) =>
  attemptsOfIssue(db, issueId).filter((each) => each.agent === holder && laneOf(each) === "worker" && (until === undefined || each.startedAt <= until)).at(-1);

/** Put a ticket at `next`, a place a person chose (`flow-moves.ts`), and say where it came from. */
export function movePlace(store: WorkspaceStore, before: FlowRow, next: { flowId: string; versionId: string; stage: string }, actor: string): TicketFlowState {
  const from = ticketFlowState(store.db, before.id)!;
  const state = setTicketFlow(store, before.id, {
    flowId: next.flowId, flowVersionId: next.versionId, flowStage: next.stage, flowRound: from.flowRound ?? 1, flowCapExtra: from.flowCapExtra,
  }, from.flowStateVersion, actor);
  const left = from.flowId === null ? null : { flowId: from.flowId, versionId: from.flowVersionId, stage: from.flowStage };
  const to = placeOf(store.db, next.flowId, next.versionId, next.stage).flow?.stages.find(({ id }) => id === next.stage);
  addHeldLine(store, before, "move", actor, { from: left, ...askedAtEntry(to, factsOf(before)) }, { stage: from.flowStage ?? next.stage, toStage: next.stage });
  return state;
}

/**
 * A person chose between two places the ticket reached apart. The choice is a move from the one turned
 * down: a change of place without a line would read, on every device, as one still on its way.
 */
export function settlePlace(store: WorkspaceStore, issueId: string, turnedDown: TicketFlowState, actor: string | null): void {
  const row = flowRow(store.db, issueId);
  if (!onFlow(store, row)) return;
  const { flowId, flowVersionId, flowStage } = ticketFlowState(store.db, issueId)!;
  const to = placeOf(store.db, flowId!, flowVersionId!, flowStage!).flow?.stages.find(({ id }) => id === flowStage);
  addHeldLine(store, row, "move", actor, {
    from: { flowId: turnedDown.flowId, versionId: turnedDown.flowVersionId, stage: turnedDown.flowStage }, settled: true, ...askedAtEntry(to, factsOf(row)),
  }, { stage: turnedDown.flowStage!, toStage: flowStage! });
}

// ------------------------------------------------------------------------- reads

/** A version as a person names it. The number and the name are null while this device does not hold the version. */
export interface FlowVersionName {
  readonly flowId: string;
  readonly name: string | null;
  readonly versionId: string;
  readonly number: number | null;
}
export interface FlowPlaceName extends FlowVersionName {
  readonly stage: string;
  readonly stageName: string | null;
}

/** Where a ticket is in its flow. */
export interface TicketFlow extends FlowPlaceName {
  /** Where the flow comes from; null when the ticket would follow another one now. */
  readonly source: FlowSource | null;
  /** The flows a nearer one hides, nearest first. */
  readonly shadowed: readonly Omit<ResolvedFlow, "stored">[];
  readonly round: number;
  /** The rounds it has: the flow's cap and what a person added for this ticket. */
  readonly cap: number | null;
  readonly capExtra: number;
  /** Rises with every move. An outcome judged at another one is refused. */
  readonly stateVersion: number;
}

/** The ticket keeps `from`, although `to` applies to it now. A person moves it, or leaves it. */
export interface FlowChanged {
  readonly from: FlowVersionName;
  readonly to: FlowVersionName;
  readonly source: FlowSource;
}

/** A person moved the ticket under its holder. `from` is null when it was on no flow. */
export interface FlowMoved {
  readonly by: string;
  readonly at: string;
  readonly from: FlowPlaceName | null;
  readonly to: FlowPlaceName;
}

/** The workspace asks for gates at this stage that the ticket's version does not have there (`flows.floor`). It is held to them. */
export interface FloorChanged {
  readonly stage: string;
  readonly gates: readonly { readonly id: string; readonly label: string }[];
}

export interface TicketFlowRead {
  readonly flow: TicketFlow;
  /** The version's text; null while this device does not hold it. */
  readonly stored: string | null;
  readonly flowChanged?: FlowChanged;
  readonly flowMoved?: FlowMoved;
  readonly floorChanged?: FloorChanged;
}

/** A ticket's place in its flow and what its holder has to know of it, or null when it is on none. */
export function readTicketFlow(store: WorkspaceStore, row: FlowRow): TicketFlowRead | null {
  return onFlow(store, row) ? store.readScope(() => placeRead(store, row)) : null;
}

function placeRead(store: WorkspaceStore, row: FlowRow): TicketFlowRead {
  const { db } = store;
  const state = ticketFlowState(db, row.id)!;
  const { flow: follows, shadowed } = resolveFlow(store, row.id);
  const { stored, flow, ...place } = placeOf(db, state.flowId!, state.flowVersionId!, state.flowStage!);
  const changed = store.isResolvedStatus(row.status) || follows?.flowId === state.flowId ? null : flowChanged(db, state, follows);
  const moved = flowMoved(db, row);
  const raised = store.isResolvedStatus(row.status) ? null : floorChanged(store, flow?.stages.find(({ id }) => id === state.flowStage));
  return {
    flow: {
      ...place, source: follows?.flowId === state.flowId ? follows!.source : null, shadowed: shadowed.filter(({ flowId }) => flowId !== state.flowId),
      round: state.flowRound!, cap: roundsOf(flow, state), capExtra: state.flowCapExtra ?? 0, stateVersion: state.flowStateVersion!,
    },
    stored,
    ...(changed ? { flowChanged: changed } : {}),
    ...(moved ? { flowMoved: moved } : {}),
    ...(raised ? { floorChanged: raised } : {}),
  };
}

/** The rounds a ticket has: its flow's cap and what a person added for it. */
export function roundsOf(flow: Flow | null, { flowCapExtra }: TicketFlowState): number | null {
  const cap = flow && flow.raw === undefined ? fieldValue(FLOW_FIELDS.find(({ key }) => key === "roundCap")!, flow.fields) : null;
  return typeof cap === "number" ? cap + (flowCapExtra ?? 0) : null;
}

export function floorChanged(store: WorkspaceStore, stage: StageBlock | undefined): FloorChanged | null {
  const gates = stage ? floorGates(store, stage) : [];
  return gates.length ? { stage: stage!.id, gates: gates.map((id) => ({ id, label: flowBlock("gate", id)?.label ?? id })) } : null;
}

function flowChanged(db: DatabaseSync, state: TicketFlowState, to: ResolvedFlow | null): FlowChanged | null {
  if (!to || to.flowId === state.flowId) return null;
  const { source, stored: _, ...version } = to;
  return { from: versionName(db, state.flowId!, state.flowVersionId!).version, to: version, source };
}

/**
 * For the one who held the ticket as it was moved, until they take it on from there or their claim
 * ends. Read off the order of the history and never off a clock: the mover's may be another device's.
 */
function flowMoved(db: DatabaseSync, row: FlowRow): FlowMoved | null {
  if (row.checkout_agent === null) return null;
  const last = stageHistory(db, row.id).filter(({ kind, detail }) => PLACED.has(kind) || kind === "release" || kind === "cap" || (kind === "override" && detail?.holder != null)).at(-1);
  if (last?.kind !== "move" || last.detail?.holder !== row.checkout_agent) return null;
  const left = last.detail?.from as { flowId: string; versionId: string; stage: string } | null;
  return {
    by: last.actor, at: last.at,
    from: left && placeName(db, left.flowId, left.versionId, left.stage),
    to: placeName(db, last.flowId, last.versionId, last.toStage!),
  };
}

/**
 * Who a ticket waits on before anyone has worked it, in a flow that begins with a person; null for any
 * other. One that came to the person's stage from work was handed to them, which is another thing.
 */
export function personFirst(store: WorkspaceStore, row: FlowRow): { owner: string; stage: string } | null {
  if (personStageWords(store, row) === null || !stageHistory(store.db, row.id).every(({ kind }) => kind === "enter" || kind === "refused")) return null;
  const at = ticketFlowState(store.db, row.id)!;
  const stage = placeOf(store.db, at.flowId!, at.flowVersionId!, at.flowStage!).flow!.stages.find(({ id }) => id === at.flowStage)!;
  return { owner: ownerOf(stage), stage: stage.name };
}

/** Why no agent takes an open ticket that waits on a person's decision; null for one that does not. */
export function personStageWords(store: WorkspaceStore, row: FlowRow): string | null {
  if (!onFlow(store, row) || store.isResolvedStatus(row.status)) return null;
  const at = ticketFlowState(store.db, row.id)!;
  const stage = placeOf(store.db, at.flowId!, at.flowVersionId!, at.flowStage!).flow?.stages.find(({ id }) => id === at.flowStage);
  return stage?.kind === "person" ? decisionWords(row.identifier, stage) : null;
}

export const decisionWords = (ref: string, stage: StageBlock): string =>
  `${ref} waits at ${stage.name} on a decision by ${ownerOf(stage)}. An agent cannot make it.`;

/** Who decides at a person's stage, as the flow names them. */
const ownerOf = (stage: StageBlock): string => (stage.unknown ? "" : String(stage.fields.owner ?? "").trim()) || "a person";

/** A parent gate asks for a second word on what the ticket's flow already decides. */
export const flowDecidesRefusal = ({ identifier }: Pick<FlowRow, "identifier">): StapleError =>
  new StapleError("validation", `${identifier} is on a flow, which says who approves it. An outcome takes it on, not a gate: staple flow record ${identifier} <outcome>`, { ref: identifier });

/** The lines that say where a ticket is. */
const PLACED: ReadonlySet<string> = new Set(["enter", "outcome", "move"]);

/**
 * Refuse an outcome judged at a place the ticket has since left. `read` is what its reader saw: the
 * `stage`, the `stateVersion`, or both. Returns the place as it stands.
 */
export function assertPlaceRead(store: WorkspaceStore, issueId: string, read: { readonly stage?: string; readonly stateVersion?: number }): TicketFlowState {
  const row = flowRow(store.db, issueId);
  const now = readTicketFlow(store, row);
  if (!now) throw new StapleError("validation", `${row.identifier} is on no flow.`, { ref: row.identifier });
  if (store.isResolvedStatus(row.status)) throw new StapleError("conflict", `${row.identifier} is ${row.status}. Reopen it before going on with its flow.`, { ref: row.identifier, status: row.status });
  const { stage, stateVersion } = now.flow;
  if ((read.stage ?? stage) !== stage || (read.stateVersion ?? stateVersion) !== stateVersion) {
    const moved = now.flowMoved ? `${now.flowMoved.by} moved it to ${placeWords(now.flow)}` : `it is at ${placeWords(now.flow)}`;
    throw new StapleError("conflict", `${row.identifier} is not where you read it: ${moved}. Read it again and work from there.`, {
      ref: row.identifier, stage, stateVersion, read, ...(now.flowMoved ? { flowMoved: now.flowMoved } : {}),
    });
  }
  return ticketFlowState(store.db, issueId)!;
}

export const placeWords = (place: FlowPlaceName): string => `${place.stageName ?? place.stage} in ${versionWords(place)}`;
export const versionWords = ({ name, flowId, number }: FlowVersionName): string => `${name ?? `the flow ${flowId.slice(0, 8)}`}${number === null ? "" : ` v${number}`}`;

function versionName(db: DatabaseSync, flowId: string, versionId: string): { version: FlowVersionName; stored: string | null; flow: Flow | null } {
  const held = flowVersions(db, flowId).find((version) => version.versionId === versionId);
  const flow = held ? readableFlow(held.stored) : null;
  return { version: { flowId, name: flow?.name ?? null, versionId, number: held?.number ?? null }, stored: held?.stored ?? null, flow };
}

function placeOf(db: DatabaseSync, flowId: string, versionId: string, stage: string): FlowPlaceName & { stored: string | null; flow: Flow | null } {
  const { version, stored, flow } = versionName(db, flowId, versionId);
  return { ...version, stage, stageName: flow?.stages.find(({ id }) => id === stage)?.name ?? null, stored, flow };
}

export function placeName(db: DatabaseSync, flowId: string, versionId: string, stage: string): FlowPlaceName {
  const { stored: _stored, flow: _flow, ...place } = placeOf(db, flowId, versionId, stage);
  return place;
}

/** Null for a text this build cannot read as a flow. */
export function readableFlow(stored: string): Flow | null {
  try {
    return parseFlow(stored);
  } catch (error) {
    if (error instanceof FlowFormatError) return null;
    throw error;
  }
}
