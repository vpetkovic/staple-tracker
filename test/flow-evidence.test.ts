/**
 * Reviews, checks and findings on a ticket (`core/flow-evidence-store.ts`, `core/flow-evidence.ts`):
 * who may record them, the session each is stamped with, what a reader gets, and what a ticket
 * without any still costs and says.
 */
import { StatementSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { flowReviewRecords, reviewedSince, sessionIndependence, ticketRecords } from "../src/core/flow-evidence.js";
import { createFlow, setTicketFlow } from "../src/core/flow-store.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { identityOptions, sessionStamp } from "../src/core/session-identity.js";
import { WorkspaceStore } from "../src/core/store.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import type { Issue } from "../src/core/types.js";

const RAW = "raw-private-session";
const NOBODY = { env: {} };
const claude = (id = RAW) => ({ env: { CLAUDE_CODE_SESSION_ID: id } });

let store: WorkspaceStore;
let ticket: Issue;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
  ticket = store.createIssue({ title: "Export the report" });
});

const review = (change: Partial<Parameters<typeof recordReview>[2]> = {}, actor = "reviewer", source: Parameters<typeof recordReview>[4] = NOBODY) =>
  recordReview(store, ticket.identifier, { verdict: "changes", reviewer: "security", findings: 2, ...change }, actor, source);
const finding = (change: Partial<Parameters<typeof recordFinding>[2]>) =>
  recordFinding(store, ticket.identifier, { review: "", number: 1, disposition: "fix-here", ...change }, "bot", NOBODY);

describe("recording", () => {
  it("takes a review from someone who does not hold the ticket, and leaves the claim alone", () => {
    store.checkoutIssue(ticket.id, "bot");
    const written = review({ note: "  The export drops rows.  " });
    expect(written).toMatchObject({
      ref: ticket.identifier, source: "record", actor: "reviewer", reviewer: "security", verdict: "changes", findings: 2, note: "The export drops rows.",
      flowId: null, versionId: null, stage: null, round: null,
    });
    expect(store.getIssue(ticket.id)).toMatchObject({ checkoutAgent: "bot", status: "in_progress" });
  });

  it("says where the ticket was in its flow", () => {
    const flow = createFlow(store, {}, "sam");
    setTicketFlow(store, ticket.id, { flowId: flow.id, flowVersionId: "fv_1", flowStage: "security", flowRound: 2, flowCapExtra: null }, null, "bot");
    expect(review()).toMatchObject({ flowId: flow.id, versionId: "fv_1", stage: "security", round: 2 });
  });

  it("answers a finding of a review on this ticket, and keeps every answer", () => {
    const { id } = review();
    const filed = store.createIssue({ title: "Rows are dropped" });
    finding({ review: id.slice(0, 8), number: 2, disposition: "blocker", ticket: filed.identifier });
    finding({ review: id, number: 2, disposition: "note-only", note: "Only in the preview" });
    // The filed ticket is kept by id, and reads by the number it has now.
    store.db.prepare("UPDATE issues SET identifier = 'APP-90' WHERE id = ?").run(filed.id);
    const { findings } = ticketRecords(store.db, ticket.id)!;
    expect(findings).toHaveLength(2);
    expect(findings.find((each) => each.disposition === "blocker")).toMatchObject({ reviewId: id, number: 2, ticket: "APP-90", note: null });
    expect(findings.find((each) => each.disposition === "note-only")).toMatchObject({ reviewId: id, number: 2, ticket: null, note: "Only in the preview" });
  });

  it("refuses what no reader could use", () => {
    const { id } = review();
    const other = store.createIssue({ title: "Another ticket" });
    const elsewhere = recordReview(store, other.identifier, { verdict: "pass", reviewer: "x", findings: 1 }, "reviewer", NOBODY);
    const refusals: Array<[() => unknown, RegExp]> = [
      [() => review({ verdict: "maybe" }), /one of pass, changes/],
      [() => review({ reviewer: " " }), /reviewer cannot be blank/],
      [() => review({ findings: 1.5 }), /whole number from 0/],
      [() => recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 0, summary: "" }, "bot", NOBODY), /summary cannot be blank/],
      [() => recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 0, summary: "x".repeat(16_385) }, "bot", NOBODY), /can hold 16384 characters/],
      [() => finding({ review: id, disposition: "wontfix" }), /fix-here, blocker, follow-up, independent, note-only/],
      [() => finding({ review: id, number: 3 }), /counted 2 findings, so it has no finding 3/],
      [() => finding({ review: id, number: 0 }), /whole number from 1/],
      [() => finding({ review: id, ticket: other.identifier }), /fix-here is not filed as a ticket/],
      [() => finding({ review: id, disposition: "follow-up", ticket: "APP-999" }), /APP-999/],
      [() => finding({ review: elsewhere.id }), /No review/],
      [() => finding({ review: id.slice(0, 4) }), /No review/],
    ];
    for (const [write, message] of refusals) expect(write).toThrow(message);
    expect(ticketRecords(store.db, ticket.id)).toMatchObject({ reviews: [{ id }], evidence: [], findings: [] });
  });

  it("puts each record on the timeline without its long texts", () => {
    const { id } = review({ note: "long" });
    recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 1, summary: "2 failed" }, "bot", NOBODY);
    const events = store.db.prepare("SELECT kind, actor, payload FROM events WHERE kind LIKE '%_recorded' ORDER BY seq").all() as Array<{ kind: string; actor: string; payload: string }>;
    expect(events.map(({ payload, ...event }) => ({ ...event, ...JSON.parse(payload) }))).toEqual([
      { kind: "review_recorded", actor: "reviewer", identifier: ticket.identifier, recordId: id, reviewer: "security", verdict: "changes", findings: 2 },
      { kind: "evidence_recorded", actor: "bot", identifier: ticket.identifier, recordId: expect.any(String), exitCode: 1 },
    ]);
  });
});

