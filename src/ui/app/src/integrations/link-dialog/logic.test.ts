import { describe, expect, it } from "vitest";
import type { Issue } from "@/lib/types";
import type { MappingTarget, MixedResults, SearchHit } from "../model";
import {
  answerFor,
  arrangeResults,
  compareKeys,
  connectionFor,
  countHits,
  descriptionFloor,
  defaultResults,
  filteredEmpty,
  filterTriggerName,
  sortTriggerName,
  sortTriggerText,
  statusChoice,
  statusOptions,
  trailingNumber,
  createLatest,
  failureLine,
  freshnessLine,
  groupResults,
  keepSelection,
  linkTag,
  moveSelection,
  outsideScopeTarget,
  queryKind,
  scopeLabel,
  scopeFromMapping,
  scopeNote,
  searchKinds,
  sourceName,
} from "./logic";

const repo: MappingTarget = {
  key: "github.com/42", providerId: "github", host: "github.com", scopeId: "host", kind: "repository",
  containerId: "42", name: "vpetkovic/staple-tracker", url: null, connectionId: "gh",
};
const team: MappingTarget = {
  key: "linear.app/org/team", providerId: "linear", host: "linear.app", scopeId: "org", kind: "team",
  containerId: "team", name: "Engineering", url: null, connectionId: "lin",
};

function hit(id: string, over: { kind?: "issue" | "pull_request"; key?: string; title?: string; fetchedAt?: string; associations?: Issue[]; containerId?: string } = {}): SearchHit {
  const kind = over.kind ?? "issue";
  return {
    item: {
      ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: over.containerId ?? "42", id, kind },
      key: over.key ?? `vpetkovic/staple-tracker#${id}`,
      url: `https://github.com/vpetkovic/staple-tracker/issues/${id}`,
      title: over.title ?? `Item ${id}`,
      body: null,
      status: { id: "open", name: "open" },
      fetchedAt: over.fetchedAt ?? "2026-11-24T10:00:00Z",
    },
    associations: over.associations ?? [],
  };
}
const issue = (id: string, identifier: string) => ({ id, identifier, title: `Task ${identifier}` }) as Issue;

describe("what the field sends", () => {
  it("resolves a pasted https link and searches anything else", () => {
    expect(queryKind("https://github.com/o/r/issues/1")).toBe("preview");
    expect(queryKind("  HTTPS://github.com/o/r/pull/2 ")).toBe("preview");
    expect(queryKind("http://github.com/o/r/issues/1")).toBe("search");
    expect(queryKind("integration")).toBe("search");
    expect(queryKind("")).toBe("search");
  });

  it("asks for both kinds under All and drops pull requests for a Linear source", () => {
    expect(searchKinds("all", null, [repo, team])).toEqual(["issue", "pull_request"]);
    expect(searchKinds("pull_request", null, [repo])).toEqual(["pull_request"]);
    expect(searchKinds("all", team.key, [repo, team])).toEqual(["issue"]);
    expect(searchKinds("all", repo.key, [repo, team])).toEqual(["issue", "pull_request"]);
  });
});

describe("out-of-order answers", () => {
  it("ignores an answer for an older input", () => {
    const latest = createLatest();
    const first = latest.next();
    const second = latest.next();
    expect(latest.isLatest(first)).toBe(false);
    expect(latest.isLatest(second)).toBe(true);
  });
});

