/**
 * A plain epic's Horizon property (the unified workflow): the detail carries `epicHorizon` only
 * while the experiment is on, and then the epic's properties offer the person a horizon picker
 * in place of a Milestone row that would name the same horizon. Without it, the properties are
 * what they were.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import type { EffectiveMilestone, EpicHorizonDetail, IssueDetail } from "@/lib/types";
import { fakeSession } from "@/views/fake-session";
import { detail, issue } from "./detail-fixture";
import { DetailContent } from "./IssueDetailPanel";
import { useIssueActions } from "./IssueActions";

const noop = () => {};

const NEXT = { id: "id-ACM-2", identifier: "ACM-2", name: "Next", date: "2027-03-01" };
const NOW = { id: "id-ACM-1", identifier: "ACM-1", name: "Now", date: null };
const ON_NEXT: EffectiveMilestone = { id: NEXT.id, identifier: NEXT.identifier, title: "Next", status: "in_progress", targetDate: NEXT.date, via: null };
const SPRING: EffectiveMilestone = { id: "id-ACM-9", identifier: "ACM-9", title: "Spring launch", status: "backlog", targetDate: null, via: null };

function Content({ d, presentation = "full" }: { d: IssueDetail; presentation?: "drawer" | "full" }) {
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

function render(d: IssueDetail, presentation: "drawer" | "full" = "full", unifiedWorkflow = false): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession({ labs: { computer: { unifiedWorkflow }, workspaces: {} } })}>
      <Content d={d} presentation={presentation} />
    </SessionContext.Provider>,
  );
}

const epic = (patch: Partial<IssueDetail> & { epicHorizon?: EpicHorizonDetail }) =>
  detail({ issue: issue({ identifier: "ACM-12", title: "Checkout redesign", kind: "epic" }), ...patch });

describe("a plain epic's horizon in its detail", () => {
  it("names the property and its editor Roadmap in the unified workflow", () => {
    const html = render(epic({ epicHorizon: { horizon: NEXT, effective: NEXT, horizons: [NEXT], refusal: null } }), "full", true);
    expect(html).toContain(">Roadmap<");
    expect(html).toMatch(/data-edit-horizon[^>]+aria-label="[^"]*Roadmap/);
    expect(html).not.toContain(">Horizon<");
  });

  it("offers the person a picker naming the horizon it is on, and no Milestone row for that horizon", () => {
    const html = render(epic({ milestone: ON_NEXT, epicHorizon: { horizon: NEXT, effective: NEXT, horizons: [NOW, NEXT], refusal: null } }));
    expect(html).toContain(">Horizon<");
    expect(html).toContain("data-edit-horizon");
    expect(html).toContain("◇ Next · Mar 1, 2027");
    expect(html).not.toContain('data-detail-milestone="ACM-2"');
  });

  it("keeps the Milestone row for a plain milestone beside the horizon", () => {
    const html = render(epic({ milestone: SPRING, epicHorizon: { horizon: null, effective: null, horizons: [NOW, NEXT], refusal: null } }));
    expect(html).toContain("Not scheduled");
    expect(html).toContain('data-detail-milestone="ACM-9"');
  });

  it("reads where it sits without a picker when the plan says who decides, with the reason", () => {
    const html = render(epic({ milestone: ON_NEXT, epicHorizon: { horizon: null, effective: NEXT, horizons: [NOW, NEXT], refusal: 'ACM-12 is the work of the idea "Payments" (I-ACM-3): its horizon is that record\'s.' } }));
    expect(html).toContain("data-epic-horizon");
    expect(html).not.toContain("data-edit-horizon");
    expect(html).toContain("is the work of the idea");
    expect(html).toContain("◇ Next · Mar 1, 2027");
    expect(html).not.toContain('data-detail-milestone="ACM-2"');
  });

  it("lets the person take off a horizon it kept after becoming a record's work, and offers no other", () => {
    const html = render(epic({ epicHorizon: { horizon: NOW, effective: NOW, horizons: [NOW, NEXT], refusal: "ACM-12 is the work of ACM-4: its horizon is that record's." } }));
    expect(html).toContain("data-edit-horizon");
    expect(html).toContain("◇ Now");
    expect(html).not.toContain("data-epic-horizon=");
  });

  it("names a horizon it takes from an epic above it, and still offers the picker", () => {
    const html = render(epic({ milestone: { ...ON_NEXT, via: { identifier: "ACM-11", title: "Payments" } }, epicHorizon: { horizon: null, effective: NEXT, horizons: [NOW, NEXT], refusal: null } }));
    expect(html).toContain("data-edit-horizon");
    expect(html).toContain("◇ Next · Mar 1, 2027 (from above)");
  });

  it("draws no Horizon row and the Milestone row as before while the experiment is off", () => {
    const html = render(epic({ milestone: ON_NEXT }));
    expect(html).not.toContain(">Horizon<");
    expect(html).not.toContain("data-edit-horizon");
    expect(html).toContain('data-detail-milestone="ACM-2"');
  });
});
