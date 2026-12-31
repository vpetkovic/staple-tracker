/**
 * The Labs gates: the `feature_off` refusal every surface gives, and the declarative tables
 * naming which MCP tool, CLI command and HTTP route belongs to which experiment.
 * `contract-labs-gates.test.ts` drives the same refusal through the real CLI, MCP server and
 * HTTP server.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT_CODES } from "../src/commands/exit-codes.js";
import { openDb } from "../src/core/db.js";
import {
  assertFeatureGate,
  assertFlag,
  assertGatesConsistent,
  featureGate,
  featureGates,
  labsNotice,
  registerFeatureGate,
} from "../src/core/labs-gates.js";
import { flagRecordReader, labFlag, registerFeatureFlag, type LabFlagDefinition } from "../src/core/labs-registry.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError, errorEnvelope } from "../src/core/types.js";

function flag(over: Partial<LabFlagDefinition> & { id: string }): LabFlagDefinition {
  return {
    scope: "workspace",
    stage: "experimental",
    title: "Gate fixture",
    summary: "Exists only while this suite runs.",
    whenOn: "The fixture surface shows.",
    whenOff: "The fixture surface hides; nothing it made is deleted.",
    surfaces: ["mcp", "cli", "http"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

beforeAll(() => {
  registerFeatureFlag(flag({ id: "gateWs", title: "Workspace gate" }));
  registerFeatureFlag(flag({ id: "gateBase", title: "Gate base" }));
  registerFeatureFlag(flag({ id: "gateMiddle", title: "Gate middle", requires: ["gateBase"] }));
  registerFeatureFlag(flag({ id: "gateTop", title: "Gate top", requires: ["gateMiddle"] }));
  registerFeatureFlag(flag({ id: "gateComputer", scope: "computer", title: "Computer gate" }));
  registerFeatureFlag(flag({ id: "gateBeta", stage: "beta", title: "Beta gate" }));
  registerFeatureFlag(flag({ id: "gateUiOnly", surfaces: ["ui"] }));
  registerFeatureFlag(flag({ id: "gateGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "gateRetired", stage: "retired", removedIn: "0.6.0" }));
});

let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "acme", "APP");
});

function refusal(fn: () => unknown): StapleError {
  try {
    fn();
  } catch (error) {
    if (error instanceof StapleError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("the feature_off refusal", () => {
  it("is its own code, exit 22, and never retryable", () => {
    const error = refusal(() => store.assertLabFlag("gateWs"));
    expect(error.code).toBe("feature_off");
    expect(EXIT_CODES.feature_off).toBe(22);
    expect(errorEnvelope(error).retryable).toBe(false);
  });

  it("names the flag, its scope, the workspace, the stage and what a person runs", () => {
    const error = refusal(() => store.assertLabFlag("gateWs"));
    expect(error.detail).toEqual({ flag: "gateWs", scope: "workspace", ws: "acme", stage: "experimental", enable: "staple labs on gateWs --ws acme --person" });
    expect(error.message).toBe(
      'Labs experiment "Workspace gate" (gateWs) is off in workspace "acme". Only a person turns it on: Settings → Labs, or `staple labs on gateWs --ws acme --person`.',
    );
  });

  it("passes once a person turns it on, and refuses again once it is off", () => {
    store.setSetting("labs.gateWs", true, "person", { via: "cli" });
    expect(store.assertLabFlag("gateWs").effective).toBe(true);
    store.setSetting("labs.gateWs", false, "person", { via: "cli" });
    expect(refusal(() => store.assertLabFlag("gateWs")).code).toBe("feature_off");
  });

  it("gives a beta flag's stage", () => {
    expect(refusal(() => store.assertLabFlag("gateBeta")).detail).toMatchObject({ stage: "beta" });
  });

  it("for a computer flag, carries no workspace and says this computer", () => {
    const error = refusal(() => assertFlag("gateComputer", { computer: flagRecordReader({}) }));
    expect(error.detail).toEqual({ flag: "gateComputer", scope: "computer", stage: "experimental", enable: "staple labs on gateComputer --person" });
    expect(error.message).toContain("is off on this computer.");
    expect(assertFlag("gateComputer", { computer: flagRecordReader({ gateComputer: true }) }).effective).toBe(true);
  });

  it("fails closed when this computer's flags were not read, saying so", () => {
    const error = refusal(() => assertFlag("gateComputer"));
    expect(error.message).toContain("reads as off: this computer's flags were not read");
    expect(error.detail).toMatchObject({ enable: "staple labs on gateComputer --person" });
  });

  it("names every requirement that is off, a requirement first, when the flag itself is off too", () => {
    const error = refusal(() => store.assertLabFlag("gateTop"));
    expect(error.detail).toMatchObject({
      flag: "gateTop",
      enable: "staple labs on gateBase --ws acme --person && staple labs on gateMiddle --ws acme --person && staple labs on gateTop --ws acme --person",
    });
  });

  it("for a paused flag, asks only for what pauses it", () => {
    // On in order (the store refuses a dependent before its requirement), then the base off.
    store.setSetting("labs.gateBase", true, "person", { via: "cli" });
    store.setSetting("labs.gateMiddle", true, "person", { via: "cli" });
    store.setSetting("labs.gateTop", true, "person", { via: "cli" });
    store.setSetting("labs.gateBase", false, "person", { via: "cli" });
    const error = refusal(() => store.assertLabFlag("gateTop"));
    expect(error.message).toContain('is on but paused: it needs "gateBase", which is off');
    expect(error.detail).toMatchObject({ flag: "gateTop", enable: "staple labs on gateBase --ws acme --person" });
    store.setSetting("labs.gateBase", true, "person", { via: "cli" });
    expect(store.assertLabFlag("gateTop").effective).toBe(true);
  });

  it("reads a row this build cannot read as off, and says why", () => {
    store.db.prepare("INSERT INTO meta (key, value) VALUES ('setting:labs.gateWs', '{\"v\":1,\"value\":\"yes\"}')").run();
    store.db.prepare("INSERT INTO meta (key, value) VALUES ('settings_revision', '9') ON CONFLICT(key) DO UPDATE SET value = '9'").run();
    const error = refusal(() => store.assertLabFlag("gateWs"));
    expect(error.message).toMatch(/gateWs\) reads as off: .+ in workspace "acme"\./);
    expect(error.detail).toMatchObject({ enable: "staple labs on gateWs --ws acme --person" });
  });

  it("for a flag the environment forces off, names the override rather than a command", () => {
    store.setSetting("labs.gateWs", true, "person", { via: "cli" });
    const error = refusal(() => store.assertLabFlag("gateWs", { env: new Map([["gateWs", false]]) }));
    expect(error.message).toBe(
      'Labs experiment "Workspace gate" (gateWs) is forced off for this process by STAPLE_LABS in workspace "acme". This process\'s environment sets it: `start this process without gateWs=off in STAPLE_LABS`.',
    );
    expect(error.detail).toMatchObject({ enable: "start this process without gateWs=off in STAPLE_LABS" });
  });

  it("for a flag paused by a requirement the environment forces off, names the override, not a command", () => {
    store.setSetting("labs.gateBase", true, "person", { via: "cli" });
    store.setSetting("labs.gateMiddle", true, "person", { via: "cli" });
    store.setSetting("labs.gateTop", true, "person", { via: "cli" });
    const error = refusal(() => store.assertLabFlag("gateTop", { env: new Map([["gateBase", false]]) }));
    expect(error.detail).toMatchObject({ enable: "start this process without gateBase=off in STAPLE_LABS" });
    expect(error.message).toContain("This process's environment sets it");
    expect(error.message).not.toContain("Settings → Labs");
  });

  it("for a flag paused by a requirement it cannot read, says why that requirement reads as off", () => {
    store.setSetting("labs.gateBase", true, "person", { via: "cli" });
    store.setSetting("labs.gateMiddle", true, "person", { via: "cli" });
    store.db.prepare("INSERT INTO meta (key, value) VALUES ('setting:labs.gateBase', '{\"v\":1,\"value\":7}') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    store.db.prepare("INSERT INTO meta (key, value) VALUES ('settings_revision', '9') ON CONFLICT(key) DO UPDATE SET value = '9'").run();
    const error = refusal(() => store.assertLabFlag("gateMiddle"));
    expect(error.message).toMatch(/is on but paused: it needs "gateBase" \(reads as off: .+\), which is off/);
    expect(error.detail).toMatchObject({ enable: "staple labs on gateBase --ws acme --person" });
  });

  it("names this workspace when the caller has no workspace name", () => {
    expect(refusal(() => assertFlag("gateWs")).message).toContain("in this workspace.");
  });

  it("never refuses a graduated flag, a stored false included, and always refuses a retired one", () => {
    // A graduated flag is no longer a setting; its old row stays, unread.
    store.db.prepare("INSERT INTO meta (key, value) VALUES ('setting:labs.gateGraduated', '{\"v\":1,\"value\":false}')").run();
    expect(store.assertLabFlag("gateGraduated").effective).toBe(true);
    const error = refusal(() => store.assertLabFlag("gateRetired"));
    expect(error.code).toBe("feature_off");
    expect(error.message).toContain("was removed from Labs in 0.6.0 and is off for good");
    expect(error.message).not.toContain("Only a person turns it on");
  });

  it("refuses an id this build does not know as validation, not feature_off", () => {
    expect(refusal(() => store.assertLabFlag("noSuchFlag")).code).toBe("validation");
  });
});

describe("the gate tables", () => {
  it("gate page, coordination and retraction surfaces on their own experiments", () => {
    // Read before any test in this file registers a fixture gate (tests in a file run in order).
    expect(featureGates()).toEqual({
      mcp: {
        search_pages: "pages",
        get_page: "pages",
        put_page: "pages",
        link_page: "pages",
        link_tasks: "coordination",
        relate: "coordination",
        retract_comment: "retraction",
        restore_comment: "retraction",
        revert_document: "retraction",
        retract_document: "retraction",
        restore_document: "retraction",
        unscaffold_idea: "retraction",
        unscaffold_from_view: "retraction",
        retract_actor: "retraction",
        retract_actor_from_view: "retraction",
        void_issue: "retraction",
        void_from_view: "retraction",
        restore_from_view: "retraction",
      },
      cli: { page: "pages", void: "retraction", retract: "retraction" },
      http: {
        "/api/pages": "pages",
        "/api/pages/diff": "pages",
        "/api/pages/get": "pages",
        "/api/pages/search": "pages",
        "/api/pages/details": "pages",
        "/api/pages/archive": "pages",
        "/api/pages/unarchive": "pages",
        "/api/pages/revert": "pages",
        "/api/pages/retract": "pages",
        "/api/pages/restore": "pages",
        "/api/pages/link": "pages",
        "/api/pages/unlink": "pages",
        "/api/pages/promote": "pages",
        "/api/void": "retraction",
        "/api/void/preview": "retraction",
        "/api/void/restore": "retraction",
        "/api/unscaffold": "retraction",
        "/api/unscaffold/preview": "retraction",
        "/api/retract-actor": "retraction",
        "/api/retract-actor/preview": "retraction",
      },
    });
  });

  it("every entry names a registered flag that is not retired and declares the surface", () => {
    expect(() => assertGatesConsistent()).not.toThrow();
    for (const [surface, table] of Object.entries(featureGates())) {
      for (const id of Object.values(table)) {
        const definition = labFlag(id);
        expect(definition, `${surface} gate names "${id}"`).toBeDefined();
        expect(definition!.stage).not.toBe("retired");
        expect(definition!.surfaces).toContain(surface);
      }
    }
  });

  it("refuse an entry that names an unknown flag, a retired one, an undeclared surface or a malformed name", () => {
    const empty = { mcp: {}, cli: {}, http: {} };
    expect(() => assertGatesConsistent({ ...empty, mcp: { get_setting: "noSuchFlag" } })).toThrow(/mcp "get_setting" is gated by unknown flag "noSuchFlag"/);
    expect(() => assertGatesConsistent({ ...empty, cli: { settings: "gateRetired" } })).toThrow(/retired flag "gateRetired"/);
    expect(() => assertGatesConsistent({ ...empty, http: { "/api/settings": "gateUiOnly" } })).toThrow(/does not list http in its surfaces/);
    expect(() => assertGatesConsistent({ ...empty, http: { "settings": "gateWs" } })).toThrow(/http "settings" is not a http name/);
    // A command word, never a subcommand: options may precede it, and some commands run a default one.
    expect(() => assertGatesConsistent({ ...empty, cli: { "settings get": "gateWs" } })).toThrow(/cli "settings get" is not a cli name/);
  });

  it("registers a test gate through the same rules, once per name", () => {
    registerFeatureGate("cli", "gated-fixture", "gateWs");
    expect(featureGate("cli", "gated-fixture")?.id).toBe("gateWs");
    expect(() => registerFeatureGate("cli", "gated-fixture", "gateBeta")).toThrow(/already gated by "gateWs"/);
    expect(() => registerFeatureGate("mcp", "fixture_tool", "gateUiOnly")).toThrow(/does not list mcp/);
    expect(featureGate("mcp", "fixture_tool")).toBeUndefined();
  });

  it("refuses a test gate outside a test process", () => {
    const vitest = process.env.VITEST;
    const nodeEnv = process.env.NODE_ENV;
    delete process.env.VITEST;
    delete process.env.NODE_ENV;
    try {
      expect(() => registerFeatureGate("cli", "shipped-gate", "gateWs")).toThrow(/registerFeatureGate is for tests/);
    } finally {
      if (vitest !== undefined) process.env.VITEST = vitest;
      if (nodeEnv !== undefined) process.env.NODE_ENV = nodeEnv;
    }
    expect(featureGate("cli", "shipped-gate")).toBeUndefined();
  });
});

describe("assertFeatureGate", () => {
  it("asks the workspace for a workspace flag, and opens none for a computer flag", () => {
    let opened = 0;
    const workspace = () => {
      opened += 1;
      return store;
    };
    expect(refusal(() => assertFeatureGate(labFlag("gateWs")!, workspace)).detail).toMatchObject({ ws: "acme" });
    expect(opened).toBe(1);
    expect(refusal(() => assertFeatureGate(labFlag("gateComputer")!, workspace)).detail).toMatchObject({ scope: "computer" });
    expect(opened).toBe(1);
  });

  it("describes a gated tool with fixed text that carries no state", () => {
    const notice = labsNotice(labFlag("gateWs")!);
    expect(notice).toBe('Labs experiment "Workspace gate" (experimental): refused with feature_off while it is off; only a person turns it on. ');
    store.setSetting("labs.gateWs", true, "person", { via: "cli" });
    expect(labsNotice(labFlag("gateWs")!)).toBe(notice);
  });
});
