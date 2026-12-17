import { attentionList, sortAttention } from "../src/core/attention.js";
import { IncomingIssues } from "../src/ui/incoming.js";
import { it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWorkspace } from "../src/core/workspace.js";
import { IssueInbox, pendingReports } from "../src/core/integrations/issue-inbox.js";
import { IntegrationOperations } from "../src/core/integrations/operations.js";
import { IssueRefresh } from "../src/core/integrations/issue-refresh.js";
import { externalResourceId } from "../src/core/integrations/link-store.js";
import type { ExternalItem, IntegrationAdapter } from "../src/core/integrations/contracts.js";

const original = process.env.STAPLE_HOME;
const clean: Array<() => void> = [];
afterEach(() => {
  clean.splice(0).reverse().forEach(fn => fn());
  if (original) process.env.STAPLE_HOME = original;
  else delete process.env.STAPLE_HOME;
});
const key = "github.com/12";
function setup(count = 2) {
  const home = process.env.STAPLE_HOME = mkdtempSync(join(tmpdir(), "routing-"));
  clean.push(() => rmSync(home, { recursive: true, force: true }));
  const handles = ["alpha", "beta"].slice(0, count).map(slug => {
    const { store } = initWorkspace({ global: true, slug });
    clean.push(() => store.db.close());
    store.setSetting("integrations.repositories", key, "a");
    return { slug, store };
  });
  const scope = { providerId: "github", host: "github.com", scopeId: "host" };
  const at = new Date(Date.now() + 1000).toISOString();
  const issue: ExternalItem = {
    ref: { ...scope, kind: "issue", containerId: "12", id: "1" }, key: "example/app#1", title: "Lost report",
    status: null, body: "Description", url: "https://github.com/example/app/issues/1", fetchedAt: at,
    discovery: { active: true, openedAt: at, labels: ["bug"] },
  };
  const adapter: IntegrationAdapter = {
    scope, connection: { id: "gh", mode: "cli" }, label: "Demo",
    listContainers: async () => ({ items: [], nextCursor: null }), readContainer: async () => null,
    validate: async () => ({ state: "ready", identity: { login: "a" } }), resolve: async () => issue,
    searchIssues: vi.fn(async () => ({ items: [issue], nextCursor: null })), readIssue: vi.fn(async () => issue),
  };
  const ops = new IntegrationOperations(null, { home, factories: new Map([["github:cli", () => adapter]]) });
  ops.connections.save({ id: "gh", mode: "cli", providerId: "github", host: "github.com", account: "a" });
  const inbox = new IssueInbox(() => handles, ops);
  const refresh = new IssueRefresh(home, () => inbox.jobs());
  const counts = () => handles.map(h => pendingReports(h.store, handles).length);
  return { inbox, refresh, counts, handles, adapter, issue, store: handles[0]!.store };
}

it("retains ambiguous activation, asks for a receiver and reads once across destinations", async () => {
  const { inbox, refresh, counts, adapter } = setup();
  await refresh.refresh();
  expect(counts()).toEqual([0, 0]);
  expect(adapter.searchIssues).not.toHaveBeenCalled();
  inbox.configure("alpha", key, { mode: "show", reader: "local", route: "single", destination: "beta" });
  await refresh.refresh();
  expect(counts()).toEqual([0, 1]);
  inbox.configure("alpha", key, { mode: "show", reader: "local", route: "independent" });
  await refresh.refresh();
  expect(counts()).toEqual([1, 1]);
  expect(adapter.searchIssues).toHaveBeenCalledTimes(2);
});

it.each(["independent", "everywhere"] as const)("reconciles all link paths and native terminal states in %s mode", async route => {
  const { inbox, store, refresh, issue, counts } = setup();
  inbox.configure("alpha", key, { mode: "show", reader: "local", route });
  await refresh.refresh();
  const work = store.createIssue({ title: "Local", createdBy: "a" });
  store.externalLinks().link(work.id, issue, "a");
  expect(counts()).toEqual([0, route === "everywhere" ? 0 : 1]);
  store.externalLinks().unlink(work.id, externalResourceId(issue.ref), "a");
  expect(counts()).toEqual([1, 1]);
  issue.discovery!.active = false;
  await refresh.refresh();
  expect(counts()).toEqual([0, 0]);
  issue.discovery!.active = true;
  await refresh.refresh();
  expect(counts()).toEqual([1, 1]);
});

