import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { stapleHome } from "../../config/home.js";
import { readConnection } from "../cloud/connection.js";
import { readMembersCache } from "../cloud/members-cache.js";
import { readSyncState } from "../cloud/sync-state.js";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import type { DiscoveredIssue } from "./issue-discovery.js";
import { externalResourceId } from "./link-store.js";

export interface ReaderAccess {
  shared: boolean;
  owner: boolean;
  current: string | null;
  devices: Array<{ id: string; name: string }>;
}

export function readerAccess(store: WorkspaceStore, home = stapleHome()): ReaderAccess {
  const state = readSyncState(store.db);
  const connection = state?.repositoryId ? readConnection(home, state.repositoryId) : null;
  if (!connection && !state?.epoch) {
    return { shared: false, owner: true, current: "local", devices: [{ id: "local", name: "This computer" }] };
  }
  const unavailable = { shared: true, owner: false, current: null, devices: [] };
  if (!connection || connection.removed) return unavailable;
  const cache = readMembersCache(home, connection.repositoryId);
  if (!cache || cache.self.deviceId !== connection.deviceId) return unavailable;
  const members = cache.members.filter(m => !m.removed);
  const self = members.find(m => m.memberId === cache.self.memberId);
  if (!self?.devices.some(d => !d.revoked && d.deviceId === connection.deviceId)) return unavailable;
  const devices = members.flatMap(m => m.devices.filter(d => !d.revoked).map(d => ({
    id: d.deviceId, name: m.name + " · " + (d.label || d.deviceId.slice(0, 8)),
  })));
  return { shared: true, owner: self.isOwner, current: connection.deviceId, devices };
}

const activityEntry = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/), key: z.string(), at: z.string().datetime(),
  revision: z.string().uuid(), reason: z.string(), ignored: z.boolean(), task: z.string().optional(),
});
const text = z.string().min(1).max(8192);
const instant = z.string().datetime({ offset: true });
export const settingsSchema = z.object({
  reader: text, mode: z.enum(["off", "show", "auto"]), label: z.string().trim().max(128).optional(),
  route: z.enum(["single", "independent", "everywhere"]).optional(),
  destinations: z.number().int().positive().optional(),
  receives: z.boolean().optional(), automaticTarget: z.boolean().optional(),
  selected: z.array(z.string().regex(/^[1-9]\d{0,9}$/)).max(4).optional(),
}).strict();
const policySchema = settingsSchema.extend({
  activation: instant, revision: z.string().uuid(), generation: z.string().uuid(), effective: instant,
});
export type SourcePolicy = z.infer<typeof policySchema>;
const reportSchema = z.object({
  ref: z.object({ providerId: text, host: text, scopeId: text, containerId: text, kind: z.literal("issue"), id: text }),
  key: text, url: text.url(), title: text, openedAt: instant, active: z.boolean(), state: z.string().max(1024).nullable(),
}).refine(item => {
  const url = new URL(item.url);
  return url.protocol === "https:" && !url.username && !url.password && url.host === item.ref.host;
});
export type IssueSummary = z.infer<typeof reportSchema>;
export function summarize(item: DiscoveredIssue): IssueSummary {
  return reportSchema.parse({ ref: item.ref, key: item.key, url: item.url, title: item.title,
    openedAt: item.discovery.openedAt, active: item.discovery.active, state: item.status?.name ?? null });
}
export function sourceId(key: string) {
  return createHash("sha256").update(key).digest("hex");
}
export const freshness = z.object({
  at: instant, state: z.enum(["current", "catching-up", "rate-limited", "unavailable", "access"]),
});

/** Local-only rows deliberately live outside setting:* so a later cloud seed cannot disclose them. */
export class InboxRecords {
  constructor(readonly store: WorkspaceStore, readonly access = () => readerAccess(store)) {}

