/**
 * A run over tickets whose flow begins with a person (`core/run-store.ts`): it starts each for that
 * person, works what it can, and neither hands one out nor counts it.
 */
import { beforeEach, expect, it } from "vitest";
import { workspaceAttention } from "../src/core/attention.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { openDb } from "../src/core/db.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { buildAndReview, label, path, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
let store: WorkspaceStore;
let epic: string;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
  epic = store.createIssue({ title: "Epic", kind: "epic" }).identifier;
});

/** Tickets labelled `ask` begin at the person, and the rest at Build. */
const asksFirst = withStage("start", { outcomes: [path("pass", "approval", { when: [label("ask")] }), path("pass", "build")] }, withStage("build", { outcomes: [path("pass", "finished")] }, withStage("approval", { outcomes: [path("pass", "build"), path("send_back", "finished")] })));
function publish(flow: Flow): void {
  const write = (action: string, command: object): any => writeFlows(store, { action, ...command }, SAM);
  const copy = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: copy.id, stored: serializeFlow({ ...flow, stages: flow.stages.filter(({ id }) => ["start", "approval", "build", "finished"].includes(id)) }), baseRevision: copy.revision }).flow;
  write("publish", { flow: copy.id, note: "First", baseRevision: revision, scope: "workspace" });
}
const add = (title: string, ask: boolean) => store.createIssue({ title, parent: epic, labels: ask ? ["ask"] : [] });
const next = (run: string) => store.runs().continue({ run, actor: "bot" });
const waiting = () => workspaceAttention(store).filter(({ kind }) => kind === "stage_reached").map(({ ref }) => ref).sort();
async function finish(id: string): Promise<void> {
  writeCheckpoint(store, id, { done: "built", next: "none", filesTouched: "a.ts" }, "bot");
  await recordOutcome(store, id, { outcome: "pass" }, { actor: "bot" });
}

it("three of them are all in the person's Inbox, and the run stops on them with nothing taken", () => {
  publish(asksFirst);
  const asked = ["One", "Two", "Three"].map((title) => add(title, true));
  const run = store.runs().start({ actor: "bot", scope: epic });
  const answer = next(run.id);
  expect(answer).toMatchObject({ action: "stop", reason: "vp_blocked", recorded: null, message: `Nothing in scope is workable: ${asked.map(({ identifier }) => `${identifier} (sam)`).join(", ")} blocked on a person.` });
  expect(answer.action === "stop" && answer.detail.blocks).toMatchObject(asked.map(({ identifier }) => ({ identifier, owner: "sam", action: "decide at Approval" })));
  expect(store.runs().get(run.id)).toMatchObject({ state: "stopped", tickets: [] });
  expect(waiting()).toEqual(asked.map(({ identifier }) => identifier));
  for (const { id } of asked) expect(store.getIssue(id)).toMatchObject({ status: "in_review", checkoutAgent: null });
  // Asked again, as the page that shows a run asks.
  expect(store.runs().status(run.id)).toMatchObject({ run: { state: "stopped" } });
});

it("works the ticket among them it can, and takes one the person has answered when it is started again", async () => {
  publish(asksFirst);
  const [first, plain, last] = [add("First", true), add("Plain", false), add("Last", true)];
  const run = store.runs().start({ actor: "bot", scope: epic });
  expect(next(run.id)).toMatchObject({ action: "take", ref: plain.identifier });
  expect(waiting()).toEqual([first.identifier]);
  await finish(plain.id);
  expect(next(run.id)).toMatchObject({ action: "stop", reason: "vp_blocked", recorded: { ref: plain.identifier, outcome: "done" } });
  expect(store.runs().get(run.id).tickets.map(({ identifier, outcome }) => [identifier, outcome])).toEqual([[plain.identifier, "done"]]);

  await recordOutcome(store, last.id, { outcome: "pass" }, SAM);
  const again = store.runs().start({ actor: "bot", scope: epic });
  expect(next(again.id)).toMatchObject({ action: "take", ref: last.identifier });
  await finish(last.id);
  expect(next(again.id)).toMatchObject({ action: "stop", reason: "vp_blocked", recorded: { ref: last.identifier, outcome: "done" }, detail: { blocks: [{ identifier: first.identifier }] } });
});

it("a ticket the run took to a person's stage is its work, and does not stop it", async () => {
  publish(withStage("build", { outcomes: [path("pass", "approval")] }, withStage("approval", { outcomes: [path("pass", "finished"), path("send_back", "build")] }, withStage("start", { outcomes: [path("pass", "build")] }))));
  const [one, two] = [add("One", false), add("Two", false)];
  const run = store.runs().start({ actor: "bot", scope: epic });
  for (const { id, identifier } of [one, two]) {
    expect(next(run.id)).toMatchObject({ action: "take", ref: identifier });
    await finish(id);
  }
  // It waits on them as on any review, and is live for the ones that are sent back.
  expect(next(run.id)).toMatchObject({ action: "wait", reason: "waiting_on_others", recorded: { ref: two.identifier, outcome: "done" }, run: { state: "active" } });
  expect(waiting()).toEqual([one.identifier, two.identifier]);
});
