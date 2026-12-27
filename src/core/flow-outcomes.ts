/**
 * Recording the outcome of the stage a ticket is in: `staple flow record`, `record_flow_outcome`, and
 * a status its holder writes that says the same (`flow-guard.ts`).
 *
 * - **Where it goes.** The paths of that name are tried in order and the first whose conditions all
 *   hold is taken. A condition this build cannot read refuses, before any path after it is tried. One
 *   name can lead to paths of several kinds, so the rest is asked of the path that was taken.
 * - **Who.** The holder, where an agent works, checks or reviews. A person, with a `PersonDecision`,
 *   at a stage that waits on one. `merged` is a person's too, unless the flow lets an agent say it.
 * - **What holds it.** An outcome that sends the work on, or finishes the ticket as done, is held to
 *   every gate of the stage, the workspace's floor and its own checks (`registry.ts`). One that says
 *   the work is not done is held to the mandatory gates alone: a failed check has no passing run to
 *   show. All of them are judged and kept either way.
 * - **Rounds.** An outcome that counts one begins the next. At the cap the ticket takes the stage's
 *   `escalate` path instead, or is blocked on the flow's escalation owner until a person allows one
 *   more, which one who sends the ticket back can do with it. One that finishes the ticket begins no
 *   round, so the cap does not stand in its way.
 *
 * The place, the status, the note and the line of history are one mutation, judged inside it. A
 * refusal changes nothing of the ticket and is a line too, so every device can count it; the same
 * refusal of the same actor again, with nothing changed since, is not a second one.
 */
import { primeReviewContext } from "./coordination/review-tasks.js";
import { checkCompletion } from "./coordination/verify.js";
import { insertEvent } from "./event-log.js";
import type { FlowActor } from "./flow-actions.js";
import { stageHistory, ticketFlowState } from "./flow-records.js";
import { addStageEntry, setTicketFlow } from "./flow-store.js";
import { testHolds, type TicketFacts } from "./flows/conditions.js";
import { fieldValue, filledFields } from "./flows/fields.js";
import type { Flow, Outcome, OutcomeBlock, Stage, StageBlock } from "./flows/model.js";
import { blockFields, flowBlock, FLOW_FIELDS, mandatoryGates, type ConditionTest } from "./flows/registry.js";
import { outcomeName, pathTests, stageRole } from "./flows/validate.js";
import type { IntegrationOperations } from "./integrations/operations.js";
import type { SessionStamp } from "./session-identity.js";
import { checkStageGates, evaluateStageGates, type GateResult, type StageEvaluation } from "./stage-gates.js";
import type { PlanInternal, UpdateIssueInput, WorkspaceStore } from "./store.js";
import { askedAtEntry, assertPlaceRead, capBlock, capWords, decisionWords, stampDetail, factsOf, flowRow, onFlow, readTicketFlow, readableFlow, type CapBlock, type FlowRow, type TicketFlow, type TicketFlowRead } from "./ticket-flow.js";
import { StapleError, type Issue, type StatusCategory } from "./types.js";

export interface OutcomeInput {
  /** The outcome's name in the flow, or its kind. */
  readonly outcome: string;
  readonly note?: string | null;
  /** The ticket's `stateVersion` as it was read. A ticket that moved since is refused. */
  readonly stateVersion?: number;
  /** A person sending the ticket back at the round cap allows it that round as well. */
  readonly allowRound?: boolean;
  /** Why it is safe to finish behind a source. The note, when there is no other. */
  readonly behindReason?: string;
}

/** Who records it, and what their surface knows of them. */
export interface OutcomeRecorder extends FlowActor {
  /** What their own program says of its session. A surface that acts for somebody else has none. */
  readonly stamp?: () => SessionStamp;
  /** How a pull request is read again. */
  readonly operations?: () => Pick<IntegrationOperations, "discover">;
}

type StageName = { readonly id: string; readonly name: string };

/** One path that was tried, and what each of its conditions said of the ticket. Null: this build cannot read it. */
interface TriedPath {
  readonly outcome: string;
  readonly kind: string;
  readonly to: string | null;
  readonly holds: boolean | null;
  readonly when: ReadonlyArray<(ConditionTest & { readonly holds: boolean }) | { readonly holds: null }>;
}

