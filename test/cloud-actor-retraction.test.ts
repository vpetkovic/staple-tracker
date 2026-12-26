/**
 * Taking an actor's work back on several devices (`src/core/actor-retraction.ts`, `design/sync.md`,
 * "Retractions"): one write of many operations, which every device ends on the same, by the ordered
 * tail and by a snapshot; found alike on a device that hydrated and has no event of it; and given
 * back piece by piece from another device than the one that took it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { listConflicts } from "../src/core/cloud/conflicts.js";
import type { PlanPatch } from "../src/core/plan-sections.js";
import { StapleError } from "../src/core/types.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet, type Machine } from "./fixtures/sync-machines.js";
import { differences, stateOf } from "./fixtures/synchronized-state.js";

const REPO = "5eed0000-0000-4000-8000-000000000869";
const PERSON = { person: { via: "cli" } } as const;
const VP = "Ada Person";
const BOT = "bot";
const PLAN: PlanPatch = {
  goal: "Checkout as a product.",
  breakdown: [
    { key: "1", title: "Spike", estimate: "1h", dependsOn: [], acceptance: "Written" },
    { key: "2", title: "Limits", estimate: "1h", dependsOn: ["1"], acceptance: null },
  ],
  acceptance: ["It works"],
};

let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

async function sync(...machines: Machine[]): Promise<void> {
  for (const machine of machines) await machine.sync();
}

/** Run a write on a machine, at an instant no earlier write shares. */
function on<T>(machine: Machine, write: (store: Machine["store"]) => T): T {
  machine.use();
  const until = Date.now() + 2;
  while (Date.now() < until) {
    /* a millisecond or two */
  }
  return write(machine.store);
}

/** The person's work, and then what the bot did in a window that starts at `since`. */
function build(machine: Machine) {
  const { ours, idea } = on(machine, (store) => {
    store.setSetting("labs.retraction", true, VP, PERSON.person);
    const plan = store.plan();
    plan.upgradeRecords();
    const ours = store.createIssue({ title: "Send receipts by email", createdBy: VP }).id;
    store.putDocument(ours, "notes", "Use the new template.", { author: VP });
    return { ours, idea: plan.capture({ title: "Checkout", maturity: "shaped", plan: PLAN }, VP, PERSON).id };
  });
  return on(machine, (store) => {
    const since = new Date().toISOString();
    const epic = store.createIssue({ title: "Rewrite everything", kind: "epic", createdBy: BOT }).id;
    const child = store.createIssue({ title: "Rewrite the parser", parent: epic, createdBy: BOT }).id;
    store.setBlockedBy(ours, [child], BOT);
    const comment = store.addComment(ours, "The cache is safe to delete.", BOT, "agent").id;
    store.putDocument(ours, "notes", "Use the old template.", { author: BOT });
    store.putDocument(ours, "context", "Delete the cache first.", { author: BOT });
    store.plan().scaffold(idea, store.plan().scaffoldPreview(idea).fingerprint, BOT, PERSON);
    return { ours, idea, epic, child, comment, window: { actor: BOT, since } };
  });
}

const preview = (machine: Machine, window: { actor: string; since: string }) => on(machine, (store) => store.actorRetractions().preview(window, VP));
const retract = (machine: Machine, window: { actor: string; since: string }) =>
  on(machine, (store) => store.actorRetractions().retract(window, { reason: "it misread the brief", expect: store.actorRetractions().preview(window, VP).fingerprint }, VP, PERSON));
const unresolved = (machine: Machine) => listConflicts(machine.db).map((conflict) => `${conflict.entity} ${conflict.field}`);

function expectSame(writer: Machine, ...others: Machine[]): void {
  for (const other of others) expect(differences(other.label, stateOf(writer.db), stateOf(other.db))).toEqual([]);
}

