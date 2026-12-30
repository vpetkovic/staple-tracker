import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, rmSync } from "node:fs";
import { open, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { BlobHashMismatchError, type BlobStore, type StoredBlob } from "../ports.js";

function syncDirectory(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function ensureDirectory(path: string): void {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isDirectory()) throw new Error("Invalid blob directory");
    return;
  }
  mkdirSync(path, { mode: 0o700 });
  syncDirectory(dirname(path));
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export class FsBlobs implements BlobStore {
  private readonly root: string;
  private readonly temp: string;

  /** Construct once at startup, after taking the server lock. */
  constructor(dataDir: string) {
    this.root = join(dataDir, "blobs");
    this.temp = join(this.root, ".tmp");
    ensureDirectory(this.root);
    rmSync(this.temp, { recursive: true, force: true });
    ensureDirectory(this.temp);
  }

  private path(key: string, createParents = false): string {
    const parts = key.split("/");
    let path = this.root;
    for (const [i, part] of parts.entries()) {
      if (!part || part === "." || part === ".." || part === ".tmp" || /[\\:\0]/.test(part)) {
        throw new Error("Invalid blob key");
      }
      path = join(path, part);
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Invalid blob path");
      if (createParents && i < parts.length - 1) ensureDirectory(path);
    }
    return path;
  }

  async put(
    key: string,
    body: ReadableStream<Uint8Array> | Uint8Array,
    expected: { sha256: string; size: number },
  ): Promise<void> {
    const target = this.path(key, true);
    const temp = join(this.temp, randomUUID());
    const file = await open(temp, "wx", 0o600);
    try {
      try {
        const hash = createHash("sha256");
        let size = 0;
        for await (const chunk of body instanceof Uint8Array ? [body] : body) {
          size += chunk.byteLength;
          if (size > expected.size) throw new BlobHashMismatchError();
          hash.update(chunk);
          await file.writeFile(chunk);
        }
        if (size !== expected.size || hash.digest("hex") !== expected.sha256) throw new BlobHashMismatchError();
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temp, target);
      syncDirectory(dirname(target));
      syncDirectory(this.temp);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  async get(key: string): Promise<StoredBlob | null> {
    // Open before returning so an unlink cannot take the bytes away from this reader.
    const file = await open(this.path(key), "r").catch(error => {
      if (missing(error)) return null;
      throw error;
    });
    if (!file) return null;
    try {
      const { size } = await file.stat();
      const body = Readable.toWeb(file.createReadStream(), { strategy: { highWaterMark: 1 } });
      return { body: body as ReadableStream<Uint8Array>, size };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async deletePrefix(prefix: string, _options: { maxRounds: number }): Promise<boolean> {
    if (prefix.endsWith("/")) {
      const path = this.path(prefix.slice(0, -1));
      if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) await rm(path, { recursive: true, force: true });
    } else {
      const path = prefix ? this.path(prefix) : this.root;
      const parent = prefix ? dirname(path) : this.root;
      const start = prefix ? basename(path) : "";
      const names = await readdir(parent).catch(error => {
        if (missing(error)) return [];
        throw error;
      });
      for (const name of names) {
        if (name !== ".tmp" && name.startsWith(start)) await rm(join(parent, name), { recursive: true, force: true });
      }
    }
    return true;
  }

  async clear(): Promise<void> {
    await this.deletePrefix("", { maxRounds: 1 });
  }
}
