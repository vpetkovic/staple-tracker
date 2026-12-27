/**
 * What a draft would have done with finished tickets (`core/flow-replay.ts`, `core/flow-test.ts`): the
 * tickets are walked through the real outcomes first, so what is replayed is what those keep.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { StatementSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { allowRound, recordOutcome, type OutcomeInput, type OutcomeRecorder } from "../src/core/flow-outcomes.js";
import type { ReplayStep } from "../src/core/flow-replay.js";
import { lastTests, readingOnly, TESTED_MAX, type FlowTest, type TestedTicket } from "../src/core/flow-test.js";
import type { Flow, GateBlock, Stage } from "../src/core/flows/model.js";
import { flowBlocks } from "../src/core/flows/registry.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { sessionStamp, type StampSource } from "../src/core/session-identity.js";
import { WorkspaceStore } from "../src/core/store.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { buildAndReview, label, path, reviewer, stage, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const claude = (id: string): StampSource => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: `${id}-program` });
const BOT: OutcomeRecorder = { actor: "bot", stamp: () => sessionStamp(claude("builder")) };

let home: string;
let store: WorkspaceStore;
let flow: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-replay-"));
  vi.stubEnv("STAPLE_HOME", home);
  const db = openDb(join(home, "workspace.db"));
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
});
afterEach(() => {
  store.db.close();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
const revision = () => (readFlows(store, { action: "show", flow }) as { revision: string }).revision;
function publish(text: Flow): void {
  flow = write("duplicate", { flow: "staple-default" }).flow.id;
  draft(text);
  write("publish", { flow, note: "First", baseRevision: revision(), scope: "workspace", replace: true });
}
const draft = (text: Flow) => write("draft", { flow, stored: serializeFlow(text), baseRevision: revision() });

function claimed(title: string, input: Partial<Parameters<WorkspaceStore["createIssue"]>[0]> = {}): string {
  const { id } = store.createIssue({ title, allowDuplicate: true, ...input });
  store.checkoutIssue(id, "bot", undefined, { stamp: () => sessionStamp(claude("builder")) });
  writeCheckpoint(store, id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
  return id;
}
const say = (id: string, outcome: string, by: OutcomeRecorder = BOT, input: Partial<OutcomeInput> = {}) => recordOutcome(store, id, { outcome, ...input }, by);
/** Built, checked, approved. */
async function finished(title: string, input?: Parameters<typeof claimed>[1], before: (id: string) => void = () => {}): Promise<string> {
  const id = claimed(title, input);
  before(id);
  await say(id, "done");
  await say(id, "pass");
  await say(id, "pass", SAM);
  return id;
}
const without = (id: string, text: Flow = buildAndReview): Flow => ({ ...text, stages: text.stages.filter((each) => each.id !== id) });
/** Build and then a review, which sends it on or back. */
const reviewed: Flow = without("checks", withStage("build", { outcomes: [path("pass", "security", { name: "done" })] }, withStage("security", { outcomes: [path("pass", "approval"), path("changes", "build")] })));
const critic = (id: string, verdict: "pass" | "changes", name = "Reviewer") => recordReview(store, id, { verdict, reviewer: name, findings: 0 }, "critic", claude("critic"));
const reclaim = (id: string) => writeCheckpoint(store, id, { done: "again", next: "ship it", filesTouched: "a.ts" }, "bot");

const test = (scope: Record<string, unknown> = {}) => readFlows(store, { action: "test", flow, ...scope }) as FlowTest;
const only = (scope?: Record<string, unknown>): TestedTicket => {
  const { tickets } = test(scope);
  expect(tickets).toHaveLength(1);
  return tickets[0]!;
};
/** The stages in order, one it never came to in brackets. */
const way = (steps: readonly ReplayStep[]) => [...steps.map(({ stage: at, recorded }) => (recorded ? at.name : `(${at.name})`)), steps.at(-1)!.to?.name ?? "stays"].join(" ");
const gate = (kind: string): GateBlock => ({ kind, fields: {} });
const withGates = (id: string, gates: readonly string[], text: Flow = buildAndReview): Flow => withStage(id, { gates: gates.map(gate) }, text);

describe("the same path", () => {
  it("is every ticket's when the draft only says things in other words", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(withStage("build", { name: "Make", fields: { instructions: "Other words." } }));
    const { counts, tickets } = test();
    expect(counts).toEqual({ same: 1, different: 0, refused: 0, not_testable: 0 });
    expect(tickets[0]).toMatchObject({ title: "Export the report", result: "same", why: null, version: 1, missing: [], untested: [], currentValues: [] });
    expect(way(tickets[0]!.path)).toBe("Make Checks Approval Finished");
  });

  it("is what a round sent back and one a person added at the cap still walk", async () => {
    publish({ ...reviewed, fields: { ...reviewed.fields, roundCap: 1 } });
    const id = claimed("Export the report");
    await say(id, "done");
    critic(id, "changes");
    await say(id, "changes");
    allowRound(store, id, SAM as OutcomeRecorder);
    store.checkoutIssue(id, "bot");
    reclaim(id);
    await say(id, "done");
    critic(id, "pass");
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft({ ...withStage("build", { name: "Make" }, reviewed), fields: { ...reviewed.fields, roundCap: 1 } });
    const same = only();
    expect([same.result, same.why, way(same.path)]).toEqual(["same", null, "Make Security Security Make Security Approval Finished"]);
    // One more to begin with, and it never waits.
    draft({ ...reviewed, fields: { ...reviewed.fields, roundCap: 2 } });
    const freed = only();
    expect([freed.result, freed.why, way(freed.path)]).toEqual(["different", "The draft allows 2 rounds, so changes from Security in round 1 goes to Build without reaching the cap.", "Build Security Build Security Approval Finished"]);
  });
});

