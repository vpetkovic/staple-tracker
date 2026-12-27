/**
 * Instruction documents: the text the tracker hands to every ticket beneath an issue and to
 * every run that takes one (`design/runs.md`, "Instruction documents").
 *
 * A document is an instruction document when its head revision carries the flag (migration
 * 019; `staple doc <ref> <key> --put <file> --instructions`). A run carries instructions of
 * its own (`run start --instructions <file>`), which are machine-local like the run.
 *
 * ## Which apply to a ticket, nearest first
 *
 *  1. `self`: the ticket's own instruction documents.
 *  2. `parent`: each ancestor's, by the parent chain, the nearest first.
 *  3. `milestone`: the ticket's milestone's. Membership is not ancestry, so this is the
 *     effective milestone: the ticket's own membership, else its nearest ancestor's
 *     (`nearestMilestone`). A member epic's descendants are covered this way.
 *     A milestone that merely references a ticket supplies no instructions.
 *  4. `run`: the run's own, when the ticket is read for a run.
 *
 * Two sources holding the same key conflict, and the nearest wins: the farther one is still
 * listed, with `effective: false` and `shadowedBy` naming the winner, so a reader sees what
 * was set and where, not only the result.
 */

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { MILESTONE_KIND, MILESTONE_MEMBERSHIP, nearestMilestone } from "./milestones.js";
import { RUN_MODES, isRunMode } from "./plan-lifecycle-table.js";
import { MAX_TREE_DEPTH, StapleError } from "./types.js";
import { stmt } from "./db.js";
import { insertEvent } from "./event-log.js";
import type { WorkspaceStore } from "./store.js";
import { hasColumn, standingSql, visibleSql } from "./visibility.js";

/** Shared by agents reading a ticket over MCP and sessions driven through the CLI. */
export const COORDINATION_GUIDANCE =
  "Read execution and dependencies separately. Check waitingOn for blockers and contracts for agreement holds. " +
  "Follow pickup and checkout even with coordination off. " +
  "Never enable the experiment or override a hold on your own. " +
  "Speculative means agreed but unfinished. Recheck changes. On agreementRevoked (including cancellation), keep your claim and consult the team. " +
  "Declare paths and update Files touched. On overlapWarnings, limit shared edits and log them. " +
  "Only a person decides an overlap. A releaseRequested notice overrides the usual rule to keep your claim. Save a handoff and release the ticket. " +
  "Check Compatibility and Verification before handoff. Review “Behind” changes. For “May be behind”, wait for a tag. " +
  "Use relate with scope for watched paths. Refresh queued source_review tasks with reconcile_reviews. " +
  "Answer on the consumer to close its review. Assess in-flight notices on your claim. " +
  "Inspect source_change for the consumer. Use answer_source with expected set to the reviewed revision and verify with evidence, follow_up or not_affected with a reason. " +
  "Only a person can withdraw a verdict. Read check_flow_gate blockers and notes before advancing. " +
  "Use staple verify <ref> --source <source> --expected <revision> --evidence <proof> or verify_source. " +
  "For unaffected work use --not-affected -m <why>. To close while behind, supply --behind-reason or behind_reason on update_task. " +
  "Record manual changes with staple source bump <source> -m <change>. Never reopen done tickets just because a source moved.";

export const INSTRUCTION_SOURCE_KINDS = ["self", "parent", "milestone", "run"] as const;
export type InstructionSourceKind = (typeof INSTRUCTION_SOURCE_KINDS)[number];

/** Where one instruction comes from. */
export interface InstructionSource {
  kind: InstructionSourceKind;
  /** The issue's identifier; null for a run's own. */
  ref: string | null;
  issueId: string | null;
  /** The issue's title; null for a run's own. */
  title: string | null;
  /** The run; null for an issue's document. */
  runId: string | null;
}

export interface ResolvedInstruction {
  key: string;
  /** The document's head revision; null for a run's own, which has no revisions. */
  revision: number | null;
  /** The document's title, when it has one. */
  title: string | null;
  body: string;
  author: string | null;
  updatedAt: string | null;
  source: InstructionSource;
  /** False when a nearer source holds the same key. */
  effective: boolean;
  /** The nearer source that wins this key; null when this one is effective. */
  shadowedBy: InstructionSource | null;
}

