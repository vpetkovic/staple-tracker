/**
 * The experiment a gated view belongs to, as the Labs report describes it (its title, stage and
 * what turning it off keeps). Read through the page's one Labs report store, so the top bar's tag,
 * the scope line and the locked state share one read, refetched on `session.version`. Nothing is
 * read while the view on screen is not gated.
 */
import { currentWorkspace, useSessionNav } from "@/lib/session";
import type { ViewGate } from "@/lib/labs";
import type { LabFlagReport, LabsReport } from "@/lib/types";
import { useLabsReport } from "@/settings/labs/labs-store";

/** Experiment `id`'s entry in a report: this computer's, else the first workspace's that has it. */
export function findLabFlag(report: LabsReport | null, id: string): LabFlagReport | null {
  if (!report) return null;
  const computer = report.computer.flags.find((flag) => flag.id === id);
  if (computer) return computer;
  for (const workspace of report.workspaces) {
    const found = workspace.flags.find((flag) => flag.id === id);
    if (found) return found;
  }
  return null;
}

export function useGateFlag(gate: ViewGate): LabFlagReport | null {
  const session = useSessionNav();
  const here = currentWorkspace(session)?.slug;
  const query = gate.state === "open" ? null : here ? { ws: here } : { all: true };
  const { report } = useLabsReport(query, session.version);
  return gate.state === "open" ? null : findLabFlag(report, gate.flag);
}
