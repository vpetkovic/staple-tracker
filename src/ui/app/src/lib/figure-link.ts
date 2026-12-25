/**
 * THE LINK FROM A FIGURE TO ITS TICKETS in Tasks: `?view=tasks&figure=flows?figure=finished&scope=…`.
 *
 * It carries the question the figure answered — the lens, the figure's name, the flow, the version,
 * the days and the workspaces — and never the tickets, so it stays an address however many there are.
 * Tasks asks the server, which answers them with what they are and as of when.
 */
import { fetchFlowFigure, type AnalyticsQuery, type FlowFigureResponse, type FlowsReport } from "./analytics-api";
import { formatDay, formatDayRange } from "@/components/analytics/format";

const FLOWS = "flows?";

/** The link to one of the Flows lens' figures. The days are the report's, so a link made today means the same tomorrow. */
export function flowFigureLink({ period, selected }: Pick<FlowsReport, "period" | "selected">, { scope = "hub" }: AnalyticsQuery, figure: string): string {
  const question = new URLSearchParams({ figure, scope, from: period.from, to: period.to, tz: period.tz, bucket: period.bucket });
  if (selected) question.set("flow", `${selected.workspace}:${selected.flowId}`);
  if (selected?.versionId) question.set("version", selected.versionId);
  return `${FLOWS}${question}`;
}

export function fetchFigure(link: string): Promise<FlowFigureResponse> {
  if (!link.startsWith(FLOWS)) return Promise.reject(new Error("This link is to a figure this page does not know."));
  return fetchFlowFigure(new URLSearchParams(link.slice(FLOWS.length)).toString());
}

/** What the figure was asked of and when: "Build and review, v2 · storefront · Nov 26 – Dec 25 · as of 2:02 PM". */
export function figureAbout({ flow, scope, period, asOf }: FlowFigureResponse, now: Date = new Date()): string {
  const at = new Date(asOf);
  const sameDay = at.toDateString() === now.toDateString();
  return [
    flow ? `${flow.name ?? "one flow"}${flow.version === null ? "" : `, v${flow.version}`}` : "all flows",
    flow?.workspace ?? (scope.workspaces.length > 1 ? "all workspaces" : scope.workspaces[0]?.slug),
    ...(period ? [period.from === period.to ? formatDay(period.from) : formatDayRange(period.from, period.to)] : []),
    `as of ${at.toLocaleString("en-US", { ...(sameDay ? {} : { month: "short", day: "numeric" }), hour: "numeric", minute: "2-digit" })}`,
  ].filter(Boolean).join(" · ");
}
