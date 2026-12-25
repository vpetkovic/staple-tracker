/**
 * The Inbox, rendered to static markup: one section per kind in the server's order, every
 * row with its age and one action named by its verb; the workspace pill only on All
 * workspaces; a blocked row's to-do as words, never as a button; a silent claim offers no
 * takeover; only the dismissible kinds offer Dismiss; a conflict opens in place; a folded
 * section draws no rows; and the empty list says nothing is waiting. Marking as read: the
 * controls on a row, a section and the list, what the Cleared list draws, and the empty states.
 * The model's sectioning and the action routing are pinned here too.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AttentionList, AttentionRow } from "@/lib/types";
import { AttentionLists, type AttentionHandlers } from "./AttentionView";
import { ageText, attentionGo, attentionSections } from "./attention-model";
import { InboxRow, InboxSection, InboxSkeleton, UndoBar } from "./InboxParts";

/** The core registry's kinds and labels, in its order (src/core/attention.ts). */
const KINDS: Record<string, string> = {
  gate_pending: "Gates waiting on approval",
  gate_resubmitted: "Gates resubmitted",
  person_blocked: "Blocked on a person",
  in_review: "In review",
  pr_merged: "Pull requests merged on open tickets",
  unblocked: "Ready again: blockers in other workspaces closed",
  run_stopped: "Stopped autopilot runs",
  claim_silent: "Silent claims",
  cloud_conflict: "Sync conflicts",
};

const noop: AttentionHandlers = { act: () => {}, resolve: () => {}, dismiss: () => {}, clear: () => {}, restore: () => {} };

function row(over: Partial<AttentionRow> & Pick<AttentionRow, "kind">): AttentionRow {
  const label = KINDS[over.kind] ?? over.label ?? over.kind;
  const ref = over.ref === undefined ? "APP-1" : over.ref;
  return {
    key: `app/${over.kind}/${ref ?? over.runId}`,
    workspace: "app",
    label,
    runId: null,
    conflictId: null,
    conflict: null,
    title: "Title",
    detail: "detail",
    since: "2026-11-25T00:00:00.000Z",
    ageSeconds: 7200,
    action: { verb: "open", label: "Open", command: "staple show APP-1 --ws app" },
    dismissible: false,
    ...over,
    ref,
  };
}

const list = (rows: AttentionRow[], workspaces = ["app", "web"]): AttentionList => ({ rows, workspaces, failed: [], now: "2026-11-25T02:00:00.000Z" });

const CONFLICT = { entity: "issue", field: "status", localValue: "in_review", remoteValue: { done: true } };

const EVERY_KIND: AttentionRow[] = [
  row({ kind: "gate_pending", ref: "APP-1", title: "Email as the second real channel", action: { verb: "review", label: "Approve or request changes", command: "staple approve APP-1 --ws app" } }),
  row({ kind: "gate_resubmitted", ref: "APP-2", action: { verb: "review", label: "Approve or request changes", command: "staple approve APP-2 --ws app" } }),
  row({ kind: "person_blocked", ref: "APP-3", detail: "waiting on VP", action: { verb: "unblock", label: "Add the API key", command: "staple show APP-3 --ws app" } }),
  row({ kind: "in_review", ref: "WEB-1", workspace: "web", action: { verb: "review", label: "Open for review", command: "staple show WEB-1 --ws web" } }),
  row({ kind: "pr_merged", ref: "APP-6", detail: "team/repo#21 merged — verify and mark done" }),
  row({ kind: "unblocked", ref: "WEB-2", workspace: "web", dismissible: true }),
  row({ kind: "run_stopped", ref: null, runId: "0123456789ab", dismissible: true, action: { verb: "inspect", label: "Inspect", command: "staple run status 0123456789ab --ws app" } }),
  row({ kind: "claim_silent", ref: "APP-4", detail: "held by codex-7 · silent 4h" }),
  row({ kind: "cloud_conflict", ref: "APP-5", conflictId: "c-1", conflict: CONFLICT, action: { verb: "resolve", label: "Resolve", command: "staple cloud resolve c-1 --take local|remote --ws app" } }),
];

