/**
 * `/api/poll` carries a 30-second clock bucket via the `x-staple-clock` response header separately
 * from `fingerprint` while work is started, keeping the JSON body contract unchanged.
 *
 * The page refetches data only when `fingerprint` moves (on real writes, driver/member/config
 * changes), never on a timer: refetching megabytes of issues/runs/queues every 30 seconds on an
 * idle tab just to tick elapsed/idle clocks wastes bandwidth and CPU. Instead, `fingerprint`
 * stays still across time while `x-staple-clock` carries a 30-second bucket whenever a workspace
 * has an active, review or gated ticket (and is omitted when nothing is started), so the browser
 * advances elapsed/idle displays locally.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

let home: string;
let ui: UiHandle;
let origin: string;
let token: string;
let dbPath: string;
let ref: string;
let epic: string;

/** A bucket boundary, so +29s stays in it and +30s crosses it. */
const T0 = 1_800_000_000_000 - (1_800_000_000_000 % 30_000);

async function pollAt(ms: number): Promise<{ fingerprint: string; clock: number | null; bodyKeys: string[] }> {
  vi.spyOn(Date, "now").mockReturnValue(ms);
  const res = await fetch(`${origin}/api/poll`, { headers: { "x-staple-token": token } });
  const body = (await res.json()) as { fingerprint: string };
  const rawClock = res.headers.get("x-staple-clock");
  const clock = rawClock === null ? null : Number(rawClock);
  return { fingerprint: body.fingerprint, clock, bodyKeys: Object.keys(body) };
}

function withStore(write: (store: WorkspaceStore) => void): void {
  const ws = openWorkspace(dbPath);
  try {
    write(ws.store);
  } finally {
    ws.store.db.close();
  }
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-ui-poll-clock-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "clock" });
  dbPath = ws.dbPath;
  ref = ws.store.createIssue({ title: "long run", status: "todo" }).identifier;
  epic = ws.store.createIssue({ title: "gated epic" }).identifier;
  ws.store.createIssue({ title: "gated child", parent: epic, status: "todo" });
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: dbPath });
  await once(ui.server, "listening");
  token = ui.token;
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  ui?.close();
  rmSync(home, { recursive: true, force: true });
});

describe("the poll clock decoupled from the data fingerprint", () => {
  it("keeps fingerprint still and clock null with nothing started, however much time passes", async () => {
    const first = await pollAt(T0);
    const later = await pollAt(T0 + 3_600_000);
    expect(first.bodyKeys).toEqual(["fingerprint", "runtime"]);
    expect(later.fingerprint).toBe(first.fingerprint);
    expect(first.clock).toBeNull();
    expect(later.clock).toBeNull();
  });

  const started: Array<[string, (store: WorkspaceStore) => void]> = [
    ["active", (store) => store.updateIssue(ref, { status: "in_progress", assignee: "agent" })],
    ["in review", (store) => store.updateIssue(ref, { status: "in_review" })],
    [
      "gated",
      (store) => {
        store.updateIssue(ref, { status: "done" });
        store.gateIssue(epic, { owner: "vp" });
      },
    ],
  ];
  for (const [label, move] of started) {
    it(`moves clock every 30 seconds while a ticket is ${label}, without moving fingerprint`, async () => {
      withStore(move);
      const now = await pollAt(T0);
      const soon = await pollAt(T0 + 29_000);
      const next = await pollAt(T0 + 30_000);
      expect(now.bodyKeys).toEqual(["fingerprint", "runtime"]);
      expect(now.clock).not.toBeNull();
      expect(soon.clock).toBe(now.clock);
      expect(next.clock).not.toBe(now.clock);
      // Fingerprint must NEVER move on an idle clock tick (prevents 30s refetch storms).
      expect(soon.fingerprint).toBe(now.fingerprint);
      expect(next.fingerprint).toBe(now.fingerprint);
    });
  }

  it("follows the configured category, not the built-in status names", async () => {
    withStore((store) => {
      store.approveGate(epic);
      store.addStatus({ id: "deploying", category: "active" });
      store.updateIssue(ref, { status: "deploying" });
    });
    const now = await pollAt(T0);
    const next = await pollAt(T0 + 30_000);
    expect(now.clock).not.toBeNull();
    expect(next.clock).not.toBe(now.clock);
    expect(next.fingerprint).toBe(now.fingerprint);
  });

  it("returns fresh x-staple-clock even on 304 Not Modified responses for /api/poll", async () => {
    vi.spyOn(Date, "now").mockReturnValue(T0);
    const first = await fetch(`${origin}/api/poll`, { headers: { "x-staple-token": token } });
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    const firstClock = first.headers.get("x-staple-clock");
    expect(etag).toBeTruthy();
    expect(firstClock).toBeTruthy();

    vi.spyOn(Date, "now").mockReturnValue(T0 + 30_000);
    const revalidated = await fetch(`${origin}/api/poll`, {
      headers: { "x-staple-token": token, "if-none-match": etag! },
    });
    expect(revalidated.status).toBe(304);
    const nextClock = revalidated.headers.get("x-staple-clock");
    expect(nextClock).toBeTruthy();
    expect(nextClock).not.toBe(firstClock);
    expect(Number(nextClock)).toBe(Number(firstClock) + 1);
  });

  it("returns clock to null once the work is done", async () => {
    withStore((store) => store.updateIssue(ref, { status: "done" }));
    const first = await pollAt(T0);
    const later = await pollAt(T0 + 3_600_000);
    expect(first.clock).toBeNull();
    expect(later.clock).toBeNull();
    expect(later.fingerprint).toBe(first.fingerprint);
  });
});
