/** Static markup and accessibility for decision groups, waiting work and updates. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AttentionList, AttentionRow } from "@/lib/types";
import { AttentionLists, type AttentionHandlers } from "./AttentionView";
import { ageText, attentionGo, attentionSections } from "./attention-model";
import { actOnRow, InboxRow, InboxSection, InboxSkeleton, UndoBar } from "./InboxParts";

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
  const at = html.indexOf(`data-attention-row="${key}"`);
  if (at === -1) throw new Error(`No row for ${key}`);
  const start = html.lastIndexOf("<", at);
  const next = html.slice(start + 1).search(/<div role="listitem"|<section/);
  return next === -1 ? html.slice(start) : html.slice(start, start + 1 + next);
};

describe("the Inbox", () => {
  it("defaults to decisions, with pending and resubmitted approvals in the same subgroup", () => {
    const html = lists();
    expect(values(html, "data-attention-filter")).toEqual(["needs", "waiting", "updates"]);
    expect(tag(html, 'data-attention-filter="needs"')).toContain('aria-selected="true"');
    expect([...html.matchAll(/<section aria-label="([^"]*)"/g)].map(match => match[1])).toEqual([
      "Approvals", "Blocked on you", "Sync conflicts", "Reviews ready", "Merged PRs",
    ]);
    expect(values(html, "data-attention-kind")).toEqual([
      "gate_pending", "gate_resubmitted", "person_blocked", "cloud_conflict", "in_review", "pr_merged",
    ]);
    expect(html).toContain("waiting 2h");
    expect(values(lists({ view: "waiting" }), "data-attention-kind")).toEqual(["claim_silent"]);
    const updates = lists({ view: "updates" });
    expect(values(updates, "data-attention-kind")).toEqual(["unblocked", "run_stopped"]);
    expect(updates).toContain("run 01234567");
  });

  it("gives each row a visible next step and a full accessible name", () => {
    const html = lists();
    const action = (key: string) => buttons(rowHtml(html, key)).find(button => button.includes("data-attention-action"));
    expect(action("app/gate_pending/APP-1")).toContain('aria-label="Review APP-1 Email as the second real channel"');
    expect(action("app/gate_resubmitted/APP-2")).toContain(">Review changes<");
    expect(action("app/person_blocked/APP-3")).toContain('aria-label="Unblock APP-3 Title"');
    expect(action("app/pr_merged/APP-6")).toContain(">Verify and finish<");
    expect(action("app/cloud_conflict/APP-5")).toContain('aria-label="Resolve APP-5 Title"');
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

  it("offers a separate acknowledgement on recovery and urgent notices, never on a live incident or approval", () => {
    const events = [
      row({ kind: "run_stopped", runId: "stopped", triage: { stopReason: "budget" }, dismissible: true }),
      row({ kind: "follow_up_urgent", ref: "APP-2", dismissible: true }),
      row({ kind: "run_stalled", runId: "live" }),
      row({ kind: "gate_pending", ref: "APP-3" }),
    ];
    const html = lists({ list: list(events), handlers: { ...noop, acknowledge: () => {} } });
    expect(values(html, "data-inbox-acknowledge")).toEqual(["app/follow_up_urgent/APP-2", "app/run_stopped/APP-1"]);
    expect(html).not.toMatch(/data-attention-(clear|dismiss)/);
  });

  it("offers Dismiss only on the kinds a person may dismiss, and nothing that takes a silent claim over", () => {
    expect(lists()).not.toContain("data-attention-dismiss");
    expect(values(lists({ view: "updates" }), "data-attention-dismiss")).toEqual(["app/unblocked/WEB-2", "app/run_stopped/0123456789ab"]);
    expect(rowHtml(lists({ view: "waiting" }), "app/claim_silent/APP-4")).not.toMatch(/steal|take over|release/i);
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
    expect(html).toContain('aria-label="Look APP-9 Title"');
  });

  it("keeps Mark handled focusable while the acknowledgement is saving", () => {
    const urgent = row({ kind: "follow_up_urgent", ref: "APP-2", dismissible: true });
    const html = lists({ list: list([urgent]), handlers: { ...noop, acknowledge: () => {} }, busy: urgent.key });
    const button = buttons(html).find(b => b.includes("data-inbox-acknowledge"));
    expect(button).toContain('aria-disabled="true"');
    expect(button).not.toMatch(/ disabled=""/);
  });

  it("dims the busy row and marks its buttons disabled without taking them out of the focus order", () => {
    const html = lists({ view: "updates", busy: "app/unblocked/WEB-2" });
    const busy = rowHtml(html, "app/unblocked/WEB-2");
    expect(busy).toContain("opacity-60");
    // `aria-disabled`, not `disabled`: disabling the focused button would drop the focus to the page.
    for (const button of buttons(busy)) {
      expect(button).toContain('aria-disabled="true"');
      expect(button).not.toMatch(/ disabled=""/);
    }
    expect(rowHtml(html, "app/run_stopped/0123456789ab")).not.toContain("opacity-60");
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
    expect(html).toContain("Nothing needs you right now");
    expect(html).not.toContain("waiting in other workspaces");
  });

  it("shows the next return time at zero and avoids implying updates are waiting for a decision", () => {
    const until = Date.parse("2030-05-01T09:00:00Z");
    const html = lists({ list: list([EVERY_KIND[0]!]), snoozed: new Map([["app/gate_pending/APP-1", until]]) });
    expect(html).toContain("Nothing needs you right now");
    expect(html).toContain("Next reminder");
    expect(html).toContain(new Date(until).toISOString());
    expect(ageText({ ageSeconds: 90, lane: "updates" })).toBe("1m ago");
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
  for (const text of ["External issues", 'data-provider="github"', "Preview", "Link existing", "Open externally"]) expect(html).toContain(text);
  expect(html).not.toContain("data-attention-dismiss");
});

/** The opening tag that carries `attribute`. */
const tag = (html: string, attribute: string) => {
  const at = html.indexOf(attribute);
  return at === -1 ? "" : html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
};
const values = (html: string, attribute: string) => [...html.matchAll(new RegExp(`${attribute}="([^"]*)"`, "g"))].map((match) => match[1]);

