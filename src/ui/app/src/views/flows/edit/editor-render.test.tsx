/** What the editor draws of a flow, from the registry: a block registered here and nowhere else is in the palette and the inspector. */
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { planPresent } from "../../../../../../core/flows/gates";
import type { Flow } from "../../../../../../core/flows/model";
import { registerFlowBlock } from "../../../../../../core/flows/registry";
import { parseFlow, serializeFlow } from "../../../../../../core/flows/stored-form";
import { validateFlow } from "../../../../../../core/flows/validate";
import { oneLine, path, stage, withStage } from "../../../../../../../test/flow-fixtures";
import { EditToolbar } from "./EditorBar";
import { Inspector } from "./Inspector";
import { StoredForm } from "./StoredForm";
import { TestResults } from "./TestResults";
import { resultFor, scopeWords, type DraftTest } from "./use-draft-test";
import type { FlowEditor } from "./use-flow-editor";

const CONTEXT = { hasReviewCategoryStatus: true, kinds: ["task", "bug"], labels: ["security"], floor: {}, offerBulkMove: true, prefix: "APP", stageIds: [] };
const editor = (flow: Flow, selection: FlowEditor["selection"] = null, more: Partial<FlowEditor> = {}): FlowEditor => ({
  id: "f", flow, published: null, version: 3, olderThan: null, clashes: [], proposers: [], kept: true, context: CONTEXT, problems: validateFlow(flow, more.context ?? CONTEXT), added: new Set(), ready: true, waits: null, unsaved: 0, busy: false, locked: false, refusal: null, question: null,
  selection, tab: "inspect", sought: 0, canUndo: false, canRedo: false, edit() {}, undo() {}, redo() {}, select() {}, openTab() {}, seekProblem() {}, update() {}, settle() {}, lock() {}, forget() {}, save: async () => null, leave() {}, askDiscard() {}, answer() {}, ...more,
});
const inspected = (flow: Flow, stage: string, outcome: number | null = null, more?: Partial<FlowEditor>) => renderToStaticMarkup(<Inspector editor={editor(flow, { stage, outcome }, more)} />);
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

const undo: (() => void)[] = [];
afterEach(() => undo.splice(0).forEach((take) => take()));

describe("a block registered later", () => {
  it("is in the palette, and its settings, gates and outcomes are in the inspector", () => {
    undo.push(
      registerFlowBlock("stage", { id: "deploy", label: "Deploy", description: "The agent ships it.", icon: "rocket", fields: [
        { key: "target", type: "select", default: "canary", label: "Ship to", options: [{ value: "canary", label: "A canary" }, { value: "all", label: "Everyone" }] },
        { key: "wait", type: "integer", default: 5, min: 1, max: 60, label: "Minutes to watch" },
        { key: "days", type: "choices", default: ["mon"], label: "Days", options: [{ value: "mon", label: "Monday" }, { value: "fri", label: "Friday" }] },
        { key: "page", type: "toggle", default: true, label: "Page someone" },
      ], gates: ["worklog-current"], outcomes: ["pass"] }),
      registerFlowBlock("gate", { id: "quiet", label: "No alarms", description: "Nothing went off.", stageKinds: ["deploy"], evaluator: planPresent, fields: [{ key: "level", type: "text", default: "", required: true, label: "Louder than" }] }),
      registerFlowBlock("outcome", { id: "rolled_back", label: "Rolled back", description: "It was taken back.", line: "back", countsRound: true, stageKinds: ["deploy"], fields: [{ key: "why", type: "text", default: "", label: "Why" }] }),
    );
    expect(words(renderToStaticMarkup(<EditToolbar editor={editor(oneLine)} />))).toContain("Agent work Check Review Person End Deploy");
    const made = stage("deploy", "ship", {}, [path("rolled_back", "build")]);
    const flow = { ...oneLine, stages: [...oneLine.stages, { ...made, gates: [...made.gates, { kind: "quiet", fields: {} }] }] };
    const shown = inspected(flow, "ship");
    for (const label of ["Ship to", "Minutes to watch", "Days", "Friday", "Page someone", "No alarms", "Louder than", "Louder than is required.", "rolled back"]) expect(words(shown), label).toContain(label);
    expect(shown).toContain('type="number"');
    expect(shown).toContain('role="switch"');
    expect(words(inspected(flow, "ship", 0))).toMatch(/It was taken back.*Counts a round.*Why/);
  });
});

