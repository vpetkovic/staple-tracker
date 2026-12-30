import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { integrationCommandSchema } from "../src/core/integrations/operations.js";
import { MAPPING_LIMIT } from "../src/core/integrations/mapping-format.js";
import { pluginTargetKey, readPluginMapping, writePluginMapping } from "../src/core/plugins/provider-mapping.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

const key = "integrations.pluginMapping";
const target = {
  providerId: "sample.tasks/work", host: "work.example", scopeId: "team/a", kind: "list",
  containerId: "123", name: "Inbox", url: "https://work.example/inbox", label: "Planning",
} as const;

describe("mapped plugin containers without an installed plugin", () => {
  let store: WorkspaceStore;
  beforeEach(() => {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    store = new WorkspaceStore(db, "sample", "EX");
  });
  afterEach(() => store.db.close());

  it("reports bad and future entries individually and keeps their original bytes through edits", () => {
    const future = String.raw`{ "extra": [9007199254740993, {"text":"a,]}\"\u00e7"}], ${JSON.stringify(target).slice(1)}`;
    const unknown = [future, "null", '"a,b"', '[1, 2]', '{"host":"a","host":"b"}'];
    const raw = "[" + [future, JSON.stringify(target), ...unknown.slice(1)].join(",") + "]";
    store.setSetting(key, raw, "alex");
    expect(store.unknownSettingKeys()).not.toContain(key);
    const { targets, problems } = readPluginMapping(store);
    expect(targets).toEqual([target]);
    expect(problems.map(p => p.index)).toEqual([0, 2, 3, 4, 5]);
    const renamed = { ...target, name: "Backlog" };
    writePluginMapping(store, [renamed], "alex");
    expect(readPluginMapping(store).targets).toEqual([renamed]);
    for (const entry of unknown) expect(store.getSetting(key)).toContain(entry);
    writePluginMapping(store, [], "alex");
    expect(store.getSetting(key)).toBe("[" + unknown.join(",") + "]");
  });

  it("accepts only plugin providers and known kinds with credential-free HTTPS links on the provider host", () => {
    const invalid = [{ providerId: "github" }, { providerId: "core.tasks/work" }, { providerId: "sample.tasks/" },
      { kind: "ticket" }, { scopeId: "" }, { containerId: "" }, { label: " " }, { host: "bad/host" },
      { url: "http://work.example" }, { url: "https://me@work.example" }, { url: "https://other.example" }];
    store.setSetting(key, JSON.stringify([...invalid.map(bad => ({ ...target, ...bad })), target]), "alex");
    expect(readPluginMapping(store).targets).toEqual([target]);
    expect(readPluginMapping(store).problems).toHaveLength(invalid.length);
    for (const bad of invalid) {
      expect(() => writePluginMapping(store, [Object.assign({}, target, bad)], "alex")).toThrow();
    }
  });

  it("identifies targets independently of labels, without delimiter collisions or duplicate writes", () => {
    const a = { ...target, scopeId: "a/list/b", containerId: "c" };
    const b = { ...target, scopeId: "a", containerId: "b/list/c" };
    const renamed = { ...a, name: "Another name", label: "Other" };
    expect(pluginTargetKey(a)).toBe(pluginTargetKey(renamed));
    expect(pluginTargetKey(a)).not.toBe(pluginTargetKey(b));
    writePluginMapping(store, [a, b], "alex");
    expect(() => writePluginMapping(store, [a, renamed], "alex")).toThrow();
    expect(readPluginMapping(store).targets).toEqual([a, b]);
  });

  it("produces a usable unmap key even for long ids and equivalent host spellings", () => {
    const long = { ...target, scopeId: "a".repeat(256), containerId: "b".repeat(256) };
    const key = pluginTargetKey(long);
    expect(integrationCommandSchema.safeParse({ action: "unmap", targetKey: key }).success).toBe(true);
    expect(pluginTargetKey({ ...long, host: "WORK.example:443" })).toBe(key);
  });

  it("reports a newer setting envelope without overwriting it or breaking other reads", () => {
    const envelope = JSON.stringify({ v: 2, value: [target] });
    store.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run("setting:" + key, envelope);
    expect(readPluginMapping(store).targets).toEqual([]);
    expect(readPluginMapping(store).problems).toHaveLength(1);
    expect(() => writePluginMapping(store, [], "alex")).toThrow();
    expect(store.getSetting("integrations.mapping")).toBe("");
    expect(store.db.prepare("SELECT value FROM meta WHERE key = ?").get("setting:" + key)?.value).toBe(envelope);
  });

  it("counts preserved entries against the built-in limit without losing them on refusal", () => {
    store.setSetting(key, "[null]", "alex");
    const full = Array.from({ length: MAPPING_LIMIT }, (_, i) => ({ ...target, containerId: String(i) }));
    const fits = full.slice(1);
    writePluginMapping(store, fits, "alex");
    expect(() => writePluginMapping(store, full, "alex")).toThrow();
    expect(readPluginMapping(store).targets).toEqual(fits);
    expect(JSON.parse(String(store.getSetting(key)))).toContain(null);
  });
});
