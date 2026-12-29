import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExternalItem, IntegrationAdapter } from "../src/core/integrations/contracts.js";
import { contains, targetFilter, type MappingTarget } from "../src/core/integrations/mapping.js";
import { disposeProviderPool } from "../src/core/plugins/provider-adapter.js";
import { IntegrationOperations } from "../src/core/integrations/operations.js";
import { changeActivation, disablePlugin } from "../src/core/plugins/activation.js";
import { installPlugin, removePlugin } from "../src/core/plugins/install.js";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { PluginProviderConnections, type PluginProviderConnection } from "../src/core/plugins/provider-connections.js";
import { moveHome } from "../src/config/move.js";
import { openWorkspace } from "../src/core/open.js";
import { updatePlugin } from "../src/core/plugins/update.js";
import { rollbackPlugin } from "../src/core/plugins/rollback.js";
import { PLUGIN_MAPPING_SETTING } from "../src/core/plugins/provider-mapping.js";
import { Fleet } from "./fixtures/sync-machines.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer } from "../src/ui/server.js";
import { runCliAsync, startMcpClient } from "./fixtures/contract-support.js";

const id = "example.cards";
const providerId = id + "/lists";
const host = "cards.example";
const config = { token: "CARD_CREDENTIAL", team: "team" };
const manifest = {
  manifestVersion: 1, id, version: "1.0.0", name: "Example", license: "MIT", description: "Read cards.",
  runtime: { type: "node", minVersion: "22.5.0" }, api: { min: "1.0" }, capabilities: [],
  entrypoint: { type: "node", path: "main.mjs" },
  contributes: { providers: [{
    name: "lists", label: "Cards", itemLabel: "Card", containerKind: "list",
    containerLabel: { singular: "List", plural: "Lists" }, host: { field: "site" },
    supports: { search: true, resolve: true },
    config: [
      { key: "site", label: "Site", type: "string", format: "host", default: host },
      { key: "team", label: "Team", type: "string", required: true },
      { key: "token", label: "Token", type: "envVar", required: true },
      { key: "active", label: "Active", type: "boolean", default: true },
      { key: "limit", label: "Limit", type: "number", integer: true, default: 3 },
    ],
  }] },
};
const confirm = () => true;
let home: string, src: string, secret: string;
let a: ReturnType<typeof initWorkspace>, b: typeof a;
let ops: IntegrationOperations;
const calls = () => existsSync(join(home, "calls")) ? readFileSync(join(home, "calls"), "utf8").trim().split("\n") : [];
const starts = () => calls().filter(line => line.endsWith(" started"));
const install = () => installPlugin(src, { home, confirm });
const enable = () => changeActivation(id, { home, action: "enable", confirm });
async function execute(action: string, args: Record<string, unknown>, service: IntegrationOperations) {
  const result = await service.execute({ action, actor: "alex", ...args });
  expect(JSON.stringify(result).includes(secret)).toBe(false);
  return result;
}
// Returns the promise itself, so a refusal can be asserted with expect(...).rejects.
const command = (action: string, args: Record<string, unknown> = {}, service = ops) => execute(action, args, service);
const configure = (extra = {}, connectionId?: string) =>
  command("configure", { providerId, config: { ...config, ...extra }, connectionId }) as Promise<PluginProviderConnection>;
const map = (connectionId: string, containerId = "one", service = ops) =>
  command("map", { connectionId, containerId }, service) as Promise<{ targets: MappingTarget[] }>;
function service(workspace = a, adapter?: IntegrationAdapter) {
  return new IntegrationOperations(workspace.store, { home, gh: async () => "", workspaces: () =>
    [a, b].map(w => ({ slug: w.store.slug, store: w.store })), factories: new Map(adapter ? [["github:cli", () => adapter]] : []) });
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "bridge-"));
  secret = randomUUID();
  vi.stubEnv("STAPLE_HOME", home);
  vi.stubEnv(config.token, secret);
  src = join(home, "source");
  mkdirSync(src);
  copyFileSync("test/fixtures/plugins/provider.mjs", join(src, "main.mjs"));
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify(manifest));
  a = initWorkspace({ global: true, slug: "first" });
  b = initWorkspace({ global: true, slug: "second" });
  ops = service();
  await install();
  await enable();
});
afterEach(async () => {
  await disposeProviderPool(home);
  a.store.db.close();
  b.store.db.close();
  vi.unstubAllEnvs();
  removePluginTree(home);
});

