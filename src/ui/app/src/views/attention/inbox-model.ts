/**
 * The Inbox's presentation model: how the rows `attention-model.ts` cuts into sections are
 * worded and walked. Pure and tested (inbox-model.test.ts).
 *
 * Nothing here switches on a row's kind. A kind the registry adds tomorrow renders by its
 * verb, its label and what it carries, so the page needs no change for it.
 */
import type { AttentionProposal, AttentionRow } from "@/lib/types";
import type { AttentionSection } from "./attention-model";

export type AttentionVerb = AttentionRow["action"]["verb"];

const ACTION_WORDS: Record<AttentionVerb, string> = {
  decide: "Decide",
  review: "Review",
  unblock: "Open",
  open: "Open",
  inspect: "View run",
  resolve: "Resolve",
  assess: "Review",
  view_run: "View run",
};

/** The word on a row's action. The row's own action label is not a button label: on a block it is the to-do. */
export function actionWord(verb: AttentionVerb): string {
  return ACTION_WORDS[verb];
}

/** What a person must do to unblock the row, printed after its reason; null when the label is the bare verb. */
export function unblockTodo(row: Pick<AttentionRow, "action">): string | null {
  return row.action.verb === "unblock" && row.action.label !== "Unblock" ? row.action.label : null;
}

/** A conflicting field's value: a string as it is, anything else as JSON. */
export function conflictValue(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
}

/** The narrow subject column: the ticket, the flow a version is proposed of, or "run" for a run with no ticket (the full run id is in the meta line). */
export function subjectCell(row: Pick<AttentionRow, "ref" | "runId" | "proposal">): string {
  return row.ref ?? row.proposal?.flow ?? (row.runId ? "run" : "");
}

/**
 * A row that stands for several tickets (one row per source revision, I-STA-9 §4.13) opens in
 * place, as a sync conflict does: Right arrow or a click outside its button unfolds its sub-rows.
 */
export function unfolds(row: Pick<AttentionRow, "children">): boolean {
  return (row.children?.length ?? 0) > 0;
}

/**
 * A row whose action opens it in place, on the buttons that decide it: a sync conflict, a ticket at a
 * person's stage, a proposed version. The action of one that `unfolds` still goes where it names.
 */
export const decidedInPlace = (row: Pick<AttentionRow, "action" | "stage" | "proposal">): boolean =>
  row.action.verb === "resolve" || row.stage !== undefined || row.proposal !== undefined;

/** The Flows page, on the proposal, in the scope the Inbox is in: `workspace` says whose flow it is on All workspaces. */
export const proposalHref = (workspace: string, { flowId, proposalId }: AttentionProposal, allWorkspaces: boolean): string =>
  `?${new URLSearchParams({ ...(allWorkspaces ? {} : { ws: workspace }), view: "flows", workspace, flow: flowId, proposal: proposalId }).toString()}`;

/** At most this many sub-rows are drawn under a grouped row; the rest are counted. */
export const SUB_ROW_LIMIT = 8;

/** The sub-rows drawn under a grouped row, and how many more there are. */
export function subRows<T>(children: readonly T[] | undefined): { shown: T[]; more: number } {
  const all = children ?? [];
  return { shown: all.slice(0, SUB_ROW_LIMIT), more: Math.max(0, all.length - SUB_ROW_LIMIT) };
}

/** The section header's "oldest": the longest wait among its rows. */
export function oldestAge(rows: readonly Pick<AttentionRow, "ageSeconds">[]): number {
  return Math.max(...rows.map((row) => row.ageSeconds));
}

/** The rows on screen, in order: a folded section draws none. The keyboard walks these. */
export function drawnRows(sections: readonly AttentionSection[], folded: Readonly<Record<string, boolean>>): AttentionRow[] {
  return sections.flatMap((section) => (folded[section.kind] ? [] : section.rows));
}

/** The Inbox's two lists: what still waits to be read, and what this browser cleared (lib/inbox-cleared.ts). */
export type InboxView = "unread" | "cleared";

/** `rows` cut into the two lists, each in the server's order. */
export function splitCleared<T extends Pick<AttentionRow, "key">>(rows: readonly T[], cleared: ReadonlySet<string>): Record<InboxView, T[]> {
  const split: Record<InboxView, T[]> = { unread: [], cleared: [] };
  for (const row of rows) split[cleared.has(row.key) ? "cleared" : "unread"].push(row);
  return split;
}

/** Rows still unread in workspaces other than `ws`; none on All workspaces (""), which shows them all. */
export function unreadElsewhere(rows: readonly Pick<AttentionRow, "key" | "workspace">[], ws: string, cleared: ReadonlySet<string>): number {
  return ws === "" ? 0 : rows.filter((row) => row.workspace !== ws && !cleared.has(row.key)).length;
}

/** The last thing cleared or restored: what Undo takes back. */
export interface ReadChange {
  /** The list the rows went to. */
  to: InboxView;
  keys: readonly string[];
}

/** "Cleared 4 items", "Marked 1 item unread". */
export function readChangeText({ to, keys }: ReadChange): string {
  const items = `${keys.length} ${keys.length === 1 ? "item" : "items"}`;
  return to === "cleared" ? `Cleared ${items}` : `Marked ${items} unread`;
}

/** What a key does on the focused row. */
export type InboxMove =
  | { focus: string }
  | { act: string }
  | { dismiss: string; focus: string | null }
  | { expand: string }
  | { collapse: string }
  /** The button of an open row that the key stands for. */
  | { press: "approve" | "back" }
  | { toggleRead: string }
  | null;

export function inboxKey(
  keys: readonly string[],
  current: string,
  key: string,
  row: { dismissible: boolean; resolve: boolean; expanded: boolean; stage?: boolean; readable?: boolean },
): InboxMove {
  const index = keys.indexOf(current);
  if (index === -1) return null;
  switch (key) {
    case "ArrowDown":
    case "j":
      return index < keys.length - 1 ? { focus: keys[index + 1]! } : null;
    case "ArrowUp":
    case "k":
      return index > 0 ? { focus: keys[index - 1]! } : null;
    case "Home":
      return { focus: keys[0]! };
    case "End":
      return { focus: keys[keys.length - 1]! };
    case "Enter":
    case " ":
      return { act: current };
    case "e":
      // The row that takes its place is the next one; at the end of the list, the one before.
      return row.dismissible ? { dismiss: current, focus: keys[index + 1] ?? keys[index - 1] ?? null } : null;
    case "a":
      return row.stage && row.expanded ? { press: "approve" } : null;
    case "s":
      return row.stage && row.expanded ? { press: "back" } : null;
    case "r":
      // Read or unread, whichever it is not. Not `c`: that is New task everywhere.
      return row.readable ? { toggleRead: current } : null;
    case "ArrowRight":
      return row.resolve && !row.expanded ? { expand: current } : null;
    case "ArrowLeft":
      return row.resolve && row.expanded ? { collapse: current } : null;
    default:
      return null;
  }
}

/**
 * The row that takes a departed row's place: the one now at its old position, else the last.
 * Null when the row is still listed (a refused write) or nothing is left.
 */
export function takesPlaceOf(before: readonly string[], after: readonly string[], key: string): string | null {
  if (after.includes(key)) return null;
  const index = before.indexOf(key);
  if (index === -1 || after.length === 0) return null;
  return after[Math.min(index, after.length - 1)]!;
}
