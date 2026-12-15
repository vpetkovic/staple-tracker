/**
 * `STAPLE_LABS`: a person forces experiments on or off for one process. The grammar and what
 * it ignores (`parseLabsEnv`), the process's own reading (`labsEnvironment`), and the
 * evaluator applying it by default, so no caller can leave a flag forced off open. That it is
 * read once at start and never persisted is pinned across real processes in
 * test/characterize-env-contract.test.ts.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import {
  flagRecordReader,
  flagState,
  flagStates,
  labsEnvironment,
  overrideLabsEnvForTests,
  parseLabsEnv,
  registerFeatureFlag,
  type LabFlagDefinition,
} from "../src/core/labs-registry.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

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
  registerFeatureFlag(flag({ id: "envWs" }));
  registerFeatureFlag(flag({ id: "envBeta", stage: "beta", default: true }));
  registerFeatureFlag(flag({ id: "envComputer", scope: "computer" }));
  registerFeatureFlag(flag({ id: "envGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "envRetired", stage: "retired", removedIn: "0.6.0" }));
});

/** A person's decision, as the Settings page passes it: `labs.*` writes are the person's. */
const PERSON = { via: "settings" } as const;

let saved: string | null = null;
beforeEach(() => {
  saved = overrideLabsEnvForTests(null);
});
afterEach(() => {
  overrideLabsEnvForTests(saved);
});

const overrides = (raw: string) => Object.fromEntries(parseLabsEnv(raw).overrides);
const ignored = (raw: string) => parseLabsEnv(raw).ignored.map(({ entry, id, reason }) => ({ entry, id, reason }));

describe("parseLabsEnv", () => {
  it("reads id, id=on and id=off, comma separated", () => {
    expect(overrides("envWs")).toEqual({ envWs: true });
    expect(overrides("envWs=on")).toEqual({ envWs: true });
    expect(overrides("envWs=off,envComputer")).toEqual({ envWs: false, envComputer: true });
    expect(parseLabsEnv("envWs=off,envComputer").ignored).toEqual([]);
  });

  it("forgives spaces, empty entries and the case of on/off, never of the id", () => {
    expect(overrides(" envWs = OFF , , envComputer=On ,")).toEqual({ envWs: false, envComputer: true });
    expect(parseLabsEnv(" , ,").overrides.size).toBe(0);
    expect(parseLabsEnv(" , ,").ignored).toEqual([]);
    expect(overrides("envws=on")).toEqual({});
    expect(ignored("envws=on")).toEqual([{ entry: "envws=on", id: "envws", reason: "unknown" }]);
    expect(parseLabsEnv("envws=on").ignored[0]!.message).toBe("envws is not an experiment this staple knows; did you mean envWs?");
  });

  it("reads nothing from an unset or empty variable, and keeps what it was given", () => {
    expect(parseLabsEnv(undefined)).toEqual({ raw: null, overrides: new Map(), ignored: [] });
    expect(parseLabsEnv(null)).toEqual({ raw: null, overrides: new Map(), ignored: [] });
    expect(parseLabsEnv("")).toEqual({ raw: "", overrides: new Map(), ignored: [] });
  });

  it("ignores, and lists, unknown ids and malformed entries while applying the rest", () => {
    const env = parseLabsEnv("nope=on,envWs=off,=on,envComputer=yes,bad-id,envComputer=on");
    expect(Object.fromEntries(env.overrides)).toEqual({ envWs: false, envComputer: true });
    expect(env.ignored.map(({ entry, id, reason }) => ({ entry, id, reason }))).toEqual([
      { entry: "nope=on", id: "nope", reason: "unknown" },
      { entry: "=on", id: null, reason: "malformed" },
      { entry: "envComputer=yes", id: "envComputer", reason: "malformed" },
      { entry: "bad-id", id: null, reason: "malformed" },
    ]);
    expect(env.ignored[0]!.message).toBe("nope is not an experiment this staple knows");
    expect(env.ignored[2]!.message).toBe('"envComputer=yes" sets envComputer to "yes"; write envComputer=on or envComputer=off');
    // Echoed escaped, so a control character in the variable cannot reach a terminal raw.
    expect(parseLabsEnv("envWs=\u001b[31m").ignored[0]!.message).toBe('"envWs=\\u001b[31m" sets envWs to "\\u001b[31m"; write envWs=on or envWs=off');
  });

  it("takes an id's last entry and lists the ones it replaced", () => {
    expect(overrides("envWs=on,envComputer,envWs=off")).toEqual({ envWs: false, envComputer: true });
    expect(ignored("envWs=on,envComputer,envWs=off")).toEqual([{ entry: "envWs=on", id: "envWs", reason: "repeated" }]);
    // A malformed later entry does not replace a good one: only entries it can read count.
    expect(overrides("envWs=off,envWs=maybe")).toEqual({ envWs: false });
  });

  it("does not force a flag that is no longer an experiment, and says why", () => {
    expect(overrides("envGraduated=off,envRetired=on")).toEqual({});
    expect(ignored("envGraduated=off,envRetired=on")).toEqual([
      { entry: "envGraduated=off", id: "envGraduated", reason: "graduated" },
      { entry: "envRetired=on", id: "envRetired", reason: "retired" },
    ]);
  });

  it("applies to an experiment registered after the variable was read", () => {
    overrideLabsEnvForTests("envLate=on");
    expect(labsEnvironment().ignored.map((item) => item.reason)).toEqual(["unknown"]);
    registerFeatureFlag(flag({ id: "envLate" }));
    expect(Object.fromEntries(labsEnvironment().overrides)).toEqual({ envLate: true });
    expect(labsEnvironment().ignored).toEqual([]);
  });
});