describe("update controls", () => {
  const cleared = new Set(["app/gate_pending/APP-1", "app/unblocked/WEB-2"]);

  it("only offers read controls on Updates, including by subgroup and whole tab", () => {
    expect(lists()).not.toMatch(/data-attention-(clear|unread)/);
    expect(lists({ view: "waiting" })).not.toMatch(/data-attention-(clear|unread)/);
    const html = lists({ view: "updates" });
    expect(values(html, "data-attention-clear")).toEqual(["app/unblocked/WEB-2", "app/run_stopped/0123456789ab"]);
    expect(values(html, "data-attention-clear-section")).toEqual(["unblocked", "run_stopped"]);
    expect(html).toContain("data-attention-clear-all");
    expect(html).not.toContain("data-attention-unread");
    expect(html).not.toMatch(/<button\b(?:(?!<\/button>)[\s\S])*<button\b/);
  });

  it("keeps navigation available without write handlers", () => {
    const html = lists({ view: "updates", handlers: { act: () => {}, resolve: () => {}, dismiss: () => {} } });
    expect(html).not.toMatch(/data-attention-(clear|unread)/);
    expect(html).toContain("data-attention-toolbar");
  });

  it("counts uncleared updates independently of pending decisions and waiting work", () => {
    const html = lists({ cleared });
    expect(buttons(html).filter(b => b.includes("data-attention-filter")).map(b => b.replace(/<[^>]*>/g, "")))
      .toEqual(["Needs you6", "Waiting1", "Updates1"]);
    expect(values(html, "data-attention-kind")).toContain("gate_pending");
    const unread = lists({ cleared, view: "updates" });
    expect(values(unread, "data-attention-kind")).toEqual(["run_stopped"]);
    const read = lists({ cleared, view: "updates", updateView: "cleared" });
    expect(values(read, "data-attention-unread")).toEqual(["app/unblocked/WEB-2"]);
    expect(values(read, "data-attention-unread-section")).toEqual(["unblocked"]);
    expect(read).toContain("data-attention-unread-all");
    expect(read).not.toMatch(/data-attention-clear(?:-section|-all)?=/);
    expect(read).toContain("Mark unread");
  });

  it("never hides a decision even after every legacy key was cleared", () => {
    const all = new Set(EVERY_KIND.map(r => r.key));
    expect(lists({ cleared: all })).toContain("Approvals");
    const html = lists({ view: "updates", cleared: all });
    expect(html).toContain("No unread updates");
    expect(html).toContain("Show 2 read");
    expect(html).not.toContain("data-attention-clear-all");
  });

  it("keeps a path to the other update filter and to other workspaces", () => {
    const html = lists({ view: "updates", updateView: "cleared" });
    expect(html).toContain("No read updates");
    expect(html).toContain("Show 2 unread");
    const props = { allWorkspaces: false, elsewhere: 4 };
    expect(lists(props)).toContain("4 more waiting in other workspaces.");
    expect(lists({ ...props, view: "updates" })).not.toContain("more waiting in other workspaces");
  });

  it("keeps all three tabs reachable at zero and names the outstanding work", () => {
    const waiting = row({ kind: "claim_silent" });
    const update = row({ kind: "unblocked" });
    const needs = lists({ list: list([waiting, update]) });
    expect(needs).toContain("Nothing needs you right now");
    expect(needs).toContain("1 waiting · 1 unread update");
    for (const view of ["needs", "waiting", "updates"] as const) {
      const html = lists({ list: list([]), view });
      expect(values(html, "data-attention-filter")).toEqual(["needs", "waiting", "updates"]);
      expect(html).not.toContain("data-attention-section");
    }
  });
});

