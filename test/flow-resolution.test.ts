/**
 * Which flow a ticket follows (`core/flow-resolution.ts`): nearest first over published versions,
 * the settings that point a task type and the workspace at one, and what a workspace with no flow
 * keeps exactly as it was.
 */
import { StatementSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { FLOW_ENTITIES, countFlowRows } from "../src/core/flow-records.js";
import { resolveFlow, type ResolvedFlow } from "../src/core/flow-resolution.js";
import { addFlowVersion, createFlow, updateFlow } from "../src/core/flow-store.js";
import { STAPLE_DEFAULT_FLOW } from "../src/core/flows/staple-default.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { buildAndReview } from "./flow-fixtures.js";

const PERSON = { via: "cli" } as const;
let store: WorkspaceStore;
beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "APP");
  store.addKind({ id: "milestone", label: "Milestone" });
});

const issue = (title: string, input: Record<string, unknown> = {}) => store.createIssue({ title, ...input });
const stored = (name: string) => serializeFlow({ ...buildAndReview, name });

/** A flow with one published version, on an issue or on nothing. */
function published(name: string, issueId?: string): string {
  const { id } = createFlow(store, issueId ? { scope: { kind: "issue", id: issueId } } : {}, "sam");
  const { versionId } = addFlowVersion(store, { flowId: id, stored: stored(name), note: "First" }, "sam");
  updateFlow(store, id, { headVersionId: versionId }, "sam");
  return id;
}

/** The winner, then what it hides, each with where it comes from. */
function shape(issueId: string): string[] {
  const { flow, shadowed } = resolveFlow(store, issueId);
  return [flow, ...shadowed].map((each) => (each ? `${each.name} @ ${each.source.kind}${each.source.ref ? `:${each.source.ref}` : ""}` : "none"));
}

/** The statements `read` runs. */
function statements(read: () => unknown): number {
  const proto = StatementSync.prototype as unknown as Record<"all" | "get", (...args: unknown[]) => unknown>;
  const { all, get } = proto;
  let count = 0;
  proto.all = function (this: unknown, ...args) { count += 1; return all.apply(this, args); };
  proto.get = function (this: unknown, ...args) { count += 1; return get.apply(this, args); };
  try {
    read();
  } finally {
    Object.assign(proto, { all, get });
  }
  return count;
}

describe("nearest first", () => {
  it("is the ticket, its parents, its milestone, its task type, the workspace, then Staple's own", () => {
    const milestone = issue("Release", { kind: "milestone" });
    const epic = issue("Epic", { kind: "epic" });
    const parent = issue("Parent", { parent: epic.id });
    const ticket = issue("Ticket", { parent: parent.id, kind: "bug" });
    store.milestones().addMember(milestone.identifier, epic.identifier, {}, "sam");
    expect(shape(ticket.id)).toEqual(["Staple default @ built-in"]);

    store.setSetting("flows.default", published("Workspace"), "sam", PERSON);
    expect(shape(ticket.id)).toEqual(["Workspace @ workspace"]);
    store.setSetting("flows.byKind", { bug: published("Bugs") }, "sam", PERSON);
    published("Milestone", milestone.id);
    published("Epic", epic.id);
    published("Parent", parent.id);
    published("Ticket", ticket.id);
    expect(shape(ticket.id)).toEqual([
      `Ticket @ ticket:${ticket.identifier}`, `Parent @ parent:${parent.identifier}`, `Epic @ parent:${epic.identifier}`,
      `Milestone @ milestone:${milestone.identifier}`, "Bugs @ kind:bug", "Workspace @ workspace",
    ]);
    // A ticket of another type, beside it.
    expect(shape(issue("Other").id)).toEqual(["Workspace @ workspace"]);
  });

  it("lets a task type go back to Staple's own flow", () => {
    store.setSetting("flows.default", published("Workspace"), "sam", PERSON);
    store.setSetting("flows.byKind", { bug: "staple-default" }, "sam", PERSON);
    expect(shape(issue("Broken", { kind: "bug" }).id)).toEqual(["Staple default @ kind:bug", "Workspace @ workspace"]);
  });

  it("follows the older of two flows set on one issue apart, and reports the other", () => {
    const ticket = issue("Ticket");
    const [first, second] = [published("First", ticket.id), published("Second", ticket.id)];
    const createdAt = (id: string, at: string) => store.db.prepare("UPDATE flows SET created_at = ? WHERE id = ?").run(at, id);
    const where = `ticket:${ticket.identifier}`;
    for (const [older, newer, order] of [[first, second, ["First", "Second"]], [second, first, ["Second", "First"]]] as const) {
      createdAt(older, "2026-12-01T10:00:00.000Z");
      createdAt(newer, "2026-12-01T11:00:00.000Z");
      expect(shape(ticket.id)).toEqual(order.map((name) => `${name} @ ${where}`));
    }
  });

  it("passes over a draft, a removed flow and a head this device does not hold", () => {
    const ticket = issue("Ticket");
    const draft = { stored: stored("Draft"), baseVersionId: null, author: "sam", savedAt: "2026-12-01T10:00:00.000Z" };
    createFlow(store, { scope: { kind: "issue", id: ticket.id }, draft }, "sam");
    const removed = published("Removed", ticket.id);
    updateFlow(store, removed, { retiredAt: "2026-12-01T10:00:00.000Z" }, "sam");
    createFlow(store, { scope: { kind: "issue", id: ticket.id }, headVersionId: "fv_not_here_yet" }, "sam");
    expect(shape(ticket.id)).toEqual(["Staple default @ built-in"]);
    updateFlow(store, published("Published", ticket.id), { draft }, "sam");
    expect(shape(ticket.id)).toEqual([`Published @ ticket:${ticket.identifier}`]);
  });

  it("answers no flow for an idea, a milestone or a horizon", () => {
    store.setSetting("flows.default", published("Workspace"), "sam", PERSON);
    const milestone = issue("Release", { kind: "milestone" });
    published("Release flow", milestone.id);
    store.plan().upgradeRecords();
    const idea = store.plan().capture({ title: "Later" }, "sam", { person: PERSON });
    const horizon = store.db.prepare("SELECT id FROM issues WHERE plan_rank IS NOT NULL AND kind = 'milestone'").get() as { id: string };
    for (const id of [milestone.id, idea.id, horizon.id]) expect(resolveFlow(store, id)).toEqual({ flow: null, shadowed: [] });
  });
});

