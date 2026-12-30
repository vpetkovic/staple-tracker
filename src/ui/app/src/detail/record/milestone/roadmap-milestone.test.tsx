import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { planWrite, updateMilestoneDates } from "@/lib/api";
import { openPageFromDrawer } from "@/lib/record-page";
import { SessionContext } from "@/lib/session";
import { useResource } from "@/lib/useStaple";
import { fakeSession } from "@/views/fake-session";
import { view } from "@/views/milestones/fixtures";
import { MilestoneDueControl } from "@/views/milestones/MilestoneDue";
import { feature, horizon, idea, planOf } from "@/views/plan/fixtures";
import { detail, issue } from "../../detail-fixture";
import { IssueDetailPanel } from "../../IssueDetailPanel";
import { HorizonRunDialog } from "../../PlanActions";
import { Properties } from "../../PropertyGrid";
import { useIssueActions } from "../../use-issue-actions";
import { RecordPage } from "../RecordPage";
import { MilestoneFeaturesTab } from "./MilestoneTabs";

// Keep the actual editors, action controller and request bodies. Capture only the controls
// at the browser boundary so the tests can press them without a DOM or a portal.
vi.mock("@/components/ui/button", async original => {
  const ui = await original<typeof import("@/components/ui/button")>();
  return { ...ui, Button: vi.fn((props: ComponentProps<typeof ui.Button>) => <ui.Button {...props} />) };
});
vi.mock("@/components/ui/dialog", async original => ({
  ...await original<typeof import("@/components/ui/dialog")>(),
  DialogContent: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/views/milestones/MilestoneDue", async original => {
  const due = await original<typeof import("@/views/milestones/MilestoneDue")>();
  return { ...due, MilestoneDueControl: vi.fn(due.MilestoneDueControl) };
});
vi.mock("@/lib/record-page", async original => ({
  ...await original<typeof import("@/lib/record-page")>(),
  openPageFromDrawer: vi.fn(),
}));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  planWrite: vi.fn(),
  updateMilestoneDates: vi.fn(),
}));
vi.mock("@/lib/useStaple", async original => ({
  ...await original<typeof import("@/lib/useStaple")>(),
  useResource: vi.fn(() => ({ loading: true, reload: vi.fn() })),
}));

const session = fakeSession({ open: vi.fn(), labs: { computer: { unifiedWorkflow: true }, workspaces: {} }, refresh: vi.fn() });
const workspace = "acme";
const milestone = { id: "now", identifier: "ACM-20", title: "Beta launch" };
const plan = horizon(milestone.id, {
  identifier: milestone.identifier, name: milestone.title, runMode: "goal", goal: ["Can sign in", "Can sign out"],
  actions: [
    { id: "date", label: "Set the date", who: "person" },
    { id: "queue", label: "Queue the horizon", who: "anyone" },
    { id: "run", label: "Set how agents run it", who: "person" },
  ],
});
const roadmap = detail({
  workspace, issue: issue({ ...milestone, kind: "milestone" }), milestonePlan: view({ milestone }),
  horizonPlan: { horizon: plan, ideas: [idea("1", { title: "Sign in" })], horizons: [] },
});

const render = (node: ReactNode) => renderToStaticMarkup(<SessionContext value={session}>{node}</SessionContext>);
const page = (data = roadmap) => {
  vi.mocked(useResource).mockReturnValueOnce({ data, loading: false, error: undefined, reload: vi.fn() });
  return render(<RecordPage selection={{ workspace, ref: milestone.identifier }} page={{ tab: "overview", fromDrawer: false, entry: null, crumb: null }} />);
};
afterEach(() => {
  vi.clearAllMocks();
});

it.each(["drawer", "sheet"] as const)("opens the selected milestone on Overview from the %s", presentation => {
  vi.mocked(useResource).mockReturnValueOnce({ data: roadmap, loading: false, error: undefined, reload: vi.fn() });
  const html = render(<IssueDetailPanel
    selection={{ workspace, ref: milestone.identifier }} mode="drawer" presentation={presentation}
    nav={{ prev: null, next: null, index: 0, total: 1 }}
    onRecord={vi.fn()} onClose={vi.fn()} onToggleMode={vi.fn()} onNavigate={vi.fn()} onAuthError={vi.fn()}
  />);
  expect(html.match(/data-detail-open-page/g)).toHaveLength(1);
  expect(html).toContain("Show on Roadmap");
  const primary = vi.mocked(Button).mock.calls.find(([props]) => "data-primary" in props && props["data-primary"] === "open-page");
  primary![0].onClick!({} as React.MouseEvent<HTMLButtonElement>);
  expect(openPageFromDrawer).toHaveBeenCalledOnce();
});

