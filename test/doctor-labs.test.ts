/**
 * `staple doctor`'s `labs` check, in process, against fixture experiments: what this process's
 * `STAPLE_LABS`, this computer's `config.json` and a workspace hold that the running build does not
 * apply. A report, never a repair: every row it names is still there, byte for byte, afterwards.
 * `doctor.test.ts` drives the same check through the CLI with the shipped (empty) registry.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runDiagnostics, type CheckResult } from "../src/commands/doctor.js";
import { clearHomeOverride } from "../src/config/index.js";
import { openDb } from "../src/core/db.js";
import { overrideLabsEnvForTests, registerFeatureFlag, registerRetiredFlag, type LabFlagDefinition } from "../src/core/labs-registry.js";
import { migrateWorkspace } from "../src/core/schema.js";

function flag(over: Partial<LabFlagDefinition> & { id: string }): LabFlagDefinition {
  return {
    scope: "workspace",
    stage: "experimental",
    title: "Fixture experiment",
    summary: "Exists only while this suite runs.",
    whenOn: "The fixture surface shows.",
    whenOff: "The fixture surface hides; nothing it made is deleted.",
    surfaces: ["ui"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

beforeAll(() => {
  registerFeatureFlag(flag({ id: "docWs" }));
  registerFeatureFlag(flag({ id: "docWsGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "docWsRetired", stage: "retired", removedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "docPc", scope: "computer" }));
  registerFeatureFlag(flag({ id: "docPcGraduated", scope: "computer", stage: "graduated", graduatedIn: "0.6.0" }));
  registerRetiredFlag({ id: "docGone", scope: "workspace", outcome: "removed", in: "0.5.2" });
});

let root: string;
let home: string;
let dbPath: string;
const previousHome = process.env.STAPLE_HOME;
let previousLabs: string | null = null;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "staple-doctor-labs-"));
  home = join(root, "home");
  dbPath = join(root, "ws.db");
  process.env.STAPLE_HOME = home;
  clearHomeOverride();
  const db = openDb(dbPath);
  migrateWorkspace(db);
  db.close();
  previousLabs = overrideLabsEnvForTests(null);
});

afterEach(() => {
  overrideLabsEnvForTests(previousLabs);
  rmSync(root, { recursive: true, force: true });
});

afterAll(() => {
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
  clearHomeOverride();
});

function writeRows(rows: Record<string, string>): void {
  const db = openDb(dbPath);
  for (const [key, value] of Object.entries(rows)) db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(`setting:${key}`, value);
  db.close();
}

function metaRows(): Array<{ key: string; value: string }> {
  const db = openDb(dbPath);
  try {
    return db.prepare("SELECT key, value FROM meta WHERE key LIKE 'setting:labs.%' ORDER BY key").all() as Array<{ key: string; value: string }>;
  } finally {
    db.close();
  }
}

function writeConfig(body: unknown): string {
  mkdirSync(home, { recursive: true });
  const text = `${JSON.stringify({ schemaVersion: 1, ...(body as object) }, null, 2)}\n`;
  writeFileSync(join(home, "config.json"), text);
  return text;
}

function labsCheck(): CheckResult {
  const found = runDiagnostics({ db: dbPath }).checks.find((check) => check.id === "labs");
  if (!found) throw new Error("no labs check");
  return found;
}

type Entry = { key: string; id: string; kind: string; stored: string };
const entries = (check: CheckResult, scope: "computer" | "workspace"): Entry[] =>
  ((check.data[scope] as { entries: Entry[] }).entries).map(({ key, id, kind, stored }) => ({ key, id, kind, stored }));

describe("the labs check", () => {
  it("passes with nothing stored and no STAPLE_LABS, and offers no repair", () => {
    const check = labsCheck();
    expect(check).toMatchObject({ status: "pass", fix: null });
    expect(check.data).toMatchObject({ env: { raw: null, overrides: [], ignored: [] }, computer: { refusal: null, entries: [] }, workspace: { dbPath, entries: [] } });
  });

  it("passes on readable values of this build's experiments, and lists none of them", () => {
    writeRows({ "labs.docWs": '{"v":1,"value":true}' });
    writeConfig({ labs: { docPc: true } });
    const check = labsCheck();
    expect(check.status).toBe("pass");
    expect(entries(check, "workspace")).toEqual([]);
    expect(entries(check, "computer")).toEqual([]);
  });

  it("reports the overrides STAPLE_LABS applies in this process, and the entries it ignores", () => {
    overrideLabsEnvForTests("docPc=on, docWs, docPc=off, nope, docWsGraduated, docGone=on, docWs=maybe");
    const check = labsCheck();
    expect(check.status).toBe("warn");
    const env = check.data.env as { raw: string; overrides: unknown[]; ignored: Array<{ id: string | null; reason: string }> };
    expect(env.raw).toBe("docPc=on, docWs, docPc=off, nope, docWsGraduated, docGone=on, docWs=maybe");
    expect(env.overrides).toEqual([{ id: "docWs", on: true }, { id: "docPc", on: false }]);
    expect(env.ignored.map((item) => [item.id, item.reason])).toEqual([
      ["docPc", "repeated"],
      ["nope", "unknown"],
      ["docWsGraduated", "graduated"],
      ["docGone", "left"],
      ["docWs", "malformed"],
    ]);
    expect(check.detail).toContain("STAPLE_LABS forces docWs on, docPc off in this process only");
    expect(check.detail).toContain("nope is not an experiment this staple knows");

    overrideLabsEnvForTests("docWs=on");
    expect(labsCheck()).toMatchObject({ status: "warn", data: { env: { overrides: [{ id: "docWs", on: true }], ignored: [] } } });
  });

  it("reports workspace rows from a newer staple, of the other scope, unreadable, graduated, retired and gone, and changes none of them", () => {
    writeRows({
      "labs.fromNewer": '{"v":1,"value":true}',
      "labs.docPc": '{"v":1,"value":true}',
      "labs.docWs": '{"v":2,"value":true}',
      "labs.docWsGraduated": '{"v":1,"value":false}',
      "labs.docWsRetired": '{"v":1,"value":true}',
      "labs.docGone": '{"v":1,"value":true}',
      "labs.Not-An-Id": '"kept"',
      // Settings either side of the labs.* range, which are not experiments.
      "features.planning": '{"v":1,"value":true}',
      labs: '{"v":1,"value":true}',
      "labs/next": '{"v":1,"value":true}',
      labsx: '{"v":1,"value":true}',
    });
    const before = metaRows();
    const check = labsCheck();
    expect(check.status).toBe("warn");
    expect(check.fix).toBeNull();
    expect(entries(check, "workspace")).toEqual([
      { key: "labs.Not-An-Id", id: "Not-An-Id", kind: "unknown", stored: '"kept"' },
      { key: "labs.docGone", id: "docGone", kind: "left", stored: '{"v":1,"value":true}' },
      { key: "labs.docPc", id: "docPc", kind: "other-scope", stored: '{"v":1,"value":true}' },
      { key: "labs.docWs", id: "docWs", kind: "unreadable", stored: '{"v":2,"value":true}' },
      { key: "labs.docWsGraduated", id: "docWsGraduated", kind: "graduated", stored: '{"v":1,"value":false}' },
      { key: "labs.docWsRetired", id: "docWsRetired", kind: "retired", stored: '{"v":1,"value":true}' },
      { key: "labs.fromNewer", id: "fromNewer", kind: "unknown", stored: '{"v":1,"value":true}' },
    ]);
    expect(check.detail).toContain("written by a newer staple");
    expect(check.detail).toContain("labs.Not-An-Id = \"kept\" (not a valid experiment id");
    expect(check.detail).toContain("labs.fromNewer = {\"v\":1,\"value\":true} (not an experiment this staple knows, likely from a newer staple");
    expect(check.detail).not.toMatch(/\.\./);
    expect(check.detail).toContain("Kept, never read and never deleted");
    expect(check.detail).toContain("labs.docWsGraduated = {\"v\":1,\"value\":false} (graduated in 0.6.0");
    expect(metaRows()).toEqual(before);
  });

  it("says an unreadable row reads as off everywhere but a process that forces the flag", () => {
    writeRows({ "labs.docWs": '{"v":1,"value":"yes"}' });
    expect(labsCheck().detail).toContain("must be true or false, got \"yes\"; the experiment reads as off");
    overrideLabsEnvForTests("docWs=on");
    const check = labsCheck();
    expect(entries(check, "workspace")).toEqual([{ key: "labs.docWs", id: "docWs", kind: "unreadable", stored: '{"v":1,"value":"yes"}' }]);
    expect(check.detail).toContain("reads as off in every process STAPLE_LABS does not force (this one forces it on)");
    expect(check.detail).not.toContain("workspace :");
  });

  it("reports nothing for a database with no settings table, and does not fail on it", () => {
    const db = openDb(dbPath);
    db.exec("DROP TABLE meta");
    db.close();
    const check = labsCheck();
    expect(check.status).toBe("pass");
    expect(entries(check, "workspace")).toEqual([]);
  });

  it("passes when the only stored entries are graduated and retired rows, still naming them as kept", () => {
    writeRows({ "labs.docWsGraduated": '{"v":1,"value":false}', "labs.docWsRetired": '{"v":1,"value":true}' });
    const check = labsCheck();
    expect(check.status).toBe("pass");
    expect(entries(check, "workspace").map((entry) => entry.kind)).toEqual(["graduated", "retired"]);
    expect(check.detail).toContain("Kept, never read and never deleted");
  });

  it("reports config.json labs ids this build does not read, and leaves the file as it was", () => {
    const text = writeConfig({ labs: { futurePc: true, docWs: true, docPcGraduated: false, docPc: false } });
    const check = labsCheck();
    expect(check.status).toBe("warn");
    expect(entries(check, "computer")).toEqual([
      { key: "futurePc", id: "futurePc", kind: "unknown", stored: "true" },
      { key: "docWs", id: "docWs", kind: "other-scope", stored: "true" },
      { key: "docPcGraduated", id: "docPcGraduated", kind: "graduated", stored: "false" },
    ]);
    expect(check.detail).toContain("futurePc = true");
    expect(readFileSync(join(home, "config.json"), "utf8")).toBe(text);
  });

  it("reports a config.json it cannot read: every computer experiment reads as off", () => {
    writeConfig({ labs: { docPc: "yes" } });
    const check = labsCheck();
    expect(check.status).toBe("warn");
    expect((check.data.computer as { refusal: string }).refusal).toMatch(/labs\.docPc.*must be true or false/);
    expect(check.detail).toContain("every computer experiment reads as off");
    expect(check.detail).not.toMatch(/\.\./);
  });

  it("still reports this process and this computer with no workspace", () => {
    overrideLabsEnvForTests("docPc");
    const report = runDiagnostics({ dir: root });
    const check = report.checks.find((c) => c.id === "labs")!;
    expect(check.status).toBe("warn");
    expect(check.data).toMatchObject({ workspace: { dbPath: null, entries: [] }, env: { overrides: [{ id: "docPc", on: true }] } });
  });
});