describe("a different route", () => {
  const split = withStage("checks", { outcomes: [path("pass", "security", { when: [label("security")] }), path("pass", "approval"), path("fail", "build")] });

  it("follows a condition the ticket met, through the stage it never came to, and back on its own way", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    await finished("Rate-limit the links", { labels: ["ui"] });
    draft(withGates("security", ["worklog-current", "independent-review"], withStage("checks", { outcomes: [path("pass", "security", { when: [label("ui")] }), path("pass", "approval"), path("fail", "build")] })));
    const { counts, tickets } = test();
    expect(counts).toMatchObject({ different: 1, same: 1 });
    expect(tickets[0]).toMatchObject({ title: "Rate-limit the links", result: "different", because: ["ui"], why: "It carried the label ui, so pass from Checks goes to Security.", currentValues: [] });
    expect(way(tickets[0]!.path)).toBe("Build Checks (Security) Approval Finished");
    // Nothing says it would have passed there, and each thing that would have held it is named.
    expect(tickets[0]!.untested.map(({ gate: id, stage: at, message }) => [id, at.name, message])).toEqual(["worklog-current", "independent-review", "reviewers-pass"].map((id) =>
      [id, "Security", "It never came to Security on its own way, so whether Worklog current, Independent review and A pass from every reviewer were met there cannot be told."]));
  });

  it("asks a condition of what the ticket was then, whatever it is now, and says so where only that is known", async () => {
    publish(buildAndReview);
    const id = await finished("Rate-limit the links");
    store.updateIssue(id, { labels: ["security"] }, "sam");
    draft(split);
    expect(only()).toMatchObject({ result: "same", currentValues: [] });
    store.db.prepare("UPDATE flow_stage_entries SET detail = json_remove(detail, '$.ticket') WHERE kind = 'outcome'").run();
    expect(only()).toMatchObject({ result: "different", why: "It carries the label security now, so done from Build goes to Security.", because: ["security"], currentValues: [{ stage: { id: "build" }, of: "label", anyOf: ["security"] }] });
  });

  it("goes past a stage the draft does not have, and starts where the draft starts", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(without("checks", withStage("build", { outcomes: [path("pass", "approval", { name: "done" })] })));
    const shorter = only();
    expect([shorter.result, shorter.why, way(shorter.path)]).toEqual(["different", "Checks is not in the draft, so done from Build goes to Approval.", "Build Approval Finished"]);
    const reproduce = stage("agent", "reproduce", {}, [path("pass", "build")]);
    draft({ ...buildAndReview, stages: [{ ...(buildAndReview.stages[0] as Stage), outcomes: [path("pass", "reproduce")] }, reproduce, ...buildAndReview.stages.slice(1)] });
    const longer = only();
    expect([longer.result, longer.why, way(longer.path)]).toEqual(["different", "In the draft a ticket starts at Reproduce, not at Build.", "(Reproduce) Build Checks Approval Finished"]);
  });

  it("is a lower cap's, which waits on whoever the draft names", async () => {
    publish(reviewed);
    const id = claimed("Export the report");
    await say(id, "done");
    critic(id, "changes");
    await say(id, "changes");
    await say(id, "done");
    critic(id, "pass");
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft({ ...reviewed, fields: { ...reviewed.fields, roundCap: 1 } });
    const waits = only();
    expect([waits.result, waits.why, way(waits.path)]).toEqual(["different", "The draft allows 1 round, so changes from Security in round 1 waits on sam.", "Build Security stays"]);
  });

  it("is one the published version refused and the draft lets through", async () => {
    publish(withGates("security", ["worklog-current", "findings-classified"], reviewed));
    const id = claimed("Export the report");
    await say(id, "done");
    const { id: found } = recordReview(store, id, { verdict: "pass", reviewer: "Reviewer", findings: 1 }, "critic", claude("critic"));
    await expect(say(id, "pass")).rejects.toThrow(/findings-classified/);
    await say(id, "changes");
    await say(id, "done");
    recordReview(store, id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "critic", claude("critic"));
    recordFinding(store, id, { review: found, number: 1, disposition: "note-only" }, "critic", claude("critic"));
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft(withGates("security", ["worklog-current"], reviewed));
    const sooner = only();
    expect([sooner.result, sooner.why]).toEqual(["different", "The draft lets pass through at Security in round 1, where it was refused."]);
    expect(way(sooner.path)).toBe("Build Security Approval Finished");
  });
});

