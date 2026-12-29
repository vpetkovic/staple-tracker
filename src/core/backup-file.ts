import {
  chmodSync, closeSync, fsyncSync, linkSync, openSync, renameSync, rmSync, statSync,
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

function publishExclusive(temp: string, file: string): void {
  try { linkSync(temp, file); return; }
  catch (error) {
    if (!unsupported.includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  // Some removable disks cannot link. Reserve the name with an empty file, so nobody else's file
  // is replaced, then rename over it. A kill between the two leaves a file with nothing in it,
  // never half a backup under the name of a whole one.
  closeSync(openSync(file, "wx", 0o600));
  const reserved = statSync(file, { bigint: true });
  try { renameSync(temp, file); }
  catch (error) {
    const current = statSync(file, { bigint: true, throwIfNoEntry: false });
    if (current?.ino === reserved.ino && current.dev === reserved.dev && current.size === 0n) rmSync(file);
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
