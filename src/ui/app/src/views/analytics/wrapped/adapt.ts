/**
 * WHAT THE SERVER ANSWERED, as the chapters read it (`types.ts`). Pure: it renames, groups and
 * leaves out; every figure is the server's own.
 *
 * Model strings are grouped into families as the Overview groups them. The peak's lanes are turned
 * round the peak, and its instant is said in the report's time zone. A section with nothing in it
 * becomes null, so its chapter is left out.
 */
import type { Caveat, RoiLens, WrappedReport as Answer } from "@/lib/analytics-api";
import { caveatSentence, featureTitle, kindParts, modelFamily, plural, priorityParts } from "../overview-data";
import type { FleetYear, LocalTokens, ModelYear, PeakMoment, ReturnEnd, ReturnYear, TicketExtreme, WrappedReport } from "./types";

type Ref = { readonly slug: string; readonly prefix: string };

/** Model families with a row of their own; the ones after them are "Other models". */
const FAMILIES = 6;
const HARNESSES: Readonly<Record<string, string>> = { claude_code: "Claude Code", codex: "Codex", gemini: "Gemini CLI", gemini_cli: "Gemini CLI", cursor: "Cursor", opencode: "OpenCode", copilot: "Copilot CLI" };
const harnessName = (id: string): string => HARNESSES[id] ?? `${id.charAt(0).toUpperCase()}${id.slice(1).replace(/[-_]/g, " ")}`;
const round = (value: number): number => Math.round(value * 100) / 100;
const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);

/**
 * `registry` is every workspace the page knows, in its fixed order. A workspace the answer names
 * and the registry does not is put after them, so it still has a letter of its own.
 */
export function adaptWrapped(answer: Answer, registry: readonly Ref[]): WrappedReport {
  const { year, edition, period, delivery, capacity, streaks, records, comparison, shareOfHub, highlights } = answer;
  const known = new Set(registry.map((row) => row.slug));
  const hub = [...registry, ...answer.scope.workspaces.filter((row) => !known.has(row.slug))].map(({ slug, prefix }) => ({ slug, prefix }));
  const only = answer.scope.workspaces[0];
  const { deltas } = comparison;
  return {
    sample: false,
    edition,
    year,
    workspace: edition === "workspace" && only ? { slug: only.slug, prefix: only.prefix } : null,
    hub,
    period: { from: period.from, to: period.to, days: period.days, complete: answer.complete },
    activeYears: answer.availableYears,
    now: { done: delivery.done, created: delivery.created, epicsDone: delivery.epicsDone, bugsFixed: delivery.bugsFixed, agentHours: capacity.agentHours, activeDays: delivery.daysWithDone },
    before: comparison.hasPriorActivity
      ? { done: delivery.done - deltas.done, epicsDone: delivery.epicsDone - deltas.epicsDone, bugsFixed: delivery.bugsFixed - deltas.bugsFixed, agentHours: round(capacity.agentHours - deltas.agentHours) }
      : null,
    months: answer.months.map((point) => ({ month: Number(point.month) - 1, done: point.done, agentHours: point.agentHours, previousDone: point.previousDone })),
    days: answer.dailyDone,
    streak: streaks.longestShippingSpan ? { days: streaks.longestShippingDays, ...streaks.longestShippingSpan } : null,
    bestDay: delivery.bestDay,
    workspaces: answer.workspaces
      .filter((row) => row.done > 0 || row.agentHours > 0)
      .map(({ slug, prefix, done, agentHours, epicsDone }) => ({ slug, prefix, done, agentHours, epicsDone }))
      .sort((a, b) => b.agentHours - a.agentHours || b.done - a.done || a.slug.localeCompare(b.slug)),
    // The whole of a hub of one says nothing.
    share:
      edition === "workspace" && shareOfHub && shareOfHub.of > 1 && shareOfHub.agentHoursShare !== null
        ? { hours: shareOfHub.agentHoursShare, tickets: shareOfHub.doneShare ?? 0, rank: shareOfHub.rank, of: shareOfHub.of, hubHours: shareOfHub.hubAgentHours, hubDone: shareOfHub.hubDone }
        : null,
    byKind: kindParts(answer).map(({ id, label, value }) => ({ id, label, count: value })).sort((a, b) => b.count - a.count),
    byPriority: priorityParts(answer).map(({ id, label, value }) => ({ id, label, count: value })),
    // The server lists every epic that moved in the year: the ones shipped are the ones it closed.
    epics: answer.epics
      .flatMap((row) => (row.completedOn !== null && row.completedOn >= period.from && row.completedOn <= period.to ? [{ workspace: row.workspace, ref: row.identifier, title: featureTitle(row.title), closedOn: row.completedOn, tickets: row.descendantsDone, agentHours: row.agentHours }] : []))
      .sort((a, b) => b.agentHours - a.agentHours || b.tickets - a.tickets),
    milestones: answer.milestones.items.map((row) => ({ workspace: row.workspace, ref: row.identifier, title: row.title, reachedOn: row.completedOn, criteria: row.criteriaTotal, verified: Math.min(row.criteriaVerified, row.criteriaTotal) })),
    bursts: answer.sprints.map((row) => ({ from: row.start, to: row.end, days: row.days, done: row.done, agentHours: row.agentHours, best: row.bestDay })),
    peak: peakOf(answer),
    record: { comments: answer.record.comments, documents: answer.record.documents, files: answer.record.files },
    gates: answer.decisions.gatesResolved,
    rhythm: answer.rhythm.heatmap,
    fastest: extreme(records.fastestTicket, records.fastestTicket?.cycleHours),
    marathon: records.marathonTicket && records.marathonTicket.agentHours > 0 ? extreme(records.marathonTicket, records.marathonTicket.agentHours) : null,
    returns: returnsOf(answer),
    fleet: edition === "workspace" || capacity.attempts === 0 ? null : fleetOf(answer),
    tokens: tokensOf(answer),
    equivalents: { weekHours: answer.definitions.fteHoursPerWeek, workWeeks: highlights.equivalents.workWeeks, novels: highlights.equivalents.outputTokenNovels },
    archetype: highlights.archetype.id === "empty" ? null : highlights.archetype,
    limits: answer.caveats.flatMap((caveat) => {
      const sentence = limitSentence(caveat, answer);
      return caveat.count > 0 && sentence !== "" ? [{ code: caveat.code, sentence }] : [];
    }),
  };
}

