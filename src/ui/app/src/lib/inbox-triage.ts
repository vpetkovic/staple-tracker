/**
 * Project the attention feed once for the Inbox, its badges and notifications.
 * Read marks never enter this calculation. Only a decision's own evidence or an
 * active personal reminder can move that decision out of Needs you.
 */
import type { AttentionRow } from "./types";

export type InboxView = "needs" | "waiting" | "updates";
export type InboxRow = AttentionRow & {
  lane: InboxView;
  subgroup: string;
  cta: string;
  /** Server writes always address the original fact. The browser key may cover a group or a new request. */
  rawKey: string;
  /** Only an explicit, confirmed response can retire these workspace notices. */
  acknowledgeable?: boolean;
  overlaps?: AttentionRow[];
  snoozedUntil?: number;
};

const ORDER: Record<InboxView, string[]> = {
  needs: ["Approvals", "Blocked on you", "Sync conflicts", "Reviews ready", "PR checks", "Merged PRs", "External issues",
    "Coordination decisions", "Source changes", "Urgent follow-ups", "Run recovery"],
  waiting: ["Other owners", "PR checks", "Draft reviews", "Agent activity", "Deferred decisions", "Snoozed"],
  updates: ["Overlap", "Dependencies cleared", "Run summaries", "Stale follow-ups"],
};

const OPERATOR_STOPS = new Set(["budget", "failure_streak", "planning_needed", "touched_main_line"]);
const SNOOZABLE = new Set(["gate_pending", "gate_resubmitted", "external_issue", "in_review", "pr_merged", "behind_source", "flow_proposal"]);

function placement(row: AttentionRow): [InboxView, string, string] {
  const facts = row.triage;
  switch (row.kind) {
    case "gate_pending": return ["needs", "Approvals", "Review"];
    case "gate_resubmitted": return ["needs", "Approvals", "Review changes"];
    case "stage_reached": return ["needs", "Approvals", "Decide"];
    case "flow_proposal": return ["needs", "Approvals", "Review proposal"];
    case "person_blocked": return ["needs", "Blocked on you", facts?.hold ? "Resolve hold" : "Unblock"];
    case "cloud_conflict": return ["needs", "Sync conflicts", "Resolve"];
    case "in_review":
      if (facts?.draft) return ["waiting", "Draft reviews", "View draft"];
      if (facts?.pending) return ["waiting", "PR checks", "View checks"];
      return ["needs", "Reviews ready", "Review"];
    case "pr_checks_failing":
      if (facts?.mine) return ["needs", "PR checks", "Inspect failure"];
      return facts?.mine === false || facts?.owner?.trim()
        ? ["waiting", "PR checks", "View checks"] : ["needs", "PR checks", "Triage failure"];
    case "pr_merged": return ["needs", "Merged PRs", "Verify and finish"];
    case "external_issue": return ["needs", "External issues", "Preview"];
    case "overlap":
      if (row.meta?.state === "held") return ["needs", "Coordination decisions", "Review overlap"];
      if (row.meta?.state === "deferred") return ["waiting", "Deferred decisions", "View handoff"];
      return ["updates", "Overlap", "View evidence"];
    case "behind_source": return ["needs", "Source changes", "Assess impact"];
    case "agreement_revoked": return ["needs", "Source changes", "Coordinate"];
    case "follow_up_urgent": return ["needs", "Urgent follow-ups", "Triage"];
    case "follow_up_stale": return ["updates", "Stale follow-ups", "View finding"];
    case "claim_silent": return ["waiting", "Agent activity", "View activity"];
    case "unblocked": return ["updates", "Dependencies cleared", "View ticket"];
    case "run_stopped":
      return OPERATOR_STOPS.has(facts?.stopReason ?? "")
        ? ["needs", "Run recovery", "View run"] : ["updates", "Run summaries", "View run"];
    case "run_stalled": return ["needs", "Run recovery", "View run"];
    // Keep decisions introduced by a newer server visible for triage.
    default: return ["needs", row.label || "Other decisions", row.action?.label || "Open"];
  }
}

