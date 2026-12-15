/**
 * The Workspaces page as data: groups, filter, path halves, chips, activity words, menus and the
 * removal sentence. Pure, so every word is pinned here without a DOM.
 */
import { describe, expect, it } from "vitest";
import type { WorkspaceInventoryRow } from "@/lib/types";
import {
  agoWords,
  attentionChip,
  attentionSentence,
  filterWorkspaces,
  groupWorkspaces,
  lastActivityWords,
  locationOf,
  pageOrder,
  removalWords,
  rovingStep,
  rowMenu,
  showsFilter,
  splitPath,
  summaryWords,
  syncChip,
  waitingIn,
} from "./workspaces-model";
import { ONBOARDING_ROWS, onboardingSentence } from "./WorkspacesOnboarding";
import { startupView } from "@/lib/session-workspace";
import { shareLinkOf } from "@/components/join/LinkJoinMount";
import { workspaceDialogCopy } from "./WorkspaceDialog";

function row(over: Partial<WorkspaceInventoryRow> = {}): WorkspaceInventoryRow {
  return {
    slug: "acme-app",
    prefix: "ACM",
    kind: "repo",
    path: "/home/me/code/acme-app/.staple/staple.db",
    folder: "/home/me/code/acme-app",
    displayPath: "~/code/acme-app",
    state: "available",
    problem: null,
    layout: "current",
    git: true,
    addedAt: "2026-12-01T10:00:00.000Z",
    lastSeenAt: null,
    sync: { state: "disconnected", auto: false, members: null },
    tasks: 12,
    open: 9,
    lastActivity: "2026-12-10T11:58:00.000Z",
    ...over,
  };
}

const NOW = new Date("2026-12-10T12:00:00.000Z");

describe("the groups", () => {
  const rows = [
    row({ slug: "acme-app" }),
    row({ slug: "archive", state: "missing" }),
    row({ slug: "docs-site" }),
    row({ slug: "travel", state: "absent", path: null, folder: null, displayPath: null, layout: null }),
    row({ slug: "broken", state: "unreadable", problem: "database disk image is malformed" }),
  ];

  it("puts every row that needs a person first, and keeps list order inside each group", () => {
    const groups = groupWorkspaces(rows);
    expect(groups.attention.map((r) => r.slug)).toEqual(["archive", "travel", "broken"]);
    expect(groups.here.map((r) => r.slug)).toEqual(["acme-app", "docs-site"]);
    expect(pageOrder(groups).map((r) => r.slug)).toEqual(["archive", "travel", "broken", "acme-app", "docs-site"]);
  });

  it("draws the filter from seven workspaces, and not below", () => {
    expect(showsFilter(6)).toBe(false);
    expect(showsFilter(7)).toBe(true);
  });

  it("filters on name, prefix and location, every word", () => {
    expect(filterWorkspaces(rows, "docs").map((r) => r.slug)).toEqual(["docs-site"]);
    expect(filterWorkspaces(rows, "acm").map((r) => r.slug).length).toBe(5);
    expect(filterWorkspaces([row(), row({ slug: "other", displayPath: "~/work/other", prefix: "OTH" })], "code acme").map((r) => r.slug)).toEqual(["acme-app"]);
    expect(filterWorkspaces(rows, "   ")).toHaveLength(5);
  });

  it("says how many there are and how many need attention, or how many of them a filter shows", () => {
    expect(summaryWords(8, 2)).toBe("8 workspaces · 2 need attention");
    expect(summaryWords(8, 1)).toBe("8 workspaces · 1 needs attention");
    expect(summaryWords(7, 0)).toBe("7 workspaces");
    expect(summaryWords(8, 2, 1)).toBe("1 of 8 workspaces");
    expect(summaryWords(8, 2, 8)).toBe("8 workspaces · 2 need attention");
  });
});