const lists = (props: Partial<Parameters<typeof AttentionLists>[0]> = {}) =>
  renderToStaticMarkup(<AttentionLists list={list(EVERY_KIND)} busy={null} handlers={noop} allWorkspaces {...props} />);

/** Every `<button …>…</button>` in the markup, opening tag and contents. */
const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map((match) => match[0]);

/** The markup of one row, from its opening tag to the next row or section. */
const rowHtml = (html: string, key: string) => {
  const start = html.lastIndexOf("<", html.indexOf(`data-attention-row="${key}"`));
  const next = html.slice(start + 1).search(/<div role="listitem"|<section/);
  return next === -1 ? html.slice(start) : html.slice(start, start + 1 + next);
};

describe("the Inbox", () => {
  it("draws one section per kind, in the order the rows arrive, each row with its age and action", () => {
    const html = lists();
    const sections = [...html.matchAll(/data-attention-section="([a-z_]+)"/g)].map((match) => match[1]);
    expect(sections).toEqual(Object.keys(KINDS));
    for (const label of Object.values(KINDS)) expect(html).toContain(label);
    for (const r of EVERY_KIND) expect(rowHtml(html, r.key)).toContain("waiting 2h");
    expect(html).toContain("run 01234567");
  });

  it("names each action by its verb, with the row in its accessible name", () => {
    const html = lists();
    const action = (key: string) => /data-attention-action="[a-z]+"[^>]*aria-label="([^"]+)"|aria-label="([^"]+)"[^>]*data-attention-action/.exec(rowHtml(html, key));
    const name = (key: string) => {
      const match = action(key);
      return match?.[1] ?? match?.[2];
    };
    expect(name("app/gate_pending/APP-1")).toBe("Review APP-1 Email as the second real channel");
    expect(name("app/person_blocked/APP-3")).toBe("Open APP-3 Title");
    expect(name("app/unblocked/WEB-2")).toBe("Open WEB-2 Title");
    expect(name("app/run_stopped/0123456789ab")).toBe("View run run 01234567 Title");
    expect(name("app/cloud_conflict/APP-5")).toBe("Resolve APP-5 Title");
    expect(html).not.toContain("Approve or request changes");
    expect(html).not.toContain("Open for review");
  });

  it("prints a blocked row's to-do after its reason, as words and never as a button", () => {
    const html = lists();
    const blocked = rowHtml(html, "app/person_blocked/APP-3");
    expect(blocked).toContain("waiting on VP");
    expect(blocked).toContain("Add the API key");
    expect(buttons(html).filter((button) => button.includes("Add the API key"))).toEqual([]);
  });

  it("shows the workspace pill on All workspaces only", () => {
    expect(lists()).toContain('data-attention-workspace="web"');
    expect(lists({ allWorkspaces: false })).not.toContain("data-attention-workspace");
  });

  it("offers Dismiss only on the kinds a person may dismiss, and nothing that takes a silent claim over", () => {
    const html = lists();
    const dismissible = [...html.matchAll(/data-attention-dismiss="([^"]+)"/g)].map((match) => match[1]);
    expect(dismissible).toEqual(["app/unblocked/WEB-2", "app/run_stopped/0123456789ab"]);
    expect(rowHtml(html, "app/claim_silent/APP-4")).not.toMatch(/steal|take over|release/i);
  });

  it("draws the new dot only for the rows isNew names, and none without it", () => {
    expect(lists()).not.toContain("data-attention-new");
    const html = lists({ isNew: (r) => r.ref === "WEB-1" });
    expect(html.match(/data-attention-new/g)).toHaveLength(1);
    expect(rowHtml(html, "app/in_review/WEB-1")).toContain("data-attention-new");
  });

  it("renders a kind it has never heard of by its label and verb", () => {
    const html = lists({ list: list([row({ kind: "brand_new", label: "Something new", ref: "APP-9", action: { verb: "review", label: "Look", command: "" } })]) });
    expect(html).toContain('data-attention-section="brand_new"');
    expect(html).toContain("Something new");
    expect(html).toContain('aria-label="Review APP-9 Title"');
  });

  it("dims the busy row and marks its buttons disabled without taking them out of the focus order", () => {
    const html = lists({ busy: "app/unblocked/WEB-2" });
    const busy = rowHtml(html, "app/unblocked/WEB-2");
    expect(busy).toContain("opacity-60");
    // `aria-disabled`, not `disabled`: disabling the focused button would drop the focus to the page.
    for (const button of buttons(busy)) {
      expect(button).toContain('aria-disabled="true"');
      expect(button).not.toMatch(/ disabled=""/);
    }
    expect(rowHtml(html, "app/gate_pending/APP-1")).not.toContain("opacity-60");
  });

  it("disables the action of a row that names nothing to open", () => {
    const html = lists({ list: list([row({ kind: "odd", label: "Odd", ref: null, runId: null, conflictId: null, action: { verb: "open", label: "Open", command: "" } })]) });
    const action = buttons(html).find((button) => button.includes("data-attention-action"))!;
    expect(action).toMatch(/ disabled=""/);
  });

  it("marks the row whose ticket is open in the drawer", () => {
    const html = lists({ selected: { workspace: "web", ref: "WEB-1" } });
    expect(rowHtml(html, "app/in_review/WEB-1")).toContain('aria-current="true"');
    expect(rowHtml(html, "app/gate_pending/APP-1")).not.toContain("aria-current");
  });

  it("says nothing is waiting when the list is empty", () => {
    const html = lists({ list: list([]) });
    expect(html).toContain("data-attention-empty");
    expect(html).toContain("Nothing is waiting on you");
    expect(html).not.toContain("waiting in other workspaces");
  });

  it("points at the other workspaces from an empty page and from the foot of a list", () => {
    const empty = lists({ list: list([]), allWorkspaces: false, elsewhere: 13 });
    expect(buttons(empty).some((button) => button.includes("13 waiting in other workspaces"))).toBe(true);
    const html = lists({ allWorkspaces: false, elsewhere: 13 });
    expect(html).toContain("13 more waiting in other workspaces.");
    expect(buttons(html).some((button) => button.includes("Show all workspaces"))).toBe(true);
    expect(lists({ allWorkspaces: true, elsewhere: 13 })).not.toContain("more waiting in other workspaces");
    expect(lists({ allWorkspaces: false, elsewhere: 0 })).not.toContain("more waiting in other workspaces");
  });

  it("names a workspace it could not read, above the rows", () => {
    const html = lists({ list: { ...list(EVERY_KIND), failed: [{ workspace: "gone", message: "no database" }] } });
    expect(html).toContain('data-attention-failed="gone"');
    expect(html).toContain("Could not read gone: no database");
    expect(html.indexOf("data-attention-failed")).toBeLessThan(html.indexOf("data-attention-section"));
  });
});

