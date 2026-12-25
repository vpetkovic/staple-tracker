import { setFlowsPlace } from "./flows-place";
import { leaveOverlays } from "./back-to-close";
import { navigateTo, type StapleSession } from "./session";

/** The Flows page on a ticket, from anywhere: whatever lies over the page goes first, and Back comes back here. */
export function openInFlows(session: StapleSession, { workspace, flow, ticket }: { workspace: string; flow: string; ticket: string }): void {
  leaveOverlays(() => {
    setFlowsPlace({ workspace, flow, stage: null, ticket });
    navigateTo(session, "flows");
  });
}
