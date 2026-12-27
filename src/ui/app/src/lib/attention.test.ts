/**
 * The Inbox's one read, narrowed to the page's workspace, and the count the rail and the tab
 * bar draw from it (lib/attention.ts).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttentionContext, forViewer, inboxBadgeForScope, scopeAttention, useInboxBadge } from "./attention";
import { markInboxCleared, markInboxUnread } from "./inbox-cleared-store";
import type { InboxSeen } from "./inbox-seen";
import { SessionContext, SessionNavContext, type SessionNav, type StapleSession } from "./session";
import type { AttentionList, AttentionRow } from "./types";

const row = (workspace: string, id: string) => ({ key: `${workspace}/gate_pending/${id}`, workspace, kind: "gate_pending", title: id, detail: "Approval requested", ref: id, ageSeconds: 10, action: { verb: "review" } }) as AttentionRow;
const all: AttentionList = {
  rows: [row("app", "APP-1"), row("web", "WEB-1"), row("app", "APP-2")],
  workspaces: ["app", "web", "gone"],
  failed: [{ workspace: "gone", message: "no database" }],
  now: "2026-11-26T18:00:00.000Z",
};

describe("scopeAttention", () => {
  it("is the whole read on All workspaces, with nothing elsewhere", () => {
    expect(scopeAttention(all, "")).toEqual({ list: all, elsewhere: 0 });
  });

  it("narrows to one workspace's rows, workspaces and failures, and counts what waits elsewhere", () => {
    const { list, elsewhere } = scopeAttention(all, "app");
    expect(list.rows.map((entry) => entry.key)).toEqual(["app/gate_pending/APP-1", "app/gate_pending/APP-2"]);
    expect(list.workspaces).toEqual(["app"]);
    expect(list.failed).toEqual([]);
    expect(elsewhere).toBe(1);
    expect(scopeAttention(all, "gone").list.failed).toEqual(all.failed);
  });
});

describe("inboxBadgeForScope", () => {
  const seen = (...keys: string[]): InboxSeen => ({ started: true, seen: keys });
  const none = seen();
  const busy: AttentionList = {
    ...all,
    rows: [row("app", "APP-1"), row("app", "APP-2"), ...Array.from({ length: 120 }, (_, i) => row("web", `WEB-${i}`))],
    workspaces: ["app", "web", "idle"],
    failed: [],
  };

  it("is nothing before the first read", () => {
    expect(inboxBadgeForScope(undefined, "", none)).toEqual({ waiting: 0, unseen: 0 });
    expect(inboxBadgeForScope(undefined, "app", none)).toEqual({ waiting: 0, unseen: 0 });
  });

  it("counts every workspace's rows on All workspaces", () => {
    expect(inboxBadgeForScope(busy, "", none)).toEqual({ waiting: 122, unseen: 122 });
  });

  it("counts only the chosen workspace's rows, however many wait in the others", () => {
    expect(inboxBadgeForScope(busy, "app", none)).toEqual({ waiting: 2, unseen: 2 });
    expect(inboxBadgeForScope(busy, "web", none).waiting).toBe(120);
  });

  it("is nothing in a workspace where nothing waits, while others have many", () => {
    expect(inboxBadgeForScope(busy, "idle", none)).toEqual({ waiting: 0, unseen: 0 });
  });

  it("counts what is new in the chosen workspace alone", () => {
    const state = seen("app/gate_pending/APP-1", "app/gate_pending/APP-2");
    expect(inboxBadgeForScope(all, "app", state)).toEqual({ waiting: 2, unseen: 0 });
    expect(inboxBadgeForScope(all, "web", state)).toEqual({ waiting: 1, unseen: 1 });
    expect(inboxBadgeForScope(all, "", state)).toEqual({ waiting: 3, unseen: 1 });
  });

  it("counts only decisions, even with many updates and other people's approvals", () => {
    const rows = [
      ...all.rows,
      { ...row("app", "APP-3"), kind: "unblocked" },
      { ...row("app", "APP-4"), triage: { owner: "Another reviewer", mine: false } },
      { ...row("app", "APP-5"), kind: "claim_silent" },
    ];
    expect(inboxBadgeForScope({ ...all, rows }, "app", none)).toEqual({ waiting: 2, unseen: 2 });
  });
});

describe("useInboxBadge", () => {
  const Badge = () => String(useInboxBadge().waiting);
  const read = { data: all, error: undefined, loading: false, reload: () => {} };
  const badge = createElement(AttentionContext, { value: read }, createElement(Badge));
  const session = (ws: string) => ({ ws }) as StapleSession;

  it("follows the page's workspace", () => {
    const at = (ws: string) => renderToStaticMarkup(createElement(SessionContext, { value: session(ws) }, badge));
    expect(at("app")).toBe("2");
    expect(at("gone")).toBe("0");
    expect(at("")).toBe("3");
  });

  it("reads the workspace from the nav half when the app provides it", () => {
    const nav = createElement(SessionNavContext, { value: session("web") as SessionNav }, badge);
    expect(renderToStaticMarkup(nav)).toBe("1");
  });

  it("counts every workspace outside a session", () => {
    expect(renderToStaticMarkup(badge)).toBe("3");
  });

  it("keeps required decisions counted even after a legacy bulk clear", () => {
    const at = (ws: string) => renderToStaticMarkup(createElement(SessionContext, { value: session(ws) }, badge));
    markInboxCleared(["app/gate_pending/APP-1", "web/gate_pending/WEB-1"]);
    try {
      expect(at("app")).toBe("2");
      expect(at("web")).toBe("1");
      expect(at("")).toBe("3");
    } finally {
      markInboxUnread(["app/gate_pending/APP-1", "web/gate_pending/WEB-1"]);
    }
    expect(at("app")).toBe("2");
  });
});

describe("personal decision evidence", () => {
  it("routes only known owners and keeps triage visible without a viewer", () => {
    const asks = { ...all, rows: [
      { ...row("app", "APP-1"), triage: { owner: " Kim " } },
      { ...row("app", "APP-2"), triage: { owner: "Alex" } },
      row("app", "APP-3"),
    ] };
    const count = (viewer?: string) => inboxBadgeForScope(forViewer(asks, viewer), "", { seen: [], started: true }).waiting;
    expect(count("kim")).toBe(2);
    expect(count()).toBe(3);
    expect(asks.rows[0]?.triage?.mine).toBeUndefined();
  });
});
