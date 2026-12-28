/**
 * Reviews, checks and findings on a ticket (`core/flow-evidence-store.ts`, `core/flow-evidence.ts`):
 * who may record them, the session each is stamped with, what a reader gets, and what a ticket
 * without any still costs and says.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatementSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { recordEvidence, recordFinding, recordReview } from "../src/core/flow-evidence-store.js";
import { flowReviewRecords, reviewedSince, sessionIndependence, stageStamp, statedDisposition, ticketRecords } from "../src/core/flow-evidence.js";
import { addFlowRecord, createFlow, setTicketFlow } from "../src/core/flow-store.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { identityOptions, sessionStamp } from "../src/core/session-identity.js";
import { WorkspaceStore } from "../src/core/store.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import type { Issue } from "../src/core/types.js";

const RAW = "raw-private-session";
/** No agent: `process` is given, since the tests themselves may run under one. */
const NOBODY = { env: {}, process: null };
const claude = (id = RAW, program: string | null = "program") => ({ env: { CLAUDE_CODE_SESSION_ID: id }, process: program });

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
      session: null, process: null, flowId: null, versionId: null, stage: null, round: null,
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
    const check = recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 0, summary: "ok" }, "bot", NOBODY);
    const plan = store.plan();
    plan.upgradeRecords();
    const idea = plan.capture({ title: "Export to other formats" }, "sam", { person: { via: "plan_view" } }).id;
    const elsewhere = recordReview(store, other.identifier, { verdict: "pass", reviewer: "x", findings: 1 }, "reviewer", NOBODY);
    const refusals: Array<[() => unknown, RegExp]> = [
      [() => review({ verdict: "maybe" }), /one of pass, changes/],
      [() => review({ reviewer: " " }), /reviewer cannot be blank/],
      [() => review({ findings: 1.5 }), /whole number from 0/],
      [() => recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 0, summary: "" }, "bot", NOBODY), /summary cannot be blank/],
      [() => recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 0, summary: "x".repeat(4_001) }, "bot", NOBODY), /can hold 4000 characters/],
      [() => finding({ review: id, disposition: "wontfix" }), /fix-here, blocker, follow-up, independent, note-only/],
      [() => finding({ review: id, number: 3 }), /counted 2 findings, so it has no finding 3/],
      [() => finding({ review: id, number: 0 }), /whole number from 1/],
      [() => finding({ review: id, ticket: other.identifier }), /fix-here is not filed as a ticket/],
      [() => finding({ review: id, disposition: "follow-up", ticket: "APP-999" }), /APP-999/],
      [() => finding({ review: elsewhere.id }), /No review/],
      [() => finding({ review: id.slice(0, 4) }), /No review/],
      [() => finding({ review: check.id }), /No review/],
      [() => finding({ review: id, disposition: "blocker", ticket: ticket.identifier }), /is not filed as .* itself/],
      [() => finding({ review: id, disposition: "independent", ticket: idea }), /is an idea/],
      [() => recordReview(store, idea, { verdict: "pass", reviewer: "x", findings: 0 }, "reviewer", NOBODY), /recorded on a ticket, and an idea is not one/],
    ];
    for (const [write, message] of refusals) expect(write).toThrow(message);
    expect(ticketRecords(store.db, ticket.id)).toMatchObject({ reviews: [{ id }], evidence: [{ id: check.id }], findings: [] });
  });

  it("still says a finding was filed when its ticket is not on this device yet", () => {
    addFlowRecord(store, {
      issueId: ticket.id, type: "finding", flowId: null, versionId: null, stage: null, round: null, session: null, provider: null, model: null,
      data: { reviewId: "r", number: 1, disposition: "blocker", ticket: "not-here-yet", note: null },
    }, "bot");
    expect(ticketRecords(store.db, ticket.id)!.findings).toMatchObject([{ ticket: "not-here-yet", process: null }]);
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
    // The shell exports no model. Assuming Google can miss a same-provider review when Antigravity runs another vendor's model.
    ["Antigravity", { ANTIGRAVITY_CONVERSATION_ID: RAW }, "antigravity", "google"],
  ])("is %s's, hashed", (_name, env, harness, provider) => {
    expect(review({}, "reviewer", { env, process: "program" })).toMatchObject({ session: sessionRefOf(harness, RAW), process: "program", provider, model: null });
    const everything = ["flow_records", "events", "sync_outbox"].map((table) => JSON.stringify(store.db.prepare(`SELECT * FROM ${table}`).all())).join();
    expect(everything).toContain(sessionRefOf(harness, RAW));
    expect(everything).not.toContain(RAW);
  });

  it("is null when none is known, and then so are its provider and model", () => {
    const unknown = { session: null, sharedSession: false, process: "program", provider: null, model: null };
    expect(review({}, "reviewer", { env: {}, process: "program" })).toMatchObject(unknown);
    // The client names itself Codex, inside a shell that belongs to Claude Code: neither is the writer for certain.
    expect(sessionStamp({ ...claude(), clientName: "codex-mcp-client" })).toEqual(unknown);
    expect(sessionStamp({ env: { CLAUDE_CODE_SESSION_ID: RAW, CODEX_THREAD_ID: "inner" }, process: "program" })).toEqual(unknown);
  });

  it("is the Codex session a root thread and its descendants share, not each thread's own id", () => {
    const thread = (id: string, session?: string) => sessionStamp({ env: { CODEX_THREAD_ID: id, ...(session ? { CODEX_SESSION_ID: session } : {}) }, process: null }).session;
    expect(thread("root", "root")).toBe(sessionRefOf("codex", "root"));
    expect(thread("child", "root")).toBe(sessionRefOf("codex", "root"));
    expect(thread("older-build")).toBe(sessionRefOf("codex", "older-build"));
  });

  it("is what the ACP bridge says, with its provider and model, whether or not an account is set", () => {
    const home = mkdtempSync(join(tmpdir(), "staple-stamp-"));
    try {
      const key = "0".repeat(36);
      mkdirSync(join(home, "acp"));
      const env = { STAPLE_HOME: home, STAPLE_ACP_LINK: key, CLAUDE_CODE_SESSION_ID: RAW };
      const acp = { harness: "opencode", sessionRef: "0123456789abcdef", model: "gemini-3", provider: "google" };
      for (const account of [undefined, "studio"]) {
        writeFileSync(join(home, "acp", key), JSON.stringify({ ...acp, account }));
        expect(review({}, "reviewer", { env, process: null })).toMatchObject({ session: acp.sessionRef, provider: "google", model: "gemini-3" });
      }
      // The bridge's id is its own, not the one the Codex it starts shares with its sub-agents.
      writeFileSync(join(home, "acp", key), JSON.stringify({ ...acp, harness: "codex" }));
      expect(sessionStamp({ env: { STAPLE_HOME: home, STAPLE_ACP_LINK: key, CODEX_SESSION_ID: RAW }, process: null })).toMatchObject({ session: acp.sessionRef, sharedSession: false });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("whether a review is independent", () => {
  const stamp = (session: string | null, process: string | null, sharedSession = false) => ({ session, sharedSession, process });
  const built = [stamp("a", "one")];

  it("is not for a sub-agent, which shares its parent's environment", () => {
    const parent = claude();
    store.checkoutIssue(ticket.id, "bot", undefined, { attempt: identityOptions({}, parent) });
    const check = recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 0, summary: "ok" }, "bot", parent);
    expect(store.attemptSummary(ticket.id).current!.harness!.sessionRef).toBe(check.session);
    // Another name, another agent, one environment.
    const subAgent = review({ reviewer: "adversarial-reviewer" }, "sub-agent", { ...parent, env: { ...parent.env } });
    expect(subAgent).toMatchObject({ session: check.session, process: check.process });
    expect(sessionIndependence(subAgent, [check])).toBe("same");
    expect(sessionIndependence(review({}, "reviewer", claude("another", "elsewhere")), [check])).toBe("independent");
  });

  it.each([
    ["same", stamp("a", "two"), built],
    // The id was replaced (Claude Code's /clear), or none was given (Codex's MCP servers): the program is still the builder's.
    ["same", stamp("b", "one"), built],
    ["same", stamp(null, "one"), built],
    ["same", stamp("a", null), built],
    ["same", stamp("b", "two"), [stamp(null, null), stamp("c", "two")]],
    ["independent", stamp("b", "two"), built],
    ["independent", stamp("b", "two"), [...built, stamp("c", "three")]],
    ["unverified", stamp("b", null), built],
    ["unverified", stamp(null, "two"), built],
    ["unverified", stamp(null, null), [stamp(null, null)]],
    ["unverified", stamp("b", "two"), [...built, stamp("c", null)]],
    ["unverified", stamp("b", "two"), [...built, stamp(null, "three")]],
    ["unverified", stamp("b", "two"), []],
    // A session every sub-agent shares settles it, whatever the program, but only against another of its kind.
    ["independent", stamp("b", "one", true), [stamp("a", "one", true)]],
    ["independent", stamp("b", null, true), [stamp("a", null, true)]],
    ["same", stamp("a", "two", true), [stamp("a", "one", true)]],
    ["same", stamp("b", "one", true), built],
    ["same", stamp(null, "one"), [stamp("a", "one", true)]],
    ["same", stamp("b", "one", true), [stamp("a", "one", true), stamp("c", "one")]],
    ["unverified", stamp("b", null, true), built],
  ])("reads %s for %j against %j", (expected, one, worked) => {
    expect(sessionIndependence(one, worked)).toBe(expected);
  });

  describe("under one Codex program", () => {
    const codex = (env: NodeJS.ProcessEnv) => ({ env, process: "app-server" as string | null });
    const root = (id: string) => codex({ CODEX_THREAD_ID: id, CODEX_SESSION_ID: id });
    const check = (source: ReturnType<typeof codex>) => recordEvidence(store, ticket.identifier, { command: "npm test", exitCode: 0, summary: "ok" }, "bot", source);

    it("is for another root thread", () => {
      expect(sessionIndependence(review({}, "reviewer", root("two")), [check(root("one"))])).toBe("independent");
    });

    it("is not for a descendant, which has a thread of its own and its root's session", () => {
      const descendant = review({}, "sub-agent", codex({ CODEX_THREAD_ID: "child", CODEX_SESSION_ID: "one" }));
      expect(sessionIndependence(descendant, [check(root("one"))])).toBe("same");
    });

    it("is not for another thread when Codex reports the thread alone", () => {
      const thread = (id: string) => codex({ CODEX_THREAD_ID: id });
      expect(sessionIndependence(review({}, "reviewer", thread("two")), [check(thread("one"))])).toBe("same");
      expect(sessionIndependence(review({}, "reviewer", root("two")), [check(thread("one"))])).toBe("same");
    });

    it("is unverified inside a Claude Code shell, whose variables it inherits", () => {
      const nested = { env: { CLAUDE_CODE_SESSION_ID: RAW, CODEX_THREAD_ID: "two", CODEX_SESSION_ID: "two" }, process: "codex-exec" };
      expect(sessionIndependence(review({}, "reviewer", nested), [check(claude())])).toBe("unverified");
    });
  });

  it("reads a stage entry's stamp from its session and detail", () => {
    expect(stageStamp({ session: "a", detail: { process: "one" } })).toEqual(stamp("a", "one"));
    expect(stageStamp({ session: "a", detail: { process: "one", sharedSession: true } })).toEqual(stamp("a", "one", true));
    expect(stageStamp({ session: "a", detail: null })).toEqual(stamp("a", null));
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
      id: said.id, source: "comment", actor: "reviewer", at: said.createdAt, session: null, sharedSession: false, process: null, provider: null, model: null,
      flowId: null, versionId: null, stage: null, round: null,
      reviewer: "reviewer", verdict: null, findings: null, note: "two problems, see below",
    });
    expect(reviews.find((each) => each.source === "record")).toMatchObject({ id, session: sessionRefOf("claude_code", RAW) });
    expect(evidence).toEqual([]);
    const byNote = Object.fromEntries(findings.map(({ note, disposition }) => [note!.split(" ->")[0], disposition]));
    expect(byNote).toEqual({ "rows dropped": "fix-here", "slow query": "follow-up", naming: "note-only", retries: "blocker", "nobody answered this one": null });
  });

  it.each([
    ["dropped rows -> fixed here in 3f2a1bc", "fix-here"],
    ["dropped rows → fix here", "fix-here"],
    ["dropped rows -> **fix-here** (3f2a1bc)", "fix-here"],
    ["fix here — dropped rows. Fixed in 3f2a1bc", "fix-here"],
    ["[fix here] dropped rows", "fix-here"],
    ["[nit, note only] naming", "note-only"],
    ["naming. Disposition: note only; worth a look later.", "note-only"],
    ["naming -> note-only", "note-only"],
    ["naming -> noted (pre-existing)", "note-only"],
    ["slow query -> follow up APP-14", "follow-up"],
    ["slow query -> follow-up APP-14", "follow-up"],
    ["old copy -> independent APP-15", "independent"],
    ["retries -> blocker APP-16", "blocker"],
    // The arrow that is followed by an answer, wherever the others are.
    ["the map goes a -> b -> fixed here: it now goes b -> c", "fix-here"],
    ["first -> blocker APP-16, then -> noted", "blocker"],
    ["the editor loses text -> note-taking breaks", null],
    ["blocker rows are not sorted", null],
    ["independent review is still owed", null],
    ["a -> b is slow", null],
  ])("reads the answer stated in \"%s\"", (text, disposition) => {
    expect(statedDisposition(text)).toBe(disposition);
  });

  it("starts at an instant", () => {
    const early = comment("review: early");
    store.db.prepare("UPDATE comments SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(early.id);
    expect(flowReviewRecords(store.db, ticket.id).reviews.map(({ id }) => id)).toEqual([early.id]);
    expect(reviewedSince(store.db, ticket.id, "2026-02-01T00:00:00.000Z")).toBe(false);
    const { at } = review();
    expect(reviewedSince(store.db, ticket.id, at)).toBe(true);
    expect(reviewedSince(store.db, ticket.id, "2999-01-01T00:00:00.000Z")).toBe(false);
  });
});