export interface RecordedOutcome {
  readonly ref: string;
  /** As the flow names it. */
  readonly outcome: string;
  readonly from: StageName;
  /** The path taken; null when the round cap blocked the ticket where it is. */
  readonly path: { readonly outcome: string; readonly label: string | null; readonly to: StageName; readonly conditional: boolean } | null;
  /** The stage it is at now. */
  readonly stage: StageName;
  readonly round: number;
  readonly cap: number | null;
  /** The outcome would have begun a round past the cap. `waitsOn`: who the ticket is blocked on, when the stage has no path for that. */
  readonly atCap?: { readonly waitsOn: string | null };
  readonly stateVersion: number;
  readonly status: string;
  readonly heldBy: string | null;
  readonly gates: ReadonlyArray<Omit<GateResult, "facts">>;
}

/** What a write that carries an outcome adds to its own patch, and tells the store. */
export interface OutcomeWrite {
  readonly patch: Pick<UpdateIssueInput, "status" | "unblockOwner" | "unblockAction" | "behindReason" | "closedBehind">;
  readonly internal?: PlanInternal;
}

// ---------------------------------------------------------------- where a ticket is

/** The place of a ticket on a flow, with the flow it is read by. */
export interface OutcomePlace {
  readonly row: FlowRow;
  readonly at: TicketFlow;
  readonly flow: Flow;
  readonly stage: StageBlock;
  readonly facts: TicketFacts;
  /** It is blocked at its round cap, and waits on a person. */
  readonly capped: CapBlock | null;
}

/** Null on no flow. A version this device cannot read is refused: nothing could be judged by it. */
export function outcomePlace(store: WorkspaceStore, issueId: string): OutcomePlace | null {
  const row = flowRow(store.db, issueId);
  const read = readTicketFlow(store, row);
  if (!read) return null;
  const place = readPlace(store, row, read);
  if (!place) {
    throw new StapleError("unavailable", `This computer cannot read the stage ${row.identifier} is at in its flow. Sync, or update Staple, and try again.`, { ref: row.identifier, flowId: read.flow.flowId, versionId: read.flow.versionId });
  }
  return place;
}

/** {@link outcomePlace} of a ticket whose flow is read already; null where this device cannot read the stage. */
export function readPlace(store: WorkspaceStore, row: FlowRow, read: TicketFlowRead): (OutcomePlace & { readonly stage: Stage }) | null {
  const flow = readableFlow(read.stored ?? "");
  const stage = flow?.stages.find(({ id }) => id === read.flow.stage);
  return !flow || !stage || stage.unknown ? null : { row, at: read.flow, flow, stage, facts: factsOf(row), capped: capBlock(store, row) };
}

const nameOf = ({ id, name }: StageBlock): StageName => ({ id, name });
const settingsOf = (path: Outcome) => filledFields(blockFields("outcome", flowBlock("outcome", path.kind)!), path.fields);

/** The first of `paths` the ticket meets, and each one tried on the way. */
function route(paths: readonly OutcomeBlock[], facts: TicketFacts): { path: Outcome | null; tried: TriedPath[] } {
  const tried: TriedPath[] = [];
  for (const path of paths) {
    const when = pathTests(path).map((test) => (test === null ? { holds: null } : { ...test, holds: testHolds(test, facts) }));
    const holds = when.some((each) => each.holds === false) ? false : path.unknown || !flowBlock("outcome", path.kind) || when.some((each) => each.holds === null) ? null : true;
    tried.push({ outcome: outcomeName(path), kind: path.kind, to: path.to, holds, when });
    if (holds !== false) return { path: holds ? (path as Outcome) : null, tried };
  }
  return { path: null, tried };
}

