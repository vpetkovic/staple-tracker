import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { milestoneReferences } from "./cloud/coordination.js";
import { openReadOnly, withHub } from "./hub-read.js";
import { resolveDeviceId } from "./journal.js";
import { guardedFormerHolders, renumbersAcknowledged } from "./identifier-moves.js";
import { readStoredRepositoryId, readWorkspaceManifest } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";

type StoredReference = ReturnType<typeof milestoneReferences>[number];
type Registration = { slug: string; path: string; repositoryId: string };
type Ticket = { id: string; identifier: string; kind: string; title: string; status: string };
export interface MilestoneReference extends StoredReference {
  workspace: string | null;
  title: string | null;
  kind: string | null;
  status: string | null;
  unavailable: "Not on this computer" | "Ticket not found" | null;
}

// Never open a foreign workspace through the normal write-capable startup path.
// A stale registration may now point at an unrelated database with the same prefix.
function readRegistered<T>(hub: DatabaseSync, by: "prefix" | "repository_id", key: string,
  read: (db: DatabaseSync, row: Registration) => T): T | null {
  // Prefixes are unique, but a moved or deleted clone can still share a repository ID.
  const rows = hub.prepare(`SELECT slug, path, repository_id AS repositoryId FROM workspaces
    WHERE ${by} = ? AND repository_id IS NOT NULL AND path <> ''
    ORDER BY last_seen_at DESC, slug`).all(key) as Registration[];
  for (const row of rows) {
    const db = openReadOnly(row.path);
    if (!db) continue;
    try {
      if (readStoredRepositoryId(db) !== row.repositoryId || readWorkspaceManifest(row.path)?.repositoryId !== row.repositoryId) continue;
      return read(db, row);
    } catch (error) {
      // A number lookup must pass through ticket refusals. A display lookup
      // can try another clone when this one is unreadable.
      if (by === "prefix") throw error;
    } finally {
      db.close();
    }
  }
  return null;
}

/** Only an explicit user action looks up a ticket by number. Stored references always use the UUID. */
export function foreignTicket(prefix: string, ref: string, change: "add" | "remove") {
  const identifier = ref.trim().toUpperCase();
  const target = withHub(stapleHome(), null, (hub) => readRegistered(hub, "prefix", prefix, (db, row) => {
    const issue = db.prepare("SELECT id, identifier, kind FROM issues WHERE identifier = ?").get(identifier) as Pick<Ticket, "id" | "identifier" | "kind"> | undefined;
    if (!issue) throw new StapleError("not_found", `No ticket ${identifier} in ${row.slug}.`);
    if (!renumbersAcknowledged() && guardedFormerHolders(db, [identifier], issue.id, resolveDeviceId()).length) {
      throw new StapleError("conflict", `${identifier} has changed hands in ${row.slug}. Verify the current ticket and retry with --ack-renumber (MCP or HTTP: acknowledgeRenumber).`);
    }
    return { repositoryId: row.repositoryId, issueId: issue.id, identifier, kind: issue.kind };
  }));
  if (!target) {
    const hint = change === "remove"
      ? "Use the issueId from staple milestone show --json and remove it with --reference."
      : "Check the workspace in staple hub ls.";
    throw new StapleError("not_found", `${identifier} · Not on this computer. ${hint}`);
  }
  return target;
}

/** One read-only connection per workspace. Never send these local display facts to sync. */
export function referenceView(store: WorkspaceStore, milestoneId: string): MilestoneReference[] {
  const refs = milestoneReferences(store.db, milestoneId);
  if (!refs.length) return [];
  const local = readStoredRepositoryId(store.db);
  const result: MilestoneReference[] = refs.map((ref) => ({
    ...ref, workspace: null, title: null, kind: null, status: null, unavailable: "Not on this computer",
  }));
  const groups = new Map<string, MilestoneReference[]>();
  for (const ref of result) {
    const group = groups.get(ref.repositoryId) ?? [];
    group.push(ref);
    groups.set(ref.repositoryId, group);
  }
  function resolve(db: DatabaseSync, workspace: string, group: MilestoneReference[]) {
    const lookup = db.prepare("SELECT id, identifier, title, kind, status FROM issues WHERE id = ?");
    for (const ref of group) {
      const issue = lookup.get(ref.issueId) as Ticket | undefined;
      ref.workspace = workspace;
      if (!issue) {
        ref.unavailable = "Ticket not found";
        continue;
      }
      ref.identifier = issue.identifier;
      ref.title = issue.title;
      ref.kind = issue.kind;
      ref.status = issue.status;
      ref.unavailable = null;
    }
  }
  const own = local && groups.get(local);
  if (local && own) {
    resolve(store.db, store.slug, own);
    groups.delete(local);
  }
  if (groups.size) withHub(stapleHome(), undefined, (hub) => {
    for (const [repositoryId, group] of groups) {
      readRegistered(hub, "repository_id", repositoryId, (db, row) => resolve(db, row.slug, group));
    }
  });
  return result;
}
