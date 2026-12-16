/**
 * The detail panel's tab list.
 *
 * This is the seam between U1 and the three tickets that follow. IssueDetailPanel
 * renders whatever is in this array and knows nothing else about any tab, so adding a
 * tab is one new file under detail/tabs/ plus one entry here — no edit to the panel,
 * no edit to the shell, and no chance of two agents colliding on the same line for
 * different reasons.
 *
 *   U2 → documents  (viewer + revision diff)
 *   U3 → activity   (unified timeline: events + comments + status changes)
 *   U4 → agent      ("what the agent sees" — the MCP context payload)
 *
 * Every tab receives the same props: the loaded detail, and the callbacks it needs to
 * act. If a tab needs more data it fetches it itself with useResource, which enrols it
 * in the fingerprint refresh automatically.
 */
import { createElement, type ComponentType } from "react";
import type { AuthError } from "@/lib/api";
import type { IssueDetail } from "@/lib/types";

export interface TabProps {
  detail: IssueDetail;
  /** The workspace slug the detail was loaded from — required on every API call. */
  workspace: string;
  onAuthError: (error: AuthError) => void;
  /** Call after any write so the page reflects it without waiting for the next poll. */
  refresh: () => void;
  /**
   * Call just before a change that may make this tab shorter (a filter, a collapsed section):
   * the scroll then stays where the reader has it instead of being pulled up (tab-scroll.ts).
   */
  holdScroll?: () => void;
}

/** What the page knows that a tab's availability may depend on, read once per page. */
export interface TabContext {
  /** The unified workflow experiment (`lib/unified-workflow.ts`): its tabs are on the strip only while it is on. */
  unified: boolean;
}

export interface TabDefinition {
  /** Stable: code, tests and the open-tab event key off it. Never rename. */
  id: string;
  /** What a person reads on the strip: plain words, not engineer words. */
  label: string;
  component: ComponentType<TabProps>;
  /** Hide the tab entirely when it has nothing to show, or does not apply to this kind. Documents and Files leave this unset: an empty tab is the answer. */
  available?: (detail: IssueDetail, context: TabContext) => boolean;
  /** A number drawn after the label, when the tab holds a countable set; null draws none. */
  count?: (detail: IssueDetail) => number | null;
}

import { ExternalLinksTab } from "./ExternalLinksTab";
import { OverviewTab } from "./OverviewTab";
import { DocumentsTab } from "./DocumentsTab";
import { FilesTab } from "./FilesTab";
import { ActivityTab } from "./ActivityTab";
import { AgentViewTab } from "./AgentViewTab";
import { AnalyticsTab } from "./AnalyticsTab";
import { RelationsTab } from "./RelationsTab";
import { PlanTab } from "./PlanTab";
import { IdeaConnectionsTab } from "./IdeaConnectionsTab";
import { IdeaAgentViewTab } from "./IdeaAgentViewTab";
import { PlanTimeTab } from "./PlanTimeTab";
import { MapTab } from "./MapTab";
import { isIdeaDetail, planRecordOf } from "../plan-record";
import { lazyNamed } from "@/lib/lazy";
import { LoadingState } from "@/views/ViewChrome";
import { milestoneDisclosure } from "../record/milestone-model";

/**
 * AN IDEA HAS ITS OWN STRIP. An unpromoted idea is a plan, not work: Plan replaces Details, and
 * Connections, For agents and Time read the plan rather than the tracker. The kind and the state
 * choose the tabs here and nowhere else, through `available`; documents, files and activity are
 * the issue's own and are shared. Once promoted the record is an epic: it gets the task strip,
 * and keeps the Plan tab for the plan actions its state still offers.
 */
const task = (detail: Parameters<NonNullable<TabDefinition["available"]>>[0]) => !isIdeaDetail(detail);

/**
 * A feature (an idea or an epic) or a milestone that is not a horizon: what has a Map, while the
 * unified workflow is on. Off, no detail has one and the strip is what it always was.
 */
const hasMap = (detail: IssueDetail, context: TabContext) =>
  context.unified &&
  (isIdeaDetail(detail) || detail.issue.kind === "epic" || planRecordOf(detail) !== null || (detail.issue.kind === "milestone" && !detail.horizonPlan));

/** What the External links tab lists: the ticket's own links and, on a parent, the pull requests only its descendants carry. */
const externalLinkCount = (detail: IssueDetail) =>
  (detail.externalLinks?.length ?? 0) + (detail.subtreePullRequests ?? []).filter((pr) => !pr.own).length || null;

