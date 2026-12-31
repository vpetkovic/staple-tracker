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
import type { TabIntent } from "./open-tab";
import type { ComponentType } from "react";
import type { AuthError } from "@/lib/api";
import type { IssueDetail } from "@/lib/types";

export interface TabProps {
  tabIntent?: TabIntent | null;
  clearTabIntent?: () => void;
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
  /** When folded, the id of the tab that handles this former target. */
  aliasOf?: string;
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
import { MapTab, hasScopedMap } from "./MapTab";
import { horizonPlanOf, isIdeaDetail, planRecordOf } from "../plan-record";
import { lazyNamed } from "@/lib/lazy";
import { milestoneDisclosure } from "../record/milestone-model";

/**
 * AN IDEA HAS ITS OWN STRIP. An unpromoted idea is a plan, not work: Plan replaces Overview, and
 * Connections, For agents and Time read the plan rather than the tracker. The kind and the state
 * choose the tabs here and nowhere else, through `available`; documents, files and activity are
 * the issue's own and are shared. Once promoted the record is an epic: it gets the task strip,
 * and keeps the Plan tab for the plan actions its state still offers.
 */
const task = (detail: Parameters<NonNullable<TabDefinition["available"]>>[0]) => !isIdeaDetail(detail);

/**
 * A feature (an idea or an epic) or a milestone: what has a Map, while the
 * unified workflow is on. Off, no detail has one and the strip is what it always was.
 */
const hasMap = (detail: IssueDetail, context: TabContext) =>
  context.unified && hasScopedMap(detail);

const documentCount = (detail: IssueDetail) => detail.documents.length + (detail.pages?.length ?? 0) || null;

/** What the External links tab lists: the ticket's own links and, on a parent, the pull requests only its descendants carry. */
const externalLinkCount = (detail: IssueDetail) =>
  (detail.externalLinks?.length ?? 0) + (detail.subtreePullRequests ?? []).filter((pr) => !pr.own).length || null;

/** Count the rows shown by Connections, including descendant-only pull requests. */
function relationCount(detail: IssueDetail): number | null {
  return detail.blockedBy.length + detail.crossBlockers.length + detail.blocks.length + detail.children.length
    + Number(detail.ancestors.length > 0) + Number(!!detail.milestone) + Number(!!detail.foundIn)
    + (externalLinkCount(detail) ?? 0) + Number(!!detail.scaffoldedFrom) + Number(!!detail.sparkedBy)
    + (detail.milestonePlan?.members.filter(member => !detail.children.some(child => child.id === member.issueId && (member.workspace ?? detail.workspace) === detail.workspace)).length ?? 0)
    + (detail.findings?.length ?? 0) + (detail.sparked?.length ?? 0) || null;
}

/** Direct connections on an unpromoted idea: parent, horizon, sub-ideas, linked work and research. */
function ideaConnectionCount(detail: IssueDetail): number | null {
  const record = planRecordOf(detail);
  if (!record) return null;
  return Number(!!record.parent) + Number(!!record.horizon) + record.children.length + record.linked.length + (record.exploration?.length ?? 0) || null;
}

export const TABS: readonly TabDefinition[] = [
  { id: "overview", label: "Overview", component: OverviewTab, available: task },
  { id: "plan", label: "Plan", component: PlanTab, available: (detail) => planRecordOf(detail) !== null },
  // Events load separately. The comment total is known even when the detail carries only the latest page.
  { id: "activity", label: "Activity", component: ActivityTab, count: d => (d.commentPage?.total ?? d.comments.length) || null },
  { id: "documents", label: "Documents", component: DocumentsTab, count: documentCount },
  { id: "files", label: "Files", component: FilesTab, count: d => d.attachments.length || null },
  { id: "external-links", label: "External links", component: ExternalLinksTab, aliasOf: "relations", available: task, count: externalLinkCount },
  { id: "relations", label: "Connections", component: RelationsTab, available: task, count: relationCount },
  { id: "idea-connections", label: "Connections", component: IdeaConnectionsTab, available: isIdeaDetail, count: ideaConnectionCount },
  { id: "analytics", label: "Time", component: AnalyticsTab, available: task },
  { id: "plan-time", label: "Time", component: PlanTimeTab, available: isIdeaDetail },
  { id: "agent", label: "For agents", component: AgentViewTab, available: task },
  { id: "idea-agent", label: "For agents", component: IdeaAgentViewTab, available: isIdeaDetail },
];

/**
 * The unified workflow's tabs, kept apart from `TABS` so the strip every experiment-off page
 * draws is that list and nothing else. Each goes in after the tab named by `after`.
 */
export const UNIFIED_TABS: ReadonlyArray<TabDefinition & { after: string }> = [
  /** A feature's or a milestone's Map (MapTab.tsx): after Connections, the rows it draws. */
  { id: "map", label: "Map", component: MapTab, aliasOf: "relations", available: hasMap, after: "idea-connections" },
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
  return all.filter((tab) => !tab.aliasOf && (tab.available?.(detail, context) ?? true));
}

/**
 * THE RECORD PAGE'S TABS (unified workflow, detail/record/RecordPage.tsx): a feature's and a
 * milestone's page, in the page's order. Overview is always first and every page opens on it.
 * A page tab is a drawer tab shown on the page (`from`), under the page's id and label, for the
 * records it applies to; a tab of the page's own registers here the same way.
 *
 *   Feature:   Overview, Plan, Work, Map, Timeline, Activity, Documents, Files, For agents
 *   Milestone: Overview, Work, Features (on the roadmap), Map, Readiness (when it has streams, a tracked source or a
 *              verified-with edge), Activity, Documents, Files
 *
 * Map is the scoped graph (MapTab.tsx). A feature's Overview, Work and Timeline and a milestone's
 * Overview, Work and Readiness are the page's own (detail/record/): they load with the page, never
 * with the drawer. External links stay a tab while there are any, until the Details panel carries
 * them.
 */
export type PageRecord = "feature" | "idea" | "milestone";

export interface PageTabDefinition {
  /** The page's id: what `tab=` says. Stable; never rename. */
  id: string;
  label: string;
  /** The drawer tab it shows, for a page tab that is a drawer tab shown on the page. */
  from?: string;
  /** The page's own tab, loaded with the page (lazily), instead of a drawer tab. */
  component?: ComponentType<TabProps>;
  /** Which records have it: a promoted or plain epic is a `feature`, an unpromoted idea an `idea`. */
  records: readonly PageRecord[];
  available?: (detail: IssueDetail) => boolean;
  count?: (detail: IssueDetail) => number | null;
}

const FeatureOverview = lazyNamed(() => import("../record/FeatureOverview"), "FeatureOverview").Component;
const FeatureWork = lazyNamed(() => import("../record/FeatureWork"), "FeatureWork").Component;
const FeatureTimeline = lazyNamed(() => import("../record/FeatureTimeline"), "FeatureTimeline").Component;
// A milestone's Overview (its work in order and checkpoints; streams and sources when it has them),
// Work (editable in order; grouped by stream when it has them) and Readiness (milestone/MilestoneTabs.tsx).
const MilestoneOverviewTab = lazyNamed(() => import("../record/milestone/MilestoneTabs"), "MilestoneOverviewTab").Component;
const MilestoneFeaturesTab = lazyNamed(() => import("../record/milestone/MilestoneTabs"), "MilestoneFeaturesTab").Component;
const MilestoneWorkTab = lazyNamed(() => import("../record/milestone/MilestoneTabs"), "MilestoneWorkTab").Component;
const MilestoneReadinessTab = lazyNamed(() => import("../record/milestone/MilestoneTabs"), "MilestoneReadinessTab").Component;

export const PAGE_TABS: readonly PageTabDefinition[] = [
  { id: "overview", label: "Overview", component: MilestoneOverviewTab, records: ["milestone"] },
  // A feature's Overview follows its state, before work starts and after (FeatureOverview.tsx).
  { id: "overview", label: "Overview", component: FeatureOverview, records: ["feature", "idea"] },
  { id: "plan", label: "Plan", from: "plan", records: ["feature", "idea"], available: (detail) => planRecordOf(detail) !== null },
  { id: "work", label: "Work", component: FeatureWork, records: ["feature", "idea"] },
  { id: "work", label: "Work", component: MilestoneWorkTab, records: ["milestone"], count: (detail) => (detail.milestonePlan?.members.length ?? 0) + (detail.milestonePlan?.references?.length ?? 0) || null },
  { id: "features", label: "Features", component: MilestoneFeaturesTab, records: ["milestone"], available: (detail) => horizonPlanOf(detail) !== null },
  { id: "map", label: "Map", from: "map", records: ["feature", "idea", "milestone"] },
  { id: "readiness", label: "Readiness", component: MilestoneReadinessTab, records: ["milestone"], available: milestoneReadiness },
  { id: "timeline", label: "Timeline", component: FeatureTimeline, records: ["feature", "idea"] },
  { id: "activity", label: "Activity", from: "activity", records: ["feature", "idea", "milestone"] },
  { id: "documents", label: "Documents", from: "documents", records: ["feature", "idea", "milestone"], count: documentCount },
  { id: "files", label: "Files", from: "files", records: ["feature", "idea", "milestone"], count: (detail) => detail.attachments.length || null },
  { id: "external-links", label: "External links", from: "external-links", records: ["feature", "milestone"], available: (detail) => externalLinkCount(detail) !== null, count: externalLinkCount },
  { id: "agent", label: "For agents", from: "agent", records: ["feature"] },
  { id: "idea-agent", label: "For agents", from: "idea-agent", records: ["idea"] },
];

/** The page's tab a drawer tab is shown as (an `openDetailTab` asked on the page), or null when the page has none. */
export const PAGE_TAB_OF_DRAWER: Readonly<Record<string, string>> = {
  overview: "overview",
  plan: "plan",
  map: "map",
  analytics: "timeline",
  "plan-time": "timeline",
  activity: "activity",
  documents: "documents",
  files: "files",
  "external-links": "external-links",
  agent: "agent",
  "idea-agent": "idea-agent",
  // The page's own, asked by the page's own blocks (Overview's "more in Work", "Open map").
  work: "work",
  features: "features",
  timeline: "timeline",
};

/*
 * Asking the panel to open a tab lives in ./open-tab.ts, which imports no tab: a row or a
 * chip that offers "open the Documents tab" must not pull every tab, the relations canvas
 * and the document diff into the page with it. Re-exported here for callers inside the panel.
 */
export {
  onOpenDetailTab, openActivityComment, openDetailTab, openTabOnArrival, resolveTabAlias,
  resolveTabIntent, takeArrivalIntent, takeArrivalTab, takePendingDocumentKey,
  type TabAlias, type TabIntent, type TabOptions,
} from "./open-tab";
