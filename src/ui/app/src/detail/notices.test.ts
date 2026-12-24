import { describe, expect, it } from "vitest";
import { prLink } from "@/integrations/pull-request-fixture";
import type { AgentSession, IssueGate, MilestoneView, TrackedSource } from "@/lib/types";
import type { AutopilotMark } from "@/lib/runs";
import { detail, issue } from "./detail-fixture";
import { noticesFor } from "./notices";

const gate: IssueGate = {
  owner: "Ada", requestedBy: "worker", requestedAt: "2026-12-20T01:00:00Z", state: "pending", resolvedAt: null, resolvedBy: null,
};
const agentSession: AgentSession = {
  state: "connected", ref: "session", checkpoint: "current", provider: "test", model: null,
  code: null, assist: null, reminders: false, seen: null, usage: null,
};
const hold = { owner: "Ada", action: "confirm plan" };
const feedback = { kind: "refused" as const, refusal: { code: "conflict", message: "busy", blockers: ["A-1"], retryable: true, fromServer: true } };
const merged = prLink(7, { state: "merged" });
function milestone(...verifiedAt: (string | null)[]): MilestoneView {
  const source: TrackedSource = {
    id: "api", name: "API", revision: "r2", producer: { ref: "A-1", workspace: "a", title: "Producer" },
    consumers: verifiedAt.map((at, i) => ({ ref: "A-" + (i + 2), workspace: "a", title: "Consumer", status: "done", verifiedAt: at })),
  };
  return { coordination: { sources: [source] } } as MilestoneView;
}

describe("detail notices", () => {
  it("puts the active gate first, preserves refusal data and suppresses Mark done while parked", () => {
    const d = detail({ gate, issue: issue({ status: "blocked", pickupHold: hold, unblockOwner: "Pat", unblockAction: "review" }),
      externalLinks: [merged], agentSession, milestonePlan: milestone("r1", null, "r2") });
    const notices = noticesFor(d, { feedback });
    expect(notices.map(n => [n.kind, n.tone])).toEqual([
      ["gate", "review"], ["refusal", "blocked"], ["hold", "blocked"], ["unblock", "blocked"],
      ["live", "live"], ["source-behind", "review"],
    ]);
    expect(notices[0]).toMatchObject({ gate, queue: d.childrenQueued });
    expect(notices[1]).toMatchObject({ feedback });
    expect(notices[2]).toMatchObject({ hold });
    expect(notices[3]).toMatchObject({ owner: "Pat", action: "review" });
    expect(notices[5]).toMatchObject({ pins: [{ consumer: { ref: "A-2" } }, { consumer: { ref: "A-3" } }] });
  });

  it("keeps all blocking child links, the merged offer and both live sources in priority order", () => {
    const children = [issue({ identifier: "A-1", status: "blocked", unblockOwner: "Ada" }), issue(),
      issue({ identifier: "A-3", status: "blocked", unblockAction: "confirm" })];
    const autopilot = { kind: "ticket", entry: { run: { id: "run" } } } as AutopilotMark;
    const notices = noticesFor(detail({ issue: issue({ status: "blocked" }), children,
      externalLinks: [merged, prLink(8)], agentSession, milestonePlan: milestone(null) }), { autopilot });
    expect(notices.map(n => n.kind)).toEqual(["derived-blocked", "merged-pr", "live", "source-behind"]);
    expect(notices[0]).toMatchObject({ children: [children[0], children[2]] });
    expect(notices[1]).toMatchObject({ tone: "ok", offer: { merged: [merged], done: { id: "done" } } });
    expect(notices[2]).toMatchObject({ agentSession, autopilot });
    expect(notices[3]).toMatchObject({ tone: "neutral" });
  });

  it("keeps changes requested and the request form, but omits resolved and current notices", () => {
    expect(noticesFor(detail({ gate: { ...gate, state: "changes_requested" } }))[0]?.kind).toBe("gate");
    expect(noticesFor(detail({ children: [issue()] }), { requestOpen: true })[0]?.kind).toBe("gate");
    expect(noticesFor(detail({ gate: { ...gate, state: "approved" }, issue: issue({ status: "done" }),
      externalLinks: [merged], milestonePlan: milestone("r2") }))).toEqual([]);
    expect(noticesFor(detail())).toEqual([]);
  });
});
