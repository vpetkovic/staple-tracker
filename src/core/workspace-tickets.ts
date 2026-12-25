import { stmt } from "./db.js";
import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { openReadOnly, withHub } from "./hub-read.js";
import { ticketPrefix } from "./ids.js";
import { resolveDeviceId } from "./journal.js";
import { guardedFormerHolders, renumbersAcknowledged } from "./identifier-moves.js";
import { readStoredRepositoryId, readWorkspaceManifest } from "./repo-identity.js";
import { StapleError } from "./types.js";
import { hasColumn, visibleSql } from "./visibility.js";

type Registration = { slug: string; path: string; repositoryId: string };
type Ticket = { id: string; identifier: string; kind: string; title: string; status: string };

// Never open a foreign workspace through the normal write-capable startup path.
// A stale registration may now point at an unrelated database with the same prefix.
export function readRegistered<T>(hub: DatabaseSync, by: "prefix" | "repository_id", key: string,
  read: (db: DatabaseSync, row: Registration) => T,
  options: { openByPath?: ReadonlyMap<string, DatabaseSync>; home?: string } = {}): T | null {
  // Prefixes are unique, but a moved or deleted clone can still share a repository ID.
  const rows = stmt(hub, `SELECT slug, path, repository_id AS repositoryId FROM workspaces
    WHERE ${by} = ? AND repository_id IS NOT NULL AND path <> ''
    ORDER BY last_seen_at DESC, slug`).all(key) as Registration[];
  for (const row of rows) {
    // Hub detail reads can borrow a connection. Check the registration just as for a new reader.
    const borrowed = options.openByPath?.get(row.path);
    const db = borrowed ?? openReadOnly(row.path);
    if (!db) continue;
    try {
      if (readStoredRepositoryId(db) !== row.repositoryId || readWorkspaceManifest(row.path, options.home)?.repositoryId !== row.repositoryId) continue;
      return read(db, row);
    } catch (error) {
      // A number lookup must pass through ticket refusals. A display lookup
      // can try another clone when this one is unreadable.
      if (by === "prefix") throw error;
    } finally {
      if (!borrowed) db.close();
    }
  }
  return null;
}

/** Only an explicit user action looks up a ticket by number. Stored references always use the UUID. */
export function foreignTicket(prefix: string, ref: string, change: "add" | "remove" | "link" | "unlink" | "checkpoint") {
  const identifier = ref.trim().toUpperCase();
  const target = withHub(stapleHome(), null, (hub) => readRegistered(hub, "prefix", prefix, (db, row) => {
    const issue = db.prepare("SELECT id, identifier, kind FROM issues WHERE identifier = ?").get(identifier) as Pick<Ticket, "id" | "identifier" | "kind"> | undefined;
    if (!issue) throw new StapleError("not_found", `No ticket ${identifier} in ${row.slug}.`);
    if (!renumbersAcknowledged() && guardedFormerHolders(db, [identifier], issue.id, resolveDeviceId()).length) {
      throw new StapleError("conflict", `${identifier} has changed hands in ${row.slug}. Verify the current ticket and retry with --ack-renumber (MCP or HTTP: acknowledgeRenumber).`);
    }
    // Nothing new names a voided ticket, here or in its own workspace; what names it already may let it go.
    if ((change === "add" || change === "link") && hasColumn(db, "issues", "voided_at") && db.prepare("SELECT 1 FROM issues WHERE id = ? AND voided_at IS NOT NULL").get(issue.id)) {
      throw new StapleError("validation", `${identifier} was voided in ${row.slug}: it should never have existed, so nothing new names it.`, { voided: { identifier } });
    }
    return { repositoryId: row.repositoryId, issueId: issue.id, identifier, kind: issue.kind };
  }));
  if (!target) {
    const hint = change === "remove"
      ? "Use the issueId from staple milestone show --json and remove it with --reference."
      : change === "checkpoint" ? "Use the saved issueId from staple milestone show --json."
      : change === "unlink" ? "Use the saved producer issueId with staple link --remove."
      : "Check the workspace in staple hub ls.";
    throw new StapleError("not_found", `${identifier} · Not on this computer. ${hint}`);
  }
  return target;
}

/** A picker names both the displayed number and its current holder. Never
 * follow a historical alias or use a number alone to authorize the write. */
export function referenceCandidate(store: { db: DatabaseSync; prefix: string; slug: string }, ref: string) {
  const identifier = ref.trim().toUpperCase();
  const prefix = ticketPrefix(identifier);
  if (!prefix) return null;
  function lookup(db: DatabaseSync, row: Pick<Registration, "repositoryId" | "slug">) {
    const issue = db.prepare(`SELECT id, identifier, kind, title, status, updated_at AS updatedAt
      FROM issues WHERE identifier = ? AND kind NOT IN ('milestone', 'idea') AND ${visibleSql(db)}`).get(identifier) as
      (Ticket & { updatedAt: string }) | undefined;
    return issue ? { repositoryId: row.repositoryId, workspace: row.slug, issue } : null;
  }
  if (prefix !== store.prefix) return withHub(stapleHome(), null, hub => readRegistered(hub, "prefix", prefix, lookup));
  const repositoryId = readStoredRepositoryId(store.db);
  return repositoryId ? lookup(store.db, { repositoryId, slug: store.slug }) : null;
}