describe("default issue and pull request lists", () => {
  const other = { ...repo, key: "other", containerId: "99" };
  const saved = hit("18", { kind: "pull_request" });
  const offline = hit("19", { kind: "pull_request", containerId: "99" });
  const answer: MixedResults = {
    scope: { mode: "workspace", workspaces: ["alpha"], targets: [repo, other] },
    local: [], cached: [saved, offline], remote: [], failures: [], nextCursor: null, execution: "local",
  };

  it("respects an empty provider page and retains history on a cache-only machine", () => {
    expect(defaultResults(answer).cached).toEqual([]);
    expect(defaultResults({ ...answer, execution: "cached_only" }).cached).toEqual([saved, offline]);
  });

  it("uses saved project membership when a Linear project fails", () => {
    const project = { ...team, kind: "project" as const, key: "project", containerId: "p1" };
    const issue = hit("21");
    const ref = { ...issue.item.ref, providerId: team.providerId, host: team.host, scopeId: team.scopeId, containerId: team.containerId };
    const matching = { ...issue, item: { ...issue.item, ref, projectId: "p1" } };
    const result = defaultResults({
      ...answer,
      scope: { ...answer.scope, targets: [project] },
      cached: [matching, { ...issue, item: { ...issue.item, ref, projectId: "p2" } }],
      failures: [{ targetKeys: [project.key], connectionId: "lin", state: "offline", message: "Offline" }],
    });
    expect(result.cached).toEqual([matching]);
  });

  it("falls back only for the failed repository, even on the same host and connection", () => {
    const result = defaultResults({
      // A saved PR from an unmapped repository must not leak into this fallback.
      ...answer,
      cached: [...answer.cached, hit("20", { kind: "pull_request", containerId: "100" })],
      failures: [{ targetKeys: [other.key], connectionId: "gh", state: "not_found", message: "Unavailable" }],
    });
    expect(result.cached).toEqual([offline]);
  });
});

