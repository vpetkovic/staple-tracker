/**
 * A run over tickets on a flow, stage by stage: `run drive` with fake Claude Code sessions
 * (`fixtures/run-drive/claude.mjs`), and what `run continue` and the stop hook make of a stage whose
 * review has to come from another session than the work.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { writeFlows } from "../src/core/flow-actions.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { stageHistory } from "../src/core/flow-records.js";
import { stageBlock } from "../src/core/flow-stage-block.js";
import type { Flow } from "../src/core/flows/model.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { evaluateStageGates } from "../src/core/stage-gates.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { bindSession, readBinding, stopHook, takeReason, type HookVerdict } from "../src/core/run-hook.js";
import { buildBrief, type BriefInput } from "../src/core/run-brief.js";
import type { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";
import { REPO_ROOT, removeDir, runCliAtAsync, tempDir } from "./fixtures/characterize-support.js";
import { buildAndReview, gated, path, withStage } from "./flow-fixtures.js";

const FAKE = join(REPO_ROOT, "test/fixtures/run-drive/claude.mjs");
const SAM = { actor: "sam", person: { via: "cli" } } as const;
const dirs: string[] = [];
let home: string;
let dir: string;
let db: string;
let store: WorkspaceStore;
let ticket: Issue;

const before = process.env.STAPLE_HOME;
beforeAll(() => {
  home = tempDir("flow-runs-home");
  dirs.push(home);
  process.env.STAPLE_HOME = home;
});
afterAll(() => {
  if (before === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = before;
  dirs.forEach(removeDir);
});
beforeEach(() => {
  dir = tempDir("flow-runs-ws");
  dirs.push(dir);
  const made = initWorkspace({ dir });
  ({ store } = made);
  db = join(dir, ".staple", "staple.db");
});

const write = (action: string, command: object): any => writeFlows(store, { action, ...command }, SAM);
function publish(flow: Flow): void {
  const made = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: made.id, stored: serializeFlow(flow), baseRevision: made.revision }).flow;
  write("publish", { flow: made.id, note: "First", baseRevision: revision, scope: "workspace" });
}
const without = (flow: Flow, ...ids: string[]): Flow => ({ ...flow, stages: flow.stages.filter(({ id }) => !ids.includes(id)) });
/** Build, a security review by another session, then sam. */
const reviewed = without(withStage("build", { gates: [{ kind: "worklog-current", fields: {} }], outcomes: [path("pass", "security")] },
  withStage("security", { outcomes: [path("pass", "approval"), path("changes", "build")] }, gated())), "checks");
/** Build, then a stage that merges. */
const ships = (merge: string): Flow => without(withStage("build", { outcomes: [path("pass", "checks")] }, withStage("checks", {
  kind: "agent", name: "Ship", fields: { instructions: "Merge it." }, gates: [{ kind: "worklog-current", fields: {} }, { kind: "branch-set", fields: {} }], outcomes: [path("pass", "finished"), path("merged", "finished"), path("fail", "build")],
}, { ...buildAndReview, fields: { ...buildAndReview.fields, merge } })), "security", "approval");

const open = (title = "Export the report") => (ticket = store.createIssue({ title }));
const past = () => stageHistory(store.db, ticket.id).filter(({ kind }) => kind === "outcome").map(({ stage, outcome, toStage }) => `${stage} ${outcome} ${toStage}`);

