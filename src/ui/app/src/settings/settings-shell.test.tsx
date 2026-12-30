/**
 * The Settings sheet — R6b (STA-177), made global — in the two halves a test can hold.
 *
 * Rendered to a string with `react-dom/server`, following `detail/gate-review.test.tsx`:
 * the suite has no jsdom and does not want one. So —
 *
 *   ASSERTED HERE: the exact title; the scope line; that the nav is the registry (an
 *   invented category appears with no edit to the shell); which pane a stacked shell
 *   shows and that the Back path exists exactly when it should; what the full-screen
 *   toggle says in each mode; and the PURE FUNCTIONS the mount hangs the URL and the
 *   history on — `readSettingsRoute`, `withSettingsRoute`, `resolveCategory`,
 *   `closeAction` — which are the whole of "deep links focus a category and browser
 *   back restores the prior location" once the browser's own `popstate` is trusted.
 *
 *   NOT HERE: layout. "No clipped forms at 375px" and "the scroll offset came back" are
 *   facts about a real viewport, verified in the browser and recorded on the ticket.
 *   What this file pins is the contract those facts rest on: the stacked frame is the
 *   full viewport, and `rememberScroll`/`recallScroll` return what they were given.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingCategoryView } from "@/lib/settings";
import { SETTINGS_TITLE, SettingsShell, type SettingsShellProps } from "./SettingsShell";
import { CLOUD_CATEGORY } from "./cloud-settings";
import { TELEMETRY_CATEGORY } from "./telemetry-settings";
import { settingsIcon } from "./settings-icons";
import {
  HUB_REGISTRY_CATEGORY,
  SETTINGS_PARAM,
  SETTINGS_WS_PARAM,
  WORKSPACE_CLOUD_CATEGORY,
  appliesToText,
  closeAction,
  needsWorkspaceChoice,
  settingsTarget,
  settingsName,
  withShellCategories,
  readSettingsRoute,
  recallScroll,
  rememberScroll,
  resolveCategory,
  repointMoves,
  canonicalCategory,
  landingCategory,
  loadShellMode,
  rememberShellMode,
  SHELL_MODE_KEY,
  navOrder,
  placementOf,
  settingsNav,
  type SettingsGroup,
  type SettingsPlacement,
  scopeSummaryText,
  settingsFrameClass,
  withSettingsRoute,
  type ScrollMemory,
} from "./settings-shell";

const category = (id: string, over: Partial<SettingCategoryView> = {}): SettingCategoryView => ({
  id,
  label: id[0]!.toUpperCase() + id.slice(1),
  description: `About ${id}.`,
  scope: "workspace",
  editor: "fields",
  order: 0,
  ...over,
});

/** The served registry plus one category this shell was never written for. */
const CATEGORIES: SettingCategoryView[] = [
  category("statuses", { editor: "statuses", order: 10 }),
  category("kinds", { editor: "kinds", order: 20 }),
  category("pigeons", { label: "Pigeon lofts", order: 30 }),
  category("machine", { label: "This machine", scope: "global", order: 90 }),
];

const SCOPE = { workspace: "staple", globalPath: "/home/vp/.staple/config.json", globalPresent: true };

function render(over: Partial<SettingsShellProps> = {}): string {
  return renderToStaticMarkup(
    <SettingsShell
      categories={CATEGORIES}
      active="statuses"
      layout="two-pane"
      pane="nav"
      mode="drawer"
      scope={SCOPE}
      onSelect={() => {}}
      onBack={() => {}}
      onToggleMode={() => {}}
      onClose={() => {}}
      renderCategory={(c) => <div data-testid="content">{`content for ${c.id}`}</div>}
      {...over}
    />,
  );
}

