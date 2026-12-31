/**
 * The milestone wherever a detail meets one — see MilestoneParts.tsx.
 *
 * A member (direct or inherited) names its milestone in the breadcrumb, as a property and
 * under "Part of"; a milestone's own detail reads as a plan, not as a task nobody can start.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import type { EffectiveMilestone, IssueDetail } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { emptyFilters } from "@/lib/filters";
import { criterion, goal, member, progress, view } from "@/views/milestones/fixtures";
import { horizon, idea } from "@/views/plan/fixtures";
import { effective } from "@/views/queue/fixtures";
import { MilestoneMembers, MilestoneProgressSummary } from "./MilestoneParts";
import { detail, issue } from "./detail-fixture";
import type { DetailPresentation } from "./drawer";
import { DetailContent } from "./IssueDetailPanel";
import { useIssueActions } from "./IssueActions";
import { RelationsTab } from "./tabs/RelationsTab";

const noop = () => {};

const OCTOBER: EffectiveMilestone = {
  id: "id-STA-190",
  identifier: "STA-190",
  title: "October cut",
  status: "backlog",
  targetDate: "2026-10-31",
  via: null,
};

function Content({ d, presentation }: { d: IssueDetail; presentation: DetailPresentation }) {
  const controller = useIssueActions(noop);
  return (
    <DetailContent
      detail={d}
      presentation={presentation}
      expanded={presentation === "full"}
      mode="workspace"
      controller={controller}
      refresh={noop}
      onAuthError={noop}
      requestOpen={false}
      onRequestApproval={noop}
      onCloseRequest={noop}
      onReview={noop}
    />
  );
}

function render(d: IssueDetail, presentation: DetailPresentation = "drawer", unifiedWorkflow = false): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession({ labs: { computer: { unifiedWorkflow }, workspaces: {} } })}>
      <Content d={d} presentation={presentation} />
    </SessionContext.Provider>,
  );
}

const crumbOf = (html: string) => /<nav[^>]*data-detail-breadcrumb[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";

const TASK = detail({
  issue: issue({ identifier: "STA-322", title: "Scoped pickup", parentId: "epic" }),
  ancestors: [issue({ id: "epic", identifier: "STA-321", title: "Autopilot runs" })],
  milestone: { ...OCTOBER, via: { identifier: "STA-321", title: "Autopilot runs" } },
});

describe("a member's detail", () => {
  it("names the nearest parent above the title on a phone, and the milestone when there is no parent", () => {
    const crumb = crumbOf(render(TASK, "sheet"));
    expect(crumb).toContain("Autopilot runs");
    expect(crumb).not.toContain("data-breadcrumb-milestone");
    const loose = crumbOf(render(detail({ issue: issue({ identifier: "STA-330", title: "Loose" }), milestone: OCTOBER }), "sheet"));
    expect(loose).toContain('data-breadcrumb-milestone="STA-190"');
    expect(loose.indexOf("October cut")).toBeLessThan(loose.indexOf("STA-330"));
  });

  it("shows a Milestone property that says which ancestor it comes through", () => {
    const html = render(TASK, "full");
    expect(html).toContain(">Milestone<");
    expect(html).toContain('data-detail-milestone="STA-190"');
    expect(html).toContain('data-milestone-via="STA-321"');
    expect(html).toContain("via Autopilot runs");
  });

  it("says nothing about a milestone for work in none", () => {
    const html = render(detail({ milestone: null }));
    expect(html).not.toContain("data-detail-milestone");
    expect(crumbOf(html)).not.toContain("data-breadcrumb-milestone");
  });

  it("lists the milestone under Part of in Connections", () => {
    const html = renderToStaticMarkup(
      <SessionContext.Provider value={fakeSession()}>
        <RelationsTab detail={TASK} workspace="staple" onAuthError={noop} refresh={noop} />
      </SessionContext.Provider>,
    );
    expect(html).toContain("Milestone, via Autopilot runs");
    expect(html.indexOf("October cut")).toBeLessThan(html.indexOf("Autopilot runs</span>"));
  });
});

const PLAN = detail({
  issue: issue({ id: "id-STA-190", identifier: "STA-190", title: "October cut", kind: "milestone", status: "backlog" }),
  milestonePlan: view({
    members: [member({ identifier: "STA-321", title: "Autopilot runs", kind: "epic" })],
  }),
});

const ROADMAP = {
  ...PLAN,
  horizonPlan: {
    horizon: horizon(PLAN.issue.id, { identifier: PLAN.issue.identifier, actions: [
      { id: "queue", who: "anyone", label: "Queue the horizon" },
      { id: "run", who: "person", label: "Set how agents run it" },
      { id: "date", who: "person", label: "Set the date" },
    ] }),
    ideas: [idea("1", { horizonId: PLAN.issue.id, title: "Password recovery" })],
    horizons: [],
  },
} satisfies IssueDetail;

describe("milestone drawer navigation", () => {
  it("offers a single Open full view primary and a Roadmap destination only where it applies", () => {
    for (const item of [PLAN, ROADMAP]) {
      const html = render(item, "drawer", true);
      expect(html.match(/>Open full view</g)).toHaveLength(1);
      expect(html).not.toContain("Show in Milestones");
      expect(html.includes("Show on Roadmap")).toBe(item === ROADMAP);
    }
  });

  it("uses roadmap words and keeps derived status read-only", () => {
    const html = render(ROADMAP, "drawer", true);
    expect(html).toContain("On roadmap · Active");
    expect(html).toContain("Queue the milestone");
    expect(html).not.toContain("data-status-menu");
    expect(html).not.toContain("Queue the horizon");
  });

  it("keeps the original destination and wording with the experiment off", () => {
    const html = render(ROADMAP);
    expect(html).toContain("Show in Milestones");
    expect(html).toContain("Horizon · Active");
    expect(html).toContain("Queue the horizon");
    expect(html).not.toContain("Show on Roadmap");
    expect(html).not.toContain("Open full view");
  });
});

describe("a milestone's own detail", () => {
  it("reads as a plan: progress and due date, and no Start work", () => {
    const html = render(PLAN);
    expect(html).toContain("data-milestone-sentence");
    expect(html).toContain('data-primary="open-plan"');
    expect(html).not.toContain("Start work");
  });

  it("shows when it is due as a property, with the Milestones page's own due control", () => {
    const html = render(PLAN);
    expect(html).toContain("data-milestone-due");
    // The same control as on the Milestones page: the date in words and the calendar that sets it.
    expect(html).toMatch(/data-milestone-due=""><span[^>]*data-milestone-due-control=""/);
    expect(html).toContain('aria-label="Change the due date"');
  });

  it("projects the due date from the calibrated work left when no target is set", () => {
    const plan = view({ milestone: { targetDate: null }, remaining: { estimated: 1, unestimated: 0, unknown: 0, estimateSeconds: 3600, forecastSeconds: 3600 } });
    const html = render({ ...PLAN, milestonePlan: plan });
    expect(html).toMatch(/data-milestone-sentence="">[^<]*Due ~\d+ \w+ \(estimated\)\.</);
    expect(html).toContain('data-due-source="estimate"');
  });

  it("lists what is in it", () => {
    const html = render(PLAN);
    expect(html).toContain("What is in this milestone");
    expect(html).toContain("Autopilot runs");
  });

  // The phone's action bar draws the same `OpenPlanAction`; it sits outside `DetailContent`.
  it("names its primary Show in Milestones, in the drawer and on the full page", () => {
    for (const presentation of ["drawer", "full"] as const) {
      const primary = /<button[^>]*data-primary="open-plan"[^>]*>[\s\S]*?<\/button>/.exec(render(PLAN, presentation))?.[0] ?? "";
      expect(primary.replace(/<[^>]+>/g, "")).toBe("Show in Milestones");
    }
    expect(render(PLAN)).not.toContain("Open plan");
  });

  it("keeps the ordinary primary on a finished milestone: Reopen, not Show in Milestones", () => {
    const done = { ...PLAN, milestonePlan: view({ milestone: { state: "done" } }) };
    expect(render(done)).not.toContain('data-primary="open-plan"');
  });
});

describe("a milestone's goal in the drawer", () => {
  const criteria = [criterion({ position: 1, text: "Ships", verdict: "met", marked: "met", why: null })];
  const judged = (cleared?: NonNullable<IssueDetail["milestonePlan"]>["goal"]["cleared"]) =>
    render({ ...PLAN, milestonePlan: view({ milestone: { identifier: "STA-190" }, goal: { ...goal({ criteria }), ...(cleared ? { cleared } : {}) } }) });
  const goalOf = (html: string) => /<section[^>]*data-milestone-goal[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
  const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

  it("lists the marks it cleared under the criteria, removed and superseded, as the Milestones page does", () => {
    const html = goalOf(
      judged([
        { criterion: "Old wording", verdict: "met", markedBy: "bob", markedAt: "2026-09-01T00:00:00.000Z", reason: "removed" },
        { criterion: "Ships", verdict: "unmet", markedBy: "alice", markedAt: "2026-09-02T00:00:00.000Z", reason: "superseded" },
      ]),
    );
    expect(html).toContain('data-goal-cleared-reason="removed"');
    expect(html).toContain('data-goal-cleared-reason="superseded"');
    expect(textOf(html)).toContain("bob's met mark on “Old wording” was cleared: its criterion was removed.");
    expect(textOf(html)).toContain("alice's earlier unmet mark on “Ships” was replaced by a later one.");
    // Under the criteria, before the pace.
    expect(html.indexOf('aria-label="Criteria"')).toBeLessThan(html.indexOf("data-goal-cleared"));
    expect(html.indexOf("data-goal-cleared")).toBeLessThan(html.indexOf("data-goal-pace"));
  });

  it("draws nothing for cleared marks when the goal has none, or an empty list", () => {
    expect(goalOf(judged())).toContain("data-goal-criterion");
    expect(goalOf(judged())).not.toContain("data-goal-cleared");
    expect(goalOf(judged([]))).not.toContain("data-goal-cleared");
  });
});

describe("the milestone inside a task detail reads as the Milestones page reads", () => {
  const epic = issue({ id: "e", identifier: "STA-321", title: "Autopilot runs", kind: "epic", status: "in_review" });
  const open = issue({ id: "c1", identifier: "STA-326", title: "Run record", parentId: "e", status: "in_review" });
  const duplicate = issue({ id: "c2", identifier: "STA-325", title: "Run record (duplicate)", parentId: "e", status: "cancelled" });
  const rows = [epic, open, duplicate].map((i) => ({ workspace: "staple", issue: i, claim: null }));
  const plan = view({
    milestone: { identifier: "STA-332" },
    progress: progress({ counts: { review: 1, cancelled: 1 } }),
    members: [member({ identifier: "STA-321", kind: "epic" })],
  });
  const members = (showDone: boolean) =>
    renderToStaticMarkup(
      <SessionContext.Provider
        value={fakeSession({ issues: { data: rows, error: undefined, loading: false, reload: noop }, filters: { ...emptyFilters(), showDone } })}
      >
        <MilestoneMembers plan={plan} workspace="staple" />
      </SessionContext.Provider>,
    );

  it("hides a cancelled member while Done is hidden, and shows it when Done is shown", () => {
    expect(members(false)).toContain('data-identifier="STA-326"');
    expect(members(false)).not.toContain('data-identifier="STA-325"');
    expect(members(true)).toContain('data-identifier="STA-325"');
  });

  it("gives in-review work its own bucket and names the cancelled task the count leaves out", () => {
    const html = members(false);
    expect(html).toMatch(/data-legend="review"[^>]*>.*?<span class="staple-progress-count">1<\/span> in review/);
    expect(html).toContain("1 cancelled task is not counted.");
  });

  it("reads the queue as the page does: work in review that still waits is named, not drawn as blocked", () => {
    const html = renderToStaticMarkup(
      <MilestoneProgressSummary
        plan={view({ milestone: { identifier: "STA-332" }, progress: progress({ counts: { review: 9, cancelled: 1 } }) })}
        effective={Array.from({ length: 7 }, (_, i) =>
          effective({ identifier: `STA-${323 + i}`, milestonePath: ["STA-332"], eligibility: "blocked", status: "in_review" }),
        )}
      />,
    );
    expect(html).toMatch(/data-legend="blocked"[^>]*data-empty=""/);
    expect(html).toContain("7 in review still wait on other tasks. 1 cancelled task is not counted.");
  });

  it("says every member is finished, with Show done, when Done hides them all", () => {
    const finished = [epic, { ...open, status: "done" as const }, duplicate].map((i) => ({ workspace: "staple", issue: { ...i, status: i === epic ? ("done" as const) : i.status }, claim: null }));
    const html = renderToStaticMarkup(
      <SessionContext.Provider value={fakeSession({ issues: { data: finished, error: undefined, loading: false, reload: noop }, filters: emptyFilters() })}>
        <MilestoneMembers plan={plan} workspace="staple" />
      </SessionContext.Provider>,
    );
    expect(html).toContain("3 finished items hidden");
    expect(html).toContain("data-show-done");
    expect(html).not.toContain("Nothing is planned here yet");
  });
});
