/**
 * Reverting, retracting and restoring a document (`core/document-retraction.ts`): each is a new
 * revision, never an edit of an old one, so the history keeps what was wrong and who took it back.
 * A retracted head reads as no document at all, everywhere a document is read.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readWorkspaceRows } from "../src/core/analytics/rows.js";
import { catchupReport } from "../src/core/catchup.js";
import { ExternalWork } from "../src/core/integrations/external-work.js";
import { WorkspaceStore } from "../src/core/store.js";
import { StapleError } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";
import { ticketCard, ticketCardText } from "../src/mcp-ticket-card.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const PERSON = { person: { via: "test" } } as const;
const AGENT = "agent-a";
const OTHER = "agent-b";

let home: string;
let store: WorkspaceStore;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-doc-retraction-"));
  process.env.STAPLE_HOME = home;
  store = initWorkspace({ global: true, slug: "docs" }).store;
  labs(true);
});
afterEach(() => {
  store.db.close();
  rmSync(home, { recursive: true, force: true });
});

const labs = (on: boolean) => store.setSetting("labs.retraction", on, "vp", { via: "settings" });

function refusal(run: () => unknown): StapleError {
  try {
    run();
  } catch (error) {
    if (error instanceof StapleError) return error;
    throw error;
  }
  throw new Error("nothing was refused");
}

const ticket = (title = "Ship it"): string => store.createIssue({ title }).identifier;
const put = (ref: string, key: string, body: string, author: string | null, extra: { instructions?: boolean } = {}) => store.putDocument(ref, key, body, { author, ...extra });
/** A ticket `AGENT` holds. */
const held = (title?: string): string => {
  const ref = ticket(title);
  store.checkoutIssue(ref, AGENT);
  return ref;
};
const eventsOf = (ref: string, ...kinds: string[]) => {
  const { id } = store.getIssue(ref);
  return store.listEvents(0, 1000).filter((event) => event.issueId === id && kinds.includes(event.kind));
};
const raw = (ref: string, key: string) =>
  store.db
    .prepare("SELECT revision, body, author, change_summary AS summary, instructions, retracted FROM document_revisions WHERE issue_id = ? AND key = ? ORDER BY revision")
    .all(store.getIssue(ref).id, key);

describe("the plain restore of an old revision", () => {
  it("takes the revision's instruction flag with its body, both ways", () => {
    const ref = ticket();
    put(ref, "rules", "notes only", "vp");
    put(ref, "rules", "everyone does this", "vp", { instructions: true });
    // An ordinary revision comes back as an ordinary one: it stops binding the tickets beneath.
    expect(store.restoreDocumentRevision(ref, "rules", 1, "vp")).toMatchObject({ revision: 3, instructions: false });
    expect(store.instructions(ref)).toEqual([]);
    expect(store.restoreDocumentRevision(ref, "rules", 2, "vp")).toMatchObject({ revision: 4, instructions: true });
    expect(store.instructions(ref).map((entry) => entry.body)).toEqual(["everyone does this"]);
  });

  it("needs no experiment and no reason, as before", () => {
    labs(false);
    const ref = ticket();
    put(ref, "plan", "one", "vp");
    put(ref, "plan", "two", "vp");
    expect(store.restoreDocumentRevision(ref, "plan", 1, "vp").revision).toBe(3);
    expect(store.listDocumentRevisions(ref, "plan")[0]).toMatchObject({ changeSummary: "restore revision 1", author: "vp" });
  });

  it("neither brings a retracted document back nor puts a retraction forward", () => {
    const ref = ticket();
    put(ref, "plan", "one", "vp");
    store.retractDocument(ref, "plan", { reason: "wrong", ...PERSON }, "vp");
    expect(refusal(() => store.restoreDocumentRevision(ref, "plan", 1, "vp")).message).toMatch(/is retracted/);
    store.restoreDocument(ref, "plan", PERSON, "vp");
    expect(refusal(() => store.restoreDocumentRevision(ref, "plan", 2, "vp")).message).toMatch(/revision 2 .*is a retraction/i);
    expect(store.getDocument(ref, "plan")).toMatchObject({ revision: 3, body: "one" });
  });
});

