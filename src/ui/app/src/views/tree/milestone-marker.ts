/**
 * Where a row's milestone marker goes (TreeView): a horizon opens where the plan shows it
 * (`session.openHorizon`: Plan's Horizons lens while its workspace has planning on, else the
 * Milestones view); any other milestone opens the Milestones view on it, in its own workspace
 * (`openMilestoneIn`). With the unified workflow on, the milestone chip opens the milestone's
 * page (DESIGN-SPEC §4.2: each chip opens the page whose mark it wears).
 */
import { openRecordPage } from "@/lib/record-page";
import type { StapleSession } from "@/lib/session";
import { unifiedWorkflowOn } from "@/lib/unified-workflow";
import { openMilestoneIn } from "@/views/milestones/open-milestone";

export function openMilestoneMarker(
  session: Pick<StapleSession, "mode" | "ws" | "setWs" | "focusMilestone" | "openHorizon"> & Partial<Pick<StapleSession, "labs" | "open">>,
  workspace: string,
  identifier: string,
  horizon: boolean,
  title?: string,
): void {
  if (horizon) session.openHorizon(workspace, identifier);
  else if (unifiedWorkflowOn(session.labs) && session.open) openRecordPage({ open: session.open }, workspace, identifier, { crumb: title ? { noun: "Milestones", title } : null });
  else openMilestoneIn(session, workspace, identifier);
}
