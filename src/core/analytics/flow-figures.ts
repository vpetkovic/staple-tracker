/** The figures of the Flows lens by name (`contract.ts`, `FlowFigureResponse`): what each is, and the tickets behind it. */
import { StapleError } from "../types.js";
import type { FlowFigureResponse, FlowsReport, TicketRefs } from "./contract.js";
import type { FlowsQuery } from "./flows.js";

interface Figure {
  readonly label: string;
  readonly tickets: TicketRefs;
  readonly period?: FlowFigureResponse["period"];
}

/** Null for a name that is no figure. One with nothing behind it now is a figure without tickets. */
function figureOf(report: FlowsReport, name: string): Figure | null {
  const at = name.indexOf(":");
  const [kind, of] = at < 0 ? [name, null] : [name.slice(0, at), name.slice(at + 1)];
  switch (kind) {
    case "finished": {
      if (of === null) return { label: "Finished", tickets: report.finished.tickets };
      const point = report.series.find(({ start }) => start === of);
      return point ? { label: "Finished", tickets: point.tickets, period: { from: point.start, to: point.end } } : null;
    }
    case "rounds": {
      const rounds = Number(of);
      if (!Number.isInteger(rounds) || rounds < 1) return null;
      return { label: `Finished in ${rounds} ${rounds === 1 ? "round" : "rounds"}`, tickets: report.rounds.find((row) => row.rounds === rounds)?.tickets ?? [] };
    }
    case "refusals":
      return { label: "Refused by a gate", tickets: report.refusals.tickets };
    case "gate": {
      const row = report.gates.find(({ gate }) => (gate ?? "") === of);
      if (of === "") return { label: "Refused: no path took it", tickets: row?.tickets ?? [] };
      return of === null ? null : { label: `Refused by ${row?.label ?? of}`, tickets: row?.tickets ?? [] };
    }
    case "cap":
      return { label: "Reached the round cap", tickets: report.caps.tickets };
    case "moves":
      return { label: "Moved between versions", tickets: [...new Set(report.moves.flatMap(({ tickets }) => tickets))] };
    case "waiting":
      return { label: "At a stage", tickets: report.waiting.map(({ identifier }) => identifier), period: null };
    case "stage": {
      const [workspace, flowId, ...stage] = (of ?? "").split(":");
      if (!workspace || !flowId || !stage.length) return null;
      const row = report.stages.find((each) => each.workspace === workspace && each.flowId === flowId && each.stage === stage.join(":"));
      return { label: `Left ${row?.name ?? stage.join(":")}`, tickets: row?.tickets ?? [] };
    }
    default:
      return null;
  }
}

/**
 * The answer to one figure. A flow or a version that is not there is refused: the report answers for
 * all of them then, and a link to one flow's tickets must not open every flow's.
 */
export function flowFigure(report: FlowsReport, asked: Pick<FlowsQuery, "flow" | "version">, name: string): FlowFigureResponse {
  const { selected } = report;
  if ((asked.flow && !selected) || (asked.version && !selected?.versionId)) throw new StapleError("not_found", "The flow or the version this figure is about is not on this computer any more.", { flow: asked.flow, version: asked.version });
  const figure = figureOf(report, name);
  if (!figure) throw new StapleError("validation", `"${name}" is no figure of the Flows lens for these days.`, { field: "figure" });
  const flow = selected && report.flows.find((each) => each.workspace === selected.workspace && each.flowId === selected.flowId)!;
  return {
    figure: name, label: figure.label, tickets: figure.tickets, scope: report.scope, asOf: report.asOf,
    flow: flow && { workspace: flow.workspace, name: flow.name, version: flow.versions.find(({ versionId }) => versionId === selected!.versionId)?.number ?? null },
    period: figure.period === undefined ? { from: report.period.from, to: report.period.to } : figure.period,
  };
}
