/**
 * THE FEATURES IN PROGRESS, as the rail and the phone's More sheet list them under Features while
 * the unified workflow is on.
 *
 * A feature is an idea or an epic: one row whose kind flips from `idea` to `epic` when it is
 * promoted. A STARTED feature is an epic that work has begun on and that is not finished: it was
 * stamped started (directly, or when its first task started and lit it up) and is neither done
 * nor cancelled. Plain epics count as much as promoted ideas; a feature needs no plan.
 *
 * Read from the issues the page already holds (`session.issues`, every issue in scope, finished
 * ones included), so the list costs no request of its own and nothing on the poll. Pure: rows in,
 * rows out, tested without a DOM.
 */
import type { IssueRow } from "./types";

/** How many started features the rail lists before the rest fold into "n more". */
export const RAIL_FEATURE_LIMIT = 4;
/** How many the phone's More sheet lists. */
export const SHEET_FEATURE_LIMIT = 3;

export interface StartedFeature {
  workspace: string;
  identifier: string;
  title: string;
  /** The title up to its first colon: what a 28px row has room for. */
  shortTitle: string;
  /** Whole percent of its work that is done, rounded down; null while it has no work under it. */
  percent: number | null;
  /** The latest change to it or anything under it (ISO): the order the list is in. */
  lastActivity: string;
}

/** The title up to its first colon, trimmed; the whole title when that would leave nothing. */
export function shortFeatureTitle(title: string): string {
  const colon = title.indexOf(":");
  const head = colon < 0 ? title : title.slice(0, colon);
  return head.trim() || title.trim();
}

const isStarted = (row: IssueRow): boolean =>
  row.issue.kind === "epic" && row.issue.startedAt !== null && row.issue.completedAt === null && row.issue.cancelledAt === null;

/**
 * Every started feature in scope, most recent activity first (then by identifier, so the order is
 * stable), with how many of its tasks are done. Work under it is every descendant, at any depth,
 * in the same workspace; a cancelled one is not work.
 */
export function startedFeatures(rows: readonly IssueRow[]): StartedFeature[] {
  if (!rows.some(isStarted)) return [];
  const children = new Map<string, IssueRow[]>();
  for (const row of rows) {
    const parent = row.issue.parentId;
    if (parent === null) continue;
    const key = `${row.workspace}\u0000${parent}`;
    const list = children.get(key);
    if (list) list.push(row);
    else children.set(key, [row]);
  }
  const features: StartedFeature[] = [];
  for (const row of rows) {
    if (!isStarted(row)) continue;
    let total = 0;
    let done = 0;
    let lastActivity = row.issue.updatedAt;
    const seen = new Set<string>([row.issue.id]);
    const stack = [...(children.get(`${row.workspace}\u0000${row.issue.id}`) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (seen.has(next.issue.id)) continue;
      seen.add(next.issue.id);
      if (next.issue.updatedAt > lastActivity) lastActivity = next.issue.updatedAt;
      if (next.issue.cancelledAt === null) {
        total += 1;
        if (next.issue.completedAt !== null) done += 1;
      }
      stack.push(...(children.get(`${next.workspace}\u0000${next.issue.id}`) ?? []));
    }
    features.push({
      workspace: row.workspace,
      identifier: row.issue.identifier,
      title: row.issue.title,
      shortTitle: shortFeatureTitle(row.issue.title),
      // Rounded down from the exact product, as the server words a percent (29 of 50 is 58, not 57).
      percent: total === 0 ? null : Math.floor((done * 100) / total),
      lastActivity,
    });
  }
  features.sort((a, b) => (a.lastActivity < b.lastActivity ? 1 : a.lastActivity > b.lastActivity ? -1 : a.identifier.localeCompare(b.identifier)));
  return features;
}

/** The first `limit` and how many fold into "n more". */
export function featureSubRows(features: readonly StartedFeature[], limit: number): { shown: StartedFeature[]; more: number } {
  return { shown: features.slice(0, limit), more: Math.max(0, features.length - limit) };
}

/** "3 in progress", for the narrow rail's tooltip and the row's spoken name; null with none. */
export function featuresInProgressWords(count: number): string | null {
  return count > 0 ? `${count} in progress` : null;
}
