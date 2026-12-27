/**
 * Every workspace is one click from any page, and a page opened for one workspace keeps a door
 * to the rest: the Workspaces row at the rail's foot with its attention mark, the switcher's
 * footer, the All workspaces door, the host's name on a remote page, and the removal notice.
 *
 * Rendered to strings (`react-dom/server`), as every shell test here: the claims are which
 * elements exist, in what order, with what accessible names.
 */
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { TopBar } from "@/components/AppShell";
import { MoreSheetBody } from "@/components/nav/ViewTabBar";
import { WorkspaceNoticeCard, noticesFor, removedNoticeCopy, wasOnScreen, type RemovedNotice } from "@/components/workspaces/WorkspaceNotice";
import { WORKSPACE_TABS, workspaceDialogTitle } from "@/components/workspaces/WorkspaceDialog";
import { buildFilterContext } from "@/lib/filter-dimensions";
import { emptyFilters } from "@/lib/filters";
import { AttentionContext } from "@/lib/attention";
import { SessionContext, machineName, type StapleSession } from "@/lib/session";
import { DEFAULT_SORT } from "@/lib/sort-modes";
import { setWorkspaceList, type ListedWorkspace } from "@/lib/workspace-list";
import { NavRail } from "./NavRail";
import { SwitcherList, WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { DoorRows, doorLabel, doorState } from "./AllWorkspacesDoor";

const noop = () => {};

function session(over: Partial<StapleSession> = {}): StapleSession {
  return {
    planningEnabled: true,
    mode: "hub",
    workspaces: [
      { slug: "acme-app", prefix: "ACM" },
      { slug: "docs-site", prefix: "DOC" },
    ],
    registryVersion: "v1",
    view: "tree",
    setView: noop,
    milestoneFocus: null,
    focusMilestone: noop,
    run: null,
    openRun: noop,
    openHorizon: noop,
    projects: { data: [], error: undefined, loading: false, reload: noop },
    focusProject: noop,
    showAllTasks: noop,
    openAddress: noop,
    ws: "",
    setWs: noop,
    issues: { data: [], error: undefined, loading: false, reload: noop },
    filters: emptyFilters(),
    setFilters: noop,
    filterContext: buildFilterContext([]),
    assignee: "",
    setAssignee: noop,
    groupBy: "none",
    setGroupBy: noop,
    sort: DEFAULT_SORT,
    setSort: noop,
    visibleOrder: [],
    publishVisibleOrder: noop,
    selection: null,
    open: noop,
    pin: noop,
    close: noop,
    version: 1,
    refresh: noop,
    ...over,
  };
}

const NO_ATTENTION = { data: { rows: [], workspaces: [], failed: [], now: "2026-12-10T12:00:00.000Z" }, error: undefined, loading: false, reload: () => {} };

const globals = globalThis as { window?: unknown };
const previousWindow = globals.window;
afterEach(() => {
  globals.window = previousWindow;
  setWorkspaceList(null, null);
});

/** Render at a width: `matchMedia` answers for it, so the desk and phone shapes both draw. */
function at(width: number, node: ReactElement, over: Partial<StapleSession> = {}): string {
  globals.window = {
    matchMedia: (query: string) => {
      const min = /min-width:\s*(\d+)px/.exec(query);
      const max = /max-width:\s*(\d+)px/.exec(query);
      return { matches: min ? width >= Number(min[1]) : max ? width <= Number(max[1]) : false };
    },
    addEventListener: noop,
    removeEventListener: noop,
  };
  return renderToStaticMarkup(
    <SessionContext.Provider value={session(over)}>
      <AttentionContext value={NO_ATTENTION}>{node}</AttentionContext>
    </SessionContext.Provider>,
  );
}

const tag = (markup: string, hook: string) => new RegExp(`<[a-z]+[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";

const listed = (slug: string, over: Partial<ListedWorkspace> = {}): ListedWorkspace => ({
  slug,
  prefix: slug.slice(0, 3).toUpperCase(),
  path: `/home/me/code/${slug}/.staple/staple.db`,
  kind: "repo",
  available: true,
  ...over,
});

/** The list as the store holds it: two here, one whose folder is gone, one another device listed. */
function twoNeedAttention(): void {
  setWorkspaceList(
    [listed("acme-app"), listed("docs-site"), listed("infra-ops", { available: false }), listed("field-notes", { path: "", available: false })],
    "v1",
  );
}

const SINGLE: Partial<StapleSession> = { mode: "workspace", workspaces: [{ slug: "acme-app", prefix: "ACM" }], registryVersion: null };

describe("the Workspaces row", () => {
  it("is the first icon of the rail's foot, four tiles, with the amber dot and how many need attention", () => {
    twoNeedAttention();
    const markup = at(1440, <NavRail mode="full" />);
    const foot = markup.slice(markup.indexOf('data-nav-group="machine"'));
    expect(foot.indexOf('data-nav-item="view:workspaces"')).toBeGreaterThan(-1);
    expect(foot.indexOf('data-nav-item="view:workspaces"')).toBeLessThan(foot.indexOf('data-nav-item="view:budget"'));
    const row = /<button[^>]*data-nav-item="view:workspaces"[\s\S]*?<\/button>/.exec(foot)![0];
    expect(row).toContain("lucide-layout-grid");
    expect(row).toMatch(/data-workspaces-attention="2"/);
    expect(row).toMatch(/data-workspaces-attention="2"[^>]*style="background-color:var\(--status-task-todo\)"|style="background-color:var\(--status-task-todo\)"[^>]*data-workspaces-attention/);
    // Its name carries the mark in words, and so does its tooltip.
    expect(row).toContain('aria-label="Workspaces, 2 need attention"');
  });

  it("wears no mark when nothing needs attention", () => {
    setWorkspaceList([listed("acme-app")], "v1");
    const markup = at(1440, <NavRail mode="full" />);
    expect(markup).toContain('data-nav-item="view:workspaces"');
    expect(markup).not.toContain("data-workspaces-attention");
  });

  it("is a 36px icon on the narrow rail, named with the mark, with the amber corner dot", () => {
    twoNeedAttention();
    const markup = at(1440, <NavRail mode="narrow" />);
    const button = tag(markup, 'data-nav-item="view:workspaces"');
    expect(button).toContain('aria-label="Workspaces, 2 need attention"');
    expect(markup).toMatch(/data-workspaces-attention="2"[^>]*style="background-color:var\(--status-task-todo\)"|style="background-color:var\(--status-task-todo\)"[^>]*data-workspaces-attention="2"/);
  });

  it("is not on a page opened for one workspace, which reaches the rest through the door", () => {
    expect(at(1440, <NavRail mode="full" />, SINGLE)).not.toContain('data-nav-item="view:workspaces"');
    expect(at(1440, <NavRail mode="narrow" />, SINGLE)).not.toContain('data-nav-item="view:workspaces"');
    expect(at(390, <MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} />, SINGLE)).not.toContain('data-more-view="workspaces"');
  });

  it("leads the phone's This computer tiles, with the same mark", () => {
    twoNeedAttention();
    const markup = at(390, <MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} />);
    const machine = /<section[^>]*data-more-section="machine"[\s\S]*?<\/section>/.exec(markup)![0];
    expect(machine.indexOf('data-more-view="workspaces"')).toBeLessThan(machine.indexOf('data-more-view="budget"'));
    expect(machine).toContain('data-workspaces-attention="2"');
  });
});

describe("the switcher's footer", () => {
  it("adds, under a hairline, Add workspace… and Manage workspaces with the attention mark, in the same listbox", () => {
    twoNeedAttention();
    const markup = at(1440, <SwitcherList phone={false} onChosen={noop} />);
    const lastWorkspace = markup.indexOf('data-workspace-option="docs-site"');
    const separator = markup.indexOf('data-slot="command-separator"');
    const add = markup.indexOf('data-switcher-footer="add"');
    const manage = markup.indexOf('data-switcher-footer="manage"');
    expect(lastWorkspace).toBeLessThan(separator);
    expect(separator).toBeLessThan(add);
    expect(add).toBeLessThan(manage);
    expect(markup).toContain(">Add workspace…</span>");
    expect(markup).toContain(">Manage workspaces</span>");
    const manageRow = /<div[^>]*data-switcher-footer="manage"[\s\S]*?data-workspaces-attention="2"[\s\S]*?<\/span><\/span>/.exec(markup)?.[0] ?? "";
    expect(manageRow).toContain("2 need attention");
    // cmdk options of the one listbox: the arrows reach them.
    expect(tag(markup, 'data-switcher-footer="add"')).toContain('role="option"');
    expect(tag(markup, 'data-switcher-footer="add"')).toContain("h-8");
  });

  it("is the sheet's 44px rows on a phone, with 20px icons", () => {
    const markup = at(390, <SwitcherList phone onChosen={noop} />);
    for (const footer of ["add", "manage"]) expect(tag(markup, `data-switcher-footer="${footer}"`)).toMatch(/[ "]h-11 [^"]*text-\[15px\]/);
    expect(markup.match(/<svg[^>]*size-5/g)).toHaveLength(2);
  });
});

describe("the All workspaces door", () => {
  it("is a link when a page for every workspace runs where this page can reach it", () => {
    const state = doorState({ url: "http://127.0.0.1:4440/", reachable: true });
    expect(state).toEqual({ kind: "link", url: "http://127.0.0.1:4440/", address: "127.0.0.1:4440" });
    expect(doorLabel(state)).toEqual({ tooltip: "All workspaces · 127.0.0.1:4440", name: "All workspaces, opens 127.0.0.1:4440" });
    const markup = at(1440, <WorkspaceSwitcher variant="head" />, { ...SINGLE, allWorkspaces: { url: "http://127.0.0.1:4440/", reachable: true } });
    const door = tag(markup, "data-all-workspaces-door");
    expect(door).toMatch(/^<a /);
    expect(door).toContain('href="http://127.0.0.1:4440/"');
    expect(door).toContain('aria-label="All workspaces, opens 127.0.0.1:4440"');
    expect(door).toContain("size-7");
  });

  it("opens the command popover when none runs, and says a far page is out of reach", () => {
    expect(doorState(null)).toEqual({ kind: "closed" });
    expect(doorState({ url: "http://vpnode01:4440/", reachable: false })).toEqual({ kind: "far", address: "vpnode01:4440" });
    const markup = at(1440, <WorkspaceSwitcher variant="head" />, { ...SINGLE, allWorkspaces: null });
    const door = tag(markup, "data-all-workspaces-door");
    expect(door).toMatch(/^<button /);
    expect(door).toContain('aria-haspopup="dialog"');
  });

  it("is the narrow rail's tile, a 36px button opening beside the rail", () => {
    const markup = at(1440, <WorkspaceSwitcher variant="head" compact />, SINGLE);
    const head = tag(markup, 'data-workspace-switcher="head"');
    expect(head).toMatch(/^<button /);
    expect(head).toContain("size-9");
    expect(head).toContain('aria-haspopup="dialog"');
  });

  it("lists the workspace, a hairline and All workspaces, with the command when none runs", () => {
    const tile = <span data-tile />;
    const closed = at(1440, <DoorRows phone={false} tile={tile} />, { ...SINGLE, host: { name: "vpnode01", remote: false } });
    expect(closed.indexOf(">acme-app</span>")).toBeLessThan(closed.indexOf('role="separator"'));
    expect(closed).toContain("Not open. Run staple open on vpnode01.");
    expect(closed).toContain(">staple open</code>");
    expect(closed).toContain("This page was opened for acme-app only. To see every workspace on this computer, run this in a terminal:");
    expect(closed).toContain("Check again");
    const link = at(390, <DoorRows phone tile={tile} />, { ...SINGLE, allWorkspaces: { url: "http://localhost:4440/", reachable: true } });
    expect(tag(link, 'data-all-workspaces-door="link"')).toContain('href="http://localhost:4440/"');
    expect(link).toContain("Opens localhost:4440");
    // The sheet's two rows: 44px, and 52px for the one with a second line.
    expect(tag(link, 'aria-current="true"')).toMatch(/[ "]h-11 /);
    expect(tag(link, 'data-all-workspaces-door="link"')).toMatch(/ h-13[ "]/);
    const far = at(390, <DoorRows phone tile={tile} />, { ...SINGLE, host: { name: "vpnode01", remote: true }, allWorkspaces: { url: "http://vpnode01:4440/", reachable: false } });
    expect(far).toContain("All workspaces is open on vpnode01, at an address this device cannot reach (vpnode01:4440).");
  });

  it("names the computer when this page is open from another device", () => {
    const markup = at(390, <DoorRows phone tile={null} />, { ...SINGLE, host: { name: "vpnode01", remote: true } });
    expect(markup).toContain("To see every workspace on vpnode01, run this in a terminal there:");
  });
});

describe("the computer's name", () => {
  it("is This computer on it and the host's name on a page open from another device", () => {
    expect(machineName(undefined)).toBe("This computer");
    expect(machineName({ name: "vpnode01", remote: false })).toBe("This computer");
    expect(machineName({ name: "vpnode01", remote: true })).toBe("vpnode01");
  });

  it("leads the top bar's crumb on a machine view and labels the phone's section", () => {
    const bar = (host: StapleSession["host"]) =>
      at(1440, <TopBar railMode="full" onToggleRail={noop} cloud={null} hubCloud={null} />, { view: "budget", host });
    expect(bar({ name: "vpnode01", remote: false })).toMatch(/data-scope-name[^>]*>[\s\S]*?This computer<\/span>/);
    const remote = bar({ name: "vpnode01", remote: true });
    expect(remote).toMatch(/data-scope-name[^>]*>[\s\S]*?vpnode01<\/span>/);
    expect(remote).not.toContain("This computer");
    const more = at(390, <MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} />, { host: { name: "vpnode01", remote: true } });
    expect(more).toMatch(/<h3 id="more-machine"[^>]*>vpnode01<\/h3>/);
  });
});

describe("the removal notice", () => {
  const notice = (over: Partial<RemovedNotice> = {}): RemovedNotice => ({ slug: "docs-site", folder: "/home/me/code/docs-site", onScreen: false, state: { kind: "idle" }, ...over });

  it("says what left, that nothing was touched, and that the page moved when it was on screen", () => {
    expect(removedNoticeCopy(notice())).toEqual({ heading: "docs-site was removed from your list.", line: "Its folder and tasks were not touched." });
    expect(removedNoticeCopy(notice({ onScreen: true })).line).toBe("Its folder and tasks were not touched. Showing All workspaces.");
    expect(removedNoticeCopy(notice({ state: { kind: "added" } })).heading).toBe("docs-site is back on your list.");
    expect(removedNoticeCopy(notice({ state: { kind: "refused", message: "No folder at this path. Nothing was changed." } })).line).toBe("No folder at this path. Nothing was changed.");
  });

  it("says Showing All workspaces only while the page is still on All workspaces", () => {
    const left = new Set(["infra-ops"]);
    expect(wasOnScreen("infra-ops", "", left)).toBe(true);
    // The person went to acme-app since: the page is not showing All workspaces.
    expect(wasOnScreen("infra-ops", "acme-app", left)).toBe(false);
    expect(wasOnScreen("docs-site", "docs-site", new Set())).toBe(true);
    expect(wasOnScreen("docs-site", "", new Set())).toBe(false);
  });

  it("words a workspace without a folder, and one whose folder went missing while on screen", () => {
    expect(removedNoticeCopy(notice({ folder: null })).line).toBe("Its tasks were not touched.");
    const missing = removedNoticeCopy(notice({ kind: "missing", slug: "infra-ops", folder: null, onScreen: true }));
    expect(missing).toEqual({ heading: "infra-ops is not where it was.", line: "Its folder is not where your list says, so nothing was removed. Showing All workspaces." });
    const card = at(1440, <WorkspaceNoticeCard notice={notice({ kind: "missing", slug: "infra-ops", onScreen: true })} onAddBack={noop} onOpen={noop} onManage={noop} onDismiss={noop} />);
    expect(card).toContain(">Manage workspaces</button>");
    expect(card).not.toContain("Add it back");
  });

  it("offers Add it back for a workspace with a folder, and none for one without", () => {
    const card = (over: Partial<RemovedNotice>) => at(1440, <WorkspaceNoticeCard notice={notice(over)} onAddBack={noop} onOpen={noop} onDismiss={noop} />);
    expect(card({})).toContain(">Add it back</button>");
    expect(card({ folder: null })).not.toContain("Add it back");
    expect(card({ state: { kind: "adding" } })).toMatch(/disabled=""[^>]*>Adding…<\/button>/);
    expect(card({})).toContain('aria-label="Dismiss: docs-site was removed from your list."');
  });

  it("finds the folder from the removed row and whether it was on screen", () => {
    const [one, two] = noticesFor([listed("docs-site"), listed("reading-list", { path: "/home/me/.staple/workspaces/reading-list.db", kind: "global" })], (slug) => slug === "docs-site");
    expect(one).toMatchObject({ slug: "docs-site", folder: "/home/me/code/docs-site", onScreen: true });
    expect(two).toMatchObject({ slug: "reading-list", folder: null, onScreen: false });
  });
});

describe("the Add workspace dialog's words", () => {
  it("names four ways in as tabs, short on a phone, and Locate by the workspace it finds", () => {
    expect(WORKSPACE_TABS.map((tab) => tab.label)).toEqual(["From a folder", "Without a folder", "Find in a folder", "From a link"]);
    expect(WORKSPACE_TABS.map((tab) => tab.short)).toEqual(["Folder", "No folder", "Find", "Link"]);
    expect(workspaceDialogTitle({ mode: "folder" }).title).toBe("Add workspace");
    expect(workspaceDialogTitle({ mode: "find" }).title).toBe("Add workspace");
    expect(workspaceDialogTitle({ mode: "locate", slug: "infra-ops" })).toEqual({ title: "Locate infra-ops", description: "Show Staple where this workspace is now." });
  });
});
