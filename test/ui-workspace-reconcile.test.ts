/**
 * The all-workspaces server follows this computer's list of workspaces without a restart.
 *
 *   - It boots with no workspace at all: `/api/bootstrap` answers 200 with `workspaces: []`,
 *     the host, `registryVersion` and `allWorkspaces`, and the poll answers too.
 *   - A workspace added to the list is served on the next request; one removed from it,
 *     pointed at another database, or whose database is gone is closed and forgotten (its
 *     store, its integration store, its poll and pull request discovery state).
 *   - A request that names no workspace acts on the only one, and is refused as `validation`
 *     naming `ws` when there are none or several, instead of picking the first. This computer's
 *     own reads (the settings registry and config.json, sync status, Labs) answer with none.
 *   - A workspace whose database will not open never takes the page down: the others are
 *     served, the list reports it `unreadable` with the reason, and it is served once mended.
 *
 * Handles are observed through the process's own open files (`/proc/self/fd`, Linux), the
 * only place a store left open after removal shows from outside the server.
 */
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hub } from "../src/core/hub.js";
import { discoveryRuns } from "../src/core/integrations/pr-discovery.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

let home: string;
let ui: UiHandle | null = null;
let origin = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-reconcile-"));
  process.env.STAPLE_HOME = join(home, "staple-home");
});

afterEach(() => {
  ui?.close();
  ui = null;
  delete process.env.STAPLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

async function start(options: { hub: boolean; db?: string }): Promise<void> {
  ui = startUiServer({ port: 0, discoverPullRequests: true, ...options });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
}

async function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, { headers: { authorization: `Bearer ${ui!.token}`, ...headers } });
  return { status: response.status, body: await response.json() };
}

