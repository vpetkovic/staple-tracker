import { ConnectionGroups, LinkMenu, RelationActions } from "@/components/relate/ConnectionGroups";
import { connectionMap } from "@/components/relate/connection-map";
import { LineSample } from "@/components/relate/LineSample";
import { useCallback, useMemo } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { Diamond, EyeOff, Sparkles } from "lucide-react";
import { StatusIcon } from "@/components/task-list/StatusIcon";
import { getBlockerExplanation, type Connections } from "@/lib/api";
import { useResource } from "@/lib/useStaple";
import { useSession } from "@/lib/session";
import { relationContext } from "@/lib/relation-context";
import { isResolvedStatus, statusLabel } from "@/lib/settings";
import type { CrossBlocker, Graph, IssueDetail } from "@/lib/types";
import { useRelationsTab } from "./use-relations-tab";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { GraphCanvas, GraphPending } from "@/views/graph/GraphCanvas";
import type { CanvasNode } from "@/views/graph/graph-clusters";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { ExternalLinksSection } from "./ExternalLinksTab";
import { ConnectionsView, MapTab } from "./MapTab";
import { ideaPlanHref } from "../PlannedIdeaLinks";
import { openBlockerCount } from "../use-issue-actions";
import { SectionHeading, DetailRow, DetailRows } from "../parts";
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
  const words = statusLabel(status) + (note ? " · " + note : "");
  const label = identifier + " · " + title + " · " + words;
  // The action menu must be a sibling of the navigation button.
  const row = {
      lead: <StatusIcon status={status} className="size-4" />,
      title: menu && onOpen ? (
        <button type="button" className="focus-ring-inset block w-full truncate text-left pointer-coarse:min-h-0 after:absolute after:inset-0"
          aria-label={label} onClick={onOpen}>{title}</button>
      ) : title,
      label: menu ? undefined : label,
      reference: identifier,
      meta: note ? undefined : <span className="hidden @md:inline">{words}</span>,
      sub: note ? words : undefined,
      trailing: menu && <span className="relative">{menu}</span>,
      done: isResolvedStatus(status),
      className: "relative hover:bg-surface-hover pointer-coarse:min-h-11",
  };
  return !menu && onOpen ? <DetailRow {...row} onClick={onOpen} /> : <DetailRow {...row} />;
}

function Group({ title, action, count, children }: { title: string; count?: number; action?: React.ReactNode; children: React.ReactNode }) {
  const unified = useUnifiedWorkflow();
  return (
    <section aria-label={title}>
      <SectionHeading count={count} action={action}>{unified && (title === "Waiting on" || title === "Holding up")
        ? <span className="flex items-center gap-2"><LineSample type="blocks" />{title}</span> : title}</SectionHeading>
      <DetailRows>{children}</DetailRows>
    </section>
  );
}

