import { BlobHashMismatchError, type BlobStore } from "../ports.js";

export function r2Blobs(bucket: R2Bucket): BlobStore {
  return {
    async put(key, body, { sha256, size }) {
      // Request streams already have a fixed Content-Length. R2 checks their digest
      // as they arrive, without the Worker buffering or hashing a whole attachment.
      if (body instanceof Uint8Array && body.byteLength !== size) throw new BlobHashMismatchError();
      try {
        await bucket.put(key, body, { sha256, httpMetadata: { contentType: "application/octet-stream" } });
      } catch (err) {
        if (err instanceof Error && /sha-?256|checksum|digest/i.test(err.message)) throw new BlobHashMismatchError();
        throw err;
      }
    },

    async get(key) {
      const object = await bucket.get(key);
      return object && { body: object.body, size: object.size };
    },

    async deletePrefix(prefix, { maxRounds }) {
      for (let round = 0; round < maxRounds; round += 1) {
        const listed = await bucket.list({ prefix, limit: 1000 });
        if (listed.objects.length > 0) await bucket.delete(listed.objects.map((o) => o.key));
        if (!listed.truncated) return true;
      }
      return false;
    },
  };
}
