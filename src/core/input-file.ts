/**
 * Reads a file the user named (`doc --put <file>`, `file attach <path>`, `--instructions <file>`,
 * `idea import <file>`, MCP `attach_file`'s `path`).
 *
 * A raw `readFileSync` let ENOENT, EISDIR and EACCES escape as unclassified errors: the CLI
 * printed a Node stack trace and exited 1. Here a blank path and a path that exists but cannot
 * be read are `validation` (exit 2), and a path with nothing at it is `not_found` (exit 3). The
 * message names the flag and the path as given. Internal paths (settings files, the UI token,
 * built views) do not come through here.
 */
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { StapleError } from "./types.js";

export function readInputFile(path: string, label: string): Buffer;
export function readInputFile(path: string, label: string, encoding: "utf8"): string;
/** Bounded input also accepts stdin, so a pipe never requires an unbounded read. */
export function readInputFile(path: string, label: string, encoding: { maxBytes: number }): Buffer;
export function readInputFile(path: string, label: string, encoding?: "utf8" | { maxBytes: number }): Buffer | string {
  if (!path.trim()) throw new StapleError("validation", `${label} needs a file path; it was given an empty one.`);
  try {
    if (typeof encoding === "object") {
      const fd = path === "-" ? 0 : openSync(path, "r");
      try {
        const bytes = Buffer.alloc(encoding.maxBytes + 1);
        let used = 0;
        while (used < bytes.length) {
          const count = readSync(fd, bytes, used, bytes.length - used, null);
          if (count === 0) return bytes.subarray(0, used);
          used += count;
        }
        throw new StapleError("payload_too_large", `${label} exceeds ${encoding.maxBytes} bytes. Supply a smaller file.`);
      } finally { if (path !== "-") closeSync(fd); }
    }
    return encoding ? readFileSync(path, encoding) : readFileSync(path);
  } catch (error) {
    if (error instanceof StapleError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    // ENOTDIR: a file sits where the path needs a directory, so nothing is at the path either.
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new StapleError("not_found", `${label} ${path}: no such file.`, { path });
    }
    const reason =
      code === "EISDIR" ? "it is a directory, not a file"
      : code === "EACCES" || code === "EPERM" ? "permission denied"
      : (error as Error).message;
    throw new StapleError("validation", `${label} ${path}: cannot read it, ${reason}.`, { path });
  }
}
