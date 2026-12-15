/**
 * Workspace experiments in a real workspace: `labs.<id>` is an ordinary workspace setting the
 * Labs evaluator reads through the store's settings snapshot. Provenance, requirements, rows
 * this build cannot read, graduated and retired rows, and two devices syncing a flag.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listConflicts } from "../src/core/cloud/conflicts.js";
import { openDb } from "../src/core/db.js";
import { overrideLabsEnvForTests, registerFeatureFlag, type LabFlagDefinition } from "../src/core/labs-registry.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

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
  registerFeatureFlag(flag({ id: "wsFlag" }));
  registerFeatureFlag(flag({ id: "wsBase" }));
  registerFeatureFlag(flag({ id: "wsDependent", requires: ["wsBase"] }));
  registerFeatureFlag(flag({ id: "wsGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "wsRetired", stage: "retired", removedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "syncFlag" }));
});

/** The person's decision a labs write needs, as the web UI's Settings → Labs supplies it. */
const PERSON = { via: "settings" } as const;

let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
});

const metaRow = (key: string): string | undefined =>
  (store.db.prepare("SELECT value FROM meta WHERE key = ?").get(`setting:${key}`) as { value: string } | undefined)?.value;
const writeRow = (key: string, value: string): void => {
  store.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`setting:${key}`, value);
  // As another connection's write would: the revision moves.
  store.db
    .prepare(`INSERT INTO meta (key, value) VALUES ('settings_revision', '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(meta.value AS INTEGER) + 1 AS TEXT)`)
    .run();
};