describe("the header", () => {
  /**
   * DELIBERATELY CHANGED from "Work Workspace Settings". The sheet is the computer's and
   * every workspace's; a title naming a workspace was the thing that made All workspaces
   * read as "the first workspace".
   */
  it("is titled exactly Settings, and never names a workspace", () => {
    expect(SETTINGS_TITLE).toBe("Settings");
    expect(render()).toContain(">Settings</h2>");
    expect(render()).not.toContain("Workspace Settings");
  });

  it("says what the sheet holds, and names a workspace only when one is being edited", () => {
    expect(render()).toContain("Settings for this computer, and for the workspace &quot;staple&quot;.");
    // All workspaces with nothing chosen: no workspace is claimed at all.
    const all = render({ scope: { ...SCOPE, workspace: "" } });
    expect(all).toContain("Settings for this computer and for each of your workspaces, in one place.");
    expect(all).not.toContain("&quot;staple&quot;");
    expect(all).not.toContain("Applies to staple");
    expect(scopeSummaryText({ workspace: "", globalPath: "", globalPresent: false })).not.toMatch(/Editing|workspace "/);
  });

  it("uses the heading element it is handed, so the dialog can supply DialogTitle", () => {
    const html = render({ TitleTag: "h1" });
    expect(html).toContain(">Settings</h1>");
  });
});

describe("plain names and icons", () => {
  it("names the store's sections in plain words, and keeps any other label as served", () => {
    expect(settingsName({ id: "kinds", label: "Kinds" })).toBe("Task types");
    expect(settingsName({ id: "queue", label: "Workflow" })).toBe("Queue");
    expect(settingsName({ id: "machine", label: "This machine" })).toBe("General");
    expect(settingsName({ id: "statuses", label: "Statuses" })).toBe("Statuses");
    expect(settingsName({ id: "pigeons", label: "Pigeon lofts" })).toBe("Pigeon lofts");
  });

  it("gives every section an icon at every width — a generic one for a section it has never heard of", () => {
    const html = render();
    expect(html).toMatch(/data-settings-category="kinds"[^>]*><svg[^>]*lucide-shapes/);
    expect(html).toMatch(/data-settings-category="pigeons"[^>]*><svg[^>]*lucide-sliders-horizontal/);
    expect(settingsIcon("telemetry")).not.toBe(settingsIcon("unheard-of"));
    // Usage has its own icon: it used to wear the Integrations plug.
    expect(settingsIcon("telemetry")).not.toBe(settingsIcon("integrations"));
    // DELIBERATELY CHANGED: a phone's list shows the same icons as the desk's.
    expect(render({ layout: "stacked", pane: "nav" })).toMatch(/data-settings-category="kinds"[^>]*><svg[^>]*lucide-shapes/);
  });

  it("uses the plain name for the section's own heading, too", () => {
    const html = render({ active: "kinds" });
    expect(html).toMatch(/<h3 id="settings-category-kinds"[^>]*>Task types<\/h3>/);
  });
});

describe("the navigation is the registry", () => {
  it("lists every served category, including one the shell has never heard of", () => {
    const html = render();
    expect(html).toContain('data-settings-category="statuses"');
    expect(html).toContain('data-settings-category="kinds"');
    expect(html).toContain('data-settings-category="pigeons"');
    expect(html).toContain("Pigeon lofts");
    expect(html).toContain('data-settings-category="machine"');
  });

  // DELIBERATELY CHANGED: the workspace's sections used to come first. The computer's do now:
  // they open from anywhere, and the sheet is itself a computer-wide page.
  it("lists the computer's sections first, and the workspace's under their own heading below", () => {
    const html = render();
    const computer = html.indexOf('data-settings-group="computer"');
    const workspace = html.indexOf('data-settings-group="workspace"');
    expect(computer).toBeGreaterThan(-1);
    expect(workspace).toBeGreaterThan(computer);
    // The registry's "This machine" reads as "General" under This computer; every workspace
    // section (an unplaced one included) sits under Workspace.
    expect(html.indexOf("General")).toBeGreaterThan(computer);
    expect(html.indexOf("General")).toBeLessThan(workspace);
    for (const label of ["Statuses", "Task types", "Pigeon lofts"]) {
      expect(html.indexOf(label)).toBeGreaterThan(workspace);
    }
  });

  it("labels each group with its heading, for assistive tech", () => {
    const html = render();
    for (const [id, heading] of [["computer", "This computer"], ["workspace", "Workspace"]]) {
      expect(html).toMatch(new RegExp(`<div[^>]*data-settings-group="${id}"[^>]*role="group"[^>]*aria-labelledby="settings-group-${id}"`));
      expect(html).toMatch(new RegExp(`<span[^>]*id="settings-group-${id}"[^>]*>${heading}</span>`));
    }
  });

  it("marks the selected section and renders only its content, saying which workspace it applies to", () => {
    const html = render({ active: "pigeons" });
    expect(html).toContain('data-settings-category="pigeons" aria-current="page"');
    expect(html).toContain("content for pigeons");
    expect(html).not.toContain("content for statuses");
    expect(html).toContain("Applies to staple only");
    expect(html).toContain("About pigeons.");
  });

  it("a global section says it applies everywhere", () => {
    expect(render({ active: "machine" })).toContain("Applies to every workspace on this computer");
    expect(appliesToText("workspace", "")).toBe("Applies to one workspace at a time");
  });

  // DELIBERATELY CHANGED: the picker used to sit inside each per-workspace page, then beside
  // the heading of the group marked `picker`, where it turned the heading into a field label
  // and left the group reading as uncategorized. It is now a row of its own under that
  // heading on a desk, and heads a per-workspace page on a phone, where the list is another screen.
  it("puts the workspace picker on its own row under its group's heading on a desk, and at the head of a per-workspace page on a phone", () => {
    const picker = <select data-testid="picker" />;
    const page = (html: string) => html.slice(html.indexOf("data-settings-content"));
    const desk = render({ active: "statuses", workspacePicker: picker });
    expect(desk).toMatch(/<nav[\s\S]*data-settings-workspace-picker[\s\S]*<\/nav>/);
    expect(desk.indexOf('data-testid="picker"')).toBeLessThan(desk.indexOf('data-settings-category="statuses"'));
    // The heading's own row closes before the picker starts: the heading stands alone, like every other group's.
    const heading = desk.indexOf('id="settings-group-workspace"');
    expect(heading).toBeGreaterThan(-1);
    expect(desk.slice(heading, desk.indexOf("data-settings-workspace-picker"))).toContain("</span></div>");
    // One workspace and no picker: its name sits quietly beside the heading.
    expect(render({ active: "statuses" })).toMatch(/id="settings-group-workspace"[^>]*>Workspace<\/span><span[^>]*>staple<\/span>/);
    expect(page(desk)).not.toContain("data-settings-workspace-picker");
    const phone = render({ layout: "stacked", pane: "content", active: "statuses", workspacePicker: picker });
    expect(page(phone)).toContain("data-settings-workspace-picker");
    expect(page(phone).indexOf('data-testid="picker"')).toBeLessThan(page(phone).indexOf("content for statuses"));
    expect(page(render({ layout: "stacked", pane: "content", active: "machine", workspacePicker: picker }))).not.toContain(
      "data-settings-workspace-picker",
    );
  });

  it("names the workspace on a per-workspace section's page, and This computer on a global one", () => {
    expect(render({ active: "statuses" })).toMatch(/data-settings-category-scope[^>]*>staple</);
    expect(render({ active: "machine" })).toMatch(/data-settings-category-scope[^>]*>This computer</);
    expect(render({ active: "statuses", scope: { ...SCOPE, workspace: "" } })).toMatch(/data-settings-category-scope[^>]*>No workspace chosen</);
  });

  it("with no registry yet, the nav is empty and the fallback shows", () => {
    const html = render({ categories: [], active: null, fallback: <p>Loading…</p> });
    expect(html).not.toContain("data-settings-category=");
    expect(html).toContain("Loading…");
  });
});

describe("the narrow, stacked layout", () => {
  it("shows the nav first, with no Back button and no full-screen toggle", () => {
    const html = render({ layout: "stacked", pane: "nav" });
    expect(html).toContain('data-layout="stacked" data-pane="nav"');
    expect(html).not.toContain("Back to categories");
    expect(html).not.toContain("full screen");
    // The nav is visible, the content pane is hidden — not removed, so its scroll survives.
    expect(html).toMatch(/<nav[^>]*aria-label="Settings categories"(?![^>]*hidden)/);
    expect(html).toMatch(/<div[^>]*hidden=""[^>]*data-settings-content/);
  });

  it("drilled into a category, the Back path is in the header and the nav is hidden", () => {
    const html = render({ layout: "stacked", pane: "content", active: "kinds" });
    expect(html).toContain('aria-label="Back to categories"');
    expect(html).toMatch(/<nav[^>]*hidden=""/);
    expect(html).toContain("content for kinds");
  });

  it("uses the full dynamic viewport, so nothing inside is clipped by a centred frame or a toolbar", () => {
    expect(settingsFrameClass("drawer", "stacked")).toBe("inset-x-0 top-0 h-dvh rounded-none");
  });

  // DELIBERATELY CHANGED: rows and header buttons were 44-48px on a phone. Controls keep their
  // desk size at every width and grow the TAP through an invisible area instead.
  it("is a list of sections with a chevron, then the section named in the header beside Back, at desk-sized controls", () => {
    const list = render({ layout: "stacked", pane: "nav" });
    expect(list).toMatch(/data-settings-category="statuses"[^>]*class="[^"]*\bh-9\b[^"]*"/);
    expect(list).not.toMatch(/min-h-12|size-11/);
    expect(list).toContain("lucide-chevron-right");
    const section = render({ layout: "stacked", pane: "content", active: "kinds" });
    expect(section).toMatch(/data-settings-header-name[^>]*>Task types</);
    expect(section).not.toMatch(/size-11/);
    expect(section).toMatch(/class="[^"]*size-8[^"]*before:absolute[^"]*"[^>]*aria-label="Back to categories"|aria-label="Back to categories"[^>]*class="[^"]*size-8[^"]*before:absolute/);
  });
});