it("does not publish when a mapping is removed during an active read", async () => {
  const { refresh, store, adapter, issue, counts } = setup(1);
  adapter.searchIssues = async () => {
    store.resetSetting("integrations.repositories", "a");
    return { items: [issue], nextCursor: null };
  };
  await refresh.refresh();
  store.setSetting("integrations.repositories", key, "a");
  expect(counts()).toEqual([0]);
});

it("preserves the receiver when disabling another source and keeps the nominated automatic target", async () => {
  const { inbox } = setup();
  inbox.configure("alpha", key, { mode: "show", route: "single", destination: "beta", reader: "local" });
  inbox.configure("alpha", key, { mode: "off", reader: "local" });
  expect(inbox.jobs()).toHaveLength(1);
  inbox.configure("beta", key, { mode: "auto", route: "everywhere", label: "bug", destination: "beta", reader: "local" });
  inbox.configure("alpha", key, { mode: "show", route: "everywhere", reader: "local" });
  expect(inbox.sources().find(s => s.slug === "beta")?.policy?.automaticTarget).toBe(true);
});

it("reads only explicitly selected historical IDs, resumes a partial attempt and never reimports them", async () => {
  const { inbox, adapter, issue, refresh, counts } = setup(1);
  const old = "2022-01-01T00:00:00Z";
  issue.discovery!.openedAt = old;
  let first = true;
  adapter.readIssue = vi.fn(async ref => {
    if (ref.id === "387" && first) { first = false; throw new Error("offline"); }
    return { ...issue, ref, key: "#" + ref.id, url: "https://github.com/example/app/issues/" + ref.id,
      discovery: { openedAt: old, active: ref.id !== "389" } };
  });
  inbox.configure("alpha", key, { reader: "local", mode: "show", selected: ["386", "387", "388", "389"] });
  await refresh.refresh();
  expect(counts()).toEqual([2]);
  expect(adapter.searchIssues).toHaveBeenCalledTimes(1);
  await refresh.refresh();
  await refresh.refresh();
  expect(counts()).toEqual([3]);
  expect(adapter.readIssue).toHaveBeenCalledTimes(5);
});

it("persists only preset intervals and refuses settings mutations on a read request", async () => {
  const { inbox } = setup(1);
  const session = new IncomingIssues(inbox);
  expect(session.preferences()).toEqual({ minutes: 15, position: "first" });
  const update = (minutes: number, write = true) => session.execute("incomingPreferences", {
    preferences: { minutes, position: "last" },
  }, undefined, write);
  await expect(update(7)).rejects.toThrow();
  await expect(update(5, false)).rejects.toThrow();
  await update(10);
  expect(new IncomingIssues(inbox).preferences()).toEqual({ minutes: 10, position: "last" });
  session.refresh.close();
});

it("rejects a historical selection for a different receiving workspace", () => {
  const { inbox } = setup();
  expect(() => inbox.configure("alpha", key, { reader: "local", mode: "show", selected: ["386"], destination: "beta" })).toThrow(/receiving/);
});

it("uses the machine registry for detection but cannot configure peers from a single-workspace server", () => {
  const { inbox, handles } = setup();
  const single = new IssueInbox(() => handles.slice(0,1), inbox.ops, () => handles);
  expect(single.jobs()).toHaveLength(0);
  expect(() => single.configure("alpha", key, { mode: "show", reader: "local" })).toThrow(/All workspaces/);
  expect(inbox.sources()[1]?.policy).toBeNull();
});

it("places the external group first, after checks or last and never includes descriptions", async () => {
  const { handles, refresh } = setup(1);
  await refresh.refresh();
  const list = attentionList(handles);
  const row = list.rows[0]!;
  expect(row.kind).toBe("external_issue");
  expect(JSON.stringify(list)).not.toContain("Description");
  const other = [{ ...row, kind: "pr_checks_failing" as const }, { ...row, kind: "claim_silent" as const }];
  expect(sortAttention([...other, row])[0]).toBe(row);
  expect(sortAttention([...other, row], "checks")[1]).toBe(row);
  expect(sortAttention([...other, row], "last")[2]).toBe(row);
});

it("isolates an unreadable policy without replacing it or failing the whole Inbox", () => {
  const { inbox, store, handles } = setup(1);
  inbox.initialize();
  store.db.exec("UPDATE meta SET value='{}' WHERE key GLOB 'local:incoming.config.*'");
  expect(inbox.jobs()).toEqual([]);
  expect(attentionList(handles).failed).toEqual([]);
});