/** The paths a word means: those of that name, else those of that kind. */
function pathsCalled({ row, stage }: OutcomePlace, word: string): readonly OutcomeBlock[] {
  const called = word.trim().toLowerCase();
  const named = stage.outcomes.filter((path) => outcomeName(path) === called);
  const paths = named.length ? named : stage.outcomes.filter(({ kind }) => kind === called || kind === called.replaceAll("-", "_"));
  const names = [...new Set(paths.map(outcomeName))];
  if (names.length === 1) return paths;
  throw new StapleError("validation", names.length
    ? `"${word}" is more than one outcome of ${stage.name}: ${names.join(", ")}. Say which.`
    : `${stage.name} has no outcome "${word}".${choices(row, stage)}`, { ref: row.identifier, stage: stage.id, outcomes: [...new Set(stage.outcomes.map(outcomeName))] });
}
const choices = ({ identifier }: FlowRow, stage: StageBlock): string => {
  const names = [...new Set(stage.outcomes.map(outcomeName))];
  return names.length ? ` Record one it has: staple flow record ${identifier} <${names.join("|")}>` : "";
};

// ------------------------------------------------------------------ who may say so

const isPersons = (stage: StageBlock): boolean => stage.kind === "person";
export const agentMerges = (flow: Flow): boolean => fieldValue(FLOW_FIELDS.find(({ key }) => key === "merge")!, flow.fields) === "agent-when-gates-pass";

/** Why `by` may not record `name`, whose path is of `kind`, here; null when they may. */
function refusalOf({ row, flow, stage, capped }: Pick<OutcomePlace, "row" | "flow" | "stage" | "capped">, { name, kind }: Pick<OutcomeChoice, "name" | "kind">, { actor, person }: FlowActor): string | null {
  const ref = row.identifier;
  const asPerson = `A person records it: staple flow record ${ref} ${name} --person`;
  if (capped && !person) return capWords(ref, capped);
  if (kind === "merged") {
    if (person) return null;
    if (!agentMerges(flow)) return `A person merges in this flow, so an agent cannot record that ${ref} is merged. ${asPerson}`;
    // Nobody holds a ticket that waits on a person.
    if (isPersons(stage)) return row.checkout_agent === null || row.checkout_agent === actor ? null : `${row.checkout_agent} holds ${ref}.`;
  }
  if (isPersons(stage)) {
    if (person) return null;
    return `${decisionWords(ref, stage)} ${asPerson}`;
  }
  if (row.checkout_agent === actor) return null;
  return row.checkout_agent === null ? `Nobody holds ${ref}. Claim it first: staple checkout ${ref}` : `${row.checkout_agent} holds ${ref}, and only its holder records what came of ${stage.name}.`;
}

/** An outcome there is here: what to type, and where it leads this ticket. */
export interface OutcomeChoice {
  readonly name: string;
  readonly kind: string;
  /** Null when no path of it can be told to take the ticket. */
  readonly to: StageBlock | null;
  readonly refusal: string | null;
  /** Refused to an agent, and a person's to record. */
  readonly person: boolean;
}

/** Where a path takes the ticket when it would begin a round past the cap: the stage's `escalate` path, or no further until a person answers. */
interface PastCap {
  readonly path: Outcome | null;
  readonly to: StageBlock | null;
  readonly waitsOn: string | null;
  readonly tried: readonly TriedPath[];
}

/** Where a ticket is, as far as where it goes from there depends on it. */
type LeadsFrom = Pick<OutcomePlace, "flow" | "stage" | "facts"> & { readonly at: Pick<TicketFlow, "round" | "cap"> };

const stageCalled = ({ stages }: Flow, id: string | null | undefined): StageBlock | null => stages.find((each) => each.id === id) ?? null;
/** One that finishes the ticket begins no round. */
const beginsRound = (path: Outcome, target: StageBlock): boolean => settingsOf(path).countsRound === true && stageRole(target) !== "exit";

/** Null while there is a round left for `path`, or it begins none. */
function pastCap({ at, flow, stage, facts }: LeadsFrom, path: Outcome, target: StageBlock): PastCap | null {
  if (!beginsRound(path, target) || at.cap === null || at.round < at.cap) return null;
  const escalated = route(stage.outcomes.filter(({ kind }) => kind === "escalate"), facts);
  const to = stageCalled(flow, escalated.path?.to);
  if (to) return { path: escalated.path, to, waitsOn: null, tried: escalated.tried };
  const owner = String(fieldValue(FLOW_FIELDS.find(({ key }) => key === "escalationOwner")!, flow.fields)).trim();
  return { path: null, to: null, waitsOn: owner || "a person", tried: escalated.tried };
}

