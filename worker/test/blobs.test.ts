/**
 * Attachment bytes live in R2, never in D1.
 *
 * The routes a current client uploads and downloads through, the push that takes an older
 * client's inline bytes out of the operation before it is stored, and the purge that removes
 * them with the repository. What every test here pins in the end is the same fact: the `ops`
 * and `fold_versions` rows hold metadata only.
 */
import { blobKeys, blobs, env, fetchService, worker } from "./harness.js";
import { beforeEach, describe, expect, it } from "vitest";
import { blobKey } from "../src/blob-key.js";
import { BLOB_MAX_BYTES } from "../src/limits.js";
import { DEVICE, ORIGIN, OTHER_REPO, REPO, base64, call, envelope, expectError, hexDigest as hex, jsonOf, pushOps, seedRepo } from "./helpers.js";

const FILE = new TextEncoder().encode("evidence: the screenshot bytes");

async function attachmentCreate(bytes: Uint8Array, options: { inline: boolean; clientSeq?: number; entityId?: string }) {
  const payload: Record<string, unknown> = {
    issueId: "00000000-0000-4000-8000-000000000001",
    filename: "shot.txt",
    mediaType: "text/plain",
    size: bytes.byteLength,
    sha256: await hex(bytes),
    author: null,
    caption: null,
    byteSync: "inline",
    createdAt: "2026-11-28T00:00:00.000Z",
  };
  if (options.inline) payload.bytes = base64(bytes);
  return envelope({
    protocol: 4,
    entity: "attachment",
    entityId: options.entityId ?? "file-1",
    verb: "create",
    baseVersion: null,
    clientSeq: options.clientSeq ?? 1,
    payload,
  });
}