describe("merging and grouping", () => {
  it("merges the two kinds' answers into one list", () => {
    const issues = { cached: [], remote: [{ ...hit("1"), targetKey: repo.key }] };
    const pulls = { cached: [], remote: [{ ...hit("2", { kind: "pull_request" }), targetKey: repo.key }] };
    const groups = groupResults([issues, pulls], [repo]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.hits.map((h) => h.item.key)).toEqual(["vpetkovic/staple-tracker#1", "vpetkovic/staple-tracker#2"]);
  });

  it("shows a saved copy and a live read of the same item once, the live one winning", () => {
    const saved = hit("1", { title: "Old title" });
    const live = { ...hit("1", { title: "New title" }), targetKey: repo.key };
    const groups = groupResults([{ cached: [saved], remote: [live] }], [repo]);
    expect(groups.flatMap((g) => g.hits).map((h) => ("title" in h.item ? h.item.title : null))).toEqual(["New title"]);
  });

  it("groups live hits under their target's name and saved-only hits under their repository or team key", () => {
    const linearSaved: SearchHit = {
      item: { ref: { providerId: "linear", host: "linear.app", scopeId: "org", containerId: "t2", id: "x", kind: "issue" }, key: "OPS-4", url: "https://linear.app/o/issue/OPS-4" },
      associations: [],
    };
    const groups = groupResults(
      [{ cached: [hit("9", { key: "other/repo#9", containerId: "77" }), linearSaved], remote: [{ ...hit("1", { key: "old-owner/old-name#1" }), targetKey: repo.key }, { ...hit("3", { key: "old-owner/old-name#3" }), targetKey: repo.key }] }],
      [repo],
    );
    expect(groups.map((g) => [g.label, g.providerId, g.hits.length])).toEqual([
      ["vpetkovic/staple-tracker", "github", 2],
      ["other/repo", "github", 1],
      ["OPS", "linear", 1],
    ]);
    expect(groups[0]!.hits.map((h) => h.item.key)).toEqual(["old-owner/old-name#1", "old-owner/old-name#3"]);
  });
  it("puts a saved ClickUp copy under the mapped space or list it sat in, and names other saved copies by workspace", () => {
    const space: MappingTarget = { key: "app.clickup.com/1/space/10", providerId: "clickup", host: "app.clickup.com", scopeId: "1", kind: "space", containerId: "10", name: "Engineering", url: null, connectionId: "cu" };
    const list: MappingTarget = { key: "app.clickup.com/1/list/20", providerId: "clickup", host: "app.clickup.com", scopeId: "1", kind: "list", containerId: "20", name: "Engineering / Sprint 12", url: null, connectionId: "cu" };
    const saved = (id: string, scopeId: string, spaceId?: string, listIds?: string[]): SearchHit => ({
      item: { ref: { providerId: "clickup", host: "app.clickup.com", scopeId, containerId: scopeId, id, kind: "issue" }, key: id, url: `https://app.clickup.com/t/${id}`,
        title: `Task ${id}`, body: null, status: null, fetchedAt: null, createdAt: "", updatedAt: "", contextShared: false, id: `r${id}`, spaceId, listIds } as SearchHit["item"],
      associations: [],
    });
    const groups = groupResults(
      [{ cached: [saved("86a", "1", "10", ["99"]), saved("86b", "1", "11", ["20"]), saved("86c", "1", "11", ["21"]), saved("86d", "2", "30", ["31"]), saved("86e", "3")], remote: [] }],
      [space, list],
      new Map([["clickup:1", "Acme"], ["clickup:2", "Side project"]]),
    );
    expect(groups.map((g) => [g.label, g.hits.map((h) => h.item.key)])).toEqual([
      ["Engineering", ["86a"]],
      ["Engineering / Sprint 12", ["86b"]],
      ["Acme", ["86c"]],
      ["Side project", ["86d"]],
      ["ClickUp", ["86e"]],
    ]);
    // Without names, two workspaces' saved copies still stay apart.
    expect(groupResults([{ cached: [saved("86d", "2"), saved("86e", "3")], remote: [] }], []).map((g) => g.hits.length)).toEqual([1, 1]);
  });
  it("puts a saved monday.com copy under the mapped board it sat on, and names other saved copies by account", () => {
    const board: MappingTarget = { key: "acme.monday.com/9/board/18", providerId: "monday", host: "acme.monday.com", scopeId: "9", kind: "board", containerId: "18", name: "Engineering / Roadmap", url: null, connectionId: "md" };
    const saved = (id: string, boardId?: string): SearchHit => ({
      item: { ref: { providerId: "monday", host: "acme.monday.com", scopeId: "9", containerId: "9", id, kind: "issue" }, key: id, url: `https://acme.monday.com/boards/${boardId ?? 1}/pulses/${id}`,
        title: `Item ${id}`, body: null, status: null, fetchedAt: null, createdAt: "", updatedAt: "", contextShared: false, id: `r${id}`, boardId } as SearchHit["item"],
      associations: [],
    });
    const groups = groupResults([{ cached: [saved("1900000001", "18"), saved("1900000002", "19"), saved("1900000003")], remote: [] }], [board], new Map([["monday:9", "Acme"]]));
    expect(groups.map((g) => [g.label, g.hits.map((h) => h.item.key)])).toEqual([
      ["Engineering / Roadmap", ["1900000001"]],
      ["Acme", ["1900000002", "1900000003"]],
    ]);
  });
  it("puts a saved Jira copy under the mapped project it sat in, whatever its key now says", () => {
    const project: MappingTarget = { key: "acme.atlassian.net/cloud/project/10001", providerId: "jira", host: "acme.atlassian.net", scopeId: "cloud", kind: "project", containerId: "10001", name: "ENG · Engineering", url: null, connectionId: "jira" };
    const saved = (id: string, key: string, projectId?: string): SearchHit => ({
      item: { ref: { providerId: "jira", host: "acme.atlassian.net", scopeId: "cloud", containerId: "cloud", id, kind: "issue" }, key, url: `https://acme.atlassian.net/browse/${key}`,
        title: `Issue ${key}`, body: null, status: null, fetchedAt: null, createdAt: "", updatedAt: "", contextShared: false, id: `r${id}`, projectId } as SearchHit["item"],
      associations: [],
    });
    const groups = groupResults([{ cached: [saved("1", "ENG-1", "10001"), saved("2", "OPS-2", "10002")], remote: [] }], [project]);
    expect(groups.map((g) => [g.label, g.hits.map((h) => h.item.key)])).toEqual([
      ["ENG · Engineering", ["ENG-1"]],
      ["OPS", ["OPS-2"]],
    ]);
  });
  it("puts a saved-only hit from a mapped repository under that repository's heading, after the live ones", () => {
    const groups = groupResults([{ cached: [hit("7")], remote: [{ ...hit("1"), targetKey: repo.key }] }], [repo]);
    expect(groups.map((g) => [g.label, g.hits.map((h) => h.item.key)])).toEqual([
      ["vpetkovic/staple-tracker", ["vpetkovic/staple-tracker#1", "vpetkovic/staple-tracker#7"]],
    ]);
  });
});

