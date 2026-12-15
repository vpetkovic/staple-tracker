/**
 * Workspace experiments across devices, end to end: real workspaces, the real sync client and
 * applier, one in-process sync service. Each scenario is one an experiment lives through: two
 * devices agreeing on a flag, an older device keeping a newer one's flags, a conflict settled from
 * Labs or from the Inbox, graduation, retirement, and a requirement turned off on one device while
 * another was offline.
 *
 * A device on another build is played the only way one process can: what that build would write is
 * written as its row and journaled as its operation, here, so it travels the wire as that build's
 * push would. The receiving device then reads it with this build's registry, which is the point.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { runDiagnostics } from "../src/commands/doctor.js";
import { workspaceAttention } from "../src/core/attention.js";
import { listConflicts, resolveConflict } from "../src/core/cloud/conflicts.js";
import { registerFeatureFlag, type LabFlagDefinition } from "../src/core/labs-registry.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";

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
  registerFeatureFlag(flag({ id: "lifeFlag", title: "Life flag" }));
  registerFeatureFlag(flag({ id: "lifeBase", title: "Life base" }));
  registerFeatureFlag(flag({ id: "lifeDependent", title: "Life dependent", requires: ["lifeBase"] }));
  registerFeatureFlag(flag({ id: "lifeGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "lifeRetired", stage: "retired", removedIn: "0.6.0" }));
});

const PERSON = { via: "settings" } as const;
const REPO = "5eed0000-0000-4000-8000-0000000006f9";

let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

function newFleet(): Fleet {
  fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO }), REPO);
  return fleet;
}

/** Sync each machine in turn, twice round, so whatever one pushed every other has pulled. */
async function settle(...machines: Machine[]): Promise<void> {
  for (let round = 0; round < 2; round += 1) {
    for (const machine of machines) {
      machine.use();
      await machine.sync();
    }
  }
}

/** The stored row, exactly as kept. */
function row(machine: Machine, key: string): string | undefined {
  return (machine.db.prepare("SELECT value FROM meta WHERE key = ?").get(`setting:${key}`) as { value: string } | undefined)?.value;
}

/**
 * Write `key` as another build would and journal it as that build's push: the row and the
 * operation, nothing this build's registry gets a say in.
 */
function writeAsOtherBuild(machine: Machine, key: string, value: unknown, actor = "vp"): void {
  machine.store.journal.run(() => {
    machine.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(`setting:${key}`, JSON.stringify({ v: 1, value }));
    machine.db
      .prepare(`INSERT INTO meta (key, value) VALUES ('settings_revision', '1')
           ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(meta.value AS INTEGER) + 1 AS TEXT)`)
      .run();
    machine.store.journal.record({ entity: "setting", entityId: key, verb: "update", payload: { value }, actor });
  });
}

const openLabConflicts = (machine: Machine, key: string) =>
  listConflicts(machine.db).filter((conflict) => conflict.entity === "setting" && conflict.entityId === key);

const inboxConflictRows = (machine: Machine, key: string) =>
  workspaceAttention(machine.store, machine.store.slug, { home: machine.home }).filter(
    (row) => row.kind === "cloud_conflict" && row.conflict?.entity === "setting" && row.title === `setting ${key}`,
  );

/** Two devices that both changed `labs.lifeFlag` while apart, and the one holding the conflict. */
async function contested(): Promise<{ a: Machine; b: Machine; holder: Machine; other: Machine }> {
  const f = newFleet();
  const a = f.machine("a");
  a.use();
  a.store.setSetting("labs.lifeFlag", false, "vp", PERSON);
  await a.sync();
  const b = f.machine("b");
  await b.sync();

  // Apart: a turns it on, b turns it on and off again.
  a.use();
  a.store.setSetting("labs.lifeFlag", true, "vp", PERSON);
  b.use();
  b.store.setSetting("labs.lifeFlag", true, "mira", PERSON);
  b.store.setSetting("labs.lifeFlag", false, "mira", PERSON);
  await settle(a, b);

  const holders = [a, b].filter((machine) => openLabConflicts(machine, "labs.lifeFlag").length > 0);
  expect(holders.length, "a device holds the conflict").toBeGreaterThan(0);
  const holder = holders[0]!;
  return { a, b, holder, other: holder === a ? b : a };
}