describe("a refusal", () => {
  it("names each gate that was not met by what was written by then, and stops there", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    await finished("Rotate the token", {}, (id) => {
      store.putDocument(id, "plan", "# Plan", { author: "bot" });
      setTicketBranch(store, id, { branch: "feature/rotate" }, "bot");
    });
    // Written once it was finished, which is too late.
    const late = await finished("Retry the push");
    store.putDocument(late, "plan", "# Plan", { author: "bot" });
    setTicketBranch(store, late, { branch: "feature/retry" }, "bot");
    draft(withGates("build", ["worklog-current", "plan-present", "branch-set"]));
    const { counts, tickets } = test();
    expect(counts).toEqual({ refused: 2, same: 1, different: 0, not_testable: 0 });
    expect(tickets.map(({ title, result }) => [title, result])).toEqual([["Retry the push", "refused"], ["Export the report", "refused"], ["Rotate the token", "same"]]);
    for (const refused of tickets.slice(0, 2)) {
      expect(refused.why).toBe(`At Build, round 1: Plan document and Branch recorded were missing. ${refused.ref} has no plan document.`);
      expect(refused.missing.map(({ gate: id, stage: at, round }) => [id, at.name, round])).toEqual([["plan-present", "Build", 1], ["branch-set", "Build", 1]]);
      expect(way(refused.path)).toBe("Build stays");
    }
  });

  it("holds a ticket to the gates the workspace asks for, which the draft does not have", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(withStage("build", { name: "Make" }));
    expect(only().result).toBe("same");
    store.setSetting("flows.floor", { agent: ["plan-present"] }, "sam", SAM.person!);
    expect(only()).toMatchObject({ result: "refused", missing: [{ gate: "plan-present", stage: { name: "Make" } }] });
  });

  it("takes a plan that was blank by then for none, and a branch a comment named later for no branch", async () => {
    publish(buildAndReview);
    await finished("Blanked", {}, (id) => {
      store.putDocument(id, "plan", "# Plan", { author: "bot" });
      store.putDocument(id, "plan", " \n", { author: "bot" });
      store.addComment(id, "Branch pointer: branch feature/export, base 3f2a1bc.", "bot", "agent");
    });
    const late = await finished("Named later", {}, (id) => store.putDocument(id, "plan", "# Plan", { author: "bot" }));
    store.addComment(late, "Branch pointer: branch feature/late, base 3f2a1bc.", "bot", "agent");
    draft(withGates("build", ["worklog-current", "plan-present", "branch-set"]));
    expect(test().tickets.map(({ title, missing }) => [title, missing.map(({ gate: id }) => id)])).toEqual([["Named later", ["branch-set"]], ["Blanked", ["plan-present"]]]);
  });

  it("reads the branch from any gate that was judged by it then, where nothing else can say", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(withGates("build", ["worklog-current", "branch-set"]));
    // A device that syncs cannot go by its own events.
    store.db.prepare("INSERT INTO sync_state (id, last_sync_at) VALUES (1, '2026-01-01T00:00:00.000Z') ON CONFLICT (id) DO UPDATE SET last_sync_at = excluded.last_sync_at").run();
    expect(only().result).toBe("not_testable");
    const judgedBy = (branch: string | null) => store.db.prepare(`UPDATE flow_stage_entries SET gates = json_insert((SELECT json_group_array(json(value)) FROM json_each(gates) WHERE json_extract(value, '$.gate') <> 'pr-linked'), '$[#]', json(?)) WHERE stage = 'build' AND kind = 'outcome'`)
      .run(JSON.stringify({ gate: "pr-linked", state: "missing", message: "None", facts: { branch, pr: null, key: null, unread: [] } }));
    judgedBy("feature/export");
    expect(only().result).toBe("same");
    judgedBy(null);
    expect(only()).toMatchObject({ result: "refused", missing: [{ gate: "branch-set" }] });
  });

  it("takes a plan that was retracted by then for none", async () => {
    publish(buildAndReview);
    store.setSetting("labs.retraction", true, "sam", SAM.person!);
    await finished("Taken back", {}, (id) => {
      store.putDocument(id, "plan", "# Plan", { author: "bot" });
      store.retractDocument(id, "plan", { reason: "wrong" }, "bot");
    });
    await finished("Kept", {}, (id) => store.putDocument(id, "plan", "# Plan", { author: "bot" }));
    draft(withGates("build", ["worklog-current", "plan-present"]));
    expect(test().tickets.map(({ title, missing }) => [title, missing.map(({ gate: id }) => id)])).toEqual([["Taken back", ["plan-present"]], ["Kept", []]]);
  });

  it("is one of a gate that could not be verified, and of a history that was not whole as it was judged", async () => {
    publish(withStage("security", { fields: { reviewers: [reviewer("reviewer", { independence: "none" })] } }, withGates("security", ["worklog-current", "independent-review"], reviewed)));
    const id = claimed("Export the report");
    await say(id, "done");
    recordReview(store, id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "critic", { env: {}, process: null });
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft(withGates("security", ["worklog-current", "independent-review"], reviewed));
    expect(only()).toMatchObject({ result: "refused", why: "At Security, round 1: Independent review was not met. Nothing shows that the review by Reviewer comes from another session than the work.", missing: [{ gate: "independent-review" }] });
    draft(withStage("security", { fields: { reviewers: [reviewer("reviewer", { independence: "none" })] }, name: "Look" }, withGates("security", ["worklog-current", "independent-review"], reviewed)));
    expect(only().result).toBe("same");
    store.db.prepare(`UPDATE flow_stage_entries SET gates = (SELECT json_group_array(CASE WHEN json_extract(value, '$.gate') = 'independent-review' THEN json_set(json(value), '$.facts.synced', json('false')) ELSE json(value) END) FROM json_each(gates)) WHERE gates IS NOT NULL`).run();
    expect(only()).toMatchObject({ result: "refused", missing: [{ gate: "independent-review", message: expect.stringMatching(/^Not all of APP-\d+'s history has synced/) }] });
  });

  it("judges a check by the command the draft asks for, from what was run then", async () => {
    publish(withGates("checks", ["worklog-current", "check-evidence"]));
    const id = claimed("Export the report");
    await say(id, "done");
    recordEvidence(store, id, { command: "npm test", exitCode: 0, summary: "It ran" }, "bot", claude("builder"));
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft(withStage("checks", { fields: { command: "npm  test" } }, withGates("checks", ["worklog-current", "check-evidence"])));
    expect(only().result).toBe("same");
    draft(withStage("checks", { fields: { command: "npm run e2e" } }, withGates("checks", ["worklog-current", "check-evidence"])));
    expect(only()).toMatchObject({ result: "refused", why: 'At Checks, round 1: Check output recorded was missing. No run of "npm run e2e" is recorded at Checks in this round.' });
  });

  it("asks for a review by each reviewer the draft names, as far from the work as it says", async () => {
    publish(withGates("security", ["worklog-current", "independent-review"], reviewed));
    const id = claimed("Export the report");
    await say(id, "done");
    critic(id, "pass");
    await say(id, "pass");
    await say(id, "pass", SAM);
    const asking = (...reviewers: ReturnType<typeof reviewer>[]) => withStage("security", { fields: { reviewers } }, withGates("security", ["worklog-current", "independent-review"], reviewed));
    draft(asking(reviewer("reviewer")));
    expect(only().result).toBe("same");
    draft(asking(reviewer("reviewer", { independence: "provider" })));
    expect(only()).toMatchObject({ result: "refused", why: "At Security, round 1: Independent review was missing. The review by Reviewer comes from the provider that did the work." });
    draft(asking(reviewer("reviewer"), reviewer("second")));
    expect(only().missing.map(({ gate: id, label: name }) => [id, name])).toEqual([["independent-review", "Independent review"], ["reviewers-pass", "A pass from every reviewer"]]);
  });

  it("is of an outcome the draft no longer has, and of one no path of it takes", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(withStage("checks", { outcomes: [path("fail", "build")] }));
    expect(only()).toMatchObject({ result: "refused", why: "Checks has no outcome pass in the draft.", missing: [] });
    draft(withStage("checks", { outcomes: [path("pass", "approval", { when: [label("ui")] })] }));
    expect(only()).toMatchObject({ result: "refused", why: "No pass path out of Checks takes a ticket like it in the draft." });
    // Called something else, it is the same outcome.
    draft(withStage("checks", { outcomes: [path("pass", "approval", { name: "green" }), path("fail", "build")] }));
    expect(only().result).toBe("same");
  });

  it("does not hold an outcome that says the work is not done to more than the mandatory gates", async () => {
    publish(buildAndReview);
    const id = claimed("Export the report");
    await say(id, "done");
    await say(id, "fail");
    await say(id, "done");
    recordEvidence(store, id, { command: "npm test", exitCode: 0, summary: "It ran" }, "bot", claude("builder"));
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft(withGates("checks", ["worklog-current", "check-evidence"]));
    expect(only().result).toBe("same");
  });
});

describe("not testable", () => {
  /** What no record can answer once the outcome did not keep it. */
  const KEPT_ONLY = ["worklog-current", "independent-review", "findings-classified", "pr-linked", "checks-passing", "criteria-marked", "sources-current", "verified-current", "checkpoints-met"];
  /** What a dated record answers too. */
  const RECORDED = ["branch-set", "plan-present", "check-evidence", "review-recorded", "person-decision"];

  it("knows every gate there is", () => {
    expect([...KEPT_ONLY, ...RECORDED].sort()).toEqual(flowBlocks("gate").map(({ id }) => id).sort());
  });

  const throughReview = async () => {
    publish(reviewed);
    const id = claimed("Export the report");
    await say(id, "done");
    critic(id, "pass");
    await say(id, "pass");
    await say(id, "pass", SAM);
    return id;
  };

  it.each(KEPT_ONLY)("is %s where the outcome did not keep it, with the reason", async (kind) => {
    await throughReview();
    store.db.prepare("UPDATE flow_stage_entries SET gates = (SELECT json_group_array(json(value)) FROM json_each(gates) WHERE json_extract(value, '$.gate') <> ?) WHERE gates IS NOT NULL").run(kind);
    draft(withGates("security", [...new Set(["worklog-current", kind])], reviewed));
    const { result, why, untested, missing } = only();
    expect([result, missing]).toEqual(["not_testable", []]);
    const own = untested.find((each) => each.gate === kind && each.stage.id === "security")!;
    expect(own.message).toBe(`${own.label} was not judged as it left Security, and nothing recorded says whether it was met then.`);
    expect(why).toMatch(/not judged/);
  });

  it.each([...KEPT_ONLY, ...RECORDED])("is %s at a stage worked before anything was kept of one", async (kind) => {
    await throughReview();
    store.db.prepare("UPDATE flow_stage_entries SET gates = NULL, conditions = NULL, review_ids = NULL, evidence_ids = NULL").run();
    const id = kind === "person-decision" ? "approval" : "security";
    draft(withGates(id, [kind], reviewed));
    const { result, untested } = only();
    expect(result).toBe("not_testable");
    expect(untested.find((each) => each.gate === kind && each.stage.id === id)!.message).toMatch(/^Nothing was kept of what held as it left .*, so whether .* was met cannot be told\.$/);
  });

  it("is a ticket from before the flow, from another one, or closed past it", async () => {
    const before = store.createIssue({ title: "Before", status: "done" });
    publish(buildAndReview);
    const past = claimed("Past it");
    store.updateIssue(past, { status: "done" }, "sam");
    draft(withStage("build", { name: "Make" }));
    expect(only()).toMatchObject({ title: "Past it", result: "not_testable", why: "It was closed past its flow at Build, so no outcome was recorded for it there." });
    expect(only({ tickets: [before.identifier] })).toMatchObject({ result: "not_testable", why: "It was finished with no flow on it, so no outcome was recorded for it.", version: null });
    const mine = flow;
    publish({ ...buildAndReview, name: "Another" });
    const elsewhere = store.getIssue(await finished("Elsewhere"));
    flow = mine;
    expect(only({ tickets: [elsewhere.identifier] })).toMatchObject({ result: "not_testable", why: "It was worked on another flow, whose stages are not this one's." });
  });

  it("is a ticket closed past its flow at a later stage, from there on, whichever way it was going", async () => {
    publish(buildAndReview);
    for (const [title, status] of [["Closed at Checks", "done"], ["Cancelled at Checks", "cancelled"]] as const) {
      const id = claimed(title);
      await say(id, "done");
      store.updateIssue(id, { status }, "sam");
    }
    const reason = "It was closed past its flow at Checks, so no outcome was recorded for it there.";
    draft(withStage("build", { name: "Make" }));
    for (const ticket of test().tickets) expect([ticket.result, ticket.why, way(ticket.path)]).toEqual(["not_testable", reason, "Make Checks"]);
    // Sent another way, it is still not walked on to an end nobody took it to.
    draft(withStage("build", { outcomes: [path("pass", "security", { name: "done" })] }));
    for (const ticket of test().tickets) {
      expect([ticket.result, way(ticket.path)]).toEqual(["different", "Build Security"]);
      expect(ticket.untested.map(({ message }) => message)).toEqual([reason]);
    }
  });

  describe("is a stage or a gate this build cannot read whole", () => {
    /** The draft as another device's newer Staple would have written it. */
    const rewrite = (change: (stages: any[]) => void, text: Flow = buildAndReview) => {
      const json = JSON.parse(serializeFlow(text));
      change(json.stages);
      const held = JSON.parse((store.db.prepare("SELECT draft FROM flows WHERE id = ?").get(flow) as { draft: string }).draft);
      store.db.prepare("UPDATE flows SET draft = ? WHERE id = ?").run(JSON.stringify({ ...held, stored: JSON.stringify(json) }), flow);
    };
    const stageIn = (stages: any[], id: string) => stages.find((each) => each.id === id);
    const UNREAD = (name: string) => `This Staple cannot read all that ${name} asks for. Update Staple.`;

    it.each<[string, (stages: any[]) => void, string]>([
      ["a setting of a gate", (stages) => { stageIn(stages, "build").gates[0].fields = { ...stageIn(stages, "build").gates[0].fields, strict: true }; }, "This Staple does not know the gate worklog-current as the flow has it. Update Staple."],
      ["a member of a gate", (stages) => { stageIn(stages, "build").gates[0].strict = true; }, "This Staple does not know the gate worklog-current as the flow has it. Update Staple."],
      ["a setting of a stage", (stages) => { stageIn(stages, "build").fields.newThing = "yes"; }, UNREAD("Build")],
      ["a member of a stage", (stages) => { stageIn(stages, "build").newThing = "yes"; }, UNREAD("Build")],
      ["a setting of another type", (stages) => { stageIn(stages, "build").fields.instructions = 5; }, UNREAD("Build")],
    ])("%s", async (_, change, reason) => {
      publish(buildAndReview);
      await finished("Export the report");
      draft(withStage("checks", { name: "Check it" }));
      rewrite(change);
      const { result, why, untested } = only();
      expect([result, why, untested.length]).toEqual(["not_testable", reason, 1]);
    });

    it("a member of a reviewer, but not for an outcome that sends the work back", async () => {
      publish(reviewed);
      const id = claimed("Export the report");
      await say(id, "done");
      critic(id, "changes");
      await say(id, "changes");
      await say(id, "done");
      critic(id, "pass");
      await say(id, "pass");
      await say(id, "pass", SAM);
      draft(withStage("build", { name: "Make" }, reviewed));
      rewrite((stages) => { stageIn(stages, "security").fields.reviewers[0].newThing = "yes"; }, reviewed);
      const { result, untested } = only();
      // The round that was sent back was held to none of it, as it would have been.
      expect([result, untested.map(({ message, round }) => [message, round])]).toEqual(["not_testable", [[UNREAD("Security"), 2]]]);
    });

    it("a kind of stage, which is where its way ends", async () => {
      publish(buildAndReview);
      await finished("Export the report");
      draft(withStage("checks", { name: "Check it" }));
      rewrite((stages) => { stageIn(stages, "checks").kind = "wait-for-rain"; });
      const { result, why, path: steps } = only();
      expect([result, why, way(steps)]).toEqual(["not_testable", "This Staple cannot read all that Checks asks for. Update Staple.", "Build Checks"]);
    });

    it("a condition, which leaves where an outcome leads untold", async () => {
      publish(buildAndReview);
      await finished("Export the report");
      draft(withStage("checks", { outcomes: [path("pass", "security", { when: [label("ui")] }), path("pass", "approval"), path("fail", "build")] }));
      rewrite((stages) => { stageIn(stages, "checks").outcomes[0].fields.when[0].kind = "moon-phase"; }, withStage("checks", { outcomes: [path("pass", "security", { when: [label("ui")] }), path("pass", "approval"), path("fail", "build")] }));
      const { result, why, path: steps } = only();
      expect([result, why, way(steps)]).toEqual(["not_testable", "Where pass leads from Checks in the draft cannot be told.", "Build Checks"]);
    });
  });

  it("is a ticket some of whose history has not come to this computer", async () => {
    publish(buildAndReview);
    const id = await finished("Export the report");
    draft(withStage("build", { name: "Make" }));
    store.db.prepare("DELETE FROM flow_stage_entries WHERE issue_id = ? AND to_stage = 'finished'").run(id);
    expect(only()).toMatchObject({ result: "not_testable", why: "Not all of its history has synced to this computer.", path: [] });
  });

  it("is the part of a ticket's work that was done before a person put it on the flow", async () => {
    const id = store.createIssue({ title: "Begun before" }).id;
    store.checkoutIssue(id, "bot");
    publish(buildAndReview);
    write("move", { flow, version: "current", moves: [{ ref: store.getIssue(id).identifier, stage: "checks", stateVersion: 0 }] });
    reclaim(id);
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft(withStage("build", { name: "Make" }));
    const joined = only();
    expect(joined).toMatchObject({ result: "not_testable", why: "Its work began before it came onto this flow at Checks, so nothing was recorded of the stages before that." });
    expect(way(joined.path)).toBe("Checks Approval Finished");
  });

  it("is what a ticket did on another flow before a person moved it to this one", async () => {
    publish({ ...buildAndReview, name: "Another" });
    const id = claimed("Moved over");
    await say(id, "done");
    publish(buildAndReview);
    write("move", { flow, version: "current", moves: [{ ref: store.getIssue(id).identifier, stateVersion: 2 }] });
    await say(id, "pass");
    await say(id, "pass", SAM);
    draft(withStage("build", { name: "Make" }));
    const joined = only();
    expect([joined.result, way(joined.path)]).toEqual(["not_testable", "Checks Approval Finished"]);
    expect(joined.why).toMatch(/^Its work began before it came onto this flow at Checks/);
  });

  it("is said beside a different route, which it does not hide", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(without("checks", withGates("build", ["worklog-current", "checks-passing"], withStage("build", { outcomes: [path("pass", "approval", { name: "done" })] }))));
    expect(only()).toMatchObject({ result: "different", untested: [{ gate: "checks-passing", stage: { name: "Build" } }] });
  });

  it("is a ticket a person moved to a stage the draft does not have", async () => {
    publish(buildAndReview);
    const id = claimed("Export the report");
    const make = { ...(buildAndReview.stages[1] as Stage), id: "make", name: "Make" };
    draft({ ...without("build", withStage("checks", { outcomes: [path("pass", "approval"), path("fail", "make")] }, withStage("security", { outcomes: [path("pass", "approval")] }, withStage("approval", { outcomes: [path("pass", "finished")] })))), stages: [{ ...(buildAndReview.stages[0] as Stage), outcomes: [path("pass", "make")] }, make,
      withStage("checks", { outcomes: [path("pass", "approval"), path("fail", "make")] }).stages[2]!, withStage("security", { outcomes: [path("pass", "approval")] }).stages[3]!, withStage("approval", { outcomes: [path("pass", "finished"), path("send_back", "make")] }).stages[4]!, buildAndReview.stages[5]!] });
    write("publish", { flow, note: "Make", baseRevision: revision(), moves: [{ ref: store.getIssue(id).identifier, stage: "make", stateVersion: 1 }] });
    await say(id, "done");
    await say(id, "pass");
    await say(id, "pass", SAM);
    write("restore", { flow, version: "1", baseRevision: revision() });
    const moved = only();
    expect(moved).toMatchObject({ result: "not_testable", why: "A person put it at Make, which the draft does not have, so where it would have gone cannot be told." });
  });
});

describe("which tickets it takes", () => {
  it("is the ones finished on the flow in the last 30 days, since a day, or named, and never an open one", async () => {
    publish(buildAndReview);
    const old = await finished("Old");
    store.db.prepare("UPDATE issues SET completed_at = ? WHERE id = ?").run(new Date(Date.now() - 40 * 86_400_000).toISOString(), old);
    const recent = store.getIssue(await finished("Recent")).identifier;
    const open = store.getIssue(claimed("Open")).identifier;
    draft(withStage("build", { name: "Make" }));
    const titles = (scope?: Record<string, unknown>) => test(scope).tickets.map(({ title }) => title);
    expect(titles()).toEqual(["Recent"]);
    expect(titles({ since: "60d" })).toEqual(["Recent", "Old"]);
    expect(titles({ tickets: [recent.toLowerCase(), store.getIssue(old).identifier] })).toEqual(["Recent", "Old"]);
    for (const [scope, words] of [[{ tickets: [open] }, `${open} is not`], [{ tickets: [recent], since: "3d" }, "Not both"], [{ since: "lately" }, "not a date"], [{ tickets: [] }, "between 1 and"]] as const) {
      expect(() => test(scope)).toThrow(words);
    }
    write("discard", { flow, baseRevision: revision() });
    expect(() => test()).toThrow("has no draft to test");
  });

  it("is none that was voided, by another device since it was worked or since it was tested", async () => {
    publish(buildAndReview);
    const [stands, voided] = [store.getIssue(await finished("Stands")).identifier, store.getIssue(await finished("Voided")).identifier];
    draft(withStage("build", { name: "Make" }));
    expect(test({ tickets: [stands, voided] }).counts.same).toBe(2);
    // One that was started is refused a void here. Another device's can arrive with it.
    store.db.prepare("UPDATE issues SET voided_at = ?, status = (SELECT id FROM workspace_statuses WHERE category = 'cancelled' LIMIT 1) WHERE identifier = ?").run(new Date().toISOString(), voided);
    expect(lastTests(store, flow).map(({ test: { tickets, counts, scope } }) => [tickets.map(({ ref }) => ref), counts.same, scope.tickets])).toEqual([[[stands], 1, [stands]]]);
    expect(test().tickets.map(({ ref }) => ref)).toEqual([stands]);
    expect(only({ tickets: [voided] })).toMatchObject({ result: "not_testable", why: "It was voided, so nothing recorded of it is gone by.", path: [] });
  });

  it("is the newest of more than it can take, and it says so", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    const columns = (store.db.prepare("PRAGMA table_info(issues)").all() as Array<{ name: string }>).map(({ name }) => name).filter((name) => !["id", "identifier"].includes(name)).join(", ");
    const copy = store.db.prepare(`INSERT INTO issues (id, identifier, ${columns}) SELECT ?, ?, ${columns} FROM issues WHERE title = 'Export the report' LIMIT 1`);
    for (let n = 1; n < TESTED_MAX; n += 1) copy.run(`copy-${n}`, `APP-${n + 1000}`);
    draft(withStage("build", { name: "Make" }));
    expect([test().tickets.length, test().capped]).toEqual([TESTED_MAX, false]);
    copy.run("copy-more", "APP-9999");
    expect([test().tickets.length, test().capped]).toEqual([TESTED_MAX, true]);
  });
});

