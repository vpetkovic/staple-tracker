import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { detail as makeDetail, issue } from "../detail-fixture";
import { getBlockerExplanation, getGraph } from "@/lib/api";
import { SessionContext } from "@/lib/session";
import { fakeSession } from "@/views/fake-session";
import { useAnalyticsTab } from "./use-analytics-tab";
import { useDelivery } from "./use-plan-tab";
import { useResource } from "@/lib/useStaple";
import { resetTicketViewState, setTicketViewState } from "../view-state";
import { AgentViewTab } from "./AgentViewTab";
import { RelationsTab } from "./RelationsTab";

vi.mock("@/views/graph/GraphCanvas", () => ({ GraphPending: () => null, GraphCanvas: () => null }));
vi.mock("@/lib/useStaple", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/useStaple")>(),
  useResource: vi.fn(),
}));
vi.mock("@/lib/api", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/api")>(),
  getGraph: vi.fn(),
  getBlockerExplanation: vi.fn(),
}));

const detail = makeDetail({
  issue: issue({ id: "one", title: "Saved title" }), workspace: "app",
  blockedBy: [{ identifier: "A-2", title: "Pending", status: "todo" }],
});
const props = { workspace: "app", detail, onAuthError: vi.fn(), refresh: vi.fn() };
const session = fakeSession({ version: 17 });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  resetTicketViewState();
});

it("loads blocker paths in the list and the hub graph only in the map", () => {
  vi.mocked(useResource).mockImplementation((load, _deps, _auth, _scope, wait) => {
    if (!wait) void load();
    return { data: undefined, loading: true, error: undefined, reload: vi.fn() };
  });
  const render = () => renderToStaticMarkup(<SessionContext value={session}><RelationsTab {...props} /></SessionContext>);
  expect(render()).toContain("Show map");
  expect(getBlockerExplanation).toHaveBeenCalledWith("app", "one", undefined);
  expect(getGraph).not.toHaveBeenCalled();
  setTicketViewState("app", "one", { connections: { lens: "map" } });
  expect(render()).toContain("Hide map");
  expect(getBlockerExplanation).toHaveBeenCalledOnce();
  expect(getGraph).toHaveBeenCalledOnce();
  setTicketViewState("app", "one", { connections: { lens: "list" } });
  render();
  expect(getBlockerExplanation).toHaveBeenCalledTimes(2);
  expect(getGraph).toHaveBeenCalledOnce();
});

it("keeps the last agent payload readable on a failed poll and subscribes to later changes", () => {
  vi.mocked(useResource).mockReturnValue({ data: detail, loading: false, error: new Error("offline"), reload: vi.fn() });
  const html = renderToStaticMarkup(<SessionContext value={session}><AgentViewTab {...props} /></SessionContext>);
  expect(html).toContain("Saved title");
  expect(html).toContain('data-slot="stale-line"');
  expect(vi.mocked(useResource).mock.calls[0]?.[1]).toContain(session.version);
});

it("refreshes the parent cohort with the session and skips leaves", () => {
  vi.mocked(useResource).mockReturnValue({ data: undefined, loading: true, error: undefined, reload: vi.fn() });
  function Analytics({ childCount }: { childCount: number }) {
    useAnalyticsTab({ ...props, detail: { ...detail, timing: { ...detail.timing, childCount } } });
    return null;
  }
  const render = (count: number) => renderToStaticMarkup(<SessionContext value={session}><Analytics childCount={count} /></SessionContext>);
  render(2);
  render(0);
  const [parent, leaf] = vi.mocked(useResource).mock.calls;
  expect(parent?.[1]).toContain(session.version);
  expect(parent?.[4]).toBe(false);
  expect(parent?.[5]).toEqual({ stable: true });
  expect(leaf?.[4]).toBe(true);
});

it("uses the local calendar day for both the delivery default and its maximum", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-03T01:00:00Z"));
  // A computer west of UTC, independent of the runner's time zone.
  vi.spyOn(Date.prototype, "getDate").mockReturnValue(2);
  function Delivery() {
    const { on, today } = useDelivery("one", vi.fn());
    return <input type="date" defaultValue={on} max={today} />;
  }
  const html = renderToStaticMarkup(<Delivery />);
  expect(html).toContain('value="2026-06-02"');
  expect(html).toContain('max="2026-06-02"');
});

it("counts only stale standing pins and totals page costs separately from the task", () => {
  const pages = [
    { behind: 3, state: "active", tokens: 12 },
    { behind: 1, state: "archived", tokens: 28 },
    { behind: 2, state: "retracted", tokens: 0 },
    { behind: 0, state: "active", tokens: 1 },
  ];
  vi.mocked(useResource).mockReturnValue({ data: { ...detail, pages }, loading: false, error: undefined, reload: vi.fn() });
  const html = renderToStaticMarkup(<SessionContext value={session}><AgentViewTab {...props} /></SessionContext>);
  expect(html).toContain("4 pages");
  expect(html).toContain("2 pins are behind");
  expect(html).toContain("The 4 linked pages are named here, not included. Reading them adds about 41 tokens, and only when the agent calls get_page.");
  expect(html).toMatch(/Pages \d+%/);
});
