import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson, membersOf } from "../src/core/flows/json-source.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { STAPLE_DEFAULT_FLOW } from "../src/core/flows/staple-default.js";
import { FlowFormatError, migrateStoredFlow, parseFlow, serializeFlow } from "../src/core/flows/stored-form.js";
import { validateFlow } from "../src/core/flows/validate.js";
import { flowVersionId } from "../src/core/flows/version-id.js";
import { buildAndReview, withStage } from "./flow-fixtures.js";

/** A flow around stages, gates and so on written by hand. */
const stored = (stages: string, more = "") => `{${more}"fields":{},"name":"F","schema":1,"stages":[${stages}]}`;
const agent = (inside: { gates?: string; outcomes?: string; fields?: string; more?: string }) =>
  `{${inside.more ?? ""}"fields":${inside.fields ?? "{}"},"gates":[${inside.gates ?? ""}],"id":"build","kind":"agent","name":"Build","outcomes":[${inside.outcomes ?? ""}]}`;

const review = (reviewers: string) => `{"fields":{"reviewers":[${reviewers}]},"gates":[],"id":"r","kind":"review","name":"R","outcomes":[]}`;

/** Bytes ordinary JSON code would change: key order, spacing, number spelling, escapes, a repeated key. */
const ODD = String.raw`{ "z": 1.0, "a":12345678901234567890, "u":"é \" } ] , \\", "z":[ ], "kind":"from-the-future", "__proto__": {"x":1e2} }`;

describe("canonical form", () => {
  it("round-trips a whole flow, positions and conditions included", () => {
    const text = serializeFlow(buildAndReview);
    expect(parseFlow(text)).toEqual(buildAndReview);
    expect(serializeFlow(parseFlow(text))).toBe(text);
  });

  it("writes sorted keys and no spacing, whatever order the flow was built in", () => {
    const shuffled = Object.fromEntries(Object.entries(buildAndReview).reverse()) as unknown as Flow;
    expect(serializeFlow(shuffled)).toBe(serializeFlow(buildAndReview));
    const spaced = JSON.stringify(JSON.parse(serializeFlow(buildAndReview)), null, 2);
    expect(serializeFlow(parseFlow(spaced))).toBe(serializeFlow(buildAndReview));
    expect(serializeFlow(withStage("finished", {}, { ...buildAndReview, stages: buildAndReview.stages.slice(-1) }))).toBe(
      '{"fields":{"escalationOwner":"sam","merge":"person","roundCap":3},"name":"Build and review","schema":1,"stages":[' +
      '{"fields":{"resolution":"done"},"gates":[],"id":"finished","kind":"end","name":"Finished","outcomes":[],"position":{"x":0,"y":0}}]}',
    );
  });

  it("names a version by the hash of its text", () => {
    const text = serializeFlow(buildAndReview);
    expect(flowVersionId(text)).toBe(`fv_${createHash("sha256").update(text).digest("hex")}`);
    expect(flowVersionId(serializeFlow(parseFlow(text)))).toBe(flowVersionId(text));
    const moved = withStage("build", { position: { x: 10, y: 0 } });
    expect(flowVersionId(serializeFlow(moved))).not.toBe(flowVersionId(text));
  });

  it("names a version by UTF-8 text as it is, wherever it is computed", () => {
    // Accents, a ligature and an emoji: Latin-1, or any Unicode normalisation, gives another id.
    const text = serializeFlow(parseFlow(stored("").replace('"F"', '"R\u00e9vision e\u0301 \ufb01 \u{1f6a6}"')));
    expect(flowVersionId(text)).toBe("fv_014681f3930041a601e360453d1cb56813082152414d43a5b0989c53aab7a77f");
  });

  it("orders keys by code unit, not by a language's rules", () => {
    const text = stored(agent({ fields: '{"B":1,"Z":1,"a":1,"b":1,"\u00e4":1}' }));
    expect(serializeFlow(parseFlow(stored(agent({ fields: '{"\u00e4":1,"b":1,"a":1,"Z":1,"B":1}' }))))).toBe(text);
  });

  it("keeps an outcome with no target yet", () => {
    const flow = parseFlow(stored(agent({ outcomes: '{"fields":{},"kind":"pass","to":null}' })));
    expect(flow.stages[0]!.outcomes).toEqual([{ kind: "pass", to: null, fields: {} }]);
  });

  it.each([
    ["text that is not JSON", "{", "stored as JSON"],
    ["a list", "[]", "JSON object"],
    ["no schema", '{"name":"F","stages":[]}', "names the schema"],
    ["no stages", '{"name":"F","schema":1}', "list of stages"],
  ])("refuses %s", (_what, text, message) => {
    expect(() => parseFlow(text)).toThrow(FlowFormatError);
    expect(() => parseFlow(text)).toThrow(message);
  });

  it("takes only a lone $raw for source text", () => {
    expect(canonicalJson({ $raw: "1.0" })).toBe("1.0");
    expect(canonicalJson({ $raw: "1.0", other: 1 })).toBe('{"$raw":"1.0","other":1}');
  });

  it("refuses to write a number JSON cannot hold", () => {
    expect(() => serializeFlow(withStage("build", { position: { x: Number.NaN, y: 0 } }))).toThrow(RangeError);
  });
});