describe("the session a record is stamped with", () => {
  it.each([
    ["Claude Code", { CLAUDE_CODE_SESSION_ID: RAW }, "claude_code", "anthropic"],
    ["Codex", { CODEX_THREAD_ID: RAW }, "codex", "openai"],
    ["Gemini CLI", { GEMINI_SESSION_ID: RAW }, "gemini", "google"],
    // It runs several providers' models, so the harness does not say which.
    ["Antigravity", { ANTIGRAVITY_CONVERSATION_ID: RAW }, "antigravity", null],
  ])("is %s's, hashed", (_name, env, harness, provider) => {
    expect(review({}, "reviewer", { env })).toMatchObject({ session: sessionRefOf(harness, RAW), provider, model: null });
    const everything = ["flow_records", "events", "sync_outbox"].map((table) => JSON.stringify(store.db.prepare(`SELECT * FROM ${table}`).all())).join();
    expect(everything).toContain(sessionRefOf(harness, RAW));
    expect(everything).not.toContain(RAW);
  });

  it("is null when none is known, and then neither is anything else", () => {
    const unknown = { session: null, provider: null, model: null };
    expect(review()).toMatchObject(unknown);
    // The client names itself Codex, inside a shell that belongs to Claude Code: neither is the writer for certain.
    expect(sessionStamp({ ...claude(), clientName: "codex-mcp-client" })).toEqual(unknown);
    expect(sessionStamp({ env: { CLAUDE_CODE_SESSION_ID: RAW, CODEX_THREAD_ID: "inner" } })).toEqual(unknown);
  });

  it("is the same for a sub-agent that shares its parent's environment, which is then no independent reviewer", () => {
    const parent = claude();
    store.checkoutIssue(ticket.id, "bot", undefined, { attempt: identityOptions({}, parent) });
    const worked = [store.attemptSummary(ticket.id).current!.harness!.sessionRef];
    // Another name, another agent, one environment.
    const subAgent = review({ reviewer: "adversarial-reviewer" }, "sub-agent", { env: { ...parent.env } });
    expect(subAgent.session).toBe(worked[0]);
    expect(sessionIndependence(subAgent.session, worked)).toBe("same");
    expect(sessionIndependence(review({}, "reviewer", claude("another")).session, worked)).toBe("independent");
  });

  it("vouches for nothing when either side is unknown", () => {
    expect(sessionIndependence(null, ["a"])).toBe("unverified");
    expect(sessionIndependence("b", [])).toBe("unverified");
    expect(sessionIndependence("b", ["a", null])).toBe("unverified");
    expect(sessionIndependence("a", ["a", null])).toBe("same");
  });
});

