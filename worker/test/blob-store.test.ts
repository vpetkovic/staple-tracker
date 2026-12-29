import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { deleteRepositoryBlobs, putBlob } from "../src/blobs.js";
import { BlobHashMismatchError, type BlobStore } from "../src/ports.js";
import { DEVICE, ORIGIN, REPO } from "./helpers.js";

const session = { repoId: REPO, deviceId: DEVICE, epoch: 1, lastSeq: 0, vocabulary: null, digest: new ArrayBuffer(32) };
const hash = "a".repeat(64);

function store() {
  return {
    put: vi.fn<BlobStore["put"]>(),
    get: vi.fn<BlobStore["get"]>(),
    deletePrefix: vi.fn<BlobStore["deletePrefix"]>(),
  };
}

it("passes the stream, size and digest to the store and translates only typed mismatches", async () => {
  const BLOBS = store();
  const upload = () => new Request(ORIGIN, { method: "PUT", headers: { "Content-Length": "3" }, body: "abc" });
  const request = upload();
  await putBlob(request, { DB: env.DB, BLOBS }, session, hash);
  expect(BLOBS.put).toHaveBeenCalledWith(`repos/${REPO}/blobs/${hash}`, request.body, { sha256: hash, size: 3 });

  BLOBS.put.mockRejectedValueOnce(new BlobHashMismatchError());
  await expect(putBlob(upload(), { DB: env.DB, BLOBS }, session, hash)).rejects.toMatchObject({ code: "validation" });
  const failure = new Error("checksum service unavailable");
  BLOBS.put.mockRejectedValueOnce(failure);
  await expect(putBlob(upload(), { DB: env.DB, BLOBS }, session, hash)).rejects.toBe(failure);
});

it("asks again after five rounds of an unfinished repository purge", async () => {
  const BLOBS = store();
  BLOBS.deletePrefix.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await deleteRepositoryBlobs({ DB: env.DB, BLOBS }, REPO)).toBe(false);
  expect(BLOBS.deletePrefix).toHaveBeenCalledWith(`repos/${REPO}/blobs/`, { maxRounds: 5 });
  expect(await deleteRepositoryBlobs({ DB: env.DB, BLOBS }, REPO)).toBe(true);
});