/** Where one outcome takes a ticket, from what the ticket is and nothing else. */
export interface Led {
  /** Of the path that was matched, which says who may record it and what it is held to. */
  readonly kind: string;
  readonly tried: readonly TriedPath[];
  /** The path the ticket takes; null when the cap blocks it, or none does. */
  readonly taken: Outcome | null;
  readonly target: StageBlock | null;
  readonly atCap: { readonly waitsOn: string | null; readonly to: string } | null;
  /** The round it is in there. */
  readonly round: number;
  /** Why no path takes it: none of their conditions holds, or this build cannot read where it leads. */
  readonly dead: "none" | "unread" | null;
}

/** `paths` are the stage's of one outcome. */
export function leads(from: LeadsFrom, paths: readonly OutcomeBlock[]): Led {
  const { path, tried } = route(paths, from.facts);
  const { round } = from.at;
  const base = { kind: (path ?? tried.at(-1)!).kind, tried, atCap: null, round, dead: null };
  const target = stageCalled(from.flow, path?.to);
  if (!path || !target) return { ...base, taken: null, target: null, dead: path || tried.some(({ holds }) => holds === null) ? "unread" : "none" };
  const past = pastCap(from, path, target);
  if (!past) return { ...base, taken: path, target, round: round + (beginsRound(path, target) ? 1 : 0) };
  return { ...base, tried: [...tried, ...past.tried], taken: past.path, target: past.to, atCap: { waitsOn: past.waitsOn, to: target.id } };
}

/** {@link pastCap} of the path the outcome `name` would take. */
export function choicePastCap(place: OutcomePlace, name: string): PastCap | null {
  const { path } = route(place.stage.outcomes.filter((each) => outcomeName(each) === name), place.facts);
  const target = stageCalled(place.flow, path?.to);
  return path && target ? pastCap(place, path, target) : null;
}

export const outcomeChoices = (place: Pick<OutcomePlace, "row" | "flow" | "stage" | "facts" | "capped">, by: FlowActor): OutcomeChoice[] =>
  [...new Set(place.stage.outcomes.map(outcomeName))].map((name) => {
    const { path, tried } = route(place.stage.outcomes.filter((each) => outcomeName(each) === name), place.facts);
    const meant = { name, kind: tried.at(-1)!.kind };
    const refusal = refusalOf(place, meant, by);
    return { ...meant, to: place.flow.stages.find(({ id }) => id === path?.to) ?? null, refusal, person: refusal !== null && refusalOf(place, meant, { ...by, person: { via: "cli" } }) === null };
  });

/** One command to a line, those a person has to give marked so. */
export const choiceLines = (ref: string, list: readonly OutcomeChoice[]): string =>
  list.map(({ name, to, person }) => `  staple flow record ${ref} ${name}${person ? " --person" : ""}${to ? `  (to ${to.name})` : ""}`).join("\n");

// ----------------------------------------------------------------- the status of a place

/** The category a stage puts its ticket in; null where an agent works, which leaves a held ticket as it is. */
export function categoryAt(stage: StageBlock): StatusCategory | null {
  if (stageRole(stage) === "exit") return !stage.unknown && stage.fields.resolution === "cancelled" ? "cancelled" : "done";
  return (stage.unknown ? undefined : flowBlock("stage", stage.kind)?.statusCategory) ?? null;
}

/** The status a ticket gets as it comes to `stage`: absent when the one it has will do. */
function statusFor(store: WorkspaceStore, { status, checkout_agent }: FlowRow, stage: StageBlock, asked?: string): string | undefined {
  // Work nobody holds is anybody's to take.
  const category = categoryAt(stage) ?? (checkout_agent === null ? "ready" : null);
  if (category === null || store.categoryOf(status) === category) return undefined;
  return asked !== undefined && store.categoryOf(asked) === category ? asked : store.primaryStatusFor(category);
}

