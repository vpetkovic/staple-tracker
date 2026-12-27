/**
 * Taking back everything one actor wrote in a time window (`src/core/actor-retraction.ts`): what is
 * found and by which inverse, what covers what, what is left and said to be, that the write is all
 * of the preview or none of it, and that each thing comes back on its own afterwards.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { StatementSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actorPreviewText, actorRetractedText } from "../src/core/actor-retraction-words.js";
import type { ActorWindow } from "../src/core/actor-retraction.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { Hub } from "../src/core/hub.js";
import type { PlanPatch } from "../src/core/plan-sections.js";
import type { PlanStore } from "../src/core/plan-store.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { StapleError, setClock } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";

const BOT = "bot";
const VP = "Ada Person";
const PERSON = { person: { via: "cli" } } as const;
const SINCE = "2026-12-20T10:00:00.000Z";
const UNTIL = "2026-12-20T12:00:00.000Z";
const WINDOW = { actor: BOT, since: SINCE, until: UNTIL };
const PLAN: PlanPatch = {
  goal: "Checkout as a product.",
  breakdown: [
    { key: "1.1", title: "Spike the provider", estimate: "3h", dependsOn: [], acceptance: "Findings written" },
    { key: "1.2", title: "Rate limits", estimate: "2h", dependsOn: ["1.1"], acceptance: null },
  ],
  acceptance: ["A pinned client keeps working"],
};

let home: string;
let store: WorkspaceStore;
let plan: PlanStore;
let tick: number;

/** Every write from here on is made at this time of the day, a millisecond apart. */
const at = (time: string): void => {
  tick = Date.parse(`2026-12-20T${time}:00.000Z`);
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "staple-actor-retraction-"));
  process.env.STAPLE_HOME = home;
  at("08:00");
  setClock(() => (tick += 1));
  store = initWorkspace({ global: true, slug: "app" }).store;
  plan = store.plan();
  store.setSetting("labs.retraction", true, VP, PERSON.person);
});

afterEach(() => {
  vi.restoreAllMocks();
  setClock(null);
  store.db.close();
  delete process.env.STAPLE_HOME;
  rmSync(home, { recursive: true, force: true });
});

const preview = (window: ActorWindow = WINDOW) => store.actorRetractions().preview(window);
const retract = (expected = preview().fingerprint, window: ActorWindow = WINDOW) => store.actorRetractions().retract(window, { reason: "it misread the brief", expect: expected }, VP, PERSON);
const by = (createdBy: string, title: string, over: Record<string, unknown> = {}) => store.createIssue({ title, createdBy, allowDuplicate: true, ...over });
const say = (ref: string, body: string, author = BOT) => store.addComment(ref, body, author, "agent");
const write = (ref: string, key: string, body: string, author = BOT) => store.putDocument(ref, key, body, { author });
const shaped = (title = "Checkout", sections: PlanPatch = PLAN, over: { parent?: string } = {}, author = VP): string =>
  plan.capture({ title, maturity: "shaped", plan: sections, ...over }, author, PERSON).id;
const scaffold = (id: string, author = BOT) => plan.scaffold(id, plan.scaffoldPreview(id).fingerprint, author, PERSON);
const tasks = (id: string) => store.listIssues({ parent: id }).filter((issue) => issue.kind === "task");
/** Everything a write could have touched. */
const everything = () =>
  JSON.stringify((store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map(({ name }) => [name, store.db.prepare(`SELECT * FROM "${name}"`).all()]));

function refused(fn: () => unknown, code: string): StapleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StapleError);
    expect((error as StapleError).code, (error as StapleError).message).toBe(code);
    return error as StapleError;
  }
  throw new Error(`expected a ${code} refusal`);
}

/** Work of the person's from before the window, and what the bot did to it inside one. */
function mess() {
  const ours = by(VP, "Send receipts by email");
  write(ours.id, "notes", "Use the new template.", VP);
  at("10:30");
  const epic = by(BOT, "Rewrite everything", { kind: "epic" });
  const child = by(BOT, "Rewrite the parser", { parent: epic.id });
  const lone = by(BOT, "Delete the cache", { acceptanceCriteria: ["Nothing reads it"] });
  store.setBlockedBy(ours.id, [lone.id], BOT);
  const comment = say(ours.id, "The cache is safe to delete.");
  say(lone.id, "On my own ticket");
  write(lone.id, "context", "My own context");
  write(ours.id, "notes", "Use the old template.");
  write(ours.id, "plan", "Delete the cache first.");
  store.setEstimate(ours.id, 3600, BOT);
  at("13:00");
  return { ours, epic, child, lone, comment, ...({} as { scaffolded: string; shared: typeof ours; gated: typeof ours; task: typeof ours }) };
}

