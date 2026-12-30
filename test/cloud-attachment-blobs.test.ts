/**
 * Attachment bytes travel through the service's blob store, not inside the operation.
 *
 * Against a service that advertises `blobs`, attaching a file uploads its bytes before the
 * create is pushed, and the create goes without them, for every file up to the attach limit. A
 * device that receives the create fetches the bytes after applying it, a bounded number per sync.
 * Against an older service nothing changes: the bytes ride inside the create when they fit.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ATTACH_INLINE_MAX_BYTES, readAttachment, sha256Hex } from "../src/core/attachments.js";
import { BLOB_FETCH_FILES, BLOB_MISS_LIMIT, BUDGETED_BLOB_BYTES, fetchMissingAttachmentBytes, uploadAttachmentBytes } from "../src/core/cloud/blob-sync.js";
import { cloudError } from "../src/core/cloud/errors.js";
import { AutoSyncScheduler } from "../src/core/cloud/auto-sync.js";
import { pushOperations } from "../src/core/cloud/client.js";
import { writeConnection } from "../src/core/cloud/connection.js";
import { credentialStoreFor } from "../src/core/cloud/credential-store.js";
import { type SyncOptions, type SyncReport, syncRepository } from "../src/core/cloud/sync.js";
import { openDb } from "../src/core/db.js";
import { bindJournal } from "../src/core/journal.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { parseEndpoint } from "../src/core/cloud/endpoint.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

const REPO = "a77a0000-0000-4000-8000-000000000597";

/** The attachment creates the service stored, as it stored them. */
function storedCreates(server: FakeSyncServer): Array<Record<string, unknown>> {
  return server.ops.filter((op) => op.entity === "attachment" && op.verb === "create").map((op) => op.payload as Record<string, unknown>);
}

