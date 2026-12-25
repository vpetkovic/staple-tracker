/**
 * A stage's gates across devices: the same evidence gives the same snapshot on each, one that joined
 * from a snapshot too, and what one computer alone could see travels in the snapshot it left.
 */
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { addStageEntry } from "../src/core/flow-store.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { identityOptions, sessionStamp, type StampSource } from "../src/core/session-identity.js";
import { evaluateStageGates, judgeAgain, type GateResult } from "../src/core/stage-gates.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { gated, walkTo } from "./flow-fixtures.js";

let fleet: Fleet | undefined;
afterEach(() => {
  fleet?.close();
  fleet = undefined;
});

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
const claude = (id: string): StampSource => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: `${id}-program` });
const NOW = { now: Date.parse("2026-12-01T12:00:00.000Z") };

async function twoDevices() {
  const repo = randomUUID();
  fleet = new Fleet(new FakeSyncServer({ repositoryId: repo }), repo);
  const a = fleet.machine("a");
  const write = (action: string, command: Record<string, unknown>): any => writeFlows(a.store, { action, ...command }, SAM);
  const made = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(gated()), baseRevision: made.revision }).flow;
  write("publish", { flow: made.id, note: "First", baseRevision: revision, scope: "workspace" });
  const ticket = a.store.createIssue({ title: "Export the report", acceptanceCriteria: ["Exports"], labels: ["b", "a"] }).id;
  a.store.checkoutIssue(ticket, "bot", undefined, { attempt: identityOptions({}, claude("builder")), stamp: () => sessionStamp(claude("builder")) });
  await a.sync();
  const b = fleet.machine("b");
  await b.sync();
  return { a, b, ticket };
}
const snapshot = (machine: Machine, ticket: string) => {
  machine.use();
  return evaluateStageGates(machine.store, ticket, NOW)!;
};
async function sameEverywhere(ticket: string, ...machines: Machine[]) {
  for (const machine of [...machines, ...machines]) await machine.sync();
  const fresh = fleet!.machine(`fresh-${randomUUID().slice(0, 4)}`);
  await fresh.sync();
  const [first, ...others] = [...machines, fresh].map((machine) => JSON.stringify(snapshot(machine, ticket)));
  for (const other of others) expect(other).toBe(first);
  return snapshot(machines[0]!, ticket);
}

it("the same evidence, recorded on two devices, is the same bytes on both and on one that joins", async () => {
  const { a, b, ticket } = await twoDevices();
  a.use();
  setTicketBranch(a.store, ticket, { branch: "feature/export" }, "bot");
  a.store.putDocument(ticket, "plan", "1. Export", { author: "bot" });
  writeCheckpoint(a.store, ticket, { done: "built", next: "review", filesTouched: "a.ts" }, "bot");
  markCriterion(a.store, ticket, 1, { verdict: "met", evidence: ["ran it"] }, "bot");
  recordEvidence(a.store, ticket, { command: "npm test", exitCode: 0, summary: "12 passed" }, "bot", claude("builder"));
  const build = await sameEverywhere(ticket, a, b);
  expect(Object.fromEntries(build.gates.map(({ gate, state }) => [gate, state]))).toMatchObject({
    "worklog-current": "met", "branch-set": "met", "plan-present": "met", "check-evidence": "met", "criteria-marked": "met", "pr-linked": "missing",
  });

  // Handed to a second builder on the other device: both did the work, on every device.
  a.store.releaseIssue(ticket, "bot");
  await a.sync();
  await b.sync();
  b.use();
  b.store.checkoutIssue(ticket, "second", undefined, { attempt: identityOptions({}, claude("second")), stamp: () => sessionStamp(claude("second")) });
  await b.sync();
  await a.sync();
  a.use();
  writeCheckpoint(a.store, ticket, { done: "built", next: "review", filesTouched: "a.ts" }, "second");
  walkTo(a.store, ticket, "security", { source: claude("second"), actor: "second" });
  await a.sync();
  await b.sync();
  b.use();
  const { id } = recordReview(b.store, ticket, { verdict: "changes", reviewer: "security", findings: 1 }, "critic", claude("critic"));
  recordFinding(b.store, ticket, { review: id, number: 1, disposition: "fix-here" }, "bot", claude("builder"));
  b.store.setSetting("flows.floor", { review: ["criteria-marked"] }, "sam", { via: "cli" });
  const reviewed = await sameEverywhere(ticket, b, a);
  expect(reviewed).toMatchObject({ passed: true, stage: "security", reviewIds: [id], ticket: { labels: ["a", "b"] } });
  const { builders } = reviewed.gates.find(({ gate }) => gate === "independent-review")!.facts as { builders: Array<{ process: string }> };
  expect(builders.map(({ process }) => process)).toEqual(["builder-program", "second-program"]);
  expect(reviewed.gates.at(-1)).toMatchObject({ gate: "criteria-marked", floor: true });
}, 60_000);

it("a verdict on a pull request only one computer has a copy of travels with its snapshot", async () => {
  const { a, b, ticket } = await twoDevices();
  a.use();
  setTicketBranch(a.store, ticket, { branch: "feature/export" }, "bot");
  a.store.externalLinks().link(ticket, {
    ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "7", kind: "pull_request" },
    key: "acme/api#7", url: "https://github.com/acme/api/pull/7", title: "Export", body: null, status: { id: "open", name: "open" }, fetchedAt: new Date(NOW.now).toISOString(),
    pullRequest: { headBranch: "feature/export", headSha: "a".repeat(40), checks: { state: "passing", failing: [], completedAt: null } },
  }, "bot");
  const { gates, reviewIds, evidenceIds } = snapshot(a, ticket);
  const at = ticketFlowState(a.db, ticket)!;
  addStageEntry(a.store, {
    issueId: ticket, flowId: at.flowId!, versionId: at.flowVersionId!, stage: at.flowStage!, round: 1, kind: "refused", outcome: "pass", toStage: null, stateVersion: at.flowStateVersion!, session: null,
    gates: gates.map((each) => ({ ...each })), conditions: null, evidenceIds: [...evidenceIds], reviewIds: [...reviewIds], note: null, detail: null,
  }, "bot");
  await a.sync();
  await b.sync();
  const checks = (all: readonly { gate: string }[]) => all.find(({ gate }) => gate === "checks-passing");
  expect(checks(snapshot(b, ticket).gates)).toMatchObject({ state: "unverifiable" });
  const kept = stageHistory(b.db, ticket).at(-1)!.gates as unknown as GateResult[];
  expect(kept).toEqual(gates);
  const { ref, stageName, round } = snapshot(b, ticket);
  expect(checks(judgeAgain({ ref, stageName, round, gates: kept }))).toMatchObject({ state: "met" });
}, 60_000);
