/**
 * Phase 3 coordination reads (STA-802): which edges hold start, speculative work derived from
 * an agreed contract whose ticket is not done, a contract revoked mid-claim, the words an agent
 * is told, and how the drawer and a milestone's stream cards show it.
 */
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { coordinationGuidanceSections, renderCoordinationBrief } from "../src/core/coordination/brief-lines.js";
import { gatesStart, startGateSql } from "../src/core/coordination/gates.js";
import { issueStandingFields, issueStandingOf } from "../src/core/coordination/issue-standing.js";
import { milestonePage, milestoneSnapshots, milestoneStandingRequest } from "../src/core/coordination/milestone-page.js";
import { milestoneWork, pageRelations } from "../src/core/coordination/page-relations.js";
import { agentCoordination, resolveGates, ticketCoordination } from "../src/core/coordination/resolver.js";
import { standingFromMemory, type OverlapNotice } from "../src/core/coordination/standing.js";
import { buildBrief, type BriefInput } from "../src/core/run-brief.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import type { WorkspaceStore } from "../src/core/store.js";
import type { Issue } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";
import { contract, refOf, sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

let env: ReturnType<typeof standingHome>;
beforeEach(() => { env = standingHome(); });
afterEach(() => env.close());

const SDK = { name: "SDK contract", kind: "manual" as const };

/** A producer in `lib` with a manual source at r1, and a consumer in `app`. */
function pair() {
  const lib = env.workspace("lib");
  const app = env.workspace("app");
  const producer = lib.createIssue({ title: "Ship SDK" });
  editSource(lib, producer.id, { action: "set", definition: SDK }, "sam");
  bumpSource(lib, producer.id, "First cut", "sam");
  const consumer = app.createIssue({ title: "Consume the SDK" });
  return { lib, app, producer, consumer };
}

/** The drawer's fields; an idea or a workspace without a repository id reads `{}`. */
type Drawer = { readiness?: unknown; coordination?: { notices?: Array<{ kind: string }> } };
const drawer = (...args: Parameters<typeof issueStandingFields>) => issueStandingFields(...args) as Drawer;

const gatesOf = (store: WorkspaceStore, issue: Issue) => ticketCoordination(store, store.getIssue(issue.id));

describe("start gates", () => {
  it("holds start only on blocks and contract edges", () => {
    expect(startGateSql).toBe("('blocks', 'contract')");
    expect(["blocks", "contract", "verified-with", "may-affect"].filter(gatesStart)).toEqual(["blocks", "contract"]);
  });

  it("holds a blocks edge until done, a contract until agreed, and never a may-affect or verified-with edge", () => {
    const { lib, app, producer, consumer } = pair();
    const hard = lib.createIssue({ title: "Schema migration" });
    const advisory = lib.createIssue({ title: "Docs" });
    app.relation("set", { type: "blocks", producer: hard.identifier, consumer: consumer.id });
    contract(app, producer, consumer);
    contract(app, advisory, consumer, "may-affect");
    const goal = app.createIssue({ title: "Release", kind: "milestone", acceptanceCriteria: ["Works"] });
    app.milestones().editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: consumer.identifier }, "sam");

    let read = gatesOf(app, consumer);
    expect(read.coordination).toMatchObject({ dependencies: "Waiting", waitingOn: [hard.identifier],
      contracts: [`Contract ${producer.identifier} · not agreed yet`] });
    expect(read.crossBlockers.map(row => row.identifier)).toEqual([hard.identifier]);
    expect(read.contractHolds).toMatchObject([{ identifier: producer.identifier, state: "pending", sourceName: "SDK contract" }]);

    lib.updateIssue(hard.id, { status: "done" });
    read = gatesOf(app, consumer);
    expect(read.coordination).toMatchObject({ dependencies: "Waiting", waitingOn: [] });

    editSource(lib, producer.id, { action: "agree" }, "sam");
    read = gatesOf(app, consumer);
    // The may-affect and verified-with edges are still there, and hold nothing.
    expect(read.coordination).toMatchObject({ dependencies: "Clear", waitingOn: [], contracts: [] });
    expect(app.checkoutIssue(consumer.id, "bot").checkoutAgent).toBe("bot");
  });

  it("holds a contract whose producer workspace is not on this computer, and names it", () => {
    const app = env.workspace("app");
    const { store: lib, dbPath } = initWorkspace({ global: true, slug: "lib" });
    lib.setSetting("labs.coordination", true, "sam", { via: "settings" });
    const producer = lib.createIssue({ title: "Ship SDK" });
    editSource(lib, producer.id, { action: "agree", definition: SDK }, "sam");
    const consumer = app.createIssue({ title: "Consume the SDK" });
    contract(app, producer, consumer);
    expect(gatesOf(app, consumer).coordination).toMatchObject({ dependencies: "Clear" });
    lib.db.close();
    rmSync(dbPath, { force: true });

    const read = gatesOf(app, consumer);
    expect(read.coordination).toMatchObject({ dependencies: "Waiting",
      contracts: [`Contract ${producer.identifier} · ${producer.identifier} is in lib, which is not on this computer`] });
    expect(read.contractHolds).toMatchObject([{ state: "unavailable", workspace: null, missingWorkspace: "lib" }]);
    expect(read.coordination?.speculative).toBeUndefined();
    expect(() => app.checkoutIssue(consumer.id, "bot")).toThrow(/not on this computer/i);
  });
});

