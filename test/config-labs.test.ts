/**
 * This computer's experiments in `config.json`: one structured `labs` map, validated like
 * `telemetry`, written sparsely, and carrying every id this build does not read back exactly as
 * it was. The round trips here are the mixed-version promise: a newer staple writes a flag this
 * one has never heard of, this one rewrites the file, and the newer staple still finds its flag.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { join } from "node:path";
import { CONFIG_SCHEMA_VERSION, configFileFingerprint, configPath, readConfig, updateConfig } from "../src/config/file.js";
import { computerFlagReader, resetComputerFlagCache } from "../src/config/labs.js";
import { clearHomeOverride, effectiveConfig, setHomeOverride } from "../src/config/index.js";
import { flagState, registerFeatureFlag, type LabFlagDefinition } from "../src/core/labs-registry.js";
import { StapleError } from "../src/core/types.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

function flag(over: Partial<LabFlagDefinition> & { id: string }): LabFlagDefinition {
  return {
    scope: "computer",
    stage: "experimental",
    title: "Fixture experiment",
    summary: "Exists only while this suite runs.",
    whenOn: "The fixture surface shows.",
    whenOff: "The fixture surface hides; nothing is deleted.",
    surfaces: ["cli"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

beforeAll(() => {
  registerFeatureFlag(flag({ id: "cfgKnown" }));
  registerFeatureFlag(flag({ id: "cfgOther" }));
  registerFeatureFlag(flag({ id: "cfgWorkspace", scope: "workspace" }));
  registerFeatureFlag(flag({ id: "cfgGraduated", stage: "graduated", graduatedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: "cfgRetired", stage: "retired", removedIn: "0.6.0" }));
});

let home: string;
beforeEach(() => {
  home = tempDir("cfg-labs");
  resetComputerFlagCache();
});
afterEach(() => {
  clearHomeOverride();
  removeDir(home);
});

const text = (): string => readFileSync(configPath(home), "utf8");
const raw = (): Record<string, unknown> => JSON.parse(text()) as Record<string, unknown>;
const writeRaw = (body: unknown): void => {
  mkdirSync(home, { recursive: true });
  writeFileSync(configPath(home), typeof body === "string" ? body : `${JSON.stringify(body, null, 2)}\n`);
};
/** The `"labs": { ... }` block of the file, exactly as written. */
const labsBlock = (): string => /\n {2}"labs": \{[\s\S]*?\n {2}\}/.exec(text())?.[0] ?? "";

describe("the labs map", () => {
  it("defaults to no experiments and writes no labs key until one is chosen", () => {
    expect(readConfig(home).config.labs).toEqual({});
    updateConfig(home, { port: 4401 });
    expect(raw()).not.toHaveProperty("labs");
    expect(readConfig(home).explicitKeys).not.toContain("labs");
  });

  it("writes sparsely: only the flags chosen, and a cleared flag leaves the file", () => {
    updateConfig(home, { labs: { cfgKnown: true } });
    expect(raw().labs).toEqual({ cfgKnown: true });
    updateConfig(home, { labs: { cfgOther: false } });
    expect(raw().labs).toEqual({ cfgKnown: true, cfgOther: false });
    expect(readConfig(home).config.labs).toEqual({ cfgKnown: true, cfgOther: false });
    updateConfig(home, { labs: { cfgKnown: null } });
    expect(raw().labs).toEqual({ cfgOther: false });
    updateConfig(home, { labs: { cfgOther: null } });
    expect(raw()).not.toHaveProperty("labs");
  });

  it("answers the merged map from the write itself", () => {
    updateConfig(home, { labs: { cfgKnown: true } });
    expect(updateConfig(home, { labs: { cfgOther: true } }).labs).toEqual({ cfgKnown: true, cfgOther: true });
  });

  it("keeps the schema version at 1, so an older staple still opens the file", () => {
    updateConfig(home, { labs: { cfgKnown: true } });
    expect(CONFIG_SCHEMA_VERSION).toBe(1);
    expect(raw().schemaVersion).toBe(1);
  });
});

