/**
 * Structural reconciliation for `/api/issues` poll responses.
 *
 * Every poll parses fresh JSON objects even when zero or only one issue changed. Reusing the
 * previous `IssueRow` reference for every unchanged row (and the previous array reference when
 * every row is unchanged) lets downstream `useMemo` hooks skip recomputation and lets
 * `TaskRowLine`'s `React.memo` short-circuit in O(1) via reference equality.
 */
import type { IssueRow } from "./types";
import { deepEqual } from "./useStaple";

function sameIssueRow(left: IssueRow, right: IssueRow): boolean {
  if (left === right) return true;
  if (
    left.workspace !== right.workspace ||
    left.issue.id !== right.issue.id ||
    left.issue.updatedAt !== right.issue.updatedAt ||
    left.issue.statusVersion !== right.issue.statusVersion ||
    left.issue.status !== right.issue.status ||
    left.issue.title !== right.issue.title
  ) {
    return false;
  }
  return deepEqual(left, right);
}

/**
 * Reconcile a freshly parsed `IssueRow[]` against the previous poll's array.
 * Preserves individual `IssueRow` object identities for unchanged rows, and returns `prev`
 * itself when length, order, and every row's contents are identical.
 */
export function reconcileIssueRows(prev: IssueRow[] | undefined, next: IssueRow[]): IssueRow[] {
  if (!prev || prev.length === 0) return next;
  let prevByKey: Map<string, IssueRow> | null = null;
  const findPrev = (row: IssueRow, index: number): IssueRow | undefined => {
    const candidate = prev[index];
    if (candidate && candidate.issue.id === row.issue.id && candidate.workspace === row.workspace) {
      return candidate;
    }
    if (prevByKey === null) {
      prevByKey = new Map();
      for (const item of prev) {
        prevByKey.set(`${item.workspace}/${item.issue.id}`, item);
      }
    }
    return prevByKey.get(`${row.workspace}/${row.issue.id}`);
  };

  let allIdentical = prev.length === next.length;
  const out = new Array<IssueRow>(next.length);
  for (let i = 0; i < next.length; i++) {
    const item = next[i]!;
    const old = findPrev(item, i);
    if (old && sameIssueRow(old, item)) {
      out[i] = old;
      if (old !== prev[i]) allIdentical = false;
    } else {
      out[i] = item;
      allIdentical = false;
    }
  }
  return allIdentical ? prev : out;
}