describe("full-screen mode", () => {
  it("is offered on the wide layout and reads as enter/exit per mode", () => {
    const drawer = render({ mode: "drawer" });
    expect(drawer).toContain('aria-label="Enter full screen"');
    expect(drawer).toContain('aria-pressed="false"');
    const full = render({ mode: "full" });
    expect(full).toContain('aria-label="Exit full screen"');
    expect(full).toContain('aria-pressed="true"');
    expect(full).toContain('data-mode="full"');
  });

  it("changes the frame and nothing else — the drawer route and the nav stay", () => {
    expect(settingsFrameClass("full", "two-pane")).toBe("inset-0 rounded-none");
    expect(settingsFrameClass("drawer", "two-pane")).toContain("top-1/2");
    expect(render({ mode: "full" })).toContain('data-settings-category="pigeons"');
  });
});

describe("the route", () => {
  it("is closed without the parameter, open on the first category with it bare, focused with a value", () => {
    expect(readSettingsRoute("")).toBeNull();
    expect(readSettingsRoute("?graph=abc")).toBeNull();
    expect(readSettingsRoute("?settings")).toEqual({ category: "", workspace: "" });
    expect(readSettingsRoute("?token=t&settings=kinds")).toEqual({ category: "kinds", workspace: "" });
  });

  it("a deep link can name the workspace a per-workspace section edits", () => {
    expect(readSettingsRoute("?view=tasks&settings=statuses&settings-ws=pinecone")).toEqual({
      category: "statuses",
      workspace: "pinecone",
    });
  });

  it("a deep link focuses its category; an unknown or bare one lands on General", () => {
    expect(resolveCategory(CATEGORIES, "kinds")).toBe("kinds");
    expect(resolveCategory(CATEGORIES, "pigeons")).toBe("pigeons");
    expect(resolveCategory(CATEGORIES, "")).toBe("machine");
    expect(resolveCategory(CATEGORIES, "nope")).toBe("machine");
    expect(resolveCategory([], "kinds")).toBeNull();
  });

  it("withSettingsRoute sets its own parameters and leaves the rest alone", () => {
    const href = "http://localhost:4400/?token=abc&graph=xyz&view=tasks";
    const opened = new URL(withSettingsRoute(href, ""));
    expect(opened.searchParams.get(SETTINGS_PARAM)).toBe("");
    expect(opened.searchParams.get("token")).toBe("abc");
    expect(opened.searchParams.get("graph")).toBe("xyz");
    expect(opened.searchParams.get("view")).toBe("tasks");
    const focused = new URL(withSettingsRoute(opened.toString(), "kinds"));
    expect(readSettingsRoute(focused.search)).toEqual({ category: "kinds", workspace: "" });
    const closed = new URL(withSettingsRoute(focused.toString(), null));
    expect(closed.searchParams.has(SETTINGS_PARAM)).toBe(false);
    expect(closed.searchParams.get("token")).toBe("abc");
  });

  it("changing the workspace keeps the sheet open on its section; closing drops both", () => {
    const open = withSettingsRoute("http://localhost:4400/?view=tasks", "statuses", "staple");
    const repointed = withSettingsRoute(open, "statuses", "pinecone");
    // Still open (the parameter is there), still on Statuses, now on the other workspace.
    expect(readSettingsRoute(new URL(repointed).search)).toEqual({ category: "statuses", workspace: "pinecone" });
    // A category change leaves the chosen workspace alone.
    expect(readSettingsRoute(new URL(withSettingsRoute(repointed, "kinds")).search)).toEqual({
      category: "kinds",
      workspace: "pinecone",
    });
    const closed = new URL(withSettingsRoute(repointed, null));
    expect(closed.searchParams.has(SETTINGS_PARAM)).toBe(false);
    expect(closed.searchParams.has(SETTINGS_WS_PARAM)).toBe(false);
    expect(closed.searchParams.get("view")).toBe("tasks");
  });

  it("closing pops the entry the shell pushed, and strips the parameter after a deep link", () => {
    expect(closeAction(true)).toBe("history-back");
    expect(closeAction(false)).toBe("replace-url");
  });
});