export function canSnooze(row: AttentionRow): boolean {
  return SNOOZABLE.has(row.kind) && row.triage?.mine !== false && row.triage?.priority !== "critical"
    && placement(row)[0] === "needs";
}

/** Branches in review also match each other. Keep these comparisons separate
 * from a current writer, even when they have exactly the same shared paths. */
function reviewsOnly(row: AttentionRow) {
  const pair = row.meta?.pair;
  return pair?.issue.inReview && pair.other.inReview && pair.issue.workspace === pair.other.workspace;
}

/** The common ticket can be on either side. Take the largest set of pairs sharing
 * one ticket and the exact same paths, then remove those pairs from consideration.
 * Removing entire cases when scoping the list therefore leaves the other cases
 * unchanged. A single pair keeps the server's subject. Holds stay independent. */
function warningGroups(rows: readonly AttentionRow[]) {
  const groups = new Map<AttentionRow, string>();
  const pairs = new Map<AttentionRow, [string, string]>();
  const remaining = new Map<string, Set<AttentionRow>>();
  const bySize: string[][] = [];
  for (const row of rows) {
    const m = row.meta;
    if (row.kind !== "overlap" || !m?.issueId || !m.files?.length || (m.state && m.state !== "warning")) continue;
    const files = m.filesKey ?? JSON.stringify([...m.files].sort());
    if (reviewsOnly(row)) {
      groups.set(row, `${row.workspace}/overlap/reviews/${files}`);
      continue;
    }
    const focal = `${m.issueWorkspace ?? row.workspace}/overlap/${m.issueId}/${files}`;
    const peer = `${m.otherWorkspace ?? row.workspace}/overlap/${m.otherIssueId}/${files}`;
    groups.set(row, focal);
    pairs.set(row, [focal, peer]);
    for (const key of [focal, peer]) {
      const members = remaining.get(key) ?? new Set<AttentionRow>();
      members.add(row);
      remaining.set(key, members);
      // Index each possible smaller size now, so no rescan is needed when a pair is taken.
      if (members.size > 1) (bySize[members.size] ??= []).push(key);
    }
  }
  for (let size = bySize.length - 1; size >= 2; size--) {
    for (const key of bySize[size]!.sort()) {
      const members = remaining.get(key)!;
      if (members.size !== size) continue;
      for (const row of members) {
        groups.set(row, key);
        for (const end of pairs.get(row)!) remaining.get(end)!.delete(row);
      }
    }
  }
  return groups;
}

/** A hub group belongs to all affected workspaces even though the server sends it once. */
export function rowWorkspaces(row: AttentionRow & { overlaps?: AttentionRow[] }): string[] {
  const workspaces = new Set([row.workspace]);
  for (const child of row.children ?? []) if (child.workspace) workspaces.add(child.workspace);
  for (const pair of row.overlaps ?? [row]) {
    if (pair.meta?.issueWorkspace) workspaces.add(pair.meta.issueWorkspace);
    if (pair.meta?.otherWorkspace) workspaces.add(pair.meta.otherWorkspace);
  }
  return [...workspaces];
}

export function rowsForWorkspace<T extends AttentionRow>(rows: readonly T[], ws: string): T[] {
  if (!ws) return [...rows];
  const matches = new Set(rows.filter(row => rowWorkspaces(row).includes(ws)));
  const groups = warningGroups(rows);
  const selected = new Set([...matches].map(row => groups.get(row)).filter(key => key !== undefined));
  return rows.filter(row => matches.has(row) || selected.has(groups.get(row) ?? "")).map(row => {
    // Opening a source review starts from a local child, but the checklist stays intact.
    if (!row.children?.some(child => child.workspace === ws) || row.children[0]?.workspace === ws) return row;
    return { ...row, children: [...row.children].sort((a, b) => Number(b.workspace === ws) - Number(a.workspace === ws)) };
  });
}