it("offers the roadmap controls once in the header and queues through the plan", () => {
  const html = page();
  expect(html).toContain("◇ On roadmap · Active");
  expect(html).toContain("Set how agents run it…");
  expect(html.match(/Queue the milestone/g)).toHaveLength(1);
  expect(html).not.toContain("data-horizon-plan-tree");
  const queue = vi.mocked(Button).mock.calls.find(([props]) => props.children === "Queue the milestone");
  queue![0].onClick!({} as React.MouseEvent<HTMLButtonElement>);
  expect(planWrite).toHaveBeenCalledWith("horizon-queue", { ws: workspace, ref: milestone.id });
  expect(updateMilestoneDates).not.toHaveBeenCalled();
});

it("explains why a queued milestone cannot be queued twice", () => {
  const held = { ...plan, actions: [{ ...plan.actions[1]!, disabledReason: "It is in the queue already." }] };
  const html = page({ ...roadmap, horizonPlan: { ...roadmap.horizonPlan!, horizon: held } });
  expect(html).toContain("Queue the milestone: It is in the queue already.");
  expect(html).toMatch(/disabled=""[^>]*data-horizon-action="queue"/);
});

it("renders the feature tree and the workspace-specific Roadmap link", () => {
  vi.mocked(useResource).mockReturnValueOnce({
    data: planOf({ ideas: roadmap.horizonPlan!.ideas, horizons: [plan], features: [
      feature("2", { title: "Password reset" }),
      feature("3", { title: "Different milestone", horizonId: "later" }),
    ] }),
    loading: false, error: undefined, reload: vi.fn(),
  });
  const html = render(<MilestoneFeaturesTab detail={roadmap} workspace={workspace} onAuthError={vi.fn()} refresh={vi.fn()} />);
  expect(html).toContain("Sign in");
  expect(html).toContain("Password reset");
  expect(html).not.toContain("Different milestone");
  expect(html).toContain("Show on Roadmap");
  expect(html).toContain("?ws=acme&amp;view=plan&amp;plan-lens=horizons&amp;focus=ACM-20");
});

it("sets and clears the roadmap date through the plan while ordinary dates use milestone update", async () => {
  render(<Properties detail={roadmap} layout="rail" mode="workspace" refresh={vi.fn()} />);
  const target = vi.mocked(MilestoneDueControl).mock.calls[0]![0];
  expect(target.editable).toBe(true);
  for (const date of ["2027-04-15", null]) {
    await target.onSetTarget!(date);
    expect(planWrite).toHaveBeenLastCalledWith("horizon-update", { ws: workspace, ref: milestone.id, date });
  }
  expect(updateMilestoneDates).not.toHaveBeenCalled();
  render(<Properties detail={{ ...roadmap, horizonPlan: null }} layout="rail" mode="workspace" refresh={vi.fn()} />);
  await vi.mocked(MilestoneDueControl).mock.calls[1]![0].onSetTarget!(null);
  expect(updateMilestoneDates).toHaveBeenCalledWith(expect.objectContaining({ ws: workspace, ref: milestone.id, targetDate: null }));
});

it("leaves the date and generic fields read-only when the plan offers no edit", () => {
  const shipped = { ...plan, state: "shipped" as const, actions: [] };
  const d = { ...roadmap, horizonPlan: { ...roadmap.horizonPlan!, horizon: shipped } };
  const html = render(<Properties detail={d} layout="rail" mode="workspace" refresh={vi.fn()} />);
  expect(vi.mocked(MilestoneDueControl).mock.calls[0]![0].editable).toBe(false);
  expect(html).not.toMatch(/data-edit-(priority|kind|assignee|labels|paths)/);
});

it("saves the run setting and goal criteria together through the plan", async () => {
  const close = vi.fn();
  function Editor() {
    const controller = useIssueActions(session.refresh);
    return <HorizonRunDialog workspace={workspace} horizon={plan} controller={controller} onClose={close} />;
  }
  render(<Editor />);
  const save = vi.mocked(Button).mock.calls.find(([props]) => props.children === "Save");
  save![0].onClick!({} as React.MouseEvent<HTMLButtonElement>);
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(planWrite).toHaveBeenCalledWith("horizon-run", { ws: workspace, ref: milestone.id, mode: "goal", goal: plan.goal });
  expect(updateMilestoneDates).not.toHaveBeenCalled();
});