it("says that the draft was begun before the version in effect", async () => {
  publish(buildAndReview);
  await finished("Export the report");
  draft(withStage("build", { name: "Make" }));
  expect(test().draft.behind).toBeNull();
  const { draft: held } = store.db.prepare("SELECT draft FROM flows WHERE id = ?").get(flow) as { draft: string };
  write("publish", { flow, note: "Second", baseRevision: revision() });
  // Kept by another device through the publish, on the version it was made from.
  store.db.prepare("UPDATE flows SET draft = ? WHERE id = ?").run(held, flow);
  expect(test().draft.behind).toBe(2);
});

it("tests a version a person brought back as the draft, with the stage it had and the one in effect does not", async () => {
  publish(buildAndReview);
  await finished("On the first");
  draft(without("checks", withStage("build", { outcomes: [path("pass", "security", { name: "done", when: [label("security")] }), path("pass", "approval", { name: "done" })] })));
  write("publish", { flow, note: "No checks", baseRevision: revision() });
  const second = claimed("On the second");
  await say(second, "done");
  await say(second, "pass", SAM);
  write("restore", { flow, version: "1", baseRevision: revision() });
  const { draft: held } = store.db.prepare("SELECT draft FROM flows WHERE id = ?").get(flow) as { draft: string };
  expect(JSON.parse(held).restored).toEqual(expect.any(String));
  const answer = test();
  expect(answer.draft.behind).toBeNull();
  expect(answer.tickets.map(({ title, version, result, why, path: steps }) => [title, version, result, why, way(steps)])).toEqual([
    ["On the second", 2, "different", "In the draft done from Build goes to Checks, not to Approval.", "Build (Checks) Approval Finished"],
    ["On the first", 1, "same", null, "Build Checks Approval Finished"],
  ]);
});

