/**
 * Connections — where this task sits in the plan, as a list you can read, with the map one
 * tap away.
 *
 * ── Why a list first ────────────────────────────────────────────────────────────────
 *
 * The tab used to open on a canvas and a strip of counters. On a phone the canvas was a
 * mostly-empty grid, and the counters (`blocked by 0 direct (0 unresolved) · 0 upstream
 * total`) were exact and unreadable. The questions a reader brings here are plain ones —
 * what is this part of, what are its sub-tasks, what is it waiting on, what is waiting on
 * it — and each is answered by a short list of tasks with their status. So the tab opens
 * on those lists, every row a tappable task, and the summary above them is in sentences
 * (../relation-stats.ts, pinned by a test). The canvas is still here, unchanged, behind
 * "Show map".
 *
 * The original lists come straight off `IssueDetail` (ancestors, children, blockedBy, blocks,
 * crossBlockers), so they render with the detail and never wait on a second request. The
 * graph is fetched for the map and for the one figure only the graph knows — how much
 * more is waiting further up the chain.
 *
 * Both workflows hand the same read-only neighbourhood to GraphCanvas.
 */
import { ConnectionGroups, LinkMenu, RelationActions } from "@/components/relate/ConnectionGroups";
import { connectionMap } from "@/components/relate/connection-map";
import { LineSample } from "@/components/relate/LineSample";
import { useCallback, useMemo, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { ChevronRight, CircleCheck, EyeOff, Map as MapIcon, Network, OctagonAlert } from "lucide-react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { getGraph, getConnections, type Connections } from "@/lib/api";
import { relationContext } from "@/lib/relation-context";
import { useSession } from "@/lib/session";
import { isResolvedStatus, statusLabel } from "@/lib/settings";
import type { CrossBlocker, Graph, IssueDetail } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { GraphCanvas, GraphPending } from "@/views/graph/GraphCanvas";
import type { CanvasNode } from "@/views/graph/graph-clusters";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { EmptyState } from "@/components/plain/States";
import { SectionHeading, cn } from "../parts";
import { directCounts, findingNote, relationStats, unreachableWords } from "../relation-stats";
import type { TabProps } from "./registry";

import "@/styles/graph.css";
import "./tabs.css";

/** One task, as a row you can tap: its status glyph, its title, and its status in words. */
function TaskRow({
  menu,
  identifier,
  title,
  status,
  onOpen,
  note,
}: {
  identifier: string;
  title: string;
  status: string;
  menu?: React.ReactNode;
  onOpen?: () => void;
  /** Quiet words after the status, e.g. the workspace a cross-workspace task lives in. */
  note?: string;
}) {
  const inner = (
    <>
      <StatusIcon status={status} className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body text-foreground">{title}</span>
        <span className="block truncate text-caption text-text-tertiary">
          {statusLabel(status)}
          {note ? ` · ${note}` : ""}
        </span>
      </span>
      {onOpen ? <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" /> : null}
    </>
  );
  const row = "flex min-h-11 min-w-0 w-full items-center gap-3 px-3 py-2 text-left";
  return (
    <li className="flex items-center border-b border-border last:border-b-0">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          title={`${identifier} · ${title}`}
          className={cn(row, "focus-ring-inset transition-colors duration-150 hover:bg-surface-hover")}
        >
          {inner}
        </button>
      ) : (
        <div className={row} title={`${identifier} · ${title}`}>
          {inner}
        </div>
      )}
      {menu}
    </li>
  );
}

