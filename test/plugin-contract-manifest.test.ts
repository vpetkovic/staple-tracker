import { expect, it } from "vitest";
import { StapleError } from "../src/core/types.js";
import { pluginIdSchema, providerId, providerIdSchema, pluginDocumentKey } from "../src/core/plugins/ids.js";
import { describeProblems, fieldProblems, parseConfigSchema, suggestedCredentials, validateConfig } from "../src/core/plugins/config-schema.js";
import { parseManifest } from "../src/core/plugins/manifest.js";
import { checkCompatibility } from "../src/core/plugins/compatibility.js";

const manifest = {
  manifestVersion: 1, id: "demo.tools", version: "1.0.0-beta.1+build", name: "Tools", license: "MIT",
  description: "List tools", api: { min: "1.0" }, platforms: ["linux"], runtime: { type: "node", minVersion: "22.5.0" },
  entrypoint: { type: "node", path: "dist/main.mjs" }, capabilities: [{ name: "task.read", reason: "Read the title" }],
  contributes: { commands: [{ name: "list", title: "List", description: "List tools", access: "read", input: [] }] },
};
const github = { source: "github" } as const;
const parse = (patch = {}) => parseManifest(JSON.stringify({ ...manifest, ...patch }), github);

it("reserves publishers and builds only permanent provider ids and bounded document keys", () => {
  for (const publisher of ["staple", "core", "github", "linear", "azure_devops", "azure-devops", "clickup", "monday", "jira",
    "A", "-a", "a--b", "a-", "a.b", "x".repeat(31)]) {
    expect(pluginIdSchema.safeParse(publisher + ".x").success).toBe(false);
    expect(providerIdSchema.safeParse(publisher + ".x/list").success).toBe(false);
  }
  const id = "a." + "x".repeat(30);
  expect(providerId(id, "my-1")).toBe(id + "/my-1");
  expect(providerIdSchema.parse(id + "/my-1")).toBe(id + "/my-1");
  for (const name of ["x/y", ".a", "x".repeat(33)]) expect(() => providerId(id, name)).toThrow();
  expect(pluginDocumentKey(id, "x".repeat(24))).toHaveLength(64);
  for (const name of ["x".repeat(25), "../other", ""]) expect(() => pluginDocumentKey(id, name)).toThrow();
});
const token = { type: "envVar", key: "credential", label: "Credential", required: true };
it("renders from a JSON field list, fills defaults and reports every invalid field", () => {
  const description = [
    token, { type: "string", key: "server", label: "Host", format: "host", required: true },
    { type: "string", key: "tag", label: "Tag", minLength: 2, maxLength: 8, pattern: "^[a-z]+$" },
    { type: "enum", key: "unit", label: "Unit", options: [{ label: "Day", value: "day" }], default: "day" },
    { type: "boolean", key: "dry", label: "Dry", default: false },
    { type: "number", key: "count", label: "Count", min: 1, max: 10, integer: true },
  ];
  const fields = parseConfigSchema(description);
  expect(JSON.parse(JSON.stringify(fields))).toEqual(description);
  expect(validateConfig(fields, { server: "EXAMPLE.org:8443", credential: "DEMO_KEY", tag: "abc" }))
    .toEqual({ server: "example.org:8443", credential: "DEMO_KEY", tag: "abc", unit: "day", dry: false });
  const bad = { tag: "7", count: 1.1, unit: "week", dry: "false", extra: 0, server: "foo/bar" };
  try { validateConfig(fields, bad); expect.fail("accepted invalid fields"); } catch (e) {
    for (const key of [...Object.keys(bad), "credential"]) expect(String(e)).toContain(key);
  }
});
it("refuses unsafe patterns, contradictory bounds, nested fields, invalid defaults and duplicate keys", () => {
  const field = { key: "tag", type: "string", label: "Tag" };
  for (const patch of [{ pattern: "^(a+)+$" }, { pattern: "a".repeat(129) }, { minLength: 4, maxLength: 2 },
    { type: "number", min: 2, max: 1 }, { type: "number", default: 1.5, integer: true }, { format: "url", default: "file:///x" },
    { type: "boolean", pattern: "x" }, { type: "array" }, { key: "__proto__" }, { key: "constructor" }, { $ref: "x" }])
    expect(() => parseConfigSchema([{ ...field, ...patch }])).toThrow();
  expect(() => parseConfigSchema([field, field])).toThrow();
  expect(() => parseConfigSchema(Array.from({ length: 65 }, (_, i) => ({ ...field, key: "key" + i })))).toThrow();
});
it("rejects reserved environment variables and credential-like input without echoing it", () => {
  for (const credential of ["STAPLE_AUTH", "Node_Options", "NODE_EXTRA_CA_CERTS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES",
    "pAtH", "9NAME", "key with spaces", "ghp_exampleOnly", "a".repeat(48)]) {
    const fields = parseConfigSchema([token]);
    expect(() => validateConfig(fields, { credential })).toThrow(/credential/);
    try { validateConfig(fields, { credential }); } catch (e) { expect(String(e)).not.toContain('"' + credential + '"'); }
    expect(() => parseConfigSchema([{ ...token, default: credential }])).toThrow();
  }
});
it("freezes nested data and bounds UTF-8 before parsing", () => {
  const parsed = parseManifest(Buffer.from(JSON.stringify(manifest)), github);
  expect(parsed).toEqual(manifest);
  expect(Object.isFrozen(parsed.contributes.commands![0]!.input)).toBe(true);
  for (const raw of ["é".repeat(131073), new Uint8Array(262145)]) {
    expect(() => parseManifest(raw, github)).toThrow(/256/);
  }
  for (const raw of [new Uint8Array([255]), "{", JSON.stringify(manifest).replace('"id":', '"id":"x.x","\\u0069d":'),
    JSON.stringify(manifest).replace('"api":{', '"api":{"__proto__":{},')]) expect(() => parseManifest(raw, github)).toThrow(StapleError);
});
it("reports all manifest problems with paths and incompatible names", () => {
  try {
    parse({ id: "core.x", unexpected: 1, capabilities: [{ name: "queue.move", reason: "move" }],
      contributes: { panels: [], events: [{ name: "ping", description: "Ping", events: ["task.unknown"] }] } });
    expect.fail("accepted invalid manifest");
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    expect(error).toMatchObject({ code: "validation" });
    const problems = (error as StapleError).detail!.problems as unknown[];
    for (const p of problems) expect(p).toMatchObject({ path: expect.any(String), code: expect.any(String), message: expect.any(String) });
    for (const name of ["id", "unexpected", "queue.move", "panels", "task.unknown"]) expect(JSON.stringify(problems)).toContain(name);
  }
});
it("rejects escaping, option-like and Windows paths and allows local executable argv only", () => {
  for (const path of ["/x", "../x", "a/../x", "a\\..\\x", "C:x", "C:/x", "\\\\host\\x", "a/.. /x", "--eval", "a\0x"])
    expect(() => parse({ entrypoint: { type: "node", path } })).toThrow();
  const entrypoint = { type: "command", command: "python", args: ["main.py"] };
  expect(() => parse({ entrypoint })).toThrow();
  expect(parseManifest(JSON.stringify({ ...manifest, entrypoint }), { source: "local" }).entrypoint).toEqual(entrypoint);
});
it("checks capabilities, platform, Node and API range together and selects the highest shared minor", () => {
  const host = { platform: "linux", nodeVersion: "22.10.0", protocolVersion: "1.4" };
  expect(checkCompatibility(parse(), host)).toEqual({ compatible: true, version: "1.4" });
  expect(checkCompatibility(parse({ api: { min: "1.1", max: "1.2" } }), host)).toEqual({ compatible: true, version: "1.2" });
  const result = checkCompatibility(parse({ api: { min: "2.0" } }), {
    ...host, platform: "win32", nodeVersion: "22.4.9", capabilities: [],
  });
  expect(result.compatible).toBe(false);
  if (!result.compatible) for (const value of ["linux", "22.5.0", "task.read", "2.0"]) expect(result.reasons.join(" ")).toContain(value);
  for (const patch of [{ api: { min: "1.4", max: "1.3" } }, { api: { min: "1.0", max: "2.0" } },
    { version: "1.0" }, { version: "1.0.0-01" }, { version: "1.01.0" }, { contributes: {} }]) expect(() => parse(patch)).toThrow();
});
it("rejects invalid host bindings, unsafe URL defaults and repeated capabilities and options", () => {
  const provider = { name: "cards", label: "Cards", itemLabel: "Card", containerKind: "board",
    containerLabel: { singular: "Board", plural: "Boards" }, config: [token], host: { field: "credential" },
    supports: { search: true, resolve: true } };
  expect(() => parse({ contributes: { providers: [provider] } })).toThrow();
  expect(() => parse({ capabilities: [...manifest.capabilities, ...manifest.capabilities] })).toThrow();
  expect(() => parse({ config: [{ type: "enum", key: "x", label: "X", options: Array(2).fill({ label: "A", value: "a" }) }] })).toThrow();
  expect(() => parse({ config: [{ ...token, default: "ghp_exampleOnly" }] })).toThrow();
  expect(() => parse({ config: [{ type: "string", key: "tag", label: "Tag", format: "url", default: "https://@example.org" }] })).toThrow();
});
it("says a newer contract needs a newer Staple before it names an unknown key", () => {
  const problems = (patch: object) => {
    try { parse(patch); } catch (e) { return ((e as StapleError).detail as { problems: { code: string; message: string }[] }).problems; }
    throw new Error("Expected a refusal.");
  };
  const newer = problems({ api: { min: "1.4" }, telemetry: {} });
  expect(newer[0]).toMatchObject({ code: "newer_api", message: expect.stringContaining("Update Staple") });
  expect(newer.map(p => p.code)).toContain("unknown_key");
  expect(problems({ manifestVersion: 2 })[0]!.code).toBe("newer_manifest");
  expect(problems({ telemetry: {} })[0]!.code).toBe("unknown_key");
});
it("refuses text that could redraw or reorder a consent prompt, and keeps ordinary scripts and emoji", () => {
  for (const bad of ["\u001b[2J", "a\nb", "a‮b", "a⁦b", "a​b", "\u009b1m", " "]) {
    expect(() => parse({ name: bad }), JSON.stringify(bad)).toThrow();
    expect(() => parse({ capabilities: [{ name: "task.read", reason: bad }] }), JSON.stringify(bad)).toThrow();
  }
  for (const good of ["Büro Tools", "工具", "👩‍💻 Tools"]) expect(parse({ name: good }).name).toBe(good);
});
it("names each wrong field in a sentence and never repeats what was typed", () => {
  const fields = parseConfigSchema([
    { key: "token", type: "envVar", label: "Token", required: true }, { key: "limit", type: "number", label: "Limit", integer: true, min: 1, max: 50 },
    { key: "site", type: "string", label: "Site", format: "host" }, { key: "mode", type: "enum", label: "Mode", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
    { key: "ref", type: "string", label: "Ticket", required: true }, { key: "on", type: "boolean", label: "On", default: true },
  ]);
  const typed = { token: "hunter2 secret", limit: 99, site: "https://x/y", mode: "c", on: "yes", extra: 1, ["bad key"]: 2 };
  const problems = fieldProblems(fields, typed);
  expect(Object.fromEntries(problems.map(p => [p.field, p.message]))).toEqual({
    extra: "is not one of the fields.", token: "must be the name of an environment variable, not the secret itself.",
    limit: "must be a whole number from 1 to 50.", site: "must be a host name, like example.com.", mode: "must be one of a, b.",
    ref: "is required.", on: "must be true or false.",
  });
  expect(describeProblems(problems)).not.toMatch(/hunter2|https:\/\/x|99|bad key/);
  expect(fieldProblems(fields, { token: "MY_TOKEN", ref: "DEMO-1" })).toEqual([]);
});
it("refuses invisible consent text while allowing joining marks within words", () => {
  for (const mark of ["\u00ad", "\u061c", "\u180e"])
    expect(() => parse({ name: "Tools" + mark })).toThrow(/visible text/);
  for (const mark of ["\u200c", "\u200d"]) {
    const word = "\u0915" + mark + "\u0937";
    expect(parse({ name: word }).name).toBe(word);
    expect(() => parse({ capabilities: [{ name: "task.read", reason: mark }] })).toThrow(/visible text/);
    expect(() => parseConfigSchema([{ ...token, label: mark }])).toThrow();
  }
});
it("fills in ordinary defaults but never a credential variable nobody named", () => {
  const fields = parseConfigSchema([{ ...token, required: false, default: "SOME_SECRET" }, { key: "limit", type: "number", label: "Limit", default: 5 }]);
  expect(validateConfig(fields, {})).toEqual({ limit: 5 });
  expect(suggestedCredentials(fields)).toEqual({ credential: "SOME_SECRET" });
  expect(() => validateConfig(parseConfigSchema([{ ...token, default: "SOME_SECRET" }]), {})).toThrow();
});

it.each(["  ", " \u00a0", "\u3164", "\u2800", "\u115f", "\u1160", "\uffa0", "\u034f", "\u00ad", "\u200d", "\u{e0100}"])(
  "rejects blank padding in labels and permission reasons (%j)", padding => {
    const text = "Details" + padding + "Will grant: none";
    expect(() => parse({ capabilities: [{ name: "task.read", reason: text }] })).toThrow();
    expect(() => parse({ name: text })).toThrow();
    expect(() => parseConfigSchema([{ ...token, label: text }])).toThrow();
  });
it("accepts the emoji people actually type and still refuses a selector with nothing to select", () => {
  for (const good of ["⚠️ Alerts", "Alerts ❤️", "👩‍💻 Tools"]) expect(parse({ name: good }).name).toBe(good);
  for (const bad of ["\ufe0f", "a\ufe0f", "\u26a0\ufe0f\ufe0f"]) expect(() => parse({ name: bad }), JSON.stringify(bad)).toThrow();
});