describe("the gates of a stage", () => {
  const row = (markup: string, gate: string) => markup.split(`data-gate-row="${gate}"`)[1]?.split("</li>")[0] ?? "";
  it("holds the ones the registry and the workspace keep, and lets the others go", () => {
    const flow = withStage("review", { gates: ["worklog-current", "review-recorded", "findings-classified"].map((kind) => ({ kind, fields: {} })) }, oneLine);
    const shown = inspected(flow, "review", null, { context: { ...CONTEXT, floor: { review: ["findings-classified"] } } });
    for (const gate of ["worklog-current", "findings-classified"]) expect(row(shown, gate), gate).toMatch(/disabled="".*checked="".*Kept by workspace settings/);
    expect(row(shown, "review-recorded")).toContain('checked=""');
    expect(row(shown, "review-recorded")).not.toMatch(/disabled=""|Kept by/);
    // One it does not have is a press on Add gate away.
    expect(row(shown, "pr-linked")).toBe("");
  });
  it("lets one the workspace asks for and the stage lacks be given", () => {
    const shown = inspected(oneLine, "review", null, { context: { ...CONTEXT, floor: { review: ["findings-classified"] } } });
    expect(row(shown, "findings-classified")).toContain('type="checkbox"');
    expect(row(shown, "findings-classified")).not.toMatch(/checked=""|disabled=""/);
    expect(words(shown)).toContain("Review needs the gate Findings classified, which this workspace asks of every Review stage.");
  });
});

describe("what is wrong", () => {
  it("is said by the field it is wrong with", () => {
    const flow = withStage("checks", { fields: { instructions: "", command: "", suggestedAgent: "" }, outcomes: [path("pass", null), path("fail", "build")] }, oneLine);
    const shown = inspected(flow, "checks");
    expect(shown.split('data-field="command"')[1]!.split("data-field=")[0]).toMatch(/aria-invalid="true".*Command is required\./);
    expect(shown.split('data-outcome-row="0"')[1]!.split("</li>")[0]).toMatch(/aria-invalid="true".*Pass from Checks has no target\. Drag it to a stage, or choose one\./);
    expect(shown.split('data-outcome-row="1"')[1]!.split("</li>")[0]).not.toContain('aria-invalid="true"');
    expect(shown.split('data-field="instructions"')[1]!.split("data-field=")[0]).not.toContain('aria-invalid="true"');
  });
});

it("shows what a newer Staple wrote as it wrote it, with nothing to change it by", () => {
  const flow = parseFlow(serializeFlow(oneLine)
    .replace('"stages":[', '"stages":[{"kind":"vote","id":"vote","name":"Vote","fields":{"quorum":[1.0]}},')
    .replace('"gates":[{"fields":{},"kind":"worklog-current"}],"id":"build"', '"gates":[{"fields":{},"kind":"worklog-current"},{"kind":"signed","fields":{"by":1.50}}],"id":"build"'));
  const vote = inspected(flow, "vote");
  expect(words(vote)).toContain("cannot be edited here");
  expect(vote).toContain("1.0");
  expect(vote).not.toMatch(/<input|<textarea|role="combobox"/);
  const build = inspected(flow, "build");
  expect(words(build)).toContain("A newer Staple wrote this.");
  expect(build).toContain("1.50");
  expect(words(renderToStaticMarkup(<StoredForm flow={flow} />))).toContain("Staple writes it; it is not edited by hand.");
});

it("keeps a setting it does not know beside the ones it does", () => {
  const flow = parseFlow(serializeFlow(oneLine).replace('"fields":{"command":"npm test"', '"fields":{"later":{"in":[1.0]},"command":"npm test"'));
  const shown = inspected(flow, "checks");
  const later = shown.split('data-kept=""')[1]!.split("data-field=")[0]!;
  expect(later).toContain("[1.0]");
  expect(later).not.toMatch(/<input|<textarea/);
  expect(shown.split('data-field="command"')[1]).toContain('value="npm test"');
});