describe("scroll memory", () => {
  it("returns a category to where it was left, and a new one to the top", () => {
    const memory: ScrollMemory = new Map();
    rememberScroll(memory, "statuses", 240);
    rememberScroll(memory, null, 999);
    expect(recallScroll(memory, "statuses")).toBe(240);
    expect(recallScroll(memory, "kinds")).toBe(0);
    expect(recallScroll(memory, null)).toBe(0);
  });
});

describe("which workspace the per-workspace sections edit", () => {
  const workspaces = [
    { slug: "aardvark", prefix: "AAR" },
    { slug: "staple", prefix: "STA" },
    { slug: "pinecone", prefix: "PIN" },
  ];
  const hub = (ws: string) => ({ mode: "hub" as const, ws, workspaces });

  it("is the one the address names, when it is registered", () => {
    expect(settingsTarget(hub(""), "pinecone", "")).toBe("pinecone");
    expect(settingsTarget(hub("staple"), "pinecone", "")).toBe("pinecone");
    expect(settingsTarget(hub("staple"), "gone", "")).toBe("staple");
  });

  it("is the page's workspace when the page is on one", () => {
    expect(settingsTarget(hub("staple"), "", "pinecone")).toBe("staple");
  });

  it("on All workspaces is the remembered choice — and otherwise NOBODY, never the first workspace", () => {
    expect(settingsTarget(hub(""), "", "pinecone")).toBe("pinecone");
    expect(settingsTarget(hub(""), "", "")).toBe("");
    expect(settingsTarget(hub(""), "", "unregistered-since")).toBe("");
  });

  it("is the only workspace outside a hub", () => {
    expect(settingsTarget({ mode: "workspace", ws: "", workspaces: [workspaces[1]!] }, "", "")).toBe("staple");
  });

  it("asks only for a per-workspace section with nobody chosen", () => {
    const statuses = category("statuses");
    const machine = category("machine", { scope: "global" });
    expect(needsWorkspaceChoice(statuses, "")).toBe(true);
    expect(needsWorkspaceChoice(statuses, "staple")).toBe(false);
    expect(needsWorkspaceChoice(machine, "")).toBe(false);
    expect(needsWorkspaceChoice(null, "")).toBe(false);
  });
});