describe("attachment bytes through the blob store", () => {
  let fleet: Fleet | null = null;

  afterEach(() => {
    fleet?.close();
    fleet = null;
  });

  async function pair(blobs: boolean) {
    const server = new FakeSyncServer({ repositoryId: REPO, blobs });
    fleet = new Fleet(server, REPO);
    const writer = fleet.machine("writer");
    const reader = fleet.machine("reader");
    writer.use();
    await writer.sync();
    reader.use();
    await reader.sync();
    writer.use();
    const issue = writer.store.createIssue({ title: "Evidence" });
    return { server, writer, reader, issue };
  }

  it("uploads each file before its create and pushes the create without bytes", async () => {
    const { server, writer, issue } = await pair(true);
    const small = writer.store.attachFile(issue.identifier, { filename: "shot.txt", bytes: Buffer.from("small evidence\n"), author: "w" });
    const large = writer.store.attachFile(issue.identifier, {
      filename: "clip.bin",
      bytes: Buffer.alloc(ATTACH_INLINE_MAX_BYTES + 1, 7),
      author: "w",
    });
    expect(large.byteSync).toBe("local");
    const callsBefore = server.calls.length;

    await writer.sync();

    expect([...server.blobs.keys()].sort()).toEqual([small.sha256, large.sha256].sort());
    expect(server.blobs.get(small.sha256)!.toString()).toBe("small evidence\n");
    const creates = storedCreates(server);
    expect(creates).toHaveLength(2);
    for (const payload of creates) {
      expect(payload).not.toHaveProperty("bytes");
      expect(payload.byteSync).toBe("inline");
    }
    // Uploaded first: both PUTs come before the push that carries the creates.
    const calls = server.calls.slice(callsBefore);
    const push = calls.indexOf("POST /v1/repos/:id/ops");
    const puts = calls.flatMap((call, index) => (call.startsWith("PUT /v1/repos/:id/blobs/") ? [index] : []));
    expect(puts).toHaveLength(2);
    expect(Math.max(...puts)).toBeLessThan(push);
    // The large file no longer stays where it was attached.
    expect(readAttachment(writer.db, large.id)!.byteSync).toBe("inline");
  }, 60_000);

  it("fetches the bytes after applying a create that arrives without them", async () => {
    const { writer, reader, issue } = await pair(true);
    const body = Buffer.alloc(ATTACH_INLINE_MAX_BYTES + 10, 3);
    const file = writer.store.attachFile(issue.identifier, { filename: "clip.bin", bytes: body, author: "w" });
    await writer.sync();

    reader.use();
    const report = await reader.sync();
    expect(report.files).toMatchObject({ fetched: 1, missed: 0, unavailable: 0, remaining: 0 });
    const copied = reader.store.readFile(file.id);
    expect(copied.bytes.equals(body)).toBe(true);
    expect(sha256Hex(copied.bytes)).toBe(file.sha256);
  }, 60_000);

  it("fetches a bounded number per sync and the rest on the next", async () => {
    const { writer, reader, issue } = await pair(true);
    const files = Array.from({ length: BLOB_FETCH_FILES + 2 }, (_, i) =>
      writer.store.attachFile(issue.identifier, { filename: `f${i}.txt`, bytes: Buffer.from(`file ${i}\n`), author: "w" }),
    );
    await writer.sync();

    reader.use();
    expect((await reader.sync()).files).toMatchObject({ fetched: BLOB_FETCH_FILES, unavailable: 0, remaining: 2 });
    expect((await reader.sync()).files).toMatchObject({ fetched: 2, unavailable: 0, remaining: 0 });
    for (const file of files) expect(reader.store.readFile(file.id).bytes.toString()).toMatch(/^file \d+\n$/);
  }, 60_000);

  it("asks again for a file the service does not hold, and takes it for local only after repeated misses", async () => {
    const { server, writer, reader, issue } = await pair(true);
    const file = writer.store.attachFile(issue.identifier, { filename: "gone.txt", bytes: Buffer.from("gone\n"), author: "w" });
    await writer.sync();
    server.blobs.delete(file.sha256);

    reader.use();
    for (let miss = 1; miss < BLOB_MISS_LIMIT; miss += 1) {
      expect((await reader.sync()).files).toMatchObject({ fetched: 0, missed: 1, unavailable: 0, remaining: 1 });
      expect(readAttachment(reader.db, file.id)!.byteSync).toBe("inline");
    }
    expect((await reader.sync()).files).toMatchObject({ fetched: 0, missed: 0, unavailable: 1, remaining: 0 });
    expect(readAttachment(reader.db, file.id)!.byteSync).toBe("local");
    expect(() => reader.store.readFile(file.id)).toThrow(/did not travel/);
  }, 60_000);

  it("still fetches a file that came back after a miss", async () => {
    const { server, writer, reader, issue } = await pair(true);
    const file = writer.store.attachFile(issue.identifier, { filename: "back.txt", bytes: Buffer.from("back\n"), author: "w" });
    await writer.sync();
    const held = server.blobs.get(file.sha256)!;
    server.blobs.delete(file.sha256);
    reader.use();
    expect((await reader.sync()).files).toMatchObject({ missed: 1 });
    server.blobs.set(file.sha256, held);
    expect((await reader.sync()).files).toMatchObject({ fetched: 1, missed: 0, remaining: 0 });
    expect(reader.store.readFile(file.id).bytes.toString()).toBe("back\n");
  }, 60_000);

  it("does not let files that keep failing starve older ones", async () => {
    const { server, writer, reader, issue } = await pair(true);
    // Oldest first, and only it is served; the BLOB_FETCH_FILES newer ones fill every page.
    const files = Array.from({ length: BLOB_FETCH_FILES + 1 }, (_, i) =>
      writer.store.attachFile(issue.identifier, { filename: `f${i}.txt`, bytes: Buffer.from(`file ${i}\n`), author: "w" }),
    );
    await writer.sync();
    for (const file of files.slice(1)) server.blobs.set(file.sha256, Buffer.from("corrupt"));
    reader.use();
    // The metadata first, with every download refused, so the reader can date the 20 newest.
    await reader.sync({ fetchImpl: withoutBlobDownloads(server.fetch) });
    for (const file of files.slice(1)) reader.db.prepare("UPDATE attachments SET created_at = ? WHERE id = ?").run("2099-01-01T00:00:00.000Z", file.id);

    expect((await reader.sync()).files).toMatchObject({ fetched: 0, missed: BLOB_FETCH_FILES });
    expect((await reader.sync()).files).toMatchObject({ fetched: 1 });
    expect(reader.store.readFile(files[0]!.id).bytes.toString()).toBe("file 0\n");
  }, 60_000);

  it("says a file is still to come while its bytes are on the way", async () => {
    const { writer, reader, issue } = await pair(true);
    const file = writer.store.attachFile(issue.identifier, { filename: "later.txt", bytes: Buffer.from("later\n"), author: "w" });
    await writer.sync();
    reader.use();
    await reader.sync({ fetchImpl: withoutBlobDownloads(fleet!.server.fetch) });
    expect(() => reader.store.readFile(file.id)).toThrow(/not been downloaded to this device yet/);
    await reader.sync();
    expect(reader.store.readFile(file.id).bytes.toString()).toBe("later\n");
  }, 60_000);

  it("sends the bytes inside the create to a service without a blob store, as before", async () => {
    const { server, writer, reader, issue } = await pair(false);
    const file = writer.store.attachFile(issue.identifier, { filename: "shot.txt", bytes: Buffer.from("inline\n"), author: "w" });
    await writer.sync();

    expect(server.calls.some((call) => call.includes("/blobs/"))).toBe(false);
    expect(storedCreates(server)[0]!.bytes).toBe(Buffer.from("inline\n").toString("base64"));
    reader.use();
    const report = await reader.sync();
    expect(report.files).toBeNull();
    expect(reader.store.readFile(file.id).bytes.toString()).toBe("inline\n");
    expect(server.calls.some((call) => call.includes("/blobs/"))).toBe(false);
  }, 60_000);
});