it("draws every field at 16px on a phone", () => {
  for (const markup of [inspected(oneLine, "review"), inspected(oneLine, "checks", 0)]) {
    const fields = [...markup.matchAll(/<(?:input(?! type="checkbox")|textarea|button[^>]*role="combobox")[^>]*class="([^"]*)"/g)].map((match) => match[1]!);
    expect(fields.length).toBeGreaterThan(3);
    for (const className of fields) expect(className).toMatch(/(^| )text-base( |$).*md:text-body/);
  }
});

describe("what a test of the draft found", () => {
  type Last = NonNullable<DraftTest["last"]>;
  const ticket = (more: Partial<Last["test"]["tickets"][number]> = {}): Last["test"]["tickets"][number] =>
    ({ ref: "APP-1", title: "Export the report", finishedAt: null, version: 1, result: "different", why: "Why.", path: [], missing: [], untested: [], because: [], currentValues: [], ...more });
  const result = (scope: Last["test"]["scope"], tickets = [ticket()], stored = serializeFlow(oneLine), testedAt = "2026-12-01T10:00:00.000Z"): Last => ({
    stored, test: { flow: { id: "f", name: "F" }, draft: { versionId: "fv_1", revision: "fr_1", savedAt: testedAt, behind: null }, testedAt, scope, capped: false, counts: { same: 0, different: 1, refused: 0, not_testable: 0 }, tickets },
  });
  const MONTH = { since: "2026-11-01T00:00:00.000Z", days: 30, tickets: null };
  const drawn = (last: Last | null, more: Partial<FlowEditor> = {}, test: Partial<DraftTest> = {}) => words(renderToStaticMarkup(
    <TestResults editor={editor(oneLine, null, more)} test={{ last, of: () => null, running: false, savedFirst: false, refusal: null, picked: null, run() {}, pick() {}, ...test }} />));

  it("names the tickets it took, and not the ones another test would", () => {
    expect([MONTH, { ...MONTH, days: 365 }, { ...MONTH, days: 12 }, { ...MONTH, days: null }, { since: null, days: null, tickets: ["APP-1"] }, { since: null, days: null, tickets: ["APP-1", "APP-2"] }].map((scope) => scopeWords(scope, new Date("2026-12-20T00:00:00.000Z"))))
      .toEqual(["last 30 days", "last year", "last 12 days", "since Nov 1", "only APP-1", "2 chosen tickets"]);
    expect(drawn(result({ since: null, days: null, tickets: ["APP-1"] }))).toContain("Tested · only APP-1");
    expect(drawn(result(MONTH))).toContain("Finished on this flow · last 30 days");
  });

  it("reads right whatever it had to read as it is now", () => {
    const asked = (...of: ("kind" | "label" | "priority")[]) => {
      const one = ticket({ currentValues: of.map((each) => ({ of: each, anyOf: ["x"], stage: { id: "build", name: "Build" } })) });
      return /Current value only: (.*?now\.)/.exec(drawn(result(MONTH, [one]), {}, { picked: one }))![1];
    };
    expect([asked("label"), asked("kind"), asked("priority", "priority"), asked("label", "priority")]).toEqual([
      "its labels were not recorded then, and are read as they are now.", "its task type was not recorded then, and is read as it is now.",
      "its priority was not recorded then, and is read as it is now.", "its labels and its priority were not recorded then, and are read as they are now.",
    ]);
  });

  it("says that a draft of an older version leaves out what came since, before a test and after", () => {
    for (const last of [null, result(MONTH)]) {
      expect(drawn(last, { olderThan: { base: "fv_0" } })).toContain("This draft starts from an older version, so a test of it leaves out what v3 changed. Update the draft first.");
      expect(drawn(last)).not.toContain("older version");
    }
  });

  it("shows the result of the text the draft is, before a newer one of another", () => {
    const [mine, newer] = [result(MONTH), result(MONTH, [], "other", "2026-12-02T10:00:00.000Z")];
    const again = result(MONTH, [], mine.stored, "2026-12-01T11:00:00.000Z");
    expect(resultFor([newer, mine], mine.stored)).toBe(mine);
    expect(resultFor([newer, mine, again], mine.stored)).toBe(again);
    expect(resultFor([mine, newer], "neither")).toBe(newer);
    expect(resultFor([], mine.stored)).toBeNull();
  });
});