describe("a workspace with no flow", () => {
  it("is given Staple's own, which runs nothing, and nothing is written", () => {
    const ticket = issue("Ticket");
    const before = store.db.prepare("SELECT total_changes() AS n").get();
    const { flow } = resolveFlow(store, ticket.id);
    expect(flow).toMatchObject({ flowId: "staple-default", source: { kind: "built-in", ref: null }, stored: serializeFlow(STAPLE_DEFAULT_FLOW) } satisfies Partial<ResolvedFlow>);
    expect(JSON.parse(flow!.stored)).toMatchObject({ executes: "legacy" });
    expect(store.db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
    for (const entity of FLOW_ENTITIES) expect(countFlowRows(store.db, entity), entity).toBe(0);
  });

  it("costs two reads, and a ticket's own reads cost the same with a flow as without", () => {
    const ticket = issue("Ticket", { parent: issue("Epic", { kind: "epic" }).id });
    const reads = {
      show: () => store.getIssue(ticket.identifier), context: () => store.context(ticket.identifier), list: () => store.listIssues({}),
      next: () => store.queue().effectiveQueue({ actor: "bot" }),
    };
    const cost = () => Object.fromEntries(Object.entries(reads).map(([name, read]) => [name, statements(read)]));
    const answers = () => JSON.stringify([reads.show(), reads.context(), reads.list(), reads.next()]);
    expect(statements(() => resolveFlow(store, ticket.id))).toBe(2);
    // Each side is measured once the settings it changed are read again.
    cost();
    const [costBefore, answersBefore] = [cost(), answers()];
    published("On the ticket", ticket.id);
    store.setSetting("flows.default", published("Workspace"), "sam", PERSON);
    cost();
    expect(cost()).toEqual(costBefore);
    expect(answers()).toBe(answersBefore);
    // The issue, whether anything is published, the walk (three), what is set there, then two for each flow.
    resolveFlow(store, ticket.id);
    expect(statements(() => resolveFlow(store, ticket.id))).toBeLessThanOrEqual(12);
  });
});

describe("the settings", () => {
  it("refuse a flow or a task type that is not there, and keep an entry they already held", () => {
    const bugs = published("Bugs");
    const set = (key: string, value: unknown) => () => store.setSetting(key, value, "sam", PERSON);
    expect(set("flows.default", "nowhere")).toThrow(/No flow has that id/);
    expect(set("flows.byKind", { bug: "nowhere" })).toThrow(/No flow has that id/);
    expect(set("flows.byKind", { nothing: bugs })).toThrow(/Unknown kind/);
    expect(set("flows.byKind", { milestone: bugs })).toThrow(/follows no flow itself/);
    expect(set("flows.byKind", [bugs])).toThrow(/one flow id for each task type/);
    expect(set("flows.publishers", ["sam", ""])).toThrow(/list of names/);
    set("flows.byKind", { bug: bugs })();
    updateFlow(store, bugs, { retiredAt: "2026-12-01T10:00:00.000Z" }, "sam");
    set("flows.byKind", { bug: bugs, task: published("Tasks") })();
    expect(set("flows.byKind", { bug: bugs, spike: bugs })).toThrow();
  });

  it("are a person's to change", () => {
    for (const [key, value] of [["flows.default", "staple-default"], ["flows.byKind", {}], ["flows.publishers", []], ["flows.agentProposals", false]] as const) {
      expect(() => store.setSetting(key, value, "bot"), key).toThrow(/Only a person can change/);
      expect(() => store.resetSetting(key, "bot"), key).toThrow(/Only a person can change/);
    }
  });

  it("drop a task type's flow with the task type, whoever removes it", () => {
    store.addKind({ id: "research", label: "Research" });
    const [one, two] = [published("One"), published("Two")];
    store.setSetting("flows.byKind", { research: one, bug: two }, "sam", PERSON);
    store.removeKind("research", {}, "bot");
    expect(store.getSetting("flows.byKind")).toEqual({ bug: two });
    store.removeKind("bug", {}, "bot");
    expect(store.settingValue("flows.byKind")).toMatchObject({ value: {}, source: "default" });
  });
});
