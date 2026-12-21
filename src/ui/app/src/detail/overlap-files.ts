/**
 * Files touched, with what else is changing them (board 9-03): the worklog's Files touched
 * section read the way overlap detection reads it (core/coordination/overlap-paths.ts
 * `worklogPaths`), and each path another live ticket is also changing named with that ticket.
 * Pure, so it is tested without a browser.
 */
import type { AnyNotice, OverlapNotice } from "@/lib/types";

/** The paths under a worklog's `Files touched` heading, in order, each once. Prose elsewhere never counts. */
export function filesTouched(body: string): string[] {
  const paths: string[] = [];
  const add = (token: string) => {
    const path = token.trim().replace(/^\.\//, "");
    if (!/^[\w.@+*?/-]+$/.test(path) || /^n\/a$/i.test(path) || !/\/|\.[\w]+$/.test(path)) return;
    if (!paths.includes(path)) paths.push(path);
  };
  let inFiles = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*#{1,6}\s+/.test(line)) {
      inFiles = /^\s*#{1,6}\s+files touched\s*:?\s*$/i.test(line);
      continue;
    }
    if (!inFiles) continue;
    const item = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").split(/\s+(?:[—–-]\s|\()/, 1)[0]!;
    for (const token of item.split(/[,;]/)) {
      if (token.includes("`")) for (const match of token.matchAll(/`([^`]+)`/g)) add(match[1]!);
      else add(token);
    }
  }
  return paths;
}

/**
 * Which other tickets are also changing each overlapped file: from the drawer's Overlap notices
 * (a shared file, or this side's own path for it), limited to the files the detail names in
 * `overlapFiles`. A file no notice names maps to no ticket.
 */
export function alsoChangedBy(overlapFiles: readonly string[] | undefined, notices: readonly AnyNotice[] | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!overlapFiles?.length) return out;
  const wanted = new Set(overlapFiles);
  // A file the notices do not name (a fourth card past the limit) still wears the cue, unnamed.
  for (const file of wanted) out.set(file, []);
  const add = (path: string, ref: string) => {
    const refs = out.get(path) ?? [];
    if (!refs.includes(ref)) refs.push(ref);
    out.set(path, refs);
  };
  for (const notice of notices ?? []) {
    if (notice.kind !== "overlap") continue;
    const overlap = notice as OverlapNotice;
    for (const file of overlap.files) if (wanted.has(file)) add(file, overlap.otherIdentifier);
    for (const match of overlap.provenance ?? []) {
      if (overlap.files.some((file) => wanted.has(file))) add(match.issue.path, overlap.otherIdentifier);
    }
  }
  return out;
}
