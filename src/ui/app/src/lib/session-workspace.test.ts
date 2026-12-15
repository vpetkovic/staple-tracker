/**
 * "Which workspace?" — All workspaces is its own state, and a workspace-only action asks
 * with a remembered default rather than silently using the first workspace.
 */
import { describe, expect, it } from "vitest";
import { currentWorkspace, isAllWorkspaces, scopeName, type WorkspaceScope } from "./session";
import {
  LAST_WORKSPACE_KEY,
  TARGET_WORKSPACE_KEY,
  addFolderFromSearch,
  asksForWorkspace,
  defaultTargetWorkspace,
  loadLastWorkspace,
  loadRememberedWorkspace,
  parseStartupWorkspace,
  rememberLastWorkspace,
  rememberWorkspace,
  resolveStartupWorkspace,
  startupView,
  startupWorkspaceValue,
  withoutAddFolder,
} from "./session-workspace";

const WORKSPACES = [
  { slug: "aardvark", prefix: "AAR" },
  { slug: "staple", prefix: "STA" },
  { slug: "pinecone", prefix: "PIN" },
];
const hub = (ws: string): WorkspaceScope => ({ mode: "hub", ws, workspaces: WORKSPACES });
const single: WorkspaceScope = { mode: "workspace", ws: "", workspaces: [{ slug: "staple", prefix: "STA" }] };

function memory(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  };
}

describe("All workspaces is its own state", () => {
  it("is All only in a hub with nothing selected", () => {
    expect(isAllWorkspaces(hub(""))).toBe(true);
    expect(isAllWorkspaces(hub("staple"))).toBe(false);
    expect(isAllWorkspaces(single)).toBe(false);
  });

  it("has no current workspace — not the first one", () => {
    expect(currentWorkspace(hub(""))).toBeNull();
    expect(currentWorkspace(hub("pinecone"))?.slug).toBe("pinecone");
    // Single-workspace mode: the one workspace IS current.
    expect(currentWorkspace(single)?.slug).toBe("staple");
  });

  it("is named All workspaces wherever the scope is said", () => {
    expect(scopeName(hub(""))).toBe("All workspaces");
    expect(scopeName(hub("pinecone"))).toBe("pinecone");
    expect(scopeName(single)).toBe("staple");
    expect(scopeName(hub(""))).not.toBe("aardvark");
  });
});

describe("the default answer to 'which workspace?'", () => {
  it("is the page's workspace when it is on one", () => {
    expect(defaultTargetWorkspace(hub("pinecone"), "staple")).toBe("pinecone");
    expect(defaultTargetWorkspace(single, "")).toBe("staple");
  });

  it("on All workspaces is the remembered choice, when it is still registered", () => {
    expect(defaultTargetWorkspace(hub(""), "staple")).toBe("staple");
    expect(defaultTargetWorkspace(hub(""), "gone-since")).toBe("");
  });

  it("on All workspaces with nothing remembered is NOTHING — the form asks — never the first", () => {
    expect(defaultTargetWorkspace(hub(""), "")).toBe("");
    expect(defaultTargetWorkspace(hub(""), "")).not.toBe("aardvark");
  });

  it("is the only workspace of a one-workspace hub", () => {
    expect(defaultTargetWorkspace({ mode: "hub", ws: "", workspaces: [WORKSPACES[1]!] }, "")).toBe("staple");
  });

  it("is asked only when there is a choice to make", () => {
    expect(asksForWorkspace(hub(""))).toBe(true);
    expect(asksForWorkspace(hub("staple"))).toBe(true);
    expect(asksForWorkspace(single)).toBe(false);
    expect(asksForWorkspace({ mode: "hub", ws: "", workspaces: [WORKSPACES[0]!] })).toBe(false);
  });
});

describe("the remembered choice", () => {
  it("is written by a choice and read back, and a blank is never stored", () => {
    const store = memory();
    expect(loadRememberedWorkspace(store)).toBe("");
    rememberWorkspace("pinecone", store);
    expect(store.getItem(TARGET_WORKSPACE_KEY)).toBe("pinecone");
    rememberWorkspace("", store);
    expect(loadRememberedWorkspace(store)).toBe("pinecone");
  });

  it("survives a storage that throws, as nothing remembered", () => {
    const broken = { getItem: () => { throw new Error("private mode"); }, setItem: () => { throw new Error("private mode"); } };
    expect(loadRememberedWorkspace(broken)).toBe("");
    expect(() => rememberWorkspace("staple", broken)).not.toThrow();
  });
});

describe("the last visited workspace scope", () => {
  it("distinguishes never-recorded, All workspaces, and a specific workspace (even one named 'all')", () => {
    const store = memory();
    expect(loadLastWorkspace(store)).toBeNull();

    rememberLastWorkspace("staple", store);
    expect(store.getItem(LAST_WORKSPACE_KEY)).toBe("workspace:staple");
    expect(loadLastWorkspace(store)).toBe("staple");

    rememberLastWorkspace("", store);
    expect(store.getItem(LAST_WORKSPACE_KEY)).toBe("all");
    expect(loadLastWorkspace(store)).toBe("");

    rememberLastWorkspace("all", store);
    expect(store.getItem(LAST_WORKSPACE_KEY)).toBe("workspace:all");
    expect(loadLastWorkspace(store)).toBe("all");
  });

  it("ignores malformed or unreadable storage safely", () => {
    const store = memory();
    store.setItem(LAST_WORKSPACE_KEY, "garbage");
    expect(loadLastWorkspace(store)).toBeNull();
    store.setItem(LAST_WORKSPACE_KEY, "workspace:");
    expect(loadLastWorkspace(store)).toBeNull();

    const broken = { getItem: () => { throw new Error("private mode"); }, setItem: () => { throw new Error("private mode"); } };
    expect(loadLastWorkspace(broken)).toBeNull();
    expect(() => rememberLastWorkspace("staple", broken)).not.toThrow();
  });
});

