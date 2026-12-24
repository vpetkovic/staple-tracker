import { sourceDefinition } from "../core/sources.js";
import { readGitRevision, readSourceRevision, ticketRevision } from "../core/source-revisions.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";

async function candidate(store: WorkspaceStore, query: URLSearchParams) {
  const ref = query.get("ref");
  const kind = query.get("type") ?? query.get("kind");
  if (!kind && ref) return readSourceRevision(store, ref);
  if (ref && (kind === "manual" || kind === "outcome")) return ticketRevision(store, store.getIssue(ref).id, kind);
  const paths = [...query.getAll("path"), ...query.getAll("paths").flatMap(value => value.split(/[,\n]/))].filter(Boolean);
  const source = sourceDefinition.safeParse({
    name: "Preview", kind, repository: query.get("repo"),
    branch: query.get("branch") || undefined,
    paths: paths.length ? paths : undefined,
    ...(kind === "tags" ? { pattern: query.get("tagPattern") ?? query.get("pattern"), prereleases: query.get("prereleases") === "true" } : {}),
  });
  if (!source.success || !("repository" in source.data)) throw new StapleError("validation", "Supply a source ticket or a repository with valid paths or a tag pattern.");
  return readGitRevision(source.data);
}

/** The read can finish warming the shared cache after the dialog has stopped waiting. */
export async function detectSource(store: WorkspaceStore, query: URLSearchParams) {
  store.assertLabFlag("coordination");
  let timer: NodeJS.Timeout | undefined;
  try {
    const slow = new Promise<{ state: "slow" }>(resolve => {
      timer = setTimeout(() => resolve({ state: "slow" }), 1500);
    });
    return await Promise.race([candidate(store, query), slow]);
  } finally { clearTimeout(timer); }
}
