/**
 * Attachment bytes travel through the service's blob store, not inside the operation.
 *
 * Against a service that advertises `blobs`, attaching a file uploads its bytes before the
 * create is pushed, and the create goes without them, for every file up to the attach limit. A
 * device that receives the create fetches the bytes after applying it, a bounded number per sync.
 * Against an older service nothing changes: the bytes ride inside the create when they fit.
 */
import { afterEach, describe, expect, it } from "vitest";
import { ATTACH_INLINE_MAX_BYTES, ATTACH_MAX_BYTES, readAttachment, sha256Hex } from "../src/core/attachments.js";
import { BLOB_FETCH_FILES } from "../src/core/cloud/blob-sync.js";
import { pushOperations } from "../src/core/cloud/client.js";
import { parseEndpoint } from "../src/core/cloud/endpoint.js";
import { FAKE_BLOB_MAX_BYTES, FakeSyncServer } from "./fixtures/fake-sync-server.js";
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

  it("takes every file the client may attach", () => {
    expect(FAKE_BLOB_MAX_BYTES).toBe(ATTACH_MAX_BYTES);
  });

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
    expect(report.files).toEqual({ fetched: 1, unavailable: 0, remaining: 0 });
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
    expect((await reader.sync()).files).toEqual({ fetched: BLOB_FETCH_FILES, unavailable: 0, remaining: 2 });
    expect((await reader.sync()).files).toEqual({ fetched: 2, unavailable: 0, remaining: 0 });
    for (const file of files) expect(reader.store.readFile(file.id).bytes.toString()).toMatch(/^file \d+\n$/);
  }, 60_000);

  it("marks a file the service does not hold as local, and tells a reader so", async () => {
    const { server, writer, reader, issue } = await pair(true);
    const file = writer.store.attachFile(issue.identifier, { filename: "gone.txt", bytes: Buffer.from("gone\n"), author: "w" });
    await writer.sync();
    server.blobs.delete(file.sha256);

    reader.use();
    expect((await reader.sync()).files).toEqual({ fetched: 0, unavailable: 1, remaining: 0 });
    expect(readAttachment(reader.db, file.id)!.byteSync).toBe("local");
    expect(() => reader.store.readFile(file.id)).toThrow(/did not travel/);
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