// ------------------------------------------------------------------------ recording

/** Record it. Throws `validation`, with every gate that is not met in `detail.gates`, when it is refused. */
export async function recordOutcome(store: WorkspaceStore, ref: string, input: OutcomeInput, by: OutcomeRecorder): Promise<{ issue: Issue; outcome: RecordedOutcome }> {
  const { id } = store.writeTarget(ref);
  const { written, outcome } = await settleOutcome(store, id, input, by, ({ patch, internal }) => {
    if (input.note?.trim()) store.addComment(id, input.note.trim(), by.actor, by.person ? "user" : "agent");
    return patch.status === undefined ? null : store.updateIssue(id, patch, by.actor, undefined, internal);
  });
  return { issue: written ?? store.getIssue(id), outcome };
}

const namesOf = (stage: StageBlock, kind: string): string[] => [...new Set(stage.outcomes.filter((path) => path.kind === kind).map(outcomeName))];

/** The outcome that approves a ticket at a person's stage, where the stage has one and no other. */
export function approvalAt(stage: StageBlock): string | null {
  const [name, other] = namesOf(stage, "pass");
  return name !== undefined && other === undefined ? name : null;
}

/**
 * Approve a ticket, or ask for changes to it, where its flow waits on a person: the outcome there that
 * says so, recorded as any other, and the person's to name where it is not the only one. A gate the
 * ticket was behind before it was put on the flow has no say there. Null at any other stage and on no
 * flow, for the store to answer (`approveGate`).
 */
export async function decideAtStage(store: WorkspaceStore, ref: string, decision: "approve" | "request_changes", note: string | undefined, by: OutcomeRecorder): Promise<{ issue: Issue; outcome: RecordedOutcome } | null> {
  const { id } = store.writeTarget(ref);
  const row = flowRow(store.db, id);
  if (!onFlow(store, row)) return null;
  const place = outcomePlace(store, id)!;
  const { stage } = place;
  if (!isPersons(stage)) return null;
  const kind = decision === "approve" ? "pass" : "send_back";
  const names = namesOf(stage, kind);
  const refusal = refusalOf(place, { name: names[0] ?? "<outcome>", kind }, by);
  if (refusal !== null) throw new StapleError("validation", refusal, { ref: row.identifier, stage: stage.id });
  if (names.length !== 1) {
    const does = decision === "approve" ? "approves" : "sends back";
    throw new StapleError("validation", `${stage.name} has ${names.length ? `more than one outcome that ${does} a ticket` : `no outcome that ${does} a ticket`}. Record the one you mean:\n${choiceLines(row.identifier, outcomeChoices(place, { actor: by.actor }))}`, { ref: row.identifier, stage: stage.id });
  }
  return recordOutcome(store, id, { outcome: names[0]!, note }, by);
}

interface Plan extends Omit<Led, "dead"> {
  readonly place: OutcomePlace;
  readonly name: string;
  /** The rounds the ticket has, with the one allowed here. */
  readonly cap: number | null;
  /** Why no path takes the ticket: the flow's answer to it, and not a fault of the call. */
  readonly refused: string | null;
}

/** Where an outcome leads, from what the ticket is now. Throws what is wrong with the call itself. */
function planOutcome(store: WorkspaceStore, issueId: string, { outcome, note, stateVersion, allowRound: allow }: OutcomeInput, by: FlowActor): Plan {
  // Refused like every other write to it when it was voided, here or on another device.
  store.writeTarget(issueId);
  assertPlaceRead(store, issueId, { stateVersion });
  const place = outcomePlace(store, issueId)!;
  const { row, at, stage } = place;
  const paths = pathsCalled(place, outcome);
  const name = outcomeName(paths[0]!);
  const cap = at.cap === null ? null : at.cap + (allow ? 1 : 0);
  const { dead, ...led } = leads({ ...place, at: { round: at.round, cap } }, paths);
  const { kind } = led;
  const refusal = refusalOf(place, { name, kind }, by);
  if (refusal !== null) throw new StapleError("validation", refusal, { ref: row.identifier, stage: stage.id, outcome: name });
  if (kind === "send_back" && !note?.trim()) throw new StapleError("validation", `Say what has to change to send ${row.identifier} back: -m "<what>".`, { field: "note" });
  if (allow) {
    if (kind !== "send_back") throw new StapleError("validation", "Another round is allowed by a person, as they send the ticket back.", { field: "allowRound" });
    assertAtCap(row.identifier, at);
  }
  const refused = dead === "unread" ? `This Staple cannot read where ${name} leads from ${stage.name}. Update Staple.`
    : dead === "none" ? `No ${name} path out of ${stage.name} takes a ticket like ${row.identifier}: none of their conditions holds. A person changes the flow, or the ticket.` : null;
  return { ...led, place, name, cap, refused };
}