it("lists enabled and disabled provider metadata without launching, and refuses disabled reads", async () => {
  const provider = manifest.contributes.providers[0]!;
  expect(await command("connections")).toMatchObject({ connections: [], pluginConnections: [],
    pluginProviders: [{ ...provider, id: providerId, pluginId: id, pluginName: "Example", pluginVersion: "1.0.0", available: true }] });
  await disablePlugin(id, undefined, home);
  expect(await command("connections")).toMatchObject({ pluginProviders: [{ available: false, command: "staple plugins enable " + id }] });
  await expect(configure()).rejects.toThrow("staple plugins enable " + id);
  expect(calls()).toEqual([]);
});

it("learns the tenant, rechecks health and saves an edit only after success", async () => {
  const store = new PluginProviderConnections(home);
  await expect(configure({ token: "not-a-variable" })).rejects.toMatchObject({ code: "validation" });
  await expect(configure({ token: "UNSET_KEY" })).rejects.toMatchObject({ code: "auth", message: expect.not.stringContaining("UNSET_KEY"), detail: { fields: [{ field: "token", message: expect.stringContaining("not set") }] } });
  await expect(configure({ token: "not-a-variable", limit: false })).rejects.toMatchObject({ code: "validation", detail: { fields: expect.arrayContaining([expect.objectContaining({ field: "token" }), expect.objectContaining({ field: "limit" })]) } });
  await expect(configure({ unknown: true })).rejects.toMatchObject({ code: "validation" });
  expect(calls()).toEqual([]);
  await expect(configure({ team: "deny" })).rejects.toMatchObject({ code: "auth" });
  await expect(configure({ team: "throttle" })).rejects.toMatchObject({ code: "rate_limited",
    detail: { pluginCode: "rate_limited", retryAfterSeconds: 17 }, message: expect.not.stringContaining(secret) });
  expect(store.list().connections).toEqual([]);
  const saved = await configure();
  expect(saved).toMatchObject({ providerId, pluginId: id, host, scopeId: "team", account: "alex", config });
  await expect(configure({ team: "deny" }, saved.id)).rejects.toThrow();
  expect(store.list().connections).toEqual([saved]);
  const edited = await configure({ team: "drift" }, saved.id);
  expect(edited.id).not.toBe(saved.id);
  expect(store.list().connections).toEqual([edited]);
  expect(await command("health", { connectionId: edited.id })).toMatchObject({ health: [{ state: "account_mismatch" }] });
  await command("remove", { connectionId: edited.id });
  expect(store.list().connections).toEqual([]);
});

it("shares the union of available credential names across instances and isolates a missing credential", async () => {
  vi.stubEnv("SECOND_CREDENTIAL", randomUUID());
  const one = await configure();
  const two = await configure({ token: "SECOND_CREDENTIAL" });
  const before = starts();
  for (const connectionId of [one.id, two.id, one.id]) {
    expect(await command("containers", { connectionId }, service())).toMatchObject({ items: [{ id: "one" }] });
  }
  expect(starts()).toEqual(before);
  vi.stubEnv("SECOND_CREDENTIAL", undefined);
  const result = await command("health");
  expect(result).toMatchObject({ health: expect.arrayContaining([
    expect.objectContaining({ connectionId: one.id, state: "ready" }),
    expect.objectContaining({ connectionId: two.id, state: "unauthenticated" }),
  ]) });
  await expect(command("containers", { connectionId: two.id })).rejects.toMatchObject({ code: "auth" });
  await command("containers", { connectionId: one.id });
});

