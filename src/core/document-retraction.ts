/**
 * Taking a document back: revert it to an earlier revision, retract it, or restore a retracted one.
 *
 * Each writes ONE new revision and touches no old one, so `--revisions` still shows what was wrong
 * and who took it back, and each replicates as any revision does (`documentRevision`,
 * `design/sync.md`). A document is retracted while its HEAD revision says so (migration 039), and
 * then it reads as absent wherever a document is read. A new document written on the key takes its
 * place, as does one another device wrote at the same time and the log placed after it.
 *
 * Whose it is to do. A person may do all three. An agent may revert or retract only what is its
 * own: on a ticket it holds, a document whose current revision it wrote, and never past or over a
 * revision somebody else wrote. A restore is always the person's.
 *
 * This module decides what the new revision says and refuses what may not be written; the store
 * writes it (`WorkspaceStore.revertDocument`, `retractDocument`, `restoreDocument`), behind
 * `labs.retraction`. Everything read here is in the revisions, never in `events`: a device that
 * joined from a snapshot has none.
 */
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { ownRevisionOf, unplacedRevisions } from "./cloud/claims.js";
import { connectionPath } from "./cloud/connection.js";
import { sameRevision, writtenSummary } from "./cloud/revision-placement.js";
import { stmt } from "./db.js";
import { IDEA_KIND } from "./plan.js";
import { StapleError, type PersonDecision } from "./types.js";
import { retractedSql, standingSql } from "./visibility.js";

export interface TakeBackOptions {
  /** Why. Required to revert and to retract; it is the new revision's change summary. */
  reason?: string | null;
  /** The revision the caller read: a newer one refuses the write with `revision_conflict`. */
  baseRevision?: number | null;
  /** The person's own decision, made on this surface. Absent, `actor` is an agent and held to its own work. */
  person?: PersonDecision | null;
}

/** A retracted document as `--retracted` lists it. */
export interface RetractedDocument {
  key: string;
  title: string | null;
  /** The revision that retracted it. */
  revision: number;
  by: string | null;
  at: string;
  reason: string | null;
  /** The revision a restore copies forward. */
  restores: number | null;
}

/** The revision to write, and the event that narrates it. */
export interface RevisionDraft {
  body: string;
  instructions: boolean;
  retracted: boolean;
  changeSummary: string;
  event: "document_reverted" | "document_retracted" | "retraction_restored";
  /** The event's payload beside the key and the revision it wrote. */
  detail: Record<string, unknown>;
  /** The older revision whose text this is, which the summary and the event name. Absent on a retraction. */
  from?: number;
}

/** The ticket a document is on, as far as these rules read it. */
export interface DocumentTarget {
  id: string;
  identifier: string;
  kind: string;
  checkout_agent: string | null;
}

interface Revision {
  revision: number;
  author: string | null;
  instructions: number;
  retracted: number;
}

/** Every revision of one document, newest first, without its text. */
function historyOf(db: DatabaseSync, issueId: string, key: string): Revision[] {
  return stmt(db, `SELECT revision, author, instructions, ${retractedSql(db, "document_revisions")} AS retracted FROM document_revisions WHERE issue_id = ? AND key = ? ORDER BY revision DESC`)
    .all(issueId, key) as unknown as Revision[];
}

function bodyOf(db: DatabaseSync, issueId: string, key: string, revision: number) {
  const row = stmt(db, "SELECT body, instructions, author, created_at AS createdAt, change_summary AS changeSummary FROM document_revisions WHERE issue_id = ? AND key = ? AND revision = ?")
    .get(issueId, key, revision) as { body: string; instructions: number; author: string | null; createdAt: string; changeSummary: string | null };
  return { ...row, revision, instructions: row.instructions === 1 };
}

function required(reason: string | null | undefined, verb: string): string {
  const text = reason?.trim();
  if (!text) throw new StapleError("validation", `Say why: ${verb} a document needs a reason. Nothing was written.`);
  return text;
}

const wrote = (revision: Revision, what: string): string => (revision.author === null ? `${what} is unsigned` : `${revision.author} wrote ${what}`);

/**
 * Hold an agent to its own work: `after` is the newest revision that stays, 0 for a retraction,
 * which takes them all.
 */