describe("run drive", () => {
  async function drive(mode: string, ...more: string[]) {
    const { status, stdout, stderr } = await runCliAtAsync(dir, ["run", "drive", "--scope", "queue", "--agent", "custom", "--command", `${process.execPath} ${FAKE} ${mode} {ref} {brief_file}`, "--poll", "0.2", "--retry-after", "0.2", "--json", ...more],
      { STAPLE_HOME: home, HOME: home, STAPLE_AGENT: "drive-bot" }, 90_000);
    expect(status, stderr).toBe(0);
    const events = stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
    const of = (event: string) => events.filter((each) => each.event === event);
    return { of, briefs: of("session_started").map(({ brief }) => readFileSync(brief, "utf8")) };
  }

  it("gives a review that has to come from another session to a fresh one, and counts it as one ticket", async () => {
    publish(reviewed);
    const { identifier: ref } = open();
    const { of, briefs } = await drive("pass", "--max-tickets", "1");
    expect(of("session_ended")).toMatchObject([{ outcome: null, reason: null, nextSession: "Security" }, { outcome: null, reason: null }]);
    expect(of("session_ended")[1]).not.toHaveProperty("nextSession");
    expect(of("take")).toMatchObject([{ ref, resumed: false, recorded: null }, { ref, resumed: true, recorded: null }]);
    // The gate asked for a review by another session, so this one was.
    expect(past()).toEqual(["build pass security", "security pass approval"]);
    expect(store.getIssue(ref)).toMatchObject({ status: "in_review", checkoutAgent: null });
    expect(of("stop")).toMatchObject([{ reason: "budget", recorded: { ref, outcome: "done" } }]);
    // One ticket, taken once.
    const [run] = store.runs().list({ actor: "drive-bot", all: true });
    expect(run!.tickets).toMatchObject([{ identifier: ref, seq: 1, outcome: "done" }]);

    expect(briefs[0]).toContain("stage      Build · round 1 of 3");
    expect(briefs[0]).not.toContain("RESUMING");
    expect(briefs[1]).toMatch(/RESUMING: an earlier session took \S+ to Security, and you go on from there\. You did none of its work/);
    expect(briefs[1]).toContain("stage      Security · round 1 of 3");
  }, 120_000);

  it("goes round again, with a fresh session for each review and the build with whoever sent it back", async () => {
    publish(reviewed);
    open();
    const { of } = await drive("changes", "--max-tickets", "1");
    expect(past()).toEqual(["build pass security", "security changes build", "build pass security", "security pass approval"]);
    expect(of("session_ended").map(({ nextSession }) => nextSession)).toEqual(["Security", "Security", undefined]);
  }, 180_000);

  it("still fails a session that leaves its ticket at a stage it was already at", async () => {
    publish(reviewed);
    open();
    const { of } = await drive("stay", "--max-tickets", "1");
    expect(of("session_ended")[0]).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/still held\. Its flow goes on by an outcome/) });
  }, 120_000);

  it("does not take a review for independent once a session it started died without saying who it was", async () => {
    publish(reviewed);
    open();
    const { of } = await drive("retry");
    // The first session died, the second built, and nobody can tell the first from whoever reviews.
    expect(of("session_ended").map(({ outcome, nextSession }) => [outcome, nextSession])).toEqual([["failed", undefined], [null, "Security"], ["failed", undefined]]);
    expect(past()).toEqual(["build pass security"]);
    expect(evaluateStageGates(store, ticket.id)!.gates.find(({ gate }) => gate === "independent-review")).toMatchObject({ state: "unverifiable" });
    expect(of("stop")).toMatchObject([{ reason: "failure_streak" }]);
  }, 120_000);

  it("stops on a ticket its flow sends round without ever counting a round", async () => {
    publish(withStage("security", { outcomes: [path("pass", "approval"), path("changes", "build", { countsRound: false })] }, { ...reviewed, fields: { ...reviewed.fields, roundCap: 1 } }));
    const { identifier: ref } = open();
    const { of } = await drive("bounce", "--max-tickets", "1");
    expect(of("stop")).toMatchObject([{ reason: "budget", detail: { budget: "sessions", ticket: ref, handed: 5, limit: 4 }, message: expect.stringContaining(`${ref} went to a fresh session for a review 5 times`) }]);
    expect(of("session_started")).toHaveLength(5);
    expect(store.getIssue(ref)).toMatchObject({ checkoutAgent: null });
    expect(store.runs().list({ actor: "drive-bot", all: true })[0]).toMatchObject({ state: "stopped", tickets: [{ identifier: ref, outcome: "failed" }] });
  }, 180_000);

  describe("and the main line", () => {
    /** The ticket's pull request, merged as the commit the sessions move master to. */
    const merged = () => store.externalLinks().link(ticket.id, {
      ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "7", kind: "pull_request" },
      key: "acme/api#7", url: "https://github.com/acme/api/pull/7", title: "Export", body: null, status: { id: "merged", name: "merged" }, mergedAt: new Date().toISOString(), mergeCommit: "2".repeat(40),
      fetchedAt: new Date().toISOString(), pullRequest: { headBranch: "feat/export", headSha: "a".repeat(40), checks: null },
    } satisfies ExternalItem, "bot");
    beforeEach(() => {
      mkdirSync(join(dir, ".git", "refs", "heads"), { recursive: true });
      writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/master\n");
      writeFileSync(join(dir, ".git", "refs", "heads", "master"), "1111111111111111111111111111111111111111\n");
    });

    it("is reported, and nothing stops, where the flow has its agent merge", async () => {
      publish(ships("agent-when-gates-pass"));
      const { identifier: ref } = open();
      merged();
      const { of } = await drive("land");
      expect(of("main_line_moved")).toEqual([{ event: "main_line_moved", ref, moves: ["master 111111111111 -> 222222222222"], byFlow: true }]);
      expect(of("session_ended")).toMatchObject([{ outcome: null, reason: null }]);
      expect(of("stop")).toMatchObject([{ reason: "scope_empty", recorded: { ref, outcome: "done" } }]);
    }, 120_000);

    const fails = async (mode: string) => {
      const { of } = await drive(mode);
      expect(of("main_line_moved")[0]).not.toHaveProperty("byFlow");
      expect(of("session_ended")).toMatchObject([{ outcome: "failed", reason: expect.stringMatching(/^touched_main_line: /) }]);
      expect(of("stop")).toMatchObject([{ reason: "touched_main_line" }]);
      expect(store.runs().list({ actor: "drive-bot", all: true })[0]!.tickets).toMatchObject([{ identifier: ticket.identifier, outcome: "failed" }]);
    };
    it.each([
      ["at the build, though it went on and recorded the merge at its stage", "land-build"], ["before the gates there were met, though they were in the end", "land-ungated"],
      ["and recorded that the stage failed", "land-fail"], ["and recorded that the stage passed", "land-pass"], ["and recorded nothing", "land-exit"],
    ])("fails a session that merged %s", async (_, mode) => {
      publish(ships("agent-when-gates-pass"));
      open();
      merged();
      await fails(mode);
    }, 120_000);

    it("fails a session where a person merges", async () => {
      publish(ships("person"));
      open();
      merged();
      await fails("land-pass");
    }, 120_000);

    it("does not go by a merge that was recorded before the session", async () => {
      publish(ships("agent-when-gates-pass"));
      open();
      merged();
      store.checkoutIssue(ticket.id, "drive-bot");
      writeCheckpoint(store, ticket.id, { done: "built", next: "ship", filesTouched: "a.ts" }, "drive-bot");
      setTicketBranch(store, ticket.id, { branch: "feat/export" }, "drive-bot");
      for (const outcome of ["pass", "merged"]) await recordOutcome(store, ticket.id, { outcome }, { actor: "drive-bot" });
      store.updateIssue(ticket.id, { status: "todo" }, "sam", undefined, { writer: { person: { via: "cli" } } });
      expect(stageBlock(store, ticket.id)!.stage.name).toBe("Ship");
      await fails("land-pass");
    }, 120_000);
  });
});

