import { stapleHome } from "../config/home.js";
import { resolveStandingPins } from "./coordination/standing.js";
import { withHub } from "./hub-read.js";
import { readRegistered } from "./workspace-tickets.js";
import { sourceResolver } from "./source-repositories.js";
import { releases, revisionAt } from "./source-revisions.js";
import { decodeSource, type SourceDefinition } from "./sources.js";
import type { WorkspaceStore } from "./store.js";

type Tracked = Extract<SourceDefinition, { repository: string }>;

async function snapshot(source: Tracked, resolve: ReturnType<typeof sourceResolver>) {
  const repo = await resolve(source);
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

  constructor(private readonly hub: boolean) {}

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
    function track(raw: string) {
      const source = decodeSource(raw)?.definition;
      if (source && "repository" in source) tracked.set(JSON.stringify(source), source);
    }
    for (const store of stores) {
      if (!store.db.isOpen || !store.labFlagState("coordination").effective) continue;
      for (const row of store.stmt("SELECT source FROM issues WHERE source IS NOT NULL").iterate()) {
        track(String(row.source));
      }
      // A standalone server also displays sources from its cross-workspace links.
      if (!this.hub) withHub(stapleHome(), undefined, hub => {
        const peers = store.stmt(`SELECT repo, json_group_array(id) AS ids FROM (
          SELECT other_repository_id AS repo, other_issue_id AS id FROM foreign_relations WHERE type IN ('contract','may-affect')
          UNION SELECT repository_id, issue_id FROM milestone_refs
        ) GROUP BY repo`).all();
        for (const peer of peers) readRegistered(hub, "repository_id", String(peer.repo), db => {
          for (const row of db.prepare("SELECT source FROM issues WHERE id IN (SELECT value FROM json_each(?)) AND source IS NOT NULL")
            .iterate(String(peer.ids))) track(String(row.source));
        });
      });
    }
    // Record the checkout pins this computer can now read (STA-797). Checkout never runs git;
    // this background pass does, outside any transaction. A store that cannot write is skipped.
    for (const store of stores) {
      if (!store.db.isOpen || !store.labFlagState("coordination").effective) continue;
      await resolveStandingPins(store, "staple").catch(() => undefined);
    }
    const resolve = tracked.size ? sourceResolver() : null;
    if (!resolve) { this.previous.clear(); return; }
    const next = new Map<string, string | null>();
    await Promise.all([...tracked].map(async ([key, source]) => {
      try { next.set(key, await snapshot(source, resolve)); }
      catch { if (this.previous.has(key)) next.set(key, this.previous.get(key)!); }
    }));
    if ([...next].some(([key, value]) => this.previous.has(key) && this.previous.get(key) !== value)) this.revision++;
    this.previous = next;
  }
}