/**
 * Judge an outcome and write what comes of it, with `write` making the one status write there is
 * inside the same mutation. `asked` is the status the caller wrote, kept where it is as good as the
 * one the place asks for.
 */
export async function settleOutcome<T>(store: WorkspaceStore, issueId: string, input: OutcomeInput, by: OutcomeRecorder, write: (flow: OutcomeWrite) => T, asked?: string): Promise<{ written: T; outcome: RecordedOutcome }> {
  const note = noteIn(input.note);
  const judging = ({ kind }: Plan) => ({ outcome: kind, ...(by.person ? { decision: { by: by.actor, person: by.person } } : {}) });
  const planned = planOutcome(store, issueId, input, by);
  const first = (await checkStageGates(store, issueId, { ...judging(planned), ...(by.operations ? { operations: by.operations() } : {}) }))!;
  // Only for an outcome that will land: its sources are read, and a refusal has no use for them.
  const closes = planned.refused === null && planned.target && categoryAt(planned.target) === "done" && failing(planned, first).length === 0;
  if (closes) await primeReviewContext(store, issueId);
  const completion = closes ? await checkCompletion(store, issueId, store.primaryStatusFor("done"), input.behindReason ?? note ?? undefined) : {};
  const stamp = by.stamp?.();

  const settled = store.journaled(() => {
    // Again, in the mutation: much can have changed while it waited, and a move refuses it.
    const plan = planOutcome(store, issueId, { ...input, stateVersion: planned.place.at.stateVersion }, by);
    const evaluation = evaluateStageGates(store, issueId, judging(plan))!;
    const failed = failing(plan, evaluation);
    if (plan.refused !== null || failed.length) {
      writeRefusal(store, plan, evaluation, by, stamp, note);
      return refusalFor(plan, evaluation, failed);
    }
    return land(store, plan, evaluation, completion, by, stamp, note, write, asked);
  });
  if (settled instanceof StapleError) throw settled;
  return settled;
}

/** What a line of history can hold, and a comment written with a status is that note. */
const NOTE_MAX = 16_000;
function noteIn(note: string | null | undefined): string | null {
  const text = note?.trim() ?? "";
  if (text.length > NOTE_MAX) throw new StapleError("validation", `A note is at most ${NOTE_MAX} characters.`, { field: "note" });
  return text === "" ? null : text;
}

const failing = ({ place, kind, target }: Plan, { gates }: StageEvaluation): GateResult[] =>
  gatesHolding(kind, place.stage.kind, target, gates).filter(({ state }) => state !== "met");

/** Which of the gates judged at a stage hold an outcome of this kind that leads to `target`. */
export function gatesHolding<G extends { readonly gate: string }>(kind: string, stageKind: string, target: StageBlock | null, gates: readonly G[]): readonly G[] {
  if (flowBlock("outcome", kind)?.line === "forward" || (target !== null && categoryAt(target) === "done")) return gates;
  const mandatory = mandatoryGates(stageKind).map(({ id }) => id);
  return gates.filter(({ gate }) => mandatory.includes(gate));
}