/** The service, except that every blob download is refused as a transient failure. */
function withoutBlobDownloads(inner: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET" && String(input).includes("/blobs/")) {
      return new Response(JSON.stringify({ code: "unavailable", message: "try later", retryable: true }), { status: 503 });
    }
    return inner(input, init);
  }) as typeof fetch;
}

describe("a full sync database", () => {
  it("reaches the person as the service's own words", async () => {
    const message =
      "the sync service is out of storage: its database is full, so nothing can be written until its operator frees space";
    const full = (async () =>
      new Response(JSON.stringify({ code: "unavailable", message, retryable: true }), { status: 503 })) as unknown as typeof fetch;
    await expect(
      pushOperations(
        parseEndpoint("https://sync.test.example"),
        { repositoryId: REPO, token: "t", deviceId: "d", epoch: null, ops: [] },
        { fetchImpl: full },
      ),
    ).rejects.toMatchObject({ code: "unavailable", message });
  });
});

describe("automatic sync, inside its budget", () => {
  let fleet: Fleet | null = null;
  afterEach(() => {
    fleet?.close();
    fleet = null;
  });

  const BUDGET: Partial<SyncOptions> = { budgetMs: 3_000 };
  const LARGE = Buffer.alloc(BUDGETED_BLOB_BYTES + 1, 5);

  async function pair() {
    const server = new FakeSyncServer({ repositoryId: REPO, blobs: true });
    fleet = new Fleet(server, REPO);
    const writer = fleet.machine("writer");
    const reader = fleet.machine("reader");
    writer.use();
    await writer.sync();
    reader.use();
    await reader.sync();
    writer.use();
    return { server, writer, reader };
  }

  it("sends what is queued ahead of a file too large for the budget, and leaves the file pending", async () => {
    const { server, writer } = await pair();
    const ahead = writer.store.createIssue({ title: "queued ahead" });
    const file = writer.store.attachFile(ahead.identifier, { filename: "clip.bin", bytes: LARGE, author: "w" });
    writer.store.createIssue({ title: "queued behind" });

    const budgeted = await writer.sync(BUDGET);
    expect(budgeted.files).toMatchObject({ uploaded: 0, deferred: true });
    expect(server.blobs.has(file.sha256)).toBe(false);
    expect(server.ops.some((op) => op.entity === "issue" && op.entityId === ahead.id)).toBe(true);
    expect(storedCreates(server)).toHaveLength(0);
    expect(budgeted.pending).toBe(2);

    const unbudgeted = await writer.sync();
    expect(unbudgeted.files).toMatchObject({ uploaded: 1, deferred: false });
    expect(unbudgeted.pending).toBe(0);
    expect(server.blobs.has(file.sha256)).toBe(true);
  }, 60_000);

  it("uploads a small file inside the budget", async () => {
    const { server, writer } = await pair();
    const issue = writer.store.createIssue({ title: "small" });
    const file = writer.store.attachFile(issue.identifier, { filename: "s.txt", bytes: Buffer.from("small\n"), author: "w" });
    expect((await writer.sync(BUDGET)).files).toMatchObject({ uploaded: 1, deferred: false });
    expect(server.blobs.has(file.sha256)).toBe(true);
  }, 60_000);

  it("downloads only small files inside the budget and leaves a large one for a sync without one", async () => {
    const { writer, reader } = await pair();
    const issue = writer.store.createIssue({ title: "files" });
    const small = writer.store.attachFile(issue.identifier, { filename: "s.txt", bytes: Buffer.from("small\n"), author: "w" });
    const large = writer.store.attachFile(issue.identifier, { filename: "clip.bin", bytes: LARGE, author: "w" });
    await writer.sync();

    reader.use();
    // The large file is the newest, so only the size cap keeps it out of a budgeted run.
    await reader.sync({ fetchImpl: withoutBlobDownloads(fleet!.server.fetch) });
    reader.db.prepare("UPDATE attachments SET created_at = ? WHERE id = ?").run("2099-01-01T00:00:00.000Z", large.id);
    expect((await reader.sync(BUDGET)).files).toMatchObject({ fetched: 1, remaining: 1 });
    expect(reader.store.readFile(small.id).bytes.toString()).toBe("small\n");
    expect(() => reader.store.readFile(large.id)).toThrow(/not been downloaded/);
    expect((await reader.sync()).files).toMatchObject({ fetched: 1, remaining: 0 });
    expect(reader.store.readFile(large.id).bytes.equals(LARGE)).toBe(true);
  }, 60_000);

  it("refreshes the member list before it spends the budget on files", async () => {
    const { server, writer, reader } = await pair();
    const issue = writer.store.createIssue({ title: "files" });
    writer.store.attachFile(issue.identifier, { filename: "s.txt", bytes: Buffer.from("small\n"), author: "w" });
    await writer.sync();
    const order: string[] = [];
    // The service, advertising members; their list is refused, which a sync shrugs off.
    const withMembers = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/members")) order.push("members");
      if (url.includes("/blobs/") && (init?.method ?? "GET") === "GET") order.push("blob");
      if (url.endsWith("/members")) return new Response(JSON.stringify({ code: "unavailable", message: "x", retryable: true }), { status: 503 });
      const response = await server.fetch(input, init);
      if (!url.endsWith("/v1/capabilities")) return response;
      return new Response(JSON.stringify({ ...(await response.json()), members: true }), { status: 200 });
    }) as typeof fetch;
    reader.use();
    await reader.sync({ ...BUDGET, fetchImpl: withMembers });
    expect(order).toEqual(["members", "blob"]);
  }, 60_000);
});