/** Take the ticket for a run, build it and send it to its review, in one session. */
async function takenAndBuilt() {
  publish(reviewed);
  open();
  const run = store.runs().start({ actor: "bot", scope: "queue" });
  const next = () => store.runs().continue({ run: run.id });
  const first = next();
  writeCheckpoint(store, ticket.id, { done: "built", next: "review", filesTouched: "a.ts" }, "bot");
  return { run, next, first, build: () => recordOutcome(store, ticket.id, { outcome: "pass" }, { actor: "bot" }) };
}

describe("run continue", () => {
  it("hands out the stage with the ticket, and the ticket again at the next one", async () => {
    const { next, first, build, run } = await takenAndBuilt();
    expect(first).toMatchObject({ action: "take", ref: ticket.identifier, resumed: false, flow: { stage: "build", round: 1 }, stage: { id: "build", outcomes: [{ outcome: "pass", to: { id: "security" } }] } });
    await build();
    const again = next();
    expect(again).toMatchObject({ action: "take", ref: ticket.identifier, resumed: true, recorded: null, stage: { id: "security", newSession: true }, why: expect.stringContaining("a session that did none of it carries on") });
    expect(store.runs().get(run.id).tickets).toMatchObject([{ outcome: null }]);
    await recordOutcome(store, ticket.id, { outcome: "changes" }, { actor: "bot" });
    // At the build again, which is anybody's.
    expect(next()).toMatchObject({ resumed: true, stage: { id: "build" }, why: expect.stringMatching(/you still hold it: carry on with it/) });
  });

  it("hands out no stage with a ticket on no flow", () => {
    open();
    const answer = store.runs().continue({ run: store.runs().start({ actor: "bot", scope: "queue" }).id });
    expect(answer.action).toBe("take");
    for (const key of ["flow", "stage", "flowChanged", "flowMoved", "floorChanged"]) expect(answer).not.toHaveProperty(key);
    if (answer.action === "take") expect(takeReason({ answer, db })).not.toContain("It is on a flow");
  });
});

