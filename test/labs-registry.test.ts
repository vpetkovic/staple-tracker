/**
 * The Labs registry (src/core/labs-registry.ts) and the `labs.<id>` workspace settings the
 * settings registry generates from it: every import-time rule, test-only registration, and
 * the effective-state evaluator (requirements pause and resume, graduation, retirement,
 * fail-closed reads). Fixture flags are registered at run time; no flag ships in v1.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  LAB_FLAGS,
  RETIRED_FLAGS,
  assertLabRegistryConsistent,
  flagEnabled,
  flagRecordReader,
  flagState,
  flagStates,
  labFlag,
  labFlagIdFromKey,
  labFlagKey,
  onLabFlagRegistered,
  registerFeatureFlag,
  type FlagStoreReader,
  type LabFlagDefinition,
  type RetiredFlag,
} from "../src/core/labs-registry.js";
import {
  SETTING_CATEGORIES,
  assertSettingRegistryConsistent,
  labSettingDefinition,
  registerSettingDefinition,
  requireSettingDefinition,
  settingDefinition,
  settingRegistryView,
  type SettingDefinition,
} from "../src/core/settings-registry.js";
import { StapleError } from "../src/core/types.js";

function flag(over: Partial<LabFlagDefinition> & { id: string }): LabFlagDefinition {
  return {
    scope: "workspace",
    stage: "experimental",
    title: "Fixture experiment",
    summary: "Exists only while this suite runs.",
    whenOn: "The fixture surface shows.",
    whenOff: "The fixture surface hides; nothing it made is deleted.",
    surfaces: ["ui", "cli"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

/** The message `assertLabRegistryConsistent` throws for a candidate set, or null. */
function problem(flags: readonly LabFlagDefinition[], retired: readonly RetiredFlag[] = []): string | null {
  try {
    assertLabRegistryConsistent(flags, retired);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

describe("the shipped registry", () => {
  it("ships the unified workflow, pages, coordination and retraction and no retired ids, and is consistent at load", () => {
    expect(LAB_FLAGS.map((flag) => flag.id)).toEqual(["unifiedWorkflow", "pages", "coordination", "retraction"]);
    expect(RETIRED_FLAGS).toEqual([]);
    expect(() => assertLabRegistryConsistent()).not.toThrow();
    expect(() => assertSettingRegistryConsistent()).not.toThrow();
  });

  it("keys a flag as labs.<id> and reads the id back only from a well-formed key", () => {
    expect(labFlagKey("agentFlows")).toBe("labs.agentFlows");
    expect(labFlagIdFromKey("labs.agentFlows")).toBe("agentFlows");
    expect(labFlagIdFromKey("features.planning")).toBeNull();
    expect(labFlagIdFromKey("labs.Bad-id")).toBeNull();
    expect(labFlagIdFromKey("labs.")).toBeNull();
  });

  it("adds a labs workspace category the generic Settings list leaves out", () => {
    const labs = SETTING_CATEGORIES.find((category) => category.id === "labs");
    expect(labs).toMatchObject({ scope: "workspace", editor: "labs" });
    expect(settingRegistryView().categories.map((category) => category.id)).not.toContain("labs");
  });
});

describe("import-time invariants", () => {
  it("accepts a well-formed set", () => {
    expect(problem([flag({ id: "alpha" }), flag({ id: "beta", requires: ["alpha"] })])).toBeNull();
  });

  it("refuses an id outside ^[a-z][a-zA-Z0-9]*$ and a duplicate id", () => {
    for (const id of ["Alpha", "1alpha", "al-pha", "al_pha", "al.pha", ""]) {
      expect(problem([flag({ id })])).toMatch(/must match/);
    }
    expect(problem([flag({ id: "alpha" }), flag({ id: "alpha" })])).toMatch(/duplicate id "alpha"/);
    expect(problem([flag({ id: "agentFlows" }), flag({ id: "agentflows" })])).toMatch(/"agentflows" differs from "agentFlows" only in case/);
  });

  it("refuses the legacy features.* names", () => {
    expect(problem([flag({ id: "planning" })])).toMatch(/reuses the legacy features\.planning name/);
  });

  it("refuses an id in RETIRED_FLAGS, whichever scope or outcome it left with", () => {
    for (const entry of [
      { id: "oldThing", scope: "workspace", outcome: "removed", in: "0.4.0" },
      { id: "oldThing", scope: "computer", outcome: "graduated", in: "0.4.0" },
    ] satisfies RetiredFlag[]) {
      expect(problem([flag({ id: "oldThing" })], [entry])).toMatch(/retired id and is reserved forever/);
    }
    expect(problem([], [{ id: "x", scope: "workspace", outcome: "removed", in: "0.4" }])).toMatch(/x\.y\.z/);
    expect(problem([], [{ id: "x", scope: "workspace", outcome: "removed", in: "0.4.0" }, { id: "x", scope: "workspace", outcome: "removed", in: "0.4.0" }])).toMatch(/listed twice/);
  });

  it("requires whenOff, and every other line of copy, as one unpadded sentence", () => {
    expect(problem([flag({ id: "alpha", whenOff: undefined as unknown as string })])).toMatch(/"alpha" needs whenOff/);
    expect(problem([flag({ id: "alpha", whenOff: "   " })])).toMatch(/needs whenOff/);
    expect(problem([flag({ id: "alpha", whenOff: " Kept. " })])).toMatch(/needs whenOff/);
    for (const field of ["title", "summary", "whenOn"] as const) {
      expect(problem([flag({ id: "alpha", [field]: "" })])).toMatch(new RegExp(`needs ${field}`));
    }
  });

  it("keeps an experimental flag's default false; a beta one may default either way", () => {
    expect(problem([flag({ id: "alpha", default: true })])).toMatch(/experimental, so its default must be false/);
    expect(problem([flag({ id: "alpha", default: false })])).toBeNull();
    expect(problem([flag({ id: "alpha", stage: "beta", default: true })])).toBeNull();
  });

  it("refuses unknown scope, stage, surface, takesEffect and schemaImpact values", () => {
    expect(problem([flag({ id: "a", scope: "global" as never })])).toMatch(/unknown scope/);
    expect(problem([flag({ id: "a", stage: "alpha" as never })])).toMatch(/unknown stage/);
    expect(problem([flag({ id: "a", surfaces: [] })])).toMatch(/at least one surface/);
    expect(problem([flag({ id: "a", surfaces: ["tui" as never] })])).toMatch(/unknown surface/);
    expect(problem([flag({ id: "a", surfaces: ["ui", "ui"] })])).toMatch(/surface twice/);
    expect(problem([flag({ id: "a", takesEffect: "restart" as never })])).toMatch(/unknown takesEffect/);
    expect(problem([flag({ id: "a", schemaImpact: "migration" as never })])).toMatch(/unknown schemaImpact/);
  });

  it("checks since, ideaRef and docsUrl", () => {
    expect(problem([flag({ id: "a", since: "v0.5.0" })])).toMatch(/since as x\.y\.z/);
    expect(problem([flag({ id: "a", ideaRef: "APP-12" })])).toMatch(/ideaRef must look like I-APP-12/);
    expect(problem([flag({ id: "a", ideaRef: "I-APP-12" })])).toBeNull();
    expect(problem([flag({ id: "a", docsUrl: "http://example.com/x" })])).toMatch(/https URL/);
    expect(problem([flag({ id: "a", docsUrl: "https://example.com/x" })])).toBeNull();
  });

  it("ties graduatedIn to graduated and removedIn to retired", () => {
    expect(problem([flag({ id: "a", stage: "graduated" })])).toMatch(/needs graduatedIn/);
    expect(problem([flag({ id: "a", stage: "graduated", graduatedIn: "0.6.0" })])).toBeNull();
    expect(problem([flag({ id: "a", graduatedIn: "0.6.0" })])).toMatch(/carries graduatedIn but is experimental/);
    expect(problem([flag({ id: "a", stage: "retired" })])).toMatch(/needs removedIn/);
    expect(problem([flag({ id: "a", stage: "retired", removedIn: "0.6.0" })])).toBeNull();
    expect(problem([flag({ id: "a", stage: "beta", removedIn: "0.6.0" })])).toMatch(/carries removedIn but is beta/);
  });

  it("keeps requires known, same-scope, unrepeated and off retired flags", () => {
    expect(problem([flag({ id: "a", requires: ["a"] })])).toMatch(/requires itself/);
    expect(problem([flag({ id: "a", requires: ["ghost"] })])).toMatch(/requires unknown flag "ghost"/);
    expect(problem([flag({ id: "a" }), flag({ id: "b", requires: ["a", "a"] })])).toMatch(/twice/);
    expect(problem([flag({ id: "a", scope: "computer" }), flag({ id: "b", requires: ["a"] })])).toMatch(/is workspace but requires computer flag "a"/);
    expect(problem([flag({ id: "a" }), flag({ id: "b", scope: "computer", requires: ["a"] })])).toMatch(/is computer but requires workspace flag "a"/);
    expect(problem([flag({ id: "a", stage: "retired", removedIn: "0.6.0" }), flag({ id: "b", requires: ["a"] })])).toMatch(/requires retired flag "a"/);
    expect(problem([flag({ id: "a" }), flag({ id: "b", stage: "graduated", graduatedIn: "0.6.0", requires: ["a"] })])).toMatch(/graduated but requires "a", which is still experimental/);
  });

  it("refuses a requires cycle, naming it", () => {
    expect(problem([flag({ id: "a", requires: ["b"] }), flag({ id: "b", requires: ["a"] })])).toMatch(/requires cycle: a -> b -> a/);
    expect(problem([flag({ id: "a", requires: ["c"] }), flag({ id: "b", requires: ["a"] }), flag({ id: "c", requires: ["b"] })])).toMatch(/requires cycle/);
    // A diamond is not a cycle.
    expect(problem([flag({ id: "a" }), flag({ id: "b", requires: ["a"] }), flag({ id: "c", requires: ["a"] }), flag({ id: "d", requires: ["b", "c"] })])).toBeNull();
  });
});

describe("registerFeatureFlag (test only)", () => {
  const saved = { VITEST: process.env.VITEST, NODE_ENV: process.env.NODE_ENV };
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("generates a labs.<id> workspace setting: boolean, version 1, no migration, in the labs category", () => {
    registerFeatureFlag(flag({ id: "regWorkspace", title: "Workspace fixture" }));
    const definition = requireSettingDefinition("labs.regWorkspace", "workspace");
    expect(definition).toMatchObject({ category: "labs", scope: "workspace", schema: { type: "boolean" }, default: false, version: 1, ui: { label: "Workspace fixture", control: "toggle" } });
    expect(definition.migrate).toBeUndefined();
    expect(definition.configKey).toBeUndefined();
    expect(settingRegistryView().definitions.map((d) => d.key)).not.toContain("labs.regWorkspace");
    expect(labFlag("regWorkspace")?.stage).toBe("experimental");
  });

  it("gives a computer flag no workspace setting: it lives in config.json", () => {
    registerFeatureFlag(flag({ id: "regComputer", scope: "computer" }));
    expect(settingDefinition("labs.regComputer")).toBeUndefined();
    expect(labFlag("regComputer")?.scope).toBe("computer");
  });

  it("gives a graduated or retired flag no setting, so its stored row is left unread", () => {
    registerFeatureFlag(flag({ id: "regGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
    registerFeatureFlag(flag({ id: "regRetired", stage: "retired", removedIn: "0.6.0" }));
    expect(settingDefinition("labs.regGraduated")).toBeUndefined();
    expect(settingDefinition("labs.regRetired")).toBeUndefined();
  });

  it("judges the candidate against the whole registry and leaves both registries unchanged on refusal", () => {
    registerFeatureFlag(flag({ id: "regBase" }));
    const before = LAB_FLAGS.length;
    expect(() => registerFeatureFlag(flag({ id: "regBase" }))).toThrow(/duplicate id "regBase"/);
    expect(() => registerFeatureFlag(flag({ id: "regCross", scope: "computer", requires: ["regBase"] }))).toThrow(/requirements stay in one scope/);
    expect(() => registerFeatureFlag(flag({ id: "regNoOff", whenOff: "" }))).toThrow(/needs whenOff/);
    expect(() => registerFeatureFlag(flag({ id: "regNoLists", requires: undefined as never }))).toThrow(/"regNoLists" needs requires/);
    expect(() => registerFeatureFlag(flag({ id: "regNoLists", surfaces: undefined as never }))).toThrow(/"regNoLists" needs at least one surface/);
    expect(LAB_FLAGS.length).toBe(before);
    expect(labFlag("regCross")).toBeUndefined();
    expect(settingDefinition("labs.regCross")).toBeUndefined();
  });

  it("takes the flag back out when its setting is refused", () => {
    const previous = onLabFlagRegistered(() => {
      throw new Error("settings registry: refused");
    });
    try {
      expect(() => registerFeatureFlag(flag({ id: "regClash" }))).toThrow(/refused/);
    } finally {
      onLabFlagRegistered(previous);
    }
    expect(labFlag("regClash")).toBeUndefined();
    expect(LAB_FLAGS.map((f) => f.id)).not.toContain("regClash");
    // With the settings registry listening again, the same flag registers in both.
    registerFeatureFlag(flag({ id: "regClash" }));
    expect(settingDefinition("labs.regClash")?.category).toBe("labs");
  });

  it("is refused outside a test process", () => {
    delete process.env.VITEST;
    delete process.env.NODE_ENV;
    expect(() => registerFeatureFlag(flag({ id: "regShipped" }))).toThrow(/registerFeatureFlag is for tests/);
    expect(labFlag("regShipped")).toBeUndefined();
  });

  it("freezes what it registers", () => {
    const requires = ["regBase2"];
    registerFeatureFlag(flag({ id: "regBase2" }));
    const registered = registerFeatureFlag(flag({ id: "regFrozen", requires }));
    requires.push("ghost");
    expect(labFlag("regFrozen")?.requires).toEqual(["regBase2"]);
    expect(Object.isFrozen(registered)).toBe(true);
  });
});

describe("the settings registry's labs rules", () => {
  it("refuses a hand-written labs.* setting and a generated one bent out of boolean v1", () => {
    registerFeatureFlag(flag({ id: "shapeFlag", scope: "computer" }));
    const generated = labSettingDefinition(flag({ id: "shapeFlag" }));
    expect(() => registerSettingDefinition(generated)).toThrow(/computer experimental flag and has no workspace setting/);
    const consistent = (definition: SettingDefinition): void => assertSettingRegistryConsistent(SETTING_CATEGORIES, [definition]);
    registerFeatureFlag(flag({ id: "shapeWs" }));
    const base = requireSettingDefinition("labs.shapeWs");
    expect(() => consistent({ ...base, key: "labs.shapeWs2" })).toThrow(/not generated from a Labs experiment/);
    expect(() => consistent({ ...base, version: 2 })).toThrow(/boolean at version 1 with no migration/);
    expect(() => consistent({ ...base, migrate: () => false })).toThrow(/boolean at version 1 with no migration/);
    expect(() => consistent({ ...base, schema: { type: "integer" }, default: 0 })).toThrow(/boolean at version 1/);
    expect(() => consistent({ ...base, default: true })).toThrow(/default must match/);
    // Outside the labs category, labs.* is refused by the category's own namespace rule.
    expect(() => consistent({ ...base, category: "queue" })).toThrow(/must be namespaced as "queue.<name>"/);
  });
});

// ---------------------------------------------------------------- the evaluator

/** A store holding exactly these values. */
function store(values: Record<string, unknown>): FlagStoreReader {
  return flagRecordReader(values);
}

describe("flagState", () => {
  beforeAll(() => {
    registerFeatureFlag(flag({ id: "evOff" }));
    registerFeatureFlag(flag({ id: "evBeta", stage: "beta", default: true }));
    registerFeatureFlag(flag({ id: "evComputer", scope: "computer", takesEffect: "next-start" }));
    registerFeatureFlag(flag({ id: "evBase" }));
    registerFeatureFlag(flag({ id: "evDependent", requires: ["evBase"] }));
    registerFeatureFlag(flag({ id: "evGrand", requires: ["evDependent"] }));
    registerFeatureFlag(flag({ id: "evGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
    registerFeatureFlag(flag({ id: "evRetired", stage: "retired", removedIn: "0.6.0" }));
  });

  it("is off with nothing stored, and reads the stored value of its own scope", () => {
    expect(flagState("evOff", { workspace: store({}) })).toEqual({ id: "evOff", scope: "workspace", stage: "experimental", stored: null, effective: false, source: "default" });
    expect(flagState("evOff", { workspace: store({ evOff: true }) })).toMatchObject({ stored: true, effective: true, source: "workspace" });
    expect(flagState("evOff", { workspace: store({ evOff: false }) })).toMatchObject({ stored: false, effective: false, source: "workspace" });
    expect(flagState("evComputer", { computer: store({ evComputer: true }) })).toMatchObject({ scope: "computer", stored: true, effective: true, source: "config" });
  });

  it("never mixes scopes: a workspace flag ignores config.json and a computer flag ignores the workspace", () => {
    expect(flagState("evOff", { computer: store({ evOff: true }) })).toMatchObject({ stored: null, effective: false, source: "workspace", unreadable: "no workspace was read for this flag" });
    expect(flagState("evComputer", { workspace: store({ evComputer: true }) })).toMatchObject({ stored: null, effective: false, source: "config", unreadable: "this computer's flags were not read" });
  });

  it("uses a beta flag's default when nothing is stored", () => {
    expect(flagState("evBeta", { workspace: store({}) })).toMatchObject({ stage: "beta", stored: null, effective: true, source: "default" });
    // Its store not supplied, it reads off: a forgotten store never answers with the default.
    expect(flagState("evBeta")).toMatchObject({ stored: null, effective: false, unreadable: expect.any(String) });
    expect(flagState("evBeta", { workspace: store({ evBeta: false }) })).toMatchObject({ effective: false, source: "workspace" });
  });

  it("fails closed: an unreadable, malformed or throwing store reads as off, saying why", () => {
    const unreadable: FlagStoreReader = { read: () => ({ state: "unreadable", reason: 'workspace t: "labs.evBeta" was written by a newer staple' }) };
    // The default is on; the unreadable row still reads off, and says its store is why.
    expect(flagState("evBeta", { workspace: unreadable })).toMatchObject({ stored: null, effective: false, source: "workspace", unreadable: expect.stringContaining("newer staple") });
    expect(flagState("evBeta", { workspace: store({ evBeta: "yes" }) })).toMatchObject({ effective: false, unreadable: expect.stringContaining("not true or false") });
    const throwing: FlagStoreReader = {
      read: () => {
        throw new Error("database is locked");
      },
    };
    expect(flagState("evBeta", { workspace: throwing })).toMatchObject({ effective: false, unreadable: "database is locked" });
    const lying: FlagStoreReader = { read: () => ({ state: "set", value: 1 as unknown as boolean }) };
    expect(flagState("evOff", { workspace: lying })).toMatchObject({ effective: false, unreadable: expect.any(String) });
  });

  it("lets the environment force a flag either way and locks it", () => {
    const on = flagState("evOff", { workspace: store({ evOff: false }), env: new Map([["evOff", true]]) });
    expect(on).toMatchObject({ stored: false, effective: true, source: "env", lockedBy: "env" });
    const off = flagState("evOff", { workspace: store({ evOff: true }), env: new Map([["evOff", false]]) });
    expect(off).toMatchObject({ stored: true, effective: false, source: "env", lockedBy: "env" });
  });

  it("pauses a dependent while its requirement is off, without touching its stored value, and resumes it", () => {
    const values: Record<string, boolean> = { evBase: true, evDependent: true };
    const reader = store(values);
    expect(flagState("evDependent", { workspace: reader })).toMatchObject({ stored: true, effective: true });
    expect(flagState("evDependent", { workspace: reader }).lockedBy).toBeUndefined();

    values.evBase = false;
    const paused = flagState("evDependent", { workspace: reader });
    expect(paused).toMatchObject({ stored: true, effective: false, source: "workspace", lockedBy: "requires", paused: true });
    expect(values.evDependent).toBe(true);

    values.evBase = true;
    const resumed = flagState("evDependent", { workspace: reader });
    expect(resumed).toMatchObject({ stored: true, effective: true });
    expect(resumed.paused).toBeUndefined();
  });

  it("locks a dependent that was never on as needing its requirement, not paused", () => {
    const needs = flagState("evDependent", { workspace: store({ evBase: false }) });
    expect(needs).toMatchObject({ stored: null, effective: false, lockedBy: "requires" });
    expect(needs.paused).toBeUndefined();
  });

  it("pauses down a chain: the grandchild follows the requirement it reaches through", () => {
    const states = (values: Record<string, boolean>) => Object.fromEntries(flagStates({ workspace: store(values) }, "workspace").map((s) => [s.id, s]));
    let all = states({ evBase: true, evDependent: true, evGrand: true });
    expect([all.evBase!.effective, all.evDependent!.effective, all.evGrand!.effective]).toEqual([true, true, true]);
    all = states({ evBase: false, evDependent: true, evGrand: true });
    expect(all.evDependent).toMatchObject({ effective: false, paused: true });
    expect(all.evGrand).toMatchObject({ effective: false, paused: true, lockedBy: "requires" });
  });

  it("keeps a requirement's hold over an environment-forced dependent", () => {
    const forced = flagState("evDependent", { workspace: store({ evBase: false }), env: new Map([["evDependent", true]]) });
    expect(forced).toMatchObject({ effective: false, source: "env", lockedBy: "env", paused: true });
  });

  it("graduation: on for everybody, a stored false included, and the row is not read", () => {
    let reads = 0;
    const counting: FlagStoreReader = {
      read: () => {
        reads += 1;
        return { state: "set", value: false };
      },
    };
    expect(flagState("evGraduated", { workspace: counting, env: new Map([["evGraduated", false]]) })).toEqual({
      id: "evGraduated",
      scope: "workspace",
      stage: "graduated",
      stored: null,
      effective: true,
      source: "graduated",
    });
    expect(reads).toBe(0);
  });

  it("retirement: off for everybody, a stored true included, and the row is not read", () => {
    expect(flagState("evRetired", { workspace: store({ evRetired: true }), env: new Map([["evRetired", true]]) })).toEqual({
      id: "evRetired",
      scope: "workspace",
      stage: "retired",
      stored: null,
      effective: false,
      source: "retired",
    });
  });

  it("refuses an id it does not know", () => {
    expect(() => flagState("neverHeardOf")).toThrow(StapleError);
    expect(() => flagState("neverHeardOf")).toThrow(/Unknown experiment "neverHeardOf"/);
  });

  it("reports the running value of a next-start flag beside its stored one", () => {
    const state = flagState("evComputer", { computer: store({ evComputer: true }), running: new Map([["evComputer", false]]) });
    expect(state).toMatchObject({ stored: true, effective: true, running: false });
    // An immediate flag has no running value.
    expect(flagState("evOff", { running: new Map([["evOff", false]]) }).running).toBeUndefined();
  });

  it("carries provenance and an open conflict through when given", () => {
    const state = flagState("evOff", {
      workspace: store({ evOff: true }),
      provenance: new Map([["evOff", { by: "mira", at: "2026-12-02T10:00:00.000Z" }]]),
      conflicts: new Map([["evOff", { id: "c1", local: true, remote: false, remoteAt: "2026-12-02T11:00:00.000Z", detectedAt: "2026-12-02T12:00:00.000Z" }]]),
    });
    expect(state).toMatchObject({ effective: true, changedBy: "mira", changedAt: "2026-12-02T10:00:00.000Z", conflict: { id: "c1", local: true, remote: false } });
  });

  it("lists every flag in registry order, one scope at a time when asked", () => {
    const ids = flagStates().map((state) => state.id);
    expect(ids.indexOf("evOff")).toBeLessThan(ids.indexOf("evGrand"));
    expect(flagStates({}, "computer").map((state) => state.id)).toEqual(["unifiedWorkflow", "pages", "regComputer", "shapeFlag", "evComputer"]);
    expect(flagEnabled("evGraduated")).toBe(true);
    expect(flagEnabled("evOff")).toBe(false);
  });
});