describe("a long-running surface's session tick", () => {
  /** The budgets each run of one trigger was given, when its budgeted run left a file behind. */
  async function budgetsOf(trigger: "session" | "post-write"): Promise<Array<number | undefined>> {
    const home = mkdtempSync(join(tmpdir(), "staple-blob-session-"));
    try {
      writeConnection(home, {
        schemaVersion: 1,
        repositoryId: REPO,
        endpoint: "https://sync.test.example",
        deviceId: "device-s",
        label: "s",
        credentialMechanism: "file",
        connectedAt: new Date().toISOString(),
        auto: true,
        backup: false,
        protocol: 1,
      });
      const budgets: Array<number | undefined> = [];
      const scheduler = new AutoSyncScheduler({
        home,
        syncImpl: async (_db, _id, options) => {
          budgets.push(options.budgetMs);
          const files = { uploaded: 0, deferred: budgets.length === 1, fetched: 0, missed: 0, unavailable: 0, remaining: 0 };
          return { files, pushed: { applied: 0 }, pulled: { operations: 0 }, pending: 1 } as unknown as SyncReport;
        },
      });
      expect((await scheduler.request({ db: {} as never, repositoryId: REPO }, trigger)).status).toBe("synced");
      return budgets;
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  it("sends a file its budgeted run had to leave behind, in a run without the budget", async () => {
    expect(await budgetsOf("session")).toEqual([10_000, undefined]);
  });

  it("is the only trigger that does: a command never outlives its budget", async () => {
    expect(await budgetsOf("post-write")).toEqual([3_000]);
  });
});

describe("a seed of a file too large to inline", () => {
  const homes: string[] = [];
  const stores: WorkspaceStore[] = [];
  afterEach(() => {
    for (const store of stores) store.db.close();
    stores.length = 0;
    for (const home of homes) rmSync(home, { recursive: true, force: true });
    homes.length = 0;
  });

  /** A device that attached its file before it connected, so the seed is what sends it. */
  function device(server: FakeSyncServer, deviceId: string, armed: boolean) {
    const home = mkdtempSync(join(tmpdir(), `staple-blob-seed-${deviceId}-`));
    homes.push(home);
    const db = openDb(":memory:");
    migrateWorkspace(db);
    writeStoredRepositoryId(db, REPO);
    bindJournal(db, armed ? deviceId : null);
    const store = new WorkspaceStore(db, "test", "TST");
    stores.push(store);
    credentialStoreFor(home, "file").write(REPO, `token-${deviceId}`);
    writeConnection(home, {
      schemaVersion: 1,
      repositoryId: REPO,
      endpoint: "https://sync.test.example",
      deviceId,
      label: deviceId,
      credentialMechanism: "file",
      connectedAt: "2026-10-01T00:00:00.000Z",
      auto: false,
      backup: false,
      protocol: 1,
    });
    server.enroll(deviceId, `token-${deviceId}`);
    return {
      db,
      store,
      sync: () => syncRepository(db, REPO, { home, fetchImpl: server.fetch, sleep: async () => undefined }),
      arm: () => bindJournal(db, deviceId),
    };
  }

  // Past what any operation can carry inline (512 KiB once base64), as a file up to 32 MiB may be.
  const BIG = Buffer.alloc(2 * ATTACH_INLINE_MAX_BYTES, 9);

  it("uploads it from this device's copy and seeds the create without bytes", async () => {
    const server = new FakeSyncServer({ repositoryId: REPO, blobs: true });
    const origin = device(server, "origin", false);
    const issue = origin.store.createIssue({ title: "Filed before connecting" });
    const file = origin.store.attachFile(issue.identifier, { filename: "big.bin", bytes: BIG, author: "o" });
    origin.db.prepare("UPDATE attachments SET byte_sync = 'inline' WHERE id = ?").run(file.id);
    origin.arm();
    await origin.sync();
    expect(storedCreates(server)[0]).not.toHaveProperty("bytes");
    expect(server.blobs.get(file.sha256)?.equals(BIG)).toBe(true);

    const other = device(server, "other", true);
    await other.sync();
    expect(other.store.readFile(file.id).bytes.equals(BIG)).toBe(true);
  }, 60_000);

  it("sends it in a heal, after a build that synchronized without seeding", async () => {
    const server = new FakeSyncServer({ repositoryId: REPO, blobs: true });
    const origin = device(server, "origin", false);
    const issue = origin.store.createIssue({ title: "Filed before connecting" });
    const file = origin.store.attachFile(issue.identifier, { filename: "big.bin", bytes: BIG, author: "o" });
    origin.db.prepare("UPDATE attachments SET byte_sync = 'inline' WHERE id = ?").run(file.id);
    origin.arm();
    // What the old build did: synchronize without seeding (the marker says it already had).
    origin.db.prepare("INSERT INTO meta (key, value) VALUES ('sync_seed', ?)").run(JSON.stringify({ repositoryId: REPO }));
    await origin.sync();
    origin.db.prepare("DELETE FROM meta WHERE key = 'sync_seed'").run();
    expect(storedCreates(server)).toHaveLength(0);

    const healed = await origin.sync();
    expect(healed.seed!.mode).toBe("heal");
    expect(storedCreates(server)[0]).not.toHaveProperty("bytes");
    expect(server.blobs.get(file.sha256)?.equals(BIG)).toBe(true);
  }, 60_000);

  it("seeds it as local to a service without a blob store", async () => {
    const server = new FakeSyncServer({ repositoryId: REPO });
    const origin = device(server, "origin", false);
    const issue = origin.store.createIssue({ title: "Filed before connecting" });
    const file = origin.store.attachFile(issue.identifier, { filename: "big.bin", bytes: BIG, author: "o" });
    origin.db.prepare("UPDATE attachments SET byte_sync = 'inline' WHERE id = ?").run(file.id);
    origin.arm();
    await origin.sync();
    expect(storedCreates(server)[0]).toMatchObject({ byteSync: "local" });
    expect(storedCreates(server)[0]).not.toHaveProperty("bytes");
  }, 60_000);
});

describe("concurrent blob-sync byte-budget and error-stop invariants", () => {
  it("enforces the byte budget strictly when downloading concurrently", async () => {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    try {
      const store = new WorkspaceStore(db, "test", "TST");
      const issue = store.createIssue({ title: "Budget cap" });
      const chunkSize = 256 * 1024; // 4 chunks === BUDGETED_BLOB_BYTES (1 MiB)
      const payloads = new Map<string, Uint8Array>();
      const ins = db.prepare(
        `INSERT INTO attachments (id, issue_id, filename, media_type, size, sha256, author, caption, byte_sync, created_at)
         VALUES (?, ?, ?, 'application/octet-stream', ?, ?, 'w', NULL, 'inline', ?)`,
      );
      for (let i = 0; i < 8; i++) {
        const buf = Buffer.alloc(chunkSize, i + 1);
        const sha = sha256Hex(buf);
        payloads.set(sha, buf);
        ins.run(`att_${i}`, issue.id, `f${i}.bin`, chunkSize, sha, `2026-11-01T00:00:0${i}.000Z`);
      }

      let downloadCalls = 0;
      let inFlight = 0;
      let maxInFlight = 0;
      const result = await fetchMissingAttachmentBytes(
        db,
        async (sha256) => {
          downloadCalls += 1;
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await new Promise((r) => setTimeout(r, 15));
            return payloads.get(sha256)!;
          } finally {
            inFlight -= 1;
          }
        },
        { budgeted: true, concurrency: 4 },
      );

      expect(result).toEqual({ fetched: 4, missed: 0, unavailable: 0, remaining: 4 });
      expect(downloadCalls).toBe(4);
      expect(maxInFlight).toBe(4);
    } finally {
      db.close();
    }
  });

  it("stops launching new downloads on non-not_found errors without counting misses", async () => {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    try {
      const store = new WorkspaceStore(db, "test", "TST");
      const issue = store.createIssue({ title: "Stop on 503" });
      const payloads = new Map<string, Uint8Array>();
      const ins = db.prepare(
        `INSERT INTO attachments (id, issue_id, filename, media_type, size, sha256, author, caption, byte_sync, created_at)
         VALUES (?, ?, ?, 'application/octet-stream', ?, ?, 'w', NULL, 'inline', ?)`,
      );
      for (let i = 0; i < 12; i++) {
        const buf = Buffer.from(`blob-payload-${i}`);
        const sha = sha256Hex(buf);
        payloads.set(sha, buf);
        ins.run(`att_${i}`, issue.id, `f${i}.txt`, buf.byteLength, sha, `2026-11-01T00:00:${String(i).padStart(2, "0")}.000Z`);
      }

      let calls = 0;
      const result = await fetchMissingAttachmentBytes(
        db,
        async (sha256) => {
          const n = ++calls;
          await new Promise((r) => setTimeout(r, 15));
          if (n >= 2) throw cloudError("unavailable", "service overloaded");
          return payloads.get(sha256)!;
        },
        { budgeted: false, concurrency: 3 },
      );

      expect(result.fetched).toBe(1);
      expect(result.missed).toBe(0);
      expect(result.unavailable).toBe(0);
      expect(result.remaining).toBe(11);
      // Worker 1 can start at most one additional file before worker 2's 503 lands;
      // the rest of the 12-file queue is never requested.
      expect(calls).toBeLessThanOrEqual(4);
    } finally {
      db.close();
    }
  });

  it("deduplicates concurrent uploads by sha256 and stops launching new uploads on error", async () => {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    try {
      const store = new WorkspaceStore(db, "test", "TST");
      const issue = store.createIssue({ title: "Upload concurrency" });

      // Duplicate content across 3 attachment creates -> uploaded once.
      const dupBytes = Buffer.from("shared-attachment-bytes");
      const dupSha = sha256Hex(dupBytes);
      const dupOps = [0, 1, 2].map((i) => {
        const att = store.attachFile(issue.identifier, { filename: `dup-${i}.txt`, bytes: dupBytes, author: "w" });
        return {
          opId: `op_dup_${i}`,
          entity: "attachment",
          entityId: att.id,
          verb: "create",
          payload: { id: att.id, sha256: dupSha, size: dupBytes.byteLength, byteSync: "local" },
          baseVersion: 0,
          createdAt: "2026-11-01T00:00:00.000Z",
          deviceId: "dev",
          protocol: 4,
        };
      });
      let dupUploads = 0;
      const deduped = await uploadAttachmentBytes(
        db,
        dupOps as never,
        { maxBytes: 1024 * 1024, budgeted: false, concurrency: 4 },
        async () => { dupUploads += 1; },
      );
      expect(dupUploads).toBe(1);
      expect(deduped.uploaded).toHaveLength(3);

      // Error on upload stops launching subsequent unique uploads.
      const uniqueOps = Array.from({ length: 10 }, (_, i) => {
        const b = Buffer.from(`unique-file-${i}`);
        const att = store.attachFile(issue.identifier, { filename: `u-${i}.txt`, bytes: b, author: "w" });
        return {
          opId: `op_u_${i}`,
          entity: "attachment",
          entityId: att.id,
          verb: "create",
          payload: { id: att.id, sha256: att.sha256, size: b.byteLength, byteSync: "local" },
          baseVersion: 0,
          createdAt: "2026-11-01T00:00:00.000Z",
          deviceId: "dev",
          protocol: 4,
        };
      });
      let uploadCalls = 0;
      await expect(
        uploadAttachmentBytes(
          db,
          uniqueOps as never,
          { maxBytes: 1024 * 1024, budgeted: false, concurrency: 2 },
          async () => {
            const n = ++uploadCalls;
            await new Promise((r) => setTimeout(r, 10));
            if (n === 1) throw cloudError("offline", "connection dropped");
          },
        ),
      ).rejects.toMatchObject({ code: "offline" });
      expect(uploadCalls).toBeLessThanOrEqual(2);
    } finally {
      db.close();
    }
  });
});