function refusalFor({ place: { row, stage }, name, refused }: Plan, { round }: StageEvaluation, failed: readonly GateResult[]): StapleError {
  const ref = row.identifier;
  const why = [...(refused === null ? [] : [refused]), ...failed.map(({ gate, state, message }) => `${gate} (${state}): ${message}`)];
  const what = failed.length ? `${failed.length} ${failed.length === 1 ? "gate is" : "gates are"} not met` : "no path takes it";
  return new StapleError("validation", `Staple refused ${name}: ${what}. ${ref} stays at ${stage.name}.\n${why.map((line) => `  ${line}`).join("\n")}`, {
    ref, stage: stage.id, round, outcome: name, refused: true, gates: failed.map(({ facts: _, ...gate }) => gate),
  });
}

/** The members of a line that are the same for one that lands and one that does not. */
function lineOf({ place, name, tried }: Plan, evaluation: StageEvaluation, by: OutcomeRecorder, stamp: SessionStamp | undefined, note: string | null) {
  const { gates, reviewIds, evidenceIds, ticket, removedLabels } = evaluation;
  return {
    issueId: place.row.id, flowId: place.at.flowId, versionId: place.at.versionId, stage: place.stage.id, round: place.at.round, outcome: name, session: stamp?.session ?? null,
    gates: gates as unknown as Record<string, unknown>[], conditions: tried as unknown as Record<string, unknown>[], reviewIds: [...reviewIds], evidenceIds: [...evidenceIds], note,
    detail: {
      ...(stamp ? stampDetail(stamp) : {}), ...(by.person ? { person: by.person.via } : {}),
      // What the conditions were asked of, and the labels it lost on the way to being asked.
      ticket, ...(removedLabels ? { removedLabels } : {}),
    } as Record<string, unknown>,
  };
}

function writeRefusal(store: WorkspaceStore, plan: Plan, evaluation: StageEvaluation, by: OutcomeRecorder, stamp: SessionStamp | undefined, note: string | null): void {
  const line = lineOf(plan, evaluation, by, stamp, note);
  const verdicts = (gates: unknown) => JSON.stringify((gates as GateResult[] | null)?.map(({ gate, state }) => [gate, state]));
  const { row, at } = plan.place;
  const last = stageHistory(store.db, row.id).filter((each) => each.kind === "refused" && each.stateVersion === at.stateVersion && each.outcome === plan.name && each.actor === by.actor && each.session === line.session).at(-1);
  if (last && verdicts(last.gates) === verdicts(line.gates) && JSON.stringify(last.conditions) === JSON.stringify(line.conditions)) return;
  addStageEntry(store, { ...line, kind: "refused", toStage: plan.target?.id ?? null, stateVersion: at.stateVersion }, by.actor);
}

function land<T>(
  store: WorkspaceStore, plan: Plan, evaluation: StageEvaluation, completion: OutcomeWrite["patch"], by: OutcomeRecorder,
  stamp: SessionStamp | undefined, note: string | null, write: (flow: OutcomeWrite) => T, asked: string | undefined,
): { written: T; outcome: RecordedOutcome } {
  const { place, name, taken, target, atCap, round, cap } = plan;
  const { row, at, stage } = place;
  const held = ticketFlowState(store.db, row.id)!;
  const allowed = cap !== at.cap;
  const patch: OutcomeWrite["patch"] = target
    ? { status: statusFor(store, row, target, asked), ...completion }
    : { status: store.primaryStatusFor("blocked"), unblockOwner: atCap!.waitsOn, unblockAction: `Round ${at.round} of ${cap} ended at ${stage.name} with ${name}: allow one more round (staple flow allow-round ${row.identifier} --person) or take it over` };
  const written = write({ patch, internal: { flowOutcome: true } });
  // A block at the cap keeps the place and is written as one all the same: another device's outcome is
  // then decided against it with its status, and not against the status alone.
  const now = setTicketFlow(store, row.id, { ...held, ...(target ? { flowStage: target.id, flowRound: round } : {}), ...(allowed ? { flowCapExtra: (held.flowCapExtra ?? 0) + 1 } : {}) }, held.flowStateVersion, by.actor);
  // What the write left: it can have carried labels of its own.
  const after = flowRow(store.db, row.id);
  const line = lineOf(plan, evaluation, by, stamp, note);
  addStageEntry(store, {
    ...line, kind: target ? "outcome" : "cap", toStage: target?.id ?? null, stateVersion: now.flowStateVersion!,
    detail: { ...line.detail, ...(atCap ? { cap: { rounds: cap, ...atCap } } : {}), ...(allowed ? { allowed: cap } : {}), ...(target ? askedAtEntry(target, factsOf(after)) : {}) },
  }, by.actor, store.journal.mutationAt());
  const from = nameOf(stage);
  const outcome: RecordedOutcome = {
    ref: row.identifier, outcome: name, from,
    path: taken && target ? { outcome: outcomeName(taken), label: String(settingsOf(taken).label).trim() || null, to: nameOf(target), conditional: pathTests(taken).length > 0 } : null,
    stage: nameOf(target ?? stage), round, cap, ...(atCap ? { atCap: { waitsOn: atCap.waitsOn } } : {}),
    stateVersion: now.flowStateVersion!, status: after.status, heldBy: after.checkout_agent, gates: evaluation.gates.map(({ facts: _, ...gate }) => gate),
  };
  insertEvent(store.db, { kind: "flow_outcome", issueId: row.id, actor: by.actor, payload: { identifier: row.identifier, outcome: name, from, to: outcome.stage, round, ...(atCap ? { atCap: true } : {}) } });
  return { written, outcome };
}