describe("revert", () => {
  it("writes the older revision forward as a new one, with its flag, its reason and its event", () => {
    const ref = ticket();
    put(ref, "rules", "right", "vp");
    put(ref, "rules", "wrong", AGENT, { instructions: true });
    expect(store.revertDocument(ref, "rules", 1, { reason: "  wrong rules ", ...PERSON }, "vp")).toEqual({ key: "rules", revision: 3, instructions: false, revertedTo: 1 });
    expect(raw(ref, "rules")).toEqual([
      { revision: 1, body: "right", author: "vp", summary: null, instructions: 0, retracted: 0 },
      { revision: 2, body: "wrong", author: AGENT, summary: null, instructions: 1, retracted: 0 },
      { revision: 3, body: "right", author: "vp", summary: "revert to revision 1: wrong rules", instructions: 0, retracted: 0 },
    ]);
    expect(eventsOf(ref, "document_reverted").map((event) => [event.actor, event.payload])).toEqual([["vp", { key: "rules", revision: 3, to: 1, reason: "wrong rules", via: "test" }]]);
    // One write, one narration: not also an ordinary update.
    expect(eventsOf(ref, "doc_updated")).toHaveLength(2);
    expect(store.instructions(ref)).toEqual([]);
    expect(eventsOf(ref, "instructions_changed").at(-1)!.payload).toMatchObject({ key: "rules", revision: 3, instructions: false, was: true });
  });

  it("refuses a stale base, a missing revision, the current one, and a retraction, writing nothing", () => {
    const ref = ticket();
    put(ref, "plan", "one", "vp");
    put(ref, "plan", "two", "vp");
    const base = refusal(() => store.revertDocument(ref, "plan", 1, { reason: "r", baseRevision: 1, ...PERSON }, "vp"));
    expect([base.code, base.detail]).toEqual(["revision_conflict", { currentRevision: 2 }]);
    expect(refusal(() => store.revertDocument(ref, "plan", 9, { reason: "r", ...PERSON }, "vp")).code).toBe("not_found");
    expect(refusal(() => store.revertDocument(ref, "plan", 2, { reason: "r", ...PERSON }, "vp")).message).toMatch(/already the current revision/);
    expect(refusal(() => store.revertDocument(ref, "none", 1, { reason: "r", ...PERSON }, "vp")).code).toBe("not_found");
    store.retractDocument(ref, "plan", { reason: "r", ...PERSON }, "vp");
    expect(refusal(() => store.revertDocument(ref, "plan", 1, { reason: "r", ...PERSON }, "vp")).message).toMatch(/is retracted/);
    store.restoreDocument(ref, "plan", PERSON, "vp");
    expect(refusal(() => store.revertDocument(ref, "plan", 3, { reason: "r", ...PERSON }, "vp")).message).toMatch(/is a retraction/);
    expect(store.listDocumentRevisions(ref, "plan")).toHaveLength(4);
  });
});

