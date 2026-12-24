import { normalizePaths } from "../ticket-paths.js";

/** Prose outside the Files touched section, including Done and Next, never predicts a file. */
export function worklogPaths(body: string): string[] {
  const paths = new Set<string>();
  function add(token: string) {
    const path = token.trim();
    if (!/^[\w.@+*?/-]+$/.test(path) || /^n\/a$/i.test(path) || !/\/|\.[\w]+$/.test(path)) return;
    try {
      const normalized = normalizePaths([path]);
      if (normalized) paths.add(normalized[0]!);
    } catch { /* A worklog may mention a path outside this repository. */ }
  }
  let inFiles = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*#{1,6}\s+/.test(line)) {
      inFiles = /^\s*#{1,6}\s+files touched\s*:?\s*$/i.test(line);
      continue;
    }
    if (!inFiles) continue;
    const item = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").split(/\s+(?:[—–-]\s|\()/, 1)[0]!;
    for (const token of item.split(/[,;]/)) {
      if (token.includes("`")) {
        for (const match of token.matchAll(/`([^`]+)`/g)) add(match[1]!);
      } else add(token);
    }
  }
  return [...paths];
}

// Walk the product of two wildcard patterns. A star may consume nothing (advance
// that side) or another token (stay on the star). Visiting each pair once bounds
// the search even for overlapping stars. The same rules work at both levels:
// ** consumes whole segments, * consumes characters inside one segment.
function intersect(a: string[], b: string[], star: string, compatible: (x: string, y: string) => boolean) {
  const pending: [number, number][] = [[0, 0]];
  const seen = new Set<number>();
  while (pending.length) {
    const [i, j] = pending.pop()!;
    const key = i * (b.length + 1) + j;
    if (seen.has(key)) continue;
    seen.add(key);
    const x = a[i], y = b[j];
    if (x === undefined && y === undefined) return true;
    if (x === star) pending.push([i + 1, j]);
    if (y === star) pending.push([i, j + 1]);
    if (x === undefined || y === undefined) continue;
    if (x === star || y === star || compatible(x, y)) {
      pending.push([x === star ? i : i + 1, y === star ? j : j + 1]);
    }
  }
  return false;
}

export function isPattern(path: string): boolean {
  return /[*?]|\/$/.test(path);
}

export function pathsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  if (!isPattern(a) && !isPattern(b)) return false;
  const segments = (p: string) => (p.endsWith("/") ? p + "**/*" : p).split("/");
  return intersect(segments(a), segments(b), "**", (x, y) => x === y ||
    intersect([...x], [...y], "*", (left, right) => left === right || left === "?" || right === "?"));
}