describe("what a newer Staple wrote", () => {
  it.each([
    ["stage", ODD],
    ["stage that is not an object", "7.0"],
    ["gate", agent({ gates: ODD })],
    ["outcome", agent({ outcomes: ODD })],
    ["kind of target", agent({ outcomes: '{"fields":{},"kind":"pass","to":["a", "b"]}' })],
    ["condition", agent({ outcomes: `{"fields":{"when":[${ODD}]},"kind":"pass","to":"x"}` })],
    ["reviewer condition", review(`{"fields":{"when":[${ODD}]},"id":"r"}`)],
    ["member of a reviewer", review(`{"alarm":${ODD},"fields":{},"id":"r"}`)],
    ["entry among the reviewers", review(`{"fields":{},"id":"r"},${ODD}`)],
    ["entry among the task types", agent({ outcomes: `{"fields":{"when":[{"fields":{"kinds":["bug",${ODD}]},"kind":"kind"}]},"kind":"pass","to":"x"}` })],
    ["position out of range", `${agent({}).slice(0, -1)},"position":{"x":1e400,"y":2}}`],
    ["setting of a known stage", agent({ fields: `{"__proto__":${ODD},"instructions":"x","later":${ODD}}` })],
    ["value of a known setting", agent({ fields: `{"instructions":${ODD}}` })],
    ["shape of a known stage", agent({ gates: "" }).replace('"gates":[]', '"gates":{ "all": [] }')],
    ["member of a known stage", agent({ more: `"__proto__":${ODD},"alarm":${ODD},` })],
    ["position", agent({}).slice(0, -1) + `,"position":{"x":1, "y":2, "z":3}}`],
  ])("keeps an unknown %s byte for byte", (_what, stage) => {
    const text = stored(stage);
    expect(serializeFlow(parseFlow(text))).toBe(text);
  });

  it.each(["12345678901234567890", "3.50", '"3"'])("keeps a round cap of %s as it was written", (cap) => {
    const text = stored("").replace('"fields":{}', `"fields":{"roundCap":${cap}}`);
    expect(serializeFlow(parseFlow(text))).toBe(text);
  });

  it("keeps an unknown member of the flow and of `executes`", () => {
    const text = `{"executes":"twice","fields":{},"later":${ODD},"name":"F","schema":1,"stages":[]}`;
    expect(parseFlow(text).executes).toBeUndefined();
    expect(serializeFlow(parseFlow(text))).toBe(text);
  });

  it("gives back the exact text of 20,000 made-up flows with unknown content in every place", () => {
    let seed = 1;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const pick = (from: readonly string[]) => from[Math.floor(random() * from.length)]!;
    const space = () => pick(["", "", " ", "\n\t"]);
    const many = (make: () => string) => Array.from({ length: Math.floor(random() * 4) }, () => space() + make() + space()).join(",");
    const text = () => pick(['"a"', String.raw`"\u00e9"`, String.raw`"\"},]"`, String.raw`"\\"`, '"é"', '"kind"', '"$raw"', '"__proto__"', '"{[:,"', '""']);
    const value = (depth: number): string => (depth === 0 || random() < 0.4 ? pick([text(), "1.0", "-0", "1e400", "null", "12345678901234567890"])
      : random() < 0.5 ? `[${many(() => value(depth - 1))}]` : `{${many(() => `${text()}${space()}:${space()}${value(depth - 1)}`)}}`);
    const unknown = () => `{ "z":${value(3)}, "kind":"zz"}`;
    const known = (kind: string) => `{"fields":{"later":${value(2)}},"kind":"${kind}","zz":${value(2)}}`;
    for (let i = 0; i < 20_000; i++) {
      const when = `"when":[${unknown()},${known("label")}]`;
      const flow = `{"fields":{"later":${value(2)},"roundCap":${unknown()}},"name":"F","schema":1,"stages":[{"fields":{"instructions":${unknown()},` +
        `"reviewers":[{"fields":{"later":${value(2)},${when}},"id":"r","zz":${value(2)}}]},"gates":[${unknown()},${known("pr-linked")}],"id":"b","kind":"review","name":"B",` +
        `"outcomes":[{"fields":{${when}},"kind":"pass","to":null,"zz":${value(2)}},${unknown()}],"position":{"x":1,"y":2},"zz":${value(3)}},${unknown()}],"zz":${value(3)}}`;
      const written = serializeFlow(parseFlow(flow));
      if (written !== flow) expect(written).toBe(flow);
    }
  });

  it("survives an edit beside it, and shows its label, place and paths", () => {
    const future = String.raw`{"kind":"vote", "id":"vote","name":"Vote","position":{"x":5,"y":6},"outcomes":[{"kind":"pass","to":"build","fields":{}}],"quorum":2.50}`;
    const flow = parseFlow(stored(`${agent({})},${future}`));
    const edited = { ...flow, stages: flow.stages.map((stage) => (stage.id === "build" ? { ...stage, name: "Make" } as Stage : stage)) };
    expect(serializeFlow(edited)).toBe(stored(`${agent({}).replace('"Build"', '"Make"')},${future}`));
    expect(flow.stages[1]).toMatchObject({ unknown: true, kind: "vote", label: "Vote", id: "vote", name: "Vote", position: { x: 5, y: 6 }, outcomes: [{ to: "build" }], raw: future });
  });

  it("holds a flow of a newer schema whole and read-only", () => {
    const text = `{ "schema":2, "name":"Later","stages":[{"id":"a","kind":"agent","name":"A"}], "shape":1.0 }`;
    const flow = parseFlow(text);
    expect(flow).toMatchObject({ schema: 2, name: "Later", raw: text, stages: [{ unknown: true, id: "a", name: "A" }] });
    expect(serializeFlow(flow)).toBe(text);
    expect(validateFlow(flow, { hasReviewCategoryStatus: true })).toEqual([{ message: expect.stringContaining("newer Staple") }]);
  });
});

