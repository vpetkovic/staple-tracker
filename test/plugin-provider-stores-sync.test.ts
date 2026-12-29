import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { IntegrationConnections } from "../src/core/integrations/connections.js";
import { storedMapping, writeMapping } from "../src/core/integrations/mapping.js";
import { targetKey, type StoredTarget } from "../src/core/integrations/mapping-format.js";
import { PluginProviderConnections } from "../src/core/plugins/provider-connections.js";
import { pluginTargetKey, readPluginMapping, writePluginMapping } from "../src/core/plugins/provider-mapping.js";
import { SETTING_DEFINITIONS, type SettingDefinition } from "../src/core/settings-registry.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

const repo = "5eed0000-0000-4000-8000-000000000817";
const key = "integrations.pluginMapping";
const plugin = {
  providerId: "sample.tasks/work", host: "github.com", scopeId: "host", kind: "repository",
  containerId: "42", name: "Other", url: "https://github.com/example/other",
} as const;
const scope = "ded00000-0000-4000-8000-000000000001";
const api = { mode: "api", account: "7", credentialEnv: "EXAMPLE_TOKEN" } as const;
const targets: StoredTarget[] = [
  { providerId: "github", host: "github.com", scopeId: "host", kind: "repository", containerId: "42", name: "Example", url: null },
  { providerId: "linear", host: "linear.app", scopeId: scope, kind: "team", containerId: scope, name: "Example", url: null },
  { providerId: "azure_devops", host: "dev.azure.com", scopeId: scope, kind: "project", containerId: scope, name: "Example", url: null },
  { providerId: "clickup", host: "app.clickup.com", scopeId: "1", kind: "space", containerId: "42", name: "Example", url: null },
  { providerId: "monday", host: "example.monday.com", scopeId: "1", kind: "board", containerId: "42", name: "Example", url: null },
  { providerId: "jira", host: "example.atlassian.net", scopeId: scope, kind: "project", containerId: "42", name: "Example", url: null },
];

function builtIns(machine: Machine) {
  const connections = new IntegrationConnections(machine.home);
  connections.save({ providerId: "github", host: "github.com", mode: "cli", account: "alex" });
  connections.save({ ...api, providerId: "linear", host: "linear.app", scopeId: scope, account: scope });
  connections.save({ ...api, providerId: "azure_devops", host: "dev.azure.com", organization: "example", scopeId: scope, account: scope });
  connections.save({ ...api, providerId: "clickup", host: "app.clickup.com", scopeId: "1" });
  connections.save({ ...api, providerId: "monday", host: "example.monday.com", scopeId: "1" });
  connections.save({ ...api, providerId: "jira", host: "example.atlassian.net", scopeId: scope, email: "alex@example.org" });
  return connections;
}

function addPlugin(machine: Machine) {
  const connections = new PluginProviderConnections(machine.home);
  connections.save({ pluginId: "sample.tasks", providerId: plugin.providerId, host: plugin.host, scopeId: plugin.scopeId,
    config: { credential: "LOCAL_TOKEN" } }, [{ key: "credential", label: "Credential", type: "envVar" }]);
  writeFileSync(join(connections.directory, "broken.json"), "{");
  writePluginMapping(machine.store, [plugin], "alex");
}

let fleet: Fleet;
beforeEach(() => { fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo); });
afterEach(() => fleet.close());

it("leaves all six built-ins unchanged with valid and broken plugin files and after deleting plugins", () => {
  const a = fleet.machine("a");
  const connections = builtIns(a);
  const before = connections.list();
  expect(before).toHaveLength(6);
  writeMapping(a.store, targets, "alex");
  addPlugin(a);
  expect(targets.map(targetKey)).not.toContain(pluginTargetKey(plugin));
  expect(connections.list()).toEqual(before);
  expect(storedMapping(a.store)).toEqual(targets);
  rmSync(join(a.home, "plugins"), { recursive: true });
  expect(new PluginProviderConnections(a.home).list().connections).toEqual([]);
  expect(connections.list()).toEqual(before);
  expect(storedMapping(a.store)).toEqual(targets);
  expect(readPluginMapping(a.store).targets).toEqual([plugin]);
});

it("syncs both ways with a plugin-free peer without mixing mappings or copying connections", async () => {
  const a = fleet.machine("a");
  writeMapping(a.store, targets, "alex");
  addPlugin(a);
  expect(new IntegrationConnections(a.home).list()).toEqual([]);
  await a.sync();
  const b = fleet.machine("b");
  const connections = builtIns(b);
  const before = connections.list();
  await b.sync();
  expect(existsSync(join(b.home, "plugins"))).toBe(false);
  expect(b.store.getSetting(key)).toBe(JSON.stringify([plugin]));
  expect(b.store.getSetting("integrations.mapping")).toBe(JSON.stringify(targets));
  expect(storedMapping(b.store)).toEqual(targets);
  expect(connections.list()).toEqual(before);
  const edited = targets.slice(1);
  writeMapping(b.store, edited, "pat");
  await b.sync();
  await a.sync();
  expect(storedMapping(a.store)).toEqual(edited);
  expect(readPluginMapping(a.store).targets).toEqual([plugin]);
  const renamed = { ...plugin, name: "New name" };
  writePluginMapping(a.store, [renamed], "alex");
  await a.sync();
  await b.sync();
  expect(readPluginMapping(b.store).targets).toEqual([renamed]);
  expect(storedMapping(b.store)).toEqual(edited);
  expect(connections.list()).toEqual(before);
});

it("preserves the unknown plugin setting through older registry apply, unrelated edit and push back", async () => {
  const a = fleet.machine("a");
  writeMapping(a.store, targets, "alex");
  addPlugin(a);
  expect(new IntegrationConnections(a.home).list()).toEqual([]);
  await a.sync();
  // Both sync apply and workspace inventory enumerate this list. Simulate the
  // registry before the plugin setting existed, only while the old peer runs.
  const definitions = SETTING_DEFINITIONS as SettingDefinition[];
  const index = definitions.findIndex(d => d.key === key);
  expect(index).toBeGreaterThanOrEqual(0);
  const [definition] = definitions.splice(index, 1);
  try {
    const old = fleet.machine("old");
    const connections = builtIns(old);
    const before = connections.list();
    const raw = () => old.db.prepare("SELECT value FROM meta WHERE key = ?").get("setting:" + key)?.value;
    await old.sync();
    expect(old.store.unknownSettingKeys()).toContain(key);
    expect(raw()).toBe(JSON.stringify({ v: 1, value: JSON.stringify([plugin]) }));
    expect(storedMapping(old.store)).toEqual(targets);
    old.store.setSetting("queue.policy", "strict", "pat");
    await old.sync();
    expect(raw()).toBe(JSON.stringify({ v: 1, value: JSON.stringify([plugin]) }));
    expect(connections.list()).toEqual(before);
    expect(storedMapping(old.store)).toEqual(targets);
  } finally {
    definitions.splice(index, 0, definition!);
  }
  await a.sync();
  expect(a.store.getSetting("queue.policy")).toBe("strict");
  expect(readPluginMapping(a.store).targets).toEqual([plugin]);
  expect(storedMapping(a.store)).toEqual(targets);
});