describe("a folded section", () => {
  const section = attentionSections(EVERY_KIND.slice(0, 2))[0]!;

  it("draws its header with the count and the oldest wait, and no rows", () => {
    const folded = renderToStaticMarkup(
      <InboxSection section={section} folded onToggle={() => {}}>
        <div data-attention-row="x" />
      </InboxSection>,
    );
    expect(folded).toContain('aria-expanded="false"');
    expect(folded).toContain("oldest 2h");
    expect(folded).not.toContain("data-attention-row");
    const open = renderToStaticMarkup(
      <InboxSection section={section} folded={false} onToggle={() => {}}>
        <div data-attention-row="x" />
      </InboxSection>,
    );
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain("data-attention-row");
  });
});

describe("a conflict", () => {
  const conflictRow = EVERY_KIND.find((r) => r.kind === "cloud_conflict")!;
  const draw = (r: AttentionRow, expanded: boolean) =>
    renderToStaticMarkup(
      <InboxRow row={r} allWorkspaces isNew={false} selected={false} busy={false} expanded={expanded} active handlers={noop} onExpand={() => {}} />,
    );

  it("says which field differs, and opens in place with both values and both takes", () => {
    expect(draw(conflictRow, false)).toContain("differs between two devices");
    expect(draw(conflictRow, false)).not.toContain("data-attention-conflict");
    const html = draw(conflictRow, true);
    expect(html).toContain("data-attention-conflict");
    expect(html).toContain("This device");
    expect(html).toContain("in_review");
    expect(html).toContain("{&quot;done&quot;:true}");
    expect(html).toContain('data-attention-take="local"');
    expect(html).toContain('data-attention-take="remote"');
    expect(html).toContain('aria-expanded="true"');
  });

  it("still opens in place with both takes when the row carries no values", () => {
    const html = draw({ ...conflictRow, conflict: null }, true);
    expect(html).toContain("data-attention-conflict");
    expect(html).toContain('data-attention-take="local"');
    expect(html).toContain('data-attention-take="remote"');
    expect(html).not.toContain('aria-haspopup="menu"');
  });
});

