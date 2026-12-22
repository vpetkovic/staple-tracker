/**
 * The loaded detail's frame in each presentation (STA-810 P1): a three-line header (the title,
 * one status row with one primary action, the facts line), Properties on demand (a panel in
 * the drawer, the rail on the full page, a sheet on the phone), and tabs named in plain words.
 *
 * The panel's fetch does not run in a static render, so the loaded layout is rendered through
 * `DetailContent` with a fixture payload, exactly as the panel renders it once loaded.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionContext } from "@/lib/session";
import type { IssueDetail } from "@/lib/types";
import type { ExternalLink } from "@/integrations/model";
import { fakeSession } from "@/views/fake-session";
import { claim, detail, issue, timing } from "./detail-fixture";
import type { DetailPresentation } from "./drawer";
import { DetailContent } from "./IssueDetailPanel";
import { useIssueActions } from "./IssueActions";
import { formatWhen } from "./properties";
import { PropertiesPanel } from "./PropertyGrid";
import { TABS, visibleTabs } from "./tabs/registry";

const noop = () => {};

const LOADED = detail({
  issue: issue({
    identifier: "STA-313",
    title: "D1: desktop shell",
    description: "Lane D1. Owns the shell.",
    acceptanceCriteria: ["Sidebar reads as plain groups", "Focus rings on every control"],
    assignee: "dux-shell",
    checkoutAgent: "dux-shell",
    createdBy: "orchestrator",
    startedAt: "2026-09-01T22:40:00Z",
  }),
  ancestors: [
    issue({ id: "grand", identifier: "STA-300", title: "D: the desktop" }),
    issue({ id: "parent", identifier: "STA-312", title: "D: desktop UX overhaul" }),
  ],
  claim: claim({ heldBy: "dux-shell" }),
});

function pullRequest(n: number): ExternalLink {
  const key = `team/repo#${n}`;
  return {
    id: `link-${n}`,
    issueId: "local",
    parentResourceId: null,
    parentMissing: false,
    position: n,
    createdBy: "tester",
    createdAt: "2026-11-23T00:00:00Z",
    updatedAt: "2026-11-23T00:00:00Z",
    resource: {
      id: `resource-${n}`,
      ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(n), kind: "pull_request" },
      key,
      url: `https://github.com/team/repo/pull/${n}`,
      title: `Change ${n}`,
      body: null,
      status: { id: "open", name: "open" },
      fetchedAt: "2026-11-23T00:00:00Z",
      createdAt: "2026-11-23T00:00:00Z",
      updatedAt: "2026-11-23T00:00:00Z",
      contextShared: false,
    },
  } as ExternalLink;
}

/** A ticket with time against its plan, one pull request and a branch. */
const FULL = detail({
  ...LOADED,
  timing: { ...timing(), estimatedSeconds: 12 * 3600, activeSeconds: 9 * 3600 + 40 * 60 },
  externalLinks: [pullRequest(422)],
  branch: { name: "feature/phase2-verify", base: "cf84ce13", source: "field", setBy: "ada", setAt: "2026-11-25T10:00:00.000Z" },
  pullRequestDiscovery: { note: null, failures: [{ message: "Sign in to GitHub CLI on this machine for the configured host", action: "Run gh auth login --hostname github.com on the computer running Staple." }] },
} as Partial<IssueDetail>);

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

function render(presentation: DetailPresentation, d: IssueDetail = LOADED): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession()}>
      <Content d={d} presentation={presentation} />
    </SessionContext.Provider>,
  );
}

function panel(d: IssueDetail = FULL): string {
  return renderToStaticMarkup(
    <SessionContext.Provider value={fakeSession()}>
      <PropertiesPanel detail={d} mode="workspace" refresh={noop} />
    </SessionContext.Provider>,
  );
}

const header = (html: string) => /<header data-detail-header=""[\s\S]*?<\/header>/.exec(html)?.[0] ?? "";
const facts = (html: string) => /<div role="group" aria-label="Facts"[\s\S]*?data-properties-toggle=""[^>]*>/.exec(html)?.[0] ?? "";
/** The facts in the order they are drawn, by their `data-fact` / editor hooks. */
const factOrder = (html: string) =>
  [...facts(html).matchAll(/data-(edit-kind|edit-priority|edit-assignee|fact="[a-z ]+"|fact-separator|link-add|properties-toggle)/g)].map((m) => m[1]!.replace(/^fact="([^"]+)"$/, "$1"));

