/**
 * What a flow would have done with a ticket that is finished: its history walked again, stage by stage,
 * through another text of the flow. Pure over what `flow-test.ts` read, and nothing here writes.
 *
 * - **Only what was recorded counts.** A gate is judged from the facts its outcome kept (`stage-gates.ts`),
 *   or from records that say when they were written: the reviews and checks that outcome names, the
 *   revisions of a document, the branch. Where none of those says, it is `untested`, and never passes.
 * - **A gate that was not met stops it.** The ticket would have stayed at that stage, so the walk ends.
 * - **A change of way does not.** From there each stage it did come to is still judged from what was
 *   recorded at it. One it never came to is taken to have sent it forward, and its gates are `untested`.
 * - **It ends where it was closed.** A ticket closed past its flow left no word of what would have come
 *   of that stage, and is walked no further.
 * - **What a person did past the flow stands**: a move, or a reopening, puts it where they put it.
 */
import { gatesHolding, leads, type Led } from "./flow-outcomes.js";
import type { FlowPayload } from "./flow-records.js";
import { gateLabel } from "./flow-tickets.js";
import type { TicketFacts } from "./flows/conditions.js";
import { fieldValue, filledFields } from "./flows/fields.js";
import { listed, type BuilderStamp, type CheckFact, type GateEvidence, type GateVerdict, type ReviewFact } from "./flows/gates.js";
import type { Flow, GateBlock, OutcomeBlock, StageBlock } from "./flows/model.js";
import { evaluatorOf, FLOW_FIELDS, flowBlock, outcomeChecks, type ConditionTest } from "./flows/registry.js";
import { outcomeLine, outcomeName, stageRole } from "./flows/validate.js";
import { isWhole, judge, readGate, UNREAD_STAGE, type GateResult } from "./stage-gates.js";
import { askedAtEntry } from "./ticket-flow.js";

type Line = FlowPayload<"flowStage">;
export interface ReplayStage {
  readonly id: string;
  readonly name: string;
}

/** What is known of a finished ticket. `lines` is its history on the flow, from where it came onto it. */
export interface PastTicket {
  readonly ref: string;
  /** What it is now: asked only where its history does not say what it was. */
  readonly now: TicketFacts;
  readonly lines: readonly Line[];
  /** The stage a person put it at as it came onto the flow, with its work begun before. */
  readonly joinedAt: string | null;
  /** The stage it was at as somebody closed it past its flow; null for one that reached an end of it. */
  readonly closedAt: ReplayStage | null;
  readonly reviews: ReadonlyMap<string, ReviewFact>;
  readonly checks: ReadonlyMap<string, CheckFact>;
  /** When its plan was last written by then; null when it had none. */
  readonly planAt: (at: string) => string | null;
  /** Undefined when nothing says since when it had the one it has. */
  readonly branchAt: (at: string) => string | null | undefined;
  /** A stage's name in the version a line was written on. */
  readonly stageName: (line: Line, stage: string) => string;
}

/** One stage of the way it would have gone. */
export interface ReplayStep {
  readonly stage: ReplayStage;
  readonly round: number;
  /** Null where a person moved it on. */
  readonly outcome: string | null;
  /** How the diagram draws the way it takes from here. */
  readonly line: "forward" | "back" | "exit" | null;
  /** Null when it stays: a gate stopped it, or it waits on a person at the round cap. */
  readonly to: ReplayStage | null;
  /** False for a stage it never came to. */
  readonly recorded: boolean;
}
export interface ReplayGate {
  readonly gate: string;
  readonly label: string;
  readonly stage: ReplayStage;
  readonly round: number;
  readonly message: string;
}
/** What nothing recorded can tell. `gate` null: not one gate, but the stage or the whole of it. */
export type UntestedGate = Omit<ReplayGate, "gate" | "label"> & { readonly gate: string | null; readonly label: string | null };
/** A condition asked of what the ticket is now. */
export type CurrentValue = ConditionTest & { readonly stage: ReplayStage };

