/**
 * The Flows lens' metrics (`contract.ts`, `FlowsReport`), pure: rows in, figures out.
 *
 * A flow is `(workspace, flowId)` throughout: two workspaces of a hub can hold one flow id.
 *
 * ## A visit
 *
 * A ticket's history is walked in the order its `state_version` gives, and each stay at a stage is
 * one visit, counted in the period it ended in. A move to another version that keeps the stage goes
 * on with the visit. A status past the flow that finishes the ticket ends it, and reopening the
 * ticket begins another.
 *
 * ## Clocks that disagree
 *
 * Two lines in order can carry instants that are not, when two devices wrote them. A line is then
 * taken to have happened when the one before it did: no visit is negative and none overlaps the
 * next, and the visits on both sides of it are counted as skewed.
 */
import { categoryAt, gatesHolding } from "../flow-outcomes.js";
import type { StageBlock } from "../flows/model.js";
import { flowBlock } from "../flows/registry.js";
import { capStanding } from "../ticket-flow.js";
import { StapleError } from "../types.js";
import type { AnalyticsWorkspaceRef, FlowCapRow, FlowGateRow, FlowMoveRow, FlowsReport, FlowStageTime, FlowWaitingRow } from "./contract.js";
import type { FlowLine, FlowRows, FlowTicket, FlowVersionRow, Work } from "./flow-rows.js";
import { bucketKey, quantileOf, resolvePeriodOver, round2, type AnalyticsQuery } from "./metrics.js";

export interface FlowsQuery extends Omit<AnalyticsQuery, "rules"> {
  /** `<workspace>:<flow id>`; absent for every flow. */
  readonly flow?: string;
  readonly version?: string;
}

const HOUR = 3_600_000;
/** Within this, two clocks agree (`design/timing-semantics.md`). */
const TOLERANCE_MS = 1000;
const ms = (iso: string): number => Date.parse(iso);

interface Visit {
  readonly flowId: string;
  readonly versionId: string;
  readonly stage: string;
  readonly from: number;
  readonly to: number;
  readonly skewed: boolean;
}

interface Finish {
  readonly flowId: string;
  readonly versionId: string;
  readonly at: number;
  readonly round: number;
  readonly pastFlow: boolean;
}

interface Walk {
  readonly visits: readonly Visit[];
  /** When it came to the stage it is at; null once it has ended. */
  readonly since: number | null;
  /** Its last finish, unless it was reopened since. */
  readonly finish: Finish | null;
}

type StageAt = (flowId: string, versionId: string, stage: string) => StageBlock | null;

const RESOLVED: ReadonlySet<unknown> = new Set(["done", "cancelled"]);

function walk(ticket: FlowTicket, stageAt: StageAt): Walk {
  const visits: Visit[] = [];
  let here: { flowId: string; versionId: string; stage: string; from: number; skewed: boolean } | null = null;
  let finish: Finish | null = null;
  let clock = -Infinity;

  const leave = (to: number, skewed: boolean): void => {
    if (here) visits.push({ ...here, to, skewed: here.skewed || skewed });
    here = null;
  };
  ticket.lines.forEach((line, index) => {
    const to = line.kind === "enter" ? line.stage : line.toStage;
    const status = line.kind === "override" ? line.detail.toCategory : undefined;
    if (line.kind === "refused" || (to === null && status === undefined)) return;
    const skewed = clock - ms(line.at) > TOLERANCE_MS;
    const at = Math.max(clock, ms(line.at));
    clock = at;
    if (to === null) {
      // From one finished status to another, it stays finished when it was.
      if (RESOLVED.has(status) && !(finish && status === "done")) {
        leave(at, skewed);
        finish = status === "done" ? { flowId: line.flowId, versionId: line.versionId, at, round: line.round, pastFlow: true } : null;
      } else if (here === null && !RESOLVED.has(status)) {
        finish = null;
        here = { flowId: line.flowId, versionId: line.versionId, stage: line.stage, from: at, skewed };
      }
      return;
    }
    const held = here as { flowId: string; stage: string } | null;
    // The second of two first claims made apart is the same stay as well.
    if ((line.kind === "move" || line.kind === "enter") && held?.stage === to && held.flowId === line.flowId) {
      here = { ...here!, versionId: line.versionId };
      return;
    }
    leave(at, skewed);
    finish = null;
    const stage = stageAt(line.flowId, line.versionId, to);
    // A flow this build cannot read does not say where it ends. The ticket's own status does, of its last line.
    const end = stage ? categoryAt(stage) : index === ticket.lines.length - 1 && RESOLVED.has(ticket.category) ? ticket.category : null;
    if (!RESOLVED.has(end)) here = { flowId: line.flowId, versionId: line.versionId, stage: to, from: at, skewed };
    else if (end === "done") finish = { flowId: line.flowId, versionId: line.versionId, at, round: line.round, pastFlow: false };
  });
  return { visits, since: (here as { from: number } | null)?.from ?? null, finish };
}