describe("the header: three lines", () => {
  it("leads with the title, then one status row with the pill, a sentence, one primary action and ⋯", () => {
    const html = render("drawer");
    expect(html).toMatch(/<h2[^>]*data-detail-title=""[^>]*><button[^>]*data-edit-title[^>]*>D1: desktop shell/);
    expect(html).toContain("data-status-menu");
    expect(html).toContain("Being worked on by");
    expect((html.match(/data-action="primary"/g) ?? []).length).toBe(1);
    expect(html).toContain('data-primary="done"');
    expect(html).toContain("data-overflow-menu");
  });

  it("holds the rename button inside the heading, never a heading inside a button (F11)", () => {
    const html = render("drawer");
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>)[\s\S])*<h2/);
    expect(html).toMatch(/<h2[^>]*><button type="button"/);
  });

  it("draws the title at 24px on a desk and 18px on a phone, balanced", () => {
    expect(render("drawer")).toMatch(/<h2[^>]*text-balance[^>]*text-display/);
    expect(render("sheet")).toMatch(/<h2[^>]*text-balance[^>]*text-heading/);
  });

  it("places the sentinel the condensed bar watches right under the title", () => {
    const html = header(render("drawer"));
    expect(html.indexOf("</h2>")).toBeLessThan(html.indexOf("data-detail-title-sentinel"));
    expect(html.indexOf("data-detail-title-sentinel")).toBeLessThan(html.indexOf("data-status-line"));
  });

  it("has no four-button status panel: no apply button, no start and stop side by side", () => {
    const html = render("drawer");
    expect(html).not.toContain(">Change status<");
    const statusLine = /<div[^>]*data-status-line[\s\S]*?<\/p>/.exec(html)?.[0] ?? "";
    expect(statusLine).toContain("data-status-menu");
    expect(statusLine).not.toMatch(/<select|role="combobox"/);
    expect(html).not.toContain("Start working on it");
    expect(html).not.toContain("Stop working on it");
  });
});

describe("the facts line", () => {
  it("reads kind, priority, assignee, a hairline, time, the pull request, add, then Properties", () => {
    expect(factOrder(render("drawer", FULL))).toEqual(["edit-kind", "edit-priority", "assignee", "fact-separator", "time", "pull request", "link-add", "properties-toggle"]);
  });

  it("names every fact by its property, its value and what pressing it does", () => {
    const html = facts(render("drawer", FULL));
    expect(html).toMatch(/aria-label="Kind: [^."]+\. Change kind"/);
    expect(html).toMatch(/aria-label="Priority: [A-Z][a-z]+\. Change priority"/);
    expect(html).toContain('aria-label="Time: 9 hours 40 minutes of 12 hours. Show time"');
    expect(html).toMatch(/aria-label="Pull request: team\/repo#422, Change 422, open\. Show pull requests"/);
    expect(html).toContain('aria-label="Link an issue or pull request"');
  });

  it("shows time against the plan and the pull request with its state", () => {
    const html = facts(render("drawer", FULL));
    expect(html).toMatch(/>9h40m<\/span><span class="text-text-tertiary">of 12h</);
    expect(html).toContain(">#422<");
    expect(html).toContain(">Open<");
  });

  it("draws no fact for a value that is absent, except the assignee, which reads Unassigned", () => {
    const html = render("drawer", detail({ issue: issue({ assignee: null }) }));
    expect(factOrder(html)).toEqual(["edit-kind", "edit-priority", "assignee", "link-add", "properties-toggle"]);
    expect(facts(html)).toContain('<span class="sr-only">Assignee: </span>Unassigned');
    expect(html).not.toContain("No one yet");
    expect(html).not.toContain("No project");
    expect(html).not.toContain("Add label");
  });

  it("is drawn at desk size on the phone too, reached at 44px without growing", () => {
    const html = facts(render("sheet", FULL));
    expect(html).toContain("h-7");
    // Only the vendored trigger's unused default size (`data-[size=default]:h-9`) may mention a taller box.
    expect(html.replace(/data-\[size=default\]:h-9/g, "")).not.toMatch(/(?<![\w-])(h-11|h-9|min-h-11)\b|pointer-coarse:h-11/);
    expect(html).toContain("pointer-coarse:before:-inset-y-2");
  });

  it("is an epic's line on a parent: its schedule and its pull request count, no assignee", () => {
    const epic = detail({ ...FULL, issue: issue({ ...FULL.issue, kind: "epic" }) } as Partial<IssueDetail>);
    const html = render("drawer", epic);
    expect(factOrder(html)).toEqual(["edit-kind", "edit-priority", "fact-separator", "time", "pull requests", "properties-toggle"]);
    expect(facts(html)).toContain(">1 pull request<");
  });
});

