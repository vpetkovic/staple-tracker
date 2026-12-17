import { z } from "zod";
import { StapleError } from "../types.js";
import type { WorkspaceStore } from "../store.js";
import { discoverIssuePage } from "./issue-discovery.js";
import { InboxRecords, settingsSchema, summarize, type IssueSummary, type SourcePolicy } from "./issue-inbox-store.js";
import type { RefreshJob } from "./issue-refresh.js";
import { externalResourceId } from "./link-store.js";
import { present, storedMapping, type MappingTarget, type WorkspaceHandle } from "./mapping.js";
import { targetKey } from "./mapping-format.js";
import type { IntegrationOperations } from "./operations.js";

interface Source extends WorkspaceHandle {
  target: MappingTarget;
  records: InboxRecords;
  policy: SourcePolicy | null;
}
type Enabled = Source & { policy: SourcePolicy };
export const sourceInput = settingsSchema.extend({ destination: z.string().optional() });
export type IncomingReport = IssueSummary & { id: string; source: string; stale: boolean };

function linked(store: WorkspaceStore, id: string) {
  return !!store.stmt("SELECT 1 FROM external_links WHERE resource_id=? LIMIT 1").get(id);
}

/** No live reads. Derive suppression from actual associations, including CLI, MCP and sync changes. */
export function pendingReports(store: WorkspaceStore, handles: WorkspaceHandle[] = [], minutes = 15): IncomingReport[] {
  const records = new InboxRecords(store);
  const pending = new Map<string, IncomingReport>();
  for (const target of storedMapping(store)) {
    const source = targetKey(target);
    const policy = records.config(source);
    if (!policy || !policy.receives || policy.mode === "off") continue;
    const status = records.status(source, policy);
    const stale = status?.state !== "current" || Date.now() - Date.parse(status.at) > minutes * 120_000;
    const peers = policy.route !== "everywhere" ? [] : handles.filter(h => h.store !== store &&
      storedMapping(h.store).some(t => targetKey(t) === source) && new InboxRecords(h.store).config(source)?.route === "everywhere");
    for (const item of records.reports(source)) {
      const id = externalResourceId(item.ref);
      if (!item.active || linked(store, id) || peers.some(h => linked(h.store, id))) continue;
      pending.set(id, { ...item, id, source, stale });
    }
  }
  return [...pending.values()].sort((a,b) => Date.parse(a.openedAt) - Date.parse(b.openedAt) || a.id.localeCompare(b.id));
}

export class IssueInbox {
  constructor(readonly workspaces: () => WorkspaceHandle[], readonly ops: IntegrationOperations) {}

  sources(): Source[] {
    const connections = this.ops.connections.list();
    return this.workspaces().flatMap(handle => {
      const records = new InboxRecords(handle.store);
      return storedMapping(handle.store).map(t => {
        const target = present(t, connections);
        return { ...handle, target, records, policy: records.config(target.key) };
      });
    });
  }

  /** Existing local mappings begin on launch. Sharing always requires an explicit owner decision. */
  initialize() {
    const sources = this.sources();
    for (const source of sources) {
      if (source.policy || source.records.access().shared) continue;
      const peers = sources.filter(s => s.target.key === source.target.key);
      source.records.configure(source.target.key, { reader: "local", mode: "show", route: "single", receives: peers.length === 1 });
    }
  }

  configure(slug: string, key: string, input: z.infer<typeof sourceInput>) {
    this.initialize();
    const peers = this.sources().filter(s => s.target.key === key);
    const here = peers.find(s => s.slug === slug);
    if (!here) throw new StapleError("not_found", "Map this source in the workspace first.");
    const { destination, route = "single", ...settings } = sourceInput.parse(input);
    if (settings.mode === "off") {
      here.records.configure(key, { ...settings, route, receives: false, automaticTarget: false });
      return;
    }
    const current = peers.find(s => s.policy?.route === route && (route === "single"
      ? s.policy.receives : s.policy.mode === "auto" && s.policy.automaticTarget));
    const receiver = destination ?? current?.slug ?? (peers.length === 1 ? slug : undefined);
    if (settings.mode === "auto" && route !== "independent" && receiver !== slug) {
      throw new StapleError("validation", "Edit the automatic rule in the receiving workspace.");
    }
    if (route === "single" && !peers.some(s => s.slug === receiver)) {
      throw new StapleError("validation", "Choose one receiving workspace.");
    }
    const participating = peers.filter(s => s === here || s.policy && s.policy.mode !== "off");
    if (receiver && !participating.some(s => s.slug === receiver)) throw new StapleError("validation", "Enable that destination first.");
    if (route === "everywhere" && participating.some(s => s !== here && s.policy?.mode === "auto") &&
        !participating.some(s => s.slug === receiver && (s === here ? settings.mode : s.policy?.mode) === "auto")) {
      throw new StapleError("validation", "Choose a workspace with an active automatic rule.");
    }
    const changes = participating.map(s => {
      const { reader, mode, label, selected } = s === here ? settings : s.policy!;
      const receives = route !== "single" || s.slug === receiver;
      const automaticTarget = route !== "everywhere" || receiver === s.slug;
      const access = s.records.access();
      if (!access.owner || !access.devices.some(d => d.id === reader)) throw new StapleError("forbidden", "Only an owner can change routing or readers.");
      const activeMode = mode === "auto" && (!receives || !automaticTarget) ? "show" : mode;
      return { s, value: { reader, mode: activeMode, label, selected, receives, route, automaticTarget } };
    });
    for (const {s, value} of changes) s.records.configure(key, value);
  }

  jobs(): RefreshJob[] {
    this.initialize();
    const groups = new Map<string, Enabled[]>();
    for (const source of this.sources()) {
      const { policy, records, target } = source;
      if (!policy?.receives || policy.mode === "off" || records.access().current !== policy.reader) continue;
      if (!target.connectionId) {
        if (records.status(target.key, policy)?.state !== "access") records.heartbeat(target.key, policy, "access");
        continue;
      }
      const group = groups.get(target.key) ?? [];
      group.push({ ...source, policy });
      groups.set(target.key, group);
    }
    return [...groups.values()].map(group => this.job(group));
  }

  private job(group: Enabled[]): RefreshJob {
    const { target } = group[0]!;
    const connection = target.connectionId!;
    const activation = group.map(s => s.policy.activation).sort()[0]!;
    const audience = group.map(s => [s.slug, s.policy.generation]).sort();
    let reader: ReturnType<IntegrationOperations["reader"]> | undefined;
    return {
      key: JSON.stringify([target.key, connection, audience]), connection, activation,
      page: async (updatedSince, cursor, signal) => {
        reader ??= this.ops.reader(connection);
        const result = await discoverIssuePage(reader, target, { activatedAt: activation, updatedSince, cursor }, { signal });
        signal.throwIfAborted();
        for (const source of group) {
          this.check(source);
          for (const item of result.items) {
            if (Date.parse(item.discovery.openedAt) < Date.parse(source.policy.activation)) continue;
            source.records.publish(target.key, source.policy, summarize(item));
          }
        }
        return result.nextCursor;
      },
      status: state => {
        for (const s of group) s.records.heartbeat(target.key, s.policy, state);
      },
    };
  }

  private check(s: Enabled) {
    s.records.assertReader(s.target.key, s.policy);
    if (!storedMapping(s.store).some(t => targetKey(t) === s.target.key) ||
      !this.ops.connections.resolve(s.target.connectionId!)) throw new StapleError("forbidden", "Source unavailable.");
  }
}