describe("speculative work", () => {
  it("is derived while the contract is agreed and its ticket not done, and clears on done", () => {
    const { lib, app, producer, consumer } = pair();
    contract(app, producer, consumer);
    expect(gatesOf(app, consumer).coordination?.speculative).toBeUndefined();

    editSource(lib, producer.id, { action: "agree" }, "sam");
    const read = gatesOf(app, consumer);
    expect(read.coordination?.speculative).toEqual([{
      producerIssueId: producer.id, producerRepositoryId: sourceOf(lib, producer).repositoryId, producerWorkspace: "lib",
      producerIdentifier: producer.identifier, sourceName: "SDK contract", revisionLabel: "r1", commitSha: null,
      producerStatus: producer.status,
    }]);
    expect(read.coordination?.guidanceLines).toEqual([
      "You are working speculatively.\n"
      + `${consumer.identifier} is built against SDK contract r1, which ${producer.identifier} has agreed and not finished. `
      + `Do not treat ${producer.identifier} as done. If r1 changes you will be asked to check again.`,
    ]);
    // The agent's payload carries the same structure.
    expect(agentCoordination(app, app.getIssue(consumer.id)).coordination?.speculative).toHaveLength(1);
    // The batched read answers for every consumer in one pass.
    expect(resolveGates(app).speculative.get(consumer.id)).toHaveLength(1);

    lib.updateIssue(producer.id, { status: "done" });
    const after = gatesOf(app, consumer).coordination!;
    expect(after.speculative).toBeUndefined();
    expect(after.guidanceLines).toBeUndefined();
  });

  it("prefers the revision the consumer was verified at, with its commit", () => {
    const { lib, app, producer, consumer } = pair();
    contract(app, producer, consumer);
    editSource(lib, producer.id, { action: "agree" }, "sam");
    bumpSource(lib, producer.id, "Second cut", "sam");
    verify(app, consumer, sourceOf(lib, producer), { number: 1, commit: "5e2a9d4c0ffee5e2a9d4c0ffee5e2a9d4c0ffee0" });
    expect(gatesOf(app, consumer).coordination?.speculative).toMatchObject([{ revisionLabel: "r1", commitSha: "5e2a9d4c0ffee5e2a9d4c0ffee5e2a9d4c0ffee0" }]);
  });

  it("is derived for a local contract too, and disappears when the agreement is revoked", () => {
    const app = env.workspace("app");
    const producer = app.createIssue({ title: "Local API" });
    editSource(app, producer.id, { action: "agree", definition: SDK }, "sam");
    const consumer = app.createIssue({ title: "Local consumer" });
    contract(app, producer, consumer);
    expect(gatesOf(app, consumer).coordination?.speculative).toMatchObject([{ producerWorkspace: "app", producerRepositoryId: null, revisionLabel: null }]);

    editSource(app, producer.id, { action: "revoke", reason: "Shape changes" }, "sam");
    const read = gatesOf(app, consumer);
    expect(read.coordination?.speculative).toBeUndefined();
    expect(read.coordination).toMatchObject({ dependencies: "Waiting" });
    expect(read.contractHolds).toMatchObject([{ state: "revoked", revokedBy: "sam", revokedReason: "Shape changes", sourceName: "SDK contract" }]);
  });
});

