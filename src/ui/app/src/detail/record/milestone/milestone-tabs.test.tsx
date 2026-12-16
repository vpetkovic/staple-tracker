/**
 * A milestone's page tabs (unified workflow). A simple milestone's Overview is its work in order
 * and its checkpoints, and nothing on it says stream, source, contract or readiness; its strip has
 * no Readiness. A coordinated one's Overview is its streams, sources and checkpoints, and its
 * Readiness tab has the behind-source card with its three answers, the matrix and the contracts.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import type { IssueRow, MilestoneCoordination, MilestoneView } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { criterion, goal, member, view } from "@/views/milestones/fixtures";
import { detail, issue } from "../../detail-fixture";
import { recordTabs } from "../record-model";
import { MilestoneOverviewTab, MilestoneReadinessTab } from "./MilestoneTabs";

const noop = () => {};
const row = (workspace: string, identifier: string, status = "todo", blockedBy: string[] = []): IssueRow => ({
  workspace,
  issue: { identifier, title: `${identifier} title`, status, assignee: status === "in_progress" ? "codex" : null, estimatedSeconds: 3600 } as IssueRow["issue"],
  claim: null,
  deps: { blockedBy, blocks: [] },
});

const simpleView = view({
  milestone: { identifier: "APP-40", title: "Account recovery beta" },
  members: [member({ identifier: "APP-41", status: "done" }), member({ identifier: "APP-42" })],
  next: { identifier: "APP-42", position: 1 },
  goal: goal({ criteria: [criterion({ position: 1, text: "Locked-out users get back in" })], pace: { message: "On track. 4h of work is left." } }),
});

const coordination: MilestoneCoordination = {
  streams: [
    { id: "s-fds", name: "FDS", workspace: "fds", from: "workspace fds", members: ["FDS-41"] },
    { id: "s-api", name: "Exercise API", workspace: "acme", from: "workspace acme", members: ["APP-418"] },
  ],
  sources: [
    {
      id: "vocab",
      name: "Equipment vocabulary",
      producer: { ref: "FDS-41", workspace: "fds", title: "Vocabulary" },
      revision: "r2",
      revisedAt: "2026-12-08T00:00:00Z",
      consumers: [{ ref: "APP-418", workspace: "acme", title: "Conformance suite", status: "done", verifiedAt: "r1" }],
    },
  ],
  checkpointEdges: [{ from: "APP-418", checkpoint: 1 }],
};
const coordinatedView = view({
  milestone: { identifier: "APP-50", title: "Vocabulary rollout" },
  members: [member({ identifier: "FDS-41", workspace: "fds", status: "done" }), member({ identifier: "APP-418", status: "done" })],
  goal: goal({ criteria: [criterion({ position: 1, text: "Conformance green" })] }),
  coordination,
});

const pageOf = (plan: MilestoneView) => detail({ workspace: "acme", issue: issue({ identifier: plan.milestone.identifier, kind: "milestone", title: plan.milestone.title }), milestonePlan: plan });
const draw = (node: React.ReactNode, rows: IssueRow[] = []) =>
  renderToStaticMarkup(<SessionContext.Provider value={fakeSession({ ws: "acme", issues: { data: rows, error: undefined, loading: false, reload: noop } })}>{node}</SessionContext.Provider>);
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("a simple milestone's page", () => {
  const page = pageOf(simpleView);

  it("has Overview, Work and Map and no Readiness", () => {
    expect(recordTabs(page, "milestone").map((tab) => tab.label)).toEqual(["Overview", "Work", "Map", "Activity", "Documents", "Files"]);
    expect(recordTabs(page, "milestone").find((tab) => tab.id === "work")?.count).toBe(2);
  });

  it("shows its work in order with the next one marked, its checkpoints and its pace, and nothing about streams or sources", () => {
    const html = draw(<MilestoneOverviewTab detail={page} workspace="acme" onAuthError={noop} refresh={noop} />, [row("acme", "APP-41", "done"), row("acme", "APP-42", "in_progress")]);
    expect(html).toContain('data-milestone-overview="simple"');
    expect(html).toContain('data-milestone-overview-member="APP-41"');
    expect(html).toContain('data-pickup-cue="next"');
    const text = words(html);
    expect(text).toContain("Work, in order 1 of 2 done");
    expect(text).toContain("Checkpoints 0 of 1 met");
    expect(text).toContain("Locked-out users get back in Not marked yet");
    expect(text).toContain("On track. 4h of work is left.");
    expect(text).toContain("codex");
    expect(text).toMatch(/1h/);
    for (const word of [/stream/i, /source/i, /contract/i, /readiness/i]) expect(text).not.toMatch(word);
  });

  it("says when there is no work and no checkpoint", () => {
    const empty = pageOf(view({ milestone: { identifier: "APP-60" }, goal: goal({ pace: { message: "No target." } }) }));
    const html = draw(<MilestoneOverviewTab detail={empty} workspace="acme" onAuthError={noop} refresh={noop} />);
    expect(html).toContain("data-milestone-no-work");
    expect(html).toContain("data-milestone-no-checkpoints");
  });
});

describe("a coordinated milestone's page", () => {
  const page = pageOf(coordinatedView);

  it("adds Readiness after Map", () => {
    expect(recordTabs(page, "milestone").map((tab) => tab.label)).toEqual(["Overview", "Work", "Map", "Readiness", "Activity", "Documents", "Files"]);
  });

  it("shows a card per stream, the sources and the checkpoints", () => {
    const html = draw(<MilestoneOverviewTab detail={page} workspace="acme" onAuthError={noop} refresh={noop} />, [row("fds", "FDS-41", "done"), row("acme", "APP-418", "done")]);
    expect(html).toContain('data-milestone-overview="coordinated"');
    expect(html).toContain('data-milestone-stream="s-fds"');
    expect(html).toContain('data-milestone-stream="s-api"');
    expect(html).toContain('data-milestone-source="vocab"');
    expect(html).not.toContain("data-milestone-work-in-order");
    const text = words(html);
    expect(text).toContain("behind r1");
    expect(text).toContain("source r2");
  });

  it("puts the behind-source card with its three answers above the matrix and the contracts", () => {
    const html = draw(<MilestoneReadinessTab detail={page} workspace="acme" onAuthError={noop} refresh={noop} />, [row("fds", "FDS-41", "done"), row("acme", "APP-418", "done")]);
    expect(html.indexOf("data-behind-source-card")).toBeGreaterThan(-1);
    expect(html.indexOf("data-behind-source-card")).toBeLessThan(html.indexOf("data-readiness-matrix"));
    expect(html).toContain('data-pin-action="verify"');
    expect(html).toContain('data-pin-action="follow-up"');
    expect(html).toContain('data-pin-action="not-affected"');
    expect(words(html)).toContain("Verify at r2");
    expect(html).toContain('data-readiness-row="s-fds"');
    expect(html).toContain('data-readiness-row="all"');
    for (const name of ["Execution", "Dependencies", "Compatibility", "Integration", "Verification"]) expect(html).toContain(`>${name}<`);
    expect(html).toContain('data-contract="vocab"');
  });

  it("has no behind-source card once every consumer is at the source's revision", () => {
    const caughtUp = pageOf({ ...coordinatedView, coordination: { ...coordination, sources: [{ ...coordination.sources![0]!, consumers: [{ ...coordination.sources![0]!.consumers[0]!, verifiedAt: "r2" }] }] } });
    const html = draw(<MilestoneReadinessTab detail={caughtUp} workspace="acme" onAuthError={noop} refresh={noop} />);
    expect(html).not.toContain("data-behind-source-card");
    expect(html).toContain("data-readiness-matrix");
  });
});
