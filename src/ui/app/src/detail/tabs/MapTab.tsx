import { MilestoneMap } from "@/views/graph/MilestoneMap";
import { CheckpointPopover } from "../record/milestone/CheckpointPopover";
import { UsedBy } from "../record/milestone/UsedBy";
/**
 * A FEATURE'S OR A MILESTONE'S MAP (design/web-ui.md, Graph), the
 * unified workflow's tab: the record's graph from `/api/graph?root=`, drawn by the one graph
 * component (views/graph/GraphCanvas.tsx) in its grammar.
 *
 * A feature's Map has its sub-features as boxes, its tickets as nodes, the planned rows of its
 * plans that are not tickets yet as planned nodes, and what outside it blocks it or waits on it
 * as dimmed outside nodes; before work starts it is the breakdown, so the shape of the work shows
 * before the tickets exist. A milestone's Map is its members and their work. Registered only
 * while the experiment is on (`tabs/registry.ts`); the record page that hosts it belongs to the
 * page itself.
 */
import { labEnabled } from "@/lib/labs";
import { openRelate } from "@/lib/shell-events";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { getScopedGraph } from "@/lib/api";
import type { ScopedGraph, TrackedSource } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { GraphCanvas, GraphPending, type GraphScope } from "@/views/graph/GraphCanvas";
import { StaleLine } from "@/components/plain/States";
import { useSession } from "@/lib/session";
import { hasNoNumber, isIdeaDetail, planRecordOf } from "../plan-record";
import { checkpointLines, memberFacts, milestoneDisclosure, lookupIn, speculativeTitles } from "../record/milestone-model";
import { statusCategory } from "@/lib/settings";
import { dayLabel } from "@/views/plan/plan-model";
import { cn } from "@/lib/utils";
import type { TabProps } from "./registry";
import "@/styles/graph.css";

export function hasScopedMap(detail: TabProps["detail"]) {
  return isIdeaDetail(detail) || detail.issue.kind === "epic" || planRecordOf(detail) !== null ||
    (detail.issue.kind === "milestone" && !detail.horizonPlan);
}

/** The drawer retains the lens per ticket. An explicit link to a section always opens the list first. */
export function ConnectionsView({ tabIntent, clearTabIntent, showMap, setLens, summary, children, canMap = true }:
  Pick<TabProps, "tabIntent" | "clearTabIntent"> & {
    showMap: boolean;
    setLens: (lens: "map" | "list") => void;
    summary: ReactNode;
    children: ReactNode;
    canMap?: boolean;
  }) {
  const root = useRef<HTMLDivElement>(null);
  // Run after the frame restores its saved scroll position in its layout effect.
  useEffect(() => {
    if (!tabIntent) return;
    const external = tabIntent.anchor === "external-links";
    const next = external ? "list" : tabIntent.lens;
    if (canMap && next && (next === "map") !== showMap) {
      setLens(next);
      return;
    }
    if (external) root.current?.querySelector<HTMLElement>('[data-section="external-links"]')?.scrollIntoView({ block: "start" });
    else if (next === "map") root.current?.scrollIntoView({ block: "nearest" });
    clearTabIntent?.();
  }, [tabIntent, showMap, canMap, setLens, clearTabIntent]);

  return (
    <div ref={root} className="@container min-w-0 space-y-6 md:space-y-7">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <p className="min-w-0 text-body text-text-secondary" data-testid="relations-summary">{summary}</p>
        {canMap && <div role="group" aria-label="Connections view" className={SEGMENT_TRACK}>
          {(["list", "map"] as const).map(lens => {
            const pressed = (lens === "map") === showMap;
            return <button key={lens} type="button" aria-pressed={pressed} title={pressed ? undefined : lens === "map" ? "Show map" : "Hide map"} className={cn(SEGMENT, pressed ? SEGMENT_PRESSED : SEGMENT_IDLE)}
              onClick={() => setLens(lens)}>{lens === "map" ? "Map" : "List"}</button>;
          })}
        </div>}
      </div>
      {children}
    </div>
  );
}

const NO_HIDDEN: ReadonlySet<string> = new Set();

/** The ref a record's graph is asked for by: its number, or an unnumbered idea's id. */
export function mapRootOf(detail: TabProps["detail"]): string {
  return hasNoNumber(detail.issue) ? detail.issue.id : detail.issue.identifier;
}

/**
 * A coordinated milestone's lanes (DESIGN-SPEC §6.6): one per stream once it has two or more, and
 * the Checkpoints column once a "verified with" edge ends on a checkpoint. Null for every other
 * record, and for a simple milestone: its Map is drawn as it always was.
 */
export function milestoneLanes(detail: TabProps["detail"], rows: Parameters<typeof lookupIn>[0]) {
  const view = detail.issue.kind === "milestone" ? detail.milestonePlan : null;
  if (!view) return null;
  const disclosure = milestoneDisclosure(view, detail.workspace);
  if (!disclosure.shows.streams && !disclosure.shows.checkpointsColumn) return null;
  const members = memberFacts(view, detail.workspace, lookupIn(rows), statusCategory);
  return {
    lanes: disclosure.shows.streams ? disclosure.streams.map((stream) => ({ id: stream.id, label: stream.name, sub: stream.from, members: stream.members })) : [],
    checkpoints: checkpointLines(view, disclosure, members, (iso) => dayLabel(iso.slice(0, 10), false)),
    checkpointEdges: disclosure.checkpointEdges,
  };
}

