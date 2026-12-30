import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { BlobHashMismatchError, type BlobStore, type StoredBlob } from "../ports.js";

export function s3Config(env: Readonly<Record<string, string | undefined>>) {
  function required(name: string): string {
    const value = env[name];
    if (!value?.trim()) throw new Error("Set " + name + " to use S3 storage.");
    return value;
  }
  const endpoint = required("S3_ENDPOINT");
  const bucket = required("S3_BUCKET");
  const region = required("S3_REGION");
  const pathStyle = required("S3_FORCE_PATH_STYLE");
  if (pathStyle !== "1" && pathStyle !== "0") throw new Error("Set S3_FORCE_PATH_STYLE to 1 or 0.");
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes("..")) {
    throw new Error("Set S3_BUCKET to a valid bucket name.");
  }
  if (!/^[a-zA-Z0-9-]+$/.test(region)) throw new Error("Set S3_REGION to a valid region.");
  let url: URL;
  try {
    url = new URL(endpoint);
    if (!["https:", "http:"].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
      throw new Error();
    }
  } catch {
    throw new Error("Set S3_ENDPOINT to an HTTP or HTTPS URL without credentials, a query or a fragment.");
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  if (pathStyle === "1") url.pathname += bucket + "/";
  else {
    const host = bucket + "." + url.hostname;
    url.hostname = host;
    if (url.hostname !== host) throw new Error("Use S3_FORCE_PATH_STYLE=1 for an IP endpoint.");
  }
  return {
    bucketUrl: url.href,
    region,
    accessKeyId: required("S3_ACCESS_KEY_ID"),
    secretAccessKey: required("S3_SECRET_ACCESS_KEY"),
  };
}

function failure(status: number, xml: string): Error {
  const code = /<Code>([A-Za-z][A-Za-z0-9]{0,63})<\/Code>/.exec(xml)?.[1];
  return new Error(`S3 ${status} ${code ?? "InvalidResponse"}`);
}

function invalid(): never {
  throw new Error("S3 200 InvalidResponse");
}

function xmlText(text: string): string {
  return text.replace(/&([^;]*);|[<&]/g, (_, name: string) => {
    switch (name) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
      default: {
        if (!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(name)) invalid();
        const code = name.startsWith("#x") ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) invalid();
        return String.fromCodePoint(code);
      }
    }
  });
}

function listing(xml: string, prefix: string) {
  if (!/<ListBucketResult(?:\s[^>]*)?>[\s\S]*<\/ListBucketResult>\s*$/.test(xml)) invalid();
  const truncated = /<IsTruncated>(true|false)<\/IsTruncated>/.exec(xml)?.[1];
  if (!truncated) invalid();
  if (/<EncodingType>/.test(xml) && !xml.includes("<EncodingType>url</EncodingType>")) invalid();
  const encoded = xml.includes("<EncodingType>url</EncodingType>");
  const keys: string[] = [];
  for (const entry of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const raw = /<Key>([^<]+)<\/Key>/.exec(entry[1]!)?.[1];
    if (!raw || entry[1]!.split("<Key>").length !== 2) invalid();
    let key = xmlText(raw);
    if (encoded) {
      try {
        key = decodeURIComponent(key.replaceAll("+", " "));
      } catch {
        invalid();
      }
    }
    if (!key.startsWith(prefix)) invalid();
    keys.push(key);
  }
  const count = /<KeyCount>(\d+)<\/KeyCount>/.exec(xml)?.[1];
  if ((count && Number(count) !== keys.length) || keys.length > 1000 ||
      keys.length !== (xml.match(/<Contents\b/g)?.length ?? 0) || (!keys.length && truncated === "true")) invalid();
  return { keys, truncated: truncated === "true" };
}

function escapeKey(key: string): string {
  return key.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\r", "&#13;");
}

type Expected = { sha256: string; size: number };

/**
 * A bucket can ignore checksum headers. Do not let it receive a complete Content-Length
 * until we have verified the digest and seen EOF, including for an overlong source.
 */
async function* verified(body: ReadableStream<Uint8Array> | Uint8Array, expected: Expected) {
  const hash = createHash("sha256");
  let size = 0;
  let last: Uint8Array | undefined;
  for await (const chunk of body instanceof Uint8Array ? [body] : body) {
    if (!chunk.length) continue;
    size += chunk.length;
    if (size > expected.size) throw new BlobHashMismatchError();
    hash.update(chunk);
    if (size === expected.size) last = chunk;
    else yield chunk;
  }
  if (size !== expected.size || hash.digest("hex") !== expected.sha256) throw new BlobHashMismatchError();
  if (last) yield last;
}

