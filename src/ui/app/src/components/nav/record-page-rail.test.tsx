/**
 * The rail while a feature's or a milestone's page is open over a view (unified workflow): the
 * page's own row is current, never the view it was opened from, and a feature's sub-row is the
 * current row while its page is open (Features drawn as its parent). Off, nothing changes.
 */
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { AttentionContext } from "@/lib/attention";
import { openRecordPage, recordPageState, resetRecordPageForTests, setRecordPageCrumb } from "@/lib/record-page";
import { SessionContext, type StapleSession } from "@/lib/session";
import { StartedFeaturesContext, type RailFeatures } from "@/lib/started-features";
import { fakeSession } from "@/views/fake-session";
import { NavRail } from "./NavRail";
import { ViewTabs } from "./ViewTabBar";

const ON: StapleSession["labs"] = { computer: { unifiedWorkflow: true }, workspaces: {} };
const OFF: StapleSession["labs"] = { computer: { unifiedWorkflow: false }, workspaces: {} };
const NO_ATTENTION = { data: { rows: [], workspaces: [], failed: [], now: "2026-12-10T12:00:00.000Z" }, error: undefined, loading: false, reload: () => {} };
const STARTED: RailFeatures = {
  features: [
    { workspace: "acme", ref: "APP-9", title: "Checkout flow: card payments", percent: 40 },
    { workspace: "acme", ref: "APP-12", title: "Search", percent: 10 },
  ],
  more: 0,
};

const render = (node: ReactElement, over: Partial<StapleSession>, started = STARTED) =>
  renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession({ workspaces: [{ slug: "acme", prefix: "APP" }], ws: "acme", labs: ON, ...over })}>
      <AttentionContext value={NO_ATTENTION}>
        <StartedFeaturesContext value={started}>{node}</StartedFeaturesContext>
      </AttentionContext>
    </SessionContext.Provider>,
  );

/** The `data-nav-item` ids drawn current. */
const current = (markup: string) => [...markup.matchAll(/<button[^>]*data-nav-item="([^"]+)"[^>]*aria-current="page"|<button[^>]*aria-current="page"[^>]*data-nav-item="([^"]+)"/g)].map((m) => m[1] ?? m[2]);

function featurePage(ref = "APP-9") {
  openRecordPage({ open: () => {} }, "acme", ref);
  setRecordPageCrumb({ title: "Checkout flow: card payments", noun: "Features", workspace: "acme", refs: ["I-APP-3", ref] });
}

afterEach(() => resetRecordPageForTests());

describe("the rail on a record page, unified workflow on", () => {
  it("binds the feature and marks its row before the selection replaces an open milestone", () => {
    openRecordPage({ open: () => {} }, "acme", "APP-20", { crumb: { noun: "Milestones", title: "Beta" } });
    const open = () => {
      expect(recordPageState()).toMatchObject({ record: { workspace: "acme", ref: "APP-12" }, crumb: { title: "Search" } });
      const html = render(<NavRail mode="full" />, { view: "milestones" });
      expect(current(html)).toEqual(["view:plan"]);
      expect(html).toContain('data-nav-feature="APP-12" aria-current="true"');
    };
    openRecordPage({ open }, "acme", "APP-12", { crumb: { noun: "Features", title: "Search" } });
  });

  it("marks Features while a feature's page is open over Queue, and the feature's sub-row", () => {
    featurePage();
    const markup = render(<NavRail mode="full" />, { view: "queue" });
    expect(current(markup)).toEqual(["view:plan"]);
    expect(markup).toMatch(/data-nav-item="view:plan"[^>]*data-child-current=""/);
    expect(markup).toMatch(/data-nav-feature="APP-9" aria-current="true"/);
    expect(markup).not.toMatch(/data-nav-feature="APP-12" aria-current/);
  });

  it('keeps the fill on Features while the open feature is behind "more", which says so', () => {
    featurePage("APP-6");
    const features = Array.from({ length: 7 }, (_, i) => ({ workspace: "acme", ref: `APP-${i + 1}`, title: `Feature ${i + 1}`, percent: 10 }));
    const markup = render(<NavRail mode="full" />, { view: "queue" }, { features, more: 0 });
    expect(current(markup)).toEqual(["view:plan"]);
    expect(markup).not.toContain('data-child-current=""');
    expect(markup).toContain('aria-label="3 more, with the page that is open"');
  });

  it("marks Milestones while a milestone's page is open over Tasks", () => {
    openRecordPage({ open: () => {} }, "acme", "APP-20");
    setRecordPageCrumb({ title: "Beta launch", noun: "Milestones", workspace: "acme", refs: ["APP-20"] });
    const markup = render(<NavRail mode="full" />, { view: "tree" });
    expect(current(markup)).toEqual(["view:milestones"]);
    expect(markup).not.toMatch(/data-nav-feature="[^"]+" aria-current/);
    // The narrow rail: the Milestones icon.
    expect(render(<NavRail mode="narrow" />, { view: "tree" })).toMatch(/aria-current="page"[^>]*data-nav-item="view:milestones"/);
  });

  it("marks the page it was opened from until the record has said what it is", () => {
    openRecordPage({ open: () => {} }, "acme", "APP-9");
    expect(current(render(<NavRail mode="full" />, { view: "queue" }))).toEqual(["view:queue"]);
  });

  it("marks the phone's tab for the page: a feature's page is the Features tab's", () => {
    featurePage();
    const tabs = (view: StapleSession["view"]) => renderToStaticMarkup(<ViewTabs view={view} waiting={0} fresh={false} stale={false} live={0} liveTone={null} moreOpen={false} onSelect={() => {}} onMore={() => {}} unified />);
    // The tab bar is handed the page's view (ViewTabBar).
    expect(tabs("plan")).toMatch(/data-view-tab="plan" aria-current="page" aria-label="Features"/);
    expect(tabs("plan")).not.toMatch(/data-view-tab="more" aria-current/);
  });
});

describe("the rail on a record page, unified workflow off", () => {
  it("marks the view on screen, as it always did", () => {
    featurePage();
    const on = render(<NavRail mode="full" />, { view: "queue", labs: OFF });
    resetRecordPageForTests();
    const before = render(<NavRail mode="full" />, { view: "queue", labs: OFF });
    expect(on).toBe(before);
    expect(current(on)).toEqual(["view:queue"]);
  });
});
