/**
 * The Flows lens' adapter: `GET /api/analytics/flows` (`FlowsReport`) as the shapes the widgets
 * draw and the sentences over them. Pure functions, no React.
 */
import type { ColumnPoint } from "@/components/analytics/ColumnChart";
import { formatSpan } from "@/components/analytics/format";
import type { WidgetTable } from "@/components/analytics/Widget";
import type { AnalyticsQuery, FlowAsk, FlowChoice, FlowGateRow, FlowsReport, FlowStageTime } from "@/lib/analytics-api";
import { answers, plural, slots } from "./overview-data";
import type { PeriodAsk } from "./period";

export const flowKey = ({ workspace, flowId }: { workspace: string; flowId: string }): string => `${workspace}:${flowId}`;
export const flowName = ({ name, flowId }: Pick<FlowChoice, "name" | "flowId">): string => name ?? `Flow ${flowId.slice(0, 8)}`;

/** The flow the lens is on: the one asked for, or the only one there is. */
export function flowInView(flows: readonly FlowChoice[], flow: string): FlowChoice | null {
  return flows.find((each) => flowKey(each) === flow) ?? (flows.length === 1 ? flows[0]! : null);
}

/** Whether an answer is for what is asked now (`answers`, and the flow). A flow the answer does not list was answered with all of them. */
export function answersFlows(report: FlowsReport, query: AnalyticsQuery, { flow = "", version = "" }: FlowAsk, hubMode: boolean): boolean {
  const { selected } = report;
  const asked = report.flows.find((each) => flowKey(each) === flow);
  return answers(report, query, hubMode) && (selected ? flowKey(selected) : "") === (asked ? flow : "") && (selected?.versionId ?? "") === (asked?.versions.some(({ versionId }) => versionId === version) ? version : "");
}

/** Nothing in the period, and nothing at a stage now. */
export const isEmptyFlows = (report: FlowsReport): boolean =>
  report.finished.count === 0 && report.refusals.outcomes === 0 && report.stages.length === 0 && report.moves.length === 0 && report.waiting.length === 0;

const PERIOD_WORDS: Record<Exclude<PeriodAsk["preset"], "custom">, string> = {
  "7d": "in the last 7 days", "30d": "in the last 30 days", "90d": "in the last 90 days", ytd: "this year", all: "on this computer",
};
export const periodWords = ({ preset }: PeriodAsk): string => (preset === "custom" ? "between these days" : PERIOD_WORDS[preset]);

/** `Sam`'s stage is said once: "Approval holds a ticket longest, and it is a person's stage." */
export function stagesSentence(stages: readonly FlowStageTime[]): string {
  const longest = stages.reduce((most, each) => (each.medianHours > most.medianHours ? each : most));
  return `${longest.name} holds a ticket longest${longest.person ? ", and it is a person’s stage" : ""}.`;
}

/** Stages under their flow, when the figures are for more than one. */
export function stageGroups({ stages, flows, scope }: Pick<FlowsReport, "stages" | "flows" | "scope">): Array<{ key: string; title: string | null; stages: FlowStageTime[] }> {
  const groups = new Map<string, FlowStageTime[]>();
  for (const stage of stages) groups.set(flowKey(stage), [...(groups.get(flowKey(stage)) ?? []), stage]);
  return [...groups].map(([key, own]) => {
    const flow = flows.find((each) => flowKey(each) === key)!;
    return { key, stages: own, title: groups.size < 2 ? null : `${flowName(flow)}${scope.kind === "hub" ? ` · ${flow.workspace}` : ""}` };
  });
}

export function stagesTable({ stages, flows, scope }: Pick<FlowsReport, "stages" | "flows" | "scope">): WidgetTable {
  const groups = stageGroups({ stages, flows, scope });
  return {
    columns: [...(groups.length > 1 ? ["Flow"] : []), "Stage", "Visits", "At the stage", "Agent at work"],
    rows: groups.flatMap(({ title, stages: own }) =>
      own.map((stage) => [...(title === null ? [] : [title]), stage.name, stage.visits, formatSpan(stage.medianHours), stage.medianAgentHours === null ? "A person’s stage" : formatSpan(stage.medianAgentHours)])),
  };
}

const COUNTED = ["", "one ticket", "two tickets", "three tickets", "four tickets", "five tickets"];
export const WAITING_SHOWN = 5;
export const waitingSentence = (count: number): string =>
  count === 1 ? "The one ticket at a stage now." : `The ${COUNTED[Math.min(count, WAITING_SHOWN)]} that have sat longest.`;

export const roundWords = (rounds: number): string => plural(rounds, "round");
export const roundsSentence = ({ rounds, finished }: Pick<FlowsReport, "rounds" | "finished">): string =>
  `${rounds[0]?.count ?? 0} of ${plural(finished.count, "ticket")} passed in one round.`;

export const refusesMost = ([most]: readonly FlowGateRow[]): string => (most ? `${most.label} refuses most.` : "");
/** What stopped it, when a gate was not simply unmet each time. */
export function gateReason({ missing, unverifiable }: Pick<FlowGateRow, "missing" | "unverifiable">): string | null {
  if (unverifiable === 0) return null;
  return missing === 0 ? "could not be checked" : `${unverifiable} could not be checked`;
}

const version = (number: number | null): string => (number === null ? "an unknown version" : `v${number}`);
export const moveWords = ({ from, to }: { from: number | null; to: number | null }): string => `${version(from)} to ${version(to)}`;

export function capSentence({ caps, moves }: Pick<FlowsReport, "caps" | "moves">): string {
  const moved = moves.reduce((sum, { count }) => sum + count, 0);
  const cap = caps.tickets.length ? `${plural(caps.tickets.length, "ticket")} reached the cap` : "No ticket reached the cap";
  return `${cap}; ${moved === 0 ? "none" : moved} moved ${moves.length === 1 ? `from ${moveWords(moves[0]!)}` : "between versions"}.`;
}

export const finishedPoints = (report: FlowsReport): ColumnPoint[] => slots(report, ({ finished }) => ({ finished }));