describe("resolving the startup workspace on fresh open", () => {
  it("parses startup workspace preferences safely", () => {
    expect(parseStartupWorkspace("last")).toEqual({ kind: "last" });
    expect(parseStartupWorkspace("all")).toEqual({ kind: "all" });
    expect(parseStartupWorkspace(startupWorkspaceValue("staple"))).toEqual({ kind: "workspace", slug: "staple" });
    expect(parseStartupWorkspace("workspace:")).toEqual({ kind: "last" });
    expect(parseStartupWorkspace(undefined)).toEqual({ kind: "last" });
    expect(parseStartupWorkspace("unexpected")).toEqual({ kind: "last" });
  });

  it("always returns '' in single-workspace mode", () => {
    expect(
      resolveStartupWorkspace({
        mode: "workspace",
        workspaces: [{ slug: "staple", prefix: "STA" }],
        preference: "workspace:staple",
        lastWorkspace: "staple",
        rememberedWorkspace: "staple",
      }),
    ).toBe("");
  });

  it("under 'last' (default), opens the last used workspace or All workspaces", () => {
    expect(
      resolveStartupWorkspace({ mode: "hub", workspaces: WORKSPACES, preference: "last", lastWorkspace: "pinecone" }),
    ).toBe("pinecone");
    expect(
      resolveStartupWorkspace({ mode: "hub", workspaces: WORKSPACES, preference: "last", lastWorkspace: "", rememberedWorkspace: "pinecone" }),
    ).toBe("");
    // Legacy migration: no LAST_WORKSPACE_KEY yet, falls back to TARGET_WORKSPACE_KEY when registered.
    expect(
      resolveStartupWorkspace({ mode: "hub", workspaces: WORKSPACES, preference: "last", lastWorkspace: null, rememberedWorkspace: "staple" }),
    ).toBe("staple");
    // Unregistered last workspace or fresh browser falls back to All workspaces.
    expect(
      resolveStartupWorkspace({ mode: "hub", workspaces: WORKSPACES, preference: "last", lastWorkspace: "deleted" }),
    ).toBe("");
    expect(
      resolveStartupWorkspace({ mode: "hub", workspaces: WORKSPACES, preference: "last", lastWorkspace: null, rememberedWorkspace: "" }),
    ).toBe("");
  });

  it("under 'all', always opens All workspaces regardless of last used workspace", () => {
    expect(
      resolveStartupWorkspace({ mode: "hub", workspaces: WORKSPACES, preference: "all", lastWorkspace: "staple", rememberedWorkspace: "staple" }),
    ).toBe("");
  });

  it("under 'workspace:<slug>', opens that workspace when registered and falls back to All when absent", () => {
    expect(
      resolveStartupWorkspace({
        mode: "hub",
        workspaces: WORKSPACES,
        preference: "workspace:pinecone",
        lastWorkspace: "staple",
      }),
    ).toBe("pinecone");
    expect(
      resolveStartupWorkspace({
        mode: "hub",
        workspaces: WORKSPACES,
        preference: "workspace:gone",
        lastWorkspace: "staple",
      }),
    ).toBe("");
    // A workspace literally named "all" is unambiguous under workspace:all.
    expect(
      resolveStartupWorkspace({
        mode: "hub",
        workspaces: [{ slug: "all", prefix: "ALL" }],
        preference: "workspace:all",
        lastWorkspace: "",
      }),
    ).toBe("all");
  });
});

describe("?add=<folder>, the folder bare staple was started in", () => {
  it("reads the folder from the address, and only a path from / or ~", () => {
    expect(addFolderFromSearch("?add=%2Fsrv%2Fcode%2Facme-notes")).toBe("/srv/code/acme-notes");
    expect(addFolderFromSearch("?token=t&add=/srv/code/acme%20notes")).toBe("/srv/code/acme notes");
    expect(addFolderFromSearch("?add=~/code/acme-notes")).toBe("~/code/acme-notes");
    expect(addFolderFromSearch("?add=%20/srv/code%20")).toBe("/srv/code");
    expect(addFolderFromSearch("?add=code/acme-notes")).toBeNull();
    expect(addFolderFromSearch("?add=")).toBeNull();
    expect(addFolderFromSearch("?ws=staple")).toBeNull();
    expect(addFolderFromSearch("")).toBeNull();
  });

  it("takes add out of the address and keeps everything else", () => {
    expect(withoutAddFolder("http://localhost:4400/?add=%2Fsrv%2Fcode&token=t#top")).toBe("/?token=t#top");
    expect(withoutAddFolder("http://localhost:4400/?token=t&add=%2Fsrv%2Fcode&view=workspaces")).toBe("/?token=t&view=workspaces");
    expect(withoutAddFolder("http://localhost:4400/?add=%2Fsrv%2Fcode")).toBe("/");
  });

  it("opens a page for every workspace on Workspaces, whatever the list holds, and never a page for one", () => {
    expect(startupView({ mode: "hub", workspaces: WORKSPACES, adding: true })).toBe("workspaces");
    expect(startupView({ mode: "hub", workspaces: [], adding: true })).toBe("workspaces");
    expect(startupView({ mode: "hub", workspaces: WORKSPACES, adding: false })).toBeNull();
    expect(startupView({ mode: "workspace", workspaces: [], adding: true })).toBeNull();
  });
});