describe("the model", () => {
  it("groups consecutive rows of a kind and keeps the server's order", () => {
    const sections = attentionSections([EVERY_KIND[0]!, row({ kind: "gate_pending", ref: "APP-9" }), EVERY_KIND[3]!]);
    expect(sections.map((section) => [section.kind, section.rows.length])).toEqual([
      ["gate_pending", 2],
      ["in_review", 1],
    ]);
  });

  it("routes each action: a ticket opens its detail, a run its page, a conflict asks", () => {
    expect(attentionGo(EVERY_KIND.find((r) => r.kind === "gate_pending")!)).toEqual({ to: "issue", workspace: "app", ref: "APP-1" });
    expect(attentionGo(EVERY_KIND.find((r) => r.kind === "pr_merged")!)).toEqual({ to: "issue", workspace: "app", ref: "APP-6" });
    expect(attentionGo(EVERY_KIND.find((r) => r.kind === "run_stopped")!)).toEqual({ to: "run", workspace: "app", runId: "0123456789ab" });
    expect(attentionGo(EVERY_KIND.find((r) => r.kind === "cloud_conflict")!)).toEqual({ to: "resolve", workspace: "app", conflictId: "c-1" });
    expect(ageText({ ageSeconds: 90 })).toBe("waiting 1m");
  });
});

it("shows the provider, Preview, Link existing and Open externally without a dismissal", () => {
  const external = row({ kind: "external_issue", label: "New external issues", ref: null,
    incoming: { key: "demo/app#386", id: "id", title: "Sample", source: "github.com/1", stale: false,
      state: "open", active: true, openedAt: "2026-11-25T00:00:00Z", url: "https://github.com/demo/app/issues/386",
      ref: { providerId: "github", host: "github.com", containerId: "1", scopeId: "host", kind: "issue", id: "386" } } });
  const html = renderToStaticMarkup(<AttentionLists list={list([external])} busy={null} handlers={noop} allWorkspaces />);
  for (const text of ["New external issues", 'data-provider="github"', "Preview", "Link existing", "Open externally"]) expect(html).toContain(text);
  expect(html).not.toContain("data-attention-dismiss");
});

/** The opening tag that carries `attribute`. */
const tag = (html: string, attribute: string) => {
  const at = html.indexOf(attribute);
  return at === -1 ? "" : html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
};
const values = (html: string, attribute: string) => [...html.matchAll(new RegExp(`${attribute}="([^"]*)"`, "g"))].map((match) => match[1]);

