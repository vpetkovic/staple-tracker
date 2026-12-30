import { stmt } from "./db.js";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { stapleHome } from "../config/home.js";
import { EVENT_ORDER, insertEvent } from "./event-log.js";
import { withHub } from "./hub-read.js";
import { newId } from "./ids.js";
import { repositoryName } from "./repository-name.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";
import { visibleSql } from "./visibility.js";
import { readRegistered } from "./workspace-tickets.js";
import { settleLocalAgreement } from "./source-verdicts.js";

export { repositoryName };

const text = z.string().trim().min(1).max(512).regex(/^[^\x00-\x1f]+$/);

const repository = text.transform(repositoryName).pipe(z.string());
const relative = text.refine(value => !/^[-~/:]|^[a-z]:/i.test(value) && !value.includes("\\") &&
  value.split("/").every(part => part !== ".." && part !== "." && part !== ""));
const branch = relative.refine(value => !/[~^:?*\[\s]|\.\.|@\{|\.lock(?:\/|$)|(?:^|\/)\.|\.$/.test(value) && value !== "HEAD").optional();
const paths = z.array(relative).min(1).max(100);
export const sourceDefinition = z.discriminatedUnion("kind", [
  z.object({ name: text, kind: z.literal("paths"), repository, branch, paths }).strict(),
  z.object({ name: text, kind: z.literal("tags"), repository, branch, paths: paths.optional(), prereleases: z.boolean().optional(), pattern: relative, nextRelease: relative.optional() }).strict(),
  z.object({ name: text, kind: z.literal("outcome") }).strict(),
  z.object({ name: text, kind: z.literal("manual") }).strict(),
]);
export type SourceDefinition = z.infer<typeof sourceDefinition>;
const stamp = z.object({ by: text, at: z.string().datetime() });
const reason = z.string().trim().min(1).max(2000);
const manualBump = z.object({ number: z.number().int().positive(), note: reason, actor: text, at: z.string().datetime() }).strict();
const record = z.object({
  version: z.string().uuid(), definition: sourceDefinition, updated: stamp,
  agreement: stamp.nullable(), revocation: stamp.extend({ reason }).nullable(),
  bumps: z.array(manualBump).optional(),
}).strict().refine(value => !value.revocation || !!value.agreement);
const expected = z.string().uuid().nullable().optional();
const change = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set"), definition: sourceDefinition, expected }).strict(),
  z.object({ action: z.literal("agree"), definition: sourceDefinition.optional(), expected }).strict(),
  z.object({ action: z.literal("revoke"), reason, expected }).strict(),
]);

/** Unknown records may come from another build. Never silently overwrite or authorize from one. */
export function decodeSource(raw: string) {
  try { return record.safeParse(JSON.parse(raw)).data ?? null; } catch { return null; }
}

export function producerFact(db: DatabaseSync, id: string) {
  const row = stmt(db, `SELECT i.identifier, i.title, i.source, i.cancelled_at, s.category,
    EXISTS (SELECT 1 FROM sync_conflicts WHERE entity='issue' AND entity_id=i.id AND field='source' AND resolved_at IS NULL) AS contested
    FROM issues i LEFT JOIN workspace_statuses s ON i.status=s.id WHERE i.id=? AND i.kind <> 'idea'`).get(id) as
    { identifier: string; title: string; source: string | null; category: string | null; cancelled_at: string | null; contested: number } | undefined;
  if (!row) return null;
  const source = row.source === null ? null : decodeSource(row.source);
  const state = row.category === "cancelled" ? "cancelled" : row.contested ? "conflict" :
    row.source !== null && !source ? "unknown" : !row.category ? "unknown_status" :
    source?.revocation ? "revoked" : source?.agreement ? "agreed" : "pending";
  return { identifier: row.identifier, title: row.title, source, state, cancelledAt: row.cancelled_at,
    contested: !!row.contested, unsupported: row.source !== null && !source } as const;
}

export type ProducerFact = NonNullable<ReturnType<typeof producerFact>>;