/** Only the list of a blocked ticket needs paths. Leave the direct rows and their menus intact. */
function BlockerChains({ workspace, detail, onAuthError }: TabProps) {
  const session = useSession();
  const id = detail.issue.id;
  const { data, error } = useResource(signal => getBlockerExplanation(workspace, id, signal),
    [workspace, id, session.version], onAuthError, workspace + "/" + id, false, { stable: true });
  if (error) return <ErrorState error={error} />;
  if (!data || (!data.chains.length && !data.truncated)) return null;
  return (
    <section aria-label="Blocker chains">
      <SectionHeading>Blocker chains</SectionHeading>
      {data.truncated && <p className="text-label text-text-secondary">Only part of the dependency graph is shown.</p>}
      <DetailRows>
        {data.chains.map(({ path, end, status, title, owner, workspace: where }, index) => {
          const last = path.at(-1)!;
          const state = end === "root" ? statusLabel(status ?? "") + " · " + (owner ? "@" + owner : "Unassigned")
            : end === "cycle" ? "Dependency cycle"
            : end === "external" ? status?.replaceAll("_", " ") + " · Continue in " + where
            : end === "unavailable" ? "Unavailable" + (where ? " in " + where : "")
            : "Chain continues";
          const row = {
            title: <span className="tabular-nums">{path.join(" ← ")}</span>,
            sub: <>{title ? title + " · " : ""}<span className="font-medium text-foreground">{state}</span></>,
            label: path.join(" waits on ") + " · " + (title ?? "") + " · " + state,
            className: "[&_.truncate]:whitespace-normal [&_.truncate]:wrap-anywhere",
          };
          return end === "root"
            ? <DetailRow key={index} {...row} onClick={() => session.open(workspace, last)} />
            : <DetailRow key={index} {...row} />;
        })}
      </DetailRows>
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
    <DetailRow data-unreachable={words.kind} lead={<EyeOff aria-hidden className="size-4" />}
      title={words.headline} sub={words.advice} trailing={menu}
      className="[&_.truncate]:whitespace-normal [&_.truncate]:wrap-anywhere" />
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
    return { rows: relationStats({ ...direct, blockedByTotal: direct.blockedByDirect + further }), holding: direct.blocksDirect };
  }, [detail, context, links]);

  const primary = stats.rows[0]!;
  const waiting = detail.coordination?.dependencies === "Waiting" && detail.coordination.contracts?.length && !detail.issue.checkoutAgent;
  const lead = waiting ? (primary.blocked ? primary.text + " and a contract agreement" : "Waiting for a contract agreement") : primary.text;
  const prs = (detail.externalLinks?.filter(link => link.resource.ref.kind === "pull_request").length ?? 0)
    + (detail.subtreePullRequests?.filter(pr => !pr.own).length ?? 0);
  const rest = [
    ...stats.rows.filter(stat => stat.key === "upstream" || stat.key === "cross").map(stat => stat.text),
    stats.holding ? "holding up " + stats.holding : null,
    prs ? prs + (prs === 1 ? " pull request" : " pull requests") : null,
  ];
  return <>
    <span className={primary.blocked || waiting ? "font-semibold text-[var(--status-task-blocked)]" : undefined}>{lead}</span>
    {rest.filter(Boolean).map(text => <span key={text}> · {text}</span>)}
  </>;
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
export function RelationsTab(props: TabProps) {
  const { detail, workspace } = props;
  const {
    session, unified, id, connections, links, foreignDependents, open, parent, doneChildren, waitingOn,
    milestone, foundIn, findings, nothing, resource, showMap, setLens, scopedMap,
  } = useRelationsTab(props);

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
  const { scaffoldedFrom: source, sparkedBy, sparked = [] } = detail;
  const members = detail.milestonePlan?.members.filter(member =>
    !detail.children.some(child => child.id === member.issueId && (member.workspace ?? workspace) === workspace)) ?? [];
  const total = detail.children.length + members.length;
  const done = doneChildren + members.filter(member => isResolvedStatus(member.status)).length;
  const standalone = nothing && !members.length && !source && !sparkedBy && !sparked.length &&
    !detail.externalLinks?.length && !detail.subtreePullRequests?.length;
  const progress = (id: string, milestone = false) => {
    const rows = session.issues?.data?.filter(row => row.workspace === workspace &&
      (milestone ? row.milestoneId : row.issue.parentId) === id);
    if (!rows?.length) return null;
    return rows.filter(row => isResolvedStatus(row.issue.status)).length + " of " + rows.length + " done";
  };
  return (
    <ConnectionsView {...props} showMap={showMap} setLens={setLens}
      summary={standalone ? "Nothing is connected to this task." :
        <Summary detail={detail} graph={showMap && !scopedMap ? resource.data : undefined} links={links} />}>
      {showMap ? (
        scopedMap ? <MapTab {...props} /> : resource.data ? (
          <RelationMap graph={resource.data} detail={detail} links={links} />
        ) : (
          <div className="staple-relations-canvas flex w-full flex-col">
            <ReactFlowProvider>
              <GraphPending scope={{ kind: "ticket", focus: detail.issue.identifier }} fullscreenTitle={detail.issue.title}
                relateSlot={<RelationActions detail={detail} />} error={resource.error} retry={resource.reload} />
            </ReactFlowProvider>
          </div>
        )
      ) : <>
      <RelationActions detail={detail} />
      {parent || milestone || foundIn || source || sparkedBy ? (
        <Group title="Part of">
          {milestone && <TaskRow {...milestone}
            note={[milestone.via ? "Milestone, via " + milestone.via.title : "Milestone", progress(milestone.id, true)].filter(Boolean).join(" · ")}
            onOpen={() => open(milestone.identifier)} />}
          {parent && <TaskRow {...parent} note={progress(parent.id) ?? undefined} onOpen={() => open(parent.identifier)} />}
          {source && <DetailRow lead={<Diamond aria-hidden className="size-4" />} title={source.title}
            meta={source.rowKey ? "row " + source.rowKey : "Source idea"} reference={source.ideaNumber}
            href={ideaPlanHref(workspace, source.ideaId)} data-scaffolded-from={source.ideaNumber ?? source.ideaId} />}
          {sparkedBy && <TaskRow {...sparkedBy} note="Sparked by" onOpen={() => open(sparkedBy.identifier)} />}
          {foundIn && <TaskRow {...foundIn} note={findingNote(foundIn.disposition) + " · Found in"} onOpen={() => open(foundIn.identifier)} />}
        </Group>
      ) : null}

      {waitingOn.length > 0 || detail.crossBlockers.length > 0 ? (
        <Group title="Waiting on" count={waitingOn.length + detail.crossBlockers.length}>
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

      {openBlockerCount(detail) > 0 && !isResolvedStatus(detail.issue.status) && <BlockerChains {...props} />}

      {detail.blocks.length > 0 || foreignDependents.length > 0 ? (
        <Group title="Holding up" count={detail.blocks.length + foreignDependents.length}>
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

      {total > 0 && (
        <Group title="Sub-tasks" action={<Progress done={done} total={total} />}>
          {detail.children.map(child => (
            <TaskRow key={child.id} {...child} onOpen={() => open(child.identifier)} />
          ))}
          {members.map(member => (
            <TaskRow key={(member.workspace ?? workspace) + member.issueId} {...member} note={member.note ?? member.workspace}
              onOpen={() => open(member.identifier, member.workspace)} />
          ))}
        </Group>
      )}
      {unified && connections.error && <ErrorState error={connections.error} />}
      {unified && nothing && connections.loading && <LoadingState rows={2} />}
      {links && <ConnectionGroups key={id} detail={detail} links={links} />}
      <ExternalLinksSection {...props} standalone={standalone && !(unified && (connections.error || connections.loading))} />
      {findings.length + sparked.length > 0 && (
        <Group title="Found while working on this" count={findings.length + sparked.length}>
          {findings.map(finding => (
            <TaskRow key={finding.identifier} {...finding} note={findingNote(finding.disposition)} onOpen={() => open(finding.identifier)} />
          ))}
          {sparked.map(idea => (
            <DetailRow key={idea.id} lead={<Sparkles aria-hidden className="size-4" />} title={idea.title}
              reference={idea.ideaNumber ?? idea.identifier} meta={idea.maturity} href={ideaPlanHref(workspace, idea.id)}
              data-sparked-idea={idea.ideaNumber ?? idea.id} />
          ))}
        </Group>
      )}
      </>}
    </ConnectionsView>
  );
}