describe("the sections split out of Cloud", () => {
  it("names the computer's sections in plain words: Workspaces on this computer, Cloud account, Usage", () => {
    expect(HUB_REGISTRY_CATEGORY.label).toBe("Workspaces on this computer");
    expect(WORKSPACE_CLOUD_CATEGORY.label).toBe("Cloud sync");
    expect(CLOUD_CATEGORY.label).toBe("Cloud account");
    expect(TELEMETRY_CATEGORY.label).toBe("Usage");
    for (const label of [HUB_REGISTRY_CATEGORY.label, CLOUD_CATEGORY.label, TELEMETRY_CATEGORY.label]) {
      expect(label).not.toMatch(/registry|hub|&/i);
    }
  });

  it("adds Hub registry to the global group and Cloud sync to the per-workspace group", () => {
    const merged = withShellCategories(CATEGORIES);
    expect(merged.find((c) => c.id === HUB_REGISTRY_CATEGORY.id)?.scope).toBe("global");
    expect(merged.find((c) => c.id === WORKSPACE_CLOUD_CATEGORY.id)?.scope).toBe("workspace");
    expect(withShellCategories([])).toEqual([]);
    expect(withShellCategories(merged)).toEqual(merged);
  });

  /**
   * Integrations is workspace-scoped in the registry (its mapping syncs per workspace), but
   * the screen is the computer's: connections are per machine and the mapping lists every
   * workspace. So the shell files it under "Across all workspaces", after "Workspaces on
   * this computer", with no workspace picker and no "Applies to <workspace> only".
   */
  it("files Integrations as the computer's, after General, Navigation and Updates", () => {
    const served = [...CATEGORIES, category("integrations", { label: "Integrations", order: 35 }), TELEMETRY_CATEGORY, CLOUD_CATEGORY];
    const merged = withShellCategories(served);
    const integrations = merged.find((c) => c.id === "integrations")!;
    expect(integrations.scope).toBe("global");
    const ids = merged.map((c) => c.id);
    expect(ids.indexOf("integrations")).toBe(ids.indexOf("updates") + 1);
    expect(ids.indexOf("navigation")).toBe(ids.indexOf("machine") + 1);
    expect(ids.indexOf("updates")).toBe(ids.indexOf("navigation") + 1);
    expect(needsWorkspaceChoice(integrations, "")).toBe(false);
    expect(withShellCategories(merged)).toEqual(merged);

    const html = render({ categories: merged, active: "integrations", scope: { ...SCOPE, workspace: "staple" }, workspacePicker: <div data-testid="picker" /> });
    expect(html).toMatch(/data-settings-group="computer"[\s\S]*data-settings-category="integrations"[\s\S]*data-settings-group="workspace"/);
    expect(html).not.toContain("Applies to staple only");
    // The picker lives under the Workspace heading now; Integrations' own page still has none.
    expect(html.slice(html.indexOf("data-settings-content"))).not.toContain("data-settings-workspace-picker");
  });
});