describe("retract and restore", () => {
  it("takes the document out as an empty revision and brings its last text and flag back as another", () => {
    const epic = store.createIssue({ title: "Epic", kind: "epic" }).identifier;
    const child = store.createIssue({ title: "Child", parent: epic }).identifier;
    put(epic, "rules", "draft", "vp");
    put(epic, "rules", "always do X", AGENT, { instructions: true });
    expect(store.instructions(child).map((entry) => entry.key)).toEqual(["rules"]);

    expect(store.retractDocument(epic, "rules", { reason: "never agreed", ...PERSON }, "vp")).toEqual({ key: "rules", revision: 3, restores: 2 });
    expect(raw(epic, "rules")[2]).toEqual({ revision: 3, body: "", author: "vp", summary: "never agreed", instructions: 0, retracted: 1 });
    expect(store.instructions(child)).toEqual([]);
    expect(eventsOf(epic, "document_retracted")[0]).toMatchObject({ actor: "vp", payload: { key: "rules", revision: 3, reason: "never agreed", via: "test" } });
    expect(eventsOf(epic, "instructions_changed").at(-1)!.payload).toMatchObject({ revision: 3, instructions: false, was: true });
    expect(store.retractedDocuments(epic)).toEqual([
      { key: "rules", title: null, revision: 3, by: "vp", at: expect.stringMatching(/^\d{4}-/), reason: "never agreed", restores: 2 },
    ]);

    expect(store.restoreDocument(epic, "rules", { reason: "it was agreed", ...PERSON }, "vp")).toEqual({ key: "rules", revision: 4, instructions: true, restoredFrom: 2 });
    expect(raw(epic, "rules")[3]).toEqual({ revision: 4, body: "always do X", author: "vp", summary: "restore revision 2: it was agreed", instructions: 1, retracted: 0 });
    expect(store.instructions(child).map((entry) => entry.body)).toEqual(["always do X"]);
    expect(eventsOf(epic, "retraction_restored")[0]!.payload).toEqual({ key: "rules", revision: 4, from: 2, reason: "it was agreed", via: "test" });
    expect(store.retractedDocuments(epic)).toEqual([]);
    // Every step is still in the history, the retraction marked.
    expect(store.listDocumentRevisions(epic, "rules").map((rev) => [rev.revision, rev.retracted])).toEqual([[4, false], [3, true], [2, false], [1, false]]);
  });

  it("restores the last text however often it was retracted before", () => {
    const ref = ticket();
    put(ref, "notes", "keep me", "vp");
    for (let round = 0; round < 2; round += 1) {
      store.retractDocument(ref, "notes", { reason: `round ${round}`, ...PERSON }, "vp");
      store.restoreDocument(ref, "notes", PERSON, "vp");
    }
    expect(store.getDocument(ref, "notes")).toMatchObject({ revision: 5, body: "keep me" });
  });

  it("reads no events: a device that joined from a snapshot has none", () => {
    const ref = ticket();
    put(ref, "notes", "keep me", "vp", { instructions: true });
    store.retractDocument(ref, "notes", { reason: "oops", ...PERSON }, "vp");
    store.db.exec("DELETE FROM events");
    expect(store.retractedDocuments(ref)).toMatchObject([{ key: "notes", by: "vp", reason: "oops", restores: 1 }]);
    expect(store.restoreDocument(ref, "notes", PERSON, "vp")).toMatchObject({ instructions: true, restoredFrom: 1 });
  });

  it("is refused twice over, and on a document that is not there or not retracted", () => {
    const ref = ticket();
    expect(refusal(() => store.retractDocument(ref, "plan", { reason: "r", ...PERSON }, "vp")).code).toBe("not_found");
    put(ref, "plan", "one", "vp");
    expect(refusal(() => store.restoreDocument(ref, "plan", PERSON, "vp"))).toMatchObject({ code: "conflict", message: expect.stringMatching(/is not retracted/) });
    expect(refusal(() => store.retractDocument(ref, "plan", { reason: "r", baseRevision: 7, ...PERSON }, "vp")).code).toBe("revision_conflict");
    store.retractDocument(ref, "plan", { reason: "r", ...PERSON }, "vp");
    expect(refusal(() => store.retractDocument(ref, "plan", { reason: "r", ...PERSON }, "vp"))).toMatchObject({ code: "conflict", message: expect.stringMatching(/already retracted/) });
  });

  it("gives way to a new document that takes nothing of it, its title included", () => {
    const epic = store.createIssue({ title: "Epic", kind: "epic" }).identifier;
    store.putDocument(epic, "rules", "wrong", { author: AGENT, title: "Rules nobody agreed" });
    store.retractDocument(epic, "rules", { reason: "r", ...PERSON }, "vp");
    expect(store.retractedDocuments(epic)).toMatchObject([{ title: "Rules nobody agreed" }]);
    // Restored, it is the same document, under its own title.
    store.restoreDocument(epic, "rules", PERSON, "vp");
    expect(store.getDocument(epic, "rules").title).toBe("Rules nobody agreed");
    store.retractDocument(epic, "rules", { reason: "r", ...PERSON }, "vp");
    put(epic, "rules", "right", OTHER, { instructions: true });
    expect(store.getDocument(epic, "rules").title).toBeNull();
    expect(store.listDocuments(epic).map((doc) => doc.title)).toEqual([null]);
    expect(store.instructions(epic).map((entry) => entry.title)).toEqual([null]);
    // And a later revision of the new one brings nothing back.
    put(epic, "rules", "right again", OTHER);
    expect(store.getDocument(epic, "rules").title).toBeNull();
    store.retractDocument(epic, "rules", { reason: "r", ...PERSON }, "vp");
    expect(store.retractedDocuments(epic)).toMatchObject([{ title: null }]);
    store.putDocument(epic, "rules", "third", { author: OTHER, title: "House rules" });
    expect(store.getDocument(epic, "rules").title).toBe("House rules");
  });

  it("gives way to a new document written on the key", () => {
    const ref = ticket();
    put(ref, "plan", "wrong", AGENT, { instructions: true });
    store.retractDocument(ref, "plan", { reason: "r", ...PERSON }, "vp");
    expect(put(ref, "plan", "right", OTHER)).toEqual({ key: "plan", revision: 3, instructions: false });
    expect(store.getDocument(ref, "plan")).toMatchObject({ body: "right" });
    expect(store.retractedDocuments(ref)).toEqual([]);
  });
});