describe("the tag at the end of a row", () => {
  it("says Linked here for the target task", () => {
    expect(linkTag([issue("t", "INT-2")], "t", true)).toEqual({ kind: "here" });
  });
  it("names one other task, or counts several", () => {
    expect(linkTag([issue("o", "INT-3")], "t", false)).toEqual({ kind: "elsewhere", label: "Linked to INT-3" });
    expect(linkTag([issue("o", "INT-3"), issue("p", "INT-4")], "t", false)).toEqual({ kind: "elsewhere", label: "Linked to 2 tasks" });
    expect(linkTag([issue("o", "INT-3"), issue("t", "INT-2")], "t", false)).toEqual({ kind: "elsewhere", label: "Linked to INT-3" });
  });
  it("is empty when linked nowhere", () => {
    expect(linkTag([], "t", false)).toBeNull();
    expect(linkTag([], null, false)).toBeNull();
  });
});

describe("the scope control's label", () => {
  it("names the workspace and counts its sources", () => {
    expect(scopeLabel({ mode: "workspace", targets: [repo, team] }, "staple")).toBe("staple · 2 sources");
    expect(scopeLabel({ mode: "workspace", targets: [repo] }, "staple")).toBe("staple · 1 source");
  });
  it("says Everything mapped when the workspace has none of its own", () => {
    expect(scopeLabel({ mode: "configured", targets: [repo, team] }, "staple")).toBe("Everything mapped · 2 sources");
    expect(scopeLabel({ mode: "configured", targets: [repo] }, "staple")).toBe("Everything mapped · 1 source");
  });
  it("says All workspaces across every workspace", () => {
    expect(scopeLabel({ mode: "all", targets: [repo, team] }, "")).toBe("All workspaces · 2 sources");
    expect(scopeLabel({ mode: "all", targets: [repo] }, "")).toBe("All workspaces · 1 source");
  });
  it("says Nothing to search when nothing is mapped", () => {
    expect(scopeLabel({ mode: "none", targets: [] }, "staple")).toBe("Nothing to search");
  });
  it("explains the configured scope and nothing else", () => {
    expect(scopeNote({ mode: "configured" }, "staple")).toBe("staple has no sources of its own, so it searches everything mapped.");
    expect(scopeNote({ mode: "workspace" }, "staple")).toBeNull();
    expect(scopeNote({ mode: "all" }, "")).toBeNull();
  });
});

describe("a failed source", () => {
  it("reads in the words Settings uses", () => {
    expect(failureLine({ connectionId: "gh", targetKeys: [repo.key], state: "unauthenticated", message: "x" }, [repo, team]))
      .toBe("GitHub sign-in needed on this computer. Could not load all results for vpetkovic/staple-tracker.");
    expect(failureLine({ connectionId: "lin", targetKeys: [team.key], state: "rate_limited", message: "x" }, [repo, team]))
      .toBe("Linear rate limited on this computer. Could not load all results for Engineering.");
  });
});

describe("selection", () => {
  const keys = ["a", "b", "c"];
  it("moves and wraps at both ends", () => {
    expect(moveSelection(keys, "a", 1)).toBe("b");
    expect(moveSelection(keys, "c", 1)).toBe("a");
    expect(moveSelection(keys, "a", -1)).toBe("c");
    expect(moveSelection([], null, 1)).toBeNull();
  });
  it("keeps the same item across a new list when it is still there, else selects the first", () => {
    expect(keepSelection(["x", "b", "y"], "b")).toBe("b");
    expect(keepSelection(["x", "y"], "b")).toBe("x");
    expect(keepSelection([], "b")).toBeNull();
  });
});

describe("freshness in the preview", () => {
  const now = Date.parse("2026-11-24T10:00:30Z");
  it("says Read just now inside a minute, the saved age after, and amber once stale", () => {
    expect(freshnessLine(hit("1").item, now)).toEqual({ text: "Read just now", stale: false });
    expect(freshnessLine(hit("1", { fetchedAt: "2026-11-24T07:00:00Z" }).item, now)).toEqual({ text: "Saved copy from 3 hr ago", stale: false });
    expect(freshnessLine(hit("1", { fetchedAt: "2026-11-20T07:00:00Z" }).item, now)).toEqual({ text: "Saved copy from 4 d ago", stale: true });
  });
  it("says it was linked by URL when there is no saved copy", () => {
    const { item } = hit("1");
    expect(freshnessLine({ ref: item.ref, key: item.key, url: item.url }, now)).toEqual({ text: "Linked by URL, not read yet", stale: false });
  });
});