function assertOwn(row: DocumentTarget, key: string, history: readonly Revision[], actor: string | null, after: number): void {
  const ask = `Ask the person to do it (the CLI with --person, or the Documents tab in the web UI).`;
  const refuse = (why: string) => new StapleError("validation", `${why} ${ask}`, { key });
  if (row.kind === IDEA_KIND) throw refuse(`Nobody holds an idea, so taking back a document on ${row.identifier} is the person's.`);
  if (!actor || row.checkout_agent !== actor) {
    throw refuse(`${actor ?? "This actor"} does not hold ${row.identifier}: an agent takes back only its own document, on a ticket it holds.`);
  }
  const head = history[0]!;
  if (head.author !== actor) throw refuse(`"${key}" on ${row.identifier} is not ${actor}'s to take back: ${wrote(head, `its current revision, ${head.revision}`)}.`);
  const other = history.find((revision) => revision.revision > after && revision.author !== actor);
  if (other === undefined) return;
  if (after > 0) throw refuse(`Going back to revision ${after} of "${key}" on ${row.identifier} would undo another's work: ${wrote(other, `revision ${other.revision}`)}.`);
  const instead = other.retracted === 1 ? "" : ` To undo only your own revisions, revert to that one (staple doc ${row.identifier} ${key} --revert ${other.revision} --reason R, or revert_document).`;
  throw refuse(`"${key}" on ${row.identifier} is not only ${actor}'s, so it is not ${actor}'s to retract: ${wrote(other, `revision ${other.revision}`)}.${instead}`);
}

/** The history of a document that is there, retracted or not. */
function known(db: DatabaseSync, row: DocumentTarget, key: string): Revision[] {
  const history = historyOf(db, row.id, key);
  if (history.length === 0) throw new StapleError("not_found", `No document "${key}" on ${row.identifier}`);
  return history;
}

/** The refusal of taking one revision of a retracted document forward. */
export function isRetracted(identifier: string, key: string): StapleError {
  return new StapleError("conflict", `"${key}" on ${identifier} is retracted. The person restores it first (staple doc ${identifier} ${key} --restore --person), or a new document is written on the key.`, { key });
}

/** The refusal of putting a retraction forward as if it were a text. */
export function isRetraction(identifier: string, key: string, revision: number): StapleError {
  return new StapleError("validation", `Revision ${revision} of "${key}" on ${identifier} is a retraction and holds no text. Name a revision that does.`, { key, revision });
}

/**
 * The refusal of a restore whose text the record no longer takes, as when the ticket became an idea
 * and the document one of its sections. Retracting it was still allowed: a text that does not fit is
 * a good reason to take it out.
 */
export function noLongerFits(identifier: string, key: string, why: StapleError): StapleError {
  return new StapleError(
    "validation",
    `"${key}" on ${identifier} cannot be restored: it no longer fits this record. ${why.message} It stays retracted, and its text stays in the history: write the document anew in the shape the record takes.`,
    { ...why.detail, key },
  );
}

/** This machine syncs the workspace: its unsent revisions go out, and may be renumbered there. */
function connectedHere(db: DatabaseSync): boolean {
  const state = stmt(db, "SELECT repository_id FROM sync_state WHERE id = 1").get() as { repository_id: string | null } | undefined;
  return !!state?.repository_id && existsSync(connectionPath(stapleHome(), state.repository_id));
}

/**
 * Refuse a draft that is only safe once this device knows where its own work sits in the log.
 * Two hazards, both of a device that writes while it is behind, and both gone after a sync:
 *
 *   - `from` is a revision of this device's own that may still be renumbered, so the summary and
 *     the event would come to name somebody else's text;
 *   - the draft says what an unplaced revision of this device's own already says. The log takes
 *     two such revisions for one sent twice (`placeRevision`), and the second is dropped once the
 *     numbers move. Every retraction by one person is the same empty text, so retracting again
 *     was lost, and the wrong text read as the document again on every device.
 *
 * Only while this machine is connected: with the connection gone no sync is coming to wait for.
 */
export function assertPlaced(db: DatabaseSync, row: DocumentTarget, key: string, draft: Pick<RevisionDraft, "body" | "instructions" | "from">, author: string | null): void {
  if (!connectedHere(db)) return;
  const unplaced = unplacedRevisions(db, row.id, key);
  if (unplaced.length === 0) return;
  const refuse = (why: string) =>
    new StapleError("validation", `${why} Nothing was written. Sync first (staple cloud sync), read the document's revisions again, then decide.`, { key, syncFirst: true });
  if (draft.from !== undefined && ownRevisionOf(unplaced, bodyOf(db, row.id, key, draft.from)) !== null) {
    throw refuse(`Revision ${draft.from} of "${key}" on ${row.identifier} was written on this machine and has not come back from a sync, so its number may still change.`);
  }
  if (unplaced.some((mine) => sameRevision(mine, { body: draft.body, instructions: draft.instructions, author }))) {
    throw refuse(`This machine already wrote a revision of "${key}" on ${row.identifier} with the same text by ${author ?? "nobody"}, and it has not come back from a sync: the two would be taken for one.`);
  }
}