describe("a row's controls", () => {
  it("are one cluster on the right edge, with no column kept for a control the row does not have", () => {
    const html = lists();
    for (const r of EVERY_KIND) {
      const markup = rowHtml(html, r.key);
      const row = tag(markup, "data-attention-row");
      expect(row).not.toContain("28px");
      expect(row).toContain("_36px_auto]");
      // Compact: dot, text, controls. Never a fourth column.
      expect(row).toContain(" grid-cols-[6px_minmax(0,1fr)_auto] ");
      expect(markup).not.toContain("col-start-4");
      expect(row).toContain("inbox:pr-4");
      const order = [...markup.matchAll(/data-attention-(action|clear|dismiss)="/g)].map((match) => match[1]);
      expect(order).toEqual(r.dismissible ? ["action", "clear", "dismiss"] : ["action", "clear"]);
    }
    expect(renderToStaticMarkup(<InboxSkeleton />)).toContain("_36px_auto]");
  });

  it("offer Mark as read on every unread row, named after it, dismissible or not", () => {
    const html = lists();
    expect(values(html, "data-attention-clear")).toEqual(EVERY_KIND.map((r) => r.key));
    const clear = tag(html, 'data-attention-clear="app/gate_pending/APP-1"');
    expect(clear).toContain('aria-label="Mark as read: APP-1 Email as the second real channel"');
    expect(clear).toContain('title="Mark as read"');
    expect(html).not.toContain("data-attention-unread=");
  });

  it("offer no read controls where the page has none to act with", () => {
    const html = lists({ handlers: { act: () => {}, resolve: () => {}, dismiss: () => {} } });
    expect(html).not.toMatch(/data-attention-(clear|toolbar|unread)/);
  });
});

describe("the Unread and Cleared lists", () => {
  const cleared = new Set(["app/gate_pending/APP-1", "app/unblocked/WEB-2"]);

  it("draw a cleared row in the one and not the other, with the counts of both", () => {
    const unread = lists({ cleared });
    expect(values(unread, "data-attention-row")).toEqual(EVERY_KIND.map((r) => r.key).filter((key) => !cleared.has(key)));
    expect(unread).toMatch(/aria-pressed="true" data-attention-filter="unread"[^>]*>Unread<span[^>]*>7</);
    expect(unread).toMatch(/aria-pressed="false" data-attention-filter="cleared"[^>]*>Cleared<span[^>]*>2</);
    const read = lists({ cleared, view: "cleared" });
    expect(values(read, "data-attention-row")).toEqual([...cleared]);
    expect(values(read, "data-attention-section")).toEqual(["gate_pending", "unblocked"]);
  });

  it("draw a cleared row quietly, without the new dot, and offer Mark as unread", () => {
    const read = lists({ cleared, view: "cleared", isNew: () => true });
    expect(read).not.toContain("data-attention-new");
    expect(tag(read, "data-attention-row")).toContain("data-attention-cleared");
    const unread = tag(read, 'data-attention-unread="app/gate_pending/APP-1"');
    expect(unread).toContain('aria-label="Mark as unread: APP-1 Email as the second real channel"');
    expect(unread).toContain('title="Mark as unread"');
    expect(read).not.toContain("data-attention-clear=");
    // The row still does what it did: opening it and dismissing it are not the read mark's.
    expect(values(read, "data-attention-action")).toEqual(["review", "open"]);
    expect(values(read, "data-attention-dismiss")).toEqual(["app/unblocked/WEB-2"]);
  });

  it("act on a section from its header, beside the fold button and not inside it", () => {
    const html = lists({ cleared });
    expect(values(html, "data-attention-clear-section")).toEqual(values(html, "data-attention-section"));
    expect(tag(html, 'data-attention-clear-section="in_review"')).toContain('aria-label="Clear all in In review"');
    // No button opens before the one before it closed.
    expect(html).not.toMatch(/<button\b(?:(?!<\/button>)[\s\S])*<button\b/);
    const read = lists({ cleared, view: "cleared" });
    expect(values(read, "data-attention-unread-section")).toEqual(["gate_pending", "unblocked"]);
    expect(tag(read, "data-attention-unread-section")).toContain('aria-label="Mark all unread in Gates waiting on approval"');
    expect(read).not.toContain("data-attention-clear-section");
  });

  it("offer the act on everything for the list on screen only, and nothing when it is empty", () => {
    expect(lists({ cleared })).toContain("data-attention-clear-all");
    expect(lists({ cleared })).not.toContain("data-attention-unread-all");
    expect(lists({ cleared, view: "cleared" })).toContain("data-attention-unread-all");
    expect(lists({ cleared, view: "cleared" })).not.toContain("data-attention-clear-all");
    expect(lists({ view: "cleared" })).not.toContain("data-attention-unread-all");
    expect(lists({ cleared: new Set(EVERY_KIND.map((r) => r.key)) })).not.toContain("data-attention-clear-all");
  });

  it("say all caught up when everything here is cleared, with the ways on", () => {
    const html = lists({ cleared: new Set(EVERY_KIND.map((r) => r.key)), allWorkspaces: false, elsewhere: 3 });
    expect(html).toContain("All caught up");
    expect(html).not.toContain("Nothing is waiting on you");
    expect(buttons(html).some((button) => button.includes("Show 9 cleared"))).toBe(true);
    expect(buttons(html).some((button) => button.includes("3 waiting in other workspaces"))).toBe(true);
  });

  it("say nothing is cleared yet, and point back at what is unread", () => {
    const html = lists({ view: "cleared" });
    expect(html).toContain("Nothing cleared");
    expect(buttons(html).some((button) => button.includes("Show 9 unread"))).toBe(true);
  });

  it("keep the plain empty state, and no strip, when nothing waits at all", () => {
    for (const view of ["unread", "cleared"] as const) {
      const html = lists({ list: list([]), view, cleared });
      expect(html).toContain("Nothing is waiting on you");
      expect(html).not.toContain("data-attention-toolbar");
    }
  });

  it("point at the other workspaces from the Unread list only", () => {
    const props = { cleared, allWorkspaces: false, elsewhere: 4 };
    expect(lists(props)).toContain("4 more waiting in other workspaces.");
    expect(lists({ ...props, view: "cleared" })).not.toContain("more waiting in other workspaces");
  });
});

it("clears an external issue like any other row", () => {
  const external = row({ kind: "external_issue", label: "New external issues", ref: null, key: "app/external_issue/id",
    incoming: { key: "demo/app#386", id: "id", title: "Sample", source: "github.com/1", stale: false,
      state: "open", active: true, openedAt: "2026-11-25T00:00:00Z", url: "https://github.com/demo/app/issues/386",
      ref: { providerId: "github", host: "github.com", containerId: "1", scopeId: "host", kind: "issue", id: "386" } } });
  expect(tag(lists({ list: list([external]) }), "data-attention-clear=")).toContain('aria-label="Mark as read: 386 Title"');
  expect(tag(lists({ list: list([external]), cleared: new Set([external.key]), view: "cleared" }), "data-attention-unread=")).toContain('title="Mark as unread"');
});

it("says what was cleared in a status line, with Undo and Close", () => {
  const html = renderToStaticMarkup(<UndoBar change={{ to: "cleared", keys: ["a", "b", "c", "d"] }} onUndo={() => {}} onDismiss={() => {}} />);
  expect(html).toContain('role="status"');
  expect(html).toContain("Cleared 4 items");
  expect(buttons(html).map((button) => button.replace(/<[^>]*>/g, "") || /aria-label="([^"]*)"/.exec(button)?.[1])).toEqual(["Undo", "Close"]);
});