describe("ids this build does not read", () => {
  const newerFile = {
    schemaVersion: 1,
    port: 4410,
    labs: {
      futureFlag: true,
      cfgKnown: true,
      futureObject: { mode: "beta", weights: [1, 2.5, -3] },
      cfgWorkspace: true,
      futureOff: false,
    },
  };

  it("keeps every unknown id's value and place, byte for byte, on writes that touch labs and writes that do not", () => {
    writeRaw(newerFile);
    const before = labsBlock();
    updateConfig(home, { port: 4411 });
    expect(labsBlock()).toBe(before);

    updateConfig(home, { labs: { cfgKnown: false } });
    expect(labsBlock()).toBe(before.replace('"cfgKnown": true', '"cfgKnown": false'));
    expect(Object.keys(raw().labs as object)).toEqual(["futureFlag", "cfgKnown", "futureObject", "cfgWorkspace", "futureOff"]);

    updateConfig(home, { labs: { cfgKnown: null, cfgOther: true } });
    expect(raw().labs).toEqual({ futureFlag: true, futureObject: newerFile.labs.futureObject, cfgWorkspace: true, futureOff: false, cfgOther: true });
  });

  it("reads only this build's computer flags and names the rest as kept unread", () => {
    writeRaw(newerFile);
    const loaded = readConfig(home);
    expect(loaded.config.labs).toEqual({ cfgKnown: true });
    expect(loaded.unknownLabIds).toEqual(["futureFlag", "futureObject", "cfgWorkspace", "futureOff"]);
    expect(loaded.unknownKeys).toEqual([]);
  });

  it("keeps a workspace experiment's id that is in config.json unread: a workspace flag never depends on this file", () => {
    writeRaw({ schemaVersion: 1, labs: { cfgWorkspace: "not even a boolean" } });
    expect(readConfig(home).config.labs).toEqual({});
    updateConfig(home, { port: 4412 });
    expect((raw().labs as Record<string, unknown>).cfgWorkspace).toBe("not even a boolean");
    expect(flagState("cfgWorkspace", { computer: computerFlagReader(home), workspace: null })).toMatchObject({ effective: false, stored: null });
  });

  it("never reads a graduated or retired flag's stored value: kept unread, and a bad one cannot refuse the file", () => {
    writeRaw({ schemaVersion: 1, port: 4415, labs: { cfgGraduated: "yes", cfgRetired: false, cfgKnown: true } });
    const loaded = readConfig(home);
    expect(loaded.config.port).toBe(4415);
    expect(loaded.config.labs).toEqual({ cfgKnown: true });
    expect(loaded.unknownLabIds).toEqual(["cfgGraduated", "cfgRetired"]);
    updateConfig(home, { labs: { cfgKnown: false } });
    expect(raw().labs).toEqual({ cfgGraduated: "yes", cfgRetired: false, cfgKnown: false });
    const computer = computerFlagReader(home);
    expect(flagState("cfgGraduated", { computer })).toMatchObject({ effective: true, source: "graduated", stored: null });
    expect(flagState("cfgRetired", { computer })).toMatchObject({ effective: false, source: "retired", stored: null });
  });

  it("newer -> older -> newer: a flag the middle binary never heard of survives and reads as it was written", () => {
    // The newer binary knows `cfgLater`; it writes the file as it writes every config.
    const newer = { schemaVersion: 1, labs: { cfgKnown: true, cfgLater: true } };
    writeRaw(newer);
    const written = labsBlock();

    // This process is the older binary: no `cfgLater` in its registry.
    expect(readConfig(home).unknownLabIds).toEqual(["cfgLater"]);
    updateConfig(home, { labs: { cfgKnown: false } });
    updateConfig(home, { browser: "never" });
    updateConfig(home, { labs: { cfgKnown: true } });
    expect(labsBlock()).toBe(written);

    // The newer binary again: `cfgLater` is registered, and reads on, from this file.
    registerFeatureFlag(flag({ id: "cfgLater" }));
    resetComputerFlagCache();
    const loaded = readConfig(home);
    expect(loaded.config.labs).toEqual({ cfgKnown: true, cfgLater: true });
    expect(loaded.unknownLabIds).toEqual([]);
    expect(flagState("cfgLater", { computer: computerFlagReader(home) })).toMatchObject({ effective: true, stored: true, source: "config" });
    updateConfig(home, { labs: { cfgLater: false } });
    expect(raw().labs).toEqual({ cfgKnown: true, cfgLater: false });
  });

  it("a staple that predates labs keeps the whole map as an unknown top-level key, and this one reads it back", () => {
    // A pre-labs binary hands back what it does not know: `{ ...unknown, schemaVersion, chosen }`.
    updateConfig(home, { labs: { cfgKnown: true } });
    const loadedByOld = JSON.parse(text()) as Record<string, unknown>;
    const { schemaVersion: _version, labs, ...rest } = loadedByOld;
    writeRaw({ labs, schemaVersion: 1, ...rest, port: 4420 });
    const loaded = readConfig(home);
    expect(loaded.config.labs).toEqual({ cfgKnown: true });
    expect(loaded.config.port).toBe(4420);
  });
});

