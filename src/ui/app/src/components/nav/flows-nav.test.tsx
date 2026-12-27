/** Flows in the navigation: a workspace's page in the rail's foot, its mark, and the crumb that says whose it is. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { TopBar } from "@/components/AppShell";
import { AttentionContext } from "@/lib/attention";
import { FlowsWaitingContext, waitingInScope, type FlowsWaiting } from "@/lib/flows-waiting";
import { SessionContext, type StapleSession } from "@/lib/session";
import { fakeSession } from "@/views/fake-session";
import { NavRail } from "./NavRail";
import { MoreSheetBody } from "./ViewTabBar";

const HUB: Partial<StapleSession> = { mode: "hub", ws: "", workspaces: [{ slug: "acme", prefix: "APP" }, { slug: "globex", prefix: "GLX" }] };
const READ: FlowsWaiting = { workspaces: [{ workspace: "acme", flows: { a: 1 } }, { workspace: "globex", flows: { b: 2 } }] };
const attention = { data: { rows: [], workspaces: [], failed: [], now: "2026-12-10T12:00:00.000Z" }, error: undefined, loading: false, reload: () => {} };

function render(node: ReactElement, over: Partial<StapleSession> = {}, read: FlowsWaiting | undefined = READ): string {
  const session = fakeSession({ view: "flows", ...over });
  return renderToStaticMarkup(
    <SessionContext value={session}>
      <AttentionContext value={attention}>
        <FlowsWaitingContext value={read && { ...read, inScope: waitingInScope(read, session.mode === "hub" ? session.ws : "") }}>{node}</FlowsWaitingContext>
      </AttentionContext>
    </SessionContext>,
  );
}
const bar = (over: Partial<StapleSession> = {}, railMode: "full" | "narrow" = "full") => render(<TopBar railMode={railMode} onToggleRail={() => {}} cloud={null} hubCloud={null} />, over);
const row = (markup: string) => /<button[^>]*data-nav-item="view:flows"[\s\S]*?<\/button>/.exec(markup)![0];

describe("the rail's row", () => {
  it("sits directly under Usage and counts what waits in the page's scope", () => {
    const markup = render(<NavRail mode="full" />, HUB);
    const foot = [...markup.slice(markup.indexOf('data-nav-group="machine"')).matchAll(/data-nav-(?:item="view:(\w+)"|(integrations|settings))/g)].map((match) => match[1] ?? match[2]);
    expect(foot).toEqual(["workspaces", "budget", "flows", "integrations", "analytics", "settings"]);
    expect(row(markup)).toMatch(/data-flows-waiting="3"[\s\S]*--status-task-in_review[\s\S]*, 3 need you/);
    expect(row(render(<NavRail mode="full" />, { ...HUB, ws: "acme" }))).toContain('data-flows-waiting="1"');
  });

  it("wears a purple corner on the narrow rail, and says the count in its name", () => {
    const markup = row(render(<NavRail mode="narrow" />, { ...HUB, ws: "acme" }));
    expect(markup).toContain('aria-label="Flows, 1 needs you"');
    expect(markup).toMatch(/data-flows-waiting="1"/);
    expect(markup).toContain("background-color:var(--status-task-in_review)");
  });

  it("has no mark while nothing waits, or nothing is known", () => {
    for (const read of [null, { workspaces: [{ workspace: "acme", flows: {} }] }]) {
      for (const mode of ["full", "narrow"] as const) expect(render(<NavRail mode={mode} />, HUB, read ?? { workspaces: [] })).not.toContain("data-flows-waiting");
    }
  });

  it("leaves the rail's head in its own tone: the page is the workspace's", () => {
    const head = (view: StapleSession["view"]) => /data-workspace-name="true" class="([^"]*)"/.exec(render(<NavRail mode="full" />, { ...HUB, view }))![1];
    expect(head("flows")).toBe(head("tree"));
    expect(head("flows")).not.toBe(head("budget"));
  });
});

describe("the top bar", () => {
  it("names the workspace at either width of the rail, and never this computer", () => {
    for (const mode of ["full", "narrow"] as const) {
      const markup = bar({ ...HUB, ws: "acme" }, mode);
      expect(markup).toMatch(/data-workspace-switcher="crumb"[\s\S]*data-scope-tile[\s\S]*>acme<[\s\S]*lucide-chevron-right[\s\S]*<h1[^>]*>Flows<\/h1>/);
      expect(markup).not.toContain("This computer");
    }
    // One workspace: its name as words.
    expect(bar({ mode: "workspace", workspaces: [{ slug: "acme", prefix: "APP" }] })).toMatch(/<span data-scope-name="true"[^>]*><span[^>]*data-scope-tile[\s\S]*?acme<\/span>/);
  });

  it("chooses the page's own workspace on All workspaces, and not the scope", () => {
    const markup = bar(HUB);
    // The first with a ticket waiting on a person.
    expect(markup).toContain('data-flows-workspace="acme"');
    expect(markup).toContain('aria-label="Show flows for: acme"');
    expect(markup).not.toContain("data-workspace-switcher");
  });

  it("has a place for the flow beside the page's name on this page alone", () => {
    expect(bar(HUB)).toContain("data-top-bar-page-slot");
    expect(bar({ ...HUB, view: "tree" })).not.toMatch(/data-top-bar-page-slot|top-bar"|@container/);
  });
});

it("is among the workspace's pages in the phone's More sheet, with its mark", () => {
  const markup = render(<MoreSheetBody onChoose={() => {}} onClose={() => {}} onCloseThen={() => {}} />, { ...HUB, ws: "acme" });
  expect(markup.indexOf('data-more-view="flows"')).toBeLessThan(markup.indexOf('data-more-section="machine"'));
  expect(/data-more-view="flows"[\s\S]*?<\/button>/.exec(markup)![0]).toContain('data-flows-waiting="1"');
});