it("offers a summary without provider access, shared Ignore and Undo and a confirmed local link", async () => {
  const { inbox, store, refresh, adapter, counts } = setup(1);
  await refresh.refresh();
  const id = pendingReports(store)[0]!.id;
  const digest = (await inbox.preview("alpha", id)).digest!;
  adapter.readIssue = async () => { throw new Error("do not disclose"); };
  expect((await inbox.preview("alpha", id)).item).toBeNull();
  await expect(inbox.create("alpha", id, "try", digest)).rejects.toThrow();
  inbox.ignore("alpha", id, true);
  expect(counts()).toEqual([0]);
  expect(inbox.activity("alpha")[0]?.ignored).toBe(true);
  inbox.ignore("alpha", id, false, inbox.activity("alpha").find(a => a.ignored)!.revision);
  expect(counts()).toEqual([1]);
  const task = store.createIssue({ title: "Local work", createdBy: "a" });
  expect(() => inbox.link("alpha", id, task.identifier, false, task.id)).toThrow();
  inbox.link("alpha", id, task.identifier, true, task.id);
  expect(counts()).toEqual([0]);
});

it("copies text once and prevents races against a manual link or shared ignore", async () => {
  const { inbox, refresh, store, adapter, issue, counts } = setup(1);
  await refresh.refresh();
  const id = pendingReports(store)[0]!.id;
  const digest = (await inbox.preview("alpha", id)).digest!;
  adapter.readIssue = async () => { inbox.ignore("alpha", id, true); return issue; };
  await expect(inbox.create("alpha", id, "try", digest)).rejects.toThrow();
  expect(store.listIssues().filter(i => i.originKind === "integration")).toHaveLength(0);
  inbox.ignore("alpha", id, false, inbox.activity("alpha").find(a => a.ignored)!.revision);
  adapter.readIssue = async () => issue;
  const result = await Promise.allSettled([inbox.create("alpha", id, "try", digest), inbox.create("alpha", id, "try", digest)]);
  expect(result.some(r => r.status === "fulfilled")).toBe(true);
  expect(store.listIssues().filter(i => i.originKind === "integration")).toMatchObject([{ title: "Lost report", description: "Description", assignee: null }]);
  expect(counts()).toEqual([0]);
});

it("rejects an unseen edit, a stale Undo, a horizon and a closed issue", async () => {
  const { inbox, store, refresh, issue } = setup(1);
  await refresh.refresh();
  const id = pendingReports(store)[0]!.id;
  const shown = await inbox.preview("alpha", id);
  expect(shown.tasks).toEqual([]);
  const horizon = [...store.plan().horizonIds()][0]!;
  expect(() => inbox.link("alpha", id, store.getIssue(horizon).identifier, true, horizon)).toThrow();
  issue.body = "New private text";
  await expect(inbox.create("alpha", id, "first", shown.digest!)).rejects.toThrow(/changed/);
  const old = inbox.ignore("alpha", id, true);
  inbox.ignore("alpha", id, false, old);
  const fresh = inbox.ignore("alpha", id, true);
  expect(() => inbox.ignore("alpha", id, false, old)).toThrow(/again/);
  inbox.ignore("alpha", id, false, fresh);
  issue.discovery!.active = false;
  await expect(inbox.preview("alpha", id)).rejects.toThrow(/closed/);
});

it("previews a rule without writes and never replays it on existing reports or later label changes", async () => {
  const { inbox, refresh, store, counts, issue } = setup(1);
  await refresh.refresh();
  const changes = store.db.prepare("SELECT total_changes()").get();
  expect(inbox.rulePreview("alpha", key, "bug")).toMatchObject({ create: 1, remain: 0 });
  expect(store.db.prepare("SELECT total_changes()").get()).toEqual(changes);
  inbox.configure("alpha", key, { mode: "auto", reader: "local", label: "bug" });
  await refresh.refresh();
  expect(counts()).toEqual([1]);
  issue.ref.id = "2";
  issue.discovery!.labels = [];
  await refresh.refresh();
  issue.discovery!.labels = ["bug"];
  await refresh.refresh();
  expect(counts()).toEqual([2]);
  expect(store.listIssues().filter(t => t.originKind === "integration")).toEqual([]);
});