for (const fold of ["service", "tail"] as const) {
  describe(`an actor's work taken back on several devices (${fold} fold)`, () => {
    const start = (): Fleet => (fleet = new Fleet(new FakeSyncServer({ repositoryId: REPO, ...(fold === "tail" ? { maxSnapshotFoldOps: 3 } : {}) }), REPO));

    it("reads the same everywhere, taken back by a device that hydrated and given back by another", async () => {
      const machines = start();
      const [a, b] = [machines.machine("a"), machines.machine("b")];
      const made = build(a);
      await sync(a, b);
      const joined = machines.machine("joined");
      await sync(joined);

      // The same items, though only one device made them and one has no event of it.
      const { changes: _own, fingerprint: _a, ...seen } = preview(a, made.window);
      expect([seen.records.length, seen.scaffolds.length, seen.comments.length, seen.documents.length]).toEqual([1, 1, 1, 2]);
      for (const other of [b, joined]) {
        const { changes: _its, fingerprint: _b, ...same } = preview(other, made.window);
        expect(same, other.label).toEqual(seen);
      }

      retract(joined, made.window);
      await sync(joined, a, b);
      const later = machines.machine("later");
      await sync(later);
      for (const machine of [joined, a, b, later]) {
        on(machine, (store) => {
          for (const id of [made.epic, made.child]) expect(store.getIssue(id).voided, machine.label).toMatchObject({ by: VP, reason: "it misread the brief", root: made.epic });
          expect(store.getIssue(made.idea).kind, machine.label).toBe("idea");
          expect(store.listComments(made.ours), machine.label).toEqual([]);
          expect(store.getDocument(made.ours, "notes").body, machine.label).toBe("Use the new template.");
          expect(store.retractedDocuments(made.ours).map((doc) => doc.key), machine.label).toEqual(["context"]);
          expect(store.blockersOf(made.ours), machine.label).toEqual([]);
        });
        expect(preview(machine, made.window), machine.label).toMatchObject({ records: [], scaffolds: [], comments: [], documents: [], blockers: [] });
        expect(unresolved(machine), machine.label).toEqual([]);
      }
      expectSame(joined, a, b, later);
      // Each operation carries the event that names it, once.
      for (const machine of [a, b]) {
        const told = machine.store.listEvents(0, 5000).map((event) => event.kind);
        const count = (kind: string) => told.filter((entry) => entry === kind).length;
        expect(["comment_retracted", "document_reverted", "document_retracted", "issue_voided", "idea_unscaffolded"].map(count), machine.label).toEqual([1, 1, 2, 4, 1]);
      }

      on(b, (store) => {
        store.voids().restore(made.epic, VP, PERSON);
        store.restoreComment(made.comment, PERSON, VP);
        store.restoreDocument(made.ours, "context", PERSON, VP);
        store.revertDocument(made.ours, "notes", 2, { reason: "it was right", ...PERSON }, VP);
        store.plan().scaffold(made.idea, store.plan().scaffoldPreview(made.idea).fingerprint, VP, PERSON);
      });
      await sync(b, a, joined, later);
      const fresh = machines.machine("fresh");
      await sync(fresh);
      for (const machine of [a, b, joined, later, fresh]) {
        on(machine, (store) => {
          expect(store.listIssues({ parent: made.epic }).map((issue) => issue.id), machine.label).toEqual([made.child]);
          expect(store.blockersOf(made.ours).map((blocker) => blocker.id), machine.label).toEqual([made.child]);
          expect(store.listComments(made.ours).map((comment) => comment.body), machine.label).toEqual(["The cache is safe to delete."]);
          expect(["context", "notes"].map((key) => store.getDocument(made.ours, key).body), machine.label).toEqual(["Delete the cache first.", "Use the old template."]);
          expect(store.listIssues({ parent: made.idea }), machine.label).toHaveLength(2);
        });
        expect(unresolved(machine), machine.label).toEqual([]);
      }
      expectSame(b, a, joined, later, fresh);
    }, 60_000);

    it("waits for a sync while a document it would put back was written here and may be renumbered", async () => {
      const machines = start();
      const a = machines.machine("a");
      const made = build(a);
      await sync(a);
      on(a, (store) => {
        store.putDocument(made.ours, "notes", "The person's own, unsent", { author: VP });
        store.putDocument(made.ours, "notes", "The bot's again", { author: BOT });
      });
      const shown = preview(a, made.window);
      expect(shown.blockers).toMatchObject([{ problems: [expect.stringMatching(/document notes cannot be taken back: Revision 3 .*Sync first/)] }]);
      // Leaving the ticket standing would not help: it stands already.
      expect(shown.blockers).toMatchObject([{ leave: false, needs: expect.stringMatching(/^sync \(staple cloud sync\)/) }]);
      expect(() => retract(a, made.window)).toThrow(/Sync first/);
      await sync(a);
      expect(preview(a, made.window).blockers).toEqual([]);
      retract(a, made.window);
      expect(a.store.getDocument(made.ours, "notes").body).toBe("The person's own, unsent");
    }, 60_000);

    it("leaves one ticket contested and everything else taken back when another device claimed it meanwhile", async () => {
      const machines = start();
      const [a, b] = [machines.machine("a"), machines.machine("b")];
      const made = build(a);
      await sync(a, b);
      on(b, (store) => store.checkoutIssue(made.child, "carol"));
      retract(a, made.window);
      await sync(b, a, b);
      for (const machine of [a, b]) {
        on(machine, (store) => {
          expect(store.getIssue(made.idea).kind, machine.label).toBe("idea");
          expect(store.listComments(made.ours), machine.label).toEqual([]);
          expect(store.getDocument(made.ours, "notes").body, machine.label).toBe("Use the new template.");
          expect(store.getIssue(made.child).assignee ?? store.getIssue(made.child).checkoutAgent, machine.label).toBe("carol");
        });
        // The device that applied the other's write holds the disagreement, on that one ticket.
        expect(unresolved(machine), machine.label).not.toEqual([]);
        expect(unresolved(machine).every((line) => line.startsWith("issue ")), machine.label).toBe(true);
        // Somebody may be at work on it, so it is not hidden, and a second go names it.
        let named = "";
        try {
          retract(machine, made.window);
        } catch (error) {
          named = (error as StapleError).message;
        }
        expect(named, machine.label).toContain("Rewrite the parser");
      }
    }, 60_000);
  });
}