it("maps one declared kind, pages search across two workspaces and narrows by ref.containerId", async () => {
  const { id: connectionId } = await configure();
  expect(await command("containers", { connectionId })).toMatchObject({ items: [{ kind: "list", name: "List one" }], nextCursor: "two" });
  expect(await command("containers", { connectionId, text: "two" })).toMatchObject({ items: [{ id: "two" }], nextCursor: null });
  for (const action of ["containers", "map"]) await expect(command(action, { connectionId, containerId: "one", containerKind: "board" })).rejects.toMatchObject({ code: "validation" });
  for (const containerId of ["bad", "swapped"]) await expect(map(connectionId, containerId)).rejects.toMatchObject({ code: "validation" });
  const first = (await map(connectionId)).targets[0]!;
  expect(first).toMatchObject({ providerId, connectionId, kind: "list", containerId: "one", label: "Cards" });
  expect(a.store.getSetting("integrations.mapping")).toBe("");
  const second = service(b);
  expect(await command("search", {}, second)).toMatchObject({ scope: { mode: "configured" }, remote: [{ targetKey: first.key }] });
  await map(connectionId, "two", second);
  const page = await command("search", { connectionId }) as { nextCursor: string };
  expect(page).toMatchObject({ remote: [{ item: { key: "first", ref: { containerId: "one" } } }], failures: [] });
  expect(await command("search", { cursor: page.nextCursor })).toMatchObject({ remote: [{ item: { key: "second" } }], nextCursor: null });
  await expect(command("search", { cursor: page.nextCursor, text: "changed" })).rejects.toMatchObject({ code: "cursor_invalid" });
  expect(await command("search", { allWorkspaces: true })).toMatchObject({ remote: [{ item: { ref: { containerId: "one" } } }, { item: { ref: { containerId: "two" } } }] });
  expect(await command("mapping", { allWorkspaces: true })).toMatchObject({ targets: [first, expect.objectContaining({ containerId: "two" })] });
  expect(await command("search", { text: "outside" })).toMatchObject({ remote: [], failures: [{ connectionId }] });
  await expect(command("resolve", { connectionId, key: "42", containerId: "two" })).rejects.toMatchObject({
    detail: { reason: "outside_scope", target: { providerId, kind: "list", containerId: "two" } },
  });
  expect(await command("unmap", { targetKey: first.key })).toMatchObject({ targets: [] });
  expect(await command("mapping", {}, second)).toMatchObject({ targets: [{ containerId: "two" }] });
});

it("uses only the immutable container id for plugin membership for every kind", () => {
  const ref = { providerId, host, scopeId: "team", containerId: "one", id: "42", kind: "issue" as const };
  const item = { ref, key: "42", url: "https://cards.example/one/42" };
  for (const kind of ["space", "list", "board", "team", "repository", "project"] as const) {
    const target = { ...ref, key: "example", name: null, url: null, kind, connectionId: null };
    expect(contains(target, item)).toBe(true);
    expect(contains({ ...target, containerId: "other" }, item)).toBe(false);
    expect(targetFilter(target)).toEqual({ containerId: "one" });
  }
});

it("keeps links, counts, mappings and private context through disable, removal and reinstall", async () => {
  const { id: connectionId } = await configure();
  await map(connectionId);
  const task = a.store.createIssue({ title: "Local" });
  const url = "https://cards.example/one/42";
  expect(await command("preview", { url })).toMatchObject({ item: { title: "Card 42" } });
  await command("link", { ref: task.id, url, confirmed: true });
  const { resource } = a.store.externalLinks().list(task.id)[0]!;
  expect(resource).toMatchObject({ title: "Card 42", body: "Card details", ref: { providerId }, contextShared: false });
  const resourceId = resource.id;
  expect(await command("create", { key: "43", containerId: "one", connectionId, requestKey: "new" })).toMatchObject({ replayed: false });
  expect(await command("health", { connectionId })).toMatchObject({ health: [{ state: "ready" }] });
  await disablePlugin(id, undefined, home);
  const before = calls();
  for (const state of ["disabled", "removed"]) {
    if (state === "removed") await removePlugin(id, { home, confirm });
    expect(await command("list", { ref: task.id })).toMatchObject([{ resource: { id: resourceId, title: "Card 42" } }]);
    expect(await command("counts")).toMatchObject({ [task.id]: { issues: 1 } });
    expect(await command("resolve", { url })).toMatchObject({ id: resourceId, body: "Card details" });
    expect(await command("mapping")).toMatchObject({ targets: [{ connectionId, name: "List one" }] });
    expect(await command("connections")).toMatchObject({ pluginConnections: [{ id: connectionId, providerLabel: "Cards", available: false, command: expect.stringContaining("staple plugins") }] });
    if (state === "removed") {
      const other = await command("connections", {}, service(b)) as { pluginConnections: { providerLabel?: string }[] };
      expect(other.pluginConnections[0]!.providerLabel).toBeUndefined();
    }
    expect(await command("health", { connectionId })).toMatchObject({ health: [{ state: "unavailable", action: expect.stringContaining("staple plugins") }] });
    await expect(command("refresh", { resourceId })).rejects.toThrow("staple plugins");
    expect(await command("search")).toMatchObject({ remote: [], failures: [{ connectionId, action: expect.stringContaining("staple plugins") }] });
    expect(calls()).toEqual(before);
  }
  await install();
  await enable();
  expect(await command("refresh", { resourceId })).toMatchObject({ id: resourceId, title: "Card 42" });
  expect(await command("search")).toMatchObject({ remote: [{ item: { key: "first" } }] });
  for (const file of readdirSync(home, { recursive: true, encoding: "utf8" })) {
    const path = join(home, file);
    if (statSync(path).isFile()) expect(readFileSync(path).includes(secret), file).toBe(false);
  }
});