describe("a reason", () => {
  it("is required to revert and to retract, and optional to restore", () => {
    const ref = ticket();
    put(ref, "plan", "one", "vp");
    put(ref, "plan", "two", "vp");
    for (const reason of ["", "   ", undefined as unknown as string]) {
      expect(refusal(() => store.revertDocument(ref, "plan", 1, { reason, ...PERSON }, "vp"))).toMatchObject({ code: "validation", message: expect.stringMatching(/reason/) });
      expect(refusal(() => store.retractDocument(ref, "plan", { reason, ...PERSON }, "vp"))).toMatchObject({ code: "validation", message: expect.stringMatching(/reason/) });
    }
    store.retractDocument(ref, "plan", { reason: "r", ...PERSON }, "vp");
    store.restoreDocument(ref, "plan", PERSON, "vp");
    expect(store.listDocumentRevisions(ref, "plan")[0]!.changeSummary).toBe("restore revision 2");
  });
});

describe("what an agent may take back", () => {
  it("is its own document, on a ticket it holds", () => {
    const ref = held();
    put(ref, "notes", "wrong", AGENT);
    expect(store.retractDocument(ref, "notes", { reason: "my mistake" }, AGENT)).toMatchObject({ revision: 2 });
    expect(eventsOf(ref, "document_retracted")[0]!.payload).not.toHaveProperty("via");
  });

  it("is nothing on a ticket it does not hold, and nothing on an idea", () => {
    const ref = ticket();
    put(ref, "notes", "wrong", AGENT);
    expect(refusal(() => store.retractDocument(ref, "notes", { reason: "r" }, AGENT))).toMatchObject({ code: "validation", message: expect.stringMatching(/does not hold/) });
    store.checkoutIssue(ref, OTHER);
    expect(refusal(() => store.retractDocument(ref, "notes", { reason: "r" }, AGENT)).message).toMatch(/does not hold/);
    const idea = store.plan().capture({ title: "Idea", brief: "wrong" }, AGENT).id;
    expect(refusal(() => store.retractDocument(idea, "brief", { reason: "r" }, AGENT)).message).toMatch(/Nobody holds an idea/);
  });

  it("is never a document somebody else wrote last, or wrote any part of when it is retracted", () => {
    const ref = held();
    put(ref, "notes", "theirs", OTHER);
    put(ref, "notes", "mine", AGENT);
    expect(refusal(() => store.retractDocument(ref, "notes", { reason: "r" }, AGENT))).toMatchObject({
      code: "validation",
      message: expect.stringMatching(/agent-b wrote revision 1.*--revert 1/s),
    });
    // Going back to what the other left is the agent's own to do.
    expect(store.revertDocument(ref, "notes", 1, { reason: "r" }, AGENT)).toMatchObject({ revision: 3 });
    put(ref, "notes", "theirs again", OTHER);
    expect(refusal(() => store.retractDocument(ref, "notes", { reason: "r" }, AGENT)).message).toMatch(/agent-b wrote its current revision/);
    expect(refusal(() => store.revertDocument(ref, "notes", 2, { reason: "r" }, AGENT)).message).toMatch(/agent-b wrote its current revision/);
  });

  it("is never a revert past somebody else's revision, nor an unsigned one", () => {
    const ref = held();
    put(ref, "notes", "one", AGENT);
    put(ref, "notes", "two", OTHER);
    put(ref, "notes", "three", AGENT);
    put(ref, "notes", "four", AGENT);
    expect(refusal(() => store.revertDocument(ref, "notes", 1, { reason: "r" }, AGENT))).toMatchObject({ code: "validation", message: expect.stringMatching(/agent-b wrote revision 2/) });
    expect(store.revertDocument(ref, "notes", 3, { reason: "r" }, AGENT)).toMatchObject({ revision: 5 });
    expect(store.revertDocument(ref, "notes", 2, { reason: "r" }, AGENT)).toMatchObject({ revision: 6 });
    put(ref, "log", "unsigned", null);
    expect(refusal(() => store.retractDocument(ref, "log", { reason: "r" }, AGENT)).message).toMatch(/unsigned/);
  });

  it("is never a restore: that is the person's, whoever retracted it", () => {
    const ref = held();
    put(ref, "notes", "wrong", AGENT);
    store.retractDocument(ref, "notes", { reason: "r" }, AGENT);
    expect(refusal(() => store.restoreDocument(ref, "notes", {}, AGENT))).toMatchObject({ code: "validation", message: expect.stringMatching(/person's/) });
    expect(store.restoreDocument(ref, "notes", PERSON, "vp").revision).toBe(3);
  });
});

describe("the experiment", () => {
  it("off, refuses every write with feature_off and keeps what is retracted hidden and listed", () => {
    const ref = held();
    put(ref, "plan", "one", AGENT);
    put(ref, "plan", "two", AGENT);
    put(ref, "notes", "wrong", AGENT);
    store.retractDocument(ref, "notes", { reason: "r" }, AGENT);
    labs(false);
    for (const write of [
      () => store.revertDocument(ref, "plan", 1, { reason: "r", ...PERSON }, "vp"),
      () => store.retractDocument(ref, "plan", { reason: "r", ...PERSON }, "vp"),
      () => store.restoreDocument(ref, "notes", PERSON, "vp"),
    ]) {
      expect(refusal(write)).toMatchObject({ code: "feature_off", detail: { flag: "retraction" } });
    }
    expect(store.listDocuments(ref).map((doc) => doc.key)).toEqual(["plan"]);
    expect(store.retractedDocuments(ref)).toHaveLength(1);
  });
});

describe("a voided record", () => {
  it("takes none of them until it is restored, and still lists what was retracted on it", () => {
    const ref = ticket();
    put(ref, "notes", "one", "vp");
    put(ref, "notes", "two", "vp");
    put(ref, "log", "gone", "vp");
    store.retractDocument(ref, "log", { reason: "r", ...PERSON }, "vp");
    store.voids().void(ref, { reason: "filed twice" }, "vp", PERSON);
    for (const write of [
      () => store.revertDocument(ref, "notes", 1, { reason: "r", ...PERSON }, "vp"),
      () => store.retractDocument(ref, "notes", { reason: "r", ...PERSON }, "vp"),
      () => store.restoreDocument(ref, "log", PERSON, "vp"),
      () => store.restoreDocumentRevision(ref, "notes", 1, "vp"),
    ]) {
      expect(refusal(write).message).toMatch(/was voided by vp/);
    }
    expect(store.listDocumentRevisions(ref, "notes")).toHaveLength(2);
    // Voiding is its own record: it is not one of the things retracted ON the ticket.
    expect(store.retractedOutput(ref)).toMatchObject({ comments: [], documents: [{ key: "log" }] });
    const card = ticketCard(store, ref, null, undefined, { retracted: true });
    expect(card.retracted).toMatchObject({ restore: false, documents: [{ key: "log" }] });
    expect(ticketCardText(card)).toContain("Restore the voided record first.");
    store.voids().restore(ref, "vp", PERSON);
    expect(store.restoreDocument(ref, "log", PERSON, "vp").restoredFrom).toBe(1);
  });
});

describe("a retracted document reads as none", () => {
  const SOURCE = { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: "41", kind: "issue" } as const;
  const URL = "https://github.com/acme/app/issues/41";

  it("in the store, its search, its worklog, its history marker and its evidence reads", () => {
    const ref = held();
    put(ref, "plan", `needle ${URL}`, AGENT);
    store.putDocument(ref, "worklog", "# Done\nx\n# Next\ny\n# Files touched\nz\n", { author: AGENT });
    const { id } = store.getIssue(ref);
    const before = readWorkspaceRows(store.db, { slug: "docs", prefix: "DOC" }).record!.documents;
    expect(before.map((doc) => doc.key).sort()).toEqual(["plan", "worklog"]);
    const candidates = () => new ExternalWork(store).preview({ ref: SOURCE, url: URL } as never).candidates;
    expect(candidates()).toHaveLength(1);

    store.retractDocument(ref, "plan", { reason: "wrong", ...PERSON }, "vp");
    store.retractDocument(ref, "worklog", { reason: "wrong", ...PERSON }, "vp");

    expect(refusal(() => store.getDocument(ref, "plan"))).toMatchObject({ code: "not_found", message: expect.stringMatching(/retracted/) });
    expect(store.listDocuments(ref)).toEqual([]);
    expect(store.context(ref, { includeDocuments: true }).documents).toEqual([]);
    expect(store.listIssues({ q: "needle" })).toEqual([]);
    expect(store.worklogSummaryFor([id]).size).toBe(0);
    expect(refusal(() => store.documentEvidence(ref, "plan")).code).toBe("not_found");
    expect(readWorkspaceRows(store.db, { slug: "docs", prefix: "DOC" }).record!.documents).toEqual([]);
    expect(candidates()).toEqual([]);
    // History stays: an old revision is read by its number, saying that the document is retracted.
    expect(store.getDocument(ref, "plan", 1)).toMatchObject({ body: `needle ${URL}`, retracted: true });
    store.restoreDocument(ref, "plan", PERSON, "vp");
    expect(store.getDocument(ref, "plan", 1)).not.toHaveProperty("retracted");
  });

  it("by its mark, not by its being empty: a retraction that carries text is hidden all the same", () => {
    const ref = ticket();
    put(ref, "rules", "one", "vp", { instructions: true });
    store.retractDocument(ref, "rules", { reason: "wrong", ...PERSON }, "vp");
    store.db.prepare("UPDATE document_revisions SET body = ?, instructions = 1 WHERE retracted = 1").run(`needle ${URL}`);
    expect(store.listIssues({ q: "needle" })).toEqual([]);
    expect(store.instructions(ref)).toEqual([]);
    expect(new ExternalWork(store).preview({ ref: SOURCE, url: URL } as never).candidates).toEqual([]);
  });

  it("in what an agent catches up on", () => {
    const ref = held();
    put(ref, "plan", "a plan", AGENT);
    const hasPlan = () => catchupReport(store, { all: true }).entries.map((entry) => entry.hasPlan);
    expect(hasPlan()).toEqual([true]);
    store.retractDocument(ref, "plan", { reason: "wrong", ...PERSON }, "vp");
    expect(hasPlan()).toEqual([false]);
  });

  it("as evidence for a milestone criterion, which then lapses", () => {
    const ref = ticket();
    put(ref, "report", "measured", "vp");
    const { milestone } = store.milestones().create({ title: "M", acceptanceCriteria: ["measured"] } as never, "vp") as { milestone: { identifier: string } };
    const mark = (evidence: string) => store.milestones().markCriterion(milestone.identifier, 1, { verdict: "met", evidence: [evidence] }, "vp");
    mark(`${ref}:report`);
    const evidence = () => store.milestones().get(milestone.identifier).goal.criteria[0]!.evidence[0]!;
    expect(evidence()).toMatchObject({ holds: true });
    store.retractDocument(ref, "report", { reason: "wrong", ...PERSON }, "vp");
    expect(evidence()).toMatchObject({ holds: false, problem: `${ref} has no document "report"` });
    expect(refusal(() => mark(`${ref}:report`)).code).toBe("not_found");
  });
});

describe("a plan's documents", () => {
  const plan = () => store.plan();

  it("refuse the keys the plan writes itself, on every one of the three", () => {
    const id = plan().capture({ title: "Idea", plan: READY_PLAN }, "vp", PERSON).id;
    for (const key of ["breakdown", "shape-proposal", "classify", "import-source", "delivered-note"]) {
      for (const write of [
        () => store.revertDocument(id, key, 1, { reason: "r", ...PERSON }, "vp"),
        () => store.retractDocument(id, key, { reason: "r", ...PERSON }, "vp"),
        () => store.restoreDocument(id, key, PERSON, "vp"),
      ]) {
        const error = refusal(write);
        expect([error.code, error.detail], `${key}: ${error.message}`).toEqual(["validation", { key }]);
      }
    }
  });

  it("let a scaffold write a plan document again where the old one is retracted", () => {
    const id = plan().capture({ title: "Idea", plan: READY_PLAN }, "vp", PERSON).id;
    plan().update(id, { maturity: "shaped" }, "vp", PERSON);
    put(id, "plan", "a wrong plan document", "vp");
    store.retractDocument(id, "plan", { reason: "wrong", ...PERSON }, "vp");
    plan().scaffold(id, plan().scaffoldPreview(id).fingerprint, "vp", PERSON);
    const { body, revision } = store.getDocument(id, "plan");
    expect(revision).toBe(3);
    expect(body).toContain(READY_PLAN.goal!);
  });

  /** A ticket's own documents, on what is now an idea: they were written to no section's shape. */
  const converted = (docs: Record<string, string[]>): string => {
    const id = store.createIssue({ title: "Was a ticket" }).id;
    for (const [key, bodies] of Object.entries(docs)) for (const body of bodies) put(id, key, body, "vp");
    plan().convertTicket(id, "vp");
    return id;
  };

  it("can be retracted when they no longer fit the record, and then say why they do not come back", () => {
    const id = converted({ questions: ["Is this prose?\nyes"] });
    const before = store.getDocument(id, "questions").body;
    store.retractDocument(id, "questions", { reason: "prose", ...PERSON }, "vp");
    const error = refusal(() => store.restoreDocument(id, "questions", PERSON, "vp"));
    expect(error).toMatchObject({ code: "validation", detail: { key: "questions" } });
    expect(error.message).toMatch(/cannot be restored: it no longer fits this record\. The questions of .* are a checklist.*It stays retracted/s);
    // Still retracted, still in the history, and the key takes a document that fits.
    expect(store.retractedDocuments(id)).toMatchObject([{ key: "questions" }]);
    expect(store.getDocument(id, "questions", 1).body).toBe(before);
    expect(put(id, "questions", "- [ ] Is this prose?", "vp").revision).toBe(3);
  });

  it("are not reverted to a text that no longer fits the record", () => {
    const id = converted({ questions: ["Is this prose?\nyes", "- [ ] Is this prose?"] });
    expect(refusal(() => store.revertDocument(id, "questions", 1, { reason: "r", ...PERSON }, "vp"))).toMatchObject({ code: "validation", message: expect.stringMatching(/are a checklist/) });
    expect(store.listDocumentRevisions(id, "questions")).toHaveLength(2);
  });

  it("move a raw idea to exploring when their text comes back, and not when it goes", () => {
    const id = converted({ goal: ["the goal"] });
    const maturity = () => plan().ideaView(id).maturity;
    expect(maturity()).toBe("raw");
    store.retractDocument(id, "goal", { reason: "r", ...PERSON }, "vp");
    expect(maturity()).toBe("raw");
    store.restoreDocument(id, "goal", PERSON, "vp");
    expect(maturity()).toBe("exploring");
  });

  it("are closed on an idea that takes no edit, whatever the key", () => {
    const id = plan().capture({ title: "Idea", plan: READY_PLAN }, "vp", PERSON).id;
    put(id, "notes", "one", "vp");
    put(id, "notes", "two", "vp");
    put(id, "log", "gone", "vp");
    store.retractDocument(id, "log", { reason: "r", ...PERSON }, "vp");
    plan().update(id, { maturity: "dropped" }, "vp", PERSON);
    for (const write of [
      () => store.revertDocument(id, "notes", 1, { reason: "r", ...PERSON }, "vp"),
      () => store.retractDocument(id, "notes", { reason: "r", ...PERSON }, "vp"),
      () => store.restoreDocument(id, "log", PERSON, "vp"),
    ]) {
      expect(refusal(write).message).toMatch(/dropped/);
    }
    expect(store.listDocumentRevisions(id, "notes")).toHaveLength(2);
  });

  it("read as absent sections, and come back", () => {
    const id = plan().capture({ title: "Idea", plan: READY_PLAN }, "vp", PERSON).id;
    expect(plan().sectionsOf(id).goal).not.toBeNull();
    store.retractDocument(id, "goal", { reason: "wrong", ...PERSON }, "vp");
    expect(plan().sectionsOf(id).goal).toBeNull();
    store.restoreDocument(id, "goal", PERSON, "vp");
    expect(plan().sectionsOf(id).goal).toBe(READY_PLAN.goal);
  });
});
