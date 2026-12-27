/**
 * The members a horizon holds through the plan (design/plan.md, "Membership").
 *
 * A horizon is a milestone. Its members come from its plan records without anyone typing them:
 * a promoted record on the horizon is a member, and so is every issue a record on it links for
 * delivery (an exploration link is not the horizon's work), and so is a plain epic a person
 * scheduled on it.
 * Moving a record moves its work; unscheduling removes it; a member a person put in a
 * milestone by hand (`milestone_members`) stays where it was put and wins over the plan. A voided
 * record places nothing: a void takes it off its horizon, and one another device scheduled
 * meanwhile puts neither itself nor what it links there.
 *
 * `plan_members` holds the result on this device. It is rebuilt by one deterministic function of
 * synchronized facts (the records' horizon, rank, kind and links, and which issues exist), so
 * every device that holds the same facts holds the same rows. It is never journaled and never
 * seeded: two devices that move ideas offline exchange only the ideas' fields, which merge per
 * field, and each rebuilds the same membership. A replicated ordered list for it would make two
 * such moves a conflict on the plan for a person to settle.
 */
import type { DatabaseSync } from "node:sqlite";
import { MILESTONE_KIND } from "./milestones.js";
import { IDEA_KIND, PROMOTED_KIND } from "./plan.js";
import { stmt } from "./db.js";
import { visibleSql } from "./visibility.js";

interface RecordRow {
  id: string;
  kind: string;
  plan_maturity: string | null;
  plan_horizon_id: string;
  plan_rank: number | null;
}

/**
 * The horizons the plan shows, as a condition on `issues`: a milestone with a plan rank, unless a
 * person removed it. Removing one cancels it by hand, and that cancel is the only status that
 * hides a horizon. Its derived status never does: a horizon whose work is all done is shipped and
 * still a column, and one derivation cancelled (an earlier build did) is still a column, keeps
 * its members, and derives again from them.
 */
export const LISTED_HORIZON = `kind = '${MILESTONE_KIND}' AND plan_rank IS NOT NULL
  AND NOT (status IN (SELECT id FROM workspace_statuses WHERE category = 'cancelled')
           AND (derived_status IS NULL OR derived_status <> status))`;

/**
 * What a horizon can be set on, as a condition on `issues`: a plan record, and a plain epic (an
 * epic with no plan record behind it) a person scheduled there (`PlanStore.scheduleEpic`). A plain
 * epic has no plan rank, so it follows the records. One a record has linked for delivery since
 * keeps its value but places nothing: the record's horizon is its work's (`plainEpicsOwned`).
 */
export const SCHEDULED_ON_HORIZON = `(plan_maturity IS NOT NULL OR kind = '${PROMOTED_KIND}')`;

