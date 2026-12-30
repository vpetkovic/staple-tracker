import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FsBlobs } from "../src/adapters/fs-blobs.js";
import { BlobHashMismatchError } from "../src/ports.js";

const bytes = new Uint8Array(200_000).fill(42);
const expected = { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
const key = "repos/one/blobs/file";
const options = { maxRounds: 5 };
let dir: string;
let store: FsBlobs;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "blobs-"));
  store = new FsBlobs(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("publishes only complete files and supports concurrent identical retries", async () => {
  expect(await store.get(key)).toBeNull();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  const put = store.put(key, stream, expected);
  source.enqueue(bytes.subarray(0, 100_000));
  const temps = join(dir, "blobs/.tmp");
  await expect.poll(() => readdirSync(temps).map(f => statSync(join(temps, f)).size)).toEqual([100_000]);
  expect(await store.get(key)).toBeNull();
  source.enqueue(bytes.subarray(100_000));
  source.close();
  await Promise.all([put, store.put(key, bytes, expected), store.put(key, bytes, expected)]);
  await store.put(key, bytes, expected);
  expect(readdirSync(temps)).toEqual([]);
  expect(statSync(join(dir, "blobs", key)).mode & 0o777).toBe(0o600);
  const blob = await store.get(key);
  expect(blob?.size).toBe(bytes.length);
  expect(Buffer.from(await new Response(blob!.body).arrayBuffer()).equals(bytes)).toBe(true);
});

it("cleans up wrong digests, sizes and interrupted streams", async () => {
  for (const wrong of [{ ...expected, sha256: "0".repeat(64) }, { ...expected, size: 1 }, { ...expected, size: 300_000 }]) {
    await expect(store.put(key, bytes, wrong)).rejects.toBeInstanceOf(BlobHashMismatchError);
    expect(await store.get(key)).toBeNull();
  }
  const interrupted = new ReadableStream<Uint8Array>({ pull() { throw new Error("aborted"); } });
  await expect(store.put(key, interrupted, expected)).rejects.toThrow("aborted");
  expect(readdirSync(join(dir, "blobs/.tmp"))).toEqual([]);
});

it("sweeps abandoned uploads at startup without deleting stored files", async () => {
  await store.put(key, bytes, expected);
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { FsBlobs } from "./src/adapters/fs-blobs.ts";
    const store = new FsBlobs(process.argv[1]);
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(512)); } });
    setInterval(() => {}, 1000);
    await store.put("incomplete", body, { sha256: "", size: 1024 });
  `, dir]);
  const exit = once(child, "exit");
  try {
    const temps = join(dir, "blobs/.tmp");
    await expect.poll(() => readdirSync(temps).map(f => statSync(join(temps, f)).size)).toEqual([512]);
  } finally {
    child.kill("SIGKILL");
    await exit;
  }
  const restarted = new FsBlobs(dir);
  expect(readdirSync(join(dir, "blobs/.tmp"))).toEqual([]);
  expect(await restarted.get("incomplete")).toBeNull();
  await (await restarted.get(key))!.body.cancel();
});

it("purges only the prefix and keeps an open reader alive", async () => {
  const other = "repos/one-more/blobs/file";
  for (const name of [key, other, "repos/one/unrelated", "repos/one/keep"]) await store.put(name, bytes, expected);
  const reader = await store.get(key);
  expect(await store.deletePrefix("repos/one/blobs/", options)).toBe(true);
  expect(await store.get(key)).toBeNull();
  expect(Buffer.from(await new Response(reader!.body).arrayBuffer()).equals(bytes)).toBe(true);
  await (await store.get("repos/one/unrelated"))!.body.cancel();
  await store.deletePrefix("repos/one/un", options);
  expect(await store.get("repos/one/unrelated")).toBeNull();
  await (await store.get("repos/one/keep"))!.body.cancel();
  await (await store.get(other))!.body.cancel();
  await store.clear();
  expect(await store.get(other)).toBeNull();
});

it("rejects traversal, absolute keys and symlinks on reads, writes and purge", async () => {
  symlinkSync(dir, join(dir, "blobs/escape"));
  for (const name of ["../outside", "repos/../../outside", join(dir, "outside"), "escape/outside", ".tmp/file"]) {
    await expect(store.put(name, bytes, expected)).rejects.toThrow(/invalid blob/i);
    await expect(store.get(name)).rejects.toThrow(/invalid blob/i);
    await expect(store.deletePrefix(name, options)).rejects.toThrow(/invalid blob/i);
  }
});