describe("the evaluator applies this process's STAPLE_LABS", () => {
  const ws = (values: Record<string, boolean>) => flagRecordReader(values);

  it("by default, on both scopes, winning over stored values and locking the flag", () => {
    overrideLabsEnvForTests("envWs=on,envComputer=off");
    expect(flagState("envWs", { workspace: ws({ envWs: false }) })).toMatchObject({ stored: false, effective: true, source: "env", lockedBy: "env" });
    expect(flagState("envComputer", { computer: ws({ envComputer: true }) })).toMatchObject({ stored: true, effective: false, source: "env", lockedBy: "env" });
    // A forced value needs no store to have been read: the environment answers first.
    expect(flagState("envWs")).toMatchObject({ stored: null, effective: true, source: "env", lockedBy: "env" });
    expect(flagStates({ workspace: ws({}), computer: ws({}) }).filter((s) => s.lockedBy === "env").map((s) => s.id)).toEqual(["envWs", "envComputer"]);
  });

  it("forces a beta flag that defaults on to off", () => {
    overrideLabsEnvForTests("envBeta=off");
    expect(flagState("envBeta", { workspace: ws({}) })).toMatchObject({ stored: null, effective: false, source: "env", lockedBy: "env" });
  });

  it("leaves flags it does not name to their stores, and a malformed entry forces nothing", () => {
    overrideLabsEnvForTests("envWs=maybe,nope");
    expect(flagState("envWs", { workspace: ws({ envWs: true }) })).toEqual({ id: "envWs", scope: "workspace", stage: "experimental", stored: true, effective: true, source: "workspace" });
  });

  it("is replaced by an env map a caller hands in, an empty one included", () => {
    overrideLabsEnvForTests("envWs=on");
    expect(flagState("envWs", { workspace: ws({}), env: new Map() })).toMatchObject({ effective: false, source: "default" });
    expect(flagState("envWs", { workspace: ws({}), env: new Map([["envWs", false]]) })).toMatchObject({ effective: false, source: "env" });
  });

  it("never touches graduated or retired flags", () => {
    overrideLabsEnvForTests("envGraduated=off,envRetired=on");
    expect(flagState("envGraduated")).toMatchObject({ effective: true, source: "graduated" });
    expect(flagState("envRetired")).toMatchObject({ effective: false, source: "retired" });
  });

  it("through a workspace store, which reads and writes the stored value only", () => {
    overrideLabsEnvForTests("envWs=on");
    const db = openDb(":memory:");
    migrateWorkspace(db);
    const store = new WorkspaceStore(db, "test", "TST");
    expect(store.labFlagState("envWs")).toMatchObject({ stored: null, effective: true, source: "env", lockedBy: "env" });
    store.setSetting("labs.envWs", false, "mira", PERSON);
    expect(store.labFlagState("envWs", { detail: true })).toMatchObject({ stored: false, effective: true, source: "env", lockedBy: "env", changedBy: "mira" });
    const row = db.prepare("SELECT value FROM meta WHERE key = 'setting:labs.envWs'").get() as { value: string };
    expect(JSON.parse(row.value)).toMatchObject({ value: false });
    overrideLabsEnvForTests(null);
    expect(store.labFlagState("envWs")).toMatchObject({ stored: false, effective: false, source: "workspace" });
    expect(store.labFlagState("envWs").lockedBy).toBeUndefined();
  });
});

