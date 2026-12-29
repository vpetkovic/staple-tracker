import { gunzipSync } from "node:zlib";
import { StapleError } from "../types.js";
import { PLUGIN_LIMITS as limits } from "./limits.js";

export interface PluginFile { path: string; bytes: Buffer }

function invalid(): never {
  throw new StapleError("validation", "Use a complete tar.gz containing only regular files and directories with safe, unique paths.");
}
export function archiveLimit(): never {
  throw new StapleError("payload_too_large", "Plugin exceeds the size or file count limit. Use at most 20 MiB compressed, 50 MiB extracted and 5,000 files.");
}

/** Check implicit parents too. Even a case-sensitive installer may later move home. */
export class PluginTree {
  private readonly paths = new Map<string, { path: string; directory: boolean; explicit: boolean }>();
  private total = 0;
  private files = 0;

  add(path: string, directory: boolean, size: number): void {
    if (!Number.isSafeInteger(size) || size < 0 || (directory && size)) invalid();
    this.total += size;
    if (this.total > limits.extractedBytes || (!directory && ++this.files > limits.archiveFiles)) archiveLimit();
    if (path.length > limits.path || /[\\:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) invalid();
    const parts = path.split("/");
    let current = "";
    for (const [index, part] of parts.entries()) {
      if (!part || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)) invalid();
      current += (index ? "/" : "") + part;
      const key = current.normalize("NFC").toUpperCase();
      const previous = this.paths.get(key);
      const explicit = index === parts.length - 1;
      if (previous && (previous.path !== current || !previous.directory || (explicit && (previous.explicit || !directory)))) invalid();
      if (!previous || explicit) this.paths.set(key, { path: current, directory: !explicit || directory, explicit });
      if (this.paths.size > limits.archiveFiles * 2) archiveLimit();
    }
  }
}

const block = 512;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function string(bytes: Buffer): string {
  const end = bytes.indexOf(0);
  if (end !== -1 && bytes.subarray(end).some(b => b !== 0)) invalid();
  try { return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end)); } catch { return invalid(); }
}
function octal(bytes: Buffer): number {
  const value = bytes.toString("latin1").replace(/[ \0]+$/, "").trimStart();
  if (!/^[0-7]+$/.test(value)) invalid();
  return parseInt(value, 8);
}
interface Extension { path?: string; size?: number }
function pax(bytes: Buffer): Extension {
  if (bytes.includes(0)) invalid();
  const extension: Extension = {};
  for (let pos = 0; pos < bytes.length;) {
    const space = bytes.indexOf(32, pos);
    if (space <= pos || space - pos > 9) invalid();
    const length = bytes.toString("latin1", pos, space);
    const end = pos + Number(length);
    if (!/^\d+$/.test(length) || end <= space + 1 || end > bytes.length || bytes[end - 1] !== 10) invalid();
    const record = string(bytes.subarray(space + 1, end - 1));
    const equals = record.indexOf("=");
    const key = record.slice(0, equals);
    const value = record.slice(equals + 1);
    if (equals <= 0 || /sparse|realsize/i.test(key) || key === "linkpath") invalid();
    if (key === "path") {
      if (extension.path !== undefined) invalid();
      extension.path = value;
    }
    if (key === "size") {
      if (extension.size !== undefined || !/^\d+$/.test(value)) invalid();
      extension.size = Number(value);
    }
    pos = end;
  }
  return extension;
}

/** Validate the complete archive before exposing any path to the filesystem. */
export function readPluginArchive(input: Buffer, stripRoot: boolean): PluginFile[] {
  if (input.length > limits.archiveBytes) archiveLimit();
  let tar: Buffer;
  try {
    // Limit headers, block padding and extended metadata independently of file bytes.
    tar = gunzipSync(input, { maxOutputLength: limits.extractedBytes + limits.archiveFiles * block * 5 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") archiveLimit();
    return invalid();
  }
  if (tar.length % block) invalid();
  const tree = new PluginTree();
  const files: PluginFile[] = [];
  let root: string | undefined;
  let next: Extension | undefined;
  for (let pos = 0; pos < tar.length;) {
    const h = tar.subarray(pos, pos + block);
    if (h.every(b => b === 0)) {
      if (next || !files.length || tar.length - pos < block * 2 || tar.subarray(pos).some(b => b !== 0)) invalid();
      return files;
    }
    const checksum = h.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
    if (octal(h.subarray(148, 156)) !== checksum) invalid();
    const type = String.fromCharCode(h[156]!);
    const extension = ["x", "g", "L"].includes(type);
    if (!extension && !["0", "\0", "5"].includes(type)) invalid();
    const size = (!extension ? next?.size : undefined) ?? octal(h.subarray(124, 136));
    if (size > limits.extractedBytes) archiveLimit();
    pos += block;
    const bytes = tar.subarray(pos, pos + size);
    if (bytes.length !== size) invalid();
    pos += Math.ceil(size / block) * block;
    if (extension) {
      if (type === "g") continue;
      if (next) invalid();
      next = type === "L" ? { path: string(bytes) } : pax(bytes);
      continue;
    }
    const directory = type === "5";
    const prefix = h.toString("latin1", 257, 263) === "ustar\0" ? string(h.subarray(345, 500)) : "";
    let path = next?.path ?? (prefix ? prefix + "/" : "") + string(h.subarray(0, 100));
    next = undefined;
    if (directory) path = path.replace(/\/$/, "");
    tree.add(path, directory, size);
    if (stripRoot) {
      const [first, ...rest] = path.split("/");
      root ??= first;
      if (first !== root || (!directory && !rest.length)) invalid();
      path = rest.join("/");
    }
    if (!directory) files.push({ path, bytes });
  }
  return invalid();
}
