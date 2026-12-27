/**
 * ACTING ON A SELECTION — `POST /api/batch`.
 *
 * The Tasks tree selects many rows; Queue, Set priority, Set label and Cancel then act on all
 * of them. Each row is written on its own, with the single-row operation the page already
 * sends for one task, in its own workspace. There is no transaction around the batch: a row
 * the store refuses is named with the store's reason and the rows that can change still change.
 * The answer lists both, in the order the rows were sent.
 *
 * A row is also "not changed" when it already is what was asked (already queued, already at that
 * priority, already wearing the label, already cancelled), so the summary never counts a row as
 * changed that the write left exactly as it was. Otherwise the store decides, as it does for one
 * row: a done task can be cancelled from its status menu, so it can be from a selection too.
 */
import { tx } from "../core/db.js";
import type { FlowActor } from "../core/flow-actions.js";
import { assertFlowSilent } from "../core/flow-guard.js";
import type { OutcomeWrite } from "../core/flow-outcomes.js";
import { notifyHubResolvedSafe } from "../core/hub.js";
import type { UpdateIssueInput, WorkspaceStore } from "../core/store.js";
import { assertPriority, StapleError, type Issue, type IssuePriority, type IssueStatus } from "../core/types.js";

/** What the batch needs of a workspace handle. */
export interface BatchHandle {
  slug: string;
  store: WorkspaceStore;
}

export type BatchOp =
  | { type: "queue" }
  | { type: "priority"; priority: IssuePriority }
  | { type: "label"; label: string }
  | { type: "cancel" };

export interface BatchItem {
  /** The row's own workspace; absent means the page's. */
  ws?: string;
  ref: string;
}

export interface BatchResult {
  /** Every row the write changed, by identifier. */
  changed: string[];
  /** Every row it did not, by identifier, with the reason in one sentence. */
  unchanged: Array<{ ref: string; reason: string }>;
}

/** The most rows one request may name. A tree selection is a person's, not a script's. */
export const MAX_BATCH_ITEMS = 500;

/**
 * A status write, exactly as `/api/action` `type: "status"` does it: the store's update, then
 * the hub told about a resolution. Shared so a batch cancel and a single-row cancel cannot drift.
 * `flow`: what the ticket's flow makes of the write (`throughFlow`).
 */
export function writeRowStatus(
  handle: BatchHandle,
  ref: string,
  status: IssueStatus,
  comment: string | undefined,
  actor: string,
  notifyResolved: (slug: string, identifier: string) => void = notifyHubResolvedSafe,
  patch: UpdateIssueInput = {},
  flow: OutcomeWrite = { patch: {} },
): Issue {
  const updated = handle.store.updateIssue(ref, { ...patch, status, comment, ...flow.patch }, actor, undefined, flow.internal);
  if (handle.store.isResolvedStatus(status)) {
    notifyResolved(handle.slug, updated.identifier);
  }
  return updated;
}

/** Read and check the request body's `op`. A bad op refuses the whole request, before any row. */
export function parseBatchOp(body: unknown): BatchOp {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new StapleError("validation", "The batch write must be a JSON object: { op, items }.");
  }
  const type = (body as Record<string, unknown>).op;
  if (type === "queue" || type === "cancel") return { type };
  if (type === "priority") {
    const value = (body as Record<string, unknown>).priority;
    const priority = typeof value === "string" ? value : "";
    assertPriority(priority);
    return { type, priority };
  }
  if (type === "label") {
    const value = (body as Record<string, unknown>).label;
    const label = typeof value === "string" ? value.trim() : "";
    if (label === "") throw new StapleError("validation", "Name the label to set.");
    return { type, label };
  }
  throw new StapleError("validation", `Unknown batch op "${String(type)}". Use: queue, priority, label, cancel.`);
}

/** Read and check the request body's `items`. */
export function parseBatchItems(body: Record<string, unknown>): BatchItem[] {
  const raw = body.items;
  if (!Array.isArray(raw) || raw.length === 0) throw new StapleError("validation", "Select at least one task.");
  if (raw.length > MAX_BATCH_ITEMS) {
    throw new StapleError("validation", `Select at most ${MAX_BATCH_ITEMS} tasks at once; ${raw.length} were sent.`);
  }
  return raw.map((item, index) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    const ref = typeof entry.ref === "string" ? entry.ref.trim() : "";
    if (ref === "") throw new StapleError("validation", `items[${index}] names no task.`);
    const ws = typeof entry.ws === "string" && entry.ws !== "" ? entry.ws : undefined;
    return { ws, ref };
  });
}