describe("a workspace experiment across devices", () => {
  it("two devices converge on each change, and a device that joins later reads the same", async () => {
    const f = newFleet();
    const a = f.machine("a");
    a.use();
    await a.sync();
    const b = f.machine("b");
    await b.sync();

    a.use();
    a.store.setSetting("labs.lifeFlag", true, "vp", PERSON);
    await settle(a, b);
    for (const machine of [a, b]) {
      expect(machine.store.labFlagState("lifeFlag"), machine.label).toMatchObject({ stored: true, effective: true, source: "workspace" });
    }

    b.use();
    b.store.setSetting("labs.lifeFlag", false, "mira", PERSON);
    await settle(b, a);
    const late = f.machine("late");
    await late.sync();
    for (const machine of [a, b, late]) {
      expect(machine.store.labFlagState("lifeFlag"), machine.label).toMatchObject({ stored: false, effective: false, source: "workspace" });
      expect(row(machine, "labs.lifeFlag"), machine.label).toBe('{"v":1,"value":false}');
      expect(openLabConflicts(machine, "labs.lifeFlag"), machine.label).toEqual([]);
    }
  });

  it("an older device keeps a newer device's experiment byte for byte, through its own changes and syncs", async () => {
    const f = newFleet();
    const newer = f.machine("newer");
    newer.use();
    await newer.sync();
    const older = f.machine("older");
    await older.sync();

    // The newer build has an experiment this one has never heard of, and turns it on.
    newer.use();
    writeAsOtherBuild(newer, "labs.fromNewerBuild", true);
    await newer.sync();
    older.use();
    await older.sync();
    expect(row(older, "labs.fromNewerBuild")).toBe('{"v":1,"value":true}');
    expect(older.store.unknownSettingKeys()).toContain("labs.fromNewerBuild");
    expect(older.store.labFlagStates().map((state) => state.id)).not.toContain("fromNewerBuild");

    // The older device changes its own experiments and settings, and syncs them out.
    older.store.setSetting("labs.lifeFlag", true, "mira", PERSON);
    older.store.setSetting("queue.policy", "strict", "mira");
    older.store.applySettingOps([{ op: "set", key: "labs.lifeBase", value: true }], "mira", PERSON);
    await settle(older, newer);

    const late = f.machine("late");
    await late.sync();
    for (const machine of [newer, older, late]) {
      expect(row(machine, "labs.fromNewerBuild"), machine.label).toBe('{"v":1,"value":true}');
      expect(machine.store.labFlagState("lifeFlag"), machine.label).toMatchObject({ effective: true });
    }
    // Nothing the older device sent touched it: its only operation is the newer device's.
    expect(f.server.ops.filter((op) => op.entityId === "labs.fromNewerBuild").map((op) => op.deviceId)).toEqual([newer.deviceId]);
  });

  it("concurrent offline toggles leave a preserved conflict, settled from Labs, and every device agrees", async () => {
    const { a, b, holder, other } = await contested();
    // Labs reads the conflict off the flag itself, and the device reads its own value until it is settled.
    const state = holder.store.labFlagState("lifeFlag", { detail: true });
    expect(state.conflict).toBeDefined();
    expect(state.stored).toBe(state.conflict!.local);
    expect(state.effective).toBe(state.conflict!.local);
    // The same conflict is on the Inbox until it is settled anywhere.
    expect(inboxConflictRows(holder, "labs.lifeFlag").map((r) => r.conflictId)).toEqual([state.conflict!.id]);

    // "Keep on", from the flag's row in Labs: a value, as the page's resolve sends it.
    holder.use();
    expect(() => resolveConflict(holder.db, { id: state.conflict!.id, choice: "custom", value: true, actor: "agent-x" })).toThrow(/person/);
    resolveConflict(holder.db, { id: state.conflict!.id, choice: "custom", value: true, actor: "vp", person: PERSON });
    await settle(holder, other);

    for (const machine of [a, b]) {
      expect(machine.store.labFlagState("lifeFlag", { detail: true }), machine.label).toMatchObject({ stored: true, effective: true });
      expect(machine.store.labFlagState("lifeFlag", { detail: true }).conflict, machine.label).toBeUndefined();
      expect(openLabConflicts(machine, "labs.lifeFlag"), machine.label).toEqual([]);
      expect(inboxConflictRows(machine, "labs.lifeFlag"), machine.label).toEqual([]);
      expect(row(machine, "labs.lifeFlag"), machine.label).toBe('{"v":1,"value":true}');
    }
  });

  it("the same conflict settled from the Inbox: its row resolves it, Labs stops showing it, every device agrees", async () => {
    const { a, b, holder, other } = await contested();
    const [inbox] = inboxConflictRows(holder, "labs.lifeFlag");
    expect(inbox).toBeDefined();
    expect(inbox!.action).toMatchObject({ verb: "resolve" });
    const remote = inbox!.conflict!.remoteValue as boolean;
    expect(holder.store.labFlagState("lifeFlag", { detail: true }).conflict?.id).toBe(inbox!.conflictId);

    // Take the other device's value, as the Inbox row's Resolve does.
    holder.use();
    resolveConflict(holder.db, { id: inbox!.conflictId!, choice: "remote", actor: "vp", person: PERSON });
    await settle(holder, other);

    for (const machine of [a, b]) {
      const after = machine.store.labFlagState("lifeFlag", { detail: true });
      expect(after, machine.label).toMatchObject({ stored: remote, effective: remote });
      expect(after.conflict, machine.label).toBeUndefined();
      expect(inboxConflictRows(machine, "labs.lifeFlag"), machine.label).toEqual([]);
      expect(row(machine, "labs.lifeFlag"), machine.label).toBe(JSON.stringify({ v: 1, value: remote }));
    }
  });

  it("graduation: on everywhere whatever was stored, and the stored off survives every device and sync", async () => {
    const f = newFleet();
    const before = f.machine("before");
    before.use();
    await before.sync();
    const after = f.machine("after");
    await after.sync();

    // While it was an experiment, a device on the build before graduation turned it off.
    before.use();
    writeAsOtherBuild(before, "labs.lifeGraduated", false);
    await settle(before, after);

    // Both devices now run the build it graduated in, and go on working.
    after.use();
    after.store.setSetting("labs.lifeFlag", true, "mira", PERSON);
    await settle(after, before);
    const late = f.machine("late");
    await late.sync();
    for (const machine of [before, after, late]) {
      expect(machine.store.labFlagState("lifeGraduated"), machine.label).toMatchObject({ stage: "graduated", stored: null, effective: true, source: "graduated" });
      expect(row(machine, "labs.lifeGraduated"), machine.label).toBe('{"v":1,"value":false}');
      expect(() => machine.store.resetSetting("labs.lifeGraduated", "vp", PERSON), machine.label).toThrow(/Unknown workspace setting/);
    }

    // doctor reports the row as kept, and leaves it.
    const check = runDiagnostics({ db: after.dbPath }).checks.find((c) => c.id === "labs")!;
    expect((check.data.workspace as { entries: Array<{ key: string; kind: string }> }).entries).toEqual([
      expect.objectContaining({ key: "labs.lifeGraduated", kind: "graduated", stored: '{"v":1,"value":false}' }),
    ]);
    expect(row(after, "labs.lifeGraduated")).toBe('{"v":1,"value":false}');
    // No device ever sent a delete for it.
    expect(f.server.ops.filter((op) => op.entityId === "labs.lifeGraduated").map((op) => op.verb)).toEqual(["update"]);
  });

  it("retirement: off everywhere, the stored on left unread and undeleted on every device", async () => {
    const f = newFleet();
    const a = f.machine("a");
    a.use();
    await a.sync();
    const b = f.machine("b");
    await b.sync();

    a.use();
    writeAsOtherBuild(a, "labs.lifeRetired", true);
    await settle(a, b);
    b.use();
    b.store.setSetting("queue.policy", "strict", "mira");
    await settle(b, a);
    const late = f.machine("late");
    await late.sync();

    for (const machine of [a, b, late]) {
      expect(machine.store.labFlagState("lifeRetired"), machine.label).toMatchObject({ stage: "retired", stored: null, effective: false, source: "retired" });
      expect(machine.store.unknownSettingKeys(), machine.label).toContain("labs.lifeRetired");
      expect(row(machine, "labs.lifeRetired"), machine.label).toBe('{"v":1,"value":true}');
      expect(() => machine.store.setSetting("labs.lifeRetired", false, "vp", PERSON), machine.label).toThrow(/Unknown workspace setting/);
    }
    const check = runDiagnostics({ db: b.dbPath }).checks.find((c) => c.id === "labs")!;
    expect((check.data.workspace as { entries: Array<{ key: string; kind: string }> }).entries).toEqual([
      expect.objectContaining({ key: "labs.lifeRetired", kind: "retired" }),
    ]);
    expect(f.server.ops.filter((op) => op.entityId === "labs.lifeRetired").map((op) => op.verb)).toEqual(["update"]);
  });

  it("a requirement turned off on one device pauses the dependent another turned on offline, and resumes it everywhere", async () => {
    const f = newFleet();
    const a = f.machine("a");
    a.use();
    a.store.setSetting("labs.lifeBase", true, "vp", PERSON);
    await a.sync();
    const b = f.machine("b");
    await b.sync();

    // Apart: a turns the requirement off; b, which still has it on, turns the dependent on.
    a.use();
    a.store.setSetting("labs.lifeBase", false, "vp", PERSON);
    b.use();
    b.store.setSetting("labs.lifeDependent", true, "mira", PERSON);
    expect(b.store.labFlagState("lifeDependent")).toMatchObject({ effective: true });
    await settle(a, b);

    for (const machine of [a, b]) {
      expect(machine.store.labFlagState("lifeBase"), machine.label).toMatchObject({ stored: false, effective: false });
      expect(machine.store.labFlagState("lifeDependent"), machine.label).toMatchObject({ stored: true, effective: false, paused: true, lockedBy: "requires" });
      expect(openLabConflicts(machine, "labs.lifeDependent"), machine.label).toEqual([]);
    }
    // Pausing wrote nothing for the dependent: its one operation is b's turning it on.
    const dependentOps = () => f.server.ops.filter((op) => op.entityId === "labs.lifeDependent");
    expect(dependentOps().map((op) => op.deviceId)).toEqual([b.deviceId]);

    // Apart again: b turns the requirement back on.
    b.use();
    b.store.setSetting("labs.lifeBase", true, "mira", PERSON);
    await settle(b, a);
    for (const machine of [a, b]) {
      const resumed = machine.store.labFlagState("lifeDependent");
      expect(resumed, machine.label).toMatchObject({ stored: true, effective: true });
      expect(resumed.paused, machine.label).toBeUndefined();
      expect(resumed.lockedBy, machine.label).toBeUndefined();
    }
    expect(dependentOps()).toHaveLength(1);
  });
});
