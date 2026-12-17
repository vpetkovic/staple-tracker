import { it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWorkspace } from "../src/core/workspace.js";
import { InboxRecords, summarize, type ReaderAccess } from "../src/core/integrations/issue-inbox-store.js";

const home = process.env.STAPLE_HOME;
const paths: string[] = [];
afterEach(() => {
  paths.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
  if (home) process.env.STAPLE_HOME = home;
  else delete process.env.STAPLE_HOME;
});
function fixture() {
  process.env.STAPLE_HOME = mkdtempSync(join(tmpdir(), "issue-reader-"));
  paths.push(process.env.STAPLE_HOME);
  const { store } = initWorkspace({ global: true, slug: "sample" });
  const who: ReaderAccess = { shared: true, owner: true, current: "a", devices: [{ id: "a", name: "First" }, { id: "b", name: "Next" }] };
  const records = new InboxRecords(store, () => who);
  return { store, records, who };
}
const at = new Date().toISOString();
const item = summarize({
  ref: { providerId: "github", scopeId: "host", host: "github.com", containerId: "1", kind: "issue", id: "42" },
  key: "org/repo#42", title: "New issue", url: "https://github.com/org/repo/issues/42",
  body: "PRIVATE", discovery: { openedAt: at, active: true, labels: ["PRIVATE"] }, status: null, fetchedAt: at,
});
it("publishes only summaries and fences an in-flight read across a handoff", () => {
  const { store, records, who } = fixture();
  const config = records.configure("repo", { reader: "a", mode: "show" });
  records.publish("repo", config, item);
  expect(records.reports("repo")).toEqual([item]);
  expect(JSON.stringify(store.db.prepare("SELECT value FROM meta WHERE key LIKE 'setting:incoming.%'").all())).not.toContain("PRIVATE");
  const other = records.configure("repo", { reader: "b", mode: "show" });
  expect(() => records.publish("repo", config, item)).toThrow();
  expect(() => records.publish("repo", other, item)).toThrow();
  expect(() => records.publish("repo", { ...other, reader: "a" }, item)).toThrow();
  expect(other.activation).toBe(config.activation);
  who.current = "b";
  who.owner = false;
  records.publish("repo", other, item);
  expect(() => records.configure("repo", { reader: "a", mode: "show" })).toThrow();
  who.current = null;
  expect(() => records.publish("repo", other, item)).toThrow();
  expect(records.reports("repo")).toEqual([]);
  store.db.close();
});

it("never seeds private local intake into a subsequently shared workspace", () => {
  const { store, records, who } = fixture();
  who.shared = false;
  const cfg = records.configure("repo", { reader: "a", mode: "show" });
  records.publish("repo", cfg, item);
  expect(store.db.prepare("SELECT key FROM meta WHERE key LIKE 'setting:incoming.%'").all()).toEqual([]);
  who.shared = true;
  expect(records.config("repo")).toBeNull();
  expect(records.reports("repo")).toEqual([]);
  store.db.close();
});