/** A referenced epic brings its descendants onto the Map. A child may
 * have consumers of its own without being a milestone member or source.
 * The one-hop graph includes every consumer of an in-scope producer. */
function mapSources(graph: ScopedGraph | undefined, sources: TrackedSource[] = []) {
  const usage = new Map<string, TrackedSource>();
  if (!graph) return usage;
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  for (const node of graph.nodes) {
    if (!node.usedBy || node.outside) continue;
    usage.set(node.id, {
      id: node.workspace + "/" + node.id, name: node.title, usedBy: node.usedBy,
      producer: { ref: node.id, workspace: node.workspace, title: node.title }, consumers: [],
    });
  }
  for (const edge of graph.edges) {
    if (edge.kind !== "contract") continue;
    const source = usage.get(edge.from);
    const target = nodes.get(edge.to);
    if (!source || !target) continue;
    source.consumers.push({ ref: target.id, workspace: target.workspace, title: target.title,
      status: target.status, outside: target.outside, verifiedAt: null });
  }
  // Prefer the milestone's complete records, including agreement and stable IDs.
  for (const source of sources) usage.set(source.producer.ref, source);
  return usage;
}
export function MapTab({ detail, workspace, onAuthError }: TabProps) {
  const session = useSession();
  const root = mapRootOf(detail);
  const load = useCallback((signal?: AbortSignal) => getScopedGraph({ root, ws: workspace || undefined }, signal), [root, workspace]);
  const resource = useResource<ScopedGraph>(load, [root, workspace, session.version], onAuthError);
  const view = detail.milestonePlan;
  const spec = useMemo(() => milestoneLanes(detail, session.issues.data), [detail, session.issues.data]);
  const usage = useMemo(() => mapSources(resource.data, view?.coordination?.sources), [resource.data, view]);
  const speculative = useMemo(() => speculativeTitles(view?.coordination?.tickets), [view]);
  const laned = useMemo(() => {
    const graph = resource.data;
    if (!spec || !graph?.checkpoints || !graph.checkpointEdges) return spec;
    return { ...spec, checkpoints: graph.checkpoints, checkpointEdges: graph.checkpointEdges };
  }, [spec, resource.data]);
  // Lanes: Streams or None, for a milestone that has streams.
  const [byStream, setByStream] = useState(true);
  const [asList, setAsList] = useState(false);
  const lanes = laned && !byStream ? (laned.checkpointEdges.length > 0 ? { ...laned, lanes: [] } : null) : laned;

  const scope: GraphScope = { kind: detail.issue.kind === "milestone" ? "milestone" : "feature", root };
  const title = resource.data?.scope.title ?? detail.issue.title;
  const relateSlot = labEnabled(session.labs, "coordination", workspace) && !detail.issue.voided ? (
    <Button variant="outline" size="sm" className="relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:content-['']" onClick={() => openRelate({ workspace: detail.workspace, ref: detail.issue.id })}><Plus aria-hidden />Relate</Button>
  ) : undefined;
  const lanesSlot = laned && laned.lanes.length > 0 ? (
    <div role="group" aria-label="Lanes" className="flex items-center gap-1.5 text-label text-text-tertiary" data-map-lanes={byStream ? "streams" : "none"}>
      Lanes
      <div className={SEGMENT_TRACK}>
        {(["streams", "none"] as const).map((choice) => {
          const pressed = (choice === "streams") === byStream;
          return (
            <button
              key={choice}
              type="button"
              aria-pressed={pressed}
              onClick={() => setByStream(choice === "streams")}
              className={cn(SEGMENT, pressed ? SEGMENT_PRESSED : SEGMENT_IDLE)}
            >
              {choice === "streams" ? "Streams" : "None"}
            </button>
          );
        })}
      </div>
    </div>
  ) : undefined;
  return (
    <div className="staple-map-canvas tab-fade-in flex w-full min-w-0 flex-col gap-2" data-graph-scope={resource.data?.scope.kind ?? scope.kind} data-graph-as-list={asList ? "" : undefined}>
      {resource.data && resource.error && <StaleLine message={resource.error.message} />}
      <ReactFlowProvider key={`${workspace}:${root}`}>
        <MilestoneMap.Provider value={view ? {
          checkpoint: (pill, trigger) => {
            const current = view.goal.criteria[pill.position - 1];
            const line = spec?.checkpoints.find(item => item.position === pill.position);
            if (!current?.criterionId || !line || line.text !== pill.text) return trigger;
            return <CheckpointPopover view={view} workspace={workspace} line={line}>{trigger}</CheckpointPopover>;
          },
          usedBy: (ws, id) => {
            const source = usage.get(id);
            return source?.producer.workspace === ws && <UsedBy source={source} compact />;
          },
          speculative: (ws, id) => speculative.get(`${ws}/${id}`) ?? null,
        } : null}>
          {resource.data ? (
            <GraphCanvas graph={resource.data} hiddenByFilter={NO_HIDDEN} scope={{ ...scope, root: resource.data.scope.root }}
              grammar="unified" lanes={lanes} fullscreenTitle={title} relateSlot={relateSlot} lanesSlot={lanesSlot} onAsListChange={setAsList} />
          ) : (
            <GraphPending scope={scope} fullscreenTitle={title} relateSlot={relateSlot} error={resource.error} retry={resource.reload} />
          )}
        </MilestoneMap.Provider>
      </ReactFlowProvider>
    </div>
  );
}
