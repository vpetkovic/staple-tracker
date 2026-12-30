import { createHash, randomUUID } from "node:crypto";
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { AwsClient } from "aws4fetch";
import { afterEach, expect, it } from "vitest";
import { S3Blobs, s3Config } from "../src/adapters/s3-blobs.js";
import { BlobHashMismatchError, type BlobStore } from "../src/ports.js";

const config = {
  S3_ENDPOINT: "https://storage.example",
  S3_BUCKET: "test-bucket",
  S3_REGION: "us-east-1",
  S3_ACCESS_KEY_ID: randomUUID(),
  S3_SECRET_ACCESS_KEY: randomUUID(),
  S3_FORCE_PATH_STYLE: "1",
};
const key = "repos/a/blobs/file";
const bytes = Buffer.alloc(256 * 1024, 42);
const expected = { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };

it("validates each S3 setting without disclosing its value", () => {
  for (const name of Object.keys(config)) {
    expect(() => s3Config({ ...config, [name]: "" })).toThrow(name);
  }
  expect(() => s3Config({ ...config, S3_ENDPOINT: "ftp://bad" })).toThrow("S3_ENDPOINT");
  expect(() => s3Config({ ...config, S3_ENDPOINT: "https://user:pass@example.org" })).toThrow("S3_ENDPOINT");
  expect(() => s3Config({ ...config, S3_FORCE_PATH_STYLE: "maybe" })).toThrow("S3_FORCE_PATH_STYLE");
  expect(s3Config({ ...config, S3_FORCE_PATH_STYLE: "0" }).bucketUrl).toBe("https://test-bucket.storage.example/");
});

const servers = new Set<ReturnType<typeof createServer>>();
afterEach(() => {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  servers.clear();
});

async function provider(handle: RequestListener): Promise<BlobStore> {
  const server = createServer(handle);
  servers.add(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const socket = server.address();
  if (!socket || typeof socket === "string") throw new Error("No port");
  return new S3Blobs(s3Config({ ...config, S3_ENDPOINT: "http://127.0.0.1:" + socket.port }));
}

async function roundTrip(store: BlobStore) {
  expect(await store.get(key)).toBeNull();
  const empty = { size: 0, sha256: createHash("sha256").digest("hex") };
  await store.put(key, new Blob([]).stream(), empty);
  const zero = await store.get(key);
  expect(zero?.size).toBe(0);
  await zero?.body.cancel();
  await expect(store.put(key, new Uint8Array(), { ...empty, sha256: expected.sha256 }))
    .rejects.toBeInstanceOf(BlobHashMismatchError);
  await store.put(key, new Blob([bytes]).stream(), expected);
  for (const bad of [Buffer.alloc(bytes.length), bytes.subarray(1), Buffer.concat([bytes, bytes])]) {
    await expect(store.put(key, new Blob([bad]).stream(), expected)).rejects.toBeInstanceOf(BlobHashMismatchError);
  }
  await expect(store.put(key, bytes, empty)).rejects.toBeInstanceOf(BlobHashMismatchError);
  const got = await store.get(key);
  expect(got?.size).toBe(bytes.length);
  expect(Buffer.from(await new Response(got!.body).arrayBuffer()).equals(bytes)).toBe(true);
}

it("streams before EOF but never supplies the last byte of a bad PUT to a checksum-blind store", async () => {
  let received = 0;
  const writes: Buffer[] = [];
  const checks: Array<() => void> = [];
  const store = await provider((req, res) => {
    if (req.method === "GET") {
      const value = writes.at(-1);
      if (!value) res.writeHead(404).end();
      else res.writeHead(200, { "Content-Length": value.length }).end(value);
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => { received += chunk.length; chunks.push(chunk); });
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      checks.push(() => {
        expect(req.url).toBe("/test-bucket/" + key);
        expect(req.headers["content-length"]).toBe(String(body.length));
        expect(req.headers["x-amz-content-sha256"]).toBe(createHash("sha256").update(body).digest("hex"));
        expect(req.headers["x-amz-checksum-sha256"]).toBe(createHash("sha256").update(body).digest("base64"));
        expect(req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ")).toBe(true);
      });
      writes.push(body);
      res.end();
    });
  });
  await roundTrip(store);
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  received = 0;
  const upload = store.put(key, stream, expected);
  source.enqueue(bytes.subarray(0, 1024));
  await expect.poll(() => received).toBe(1024);
  source.enqueue(bytes.subarray(1024));
  // The declared length has arrived, but the source has not ended. Give the provider
  // a round trip before revealing that there is another byte.
  const prior = await store.get(key);
  await prior?.body.cancel();
  expect(received).toBe(1024);
  source.enqueue(new Uint8Array([1]));
  source.close();
  await expect(upload).rejects.toBeInstanceOf(BlobHashMismatchError);
  expect(writes.map(b => b.length)).toEqual([0, bytes.length]);
  for (const check of checks) check();
});

