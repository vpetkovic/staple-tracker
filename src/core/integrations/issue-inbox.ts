import { z } from "zod";
import { StapleError } from "../types.js";
import type { WorkspaceStore } from "../store.js";
import { readSyncState } from "../cloud/sync-state.js";
import { discoverIssuePage, type DiscoveredIssue } from "./issue-discovery.js";
import { InboxRecords, settingsSchema, sourceId, summarize, type IssueSummary, type SourcePolicy } from "./issue-inbox-store.js";
import type { RefreshJob } from "./issue-refresh.js";
import { externalResourceId } from "./link-store.js";
import { ExternalWork } from "./external-work.js";
import { contains, present, storedMapping, type MappingTarget, type WorkspaceHandle } from "./mapping.js";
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

function receivingPeers(store: WorkspaceStore, key: string, handles: WorkspaceHandle[]) {
  return handles.filter(h => {
    if (h.store === store || !storedMapping(h.store).some(t => targetKey(t) === key)) return false;
    const policy = new InboxRecords(h.store).config(key);
    return policy?.route === "everywhere" && policy.receives && policy.mode !== "off";
  });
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
    const peers = policy.route === "everywhere" ? receivingPeers(store, source, handles) : [];
    const incomplete = policy.route === "everywhere" && peers.length + 1 < (policy.destinations ?? 1);
    for (const item of records.reports(source)) {
      const id = externalResourceId(item.ref);
      if (!item.active || (incomplete && records.suppressed(source, policy, id)) || records.ignored(id) || linked(store, id) || peers.some(h => linked(h.store, id))) continue;
      pending.set(id, { ...item, id, source, stale });
    }
  }
  return [...pending.values()].sort((a,b) => Date.parse(a.openedAt) - Date.parse(b.openedAt) || a.id.localeCompare(b.id));
}

export class IssueInbox {
  constructor(readonly workspaces: () => WorkspaceHandle[], readonly ops: IntegrationOperations, private readonly registry = workspaces) {}

  sources(): Source[] {
    const connections = this.ops.connections.list();
    if (connections.length === 0) return [];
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
    if (!sources.length) return;
    const registry = this.registry();
    for (const source of sources) {
      if (source.records.access().shared) continue;
      const peers = registry.filter(h => storedMapping(h.store).some(t => targetKey(t) === source.target.key));
      if (source.policy) {
        if (source.policy.route === "single" && source.policy.receives &&
            peers.some(p => p.store !== source.store && new InboxRecords(p.store).config(source.target.key)?.receives)) {
          const { reader, mode, label } = source.policy;
          source.records.configure(source.target.key, { reader, mode, label, route: "single", receives: false });
        }
        continue;
      }
      if (source.records.hasPolicy(source.target.key)) continue;
      source.records.configure(source.target.key, { reader: "local", mode: "show", route: "single", receives: peers.length === 1 });
    }
  }