/** One run instruction as `runs.instructions` holds it. */
export interface RunInstruction {
  key: string;
  body: string;
}

const RUN_KEY = /^[a-z0-9._-]{1,64}$/;

/**
 * A run instruction's key from its file name: `rules.md` is `rules`. Lower-cased, anything
 * outside a document key's alphabet replaced, so it can shadow and be shadowed by a document
 * of the same key.
 */
export function runInstructionKey(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const stem = base.replace(/\.[^.]+$/, "");
  const key = stem.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return key === "" ? "run" : key;
}

/** Validate and normalize run instructions before they are stored. Keys must be distinct. */
export function normalizeRunInstructions(input: readonly RunInstruction[]): RunInstruction[] {
  const seen = new Set<string>();
  const out: RunInstruction[] = [];
  for (const entry of input) {
    const key = entry.key.trim().toLowerCase();
    if (!RUN_KEY.test(key)) throw new StapleError("validation", `Run instruction key must be 1-64 chars of a-z 0-9 . _ -: ${entry.key}`);
    if (seen.has(key)) throw new StapleError("validation", `Two run instructions share the key "${key}". Give each file its own name.`);
    if (entry.body.trim() === "") throw new StapleError("validation", `Run instruction "${key}" is empty.`);
    seen.add(key);
    out.push({ key, body: entry.body });
  }
  return out;
}

/** `runs.instructions` as read, tolerating a null or a malformed value as none. */
export function parseRunInstructions(raw: string | null): RunInstruction[] {
  if (raw === null || raw === "") return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter(
      (entry): entry is RunInstruction => typeof entry === "object" && entry !== null && typeof entry.key === "string" && typeof entry.body === "string",
    );
  } catch {
    return [];
  }
}

interface ChainRow {
  id: string;
  identifier: string;
  title: string;
  parent_id: string | null;
}

/**
 * The issue first, then its parent, then the grandparent: as far as `MAX_TREE_DEPTH` reaches. A
 * voided ancestor is passed over, so what it says reaches nothing; the one above it still does.
 */
function chainOf(db: DatabaseSync, issueId: string): ChainRow[] {
  const read = stmt(db, `SELECT id, identifier, title, parent_id, ${visibleSql(db)} AS shown FROM issues WHERE id = ?`);
  const chain: ChainRow[] = [];
  const seen = new Set<string>();
  let cursor: string | null = issueId;
  while (cursor !== null && seen.size <= MAX_TREE_DEPTH && !seen.has(cursor)) {
    const row = read.get(cursor) as (ChainRow & { shown: number }) | undefined;
    if (row === undefined) break;
    if (row.shown === 1 || row.id === issueId) chain.push(row);
    seen.add(row.id);
    cursor = row.parent_id;
  }
  return chain;
}

/** The issues whose instruction documents reach `issueId`, nearest first, with how each reaches it. */
export function instructionSources(db: DatabaseSync, issueId: string): Array<{ kind: Exclude<InstructionSourceKind, "run">; row: ChainRow }> {
  const chain = chainOf(db, issueId);
  if (chain.length === 0) return [];
  const sources: Array<{ kind: Exclude<InstructionSourceKind, "run">; row: ChainRow }> = chain.map((row, index) => ({
    kind: index === 0 ? "self" : "parent",
    row,
  }));
  const memberRows = db
    .prepare(`SELECT issue_id, milestone_id FROM ${MILESTONE_MEMBERSHIP} WHERE issue_id IN (${chain.map(() => "?").join(",")})`)
    .all(...chain.map((row) => row.id)) as Array<{ issue_id: string; milestone_id: string }>;
  const memberOf = new Map(memberRows.map((row) => [row.issue_id, row.milestone_id]));
  const milestoneId = nearestMilestone(
    chain.map((row) => row.id),
    memberOf,
  );
  // A ticket filed under its milestone already reads it as a parent.
  if (milestoneId !== null && !chain.some((row) => row.id === milestoneId)) {
    const row = stmt(db, "SELECT id, identifier, title, parent_id FROM issues WHERE id = ?").get(milestoneId) as ChainRow | undefined;
    if (row !== undefined) sources.push({ kind: "milestone", row });
  }
  return sources;
}