describe("a contract revoked mid-claim", () => {
  it("keeps the claim, says so to the agent and shows a notice", () => {
    const { lib, app, producer, consumer } = pair();
    contract(app, producer, consumer);
    editSource(lib, producer.id, { action: "agree" }, "sam");
    app.checkoutIssue(consumer.id, "bot");
    editSource(lib, producer.id, { action: "revoke", reason: "The paging shape changes." }, "lee");

    const issue = app.getIssue(consumer.id);
    const read = ticketCoordination(app, issue);
    expect(read.coordination).toMatchObject({ dependencies: "Clear", agreementRevoked: [{
      producerIdentifier: producer.identifier, sourceName: "SDK contract", state: "revoked", by: "lee",
      at: expect.any(String), reason: "The paging shape changes.",
    }] });
    expect(read.coordination?.speculative).toBeUndefined();
    expect(read.coordination?.guidanceLines).toEqual([
      `Its contract is no longer agreed. lee revoked the agreement on SDK contract (${producer.identifier}): The paging shape changes. `
      + "Your claim stays intact; check with the team before finishing or release at your next handoff.",
    ]);
    expect(app.getIssue(consumer.id).checkoutAgent).toBe("bot");

    const fields = drawer(app, issue, read, null, null);
    expect(fields.coordination?.notices).toEqual([expect.objectContaining({
      kind: "agreement_revoked", tone: "warn", heading: "Its contract is no longer agreed",
      body: expect.stringMatching(/^lee revoked the agreement on SDK contract.*\. bot keeps the claim\.$/),
      actions: [{ verb: "open", label: `Open ${producer.identifier}` }],
    })]);
  });

  it("keeps the claim when the producer is cancelled", () => {
    const { lib, app, producer, consumer } = pair();
    contract(app, producer, consumer);
    editSource(lib, producer.id, { action: "agree" }, "sam");
    app.checkoutIssue(consumer.id, "bot");
    lib.updateIssue(producer.id, { status: "cancelled" });

    const read = gatesOf(app, consumer);
    expect(read.coordination).toMatchObject({ dependencies: "Clear",
      agreementRevoked: [{ state: "cancelled", by: null, reason: null, at: expect.any(String) }] });
    expect(read.coordination?.guidanceLines).toEqual([
      `Its contract is no longer agreed. ${producer.identifier} (SDK contract) was cancelled. `
      + "Your claim stays intact; check with the team before finishing or release at your next handoff.",
    ]);
  });

  it("is not reported before a claim: the ticket just waits", () => {
    const { lib, app, producer, consumer } = pair();
    contract(app, producer, consumer);
    editSource(lib, producer.id, { action: "agree" }, "sam");
    editSource(lib, producer.id, { action: "revoke", reason: "No" }, "lee");
    const read = gatesOf(app, consumer).coordination!;
    expect(read.dependencies).toBe("Waiting");
    expect(read.agreementRevoked).toBeUndefined();
  });
});