  configure(slug: string, key: string, input: z.infer<typeof sourceInput>) {
    this.initialize();
    const peers = this.sources().filter(s => s.target.key === key);
    if (this.registry().some(h => !peers.some(p => p.store === h.store) && storedMapping(h.store).some(t => targetKey(t) === key))) {
      throw new StapleError("validation", "Open All workspaces to configure this shared source.");
    }
    const here = peers.find(s => s.slug === slug);
    if (!here) throw new StapleError("not_found", "Map this source in the workspace first.");
    const { destination, route = "single", ...settings } = sourceInput.parse(input);
    if (settings.selected?.length && (here.target.providerId !== "github" ||
        new Set(settings.selected).size !== settings.selected.length ||
        here.policy?.selected && String(here.policy.selected) !== String(settings.selected))) {
      throw new StapleError("validation", "Choose up to four distinct GitHub issue numbers once per source.");
    }
    if (settings.mode === "auto" && !settings.label) throw new StapleError("validation", "Enter one label for the rule.");
    if (settings.mode === "off") {
      here.records.configure(key, { ...settings, route, receives: false, automaticTarget: false });
      return;
    }
    const current = peers.find(s => s.policy?.route === route && (route === "single"
      ? s.policy.receives : s.policy.mode === "auto" && s.policy.automaticTarget));
    const receiver = destination ?? current?.slug ?? (peers.length === 1 ? slug : undefined);
    if (settings.selected?.length && route === "single" && receiver !== slug) {
      throw new StapleError("validation", "Select existing issues in the receiving workspace.");
    }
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
      return { s, value: { reader, mode: activeMode, label, selected, receives, route, automaticTarget, destinations: participating.length } };
    });
    for (const {s, value} of changes) {
      const policy = s.policy;
      if (policy && value.reader === policy.reader && value.mode === policy.mode && value.label === policy.label &&
          value.destinations === policy.destinations && value.receives === policy.receives && value.route === policy.route && value.automaticTarget === policy.automaticTarget &&
          (!value.selected || String(value.selected) === String(policy.selected))) continue;
      s.records.configure(key, value);
    }
  }

  private workspace(slug: string) {
    const handle = this.workspaces().find(h => h.slug === slug);
    if (!handle) throw new StapleError("not_found", "Workspace unavailable.");
    return handle.store;
  }
  private pending(slug: string, id: string) {
    const store = this.workspace(slug);
    const report = pendingReports(store, this.registry()).find(r => r.id === id);
    if (!report) throw new StapleError("conflict", "This issue is no longer waiting in this Inbox.");
    const source = this.sources().find(s => s.store === store && s.target.key === report.source);
    if (!source?.policy) throw new StapleError("conflict", "The source changed. Reopen the issue.");
    return { report, store, source, records: source.records };
  }
  activity(slug: string) {
    return new InboxRecords(this.workspace(slug)).activity();
  }
  ignore(slug: string, id: string, ignored: boolean, revision?: string) {
    if (ignored) {
      const { report, records } = this.pending(slug, id);
      return records.record(report, "Ignored for everyone", undefined, true);
    } else {
      const records = new InboxRecords(this.workspace(slug));
      const current = records.activity().find(a => a.id === id && a.ignored);
      if (!current) return;
      if (current.revision !== revision) throw new StapleError("conflict", "This issue was ignored again. Check recent activity.");
      for (const source of this.sources().filter(s => s.slug === slug)) {
        const report = records.reports(source.target.key).find(r => externalResourceId(r.ref) === id);
        if (report) return records.record(report, "Ignore undone", undefined, false);
      }
      throw new StapleError("conflict", "Restore this source before undoing Ignore.");
    }
  }
  private async read(source: Source, report: IssueSummary, signal?: AbortSignal) {
    const connection = source.target.connectionId;
    if (!connection) throw new StapleError("unavailable", "Connect this provider to read the description.");
    const item = await this.ops.reader(connection).read(report.ref, { verifyIssue: true, signal });
    if (!contains(source.target, item) || !item.discovery?.active || item.status?.category === "completed" || item.status?.category === "canceled") {
      throw new StapleError("conflict", "This issue has closed or moved. Refresh the Inbox.");
    }
    return item;
  }
  async preview(slug: string, id: string, summaryOnly = false) {
    const { report, store, source } = this.pending(slug, id);
    const item = summaryOnly ? null : await this.read(source, report).catch(error => {
      if (error instanceof StapleError && error.code === "conflict") throw error;
      return null;
    });
    this.pending(slug, id);
    const matches = new ExternalWork(store).preview(report);
    const horizons = store.plan().horizonIds();
    const tasks = store.listIssues({ includeResolved: true }).filter(t => !horizons.has(t.id) && t.kind !== "idea").map(({ id, identifier, title, status }) => ({ id, identifier, title, status }));
    const digest = item && sourceId(JSON.stringify([item.title, item.body]));
    const candidates = new Set(matches.candidates.map(c => c.issue.identifier));
    const duplicate = store.openSibling(item?.title ?? report.title);
    if (duplicate) candidates.add(duplicate.identifier);
    return { item, digest, tasks, candidates: [...candidates].filter(ref => tasks.some(t => t.identifier === ref)), truncated: matches.truncated };
  }
  link(slug: string, id: string, ref: string, confirmed: boolean, taskId: string) {
    const { store, report, records } = this.pending(slug, id);
    return store.journaled(() => {
      const issue = store.getIssue(taskId);
      if (issue.id !== taskId || issue.identifier !== ref) throw new StapleError("conflict", "The task changed. Choose it again.");
      if (store.plan().horizonIds().has(issue.id) || issue.kind === "idea") throw new StapleError("validation", "Choose a task.");
      new ExternalWork(store).adopt(issue.id, { ref: report.ref, key: report.key, url: report.url }, confirmed, "user");
      records.record(report, "Linked to existing task", issue.identifier);
      return issue.identifier;
    });
  }
  async create(slug: string, id: string, requestKey: string, digest: string) {
    const { store, report, source, records } = this.pending(slug, id);
    const item = await this.read(source, report);
    if (digest !== sourceId(JSON.stringify([item.title, item.body]))) {
      throw new StapleError("conflict", "The issue changed. Reopen Preview to review it before sharing.");
    }
    return store.journaled(() => {
      this.pending(slug, id);
      const result = new ExternalWork(store).create(item, { actor: "user", requestKey });
      if (!result.link) throw new StapleError("conflict", "This task was unlinked. Choose an existing task.");
      records.record(report, "Created backlog task", result.issue.identifier);
      return result.issue.identifier;
    });
  }

  rulePreview(slug: string, key: string, label: string) {
    const source = this.sources().find(s => s.slug === slug && s.target.key === key);
    if (!source || !source.records.access().owner || !label.trim()) throw new StapleError("validation", "Choose a source and label.");
    const reports = pendingReports(source.store, this.registry()).filter(r => r.source === key);
    const work = new ExternalWork(source.store);
    let create = 0;
    for (const report of reports) {
      if (source.policy?.selected?.includes(report.ref.id) || !source.records.labels(report.id)?.includes(label.trim())) continue;
      const matches = work.preview(report);
      if (!matches.candidates.length && !matches.truncated && !source.store.openSibling(report.title)) create++;
    }
    return { create, remain: reports.length - create };
  }

  private async observe(source: Enabled, item: DiscoveredIssue, signal: AbortSignal) {
    const { store, policy, records, target, slug } = source;
    signal.throwIfAborted();
    const first = records.observe(target.key, policy, item);
    if (!first || !item.discovery.active || policy.mode !== "auto" || !policy.automaticTarget ||
        policy.selected?.includes(item.ref.id) || Date.parse(item.discovery.openedAt) <= Date.parse(policy.effective)) return;
    const id = externalResourceId(item.ref);
    if (records.ignored(id) || linked(store, id)) return;
    const labels = item.discovery.labels;
    if (!policy.label || !labels?.includes(policy.label)) {
      records.record(summarize(item), labels ? "Label did not match" : "Labels unavailable · review manually");
      return;
    }
    const report = summarize(item);
    try {
      this.check(source);
      const detail = await this.read(source, report, signal);
      signal.throwIfAborted();
      this.check(source);
      // Shared rules require recent sync and the same authority after the asynchronous read.
      if (policy.route === "everywhere" && receivingPeers(store, target.key, this.registry()).length + 1 < (policy.destinations ?? 1)) {
        records.record(report, "Destination unavailable · review manually");
        return;
      }
      const synced = readSyncState(store.db)?.lastSyncAt;
      if (records.access().shared && (!synced || !(Date.now() - Date.parse(synced) < 120_000))) {
        records.record(report, "Sync overdue · review manually");
        return;
      }
      if (!detail.discovery?.labels?.includes(policy.label) ||
          Date.parse(detail.discovery.openedAt) !== Date.parse(report.openedAt)) {
        records.record(report, "Issue changed · review manually");
        return;
      }
      store.journaled(() => {
        this.check(source);
        this.pending(slug, id);
        const result = new ExternalWork(store).create(detail, { actor: "issue-inbox", requestKey: "incoming:" + id });
        if (result.link) records.record(report, "Automatically created backlog task", result.issue.identifier);
      });
    } catch (error) {
      signal.throwIfAborted();
      this.check(source);
      if (pendingReports(store, this.registry()).some(r => r.id === id)) {
        records.record(report, error instanceof StapleError && error.code === "duplicate"
          ? "Possible duplicate · review manually" : "Could not verify automatic creation · review manually");
      }
      if (error instanceof StapleError && error.code === "rate_limited") throw error;
    }
  }

  /** Only the reader that can see all participating workspaces publishes the suppression bit. */
  reconcile() {
    const sources = this.sources();
    if (!sources.length) return;
    const handles = this.registry();
    for (const { store, target, records, policy } of sources) {
      if (policy?.route !== "everywhere" || !policy.receives || records.access().current !== policy.reader) continue;
      const peers = receivingPeers(store, target.key, handles);
      if (peers.length + 1 < (policy.destinations ?? 1)) continue;
      for (const item of records.reports(target.key)) {
        const id = externalResourceId(item.ref);
        records.suppress(target.key, policy, id, peers.some(h => linked(h.store, id)));
      }
    }
  }

  jobs(): RefreshJob[] {
    this.initialize();
    this.reconcile();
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
    let selectionIncomplete = false;
    let reader: ReturnType<IntegrationOperations["reader"]> | undefined;
    return {
      key: JSON.stringify([target.key, connection, audience]), connection, activation,
      page: async (updatedSince, cursor, signal) => {
        signal.throwIfAborted();
        for (const source of group) this.check(source);
        reader ??= this.ops.reader(connection);
        if (!cursor) for (const s of group) {
          if (!s.policy.selected?.length) continue;
          const known = new Set(s.records.reports(target.key).map(r => r.ref.id));
          for (const id of s.policy.selected) {
            if (known.has(id)) continue;
            this.check(s);
            const { providerId, host, scopeId, containerId } = target;
            const item = await reader.read({ providerId, host, scopeId, containerId, kind: "issue", id }, { signal }).catch(error => {
              if (signal.aborted || error instanceof StapleError && ["rate_limited", "auth"].includes(error.code)) throw error;
              return null;
            });
            signal.throwIfAborted();
            this.check(s);
            if (!item?.discovery) {
              selectionIncomplete = true;
              continue;
            }
            s.records.observe(target.key, s.policy, { ...item, discovery: item.discovery });
          }
        }
        const activatedAt = group.some(s => s.policy.selected?.length) ? new Date(0).toISOString() : activation;
        for (const source of group) this.check(source);
        const result = await discoverIssuePage(reader, target, { activatedAt, updatedSince, cursor }, { signal });
        signal.throwIfAborted();
        for (const source of group) {
          this.check(source);
          for (const item of result.items) {
            if (Date.parse(item.discovery.openedAt) < Date.parse(source.policy.activation) && !source.policy.selected?.includes(item.ref.id)) continue;
            await this.observe(source, item, signal);
          }
        }
        return result.nextCursor;
      },
      status: state => {
        for (const s of group) s.records.heartbeat(target.key, s.policy, selectionIncomplete && state === "current" ? "catching-up" : state);
      },
    };
  }

  private check(s: Enabled) {
    s.records.assertReader(s.target.key, s.policy);
    if (!storedMapping(s.store).some(t => targetKey(t) === s.target.key) ||
      !this.ops.connections.resolve(s.target.connectionId!)) throw new StapleError("forbidden", "Source unavailable.");
  }
}
