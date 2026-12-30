import { diffArrays } from "diff";

interface Edit { start: number; end: number; lines: string[] }

/** Express each contiguous replacement in the original line coordinates, including empty insertions. */
function edits(base: string[], text: string): Edit[] | null {
  // A wholesale rewrite should not stall typing while the banner looks for a clean merge.
  const parts = diffArrays(base, text.split(/\r?\n/), { maxEditLength: 2000 });
  if (!parts) return null;
  const changes: Edit[] = [];
  let at = 0;
  let edit: Edit | undefined;
  for (const part of parts) {
    if (!part.added && !part.removed) {
      edit = undefined;
      at += part.value.length;
      continue;
    }
    if (!edit) {
      edit = { start: at, end: at, lines: [] };
      changes.push(edit);
    }
    if (part.added) edit.lines = part.value;
    else {
      at += part.value.length;
      edit.end = at;
    }
  }
  return changes;
}

/** A line belongs to at most one edit. Two insertions into the same gap are ambiguous too. */
export function combineLines(original: string, mine: string, theirs: string): string | null {
  const base = original.split(/\r?\n/);
  const local = edits(base, mine);
  const remote = edits(base, theirs);
  if (!local || !remote) return null;
  const changes = [...local, ...remote].sort((a, b) => a.start - b.start || a.end - b.end);
  const result: string[][] = [];
  let cursor = 0;
  let insertion: number | undefined;
  for (const { start, end, lines } of changes) {
    // Splitting a final newline produces an empty last element. Appending before it
    // conflicts with removing or replacing it just like two insertions in one gap.
    const atFinalNewline = start === base.length - 1 && original.endsWith("\n");
    if (start < cursor || (insertion === start && (start === end || atFinalNewline))) return null;
    result.push(base.slice(cursor, start), lines);
    cursor = end;
    insertion = start === end ? start : undefined;
  }
  result.push(base.slice(cursor));
  return result.flat().join(mine.includes("\r\n") ? "\r\n" : "\n");
}
