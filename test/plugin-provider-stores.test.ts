import { existsSync, mkdirSync, mkdtempSync, symlinkSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectionSchema } from "../src/core/integrations/connections.js";
import { PluginProviderConnections } from "../src/core/plugins/provider-connections.js";

const fields = [
  { key: "token", type: "envVar", label: "Credential", required: true },
  { key: "limit", type: "number", label: "Limit", default: 10 },
] as const;
const input = {
  pluginId: "sample.tasks", providerId: "sample.tasks/work", host: "work.example", scopeId: "team/a",
  label: "Planning", account: "alex", config: { token: "WORK_TOKEN" },
};

describe("machine plugin connections", () => {
  let home: string;
  let store: PluginProviderConnections;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "plugin-connections-"));
    store = new PluginProviderConnections(home);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("keeps a private file per connection outside the built-in id and file namespaces", () => {
    const saved = store.save(input, fields);
    const dir = join(home, "plugins", "connections");
    const path = join(dir, saved.id + ".json");
    expect(saved).toEqual({ ...input, format: 1, id: expect.stringMatching(/^plugin\./), config: { ...input.config, limit: 10 } });
    expect(connectionSchema.safeParse({ providerId: "github", host: "github.com", mode: "cli", account: "alex", id: saved.id }).success).toBe(false);
    expect(readdirSync(dir)).toEqual([saved.id + ".json"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(saved);
    expect(existsSync(join(home, "integrations"))).toBe(false);
    if (process.platform !== "win32") {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    expect(new PluginProviderConnections(home).resolve(saved.id)).toEqual(saved);
    store.remove(saved.id);
    expect(store.resolve(saved.id)).toBeNull();
    expect(existsSync(path)).toBe(false);
  });

  it("reuses the binding across config order, defaults, host case and display changes", () => {
    const first = store.save(input, fields);
    const updated = store.save({ ...input, host: "WORK.example:443", account: "pat", label: "Other",
      config: { limit: 10, token: "WORK_TOKEN" } }, fields);
    expect(updated.id).toBe(first.id);
    expect(store.list().connections).toEqual([{ ...first, account: "pat", label: "Other" }]);
    for (const difference of [{ host: "other.example" }, { scopeId: "other" }, { providerId: "sample.tasks/other" },
      { config: { token: "OTHER_TOKEN" } }]) store.save({ ...input, ...difference }, fields);
    expect(store.list().connections).toHaveLength(5);
  });

  it("refuses foreign ids and invalid bindings without writing or echoing config", () => {
    for (const id of ["github", "../outside", "plugin../outside"]) {
      expect(() => store.save({ ...input, id }, fields)).toThrow();
      expect(store.resolve(id)).toBeNull();
      expect(() => store.remove(id)).toThrow();
    }
    for (const bad of [{ pluginId: "other.plugin" }, { providerId: "github" }, { scopeId: "" }, { host: "user@host" },
      { config: {} }, { config: { token: "NODE_OPTIONS" } }, { config: { token: "example-not-a-name" } },
      { config: { token: "WORK_TOKEN", another: "extra" } }, { config: { token: { nested: true } } }]) {
      expect(() => store.save({ ...input, ...bad }, fields)).toThrow(/^((?!example-not-a-name).)*environment variable/i);
    }
    expect(readdirSync(home)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("refuses a plugin directory redirected into the built-in store", () => {
    const machine = join(home, "integrations", "machine");
    mkdirSync(machine, { recursive: true });
    mkdirSync(join(home, "plugins"));
    symlinkSync(machine, store.directory);
    expect(() => store.save(input, fields)).toThrow();
    expect(store.list().problems).toHaveLength(1);
    expect(readdirSync(machine)).toEqual([]);
  });

  it("reports each bad file without letting it hide, replace or remove a good connection", () => {
    const good = store.save(input, fields);
    const other = store.save({ ...input, scopeId: "other" }, fields);
    const dir = join(home, "plugins", "connections");
    const newer = JSON.stringify({ ...other, format: 2 });
    writeFileSync(join(dir, other.id + ".json"), newer);
    writeFileSync(join(dir, "broken.json"), "{");
    writeFileSync(join(dir, "plugin.copy.json"), JSON.stringify(good));
    writeFileSync(join(dir, "plugin.nested.json"), JSON.stringify({ ...good, id: "plugin.nested", config: { a: {} } }));
    const { connections, problems } = store.list();
    expect(connections).toEqual([good]);
    expect(problems.map(p => p.file).sort()).toEqual(["broken.json", "plugin.copy.json", "plugin.nested.json", other.id + ".json"].sort());
    expect(store.resolve(other.id)).toBeNull();
    expect(() => store.save(other, fields)).toThrow();
    expect(readFileSync(join(dir, other.id + ".json"), "utf8")).toBe(newer);
    store.remove(good.id);
    expect(store.list().problems).toHaveLength(4);
  });
});
