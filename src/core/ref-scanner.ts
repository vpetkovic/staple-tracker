import { resolveSourceRepository } from "./source-repositories.js";
import { releases, revisionAt } from "./source-revisions.js";
import { decodeSource, type SourceDefinition } from "./sources.js";
import type { WorkspaceStore } from "./store.js";

type Tracked = Extract<SourceDefinition, { repository: string }>;

async function snapshot(source: Tracked) {
  const repo = await resolveSourceRepository(source);
  if (!repo) return null;
  const tags = source.kind === "tags" ? await releases(repo, source) : undefined;
  await revisionAt(repo, source, undefined, tags);
  return JSON.stringify([repo.ref, repo.commit, tags]);
}

/** One baseline per server. Only the counter is read in the HTTP handler. */
export class SourceRefScanner {
  private previous = new Map<string, string | null>();
  private running = false;
  private next = 0;
  revision = 0;

  schedule(stores: WorkspaceStore[]) {
    if (this.running || Date.now() < this.next) return;
    this.next = Date.now() + 1000;
    this.running = true;
    setImmediate(() => {
      void this.scan(stores).catch(() => { /* A closed store or transient read can wait for the next poll. */ })
        .finally(() => { this.running = false; });
    });
  }

  private async scan(stores: WorkspaceStore[]) {
    const tracked = new Map<string, Tracked>();
    for (const store of stores) {
      if (!store.db.isOpen || !store.labFlagState("coordination").effective) continue;
      for (const row of store.stmt("SELECT source FROM issues WHERE source IS NOT NULL").iterate()) {
        const source = decodeSource(String(row.source))?.definition;
        if (source && "repository" in source) tracked.set(JSON.stringify(source), source);
      }
    }
    const next = new Map<string, string | null>();
    await Promise.all([...tracked].map(async ([key, source]) => {
      try { next.set(key, await snapshot(source)); }
      catch { if (this.previous.has(key)) next.set(key, this.previous.get(key)!); }
    }));
    if ([...next].some(([key, value]) => this.previous.has(key) && this.previous.get(key) !== value)) this.revision++;
    this.previous = next;
  }
}
