/**
 * Saved filters — lib/saved-filters.ts. A filter is saved as the page's own address and opened
 * by reading that address back, so the properties pinned here are the round trip (what was on
 * screen is what comes back) and the list rules (a name is used once; rename and delete find
 * the filter by name whatever its case).
 */
import { describe, expect, it } from "vitest";
import { savedFiltersProblem } from "../../../../core/saved-filters";
import { applyFilters, emptyFilters, type FilterState } from "./filters";
import { deleteFilter, pageAddress, readPageAddress, renameFilter, saveFilter, savedFiltersOf, savedFiltersOps, type SavedFilter } from "./saved-filters";
import { withShellState } from "./session-url";
import type { IssueRow } from "./types";

const filters = (over: Partial<FilterState> = {}): FilterState => ({ ...emptyFilters(), ...over });

/** The two filters the work names: tasks in review, and claims gone silent. */
const IN_REVIEW = filters({ dims: { status: ["in_review"] } });
const SILENT_CLAIMS = filters({ dims: { claim: ["stale"] } });

function row(identifier: string, status: string, claim: IssueRow["claim"] = null, checkoutAgent: string | null = null): IssueRow {
  return {
    workspace: "staple",
    claim,
    issue: { identifier, title: identifier, status, labels: [], assignee: null, checkoutAgent, kind: "task", priority: "medium", parentId: null } as unknown as IssueRow["issue"],
  } as IssueRow;
}

describe("the address of a page", () => {
  it("is the query string the page itself writes for that view, filters and search, with no workspace", () => {
    const page = filters({ dims: { status: ["in_review", "in_progress"], label: ["a,b"] }, text: "login flow", showDone: true });
    const address = pageAddress("graph", page);
    // Exactly what the shell writes for the same page in workspace `staple`, less the workspace.
    const shell = new URL(withShellState("http://127.0.0.1:4400/", { ws: "staple", view: "graph", filters: page, focus: null, run: null }));
    shell.searchParams.delete("ws");
    expect(address).toBe(shell.search);
    expect(address).not.toContain("ws=");
  });

  it("round-trips the view, every dimension, the search and done", () => {
    const page = filters({ dims: { status: ["in_review"], priority: ["high", "critical"], assignee: ["~unassigned"] }, text: "a & b = c", showDone: true });
    expect(readPageAddress(pageAddress("queue", page))).toEqual({ view: "queue", filters: page });
  });

  it("reads nothing from an address that names no view this build has", () => {
    expect(readPageAddress("?view=nowhere&status=todo")).toBeNull();
    expect(readPageAddress("?status=todo")).toBeNull();
  });

  it("is an address the workspace setting accepts", () => {
    expect(savedFiltersProblem([{ name: "In review", address: pageAddress("tree", IN_REVIEW) }])).toBeNull();
  });
});

describe("In review and Silent claims, saved and opened", () => {
  it("each saves under its name and opens to the same view and filter", () => {
    let list: SavedFilter[] = [];
    for (const [name, view, page] of [
      ["In review", "tree", IN_REVIEW],
      ["Silent claims", "tree", SILENT_CLAIMS],
    ] as const) {
      const saved = saveFilter(list, name, pageAddress(view, page));
      expect(saved.ok).toBe(true);
      if (saved.ok) list = saved.list;
    }
    expect(list.map((entry) => entry.name)).toEqual(["In review", "Silent claims"]);
    expect(list[0]!.address).toBe("?view=tasks&status=in_review");
    expect(list[1]!.address).toBe("?view=tasks&claim=stale");
    expect(readPageAddress(list[0]!.address)).toEqual({ view: "tree", filters: IN_REVIEW });
    expect(readPageAddress(list[1]!.address)).toEqual({ view: "tree", filters: SILENT_CLAIMS });
  });

  it("the restored filters select the rows the saved ones did", () => {
    const stale = { heldBy: "agent-a", scope: "local", checkoutAt: "2026-01-01T00:00:00.000Z", lastActivityAt: "2026-01-01T00:00:00.000Z", idleSeconds: 99_999, heldSeconds: 99_999, stale: true } as unknown as IssueRow["claim"];
    const rows = [row("APP-1", "in_review"), row("APP-2", "todo"), row("APP-3", "in_progress", stale, "agent-a")];
    const ids = (page: FilterState) => applyFilters(rows, page).map((entry) => entry.issue.identifier);
    expect(ids(readPageAddress(pageAddress("tree", IN_REVIEW))!.filters)).toEqual(ids(IN_REVIEW));
    expect(ids(IN_REVIEW)).toEqual(["APP-1"]);
    expect(ids(readPageAddress(pageAddress("tree", SILENT_CLAIMS))!.filters)).toEqual(ids(SILENT_CLAIMS));
    expect(ids(SILENT_CLAIMS)).toEqual(["APP-3"]);
  });

  it("opening one puts the saved address in the address bar, in the workspace it was saved in", () => {
    const address = pageAddress("tree", IN_REVIEW);
    const opened = readPageAddress(address)!;
    // What the page writes once it is on the opened view with the opened filters.
    const written = withShellState("http://127.0.0.1:4400/?view=graph&label=zzz", { ws: "staple", ...opened, focus: null, run: null });
    expect(new URL(written).search).toBe(`?ws=staple&${address.slice(1)}`);
  });
});