describe("a second open while Settings is open", () => {
  const current = { category: "statuses", workspace: "alpha" };
  it("moves only what the request changes, so the dialog can guard it", () => {
    expect(repointMoves({ category: "cloud", workspace: "" }, current)).toEqual({ category: "cloud" });
    expect(repointMoves({ category: "members", workspace: "beta" }, current)).toEqual({ category: "members", workspace: "beta" });
    expect(repointMoves({ category: "statuses", workspace: "beta" }, current)).toEqual({ workspace: "beta" });
  });

  it("moves nothing for a plain open or a request for what is already shown", () => {
    // "Open Settings" from the palette over an open sheet keeps the section on screen.
    expect(repointMoves({ category: "", workspace: "" }, current)).toBeNull();
    expect(repointMoves({ category: "statuses", workspace: "alpha" }, current)).toBeNull();
    // A renamed id of the section already shown is no move either, so nothing asks to discard.
    expect(repointMoves({ category: "vocab", workspace: "" }, current, { vocab: "statuses" })).toBeNull();
  });
});

describe("the navigation is the placement table", () => {
  /** The registry as the server serves it today, before the client adds its own sections. */
  const SERVED: SettingCategoryView[] = [
    category("integrations", { order: 35 }),
    category("statuses", { editor: "statuses", order: 10 }),
    category("kinds", { editor: "kinds", order: 20 }),
    category("queue", { order: 30 }),
    category("machine", { scope: "global", order: 90 }),
  ];
  const sheet = () => withShellCategories([...SERVED, CLOUD_CATEGORY, TELEMETRY_CATEGORY]);

  it("is the approved arrangement: This computer, Workspace, Sync & sharing, Experimental", () => {
    expect(settingsNav(sheet()).map(({ group, categories }) => [group.id, categories.map((c) => c.id)])).toEqual([
      ["computer", ["machine", "navigation", "updates", "integrations", "plugins", "telemetry"]],
      ["workspace", ["statuses", "kinds", "projects", "queue"]],
      // Directly under Workspace, so the picker sits above every row it governs: the picked
      // workspace's rows, then this computer's, then the sync service's.
      ["sync", ["workspace-cloud", "members", "cloud", "hub-registry", "computers"]],
      // Its own group, last: half of Labs syncs to other people and half never leaves the machine.
      ["labs", ["labs"]],
    ]);
    // And the flat list is the nav read top to bottom, so "the first section" means the first one shown.
    expect(sheet().map((c) => c.id)).toEqual([
      "machine", "navigation", "updates", "integrations", "plugins", "telemetry",
      "statuses", "kinds", "projects", "queue",
      "workspace-cloud", "members", "cloud", "hub-registry", "computers",
      "labs",
    ]);
    expect(settingsNav(sheet()).map(({ group }) => group.picker === true)).toEqual([false, true, false, false]);
    // Scope stays physical inside the mixed group.
    expect(settingsNav(sheet())[2]!.categories.map((c) => c.scope)).toEqual(["workspace", "workspace", "global", "global", "global"]);
  });

  it("always lists Updates and Your computers, with or without a workspace, on a desk and on a phone", () => {
    // A single workspace names itself; All workspaces names nobody.
    for (const workspace of ["staple", ""]) {
      for (const layout of ["two-pane", "stacked"] as const) {
        const html = render({ categories: sheet(), active: null, layout, pane: "nav", scope: { ...SCOPE, workspace } });
        const group = (id: string) => html.slice(html.indexOf(`data-settings-group="${id}"`)).split(/data-settings-group="/)[1]!;
        expect(group("computer")).toContain('data-settings-category="updates"');
        expect(group("sync")).toContain('data-settings-category="computers"');
      }
    }
  });

  it("orders Workspace by what the work is, then how it is picked up, and names the sync pages for what they do", () => {
    expect(settingsNav(sheet())[1]!.categories.map((c) => c.id)).toEqual(["statuses", "kinds", "projects", "queue"]);
    // A phone shows a section's name with no group heading above it, so the name says sync itself.
    const names = Object.fromEntries(sheet().map((c) => [c.id, settingsName(c)]));
    expect(names["workspace-cloud"]).toBe("Workspace sync");
    expect(names.cloud).toBe("Sync overview");
  });

  it("regroups as data: N groups, a mixed-scope group, labels from the table", () => {
    const groups: SettingsGroup[] = [
      { id: "workspace", heading: "Workspace", picker: true },
      { id: "sync", heading: "Sync & sharing" },
      { id: "computer", heading: "This computer" },
    ];
    const table: Record<string, SettingsPlacement> = {
      statuses: { group: "workspace", order: 1 },
      kinds: { group: "workspace", order: 2, label: "Task types" },
      cloud: { group: "sync", order: 1 },
      "workspace-cloud": { group: "sync", order: 2 },
      machine: { group: "computer", order: 1 },
    };
    const nav = settingsNav(sheet(), table, groups);
    expect(nav.map(({ group, categories }) => [group.id, categories.map((c) => c.id)])).toEqual([
      // Unplaced workspace sections close their scope's group, in registry order.
      ["workspace", ["statuses", "kinds", "queue", "projects", "members"]],
      ["sync", ["cloud", "workspace-cloud"]],
      // No group is called "global" here: unplaced computer sections close the last group.
      ["computer", ["machine", "navigation", "computers", "hub-registry", "integrations", "plugins", "updates", "telemetry", "labs"]],
    ]);
    // Nothing the registry serves is ever dropped from the nav.
    expect(nav.flatMap(({ categories }) => categories).length).toBe(sheet().length);
    // Scope stays physical: a mixed group keeps each section's own scope.
    expect(nav[1]!.categories.map((c) => c.scope)).toEqual(["global", "workspace"]);
  });

  it("puts a section the table does not name at the end of its scope's group, in registry order", () => {
    const groups: SettingsGroup[] = [{ id: "global", heading: "G" }, { id: "workspace", heading: "W" }];
    const table: Record<string, SettingsPlacement> = { statuses: { group: "workspace", order: 1 } };
    const late = category("pigeons", { order: 5 });
    expect(placementOf(late, table, groups)).toEqual({ group: "workspace", order: 1_005 });
    expect(navOrder([late, category("statuses", { order: 10 })], table, groups).map((c) => c.id)).toEqual(["statuses", "pigeons"]);
    // A table row naming a group that does not exist is treated as unplaced, not dropped.
    expect(placementOf(category("kinds", { order: 20 }), { kinds: { group: "nope", order: 1 } }, groups).group).toBe("workspace");
  });

  // DELIBERATELY CHANGED: with a workspace in scope the sheet used to land on Statuses and
  // without one on General, so it opened on a different page depending on where you were.
  it("lands on General, the first section about the computer, whether or not a workspace is chosen", () => {
    expect(landingCategory(sheet())).toBe("machine");
    expect(resolveCategory(sheet(), "")).toBe("machine");
    expect(resolveCategory(sheet(), "nope")).toBe("machine");
    // With nothing in the computer's group, the first section that needs no workspace.
    expect(landingCategory(sheet().filter((c) => !["machine", "navigation", "updates", "integrations", "plugins", "telemetry"].includes(c.id)))).toBe("cloud");
    // With nothing about the computer at all, the first section shown.
    expect(landingCategory(sheet().filter((c) => c.scope === "workspace"))).toBe("statuses");
    // Before the registry loads there is nothing to land on.
    expect(landingCategory([])).toBeNull();
  });

  it("answers a renamed id with the new one", () => {
    expect(canonicalCategory("kinds")).toBe("kinds");
    expect(canonicalCategory("vocab", { vocab: "statuses" })).toBe("statuses");
  });
});

describe("the sheet's size is remembered per browser", () => {
  const memory = () => {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  };

  it("opens the way it was last left", () => {
    const store = memory();
    expect(loadShellMode(store)).toBe("drawer");
    rememberShellMode("full", store);
    expect(loadShellMode(store)).toBe("full");
    rememberShellMode("drawer", store);
    expect(loadShellMode(store)).toBe("drawer");
  });

  it("is the drawer when storage is unusable or holds anything else", () => {
    expect(loadShellMode(undefined)).toBe("drawer");
    expect(loadShellMode({ getItem: () => { throw new Error("blocked"); } })).toBe("drawer");
    expect(loadShellMode({ getItem: (key) => (key === SHELL_MODE_KEY ? "huge" : null) })).toBe("drawer");
    expect(() => rememberShellMode("full", { setItem: () => { throw new Error("quota"); } })).not.toThrow();
  });
});

describe("the Flows section", () => {
  const served = [
    category("flows", { editor: "flows", order: 40 }), category("queue", { order: 30 }), category("kinds", { editor: "kinds", order: 20 }),
    category("statuses", { editor: "statuses", order: 10 }), category("machine", { scope: "global", order: 90 }),
  ];

  it("is the last of the Workspace group, under the picker, with its own icon", () => {
    const workspace = settingsNav(withShellCategories(served)).find(({ group }) => group.id === "workspace")!;
    expect(workspace.group.picker).toBe(true);
    expect(workspace.categories.map(({ id }) => id)).toEqual(["statuses", "kinds", "projects", "queue", "flows"]);
    expect(settingsIcon("flows")).not.toBe(settingsIcon("unknown"));
  });

  it("opens from an address that names it and its workspace", () => {
    const address = withSettingsRoute("http://localhost/?view=tasks", "flows", "orchard");
    expect(readSettingsRoute(new URL(address).search)).toEqual({ category: "flows", workspace: "orchard" });
    expect(resolveCategory(withShellCategories(served), "flows")).toBe("flows");
  });
});