/**
 * How much of `[from, to)` agents worked, in milliseconds: each attempt's hours by the share of its
 * span that falls in it, as the other lenses share an attempt out over days. Where two attempts
 * overlap, the time counts once.
 */
function workedWithin(work: readonly Work[], from: number, to: number): number {
  let worked = 0;
  let upTo = from;
  for (const attempt of [...work].sort((a, b) => a.from - b.from)) {
    const begin = Math.max(attempt.from, upTo);
    const stop = Math.min(attempt.to, to);
    if (stop <= begin) continue;
    worked += (attempt.effort * (stop - begin)) / (attempt.to - attempt.from);
    upTo = stop;
  }
  return worked;
}

/** The gates that stopped a refused outcome, and all that held it either way. */
function holding(line: FlowLine, stageAt: StageAt) {
  const kind = (line.tried.find(({ holds }) => holds !== false) ?? line.tried.at(-1))?.kind ?? line.outcome ?? "";
  const stage = stageAt(line.flowId, line.versionId, line.stage);
  const target = line.toStage === null ? null : stageAt(line.flowId, line.versionId, line.toStage);
  const held = stage ? gatesHolding(kind, stage.kind, target, line.gates) : line.gates;
  const failed = held.filter(({ state }) => state !== "met");
  return { held, failed, noPath: line.kind === "refused" && (failed.length === 0 || (line.tried.length > 0 && !line.tried.some(({ holds }) => holds === true))) };
}

const gateLabel = (gate: string): string => flowBlock("gate", gate)?.label ?? gate.replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase());

/** Tickets in the order they are first added, each once. */
class Tickets {
  private readonly seen = new Set<string>();
  add(identifier: string): void {
    this.seen.add(identifier);
  }
  get refs(): string[] {
    return [...this.seen];
  }
}

function upsert<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const held = map.get(key) ?? make();
  map.set(key, held);
  return held;
}

