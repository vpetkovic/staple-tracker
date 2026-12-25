/** How a void, and a voided record, read as text: on the terminal, over MCP and in the ticket card's text. */
import type { WorkspaceStore } from "./store.js";
import type { Issue } from "./types.js";
import type { VoidPreview, VoidedRecord } from "./void-store.js";

export function recordLines(records: readonly VoidedRecord[]): string[] {
  return records.map((row) => `  ${row.identifier.padEnd(9)} ${row.title}${row.from === row.to ? `  (${row.to})` : `  (${row.from} -> ${row.to})`}`);
}

export const countRecords = (records: readonly unknown[]): string => `${records.length} ${records.length === 1 ? "record" : "records"}`;

/** A preview as the terminal prints it, and as an agent's thread reads it where no view is drawn. */
export function previewText(preview: VoidPreview): string {
  const { root, records, blockers, removes } = preview;
  if (blockers.length > 0) {
    return [
      `${root.identifier} "${root.title}" cannot be voided:`,
      ...blockers.map((entry) => `  ${entry.identifier.padEnd(9)} ${entry.title}: ${entry.problems.join(", ")}`),
      "Nothing was written.",
    ].join("\n");
  }
  return [
    `Voiding ${root.identifier} "${root.title}" would take ${countRecords(records)} out of what agents read:`,
    ...recordLines(records),
    ...(removes.length > 0 ? ["And from the rest of the workspace, until it is restored:", ...removes.map((line) => `  ${line}`)] : []),
    `Nothing was written. Only a person voids it: staple void ${root.identifier} --reason "why it should not exist" --person`,
  ].join("\n");
}

/** What `--voided` prints after each row, by issue: when it was voided, by whom, with which record and why. One read for a list. */
export function voidedCues(store: WorkspaceStore, issues: ReadonlyArray<Pick<Issue, "id" | "voided">>): Map<string, string> {
  const voided = issues.flatMap((issue) => (issue.voided ? [{ id: issue.id, ...issue.voided }] : []));
  const roots = store.issuesById([...new Set(voided.filter((mark) => mark.root !== mark.id).map((mark) => mark.root))]);
  return new Map(
    voided.map(({ id, at, by, reason, root }) => {
      const above = root === id ? undefined : roots.get(root);
      return [id, ` · voided ${at.slice(0, 10)} by ${by ?? "somebody"}${above ? ` with ${above.identifier}` : ""}: ${reason ?? "no reason recorded"}`];
    }),
  );
}

/** The line a voided record's detail leads with, or null when it is not voided. */
export function voidedLine(store: WorkspaceStore, issue: Pick<Issue, "id" | "identifier" | "voided">): string | null {
  if (!issue.voided) return null;
  const { at, by, reason, root } = issue.voided;
  const above = root === issue.id ? undefined : store.issuesById([root]).get(root);
  return (
    `VOIDED by ${by ?? "somebody"} on ${at.slice(0, 10)}${above ? ` with ${above.identifier}` : ""}: ${reason ?? "no reason recorded"}\n` +
    `  It should never have existed: do not work on it or read it as context. ` +
    // Voided with a record that stands: its scaffold was undone.
    (above && !above.voided ? `Its scaffold was undone; scaffolding ${above.identifier} again makes the task afresh` : `A person restores it with staple void restore ${(above ?? issue).identifier} --person`)
  );
}