/** Batch version of `producerFact`: one query per database instead of one per producer. */
export function producerFacts(db: DatabaseSync, ids: readonly string[]): Map<string, ProducerFact> {
  const unique = [...new Set(ids)];
  const result = new Map<string, ProducerFact>();
  if (!unique.length) return result;
  const rows = stmt(db, `WITH open_conflicts AS (
      SELECT DISTINCT entity_id FROM sync_conflicts
      WHERE resolved_at IS NULL AND entity='issue' AND field='source'
    )
    SELECT i.id, i.identifier, i.title, i.source, i.cancelled_at, s.category,
      (c.entity_id IS NOT NULL) AS contested
    FROM issues i
    LEFT JOIN workspace_statuses s ON i.status=s.id
    LEFT JOIN open_conflicts c ON c.entity_id=i.id
    WHERE i.id IN (SELECT value FROM json_each(?)) AND i.kind <> 'idea'`)
    .all(JSON.stringify(unique)) as Array<{
      id: string; identifier: string; title: string; source: string | null;
      category: string | null; cancelled_at: string | null; contested: number;
    }>;
  for (const row of rows) {
    const source = row.source === null ? null : decodeSource(row.source);
    const state = row.category === "cancelled" ? "cancelled" : row.contested ? "conflict" :
      row.source !== null && !source ? "unknown" : !row.category ? "unknown_status" :
      source?.revocation ? "revoked" : source?.agreement ? "agreed" : "pending";
    result.set(row.id, {
      identifier: row.identifier, title: row.title, source, state, cancelledAt: row.cancelled_at,
      contested: !!row.contested, unsupported: row.source !== null && !source,
    } as const);
  }
  return result;
}

type Consumer = {
  workspace: string; issueId: string; identifier: string; title: string; status: string;
  category: string; claimedBy: string | null;
};

function consumers(db: DatabaseSync, slug: string, id: string, repository?: string): Consumer[] {
  const query = repository
    ? "foreign_relations r JOIN issues i ON i.id=r.local_issue_id WHERE r.other_issue_id=? AND r.other_repository_id=?"
    : "relations r JOIN issues i ON i.id=r.blocked_id WHERE r.blocker_id=?";
  return db.prepare("SELECT ? AS workspace, i.id AS issueId, i.identifier, i.title, i.status, i.checkout_agent AS claimedBy, " +
    "(SELECT category FROM workspace_statuses WHERE id=i.status) AS category FROM " + query +
    " AND r.type='contract' AND " + visibleSql(db, "i") + " ORDER BY i.identifier").all(slug, id, ...(repository ? [repository] : [])) as Consumer[];
}

/** Only a producer detail read scans the reverse direction. Edges belong to their consumers. */
export function sourceView(store: WorkspaceStore, ref: string, openByPath?: ReadonlyMap<string, DatabaseSync>) {
  const { id } = store.getIssue(ref);
  const fact = producerFact(store.db, id);
  if (!fact) throw new StapleError("validation", "An idea cannot provide a source.");
  const usedBy = consumers(store.db, store.slug, id);
  const own = readStoredRepositoryId(store.db);
  if (own) withHub(stapleHome(), undefined, hub => {
    const ids = hub.prepare("SELECT DISTINCT repository_id AS id FROM workspaces WHERE repository_id <> ? ORDER BY id").all(own);
    for (const row of ids) {
      const peers = readRegistered(hub, "repository_id", String(row.id), (db, ws) => consumers(db, ws.slug, id, own), { openByPath });
      if (peers) usedBy.push(...peers);
    }
  });
  return { ...fact, version: fact.source?.version ?? null, usedBy };
}

