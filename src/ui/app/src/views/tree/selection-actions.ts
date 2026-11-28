/**
 * ACTING ON THE TREE'S SELECTION — which rows an action goes to, and what the answer says.
 *
 * The selection is TreeGrid's set of issue ids (Space, Shift+Arrow, or Select in a row's menu).
 * An action goes to the selected rows the list is showing, in screen order, each to its own
 * workspace; the server writes each one on its own (`POST /api/batch`) and answers with the rows
 * it changed and the rows it did not. Pure, so the words are testable without a browser.
 */
import type { BatchOp, BatchResult } from "@/lib/api";
import type { Selection } from "@/lib/session";
import type { IssueRow } from "@/lib/types";

/**
 * The selected rows, in the order the list draws them: the published visible order first, then
 * any selected row that order does not hold (one folded inside a collapsed parent), in list
 * order. A selected id the list no longer shows (filtered away, deleted) is not acted on.
 */
export function selectedRows(
  rows: readonly IssueRow[],
  selected: ReadonlySet<string>,
  visibleOrder: readonly Selection[],
): IssueRow[] {
  if (selected.size === 0) return [];
  const chosen = rows.filter((row) => selected.has(row.issue.id));
  const place = new Map(visibleOrder.map((entry, index) => [`${entry.workspace}\u0000${entry.ref}`, index]));
  const at = (row: IssueRow) => place.get(`${row.workspace}\u0000${row.issue.identifier}`) ?? Number.MAX_SAFE_INTEGER;
  return chosen
    .map((row, index) => ({ row, index }))
    .sort((a, b) => at(a.row) - at(b.row) || a.index - b.index)
    .map(({ row }) => row);
}

/**
 * Who the write is signed by, as the single-row path signs it: the drawer's priority and label
 * editors sign with the person's name when the page knows it; the row's status menu and queue
 * menu sign as the page ("ui").
 */
export function batchActor(op: BatchOp, person: string | undefined): string | undefined {
  return op.op === "priority" || op.op === "label" ? person : undefined;
}

/** What the server is sent for each row: its own workspace, and its id rather than a number that can move. */
export function batchItems(rows: readonly IssueRow[]): Array<{ ws: string; ref: string }> {
  return rows.map((row) => ({ ws: row.workspace, ref: row.issue.id }));
}

/** The action, said as what was asked: the summary's heading. */
export function actionSentence(op: BatchOp): string {
  switch (op.op) {
    case "queue":
      return "Queue";
    case "priority":
      return `Set priority to ${op.priority}`;
    case "label":
      return `Add label ${op.label}`;
    case "cancel":
      return "Cancel";
  }
}

/** "1 task" / "3 tasks". */
export function tasks(count: number): string {
  return `${count} ${count === 1 ? "task" : "tasks"}`;
}

/** The confirmation Cancel asks once, for the whole selection. */
export function cancelConfirmation(rows: readonly IssueRow[]): { title: string; description: string } {
  const named = rows.slice(0, 5).map((row) => row.issue.identifier).join(", ");
  const more = rows.length > 5 ? ` and ${rows.length - 5} more` : "";
  return {
    title: rows.length === 1 ? `Cancel ${rows[0]!.issue.identifier}?` : `Cancel ${tasks(rows.length)}?`,
    description: `${named}${more} will be marked cancelled: not going to be done.`,
  };
}

/** The result summary: what was asked, then every row that changed and every row that did not. */
export interface BatchSummary {
  heading: string;
  /** One line: "2 changed, 1 not changed". */
  counts: string;
  changed: string[];
  unchanged: Array<{ ref: string; reason: string }>;
}

export function summarize(op: BatchOp, result: BatchResult): BatchSummary {
  const parts = [`${result.changed.length} changed`];
  if (result.unchanged.length > 0) parts.push(`${result.unchanged.length} not changed`);
  return {
    heading: actionSentence(op),
    counts: parts.join(", "),
    changed: [...result.changed],
    unchanged: result.unchanged.map((row) => ({ ref: row.ref, reason: plainReason(row.reason, row.ref) })),
  };
}

/**
 * The store writes its refusals for agents and logs, often with the commands that fix them and
 * starting with the identifier the summary already prints. The summary keeps the first clause,
 * which is the reason, without the repeated identifier; the row's drawer has the rest.
 */
export function plainReason(reason: string, ref?: string): string {
  let text = reason.trim();
  text = (/^(.+?)(?:[.!?](?:\s|$)|;\s)/.exec(text)?.[1] ?? text).replace(/[.!?]$/, "");
  if (ref && text.startsWith(`${ref} `)) {
    text = text.slice(ref.length + 1).replace(/^is /, "");
  }
  return text;
}