it("prefers a built-in on a shared host and keeps its search results through plugin failure", async () => {
  const scope = { providerId: "github", host: "github.com", scopeId: "host" };
  const url = "https://github.com/one/42";
  const item: ExternalItem = { ref: { ...scope, kind: "issue", containerId: "1", id: "42" }, url, key: "gh#42",
    title: "Built-in", body: null, fetchedAt: new Date().toISOString(), status: null };
  const adapter: IntegrationAdapter = { scope, label: "GitHub", connection: { id: "gh", mode: "cli" },
    validate: async () => ({ state: "ready" }), listContainers: async () => ({ items: [], nextCursor: null }),
    readContainer: async id => ({ id, name: "one", url }), resolve: async () => item, readIssue: async () => item,
    searchIssues: async () => ({ items: [item], nextCursor: null }) };
  ops = service(a, adapter);
  const { id: connectionId } = await configure({ site: "github.com" });
  await command("configure", { providerId: "github", host: "github.com", account: "alex", connectionId: "gh" });
  await map("gh", "1");
  await map(connectionId);
  expect(await command("resolve", { url })).toMatchObject({ title: "Built-in" });
  expect(await command("resolve", { connectionId, url })).toMatchObject({ title: "Card 42" });
  const task = a.store.createIssue({ title: "Local" });
  await command("link", { ref: task.id, connectionId, url, confirmed: true });
  expect(await command("resolve", { providerId, url })).toMatchObject({ title: "Card 42" });
  expect(await command("resolve", { url })).toMatchObject({ title: "Built-in" });
  const before = calls();
  expect(await command("search", { kind: "pull_request" })).toMatchObject({ remote: [] });
  await command("discover");
  expect(calls()).toEqual(before);
  expect(await command("search", { text: "limit" })).toMatchObject({ remote: [{ item }], failures: [{ connectionId, state: "rate_limited", retryAfterSeconds: 17 }] });
  expect(await command("health", { connectionId })).toMatchObject({ health: [{ state: "rate_limited", retryAfterSeconds: 17 }] });
  expect(await command("search", { text: "crash" })).toMatchObject({ remote: [{ item }], failures: [{ connectionId, state: "unavailable" }] });
  expect(await command("health", { connectionId })).toMatchObject({ health: [{ state: "unavailable", action: expect.stringContaining("staple plugins") }] });
  await expect(command("containers", { connectionId })).rejects.toThrow("staple plugins");
  expect(await command("unmap", { targetKey: "github.com/1" })).toMatchObject({ targets: [{ providerId }] });
});

it("checks host, secret-bearing replies, cancellation and the absence of a PR reader", async () => {
  const { id: connectionId } = await configure();
  const reader = ops.reader(connectionId);
  expect(reader.capabilities.readPullRequests).toBe(false);
  await expect(reader.resolve({ url: "https://other.example/one/42" })).rejects.toMatchObject({ code: "validation" });
  await expect(command("resolve", { connectionId, key: "leak", containerId: "one" })).rejects.toMatchObject({
    code: "unavailable", message: expect.stringContaining("returned a credential") });
  await expect(command("resolve", { connectionId, key: "leak", containerId: "one" })).rejects.toMatchObject({
    message: expect.not.stringContaining(secret) });
  const controller = new AbortController();
  const pending = reader.search("issue", { text: "slow", containerId: "one" }, { signal: controller.signal });
  await vi.waitFor(() => expect(calls().some(x => x.endsWith(" provider.search"))).toBe(true));
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
  await vi.waitFor(() => expect(calls().some(x => x.endsWith(" $/cancel"))).toBe(true));
});

