/**
 * The record page's Work and Overview read the same two things: the rows the page already holds
 * (no request of their own) and the feature's scoped graph (`/api/graph?root=`, the read the Map
 * makes), for the planned rows that are not tickets yet.
 */
import { useCallback, useMemo } from "react";
import { getScopedGraph, type AuthError } from "@/lib/api";
import { openRecordPage } from "@/lib/record-page";
import { useSession, type StapleSession } from "@/lib/session";
import { statusCategory } from "@/lib/settings";
import type { IssueDetail, ScopedGraph } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { hasNoNumber, planRecordOf, requestScaffold, scaffoldOnArrival } from "../plan-record";
import { openDetailTab } from "../tabs/open-tab";
import { featureWorkSections, liveWorkOf, type WorkSection } from "./feature-work-model";

export interface FeatureWork {
  sections: WorkSection[];
  live: ReturnType<typeof liveWorkOf>;
  /** The planned rows have arrived (or failed: the live work is drawn without them). */
  graphSettled: boolean;
  graphError: Error | null;
}

export function useFeatureWork(detail: IssueDetail, workspace: string, onAuthError: (error: AuthError) => void): FeatureWork {
  const session = useSession();
  // Asked as the Map asks (MapTab.tsx), without loading the canvas: its number, or an unnumbered idea's id.
  const root = hasNoNumber(detail.issue) ? detail.issue.id : detail.issue.identifier;
  const load = useCallback((signal?: AbortSignal) => getScopedGraph({ root, ws: workspace || undefined }, signal), [root, workspace]);
  const graph = useResource<ScopedGraph>(load, [root, workspace, session.version], onAuthError);
  const rows = session.issues.data;
  const sections = useMemo(() => featureWorkSections(detail, rows, graph.data ?? null, statusCategory), [detail, rows, graph.data]);
  const live = useMemo(() => liveWorkOf(detail, rows), [detail, rows]);
  return { sections, live, graphSettled: graph.data !== undefined || graph.error !== undefined, graphError: graph.error ?? null };
}

/**
 * Scaffold, from the page: never a one-click write. The record's own opens its Plan tab with the
 * preview; a sub-feature's opens that sub-feature's page on Plan with its preview.
 */
export function startScaffold(session: StapleSession, detail: IssueDetail, target: { ideaId: string; ref: string }): void {
  scaffoldOnArrival(target.ideaId);
  if (planRecordOf(detail)?.idea.id === target.ideaId) {
    openDetailTab("plan");
    // Already on Plan: the mounted tab hears the request instead.
    window.setTimeout(requestScaffold, 0);
    return;
  }
  const child = planRecordOf(detail)?.children.find(idea => idea.id === target.ideaId);
  openRecordPage(session, detail.workspace, target.ref, { tab: "plan", crumb: child ? { noun: "Features", title: child.title } : null });
}
