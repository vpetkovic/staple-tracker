/**
 * `POST /api/batch`: one action over a tree selection, over real HTTP against a real store.
 *
 * Each row is written on its own with the single-row operation, so a row the action cannot
 * touch is named with its reason and the rows that can change do change. A one-row selection
 * must leave the task exactly as the single-row action does.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { asForeignPage } from "./fixtures/foreign-page.js";

let home: string;
let ui: UiHandle;
let origin: string;
let dbPath: string;

interface BatchAnswer {
  changed: string[];
  unchanged: Array<{ ref: string; reason: string }>;
}

async function post(path: string, body: unknown, init: { origin?: string; method?: string } = {}) {
  const headers = asForeignPage({ "x-staple-token": ui.token, "content-type": "application/json", origin: init.origin ?? origin }, origin);
  const res = await fetch(`${origin}${path}`, {
    method: init.method ?? "POST",
    headers,
    body: init.method === "GET" ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function batch(op: string, refs: string[], extra: Record<string, unknown> = {}): Promise<BatchAnswer> {
  const res = await post("/api/batch", { op, items: refs.map((ref) => ({ ref })), actor: "vp", ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as BatchAnswer;
}

/** A second connection to the file the server serves: fixtures in, facts out. */
function withStore<T>(run: (store: WorkspaceStore) => T): T {
  const ws = openWorkspace(dbPath);
  try {
    return run(ws.store);
  } finally {
    ws.store.db.close();
  }
}

function create(title: string, input: Record<string, unknown> = {}): string {
  return withStore((store) => store.createIssue({ title, ...input }).identifier);
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-batch-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "batch" });
  dbPath = ws.dbPath;
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: dbPath });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
});

afterAll(() => {
  ui?.close();
  rmSync(home, { recursive: true, force: true });
});