describe("an outside-scope refusal", () => {
  it("carries the target to offer mapping", () => {
    const error = Object.assign(new Error("outside"), { code: "validation", detail: { reason: "outside_scope", target: repo } });
    expect(outsideScopeTarget(error)).toEqual(repo);
    expect(outsideScopeTarget(Object.assign(new Error("x"), { detail: { reason: "outside_scope" } }))).toBeNull();
    expect(outsideScopeTarget(Object.assign(new Error("x"), { detail: { reason: "duplicate", target: repo } }))).toBeNull();
    expect(outsideScopeTarget(new Error("plain"))).toBeNull();
  });
});

describe("the scope before the first answer", () => {
  const mapping = { workspaces: [{ workspace: "staple", targets: [repo] }, { workspace: "empty", targets: [] }, { workspace: "ops", targets: [team] }], targets: [repo, team] };
  it("follows the mapping the way the server's scope rule does", () => {
    expect(scopeFromMapping(mapping, "staple", false)).toEqual({ mode: "workspace", workspaces: ["staple"], targets: [repo] });
    expect(scopeFromMapping(mapping, "empty", false)).toEqual({ mode: "configured", workspaces: ["staple", "ops"], targets: [repo, team] });
    expect(scopeFromMapping(mapping, "staple", true)).toEqual({ mode: "all", workspaces: ["staple", "ops"], targets: [repo, team] });
    expect(scopeFromMapping({ workspaces: [{ workspace: "empty", targets: [] }], targets: [] }, "empty", false)).toEqual({ mode: "none", workspaces: [], targets: [] });
  });
});

describe("what an answer belongs to", () => {
  it("is tied to the text, the filter and the narrowing it was asked with", () => {
    const asked = answerFor("auth", "all", null);
    expect(answerFor(" auth ", "all", null)).toBe(asked);
    // A new keystroke, filter or source makes the list on screen someone else's answer.
    expect(answerFor("autho", "all", null)).not.toBe(asked);
    expect(answerFor("auth", "issue", null)).not.toBe(asked);
    expect(answerFor("auth", "all", repo.key)).not.toBe(asked);
  });
});

describe("which connection reads an item", () => {
  const ready = (id: string, host = "github.com") => ({ id, providerId: "github", host, health: { state: "ready" } }) as never;
  const down = (id: string) => ({ id, providerId: "github", host: "github.com", health: { state: "unauthenticated" } }) as never;
  it("is the one that serves the source a live result came from", () => {
    const second = { ...repo, key: "github.com/77", containerId: "77", connectionId: "gh-work" };
    expect(connectionFor(hit("1").item.ref, second.key, [repo, second], [ready("gh"), ready("gh-work")])).toBe("gh-work");
  });
  it("for a pasted link, prefers a ready connection on that host that serves a source in scope", () => {
    const item = hit("1").item.ref;
    expect(connectionFor(item, undefined, [{ ...repo, connectionId: "gh-work" }], [ready("gh"), ready("gh-work")])).toBe("gh-work");
    expect(connectionFor(item, undefined, [], [down("gh"), ready("gh-work")])).toBe("gh-work");
    expect(connectionFor(item, undefined, [], [ready("ghe", "git.example")])).toBeUndefined();
    // A pasted link only tells us its host.
    expect(connectionFor({ host: "github.com" }, undefined, [], [ready("gh")])).toBe("gh");
  });
});

describe("a source's name", () => {
  it("never falls back to its key", () => {
    expect(sourceName(repo)).toBe("vpetkovic/staple-tracker");
    expect(sourceName({ ...repo, name: null })).toBe("Unnamed repository");
    expect(sourceName({ ...team, name: null })).toBe("Unnamed team");
    expect(failureLine({ connectionId: "gh", targetKeys: [repo.key], state: "offline", message: "x" }, [{ ...repo, name: null }]))
      .toBe("GitHub offline on this computer. Could not load all results for Unnamed repository.");
  });
});

