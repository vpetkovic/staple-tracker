/**
 * WHAT THE QUEUE PAGE READS, over HTTP against the real server.
 *
 *   - Every queue answer, read or write, carries the workspace's `queue.policy`.
 *   - `pickup=1` applies the member rung `queue next` applies: in a shared workspace another
 *     member's ticket reads `assigned_to_other_member` with the store's reason, instead of
 *     `eligible` on a list whose next pick silently skips it. A write asked the same way
 *     answers the same way.
 *   - `GET /api/queues` is every workspace's plan, one section each, in hub mode; each section
 *     is exactly that workspace's `/api/queue` answer, so nothing is merged.
 *   - `GET /api/queues?summary=1` is each plan in numbers with its next pick, counted by the
 *     page's own rule: what the navigation says about the queue.
 *
 * The member list is the cache file `writeMembersCache` writes, as in member-pickup.test.ts.
 * Everything is scratch: STAPLE_HOME is a temp dir and the server is in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MEMBERS_CACHE_VERSION, writeMembersCache } from "../src/core/cloud/members-cache.js";
import { QueueStore } from "../src/core/queue-store.js";
import { queueSummary, unfinishedAhead } from "../src/core/queue-summary.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

let home: string;
let ui: UiHandle;
let origin: string;
let markos: string;
let free: string;
let other: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-queue-reads-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";

  const shared = initWorkspace({ global: true, slug: "shared" });
  markos = shared.store.createIssue({ title: "Fix webhook retry", assignee: "marko" }).identifier;
  free = shared.store.createIssue({ title: "Supabase RLS for inbox" }).identifier;
  for (const ref of [markos, free]) shared.store.queue().enqueue(ref, {}, "vp");
  shared.store.setSetting("queue.policy", "strict", "vp");
  const { repository_id: repositoryId } = shared.store.db
    .prepare("SELECT repository_id FROM sync_state WHERE id = 1")
    .get() as { repository_id: string };
  shared.store.db.close();
  writeMembersCache(home, {
    version: MEMBERS_CACHE_VERSION,
    repositoryId,
    fetchedAt: "2026-11-06T12:00:00.000Z",
    self: { memberId: "mem-vp", deviceId: "this-machine" },
    members: [
      { memberId: "mem-vp", name: "VP", isOwner: true, removed: false, devices: [] },
      { memberId: "mem-marko", name: "marko", isOwner: false, removed: false, devices: [] },
    ],
  });

  const solo = initWorkspace({ global: true, slug: "solo" });
  other = solo.store.createIssue({ title: "Write the release notes" }).identifier;
  solo.store.queue().enqueue(other, {}, "vp");
  solo.store.db.close();

  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(() => {
  ui?.close();
  rmSync(home, { recursive: true, force: true });
});

async function get<T = any>(path: string): Promise<T> {
  const response = await fetch(`${origin}${path}`, { headers: { "x-staple-token": ui.token } });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

async function post<T = any>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "x-staple-token": ui.token, "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

const eligibilityOf = (view: { effective: Array<{ identifier: string; eligibility: string; reason: string | null }> }, ref: string) =>
  view.effective.find((row) => row.identifier === ref);

describe("one workspace's queue", () => {
  it("names the workspace's policy on a read", async () => {
    expect((await get("/api/queue?ws=shared")).policy).toBe("strict");
    expect((await get("/api/queue?ws=solo")).policy).toBe("advisory");
  });

  it("marks another member's ticket with the store's reason when the read asks for the member rung", async () => {
    const plain = await get("/api/queue?ws=shared&all=1");
    expect(eligibilityOf(plain, markos)?.eligibility).toBe("eligible");
    const pickup = await get("/api/queue?ws=shared&all=1&pickup=1");
    expect(eligibilityOf(pickup, markos)).toMatchObject({
      eligibility: "assigned_to_other_member",
      reason: `${markos} is assigned to marko, another member.`,
    });
    expect(eligibilityOf(pickup, free)?.eligibility).toBe("eligible");
    // The list now agrees with the pickup answer: its first eligible row is `queue next`'s.
    const next = await get("/api/queue/next?ws=shared");
    expect(next.next.identifier).toBe(free);
    expect(pickup.effective.find((row: { eligibility: string }) => row.eligibility === "eligible").identifier).toBe(free);
  });

  it("answers a write the way the write asked to be read, policy included", async () => {
    const { revision } = await get("/api/queue?ws=shared");
    const answer = await post("/api/queue/reorder", {
      ws: "shared",
      order: [free, markos],
      baseRevision: revision,
      all: true,
      pickup: true,
    });
    expect(answer.entries.map((entry: { identifier: string }) => entry.identifier)).toEqual([free, markos]);
    expect(eligibilityOf(answer, markos)?.eligibility).toBe("assigned_to_other_member");
    expect(answer.policy).toBe("strict");
  });
});

describe("every workspace's queue", () => {
  it("answers one section per workspace, each the same as that workspace's own read", async () => {
    const hub = await get("/api/queues?all=1&pickup=1");
    expect(hub.failed).toEqual([]);
    expect(hub.workspaces.map((section: { slug: string }) => section.slug).sort()).toEqual(["shared", "solo"]);
    for (const slug of ["shared", "solo"]) {
      const section = hub.workspaces.find((candidate: { slug: string }) => candidate.slug === slug);
      const own = await get(`/api/queue?ws=${slug}&all=1&pickup=1`);
      const { slug: _slug, prefix, ...rest } = section;
      // The identifier prefix, which is what a section's rows are numbered with.
      expect(own.entries[0].identifier.startsWith(`${prefix}-`)).toBe(true);
      expect(rest).toEqual(own);
    }
  });

  it("answers one workspace's section when a ws is named", async () => {
    const hub = await get("/api/queues?ws=solo");
    expect(hub.workspaces.map((section: { slug: string }) => section.slug)).toEqual(["solo"]);
    expect(hub.workspaces[0].entries.map((entry: { identifier: string }) => entry.identifier)).toEqual([other]);
  });
});

describe("every workspace's queue in numbers", () => {
  type Row = { slug: string; prefix: string; planned: number; ready: number; active: number; waiting: number; next: { ref: string; title: string; fromPlan: boolean; position: number | null; ahead: number } | null };
  const summary = async (slug: string, query = "&pickup=1") => {
    const { workspaces } = (await get(`/api/queues?summary=1&ws=${slug}${query}`)) as { workspaces: Row[] };
    expect(workspaces.map((row) => row.slug)).toEqual([slug]);
    return workspaces[0]!;
  };
  /** What the Queue page counts, from the read it makes. */
  const page = async (slug: string) => {
    const { planned, counts } = queueSummary((await get(`/api/queue?ws=${slug}&all=1&pickup=1`)).effective);
    return { planned, ready: counts.ready, active: counts.active, waiting: counts.waiting };
  };

  it("counts the plan as the Queue page does, and hands over the pick queue next answers", async () => {
    const { store } = initWorkspace({ global: true, slug: "busy" });
    const epic = store.createIssue({ title: "Checkout", kind: "epic" });
    const [done, held, free1, blocked] = ["Draw the form", "Validate as you type", "Send the receipt", "Keep the draft"].map((title) => store.createIssue({ title, parent: epic.identifier }));
    store.updateIssue(done!.id, { status: "done" });
    store.checkoutIssue(held!.id, "opus");
    store.setBlockedBy(blocked!.id, [free1!.identifier]);
    store.createIssue({ title: "Not in the plan" });
    store.queue().enqueue(done!.identifier, {}, "sam");
    store.queue().enqueue(epic.identifier, {}, "sam");
    const own = await summary("busy");
    expect(own).toMatchObject({ prefix: store.prefix, planned: 4, ready: 1, active: 1, waiting: 1 });
    expect(own).toMatchObject(await page("busy"));
    const { next } = await get("/api/queue/next?ws=busy");
    expect(own.next).toEqual({ ref: next.identifier, title: "Send the receipt", fromPlan: true, position: next.position, ahead: 1 });
    // As the page counts off its own read: one unfinished row is ahead, and the finished one is not.
    const section = await get("/api/queue?ws=busy&all=1&pickup=1");
    expect(unfinishedAhead(section.effective.slice(0, next.position - 1))).toHaveLength(1);
    expect(next.position).toBe(3);

    // Nothing in the plan can be taken: the pick comes from the open work after it.
    store.checkoutIssue(free1!.id, "sol");
    expect(await summary("busy")).toMatchObject({ planned: 4, ready: 0, active: 2, waiting: 1, next: { title: "Not in the plan", fromPlan: false, position: null } });

    // No plan at all: nothing to count, and still a pick.
    for (const ref of [done!.identifier, epic.identifier]) store.queue().dequeue(ref, {}, "sam");
    expect(await summary("busy")).toMatchObject({ planned: 0, ready: 0, active: 0, waiting: 0, next: { title: "Not in the plan", fromPlan: false } });
    store.db.close();
  });

  it("applies the member rung when asked, as the page's read does", async () => {
    expect(await summary("shared")).toMatchObject({ ready: 1, waiting: 1, next: { ref: free, fromPlan: true } });
    expect(await summary("shared")).toMatchObject(await page("shared"));
    expect(await summary("shared", "")).toMatchObject({ ready: 2, waiting: 0 });
  });

  it("answers for the actor asking, and refuses the names the listing refuses", async () => {
    const asked = "&actor=goal-run:somebody";
    const listing = await get(`/api/queues?ws=solo${asked}`);
    expect(listing.failed[0].message).toMatch(/not a usable actor name/);
    expect(await get(`/api/queues?summary=1&ws=solo${asked}`)).toEqual({ workspaces: [], failed: listing.failed });
    const read = vi.spyOn(QueueStore.prototype, "effectiveQueue");
    await get("/api/queues?summary=1&ws=solo&actor=opus");
    expect(read.mock.calls[0]![0]).toMatchObject({ actor: "opus", pickup: null });
    read.mockRestore();
  });

  it("answers every workspace without a ws, and names one that cannot be read without losing the rest", async () => {
    const all = await get("/api/queues?summary=1&pickup=1");
    expect(all.failed).toEqual([]);
    expect(all.workspaces.find((row: Row) => row.slug === "solo")).toMatchObject({ planned: 1, ready: 1, next: { ref: other } });
    expect(Object.keys(all.workspaces[0]).sort()).toEqual(["active", "next", "planned", "prefix", "ready", "slug", "waiting"]);
    const read = vi.spyOn(QueueStore.prototype, "effectiveQueue").mockImplementationOnce(() => { throw new Error("disk went away"); });
    const partial = await get("/api/queues?summary=1&pickup=1");
    read.mockRestore();
    expect(partial.failed).toEqual([{ workspace: all.workspaces[0].slug, message: "disk went away" }]);
    expect(partial.workspaces).toEqual(all.workspaces.slice(1));
  });
});