describe("Properties, on demand", () => {
  it("is closed by default in the drawer: the toggle says so and no list is drawn", () => {
    const html = render("drawer", FULL);
    expect(html).toMatch(/data-properties-toggle=""[^>]*aria-expanded="false"/);
    expect(html).not.toContain("data-properties-panel");
    expect(html).not.toContain("data-property-list");
    expect(html).not.toContain("data-more-details");
  });

  it("opens as a sunken panel: two columns of rows, Branch across both with Copy, provenance as Came from", () => {
    const html = panel(detail({ ...FULL, scaffoldedFrom: { ideaId: "idea-1", ideaNumber: "I-STA-12", identifier: "STA-88", title: "Coordination", rowId: "r", rowKey: "2.7" } } as Partial<IssueDetail>));
    expect(html).toMatch(/<section[^>]*aria-label="Properties"[^>]*data-properties-panel=""[^>]*bg-surface-sunken/);
    expect(html).toContain('data-property-list="grid"');
    expect(html).toContain("@lg:grid-cols-2");
    expect(html).toMatch(/data-property="branch" class="[^"]*@lg:col-span-2/);
    expect(html).toContain(">feature/phase2-verify<");
    expect(html).toContain('aria-label="Copy the branch name"');
    expect(html).toMatch(/data-property="came-from"[\s\S]*?data-scaffolded-from="I-STA-12"/);
    // The panel carries what the facts line does not; kind, priority and assignee are already above it.
    expect(html).not.toContain('data-property="kind"');
    expect(html).not.toContain('data-property="assignee"');
  });

  it("leaves the missing GitHub connection note to Connections, out of the Branch row", () => {
    const html = panel();
    expect(html).not.toContain("data-branch-discovery");
    expect(html).not.toContain("gh auth login");
  });

  it("shows people as chips and dates as relative times, never in mono, with no @handles", () => {
    const html = panel().replace(/<dl[^>]*data-technical-details[\s\S]*?<\/dl>/, "");
    expect(html).toMatch(/<time dateTime="2026-09-01T22:40:00Z"/);
    expect(html).not.toContain("@dux-shell");
    expect(html).not.toContain("2026-09-01 22:40");
  });

  it("keeps every raw value in one quiet 11px footer line", () => {
    const footer = /<dl[^>]*data-technical-details=""[\s\S]*?<\/dl>/.exec(panel())?.[0] ?? "";
    expect(footer).toContain("text-caption");
    expect(footer).toContain('aria-label="Technical details"');
    expect(footer).toContain(">STA-313<");
    expect(footer).toContain(">in_progress<");
    expect(footer).toContain(">orchestrator<");
    expect(footer).toContain(formatWhen("2026-09-01T22:13:04Z")!);
  });
});