export const TABS: readonly TabDefinition[] = [
  { id: "overview", label: "Details", component: OverviewTab, available: task },
  { id: "plan", label: "Plan", component: PlanTab, available: (detail) => planRecordOf(detail) !== null },
  /**
   * O2b (STA-132) — the ticket's place in the plan, on a mini canvas.
   *
   * SECOND, straight after Details, because it answers the question a reader has while
   * still looking at Details: "what is this attached to?". Details lists the relations
   * as rows; this draws them, and the two belong next to each other rather than either
   * side of the activity feed.
   *
   * Never hidden for a ticket, deliberately, and for the same reason Analytics is not (an idea
   * has its own Connections below): a ticket with nothing attached to it is a fact worth being able to check, and a tab
   * that vanishes teaches nobody that the feature exists. The tab renders "no relations"
   * rather than an empty canvas, which is the honest version of the same answer.
   */
  { id: "external-links", label: "External links", component: ExternalLinksTab, available: task, count: externalLinkCount },
  { id: "relations", label: "Connections", component: RelationsTab, available: task },
  { id: "idea-connections", label: "Connections", component: IdeaConnectionsTab, available: isIdeaDetail },
  /**
   * Always on the strip, including when nothing has been written. An empty
   * Documents tab is how a reader learns that a plan lives here and that
   * screenshots live under Files. A tab that vanishes looks like the feature
   * is gone.
   */
  { id: "documents", label: "Documents", component: DocumentsTab },
  /**
   * Always on the strip, including when the ticket has no files. An empty list
   * is the answer, and a tab that appears only after the first upload makes the
   * strip jump and hides the place a file would go.
   */
  { id: "files", label: "Files", component: FilesTab },
  { id: "activity", label: "Activity", component: ActivityTab },
  { id: "agent", label: "For agents", component: AgentViewTab, available: task },
  { id: "idea-agent", label: "For agents", component: IdeaAgentViewTab, available: isIdeaDetail },
  /**
   * STA-82 — estimate vs actual. LAST, after "For agents", per the epic.
   *
   * Never hidden for a ticket (an idea has its own Time, below). It is tempting to hide the tab
   * when nothing is estimated, but that is exactly backwards: an issue with no
   * estimate is the one where the tab has something to tell you ("no estimate
   * recorded — set one with --estimate at plan time"), and a tab that vanishes
   * teaches nobody that the feature exists. Hiding it would also make the tab
   * strip's width jump around as work moves through statuses.
   */
  { id: "analytics", label: "Time", component: AnalyticsTab, available: task },
  { id: "plan-time", label: "Time", component: PlanTimeTab, available: isIdeaDetail },
];

/**
 * The unified workflow's tabs, kept apart from `TABS` so the strip every experiment-off page
 * draws is that list and nothing else. Each goes in after the tab named by `after`.
 */
export const UNIFIED_TABS: ReadonlyArray<TabDefinition & { after: string }> = [
  /** A feature's or a milestone's Map (MapTab.tsx): after Connections, the rows it draws. */
  { id: "map", label: "Map", component: MapTab, available: hasMap, after: "idea-connections" },
];

/**
 * THE MILESTONE PAGE'S OWN TABS (unified workflow): drawn only on a milestone's record page, never
 * on the drawer's strip, and loaded with the page's first look at one (they carry the milestone's
 * work list and readiness, which no drawer needs).
 *
 *   milestone-overview   its work in order and its checkpoints; streams and sources when it has them
 *   milestone-work       its work, editable in order as on Milestones; grouped by stream when it has them
 *   milestone-readiness  five questions per stream, the behind-source card and the contracts
 */
const milestoneTabs = (name: "MilestoneOverviewTab" | "MilestoneWorkTab" | "MilestoneReadinessTab") =>
  lazyNamed(() => import("../record/milestone/MilestoneTabs"), name, createElement(LoadingState, { rows: 4 })).Component;

export const PAGE_OWN_TABS: readonly TabDefinition[] = [
  { id: "milestone-overview", label: "Overview", component: milestoneTabs("MilestoneOverviewTab") },
  { id: "milestone-work", label: "Work", component: milestoneTabs("MilestoneWorkTab") },
  { id: "milestone-readiness", label: "Readiness", component: milestoneTabs("MilestoneReadinessTab") },
];