describe("a workspace flag in the store", () => {
  it("is off by default and on once stored, written as an ordinary setting with its provenance", () => {
    expect(store.labFlagState("wsFlag")).toMatchObject({ stored: null, effective: false, source: "default" });
    store.setSetting("labs.wsFlag", true, "vp", PERSON);
    expect(metaRow("labs.wsFlag")).toBe('{"v":1,"value":true}');
    const state = store.labFlagState("wsFlag", { detail: true });
    expect(state).toMatchObject({ stored: true, effective: true, source: "workspace", changedBy: "vp" });
    expect(state.changedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    // Without detail, nothing beyond the snapshot is read.
    expect(store.labFlagState("wsFlag").changedBy).toBeUndefined();

    store.resetSetting("labs.wsFlag", "mira", PERSON);
    expect(store.labFlagState("wsFlag", { detail: true })).toMatchObject({ stored: null, effective: false, source: "default", changedBy: "mira" });
  });

  it("refuses a value that is not a boolean at the write boundary", () => {
    expect(() => store.setSetting("labs.wsFlag", "on", "vp", PERSON)).toThrow(/must be true or false/);
    expect(metaRow("labs.wsFlag")).toBeUndefined();
  });

  it("pauses a dependent when its requirement goes off, writing only the requirement's key", () => {
    store.setSetting("labs.wsBase", true, "vp", PERSON);
    store.setSetting("labs.wsDependent", true, "vp", PERSON);
    expect(store.labFlagState("wsDependent").effective).toBe(true);

    const before = (store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'setting_changed'").get() as { n: number }).n;
    store.setSetting("labs.wsBase", false, "vp", PERSON);
    const after = store.db.prepare("SELECT json_extract(payload, '$.key') AS key FROM events WHERE kind = 'setting_changed' ORDER BY seq").all() as Array<{ key: string }>;
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)!.key).toBe("labs.wsBase");
    expect(metaRow("labs.wsDependent")).toBe('{"v":1,"value":true}');
    expect(store.labFlagState("wsDependent")).toMatchObject({ stored: true, effective: false, lockedBy: "requires", paused: true });

    store.setSetting("labs.wsBase", true, "vp", PERSON);
    const resumed = store.labFlagState("wsDependent");
    expect(resumed).toMatchObject({ stored: true, effective: true });
    expect(resumed.paused).toBeUndefined();
  });

  it("refuses a dependent whose requirement only this process's STAPLE_LABS forces on", () => {
    const previous = overrideLabsEnvForTests("wsBase");
    try {
      // Forced on here, stored nowhere: every other member and device reads it off.
      expect(store.labFlagState("wsBase")).toMatchObject({ effective: true, source: "env", stored: null });
      expect(() => store.setSetting("labs.wsDependent", true, "vp", PERSON)).toThrow(/needs Fixture experiment: turn it on in this workspace first/);
      expect(metaRow("labs.wsDependent")).toBeUndefined();
    } finally {
      overrideLabsEnvForTests(previous);
    }
    // Stored on, the requirement admits the dependent, as before.
    store.setSetting("labs.wsBase", true, "vp", PERSON);
    store.setSetting("labs.wsDependent", true, "vp", PERSON);
    expect(metaRow("labs.wsDependent")).toBe('{"v":1,"value":true}');
  });

  it("fails closed on a row it cannot read, and the rest of the settings keep working", () => {
    writeRow("labs.wsFlag", '{"v":2,"value":true}');
    expect(store.labFlagState("wsFlag")).toMatchObject({ stored: null, effective: false, unreadable: expect.stringContaining("written by a newer staple") });
    expect(store.labFlagStates().find((s) => s.id === "wsBase")).toMatchObject({ effective: false });
    expect(store.settingValues().some((v) => v.key === "queue.policy")).toBe(true);
    expect(store.unknownSettingKeys()).toContain("labs.wsFlag");
    // Preserved byte for byte.
    expect(metaRow("labs.wsFlag")).toBe('{"v":2,"value":true}');

    writeRow("labs.wsFlag", '{"v":1,"value":"yes"}');
    expect(store.labFlagState("wsFlag")).toMatchObject({ effective: false, unreadable: expect.stringContaining("true or false") });
    writeRow("labs.wsFlag", "not json");
    expect(store.labFlagState("wsFlag")).toMatchObject({ effective: false, unreadable: expect.stringContaining("not valid JSON") });
  });

  it("graduation: on whatever is stored, and the stored row is left unread and undeleted", () => {
    writeRow("labs.wsGraduated", '{"v":1,"value":false}');
    expect(store.labFlagState("wsGraduated")).toMatchObject({ stage: "graduated", stored: null, effective: true, source: "graduated" });
    expect(store.unknownSettingKeys()).toContain("labs.wsGraduated");
    expect(() => store.resetSetting("labs.wsGraduated", "vp", PERSON)).toThrow(/Unknown workspace setting/);
    expect(metaRow("labs.wsGraduated")).toBe('{"v":1,"value":false}');
  });

  it("retirement: off whatever is stored, and the stored row is left unread and undeleted", () => {
    writeRow("labs.wsRetired", '{"v":1,"value":true}');
    expect(store.labFlagState("wsRetired")).toMatchObject({ stage: "retired", stored: null, effective: false, source: "retired" });
    expect(store.unknownSettingKeys()).toContain("labs.wsRetired");
    expect(() => store.setSetting("labs.wsRetired", false, "vp", PERSON)).toThrow(/Unknown workspace setting/);
    expect(metaRow("labs.wsRetired")).toBe('{"v":1,"value":true}');
  });

  it("keeps a labs.* row from a newer build, for a flag this one does not know, byte for byte", () => {
    writeRow("labs.fromTheFuture", '{"v":1,"value":true}');
    expect(store.unknownSettingKeys()).toContain("labs.fromTheFuture");
    expect(store.labFlagStates().map((s) => s.id)).not.toContain("fromTheFuture");
    store.setSetting("labs.wsFlag", true, "vp", PERSON);
    expect(metaRow("labs.fromTheFuture")).toBe('{"v":1,"value":true}');
  });

  it("reads a flag registered after the snapshot was built, without waiting for a settings write", () => {
    writeRow("labs.lateFlag", '{"v":1,"value":true}');
    expect(store.unknownSettingKeys()).toContain("labs.lateFlag");
    registerFeatureFlag(flag({ id: "lateFlag" }));
    expect(store.labFlagState("lateFlag")).toMatchObject({ stored: true, effective: true });
    expect(store.unknownSettingKeys()).not.toContain("labs.lateFlag");
  });

  it("reports an open conflict on the flag, and reads this device's value until it is resolved", () => {
    store.setSetting("labs.wsFlag", true, "vp", PERSON);
    store.db
      .prepare(
        `INSERT INTO sync_conflicts (id, entity, entity_id, field, base_value, local_value, remote_value, detected_at, remote_at)
         VALUES ('c-1', 'setting', 'labs.wsFlag', 'value', 'false', 'true', 'false', '2026-12-02T12:00:00.000Z', '2026-12-02T11:00:00.000Z')`,
      )
      .run();
    expect(store.labFlagState("wsFlag", { detail: true })).toMatchObject({
      effective: true,
      conflict: { id: "c-1", local: true, remote: false, remoteAt: "2026-12-02T11:00:00.000Z", detectedAt: "2026-12-02T12:00:00.000Z" },
    });
    store.db.prepare("UPDATE sync_conflicts SET resolved_at = '2026-12-02T13:00:00.000Z' WHERE id = 'c-1'").run();
    expect(store.labFlagState("wsFlag", { detail: true }).conflict).toBeUndefined();
  });
});