function Group({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  const unified = useUnifiedWorkflow();
  return (
    <section aria-label={title}>
      <SectionHeading action={action}>{unified && (title === "Waiting on" || title === "Holding up")
        ? <span className="flex items-center gap-2"><LineSample type="blocks" />{title}</span> : title}</SectionHeading>
      <ul className="overflow-hidden rounded-xl border border-border bg-surface-raised">{children}</ul>
    </section>
  );
}

/** Sub-tasks finished, as a thin bar beside the words. */
function Progress({ done, total }: { done: number; total: number }) {
  const share = total === 0 ? 0 : done / total;
  return (
    <span className="flex items-center gap-2">
      <span className="tabular-nums">
        {done} of {total} finished
      </span>
      <span
        role="progressbar"
        aria-label="Sub-tasks finished"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-sunken"
      >
        <span
          className="block h-full rounded-full bg-[var(--status-task-done)] transition-[width] duration-200 motion-reduce:transition-none"
          style={{ width: `${Math.round(share * 100)}%` }}
        />
      </span>
    </span>
  );
}

/**
 * A blocker in another workspace, as /api/issue sends it: the hub adds the title for the
 * detail (additive, so an older server simply leaves it out and the row falls back to the id).
 */
type TitledCrossBlocker = CrossBlocker & { relationId?: string; title?: string | null; missing?: "workspace" | "task" | null };

/**
 * A blocker this computer cannot read: no status glyph (there is no status to show), the
 * agreed sentence, and what the person can do. Not a button: there is nothing to open.
 */
function UnreachableRow({ blocker, knownWorkspaces, menu }: {
  blocker: TitledCrossBlocker; knownWorkspaces: readonly string[]; menu?: React.ReactNode;
}) {
  const words = unreachableWords(blocker, knownWorkspaces)!;
  return (
    <li className="border-b border-border last:border-b-0" data-unreachable={words.kind}>
      <div className="flex min-h-11 w-full items-start gap-3 px-3 py-2.5 text-left">
        <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0 text-text-tertiary" />
        <span className="min-w-0 flex-1">
          <span className="block text-body text-foreground [overflow-wrap:anywhere]">{words.headline}</span>
          <span className="block text-caption text-text-secondary">{words.advice}</span>
        </span>
        {menu}
      </div>
    </li>
  );
}

function Summary({ detail, graph, links }: { detail: IssueDetail; links?: Connections; graph: Graph | undefined }) {
  const context = useMemo(
    () => (graph ? relationContext(graph, detail.issue.identifier) : null),
    [graph, detail.issue.identifier],
  );
  const stats = useMemo(() => {
    const foreign = (link: Connections["incoming"][number]) => link.workspace !== detail.workspace;
    const outgoing = links?.outgoing.filter(foreign) ?? [];
    const direct = directCounts({
      ancestors: detail.ancestors.length,
      children: detail.children,
      blockedBy: detail.blockedBy,
      blocks: detail.blocks.length + outgoing.filter(link => link.type === "blocks").length,
      crossBlockers: detail.crossBlockers,
      isResolved: isResolvedStatus,
    });
    direct.crossEdges += outgoing.length + (links?.incoming.filter(link => link.type !== "blocks" && foreign(link)).length ?? 0)
      + (links?.checkpoints.filter(cp => cp.linked && cp.workspace !== detail.workspace).length ?? 0);
    // Only the graph knows the transitive pile; it adds to the direct figure, never replaces it.
    const further = context?.found ? Math.max(0, context.counts.blockedByTotal - context.counts.blockedByDirect) : 0;
    return relationStats({ ...direct, blockedByTotal: direct.blockedByDirect + further });
  }, [detail, context, links]);

  // Sub-task progress is said once, beside the Sub-tasks list, not twice.
  const usedBy = links?.outgoing.some(link => link.type === "contract");
  const [primary, ...rest] = stats.filter(stat => stat.key !== "children" &&
    !(stat.key === "blocks" && usedBy && !detail.blocks.length && !links?.outgoing.some(link => link.type === "blocks")));
  if (!primary) return null;
  const waiting = detail.coordination?.dependencies === "Waiting" && detail.coordination.contracts?.length && !detail.issue.checkoutAgent;
  const lead = waiting ? { blocked: true, text: primary.blocked
    ? primary.text + " and a contract agreement" : "Waiting for a contract agreement" } : primary;
  const LeadIcon = lead.blocked ? OctagonAlert : CircleCheck;
  return (
    <div className="space-y-1" data-testid="relations-summary">
      <p
        className={cn(
          "text-reading flex items-center gap-2 font-medium",
          lead.blocked ? "text-[var(--status-task-blocked)]" : "text-foreground",
        )}
      >
        <LeadIcon aria-hidden className={cn("size-4 shrink-0", !lead.blocked && "text-[var(--status-task-done)]")} />
        {lead.text}
      </p>
      {rest.length > 0 ? (
        <p className="pl-6 text-body text-text-secondary">{rest.map((stat) => stat.text).join(" · ")}</p>
      ) : null}
    </div>
  );
}

const NO_HIDDEN: ReadonlySet<string> = new Set();

function RelationMap({ graph, detail, links }: { graph: Graph; detail: IssueDetail; links?: Connections }) {
  const unified = useUnifiedWorkflow();
  const focus = detail.issue.identifier;
  const context = useMemo(() => relationContext(graph, focus), [graph, focus]);
  const map = useMemo(() => connectionMap(context, graph, focus, links), [context, graph, focus, links]);
  const unresolved = useMemo(() => new Set(context.unresolvedBlockers), [context]);
  const scope = useMemo(() => ({ kind: "ticket" as const, focus }), [focus]);
  const classNameFor = useCallback(
    (node: CanvasNode) => (unresolved.has(node.id) ? "staple-relation-unresolved" : undefined),
    [unresolved],
  );
  return (
    <div className="staple-relations-canvas tab-fade-in flex w-full flex-col gap-1" data-graph-scope="ticket">
      <ReactFlowProvider key={focus}>
        <GraphCanvas graph={map.graph} lanes={map.lanes} hiddenByFilter={NO_HIDDEN} scope={scope}
          grammar={unified ? "unified" : "legacy"} classNameFor={classNameFor} fullscreenTitle={detail.issue.title}
          relateSlot={unified ? <RelationActions detail={detail} /> : undefined} />
      </ReactFlowProvider>
    </div>
  );
}

/**
 * The tab fetches its OWN graph, the way AnalyticsTab reads its own numbers off the
 * detail: `/api/graph` is not on `IssueDetail` and putting it there would make every
 * other tab pay for this one. The one-hop typed links use /api/connections. `session.version` enrols the fetch in the fingerprint poll,
 * so a dependency an agent adds in another terminal shows up here within ~1.5s.
 *
 * Node ids in BOTH producers are identifiers (`hub.graph()` sets `id: issue.identifier`),
 * which is why hub mode needs no branch anywhere in this file.
 */
export function RelationsTab({ detail, workspace, onAuthError }: TabProps) {
  const session = useSession();
  const [showMap, setShowMap] = useState(false);
  const unified = useUnifiedWorkflow();
  const id = detail.issue.id;
  const connections = useResource(signal => getConnections(workspace, id, signal),
    [workspace, id, session.version, unified], onAuthError, workspace + "/" + id, !unified);
  const links = unified ? connections.data : undefined;
  const foreignDependents = links?.outgoing.filter(row => row.type === "blocks" && row.workspace !== workspace) ?? [];
  const hasLinks = links && (links.outgoing.length || links.incoming.length || links.checkpoints.some(cp => cp.linked));

  function portableMenu(blocker: TitledCrossBlocker) {
    if (!blocker.relationId) return null;
    const link = links?.incoming.find(item => item.type === "blocks" && item.relationId === blocker.relationId);
    return link && <LinkMenu detail={detail} link={link} />;
  }
  function localMenu(identifier: string, reverse: boolean) {
    const link = links?.[reverse ? "outgoing" : "incoming"].find(item =>
      item.type === "blocks" && item.identifier === identifier && item.workspace === workspace);
    return link && <LinkMenu detail={detail} link={link} reverse={reverse} />;
  }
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

  // Fetch the full hub graph only when the map is open or unresolved blockers need transitive counts.
  const fetchGraph =
    !nothing &&
    (showMap || detail.blockedBy.some((b) => !isResolvedStatus(b.status)) || detail.crossBlockers.length > 0);
  const load = useCallback(
    (signal?: AbortSignal) => (fetchGraph ? getGraph(signal) : Promise.resolve(undefined)),
    [fetchGraph],
  );
  const resource = useResource<Graph | undefined>(load, [fetchGraph, session.version], onAuthError);

  if (nothing) {
    return (
      <div className="w-full max-w-readable">
        <RelationActions detail={detail} />
        {unified && connections.error ? <ErrorState error={connections.error} /> : unified && connections.loading ? <LoadingState rows={2} /> :
        <EmptyState size="pane" icon={Network} title="This task stands on its own">
          It has no parent, no sub-tasks, and nothing it waits on or holds up.
        </EmptyState>}
      </div>
    );
  }

  return (
    <div className="w-full max-w-readable space-y-5">
      {!showMap && <RelationActions detail={detail} />}
      <Summary detail={detail} graph={resource.data} links={links} />

      {parent || milestone ? (
        <Group title="Part of">
          {/* The plan first, as the breadcrumb reads: membership is not a parent, but it is
              the larger thing this work belongs to. */}
          {milestone ? (
            <TaskRow
              identifier={milestone.identifier}
              title={milestone.title}
              status={milestone.status}
              note={milestone.via ? `Milestone, via ${milestone.via.title}` : "Milestone"}
              onOpen={() => open(milestone.identifier, detail.workspace)}
            />
          ) : null}
          {parent ? (
            <TaskRow
              identifier={parent.identifier}
              title={parent.title}
              status={parent.status}
              onOpen={() => open(parent.identifier, detail.workspace)}
            />
          ) : null}
        </Group>
      ) : null}

      {/* A finding names the ticket it was found in; the origin lists what was found in it. */}
      {foundIn ? (
        <Group title="Found in">
          <TaskRow
            identifier={foundIn.identifier}
            title={foundIn.title}
            status={foundIn.status}
            note={findingNote(foundIn.disposition)}
            onOpen={() => open(foundIn.identifier, detail.workspace)}
          />
        </Group>
      ) : null}

      {findings.length > 0 ? (
        <Group title="Findings">
          {findings.map((finding) => (
            <TaskRow
              key={finding.identifier}
              identifier={finding.identifier}
              title={finding.title}
              status={finding.status}
              note={findingNote(finding.disposition)}
              onOpen={() => open(finding.identifier, detail.workspace)}
            />
          ))}
        </Group>
      ) : null}

      {detail.children.length > 0 ? (
        <Group title="Sub-tasks" action={<Progress done={doneChildren} total={detail.children.length} />}>
          {detail.children.map((child) => (
            <TaskRow
              key={child.id}
              identifier={child.identifier}
              title={child.title}
              status={child.status}
              onOpen={() => open(child.identifier, detail.workspace)}
            />
          ))}
        </Group>
      ) : null}

      {waitingOn.length > 0 || detail.crossBlockers.length > 0 ? (
        <Group title="Waiting on">
          {waitingOn.map((ref) => (
            <TaskRow
              key={ref.identifier}
              identifier={ref.identifier}
              title={ref.title}
              status={ref.status}
              menu={localMenu(ref.identifier, false)}
              onOpen={() => open(ref.identifier, detail.workspace)}
            />
          ))}
          {(detail.crossBlockers as TitledCrossBlocker[]).map((blocker) =>
            blocker.unresolvable ? (
              <UnreachableRow
                key={blocker.relationId ?? `${blocker.workspace}:${blocker.identifier}`}
                blocker={blocker}
                menu={portableMenu(blocker)}
                knownWorkspaces={session.workspaces.map((ws) => ws.slug)}
              />
            ) : (
              <TaskRow
                key={blocker.relationId ?? `${blocker.workspace}:${blocker.identifier}`}
                identifier={blocker.identifier}
                title={blocker.title?.trim() || blocker.identifier}
                status={blocker.status ?? (blocker.resolved ? "done" : "todo")}
                note={`in ${blocker.workspace}`}
                menu={portableMenu(blocker)}
                onOpen={session.mode === "hub" ? () => open(blocker.identifier, blocker.workspace) : undefined}
              />
            ),
          )}
        </Group>
      ) : null}

      {unified && connections.error && <ErrorState error={connections.error} />}
      {links && <ConnectionGroups key={id} detail={detail} links={links} />}
      {detail.blocks.length > 0 || foreignDependents.length > 0 ? (
        <Group title="Holding up">
          {foreignDependents.map(link => (
            <TaskRow key={link.workspace + "/" + link.issueId} identifier={link.identifier} title={link.title ?? link.identifier}
              status={link.status ?? "todo"} note={link.workspace ?? undefined}
              menu={<LinkMenu detail={detail} link={link} reverse />}
              onOpen={session.mode === "hub" ? () => open(link.issueId, link.workspace!) : undefined} />
          ))}
          {detail.blocks.map((ref) => (
            <TaskRow
              key={ref.identifier}
              identifier={ref.identifier}
              title={ref.title}
              status={ref.status}
              menu={localMenu(ref.identifier, true)}
              onOpen={() => open(ref.identifier, detail.workspace)}
            />
          ))}
        </Group>
      ) : null}

      <section aria-label="Map" className="space-y-3">
        <button
          type="button"
          aria-expanded={showMap}
          onClick={() => setShowMap((on) => !on)}
          className="focus-ring inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface-raised px-3 text-body text-foreground transition-colors duration-150 hover:bg-surface-hover"
        >
          <MapIcon aria-hidden className="size-4 text-text-secondary" />
          {showMap ? "Hide map" : "Show map"}
        </button>
        {showMap ? (
          resource.data ? (
            <RelationMap graph={resource.data} detail={detail} links={links} />
          ) : (
            <div className="staple-relations-canvas flex w-full flex-col">
              <ReactFlowProvider>
                <GraphPending scope={{ kind: "ticket", focus: detail.issue.identifier }} fullscreenTitle={detail.issue.title}
                  relateSlot={<RelationActions detail={detail} />} error={resource.error} retry={resource.reload} />
              </ReactFlowProvider>
            </div>
          )
        ) : null}
      </section>
    </div>
  );
}
