import { mergedOffer } from "@/integrations/MergedPullRequestNotice";
import { needsBorrowedDescriptor } from "@/lib/derived-blocked";
import { isActiveGate } from "@/lib/derived-queued";
import type { AutopilotMark } from "@/lib/runs";
import type { Issue, IssueDetail, SourceConsumer, TrackedSource } from "@/lib/types";
import { actionContextOf, type Feedback, type IssueActionsController } from "./use-issue-actions";

/** Accept the controller directly, or spread it with the request form and useAutopilotMark result. */
export type NoticeOptions = Partial<Pick<IssueActionsController, "feedback" | "names" | "extras">> & {
  requestOpen?: boolean;
  autopilot?: AutopilotMark | null;
};

export type DetailNotice =
  | { kind: "gate"; tone: "review"; gate: IssueDetail["gate"]; queue: IssueDetail["childrenQueued"]; releases: IssueDetail["gateReleases"]; requestOpen: boolean }
  | { kind: "refusal"; tone: "blocked"; feedback: Feedback }
  | { kind: "voided"; tone: "blocked" }
  | { kind: "hold"; tone: "blocked"; hold: NonNullable<Issue["pickupHold"]> }
  | { kind: "unblock"; tone: "blocked"; owner: Issue["unblockOwner"]; action: Issue["unblockAction"] }
  | { kind: "derived-blocked"; tone: "blocked"; children: Issue[] }
  | { kind: "merged-pr"; tone: "ok"; offer: NonNullable<ReturnType<typeof mergedOffer>> }
  | { kind: "live"; tone: "live"; agentSession: IssueDetail["agentSession"]; autopilot: AutopilotMark | null }
  | { kind: "source-behind"; tone: "review" | "neutral"; pins: { source: TrackedSource; consumer: SourceConsumer }[] };

/** The slot renders in this order. Keep the underlying records for actions, links and diagnostics. */
export function noticesFor(detail: IssueDetail, options: NoticeOptions = {}): DetailNotice[] {
  const notices: DetailNotice[] = [];
  const { issue, gate, children, childrenQueued, gateReleases, agentSession } = detail;
  const { feedback, requestOpen = false, autopilot = null } = options;

  if (issue.voided) notices.push({ kind: "voided", tone: "blocked" });
  if (isActiveGate(gate) || (requestOpen && children.length > 0)) {
    notices.push({ kind: "gate", tone: "review", gate, queue: childrenQueued, releases: gateReleases, requestOpen });
  }
  if (feedback) notices.push({ kind: "refusal", tone: "blocked", feedback });
  if (issue.pickupHold) notices.push({ kind: "hold", tone: "blocked", hold: issue.pickupHold });
  if (needsBorrowedDescriptor(issue)) {
    const blocked = children.filter(child => child.status === "blocked");
    if (blocked.length) notices.push({ kind: "derived-blocked", tone: "blocked", children: blocked });
  } else if (issue.status === "blocked") {
    notices.push({ kind: "unblock", tone: "blocked", owner: issue.unblockOwner, action: issue.unblockAction });
  }

  if (detail.externalLinks?.length) {
    const ctx = actionContextOf(detail, options.names ?? { worker: null, person: null }, options.extras);
    const offer = mergedOffer(detail, ctx);
    if (offer) notices.push({ kind: "merged-pr", tone: "ok", offer });
  }
  if (agentSession || autopilot) notices.push({ kind: "live", tone: "live", agentSession, autopilot });

  // A missing verification means "may be behind". A missing source revision tells us nothing.
  const sources = detail.milestonePlan?.coordination?.sources ?? [];
  const pins = sources.flatMap(source => source.revision
    ? source.consumers.filter(consumer => consumer.verifiedAt !== source.revision).map(consumer => ({ source, consumer }))
    : []);
  if (pins.length) {
    const confirmed = pins.some(pin => pin.consumer.verifiedAt !== null);
    notices.push({ kind: "source-behind", tone: confirmed ? "review" : "neutral", pins });
  }
  return notices;
}