describe("refusing a labs field it cannot interpret", () => {
  for (const [name, labs] of [
    ["an array", [true]],
    ["a string", "cfgKnown"],
    ["null", null],
  ] as const) {
    it(`refuses labs as ${name} on read and on write, leaving the file untouched`, () => {
      writeRaw({ schemaVersion: 1, labs });
      const before = text();
      expect(() => readConfig(home)).toThrow(/"labs" must be a JSON object/);
      expect(() => updateConfig(home, { port: 4430 })).toThrow(StapleError);
      expect(() => updateConfig(home, { labs: { cfgKnown: true } })).toThrow(/"labs" must be a JSON object/);
      expect(text()).toBe(before);
    });
  }

  it("refuses a non-boolean value on one of this build's flags, naming its key", () => {
    writeRaw({ schemaVersion: 1, labs: { cfgKnown: "yes" } });
    const before = text();
    expect(() => readConfig(home)).toThrow(/"labs.cfgKnown" must be true or false, got "yes"/);
    expect(() => updateConfig(home, { labs: { cfgKnown: true } })).toThrow(/labs.cfgKnown/);
    expect(text()).toBe(before);
  });

  it("refuses a patch that is not this computer's active experiment, true, false or null, before writing anything", () => {
    updateConfig(home, { labs: { cfgKnown: true } });
    const before = text();
    const refusals: Array<[unknown, RegExp]> = [
      [{ nope: true }, /unknown experiment "nope"/],
      [JSON.parse('{"__proto__": true}'), /unknown experiment "__proto__"/],
      [{ cfgWorkspace: true }, /"cfgWorkspace" is a workspace experiment/],
      [{ cfgGraduated: false }, /"cfgGraduated" is graduated/],
      [{ cfgGraduated: null }, /"cfgGraduated" is graduated/],
      [{ cfgOther: "on" }, /"labs.cfgOther" must be true, false or null/],
      [{ cfgOther: true, nope: true }, /unknown experiment "nope"/],
      [[["cfgOther", true]], /"labs" must be an object/],
    ];
    for (const [labs, message] of refusals) {
      expect(() => updateConfig(home, { labs } as never)).toThrow(message);
      expect(text()).toBe(before);
    }
  });
});