function extreme(ticket: { readonly workspace: string; readonly identifier: string; readonly title: string } | null, hours: number | undefined): TicketExtreme | null {
  return ticket && hours !== undefined ? { workspace: ticket.workspace, ref: ticket.identifier, title: ticket.title, hours } : null;
}

function peakOf({ capacity, peakMoment, peakLanes, period }: Answer): PeakMoment | null {
  const { count, at } = capacity.peakConcurrency;
  // One agent working is not a moment.
  if (count < 2 || at === null || !peakMoment || peakLanes.length === 0) return null;
  const moment = new Date(at);
  const inZone = (locale: string, options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(locale, { timeZone: period.tz, ...options }).format(moment);
  return {
    count,
    date: inZone("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }),
    time: inZone("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase().replace(/\s/g, " "),
    windowMinutes: peakMoment.windowMinutes,
    lanes: peakLanes.map((lane) => ({ workspace: lane.workspace, from: lane.startMinute - peakMoment.peakMinute, to: lane.endMinute - peakMoment.peakMinute })),
  };
}

function returnsOf({ roi, edition, shareOfHub }: Answer): ReturnYear | null {
  if (!roi || roi.measured.spendStatus === "unknown" || roi.measured.returnOnTotalCost === null) return null;
  const end = (lens: RoiLens): ReturnEnd => ({ multiple: lens.returnOnTotalCost ?? 0, worth: lens.value });
  return {
    measured: end(roi.measured),
    // With nothing estimated there is no planned count: the server's 0 is "nothing counted", not a return of 0×.
    planned: roi.planned.valueHours > 0 && roi.planned.returnOnTotalCost !== null ? end(roi.planned) : null,
    spend: roi.measured.totalCost,
    localOnly: roi.expenditure?.localOnly,
    invoice: roi.expenditure?.entries.some(line => line.invoiceAmount !== null),
    currency: roi.currency,
    ownTime: roi.measured.director.cost > 0,
    prorated: edition === "workspace" && shareOfHub !== null && shareOfHub.of > 1,
  };
}

function fleetOf({ ai, capacity, reliability, autopilot, estimates }: Answer): FleetYear {
  const families = new Map<string, { agentHours: number; attempts: number; completed: number; months: number[] }>();
  const family = (label: string) => {
    const held = families.get(label) ?? { agentHours: 0, attempts: 0, completed: 0, months: new Array<number>(12).fill(0) };
    families.set(label, held);
    return held;
  };
  let unloggedHours = 0;
  const unloggedMonths = new Array<number>(12).fill(0);
  for (const row of capacity.byModel) {
    if (row.model === null) {
      unloggedHours += row.agentHours;
      continue;
    }
    const held = family(modelFamily(row.model, row.harness));
    held.agentHours += row.agentHours;
    held.attempts += row.attempts;
    held.completed += row.completed;
  }
  for (const point of ai.modelShift) {
    const months = point.model === null ? unloggedMonths : family(modelFamily(point.model, null)).months;
    months[Number(point.month) - 1]! += point.agentHours;
  }
  const ranked = [...families].map(([label, row]): ModelYear => ({ id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), label, ...row })).sort((a, b) => b.agentHours - a.agentHours || b.attempts - a.attempts || a.label.localeCompare(b.label));
  const small = ranked.length > FAMILIES ? ranked.slice(FAMILIES - 1) : [];
  const models = small.length === 0 ? ranked : [
    ...ranked.slice(0, FAMILIES - 1),
    { id: "other-models", label: "Other models", agentHours: total(small.map((row) => row.agentHours)), attempts: total(small.map((row) => row.attempts)), completed: total(small.map((row) => row.completed)), months: unloggedMonths.map((_, month) => total(small.map((row) => row.months[month]!))) },
  ];
  const { open, ...outcomes } = reliability.outcomes;
  return {
    agents: ai.distinctAgents,
    attempts: capacity.attempts,
    workerHours: ai.workerHours,
    orchestratorHours: ai.orchestrationHours,
    outcomes,
    stillRunning: open,
    models,
    modelFamilies: ranked.length,
    unloggedHours: round(unloggedHours),
    unloggedMonths,
    harnesses: ai.harnesses.map((row) => ({ label: harnessName(row.harness), agentHours: row.agentHours })),
    autopilot: autopilot.runs > 0 && autopilot.ticketsLanded > 0 ? { runs: autopilot.runs, landed: autopilot.ticketsLanded, longestRunTickets: autopilot.longestRunTickets, longestRunHours: autopilot.longestRunHours } : null,
    calibration: estimates.pairs.n > 0 && estimates.pairs.medianRatio !== null ? { pairs: estimates.pairs.n, medianRatio: estimates.pairs.medianRatio, under: estimates.pairs.underEstimate, bins: ai.calibrationBins } : null,
  };
}

function tokensOf({ localUsage: row, edition, period }: Answer): LocalTokens | null {
  if (edition === "workspace" || !row || !row.totalTokens) return null;
  return {
    // Said only when the ledger joined the year late.
    since: row.since !== null && row.since > period.from ? row.since : null,
    total: row.totalTokens,
    input: row.inputTokens,
    cacheRead: row.cacheReadTokens,
    cacheWrite: row.cacheWriteTokens,
    output: row.outputTokens,
    reasoning: row.reasoningTokens,
    cacheHitRate: row.cacheHitRate,
    cost: row.recordedCost !== null && row.currency !== null ? { amount: row.recordedCost, currency: row.currency } : null,
    heaviest: row.heaviestDay ? { date: row.heaviestDay.date, tokens: row.heaviestDay.totalTokens } : null,
  };
}

/** A limit as one plain sentence, or "" when the page says it another way. It never names a workspace, so it is safe with names hidden. */
function limitSentence(caveat: Caveat, { definitions, scope }: Answer): string {
  switch (caveat.code) {
    case "hub_incomplete":
      return `${plural(caveat.count, "workspace")} could not be opened on this computer, so the share is of the others.`;
    case "default_cost_model":
      return "Some of the rates are Staple's own starting figures, not yours.";
    case "no_ai_spend":
      return "AI expenditure is incomplete for this year. Return is hidden until the missing spend is resolved.";
    case "local_usage_partial":
      return `${caveat.count.toLocaleString("en-US")}${caveat.of ? ` of ${caveat.of.toLocaleString("en-US")}` : ""} requests did not report their tokens.`;
    case "local_cost_mixed_currencies":
      return `Costs were recorded in ${caveat.count} currencies, so they are not added up.`;
    case "local_cost_session_snapshot":
      return `The cost of ${plural(caveat.count, "session")} is a running total, which can count use outside this year.`;
    case "local_cost_estimated":
      return "Part of the recorded cost is an estimate, not a bill.";
    default:
      // The Overview's words, without the names it would list.
      return caveatSentence(caveat, { definitions, scope: { ...scope, workspaces: [] } });
  }
}
