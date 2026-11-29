import { describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { buildBrief } from "../src/core/run-brief.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { hidePlanning, restorePlanning, NOT_SET_UP } from "./fixtures/planning-hidden.js";

const PERSON = { via: "cli" };
const OFF = NOT_SET_UP;
function workspace() {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  return new WorkspaceStore(db, "larkspur", "LAR");
}

describe("planning while it is not set up", () => {
  it("refuses plan writes off and keeps ideas out of tasks, numbers, checkout and pickup in both states", () => {
    const store = workspace();
    expect(() => store.plan().capture({ title: "Hidden" }, "agent")).toThrow(OFF);
    store.plan().upgradeRecords();
    const idea = store.plan().capture({ title: "Larkspur idea" }, "agent");
    hidePlanning(store);
    expect(() => store.plan().capture({ title: "Hidden" }, "agent")).toThrow(OFF);
    expect(store.listIssues({ includeResolved: true }).map(i => i.id)).not.toContain(idea.id);
    expect(store.listIssues({ kind: ["idea"], includeResolved: true })).toEqual([]);
    expect(store.tree().some(row => row.issue.id === idea.id)).toBe(false);
    expect(() => store.checkoutIssue(idea.id, "agent")).toThrow();
    expect(() => store.queue().enqueue(idea.id, {}, "agent")).toThrow();
    expect(() => store.updateIssue(idea.id, { kind: "task" }, "agent")).toThrow();
    expect(() => store.createIssue({ title: "Bypass", kind: "idea", createdBy: "agent" })).toThrow(/"idea"/);
    expect(store.getIssue(idea.id).identifier).toMatch(/^I-[A-Z]+-\d+$/);
    expect(store.queue().effectiveQueue().rows.some(row => row.issueId === idea.id)).toBe(false);
    store.db.close();
  });

  it("restores every stored idea, horizon, section, link and run setting byte for byte", () => {
    const store = workspace();
    store.plan().upgradeRecords();
    const horizon = store.plan().view().horizons[0]!;
    const idea = store.plan().capture({ title: "Larkspur launch", maturity: "shaped", plan: READY_PLAN, horizon: horizon.id }, "owner", { person: PERSON });
    const task = store.createIssue({ title: "Larkspur work", createdBy: "agent" });
    store.plan().adopt(idea.id, task.id, "agent");
    store.plan().setHorizonRun(horizon.id, { mode: "epic" }, "owner", { person: PERSON });
    const bytes = () => JSON.stringify(["issues", "documents", "plan_links", "plan_rows", "plan_members", "milestone_members"].map(table => store.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()));
    const before = bytes();
    const view = store.plan().view();
    hidePlanning(store);
    expect(store.planningOn()).toBe(false);
    expect(store.listIssues({ includeResolved: true }).find(i => i.id === horizon.id)?.kind).toBe("milestone");
    restorePlanning(store);
    expect(bytes()).toBe(before);
    expect(store.plan().view()).toEqual(view);
    store.db.close();
  });
});


it("horizon-run instructions are absent from next, detail, continue and run briefs while OFF", () => {
  const store = workspace();
  store.plan().upgradeRecords();
  const horizon = store.plan().view().horizons[0]!;
  const idea = store.plan().capture({ title: "Larkspur release", maturity: "shaped", plan: READY_PLAN, horizon: horizon.id }, "owner", { person: PERSON });
  const epic = store.plan().promote(idea.id, "owner", { person: PERSON });
  const task = store.createIssue({ title: "Larkspur task", parent: epic.id });
  store.plan().setHorizonRun(horizon.id, { mode: "epic", goal: ["Larkspur ships"] }, "owner", { person: PERSON });
  for (const enabled of [true, false, true]) {
    (enabled ? restorePlanning : hidePlanning)(store);
    const instructions = store.instructions(task.id);
    expect(instructions.some(i => i.key === "horizon-run")).toBe(enabled);
    const context = store.context(task.id);
    expect(context.instructions.some(i => i.key === "horizon-run")).toBe(enabled);
    const brief = buildBrief({ ref: task.identifier, title: task.title, workspace: "/tmp/larkspur", db: "/tmp/larkspur.db", runId: "larkspur", actor: "worker", finish: "in_review", instructions: null, ticketInstructions: instructions });
    expect(brief.includes("Stop for review after each epic")).toBe(enabled);
  }
  store.db.close();
});

it("continue_run omits horizon instructions while OFF", () => {
  const store = workspace();
  store.plan().upgradeRecords();
  const horizon = store.plan().view().horizons[0]!;
  const idea = store.plan().capture({ title: "Larkspur goal", maturity: "shaped", plan: READY_PLAN, horizon: horizon.id }, "owner", { person: PERSON });
  const epic = store.plan().promote(idea.id, "owner", { person: PERSON });
  const task = store.createIssue({ title: "Larkspur pickup", parent: epic.id });
  store.plan().setHorizonRun(horizon.id, { mode: "epic", goal: ["Larkspur ships"] }, "owner", { person: PERSON });
  hidePlanning(store);
  store.runs().start({ actor: "worker", scope: epic.id });
  const answer = store.runs().continue({ actor: "worker" });
  expect(answer.action).toBe("take");
  if (answer.action === "take") {
    expect(answer.issueId).toBe(task.id);
    expect(answer.instructions.some(i => i.key === "horizon-run")).toBe(false);
  }
  store.db.close();
});