/** The instruction documents on one issue, by key. */
function instructionDocumentsOf(
  db: DatabaseSync,
  issueId: string,
): Array<{ key: string; revision: number; title: string | null; body: string; author: string | null; createdAt: string }> {
  return stmt(db, `SELECT d.key, d.current_revision AS revision, NULLIF(d.title, '') AS title, r.body, r.author, r.created_at AS createdAt
         FROM documents d
         JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
        WHERE d.issue_id = ? AND r.instructions = 1 AND ${standingSql(db)}
        ORDER BY d.key`)
    .all(issueId) as Array<{ key: string; revision: number; title: string | null; body: string; author: string | null; createdAt: string }>;
}

/** The key a horizon's run setting reaches its work under. */
export const HORIZON_RUN_KEY = "horizon-run";

/**
 * A horizon's run setting as an instruction (design/plan.md, "Lenses"): how far agents take it,
 * and its goal, both the person's. Null for an issue that is not a horizon, or a horizon with
 * neither set. A document the person keyed `horizon-run` on a nearer issue shadows it.
 */
function horizonRunOf(db: DatabaseSync, issueId: string): string | null {
  const row = stmt(db, "SELECT identifier, title, plan_run_mode, acceptance_criteria FROM issues WHERE id = ? AND kind = ? AND plan_rank IS NOT NULL")
    .get(issueId, MILESTONE_KIND) as { identifier: string; title: string; plan_run_mode: string | null; acceptance_criteria: string | null } | undefined;
  if (row === undefined) return null;
  const mode = isRunMode(row.plan_run_mode) ? row.plan_run_mode : null;
  const goal = row.acceptance_criteria ? (JSON.parse(row.acceptance_criteria) as string[]) : [];
  if (mode === null && goal.length === 0) return null;
  const lines = [`${row.title} (${row.identifier}) is a horizon of the plan.`];
  lines.push(mode === null ? "How far to take it: not set; work it as any milestone." : `How far to take it: ${RUN_MODES[mode].label}. ${RUN_MODES[mode].asks}`);
  if (goal.length > 0) lines.push("", "Its goal:", ...goal.map((criterion) => `- ${criterion}`));
  lines.push("", "The person sets both in the Plan view; read them, do not change them.");
  return lines.join("\n");
}

/** The key under which a horizon tells its work how plan steps are worked. */
export const HORIZON_PLAN_KEY = "horizon-plan";

/**
 * How an agent works a horizon's plan steps (design/plan.md, "Plan steps"), as an instruction on
 * every ticket of the horizon and on the horizon itself, with planning on. The steps themselves
 * arrive beside the tickets, so only the horizon's name and number vary in the text. Null
 * for an issue that is not a horizon. A document keyed `horizon-plan` on a nearer issue shadows it.
 */
function horizonPlanOf(db: DatabaseSync, issueId: string): string | null {
  const row = stmt(db, "SELECT identifier, title FROM issues WHERE id = ? AND kind = ? AND plan_rank IS NOT NULL").get(issueId, MILESTONE_KIND) as
    | { identifier: string; title: string }
    | undefined;
  if (row === undefined) return null;
  return [
    `${row.title} (${row.identifier}) is a horizon of the plan. Its planned work that is not tickets yet comes as plan steps beside its tickets: planSteps on queue next, next_task, continue_run, get_milestone and list_horizons, in plan order, each with who acts next (agent, person or nobody) and what to do.`,
    "",
    "1. Tickets first: while one is eligible, take it.",
    "2. With no ticket left, take the first step whose who is agent and do what its instruction says.",
    "3. The rest are the person's (who is person) or nobody's yet (who is nobody): stop on them. Before you stop, carry an answer_questions step's questions to the person and record each answer, and tell the person when a mark_shaped idea is ready. Never mark an idea shaped, schedule it or move its dates yourself.",
    "4. A wait step is nobody's yet. Never scaffold a waiting idea. The person releases one waiting on a date by moving its planned start; one waiting on an idea above it or on what it is blocked by waits until that idea is shaped or that blocker has shipped (or been dropped).",
    "",
    "An idea is never claimed, queued or checked out, and neither is a step.",
  ].join("\n");
}