describe("the stop hook", () => {
  const stop = (session: string): HookVerdict => stopHook({
    provider: "claude", event: { session, cwd: dir, continuing: false, subagent: false }, limits: { maxRepeats: 2, maxBlocks: 20 }, env: {}, open: () => ({ store, runs: store.runs() }),
  });

  it("tells a session its stage, lets it go once the review is another one's, and holds that one to it", async () => {
    publish(reviewed);
    open();
    const run = store.runs().start({ actor: "bot", scope: "queue" });
    bindSession({ store, run, provider: "claude", session: "one" });
    expect(stop("one")).toMatchObject({ why: "take", reason: expect.stringMatching(/It is on a flow, which says what to do[\s\S]*stage {6}Build · round 1 of 3[\s\S]*Never merge to master or main/) });
    writeCheckpoint(store, ticket.id, { done: "built", next: "review", filesTouched: "a.ts" }, "bot");
    expect(stop("one")).toMatchObject({ action: "block", why: "unfinished" });
    await recordOutcome(store, ticket.id, { outcome: "pass" }, { actor: "bot" });
    expect(stop("one")).toMatchObject({ action: "allow", why: "next_session", message: expect.stringContaining(`${ticket.identifier} is at Security now`) });
    expect(readBinding("claude", "one")).toBeNull();

    for (const at = Date.now(); Date.now() === at;) { /* bound after it came there */ }
    bindSession({ store, run, provider: "claude", session: "two" });
    expect(stop("two")).toMatchObject({ action: "block", why: "unfinished", reason: expect.stringContaining(`staple flow record ${ticket.identifier} changes`) });
    expect(store.runs().get(run.id)).toMatchObject({ state: "active", tickets: [{ outcome: null }] });
  });
});

