/**
 * The dialog's body rendered from injected state: what a person sees for each case, and the
 * absence of everything the old dialog had (native selects, checkboxes, storage jargon).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Issue } from "@/lib/types";
import type { MappingTarget, SearchHit, SearchScope } from "../model";
import { arrangeResults, countHits, groupResults, statusChoice, statusOptions, type ResultSort, type StatusChoice } from "./logic";
import { DescriptionView, LinkDialogView, type LinkDialogState } from "./LinkDialogView";
import { SortOptions, StatusFilterOptions, type ListControlsState } from "./ListControls";

const repo: MappingTarget = {
  key: "github.com/42", providerId: "github", host: "github.com", scopeId: "host", kind: "repository",
  containerId: "42", name: "vpetkovic/staple-tracker", url: null, connectionId: "gh",
};
const scope: SearchScope = { mode: "workspace", workspaces: ["staple"], targets: [repo] };
const target = { id: "t2", identifier: "INT-2", title: "Wire the integration", status: "in_progress" } as Issue;
const other = { id: "t3", identifier: "INT-3", title: "Another task", status: "todo" } as Issue;

function hit(id: string, kind: "issue" | "pull_request" = "issue", associations: Issue[] = []): SearchHit & { targetKey: string } {
  return {
    item: {
      ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id, kind },
      key: `vpetkovic/staple-tracker#${id}`,
      url: `https://github.com/vpetkovic/staple-tracker/${kind === "issue" ? "issues" : "pull"}/${id}`,
      title: `Result ${id}`,
      body: "First line\nSecond line",
      status: { id: "open", name: "open" },
      fetchedAt: new Date().toISOString(),
    },
    associations,
    targetKey: repo.key,
  };
}
const keyOf = (h: SearchHit) => JSON.stringify([h.item.ref.providerId, h.item.ref.host, h.item.ref.scopeId, h.item.ref.containerId, h.item.ref.kind, h.item.ref.id]);

function state(over: Partial<LinkDialogState> = {}, hits = [hit("1"), hit("2", "issue", [other])]): LinkDialogState {
  return {
    workspace: "staple",
    target,
    targetOptions: [],
    workspaceChoices: null,
    text: "",
    kind: "all",
    scope,
    containerKey: null,
    connections: [],
    failures: [],
    groups: groupResults([{ cached: [], remote: hits }], [repo]),
    pasted: false,
    searching: false,
    searchError: null,
    hasMore: false,
    selected: keyOf(hits[0]!),
    page: "results",
    linkedHere: new Set(),
    undoable: new Set(),
    linking: null,
    previewError: null,
    outside: null,
    create: null,
    linkedCount: 0,
    isMac: true,
    stale: false,
    canCreate: true,
    controls: null,
    ...over,
  };
}
const noop = () => {};
const actions = new Proxy({}, { get: () => noop }) as never;
const render = (s: LinkDialogState) => renderToStaticMarkup(<LinkDialogView state={s} actions={actions} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");

describe("link dialog body", () => {
  it("names an unmapped saved plugin group once", () => {
    const saved = hit("8");
    saved.item.ref.providerId = "cedar.tiny-issues/issues";
    saved.item.key = "TNY-8";
    const groups = groupResults([{ cached: [saved], remote: [] }], []);
    const body = text(render(state({ groups }, [saved])));
    expect(body).toContain("Tiny issues");
    expect(body).not.toContain("Tiny issues · Tiny issues");
  });

  it("shows the selected result's preview with a Link button naming the target task", () => {
    const html = render(state());
    expect(text(html)).toContain("Link to INT-2");
    expect(text(html)).toContain("Result 1");
    expect(text(html)).toContain("Create task from this");
    expect(html).toContain('href="https://github.com/vpetkovic/staple-tracker/issues/1"');
    expect(text(html)).toContain("Open on GitHub");
  });

  it("shows an item already linked here as Linked to INT-2 with Undo", () => {
    const first = hit("1");
    const html = render(state({ linkedHere: new Set([keyOf(first)]), undoable: new Set([keyOf(first)]) }));
    expect(text(html)).toContain("Linked to INT-2");
    expect(text(html)).toContain("Undo");
    expect(text(html)).toContain("Linked here");
    expect(text(html)).not.toContain("Create task from this");
  });

  it("tags a result linked to another task and lists that task in the preview", () => {
    const second = hit("2", "issue", [other]);
    const html = render(state({ selected: keyOf(second) }));
    expect(text(html)).toContain("Linked to INT-3");
    expect(text(html)).toContain("Also linked to");
    expect(text(html)).toContain("INT-3 · Another task");
  });

  it("offers no Create task for a pull request", () => {
    const pr = hit("5", "pull_request");
    const html = render(state({}, [pr]));
    expect(text(html)).toContain("Link to INT-2");
    expect(text(html)).not.toContain("Create task from this");
  });

  it("asks for a task before linking when there is none", () => {
    const html = render(state({ target: null }));
    expect(text(html)).toContain("Choose a task");
    expect(text(html)).toContain("Choose a task first");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>[^<]*Choose a task first/);
  });

  it("shows the empty state instead of results when nothing is mapped", () => {
    const html = render(state({ scope: { mode: "none", workspaces: [], targets: [] }, groups: [] }));
    expect(text(html)).toContain("Nothing is set up to search yet.");
    expect(text(html)).toContain("You can still paste a link.");
    expect(text(html)).toContain("Choose sources");
    expect(text(html)).toContain("Nothing to search");
  });

  it("shows no preview beside the empty state, even when saved copies matched", () => {
    const html = text(render(state({ scope: { mode: "none", workspaces: [], targets: [] } })));
    expect(html).toContain("Nothing is set up to search yet.");
    expect(html).not.toContain("Result 1");
    expect(html).not.toContain("Link to INT-2");
  });

  it("states the scope it searched", () => {
    expect(text(render(state()))).toContain("staple · 1 source");
  });

  it("heads an empty query's results Recently updated and a pasted link's Matched the pasted link", () => {
    expect(text(render(state()))).toContain("Recently updated");
    const pasted = text(render(state({ text: "https://github.com/vpetkovic/staple-tracker/issues/1", pasted: true })));
    expect(pasted).toContain("Matched the pasted link");
    expect(pasted).not.toContain("Recently updated");
  });

  it("explains an empty default PR list without quoting an empty search", () => {
    expect(text(render(state({ kind: "pull_request", text: "", groups: [] })))).toContain("No pull requests to show.");
  });

  it("says nothing matched, and how to link anyway", () => {
    const html = text(render(state({ text: "zzz", groups: [] })));
    expect(html).toContain("No issue or pull request matches “zzz”.");
    expect(html).toContain("Paste its URL to link it directly.");
  });

  it("reports a failed source in one line with a way to fix it, keeping the results", () => {
    const html = text(render(state({ failures: [{ connectionId: "gh", targetKeys: [repo.key], state: "unauthenticated", message: "x" }] })));
    expect(html).toContain("GitHub sign-in needed on this computer. Could not load all results for vpetkovic/staple-tracker.");
    expect(html).toContain("Fix");
    expect(html).toContain("Result 1");
  });

  it("offers to add an outside source and link", () => {
    const html = text(render(state({ previewError: "outside", outside: { ...repo, name: "someone/else" } })));
    expect(html).toContain("someone/else isn't one of staple's sources.");
    expect(html).toContain("Add it and link");
  });

  it("asks before creating when a task may already exist", () => {
    const first = hit("1");
    const html = text(render(state({ create: { key: keyOf(first), phase: "candidates", candidates: [{ issue: other, reasons: ["source-url"] }], truncated: false } })));
    expect(html).toContain("A task for this may already exist:");
    expect(html).toContain("INT-3");
    expect(html).toContain("Create anyway");
    expect(html).toContain("Cancel");
  });

  it("is a listbox the field drives, with the selected option active", () => {
    const html = render(state());
    expect(html).toContain('role="listbox"');
    expect(html.match(/role="option"/g)).toHaveLength(2);
    const active = /aria-activedescendant="([^"]+)"/.exec(html)?.[1];
    expect(active).toBeTruthy();
    expect(html).toContain(`id="${active}" role="option" aria-selected="true"`);
    expect(html).toContain('placeholder="Search issues and pull requests, or paste a link"');
  });

  it("shows Linking… while a link is in flight and a session count in the footer", () => {
    const first = hit("1");
    const html = text(render(state({ linking: keyOf(first), linkedCount: 2 })));
    expect(html).toContain("Linking…");
    expect(html).toContain("2 linked");
  });

  it("offers more results when a source has another page", () => {
    expect(text(render(state({ hasMore: true })))).toContain("Show more");
    expect(text(render(state()))).not.toContain("Show more");
  });

  it("has no native select, details or checkbox and none of the old phrases", () => {
    for (const html of [render(state()), render(state({ target: null })), render(state({ scope: { mode: "none", workspaces: [], targets: [] }, groups: [] }))]) {
      expect(html).not.toContain("<select");
      expect(html).not.toContain("<details");
      expect(html).not.toContain('type="checkbox"');
      for (const phrase of ["Cached context only", "executable work", "Provider context"]) expect(html).not.toContain(phrase);
    }
  });
});

describe("link dialog refinements", () => {
  it("prints a row's key as short as its group allows, with the whole key one hover away", () => {
    const html = render(state());
    expect(html).toMatch(/title="vpetkovic\/staple-tracker#1">#1</);
    expect(html).not.toMatch(/>vpetkovic\/staple-tracker#1</);
  });
  it("reads the selected result's description as markdown", () => {
    const one = hit("1");
    (one.item as { body: string }).body = "## Summary\n\n- First change";
    const html = render(state({}, [one]));
    expect(html).toMatch(/<h2 class="[^"]*font-semibold[^"]*">Summary<\/h2>/);
    expect(html).not.toContain("## Summary");
  });
  it("says what to do about a source that failed, when the server knows", () => {
    const failure = { connectionId: "gh", targetKeys: [repo.key], state: "unauthenticated" as const, message: "x", action: "Run gh auth login --hostname github.com on the computer running Staple." };
    expect(text(render(state({ failures: [failure] })))).toContain("Run gh auth login --hostname github.com on the computer running Staple.");
  });
  it("offers no way to link or page while the list on screen answers an older query", () => {
    const html = render(state({ stale: true, searching: true, hasMore: true }));
    // The selected row's Link, the preview's Link and Show more are all held back.
    expect(html.match(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Link/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>\s*Show more/);
    expect(html).toContain('aria-busy="true"');
  });
  it("shows a ClickUp task under its mapped space with its key, native status and context, opened in ClickUp", () => {
    const space: MappingTarget = {
      key: "app.clickup.com/9012345/space/90170001", providerId: "clickup", host: "app.clickup.com", scopeId: "9012345", kind: "space",
      containerId: "90170001", name: "Engineering", url: null, connectionId: "cu",
    };
    const task: SearchHit & { targetKey: string } = {
      item: {
        ref: { providerId: "clickup", host: "app.clickup.com", scopeId: "9012345", containerId: "9012345", id: "86abc123", kind: "issue" },
        key: "DEV-42", url: "https://app.clickup.com/t/86abc123", title: "Ship the importer",
        body: "Source body\n\n---\n\n**ClickUp**\n\n- Status: in review (3 of 5 in this list: to do → in progress → in review → done → closed)\n- Waiting on: 86wait01",
        status: { id: "sc1", name: "in review" }, fetchedAt: new Date().toISOString(),
      },
      associations: [],
      targetKey: space.key,
    };
    const html = render(state({ scope: { mode: "workspace", workspaces: ["staple"], targets: [space] }, groups: groupResults([{ cached: [], remote: [task] }], [space]), selected: keyOf(task) }, [task]));
    const words = text(html);
    expect(words).toContain("Engineering");
    expect(words).toContain("DEV-42");
    expect(words).toContain("In review");
    expect(words).toContain("Open in ClickUp");
    expect(words).toContain("Waiting on: 86wait01");
    expect(html).toContain('href="https://app.clickup.com/t/86abc123"');
    expect(html).toContain('data-provider="clickup"');
    expect(html).not.toContain("**ClickUp**");
  });
  it("offers Create only when there is a workspace to create the task in", () => {
    expect(text(render(state({ canCreate: false })))).not.toContain("Create task from this");
    expect(text(render(state({ canCreate: true })))).toContain("Create task from this");
  });
});

/** A hit with its own status and provider. */
function statusHit(id: string, status: { id: string; name: string; category?: string } | null, kind: "issue" | "pull_request" = "issue") {
  const h = hit(id, kind);
  (h.item as { status: unknown }).status = status;
  return h;
}