/** A run's own instructions and when it started, or null when there is no such run. */
function runInstructionsOf(db: DatabaseSync, runId: string): { instructions: RunInstruction[]; startedAt: string; actor: string } | null {
  const row = stmt(db, "SELECT instructions, started_at, actor FROM runs WHERE id = ?").get(runId) as
    | { instructions: string | null; started_at: string; actor: string }
    | undefined;
  if (row === undefined) return null;
  return { instructions: parseRunInstructions(row.instructions), startedAt: row.started_at, actor: row.actor };
}

/**
 * Every instruction that applies to `issueId`, nearest first, with the source of each and
 * whether it is the one in effect for its key. With `runId`, the run's own come last.
 */
export function resolveInstructions(db: DatabaseSync, issueId: string, options: { runId?: string | null; planning?: boolean } = {}): ResolvedInstruction[] {
  return resolveFromSources(db, instructionSources(db, issueId), options);
}

function resolveFromSources(
  db: DatabaseSync,
  sources: ReturnType<typeof instructionSources>,
  options: { runId?: string | null; planning?: boolean },
): ResolvedInstruction[] {
  const out: ResolvedInstruction[] = [];
  const winners = new Map<string, InstructionSource>();
  const add = (entry: Omit<ResolvedInstruction, "effective" | "shadowedBy">): void => {
    const winner = winners.get(entry.key);
    if (winner === undefined) winners.set(entry.key, entry.source);
    out.push({ ...entry, effective: winner === undefined, shadowedBy: winner ?? null });
  };
  for (const { kind, row } of sources) {
    const source: InstructionSource = { kind, ref: row.identifier, issueId: row.id, title: row.title, runId: null };
    for (const doc of instructionDocumentsOf(db, row.id)) {
      add({ key: doc.key, revision: doc.revision, title: doc.title, body: doc.body, author: doc.author, updatedAt: doc.createdAt, source });
    }
    const run = options.planning === true ? horizonRunOf(db, row.id) : null;
    if (run !== null) add({ key: HORIZON_RUN_KEY, revision: null, title: `How far to take ${row.title}`, body: run, author: null, updatedAt: null, source });
    const steps = options.planning === true ? horizonPlanOf(db, row.id) : null;
    if (steps !== null) add({ key: HORIZON_PLAN_KEY, revision: null, title: `How to work the plan steps of ${row.title}`, body: steps, author: null, updatedAt: null, source });
  }
  const runId = options.runId ?? null;
  if (runId !== null) {
    const held = runInstructionsOf(db, runId);
    if (held !== null) return withRunInstructions(out, held.instructions, { runId, actor: held.actor, startedAt: held.startedAt });
  }
  return out;
}

/**
 * `list` with a run's own instructions added last, shadowed by any nearer source with the same
 * key. What `resolveInstructions` does for a stored run, and what a dry run previews for a run
 * not started yet.
 */
export function withRunInstructions(
  list: readonly ResolvedInstruction[],
  entries: readonly RunInstruction[],
  run: { runId: string; actor: string | null; startedAt: string | null },
): ResolvedInstruction[] {
  const out = [...list];
  const winners = new Map<string, InstructionSource>();
  for (const entry of list) if (entry.effective) winners.set(entry.key, entry.source);
  const source: InstructionSource = { kind: "run", ref: null, issueId: null, title: null, runId: run.runId };
  for (const entry of entries) {
    const winner = winners.get(entry.key);
    if (winner === undefined) winners.set(entry.key, source);
    out.push({ key: entry.key, revision: null, title: null, body: entry.body, author: run.actor, updatedAt: run.startedAt, source, effective: winner === undefined, shadowedBy: winner ?? null });
  }
  return out;
}