async function post(path: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ui!.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

/** A repo workspace in `<home>/<name>`, registered, with one issue titled `title`. */
function workspace(name: string, title: string): string {
  const dir = join(home, name);
  mkdirSync(dir, { recursive: true });
  const ws = initWorkspace({ dir, slug: name });
  ws.store.createIssue({ title });
  const dbPath = ws.dbPath;
  ws.store.db.close();
  return dbPath;
}

function withHub<T>(run: (hub: Hub) => T): T {
  const hub = Hub.open();
  try {
    return run(hub);
  } finally {
    hub.close();
  }
}

const FD_DIR = "/proc/self/fd";
const canSeeFds = existsSync(FD_DIR);

/** How many of this process's open files are `dbPath` (the database itself, not its -wal/-shm). */
function openCount(dbPath: string): number {
  let n = 0;
  for (const fd of readdirSync(FD_DIR)) {
    try {
      if (readlinkSync(join(FD_DIR, fd)) === dbPath) n += 1;
    } catch {
      /* closed while listing */
    }
  }
  return n;
}

/** Past the 250 ms window in which the server reuses its last read of the list. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

describe("an all-workspaces server with no workspace", () => {
  it("boots: bootstrap and poll answer 200, and a ws-less workspace read is a validation refusal", async () => {
    await start({ hub: true });
    const boot = await get("/api/bootstrap");
    expect(boot.status).toBe(200);
    expect(boot.body).toMatchObject({
      mode: "hub",
      workspaces: [],
      host: { name: hostname(), remote: false },
      allWorkspaces: null,
    });
    expect(typeof boot.body.registryVersion).toBe("string");

    const poll = await get("/api/poll");
    expect(poll.status).toBe(200);
    expect(poll.body.registryVersion).toBe(boot.body.registryVersion);

    expect((await get("/api/issues")).body).toEqual([]);
    const settings = await get("/api/settings");
    expect(settings.status).toBe(409);
    expect(settings.body).toMatchObject({ code: "validation", detail: { field: "ws", workspaces: [] } });
  });

  it("answers this computer's settings, sync status and Labs with nothing on the list", async () => {
    await start({ hub: true });
    const all = await get("/api/settings?all=1");
    expect(all.status).toBe(200);
    expect(all.body.workspaces).toEqual([]);
    expect(all.body.registry.categories.map((c: { id: string }) => c.id)).toContain("machine");
    expect(all.body.global).toMatchObject({ present: false });
    // A change to this computer's settings is still this computer's to make.
    const written = await post("/api/settings", { target: "global", ops: [{ op: "set", key: "machine.attentionNotifications", value: true }] });
    expect(written.status).toBe(200);
    expect(written.body.workspaces).toEqual([]);
    expect(written.body.global.values["machine.attentionNotifications"].value).toBe(true);

    const status = await get("/api/cloud/status");
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({ state: "disconnected", repositoryId: null });
    const labs = await get("/api/labs");
    expect(labs.status).toBe(200);
    // A workspace's own read still names one.
    expect((await get("/api/settings")).status).toBe(409);
  });

  it("serves a workspace added to the list after it started, and the poll moves", async () => {
    await start({ hub: true });
    const before = await get("/api/poll");
    workspace("acme-app", "Ship the beta");
    await settle();
    const after = await get("/api/poll");
    expect(after.body.registryVersion).not.toBe(before.body.registryVersion);
    expect(after.body.fingerprint).not.toBe(before.body.fingerprint);
    const boot = await get("/api/bootstrap");
    expect(boot.body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    expect(boot.body.registryVersion).toBe(after.body.registryVersion);
    // Exactly one workspace: a request that names none acts on it.
    expect((await get("/api/settings")).status).toBe(200);
  });
});

describe("an all-workspaces server whose list changes under it", () => {
  it("refuses a ws-less workspace read with several workspaces, and serves each named one", async () => {
    workspace("acme-app", "Alpha item");
    workspace("bolt-api", "Bolt item");
    await start({ hub: true });
    const refused = await get("/api/settings");
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "validation", detail: { field: "ws", workspaces: ["acme-app", "bolt-api"] } });
    expect(refused.body.message).toContain("ws");
    expect((await get("/api/settings?ws=bolt-api")).status).toBe(200);
    // Reads that span every workspace when none is named still do.
    expect((await get("/api/issues")).body.map((row: { issue: { title: string } }) => row.issue.title).sort()).toEqual(["Alpha item", "Bolt item"]);
  });

  it("answers this computer's integration reads with no workspace named, and refuses a workspace's", async () => {
    workspace("acme-app", "Alpha item");
    workspace("bolt-api", "Bolt item");
    await start({ hub: true });
    const connections = await post("/api/integrations/read", { action: "connections" });
    expect(connections.status).toBe(200);
    expect(connections.body.connections).toEqual([]);
    expect((await get("/api/integrations")).status).toBe(200);
    expect((await post("/api/integrations/read", { action: "mapping", allWorkspaces: true })).body.workspaces.map((w: { workspace: string }) => w.workspace)).toEqual(["acme-app", "bolt-api"]);
    const ref = (await get("/api/issues?ws=acme-app")).body[0].issue.identifier as string;
    const list = await post("/api/integrations/read", { action: "list", ref });
    expect(list.status).toBe(409);
    expect(list.body.code).toBe("validation");
    expect(await post("/api/integrations/read", { action: "list", ref, ws: "acme-app" })).toEqual({ status: 200, body: [] });
  });

  it.skipIf(!canSeeFds)("closes and forgets a workspace removed from the list", async () => {
    workspace("acme-app", "Alpha item");
    const bolt = workspace("bolt-api", "Bolt item");
    await start({ hub: true });
    await get("/api/poll"); // opens both, and starts pull request discovery on each
    expect(openCount(bolt)).toBeGreaterThan(0);
    await settle();
    expect(discoveryRuns.peek(bolt)).not.toBeNull();
    const before = (await get("/api/bootstrap")).body.registryVersion;

    withHub((hub) => hub.unregister("bolt-api"));
    await settle();
    const boot = await get("/api/bootstrap");
    expect(boot.body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    expect(boot.body.registryVersion).not.toBe(before);
    expect(openCount(bolt)).toBe(0);
    expect(discoveryRuns.peek(bolt)).toBeNull();
    expect((await get("/api/issues?ws=bolt-api")).status).toBe(404);
  });

  it.skipIf(!canSeeFds)("follows a workspace pointed at another database, and drops one whose database went missing", async () => {
    workspace("acme-app", "Alpha item");
    const bolt = workspace("bolt-api", "Bolt item");
    await start({ hub: true });
    expect((await get("/api/issues?ws=bolt-api")).body.map((row: { issue: { title: string } }) => row.issue.title)).toEqual(["Bolt item"]);

    // Repointed: the row now names a copy holding different work.
    const moved = workspace("bolt-api-moved", "Moved item");
    withHub((hub) => {
      const row = hub.list().find((e) => e.slug === "bolt-api")!;
      hub.unregister("bolt-api-moved");
      hub.repointPath({ slug: "bolt-api", prefix: row.prefix, path: moved, kind: "repo" });
    });
    await settle();
    expect((await get("/api/issues?ws=bolt-api")).body.map((row: { issue: { title: string } }) => row.issue.title)).toEqual(["Moved item"]);
    expect(openCount(bolt)).toBe(0);
    expect(openCount(moved)).toBeGreaterThan(0);

    // Missing: the database is no longer on this computer.
    const before = (await get("/api/poll")).body.registryVersion;
    renameSync(join(home, "bolt-api-moved"), join(home, "elsewhere"));
    await settle();
    const poll = await get("/api/poll");
    expect(poll.body.registryVersion).not.toBe(before);
    expect((await get("/api/issues?ws=bolt-api")).status).toBe(404);
    expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    expect(openCount(join(home, "elsewhere", ".staple", "staple.db"))).toBe(0);

    // Back where the list says: served again.
    renameSync(join(home, "elsewhere"), join(home, "bolt-api-moved"));
    await settle();
    expect((await get("/api/issues?ws=bolt-api")).body.map((row: { issue: { title: string } }) => row.issue.title)).toEqual(["Moved item"]);
  });

  it("keeps its stores open across polls while nothing changes", async () => {
    workspace("acme-app", "Alpha item");
    workspace("bolt-api", "Bolt item");
    await start({ hub: true });
    const first = await get("/api/poll");
    // Every list read past the 250 ms window reconciles; none may close (and reopen) a store.
    const close = vi.spyOn(DatabaseSync.prototype, "close");
    try {
      for (let i = 0; i < 3; i += 1) {
        await settle();
        const poll = await get("/api/poll");
        expect(poll.body.registryVersion).toBe(first.body.registryVersion);
        expect((await get("/api/issues?ws=acme-app")).status).toBe(200);
      }
      expect(close).not.toHaveBeenCalled();
    } finally {
      close.mockRestore();
    }
  });
});

describe("an all-workspaces server with a database that will not open", () => {
  /** Overwrite a workspace's database with bytes that are not a database. */
  function corrupt(dbPath: string): void {
    for (const suffix of ["-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
    writeFileSync(dbPath, "not a database ".repeat(512));
  }

  it("serves the others, reports the row unreadable, and serves it again once mended", async () => {
    workspace("acme-app", "Alpha item");
    const broken = workspace("bolt-api", "Bolt item");
    const good = join(home, "bolt-copy.db");
    copyFileSync(broken, good);
    corrupt(broken);
    await start({ hub: true });

    const boot = await get("/api/bootstrap");
    expect(boot.status).toBe(200);
    expect(boot.body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    const poll = await get("/api/poll");
    expect(poll.status).toBe(200);
    expect((await get("/api/issues")).body.map((row: { issue: { title: string } }) => row.issue.title)).toEqual(["Alpha item"]);
    const named = await get("/api/issues?ws=bolt-api");
    expect(named.status).toBe(404);
    expect(named.body.message).toContain('Workspace "bolt-api" cannot be opened');

    const inventory = await get("/api/hub/workspaces");
    expect(inventory.status).toBe(200);
    const row = inventory.body.workspaces.find((w: { slug: string }) => w.slug === "bolt-api");
    expect(row).toMatchObject({ state: "unreadable" });
    expect(row.problem).toMatch(/not a database/);
    expect(inventory.body.counts).toMatchObject({ total: 2, available: 1, unreadable: 1 });
    const attention = (await get("/api/attention")).body;
    expect(attention.workspaces).toContain("bolt-api");
    expect(attention.failed).toMatchObject([{ workspace: "bolt-api" }]);
    expect((await get("/api/attention?ws=acme-app")).body.failed).toEqual([]);

    // Mended: within the retry window the poll and bootstrap leave it alone; the list's next
    // fresh read (the Workspaces page opening) opens it again, and the list's version moves so
    // every open tab re-reads it.
    copyFileSync(good, broken);
    await settle();
    expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    const stale = (await get("/api/poll")).body.registryVersion;
    expect((await get("/api/hub/workspaces")).body.counts).toMatchObject({ available: 2, unreadable: 0 });
    expect((await get("/api/attention")).body.failed).toEqual([]);
    expect((await get("/api/poll")).body.registryVersion).not.toBe(stale);
    expect((await get("/api/issues?ws=bolt-api")).body.map((r: { issue: { title: string } }) => r.issue.title)).toEqual(["Bolt item"]);
    expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app", "bolt-api"]);
  });

  it("tries a broken database again once the retry window has passed, not on every poll", async () => {
    workspace("acme-app", "Alpha item");
    const broken = workspace("bolt-api", "Bolt item");
    const good = join(home, "bolt-copy.db");
    copyFileSync(broken, good);
    corrupt(broken);
    await start({ hub: true });
    expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    copyFileSync(good, broken);
    await settle();
    expect((await get("/api/poll")).status).toBe(200);
    expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    const now = Date.now();
    const later = vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
    try {
      expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app", "bolt-api"]);
    } finally {
      later.mockRestore();
    }
  });

  it.skipIf(!canSeeFds)("leaves no handle open on a database that fails after it opens", async () => {
    workspace("acme-app", "Alpha item");
    const broken = workspace("bolt-api", "Bolt item");
    // Opens as a database, then fails: its identity is gone.
    const raw = new DatabaseSync(broken);
    raw.exec("DELETE FROM meta WHERE key = 'slug'");
    raw.close();
    await start({ hub: true });
    for (let i = 0; i < 4; i += 1) {
      const inventory = await get("/api/hub/workspaces");
      expect(inventory.body.workspaces.find((w: { slug: string }) => w.slug === "bolt-api")).toMatchObject({ state: "unreadable" });
    }
    expect(openCount(broken)).toBe(0);
  });

  it("keeps serving when a broken database joins the list while it runs", async () => {
    workspace("acme-app", "Alpha item");
    await start({ hub: true });
    const before = await get("/api/poll");
    corrupt(workspace("bolt-api", "Bolt item"));
    await settle();
    const poll = await get("/api/poll");
    expect(poll.status).toBe(200);
    expect(poll.body.registryVersion).not.toBe(before.body.registryVersion);
    expect((await get("/api/bootstrap")).body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
    expect((await get("/api/hub/workspaces")).body.counts).toMatchObject({ unreadable: 1 });
    // Removed from the list: forgotten, and the page carries on.
    withHub((hub) => hub.unregister("bolt-api"));
    await settle();
    expect((await get("/api/hub/workspaces")).body.counts).toMatchObject({ total: 1, unreadable: 0 });
    expect((await get("/api/issues?ws=bolt-api")).body.message).toBe('No available workspace "bolt-api"');
  });
});

describe("a single-workspace server", () => {
  it.skipIf(!canSeeFds)("closes the integration store of a workspace removed from the list", async () => {
    const acme = workspace("acme-app", "Alpha item");
    const bolt = workspace("bolt-api", "Bolt item");
    await start({ hub: false, db: acme });
    const mapping = await post("/api/integrations/read", { action: "mapping", allWorkspaces: true });
    expect(mapping.status).toBe(200);
    expect(openCount(bolt)).toBeGreaterThan(0);

    withHub((hub) => hub.unregister("bolt-api"));
    await settle();
    expect((await post("/api/integrations/read", { action: "mapping", allWorkspaces: true })).status).toBe(200);
    expect(openCount(bolt)).toBe(0);

    const boot = await get("/api/bootstrap");
    expect(boot.body).toMatchObject({ mode: "workspace", registryVersion: null, allWorkspaces: null });
    expect(boot.body.workspaces.map((w: { slug: string }) => w.slug)).toEqual(["acme-app"]);
  });

  it("names the host and says when the page is open from another device", async () => {
    const acme = workspace("acme-app", "Alpha item");
    await start({ hub: false, db: acme });
    expect((await get("/api/bootstrap", { origin })).body.host).toEqual({ name: hostname(), remote: false });
    expect((await get("/api/bootstrap", { origin: "http://phone.example.ts.net:4440" })).body.host.remote).toBe(true);
    // What a real page sends: no Origin (same-origin GET), no Referer (no-referrer), and the
    // forwarder's Host rewritten to loopback; the page names its own origin.
    expect((await get("/api/bootstrap", { "x-staple-page-origin": "http://phone.example.ts.net:4440" })).body.host.remote).toBe(true);
    expect((await get("/api/bootstrap", { "x-staple-page-origin": origin })).body.host.remote).toBe(false);
    expect((await get("/api/bootstrap", { origin: "null" })).body.host.remote).toBe(false);
  });
});