export function flowsReport(
  workspaces: readonly FlowRows[],
  scope: { kind: "hub" | "workspace"; workspaces: readonly AnalyticsWorkspaceRef[] },
  query: FlowsQuery,
): FlowsReport {
  const now = ms(query.now);
  const { period, zone, window } = resolvePeriodOver((zone) => {
    const days = workspaces.flatMap(({ tickets }) => tickets.flatMap(({ lines }) => lines.map(({ at }) => at))).sort();
    return { first: days.length ? zone.dateOf(days[0]!) : null, last: days.length ? zone.dateOf(days.at(-1)!) : null };
  }, query);
  const flows = workspaces.flatMap(({ slug, versions, tickets }) => choices(slug, versions, tickets));
  const selected = selectedIn(flows, query);
  const inPeriod = (at: number): boolean => at >= window.startMs && at < window.endMs;

  const finished: Array<{ ref: string; at: number; round: number; pastFlow: boolean; took: number }> = [];
  const stages = new Map<string, { workspace: string; flowId: string; stage: string; elapsed: number[]; worked: number[]; tickets: Tickets; person: boolean; name: string; order: number }>();
  const gates = new Map<string | null, { refused: number; of: number; missing: number; unverifiable: number; tickets: Tickets }>();
  const refusing = new Tickets();
  const capped = new Tickets();
  const caps: FlowCapRow[] = [];
  const moves = new Map<string, Omit<FlowMoveRow, "tickets" | "count" | "lastAt"> & { at: string[]; tickets: Tickets }>();
  const waiting: FlowWaitingRow[] = [];
  let refusals = 0;
  let outcomes = 0;
  let skewedVisits = 0;

  for (const { slug, versions, tickets } of workspaces) {
    if (selected && selected.workspace !== slug) continue;
    const wanted = (flowId: string, versionId: string): boolean =>
      !selected || (selected.flowId === flowId && (selected.versionId === null || selected.versionId === versionId));
    const byVersion = new Map(versions.map((version) => [`${version.flowId}/${version.versionId}`, version]));
    const versionOf = (flowId: string, versionId: string): FlowVersionRow | undefined => byVersion.get(`${flowId}/${versionId}`);
    const stageAt: StageAt = (flowId, versionId, stage) => versionOf(flowId, versionId)?.flow?.stages.find(({ id }) => id === stage) ?? null;

    for (const ticket of tickets) {
      const ref = ticket.identifier;
      const { visits, since, finish } = walk(ticket, stageAt);

      if (finish && inPeriod(finish.at) && wanted(finish.flowId, finish.versionId)) {
        // A ticket a person put on the flow was claimed before its history began.
        const claimed = Math.min(ms(ticket.lines[0]!.at), ticket.startedAt === null ? Infinity : ms(ticket.startedAt));
        finished.push({ ref, at: finish.at, round: finish.round, pastFlow: finish.pastFlow, took: finish.at - claimed });
      }

      for (const visit of visits) {
        if (!inPeriod(visit.to) || !wanted(visit.flowId, visit.versionId)) continue;
        const stage = stageAt(visit.flowId, visit.versionId, visit.stage);
        const row = upsert(stages, `${slug}/${visit.flowId}/${visit.stage}`, () => ({
          workspace: slug, flowId: visit.flowId, stage: visit.stage, elapsed: [], worked: [], tickets: new Tickets(), person: false, name: visit.stage,
          order: placeOf(versions, visit.flowId, visit.stage),
        }));
        if (stage) Object.assign(row, { person: stage.kind === "person", name: stage.name });
        row.elapsed.push(visit.to - visit.from);
        row.worked.push(workedWithin(ticket.work, visit.from, visit.to));
        row.tickets.add(ref);
        if (visit.skewed) skewedVisits += 1;
      }

      for (const line of ticket.lines) {
        if (!inPeriod(ms(line.at))) continue;
        const from = line.kind === "move" ? (line.detail.from as { flowId?: string; versionId?: string } | null | undefined) : null;
        // A choice between two places a sync brought together is not a person moving the ticket.
        if (from?.versionId && from.flowId === line.flowId && from.versionId !== line.versionId && line.detail.settled !== true && (wanted(line.flowId, line.versionId) || wanted(line.flowId, from.versionId))) {
          const row = upsert(moves, `${slug}/${line.flowId}/${from.versionId}/${line.versionId}`, () => ({
            workspace: slug, flowId: line.flowId, from: versionOf(line.flowId, from.versionId!)?.number ?? null, to: versionOf(line.flowId, line.versionId)?.number ?? null, at: [], tickets: new Tickets(),
          }));
          row.at.push(line.at);
          row.tickets.add(ref);
        }
        if (!wanted(line.flowId, line.versionId)) continue;

        const cap = line.detail.cap as { waitsOn?: string | null } | undefined;
        if (cap) {
          capped.add(ref);
          const nameOf = (id: string): string => stageAt(line.flowId, line.versionId, id)?.name ?? id;
          caps.push({ workspace: slug, identifier: ref, at: line.at, stage: nameOf(line.stage), escalatedTo: cap.waitsOn ?? (line.toStage === null ? "a person" : nameOf(line.toStage)) });
        }

        if (line.outcome === null) continue;
        const { held, failed, noPath } = holding(line, stageAt);
        outcomes += 1;
        for (const { gate } of held) upsert(gates, gate, newGate).of += 1;
        if (line.kind !== "refused") continue;
        refusals += 1;
        refusing.add(ref);
        const refusedBy = [...failed, ...(noPath ? [{ gate: null, state: "" }] : [])];
        for (const { gate, state } of refusedBy) {
          const row = upsert(gates, gate, newGate);
          row.refused += 1;
          if (state === "missing") row.missing += 1;
          if (state === "unverifiable") row.unverifiable += 1;
          row.tickets.add(ref);
        }
      }

      if (since !== null && ticket.category !== null && !RESOLVED.has(ticket.category) && ticket.flowId && ticket.versionId && ticket.stage && wanted(ticket.flowId, ticket.versionId)) {
        const stage = stageAt(ticket.flowId, ticket.versionId, ticket.stage);
        waiting.push({
          workspace: slug, identifier: ref, title: ticket.title, stage: stage?.name ?? ticket.stage, person: stage?.kind === "person", round: ticket.round,
          atCap: ticket.category === "blocked" && capStanding(ticket.lines, ticket) !== null,
          since: new Date(since).toISOString(), hours: round2(Math.max(0, now - since) / HOUR),
        });
      }
    }
  }

  finished.sort((a, b) => a.at - b.at);
  const most = Math.max(0, ...finished.map(({ round }) => round));
  const flowOrder = new Map(flows.map((flow, index) => [`${flow.workspace}/${flow.flowId}`, index]));
  const refsOf = (list: ReadonlyArray<{ ref: string }>): string[] => list.map(({ ref }) => ref);
  const hours = (values: readonly number[]): number | null => {
    const median = quantileOf(values, 50);
    return median === null ? null : round2(median / HOUR);
  };

  return {
    asOf: query.now,
    scope,
    period,
    flows,
    selected,
    finished: {
      count: finished.length,
      pastFlow: finished.filter(({ pastFlow }) => pastFlow).length,
      medianHours: hours(finished.map(({ took }) => took)),
      averageRounds: finished.length ? round2(finished.reduce((sum, { round }) => sum + round, 0) / finished.length) : null,
      tickets: refsOf(finished),
    },
    rounds: Array.from({ length: most }, (_, index) => {
      const took = finished.filter(({ round }) => round === index + 1);
      return { rounds: index + 1, count: took.length, tickets: refsOf(took) };
    }),
    refusals: { count: refusals, outcomes, tickets: refusing.refs },
    gates: [...gates].flatMap(([gate, { tickets, of, ...row }]): FlowGateRow[] =>
      row.refused === 0 ? [] : [{ gate, label: gate === null ? "No path takes it" : gateLabel(gate), ...row, of: gate === null ? outcomes : of, tickets: tickets.refs }])
      .sort((a, b) => b.refused - a.refused || a.label.localeCompare(b.label)),
    caps: { tickets: capped.refs, rows: caps.sort((a, b) => (a.at < b.at ? 1 : -1)) },
    moves: [...moves.values()].map(({ at, tickets, ...row }) => ({ ...row, count: at.length, lastAt: [...at].sort().at(-1)!, tickets: tickets.refs })).sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1)),
    stages: [...stages.values()]
      .sort((a, b) => flowOrder.get(`${a.workspace}/${a.flowId}`)! - flowOrder.get(`${b.workspace}/${b.flowId}`)! || a.order - b.order)
      .map(({ elapsed, worked, tickets, order: _, ...row }): FlowStageTime => ({
        ...row, visits: elapsed.length, medianHours: hours(elapsed)!, medianAgentHours: row.person ? null : hours(worked), tickets: tickets.refs,
      })),
    skewedVisits,
    waiting: waiting.sort((a, b) => b.hours - a.hours || a.identifier.localeCompare(b.identifier)),
    series: seriesOf(window.days, (day) => bucketKey(day, period.bucket), finished.map(({ ref, at }) => ({ ref, day: zone.dateOf(at) }))),
  };
}