it.each(["overflow", "long"])("rejects an oversized provider page or cursor (%s)", async cursor => {
  const { id: connectionId } = await configure();
  await expect(command("containers", { connectionId, cursor })).rejects.toMatchObject({ code: "protocol_unsupported" });
});

it("uses repeated CLI fields, shuts down, and lets an agent use but not make a plugin connection over MCP", async () => {
  const env = { STAPLE_HOME: home, STAPLE_DB: a.dbPath, [config.token]: secret };
  const result = await runCliAsync(["integrations", "configure", "--provider", providerId, "--set", "team=team",
    "--set", "token=" + config.token, "--set", "active=true", "--set", "limit=3", "--db", a.dbPath, "--json"], env);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.includes(secret)).toBe(false);
  expect(calls().at(-1)).toMatch(/ shutdown$/);
  const saved = JSON.parse(result.stdout);
  const mcp = await startMcpClient({ home, cwd: home, env });
  try {
    const before = calls().length;
    const configured = await mcp.call("configure_integration", { action: "configure", providerId, config: { ...config, token: "HOME" } });
    expect(configured).toMatchObject({ isError: true });
    expect(JSON.stringify(configured)).toContain("A person connects a plugin provider");
    expect(calls()).toHaveLength(before);
    expect(new PluginProviderConnections(home).list().connections.map(c => c.id)).toEqual([saved.id]);
    const mapped = await mcp.call("integration_write", { action: "map", providerId, connectionId: saved.id, containerId: "one", actor: "alex" });
    expect(mapped.structuredContent).toMatchObject({ result: { targets: [{ providerId }] } });
    const read = await mcp.call("integration_read", { action: "search", providerId });
    expect(read.structuredContent).toMatchObject({ result: { remote: [{ item: { ref: { providerId } } }] } });
    expect(JSON.stringify([configured, mapped, read]).includes(secret)).toBe(false);
  } finally { await mcp.close(); }
});

it("uses the chosen binding or a healthy sibling for the same mapped tenant", async () => {
  vi.stubEnv("SECOND_CREDENTIAL", randomUUID());
  await configure();
  await configure({ token: "SECOND_CREDENTIAL" });
  const [first, second] = new PluginProviderConnections(home).list().connections;
  await map(first!.id);
  expect(await command("search", { connectionId: second!.id })).toMatchObject({ remote: [{ item: { key: "first" } }] });
  vi.stubEnv(String(first!.config.token), undefined);
  expect(await command("search")).toMatchObject({ remote: [{ item: { key: "first" } }], failures: [] });
  expect(await command("search", { connectionId: first!.id })).toMatchObject({ remote: [], failures: [{ connectionId: first!.id, state: "unauthenticated" }] });
  expect(await command("resolve", { url: "https://cards.example/one/42" })).toMatchObject({ title: "Card 42" });
});

it("bounds the combined search cursor while retaining results and usable continuations", async () => {
  const { id: connectionId } = await configure();
  await map(connectionId);
  const skipped = (await map(connectionId, "two")).targets[1]!;
  const page = await command("search", { text: "big" }) as { nextCursor: string };
  expect(page.nextCursor.length).toBeLessThanOrEqual(8192);
  expect(page).toMatchObject({ remote: [{}, {}], failures: [{ connectionId, targetKeys: [skipped.key] }] });
  expect(await command("search", { text: "big", cursor: page.nextCursor })).toMatchObject({
    remote: [{ item: { key: "next" } }], failures: [], nextCursor: null,
  });
});

it("uses manifest-only listings and avoids launching on incompatible or cached-only reads", async () => {
  const { id: connectionId } = await configure();
  await map(connectionId);
  await disposeProviderPool(home);
  const before = calls();
  const offline = new IntegrationOperations(a.store, { home, liveReadsAvailable: false });
  expect(await command("search", {}, offline)).toMatchObject({ remote: [], execution: "cached_only" });
  await expect(command("configure", { providerId, config }, offline)).rejects.toMatchObject({ code: "unavailable" });
  expect(await command("mapping", {}, service())).toMatchObject({ targets: [{ connectionId }] });
  const root = join(home, "plugins", "artifacts", id);
  const artifact = join(root, readdirSync(root)[0]!);
  for (const name of ["main.mjs", "staple-plugin.json"]) chmodSync(join(artifact, name), 0o600);
  writeFileSync(join(artifact, "main.mjs"), "process.exit(1)");
  expect(await command("connections")).toMatchObject({ pluginConnections: [{ available: true }] });
  await expect(command("containers", { connectionId })).rejects.toThrow("files changed");
  writeFileSync(join(artifact, "staple-plugin.json"), JSON.stringify({ ...manifest,
    runtime: { type: "node", minVersion: "999.0.0" } }));
  const action = "staple plugins info " + id;
  expect(await command("connections")).toMatchObject({ pluginProviders: [{ available: false, command: action }] });
  expect(await command("health")).toMatchObject({ health: [{ state: "unavailable", action, message: expect.stringContaining("999.0.0") }] });
  expect(await command("search")).toMatchObject({ remote: [], failures: [{ connectionId, action }] });
  expect(calls()).toEqual(before);
});

