/**
 * A Settings write syncs the workspace it wrote.
 *
 * `/api/settings` names its workspace in the BODY, which the post-write trigger cannot see
 * (it registers before the body is read and falls back to the query string). In hub mode that
 * synced the server's default workspace after an edit to another one, and synced a workspace
 * after a write to this machine's config.json, which journals nothing. The route records its
 * own targets.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AutoSyncScheduler } from "../src/core/cloud/auto-sync.js";
import { resolveJoinTarget } from "../src/core/cloud/share.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

const FIRST = "5eed0000-0000-4000-8000-0000000000a1";
const SECOND = "5eed0000-0000-4000-8000-0000000000b2";
const previousHome = process.env.STAPLE_HOME;
const dirs: string[] = [];
let ui: UiHandle | null = null;

afterEach(() => {
  ui?.close();
  ui = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
});

function tmp(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `staple-settings-sync-${label}-`));
  dirs.push(dir);
  return dir;
}

async function settle(ms = 150): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** A hub-mode server over two workspaces, recording every sync request it makes. */
async function serve(): Promise<{ post: (body: Record<string, unknown>) => Promise<Response>; writes: () => string[] }> {
  const home = tmp("home");
  process.env.STAPLE_HOME = home;
  // "aaa" sorts first, so it is the hub's default workspace: what a body-blind trigger syncs.
  for (const [repositoryId, name] of [
    [FIRST, "aaa"],
    [SECOND, "bbb"],
  ] as const) {
    resolveJoinTarget({
      home,
      cwd: tmp("nowhere"),
      link: { endpoint: "https://sync.example", repositoryId, name, prefix: null, sharedBy: null, invitedAs: null },
      create: true,
    });
  }
  const requested: Array<{ repositoryId: string; trigger: string }> = [];
  const scheduler = () =>
    ({
      request: async (target: { repositoryId: string }, trigger: string) => {
        requested.push({ repositoryId: target.repositoryId, trigger });
        return { status: "skipped", reason: "manual" };
      },
      stop: () => undefined,
      busy: false,
    }) as unknown as AutoSyncScheduler;
  ui = startUiServer({ port: 0, hub: true, autoSync: { scheduler } });
  await once(ui.server, "listening");
  const origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  const token = ui.token;
  return {
    post: (body) =>
      fetch(`${origin}/api/settings`, {
        method: "POST",
        headers: { "x-staple-token": token, "content-type": "application/json", origin },
        body: JSON.stringify(body),
      }),
    writes: () => requested.filter((r) => r.trigger === "post-write").map((r) => r.repositoryId),
  };
}

describe("a Settings write in hub mode", () => {
  it("syncs the workspace the body named, not the default one", async () => {
    const server = await serve();
    const response = await server.post({ ws: "bbb", target: "statuses", ops: [{ op: "rename", id: "todo", label: "To do" }] });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(((await response.json()) as { workspace: string }).workspace).toBe("bbb");
    await settle();
    expect(server.writes()).toEqual([SECOND]);
  });

  it("syncs nothing for a write to this machine's config.json", async () => {
    const server = await serve();
    const response = await server.post({
      ws: "bbb",
      target: "global",
      ops: [{ op: "set", key: "machine.attentionNotifications", value: true }],
    });
    expect(response.status, await response.clone().text()).toBe(200);
    await settle();
    expect(server.writes()).toEqual([]);
  });

  it("takes a write to this machine's config.json that names no workspace, and answers with this machine's halves alone", async () => {
    const server = await serve();
    const response = await server.post({ target: "global", ops: [{ op: "set", key: "machine.navigation", value: "graph,tree/queue" }] });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = (await response.json()) as { workspaces: unknown[]; global: { values: Record<string, { value: unknown }> } };
    expect(body.workspaces).toEqual([]);
    expect(body.global.values["machine.navigation"]!.value).toBe("graph,tree/queue");
    await settle();
    expect(server.writes()).toEqual([]);
    // A workspace's own settings still need its name.
    expect((await server.post({ target: "statuses", ops: [{ op: "rename", id: "todo", label: "To do" }] })).status).not.toBe(200);
  });

  it("syncs nothing when the store refuses the batch", async () => {
    const server = await serve();
    const response = await server.post({ ws: "bbb", target: "statuses", ops: [{ op: "remove", id: "nope" }] });
    expect(response.status).not.toBe(200);
    await settle();
    expect(server.writes()).toEqual([]);
  });
});
