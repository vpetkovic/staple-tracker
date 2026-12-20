import { StapleError } from "./types.js";

/** One representation in the ticket, plan row and prediction. Keep a trailing slash for directory matches. */
export function normalizePaths(input: unknown): string[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) throw new StapleError("validation", "Ticket paths must be a list of repository-relative paths or globs.");
  const paths = new Set<string>();
  for (const entry of input) {
    const path = typeof entry === "string" ? entry.trim().replace(/^(?:\.\/)+/, "") : "";
    if (!path || /^(?:\/|[a-z]:)|[\\\x00-\x1f]|(?:^|\/)\.{1,2}(?:\/|$)|\/\//i.test(path)) {
      throw new StapleError("validation", "Use a nonempty repository-relative path or glob without '..' in paths.");
    }
    paths.add(path);
  }
  return paths.size ? [...paths] : undefined;
}

export function pathFields(input: unknown): { paths?: string[] } {
  const paths = normalizePaths(input);
  return paths ? { paths } : {};
}