describe("the three presentations", () => {
  it("full page: a readable column, the Properties rail always open, and no facts line", () => {
    const html = render("full", FULL);
    expect(html).toContain('data-detail-layout="page"');
    // Include both 32px gutters in the frame, outside the reading column, gap and rail.
    expect(html).toContain("max-w-[calc(var(--container-readable)+17.5rem+3.5rem+4rem)]");
    expect(html).toContain("max-w-readable");
    expect(html).toMatch(/<aside aria-label="Properties" data-detail-rail=""[^>]*sticky[^>]*w-\[17\.5rem\]/);
    expect(html).toContain('data-property-list="rail"');
    expect(html).not.toContain('data-property-list="grid"');
    expect(html).not.toContain('aria-label="Facts"');
    // The rail has no facts line above it, so it leads with them.
    expect(html.indexOf('data-property="kind"')).toBeLessThan(html.indexOf('data-property="project"'));
    expect(html).toContain('data-property="assignee"');
  });

  it("drawer: one column, no rail, the facts line under the status row", () => {
    const html = render("drawer");
    expect(html).toContain('data-detail-layout="drawer"');
    expect(html).not.toContain("data-detail-rail");
    expect(html.indexOf("data-status-line")).toBeLessThan(html.indexOf('aria-label="Facts"'));
    expect(html).toContain("px-6");
  });

  it("phone sheet: the pill in the status row, the facts line, no summary chips, Properties as a sheet", () => {
    const html = render("sheet", FULL);
    expect(html).toContain('data-detail-layout="sheet"');
    expect(html).toContain("px-4");
    expect(html).not.toContain("data-summary-chips");
    expect(/<div[^>]*data-status-line[\s\S]*?<\/p>/.exec(html)?.[0]).toContain("data-status-menu");
    expect(html.indexOf("data-status-sentence")).toBeLessThan(html.indexOf('aria-label="Facts"'));
    // Properties opens a dialog on the phone; nothing of it is drawn until it does.
    expect(html).toMatch(/data-properties-toggle=""[^>]*aria-haspopup="dialog"/);
    expect(html).not.toContain("data-property-list");
  });

  it("phone sheet: the breadcrumb above the title names the nearest parent and the number, on one line", () => {
    const html = render("sheet");
    const crumb = /<nav[^>]*data-detail-breadcrumb[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
    expect(crumb).toContain(">D: desktop UX overhaul</button>");
    expect(crumb).not.toContain("D: the desktop<");
    const tag = /<span[^>]*data-detail-identifier=""[^>]*>/.exec(crumb)?.[0] ?? "";
    expect(tag).toContain("whitespace-nowrap");
    expect(tag).toContain("shrink-0");
    expect(html.indexOf("data-detail-breadcrumb")).toBeLessThan(html.indexOf("data-detail-title"));
  });

  it("truncates an ancestor's name from 220px", () => {
    const crumb = /<nav[^>]*data-detail-breadcrumb[\s\S]*?<\/nav>/.exec(render("sheet"))?.[0] ?? "";
    expect(crumb).toMatch(/max-w-\[13\.75rem\][^"]*truncate|truncate[^"]*max-w-\[13\.75rem\]/);
  });
});

describe("the tab strip", () => {
  it("uses plain names, and keeps the ids code keys off", () => {
    expect(TABS.map((tab) => [tab.id, tab.label])).toEqual([
      ["overview", "Overview"],
      ["plan", "Plan"],
      ["activity", "Activity"],
      ["documents", "Documents"],
      ["files", "Files"],
      ["external-links", "External links"],
      ["relations", "Connections"],
      ["idea-connections", "Connections"],
      ["analytics", "Time"],
      ["plan-time", "Time"],
      ["agent", "For agents"],
      ["idea-agent", "For agents"],
    ]);
    // A task's strip: the plan's tabs are for plan records only, and External links is a section of Connections.
    expect(visibleTabs(LOADED).map((tab) => tab.id)).toEqual(["overview", "activity", "documents", "files", "relations", "analytics", "agent"]);
  });

  it("is the same underlined strip on the phone and on a desk, never the segmented control", () => {
    for (const presentation of ["sheet", "drawer"] as const) {
      const strip = /<div[^>]*data-detail-tabs=""[\s\S]*?<\/div><div[^>]*data-detail-tabpanels/.exec(render(presentation))?.[0] ?? "";
      expect(strip).toContain('data-variant="line"');
      expect(strip).toContain("detail-tabstrip");
      expect(strip).not.toContain("staple-detail-segments");
      expect(strip).not.toContain('data-variant="default"');
      // Every tab stays a real trigger, so each panel keeps its label; counts are named.
      expect(strip.match(/role="tab"/g)).toHaveLength(visibleTabs(LOADED).length);
    }
  });

  it("measures the line with an inert twin, and draws More only once something folds", () => {
    const html = render("sheet");
    expect(html).toMatch(/<div aria-hidden="true" inert="" class="detail-tabstrip-measure">/);
    // Before the first measure there is nothing to fold, so there is no More yet.
    expect(html).not.toContain("data-tab-more");
  });
});

describe("the Details tab", () => {
  it("renders the criteria as a checklist under a sentence-case heading", () => {
    const html = render("drawer");
    expect(html).toContain("data-criteria");
    expect(html).toContain(">Done when</h3>");
    expect(html).toContain("Sidebar reads as plain groups");
    expect(html).not.toMatch(/uppercase/);
  });

  it("does not print empty relation sections", () => {
    const html = render("drawer");
    expect(html).not.toContain(">none<");
    expect(html).not.toContain("Waiting on");
  });
});