export function editSource(store: WorkspaceStore, ref: string, input: unknown, actor: string) {
  store.assertLabFlag("coordination");
  const parsed = change.safeParse(input);
  if (!parsed.success || !text.safeParse(actor).success) {
    if (input && typeof input === "object" && "action" in input && input.action === "revoke") {
      throw new StapleError("validation", "Revoke requires a reason of 1 to 2000 characters and an actor.");
    }
    throw new StapleError("validation", "Supply a source name, kind and actor. Paths and tags need a repository remote and relative paths or a tag pattern.");
  }
  const edit = parsed.data;
  const id = store.journaled(() => {
    const issue = store.writeTarget(ref);
    const fact = producerFact(store.db, issue.id);
    if (!fact) throw new StapleError("validation", "An idea cannot provide a source.");
    if (fact.contested || fact.unsupported) throw new StapleError("conflict", "Resolve the source conflict or update Staple first.");
    const old = fact.source;
    if (edit.expected !== undefined && edit.expected !== (old?.version ?? null)) {
      throw new StapleError("revision_conflict", "The source changed. Refresh before editing it.");
    }
    if (edit.action === "agree" && fact.state === "unknown_status") {
      throw new StapleError("validation", "Choose a recognized ticket status before agreeing.");
    }
    if (edit.action === "agree" && fact.state === "cancelled") throw new StapleError("validation", "This ticket is cancelled.");
    if (edit.action === "revoke" && (!old?.agreement || old.revocation)) throw new StapleError("validation", "No active agreement to revoke.");
    const next = edit.action === "revoke" ? old?.definition : edit.definition ?? old?.definition;
    if (!next) throw new StapleError("validation", "Declare a source with staple source set first.");
    if (edit.action === "agree" && fact.state === "agreed") throw new StapleError("conflict", "Already agreed. Use source set to update it.");
    if (edit.action === "set" && JSON.stringify(next) === JSON.stringify(old?.definition)) return issue.id;
    const updated = { by: actor.trim(), at: store.journal.mutationAt() };
    const source: z.infer<typeof record> = {
      version: newId(), definition: next, updated,
      agreement: edit.action === "agree" ? updated : old?.agreement ?? null,
      revocation: edit.action === "revoke" ? { ...updated, reason: edit.reason } : edit.action === "agree" ? null : old?.revocation ?? null,
      ...(old?.bumps?.length ? { bumps: old.bumps } : {}),
    };
    store.stmt("UPDATE issues SET source=?, updated_at=? WHERE id=?").run(JSON.stringify(source), updated.at, issue.id);
    insertEvent(store.db, { issueId: issue.id, actor, kind: edit.action === "set" ? "source_set" :
      edit.action === "agree" ? "contract_agreed" : "contract_revoked", payload: { source } });
    store.journal.record({ entity: "issue", entityId: issue.id, verb: "update", payload: { source, updated_at: updated.at }, actor });
    // A consumer here that started over this contract with an override pins at the agreement.
    if (edit.action === "agree") settleLocalAgreement(store, issue.id, updated.at, updated.by);
    return issue.id;
  });
  return sourceView(store, id);
}

export function bumpSource(store: WorkspaceStore, ref: string, message: unknown, actor: string) {
  store.assertLabFlag("coordination");
  const note = reason.safeParse(message);
  if (!note.success || !text.safeParse(actor).success) {
    throw new StapleError("validation", "A manual revision needs an actor and a note of 1 to 2000 characters.");
  }
  return store.journaled(() => {
    const issue = store.writeTarget(ref);
    const fact = producerFact(store.db, issue.id);
    if (fact?.contested || fact?.unsupported) throw new StapleError("conflict", "Resolve the source conflict or update Staple first.");
    if (fact?.source?.definition.kind !== "manual") throw new StapleError("validation", "Declare a manual source on this ticket first.");
    const existingBumps = fact.source.bumps ?? (store.stmt(`SELECT created_at AS at, actor, json_extract(payload, '$.note') AS note, json_extract(payload, '$.number') AS number FROM events WHERE issue_id=? AND kind='source_revised' ORDER BY ${EVENT_ORDER}`).all(issue.id) as Array<{ at: string; actor: string; note: string; number: number | null }>).map((row, idx) => ({
      number: typeof row.number === "number" ? row.number : idx + 1,
      note: String(row.note),
      actor: String(row.actor),
      at: String(row.at),
    }));
    const number = existingBumps.length + 1;
    const at = store.journal.mutationAt();
    const by = actor.trim();
    const entry = { number, note: note.data, actor: by, at };
    const source: z.infer<typeof record> = {
      ...fact.source,
      version: newId(),
      updated: { by, at },
      bumps: [...existingBumps, entry],
    };
    store.stmt("UPDATE issues SET source=?, updated_at=? WHERE id=?").run(JSON.stringify(source), at, issue.id);
    insertEvent(store.db, { issueId: issue.id, actor: by, kind: "source_revised", payload: { number, note: note.data } });
    store.journal.record({ entity: "issue", entityId: issue.id, verb: "update", payload: { source, updated_at: at }, actor: by });
    return { identifier: issue.identifier, number, at, actor: by, message: note.data };
  });
}