describe("the read cost of a gate", () => {
  function executions(read: () => unknown): number {
    const proto = Object.getPrototypeOf(store.db.prepare("SELECT 1")) as Record<"get" | "all" | "run", (...args: unknown[]) => unknown>;
    const originals = { get: proto.get, all: proto.all, run: proto.run };
    let count = 0;
    for (const name of ["get", "all", "run"] as const) {
      proto[name] = function (this: unknown, ...args: unknown[]) {
        count += 1;
        return originals[name].apply(this, args);
      };
    }
    try {
      read();
    } finally {
      Object.assign(proto, originals);
    }
    return count;
  }

  it("reads the settings snapshot once per scope: every flag costs what one does", () => {
    store.setSetting("labs.wsBase", true, "vp", PERSON);
    store.labFlagStates();
    const one = executions(() => store.readScope(() => store.labFlagState("wsDependent")));
    const many = executions(() => store.readScope(() => {
      for (let i = 0; i < 25; i += 1) store.labFlagState(i % 2 ? "wsDependent" : "wsFlag");
      store.labFlagStates();
    }));
    expect(one).toBe(1);
    expect(many).toBe(one);
  });

  it("lists every flag for the cost of one read outside any scope", () => {
    store.setSetting("labs.wsBase", true, "vp", PERSON);
    store.labFlagStates();
    expect(executions(() => store.labFlagStates())).toBe(executions(() => store.labFlagState("wsFlag")));
    expect(executions(() => store.labFlagStates())).toBe(1);
  });
});

describe("a workspace flag across devices", () => {
  const REPO = "5eed0000-0000-4000-8000-0000000006a1";
  let fleet: Fleet | null = null;
  afterEach(() => {
    fleet?.close();
    fleet = null;
  });

  it("reads the same on the writer, a second device and a freshly hydrated one", async () => {
    fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
    const a = fleet.machine("a");
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();

    a.use();
    a.store.setSetting("labs.syncFlag", true, "vp", PERSON);
    await a.sync();
    b.use();
    await b.sync();
    const fresh = fleet.machine("fresh");
    await fresh.sync();
    for (const machine of [a, b, fresh]) {
      expect(machine.store.labFlagState("syncFlag"), machine.label).toMatchObject({ stored: true, effective: true, source: "workspace" });
    }

    // A change that arrived by sync wrote no event here: nobody is credited with it.
    expect(b.store.labFlagState("syncFlag", { detail: true }).changedBy).toBeUndefined();
    expect(a.store.labFlagState("syncFlag", { detail: true }).changedBy).toBe("vp");

    b.store.resetSetting("labs.syncFlag", "mira", PERSON);
    await b.sync();
    a.use();
    await a.sync();
    for (const machine of [a, b]) {
      expect(machine.store.labFlagState("syncFlag"), machine.label).toMatchObject({ stored: null, effective: false, source: "default" });
    }
    // a's newest local event is vp turning it on, which no longer explains what is stored.
    expect(a.store.labFlagState("syncFlag", { detail: true }).changedBy).toBeUndefined();
    expect(b.store.labFlagState("syncFlag", { detail: true }).changedBy).toBe("mira");
  });

  it("keeps two offline changes as a preserved conflict, each device reading its own value until resolved", async () => {
    fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
    const a = fleet.machine("a");
    a.use();
    a.store.setSetting("labs.syncFlag", false, "vp", PERSON);
    await a.sync();
    const b = fleet.machine("b");
    await b.sync();

    a.store.setSetting("labs.syncFlag", true, "vp", PERSON);
    b.store.setSetting("labs.syncFlag", false, "mira", PERSON);
    b.store.setSetting("labs.syncFlag", true, "mira", PERSON);
    b.store.setSetting("labs.syncFlag", false, "mira", PERSON);
    a.use();
    await a.sync();
    b.use();
    await b.sync();
    a.use();
    await a.sync();

    const contested = [a, b].filter((machine) => listConflicts(machine.db).some((c) => c.entity === "setting" && c.entityId === "labs.syncFlag"));
    expect(contested.length).toBeGreaterThan(0);
    for (const machine of contested) {
      const state = machine.store.labFlagState("syncFlag", { detail: true });
      expect(state.conflict, machine.label).toBeDefined();
      expect(state.effective, machine.label).toBe(state.conflict!.local);
      expect(state.stored, machine.label).toBe(state.conflict!.local);
    }
  });
});