export type ReplayResult = "different" | "refused" | "not_testable" | "same";
export interface Replay {
  readonly result: ReplayResult;
  /** One sentence or two; null when it would have gone as it did. */
  readonly why: string | null;
  readonly path: readonly ReplayStep[];
  /** The gates that would have stopped it, at the last stage of `path`. */
  readonly missing: readonly ReplayGate[];
  readonly untested: readonly UntestedGate[];
  /** What the ticket had or was that sent it another way, such as a label. */
  readonly because: readonly string[];
  readonly currentValues: readonly CurrentValue[];
}

/** Nothing recorded answers it. The message is the reason. */
class Untold extends Error {}

const nameOf = ({ id, name }: ReplayStage): ReplayStage => ({ id, name });
const isDecision = (line: Line): line is Line & { outcome: string } => (line.kind === "outcome" || line.kind === "cap") && line.outcome !== null;
const allowsRound = (line: Line): boolean => typeof line.detail?.allowed === "number";
/** Somebody put it at another stage: a person's move, or a reopening. */
const isPlaced = (line: Line): boolean => (line.kind === "move" || line.kind === "override") && line.toStage !== null && line.toStage !== line.stage;
const ticketOf = ({ detail }: Line): TicketFacts | null => (detail?.ticket as TicketFacts | undefined) ?? null;

/** Without history to walk: why, as the whole answer. */
export const untestable = (why: string): Replay => ({ result: "not_testable", why, path: [], missing: [], untested: [], because: [], currentValues: [] });

