/**
 * Which flow a ticket follows (`core/flow-resolution.ts`): nearest first over published versions,
 * the settings that point a task type and the workspace at one, and what a workspace with no flow
 * keeps exactly as it was.
 */
import { StatementSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { FLOW_ENTITIES, countFlowRows, type FlowPayload } from "../src/core/flow-records.js";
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

  it("passes over a place that names a flow with nothing to give, and says so", () => {
    const [epic, ticket] = [issue("Epic", { kind: "epic" }), issue("Elsewhere")];
    const bug = issue("Broken", { kind: "bug", parent: epic.id });
    const ignored = () => resolveFlow(store, bug.id).ignored.map(({ name, source, reason }) => `${name} @ ${source.kind}: ${reason}`);
    const [bugs, everyone] = [published("Bugs"), published("Everyone")];
    store.setSetting("flows.byKind", { bug: bugs }, "sam", PERSON);
    store.setSetting("flows.default", everyone, "sam", PERSON);
    expect(shape(bug.id)).toEqual(["Bugs @ kind:bug", "Everyone @ workspace"]);
    expect(ignored()).toEqual([]);

    // What a pull can leave: the flow changed elsewhere, and the setting still names it.
    const change = (id: string, fields: Partial<FlowPayload<"flow">>) => updateFlow(store, id, fields, "sam");
    change(bugs, { retiredAt: "2026-12-01T10:00:00.000Z" });
    expect([shape(bug.id), ignored()]).toEqual([["Everyone @ workspace"], ["Bugs @ kind: removed"]]);
    change(bugs, { retiredAt: null, scope: { kind: "issue", id: ticket.id } });
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(ticket.id);
    change(everyone, { headVersionId: null });
    expect([shape(bug.id), ignored()]).toEqual([["Staple default @ built-in"], ["Bugs @ kind: removed", "null @ workspace: unpublished"]]);
    change(everyone, { headVersionId: "fv_not_here_yet" });
    expect(ignored()[1]).toBe("null @ workspace: missing");
    store.db.prepare("DELETE FROM flows").run();
    expect(ignored()).toEqual(["null @ kind: missing", "null @ workspace: missing"]);

    change(createFlow(store, { scope: { kind: "issue", id: epic.id } }, "sam").id, {});
    expect(ignored()[0]).toBe("null @ parent: unpublished");
  });

  it("lists one flow once, however many places name it, and hides no text in what it hides", () => {
    const [both, bugs] = [published("Both"), published("Bugs")];
    store.setSetting("flows.byKind", { bug: both }, "sam", PERSON);
    store.setSetting("flows.default", both, "sam", PERSON);
    const bug = issue("Broken", { kind: "bug" });
    expect(shape(bug.id)).toEqual(["Both @ kind:bug"]);
    store.setSetting("flows.byKind", { bug: bugs }, "sam", PERSON);
    const { shadowed } = resolveFlow(store, bug.id);
    expect(shadowed.map((flow) => Object.keys(flow).sort())).toEqual([["flowId", "name", "number", "source", "versionId"]]);
  });

  it("answers no flow for an idea, a milestone or a horizon", () => {
    store.setSetting("flows.default", published("Workspace"), "sam", PERSON);
    const milestone = issue("Release", { kind: "milestone" });
    published("Release flow", milestone.id);
    store.plan().upgradeRecords();
    const idea = store.plan().capture({ title: "Later" }, "sam", { person: PERSON });
    const horizon = store.db.prepare("SELECT id FROM issues WHERE plan_rank IS NOT NULL AND kind = 'milestone'").get() as { id: string };
    for (const id of [milestone.id, idea.id, horizon.id]) expect(resolveFlow(store, id)).toEqual({ flow: null, shadowed: [], ignored: [] });
  });
});

describe("a voided record", () => {
  it("follows no flow itself, and takes its own away from what is still under it", () => {
    const [epic, workspace] = [issue("Epic", { kind: "epic" }), published("Workspace")];
    store.setSetting("flows.default", workspace, "sam", PERSON);
    store.setSetting("labs.retraction", true, "sam", PERSON);
    published("On the epic", epic.id);
    store.voids().void(epic.id, { reason: "Filed twice" }, "sam", { person: PERSON });
    expect(resolveFlow(store, epic.id)).toEqual({ flow: null, shadowed: [], ignored: [] });
    // Filed under it on another device while it was being voided here.
    const ticket = issue("Ticket");
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(epic.id, ticket.id);
    expect(shape(ticket.id)).toEqual(["Workspace @ workspace"]);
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

  it("costs two reads, and a pinned few with one", () => {
    const ticket = issue("Ticket", { parent: issue("Epic", { kind: "epic" }).id });
    expect(statements(() => resolveFlow(store, ticket.id))).toBe(2);
    published("On the ticket", ticket.id);
    store.setSetting("flows.default", published("Workspace"), "sam", PERSON);
    resolveFlow(store, ticket.id); // The settings it changed are read again.
    // The walk and the settings once, two reads for the workspace's flow and three for the one set on an issue.
    expect(statements(() => resolveFlow(store, ticket.id))).toBe(13);
  });
});

describe("the settings", () => {
  it("refuse a flow or a task type that is not there, and keep an entry they already held", () => {
    const bugs = published("Bugs");
    const set = (key: string, value: unknown) => () => store.setSetting(key, value, "sam", PERSON);
    expect(set("flows.default", "nowhere")).toThrow(/No flow has the id/);
    expect(set("flows.default", "")).toThrow(/must name a flow/);
    expect(set("flows.byKind", { bug: "nowhere" })).toThrow(/No flow has the id/);
    const { id: draft } = createFlow(store, {}, "sam");
    expect(set("flows.default", draft)).toThrow(/no published version/);
    const gone = issue("Gone");
    const orphan = published("Orphan", gone.id);
    store.db.prepare("DELETE FROM issues WHERE id = ?").run(gone.id);
    expect(set("flows.default", orphan)).toThrow(/was removed, or the ticket/);
    expect(set("flows.byKind", { bug: orphan })).toThrow(/was removed, or the ticket/);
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