// A run can supply the same text as a gained or lost rule. Keep only a digest in
// the event so each run can compare its fallback without copying document bodies.
function ruleDigest(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

/** A horizon supplies rules to itself and its members. The snapshot walks their descendants.
 * When planning becomes available or unavailable, every ranked milestone is affected. */
export function horizonInstructionRoots(db: DatabaseSync, id?: string): string[] {
  // Kind setup also runs on older workspaces, before migration 020 adds planning.
  if (!hasColumn(db, "issues", "plan_rank")) return [];
  const horizons = id === undefined
    ? (stmt(db, "SELECT id FROM issues WHERE kind = ? AND plan_rank IS NOT NULL").all(MILESTONE_KIND) as Array<{ id: string }>).map(row => row.id)
    : [id];
  if (!horizons.length) return [];
  const members = stmt(db, `SELECT issue_id FROM ${MILESTONE_MEMBERSHIP} WHERE milestone_id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(horizons)) as Array<{ issue_id: string }>;
  return [...horizons, ...members.map(row => row.issue_id)];
}

/** Snapshot before the write, then report once after the whole change in the same transaction. */
export function trackInstructionMoves(store: WorkspaceStore, roots: readonly string[], actor: string | null): () => void {
  const moves = instructionMoves(store);
  moves.capture(roots, actor);
  return moves.report;
}

/** A pull can carry one move over several pages. Remember the first rules each ticket had. */
export function instructionMoves(store: WorkspaceStore) {
  const db = store.db;
  const snapshot = (id: string, planning: boolean) => {
    const sources = instructionSources(db, id);
    const winners = new Map<string, { source: string; digest: string; revision: number | null }>();
    for (const rule of resolveFromSources(db, sources, { planning })) {
      if (!rule.effective || !rule.source.issueId) continue;
      winners.set(rule.key, { source: rule.source.issueId, digest: ruleDigest(rule.body), revision: rule.revision });
    }
    return { id, sources: new Set(sources.map(({ row }) => row.id)), winners };
  };
  const snapshots = new Map<string, { before: ReturnType<typeof snapshot>; actor: string | null }>();
  const capture = (roots: readonly string[], actor: string | null) => {
    if (roots.length === 0) return;
    // UNION visits overlapping trees once. Descendants can have their own overrides
    // or a different nearest milestone.
    const affected = stmt(db, `WITH RECURSIVE affected(id) AS (
        SELECT id FROM issues WHERE id IN (SELECT value FROM json_each(?))
        UNION SELECT i.id FROM issues i JOIN affected a ON i.parent_id = a.id
      ) SELECT id FROM affected`).all(JSON.stringify(roots)) as Array<{ id: string }>;
    const planning = store.planningOn();
    for (const { id } of affected) {
      const held = snapshots.get(id);
      if (!held) snapshots.set(id, { before: snapshot(id, planning), actor });
      else if (held.actor !== actor) held.actor = null;
    }
  };
  const report = () => {
    if (!snapshots.size) return;
    const planning = store.planningOn();
    for (const { before, actor } of snapshots.values()) {
      const after = snapshot(before.id, planning);
      if (!after.sources.size) continue; // A restore can remove the whole ticket.
      for (const key of new Set([...before.winners.keys(), ...after.winners.keys()])) {
        const previous = before.winners.get(key);
        const current = after.winners.get(key);
        if (previous?.digest === current?.digest) continue;
        // A document edit on a source that stayed in place has its own event.
        // Generated horizon instructions have no revision or separate edit event.
        if (previous?.revision != null || current?.revision != null) {
          if (previous && current && previous.source === current.source) continue;
          if (current && !previous && before.sources.has(current.source)) continue;
          if (previous && !current && after.sources.has(previous.source)) continue;
        }
        insertEvent(db, {
          kind: "instructions_changed",
          issueId: before.id,
          actor,
          payload: {
            key, revision: current?.revision ?? null, instructions: !!current, was: !!previous, inheritance: true,
            ...(!previous || !current ? { digest: current?.digest ?? previous?.digest } : {}),
          },
        });
      }
    }
    snapshots.clear();
  };
  return { capture, report, get pending() { return snapshots.size > 0; } };
}

/** One `instructions_changed` event as a run reports it. */
export interface InstructionChange {
  seq: number;
  ref: string | null;
  issueId: string;
  key: string;
  revision: number | null;
  /** Whether the document is still instructions, or the affected ticket still has this key after a move. */
  instructions: boolean;
  actor: string | null;
  at: string;
}

/** Keep prompts short after a bulk move. The structured take retains every change in order. */
export function summarizeInstructionChanges(changes: readonly InstructionChange[], ref: string): string {
  const limit = 10;
  const ordered = changes.length <= limit ? changes : [
    ...changes.filter((change) => change.ref === ref),
    ...changes.filter((change) => change.ref !== ref),
  ];
  const labels = ordered.slice(0, limit).map((change) => {
    const suffix = !change.instructions ? " (no longer instructions)" : change.revision === null ? "" : ` r${change.revision}`;
    return `${change.ref ?? change.issueId} ${change.key}${suffix}`;
  });
  const rest = changes.length - labels.length;
  if (rest > 0) labels.push(`${rest} more change${rest === 1 ? "" : "s"}`);
  return labels.join(", ");
}

/** The newest event seq, the watermark a run starts from. */
export function latestEventSeq(db: DatabaseSync): number {
  const row = stmt(db, "SELECT MAX(seq) AS seq FROM events").get() as { seq: number | null };
  return row.seq ?? 0;
}

/** The changes after the watermark, oldest first. A move names a ticket, a document edit names a source. */
export function instructionChangesSince(
  db: DatabaseSync,
  afterSeq: number,
  runInstructions: readonly RunInstruction[] = [],
  includes?: (id: string, inheritance: boolean) => boolean,
): InstructionChange[] {
  const rows = stmt(db, `SELECT e.seq, e.issue_id, e.actor, e.payload, e.created_at, i.identifier
         FROM events e LEFT JOIN issues i ON i.id = e.issue_id
        WHERE e.kind = 'instructions_changed' AND e.seq > ? AND (i.id IS NULL OR ${visibleSql(db, "i")})
        ORDER BY e.seq`)
    .all(afterSeq) as Array<{ seq: number; issue_id: string | null; actor: string | null; payload: string; created_at: string; identifier: string | null }>;
  const out: InstructionChange[] = [];
  for (const row of rows) {
    if (row.issue_id === null) continue;
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(row.payload) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    const inheritance = payload.inheritance === true;
    if (includes && !includes(row.issue_id, inheritance)) continue;
    const key = typeof payload.key === "string" ? payload.key : "";
    const fallback = inheritance ? runInstructions.find((rule) => rule.key === key) : undefined;
    if (fallback && payload.digest === ruleDigest(fallback.body)) continue;
    out.push({
      seq: row.seq,
      ref: row.identifier,
      issueId: row.issue_id,
      key,
      revision: typeof payload.revision === "number" ? payload.revision : null,
      instructions: payload.instructions === true || fallback !== undefined,
      actor: row.actor,
      at: row.created_at,
    });
  }
  return out;
}

/** The issue ids whose instruction documents reach `issueId`: what a change must touch to be news to it. */
export function instructionSourceIds(db: DatabaseSync, issueId: string): Set<string> {
  return new Set(instructionSources(db, issueId).map(({ row }) => row.id));
}

/**
 * Instructions as text a session reads: every effective one, nearest first, each under a
 * heading naming its source. Shadowed ones are named, not repeated. Empty when none apply.
 */
export function renderInstructions(list: readonly ResolvedInstruction[]): string {
  const effective = list.filter((entry) => entry.effective);
  if (effective.length === 0) return "";
  const lines: string[] = [];
  for (const entry of effective) {
    lines.push(`### ${entry.key} (${describeSource(entry.source)}${entry.revision !== null ? `, r${entry.revision}` : ""})`, "", entry.body.trim(), "");
  }
  const shadowed = list.filter((entry) => !entry.effective);
  if (shadowed.length > 0) {
    lines.push(
      "Overridden (a nearer source sets the same key):",
      ...shadowed.map((entry) => `- ${entry.key} from ${describeSource(entry.source)}, overridden by ${describeSource(entry.shadowedBy!)}`),
      "",
    );
  }
  return lines.join("\n").trimEnd();
}

/** `parent STA-12 "Title"`, `this ticket`, `run 1a2b3c4d`. */
export function describeSource(source: InstructionSource): string {
  switch (source.kind) {
    case "self":
      return `this ticket ${source.ref ?? ""}`.trim();
    case "parent":
      return `parent ${source.ref}`;
    case "milestone":
      return `milestone ${source.ref}`;
    case "run":
      return `run ${(source.runId ?? "").slice(0, 8)}`;
  }
}