describe("saving", () => {
  const list: SavedFilter[] = [{ name: "In review", address: "?view=tasks&status=in_review" }];

  it("refuses a name another filter has, whatever its case or padding", () => {
    for (const name of ["In review", "in REVIEW", "  In review "]) {
      const result = saveFilter(list, name, "?view=tasks");
      expect(result).toEqual({ ok: false, problem: expect.stringContaining("“In review” is already a saved filter") });
    }
  });

  it("refuses an empty name and trims the one it keeps", () => {
    expect(saveFilter(list, "   ", "?view=tasks")).toEqual({ ok: false, problem: "a saved filter needs a name" });
    expect(saveFilter(list, "  Mine  ", "?view=tasks")).toEqual({ ok: true, list: [...list, { name: "Mine", address: "?view=tasks" }] });
  });

  it("refuses an address with no view", () => {
    expect(saveFilter(list, "Mine", "?status=todo")).toEqual({ ok: false, problem: expect.stringContaining("view") });
  });
});

describe("renaming and deleting", () => {
  const list: SavedFilter[] = [
    { name: "In review", address: "?view=tasks&status=in_review" },
    { name: "Silent claims", address: "?view=tasks&claim=stale" },
  ];

  it("renames in place and keeps the address", () => {
    expect(renameFilter(list, "in review", "Waiting on me")).toEqual({
      ok: true,
      list: [{ name: "Waiting on me", address: "?view=tasks&status=in_review" }, list[1]],
    });
  });

  it("allows a change of case to the same filter, and refuses another filter's name", () => {
    expect(renameFilter(list, "In review", "IN REVIEW")).toEqual({ ok: true, list: [{ ...list[0], name: "IN REVIEW" }, list[1]] });
    expect(renameFilter(list, "In review", "silent claims")).toEqual({ ok: false, problem: expect.stringContaining("“Silent claims” is already a saved filter") });
  });

  it("refuses a rename of a filter that is not there, or to an empty name", () => {
    expect(renameFilter(list, "Gone", "Other").ok).toBe(false);
    expect(renameFilter(list, "In review", " ").ok).toBe(false);
  });

  it("deletes by name and leaves the rest", () => {
    expect(deleteFilter(list, "SILENT CLAIMS")).toEqual({ ok: true, list: [list[0]] });
    expect(deleteFilter(list, "Gone").ok).toBe(false);
  });
});

describe("reading the setting", () => {
  it("keeps the entries it can read and drops the rest", () => {
    expect(savedFiltersOf([{ name: "A", address: "?view=tasks" }, { name: 3 }, null, "x"])).toEqual([{ name: "A", address: "?view=tasks" }]);
    expect(savedFiltersOf(undefined)).toEqual([]);
  });
});

describe("the write", () => {
  it("expects the list as it was read, then sets the new one", () => {
    const read = [{ name: "In review", address: "?view=tasks&status=in_review" }];
    const next = [...read, { name: "Mine", address: "?view=graph" }];
    expect(savedFiltersOps(read, next)).toEqual([
      { op: "expect", key: "filters.saved", value: read },
      { op: "set", key: "filters.saved", value: next },
    ]);
  });
});

describe("names", () => {
  it("are one name in either Unicode spelling", () => {
    const list: SavedFilter[] = [{ name: "\u00C5se", address: "?view=tasks" }];
    expect(saveFilter(list, "A\u030Ase", "?view=graph").ok).toBe(false);
  });

  it("need something visible", () => {
    expect(saveFilter([], "\u200b", "?view=tasks")).toEqual({ ok: false, problem: "a saved filter needs a name" });
  });
});