/** A milestone's page has Readiness once it has streams, a tracked source or a verified-with edge (DESIGN-SPEC §7.2). */
const milestoneReadiness = (detail: IssueDetail) => (detail.milestonePlan ? milestoneDisclosure(detail.milestonePlan, detail.workspace).shows.readiness : false);

const OFF: TabContext = { unified: false };

/** The strip for this detail; without a context, as it is with every experiment off. */
export function visibleTabs(detail: IssueDetail, context: TabContext = OFF): TabDefinition[] {
  const all: TabDefinition[] = [...TABS];
  if (context.unified) {
    for (const tab of UNIFIED_TABS) all.splice(all.findIndex((other) => other.id === tab.after) + 1, 0, tab);
  }
  return all.filter((tab) => tab.available?.(detail, context) ?? true);
}

/**
 * THE RECORD PAGE'S TABS (unified workflow, detail/record/RecordPage.tsx): a feature's and a
 * milestone's page, in the page's order. Overview is always first and every page opens on it.
 * A page tab is a drawer tab shown on the page (`from`), under the page's id and label, for the
 * records it applies to; a tab of the page's own registers here the same way.
 *
 *   Feature:   Overview, Plan, Work, Map, Timeline, Activity, Documents, Files, For agents
 *   Milestone: Overview, Work, Map, Readiness (when it has streams, a tracked source or a
 *              verified-with edge), Activity, Documents, Files
 *
 * Map is the scoped graph (MapTab.tsx). A milestone's Overview, Work and Readiness are the page's
 * own (`PAGE_OWN_TABS`). Until a feature's Work and Timeline exist, Time stands where the
 * Timeline goes, under its own name. External links
 * stay a tab while there are any, until the Details panel carries them.
 */
export type PageRecord = "feature" | "idea" | "milestone";

export interface PageTabDefinition {
  /** The page's id: what `tab=` says. Stable; never rename. */
  id: string;
  label: string;
  /** The drawer tab it shows. */
  from: string;
  /** Which records have it: a promoted or plain epic is a `feature`, an unpromoted idea an `idea`. */
  records: readonly PageRecord[];
  available?: (detail: IssueDetail) => boolean;
  count?: (detail: IssueDetail) => number | null;
}

export const PAGE_TABS: readonly PageTabDefinition[] = [
  { id: "overview", label: "Overview", from: "overview", records: ["feature"] },
  { id: "overview", label: "Overview", from: "milestone-overview", records: ["milestone"] },
  // An idea's plan is its overview until it is promoted: the brief, the questions, the decisions.
  { id: "overview", label: "Overview", from: "plan", records: ["idea"] },
  { id: "plan", label: "Plan", from: "plan", records: ["feature"], available: (detail) => planRecordOf(detail) !== null },
  { id: "work", label: "Work", from: "milestone-work", records: ["milestone"], count: (detail) => detail.milestonePlan?.members.length || null },
  { id: "map", label: "Map", from: "map", records: ["feature", "idea", "milestone"] },
  { id: "readiness", label: "Readiness", from: "milestone-readiness", records: ["milestone"], available: milestoneReadiness },
  { id: "analytics", label: "Time", from: "analytics", records: ["feature"] },
  { id: "plan-time", label: "Time", from: "plan-time", records: ["idea"] },
  { id: "activity", label: "Activity", from: "activity", records: ["feature", "idea", "milestone"] },
  { id: "documents", label: "Documents", from: "documents", records: ["feature", "idea", "milestone"], count: (detail) => detail.documents.length || null },
  { id: "files", label: "Files", from: "files", records: ["feature", "idea", "milestone"], count: (detail) => detail.attachments.length || null },
  { id: "external-links", label: "External links", from: "external-links", records: ["feature", "milestone"], available: (detail) => externalLinkCount(detail) !== null, count: externalLinkCount },
  { id: "agent", label: "For agents", from: "agent", records: ["feature"] },
  { id: "idea-agent", label: "For agents", from: "idea-agent", records: ["idea"] },
];

/*
 * Asking the panel to open a tab lives in ./open-tab.ts, which imports no tab: a row or a
 * chip that offers "open the Documents tab" must not pull every tab, the relations canvas
 * and the document diff into the page with it. Re-exported here for callers inside the panel.
 */
export { onOpenDetailTab, openDetailTab, openTabOnArrival, takeArrivalTab, takePendingDocumentKey } from "./open-tab";
