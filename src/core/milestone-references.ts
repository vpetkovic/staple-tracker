import type { DatabaseSync } from "node:sqlite";
import { stapleHome } from "../config/home.js";
import { milestoneReferences } from "./cloud/coordination.js";
import { withHub } from "./hub-read.js";
import { readStoredRepositoryId } from "./repo-identity.js";
import type { WorkspaceStore } from "./store.js";
import { readRegistered } from "./workspace-tickets.js";

type StoredReference = ReturnType<typeof milestoneReferences>[number];
type Ticket = { id: string; identifier: string; kind: string; title: string; status: string };
export interface MilestoneReference extends StoredReference {
  workspace: string | null;
  title: string | null;
  kind: string | null;
  status: string | null;
  unavailable: "Not on this computer" | "Ticket not found" | null;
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