describe("what was taken back", () => {
  const PERSON = { person: { via: "cli" } } as const;
  const WHY = { reason: "a mistake" };
  beforeEach(() => store.setSetting("labs.retraction", true, "sam", PERSON.person));

  it("counts no retracted comment as a review or a finding, until it is restored", () => {
    store.checkoutIssue(ticket.id, "bot");
    const review = store.addComment(ticket.id, "review: the wrong branch", "bot", "agent");
    const finding = store.addComment(ticket.id, "finding: rows dropped -> fixed here", "bot", "agent");
    const read = () => {
      const { reviews, findings } = flowReviewRecords(store.db, ticket.id);
      return { reviews: reviews.map(({ id }) => id), findings: findings.map(({ id }) => id), reviewed: reviewedSince(store.db, ticket.id, "") };
    };
    expect(read()).toEqual({ reviews: [review.id], findings: [finding.id], reviewed: true });
    for (const { id } of [review, finding]) store.retractComment(id, WHY, "bot");
    expect(read()).toEqual({ reviews: [], findings: [], reviewed: false });
    for (const { id } of [review, finding]) store.restoreComment(id, PERSON, "sam");
    expect(read()).toEqual({ reviews: [review.id], findings: [finding.id], reviewed: true });
  });

  it("hides a voided ticket's records from every feed, and takes no more of them", () => {
    review();
    const feed = () => store.listEvents(0, 1000).filter(({ kind }) => kind === "review_recorded").length;
    expect(feed()).toBe(1);
    store.voids().void(ticket.id, WHY, "sam", PERSON);
    expect(feed()).toBe(0);
    expect(() => review()).toThrow(/was voided by sam/);
    // Named by its own ref it is still read, as its comments are, so a person can judge the void.
    expect(store.context(ticket.id).flowRecords!.reviews).toHaveLength(1);
    store.voids().restore(ticket.id, "sam", PERSON);
    expect(feed()).toBe(1);
    expect(review()).toMatchObject({ ref: ticket.identifier });
  });

  it("does not name a voided ticket a finding was filed as, and keeps the answer", () => {
    const { id } = review();
    const filed = store.createIssue({ title: "Rows are dropped" });
    finding({ review: id, disposition: "follow-up", ticket: filed.identifier });
    const read = () => store.context(ticket.id).flowRecords!.findings.map(({ disposition, ticket: ref }) => [disposition, ref]);
    expect(read()).toEqual([["follow-up", filed.identifier]]);
    store.voids().void(filed.id, WHY, "sam", PERSON);
    expect(read()).toEqual([["follow-up", null]]);
    expect(() => finding({ review: id, disposition: "follow-up", ticket: filed.identifier })).toThrow(/was voided by sam/);
    store.voids().restore(filed.id, "sam", PERSON);
    expect(read()).toEqual([["follow-up", filed.identifier]]);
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

  it("holds the newest 20 records, and says how to read the ones before", () => {
    const at = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
    for (let index = 1; index <= 45; index++) {
      const { id } = recordEvidence(store, ticket.identifier, { command: `check ${index}`, exitCode: 0, summary: "ok" }, "bot", NOBODY);
      store.db.prepare("UPDATE flow_records SET at = ? WHERE id = ?").run(at(index), id);
    }
    const page = (recordsBefore?: number) => {
      const { evidence, page: where } = store.context(ticket.id, { recordsBefore }).flowRecords!;
      return [evidence.length, evidence[0]!.command, evidence.at(-1)!.command, where];
    };
    expect(page()).toEqual([20, "check 26", "check 45", { total: 45, before: 25 }]);
    expect(page(25)).toEqual([20, "check 6", "check 25", { total: 45, before: 5 }]);
    expect(page(5)).toEqual([5, "check 1", "check 5", { total: 45, before: 0 }]);
    expect(flowReviewRecords(store.db, ticket.id).evidence).toHaveLength(45);
  });

  it("costs one read more than it did, two with filed findings, however many there are; a list costs none", () => {
    const reading = () => statements(() => store.context(ticket.id));
    // The first read of a connection also asks once which columns it has (`hasColumn`).
    reading();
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