/** A hit with a provider status, for the filter and sort. */
function statusHit(id: string, status: { id: string; name: string; category?: string } | null, over: { providerId?: string; key?: string; kind?: "issue" | "pull_request" } = {}): SearchHit {
  const base = hit(id, { kind: over.kind, key: over.key });
  return {
    ...base,
    item: { ...base.item, ref: { ...base.item.ref, providerId: over.providerId ?? "github" }, status } as SearchHit["item"],
  };
}
const group = (key: string, providerId: string, hits: SearchHit[]) => ({ key, label: key, providerId, hits });
const ids = (groups: ReturnType<typeof arrangeResults>) => groups.map((g) => g.hits.map((h) => h.item.ref.id));

describe("the default list's status filter", () => {
  const gh = group("gh", "github", [
    statusHit("1", { id: "open", name: "open" }),
    statusHit("2", { id: "closed", name: "closed" }),
    statusHit("3", { id: "open", name: "open" }),
    statusHit("4", { id: "draft", name: "draft" }, { kind: "pull_request" }),
    statusHit("5", { id: "merged", name: "merged" }, { kind: "pull_request" }),
    statusHit("6", null),
  ]);
  const lin = group("lin", "linear", [
    statusHit("a", { id: "s1", name: "Todo", category: "unstarted" }, { providerId: "linear", key: "ENG-1" }),
    statusHit("b", { id: "s2", name: "In Progress", category: "started" }, { providerId: "linear", key: "ENG-2" }),
    statusHit("c", { id: "s3", name: "Done", category: "completed" }, { providerId: "linear", key: "ENG-3" }),
    statusHit("d", { id: "s4", name: "Backlog", category: "backlog" }, { providerId: "linear", key: "ENG-4" }),
    statusHit("e", { id: "s2", name: "In Progress", category: "started" }, { providerId: "linear", key: "ENG-5" }),
  ]);

  it("keys a status by provider and name, so two providers' statuses never merge", () => {
    expect(statusChoice(gh.hits[0]!.item)).toEqual({ key: "github:open", providerId: "github", label: "Open", tone: "open" });
    expect(statusChoice(lin.hits[1]!.item)).toEqual({ key: "linear:in progress", providerId: "linear", label: "In Progress", tone: "active" });
    expect(statusChoice(gh.hits[5]!.item)).toBeNull();
  });

  it("lists each provider's statuses by workflow stage with live counts, ties in order of appearance", () => {
    const options = statusOptions([gh, lin], []);
    expect(options.map((o) => o.providerId)).toEqual(["github", "linear"]);
    expect(options[0]!.options.map((o) => [o.label, o.count])).toEqual([["Open", 2], ["Draft", 1], ["Merged", 1], ["Closed", 1]]);
    expect(options[1]!.options.map((o) => [o.label, o.count])).toEqual([["In Progress", 2], ["Todo", 1], ["Backlog", 1], ["Done", 1]]);
  });

  it("keeps a picked status no longer loaded, at 0, so it can be unticked", () => {
    const merged = statusChoice(gh.hits[4]!.item)!;
    const options = statusOptions([lin], [merged]);
    expect(options.map((o) => o.providerId)).toEqual(["linear", "github"]);
    expect(options[1]!.options).toEqual([{ ...merged, count: 0 }]);
  });

  it("lets through any picked status, drops emptied groups and keeps the groups' order", () => {
    const open = statusChoice(gh.hits[0]!.item)!;
    const progress = statusChoice(lin.hits[1]!.item)!;
    expect(ids(arrangeResults([gh, lin], [open, progress], { mode: "recent", direction: "asc" }))).toEqual([["1", "3"], ["b", "e"]]);
    expect(ids(arrangeResults([gh, lin], [progress], { mode: "recent", direction: "asc" }))).toEqual([["b", "e"]]);
    expect(arrangeResults([gh, lin], [], { mode: "recent", direction: "asc" })).toEqual([gh, lin]);
    expect(countHits(arrangeResults([gh, lin], [open], { mode: "recent", direction: "asc" }))).toBe(2);
    expect(countHits([gh, lin])).toBe(11);
  });

  it("names the whole filter on its trigger", () => {
    expect(filterTriggerName([])).toBe("Filter by status");
    expect(filterTriggerName([statusChoice(gh.hits[0]!.item)!, statusChoice(lin.hits[1]!.item)!])).toBe("Filter: status Open, In Progress");
  });

  it("says what the filter covered when it let nothing through", () => {
    expect(filteredEmpty(1, 9, "issue")).toEqual({ heading: "Nothing loaded has this status.", note: "The filter covers the 9 issues loaded so far." });
    expect(filteredEmpty(2, 1, "pull_request")).toEqual({ heading: "Nothing loaded has these statuses.", note: "The filter covers the 1 pull request loaded so far." });
    expect(filteredEmpty(3, 13, "all").note).toBe("The filter covers the 13 items loaded so far.");
  });
});

