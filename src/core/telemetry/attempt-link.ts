/**
 * Which attempt a budget reading belongs to (`design/execution-telemetry.md`, "Linking
 * samples to attempts").
 *
 * `attemptId` is set when exactly one effectively open attempt on this machine matches the
 * reading's provider, account and harness `sessionRef`, and was running when the reading
 * was true (`observedAt` at or after its start, and before its end when it has one).
 * Otherwise the sample says `no_matching_attempt` or `ambiguous_attempt`. The candidates
 * come from the presence index (hub 006), which holds every attempt this machine started
 * with the session references it reported, its own and any an `attempt_session_added`
 * brought. The index is a cache that stores open and ended, not the read-time orphan state,
 * so each candidate is checked again against its own workspace's read-time rule.
 *
 * One linker serves one ingestion call and remembers what it read for the length of it: a
 * Codex backfill is thousands of readings from a handful of sessions, and each distinct
 * (provider, account, session) reads the hub once, each candidate its workspace once.
 *
 * Read-only on every database it opens.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openSqlite } from "../sqlite.js";
import type { AttemptLink } from "./budget-store.js";
import { viewAttempt } from "./attempt-derive.js";
import type { AttemptLinker } from "./ingest.js";

interface Candidate {
  readonly attemptId: string;
  readonly path: string;
  /** The lane the presence index holds for it (hub 007); a worker on a hub from before it. */
  readonly role: string;
}

/** An attempt as its own workspace reads it: open or not, and when it ran. */
interface Reading {
  readonly open: boolean;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

function readAttemptAt(path: string, attemptId: string): Reading | null {
  if (path === "" || !existsSync(path)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = openSqlite(path, { readOnly: true });
    const view = viewAttempt(db, attemptId);
    return view === null ? null : { open: view.state !== "ended", startedAt: view.startedAt, endedAt: view.endedAt };
  } catch {
    // A database that cannot be read, or predates attempts: no evidence the attempt is open.
    return null;
  } finally {
    db?.close();
  }
}

function sessionCandidates(home: string, sessionRef: string, account?: { provider: string; accountRef: string }): Candidate[] {
  let found: Candidate[] = [];
  const path = join(home, "hub.db");
  if (existsSync(path)) {
    const hub = openSqlite(path, { readOnly: true });
    try {
      if (hub.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attempt_presence'").get()) {
        const role = hub.prepare("SELECT 1 FROM pragma_table_info('attempt_presence') WHERE name = 'role'").get() !== undefined ? "p.role" : "'worker'";
        found = (
          hub
            .prepare(
              `SELECT p.attempt_id, w.path, ${role} AS role
                 FROM attempt_presence p JOIN workspaces w ON w.slug = p.workspace
                WHERE p.ended_at IS NULL ${account ? "AND p.provider = ? AND p.account_ref = ?" : ""}
                  AND EXISTS (SELECT 1 FROM json_each(p.session_refs) s WHERE s.value = ?)`,
            )
            .all(...(account ? [account.provider, account.accountRef, sessionRef] : [sessionRef])) as Array<{ attempt_id: string; path: string; role: string }>
        ).map((row) => ({ attemptId: row.attempt_id, path: row.path, role: row.role === "orchestrator" ? "orchestrator" : "worker" }));
      }
    } finally {
      hub.close();
    }
  }
  return found;
}

/** Session ownership is independent of budget capture. Recheck the cached candidates
 * against their workspace to exclude ended workers and read-time orphans.
 * An unreachable candidate still conflicts until we can verify it has ended. */
export function sessionHasOtherWorker(home: string, sessionRef: string, attemptId: string): boolean {
  return sessionCandidates(home, sessionRef).some(candidate =>
    candidate.role === "worker" && candidate.attemptId !== attemptId && readAttemptAt(candidate.path, candidate.attemptId)?.open !== false,
  );
}

/** The open worker attempts on this machine that report this session, in every workspace, by id. */
export function openWorkersOfSession(home: string, sessionRef: string): string[] {
  return sessionCandidates(home, sessionRef)
    .filter((candidate) => candidate.role === "worker" && readAttemptAt(candidate.path, candidate.attemptId)?.open === true)
    .map((candidate) => candidate.attemptId);
}

/** A linker for one ingestion call against the staple home `home`. */
export function attemptLinkerFor(home: string): AttemptLinker {
  const candidatesByKey = new Map<string, Candidate[]>();
  const readings = new Map<string, Reading | null>();

  const candidatesFor = (provider: string, accountRef: string, sessionRef: string): Candidate[] => {
    const key = JSON.stringify([provider, accountRef, sessionRef]);
    const cached = candidatesByKey.get(key);
    if (cached) return cached;
    const found = sessionCandidates(home, sessionRef, { provider, accountRef });
    candidatesByKey.set(key, found);
    return found;
  };

  const readingOf = (candidate: Candidate): Reading | null => {
    const key = `${candidate.path}\n${candidate.attemptId}`;
    if (!readings.has(key)) readings.set(key, readAttemptAt(candidate.path, candidate.attemptId));
    return readings.get(key) ?? null;
  };

  return ({ provider, accountRef, sessionRef, observedAt }): AttemptLink => {
    if (sessionRef === null) return { reason: "no_matching_attempt" };
    const matching = candidatesFor(provider, accountRef, sessionRef).filter((candidate) => {
      const reading = readingOf(candidate);
      if (reading === null || !reading.open) return false;
      if (observedAt === undefined) return true;
      return observedAt >= reading.startedAt && (reading.endedAt === null || observedAt < reading.endedAt);
    });
    /**
     * One harness session can hold an attempt in each lane (`design/timing-semantics.md`, "The
     * orchestrator lane"): the reading goes to the worker attempt, and to the orchestrator
     * attempt only when no worker attempt matches.
     */
    const workers = matching.filter((candidate) => candidate.role === "worker");
    const preferred = workers.length > 0 ? workers : matching;
    if (preferred.length === 1) return { attemptId: preferred[0]!.attemptId };
    return { reason: preferred.length === 0 ? "no_matching_attempt" : "ambiguous_attempt" };
  };
}