describe("what the agent is told", () => {
  const ctx = { ref: "APP-7" };

  it("words each block as the spec does", () => {
    expect(renderCoordinationBrief({ ...ctx, speculative: [{ producerIdentifier: "LIB-3", sourceName: "SDK contract", revisionLabel: "r1", commitSha: "5e2a9d4c0ffee" }] })).toBe(
      "You are working speculatively.\n"
      + "APP-7 is built against SDK contract r1 (5e2a9d4), which LIB-3 has agreed and not finished. Do not treat LIB-3 as done. If r1 changes you will be asked to check again.");
    expect(renderCoordinationBrief({ ...ctx, speculative: [{ producerIdentifier: "LIB-3", sourceName: "SDK", revisionLabel: null, commitSha: null }] })).toBe(
      "You are working speculatively.\n"
      + "APP-7 is built against SDK, which LIB-3 has agreed and not finished. Do not treat LIB-3 as done. If it changes you will be asked to check again.");
    expect(renderCoordinationBrief({ ...ctx, speculative: [{ producerIdentifier: "LIB-3", sourceName: "SDK", revisionLabel: "5e2a9d4", commitSha: "5e2a9d4c0ffee" }] }))
      .toContain("built against SDK 5e2a9d4, which");
    expect(renderCoordinationBrief({ ...ctx, overlaps: [{ otherRef: "APP-9", otherAgent: "codex", files: ["src/api.ts"] }] })).toBe(
      "Overlap.\nAPP-9 (codex) is changing src/api.ts too. Keep your change to that file small and say so in your worklog.");
    expect(renderCoordinationBrief({ ...ctx, overlaps: [{ otherRef: "APP-9", otherAgent: null, files: ["a.ts", "b.ts", "c.ts"] }] })).toBe(
      "Overlap.\nAPP-9 is changing a.ts, b.ts and c.ts too. Keep your change to those files small and say so in your worklog.");
    expect(renderCoordinationBrief({ ...ctx, agreementRevoked: [{ producerIdentifier: "LIB-3", sourceName: "SDK", state: "revoked", by: "lee", reason: null }] })).toBe(
      "Its contract is no longer agreed. lee revoked the agreement on SDK (LIB-3). Your claim stays intact; check with the team before finishing or release at your next handoff.");
    expect(renderCoordinationBrief({ ...ctx, releaseRequested: { by: "vp", otherRef: "APP-9", files: ["src/api.ts", "src/db.ts"] } })).toBe(
      "Deferred. vp deferred APP-7 because it overlaps APP-9 on src/api.ts and src/db.ts. "
      + "Checkpoint your current work and release APP-7 at your next handoff; it will be held until APP-9 is done.");
  });

  it("puts the most pressing block first and says nothing when nothing applies", () => {
    expect(coordinationGuidanceSections({
      ...ctx, overlaps: [{ otherRef: "APP-9", otherAgent: null, files: ["a.ts"] }],
      speculative: [{ producerIdentifier: "LIB-3", sourceName: "SDK", revisionLabel: "r1", commitSha: null }],
      agreementRevoked: [{ producerIdentifier: "LIB-4", sourceName: null, state: "cancelled", by: null, reason: null }],
      releaseRequested: { by: "vp", otherRef: "APP-9", files: ["a.ts"] },
    }).map(section => section.kind)).toEqual(["release_requested", "agreement_revoked", "speculative", "overlap"]);
    expect(renderCoordinationBrief({ ...ctx, speculative: [], overlaps: [{ otherRef: "X-1", otherAgent: null, files: [] }] })).toBe("");
    expect(renderCoordinationBrief(null)).toBe("");
  });

  it("adds a Coordination section to the run brief only when a block applies", () => {
    const input: BriefInput = { ref: "APP-7", title: "Consume", workspace: "/w", db: "/w/db", runId: "run", actor: "bot", finish: "in_review", instructions: null };
    const plain = buildBrief(input);
    expect(buildBrief({ ...input, coordination: null })).toBe(plain);
    expect(buildBrief({ ...input, coordination: { ref: "APP-7", speculative: [], overlaps: [] } })).toBe(plain);
    expect(plain).not.toContain("## Coordination");

    const brief = buildBrief({ ...input, coordination: { ref: "APP-7", speculative: [{ producerIdentifier: "LIB-3", sourceName: "SDK", revisionLabel: "r1", commitSha: null }] } });
    const tracker = brief.indexOf("## The tracker");
    const section = brief.indexOf("## Coordination\n\nYou are working speculatively.\nAPP-7 is built against SDK r1");
    expect(tracker).toBeGreaterThan(0);
    expect(section).toBeGreaterThan(tracker);
    expect(brief.indexOf("## Steps")).toBeGreaterThan(section);
    // Everything else is untouched.
    expect(brief.replace(/\n## Coordination\n\n[\s\S]*?\n(?=\n## Steps)/, "")).toBe(plain);
  });
});

describe("the drawer and the stream cards", () => {
  function speculativeTicket() {
    const { lib, app, producer, consumer } = pair();
    contract(app, producer, consumer);
    editSource(lib, producer.id, { action: "agree" }, "sam");
    verify(app, consumer, sourceOf(lib, producer), { number: 1 });
    const goal = app.createIssue({ title: "Rollout", kind: "milestone", acceptanceCriteria: ["Works"] });
    app.milestones().addMember(goal.id, consumer.id, {}, "vp");
    return { lib, app, producer, consumer, goal };
  }

  it("reads Clear · speculative and Current · r1, speculative, with a Speculative notice", () => {
    const { app, producer, consumer, goal } = speculativeTicket();
    const issue = app.getIssue(consumer.id);
    const fields = drawer(app, issue, ticketCoordination(app, issue), null, goal.id);
    expect(fields.readiness).toMatchObject({
      dependencies: { text: "Clear · speculative" },
      compatibility: { text: "Current · r1, speculative" },
    });
    expect(fields.coordination?.notices).toEqual([expect.objectContaining({
      kind: "speculative", tone: "neutral", heading: "Speculative",
      body: `Built against SDK contract r1, which ${producer.identifier} has agreed and not finished. If r1 changes, this ticket is asked to check again.`,
      source: expect.objectContaining({ ref: producer.identifier, workspace: "lib", name: "SDK contract" }),
    })]);
  });

  it("ranks overlap cards before Speculative and shows at most three", () => {
    const { app, consumer } = speculativeTicket();
    const overlap = (ref: string): OverlapNotice => ({ kind: "overlap", tone: "neutral", heading: "Overlap", body: `${ref} changes a.ts too.`,
      note: null, actions: [], link: null, revision: null, source: null, overlap: { ref, workspace: "app", agent: null, files: ["a.ts"] } });
    const standing = issueStandingOf(app, consumer)!;
    const ref = refOf(app, consumer);
    expect(standing.notices(ref, [overlap("APP-90")]).map(card => card.kind)).toEqual(["overlap", "speculative"]);
    expect(standing.notices(ref, ["APP-90", "APP-91", "APP-92"].map(overlap)).map(card => card.kind)).toEqual(["overlap", "overlap", "overlap"]);
    const issue = app.getIssue(consumer.id);
    const fields = drawer(app, issue, ticketCoordination(app, issue), null, null, { overlaps: [overlap("APP-90")] });
    expect(fields.coordination?.notices?.map(card => card.kind)).toEqual(["overlap", "speculative"]);
  });

  function page(store: WorkspaceStore, goal: Issue) {
    const view = store.milestones().get(goal.id);
    const work = milestoneWork([store], view.milestone.id);
    const index = pageRelations(store, new Map(), work);
    const standing = standingFromMemory(store, milestoneStandingRequest(index, work, milestoneSnapshots(store, [view.milestone.id])));
    const read = milestonePage(store, view, index, standing) as { coordination: {
      tickets: Array<{ identifier: string; cue?: { kind: string; text: string; producer?: unknown } }>;
      readiness: { rows: Array<{ cells: { compatibility: { text: string } } }>; all: { cells: { compatibility: { text: string } } } };
    } };
    const cue = (issue: Issue) => read.coordination.tickets.find(t => t.identifier === issue.identifier)?.cue;
    return { read, cue };
  }

  it("cues speculative over waits on, behind over speculative, and waits on agreement when only a contract holds", () => {
    const { lib, app, producer, consumer, goal } = speculativeTicket();
    const blocker = app.createIssue({ title: "Local prerequisite" });
    app.relation("set", { type: "blocks", producer: blocker.identifier, consumer: consumer.id });
    const unagreed = lib.createIssue({ title: "Draft API" });
    editSource(lib, unagreed.id, { action: "set", definition: { name: "Draft API", kind: "manual" } }, "sam");
    bumpSource(lib, unagreed.id, "Draft", "sam");
    const held = app.createIssue({ title: "Held consumer" });
    contract(app, unagreed, held);
    app.milestones().addMember(goal.id, held.id, {}, "vp");

    let { read, cue } = page(app, goal);
    expect(cue(consumer)).toEqual({ kind: "speculative", text: "speculative · r1", tone: "neutral",
      producer: { ref: producer.identifier, workspace: "lib", source: "SDK contract" } });
    expect(cue(held)).toMatchObject({ kind: "waits_on_agreement", text: "waits on agreement" });
    expect(read.coordination.readiness.rows[0]!.cells.compatibility.text).toBe("Current · r1, speculative");

    bumpSource(lib, producer.id, "Second cut", "sam");
    ({ read, cue } = page(app, goal));
    expect(cue(consumer)).toMatchObject({ kind: "behind", text: "behind · r1" });
  });
});
