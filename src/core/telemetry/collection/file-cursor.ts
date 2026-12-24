import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

export const HEAD_BYTES = 4096;
export interface FileCursor {
  size: number;
  mtimeMs: number;
  /** Where the last read stopped: bytes through its last complete line. */
  readonly completeBytes?: number;
  /** sha256 of the first `headLength` bytes when last read. */
  readonly head?: string;
  readonly headLength?: number;
  /**
   * sha256 of the `tailLength` bytes just before `completeBytes`. A file truncated and
   * regrown past the old offset can keep its first 4 KiB and still differ here, and is
   * then read whole.
   */
  readonly tail?: string;
  readonly tailLength?: number;
}

export const fileKey = (path: string) => createHash("sha256").update(path).digest("hex");

export function jsonlFiles(sessionsDir: string, prefix = ""): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.startsWith(prefix) && entry.name.endsWith(".jsonl")) out.push(path);
    }
  };
  walk(sessionsDir);
  return out;
}

/** sha256 of `length` bytes from `start`. */
function hashRange(path: string, start: number, length: number): string {
  const bytes = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    let read = 0;
    while (read < length) {
      const n = readSync(fd, bytes, read, length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    // A short read means the file is no longer as long as the cursor says: never hash a
    // prefix of the window and call it a match.
    if (read < length) throw new Error(`${path} is shorter than the ${start + length} bytes its cursor expects`);
    return createHash("sha256").update(bytes).digest("hex");
  } finally {
    closeSync(fd);
  }
}

export function resumeOffset(path: string, previous: FileCursor | undefined, size: number): number | null {
  if (!previous || previous.completeBytes === undefined || size < previous.completeBytes ||
      previous.headLength === undefined || previous.tailLength === undefined ||
      previous.headLength > HEAD_BYTES || previous.tailLength > HEAD_BYTES) return null;
  const offset = previous.completeBytes;
  if (hashRange(path, 0, previous.headLength) !== previous.head ||
      hashRange(path, offset - previous.tailLength, previous.tailLength) !== previous.tail) return null;
  return offset;
}

export function fileCursor(path: string, entry: FileCursor, completeBytes: number): FileCursor {
  const length = Math.min(HEAD_BYTES, completeBytes);
  return { size: entry.size, mtimeMs: entry.mtimeMs, completeBytes,
    head: hashRange(path, 0, length), headLength: length,
    tail: hashRange(path, completeBytes - length, length), tailLength: length };
}

/** Read a stable prefix. An unfinished last line is retried on the next append. */
export function readJsonl(path: string, offset: number, includePartial = false) {
  const size = statSync(path).size;
  const bytes = Buffer.alloc(Math.max(0, size - offset));
  const fd = openSync(path, "r");
  try {
    let read = 0;
    while (read < bytes.length) {
      const n = readSync(fd, bytes, read, bytes.length - read, offset + read);
      if (n === 0) break;
      read += n;
    }
    const end = bytes.lastIndexOf(0x0a) + 1;
    return { text: bytes.subarray(0, includePartial ? read : end).toString("utf8"), completeBytes: offset + end };
  } finally { closeSync(fd); }
}