describe("the default list's sort", () => {
  it("reads the number a key ends with", () => {
    expect(trailingNumber("#12")).toBe(12);
    expect(trailingNumber("ENG-131")).toBe(131);
    expect(trailingNumber("owner/repo#10")).toBe(10);
    expect(trailingNumber("NOPE")).toBeNull();
  });

  it("orders keys naturally, by number before text", () => {
    expect(compareKeys("#12", "#104")).toBeLessThan(0);
    expect(compareKeys("ENG-14", "ENG-131")).toBeLessThan(0);
    expect(compareKeys("owner/repo#9", "owner/repo#10")).toBeLessThan(0);
    expect(compareKeys("abc", "ABD")).toBeLessThan(0);
    expect(compareKeys("#7", "other#7")).toBe(0);
  });

  const mixed = group("gh", "github", [
    statusHit("104", { id: "closed", name: "closed" }),
    statusHit("12", { id: "open", name: "open" }),
    statusHit("9", { id: "merged", name: "merged" }, { kind: "pull_request" }),
    statusHit("40", { id: "open", name: "open" }),
    statusHit("10", null),
  ]);
  const other = group("lin", "linear", [
    statusHit("x", null, { providerId: "linear", key: "ENG-131" }),
    statusHit("y", null, { providerId: "linear", key: "ENG-14" }),
  ]);

  it("sorts by ID within each source, both ways, the groups keeping their order", () => {
    expect(ids(arrangeResults([mixed, other], [], { mode: "id", direction: "asc" }))).toEqual([["9", "10", "12", "40", "104"], ["y", "x"]]);
    expect(ids(arrangeResults([mixed, other], [], { mode: "id", direction: "desc" }))).toEqual([["104", "40", "12", "10", "9"], ["x", "y"]]);
  });

  it("sorts by workflow stage, ties keeping the server's order", () => {
    expect(ids(arrangeResults([mixed], [], { mode: "status", direction: "asc" }))).toEqual([["12", "40", "10", "9", "104"]]);
    expect(ids(arrangeResults([mixed], [], { mode: "status", direction: "desc" }))).toEqual([["104", "9", "10", "12", "40"]]);
  });

  it("leaves the server's order alone by default", () => {
    expect(ids(arrangeResults([mixed], [], { mode: "recent", direction: "asc" }))).toEqual([["104", "12", "9", "40", "10"]]);
  });

  it("reads the sort on its trigger, with the direction in words for the accessible name", () => {
    expect(sortTriggerText({ mode: "recent", direction: "asc" })).toBe("Sort");
    expect(sortTriggerText({ mode: "id", direction: "desc" })).toBe("Sort: ID");
    expect(sortTriggerName({ mode: "recent", direction: "asc" })).toBe("Sort: Recently updated");
    expect(sortTriggerName({ mode: "id", direction: "asc" })).toBe("Sort: ID, lowest first");
    expect(sortTriggerName({ mode: "status", direction: "desc" })).toBe("Sort: Status, closed first");
  });
});

describe("the preview description's floor", () => {
  it("keeps all of a short description and about three lines of a long one", () => {
    expect(descriptionFloor(null)).toBe(80);
    expect(descriptionFloor(40)).toBe(40);
    expect(descriptionFloor(60)).toBe(60);
    expect(descriptionFloor(61)).toBe(80);
    expect(descriptionFloor(900)).toBe(80);
  });
});