/** Revert to `revision`: its text and its instruction flag, forward. */
export function revertDraft(db: DatabaseSync, row: DocumentTarget, key: string, revision: number, options: TakeBackOptions, actor: string | null): RevisionDraft {
  const reason = required(options.reason, "reverting");
  const history = known(db, row, key);
  if (history[0]!.retracted === 1) throw isRetracted(row.identifier, key);
  const target = history.find((held) => held.revision === revision);
  if (target === undefined) throw new StapleError("not_found", `No revision ${revision} of "${key}"`);
  if (target === history[0]) throw new StapleError("conflict", `Revision ${revision} of "${key}" on ${row.identifier} is already the current revision.`, { key, revision });
  if (target.retracted === 1) throw isRetraction(row.identifier, key, revision);
  if (!options.person) assertOwn(row, key, history, actor, revision);
  const { body } = bodyOf(db, row.id, key, revision);
  return {
    body,
    instructions: target.instructions === 1,
    retracted: false,
    changeSummary: `revert to revision ${revision}: ${reason}`,
    event: "document_reverted",
    detail: { to: revision, reason },
    from: revision,
  };
}

/** Retract the whole document: an empty revision that instructs nobody. */
export function retractDraft(db: DatabaseSync, row: DocumentTarget, key: string, options: TakeBackOptions, actor: string | null): RevisionDraft {
  const reason = required(options.reason, "retracting");
  const history = known(db, row, key);
  if (history[0]!.retracted === 1) throw new StapleError("conflict", `"${key}" on ${row.identifier} is already retracted.`, { key });
  if (!options.person) assertOwn(row, key, history, actor, 0);
  return { body: "", instructions: false, retracted: true, changeSummary: reason, event: "document_retracted", detail: { reason } };
}

/** Restore a retracted document: its last text and that text's instruction flag, forward. */
export function restoreDraft(db: DatabaseSync, row: DocumentTarget, key: string, options: TakeBackOptions): RevisionDraft {
  if (!options.person) {
    throw new StapleError("validation", `Restoring a retracted document is the person's: they run staple doc ${row.identifier} ${key} --restore --person, or restore it on the Documents tab in the web UI.`, { key });
  }
  const history = known(db, row, key);
  if (history[0]!.retracted === 0) throw new StapleError("conflict", `"${key}" on ${row.identifier} is not retracted.`, { key });
  const last = history.find((revision) => revision.retracted === 0);
  if (last === undefined) throw new StapleError("not_found", `"${key}" on ${row.identifier} has no revision to restore.`, { key });
  const reason = options.reason?.trim() || null;
  return {
    body: bodyOf(db, row.id, key, last.revision).body,
    instructions: last.instructions === 1,
    retracted: false,
    changeSummary: `restore revision ${last.revision}${reason === null ? "" : `: ${reason}`}`,
    from: last.revision,
    event: "retraction_restored",
    detail: { from: last.revision, ...(reason === null ? {} : { reason }) },
  };
}

/** The documents of one ticket that are retracted now: who, when, why, and what a restore gives back. */
export function retractedDocumentsOf(db: DatabaseSync, issueId: string): RetractedDocument[] {
  const rows = stmt(db, `SELECT d.key, NULLIF(d.title, '') AS title, d.current_revision AS revision, r.author AS "by", r.created_at AS at, r.change_summary AS reason,
             (SELECT MAX(p.revision) FROM document_revisions p WHERE p.issue_id = d.issue_id AND p.key = d.key AND ${standingSql(db, "p")}) AS restores
        FROM documents d
        JOIN document_revisions r ON r.issue_id = d.issue_id AND r.key = d.key AND r.revision = d.current_revision
       WHERE d.issue_id = ? AND ${retractedSql(db)} = 1
       ORDER BY d.key`).all(issueId) as unknown as RetractedDocument[];
  // A retraction the log renumbered says so in its summary; the reason is what was written.
  return rows.map((row) => ({ ...row, reason: writtenSummary(row.reason) }));
}
