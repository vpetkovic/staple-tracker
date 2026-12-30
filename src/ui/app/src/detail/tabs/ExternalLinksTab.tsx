import {
  onExternalSection,
  takeExternalSection,
  type ExternalSection,
} from "@/integrations/external-section";
import { useEffect, useState } from "react";
import { Network, Link2, Plus, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { integrationRead, integrationWrite } from "@/lib/api";
import { openLinkExternal, openSettings } from "@/lib/shell-events";
import { useOptionalSession } from "@/lib/session";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { useNow } from "@/detail/parts/RelativeTime";
import { InlineError } from "@/settings/form/primitives";
import type { ConnectionView } from "@/integrations/connection-status";
import { containerLabel, shortKey, savedAge, workspaceNames } from "@/integrations/link-state";
import { ItemGlyph, LinkStatePill, KindSegments } from "@/integrations/parts";
import { PluginNotice } from "@/integrations/PluginNotice";
import { LinkRow, LinkGroups, LinkSkeleton, type WriteLink } from "@/integrations/LinkList";
import {
  connectionNotices,
  filterCounts,
  isRefreshable,
  refreshConnection,
  oldestRefresh,
  refreshFailure,
} from "@/integrations/links-view";
import { groupLinks, type ExternalLink } from "@/integrations/model";
import { useConnections } from "@/integrations/useConnections";
import { SubtreeLinkSection } from "@/integrations/SubtreeLinkSection";
import { BranchDiscoveryNote } from "@/integrations/BranchDiscoveryNote";
import { ChecksMark, TicketButtons } from "@/integrations/PullRequestParts";
import {
  byAttention, checksWords, descendantEntries, entryItem, linkEntry, otherTickets,
  refreshTargets, subtreeEntries, type PullRequestEntry,
} from "@/integrations/pull-requests";
import { prStacks } from "@/integrations/pr-stacks";
import { DetailEmptyState, DetailNotice, DetailRow, DetailRows, SectionHeading, formatRelative } from "../parts";
import type { TabProps } from "./registry";

const message = (caught: unknown) => (caught instanceof Error ? caught.message : String(caught));

export function ExternalLinksTab(props: TabProps) {
  return <ExternalLinksSection {...props} page />;
}

type SectionProps = TabProps & { standalone?: boolean; page?: boolean };

export function ExternalLinksSection(props: SectionProps) {
  const { detail, workspace, standalone, page } = props;
  const [section, setSection] = useState<ExternalSection>(() => takeExternalSection() ?? "all");
  useEffect(() => onExternalSection(setSection), []);
  const inside = descendantEntries(subtreeEntries(detail));
  const onLink = () => openLinkExternal({ workspace, ref: detail.issue.id });
  const onOpenSettings = () => openSettings({ section: "integrations", workspace });
  const onSection = (next: ExternalSection) => { props.holdScroll?.(); setSection(next); };
  const content = <LinkedItems {...props} inside={inside} section={section} onSection={onSection} onLink={onLink} onOpenSettings={onOpenSettings} />;
  if (page) return content;
  // The detail already carries the complete list. An empty list needs no provider or health reads.
  const empty = !detail.externalLinks?.length && !inside.length;
  return (
    <section id="external-links" data-section="external-links" data-external-links="" className="min-w-0 scroll-mt-14 space-y-3">
      {empty ? (
        standalone && !detail.pullRequestDiscovery ? (
          <DetailEmptyState form="block" icon={<Network />} title="This task stands on its own"
            action={<Button variant="outline" size="sm" onClick={onLink} className="relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-1.5 pointer-coarse:before:content-['']"><Plus aria-hidden />Link a pull request or issue</Button>}>
            It has no parent, no sub-tasks, no pull request and nothing it waits on or holds up.
          </DetailEmptyState>
        ) : <>
          <SectionHeading action={<LinkButton onClick={onLink} />}>Pull requests and issues</SectionHeading>
          <DiscoveryNotice discovery={detail.pullRequestDiscovery} onOpenSettings={onOpenSettings} />
        </>
      ) : content}
    </section>
  );
}

function DiscoveryNotice({ discovery, onOpenSettings }: {
  discovery: TabProps["detail"]["pullRequestDiscovery"];
  onOpenSettings: () => void;
}) {
  if (!discovery) return null;
  return <DetailNotice icon={<TriangleAlert />} title={<BranchDiscoveryNote notice={discovery} />}
    role={discovery.failures.length ? "alert" : "status"} className="[&_span[data-branch-discovery]]:text-text-secondary">
    <Button size="xs" variant="outline" className="relative mt-2 pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']" onClick={onOpenSettings}>Open Integrations</Button>
  </DetailNotice>;
}

function LinkedItems({ detail, workspace, refresh, onAuthError, holdScroll, page, inside, section, onSection, onLink, onOpenSettings }:
  SectionProps & { inside: PullRequestEntry[] } & Pick<ExternalLinksViewProps, "section" | "onSection" | "onLink" | "onOpenSettings">) {
  const session = useOptionalSession();
  const resource = useResource(
    () => integrationRead<ExternalLink[]>({ action: "list", ref: detail.issue.id }, workspace),
    [workspace, detail.issue.id, session?.version],
    onAuthError, workspace + "/" + detail.issue.id, false, { stable: true },
  );
  const { connections, loaded, error: providerError, reload: reloadConnections } = useConnections(workspace);
  const now = useNow().getTime();
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [refreshAllError, setRefreshAllError] = useState<string | null>(null);
  const links = resource.data ?? detail.externalLinks ?? [];

  const write: WriteLink = async (command) => {
    try {
      await integrationWrite(command, workspace);
    } finally {
      resource.reload();
      refresh();
    }
  };
  async function refreshAll() {
    // Everything the tab lists: this ticket's links, and on a parent the pull requests of the tickets inside it.
    const targets = [...links, ...refreshTargets(inside)].filter((l) => isRefreshable(l, connections));
    setRefreshingAll(true);
    setRefreshAllError(null);
    const failures: string[] = [];
    for (const link of targets) {
      try {
        await integrationWrite({ action: "refresh", resourceId: link.resource.id, connectionId: refreshConnection(link, connections) ?? undefined }, workspace);
      } catch (caught) {
        failures.push(message(caught));
      }
    }
    setRefreshAllError(refreshFailure(failures, targets.length));
    setRefreshingAll(false);
    resource.reload();
    refresh();
  }

  const view: ExternalLinksViewProps = {
    links, subtree: { entries: inside, workspace, shownId: detail.issue.id },
    loading: resource.loading && !links.length && detail.externalLinks === undefined,
    loadError: resource.error?.message ?? providerError,
    connections: loaded ? connections : null,
    section, onSection, onLink, onOpenSettings,
    onWrite: write,
    refreshAll: { running: refreshingAll, error: refreshAllError, run: () => void refreshAll() },
    now,
  };
  if (page) return <ExternalLinksView {...view} />;
  return <ConnectionLinks {...view} discovery={detail.pullRequestDiscovery} holdScroll={holdScroll}
    retry={() => { resource.reload(); if (providerError) void reloadConnections(); }} />;
}

export interface ExternalLinksViewProps {
  links: ExternalLink[];
  /** On a parent: the pull requests only the tickets inside it carry, listed after its own links. */
  subtree?: { entries: PullRequestEntry[]; workspace: string; shownId: string };
  /** The first read is under way and nothing is known yet. */
  loading: boolean;
  loadError: string | null;
  /** Null until the connections on this computer have been read. */
  connections: readonly ConnectionView[] | null;
  section: ExternalSection;
  onSection: (section: ExternalSection) => void;
  onLink: () => void;
  onOpenSettings: () => void;
  onWrite: WriteLink;
  refreshAll: { running: boolean; error: string | null; run: () => void };
  now: number;
}

export function ExternalLinksView({
  links,
  subtree,
  loading,
  loadError,
  connections,
  section,
  onSection,
  onLink,
  onOpenSettings,
  onWrite,
  refreshAll,
  now,
}: ExternalLinksViewProps) {
  const known = connections ?? [];
  const inside = subtree?.entries ?? [];
  // The filter counts what the tab lists: a parent's descendants' pull requests are part of it.
  const own = filterCounts(links);
  const counts = { all: own.all + inside.length, issue: own.issue, pull_request: own.pull_request + inside.length };
  const showInside = inside.length > 0 && section !== "issue";
  const shown = links.filter((l) => section === "all" || l.resource.ref.kind === section);
  const groups = new Map(groupLinks(links).flatMap((g) => g.links.map((l) => [l.id, g.links] as const)));
  // Refreshing and the connection notice cover everything listed, the descendants' pull requests included.
  const listed = [...links, ...refreshTargets(inside)];
  const oldest = oldestRefresh(listed, known);
  const refreshed = oldest ? savedAge(oldest.resource as Parameters<typeof savedAge>[0], now)?.sentence.replace(/^Saved copy from /, "") : null;
  const canRefresh = listed.some((l) => isRefreshable(l, known));
  const notices = connections ? connectionNotices(listed, connections) : [];

  if (!loading && !links.length && !inside.length && !loadError)
    return (
      <div data-external-links className="flex flex-col items-center gap-3 rounded-[10px] border border-dashed px-6 py-8 text-center">
        <Link2 aria-hidden className="size-5 text-text-tertiary" />
        <p className="max-w-80 text-body text-muted-foreground">
          Nothing linked yet. Link an issue or pull request to keep it beside this task.
        </p>
        <LinkButton onClick={onLink} />
      </div>
    );

  return (
    <div data-external-links className="@container min-w-0 space-y-3" aria-busy={refreshAll.running}>
      {/* One row: the filter at its own width on the left, the two actions on the right. It wraps only under about 330px. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <KindSegments value={section} onChange={onSection} counts={counts} />
        <div className="ml-auto flex items-center gap-1">
          {/* The age of the copies and the way to read them again are one control. Narrow, it is the icon alone. */}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={refreshed ? `Refresh all. Refreshed ${refreshed}` : "Refresh all"}
            title="Refresh all"
            disabled={!canRefresh || refreshAll.running}
            onClick={refreshAll.run}
            className="h-7 gap-1.5 px-2 font-normal text-muted-foreground pointer-coarse:h-11 pointer-coarse:min-w-11"
          >
            <RefreshCw aria-hidden className={cn("size-3.5", refreshAll.running && "motion-safe:animate-spin")} />
            {refreshAll.running || refreshed ? (
              <span className="whitespace-nowrap @max-[519px]:hidden">{refreshAll.running ? "Refreshing…" : `Refreshed ${refreshed}`}</span>
            ) : null}
          </Button>
          <LinkButton onClick={onLink} />
        </div>
      </div>
      {refreshAll.error || loadError ? (
        <div className="space-y-1">
          {loadError ? <InlineError>{loadError}</InlineError> : null}
          {refreshAll.error ? <InlineError>{refreshAll.error}</InlineError> : null}
        </div>
      ) : null}
      {notices.map((notice) => notice.command ? <PluginNotice key={notice.key} notice={notice} /> : (
        <div
          key={notice.key}
          data-connection-notice
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-[color-mix(in_oklab,var(--status-task-todo)_40%,transparent)] bg-[color-mix(in_oklab,var(--status-task-todo)_8%,transparent)] px-3 py-2"
        >
          <p className="flex min-w-0 flex-1 basis-60 items-start gap-2 text-label text-foreground">
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0 text-[var(--status-task-icon-todo)]" />
            <span>
              {notice.text} These are saved copies and can&apos;t be refreshed until it is fixed.
            </span>
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onOpenSettings}
            className="ml-auto bg-background pointer-coarse:h-11 pointer-coarse:px-3"
          >
            Open Integrations
          </Button>
        </div>
      ))}
      {loading ? (
        <LinkSkeleton />
      ) : shown.length ? (
        <LinkGroups
          links={shown}
          groupOf={(link) => groups.get(link.id) ?? [link]}
          connections={known}
          onWrite={onWrite}
          now={now}
        />
      ) : links.length && !showInside ? (
        <p className="py-6 text-center text-body text-text-tertiary">
          {section === "issue" ? "No linked issues" : "No linked pull requests"}
        </p>
      ) : !links.length && !showInside && inside.length ? (
        <p className="py-6 text-center text-body text-text-tertiary">No linked issues</p>
      ) : null}
      {showInside ? <SubtreeLinkSection entries={inside} workspace={subtree!.workspace} shownId={subtree!.shownId} /> : null}
    </div>
  );
}

function LinkButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" size="xs" variant="outline" onClick={onClick} className="relative h-7 px-2.5 pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']">
      <Plus aria-hidden className="size-3.5" />
      Link
    </Button>
  );
}

/** The same reads, filters and writes as the full page, with a single list in the drawer. */
export function ConnectionLinks({
  links, subtree, section, onSection, onLink, refreshAll, connections, onOpenSettings, onWrite, now,
  discovery, loadError, retry, holdScroll, loading,
}: ExternalLinksViewProps & {
  discovery?: TabProps["detail"]["pullRequestDiscovery"];
  retry: () => void;
  holdScroll?: () => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const inside = subtree?.entries ?? [];
  const known = connections ?? [];
  const listed = [...links, ...refreshTargets(inside)];
  const own = filterCounts(links);
  const counts = { ...own, all: own.all + inside.length, pull_request: own.pull_request + inside.length };
  const canRefresh = listed.some(link => isRefreshable(link, known));
  const issueLinks = links.filter(link => link.resource.ref.kind === "issue");
  const groups = groupLinks(links);
  const peers = new Map(groups.flatMap(group => group.links.map(link => [link.id, group.links] as const)));
  const prs = groups.flatMap(group => prStacks(group.links).flatMap(stack => stack.rows));
  const notices = connections ? connectionNotices(listed, connections) : [];
  const settings = <Button size="xs" variant="outline" className="relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']" onClick={onOpenSettings}>Open Integrations</Button>;
  const names = workspaceNames(known);

  const shown = [
    ...(section === "issue" ? [] : prs),
    ...(section === "pull_request" ? [] : issueLinks.map(link => ({ link, depth: 0, parent: null }))),
  ];
  const descendants = section === "issue" ? [] : byAttention(inside);
  const failure = loadError ?? refreshAll.error;

  return <>
    <SectionHeading count={counts.all || null} className="flex-wrap" action={<>
      {counts.all > 0 && <Button type="button" size="xs" variant="ghost" disabled={!canRefresh || refreshAll.running}
        onClick={refreshAll.run} aria-label="Refresh all" className="relative text-text-secondary pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']">
        <RefreshCw aria-hidden className={cn("size-3.5", refreshAll.running && "motion-safe:animate-spin")} />
        <span className="hidden @md:inline">{refreshAll.running ? "Refreshing…" : "Refresh"}</span>
      </Button>}
      <LinkButton onClick={onLink} />
    </>}>Pull requests and issues</SectionHeading>
    <DiscoveryNotice discovery={discovery} onOpenSettings={onOpenSettings} />
    {failure && <DetailNotice tone="blocked" role="alert" icon={<TriangleAlert />} title={failure}
      detail={counts.all ? "Showing the saved copies below." : undefined}
      actions={<Button size="xs" variant="outline" className="relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']" disabled={refreshAll.running} onClick={loadError ? retry : refreshAll.run}>Try again</Button>} />}
    {notices.map(notice => notice.command ? <PluginNotice key={notice.key} notice={notice} /> : <DetailNotice key={notice.key} data-connection-notice="" icon={<TriangleAlert />}
      title={notice.text} detail="These are saved copies and can’t be refreshed until the connection is fixed.">
      <div className="mt-2">{settings}</div>
    </DetailNotice>)}
    {(section !== "all" || (counts.all > 5 && counts.issue > 0 && counts.pull_request > 0)) &&
      <KindSegments value={section} onChange={onSection} counts={counts} />}
    {loading && !counts.all && !discovery ? <LinkSkeleton /> : null}
    {counts.all > 0 && !shown.length && !descendants.length && <DetailEmptyState>
      {section === "issue" ? "No linked issues" : "No linked pull requests"}
    </DetailEmptyState>}
    <DetailRows>
      {shown.map(({ link, depth, parent }) => {
        const item = link.resource;
        const group = peers.get(link.id) ?? [link];
        if (expanded === link.id) return (
          <LinkRow key={link.id} link={link} providerLabel={containerLabel(item, names)} peers={group} links={group} depth={0} guides={[]} hasChildren={false}
            refreshWith={refreshConnection(link, known)} open onOpenChange={open => {
              // A failed write requests the open row so its error stays visible.
              if (open) return;
              holdScroll?.();
              setExpanded(null);
            }}
            onWrite={onWrite} now={now} />
        );
        return <ConnectionLinkRow key={link.id} item={item} now={now} fetchedAt={item.fetchedAt}
          entry={item.ref.kind === "pull_request" ? linkEntry(link) : undefined}
          container={containerLabel(item, names)} parent={parent?.resource.key} depth={depth}
          onOpen={() => { if (expanded) holdScroll?.(); setExpanded(link.id); }} />;
      })}
      {descendants.map(entry => (
        <ConnectionLinkRow key={entry.id} entry={entry} item={entryItem(entry)} now={now} fetchedAt={entry.fetchedAt}
          owners={subtree && <TicketButtons tickets={otherTickets(entry, subtree.shownId)} workspace={subtree.workspace}
            className="flex-wrap" />} />
      ))}
    </DetailRows>
  </>;
}

function ConnectionLinkRow({ item, entry, fetchedAt, now, onOpen, owners, container = containerLabel(item), parent, depth = 0 }: {
  item: ReturnType<typeof entryItem>;
  entry?: PullRequestEntry;
  fetchedAt?: string | null;
  now: number;
  onOpen?: () => void;
  owners?: React.ReactNode;
  container?: string;
  parent?: string;
  depth?: number;
}) {
  const age = formatRelative(fetchedAt, { now: new Date(now), inSentence: true });
  const key = shortKey(item, [item]);
  const title = ("title" in item && item.title) || item.key;
  const meta = [key, container !== key && container, item.ref.kind === "issue" && !item.ref.providerId.includes("/") && "issue",
    parent && "stacked on " + parent, age ? "saved " + age : "not read yet"].filter(Boolean).join(" · ");
  const checks = entry && checksWords(entry);
  // Owner buttons must remain separate from the provider link.
  const row = {
    "data-external-resource": "id" in item ? item.id : undefined,
    "data-subtree-link": owners ? item.key : undefined,
    "data-pr-depth": entry ? String(depth) : undefined,
    lead: <ItemGlyph item={item} />,
    title: owners ? <a href={item.url} target="_blank" rel="noreferrer noopener"
      className="focus-ring-inset hover:underline after:absolute after:inset-0">{title}</a> : title,
    sub: <><span title={meta}>{meta}</span>{owners && <span className="relative block">{owners}</span>}</>,
    meta: checks && entry && <span title={checks} className="flex items-center gap-1">
      <ChecksMark checks={entry.checks} />
      <span className="hidden max-w-32 truncate @lg:inline">{checks}</span>
    </span>,
    trailing: <LinkStatePill item={item} className="max-w-24 truncate" />,
    className: "relative hover:bg-surface-hover",
  };
  return onOpen ? <DetailRow {...row} onClick={onOpen} /> : <DetailRow {...row} />;
}