export function replayTicket(draft: Flow, past: PastTicket, floor: (stage: StageBlock) => readonly string[]): Replay {
  const { lines } = past;
  const path: ReplayStep[] = [];
  const untested: UntestedGate[] = [];
  const currentValues: CurrentValue[] = [];
  let missing: readonly ReplayGate[] = [];
  let because: readonly string[] = [];
  let different: string | null = null;
  let refused: string | null = null;

  const stageOf = (id: string | null) => draft.stages.find((stage) => stage.id === id);
  const start = draft.stages.find((stage) => stageRole(stage) === "entry");
  let round = lines[0]?.round ?? 1;
  let extra = 0;
  let waiting: { readonly to: StageBlock } | null = null;
  let stopped = false;
  let at: StageBlock | undefined;
  /** What it was when it was last asked, and what of that is only what it is now. */
  let facts = past.now;
  let current: ReadonlySet<ConditionTest["of"]> = new Set(["kind", "priority", "label"]);
  /** What was fixed as it came to the stage it is at. */
  let entered = lines[0]!;

  const roundCap = flowCap(draft);
  const cap = () => (roundCap === null ? null : roundCap + extra);
  const untold = (stage: ReplayStage, message: string) => { untested.push({ gate: null, label: null, stage: nameOf(stage), round, message }); };
  const consult = (stage: ReplayStage, { tried }: Pick<Led, "tried">) => {
    for (const test of tried.flatMap(({ when }) => when)) {
      if (test.holds === null || !current.has(test.of)) continue;
      const { holds: _, ...asked } = test;
      const value = { ...asked, stage: nameOf(stage) };
      if (!currentValues.some((each) => JSON.stringify(each) === JSON.stringify(value))) currentValues.push(value);
    }
  };
  const diverge = (why: string, values: readonly string[] = []) => {
    if (different !== null) return;
    different = why;
    because = values;
  };
  const go = (stage: StageBlock, to: StageBlock | null, step: Pick<ReplayStep, "outcome" | "line" | "recorded">) => {
    path.push({ stage: nameOf(stage), round, to: to && nameOf(to), ...step });
    if (to) at = to;
  };

  // ---- where it starts
  if (past.joinedAt !== null) {
    at = stageOf(past.joinedAt);
    if (at) untold(at, `Its work began before it came onto this flow at ${at.name}, so nothing was recorded of the stages before that.`);
    else untold({ id: past.joinedAt, name: past.joinedAt }, "A person put it on this flow at a stage the draft does not have, so where it would have gone cannot be told.");
  } else {
    const first = lines[0]!;
    const known = lines.map(ticketOf).find((ticket) => ticket !== null);
    facts = { ...past.now, ...(known ? { kind: known.kind, priority: known.priority } : {}), labels: (first.detail?.labels as string[] | undefined) ?? [] };
    current = new Set(known ? [] : ["kind", "priority"]);
    const led = start && start.outcomes.length > 0 ? leads({ flow: draft, stage: start, facts, at: { round, cap: null } }, start.outcomes) : null;
    if (start && led) consult(start, led);
    if (!led?.target) untold(start ?? { id: first.stage, name: past.stageName(first, first.stage) }, "Where a ticket like it starts in the draft cannot be told.");
    else {
      at = led.target;
      if (at.id !== first.stage) diverge(...turned(led, current, `it starts at ${at.name}`, `In the draft a ticket starts at ${at.name}, not at ${past.stageName(first, first.stage)}.`));
    }
  }

  // ---- what each line of its history does to it
  const comesTo = (stage: StageBlock, from: number): boolean => {
    for (const line of lines.slice(from)) {
      if (isPlaced(line)) return false;
      if (isDecision(line) && line.stage === stage.id) return true;
    }
    return false;
  };
  /** From a stage it never came to, forward to one it did, or to the end. */
  const assume = (from: number) => {
    const seen = new Set<string>();
    while (at && stageRole(at) !== "exit" && !comesTo(at, from)) {
      const stage: StageBlock = at;
      const ahead = stage.outcomes.find((path) => !path.unknown && flowBlock("outcome", path.kind)?.line === "forward");
      const led = ahead && !seen.has(stage.id) ? leads({ flow: draft, stage, facts, at: { round, cap: null } }, stage.outcomes.filter((path) => outcomeName(path) === outcomeName(ahead))) : null;
      seen.add(stage.id);
      if (led) consult(stage, led);
      if (!led?.target) {
        stopped = true;
        return;
      }
      const gates = gatesOf(stage, led, false);
      const message = `It never came to ${stage.name} on its own way, so whether ${listed(gates.map(({ kind }) => gateLabel(kind)))} ${gates.length === 1 ? "was" : "were"} met there cannot be told.`;
      if (!isWhole(stage)) untold(stage, unreadWords(stage));
      for (const { kind } of gates) untested.push({ gate: kind, label: gateLabel(kind), stage: nameOf(stage), round, message });
      go(stage, led.target, { outcome: outcomeName(led.taken!), line: outcomeLine(led.taken!, led.target), recorded: false });
    }
  };

  /** What holds an outcome at a stage: its gates, the workspace's, and what the outcome asks itself. */
  const gatesOf = (stage: StageBlock, led: Led, person: boolean): GateBlock[] => {
    const plain = (kind: string): GateBlock => ({ kind, fields: {} });
    return [...stage.gates, ...floor(stage).map(plain), ...outcomeChecks(led.kind, stage.kind, person).map(({ id }) => plain(id))].filter(({ kind }) => holds(kind, stage, led));
  };

  interface Assessed { readonly led: Led | null; readonly name: string; readonly refusal: string | null; readonly missing: readonly ReplayGate[]; readonly untested: readonly UntestedGate[] }
  /** What the draft says of an outcome recorded at `stage`. */
  const assess = (stage: StageBlock, line: Line & { outcome: string }): Assessed => {
    const tried = line.conditions as ReadonlyArray<{ outcome?: unknown; kind?: unknown }> | null;
    const paths = pathsCalled(stage, line.outcome, tried?.find(({ outcome }) => outcome === line.outcome)?.kind);
    if (paths.length === 0) return { led: null, name: line.outcome, refusal: `${stage.name} has no outcome ${line.outcome} in the draft.`, missing: [], untested: [] };
    const name = outcomeName(paths[0]!);
    const led = leads({ flow: draft, stage, facts, at: { round, cap: cap() } }, paths);
    const found = gatesOf(stage, led, line.detail?.person !== undefined).map((gate) => ({ gate: gate.kind, label: gateLabel(gate.kind), stage: nameOf(stage), round, ...judged(gate, stage, line, entered, facts, past, round) }));
    const those = (untoldOnes: boolean) => found.filter(({ state }) => (untoldOnes ? state === "untold" : state === "missing" || state === "unverifiable"))
      .map(({ state: _, ...gate }) => gate);
    const dead = led.dead === "none" ? `No ${name} path out of ${stage.name} takes a ticket like it in the draft.`
      : led.dead === "unread" ? `Where ${name} leads from ${stage.name} in the draft cannot be told.` : null;
    const notMet = those(false);
    // As it would refuse the outcome: one that says the work is not done asks for none of what cannot be read.
    const unread: UntestedGate[] = isWhole(stage) || !holds(UNREAD_STAGE, stage, led) ? []
      : [{ gate: null, label: null, stage: nameOf(stage), round, message: unreadWords(stage) }];
    const verb = found.some(({ state }) => state === "unverifiable") ? "not met" : "missing";
    return {
      led, name, missing: notMet, untested: [...unread, ...those(true)],
      refusal: notMet.length ? `At ${stage.name}, round ${round}: ${listed(notMet.map(({ label }) => label))} ${notMet.length === 1 ? "was" : "were"} ${verb}. ${foundWords(notMet[0]!.message)}` : dead,
    };
  };
  /** Take it where the draft sends it. False when it waits there. */
  const take = (stage: StageBlock, { led, name }: Assessed): boolean => {
    const { taken, target, atCap } = led!;
    go(stage, target, { outcome: name, line: taken && target ? outcomeLine(taken, target) : null, recorded: true });
    if (target) {
      round = led!.round;
      return true;
    }
    waiting = { to: stageOf(atCap!.to)! };
    return false;
  };

  for (const [index, line] of lines.entries()) {
    if (stopped || !at) break;
    if (allowsRound(line)) extra += 1;
    if (line.kind === "move") entered = line;
    if (isPlaced(line)) {
      const to = stageOf(line.toStage);
      waiting = null;
      if (at.id === line.toStage) continue;
      if (!to) {
        untold({ id: line.toStage!, name: past.stageName(line, line.toStage!) }, `A person put it at ${past.stageName(line, line.toStage!)}, which the draft does not have, so where it would have gone cannot be told.`);
        stopped = true;
      } else go(at, to, { outcome: null, line: null, recorded: true });
      entered = line;
      continue;
    }
    if (line.kind === "cap" && line.outcome === null) {
      if (!waiting) continue;
      go(at, (waiting as { to: StageBlock }).to, { outcome: null, line: null, recorded: true });
      round += 1;
      waiting = null;
      entered = line;
      continue;
    }
    const refusedThen = line.kind === "refused" && line.outcome !== null;
    if (waiting || (!isDecision(line) && !refusedThen)) continue;
    if (line.stage !== at.id && different !== null) assume(index);
    if (stopped) break;
    if (line.stage !== at.id) {
      if (different !== null) continue;
      untold(at, `What was recorded at ${past.stageName(line, line.stage)} does not follow from ${at.name}, so the rest of its way cannot be told.`);
      break;
    }

    const stage: StageBlock = at;
    if (stage.unknown) {
      untold(stage, unreadWords(stage));
      break;
    }
    const ticket = ticketOf(line);
    facts = ticket ?? past.now;
    current = new Set(ticket ? [] : ["kind", "priority", "label"]);
    const said = assess(stage, line as Line & { outcome: string });
    if (refusedThen) {
      // It matters only where something else was recorded in its place.
      const next = lines.slice(index + 1).find((each) => isPlaced(each) || isDecision(each));
      if (different !== null || said.refusal !== null || said.untested.length || (next && isDecision(next) && next.outcome === line.outcome)) continue;
      diverge(`The draft lets ${said.name} through at ${stage.name} in round ${round}, where it was refused.`);
    }
    if (said.led) consult(stage, said.led);
    untested.push(...said.untested);
    if (said.led?.dead === "unread" && said.missing.length === 0) {
      untold(stage, said.refusal!);
      break;
    }
    if (said.refusal !== null) {
      refused = said.refusal;
      missing = said.missing;
      go(stage, null, { outcome: said.name, line: null, recorded: true });
      break;
    }
    const goes = said.led!.target?.id ?? null;
    if (goes !== line.toStage) diverge(...otherWay(draft, stage, line, said.led!, said.name, { round, cap: cap(), current }, past));
    const went = take(stage, said);
    if (!went && line.toStage !== null) stopped = true;
    entered = line;
  }
  if (past.closedAt) {
    if (refused === null) untold(past.closedAt, `It was closed past its flow at ${past.closedAt.name}, so no outcome was recorded for it there.`);
  } else if (at && different !== null && refused === null && !stopped && !waiting) assume(lines.length);

  const result = refused !== null ? "refused" : different !== null ? "different" : untested.length ? "not_testable" : "same";
  return { result, why: refused ?? different ?? (untested.length ? untoldWords(untested) : null), path, missing, untested, because, currentValues };
}