describe("what it costs and keeps", () => {
  it("is the same few reads for one ticket and for many", async () => {
    publish(buildAndReview);
    await finished("One");
    draft(withGates("build", ["worklog-current", "plan-present", "branch-set"]));
    const spies = (["get", "all", "run"] as const).map((method) => vi.spyOn(StatementSync.prototype, method));
    const cost = () => {
      const before = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
      test();
      return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0) - before;
    };
    const one = cost();
    for (const title of ["Two", "Three", "Four", "Five"]) await finished(title);
    expect(cost()).toBe(one);
    expect(test().tickets).toHaveLength(5);
    expect(one).toBe(23);
    vi.restoreAllMocks();
  });

  it("writes nothing to the workspace, through a connection that could not", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(withGates("build", ["worklog-current", "plan-present"]));
    const changes = () => [store.db.prepare("SELECT total_changes() AS n").get(), store.db.prepare("PRAGMA data_version").get()];
    const before = changes();
    test();
    expect(changes()).toEqual(before);
    expect(() => readingOnly(store, ({ db }) => db.exec("DELETE FROM issues"))).toThrow(/readonly/);
  });

  it("keeps the last results on this computer, the newest first: one for each of the last five texts", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    expect(lastTests(store, flow)).toEqual([]);
    const texts = [1, 2, 3, 4, 5, 6].map((n) => withStage("build", { name: `Make ${n}` }));
    const ran = texts.map((text) => {
      draft(text);
      return { test: test(), stored: serializeFlow(text) };
    });
    expect(new Set(ran.map(({ test: { draft: { versionId } } }) => versionId)).size).toBe(6);
    expect(lastTests(store, flow)).toEqual([...ran].reverse().slice(0, 5));
    draft(texts[3]!);
    const again = { test: test(), stored: serializeFlow(texts[3]!) };
    expect(lastTests(store, flow)).toEqual([again, ran[5], ran[4], ran[2], ran[1]]);
    expect(lastTests(store, "../../hub")).toEqual([]);
  });

  it("does not let a narrower test take the place of a fuller one of the same text", async () => {
    publish(buildAndReview);
    const [one, two] = [store.getIssue(await finished("One")).identifier, store.getIssue(await finished("Two")).identifier];
    draft(withStage("build", { name: "Make" }));
    const kept = () => lastTests(store, flow)[0]!.test.scope;
    test({ tickets: [one] });
    expect(kept()).toEqual({ since: null, days: null, tickets: [one] });
    test({ tickets: [one, two] });
    test({ tickets: [two] });
    expect(kept().tickets).toEqual([one, two]);
    test({ since: "30d" });
    for (const scope of [{ tickets: [one, two] }, { since: "7d" }, { since: new Date().toISOString() }]) {
      test(scope);
      expect(kept()).toMatchObject({ days: 30, tickets: null });
    }
    test({ since: "90d" });
    expect(kept()).toMatchObject({ days: 90 });
    test({ since: "2020-01-01" });
    expect(kept()).toEqual({ since: "2020-01-01T00:00:00.000Z", days: null, tickets: null });
    // Another text is another draft, whatever was taken for this one.
    draft(withStage("build", { name: "Make it" }));
    test({ tickets: [two] });
    expect(lastTests(store, flow).map(({ test: { scope } }) => scope.tickets)).toEqual([[two], null]);
  });

  it.each(["null", "{}", "[{}]", "[null]", "[{", '[{"stored":"x","test":{"counts":{}}}]'])("takes a kept file that says %s for an empty one", async (written) => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(withStage("build", { name: "Make" }));
    test();
    const [file] = readdirSync(join(home, "flow-tests"));
    writeFileSync(join(home, "flow-tests", file!), written);
    expect(lastTests(store, flow)).toEqual([]);
    const answer = test();
    expect(lastTests(store, flow).map((each) => each.test)).toEqual([answer]);
  });

  it("answers all the same where it cannot keep it, and says so", async () => {
    publish(buildAndReview);
    await finished("Export the report");
    draft(withStage("build", { name: "Make" }));
    writeFileSync(join(home, "flow-tests"), "in the way");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(only().result).toBe("same");
    expect(said.mock.calls).toEqual([[expect.stringMatching(/^staple: could not keep the result of this test \(.*\); publishing will not show it\.$/)]]);
    said.mockRestore();
  });
});
