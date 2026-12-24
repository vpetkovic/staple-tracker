/**
 * A ticket's "Done when" once somebody marked a criterion: each one reads as a milestone's goal
 * criterion does (`MarkedCriteria`), and a ticket nobody marked keeps its plain checklist.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import type { CriteriaMarks, IssueDetail } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { criterion, goal } from "@/views/milestones/fixtures";
import { detail, issue } from "./detail-fixture";
import { FeatureOverview } from "./record/FeatureOverview";
import { OverviewTab } from "./tabs/OverviewTab";

const noop = () => {};
const TICKET = issue({ identifier: "STA-12", title: "Receipts", acceptanceCriteria: ["Tests pass", "Docs written"] });

function doneWhen(over: Partial<IssueDetail>): string {
  const html = renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession()}>
      <OverviewTab detail={detail({ issue: TICKET, ...over })} workspace="staple" onAuthError={noop} refresh={noop} />
    </SessionContext.Provider>,
  );
  return /<section aria-label="Acceptance criteria"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
}

const { pace: _, ...MARKS }: CriteriaMarks & { pace: unknown } = goal({
  criteria: [
    criterion({
      position: 1, text: "Tests pass", verdict: "met", marked: "met", markedBy: "opus", markedAt: "2026-12-01T00:00:00.000Z", why: null,
      evidence: [{ kind: "url", value: "https://ci.example.com/runs/7", ref: null, document: null, status: null, holds: true, problem: null, lapsed: false }],
    }),
    criterion({ position: 2, text: "Docs written", verdict: "unknown", marked: null, why: "not marked yet" }),
  ],
});

describe("a ticket's Done when", () => {
  it("shows each criterion's verdict, evidence and who marked it, and how many are met", () => {
    const html = doneWhen({ criteriaMarks: MARKS });
    expect(html).toContain(">Done when</h3>");
    expect(html).toContain("1 of 2 met");
    expect([...html.matchAll(/data-verdict="(\w+)"/g)].map((match) => match[1])).toEqual(["met", "unknown"]);
    expect(html).toMatch(/<a href="https:\/\/ci\.example\.com\/runs\/7" target="_blank" rel="noreferrer"/);
    expect(html).toContain("opus");
    expect(html).not.toContain('data-criteria=""');
  });

  it("keeps the plain checklist while nothing is marked", () => {
    const html = doneWhen({});
    expect(html).toContain('data-criteria=""');
    expect(html).not.toContain("data-goal-criterion");
  });
});

describe("a feature's goal and acceptance", () => {
  const drawn = (over: Partial<IssueDetail>) =>
    renderToStaticMarkup(
      <SessionContext.Provider value={fakeSession()}>
        <FeatureOverview
          detail={detail({ issue: { ...TICKET, kind: "epic", status: "in_progress" }, children: [issue({ identifier: "STA-13", title: "Part", status: "in_progress" })], ...over })}
          workspace="staple" onAuthError={noop} refresh={noop}
        />
      </SessionContext.Provider>,
    );

  it("draws the marks once there is one, and the plain list before", () => {
    const marked = drawn({ criteriaMarks: MARKS });
    expect(marked).toContain("1 of 2 met");
    expect(marked.match(/data-goal-criterion=/g)).toHaveLength(2);
    expect(marked).not.toContain("data-overview-criterion");
    expect(drawn({}).match(/data-overview-criterion=/g)).toHaveLength(2);
  });
});