export class S3Blobs implements BlobStore {
  private readonly upload: AwsClient;
  private readonly client: AwsClient;
  private readonly bucket: string;

  constructor({ bucketUrl, ...credentials }: ReturnType<typeof s3Config>) {
    this.bucket = bucketUrl;
    this.upload = new AwsClient({ ...credentials, service: "s3", retries: 0 });
    this.client = new AwsClient({ ...credentials, service: "s3", retries: 2 });
  }

  private objectUrl(key: string): string {
    const parts = key.split("/");
    if (parts.some(part => part === "." || part === ".." || !part)) throw new Error("Invalid blob key");
    return this.bucket + parts.map(encodeURIComponent).join("/");
  }

  private async send(url: string, init: RequestInit & { duplex?: "half" }): Promise<Response> {
    const client = init.method === "PUT" ? this.upload : this.client;
    try {
      return await client.fetch(url, { ...init, redirect: "manual" });
    } catch {
      // A network or signing error can contain credentials or the signed URL.
      throw new Error("S3 request failed");
    }
  }

  async put(key: string, body: ReadableStream<Uint8Array> | Uint8Array, expected: Expected): Promise<void> {
    const chunks = verified(body, expected);
    let mismatch = false;
    // A zero-length request is already complete as soon as its headers arrive.
    if (expected.size === 0) {
      try {
        await chunks.next();
      } catch (err) {
        if (err instanceof BlobHashMismatchError) throw err;
        throw new Error("S3 request failed");
      }
    }
    const stream = expected.size === 0 ? null : new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await chunks.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (err) {
          mismatch = err instanceof BlobHashMismatchError;
          controller.error(err);
        }
      },
      async cancel() { await chunks.return(undefined); },
    });
    const result = await this.send(this.objectUrl(key), {
      method: "PUT", duplex: "half", body: stream,
      headers: {
        "Content-Length": String(expected.size),
        "Content-Type": "application/octet-stream",
        "x-amz-content-sha256": expected.sha256,
        "x-amz-checksum-sha256": Buffer.from(expected.sha256, "hex").toString("base64"),
      },
    }).catch(err => {
      if (mismatch) throw new BlobHashMismatchError();
      throw err;
    });
    if (!result.ok) throw failure(result.status, await result.text());
    await result.body?.cancel();
  }

  /** Check one existing object during import without downloading its contents. */
  async exists(key: string): Promise<boolean> {
    const response = await this.send(this.objectUrl(key), { method: "HEAD", signal: AbortSignal.timeout(30_000) });
    if (response.status === 404) return false;
    if (!response.ok) throw failure(response.status, "");
    return true;
  }

  async get(key: string): Promise<StoredBlob | null> {
    const result = await this.send(this.objectUrl(key), { method: "GET" });
    if (!result.ok) {
      const xml = await result.text();
      if (result.status === 404 && (!xml || xml.includes("<Code>NoSuchKey</Code>"))) return null;
      throw failure(result.status, xml);
    }
    const length = result.headers.get("Content-Length");
    const size = Number(length);
    if (!result.body || length === null || !Number.isSafeInteger(size) || size < 0) {
      await result.body?.cancel();
      invalid();
    }
    return { body: result.body, size };
  }

  async deletePrefix(prefix: string, { maxRounds }: { maxRounds: number }): Promise<boolean> {
    const query = new URLSearchParams({ "list-type": "2", "encoding-type": "url", "max-keys": "1000", prefix });
    for (let round = 0; round < maxRounds; round++) {
      const list = await this.send(this.bucket + "?" + query, { method: "GET" });
      const xml = await list.text();
      if (!list.ok) throw failure(list.status, xml);
      const { keys, truncated } = listing(xml, prefix);
      if (keys.length) {
        const objects = keys.map(key => `<Object><Key>${escapeKey(key)}</Key></Object>`).join("");
        const body = `<Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${objects}<Quiet>true</Quiet></Delete>`;
        const result = await this.send(this.bucket + "?delete", {
          method: "POST", body,
          headers: {
            "Content-Type": "application/xml",
            "Content-MD5": createHash("md5").update(body).digest("base64"),
          },
        });
        const answer = await result.text();
        if (!result.ok || /<Error\b/.test(answer)) throw failure(result.status, answer);
        if (!/<DeleteResult\b[^>]*(?:\/>|>[\s\S]*<\/DeleteResult>)\s*$/.test(answer)) invalid();
      }
      if (!truncated) return true;
    }
    return false;
  }
}