it("offers a wake time and early return in Waiting, without marking decisions read", () => {
  const handlers = { ...noop, snooze: () => {} };
  const html = lists({ handlers });
  expect(html).toContain('data-attention-snooze="group"');
  expect(rowHtml(html, "app/gate_pending/APP-1")).toContain('data-attention-snooze="row"');
  expect(rowHtml(html, "app/cloud_conflict/APP-5")).not.toContain("data-attention-snooze");
  const snoozed = new Map([["app/gate_pending/APP-1", Date.parse("2030-05-01T09:00:00.000Z")]]);
  expect(lists({ handlers, snoozed })).not.toContain("Email as the second real channel");
  const waiting = lists({ handlers, snoozed, view: "waiting" });
  expect(waiting).toContain("Snoozed");
  expect(waiting).toContain("2030-05-01T09:00:00.000Z");
  expect(waiting).toContain("Wake now");
  expect(waiting).not.toContain("data-attention-clear");
});

it("opens self-owned holds and overlaps inline, and links to a ticket on someone else's hold", () => {
  const events: string[] = [];
  const handlers = { ...noop, act: () => events.push("ticket") };
  for (const event of [
    row({ kind: "person_blocked", triage: { hold: true, mine: true } }),
    row({ kind: "overlap" }),
    row({ kind: "person_blocked", triage: { hold: true, mine: false } }),
  ]) {
    actOnRow(event, { busy: false, expanded: false }, handlers, open => events.push(open ? "opened" : "closed"));
  }
  expect(events).toEqual(["opened", "opened", "ticket"]);
});

it("uses an accessible loading state", () => {
  const html = renderToStaticMarkup(<InboxSkeleton />);
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain("Loading");
});

it("says what was cleared in a status line, with Undo and Close", () => {
  const html = renderToStaticMarkup(<UndoBar change={{ to: "cleared", keys: ["a", "b", "c", "d"] }} onUndo={() => {}} onDismiss={() => {}} />);
  expect(html).toContain('role="status"');
  expect(html).toContain("Marked 4 items read");
  expect(buttons(html).map((button) => button.replace(/<[^>]*>/g, "") || /aria-label="([^"]*)"/.exec(button)?.[1])).toEqual(["Undo", "Close"]);
});

describe("decision safety", () => {
  it("keeps a pending approval visible even when every old key was cleared", () => {
    const gate = EVERY_KIND[0]!;
    const html = lists({ list: list([gate]), cleared: new Set([gate.key]) });
    expect(values(html, "data-attention-kind")).toEqual(["gate_pending"]);
    expect(values(html, "data-attention-filter")).toEqual(["needs", "waiting", "updates"]);
    expect(html).not.toMatch(/data-attention-(clear|dismiss)/);
  });

  it("avoids promising zero when the read is partial or stale", () => {
    for (const html of [
      lists({ list: { ...list([]), failed: [{ workspace: "app", message: "offline" }] } }),
      lists({ list: list([]), stale: true }),
    ]) {
      expect(html).toContain("Inbox incomplete");
      expect(html).not.toMatch(/Nothing needs you right now|All caught up/);
    }
  });

  it("shows an overlap as an expandable update without a generic dismissal", () => {
    const overlap = row({
      kind: "overlap", detail: "test/run-hook.test.ts", dismissible: true,
      meta: { pairKey: "p", issueId: "1", otherRepositoryId: "other", otherIssueId: "2", otherIdentifier: "APP-2", files: ["test/run-hook.test.ts"] },
    });
    const html = lists({ list: list([overlap]), view: "updates" });
    expect(values(html, "data-attention-kind")).toEqual(["overlap"]);
    expect(buttons(html).some(button => button.includes("View evidence") && button.includes('aria-expanded="false"'))).toBe(true);
    expect(html).not.toMatch(/Proceed anyway|data-attention-dismiss/);
  });
});