describe("the route is a write, gated like /api/action", () => {
  it("refuses a cross-origin POST", async () => {
    const ref = create("cross origin target");
    const res = await post("/api/batch", { op: "cancel", items: [{ ref }] }, { origin: "http://evil.example" });
    expect(res.status).toBe(403);
    expect(withStore((store) => store.getIssue(ref).status)).not.toBe("cancelled");
  });

  it("answers GET with 405", async () => {
    const res = await post("/api/batch", {}, { method: "GET" });
    expect(res.status).toBe(405);
  });

  it("refuses a request it cannot read, before touching any row", async () => {
    const ref = create("untouched by a bad request");
    for (const body of [
      { op: "archive", items: [{ ref }] },
      { op: "priority", priority: "urgent", items: [{ ref }] },
      { op: "label", label: "   ", items: [{ ref }] },
      { op: "cancel", items: [] },
      null,
      [],
    ]) {
      const res = await post("/api/batch", body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(res.body.code).toBe("validation");
    }
    expect(withStore((store) => store.getIssue(ref))).toMatchObject({ status: "backlog", priority: "medium", labels: [] });
  });
});

describe("a mixed selection: rows that can change do, the others are named", () => {
  it("cancel names an already cancelled row and a gated parent, and cancels the rest, done work included", async () => {
    const open = create("open work");
    const claimed = create("claimed work");
    const done = create("finished work");
    const gone = create("already cancelled work");
    const epic = create("parked epic", { kind: "epic" });
    withStore((store) => {
      store.checkoutIssue(claimed, "agent-1");
      store.updateIssue(done, { status: "done" }, "vp");
      store.updateIssue(gone, { status: "cancelled" }, "vp");
      store.createIssue({ title: "child of the parked epic", parent: epic });
      store.gateIssue(epic, { owner: "vp" }, "vp");
    });

    const answer = await batch("cancel", [open, gone, done, epic, claimed]);

    // A done task can be cancelled from its status menu, so it is from a selection too.
    expect(answer.changed).toEqual([open, done, claimed]);
    expect(answer.unchanged.map((row) => row.ref)).toEqual([gone, epic]);
    expect(answer.unchanged[0]!.reason).toBe("already cancelled");
    expect(answer.unchanged[1]!.reason).toMatch(/review gate/i);
    withStore((store) => {
      for (const ref of [open, claimed, done, gone]) expect(store.getIssue(ref).status).toBe("cancelled");
      expect(store.getIssue(epic).status).not.toBe("cancelled");
    });
  });

  it("queue appends in selection order, queues an epic, and names a replay and a refusal", async () => {
    withStore((store) => store.setSetting("queue.requireEstimate", true, "vp"));
    try {
      const first = create("estimated first", { estimatedSeconds: 3600 });
      const second = create("estimated second", { estimatedSeconds: 3600 });
      const unestimated = create("no estimate");
      const epic = create("an epic of estimated work", { kind: "epic" });
      withStore((store) => {
        store.createIssue({ title: "estimated child", parent: epic, estimatedSeconds: 1800 });
        store.queue().enqueue(first, {}, "vp");
      });

      const answer = await batch("queue", [second, first, unestimated, epic]);

      expect(answer.changed).toEqual([second, epic]);
      expect(answer.unchanged).toEqual([
        { ref: first, reason: "already queued" },
        { ref: unestimated, reason: expect.stringMatching(/has no estimate/) },
      ]);
      const plan = withStore((store) => store.queue().entries().map((entry) => entry.identifier));
      expect(plan.slice(-3)).toEqual([first, second, epic]);
      expect(plan).not.toContain(unestimated);
    } finally {
      withStore((store) => store.setSetting("queue.requireEstimate", false, "vp"));
    }
  });

  it("priority changes the rows that differ and names the ones already there and the missing one", async () => {
    const a = create("medium a");
    const b = create("already high", { priority: "high" });
    const answer = await batch("priority", [a, b, "BATCH-9999"], { priority: "high" });
    expect(answer.changed).toEqual([a]);
    expect(answer.unchanged).toEqual([
      { ref: b, reason: "already high priority" },
      { ref: "BATCH-9999", reason: expect.stringMatching(/BATCH-9999/) },
    ]);
    expect(withStore((store) => store.getIssue(a).priority)).toBe("high");
  });

  it("label adds to each row's own set and names a row that already wears it", async () => {
    const plain = create("no labels");
    const tagged = create("other labels", { labels: ["ui"] });
    const already = create("already labelled", { labels: ["bug"] });
    const answer = await batch("label", [plain, tagged, already], { label: " bug " });
    expect(answer.changed).toEqual([plain, tagged]);
    expect(answer.unchanged).toEqual([{ ref: already, reason: "already labelled bug" }]);
    withStore((store) => {
      expect(store.getIssue(plain).labels).toEqual(["bug"]);
      expect(store.getIssue(tagged).labels).toEqual(["ui", "bug"]);
      expect(store.getIssue(already).labels).toEqual(["bug"]);
    });
  });
});

/**
 * The task after the single-row action and the task after a one-row batch, side by side: the
 * same fields and the same events. Timestamps and ids differ by construction and are dropped.
 */
function footprint(ref: string): { issue: Record<string, unknown>; events: Array<{ kind: string; payload: unknown }> } {
  return withStore((store) => {
    const issue = store.getIssue(ref);
    const { id, identifier, title, createdAt, updatedAt, cancelledAt, completedAt, startedAt, ...rest } = issue as unknown as Record<string, unknown>;
    void id, identifier, title, createdAt, updatedAt, cancelledAt, completedAt, startedAt;
    const events = store
      .listEvents(0, 10_000)
      .filter((event) => event.issueId === issue.id)
      .map((event) => {
        const { identifier: _i, title: _t, rank: _r, position: _p, revision: _v, ...payload } = event.payload as Record<string, unknown>;
        return { kind: event.kind, payload, actor: event.actor };
      });
    return { issue: { ...rest, cancelled: cancelledAt !== null }, events };
  });
}

describe("a one-row selection does what the single-row action does", () => {
  it("cancel: the same status write as the row's status menu", async () => {
    const single = create("cancel me alone", { estimatedSeconds: 600 });
    const batched = create("cancel me in a batch", { estimatedSeconds: 600 });
    const res = await post("/api/action", { type: "status", status: "cancelled", ref: single, actor: "vp" });
    expect(res.status).toBe(200);
    expect(await batch("cancel", [batched])).toEqual({ changed: [batched], unchanged: [] });
    expect(footprint(batched)).toEqual(footprint(single));
  });

  it("cancel of a done task: the same as moving it to Cancelled from its status menu", async () => {
    const [single, batched] = [create("done, cancelled alone"), create("done, cancelled in a batch")];
    withStore((store) => {
      store.updateIssue(single, { status: "done" }, "vp");
      store.updateIssue(batched, { status: "done" }, "vp");
    });
    expect((await post("/api/action", { type: "status", status: "cancelled", ref: single, actor: "vp" })).status).toBe(200);
    expect(await batch("cancel", [batched])).toEqual({ changed: [batched], unchanged: [] });
    expect(footprint(batched)).toEqual(footprint(single));
    expect(withStore((store) => store.getIssue(batched).status)).toBe("cancelled");
  });

  it("priority: the same update as the drawer's priority editor", async () => {
    const single = create("prioritise me alone");
    const batched = create("prioritise me in a batch");
    expect((await post("/api/action", { type: "update", priority: "critical", ref: single, actor: "vp" })).status).toBe(200);
    expect(await batch("priority", [batched], { priority: "critical" })).toEqual({ changed: [batched], unchanged: [] });
    expect(footprint(batched)).toEqual(footprint(single));
  });

  it("label: the same update as the drawer's label editor adding one", async () => {
    const single = create("label me alone", { labels: ["ui"] });
    const batched = create("label me in a batch", { labels: ["ui"] });
    expect((await post("/api/action", { type: "update", labels: ["ui", "docs"], ref: single, actor: "vp" })).status).toBe(200);
    expect(await batch("label", [batched], { label: "docs" })).toEqual({ changed: [batched], unchanged: [] });
    expect(footprint(batched)).toEqual(footprint(single));
  });

  it("queue: the same entry as the row menu's Queue last", async () => {
    const single = create("queue me alone");
    const batched = create("queue me in a batch");
    const revision = withStore((store) => store.queue().view().revision);
    expect((await post("/api/queue/enqueue", { ref: single, baseRevision: revision, actor: "vp" })).status).toBe(200);
    expect(await batch("queue", [batched])).toEqual({ changed: [batched], unchanged: [] });
    expect(footprint(batched)).toEqual(footprint(single));
    // Both appended, by the same person, with the same note: only their place differs.
    const entries = withStore((store) => store.queue().entries());
    const [a, b] = [single, batched].map((ref) => entries.find((entry) => entry.identifier === ref)!);
    expect(entries.slice(-2).map((entry) => entry.identifier)).toEqual([single, batched]);
    expect({ addedBy: b!.addedBy, note: b!.note }).toEqual({ addedBy: a!.addedBy, note: a!.note });
  });

  it("a refused one-row selection reports the store's refusal instead of failing the request", async () => {
    const epic = create("parked alone", { kind: "epic" });
    withStore((store) => {
      store.createIssue({ title: "its child", parent: epic });
      store.gateIssue(epic, { owner: "vp" }, "vp");
    });
    const single = await post("/api/action", { type: "status", status: "cancelled", ref: epic, actor: "vp" });
    expect(single.status).toBe(409);
    const answer = await batch("cancel", [epic]);
    expect(answer.changed).toEqual([]);
    expect(answer.unchanged).toEqual([{ ref: epic, reason: single.body.message }]);
  });
});