  private prefix() {
    return this.access().shared ? "setting:incoming." : "local:incoming.";
  }
  get<T>(key: string, schema: z.ZodType<T>): T | null {
    const row = this.store.stmt("SELECT value FROM meta WHERE key=?").get(this.prefix() + key) as { value: string } | undefined;
    if (!row) return null;
    try { return schema.parse(JSON.parse(row.value).value); } catch { return null; }
  }
  private put(key: string, value: unknown) {
    const access = this.access();
    if (!access.current) throw new StapleError("forbidden", "Refresh workspace membership first.");
    const stored = this.prefix() + key;
    const encoded = JSON.stringify({ v: 1, value });
    this.store.journaled(() => {
      const changed = this.store.stmt(`INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key)
        DO UPDATE SET value=excluded.value WHERE value<>excluded.value`).run(stored, encoded);
      if (changed.changes && access.shared) {
        this.store.journal.record({ entity: "setting", entityId: "incoming." + key, verb: "update", payload: { value }, actor: "issue-inbox" });
      }
    });
  }
  retire(key: string) {
    const previous = this.config(key);
    if (!previous) return;
    const access = this.access();
    if (!access.shared) {
      this.store.stmt("DELETE FROM meta WHERE key=?").run("local:incoming.config." + sourceId(key));
      return;
    }
    if (!access.owner) throw new StapleError("forbidden", "Ask an owner to remove a source with shared issue settings.");
    this.put("config." + sourceId(key), { reader: previous.reader, mode: "off", receives: false,
      revision: randomUUID(), generation: randomUUID(), activation: previous.activation, effective: new Date().toISOString() });
  }
  hasPolicy(key: string) {
    return !!this.store.stmt("SELECT 1 FROM meta WHERE key=?").get(this.prefix() + "config." + sourceId(key));
  }
  /** Label samples and the first-observation latch are local; neither travels in the feed. */
  observe(key: string, config: SourcePolicy, item: DiscoveredIssue) {
    const summary = summarize(item);
    const id = externalResourceId(item.ref);
    return this.store.journaled(() => {
      this.publish(key, config, summary);
      const inserted = this.store.stmt("INSERT OR IGNORE INTO meta(key,value) VALUES(?,?)")
        .run("local:incoming.seen." + id, JSON.stringify(item.discovery.labels ?? null));
      return inserted.changes > 0;
    });
  }
  labels(id: string): string[] | null {
    const row = this.store.stmt("SELECT value FROM meta WHERE key=?").get("local:incoming.seen." + id) as {value: string} | undefined;
    return row ? JSON.parse(row.value) : null;
  }
  ignored(id: string) {
    return this.get("ignore." + id, activityEntry)?.ignored === true;
  }
  record(item: IssueSummary, reason: string, task?: string, ignored?: boolean) {
    const id = externalResourceId(item.ref);
    const key = ignored === undefined ? "activity." : "ignore.";
    const revision = randomUUID();
    this.put(key + id, { id, revision, key: item.key, at: new Date().toISOString(), reason, task, ignored: ignored === true });
    return revision;
  }
  activity() {
    if (!this.access().current) return [];
    const prefix = this.prefix();
    const rows = this.store.stmt("SELECT value FROM meta WHERE key GLOB ? OR key GLOB ?")
      .all(prefix + "activity.*", prefix + "ignore.*") as {value: string}[];
    return rows.flatMap(row => {
      try { return [activityEntry.parse(JSON.parse(row.value).value)]; } catch { return []; }
    }).sort((a,b) => b.at.localeCompare(a.at));
  }
  config(key: string) {
    return this.get("config." + sourceId(key), policySchema);
  }
  configure(key: string, input: z.infer<typeof settingsSchema>, now = new Date().toISOString()): SourcePolicy {
    const access = this.access();
    if (!access.owner || !access.current || !access.devices.some(d => d.id === input.reader)) {
      throw new StapleError("forbidden", "A workspace owner must choose an active reader.");
    }
    const previous = this.config(key);
    const reset = !previous || previous.mode === "off";
    const config = policySchema.parse({ ...input, revision: randomUUID(), effective: now,
      selected: previous?.selected ?? input.selected,
      activation: reset ? now : previous.activation,
      generation: reset || input.reader !== previous.reader ? randomUUID() : previous.generation });
    this.put("config." + sourceId(key), config);
    return config;
  }

  // A delayed operation from an obsolete reader cannot overwrite a newer generation,
  // even on A → B → A handoffs. The service authenticates the device segment.
  private feed(key: string, config: SourcePolicy) {
    return `feed.${encodeURIComponent(config.reader).replaceAll(".", "%2E")}.${sourceId(key)}.${config.generation}.`;
  }
  assertReader(key: string, config: SourcePolicy) {
    const current = this.config(key);
    if (!current || this.access().current !== current.reader || current.mode === "off" ||
        current.reader !== config.reader || current.generation !== config.generation || current.revision !== config.revision) {
      throw new StapleError("forbidden", "The incoming issue reader or source settings changed.");
    }
  }
  publish(key: string, config: SourcePolicy, item: IssueSummary) {
    this.assertReader(key, config);
    this.put(this.feed(key, config) + externalResourceId(item.ref), reportSchema.parse(item));
  }
  suppressed(key: string, config: SourcePolicy, id: string) {
    return this.get(this.feed(key, config) + "linked." + id, z.boolean()) === true;
  }
  suppress(key: string, config: SourcePolicy, id: string, suppressed: boolean) {
    this.assertReader(key, config);
    if (suppressed !== this.suppressed(key, config, id)) this.put(this.feed(key, config) + "linked." + id, suppressed);
  }
  heartbeat(key: string, config: SourcePolicy, state: z.infer<typeof freshness>["state"]) {
    this.assertReader(key, config);
    this.put(this.feed(key, config) + "status", { at: new Date().toISOString(), state });
  }
  status(key: string, config: SourcePolicy) {
    return this.get(this.feed(key, config) + "status", freshness);
  }
  reports(key: string): IssueSummary[] {
    const config = this.config(key);
    if (!config || config.mode === "off" || !this.access().current) return [];
    const prefix = this.prefix() + this.feed(key, config);
    const rows = this.store.stmt("SELECT key,value FROM meta WHERE key>=? AND key<?").all(prefix, prefix + "g") as { key: string; value: string }[];
    return rows.flatMap(row => {
      try { return [reportSchema.parse(JSON.parse(row.value).value)]; } catch { return []; }
    });
  }
}