const holds = (gate: string, stage: StageBlock, { kind, target }: Led): boolean => gatesHolding(kind, stage.kind, target, [{ gate }]).length > 0;

const unreadWords = ({ name }: StageBlock): string => judge(UNREAD_STAGE, { unread: "stage" }, { ref: "", stageName: name, round: 1 }).message;

const flowCap = (flow: Flow): number | null => {
  const cap = fieldValue(FLOW_FIELDS.find(({ key }) => key === "roundCap")!, flow.fields);
  return typeof cap === "number" ? cap : null;
};

/** The draft's paths for an outcome recorded under a name it may have had since changed: then those of its kind. */
function pathsCalled(stage: StageBlock, name: string, kind: unknown): readonly OutcomeBlock[] {
  const named = stage.outcomes.filter((path) => outcomeName(path) === name);
  if (named.length) return named;
  const first = stage.outcomes.find((path) => path.kind === kind);
  return first ? stage.outcomes.filter((path) => outcomeName(path) === outcomeName(first)) : [];
}

// ------------------------------------------------------------------------ a gate, as it was then

/** The gates whose facts were chosen by a setting of the stage, which the draft may have another of: read again from the same records. */
const BY_SETTING: ReadonlySet<string> = new Set(["check-evidence", "independent-review", "reviewers-pass"]);