describe("a forced labs.<id> setting, as get_setting and settings get read it", () => {
  const fresh = () => {
    const db = openDb(":memory:");
    migrateWorkspace(db);
    return { db, store: new WorkspaceStore(db, "test", "TST") };
  };

  it("reads as the forced value from env, locked, with what is stored beside it", () => {
    overrideLabsEnvForTests("envWs=on");
    const { store } = fresh();
    expect(store.settingValue("labs.envWs")).toEqual({ key: "labs.envWs", scope: "workspace", value: true, source: "env", version: 1, lockedBy: "env", stored: null });
    store.setSetting("labs.envWs", false, "mira", PERSON);
    expect(store.settingValue("labs.envWs")).toEqual({ key: "labs.envWs", scope: "workspace", value: true, source: "env", version: 1, lockedBy: "env", stored: false });
    expect(store.settingValues().find((view) => view.key === "labs.envWs")).toEqual(store.settingValue("labs.envWs"));
  });

  it("answers a write and a reset the same way, and writes only what was asked", () => {
    overrideLabsEnvForTests("envWs=off");
    const { db, store } = fresh();
    expect(store.setSetting("labs.envWs", true, "mira", PERSON)).toMatchObject({ value: false, source: "env", lockedBy: "env", stored: true });
    expect(JSON.parse((db.prepare("SELECT value FROM meta WHERE key = 'setting:labs.envWs'").get() as { value: string }).value)).toMatchObject({ value: true });
    expect(store.resetSetting("labs.envWs", "mira", PERSON)).toMatchObject({ value: false, source: "env", lockedBy: "env", stored: null });
    expect(db.prepare("SELECT value FROM meta WHERE key = 'setting:labs.envWs'").get()).toBeUndefined();
  });

  it("leaves every other key, and an unforced experiment, as stored", () => {
    overrideLabsEnvForTests("envComputer=on");
    const { store } = fresh();
    expect(store.settingValue("labs.envWs")).toEqual({ key: "labs.envWs", scope: "workspace", value: false, source: "default", version: 1 });
    expect(store.settingValue("queue.policy")).toMatchObject({ source: "default" });
    expect(store.settingValues().filter((view) => view.source === "env")).toEqual([]);
  });
});

describe("overrideLabsEnvForTests", () => {
  it("is refused outside a test process", () => {
    const keep = { VITEST: process.env.VITEST, NODE_ENV: process.env.NODE_ENV };
    delete process.env.VITEST;
    delete process.env.NODE_ENV;
    try {
      expect(() => overrideLabsEnvForTests("envWs")).toThrow(/for tests; STAPLE_LABS is read once at process start/);
    } finally {
      for (const [key, value] of Object.entries(keep)) if (value !== undefined) process.env[key] = value;
    }
  });
});