describe("reading", () => {
  const comment = (body: string, author = "bot") => store.addComment(ticket.id, body, author, "agent");

  it("reads the comments that recorded reviews before, as ones no session vouches for", () => {
    comment("Milestone: review: later");
    const said = comment("review: two problems, see below", "reviewer");
    comment(" Finding: rows dropped -> fixed here in 3f2a1bc");
    comment("finding: slow query -> follow-up APP-14");
    comment("finding: naming -> noted");
    comment("finding: retries -> Blocker (APP-15)");
    comment("finding: nobody answered this one");
    const { id } = review({}, "reviewer", claude());
    const { reviews, evidence, findings } = flowReviewRecords(store.db, ticket.id);
    expect(reviews).toHaveLength(2);
    expect(reviews.find((each) => each.source === "comment")).toEqual({
      id: said.id, source: "comment", actor: "reviewer", at: said.createdAt, session: null, provider: null, model: null,
      flowId: null, versionId: null, stage: null, round: null,
      reviewer: "reviewer", verdict: null, findings: null, note: "two problems, see below",
    });
    expect(reviews.find((each) => each.source === "record")).toMatchObject({ id, session: sessionRefOf("claude_code", RAW) });
    expect(evidence).toEqual([]);
    const byNote = Object.fromEntries(findings.map(({ note, disposition }) => [note!.split(" ->")[0], disposition]));
    expect(byNote).toEqual({ "rows dropped": "fix-here", "slow query": "follow-up", naming: "note-only", retries: "blocker", "nobody answered this one": null });
  });

  it("starts at an instant, and leaves out a comment that was taken back", () => {
    const early = comment("review: early");
    store.db.prepare("UPDATE comments SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(early.id);
    const retracted = comment("review: mistaken");
    store.db.prepare("UPDATE comments SET deleted_at = created_at, body = '' WHERE id = ?").run(retracted.id);
    expect(flowReviewRecords(store.db, ticket.id).reviews.map(({ id }) => id)).toEqual([early.id]);
    expect(reviewedSince(store.db, ticket.id, "2026-02-01T00:00:00.000Z")).toBe(false);
    const { at } = review();
    expect(reviewedSince(store.db, ticket.id, at)).toBe(true);
    expect(reviewedSince(store.db, ticket.id, "2999-01-01T00:00:00.000Z")).toBe(false);
  });
});

describe("a ticket's context", () => {
  /** Every statement `read` runs. */
  function statements(read: () => unknown): string[] {
    const proto = StatementSync.prototype as unknown as Record<"all" | "get", (...args: unknown[]) => unknown>;
    const { all, get } = proto;
    const ran: string[] = [];
    for (const [verb, original] of [["all", all], ["get", get]] as const) {
      proto[verb] = function (this: { sourceSQL: string }, ...args: unknown[]) {
        ran.push(this.sourceSQL);
        return original.apply(this, args);
      };
    }
    try {
      read();
    } finally {
      Object.assign(proto, { all, get });
    }
    return ran;
  }

  it("says nothing of records on a ticket without any, comments or not", () => {
    store.addComment(ticket.id, "review: looks fine", "reviewer", "agent");
    expect(store.context(ticket.id)).not.toHaveProperty("flowRecords");
    review();
    expect(store.context(ticket.id).flowRecords).toMatchObject({ reviews: [{ reviewer: "security" }], evidence: [], findings: [] });
  });

  it("costs one read more than it did, two with filed findings, however many there are; a list costs none", () => {
    const reading = () => statements(() => store.context(ticket.id));
    const without = reading();
    expect(without.filter((sql) => sql.includes("flow_records"))).toHaveLength(1);
    const { id } = review({ findings: 9 });
    expect(reading()).toHaveLength(without.length);
    for (let number = 1; number <= 9; number++) {
      const filed = store.createIssue({ title: `Finding ${number}` });
      finding({ review: id, number, disposition: "follow-up", ticket: filed.identifier });
    }
    expect(reading()).toHaveLength(without.length + 1);
    expect(statements(() => store.listIssuesPage({}, { limit: 50, offset: 0 })).filter((sql) => sql.includes("flow_records"))).toEqual([]);
  });
});