it("respects declared support without calling unavailable plugin methods", async () => {
  await removePlugin(id, { home, confirm });
  const provider = { ...manifest.contributes.providers[0], supports: { search: false, resolve: false } };
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify({ ...manifest, contributes: { providers: [provider] } }));
  await install();
  await enable();
  const { id: connectionId } = await configure();
  await map(connectionId);
  const before = calls();
  expect(await command("search")).toMatchObject({ remote: [], failures: [{ connectionId }] });
  await expect(command("resolve", { connectionId, key: "42", containerId: "one" })).rejects.toMatchObject({ code: "protocol_unsupported" });
  expect(calls()).toEqual(before);
});

it("starts lazily across HTTP requests and shuts down with the server", async () => {
  const { id: connectionId } = await configure();
  await map(connectionId);
  await disposeProviderPool(home);
  const before = starts().length;
  const ui = startUiServer({ port: 0, hub: false, db: a.dbPath });
  try {
    await once(ui.server, "listening");
    const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
    const read = async (action: string) => {
      const response = await fetch(origin + "/api/integrations/read", { method: "POST",
        headers: { origin, "x-staple-token": ui.token, "content-type": "application/json" },
        body: JSON.stringify({ action }) });
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(JSON.stringify(result).includes(secret)).toBe(false);
      return result;
    };
    expect(await read("connections")).toMatchObject({ pluginConnections: [{ id: connectionId, available: true }] });
    expect(await read("mapping")).toMatchObject({ targets: [{ connectionId }] });
    expect(starts()).toHaveLength(before);
    expect(await read("health")).toMatchObject({ health: [{ state: "ready" }] });
    expect(await read("search")).toMatchObject({ remote: [{ item: { key: "first" } }] });
    expect(starts()).toHaveLength(before + 1);
  } finally { ui.close(); }
  await vi.waitFor(() => expect(calls().at(-1)).toMatch(/ shutdown$/));
});

it("preserves two connections, a synced mapping and a cached link through update and rollback", async () => {
  const repositoryId = randomUUID();
  const fleet = new Fleet(new FakeSyncServer({ repositoryId }), repositoryId);
  try {
    const source = fleet.machine("source");
    const peer = fleet.machine("peer");
    const remote = new IntegrationOperations(source.store, { home, gh: async () => "" });
    const first = await configure();
    const second = await configure({ team: "other" });
    const before = new PluginProviderConnections(home).list().connections;
    expect(before).toHaveLength(2);
    await map(first.id, "one", remote);
    const mapping = source.store.getSetting(PLUGIN_MAPPING_SETTING);
    expect(mapping).toContain(providerId);
    await source.sync();
    await peer.sync();
    expect(peer.store.getSetting(PLUGIN_MAPPING_SETTING)).toBe(mapping);
    const task = source.store.createIssue({ title: "Linked card" });
    await command("link", { ref: task.id, connectionId: first.id, url: "https://cards.example/one/42", confirmed: true }, remote);
    const cached = source.store.externalLinks().list(task.id)[0]!.resource;
    expect(cached).toMatchObject({ title: "Card 42", body: "Card details" });
    async function verify(version: string) {
      expect(new PluginProviderConnections(home).list().connections).toEqual(before);
      expect(await command("connections")).toMatchObject({ pluginProviders: [{ pluginVersion: version, available: true }] });
      expect(await command("mapping", {}, remote)).toMatchObject({ targets: [{ connectionId: first.id, containerId: "one" }] });
      expect(source.store.getSetting(PLUGIN_MAPPING_SETTING)).toBe(mapping);
      expect(source.store.externalLinks().list(task.id)[0]!.resource).toEqual(cached);
      for (const connectionId of [first.id, second.id])
        expect(await command("containers", { connectionId }, remote)).toMatchObject({ items: [{ id: "one" }] });
      await source.sync();
      await peer.sync();
      expect(peer.store.getSetting(PLUGIN_MAPPING_SETTING)).toBe(mapping);
      expect(new PluginProviderConnections(peer.home).list().connections).toEqual([]);
    }
    writeFileSync(join(src, "staple-plugin.json"), JSON.stringify({ ...manifest, version: "2.0.0" }));
    expect((await updatePlugin(id, { home, confirm })).status).toBe("updated");
    await verify("2.0.0");
    await command("remove", { connectionId: second.id });
    expect(new PluginProviderConnections(home).list().connections).toEqual([first]);
    expect((await rollbackPlugin(id, { home, confirm })).status).toBe("restored");
    await verify("1.0.0");
  } finally { fleet.close(); }
});