it("creates one unassigned backlog task, without re-creating it after unlink", async () => {
  const { inbox, refresh, store, issue, counts } = setup(1);
  inbox.configure("alpha", key, { mode: "auto", reader: "local", label: "bug" });
  await refresh.refresh();
  await refresh.refresh();
  const created = store.listIssues().filter(t => t.originKind === "integration");
  expect(created).toMatchObject([{ status: "backlog", assignee: null, description: issue.body }]);
  expect(counts()).toEqual([0]);
  store.externalLinks().unlink(created[0]!.id, externalResourceId(issue.ref), "user");
  await refresh.refresh();
  expect(counts()).toEqual([1]);
  expect(inbox.activity("alpha")[0]?.reason).toContain("Automatically");
});

it.each(["duplicate", "missing labels", "changed rule", "historical", "provider error"])("leaves %s for manual review", async reason => {
  const { inbox, refresh, store, issue, counts, adapter } = setup(1);
  if (reason === "duplicate") store.createIssue({ title: "Similar", description: issue.url, createdBy: "a" });
  if (reason === "missing labels") issue.discovery!.labels = undefined;
  if (reason === "historical") issue.discovery!.openedAt = "2025-01-01T00:00:00Z";
  inbox.configure("alpha", key, { mode: "auto", reader: "local", label: "bug", selected: reason === "historical" ? ["1"] : undefined });
  adapter.readIssue = async () => {
    if (reason === "changed rule") inbox.configure("alpha", key, { mode: "auto", reader: "local", label: "different" });
    if (reason === "provider error") throw new Error("failure");
    return issue;
  };
  await refresh.refresh();
  expect(store.listIssues().filter(t => t.originKind === "integration")).toEqual([]);
  expect(counts()).toEqual([1]);
});

it("matches the normalized open-title duplicate guard during preview", async () => {
  const { store, refresh, inbox } = setup(1);
  store.createIssue({ title: "LOST   REPORT", createdBy: "a" });
  await refresh.refresh();
  expect(inbox.rulePreview("alpha", key, "bug")).toEqual({ create: 0, remain: 1 });
});

it("does not reset a rule when another workspace saves an independent policy", () => {
  const { inbox } = setup();
  inbox.configure("alpha", key, { mode: "auto", reader: "local", route: "independent", label: "bug" });
  const before = inbox.sources()[0]!.policy;
  inbox.configure("beta", key, { mode: "show", reader: "local", route: "independent" });
  expect(inbox.sources()[0]!.policy).toEqual(before);
});

it("shares suppression as a boolean with members who only have the receiving workspace", async () => {
  const { inbox, refresh, handles, store, issue } = setup();
  inbox.configure("alpha", key, { mode: "show", reader: "local", route: "everywhere" });
  await refresh.refresh();
  const beta = handles[1]!.store;
  const task = store.createIssue({ title: "Never disclose", createdBy: "a" });
  store.externalLinks().link(task.id, issue, "a");
  await refresh.refresh();
  expect(pendingReports(beta)).toEqual([]);
  const values = JSON.stringify(beta.db.prepare("SELECT value FROM meta WHERE key GLOB '*incoming.*'").all());
  expect(values).not.toContain(task.identifier);
  expect(values).not.toContain(task.title);
  store.externalLinks().unlink(task.id, externalResourceId(issue.ref), "a");
  await refresh.refresh();
  expect(pendingReports(beta)).toHaveLength(1);
});

it("does not contact a provider when a queued source has since been disabled", async () => {
  const { inbox, adapter } = setup(1);
  inbox.configure("alpha", key, { reader: "local", mode: "show", selected: ["386"] });
  const job = inbox.jobs()[0]!;
  inbox.configure("alpha", key, { reader: "local", mode: "off" });
  await expect(job.page(job.activation, undefined, new AbortController().signal)).rejects.toThrow();
  expect(adapter.readIssue).not.toHaveBeenCalled();
  expect(adapter.searchIssues).not.toHaveBeenCalled();
});

it("retires the old automatic rule on unmap and checks task identity in addition to its number", async () => {
  const { store, inbox, refresh, issue } = setup(1);
  inbox.configure("alpha", key, { mode: "auto", reader: "local", label: "bug" });
  store.resetSetting("integrations.repositories", "a");
  store.setSetting("integrations.repositories", key, "a");
  await refresh.refresh();
  expect(inbox.sources()[0]!.policy?.mode).toBe("show");
  const a = store.createIssue({ title: "First", createdBy: "a" });
  const b = store.createIssue({ title: "Other", createdBy: "a" });
  expect(() => inbox.link("alpha", externalResourceId(issue.ref), a.identifier, true, b.id)).toThrow(/changed/);
});