describe("a row's cells", () => {
  it("splits a path so the last segment never truncates", () => {
    expect(splitPath("~/Workshop/personal/projects/staple-tracker")).toEqual({ head: "~/Workshop/personal/projects/", tail: "staple-tracker" });
    expect(splitPath("/srv/app/")).toEqual({ head: "/srv/", tail: "app" });
    expect(splitPath("C:\\work\\app")).toEqual({ head: "C:\\work\\", tail: "app" });
    expect(splitPath("app")).toEqual({ head: "", tail: "app" });
    expect(splitPath("/")).toEqual({ head: "/", tail: "" });
  });

  it("names where each kind lives", () => {
    expect(locationOf(row())).toEqual({ kind: "path", text: "~/code/acme-app" });
    expect(locationOf(row({ layout: "global", folder: null, displayPath: "~/.staple/workspaces/reading.db" }))).toEqual({ kind: "global", text: "No folder · kept by Staple" });
    expect(locationOf(row({ state: "absent", path: null, folder: null, displayPath: null, layout: null }))).toEqual({ kind: "none", text: "No folder on this computer yet" });
    // A page open from another device names the host.
    expect(locationOf(row({ state: "absent", path: null, folder: null, displayPath: null, layout: null }), "build-box").text).toBe("No folder on build-box yet");
  });

  it("says why a row needs attention, in words and a tone", () => {
    expect(attentionChip({ state: "missing" }, "this computer")).toEqual({ label: "Folder not found", tone: "warn" });
    expect(attentionChip({ state: "absent" }, "this computer")).toEqual({ label: "Not on this computer", tone: "neutral" });
    expect(attentionChip({ state: "absent" }, "build-box")).toEqual({ label: "Not on build-box", tone: "neutral" });
    expect(attentionChip({ state: "unreadable" }, "this computer")).toEqual({ label: "Cannot be opened", tone: "danger" });
    expect(attentionSentence({ state: "missing", problem: null })).toBe("The folder is not where it was. An unplugged drive looks the same, so nothing was removed.");
    // No device is named: the list does not record which one listed it.
    expect(attentionSentence({ state: "absent", problem: null })).toBe("Another computer's list has it. Clone or copy it here, then locate it.");
    expect(attentionSentence({ state: "unreadable", problem: "database disk image is malformed" })).toBe("database disk image is malformed");
  });

  it("words the Sync chip from the connection", () => {
    expect(syncChip(null)).toBeNull();
    expect(syncChip({ state: "disconnected", auto: false, members: null })).toEqual({ label: "Off", tone: "neutral" });
    expect(syncChip({ state: "automatic", auto: true, members: 1 })).toEqual({ label: "Automatic", tone: "ok" });
    expect(syncChip({ state: "manual", auto: false, members: null })).toEqual({ label: "Manual", tone: "ok" });
    expect(syncChip({ state: "automatic", auto: true, members: 3 })).toEqual({ label: "Shared · 3", tone: "ok" });
    expect(syncChip({ state: "auth_failed", auto: false, members: 3 })).toEqual({ label: "Sign in again", tone: "danger" });
    expect(syncChip({ state: "removed", auto: false, members: null })).toEqual({ label: "Removed", tone: "danger" });
  });

  it("says when it last moved, in the page's words", () => {
    expect(agoWords("2026-12-10T11:59:40.000Z", NOW)).toBe("Just now");
    expect(agoWords("2026-12-10T11:58:00.000Z", NOW)).toBe("2 min ago");
    expect(agoWords("2026-12-10T09:00:00.000Z", NOW)).toBe("3 hours ago");
    expect(agoWords(new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1, 9).toISOString(), NOW)).toBe("Yesterday");
    expect(agoWords(new Date(2026, 11, 6, 9).toISOString(), NOW)).toBe("Dec 6");
    expect(agoWords(new Date(2025, 11, 6, 9).toISOString(), NOW)).toBe("Dec 6, 2025");
    expect(agoWords("not a date", NOW)).toBeNull();
    expect(lastActivityWords(row({ lastActivity: null, addedAt: NOW.toISOString() }), NOW)).toBe("Added today");
    expect(lastActivityWords(row({ lastActivity: null, addedAt: new Date(2026, 11, 4, 9).toISOString() }), NOW)).toBe("Added Dec 4");
    expect(lastActivityWords(row({ state: "absent", lastActivity: null }), NOW)).toBeNull();
    // A folder that is gone did not "get added today".
    expect(lastActivityWords(row({ state: "missing", lastActivity: null, addedAt: NOW.toISOString() }), NOW)).toBeNull();
  });

  it("counts what waits on a person in each workspace, and whether some of it is new", () => {
    const waiting = waitingIn(
      [
        { workspace: "acme-app", key: "a" },
        { workspace: "acme-app", key: "b" },
        { workspace: "docs-site", key: "c" },
      ],
      new Set(["b"]),
    );
    expect(waiting.get("acme-app")).toEqual({ count: 2, fresh: true });
    expect(waiting.get("docs-site")).toEqual({ count: 1, fresh: false });
    expect(waiting.get("pinecone")).toBeUndefined();
  });
});

describe("a row's menu", () => {
  it("offers the verbs of a row on this computer, with Remove from list last after a hairline", () => {
    const menu = rowMenu(row());
    expect(menu.map((item) => item.label)).toEqual(["Open", "Open in new tab", "Copy path", "Sync settings…", "Remove from list…"]);
    expect(menu.at(-1)).toMatchObject({ action: "remove", separated: true, destructive: true });
  });

  it("offers Locate for a row whose folder is not here, and no Copy path without one", () => {
    expect(rowMenu(row({ state: "missing" })).map((item) => item.action)).toEqual(["locate", "copy-path", "remove"]);
    expect(rowMenu(row({ state: "absent", displayPath: null, path: null, folder: null, layout: null })).map((item) => item.action)).toEqual(["locate", "remove"]);
    expect(rowMenu(row({ state: "unreadable" })).map((item) => item.action)).toEqual(["copy-details", "copy-path", "remove"]);
    expect(rowMenu(row({ layout: "global", folder: null })).map((item) => item.action)).toEqual(["open", "open-tab", "sync", "remove"]);
  });
});

