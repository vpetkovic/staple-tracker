import { NOTHING_OPEN, setFlowsPlace } from "./flows-place";
import { leaving } from "./leave-guard";
import { leaveOverlays } from "./back-to-close";
import { navigateTo, type StapleSession } from "./session";

/** The Flows page on a ticket, from anywhere: whatever lies over the page goes first, and Back comes back here. */
export function openInFlows(session: StapleSession, { workspace, flow, ticket }: { workspace: string; flow: string; ticket: string }): void {
  leaving(() => leaveOverlays(() => {
    navigateTo(session, "flows");
    // After it: a page switched to opens with nothing beside it.
    setFlowsPlace({ workspace, flow, ...NOTHING_OPEN, ticket });
  }));
}