/**
 * Apply `op` to every item, batching consecutive same-workspace writes into one outer SQLite
 * transaction (each store write uses its own nested `tx` savepoint, so a refused row never rolls
 * back previously succeeded rows) and notifying hub cross-blockers once after the batch finishes.
 */
export function applyBatch(
  handleFor: (ws?: string) => BatchHandle,
  items: readonly BatchItem[],
  op: BatchOp,
  by: FlowActor,
  notifyBatchResolved?: (resolved: ReadonlyArray<{ slug: string; identifier: string }>) => void,
): BatchResult {
  const result: BatchResult = { changed: [], unchanged: [] };
  const resolvedForHub: Array<{ slug: string; identifier: string }> = [];
  // One handle per workspace for the whole batch: in hub mode resolving one opens the hub.
  const handles = new Map<string | undefined, BatchHandle>();
  const handleOf = (ws: string | undefined): BatchHandle => {
    let handle = handles.get(ws);
    if (handle === undefined) {
      handle = handleFor(ws);
      handles.set(ws, handle);
    }
    return handle;
  };
  const deferNotify = (slug: string, identifier: string) => {
    resolvedForHub.push({ slug, identifier });
  };

  let i = 0;
  while (i < items.length) {
    const first = items[i]!;
    let handle: BatchHandle;
    try {
      handle = handleOf(first.ws);
    } catch (error) {
      result.unchanged.push({ ref: first.ref, reason: error instanceof Error ? error.message : String(error) });
      i += 1;
      continue;
    }
    // Group consecutive items targeting the same workspace into one outer transaction
    // so SQLite commits once per workspace run instead of once per item.
    const runStart = i;
    let runEnd = i + 1;
    while (runEnd < items.length && items[runEnd]!.ws === first.ws) runEnd += 1;

    tx(handle.store.db, () => {
      for (let k = runStart; k < runEnd; k += 1) {
        const item = items[k]!;
        let name = item.ref;
        try {
          const issue = handle.store.getIssue(item.ref);
          name = issue.identifier;
          const reason = applyOne(handle, issue, op, by, deferNotify);
          if (reason === null) result.changed.push(name);
          else result.unchanged.push({ ref: name, reason });
        } catch (error) {
          result.unchanged.push({ ref: name, reason: error instanceof Error ? error.message : String(error) });
        }
      }
    });
    i = runEnd;
  }

  if (resolvedForHub.length > 0) {
    if (notifyBatchResolved) {
      notifyBatchResolved(resolvedForHub);
    } else {
      for (const entry of resolvedForHub) notifyHubResolvedSafe(entry.slug, entry.identifier);
    }
  }
  return result;
}

/** One row. Null when it changed; otherwise why it did not. A refusal throws the store's own error. */
function applyOne(
  handle: BatchHandle,
  issue: Issue,
  op: BatchOp,
  by: FlowActor,
  notifyResolved: (slug: string, identifier: string) => void,
): string | null {
  const { store } = handle;
  switch (op.type) {
    case "queue":
      // The row menu's "Queue last": appended, and a row already in the plan is a replay.
      return store.queue().enqueue(issue.id, {}, by.actor).replayed ? "already queued" : null;
    case "priority":
      if (issue.priority === op.priority) return `already ${op.priority} priority`;
      store.updateIssue(issue.id, { priority: op.priority }, by.actor);
      return null;
    case "label":
      // The drawer's label editor: the label is added to the set the row already has.
      if (issue.labels.includes(op.label)) return `already labelled ${op.label}`;
      store.updateIssue(issue.id, { labels: [...issue.labels, op.label] }, by.actor);
      return null;
    case "cancel":
      if (store.categoryOf(issue.status) === "cancelled") return "already cancelled";
      assertFlowSilent(store, issue.id, store.primaryStatusFor("cancelled"), by);
      writeRowStatus(handle, issue.id, store.primaryStatusFor("cancelled") as IssueStatus, undefined, by.actor, notifyResolved, {}, by.person ? { patch: {}, internal: { writer: { person: by.person } } } : undefined);
      return null;
  }
}