describe("the removal confirmation", () => {
  it("says it unregisters and keeps the folder and its tasks", () => {
    expect(removalWords(row({ slug: "pinecone", tasks: 131 }), { connected: false, crossLinks: 0 })).toEqual({
      question: "Remove pinecone from your list?",
      detail: "Its folder and its 131 tasks stay where they are, and you can add it again.",
      blocked: false,
    });
    expect(removalWords(row({ tasks: 1 }), { connected: false, crossLinks: 0 }).detail).toContain("Its folder and its 1 task stay where they are");
    expect(removalWords(row({ state: "missing" }), { connected: false, crossLinks: 0 }).detail).toBe("Nothing is deleted, and you can add it again.");
    expect(removalWords(row({ tasks: 0 }), { connected: false, crossLinks: 0 }).detail).toBe("Its folder stays where it is, and you can add it again.");
    // A workspace without a folder has no folder to keep.
    expect(removalWords(row({ layout: "global", folder: null, tasks: 4 }), { connected: false, crossLinks: 0 }).detail).toBe("Its 4 tasks stay where Staple keeps them, and you can add it again.");
    expect(removalWords(row({ layout: "global", folder: null, tasks: 0 }), { connected: false, crossLinks: 0 }).detail).toBe("It stays where Staple keeps it, and you can add it again.");
  });

  it("says when links to other workspaces go with it", () => {
    expect(removalWords(row(), { connected: false, crossLinks: 2 }).detail).toContain("2 links to other workspaces name it, and go with it.");
    expect(removalWords(row(), { connected: false, crossLinks: 1 }).detail).toContain("1 link to another workspace names it, and goes with it.");
  });

  it("refuses while it still syncs from here, and says where to disconnect", () => {
    const words = removalWords(row({ slug: "pinecone" }), { connected: true, crossLinks: 0 });
    expect(words.blocked).toBe(true);
    expect(words.detail).toContain("Disconnect it in its sync settings first");
  });
});

describe("the keyboard", () => {
  it("moves through the rows, wrapping, and jumps to either end", () => {
    expect(rovingStep(0, 3, "ArrowDown")).toBe(1);
    expect(rovingStep(2, 3, "ArrowDown")).toBe(0);
    expect(rovingStep(0, 3, "ArrowUp")).toBe(2);
    expect(rovingStep(-1, 3, "ArrowDown")).toBe(0);
    expect(rovingStep(1, 3, "Home")).toBe(0);
    expect(rovingStep(1, 3, "End")).toBe(2);
    expect(rovingStep(1, 3, "Enter")).toBeNull();
    expect(rovingStep(0, 0, "ArrowDown")).toBeNull();
  });
});

describe("the first run", () => {
  it("names the computer the folder lives on", () => {
    expect(onboardingSentence({ name: "build-box", remote: true })).toBe(
      "A workspace keeps one project's tasks in a small database inside the project's folder. Staple is running on build-box, so that is where the folder lives.",
    );
    expect(onboardingSentence({ name: "", remote: false })).toContain("on the computer that runs Staple");
  });

  it("offers the three quieter ways in, in order", () => {
    expect(ONBOARDING_ROWS.map((way) => [way.title, way.request.mode])).toEqual([
      ["Create one without a folder", "global"],
      ["Find workspaces in a folder", "find"],
      ["Join from a link", "link"],
    ]);
  });

  it("is where a page for every workspace opens while the list is empty, and only then", () => {
    expect(startupView({ mode: "hub", workspaces: [] })).toBe("workspaces");
    expect(startupView({ mode: "hub", workspaces: [{ slug: "acme-app", prefix: "ACM" }] })).toBeNull();
    expect(startupView({ mode: "workspace", workspaces: [] })).toBeNull();
  });
});

describe("Join from a link", () => {
  it("reads a share link as the address would, and refuses anything else", () => {
    expect(shareLinkOf("  https://sync.example/join/abc123?n=acme-app ")).toEqual({ link: "https://sync.example/join/abc123?n=acme-app", name: "acme-app" });
    expect(shareLinkOf("https://sync.example/settings")).toBeNull();
    expect(shareLinkOf("not a url")).toBeNull();
    expect(shareLinkOf("")).toBeNull();
  });

  it("has its own title and no terminal command", () => {
    const copy = workspaceDialogCopy({ mode: "link" }, null);
    expect(copy.title).toBe("Join from a link");
    expect(copy.steps).toEqual([]);
  });
});