const newGate = () => ({ refused: 0, of: 0, missing: 0, unverifiable: 0, tickets: new Tickets() });

/** The version in effect; the last one when none is. */
const headOf = (versions: readonly FlowVersionRow[], flowId: string): FlowVersionRow | undefined => {
  const own = versions.filter((version) => version.flowId === flowId);
  return own.find(({ head }) => head) ?? own.at(-1);
};

/** A stage's place in the version in effect. One it no longer has comes after them all. */
function placeOf(versions: readonly FlowVersionRow[], flowId: string, stage: string): number {
  const place = headOf(versions, flowId)?.flow?.stages.findIndex(({ id }) => id === stage) ?? -1;
  return place < 0 ? Number.MAX_SAFE_INTEGER : place;
}

/** The flows of one workspace by name. A removed one is there while a ticket has been on it. */
function choices(workspace: string, versions: readonly FlowVersionRow[], tickets: readonly FlowTicket[]): FlowsReport["flows"] {
  const used = new Set(tickets.flatMap(({ lines }) => lines.map(({ flowId }) => flowId)));
  return [...new Set([...versions.filter(({ retired }) => !retired).map(({ flowId }) => flowId), ...used])]
    .map((flowId) => ({
      workspace, flowId, name: headOf(versions, flowId)?.flow?.name ?? null,
      versions: versions.filter((version) => version.flowId === flowId).map(({ versionId, number }) => ({ versionId, number })),
    }))
    .sort((a, b) => (a.name ?? "~").localeCompare(b.name ?? "~") || (a.flowId < b.flowId ? -1 : 1));
}

function selectedIn(flows: FlowsReport["flows"], { flow, version }: FlowsQuery): FlowsReport["selected"] {
  if (!flow) return null;
  const at = flow.indexOf(":");
  if (at < 1) throw new StapleError("validation", `flow takes <workspace>:<flow id>; got "${flow}".`);
  const found = flows.find(({ workspace, flowId }) => workspace === flow.slice(0, at) && flowId === flow.slice(at + 1));
  if (!found) return null;
  return { workspace: found.workspace, flowId: found.flowId, versionId: found.versions.some(({ versionId }) => versionId === version) ? version! : null };
}

function seriesOf(days: readonly string[], keyOf: (day: string) => string, finished: ReadonlyArray<{ ref: string; day: string }>): FlowsReport["series"] {
  const onDay = new Map<string, string[]>();
  for (const { ref, day } of finished) upsert(onDay, day, () => []).push(ref);
  const out: Array<{ key: string; start: string; end: string; tickets: string[] }> = [];
  for (const day of days) {
    const key = keyOf(day);
    let point = out.at(-1);
    if (point?.key !== key) out.push((point = { key, start: day, end: day, tickets: [] }));
    point!.end = day;
    point!.tickets.push(...(onDay.get(day) ?? []));
  }
  return out.map(({ key: _, tickets, ...point }) => ({ ...point, finished: tickets.length, tickets }));
}
