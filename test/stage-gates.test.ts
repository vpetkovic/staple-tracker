/**
 * The gates of a stage (`core/stage-gates.ts`): what each one asks of the tracker, what it answers,
 * and the snapshot it leaves. The stages are walked by hand here, as an outcome will walk them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { openDb } from "../src/core/db.js";
import { readFlows, writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { flowVersions, stageHistory, ticketFlowState } from "../src/core/flow-records.js";
import { addStageEntry, setTicketFlow } from "../src/core/flow-store.js";
import type { Flow, Stage } from "../src/core/flows/model.js";
import { flowBlocks, registerFlowBlock } from "../src/core/flows/registry.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import type { DiscoveryReport } from "../src/core/integrations/pr-discovery.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { identityOptions, sessionStamp, type StampSource } from "../src/core/session-identity.js";
import { checkStageGates, evaluateStageGates, judgeAgain, type EvaluateOptions } from "../src/core/stage-gates.js";
import { WorkspaceStore } from "../src/core/store.js";
import { holderWorklog } from "../src/core/worklog-standing.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { sessionOf } from "../src/core/ticket-flow.js";
import type { Issue } from "../src/core/types.js";
import { acpEnv } from "./fixtures/acp.js";
import { buildAndReview, gated, label, reviewer, walkTo } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };
/** `process` is always given: the tests may themselves run under an agent. */
const claude = (id: string, program = `${id}-program`): StampSource => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: program });
const codex = (thread: string, session = thread): StampSource => ({ env: { CODEX_THREAD_ID: thread, CODEX_SESSION_ID: session }, process: "app-server" });
const NOBODY: StampSource = { env: {}, process: null };

let store: WorkspaceStore;
let ticket: Issue;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
});