/** A default-list state arranged the way the picker arranges it. */
function listed(hits: ReturnType<typeof hit>[], picked: StatusChoice[] = [], sort: ResultSort = { mode: "recent", direction: "asc" }, over: Partial<LinkDialogState> = {}) {
  const groups = groupResults([{ cached: [], remote: hits }], [repo]);
  const shown = arrangeResults(groups, picked, sort);
  const controls: ListControlsState = { picked, options: statusOptions(groups, picked), sort, shown: countHits(shown), total: countHits(groups) };
  const first = shown[0]?.hits[0];
  return state({ groups: shown, controls, selected: first ? keyOf(first) : null, ...over }, hits);
}

describe("the default list's filter and sort", () => {
  const open = statusHit("1", { id: "open", name: "open" });
  const closed = statusHit("2", { id: "closed", name: "closed" });
  const draft = statusHit("3", { id: "draft", name: "draft" }, "pull_request");
  const merged = statusHit("4", { id: "merged", name: "merged" }, "pull_request");
  const all = [open, closed, draft, merged];
  const choice = (h: SearchHit) => statusChoice(h.item)!;

  it("heads the list Recently updated with a Filter and a Sort, in a sticky block over the results", () => {
    const html = render(listed(all));
    expect(text(html)).toContain("Recently updated");
    expect(html).toMatch(/class="sticky top-0 z-10[^"]*bg-surface-overlay/);
    expect(html).toContain('aria-label="Filter by status"');
    expect(html).toContain('aria-label="Sort: Recently updated"');
    expect(html).toContain("@container/results");
    // The count only speaks once the list is filtered, and no chips show.
    expect(html).toMatch(/role="status"[^>]*data-filter-count=""><\/span>/);
    expect(html).not.toContain("data-filter-chips");
  });

  it("puts the controls after the scope menu, so Tab reaches them before the list", () => {
    const html = render(listed(all));
    expect(html.indexOf("Search scope")).toBeLessThan(html.indexOf("Filter by status"));
    expect(html.indexOf("Filter by status")).toBeLessThan(html.indexOf("Sort: Recently updated"));
    expect(html.indexOf("Sort: Recently updated")).toBeLessThan(html.indexOf('role="listbox"'));
  });

  it("shows no controls while searching or on a pasted link", () => {
    const searching = render(state({ text: "zzz" }));
    expect(searching).not.toContain("data-list-controls");
    expect(searching).not.toContain("Recently updated");
    const pasted = render(state({ text: "https://github.com/x/y/issues/1", pasted: true }));
    expect(pasted).not.toContain("data-list-controls");
  });

  it("counts what the filter shows, names it on the trigger and lists each picked status as a chip", () => {
    const html = render(listed(all, [choice(open)]));
    const words = text(html);
    expect(words).toContain("1 of 4");
    expect(html).toContain('aria-label="Filter: status Open"');
    expect(html).toMatch(/data-filter-chip="github:open"/);
    expect(html).toContain('aria-label="Remove Open"');
    // One status: no trailing Clear beside the chip.
    expect(html).not.toMatch(/data-filter-chips[\s\S]*>Clear<\/button>/);
    expect(html.match(/role="option"/g)).toHaveLength(1);
    // The title collapses to sr-only only on a very narrow, filtered list.
    expect(html).toContain("@max-[359px]/results:sr-only");
  });

  it("shows two chips at most, folds the rest into +N and offers Clear", () => {
    const html = render(listed(all, [choice(open), choice(closed), choice(draft), choice(merged)]));
    expect(html.match(/data-filter-chip="/g)).toHaveLength(2);
    expect(text(html)).toContain("+2");
    expect(html).toContain('aria-label="2 more statuses"');
    expect(html).toMatch(/data-filter-chips[\s\S]*>Clear<\/button>/);
    expect(html).toContain('aria-label="Filter: status Open, Closed, Draft, Merged"');
  });

  it("reads an active sort on its trigger with the direction's arrow", () => {
    const html = render(listed(all, [], { mode: "id", direction: "desc" }));
    expect(html).toContain('aria-label="Sort: ID, highest first"');
    expect(text(html)).toContain("Sort: ID");
    expect(html).toContain('data-sort-arrow="desc"');
    expect(render(listed(all))).not.toContain("data-sort-arrow");
  });

  it("sorts rows by ID within the source", () => {
    const html = render(listed([statusHit("104", null), statusHit("12", null), statusHit("9", null)], [], { mode: "id", direction: "asc" }));
    const order = [...html.matchAll(/title="vpetkovic\/staple-tracker#(\d+)"/g)].map((m) => m[1]);
    expect(order.slice(0, 3)).toEqual(["9", "12", "104"]);
  });

  it("names each row's status in its caption when sorted by status, and only then", () => {
    const sorted = text(render(listed(all, [], { mode: "status", direction: "asc" })));
    expect(sorted).toContain("#1 · Open");
    expect(sorted).toContain("#2 · Closed");
    const plain = text(render(listed(all)));
    expect(plain).not.toContain("#1 · Open");
  });

  it("says nothing loaded has the status, keeps the header and chips, and offers Clear filter and Load more", () => {
    const issues = [open, closed];
    const html = render(listed(issues, [choice(draft)], undefined, { kind: "issue", hasMore: true }));
    const words = text(html);
    expect(words).toContain("0 of 2");
    expect(words).toContain("Nothing loaded has this status.");
    expect(words).toContain("The filter covers the 2 issues loaded so far.");
    expect(words).toContain("Clear filter");
    expect(words).toContain("Load more");
    expect(html).toContain('data-filter-chip="github:draft"');
    // No result is selected, so the preview is empty, and the bottom Show more gives way to Load more.
    expect(words).not.toContain("Link to INT-2");
    expect(words).not.toContain("Show more");
    expect(words).not.toContain("No issue or pull request matches");
  });

  it("says these statuses for two, and offers no Load more on the last page", () => {
    const words = text(render(listed([open], [choice(draft), choice(merged)])));
    expect(words).toContain("Nothing loaded has these statuses.");
    expect(words).toContain("The filter covers the 1 item loaded so far.");
    expect(words).not.toContain("Load more");
  });
});

describe("the filter and sort popovers", () => {
  const open = statusHit("1", { id: "open", name: "open" });
  const open2 = statusHit("2", { id: "open", name: "open" });
  const draft = statusHit("3", { id: "draft", name: "draft" }, "pull_request");
  const groups = groupResults([{ cached: [], remote: [open, open2, draft] }], [repo]);
  const controlsFor = (picked: StatusChoice[]): ListControlsState => {
    const shown = arrangeResults(groups, picked, { mode: "recent", direction: "asc" });
    return { picked, options: statusOptions(groups, picked), sort: { mode: "recent", direction: "asc" }, shown: countHits(shown), total: countHits(groups) };
  };
  const filterBody = (picked: StatusChoice[]) => renderToStaticMarkup(<StatusFilterOptions controls={controlsFor(picked)} onToggle={noop} onClear={noop} />);

  it("opens straight into each provider's statuses as checkboxes with tone dots and counts", () => {
    const html = filterBody([]);
    expect(text(html)).toContain("GitHub");
    expect(html).toContain('data-provider="github"');
    expect(html.match(/<button type="button" role="checkbox"/g)).toHaveLength(2);
    expect(html).toMatch(/role="checkbox" aria-checked="false" data-status-option="github:open"[\s\S]*?Open[\s\S]*?>2</);
    expect(html).toContain('data-tone-dot="open"');
    expect(html).toContain('data-tone-dot="draft"');
    expect(html).not.toContain("<input");
    expect(text(html)).toContain("3 of 3 shown");
    expect(text(html)).not.toContain("Clear");
  });

  it("ticks a picked status and offers Clear in the footer", () => {
    const html = filterBody([statusChoice(draft.item)!]);
    expect(html).toContain('aria-checked="true" data-status-option="github:draft"');
    expect(text(html)).toContain("1 of 3 shown");
    expect(text(html)).toContain("Clear");
  });

  it("offers the three sorts, and directions only for ID and Status", () => {
    const recent = renderToStaticMarkup(<SortOptions sort={{ mode: "recent", direction: "asc" }} onMode={noop} onDirection={noop} />);
    expect(text(recent)).toContain("Recently updated The order each source returns");
    expect(text(recent)).toContain("ID By number, within each source");
    expect(text(recent)).toContain("Status By workflow stage, within each source");
    expect(recent).toContain('role="radio" aria-checked="true" data-sort-group="mode" data-sort-option="recent"');
    expect(recent).not.toContain('aria-label="Sort direction"');
    expect(text(recent)).not.toContain("Ties keep");

    const id = renderToStaticMarkup(<SortOptions sort={{ mode: "id", direction: "asc" }} onMode={noop} onDirection={noop} />);
    expect(text(id)).toContain("Lowest first");
    expect(text(id)).toContain("Highest first");
    expect(id).toContain('aria-checked="true" data-sort-group="direction" data-sort-option="asc"');
    expect(text(id)).toContain("Ties keep the most recently updated first.");

    const status = renderToStaticMarkup(<SortOptions sort={{ mode: "status", direction: "desc" }} onMode={noop} onDirection={noop} />);
    expect(text(status)).toContain("Open first");
    expect(status).toContain('aria-checked="true" data-sort-group="direction" data-sort-option="desc"');
  });
});

describe("the preview card", () => {
  it("pins the source line with the provider link above the scrolling body", () => {
    const html = render(state());
    const source = /<div class="flex shrink-0 items-center justify-between[^"]*" data-preview-source="">([\s\S]*?)<\/a><\/div>/.exec(html)?.[1] ?? "";
    expect(source).toContain('title="vpetkovic/staple-tracker · vpetkovic/staple-tracker#1"');
    expect(source).toContain('href="https://github.com/vpetkovic/staple-tracker/issues/1"');
    expect(source).toContain('target="_blank"');
    expect(text(source)).toContain("Open on GitHub");
    expect(text(source)).toContain("· #1");
    // The scroller starts after it.
    expect(html.indexOf("data-preview-source")).toBeLessThan(html.indexOf("staple-momentum flex min-h-0 flex-1 flex-col gap-3"));
  });

  it("keeps the provider link out of the action bar", () => {
    const html = render(state());
    const bar = /data-preview-actions="">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(text(bar)).toContain("Link to INT-2");
    expect(text(bar)).toContain("Create task from this");
    expect(bar).not.toContain("Open on");
    expect(bar).not.toContain("<a ");
    // Narrow, the two actions share the row.
    expect(bar.match(/@max-\[719px\]:flex-1/g)).toHaveLength(2);
  });

  it("keeps a linked result's confirmation at its width and pushes Undo to the end when narrow", () => {
    const first = hit("1");
    const html = render(state({ linkedHere: new Set([keyOf(first)]), undoable: new Set([keyOf(first)]) }));
    const bar = /data-preview-actions="">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(bar).not.toContain("flex-1");
    expect(bar).toMatch(/@max-\[719px\]:ml-auto[^>]*>Undo/);
  });

  it("names a non-GitHub provider with in", () => {
    const one = hit("1");
    one.item.ref = { ...one.item.ref, providerId: "linear" };
    const html = text(render(state({}, [one])));
    expect(html).toContain("Open in Linear");
  });

  it("folds the description to the room there is, with no fade or Show more until it is cut", () => {
    const html = render(state());
    expect(html).toContain('data-description="collapsed"');
    expect(html).toMatch(/class="flex min-w-0 shrink flex-col" style="min-height:80px"/);
    expect(html).toContain("min-h-0 shrink overflow-hidden");
    expect(html).not.toContain("mask-image");
    expect(text(html)).not.toContain("Show more");
  });
});

describe("the preview description", () => {
  const view = (over: Partial<Parameters<typeof DescriptionView>[0]>) =>
    renderToStaticMarkup(<DescriptionView body={"First line\n\nSecond line"} expanded={false} long={false} floor={80} onToggle={noop} {...over} />);

  it("fades a cut description and offers Show more beneath it", () => {
    const html = view({ long: true });
    expect(html).toContain("[mask-image:linear-gradient(to_bottom,black_calc(100%-40px),transparent)]");
    expect(html).toMatch(/aria-expanded="false"[^>]*>Show more<\/button>/);
  });

  it("keeps the floor its text set", () => {
    expect(view({ floor: 42 })).toContain("min-height:42px");
  });

  it("shows the whole description unclipped once expanded, with Show less", () => {
    const html = view({ expanded: true, long: true });
    expect(html).toContain('data-description="expanded"');
    expect(html).not.toContain("overflow-hidden");
    expect(html).not.toContain("mask-image");
    expect(html).not.toContain("min-height");
    expect(html).toMatch(/aria-expanded="true"[^>]*>Show less<\/button>/);
  });
});