/** A PUT of raw bytes, with the Content-Length the Worker sizes it from. */
function putBlob(token: string, sha256: string, bytes: Uint8Array, headers: Record<string, string> = {}, repoId = REPO) {
  return fetchService(`${ORIGIN}/v1/repos/${repoId}/blobs/${sha256}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Staple-Protocol": "5",
      "Staple-Device": DEVICE,
      "Content-Type": "application/octet-stream",
      "Content-Length": String(bytes.byteLength),
      ...headers,
    },
    body: bytes,
  });
}

let token: string;

beforeEach(async () => {
  token = await seedRepo();
});

describe("GET /v1/capabilities", () => {
  it("advertises the blob store and its ceiling", async () => {
    const body = await jsonOf(await call("/v1/capabilities"));
    expect(body.blobs).toEqual({ maxBytes: BLOB_MAX_BYTES });
    expect(BLOB_MAX_BYTES).toBe(32 * 1024 * 1024);
  });
});

describe("PUT and GET /v1/repos/{repoId}/blobs/{sha256}", () => {
  it("stores the bytes under the repository and serves them back", async () => {
    const sha = await hex(FILE);
    const put = await putBlob(token, sha, FILE);
    expect(put.status).toBe(200);
    expect(await jsonOf(put)).toEqual({ sha256: sha, size: FILE.byteLength });

    const object = await blobs.get(blobKey(REPO, sha));
    expect(object).not.toBeNull();
    expect(new Uint8Array(await new Response(object!.body).arrayBuffer())).toEqual(FILE);

    const got = await call(`/v1/repos/${REPO}/blobs/${sha}`, { token, protocol: 5 });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(got.headers.get("content-length")).toBe(String(FILE.byteLength));
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(FILE);
  });

  it("is idempotent: the same bytes again are the same answer", async () => {
    const sha = await hex(FILE);
    expect((await putBlob(token, sha, FILE)).status).toBe(200);
    expect((await putBlob(token, sha, FILE)).status).toBe(200);
    const listed = await blobKeys(`repos/${REPO}/`);
    expect(listed).toEqual([blobKey(REPO, sha)]);
  });

  it("refuses bytes that are not what the hash names, and stores nothing", async () => {
    const wrong = await hex(new TextEncoder().encode("something else"));
    await expectError(await putBlob(token, wrong, FILE), "validation", 400);
    expect(await blobs.get(blobKey(REPO, wrong))).toBeNull();
  });

  it("refuses a name that is not a SHA-256", async () => {
    await expectError(await putBlob(token, "not-a-hash", FILE), "validation", 400);
    await expectError(await call(`/v1/repos/${REPO}/blobs/ABC`, { token, protocol: 5 }), "validation", 400);
  });

  it("refuses a malformed percent-encoding in the name as validation, not as a failure to retry", async () => {
    await expectError(await call(`/v1/repos/${REPO}/blobs/%E0%A4%A`, { token, protocol: 5 }), "validation", 400);
  });

  it("refuses a body past the ceiling from Content-Length, before reading it", async () => {
    const sha = await hex(FILE);
    const refused = await expectError(
      await putBlob(token, sha, FILE, { "Content-Length": String(BLOB_MAX_BYTES + 1) }),
      "payload_too_large",
      413,
    );
    expect(refused.maxBytes).toBe(BLOB_MAX_BYTES);
  });

  it("answers not_found for bytes it does not hold", async () => {
    const sha = await hex(FILE);
    await expectError(await call(`/v1/repos/${REPO}/blobs/${sha}`, { token, protocol: 5 }), "not_found", 404);
  });

  it("needs the repository's credential, and never serves another repository's bytes", async () => {
    const sha = await hex(FILE);
    expect((await putBlob(token, sha, FILE)).status).toBe(200);
    await expectError(await call(`/v1/repos/${REPO}/blobs/${sha}`, { token: "stpl_wrong", protocol: 5 }), "auth", 401);

    const other = await seedRepo(OTHER_REPO);
    await expectError(await call(`/v1/repos/${OTHER_REPO}/blobs/${sha}`, { token: other, protocol: 5, repoId: OTHER_REPO }), "not_found", 404);
    // A credential for one repository cannot name the other in the path.
    await expectError(await putBlob(other, sha, FILE), "forbidden", 403);
  });
});

describe("push takes an older client's inline bytes out of the operation", () => {
  it("writes them to R2 and stores the create, and its fold, without them", async () => {
    const op = await attachmentCreate(FILE, { inline: true });
    const pushed = await pushOps([op], { token, protocol: 4 });
    expect(pushed.status).toBe(200);
    expect((await jsonOf(pushed)).results[0].status).toBe("applied");

    const sha = await hex(FILE);
    const object = await blobs.get(blobKey(REPO, sha));
    expect(new Uint8Array(await new Response(object!.body).arrayBuffer())).toEqual(FILE);

    const stored = await env.DB.prepare(`SELECT payload FROM ops WHERE repo_id = ?1 AND entity = 'attachment'`)
      .bind(REPO)
      .first<{ payload: string }>();
    const payload = JSON.parse(stored!.payload);
    expect(payload).not.toHaveProperty("bytes");
    expect(payload).toMatchObject({ sha256: sha, size: FILE.byteLength, byteSync: "inline", filename: "shot.txt" });

    // The push folds what it wrote; a snapshot reads the fold. Neither holds the bytes.
    const snapshot = await jsonOf(await call(`/v1/repos/${REPO}/snapshot`, { token, protocol: 5 }));
    const entity = snapshot.entities.find((e: { entity: string }) => e.entity === "attachment");
    expect(entity.state).not.toHaveProperty("bytes");
    expect(entity.state.sha256).toBe(sha);
    const folded = await env.DB.prepare(`SELECT state FROM fold_versions WHERE repo_id = ?1 AND entity = 'attachment'`)
      .bind(REPO)
      .all<{ state: string }>();
    expect(folded.results.length).toBeGreaterThan(0);
    for (const row of folded.results) expect(JSON.parse(row.state)).not.toHaveProperty("bytes");

    const page = await jsonOf(await call(`/v1/repos/${REPO}/ops`, { token, protocol: 5 }));
    expect(page.ops[0].payload).not.toHaveProperty("bytes");
  });

  it("leaves a create that already carries no bytes alone", async () => {
    const op = await attachmentCreate(FILE, { inline: false });
    expect((await pushOps([op], { token, protocol: 4 })).status).toBe(200);
    expect(await blobKeys(`repos/${REPO}/`)).toEqual([]);
  });

  it.each([
    ["size", new TextEncoder().encode("tampered")],
    ["hash", FILE.map((b, i) => (i === 0 ? b ^ 1 : b))],
  ])("stores a create whose bytes do not match its %s without them, as local, and takes the rest of the batch", async (_what, bytes) => {
    const op = await attachmentCreate(FILE, { inline: true });
    (op.payload as Record<string, unknown>).bytes = base64(bytes);
    const after = envelope({ clientSeq: 2, protocol: 4 });
    const pushed = await pushOps([op, after], { token, protocol: 4 });
    expect(pushed.status).toBe(200);
    expect((await jsonOf(pushed)).results.map((r: { status: string }) => r.status)).toEqual(["applied", "applied"]);
    const stored = await env.DB.prepare(`SELECT payload FROM ops WHERE repo_id = ?1 AND entity = 'attachment'`)
      .bind(REPO)
      .first<{ payload: string }>();
    const payload = JSON.parse(stored!.payload);
    expect(payload).not.toHaveProperty("bytes");
    expect(payload).toMatchObject({ byteSync: "local", sha256: await hex(FILE) });
    expect(await blobKeys(`repos/${REPO}/`)).toEqual([]);
  });
});

describe("a Worker deployed without its bucket", () => {
  const { BLOBS: _none, ...bare } = env;
  const fetchBare = (path: string) =>
    worker.fetch(
      new Request(`${ORIGIN}${path}`, { headers: { Authorization: `Bearer ${token}`, "Staple-Protocol": "5", "Staple-Device": DEVICE } }),
      bare,
    );

  it("advertises no blob store and answers blob requests as unavailable, never as missing", async () => {
    expect((await jsonOf(await fetchBare("/v1/capabilities"))).blobs).toBeUndefined();
    const refused = await expectError(await fetchBare(`/v1/repos/${REPO}/blobs/${await hex(FILE)}`), "unavailable", 503);
    expect(refused.retryable).toBe(true);
  });
});

describe("purge", () => {
  it("deletes the repository's bytes and no other repository's", async () => {
    const sha = await hex(FILE);
    expect((await putBlob(token, sha, FILE)).status).toBe(200);
    await blobs.put(blobKey(OTHER_REPO, sha), FILE, { sha256: sha, size: FILE.byteLength });

    const purged = await call(`/v1/repos/${REPO}`, { method: "DELETE", token, body: { confirm: REPO } });
    expect(purged.status).toBe(200);
    expect(await blobKeys(`repos/${REPO}/`)).toEqual([]);
    const kept = await blobs.get(blobKey(OTHER_REPO, sha));
    expect(kept).not.toBeNull();
    expect(new Uint8Array(await new Response(kept!.body).arrayBuffer())).toEqual(FILE);
  });
});