type Judged = { readonly state: GateVerdict["state"] | "untold"; readonly message: string };

function judged(gate: GateBlock, stage: StageBlock, line: Line, entered: Line, facts: TicketFacts, past: PastTicket, round: number): Judged {
  const label = gateLabel(gate.kind);
  const about = { ref: past.ref, stageName: stage.name, round };
  // What an outcome asks itself is no block, and has no settings.
  const evaluator = flowBlock("gate", gate.kind) ? undefined : evaluatorOf(gate.kind);
  const read = evaluator ? { evaluator, settings: {} } : readGate(gate);
  if (!read) return { state: "untold", message: judge(gate.kind, null, about).message };
  if (line.gates === null) return { state: "untold", message: `Nothing was kept of what held as it left ${stage.name}, so whether ${label} was met cannot be told.` };
  const kept = (line.gates as unknown as GateResult[]).find((each) => each.gate === gate.kind)?.facts ?? null;
  if (kept && !BY_SETTING.has(gate.kind)) return judge(gate.kind, kept, about);
  try {
    return judge(gate.kind, read.evaluator.read(recordedEvidence(stage, line, entered, facts, past, kept, label), read.settings) as Record<string, unknown>, about);
  } catch (error) {
    if (error instanceof Untold) return { state: "untold", message: error.message };
    throw error;
  }
}

