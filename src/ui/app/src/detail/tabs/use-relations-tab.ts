import { getConnections, getGraph } from "@/lib/api";
import { useSession } from "@/lib/session";
import { isResolvedStatus } from "@/lib/settings";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useResource } from "@/lib/useStaple";
import { useTicketViewState } from "../view-state";
import { hasScopedMap } from "./MapTab";
import type { TabProps } from "./registry";

export function useRelationsTab({ detail, workspace, onAuthError, holdScroll }: TabProps) {
  const session = useSession();
  const unified = useUnifiedWorkflow();
  const id = detail.issue.id;
  const connections = useResource(signal => getConnections(workspace, id, signal),
    [workspace, id, session.version, unified], onAuthError, workspace + "/" + id, !unified, { stable: true });
  const links = unified ? connections.data : undefined;
  const foreignDependents = links?.outgoing.filter(row => row.type === "blocks" && row.workspace !== workspace) ?? [];
  const hasLinks = links && (links.outgoing.length || links.incoming.length || links.checkpoints.some(cp => cp.linked));

  const open = (identifier: string, ws: string = workspace) => session.open(ws, identifier);
  const parent = detail.ancestors.at(-1);
  const doneChildren = detail.children.filter((child) => isResolvedStatus(child.status)).length;
  const waitingOn = [...detail.blockedBy].sort(
    (a, b) => Number(isResolvedStatus(a.status)) - Number(isResolvedStatus(b.status)),
  );
  const milestone = detail.milestone ?? null;
  const foundIn = detail.foundIn ?? null;
  const findings = detail.findings ?? [];
  const nothing =
    !hasLinks &&
    !parent &&
    !milestone &&
    !foundIn &&
    findings.length === 0 &&
    detail.children.length === 0 &&
    detail.blockedBy.length === 0 &&
    detail.blocks.length === 0 &&
    detail.crossBlockers.length === 0;

  const [{ connections: { lens } }, update] = useTicketViewState(workspace, id);
  const showMap = lens === "map";
  const setLens = (next: "map" | "list") => {
    if (lens === next) return;
    holdScroll?.();
    update({ connections: { lens: next } });
  };
  // The list has direct counts on detail. Only the map needs the entire hub graph.
  const scopedMap = unified && hasScopedMap(detail);
  const resource = useResource(getGraph, [session.version], onAuthError, undefined, scopedMap || !showMap);
  return {
    session, unified, id, connections, links, foreignDependents, open, parent, doneChildren, waitingOn,
    milestone, foundIn, findings, nothing, resource, lens, setLens, showMap, scopedMap,
  };
}