// ------------------------------------------------------------------- one more round

export interface AllowedRound extends Pick<RecordedOutcome, "ref" | "stage" | "round" | "stateVersion" | "status"> {
  readonly cap: number;
}

function assertAtCap(ref: string, { round, cap }: Pick<TicketFlow, "round" | "cap">): void {
  if (cap === null || round < cap) throw new StapleError("validation", `${ref} is in round ${round}${cap === null ? "" : ` of ${cap}`}. Another one is allowed once it is at the cap.`, { ref, round, cap });
}

/**
 * A person gives a ticket at the round cap one round more than its flow does. One the cap has blocked
 * goes where its outcome was leading, in that round, and is anybody's to claim. Any other stays as it
 * is, whatever it waits on, with the round there for whoever sends it back.
 */
export function allowRound(store: WorkspaceStore, ref: string, by: OutcomeRecorder, note?: string | null): AllowedRound {
  const { id, identifier } = store.writeTarget(ref);
  const said = noteIn(note);
  if (!by.person) throw new StapleError("validation", `Only a person allows another round: staple flow allow-round ${identifier} --person`, { ref: identifier });
  return store.journaled(() => {
    assertPlaceRead(store, id, {});
    const { row, at, flow, stage, capped } = outcomePlace(store, id)!;
    assertAtCap(identifier, at);
    const cap = at.cap! + 1;
    const target = flow.stages.find((each) => each.id === capped?.to);
    if (said !== null) store.addComment(id, said, by.actor, "user");
    if (target) store.updateIssue(id, { status: statusFor(store, row, target) }, by.actor, undefined, { flowOutcome: true });
    const held = ticketFlowState(store.db, id)!;
    const now = setTicketFlow(store, id, { ...held, flowCapExtra: (held.flowCapExtra ?? 0) + 1, ...(target ? { flowStage: target.id, flowRound: at.round + 1 } : {}) }, held.flowStateVersion, by.actor);
    addStageEntry(store, {
      issueId: id, flowId: at.flowId, versionId: at.versionId, stage: stage.id, round: at.round, kind: "cap", outcome: null, toStage: target?.id ?? null, stateVersion: now.flowStateVersion!,
      session: null, gates: null, conditions: null, evidenceIds: null, reviewIds: null, note: said,
      detail: { allowed: cap, person: by.person!.via, ...(target ? askedAtEntry(target, factsOf(flowRow(store.db, id))) : {}) },
    }, by.actor, store.journal.mutationAt());
    const place = nameOf(target ?? stage);
    insertEvent(store.db, { kind: "flow_round_allowed", issueId: id, actor: by.actor, payload: { identifier, stage: place, cap } });
    return { ref: identifier, stage: place, round: now.flowRound!, cap, stateVersion: now.flowStateVersion!, status: flowRow(store.db, id).status };
  });
}