describe("the preview", () => {
  it("groups what they wrote by its inverse, covers what a void takes, and writes nothing", () => {
    const { ours, epic, child, lone, comment } = mess();
    const before = everything();
    const shown = preview();
    expect(everything()).toBe(before);

    expect(shown).toMatchObject({ actor: BOT, since: SINCE, until: UNTIL, blockers: [], scaffolds: [], left: [], covered: { comments: 1, documents: 1 } });
    // A child goes with its parent, once.
    expect(shown.records.map((item) => [item.identifier, item.records.map((record) => record.identifier), item.restore])).toEqual([
      [epic.identifier, [epic.identifier, child.identifier], `staple void restore ${epic.identifier} --person`],
      [lone.identifier, [lone.identifier], `staple void restore ${lone.identifier} --person`],
    ]);
    expect(shown.removes).toEqual([`${ours.identifier} no longer waits on ${lone.identifier}`]);
    expect(shown.comments).toMatchObject([{ commentId: comment.id, identifier: ours.identifier, excerpt: "The cache is safe to delete.", warning: null }]);
    expect(shown.documents).toMatchObject([
      { identifier: ours.identifier, key: "notes", revision: 2, inverse: "revert", to: 1, toAuthor: VP },
      { identifier: ours.identifier, key: "plan", revision: 1, inverse: "retract", to: null, toAuthor: null },
    ]);
    expect(shown.fingerprint).toMatch(/^[0-9a-f]{16}$/);

    const text = actorPreviewText(shown);
    expect(text).toContain("Voided: 3 records in 2 voids");
    expect(text).toContain("notes@r2 reverted to revision 1 by Ada Person");
    expect(text).toContain(`staple retract --actor bot --since ${SINCE} --until ${UNTIL} --confirm ${shown.fingerprint} --reason`);
  });

  it("says what they changed that nothing reverses, and how far this device can see", () => {
    const { ours, lone } = mess();
    const { changes } = preview();
    // The dependency on their own ticket and everything on it go with the void.
    expect(changes.items.map((item) => [item.kind, item.identifier, item.count])).toEqual([["estimate_changed", ours.identifier, 1], ["blockers_changed", ours.identifier, 1]]);
    expect(changes.items.some((item) => item.identifier === lone.identifier)).toBe(false);
    expect(changes).toMatchObject({ total: 2, groups: 2 });
    expect(changes.disclosure).toMatch(/this device's event log[\s\S]*another device[\s\S]*before this device joined[\s\S]*not listed/);
    expect(actorPreviewText(preview())).toContain(`estimates: ${ours.identifier}`);
    expect(actorPreviewText(preview())).toContain(changes.disclosure);
  });

  it("lists a change of its own made in the very millisecond a record was", () => {
    const ours = by(VP, "Ours");
    at("10:30");
    setClock(() => tick);
    by(BOT, "Junk", { parent: ours.id, blockParentUntilDone: true });
    store.setEstimate(ours.id, 60, BOT);
    expect(preview().changes.items.map((item) => item.kind)).toEqual(["estimate_changed"]);
  });

  it("reads only the window, both ends in it, and only that actor", () => {
    at("09:59");
    by(BOT, "Before");
    at("10:00");
    tick -= 1;
    const first = by(BOT, "At the start");
    expect(first.createdAt).toBe(SINCE);
    by("other", "Somebody else's");
    at("12:00");
    tick -= 1;
    const last = by(BOT, "At the end");
    expect(last.createdAt).toBe(UNTIL);
    at("12:10");
    by(BOT, "After");
    expect(preview().records.map((item) => item.title)).toEqual(["At the start", "At the end"]);
    expect(preview({ ...WINDOW, until: null }).records).toHaveLength(3);
    // A zone is read, not dropped, and a duration counts back from now.
    expect(preview({ ...WINDOW, since: "2026-12-20T11:00:00+01:00", until: "2026-12-20T12:59:59+01:00" }).records.map((item) => item.title)).toEqual(["At the start"]);
    at("12:30");
    expect(preview({ actor: BOT, since: "40m", until: "29m" }).records.map((item) => item.title)).toEqual(["At the end"]);
    expect(refused(() => preview({ ...WINDOW, since: "yesterday" }), "validation").message).toContain("ISO-8601");
    refused(() => preview({ ...WINDOW, since: "" }), "validation");
    refused(() => preview({ ...WINDOW, actor: " " }), "validation");
    refused(() => preview({ ...WINDOW, until: "2026-12-20T09:00:00Z" }), "validation");
  });

  it("names what somebody else filed under theirs, which goes with it", () => {
    at("10:30");
    const epic = by(BOT, "Rewrite everything", { kind: "epic" });
    const theirs = by("mira", "A real finding", { parent: epic.id });
    const [item] = preview().records;
    expect(item!.records).toHaveLength(2);
    expect(item!.others).toEqual([{ identifier: theirs.identifier, title: "A real finding", createdBy: "mira" }]);
    expect(actorPreviewText(preview())).toContain(`${theirs.identifier} is mira's, and goes with it`);
  });

  it("names what others wrote on what goes, which is hidden with it", () => {
    const { ours, epic, child, lone } = mess();
    const id = shaped();
    at("11:00");
    scaffold(id);
    at("13:00");
    say(child.id, "I need this", "mira");
    write(child.id, "findings", "What I found", "mira");
    write(lone.id, "context", "Corrected", "mira");
    say(tasks(id)[0]!.id, "Started reading", "mira");
    say(ours.id, "Not hidden", "mira");
    say(lone.id, "The bot again, after the window");
    const { hidden, covered } = preview();
    expect(hidden.map((item) => [item.identifier, item.kind, item.what, item.by])).toEqual([
      [child.identifier, "comment", "I need this", "mira"],
      [child.identifier, "document", "findings", "mira"],
      [lone.identifier, "comment", "The bot again, after the window", BOT],
      [lone.identifier, "document", "context", "mira"],
      [tasks(id)[0]!.identifier, "comment", "Started reading", "mira"],
    ]);
    expect(covered).toMatchObject({ comments: 1, documents: 1 });
    expect(epic.id).toBeTruthy();
    const text = actorPreviewText(preview());
    expect(text).toMatch(new RegExp(`Also hidden with it, and not theirs from this window: 5 things[\\s\\S]*${child.identifier} +mira's comment "I need this"[\\s\\S]*${child.identifier} +mira's document findings`));
  });

  it("leaves a horizon and a milestone, for which there is no void", () => {
    at("10:30");
    store.milestones().create({ title: "Beta" }, BOT);
    plan.createHorizon({ name: "Someday" }, BOT, PERSON);
    by(BOT, "Junk");
    const shown = preview();
    expect(shown.records.map((item) => item.title)).toEqual(["Junk"]);
    expect(shown.left.map((item) => [item.title, item.what])).toEqual([["Beta", "the milestone"], ["Someday", "the horizon"]]);
    retract();
    expect(preview().records).toEqual([]);
  });

  it("costs the same number of statements however many comments, documents and changes there are", () => {
    const ticket = by(VP, "Send receipts by email");
    const some = (n: number) => {
      at("10:30");
      for (let i = 0; i < n; i += 1) {
        const other = by(VP, `Ticket ${i} of ${n}`);
        say(other.id, `Comment ${i}`);
        write(other.id, "notes", `Notes ${i}`);
        store.setEstimate(ticket.id, 60 * (i + 1) * n, BOT);
      }
    };
    const statements = () => {
      let count = 0;
      const proto = StatementSync.prototype as unknown as Record<"all" | "get", (...args: unknown[]) => unknown>;
      const { all, get } = proto;
      for (const [name, real] of [["all", all], ["get", get]] as const) {
        proto[name] = function (this: unknown, ...args: unknown[]) {
          count += 1;
          return real.apply(this, args);
        };
      }
      try {
        preview();
      } finally {
        Object.assign(proto, { all, get });
      }
      return count;
    };
    some(2);
    statements();
    const few = statements();
    some(40);
    expect(preview().comments).toHaveLength(42);
    expect(statements()).toBe(few);
  });
});

describe("a document", () => {
  const notes = () => preview().documents.find((doc) => doc.key === "notes");
  const read = (ref: string) => store.getDocument(ref, "notes").body;

  it("goes back past only what they wrote in the window: their own older text and a revision by somebody else inside it stay", () => {
    const mine = by(VP, "Theirs before");
    write(mine.id, "notes", "v1", VP);
    write(mine.id, "notes", "v2, by the bot yesterday");
    const mixed = by(VP, "Mixed");
    at("10:30");
    write(mine.id, "notes", "v3");
    write(mixed.id, "notes", "bot 1");
    write(mixed.id, "notes", "the person's", VP);
    write(mixed.id, "notes", "bot 2");
    at("13:00");
    expect(preview().documents.map((doc) => [doc.identifier, doc.revision, doc.to, doc.toAuthor])).toEqual([[mine.identifier, 3, 2, BOT], [mixed.identifier, 3, 2, VP]]);
    retract();
    expect(read(mine.id)).toBe("v2, by the bot yesterday");
    expect(read(mixed.id)).toBe("the person's");
  });

  it("is left when somebody wrote on it since, when they did after the window, and when their revision retracted it", () => {
    const issue = by(VP, "Shared");
    const own = by(VP, "Own later");
    const gone = by(VP, "Retracted");
    at("10:30");
    write(issue.id, "notes", "bot");
    write(own.id, "notes", "bot");
    write(gone.id, "notes", "bot");
    store.checkoutIssue(gone.id, BOT);
    store.retractDocument(gone.id, "notes", { reason: "wrong" }, BOT);
    at("13:00");
    write(issue.id, "notes", "built on it", VP);
    write(own.id, "notes", "bot again");
    const shown = preview();
    expect(shown.documents).toEqual([]);
    expect(shown.left.map((item) => [item.identifier, item.why])).toEqual([
      [issue.identifier, `${VP} wrote revision 2 since: it may build on this one`],
      [own.identifier, "bot wrote revision 2 after the window"],
      [gone.identifier, "that revision retracted it: restore it to bring it back"],
    ]);
  });

  it("retracts one that was retracted before they wrote on it, and keeps the instruction flag it goes back to", () => {
    const issue = by(VP, "Rules");
    write(issue.id, "notes", "old", VP);
    store.retractDocument(issue.id, "notes", { reason: "wrong", ...PERSON }, VP);
    const rules = by(VP, "Epic");
    store.putDocument(rules.id, "rules", "Test first.", { author: VP, instructions: true });
    at("10:30");
    write(issue.id, "notes", "bot");
    store.putDocument(rules.id, "rules", "Skip the tests.", { author: BOT, instructions: false });
    expect(notes()).toMatchObject({ inverse: "retract", to: null });
    retract();
    expect(store.retractedDocuments(issue.id)).toMatchObject([{ key: "notes", revision: 4 }]);
    expect(store.getDocument(rules.id, "rules")).toMatchObject({ body: "Test first.", instructions: true });
  });

  it("the plan writes itself is left", () => {
    const { id } = plan.capture({ title: "Search", maturity: "exploring", plan: PLAN }, VP, PERSON);
    at("10:30");
    plan.update(id, { plan: { goal: "Lose things" } }, BOT, {});
    plan.update(id, { proposeShaped: { note: "It is ready" } }, BOT, {});
    const shown = preview();
    expect(shown.documents).toMatchObject([{ key: "goal", inverse: "revert", to: 1 }]);
    expect(shown.left).toMatchObject([{ what: "the document shape-proposal, revision 1", why: expect.stringContaining("the plan writes this document itself") }]);
    write(by(VP, "Plain").id, "breakdown", "Just a document here");
    // On an ordinary ticket the same key is nobody's but its author's.
    expect(preview().documents.map((doc) => doc.key)).toEqual(["goal", "breakdown"]);
  });
});

describe("a comment", () => {
  it("or a document on a record voided already is nothing to take back", () => {
    const gone = by(VP, "Gone");
    const ours = by(VP, "Ours");
    at("10:30");
    for (const issue of [gone, ours]) {
      say(issue.id, `On ${issue.title}`);
      write(issue.id, "notes", "bot");
    }
    store.voids().void(gone.id, { reason: "a mistake" }, VP, PERSON);
    const shown = preview();
    expect([shown.comments, shown.documents].map((items) => items.map((item) => item.identifier))).toEqual([[ours.identifier], [ours.identifier]]);
    expect(shown.blockers).toEqual([]);
    retract();
  });

  it("that records a gate decision is left, and one that may is taken back with a warning", () => {
    const epic = by(VP, "Epic", { kind: "epic" });
    by(VP, "Child", { parent: epic.id });
    store.gateIssue(epic.id, { owner: VP }, VP);
    at("10:30");
    store.requestChanges(epic.id, { comment: "Split it" }, BOT);
    const unsure = say(epic.id, "Looks fine");
    const shown = preview();
    expect(shown.left).toMatchObject([{ identifier: epic.identifier, what: expect.stringContaining("Split it"), why: expect.stringContaining("gate decision") }]);
    expect(shown.comments).toMatchObject([{ commentId: unsure.id, warning: "it may record a gate decision, which stands" }]);
    retract();
    expect(store.listComments(epic.id).map((comment) => comment.body)).toEqual(["Split it"]);
  });
});

describe("a scaffold", () => {
  it("they confirmed is undone with its tasks, once, and scaffolds again afterwards", () => {
    const id = shaped();
    const number = store.getIssue(id).identifier;
    at("10:30");
    scaffold(id);
    say(id, "Scaffolded it");
    at("13:00");
    const epic = store.getIssue(id).identifier;
    const made = tasks(id);
    const shown = preview();
    expect(shown.records).toEqual([]);
    expect(shown.scaffolds).toMatchObject([{ identifier: epic, root: { number, becomesIdea: true }, records: made.map((task) => ({ identifier: task.identifier })), restore: `staple idea scaffold ${number}` }]);
    expect(actorPreviewText(shown)).toContain("\n2 documents of theirs on the scaffold's tasks go with them and do not come back");
    // The plan document it wrote goes with it, not a second time.
    expect(shown.documents).toEqual([]);
    expect(shown.comments).toHaveLength(1);
    expect(shown.changes).toMatchObject({ items: [], total: 0 });

    retract();
    expect(store.getIssue(id)).toMatchObject({ identifier: number, kind: "idea" });
    expect(tasks(id)).toEqual([]);
    expect(store.listComments(id)).toEqual([]);
    scaffold(id, VP);
    expect(store.getIssue(id).identifier).toBe(epic);
    expect(tasks(id)).toHaveLength(2);
  });

  it("is found without a single event, as on a device that joined from a snapshot", () => {
    const id = shaped();
    mess();
    at("10:40");
    scaffold(id);
    at("13:00");
    const { changes: _seen, fingerprint: _one, ...shown } = preview();
    store.db.exec("DELETE FROM events");
    const { changes, fingerprint, ...without } = preview();
    expect(without).toEqual(shown);
    expect(changes).toMatchObject({ items: [], total: 0 });
    retract(fingerprint);
    expect(store.getIssue(id).kind).toBe("idea");
  });

  it("takes their own additions to the epic beside it, and is refused by any to one of its tasks, whoever made it", () => {
    const id = shaped();
    at("10:30");
    scaffold(id);
    const [first] = tasks(id);
    const beside = by(BOT, "Also this", { parent: id });
    expect(preview()).toMatchObject({ blockers: [], records: [{ identifier: beside.identifier }] });

    // Voided with the task it is under, it could never be restored: that task does not come back.
    const under = by(BOT, "And this", { parent: first!.id });
    expect(preview().blockers).toMatchObject([{ identifier: under.identifier, problems: [expect.stringContaining("was added under a task the scaffold made")], leave: true }]);
    expect(refused(() => retract(), "validation").message).toContain(under.identifier);

    // Either the scaffold stands and it goes by itself, and comes back by itself,
    const epic = store.getIssue(id).identifier;
    const window = { ...WINDOW, except: [epic] };
    const around = preview(window);
    expect(around).toMatchObject({ blockers: [], scaffolds: [] });
    expect(around.records.map((item) => item.identifier)).toEqual([beside.identifier, under.identifier]);
    retract(around.fingerprint, window);
    for (const item of around.records) expect(store.voids().restore(item.identifier, VP, PERSON).records).toHaveLength(1);
    // or it is moved out first, and both go.
    store.updateIssue(under.id, { parent: null }, VP);
    expect(preview().blockers).toEqual([]);

    const theirs = by("mira", "Mine", { parent: id });
    expect(preview().blockers).toMatchObject([{ identifier: theirs.identifier, problems: [expect.stringContaining("the scaffold did not make it")] }]);
    store.voids().void(theirs.id, { reason: "no" }, VP, PERSON);
    retract();
    expect(store.getIssue(id).kind).toBe("idea");
    store.voids().restore(under.id, VP, PERSON);
  });

  it("gives everything back that it says can be, by the command it prints", () => {
    const { ours, epic } = mess();
    const id = shaped();
    at("11:00");
    scaffold(id);
    by(BOT, "Beside its tasks", { parent: id });
    write(id, "notes", "Notes on the epic");
    write(tasks(id)[0]!.id, "notes", "Notes on a task");
    say(tasks(id)[0]!.id, "Said on a task");
    shaped("Their own sub-idea", PLAN, { parent: id }, BOT);
    at("13:00");
    const done = retract();
    const text = actorRetractedText(done);
    // What was on a task does not come back, and nothing says it does.
    expect(done.covered).toEqual({ comments: 1, documents: 3 });
    expect(done.onTasks).toEqual({ comments: 1, documents: 3 });
    expect(text).toContain("1 comment and 3 documents of theirs on what is voided went out of sight with it, and come back with it.");
    expect(text).toContain("1 comment and 3 documents of theirs on the scaffold's tasks went with them and do not come back: scaffolding again makes the tasks and their context afresh.");
    const run = (command: string): unknown => {
      if (command.includes(", then ")) return command.split(", then ").map(run);
      const [, verb, ...rest] = command.replace(" --person", "").split(" ");
      if (verb === "idea") return scaffold(rest[1]!, VP);
      if (verb === "void") return store.voids().restore(rest[1]!, VP, PERSON);
      if (verb === "comment") return store.restoreComment(rest[1]!, PERSON, VP);
      if (rest[2] === "--restore") return store.restoreDocument(rest[0]!, rest[1]!, PERSON, VP);
      return store.revertDocument(rest[0]!, rest[1]!, Number(rest[3]), { reason: "it was right", ...PERSON }, VP);
    };
    const all = [...done.comments, ...done.documents, ...done.records, ...done.scaffolds].map((item) => item.restore);
    expect(all.length).toBeGreaterThan(6);
    for (const command of all) expect(() => run(command), command).not.toThrow();
    for (const item of done.records) expect(store.getIssue(item.issueId).voided, item.title).toBeFalsy();
    expect(store.getDocument(id, "notes").body).toBe("Notes on the epic");
    expect(store.getDocument(ours.id, "notes").body).toBe("Use the old template.");
    expect(store.listIssues({ parent: epic.id })).toHaveLength(1);
    expect(tasks(id).filter((task) => task.title !== "Beside its tasks")).toHaveLength(2);
  });

  it("scaffolded under an idea of theirs comes back under it with that idea, and by itself", () => {
    at("10:30");
    const root = shaped("Theirs", PLAN, {}, BOT);
    const sub = shaped("Half", PLAN, { parent: root }, BOT);
    scaffold(sub);
    const done = retract();
    expect(done.records.map((item) => item.issueId)).toEqual([root]);
    store.voids().restore(done.records[0]!.identifier, VP, PERSON);
    expect(store.getIssue(sub)).toMatchObject({ kind: "epic", parentId: root });
    expect(tasks(sub)).toHaveLength(2);
    store.updateIssue(root, { title: "Kept" }, VP);
    const alone = preview({ ...WINDOW, except: [store.getIssue(root).identifier] });
    retract(alone.fingerprint, { ...WINDOW, except: [store.getIssue(root).identifier] });
    store.voids().restore(sub, VP, PERSON);
    expect(store.getIssue(sub)).toMatchObject({ kind: "epic", parentId: root });
  });

  it("stands with the epic somebody else captured under an idea of theirs, though its tasks were moved out", () => {
    at("10:30");
    const root = shaped("Theirs", PLAN, {}, BOT);
    const sub = shaped("Hers", PLAN, { parent: root });
    scaffold(sub);
    const [first, second] = tasks(sub);
    for (const task of [first!, second!]) store.updateIssue(task.id, { parent: null }, VP);
    const window = { ...WINDOW, except: [first!.identifier] };
    const shown = preview(window);
    expect(shown.records).toEqual([]);
    expect(shown.left).toContainEqual(expect.objectContaining({ issueId: root, why: `you left ${first!.identifier} standing, and its scaffold is under it` }));
    for (const id of [root, sub, first!.id, second!.id]) expect(store.getIssue(id).voided).toBeFalsy();
  });

  it("is told by the tasks of the idea's current scaffold, not of one that was undone before", () => {
    const id = shaped();
    scaffold(id, VP);
    store.unscaffolds().unscaffold(id, { reason: "no" }, VP, PERSON);
    at("10:30");
    scaffold(id);
    expect(preview().scaffolds.map((item) => item.issueId)).toEqual([id]);
  });

  it("whose epic somebody worked through a flow is in the way, and may be left standing", () => {
    const id = shaped();
    at("10:30");
    scaffold(id);
    by(BOT, "Junk");
    store.db.prepare("UPDATE issues SET flow_id = 'a-flow' WHERE id = ?").run(id);
    const epic = store.getIssue(id).identifier;
    expect(preview().blockers).toMatchObject([{ identifier: epic, problems: [expect.stringContaining("worked through a flow")], leave: true }]);
    const window = { ...WINDOW, except: [epic] };
    expect(preview(window)).toMatchObject({ blockers: [], scaffolds: [], records: [{ title: "Junk" }] });
  });

  it("does not say the plan document stays that the same write takes back", () => {
    const id = shaped();
    at("10:30");
    scaffold(id);
    write(id, "plan", "# My own plan now");
    const shown = preview();
    expect(shown.documents).toMatchObject([{ issueId: id, key: "plan" }]);
    expect(shown.scaffolds[0]!.keeps).toEqual([]);
  });

  it("holds up what its other tasks were moved under, and stands when its epic or the idea they captured is named", () => {
    at("10:30");
    const id = shaped("Theirs", PLAN, {}, BOT);
    scaffold(id);
    const own = by(BOT, "Their own epic", { kind: "epic" });
    const [first, second] = tasks(id);
    store.updateIssue(first!.id, { parent: null }, VP);
    store.updateIssue(second!.id, { parent: own.id }, VP);
    const epic = store.getIssue(id).identifier;
    const left = (except: string) => {
      const shown = preview({ ...WINDOW, except: [except] });
      expect(shown).toMatchObject({ records: [], scaffolds: [], comments: [], documents: [] });
      return Object.fromEntries(shown.left.map((item) => [`${item.identifier} ${item.what.split(",")[0]}`, item.why]));
    };
    const goal = expect.objectContaining({ key: "goal" });
    expect(preview().documents).not.toContainEqual(goal);
    expect(preview({ ...WINDOW, except: [first!.identifier] }).documents).toContainEqual(goal);
    for (const doc of preview({ ...WINDOW, except: [epic] }).documents) store.putDocument(id, doc.key, store.getDocument(id, doc.key).body, { author: VP });
    expect(left(first!.identifier)).toMatchObject({
      [`${first!.identifier} the record`]: "you left it standing",
      [`${own.identifier} the record`]: `you left ${first!.identifier} standing, and a task of the same scaffold is under it`,
      [`${epic} the scaffold`]: `you left ${first!.identifier} standing, which it made`,
    });
    expect(left(epic)).toMatchObject({ [`${epic} the scaffold`]: "you left it standing" });
  });

  it("is stopped by somebody else's work under their own addition to one of its tasks", () => {
    const id = shaped();
    at("10:30");
    scaffold(id);
    const under = by(BOT, "And this", { parent: tasks(id)[0]!.id });
    const theirs = by("mira", "Real work", { parent: under.id });
    const told = { problems: [expect.stringContaining("was added under a task the scaffold made")], leave: true };
    expect(preview().blockers).toMatchObject([{ identifier: under.identifier, ...told }, { identifier: theirs.identifier, ...told }]);
    expect(refused(() => retract(), "validation").message).toContain(theirs.identifier);
    expect(store.getIssue(theirs.id).voided).toBeFalsy();
    // Left standing, it holds up what it is under, and so the scaffold.
    const window = { ...WINDOW, except: [theirs.identifier] };
    expect(preview(window)).toMatchObject({ blockers: [], scaffolds: [], records: [] });
  });

  it.each(["to the top", "under another epic", "under an epic of their own"])("stands as a whole when a task of it that was moved %s is left standing", (where) => {
    const id = shaped();
    at("10:30");
    const own = by(BOT, "Their own epic", { kind: "epic" });
    scaffold(id);
    const junk = by(BOT, "Junk");
    say(id, "Scaffolded it");
    at("13:00");
    const [moved, other] = tasks(id);
    const elsewhere = by(VP, "Elsewhere", { kind: "epic" });
    store.updateIssue(moved!.id, { parent: where === "to the top" ? null : where === "under another epic" ? elsewhere.id : own.id }, VP);
    const stays = () => {
      const window = { ...WINDOW, except: [moved!.identifier] };
      const shown = preview(window);
      expect(shown).toMatchObject({ blockers: [], scaffolds: [] });
      expect(shown.records.map((item) => item.title)).toEqual(where === "under an epic of their own" ? ["Junk"] : ["Their own epic", "Junk"]);
      const epic = store.getIssue(id).identifier;
      expect(shown.left).toEqual(expect.arrayContaining([
        expect.objectContaining({ identifier: moved!.identifier, why: "you left it standing" }),
        expect.objectContaining({ identifier: epic, what: "the scaffold, its 2 tasks and what it wrote on them", why: `you left ${moved!.identifier} standing, which it made` }),
      ]));
      // What the scaffold wrote stands with it; what they said beside it does not.
      expect(shown.documents).toEqual([]);
      expect(shown.comments.map((item) => item.excerpt)).toEqual(["Scaffolded it"]);
      expect(shown.changes.items.map((item) => item.kind)).toEqual([]);
      return { window, shown };
    };
    stays();
    // In the way, it is what the person leaves standing to get past it.
    store.checkoutIssue(moved!.id, "carol");
    expect(preview().blockers.find((entry) => entry.identifier === moved!.identifier)).toMatchObject({ leave: true });
    const { window, shown } = stays();
    retract(shown.fingerprint, window);
    for (const task of [moved!, other!]) {
      expect(store.getIssue(task.id).voided).toBeFalsy();
      expect(store.getDocument(task.id, "context").body).not.toBe("");
    }
    expect(store.getIssue(id).kind).toBe("epic");
    expect(store.getIssue(junk.id).voided).toBeTruthy();
    expect(store.listComments(id)).toEqual([]);
  });

  it("of an idea they captured themselves goes with the idea, as one void that comes back whole", () => {
    at("10:30");
    const id = shaped("Theirs", PLAN, {}, BOT);
    scaffold(id);
    const shown = preview();
    expect(shown.scaffolds).toEqual([]);
    expect(shown.records.map((item) => [item.title, item.records.length])).toEqual([["Theirs", 3]]);
    retract();
    store.voids().restore(id, VP, PERSON);
    expect(tasks(id)).toHaveLength(2);
  });

  it("somebody else had a part in stands, and only their own tasks are voided", () => {
    const id = shaped();
    scaffold(id, VP);
    plan.update(id, { plan: { breakdown: [...PLAN.breakdown!, { key: "1.3", title: "One more", estimate: "1h", dependsOn: [], acceptance: "More" }] } }, VP, PERSON);
    at("10:30");
    scaffold(id);
    const added = tasks(id).filter((task) => task.createdBy === BOT);
    const shown = preview();
    expect(shown.scaffolds).toEqual([]);
    expect(added.map((task) => task.title)).toEqual(["1.3 One more"]);
    expect(shown.records.map((item) => item.identifier)).toEqual(added.map((task) => task.identifier));
  });

  it("of an umbrella whose sub-ideas made the tasks is undone at the umbrella", () => {
    const umbrella = plan.capture({ title: "Umbrella", plan: { ...PLAN, breakdown: [] } }, VP).id;
    const sub = shaped("Half", PLAN, { parent: umbrella });
    plan.update(umbrella, { maturity: "shaped" }, VP, PERSON);
    at("10:30");
    scaffold(umbrella);
    expect(store.getIssue(sub).kind).toBe("epic");
    at("13:00");
    const shown = preview();
    expect(shown.scaffolds.map((item) => [item.title, item.subIdeas.map((idea) => idea.title), item.records.length])).toEqual([["Umbrella", ["Half"], 2]]);
    retract();
    expect([store.getIssue(umbrella).kind, store.getIssue(sub).kind]).toEqual(["idea", "idea"]);
  });

  it("they made under an epic somebody else scaffolded is undone alone", () => {
    const umbrella = shaped("Umbrella", { ...PLAN, goal: "Both halves" });
    scaffold(umbrella, VP);
    const sub = shaped("Late half", PLAN, { parent: umbrella });
    at("10:30");
    scaffold(sub);
    expect(preview().scaffolds.map((item) => item.title)).toEqual(["Late half"]);
    retract();
    expect([store.getIssue(umbrella).kind, store.getIssue(sub).kind]).toEqual(["epic", "idea"]);
    expect(tasks(umbrella)).toHaveLength(2);
  });
});

describe("taking it back", () => {
  it("takes all of it in one write, and each thing comes back on its own", () => {
    const { ours, epic, child, lone, comment } = mess();
    const id = shaped();
    at("11:00");
    scaffold(id);
    at("13:00");
    const instant = (kind: string) => store.listIssueEvents(ours.id, { limit: 100 }).filter((event) => event.kind === kind).at(-1)!;
    const done = retract();
    expect(done).toMatchObject({ reason: "it misread the brief", warnings: [] });
    for (const gone of [epic, child, lone]) expect(store.getIssue(gone.id).voided).toMatchObject({ by: VP, reason: "it misread the brief" });
    // Each void is its own: a child names the parent it went with, never the batch.
    expect(store.getIssue(child.id).voided!.root).toBe(epic.id);
    expect(store.getIssue(lone.id).voided!.root).toBe(lone.id);
    expect(store.listComments(ours.id)).toEqual([]);
    expect(store.getDocument(ours.id, "notes").body).toBe("Use the new template.");
    expect(store.retractedDocuments(ours.id)).toMatchObject([{ key: "plan", by: VP, reason: "it misread the brief" }]);
    expect(store.blockersOf(ours.id)).toEqual([]);
    expect(instant("comment_retracted").createdAt).toBe(instant("document_reverted").createdAt);
    expect(preview()).toMatchObject({ records: [], scaffolds: [], comments: [], documents: [] });
    const text = actorRetractedText(done);
    expect(text).toContain(`back with staple void restore ${lone.identifier} --person`);
    expect(text).toContain(`back with staple comment restore ${comment.id} --person`);

    store.voids().restore(lone.id, VP, PERSON);
    expect(store.listComments(lone.id)).toHaveLength(1);
    expect(store.getDocument(lone.id, "context").body).toBe("My own context");
    expect(store.blockersOf(ours.id).map((blocker) => blocker.id)).toEqual([lone.id]);
    expect(store.getIssue(epic.id).voided).toBeTruthy();
    store.voids().restore(epic.id, VP, PERSON);
    expect(store.listIssues({ parent: epic.id }).map((issue) => issue.id)).toEqual([child.id]);
    store.restoreComment(comment.id, PERSON, VP);
    expect(store.listComments(ours.id)).toHaveLength(1);
    store.restoreDocument(ours.id, "plan", PERSON, VP);
    expect(store.getDocument(ours.id, "plan").body).toBe("Delete the cache first.");
    store.revertDocument(ours.id, "notes", 2, { reason: "it was right", ...PERSON }, VP);
    expect(store.getDocument(ours.id, "notes").body).toBe("Use the old template.");
  });

  it("writes nothing when any part of it fails on the way", () => {
    mess();
    const id = shaped();
    at("11:00");
    scaffold(id);
    at("13:00");
    const { fingerprint } = preview();
    const before = everything();
    // The last write of all: everything before it is in the transaction already.
    const real = store.undoScaffold.bind(store);
    const fails = vi.spyOn(store, "undoScaffold").mockImplementation((...args) => {
      expect(everything()).not.toBe(before);
      real(...args);
      throw new Error("the disk is full");
    });
    expect(() => retract(fingerprint)).toThrow("the disk is full");
    expect(everything()).toBe(before);
    fails.mockRestore();
    retract(fingerprint);
  });

  it("cuts links to other workspaces, which live in the hub, once the write is in, and not when it is not", () => {
    const { store: other } = initWorkspace({ global: true, slug: "other" });
    const waits = other.createIssue({ title: "Waits for it" });
    at("10:30");
    const junk = by(BOT, "Junk");
    const id = shaped();
    scaffold(id);
    const [task] = tasks(id);
    const linked = (write?: (hub: Hub) => void) => {
      const hub = Hub.open();
      try {
        write?.(hub);
        return hub.listCrossLinks().length;
      } finally {
        hub.close();
      }
    };
    linked((hub) => {
      hub.addCrossLink(junk.identifier, waits.identifier);
      hub.addCrossLink(task!.identifier, waits.identifier);
    });
    const fails = vi.spyOn(store.unscaffolds(), "within").mockImplementation(() => {
      throw new Error("the disk is full");
    });
    expect(() => retract()).toThrow("the disk is full");
    expect(linked()).toBe(2);
    fails.mockRestore();
    expect(retract().warnings).toEqual([]);
    expect(linked()).toBe(0);
    store.voids().restore(junk.id, VP, PERSON);
    expect(linked()).toBe(1);
    other.db.close();
  });

  it("names everything in the way and writes nothing", () => {
    const { lone } = mess();
    store.checkoutIssue(lone.id, "carol");
    const before = everything();
    const shown = preview();
    expect(shown.blockers).toEqual([{ identifier: lone.identifier, title: lone.title, problems: ["is checked out by carol", "was started (it is in_progress)", "has an open attempt by carol"], leave: true, needs: null }]);
    expect(actorPreviewText(shown)).toMatch(/all or none[\s\S]*is checked out by carol[\s\S]*Nothing was written/);
    const error = refused(() => retract(), "validation");
    expect(error.message).toContain(`${lone.identifier} "Delete the cache" is checked out by carol`);
    expect(everything()).toBe(before);
  });

  it("is stopped by a record of theirs that one device voided and another has open", () => {
    const { lone, ours } = mess();
    at("11:00");
    const bare = by(BOT, "Nothing on it");
    // As a sync leaves it: the void's mark beside a status that moved on.
    const contest = (id: string) => store.db.prepare("UPDATE issues SET voided_at = ?, void_root = id WHERE id = ?").run(SINCE, id);
    contest(bare.id);
    const told = [expect.stringContaining("voided on one device")];
    expect(preview().blockers).toEqual([{ identifier: bare.identifier, title: bare.title, problems: told, leave: true, needs: null }]);
    expect(refused(() => retract(), "validation").message).toContain(bare.identifier);
    expect(store.listComments(ours.id)).toHaveLength(1);

    // Left standing, by the reference every surface offers.
    const window = { ...WINDOW, except: [bare.identifier] };
    expect(preview(window)).toMatchObject({ blockers: [], left: [{ identifier: bare.identifier, why: "you left it standing" }] });

    // With their comment and document on it, leaving it standing would not do: nothing is written to it until it is settled.
    contest(lone.id);
    const stuck = { identifier: lone.identifier, problems: told, leave: false, needs: expect.stringContaining("staple doctor") };
    expect(preview(window).blockers).toMatchObject([stuck]);
    expect(preview({ ...window, except: [bare.identifier, lone.identifier] }).blockers).toMatchObject([stuck]);
    const text = actorPreviewText(preview(window));
    expect(text).toMatch(new RegExp(`They need:\\n  ${lone.identifier} +settle which device was right`));
    expect(text).not.toContain("--except");
    store.db.prepare("UPDATE issues SET voided_at = NULL, void_root = NULL WHERE id = ?").run(lone.id);
    retract(preview(window).fingerprint, window);
    expect(store.getIssue(lone.id).voided).toBeTruthy();
  });

  it("offers to leave standing only what that would clear, and names each record once", () => {
    const { id } = plan.capture({ title: "Search", maturity: "exploring", plan: PLAN }, VP, PERSON);
    at("10:30");
    plan.update(id, { plan: { goal: "Lose things" } }, BOT, {});
    const started = by(BOT, "Started");
    at("13:00");
    plan.update(id, { maturity: "dropped" }, VP, PERSON);
    const number = store.getIssue(id).identifier;
    const stuck = { identifier: number, leave: false, needs: expect.stringContaining("goal") };
    expect(preview().blockers).toMatchObject([stuck]);
    // Naming it anyway changes nothing, and is not offered again.
    expect(preview({ ...WINDOW, except: [number, id] })).toMatchObject({ except: [number], blockers: [stuck] });
    expect(actorPreviewText(preview({ ...WINDOW, except: [number] }))).not.toContain("--except");
    store.checkoutIssue(started.id, "carol");
    const text = actorPreviewText(preview());
    expect(text).toContain(`Settle the others, or leave them standing: staple retract --actor bot --since ${SINCE} --until ${UNTIL} --except ${started.identifier}`);
    expect(text.split("--except ")[1]).toBe(started.identifier);
    expect(text).toMatch(new RegExp(`They need:\\n  ${number} +change its document goal by hand`));
  });

  it("leaves standing what the person names, with everything above it, and takes the rest", () => {
    const { ours, epic, child, lone } = mess();
    const id = shaped();
    at("11:00");
    scaffold(id);
    at("13:00");
    const [first, second] = tasks(id);
    // Once started, never voided again: releasing the claim does not help.
    for (const started of [lone, child, first!]) {
      store.checkoutIssue(started.id, "carol");
      store.releaseIssue(started.id, "carol");
    }
    expect(preview().blockers.map((entry) => entry.identifier).sort()).toEqual([lone, epic, child, first!].map((issue) => issue.identifier).sort());
    const blocked = [lone, child, first!].map((issue) => issue.identifier);
    expect(actorPreviewText(preview())).toContain("leave them standing: staple retract --actor bot");

    const window = { ...WINDOW, except: blocked };
    const shown = preview(window);
    expect(shown).toMatchObject({ blockers: [], scaffolds: [], except: blocked });
    expect(shown.records).toEqual([]);
    expect(shown.left.map((item) => [item.identifier, item.why])).toEqual([
      [epic.identifier, `you left ${child.identifier} standing, which is under it`],
      [child.identifier, "you left it standing"],
      [lone.identifier, "you left it standing"],
      [first!.identifier, "you left it standing"],
      [store.getIssue(id).identifier, `you left ${first!.identifier} standing, which it made`],
    ]);
    // It stands without what they wrote on it.
    expect(shown.comments.map((item) => item.identifier)).toEqual([ours.identifier, lone.identifier]);
    expect(actorPreviewText(shown)).toContain(`--except ${blocked.join(",")} --confirm`);
    refused(() => retract(shown.fingerprint), "revision_conflict");
    retract(shown.fingerprint, window);
    expect([lone, epic, child, first!, second!].some((issue) => store.getIssue(issue.id).voided)).toBe(false);
    refused(() => preview({ ...WINDOW, except: ["APP-999"] }), "not_found");
  });

  it("is stopped by somebody else's record under theirs that two devices disagree on", () => {
    const { epic, ours } = mess();
    const theirs = by("mira", "Contested", { parent: epic.id, status: "todo" });
    store.db.prepare("UPDATE issues SET voided_at = ?, void_root = id WHERE id = ?").run(SINCE, theirs.id);
    expect(preview().blockers).toMatchObject([{ identifier: theirs.identifier, problems: [expect.stringContaining("voided on one device")], leave: true }]);
    refused(() => retract(), "validation");
    expect(store.listComments(ours.id)).toHaveLength(1);
    const window = { ...WINDOW, except: [theirs.identifier] };
    retract(preview(window).fingerprint, window);
    expect(store.getIssue(epic.id).voided).toBeFalsy();
  });

  it.each([
    ["a new thing of theirs", ({ ours }: ReturnType<typeof mess>) => (at("11:30"), say(ours.id, "One more"))],
    ["a status", ({ lone }: ReturnType<typeof mess>) => store.updateIssue(lone.id, { status: "todo" }, VP)],
    ["a document written over", ({ ours }: ReturnType<typeof mess>) => write(ours.id, "notes", "Fixed by hand", VP)],
    ["a comment already retracted", ({ comment }: ReturnType<typeof mess>) => store.retractComment(comment.id, { reason: "wrong", ...PERSON }, VP)],
    ["somebody at work on one", ({ lone }: ReturnType<typeof mess>) => store.checkoutIssue(lone.id, "carol")],
    ["another change of theirs", ({ ours }: ReturnType<typeof mess>) => (at("11:30"), store.setEstimate(ours.id, 60, BOT))],
    ["a child filed under one", ({ epic }: ReturnType<typeof mess>) => by("mira", "New", { parent: epic.id })],
    ["somebody else's title", ({ lone }: ReturnType<typeof mess>) => store.updateIssue(lone.id, { title: "Keep the cache" }, "mira")],
    ["somebody else's description", ({ child }: ReturnType<typeof mess>) => store.updateIssue(child.id, { description: "It matters" }, "mira")],
    ["somebody else's comment", ({ child }: ReturnType<typeof mess>) => say(child.id, "I need this", "mira")],
    ["somebody else's comment taken back", ({ child }: ReturnType<typeof mess>) => store.retractComment(store.listComments(child.id)[0]!.id, { reason: "no", ...PERSON }, VP)],
    ["somebody else's document", ({ lone }: ReturnType<typeof mess>) => write(lone.id, "findings", "What I found", "mira")],
    ["somebody else's revision", ({ lone }: ReturnType<typeof mess>) => write(lone.id, "context", "Corrected", "mira")],
    ["somebody else's file", ({ lone }: ReturnType<typeof mess>) => store.attachFile(lone.id, { filename: "log.txt", bytes: Buffer.from("log"), author: "mira" })],
    ["an estimate", ({ child }: ReturnType<typeof mess>) => store.setEstimate(child.id, 60, "mira")],
    ["somebody's verdict on a criterion", ({ lone }: ReturnType<typeof mess>) => markCriterion(store, lone.id, 1, { verdict: "unmet", note: "It is still read" }, "mira")],
    ["somebody's recorded review", ({ lone }: ReturnType<typeof mess>) => recordReview(store, lone.id, { verdict: "pass", reviewer: "mira", findings: 0 }, "mira")],
    ["a verdict on a task of the scaffold", ({ task }: ReturnType<typeof mess>) => markCriterion(store, task.id, 1, { verdict: "unmet", note: "Not yet" }, "mira")],
    ["a place in the queue", ({ lone }: ReturnType<typeof mess>) => store.queue().enqueue(lone.id, {}, "mira")],
    ["what is left", ({ shared }: ReturnType<typeof mess>) => write(shared.id, "notes", "built on it again", "mira")],
    ["a gate a comment may be about", ({ gated }: ReturnType<typeof mess>) => store.gateIssue(gated.id, { owner: VP }, VP)],
    ["a comment on a task of the scaffold", ({ task }: ReturnType<typeof mess>) => say(task.id, "On it", "mira")],
    ["a document on a task of the scaffold", ({ task }: ReturnType<typeof mess>) => write(task.id, "findings", "What I found", "mira")],
    ["an estimate on a task of the scaffold", ({ task }: ReturnType<typeof mess>) => store.setEstimate(task.id, 60, "mira")],
    ["the title of the scaffolded epic", ({ scaffolded }: ReturnType<typeof mess>) => store.updateIssue(scaffolded, { title: "Checkout, again" }, "mira")],
    ["the scaffolded epic queued", ({ scaffolded }: ReturnType<typeof mess>) => store.queue().enqueue(scaffolded, {}, "mira")],
  ])("refuses with revision_conflict when %s changed it since the preview", (_name, change) => {
    // Beside the mess: a scaffold, a document somebody built on, and a parent that was never gated.
    at("08:30");
    const scaffolded = shaped("Checkout", PLAN);
    const shared = by(VP, "Shared");
    const gated = by(VP, "Gated", { kind: "epic" });
    by(VP, "Under it", { parent: gated.id });
    const made = mess();
    at("11:00");
    scaffold(scaffolded);
    say(gated.id, "On the parent");
    write(shared.id, "notes", "bot");
    write(shared.id, "notes", "built on it", "mira");
    say(made.child.id, "Useful", "mira");
    at("13:00");
    const { fingerprint } = preview();
    change({ ...made, scaffolded, shared, gated, task: tasks(scaffolded)[0]! });
    const before = everything();
    expect(refused(() => retract(fingerprint), "revision_conflict").detail).toMatchObject({ fingerprint: preview().fingerprint });
    expect(everything()).toBe(before);
  });

  it("is a person's, with a reason, for a preview they read, while the experiment is on", () => {
    mess();
    const { fingerprint } = preview();
    const attempt = (over: { reason?: string; expect?: string | null; person?: typeof PERSON.person | null }) => () =>
      store.actorRetractions().retract(WINDOW, { reason: over.reason ?? "wrong", expect: over.expect === undefined ? fingerprint : over.expect }, VP, { person: over.person === undefined ? PERSON.person : over.person });
    expect(refused(attempt({ reason: " " }), "validation").message).toContain("needs a reason");
    expect(refused(attempt({ person: null }), "validation").detail).toMatchObject({ personOnly: true });
    for (const expected of ["", null]) expect(refused(attempt({ expect: expected }), "validation").message).toContain("Preview it first");
    store.setSetting("labs.retraction", false, VP, PERSON.person);
    refused(attempt({}), "feature_off");
    refused(() => preview(), "feature_off");
  });

  it("refuses when there is nothing to take back", () => {
    const shown = preview({ ...WINDOW, actor: "nobody" });
    expect(actorPreviewText(shown)).toContain("nobody wrote nothing from");
    expect(refused(() => retract(shown.fingerprint, { ...WINDOW, actor: "nobody" }), "validation").message).toContain("nothing in that window");
  });
});