it("limits retries to replayable requests and only reports status and error code", async () => {
  const calls: string[] = [];
  const store = await provider((req, res) => {
    calls.push(req.method!);
    req.resume();
    res.writeHead(503).end("<Error><Code>SlowDown</Code><Message>private</Message></Error>");
  });
  await expect(store.put(key, new Blob([bytes]).stream(), expected)).rejects.toThrow(/^S3 503 SlowDown$/);
  await expect(store.get(key)).rejects.toThrow(/^S3 503 SlowDown$/);
  expect(calls).toEqual(["PUT", "GET", "GET", "GET"]);
});

it("distinguishes a missing bucket from a missing object", async () => {
  const store = await provider((_req, res) => res.writeHead(404).end("<Error><Code>NoSuchBucket</Code></Error>"));
  await expect(store.get(key)).rejects.toThrow(/^S3 404 NoSuchBucket$/);
});

it("resumes truncated listings, escapes decoded keys, and checks per-object deletion results", async () => {
  const deletions: string[] = [];
  const store = await provider((req, res) => {
    if (req.method === "GET") {
      const params = new URL(req.url!, config.S3_ENDPOINT).searchParams;
      expect(params.get("prefix")).toBe("repos/a/");
      expect(params.get("list-type")).toBe("2");
      const first = deletions.length === 0;
      res.end("<ListBucketResult><IsTruncated>" + first + "</IsTruncated>" +
        (first ? "<EncodingType>url</EncodingType><Contents><Key>repos%2Fa%2Fa%26b%2B</Key></Contents>" :
          "<Contents><Key>repos/a/&#65;&amp;&lt;</Key></Contents>") + "</ListBucketResult>");
      return;
    }
    let xml = "";
    req.on("data", chunk => { xml += chunk; });
    req.on("end", () => {
      deletions.push(xml);
      expect(req.headers["content-md5"]).toBe(createHash("md5").update(xml).digest("base64"));
      res.end(deletions.length === 1 ? "<DeleteResult/>" :
        "<DeleteResult><Error><Key>private</Key><Code>AccessDenied</Code></Error></DeleteResult>");
    });
  });
  expect(await store.deletePrefix("repos/a/", { maxRounds: 1 })).toBe(false);
  await expect(store.deletePrefix("repos/a/", { maxRounds: 1 })).rejects.toThrow(/^S3 200 AccessDenied$/);
  expect(deletions[0]).toContain("<Key>repos/a/a&amp;b+</Key>");
  expect(deletions[1]).toContain("<Key>repos/a/A&amp;&lt;</Key>");
});

it.each(["", "<IsTruncated>false</IsTruncated><Contents><Key>outside</Key></Contents>"])(
  "fails closed on an incomplete or out-of-prefix listing %s", async content => {
    const methods: string[] = [];
    const store = await provider((req, res) => {
      methods.push(req.method!);
      res.end("<ListBucketResult>" + content + "</ListBucketResult>");
    });
    await expect(store.deletePrefix("repos/a/", { maxRounds: 1 })).rejects.toThrow("InvalidResponse");
    expect(methods).toEqual(["GET"]);
  },
);

const endpoint = process.env.STAPLE_TEST_S3_ENDPOINT;
const reason = "MinIO requires STAPLE_TEST_S3_ENDPOINT and test credentials. Run bash scripts/with-minio.sh npm test.";
if (!endpoint && process.env.CI_REQUIRE_S3 === "1") throw new Error(reason);
if (!endpoint) process.stderr.write(reason + "\n");
it.skipIf(!endpoint)("round trips, verifies and purges only the requested prefix on MinIO", async () => {
  const settings = s3Config({
    ...config, S3_BUCKET: "test-" + randomUUID(), S3_ENDPOINT: endpoint,
    S3_ACCESS_KEY_ID: process.env.STAPLE_TEST_S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.STAPLE_TEST_S3_SECRET_ACCESS_KEY,
  });
  const client = new AwsClient({ ...settings, service: "s3", retries: 0 });
  const bucket = settings.bucketUrl;
  expect((await client.fetch(bucket, { method: "PUT" })).status).toBe(200);
  const store = new S3Blobs(settings);
  try {
    await roundTrip(store);
    const other = "repos/b/blobs/a + &%";
    await store.put(other, bytes, expected);
    expect(await store.deletePrefix("repos/a/", { maxRounds: 1 })).toBe(true);
    expect(await store.get(key)).toBeNull();
    const remaining = await store.get(other);
    expect(remaining?.size).toBe(bytes.length);
    await remaining?.body.cancel();
  } finally {
    await store.deletePrefix("repos/", { maxRounds: 2 });
    expect((await client.fetch(bucket, { method: "DELETE" })).ok).toBe(true);
  }
}, 30_000);
