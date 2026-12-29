import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, fsyncSync, linkSync, openSync, readSync,
  renameSync, rmSync, statSync,
} from "node:fs";
import { dirname } from "node:path";
import { syncDirectory } from "../config/atomic.js";
import { StapleError } from "./types.js";

const unsupported = ["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL", "EXDEV"];

export function privateMode(path: string): boolean {
  try {
    chmodSync(path, 0o600);
    return process.platform !== "win32" && (statSync(path).mode & 0o777) === 0o600;
  } catch (error) {
    if (!unsupported.includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    return false;
  }
}

function flush(path: string) {
  const fd = openSync(path, "r+");
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function digest(path: string) {
  const hash = createHash("sha256");
  const bytes = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const n = readSync(fd, bytes);
      if (!n) return hash.digest("hex");
      hash.update(bytes.subarray(0, n));
    }
  } finally { closeSync(fd); }
}

function publishExclusive(temp: string, file: string): void {
  try { linkSync(temp, file); return; }
  catch (error) {
    if (!unsupported.includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  // Some removable disks cannot link. COPYFILE_EXCL creates exclusively and
  // removes a partial copy on I/O failure. Compare with the verified original
  // before announcing success, and only clean up a file we actually created.
  copyFileSync(temp, file, constants.COPYFILE_EXCL);
  const created = statSync(file, { bigint: true });
  try {
    flush(file);
    if (digest(file) !== digest(temp)) throw new Error(`Copy verification failed for ${file}`);
  } catch (error) {
    const current = statSync(file, { bigint: true, throwIfNoEntry: false });
    if (current?.ino === created.ino && current.dev === created.dev) rmSync(file);
    throw error;
  }
}

export function publish(temp: string, file: string, replace: boolean): boolean {
  const restricted = privateMode(temp);
  flush(temp);
  try {
    if (replace) renameSync(temp, file);
    else publishExclusive(temp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new StapleError("conflict", `${file} already exists. Choose another file.`);
    }
    throw error;
  }
  syncDirectory(dirname(file));
  return restricted;
}