describe("what a session in a hook is told", () => {
  const stop = (session: string): HookVerdict => stopHook({
    provider: "claude", event: { session, cwd: dir, continuing: false, subagent: false }, limits: { maxRepeats: 2, maxBlocks: 20 }, env: {}, open: () => ({ store, runs: store.runs() }),
  });

  it.each([["person", /Never merge to master or main\.$/, "Ship"], ["agent-when-gates-pass", /This flow has you merge the pull request at the stage you are at/, "Ship"], ["agent-when-gates-pass", /but at another stage/, "Build"]])("of merging where %s merges: %s", async (merge, words, at) => {
    publish(ships(merge));
    open();
    const run = store.runs().start({ actor: "bot", scope: "queue" });
    bindSession({ store, run, provider: "claude", session: "one" });
    stop("one");
    if (at === "Ship") {
      writeCheckpoint(store, ticket.id, { done: "built", next: "ship", filesTouched: "a.ts" }, "bot");
      await recordOutcome(store, ticket.id, { outcome: "pass" }, { actor: "bot" });
    }
    expect(stop("one")).toMatchObject({ why: "unfinished", reason: expect.stringMatching(words) });
  });

  it("of a ticket earlier sessions worked, and of the goal it is part of", async () => {
    const { next, build } = await takenAndBuilt();
    await build();
    const answer = next();
    if (answer.action !== "take") throw new Error("expected a take");
    const goal = { milestone: { identifier: "APP-9", title: "Launch" }, criteria: [], children: { left: 2 } } as unknown as NonNullable<typeof answer.goal>;
    const told = takeReason({ answer: { ...answer, goal }, db });
    expect(told).toContain(`Resuming: an earlier session took ${ticket.identifier} to Security, and you go on from there. You did none of its work`);
    expect(told).not.toContain("was left unfinished");
    expect(told).toContain("This run's goal is milestone APP-9");
  });
});

describe("the brief of a ticket on a flow", () => {
  const brief = (merge: string, more: Partial<BriefInput> = {}) => {
    const outcomes = { person: "person", here: "agent-when-gates-pass", elsewhere: "not-here" } as const;
    const stage = { id: "build", name: "Build", kind: "agent", instructions: "Work on the branch.", suggestedAgent: null, newSession: false, waitsOn: null, fix: [], gates: [], outcomes: [{ outcome: "done", command: "staple flow record APP-12 done", to: { id: "checks", name: "Checks" }, person: false }], merge: outcomes[merge as keyof typeof outcomes] } as const;
    const flow = { flowId: "f", name: "Build and review", versionId: "v", number: 2, stage: "build", stageName: "Build", source: { kind: "workspace", ref: null }, shadowed: [], round: 1, cap: 3, capExtra: 0, stateVersion: 1 } as const;
    return buildBrief({ ref: "APP-12", title: "t", workspace: "/w", db: "/d", runId: "r", actor: "bot", finish: "in_review", instructions: null, onFlow: { flow, stage }, ...more });
  };

  it("is its stage, in place of the steps and the status every other ticket gets", () => {
    const text = brief("person");
    expect(text).toContain("flow       Build and review v2 · workspace default\nstage      Build · round 1 of 3\ndo         Work on the branch.\nrecord     staple flow record APP-12 done  goes to Checks\n");
    for (const command of ["staple flow evidence APP-12", "staple flow review APP-12", "staple flow finding APP-12", "staple flow gates APP-12"]) expect(text).toContain(command);
    expect(text).not.toContain("staple status APP-12");
    expect(text).not.toContain("no_worklog");
    expect(text).not.toContain('"review: ...');
  });

  it("forbids merging unless the flow has its agent merge, and then says where", () => {
    expect(brief("person")).toContain("NEVER merge anything into master or main");
    expect(brief("here")).toContain("This flow has you merge the pull request at the stage you are at, once every gate of it is met");
    expect(brief("elsewhere")).toContain("This flow has you merge the pull request, but at another stage");
    for (const merge of ["here", "elsewhere"]) expect(brief(merge)).not.toContain("NEVER merge");
  });

  it("closes a goal check by its outcome", () => {
    const goal = { milestone: { identifier: "APP-9", title: "Launch" }, criteria: [], children: { left: 2 } } as unknown as BriefInput["goal"];
    expect(brief("person", { goal, goalCheck: true })).toContain("record what came of its stage (step 4).");
    expect(brief("person", { goal, goalCheck: true })).not.toContain("staple done");
    // It changes no code, and nothing but its gates holds it.
    expect(brief("person", { goal, goalCheck: true })).toContain("Steps 1 and 6 below do not apply (no branch, no commit).");
    expect(brief("person", { goal, goalCheck: true })).not.toContain("the driver fails a ticket handed on without one");
  });
});