/** Changed work can arrive under the same server key between polls. Never include poll times or age text. */
function browserKey(row: AttentionRow): string {
  // A source revision is one decision across all its consumers. Which workspace
  // answered first, or which consumers we could read, cannot change its identity.
  if (row.group && (row.kind === "behind_source" || row.kind === "agreement_revoked")) {
    return `@hub/${row.kind}/${row.group}`;
  }
  const facts = row.triage;
  const revision = [facts?.revision, facts?.owner, facts?.headSha, row.meta?.state, row.meta?.version];
  if (row.children?.length) revision.push(...row.children.map(child => child.issueId).sort());
  return revision.some(Boolean) ? row.key + "@" + JSON.stringify(revision) : row.key;
}

function context(row: AttentionRow): string {
  const facts = row.triage;
  if (!facts) return row.detail;
  const owner = facts.owner && !row.detail?.includes(facts.owner) ? facts.owner : null;
  const status = facts.draft ? "Draft" : facts.pending ? "Checks pending" : null;
  const fetched = facts.fetchedAt && Number.isFinite(Date.parse(facts.fetchedAt))
    ? "Checked " + new Date(facts.fetchedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC" : null;
  return [owner, status, row.detail, facts.headSha?.slice(0, 8), fetched].filter(Boolean).join(" · ");
}

function projected(row: AttentionRow, snoozed?: ReadonlyMap<string, number>): InboxRow {
  const key = browserKey(row);
  let [lane, subgroup, cta] = placement(row);
  if (lane === "needs" && row.triage?.mine === false) {
    lane = "waiting";
    subgroup = "Other owners";
    cta = "View";
  }
  const until = snoozed?.get(key);
  const snoozedUntil = until && canSnooze(row) ? until : undefined;
  if (snoozedUntil) {
    lane = "waiting";
    subgroup = "Snoozed";
  }
  return {
    ...row, lane, subgroup, cta, key, rawKey: row.key, detail: context(row),
    dismissible: row.dismissible && lane === "updates" && row.kind !== "overlap",
    acknowledgeable: row.dismissible && lane === "needs" && (row.kind === "run_stopped" || row.kind === "follow_up_urgent"),
    ...(snoozedUntil ? { snoozedUntil } : {}),
    ...(row.kind === "overlap" && row.meta ? { workspace: row.meta.issueWorkspace ?? row.workspace, overlaps: [row] } : {}),
  };
}

/** Keep the full raw evidence for drill-in. New inherited copies of the same edit do not re-alert. */
function warning(key: string, pairs: AttentionRow[]): InboxRow {
  pairs.sort((a, b) => a.key.localeCompare(b.key));
  const first = pairs[0]!;
  const meta = first.meta!;
  const reversed = key.startsWith(`${meta.otherWorkspace ?? first.workspace}/overlap/${meta.otherIssueId}/`);
  const ref = reversed ? meta.otherIdentifier : first.ref;
  const workspace = (reversed ? meta.otherWorkspace : meta.issueWorkspace) ?? first.workspace;
  const direct = pairs.filter(row => !row.meta?.inherited);
  // A decision must bind both heads, while a read mark covers the same tickets
  // and shared paths even when one branch advances elsewhere.
  const evidence = direct.map(row => row.meta!.pairKey).sort();
  const oldest = pairs.reduce((a, b) => a.ageSeconds >= b.ageSeconds ? a : b);
  const who = pairs.length === 1 ? (reversed ? first.ref : meta.otherIdentifier) : `${pairs.length} other tickets`;
  const what = meta.files.length === 1 ? "1 file" : `${meta.files.length} files`;
  const reviews = reviewsOnly(first) ? new Set(pairs.flatMap(row => [row.meta!.issueId, row.meta!.otherIssueId])).size : 0;
  return {
    ...projected(first), key: key + "@" + JSON.stringify(evidence), workspace, ref: reviews ? null : ref,
    overlaps: pairs, ageSeconds: oldest.ageSeconds, since: oldest.since,
    title: reviews ? `${reviews} tickets in review share ${what}` : `${ref} shares ${what} with ${who}`,
    detail: `${direct.length ? "No pickup held" : "Inherited change · No action needed"} · ${meta.files.join(", ")}`,
  };
}

/** Fold only the matching prompt. Unrelated decisions on a ticket remain independently actionable. */
function duplicatePrompts(rows: readonly AttentionRow[]) {
  const reviews = new Set<string>(), failures = new Set<string>(), gates = new Set<string>(), blocks = new Set<string>();
  for (const row of rows) {
    if (!row.ref) continue;
    const key = row.workspace + "/" + row.ref;
    if (row.kind === "pr_checks_failing") failures.add(key);
    if (row.kind === "pr_merged" || row.kind === "stage_reached") reviews.add(key);
    if (row.kind === "gate_pending" || row.kind === "gate_resubmitted") gates.add(key);
    if (row.kind === "person_blocked") blocks.add(key);
  }
  return (row: AttentionRow): boolean => {
    if (row.kind === "in_review") {
      const key = row.workspace + "/" + row.ref;
      return reviews.has(key) || (failures.has(key) && !row.triage?.reviewReady);
    }
    if (row.kind !== "run_stopped") return false;
    const reason = row.triage?.stopReason;
    const matching = reason === "gate_pending" ? gates : reason === "vp_blocked" ? blocks : null;
    if (!matching) return false;
    const refs = row.triage?.stopRefs?.length ? row.triage.stopRefs : row.ref ? [row.ref] : [];
    return refs.length > 0 && refs.every(ref => matching.has(row.workspace + "/" + ref));
  };
}

function groupRank(row: InboxRow): number {
  if (row.subgroup === "External issues") {
    if (row.triage?.position === "first") return -1;
    if (row.triage?.position === "checks") return ORDER.needs.indexOf("PR checks") + 0.5;
    if (row.triage?.position === "last") return Number.MAX_SAFE_INTEGER;
  }
  const order = ORDER[row.lane];
  const rank = order.indexOf(row.subgroup);
  return rank < 0 ? order.length : rank;
}

const PRIORITIES = ["critical", "high", "medium", "low"];
/** An older server can leave either out of a row. */
const seen = (a?: string | null, b?: string | null) => (a ?? "").localeCompare(b ?? "", "en", { numeric: true });

/** Two that came together go by what a person sees of them, as the server has them. A key can hold a random id, so it settles only what is left. */
function compare(a: InboxRow, b: InboxRow): number {
  const priority = (row: InboxRow) => PRIORITIES.indexOf(row.triage?.priority ?? "medium");
  // Two rows a moment apart share an age in whole seconds on one read and not on the next.
  const since = (row: InboxRow) => Date.parse(row.since) || Infinity;
  return groupRank(a) - groupRank(b) || a.subgroup.localeCompare(b.subgroup)
    || priority(a) - priority(b) || (since(a) === since(b) ? 0 : since(a) - since(b)) || b.ageSeconds - a.ageSeconds
    || seen(a.ref, b.ref) || seen(a.title, b.title) || a.key.localeCompare(b.key);
}

/** The caller supplies active snoozes only, so all consumers can project the same read at the same instant. */
export function triageInbox(rows: readonly AttentionRow[], snoozed: ReadonlyMap<string, number> = new Map()): Record<InboxView, InboxRow[]> {
  const lanes: Record<InboxView, InboxRow[]> = { needs: [], waiting: [], updates: [] };
  const redundant = duplicatePrompts(rows);
  const warnings = warningGroups(rows);
  const groups = new Map<string, AttentionRow[]>();
  for (const row of rows) {
    if (redundant(row)) continue;
    const key = warnings.get(row);
    if (key) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    } else {
      const item = projected(row, snoozed);
      lanes[item.lane].push(item);
    }
  }
  for (const [key, pairs] of groups) lanes.updates.push(warning(key, pairs));
  for (const lane of Object.values(lanes)) lane.sort(compare);
  return lanes;
}