const write = (action: string, command: Record<string, unknown>): any => writeFlows(store, { action, ...command }, SAM);
function publish(flow: Flow, scope = "workspace"): string {
  const made = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }).flow;
  write("publish", { flow: made.id, note: "First", baseRevision: revision, scope, replace: true });
  return made.id;
}
function claimed(source: StampSource = claude("builder"), input: Partial<Parameters<WorkspaceStore["createIssue"]>[0]> = {}): Issue {
  ticket = store.createIssue({ title: "Export the report", allowDuplicate: true, ...input });
  store.checkoutIssue(ticket.id, "bot", undefined, { attempt: identityOptions({}, source), stamp: () => sessionStamp(source) });
  return ticket;
}
type Walk = NonNullable<Parameters<typeof walkTo>[3]>;
const pass = (at: number) => { while (Date.now() <= at) { /* a millisecond */ } };
/** Records of one instant are read in the order of their ids, which is none. */
function apart<T>(written: T): T {
  pass(Date.now());
  return written;
}
/** Never in the same instant as what was written before or is written after: a comment counts by its time. */
function go(to: string, walk: Partial<Walk> = {}): void {
  pass(Date.now());
  walkTo(store, ticket.id, to, { source: claude("builder"), ...walk });
  pass(Date.parse(stageHistory(store.db, ticket.id).at(-1)!.at));
}
function claim(agent: string, session: string, options: object = {}, expected?: string[]): void {
  store.checkoutIssue(ticket.id, agent, expected as never, { attempt: identityOptions({}, claude(session)), stamp: () => sessionStamp(claude(session)), ...options });
}
const judged = (options?: EvaluateOptions) => evaluateStageGates(store, ticket.id, options)!;
const gate = (id: string, options?: EvaluateOptions) => judged(options).gates.find((each) => each.gate === id)!;
const checkpoint = () => writeCheckpoint(store, ticket.id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
const evidence = (command: string, exitCode: number, source = claude("builder"), actor = "bot") => apart(recordEvidence(store, ticket.id, { command, exitCode, summary: "ran" }, actor, source));
const review = (source: StampSource, input: Partial<Parameters<typeof recordReview>[2]> = {}, actor = "critic") => apart(recordReview(store, ticket.id, { verdict: "pass", reviewer: "security", findings: 0, ...input }, actor, source));

it("every gate has an evaluator, and says what to do when it is not met", () => {
  publish(gated());
  claimed();
  const seen = [...judged().gates];
  go("security");
  seen.push(...judged().gates);
  go("approval");
  seen.push(...judged().gates);
  expect(new Set(seen.map(({ gate }) => gate))).toEqual(new Set(flowBlocks("gate").map(({ id }) => id)));
  for (const { gate, message, state } of seen) {
    expect(["met", "missing", "unverifiable"], gate).toContain(state);
    expect(message, gate).toMatch(/^\S.*\S$/);
    if (state === "missing") expect(message, gate).toMatch(/staple |Claim it|cannot make it/);
  }
});

describe("a ticket on no flow", () => {
  it("is asked nothing, and nothing is written for it", () => {
    const issue = store.createIssue({ title: "Plain" });
    store.checkoutIssue(issue.id, "bot", undefined, { stamp: () => { throw new Error("asked for a session nobody needs"); } });
    const before = store.db.prepare("SELECT total_changes() AS n").get();
    expect(evaluateStageGates(store, issue.id)).toBeNull();
    expect(store.db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
    expect(stageHistory(store.db, issue.id)).toEqual([]);
  });
});

describe("at the build", () => {
  beforeEach(() => {
    publish(gated());
    claimed();
  });

  it("asks for the worklog of whoever holds the ticket now", () => {
    expect(gate("worklog-current")).toMatchObject({ state: "missing", facts: { worklog: { state: "missing" } } });
    store.putDocument(ticket.id, "worklog", "## Done\nbuilt\n\n## Next\n\n## Files touched\n", { author: "bot" });
    expect(gate("worklog-current")).toMatchObject({ state: "missing", message: expect.stringMatching(/empty/) });
    checkpoint();
    expect(gate("worklog-current").state).toBe("met");
    vi.useFakeTimers({ now: Date.now() + 2 * 3_600_000 });
    try {
      store.addComment(ticket.id, "still going", "bot", "agent");
      expect(gate("worklog-current")).toMatchObject({ state: "missing", message: expect.stringMatching(/over an hour/) });
      store.releaseIssue(ticket.id, "bot");
      expect(gate("worklog-current")).toMatchObject({ state: "missing", message: expect.stringMatching(/^Nobody holds APP-1/) });
      store.checkoutIssue(ticket.id, "other");
      expect(gate("worklog-current")).toMatchObject({ state: "missing", message: expect.stringMatching(/no worklog since it was claimed/) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("judges the worklog by what every device holds: not by a heartbeat", () => {
    checkpoint();
    const later = new Date(Date.now() + 2 * 3_600_000).toISOString();
    const { id } = store.attemptSummary(ticket.id).current!;
    store.db.prepare("INSERT INTO attempt_heartbeats (attempt_id, at) VALUES (?, ?)").run(id, later);
    store.db.prepare("INSERT INTO events (kind, issue_id, actor, payload, created_at) VALUES ('noted', ?, 'bot', '{}', ?)").run(ticket.id, later);
    expect(holderWorklog(store, ticket.id, "bot")!.state).toBe("behind");
    expect(gate("worklog-current").state).toBe("met");
    store.db.prepare("UPDATE attempt_transitions SET at = ? WHERE attempt_id = ?").run(later, id);
    expect(gate("worklog-current").state).toBe("missing");
  });

  it("asks for the branch, and for a plan with something in it", () => {
    expect(gate("branch-set")).toMatchObject({ state: "missing", message: expect.stringContaining("staple branch APP-1") });
    expect(gate("plan-present")).toMatchObject({ state: "missing", message: expect.stringContaining("staple doc APP-1 plan") });
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    store.putDocument(ticket.id, "plan", "1. Export", { author: "bot" });
    expect(gate("branch-set")).toMatchObject({ state: "met", facts: { branch: "feature/export" } });
    expect(gate("plan-present").state).toBe("met");
  });

  it("asks for every acceptance criterion marked met", () => {
    expect(gate("criteria-marked").state).toBe("met");
    store.updateIssue(ticket.id, { acceptanceCriteria: ["Exports", "Tests"] }, "bot");
    expect(gate("criteria-marked")).toMatchObject({ state: "missing", facts: { met: 0, total: 2, unmet: [1, 2] } });
    markCriterion(store, ticket.id, 1, { verdict: "met", evidence: ["ran it"] }, "bot");
    markCriterion(store, ticket.id, 2, { verdict: "unmet" }, "bot");
    expect(gate("criteria-marked")).toMatchObject({ state: "missing", message: expect.stringMatching(/^1 of 2 .* Mark 2 /) });
    markCriterion(store, ticket.id, 2, { verdict: "met", evidence: ["ran it"] }, "bot");
    expect(gate("criteria-marked").state).toBe("met");
  });

  it("asks the coordination gates what they answer", () => {
    for (const id of ["sources-current", "verified-current", "checkpoints-met"]) {
      expect(gate(id)).toMatchObject({ state: "met", facts: { passed: true, reason: "Coordination is off in this workspace" } });
    }
  });
});

describe("a recorded check", () => {
  beforeEach(() => {
    publish(gated());
    claimed();
  });

  it("counts from the stage and the round it was recorded in, the newest run alone, and says who recorded it", () => {
    evidence("npm test", 0);
    expect(gate("check-evidence")).toMatchObject({ state: "met", message: "Exit 0, as the agent bot recorded it.", facts: { asked: null, run: { recordedBy: "agent", actor: "bot" } } });
    go("checks");
    expect(gate("check-evidence").state).toBe("missing");
    evidence("npm test", 1);
    expect(gate("check-evidence")).toMatchObject({ state: "missing", message: expect.stringMatching(/returned exit 1/) });
    const { id } = evidence("npm test", 0);
    expect(gate("check-evidence")).toMatchObject({ state: "met", facts: { run: { id } } });
    evidence("npm test", 2);
    expect(gate("check-evidence").state).toBe("missing");
    evidence("npm test", 0);
    go("build", { again: true });
    go("checks");
    expect(gate("check-evidence").state).toBe("missing");
  });

  it("is of exactly the command the stage names", () => {
    go("checks");
    for (const other of ["true", "npm run test:worker", "npm test:worker", "npm test || true", "echo skipped npm test", "CI=1 npm test"]) {
      evidence(other, 0);
      expect(gate("check-evidence"), other).toMatchObject({ state: "missing", message: expect.stringContaining('No run of "npm test"') });
    }
    evidence(" npm  test\n", 0);
    expect(gate("check-evidence").state).toBe("met");
    evidence("npm test", 1);
    evidence("npm test || true", 0);
    expect(gate("check-evidence").state).toBe("missing");
  });
});

describe("a review", () => {
  beforeEach(() => {
    publish(gated());
    claimed();
  });

  it("is one recorded since the ticket came to the stage, a comment too", () => {
    review(claude("critic"));
    go("security");
    expect(gate("review-recorded")).toMatchObject({ state: "missing", message: expect.stringContaining("staple flow review APP-1") });
    const { id } = store.addComment(ticket.id, "review: looks right", "critic", "agent");
    expect(gate("review-recorded")).toMatchObject({ state: "met", facts: { review: { id, reviewer: "critic", verdict: null } } });
    go("build", { again: true });
    go("security");
    expect(gate("review-recorded").state).toBe("missing");
    expect(judged().reviewIds).toEqual([]);
    const next = review(claude("critic"));
    expect(judged()).toMatchObject({ round: 2, reviewIds: [next.id] });
  });

  it("does not count until the line that brought the ticket here is on this device", () => {
    evidence("npm test", 0);
    const at = ticketFlowState(store.db, ticket.id)!;
    setTicketFlow(store, ticket.id, { ...at, flowStage: "security" }, at.flowStateVersion, "bot");
    store.addComment(ticket.id, "review: of the build", "critic", "agent");
    expect(judged()).toMatchObject({ passed: false, since: null, reviewIds: [], evidenceIds: [] });
    for (const id of ["review-recorded", "independent-review"]) expect(gate(id), id).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/history has synced/) });
  });

  it("of an earlier round does not count while the line that began this one is on its way", () => {
    go("security");
    review(claude("critic"));
    // Back to the build and here again, on another device: its place came first, its lines are to follow.
    const at = ticketFlowState(store.db, ticket.id)!;
    setTicketFlow(store, ticket.id, { ...at, flowRound: 2 }, at.flowStateVersion, "bot");
    expect(judged()).toMatchObject({ round: 2, since: null, reviewIds: [] });
    expect(gate("review-recorded").state).toBe("unverifiable");
    store.addComment(ticket.id, "review: of round 1", "critic", "agent");
    expect(gate("review-recorded").state).toBe("unverifiable");
  });

  it("counts by the stage and round it names, whatever the clock it was written by", () => {
    go("security");
    const behind = review(claude("critic"));
    const age = (at: string) => store.db.prepare("UPDATE flow_records SET at = ? WHERE id = ?").run(at, behind.id);
    age("2020-01-01T00:00:00.000Z");
    expect(judged().reviewIds).toEqual([behind.id]);
    // It left the stage and came back in the round: what was written before counts no more.
    go("build");
    go("security");
    expect(judged().reviewIds).toEqual([]);
    age("2099-01-01T00:00:00.000Z");
    expect(judged().reviewIds).toEqual([behind.id]);
  });

  it("stays one when a person moves the ticket to a newer version at the same stage, which asks for its own reviewers", () => {
    go("security");
    const { id } = review(claude("critic"));
    store.addComment(ticket.id, "review: fine", "critic", "agent");
    const { flowId } = ticketFlowState(store.db, ticket.id)!;
    const { revision } = readFlows(store, { action: "show", flow: flowId! }) as { revision: string };
    const draft = write("draft", { flow: flowId, stored: serializeFlow(gated([reviewer("security"), reviewer("risk")])), baseRevision: revision }).flow;
    write("publish", { flow: flowId, note: "Next", baseRevision: draft.revision, moves: [{ ref: ticket.identifier, stateVersion: ticketFlowState(store.db, ticket.id)!.flowStateVersion! }] });
    expect(judged().reviewIds).toHaveLength(2);
    expect(judged().reviewIds).toContain(id);
    expect(gate("independent-review")).toMatchObject({ state: "missing", facts: { reviewers: [{ id: "security", reviews: [{ id }] }, { id: "risk" }] } });
  });

  it("is not made one by a refused move, which names where it would have gone", () => {
    go("security");
    const { id } = review(claude("critic"));
    go("approval", { kind: "refused" });
    expect(gate("review-recorded")).toMatchObject({ state: "met", facts: { review: { id } } });
  });

  it("taken back counts no more, and leaves what was decided by it as it was", () => {
    go("security");
    const { id } = store.addComment(ticket.id, "review: looks right", "critic", "agent");
    const decided = judged();
    store.setSetting("labs.retraction", true, "sam", { via: "cli" });
    store.retractComment(id, { reason: "wrong ticket", person: { via: "cli" } }, "sam");
    expect(gate("review-recorded").state).toBe("missing");
    expect(judged().reviewIds).toEqual([]);
    expect(judgeAgain(decided).find((each) => each.gate === "review-recorded")).toMatchObject({ state: "met" });
  });
});

describe("an independent review", () => {
  const independent = () => gate("independent-review");
  beforeEach(() => void publish(gated()));
  /** The ticket at its review, built in `source`. */
  function built(source: StampSource = claude("builder")): void {
    claimed(source);
    evidence("npm test", 0, source);
    go("security", { source });
  }

  it("comes from a session that did not do the work", () => {
    built();
    expect(independent()).toMatchObject({ state: "missing", message: expect.stringContaining("--reviewer security") });
    review(claude("builder"));
    expect(independent()).toMatchObject({ state: "missing", message: expect.stringMatching(/the session that did the work/) });
    review(claude("critic"));
    expect(independent()).toMatchObject({ state: "met" });
    expect(independent()).not.toHaveProperty("unverified");
  });

  it("is not a sub-agent's, nor one after the id was replaced in the same program", () => {
    built();
    review(claude("builder"), {}, "sub-agent");
    review(claude("cleared", "builder-program"));
    expect(independent().state).toBe("missing");
  });

  it("is another Codex session's under the one program they share, and not a descendant's", () => {
    built(codex("root"));
    review(codex("child", "root"));
    expect(independent().state).toBe("missing");
    review(codex("other"));
    expect(independent().state).toBe("met");
  });

  it("from nobody knows whom is refused, unless a person allowed it, and is then labelled", () => {
    built();
    const { id } = review(NOBODY);
    expect(independent()).toMatchObject({ state: "unverifiable", message: expect.stringContaining("flows.unverifiedSessions"), facts: { unverifiedSessions: "refuse", reviewers: [{ reviews: [{ id, session: null }] }] } });
    expect(judged().passed).toBe(false);
    expect(() => store.setSetting("flows.unverifiedSessions", "allow", "bot")).toThrow(/Only a person/);
    store.setSetting("flows.unverifiedSessions", "allow", "sam", { via: "cli" });
    expect(independent()).toMatchObject({ state: "met", unverified: true, message: expect.stringMatching(/Nothing shows that it was another session/) });
    // The builder's own is never allowed.
    go("build", { again: true });
    go("security");
    review(claude("builder"));
    expect(independent().state).toBe("missing");
  });

  it("cannot be told when one of those who did the work is unknown", () => {
    built();
    go("build", { again: true });
    evidence("npm test", 0, NOBODY);
    go("security");
    review(claude("critic"));
    expect(independent().state).toBe("unverifiable");
  });

  it("is not that of someone who held the ticket for part of the build", () => {
    claimed();
    store.checkoutIssue(ticket.id, "second", undefined, { stealIfIdleSeconds: 0, attempt: { harness: "claude_code", harnessSession: "second" } });
    evidence("npm test", 0, claude("second"), "second");
    claim("third", "third", { stealIfIdleSeconds: 0 });
    go("security", { source: claude("third"), actor: "third" });
    review(claude("second"));
    expect(independent().state).toBe("missing");
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it("is judged by the session its attempt was given later, when a run claimed the ticket for it", () => {
    ticket = store.createIssue({ title: "Export the report" });
    store.checkoutIssue(ticket.id, "bot");
    const { session } = sessionStamp(claude("builder"));
    const builders = () => (independent().facts as { builders: unknown[] }).builders;
    const attached = () => store.attachHookSession(store.hookTarget(ticket.id, "bot"), { harness: "claude_code", sessionRef: session!, onlyIfMissing: true });
    const [unknown, known] = [{ session: null, sharedSession: false, process: null, provider: null }, { session, sharedSession: false, process: "builder-program", provider: "anthropic" }];
    go("security");
    review(claude("critic"));
    expect(builders()).toEqual([unknown, known]);
    expect(independent().state).toBe("unverifiable");
    attached();
    expect(builders()).toEqual([known]);
    expect(independent().state).toBe("met");
  });

  it("is judged by what a run's sessions wrote themselves, when the run claimed the ticket before they began", () => {
    const run = { stamp: () => ({ ...sessionStamp(NOBODY), run: true as const }) };
    const { session } = sessionStamp(claude("builder"));
    ticket = store.createIssue({ title: "Export the report" });
    store.checkoutIssue(ticket.id, "bot", undefined, run);
    go("security");
    review(claude("builder"), {}, "bot");
    expect((independent().facts as { builders: unknown[] }).builders).toEqual([{ session, sharedSession: false, process: "builder-program", provider: "anthropic" }]);
    expect(independent().state).toBe("missing");
    review(claude("critic"), {}, "bot");
    expect(independent().state).toBe("met");

    // Nobody who worked for the run said who they are, whoever took the work on from them.
    ticket = store.createIssue({ title: "Print the report" });
    store.checkoutIssue(ticket.id, "bot", undefined, run);
    store.releaseIssue(ticket.id, "bot");
    claim("second", "builder");
    go("security", { actor: "second" });
    review(claude("critic"));
    expect(independent().state).toBe("unverifiable");
  });

  describe.each(["session", "provider"])("asked to come from another %s than a run's", (independence) => {
    const run = { stamp: () => ({ ...sessionStamp(NOBODY), run: true as const }) };
    const taken = () => store.checkoutIssue(ticket.id, "bot", undefined, run);
    const reviewer1 = { session: claude("critic"), provider: codex("critic") }[independence]!;
    const same = { session: claude("builder"), provider: claude("another") }[independence]!;
    beforeEach(() => {
      const flow = gated([reviewer("security", { independence })]);
      const epic = store.createIssue({ title: "Epic", kind: "epic" });
      publish({ ...flow, name: independence }, epic.identifier);
      ticket = store.createIssue({ title: "Export the report", parent: epic.id });
      taken();
    });
    /** What is judged of a review by the builder, and then by somebody else. */
    const judgements = () => [same, reviewer1].map((source) => {
      review(source, {}, "bot");
      return independent().state;
    });

    it("tells the builder's own from another's, when each of its sessions said who it was", () => {
      evidence("npm test", 0, claude("first"));
      store.releaseIssue(ticket.id, "bot");
      taken();
      go("security");
      expect(judgements()).toEqual(["missing", "met"]);
    });

    it("never opens for one that died and said nothing, whoever built after it", () => {
      writeCheckpoint(store, ticket.id, { done: "half", next: "the rest", filesTouched: "a.ts" }, "bot");
      store.releaseIssue(ticket.id, "bot");
      taken();
      evidence("npm test", 0);
      go("security");
      expect(judgements()).toEqual(["missing", "unverifiable"]);
    });

    it("never opens for one that died, for what was written once its claim had ended", () => {
      store.releaseIssue(ticket.id, "bot");
      evidence("npm test", 0, claude("first"));
      taken();
      go("security");
      expect(judgements()).toEqual(["missing", "unverifiable"]);
    });

    it("never opens for one that said nothing after one that did, nor for the last one", () => {
      evidence("npm test", 0, claude("first"));
      store.releaseIssue(ticket.id, "bot");
      taken();
      go("security", { source: NOBODY });
      expect(judgements()).toEqual([independence === "session" ? "unverifiable" : "missing", "unverifiable"]);
    });
  });

  it("knows a run's session by its program alone, where that is all it says", () => {
    ticket = store.createIssue({ title: "Export the report" });
    store.checkoutIssue(ticket.id, "bot", undefined, { stamp: () => ({ ...sessionStamp(NOBODY), run: true as const }) });
    go("security", { source: { env: {}, process: "builder-program" } });
    expect((independent().facts as { builders: unknown[] }).builders).toEqual([{ session: null, sharedSession: false, process: "builder-program", provider: null }]);
  });

  it("is not that of someone who built in an earlier round, whoever builds now", () => {
    built(claude("one"));
    store.releaseIssue(ticket.id, "bot");
    review(claude("critic"), { verdict: "changes" });
    go("build", { source: claude("critic"), actor: "critic", again: true });
    claim("two", "two");
    evidence("npm test", 0, claude("two"), "two");
    go("security", { source: claude("two"), actor: "two" });
    review(claude("one"), {}, "bot");
    expect(independent().state).toBe("missing");
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it("is again the reviewer's who sent the work back and gave up the claim that went with it", () => {
    built(claude("one"));
    store.releaseIssue(ticket.id, "bot");
    claim("critic", "critic");
    review(claude("critic"), { verdict: "changes" });
    go("build", { source: claude("critic"), actor: "critic", again: true });
    store.releaseIssue(ticket.id, "critic");
    claim("bot", "one");
    evidence("npm test", 0, claude("one"));
    go("security", { source: claude("one") });
    review(claude("fresh"), {}, "fresh");
    expect(independent().state).toBe("met");
    go("build", { source: claude("one"), again: true });
    go("security", { source: claude("one") });
    review(claude("critic"), {}, "critic");
    expect(independent().state).toBe("met");
  });

  it.each([
    ["a check", () => evidence("npm test", 0, claude("critic"), "critic")],
    ["an outcome refused", () => go("security", { kind: "refused", source: claude("critic"), actor: "critic" })],
    ["a status", () => store.updateIssue(ticket.id, { status: "in_review" }, "critic")],
  ])("is not that of a reviewer who then worked at the build: %s", (_, work) => {
    built(claude("one"));
    store.releaseIssue(ticket.id, "bot");
    claim("critic", "critic");
    go("build", { source: claude("critic"), actor: "critic", again: true });
    work();
    if (store.getIssue(ticket.id).checkoutAgent) store.releaseIssue(ticket.id, "critic");
    claim("bot", "one", {}, ["todo", "in_review"]);
    go("security", { source: claude("one") });
    review(claude("critic"), {}, "critic");
    expect(independent().state).toBe("missing");
  });

  it.each([
    ["claimed it and gave it back", () => store.releaseIssue(ticket.id, "two")],
    ["was taken over", () => claim("three", "three", { stealIfIdleSeconds: 0 })],
    ["had taken it over", () => {
      claim("three", "three", { stealIfIdleSeconds: 0 });
      claim("two", "again", { stealIfIdleSeconds: 0 });
      store.releaseIssue(ticket.id, "two");
    }, "again"],
    ["a person moved it from under", () => {
      const { flowId } = ticketFlowState(store.db, ticket.id)!;
      const renamed = JSON.parse(JSON.stringify(gated()).replaceAll('"build"', '"make"')) as Flow;
      const { revision } = write("draft", { flow: flowId, stored: serializeFlow(renamed), baseRevision: (readFlows(store, { action: "show", flow: flowId! }) as { revision: string }).revision }).flow;
      write("publish", { flow: flowId, note: "Next", baseRevision: revision, moves: [{ ref: ticket.identifier, stage: "security", stateVersion: ticketFlowState(store.db, ticket.id)!.flowStateVersion! }] });
    }],
    ["somebody closed it over", () => store.updateIssue(ticket.id, { status: "done" }, "sam")],
  ])("is not that of a second holder who only had it at the build: %s", (_, then, session = "two") => {
    claimed(claude("one"));
    store.releaseIssue(ticket.id, "bot");
    claim("two", "two");
    then();
    if (ticketFlowState(store.db, ticket.id)!.flowStage !== "security") go("security", { source: claude("one") });
    review(claude(session), {}, "two");
    expect(independent().state).toBe("missing");
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it("is not that of a session that checked the work, nor of one that recorded something for the holder in an earlier round", () => {
    claimed(claude("one"));
    evidence("npm test", 0, claude("aside"));
    go("checks", { source: claude("one") });
    store.releaseIssue(ticket.id, "bot");
    claim("checker", "checker");
    store.releaseIssue(ticket.id, "checker");
    go("build", { source: claude("one"), again: true });
    go("security", { source: claude("one") });
    for (const session of ["checker", "aside"]) {
      review(claude(session));
      expect(independent().state, session).toBe("missing");
    }
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it("is not that of someone who took it on after an outcome was refused", () => {
    claimed(claude("one"));
    go("security", { kind: "refused", source: claude("one") });
    store.releaseIssue(ticket.id, "bot");
    claim("two", "two");
    store.releaseIssue(ticket.id, "two");
    go("security", { source: claude("one") });
    review(claude("two"), {}, "two");
    expect(independent().state).toBe("missing");
  });

  it("is not that of who worked it before it was on a flow", () => {
    write("scope", { flow: store.getSetting("flows.default"), scope: "none" });
    claimed(claude("one"));
    expect(judged()).toBeNull();
    const flow = publish(gated());
    write("move", { flow, version: "current", moves: [{ ref: ticket.identifier, stage: "security", stateVersion: 0 }] });
    review(claude("one"));
    expect(independent()).toMatchObject({ state: "missing", facts: { builders: [{ session: sessionStamp(claude("one")).session }] } });
  });

  it("is judged by the same agent's next session too, when it claims its ticket again", () => {
    claimed(claude("one"));
    claim("bot", "one");
    claim("bot", "after");
    expect(stageHistory(store.db, ticket.id).map(({ kind }) => kind)).toEqual(["enter", "claim"]);
    go("security", { source: claude("one") });
    review(claude("after"));
    expect(independent().state).toBe("missing");
  });

  it("carries the whole stamp of whoever held the ticket on each line about it", () => {
    claimed(claude("one"));
    store.releaseIssue(ticket.id, "bot");
    claim("two", "two");
    store.updateIssue(ticket.id, { status: "done" }, "sam");
    const { session, process, sharedSession, provider } = sessionStamp(claude("one"));
    const lines = stageHistory(store.db, ticket.id);
    expect(lines.map(({ kind }) => kind)).toEqual(["enter", "release", "claim", "override"]);
    expect(lines[1]).toMatchObject({ session, detail: { holder: "bot", process, sharedSession, provider } });
    expect(lines[3]).toMatchObject({ session: sessionStamp(claude("two")).session, detail: { holder: "two", process: "two-program" } });
  });

  it("carries the session its attempt was given after the claim, with what else is known of it", () => {
    claimed(NOBODY);
    const next = sessionStamp(claude("next"));
    store.attachHookSession(store.hookTarget(ticket.id, "bot"), { harness: "claude_code", sessionRef: next.session! });
    evidence("npm test", 0, claude("next"));
    store.releaseIssue(ticket.id, "bot");
    expect(stageHistory(store.db, ticket.id).at(-1)).toMatchObject({ kind: "release", session: next.session, detail: { process: "next-program", provider: "anthropic" } });
  });

  it("knows a session's program from any line or record it wrote", () => {
    claimed({ ...claude("one"), process: null });
    go("security", { source: { ...claude("one"), process: null } });
    review({ ...claude("critic"), process: null });
    expect(independent().state).toBe("unverifiable");
    recordFinding(store, ticket.id, { review: review(claude("other"), { findings: 1, reviewer: "x" }).id, number: 1, disposition: "note-only" }, "bot", claude("one"));
    expect((independent().facts as { builders: unknown[] }).builders).toEqual([{ session: sessionStamp(claude("one")).session, sharedSession: false, process: "one-program", provider: "anthropic" }]);
    expect(independent().state).toBe("unverifiable");
    evidence("npm test", 0, claude("critic"), "critic");
    expect(independent().state).toBe("met");
  });

  it("is not kept from someone who only recorded something while another built", () => {
    claimed();
    evidence("npm test", 0, claude("critic"), "critic");
    go("security");
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it("is not judged by a person who allows one more round", () => {
    claimed();
    const at = ticketFlowState(store.db, ticket.id)!;
    setTicketFlow(store, ticket.id, { ...at, flowCapExtra: 1 }, at.flowStateVersion, "sam");
    addStageEntry(store, {
      issueId: ticket.id, flowId: at.flowId!, versionId: at.flowVersionId!, stage: "build", round: 1, kind: "cap", outcome: null, toStage: null, stateVersion: at.flowStateVersion! + 1, session: null,
      gates: null, conditions: null, evidenceIds: null, reviewIds: null, note: null, detail: { person: "cli" },
    }, "sam");
    go("security");
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it("cannot be told where the ticket was worked under a version this device does not hold", () => {
    built();
    const { flowVersionId } = ticketFlowState(store.db, ticket.id)!;
    const line = stageHistory(store.db, ticket.id)[0]!;
    store.db.prepare("UPDATE flow_stage_entries SET version_id = 'fv_elsewhere' WHERE id = ?").run(line.id);
    review(claude("critic"));
    expect(flowVersionId).not.toBe("fv_elsewhere");
    expect(independent()).toMatchObject({ state: "unverifiable", facts: { builders: null } });
  });

  it("is judged by the attempt the claim opened, not a later one", () => {
    ticket = store.createIssue({ title: "Export the report" });
    store.checkoutIssue(ticket.id, "bot", undefined, { attempt: identityOptions({}, claude("one")) });
    const [first] = stageHistory(store.db, ticket.id);
    store.db.prepare("UPDATE flow_stage_entries SET session = NULL WHERE id = ?").run(first!.id);
    store.releaseIssue(ticket.id, "bot");
    vi.useFakeTimers({ now: Date.now() + 60_000 });
    try {
      store.checkoutIssue(ticket.id, "bot", undefined, { attempt: identityOptions({}, claude("two")) });
    } finally {
      vi.useRealTimers();
    }
    const at = ticketFlowState(store.db, ticket.id)!;
    expect(sessionOf(store.db, ticket.id, "bot", first!.at)).toBe(sessionStamp(claude("one")).session);
    expect(sessionOf(store.db, ticket.id, "bot")).toBe(sessionStamp(claude("two")).session);
    expect(at.flowStage).toBe("build");
  });

  it("is not judged by a person who only started the ticket", () => {
    ticket = store.createIssue({ title: "Export the report" });
    store.updateIssue(ticket.id, { status: "in_progress", assignee: "bot" }, "sam");
    go("security");
    review(claude("critic"));
    expect(independent()).toMatchObject({ state: "met", facts: { builders: [{ process: "builder-program" }] } });
  });

  it("is judged by the last work done, in a round that never went back to it", () => {
    built();
    go("approval");
    go("security", { again: true, actor: "sam", source: NOBODY });
    review(claude("builder"));
    expect(independent().state).toBe("missing");
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it("is judged by the work done under the version the ticket was on then", () => {
    built();
    const { flowId } = ticketFlowState(store.db, ticket.id)!;
    const renamed = JSON.parse(JSON.stringify(gated()).replaceAll('"build"', '"make"')) as Flow;
    const { revision } = write("draft", { flow: flowId, stored: serializeFlow(renamed), baseRevision: (readFlows(store, { action: "show", flow: flowId! }) as { revision: string }).revision }).flow;
    write("publish", { flow: flowId, note: "Next", baseRevision: revision, moves: [{ ref: ticket.identifier, stateVersion: ticketFlowState(store.db, ticket.id)!.flowStateVersion! }] });
    review(claude("builder"));
    expect(independent().state).toBe("missing");
    review(claude("critic"));
    expect(independent().state).toBe("met");
  });

  it.each([
    ["Claude", claude("builder"), "met"],
    ["Codex", codex("builder"), "met"],
    ["Antigravity", { env: { ANTIGRAVITY_CONVERSATION_ID: "builder" }, process: "builder-program" }, "missing"],
  ])("judges an Antigravity review of work built with %s by provider", (_name, builder, state) => {
    publish(gated([reviewer("security", { independence: "provider" })]));
    built(builder);
    review({ env: { ANTIGRAVITY_CONVERSATION_ID: "critic" }, process: "critic-program" });
    expect(independent()).toMatchObject({ state, facts: { unverifiedSessions: "refuse" } });
  });

  it.each([
    ["claude-opus-5-5", claude("builder")],
    ["gpt-5", codex("builder")],
  ])("refuses an Antigravity review on %s from the builder's provider", (model, builder) => {
    publish(gated([reviewer("security", { independence: "provider" })]));
    built(builder);
    review({ env: acpEnv({ harness: "antigravity", model }), process: "critic-program" });
    expect(independent()).toMatchObject({ state: "missing", message: expect.stringContaining("the provider that did the work"), facts: { unverifiedSessions: "refuse" } });
  });

  it.each(["custom", "moonshot/kimi", "deepseek-r1", "opus-5.6"])("cannot verify an Antigravity review on %s", (model) => {
    publish(gated([reviewer("security", { independence: "provider" })]));
    built(claude("builder"));
    review({ env: acpEnv({ harness: "antigravity", model }), process: "critic-program" });
    expect(independent()).toMatchObject({
      state: "unverifiable",
      facts: { unverifiedSessions: "refuse", reviewers: [{ reviews: [{ provider: null }] }] },
    });
  });

  it("comes from another provider, or from anyone, where the stage says so", () => {
    publish(gated([reviewer("security", { independence: "provider" })]));
    built();
    review(claude("critic"));
    expect(independent()).toMatchObject({ state: "missing", message: expect.stringMatching(/the provider that did the work/) });
    review(NOBODY);
    expect(independent().state).toBe("unverifiable");
    review(codex("critic"));
    expect(independent().state).toBe("met");
    publish(gated([reviewer("security", { independence: "none" })]));
    built();
    review(claude("builder"));
    expect(independent().state).toBe("met");
  });

  it("is asked of each reviewer whose conditions the ticket met as it came to the stage", () => {
    publish(gated([reviewer("security", { name: "Security review" }), reviewer("risk", { when: [label("risky")] })]));
    built();
    store.updateIssue(ticket.id, { labels: ["risky"] }, "bot");
    review(claude("critic"), { reviewer: "security REVIEW" });
    expect(independent()).toMatchObject({ state: "met", facts: { reviewers: [{ id: "security" }] } });
    go("build", { again: true });
    go("security");
    review(claude("critic"));
    expect(independent()).toMatchObject({ state: "missing", message: expect.stringMatching(/^Risk has recorded no review/) });
    review(claude("critic"), { reviewer: "risk" });
    expect(independent().state).toBe("met");
    expect(judged().ticket.labels).toEqual(["risky"]);
  });
});

it("a person's move fixes the reviewers of the stage it goes to, as an outcome does", () => {
  const flow = publish(gated([reviewer("security"), reviewer("risk", { when: [label("risky")] })]));
  claimed();
  const renamed = JSON.parse(serializeFlow(gated([reviewer("security"), reviewer("risk", { when: [label("risky")] })])).replaceAll('"build"', '"make"')) as object;
  const { revision } = write("draft", { flow, stored: JSON.stringify(renamed), baseRevision: (readFlows(store, { action: "show", flow }) as { revision: string }).revision }).flow;
  write("publish", { flow, note: "Next", baseRevision: revision, moves: [{ ref: ticket.identifier, stage: "security", stateVersion: 1 }] });
  store.updateIssue(ticket.id, { labels: ["risky"] }, "bot");
  expect(gate("independent-review").facts).toMatchObject({ reviewers: [{ id: "security" }] });
});

it("a coordination gate says what it waits on and what it could not look at", () => {
  const { judge } = flowBlocks("gate").find(({ id }) => id === "sources-current")!.evaluator;
  const said = (passed: boolean, blocking: object[], notes: string[]) => judge({ passed, reason: "2 sources are not current", blocking, notes } as never, { ref: "APP-1", stageName: "Build", round: 1 });
  expect(said(false, [{ ref: "APP-1", state: "Behind" }, { ref: "APP-2", state: "Follow-up open" }], ["APP-3: SDK is not tracked here"])).toEqual({
    state: "missing", message: "2 sources are not current: APP-1 (Behind) and APP-2 (Follow-up open). Settle each one. Not checked: APP-3: SDK is not tracked here.",
  });
  expect(said(true, [], ["one", "two"])).toEqual({ state: "met", message: "2 sources are not current. Not checked: one and two." });
});

describe("the findings of a review", () => {
  it("are each answered, and a blocker by a ticket that blocks this one", () => {
    publish(gated());
    claimed();
    go("security");
    expect(gate("findings-classified").state).toBe("met");
    const { id } = review(claude("critic"), { findings: 2 });
    const answer = (number: number, disposition: string, filed?: string) => apart(recordFinding(store, ticket.id, { review: id, number, disposition, ticket: filed }, "bot", claude("builder")));
    answer(1, "fix-here");
    expect(gate("findings-classified")).toMatchObject({ state: "missing", message: expect.stringContaining(`finding 2 of review ${id.slice(0, 8)}`) });
    answer(2, "blocker");
    expect(gate("findings-classified")).toMatchObject({ state: "missing", message: expect.stringContaining("--blocks") });
    const filed = store.createIssue({ title: "Quote the names", foundIn: ticket.id });
    answer(2, "blocker", filed.identifier);
    expect(gate("findings-classified").state).toBe("missing");
    store.setBlockedBy(ticket.id, [filed.id], "bot");
    expect(gate("findings-classified")).toMatchObject({ state: "met", facts: { reviews: [{ review: id, findings: 2, answers: [{ number: 1 }, { number: 2, ticket: filed.identifier, blocks: true }] }] } });
    answer(2, "note-only");
    store.setBlockedBy(ticket.id, [], "bot");
    // Still owed at the next stage and in the next round.
    review(claude("critic"), { findings: 1 });
    go("build", { again: true });
    expect(gate("findings-classified").state).toBe("missing");
  });
});

describe("the pull request", () => {
  const AT = Date.parse("2026-12-01T12:00:00.000Z");
  const pr = (id: number, more: { branch?: string | null; state?: string; checks?: NonNullable<ExternalItem["pullRequest"]>["checks"]; minutesOld?: number; noChecks?: "none" | "unreadable" } = {}): ExternalItem => ({
    ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(id), kind: "pull_request" },
    key: `acme/api#${id}`, url: `https://github.com/acme/api/pull/${id}`, title: "Export", body: null, status: { id: more.state ?? "open", name: more.state ?? "open" },
    fetchedAt: new Date(AT - (more.minutesOld ?? 0) * 60_000).toISOString(),
    ...(more.branch === null ? {} : { pullRequest: { headBranch: more.branch ?? "feature/export", headSha: "a".repeat(40), ...(more.noChecks ? { noChecks: more.noChecks } : {}), checks: more.checks === undefined ? { state: "passing", failing: [], completedAt: null } : more.checks } }),
  });
  const link = (item: ExternalItem) => store.externalLinks().link(ticket.id, item, "bot");
  const now = { now: AT };
  const states = () => [gate("pr-linked", now).state, gate("checks-passing", now).state];
  beforeEach(() => {
    publish(gated());
    claimed();
  });

  it("is one on the ticket's branch", () => {
    link(pr(1));
    expect(states()).toEqual(["missing", "missing"]);
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    expect(states()).toEqual(["met", "met"]);
    setTicketBranch(store, ticket.id, { branch: "feature/other" }, "bot");
    expect(gate("pr-linked", now)).toMatchObject({ state: "missing", message: expect.stringContaining("No pull request on feature/other") });
    link(pr(2, { branch: null }));
    expect(gate("pr-linked", now)).toMatchObject({ state: "unverifiable", message: expect.stringContaining("no copy of acme/api#2") });
    expect(gate("checks-passing", now).state).toBe("unverifiable");
  });

  it("is the live one, where an older one was merged or closed", () => {
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    link(pr(1, { state: "closed", checks: null }));
    expect(states()).toEqual(["missing", "missing"]);
    link(pr(2, { state: "merged", checks: null }));
    expect(states()).toEqual(["met", "unverifiable"]);
    link(pr(3));
    expect(gate("checks-passing", now)).toMatchObject({ state: "met", facts: { prs: [{ key: "acme/api#3" }] } });
  });

  it("passes only with every live one on the branch, whichever was linked last", () => {
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    link(pr(1, { checks: { state: "failing", failing: ["test"], completedAt: null } }));
    link(pr(2));
    link(pr(3, { branch: "feature/other", checks: { state: "failing", failing: ["test"], completedAt: null } }));
    expect(gate("checks-passing", now)).toMatchObject({ state: "missing", message: "Failing on acme/api#1 at aaaaaaa: test. Fix it and push." });
    link(pr(1));
    expect(gate("checks-passing", now)).toMatchObject({ state: "met", facts: { prs: [{ key: "acme/api#1" }, { key: "acme/api#2" }] } });
    // One whose branch is not known here may be a third.
    link(pr(4, { branch: null }));
    expect(states()).toEqual(["met", "unverifiable"]);
  });

  it("is the merged one linked last, whatever order a person put them in", () => {
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    const failing = { state: "failing" as const, failing: ["test"], completedAt: null };
    const { resource } = link(pr(1, { state: "merged", checks: failing }));
    link(pr(2, { state: "merged" }));
    store.externalLinks().setStack(ticket.id, resource.id, { parentResourceId: null, position: 5 }, "bot");
    expect(gate("checks-passing", now)).toMatchObject({ state: "met", facts: { prs: [{ key: "acme/api#2" }] } });
  });

  it("merged, is judged by the checks its head had, however old the copy", () => {
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    const merged = (checks: Parameters<typeof pr>[1]) => { link(pr(1, { state: "merged", minutesOld: 600, ...checks })); return gate("checks-passing", now); };
    expect(merged({ checks: { state: "pending", failing: [], completedAt: null }, minutesOld: 601 }).state).toBe("unverifiable");
    expect(merged({ checks: { state: "failing", failing: [], completedAt: null } })).toMatchObject({ state: "missing", message: "A check fails on acme/api#1 at aaaaaaa. Fix it and push." });
    expect(merged({})).toMatchObject({ state: "met", facts: { prs: [{ merged: true, headSha: "a".repeat(40), state: "passing", staleMinutes: null }] } });
    expect(merged({ checks: null, noChecks: "none", minutesOld: 0 })).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/^No check ran on acme\/api#1/) });
    expect(merged({ checks: null, noChecks: "unreadable", minutesOld: 0 })).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/may not read the checks/) });
  });

  it("passes every check on its head commit, by a copy fresh enough to go by", () => {
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    link(pr(1, { minutesOld: 11, checks: { state: "failing", failing: ["test"], completedAt: null } }));
    expect(gate("checks-passing", now)).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/is 11 minutes old/) });
    link(pr(1, { minutesOld: 9 }));
    expect(gate("checks-passing", now)).toMatchObject({ state: "met", facts: { prs: [{ pr: "https://github.com/acme/api/pull/1", headSha: "a".repeat(40), state: "passing", failing: [], fetchedAt: "2026-12-01T11:51:00.000Z" }] } });
    expect(gate("checks-passing", { now: AT + 61_000 })).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/is 10 minutes old/) });
    expect(gate("checks-passing", { now: AT + 50 * 3_600_000 })).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/is 2 days old/) });
    link(pr(1, { checks: { state: "failing", failing: ["lint", "test"], completedAt: null } }));
    expect(gate("checks-passing", now)).toMatchObject({ state: "missing", message: "Failing on acme/api#1 at aaaaaaa: lint and test. Fix them and push." });
    link(pr(1, { checks: { state: "pending", failing: [], completedAt: null } }));
    expect(gate("checks-passing", now)).toMatchObject({ state: "missing", message: expect.stringMatching(/still running/) });
    link(pr(1, { checks: null }));
    expect(gate("checks-passing", now)).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/The copy here has no checks/) });
  });

  it("is read again once when an outcome is recorded, and only when the copy does not already open the gate", async () => {
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    link(pr(1, { minutesOld: 60 }));
    const discover = vi.fn(async () => (link(pr(1)), {} as DiscoveryReport));
    const checks = async (options: Parameters<typeof checkStageGates>[2]) => (await checkStageGates(store, ticket.id, { ...now, ...options }))!.gates.find((each) => each.gate === "checks-passing")!.state;
    expect(await checks({})).toBe("unverifiable");
    expect(await checks({ operations: { discover: async () => { throw new Error("offline"); } } })).toBe("unverifiable");
    expect(await checks({ operations: { discover } })).toBe("met");
    expect(await checks({ operations: { discover } })).toBe("met");
    expect(discover.mock.calls).toEqual([[{ ref: "APP-1" }]]);
  });

  it("is not read again for a stage that asks nothing of it", async () => {
    go("security");
    const discover = vi.fn();
    await checkStageGates(store, ticket.id, { operations: { discover } });
    expect(discover).not.toHaveBeenCalled();
  });
});

describe("a person's decision", () => {
  it("is the only thing that opens the gate", () => {
    publish(gated());
    claimed();
    go("security");
    go("approval");
    review(claude("critic"));
    store.addComment(ticket.id, "Approved", "sam", "user");
    expect(gate("person-decision")).toMatchObject({ state: "missing", message: expect.stringMatching(/waits on a decision by sam/) });
    expect(gate("person-decision", { decision: { by: "sam", person: { via: "cli" } } })).toMatchObject({ state: "met", facts: { decidedBy: "sam" } });
  });
});

describe("the gate floor", () => {
  const floor = (value: unknown, by: FlowActor = SAM) => store.setSetting("flows.floor", value, by.actor, by.person);
  const bare: Flow = { ...buildAndReview, stages: buildAndReview.stages.map((each) => ({ ...(each as Stage), gates: ["agent", "check", "review"].includes(each.kind) ? [{ kind: "worklog-current", fields: {} }] : [] })) };

  it("is a person's, and names gates a stage of the kind can have", () => {
    expect(() => floor({ review: ["independent-review"] }, { actor: "bot" })).toThrow(/Only a person/);
    expect(() => floor({ review: ["nothing"] })).toThrow(/is not a gate/);
    expect(() => floor({ reviews: ["branch-set"] })).toThrow(/is not a kind of stage/);
    expect(() => floor({ agent: ["review-recorded"] })).toThrow(/not a gate a stage of the kind Agent work/);
    expect(() => floor(["branch-set"])).toThrow(/each kind of stage/);
    for (const kind of ["recording", "constructor", "__proto__"]) {
      for (const gates of ["[]", '["branch-set"]']) expect(() => floor(JSON.parse(`{"${kind}":${gates}}`)), kind).toThrow(expect.objectContaining({ code: "validation", message: `"${kind}" is not a kind of stage.` }));
    }
  });

  it("refuses a version below it, naming the stage and the gate, and says so on the draft", () => {
    floor({ review: ["independent-review"], person: ["person-decision"] });
    expect(() => publish(bare)).toThrow(/Security needs the gate Independent review, .* Approval needs the gate A person approved/);
    expect(() => publish(gated())).not.toThrow();
    // One a copy of Staple's own flow does not come with.
    floor({ review: ["review-recorded"] });
    const draft = (write("duplicate", { flow: "staple-default" }).flow as { id: string }).id;
    expect((readFlows(store, { action: "show", flow: draft }) as any).draft.problems.map((each: { message: string }) => each.message).join()).toMatch(/needs the gate Review recorded/);
  });

  it("cannot be set below the worklog, on a stage or in a version", () => {
    floor({ agent: [], check: [], review: [] });
    const without = { ...bare, stages: bare.stages.map((each) => ({ ...(each as Stage), gates: [] })) };
    expect(() => publish(without)).toThrow(/Worklog current cannot be removed from Build/);
    publish(bare);
    claimed();
    expect(judged()).toMatchObject({ passed: false, gates: [{ gate: "worklog-current", state: "missing" }] });
  });

  it("raised under a ticket already at the stage, holds it and tells its holder", () => {
    publish(bare);
    claimed();
    checkpoint();
    expect(judged().passed).toBe(true);
    expect(store.context(ticket.id)).not.toHaveProperty("floorChanged");
    floor({ agent: ["branch-set"], review: ["independent-review"] });
    expect(judged()).toMatchObject({ passed: false, gates: [{ gate: "worklog-current" }, { gate: "branch-set", state: "missing", floor: true }] });
    expect(store.context(ticket.id)).toMatchObject({ floorChanged: { stage: "build", gates: [{ id: "branch-set", label: "Branch recorded" }] } });
    expect(readFlows(store, { action: "resolve", ref: ticket.identifier })).toMatchObject({ floorChanged: { stage: "build" } });
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    expect(judged().passed).toBe(true);
    store.updateIssue(ticket.id, { status: "done" }, "sam");
    expect(store.context(ticket.id)).not.toHaveProperty("floorChanged");
  });

  it("asking for a gate this build does not know is kept, and no stage passes it", () => {
    publish(bare);
    claimed();
    checkpoint();
    const remove = registerFlowBlock("gate", { id: "recording", label: "Recording", description: "", stageKinds: ["agent"], fields: [], evaluator: { read: () => ({}), judge: () => ({ state: "met", message: "There." }) } });
    floor({ agent: ["recording"] });
    expect(judged().passed).toBe(true);
    remove();
    expect(judged()).toMatchObject({ passed: false, gates: [{}, { gate: "recording", state: "unverifiable", facts: null }] });
    expect(() => floor({ agent: ["recording"], review: ["review-recorded"] })).not.toThrow();
  });
});

describe("the snapshot", () => {
  beforeEach(() => {
    publish(gated());
    claimed();
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    checkpoint();
  });

  it("is the same bytes from the same records, and is kept on the line of history as it is", () => {
    go("security");
    review(claude("critic"), { findings: 1 });
    const first = judged({ now: 1 });
    expect(JSON.stringify(judged({ now: 1 }))).toBe(JSON.stringify(first));
    const at = ticketFlowState(store.db, ticket.id)!;
    const line = addStageEntry(store, {
      issueId: ticket.id, flowId: at.flowId!, versionId: at.flowVersionId!, stage: "security", round: 1, kind: "refused", outcome: "pass", toStage: null, stateVersion: at.flowStateVersion!, session: null,
      gates: first.gates.map((each) => ({ ...each })), conditions: null, evidenceIds: [...first.evidenceIds], reviewIds: [...first.reviewIds], note: null, detail: null,
    }, "bot");
    expect(stageHistory(store.db, ticket.id).find(({ id }) => id === line.id)).toMatchObject({ gates: first.gates, reviewIds: first.reviewIds });
  });

  it("gives the same verdicts alone, after everything it was read from changed", () => {
    const snapshots = [judged()];
    go("security");
    snapshots.push(judged());
    review(claude("critic"), { findings: 1 });
    snapshots.push(judged());
    go("approval");
    snapshots.push(judged({ decision: { by: "sam", person: { via: "cli" } } }));
    const stored = snapshots.map((each) => JSON.parse(JSON.stringify(each)) as typeof each);
    store.setSetting("flows.unverifiedSessions", "allow", "sam", { via: "cli" });
    setTicketBranch(store, ticket.id, { branch: null }, "bot");
    for (const each of stored) {
      expect(judgeAgain(each)).toEqual(each.gates.map(({ facts: _, floor: _f, ...verdict }) => verdict));
    }
    expect(stored.map(({ gates }) => gates.map(({ state }) => state)).flat()).toEqual(expect.arrayContaining(["met", "missing"]));
  });
});

describe("what was taken back", () => {
  const person = { via: "cli" };
  beforeEach(() => {
    store.setSetting("labs.retraction", true, "sam", person);
    publish(gated());
    claimed();
  });

  it("is not there: a document that was retracted opens no gate, and one restored does", () => {
    store.putDocument(ticket.id, "plan", "1. Export", { author: "bot" });
    checkpoint();
    const states = () => ["plan-present", "worklog-current"].map((id) => gate(id).state);
    expect(states()).toEqual(["met", "met"]);
    for (const key of ["plan", "worklog"]) store.retractDocument(ticket.id, key, { reason: "wrong ticket", person }, "sam");
    expect(states()).toEqual(["missing", "missing"]);
    store.restoreDocument(ticket.id, "plan", { person }, "sam");
    expect(states()).toEqual(["met", "missing"]);
  });

  it("answers no finding: a blocker that was voided blocks nothing", () => {
    const { id } = review(claude("critic"), { findings: 1 });
    const filed = store.createIssue({ title: "Quote the names", foundIn: ticket.id });
    store.setBlockedBy(ticket.id, [filed.id], "bot");
    recordFinding(store, ticket.id, { review: id, number: 1, disposition: "blocker", ticket: filed.identifier }, "bot", claude("builder"));
    expect(gate("findings-classified").state).toBe("met");
    store.voids().void(filed.id, { reason: "filed twice" }, "sam", { person });
    expect(gate("findings-classified")).toMatchObject({ state: "missing", facts: { reviews: [{ answers: [{ ticket: null, blocks: false }] }] } });
  });

  it("is asked nothing: a voided ticket has no gates, and one still held is in sight and has", async () => {
    const mark = (holder: string | null) => store.db.prepare("UPDATE issues SET voided_at = '2026-12-01T00:00:00.000Z', voided_by = 'sam', status = 'cancelled', checkout_agent = ? WHERE id = ?").run(holder, ticket.id);
    mark("bot");
    expect(judged()).not.toBeNull();
    mark(null);
    expect(judged()).toBeNull();
    expect(await checkStageGates(store, ticket.id)).toBeNull();
  });
});

describe("what this build cannot read", () => {
  /** The ticket's version as a newer Staple would have written it. */
  function newer(edit: (stored: string) => string): void {
    const { stored } = flowVersions(store.db, ticketFlowState(store.db, ticket.id)!.flowId!)[0]!;
    expect(edit(stored)).not.toBe(stored);
    store.db.prepare("UPDATE flow_versions SET stored = ?").run(edit(stored));
  }
  const stageGate = () => judged().gates[0]!;
  beforeEach(() => {
    publish(gated());
    claimed();
  });

  it("holds a gate shut: one it does not know, and one with a setting it does not", () => {
    newer((stored) => stored.replace('{"fields":{},"kind":"branch-set"}', '{"fields":{"strict":true},"kind":"branch-set"}').replace('"kind":"plan-present"', '"kind":"video"'));
    expect(judged().gates.filter(({ facts }) => facts === null)).toMatchObject([{ gate: "branch-set", state: "unverifiable" }, { gate: "video", state: "unverifiable" }]);
  });

  it("holds a stage of a kind it does not know shut, and to the floor that names it", () => {
    go("security");
    newer((stored) => stored.replace('"kind":"review"', '"kind":"panel"'));
    const floor = (value: object) => () => store.setSetting("flows.floor", value, "sam", { via: "cli" });
    // Set where the kind is known.
    const remove = registerFlowBlock("stage", { id: "panel", label: "Panel", description: "", icon: "users", fields: [], gates: ["branch-set"] });
    floor({ panel: ["branch-set"], review: [] })();
    remove();
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    expect(judged()).toMatchObject({ passed: false, gates: [{ gate: "stage", state: "unverifiable", facts: { unread: "stage" } }, {}, {}, {}, {}, { gate: "branch-set", state: "met", floor: true }] });
    expect(judgeAgain(judged())[0]).toEqual({ gate: "stage", state: stageGate().state, message: stageGate().message });
    // What the setting already says of such a kind may stay. Nothing may be added to it here.
    expect(floor({ panel: ["branch-set", "plan-present"] })).toThrow(/does not know the kind of stage "panel"/);
    expect(floor({ panel: ["branch-set"], agent: ["branch-set"] })).not.toThrow();
  });

  it.each([
    ["a setting it does not know", '"command":"npm test"', '"command":"npm test","shell":"zsh"'],
    ["a command that is no text", '"command":"npm test"', '"command":["npm test"]'],
  ])("holds a stage shut for %s", (_, from, to) => {
    go("checks");
    evidence("true", 0);
    evidence("npm test", 0);
    checkpoint();
    expect(judged().passed).toBe(true);
    newer((stored) => stored.replace(from, to));
    expect(judged().passed).toBe(false);
    expect(stageGate()).toMatchObject({ gate: "stage", state: "unverifiable", message: expect.stringMatching(/cannot read all that Checks asks for/) });
  });

  it("holds a review shut that has to be apart from something new", () => {
    newer((stored) => stored.replace('"independence":"session"', '"independence":"team"'));
    go("security");
    review(claude("critic"));
    expect(stageGate().gate).toBe("stage");
    expect(gate("independent-review")).toMatchObject({ state: "unverifiable", message: expect.stringMatching(/does not know what the review by Security has to be apart from/) });
  });

  it("still asks for a reviewer whose condition it cannot judge", () => {
    newer((stored) => stored.replace('"when":[]}', '"when":[{"kind":"moon","fields":{"phase":"full"}}]}').replace('"when":[],"', '"when":[{"kind":"moon","fields":{"phase":"full"}}],"'));
    go("security");
    expect(gate("independent-review")).toMatchObject({ state: "missing", facts: { reviewers: [{ id: "security" }] } });
  });

  it("says a version that is not here has not synced, and asks for no gate of it", () => {
    store.db.prepare("DELETE FROM flow_versions").run();
    expect(judged()).toMatchObject({ passed: false, stage: "build", stageName: "build", gates: [{ gate: "stage", state: "unverifiable", message: expect.stringMatching(/has not synced to this computer/), facts: { unread: "version" } }] });
  });
});

describe("what a check of the gates costs", () => {
  it("is one judgement, unless something was read again", async () => {
    publish(gated());
    claimed();
    setTicketBranch(store, ticket.id, { branch: "feature/export" }, "bot");
    const judgements = vi.spyOn(store, "listDocuments");
    await checkStageGates(store, ticket.id);
    expect(judgements).toHaveBeenCalledTimes(1);
    await checkStageGates(store, ticket.id, { operations: { discover: async () => ({}) as DiscoveryReport } });
    expect(judgements).toHaveBeenCalledTimes(3);
  });
});