/** The membership the plan's facts imply: issue id to horizon id, in the plan's order. */
export function derivePlanMembers(db: DatabaseSync): Array<{ issueId: string; milestoneId: string }> {
  const horizons = new Set((db.prepare(`SELECT id FROM issues WHERE ${LISTED_HORIZON}`).all() as Array<{ id: string }>).map((row) => row.id));
  if (horizons.size === 0) return [];
  const records = (
    stmt(db, `SELECT id, kind, plan_maturity, plan_horizon_id, plan_rank FROM issues WHERE ${SCHEDULED_ON_HORIZON} AND plan_horizon_id IS NOT NULL AND ${visibleSql(db)}`)
      .all() as unknown as RecordRow[]
  )
    .filter((row) => horizons.has(row.plan_horizon_id))
    // The plan's order, then the UUID: the same order on every device for the same facts.
    .sort((a, b) => (a.plan_rank ?? Number.MAX_SAFE_INTEGER) - (b.plan_rank ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));
  const kindOf = new Map(records.map((record) => [record.id, record.kind]));
  // Delivery links only: research and proofs of concept linked to an idea are not its horizon's work.
  // Every one in one read, each target's kind joined in (null for an issue this device lacks, or a
  // voided one). A voided idea's links, which another device may have made meanwhile, claim nothing.
  const linksOf = new Map<string, string[]>();
  const linkRows = stmt(
    db,
    `SELECT l.idea_id, l.issue_id, i.kind FROM plan_links l
       JOIN issues a ON a.id = l.idea_id AND ${visibleSql(db, "a")}
       LEFT JOIN issues i ON i.id = l.issue_id AND ${visibleSql(db, "i")}
      WHERE l.purpose = 'delivery' ORDER BY l.linked_at, l.issue_id`,
  ).all() as Array<{ idea_id: string; issue_id: string; kind: string | null }>;
  for (const link of linkRows) {
    if (link.kind !== null) kindOf.set(link.issue_id, link.kind);
    const list = linksOf.get(link.idea_id);
    if (list) list.push(link.issue_id);
    else linksOf.set(link.idea_id, [link.issue_id]);
  }
  const owned = plainEpicsOwned(records, linkRows);
  const out: Array<{ issueId: string; milestoneId: string }> = [];
  const placed = new Set<string>();
  const place = (issueId: string, milestoneId: string) => {
    if (placed.has(issueId) || horizons.has(issueId)) return;
    const kind = kindOf.get(issueId);
    // Only tracker work is a member: not an idea, not a milestone, not an issue this device lacks.
    if (kind === undefined || kind === IDEA_KIND || kind === MILESTONE_KIND) return;
    placed.add(issueId);
    out.push({ issueId, milestoneId });
  };
  for (const record of records) {
    if (owned.has(record.id)) continue;
    if (record.kind !== IDEA_KIND) place(record.id, record.plan_horizon_id);
    for (const issueId of linksOf.get(record.id) ?? []) place(issueId, record.plan_horizon_id);
  }
  return out;
}

/**
 * The scheduled plain epics a plan record links for delivery: the record's horizon is theirs, so
 * the value each kept places nothing. Links only, never ancestry: a link is a plan write, which
 * rebuilds this membership on the device that makes it, while moving an issue is not. An epic
 * moved beneath a record keeps the horizon a person scheduled it on, as a hand placement does.
 */
function plainEpicsOwned(records: readonly RecordRow[], links: ReadonlyArray<{ issue_id: string }>): Set<string> {
  const linked = new Set(links.map((link) => link.issue_id));
  return new Set(records.filter((record) => record.plan_maturity === null && linked.has(record.id)).map((record) => record.id));
}

/**
 * Rebuild `plan_members` from the plan's facts. Answers the milestones whose derived membership
 * changed, so a caller that wrote the facts can re-derive their status; a device applying a pull
 * receives that re-derivation from the device that made the change.
 */
export function rebuildPlanMembers(db: DatabaseSync, trackMoves?: (ids: string[]) => void | (() => void)): string[] {
  const exists = stmt(db, "SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'plan_members'").get() !== undefined;
  if (!exists) return [];
  const next = derivePlanMembers(db);
  const before = new Map(
    (stmt(db, "SELECT issue_id, milestone_id, position FROM plan_members").all() as Array<{ issue_id: string; milestone_id: string; position: number }>).map(
      (row) => [row.issue_id, row],
    ),
  );
  const changed = new Set<string>();
  const wanted = new Map(next.map((entry, position) => [entry.issueId, { milestoneId: entry.milestoneId, position }]));
  const moves = [...new Set([...before.keys(), ...wanted.keys()])].filter(
    (id) => before.get(id)?.milestone_id !== wanted.get(id)?.milestoneId,
  );
  const reportInstructions = moves.length > 0 ? trackMoves?.(moves) : undefined;
  for (const [issueId, row] of before) {
    const want = wanted.get(issueId);
    if (want === undefined || want.milestoneId !== row.milestone_id || want.position !== row.position) {
      stmt(db, "DELETE FROM plan_members WHERE issue_id = ?").run(issueId);
      changed.add(row.milestone_id);
      if (want !== undefined) changed.add(want.milestoneId);
    }
  }
  const insert = stmt(db, "INSERT OR IGNORE INTO plan_members (issue_id, milestone_id, position) VALUES (?, ?, ?)");
  for (const [issueId, want] of wanted) {
    const row = before.get(issueId);
    if (row !== undefined && row.milestone_id === want.milestoneId && row.position === want.position) continue;
    insert.run(issueId, want.milestoneId, want.position);
    changed.add(want.milestoneId);
  }
  reportInstructions?.();
  return [...changed].sort();
}
