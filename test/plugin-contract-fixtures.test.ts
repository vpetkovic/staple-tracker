import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { z } from "zod/v4";
import { checkCompatibility } from "../src/core/plugins/compatibility.js";
import { configSchema } from "../src/core/plugins/config-schema.js";
import { publicEventSchema } from "../src/core/plugins/events.js";
import { manifestSchema, parseManifest } from "../src/core/plugins/manifest.js";
import { decodeLine, messageSchema, type RpcMethod } from "../src/core/plugins/protocol.js";

const dir = "examples/plugins/protocol/";
const read = (name: string) => readFileSync(dir + name, "utf8");
const schemas = { manifest: manifestSchema, config: configSchema, events: publicEventSchema, messages: messageSchema };
interface Fixture { name: string; input: unknown; expect: boolean }
interface Schema {
  $ref?: string; $defs?: Record<string, Schema>; type?: string; const?: unknown; enum?: unknown[]; anyOf?: Schema[];
  properties?: Record<string, Schema>; required?: string[]; additionalProperties?: Schema | false; propertyNames?: Schema;
  items?: Schema; minItems?: number; maxItems?: number; minLength?: number; maxLength?: number; pattern?: string;
  minimum?: number; maximum?: number; exclusiveMinimum?: number; format?: string;
}

// Independent interpreter for the structural subset in the four published schemas.
function matches(root: Schema, value: unknown, s = root): boolean {
  const check = (sub: Schema, data: unknown) => matches(root, data, sub);
  if (s.$ref) return check(root.$defs![s.$ref.split("/").at(-1)!]!, value);
  if (s.anyOf) return s.anyOf.some(option => check(option, value));
  if ("const" in s && s.const !== value || s.enum && !s.enum.includes(value)) return false;
  if (value === null) return s.type === "null";
  if (Array.isArray(value)) return s.type === "array" && value.length >= (s.minItems ?? 0)
    && value.length <= (s.maxItems ?? Infinity) && value.every(item => check(s.items!, item));
  if (typeof value === "object") return s.type === "object" && (s.required ?? []).every(k => Object.hasOwn(value, k))
    && Object.entries(value).every(([key, data]) => {
      if (s.propertyNames && !check(s.propertyNames, key)) return false;
      const spec = s.properties && Object.hasOwn(s.properties, key) ? s.properties[key] : s.additionalProperties;
      return spec !== false && (!spec || check(spec, data));
    });
  if (typeof value === "number") return (s.type === "number" || s.type === "integer" && Number.isInteger(value))
    && value >= (s.minimum ?? -Infinity) && value <= (s.maximum ?? Infinity) && value > (s.exclusiveMinimum ?? -Infinity);
  if (typeof value === "string") return s.type === "string" && [...value].length >= (s.minLength ?? 0)
    && [...value].length <= (s.maxLength ?? Infinity) && (!s.pattern || new RegExp(s.pattern).test(value))
    && (s.format !== "date-time" || Number.isFinite(Date.parse(value)));
  return typeof value === s.type;
}

it("runs every fixture file", () => {
  expect(readdirSync(dir + "fixtures").sort()).toEqual([...Object.keys(schemas), "preflight"].map(s => s + ".json").sort());
});
for (const [name, validator] of Object.entries(schemas)) {
  it("checks the published " + name + " schema and independent structural cases", () => {
    const schema = JSON.parse(read(name + ".schema.json"));
    expect(schema).toEqual(z.toJSONSchema(validator, { reused: "ref" }));
    const cases: Fixture[] = JSON.parse(read("fixtures/" + name + ".json"));
    expect(new Set(cases.map(c => c.expect))).toEqual(new Set([true, false]));
    for (const c of cases) {
      expect(matches(schema, c.input), c.name).toBe(c.expect);
      expect(validator.safeParse(c.input).success, c.name).toBe(c.expect);
      if (name === "manifest" || name === "messages") {
        const parse = () => name === "manifest" ? parseManifest(JSON.stringify(c.input), { source: "github" }) : decodeLine(JSON.stringify(c.input));
        if (c.expect) expect(parse(), c.name).toEqual(c.input);
        else expect(parse, c.name).toThrow();
      }
    }
  });
}
it("runs source, collision, malformed and version cases through preflight", () => {
  const cases: Fixture[] = JSON.parse(read("fixtures/preflight.json"));
  expect(cases.length).toBeGreaterThan(0);
  for (const c of cases) {
    const input = typeof c.input === "string" ? c.input : JSON.stringify(c.input);
    let accepted = false;
    try {
      accepted = checkCompatibility(parseManifest(input, { source: "github" }), { platform: "linux", nodeVersion: "22.5.0" }).compatible;
    } catch (e) { expect(e).toMatchObject({ code: "validation" }); }
    expect(accepted, c.name).toBe(c.expect);
  }
});
it("plays a complete session with a nested host call and correlated responses", () => {
  const pending = new Map<string | number, RpcMethod>();
  const calls: string[] = [];
  const schema = JSON.parse(read("messages.schema.json"));
  for (const line of read("session.jsonl").trim().split("\n")) {
    expect(matches(schema, JSON.parse(line))).toBe(true);
    const message = decodeLine(line);
    if ("method" in message) {
      if (message.method === "$/cancel") throw new Error("Unexpected cancellation.");
      pending.set(message.id, message.method);
      calls.push(message.method);
    } else {
      const method = pending.get(message.id!);
      expect(method).toBeDefined();
      expect(decodeLine(line, method)).toHaveProperty("result");
      pending.delete(message.id!);
    }
  }
  expect(calls).toEqual(["initialize", "command.run", "task.read", "shutdown"]);
  expect(pending.size).toBe(0);
});