describe("the hot-path reader", () => {
  it("reads this computer's flags into the evaluator", () => {
    const reader = computerFlagReader(home);
    expect(flagState("cfgKnown", { computer: reader })).toMatchObject({ effective: false, source: "default", stored: null });
    updateConfig(home, { labs: { cfgKnown: true } });
    expect(flagState("cfgKnown", { computer: computerFlagReader(home) })).toMatchObject({ effective: true, source: "config", stored: true });
  });

  for (const [name, body] of [
    ["not JSON", "{ nope"],
    ["labs as an array", { schemaVersion: 1, labs: [] }],
    ["a bad value on a known flag", { schemaVersion: 1, labs: { cfgKnown: 1 } }],
    ["a newer schema version", { schemaVersion: 2, labs: { cfgKnown: true } }],
  ] as const) {
    it(`fails closed on ${name}: every computer flag reads off and says why, nothing throws`, () => {
      writeRaw(body);
      const state = flagState("cfgKnown", { computer: computerFlagReader(home) });
      expect(state).toMatchObject({ effective: false, stored: null });
      expect(state.unreadable).toContain(configPath(home));
    });
  }

  it("parses config.json once while it is unchanged, and again after any write", () => {
    updateConfig(home, { labs: { cfgKnown: true } });
    const reads = vi.mocked(fs.readFileSync);
    const configReads = (): number => reads.mock.calls.filter(([path]) => path === configPath(home)).length;
    reads.mockClear();
    for (let i = 0; i < 5; i++) expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: true });
    expect(configReads()).toBe(1);

    // Two writes back to back, inside one millisecond as often as not: each one is seen.
    updateConfig(home, { labs: { cfgKnown: false } });
    reads.mockClear();
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: false });
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: false });
    expect(configReads()).toBe(1);
    updateConfig(home, { labs: { cfgKnown: true } });
    reads.mockClear();
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: true });
    expect(configReads()).toBe(1);
  });

  it("sees a corrupt file replace a good one, and a fixed one replace the corrupt one", () => {
    updateConfig(home, { labs: { cfgKnown: true } });
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: true });
    writeRaw({ schemaVersion: 1, labs: { cfgKnown: "on" } });
    expect(computerFlagReader(home).read("cfgKnown").state).toBe("unreadable");
    writeRaw({ schemaVersion: 1, labs: { cfgKnown: true } });
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: true });
  });

  it("reads an absent config as nothing stored", () => {
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "unset" });
  });
});

describe("the fingerprint", () => {
  // What a millisecond clock sees of two writes inside one millisecond: the same mtime.
  const stamp = new Date("2026-01-02T03:04:05.006Z");
  const pin = (): void => utimesSync(configPath(home), stamp, stamp);

  it("is empty without a file and moves on every write, even one of the same length in the same millisecond", () => {
    expect(configFileFingerprint(configPath(home))).toBe("");
    updateConfig(home, { labs: { cfgKnown: true, cfgOther: false } });
    pin();
    const first = configFileFingerprint(configPath(home));
    updateConfig(home, { labs: { cfgKnown: false, cfgOther: true } });
    pin();
    expect(configFileFingerprint(configPath(home))).not.toBe(first);
  });

  it("moves when a filesystem hands the freed inode back: A, B, then C with A's length and mtime", () => {
    const seen = new Set<string>();
    updateConfig(home, { labs: { cfgKnown: true, cfgOther: false } });
    pin();
    seen.add(configFileFingerprint(configPath(home)));
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: true });
    updateConfig(home, { labs: { cfgKnown: null } });
    updateConfig(home, { labs: { cfgKnown: false, cfgOther: true } });
    pin();
    seen.add(configFileFingerprint(configPath(home)));
    expect(seen.size).toBe(2);
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: false });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("sees a permission fixed after a refusal, with nothing else about the file changed", () => {
    updateConfig(home, { labs: { cfgKnown: true } });
    pin();
    chmodSync(configPath(home), 0o000);
    expect(computerFlagReader(home).read("cfgKnown").state).toBe("unreadable");
    chmodSync(configPath(home), 0o600);
    pin();
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: true });
  });

  it("keeps the hot-path reader from serving a same-length, same-millisecond rewrite stale", () => {
    updateConfig(home, { labs: { cfgKnown: true, cfgOther: false } });
    pin();
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: true });
    updateConfig(home, { labs: { cfgKnown: false, cfgOther: true } });
    pin();
    expect(computerFlagReader(home).read("cfgKnown")).toEqual({ state: "set", value: false });
  });
});

describe("effectiveConfig", () => {
  it("shows the stored computer flags and the ids kept unread", () => {
    setHomeOverride(join(home, "h"));
    expect(effectiveConfig().labs).toEqual({ values: {}, unknownIds: [] });
    mkdirSync(join(home, "h"), { recursive: true });
    writeFileSync(configPath(join(home, "h")), JSON.stringify({ schemaVersion: 1, labs: { cfgKnown: true, futureFlag: false } }));
    expect(effectiveConfig().labs).toEqual({ values: { cfgKnown: true }, unknownIds: ["futureFlag"] });
  });
});