/** What a gate can still ask of a line of history. What nobody wrote down then is untold. */
function recordedEvidence(stage: StageBlock, line: Line, entered: Line, facts: TicketFacts, past: PastTicket, kept: GateResult["facts"], label: string): GateEvidence {
  const untold = (): never => { throw new Untold(`${label} was not judged as it left ${stage.name}, and nothing recorded says whether it was met then.`); };
  const definition = stage.unknown ? undefined : flowBlock("stage", stage.kind);
  const named = <R>(ids: readonly string[] | null, held: ReadonlyMap<string, R>): R[] => (ids ?? untold()).map((id) =>
    held.get(id) ?? (() => { throw new Untold(`Something recorded at ${stage.name} has not synced to this computer, so whether ${label} was met cannot be told.`); })());
  // As they were judged then: a stamp can be completed from what other lines say of its session.
  const stamped = new Map(((kept?.reviewers ?? []) as ReadonlyArray<{ reviews: readonly ReviewFact[] }>).flatMap(({ reviews }) => reviews.map((review) => [review.id, review])));
  return {
    settings: stage.unknown || !definition ? {} : filledFields(definition.fields, stage.fields),
    synced: () => kept?.synced !== false,
    worklog: untold,
    branch: () => {
      // Whatever gate it was read for then, the branch is the ticket's.
      const branch = [...(line.gates as unknown as GateResult[]).flatMap(({ facts: held }) => (held && "branch" in held ? [held.branch as string | null] : [])), past.branchAt(line.at)][0];
      return branch === undefined ? untold() : branch;
    },
    documentWrittenAt: (key) => (key === "plan" ? past.planAt(line.at) : untold()),
    reviews: () => named(line.reviewIds, past.reviews).map((review) => ({ ...review, ...stamped.get(review.id) })),
    checks: () => named(line.evidenceIds, past.checks),
    declaredFindings: untold,
    reviewers: () => {
      const { labels = [] } = (entered.detail ?? {}) as { labels?: string[] };
      return askedAtEntry(stage, { ...facts, labels }).reviewers ?? null;
    },
    builders: () => (kept && "builders" in kept ? kept.builders as BuilderStamp[] | null : untold()),
    unverifiedSessions: () => (kept?.unverifiedSessions as "refuse" | "allow" | undefined) ?? untold(),
    pullRequests: untold,
    criteria: untold,
    decidedBy: () => (line.detail?.person === undefined ? null : line.actor),
    coordination: untold,
  };
}

// ---------------------------------------------------------------------------------- words

/** The condition of the path taken, as something the ticket was, and the values it had. */
function turned({ tried }: Led, current: ReadonlySet<string>, clause: string, otherwise: string): [string, readonly string[]] {
  const tests = (tried.find(({ holds }) => holds)?.when ?? []) as readonly ConditionTest[];
  if (tests.length === 0) return [otherwise, []];
  const words = tests.map(({ of, anyOf, not }) => {
    const [has, hasNot, was, now] = current.has(of) ? ["carries", "does not carry", "is", " now"] : ["carried", "did not carry", "was", ""];
    return `${of === "label" ? `it ${not ? hasNot : has} the label` : `its ${of === "kind" ? "task type" : of} ${was}${not ? " not" : ""}`} ${anyOf.join(" or ")}${now}`;
  });
  const said = listed(words);
  return [`${said[0]!.toUpperCase()}${said.slice(1)}, so ${clause}.`, tests.filter(({ not }) => !not).flatMap(({ anyOf }) => anyOf)];
}

/** Why the draft sends an outcome another way than it went. */
function otherWay(draft: Flow, stage: StageBlock, line: Line, led: Led, name: string, { round, cap, current }: { round: number; cap: number | null; current: ReadonlySet<string> }, past: PastTicket): [string, readonly string[]] {
  const goes = led.target?.name;
  const from = `${name} from ${stage.name}`;
  if (led.atCap) return [`The draft allows ${cap} ${cap === 1 ? "round" : "rounds"}, so ${from} in round ${round} ${goes ? `goes to ${goes}` : `waits on ${led.atCap.waitsOn}`}.`, []];
  if (line.detail?.cap !== undefined) return [`The draft allows ${cap === null ? "more" : cap} rounds, so ${from} in round ${round} goes to ${goes} without reaching the cap.`, []];
  const went = past.stageName(line, line.toStage!);
  return turned(led, current, `${from} goes to ${goes}`, draft.stages.some(({ id }) => id === line.toStage) ? `In the draft ${from} goes to ${goes}, not to ${went}.` : `${went} is not in the draft, so ${from} goes to ${goes}.`);
}

/** The first of what nothing recorded can tell, with any other gate of the same stage and round. */
function untoldWords(untested: readonly UntestedGate[]): string {
  const [first] = untested;
  const same = untested.filter(({ label, stage, round }) => label !== null && stage.id === first!.stage.id && round === first!.round);
  return first!.label === null || same.length < 2 ? first!.message
    : `At ${first!.stage.name}, round ${first!.round}: ${listed(same.map(({ label }) => label!))} were not judged then, and nothing recorded says whether they were met.`;
}

/** What a gate found, without what an agent was told to do about it. */
function foundWords(message: string): string {
  const [first] = message.split(/(?<=[.!?])\s+/);
  const found = first!.replace(/: staple .*$/, "");
  return /[.!?]$/.test(found) ? found : `${found}.`;
}