describe("migration", () => {
  /** Rename a member, moving everything else as its source. */
  const step = (from: number, member: string, to: string) => (text: string) =>
    canonicalJson(Object.fromEntries([...membersOf(text)!].map(([key, $raw]) =>
      key === "schema" ? [key, from + 1] : [key === member ? to : key, { $raw }])));
  const steps = { 1: step(1, "cap", "limit"), 2: step(2, "limit", "roundCap") };
  const old = `{"cap":3,"odd":${ODD},"schema":1}`;

  it("walks an older text up one schema at a time, the same way every time", () => {
    const expected = `{"odd":${ODD},"roundCap":3,"schema":3}`;
    expect(migrateStoredFlow(old, 3, steps)).toBe(expected);
    expect(migrateStoredFlow(old, 3, steps)).toBe(expected);
    expect(migrateStoredFlow(expected, 3, steps)).toBe(expected);
  });

  it("is what reading a flow does first", () => {
    const titled = '{"fields":{},"schema":1,"stages":[],"title":"F"}';
    expect(parseFlow(titled, 2, { 1: step(1, "title", "name") })).toEqual({ schema: 2, name: "F", fields: {}, stages: [] });
  });

  it("refuses a schema it has no step from, and a step that goes nowhere", () => {
    expect(() => migrateStoredFlow(old, 3, { 1: steps[1] })).toThrow("cannot read flow schema 2");
    expect(() => migrateStoredFlow(old, 2, { 1: (text) => text })).toThrow("did not reach 2");
  });
});

describe("Staple's default flow", () => {
  it("round-trips, has no problems and is marked as describing legacy work", () => {
    const text = serializeFlow(STAPLE_DEFAULT_FLOW);
    expect(parseFlow(text)).toEqual(STAPLE_DEFAULT_FLOW);
    expect(serializeFlow(parseFlow(text))).toBe(text);
    expect(validateFlow(parseFlow(text), { hasReviewCategoryStatus: false })).toEqual([]);
    expect(STAPLE_DEFAULT_FLOW.executes).toBe("legacy");
    expect(STAPLE_DEFAULT_FLOW.stages.map((stage) => stage.name)).toEqual(["Claimed", "Work", "In review", "Done", "Cancelled"]);
  });

  it("is the only flow that may say so", () => {
    const { executes: _, ...copy } = STAPLE_DEFAULT_FLOW;
    const mine = { ...copy, name: "Mine", fields: { ...copy.fields, escalationOwner: "sam" } };
    expect(validateFlow(mine, { hasReviewCategoryStatus: true })).toEqual([]);
    expect(validateFlow({ ...STAPLE_DEFAULT_FLOW, name: "Mine" }, { hasReviewCategoryStatus: true })).toMatchObject([{ field: "executes" }]);
  });
});