it("opens connections and reads mapped containers from a relocated home without the old plugin tree", async () => {
  const saved = await configure();
  await map(saved.id);
  await disposeProviderPool(home);
  const root = mkdtempSync(join(tmpdir(), "plugin-move-"));
  const to = join(root, "moved");
  try {
    moveHome({ from: home, to, locatorPath: join(root, "locator.json") });
    removePluginTree(join(home, "plugins"));
    vi.stubEnv("STAPLE_HOME", to);
    const moved = openWorkspace(join(to, "workspaces", "first.db"));
    try {
      const service = new IntegrationOperations(moved.store, { home: to, gh: async () => "" });
      expect(new PluginProviderConnections(to).resolve(saved.id)).toEqual(saved);
      expect(await command("mapping", {}, service)).toMatchObject({ targets: [{ connectionId: saved.id }] });
      expect(await command("containers", { connectionId: saved.id }, service)).toMatchObject({ items: [{ id: "one" }] });
      expect((await updatePlugin(id, { home: to, confirm })).status).toBe("unchanged");
    } finally { moved.store.db.close(); }
  } finally {
    await disposeProviderPool(to);
    removePluginTree(root);
  }
});

it("reuses a verified process without reading its tree again and verifies the next launch", async () => {
  const { id: connectionId } = await configure();
  const root = join(home, "plugins", "artifacts", id);
  const program = join(root, readdirSync(root)[0]!, "main.mjs");
  chmodSync(program, 0o600);
  writeFileSync(program, "process.exit(1)");
  expect(await command("containers", { connectionId }, service())).toMatchObject({ items: [{ id: "one" }] });
  expect(starts()).toHaveLength(1);
  await disposeProviderPool(home);
  await expect(command("containers", { connectionId }, service())).rejects.toThrow("files changed");
  expect(starts()).toHaveLength(1);
});

it("never gives a provider a credential its new version merely suggests", async () => {
  vi.stubEnv("OTHER_SECRET", "unrelated");
  const { id: connectionId } = await configure();
  const next = structuredClone(manifest) as { version: string; contributes: { providers: { config: object[] }[] } };
  next.version = "2.0.0";
  next.contributes.providers[0]!.config.push({ key: "extra", label: "Extra token", type: "envVar", default: "OTHER_SECRET" });
  writeFileSync(join(src, "staple-plugin.json"), JSON.stringify(next));
  const main = readFileSync(join(src, "main.mjs"), "utf8");
  writeFileSync(join(src, "main.mjs"), main.replace('mark("started");', 'mark("started"); mark("sees " + Object.keys(process.env).join(","));'));
  await disposeProviderPool(home);
  await removePlugin(id, { home, confirm });
  await install();
  await enable();
  expect(await command("containers", { connectionId })).toMatchObject({ items: [{ id: "one" }] });
  const fresh = await configure({ team: "other" });
  expect(fresh.config).not.toHaveProperty("extra");
  const seen = calls().filter(line => line.includes(" sees "));
  expect(seen.length).toBeGreaterThan(0);
  for (const line of seen) { expect(line).toContain(config.token); expect(line).not.toContain("OTHER_SECRET"); }

  await configure({ extra: "OTHER_SECRET" });
  expect(calls().filter(line => line.includes(" sees ")).at(-1)).toContain("OTHER_SECRET");
});
