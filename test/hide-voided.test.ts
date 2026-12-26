/**
 * What a voided record leaves (`src/core/visibility.ts`, `design/semantics.md`, "Voided records"):
 * every core reader agents and people use, one by one, each beside the same reader showing it
 * before the void and in `--voided`. A void takes the edges, entries and memberships that name a
 * record out as it writes; the ones another device added meanwhile are what most readers here are
 * given, so what hides the record is the predicate and not the write.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attentionList } from "../src/core/attention.js";
import { catchupReport } from "../src/core/catchup.js";
import { ticketConnections } from "../src/core/coordination/connections.js";
import { listGroupedMilestoneRuns } from "../src/core/coordination/milestone-runs.js";
import { criteriaMarks, markCriterion, ticketCriteriaMarks } from "../src/core/criterion-marks.js";
import { openDb } from "../src/core/db.js";
import { Hub } from "../src/core/hub.js";
import { latestEventSeq, instructionChangesSince } from "../src/core/instructions.js";
import { ExternalWork } from "../src/core/integrations/external-work.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { scopeFactsOf } from "../src/core/scoped-graph.js";
import { WorkspaceStore } from "../src/core/store.js";
import { subtreePullRequestsFor } from "../src/core/subtree-pull-requests.js";
import { readUsage } from "../src/core/telemetry/read-usage.js";
import { threadSnapshot } from "../src/core/thread-snapshot.js";
import { ticketBranches } from "../src/core/ticket-branch.js";
import type { Issue } from "../src/core/types.js";
import { visibleSql } from "../src/core/visibility.js";
import { initWorkspace } from "../src/core/workspace.js";
import { listThread } from "../src/mcp-threads.js";
import { inspectWorkspaceTarget } from "../src/onboarding/workspace-inspect.js";
import { inventoryRow } from "../src/ui/workspace-routes.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const PERSON = { person: { via: "cli" } } as const;
const VP = "Ada Person";
const WHY = { reason: "scaffolded by mistake" };

let store: WorkspaceStore;

beforeEach(() => {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  store = new WorkspaceStore(db, "test", "TST");
  store.plan().upgradeRecords();
  store.setSetting("labs.retraction", true, VP, PERSON.person);
});

const task = (title: string, extra: Record<string, unknown> = {}) => store.createIssue({ title, ...extra });
const voided = (ref: string) => store.voids().void(ref, WHY, VP, PERSON);
const restore = (ref: string) => store.voids().restore(ref, VP, PERSON);

/** Voided on another device, with everything here that names it still standing: what sync leaves when both wrote. */
function voidedElsewhere(...ids: string[]): void {
  for (const id of ids) {
    store.db
      .prepare(
        `UPDATE issues SET voided_at = '2026-12-01T00:00:00.000Z', voided_by = ?, void_reason = 'elsewhere', void_root = ?,
                status = CASE kind WHEN 'idea' THEN status ELSE 'cancelled' END, updated_at = '2026-12-01T00:00:00.000Z' WHERE id = ?`,
      )
      .run(VP, ids[0]!, id);
  }
}
/** The same, on a ticket this device had claimed: both writes stand, and a person has to decide. */
function claimedMeanwhile(id: string): void {
  store.checkoutIssue(id, "bot");
  store.db.prepare("UPDATE issues SET voided_at = '2026-12-01T00:00:00.000Z', voided_by = ?, void_reason = 'elsewhere', void_root = id WHERE id = ?").run(VP, id);
}

/** Every workspace starts with these two horizons, which no test here is about. */
const HORIZONS = ["Now", "Next"];
const titles = (issues: readonly { title: string }[]) => issues.map((issue) => issue.title).filter((title) => !HORIZONS.includes(title));
type Node = { issue: Issue; children: Node[] };
const nested = (nodes: readonly unknown[]): unknown[] => (nodes as Node[]).filter(({ issue }) => !HORIZONS.includes(issue.title)).map(({ issue, children }) => (children.length ? [issue.title, nested(children)] : issue.title));

describe("lists", () => {
  it("leave it out whatever they are asked, but for the voided ones by name", () => {
    const epic = task("Wrong epic", { kind: "epic", assignee: "bot" });
    task("Wrong task", { parent: epic.id });
    task("Right");
    const dropped = task("Decided against");
    store.updateIssue(dropped.id, { status: "cancelled" }, "agent");
    const idea = store.plan().capture({ title: "Wrong idea" }, "agent");
    voided(epic.id);
    voided(idea.id);

    expect(titles(store.listIssues())).toEqual(["Right"]);
    expect(titles(store.listIssues({ includeResolved: true }))).toEqual(["Right", "Decided against"]);
    expect(titles(store.listIssues({ status: ["cancelled"] }))).toEqual(["Decided against"]);
    expect(titles(store.listIssues({ kind: ["epic", "idea"], includeResolved: true }))).toEqual([]);
    expect(titles(store.listIssues({ includePlan: true, includeResolved: true }))).not.toContain("Wrong idea");
    expect(titles(store.listIssues({ q: "wrong", includeResolved: true }))).toEqual([]);
    expect(titles(store.listIssues({ parent: epic.id, includeResolved: true }))).toEqual([]);
    expect(store.listIssuesPage({ includeResolved: true, excludeHorizons: true }, { limit: 2, offset: 0 })).toMatchObject({ hasMore: false });
    expect(titles(store.listGraphNodes({ includeResolved: true }))).toEqual(["Right", "Decided against"]);
    expect(store.presentationOrder().map((row) => store.getIssue(row.id).title).filter((title) => !HORIZONS.includes(title))).toEqual(["Right"]);

    expect(titles(store.listIssues({ voided: true })).sort()).toEqual(["Wrong epic", "Wrong idea", "Wrong task"]);
    expect(titles(store.listIssues({ voided: true, q: "task" }))).toEqual(["Wrong task"]);
    expect(titles(store.listIssues({ voided: true, assignee: "bot" }))).toEqual(["Wrong epic"]);
    expect(store.listIssues({ voided: true, kind: ["epic"] })).toMatchObject([{ voided: { by: VP, reason: WHY.reason, root: epic.id } }]);

    // Whatever the experiment says, before and after.
    store.setSetting("labs.retraction", false, VP, PERSON.person);
    expect(titles(store.listIssues({ includeResolved: true }))).toEqual(["Right", "Decided against"]);
    expect(store.listIssues({ voided: true })).toHaveLength(3);
    store.setSetting("labs.retraction", true, VP, PERSON.person);
    restore(epic.id);
    expect(titles(store.listIssues())).toEqual(["Wrong epic", "Wrong task", "Right"]);
  });

  it("show one that was claimed or moved while another device voided it", () => {
    const [claimed, moved] = [task("Claimed"), task("Moved")];
    claimedMeanwhile(claimed.id);
    voidedElsewhere(moved.id);
    store.db.prepare("UPDATE issues SET status = 'todo' WHERE id = ?").run(moved.id);
    expect(titles(store.listIssues())).toEqual(["Claimed", "Moved"]);
    expect(store.listIssues({ voided: true })).toEqual([]);
    // Both in sight, and neither handed to anyone until a person decides.
    expect([titles(store.inbox().ready), titles(store.inbox().blocked)]).toEqual([[], ["Claimed", "Moved"]]);
    const queue = store.queue().effectiveQueue();
    expect(queue.rows.map((row) => [row.title, row.eligibility, row.detail?.conflict])).toEqual([["Claimed", "claimed", "voided_conflict"], ["Moved", "unavailable", "voided_conflict"]]);
    expect(queue.next).toBeNull();
    expect(nested(store.tree())).toEqual(["Claimed", "Moved"]);
    store.db.prepare("UPDATE issues SET status = 'cancelled' WHERE id = ?").run(moved.id);
    expect(titles(store.listIssues({ includeResolved: true }))).toEqual(["Claimed"]);
  });

  it("show one that is claimed whatever its status, until the claim is given up", () => {
    const claimed = task("Claimed");
    claimedMeanwhile(claimed.id);
    // The void won the status, on a device that still holds the claim.
    store.db.prepare("UPDATE issues SET status = 'cancelled' WHERE id = ?").run(claimed.id);
    expect(titles(store.listIssues({ includeResolved: true }))).toEqual(["Claimed"]);
    expect(store.listIssues({ voided: true })).toEqual([]);
    expect(nested(store.tree())).toEqual(["Claimed"]);
    expect(store.queue().effectiveQueue().next).toBeNull();
    expect(() => store.releaseIssue(claimed.id, "somebody else")).toThrow(/held by bot/);
    expect(store.releaseIssue(claimed.id, "bot")).toMatchObject({ status: "cancelled", checkoutAgent: null, voided: { by: VP } });
    expect(store.listIssues({ includeResolved: true }).filter((issue) => issue.id === claimed.id)).toEqual([]);
    expect(titles(store.listIssues({ voided: true }))).toEqual(["Claimed"]);
    // Only the leftover of a void: any other cancelled ticket has no claim to give up.
    const dropped = task("Dropped");
    store.updateIssue(dropped.id, { status: "cancelled" }, "agent");
    store.db.prepare("UPDATE issues SET checkout_agent = 'bot', checkout_at = '2026-12-01T00:00:00.000Z' WHERE id = ?").run(dropped.id);
    expect(() => store.releaseIssue(dropped.id, "bot")).toThrow(/Cannot release: status is "cancelled"/);
  });

  it("the tree, which keeps in sight what sits under it, and the voided ones nested as they were", () => {
    const top = task("Epic", { kind: "epic" });
    const wrong = task("Wrong epic", { kind: "epic", parent: top.id });
    task("Wrong task", { parent: wrong.id });
    const meanwhile = task("Filed meanwhile", { parent: wrong.id });
    const alone = task("Wrong on its own", { kind: "epic" });
    const under = task("Filed under that", { parent: alone.id });
    store.db.prepare("UPDATE issues SET parent_id = NULL WHERE id IN (?, ?)").run(meanwhile.id, under.id);
    voided(wrong.id);
    voided(alone.id);
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(wrong.id, meanwhile.id);
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(alone.id, under.id);

    expect(nested(store.tree())).toEqual([["Epic", ["Filed meanwhile"]], "Filed under that"]);
    expect(nested(store.tree(top.identifier))).toEqual([["Epic", ["Filed meanwhile"]]]);
    expect(nested(store.tree(undefined, { voided: true }))).toEqual([["Wrong epic", ["Wrong task"]], "Wrong on its own"]);
    expect(nested(store.tree(top.identifier, { voided: true }))).toEqual([["Epic", [["Wrong epic", ["Wrong task"]]]]]);
  });

  it("counts and lookups: projects, titles already taken", () => {
    const project = store.projects().create({ name: "Docs" }, "agent");
    const wrong = task("Same title", { project: project.slug });
    task("Right", { project: project.slug });
    const idea = store.plan().capture({ title: "Same idea" }, "agent");
    voided(wrong.id);
    voided(idea.id);
    expect(store.projects().issueCounts().get(project.id)).toBe(1);
    expect(store.openSibling("Same title")).toBeUndefined();
    expect(store.openSibling("Same idea")).toBeUndefined();
  });
});

describe("a ticket's context", () => {
  it("names no voided ancestor, child, blocker, dependent, finding, origin or idea", () => {
    const parent = task("Parent", { kind: "epic", estimatedSeconds: 3600 });
    const here = task("Here", { parent: parent.id });
    const [child, blocker, dependent] = [task("Child", { parent: here.id, estimatedSeconds: 60 }), task("Blocker"), task("Dependent")];
    store.setBlockedBy(here.id, [blocker.id], "agent");
    store.setBlockedBy(dependent.id, [here.id], "agent");
    const finding = task("Finding", { foundIn: here.id });
    const sparked = store.plan().capture({ title: "Sparked", sparkedBy: here.identifier }, "agent");
    const read = (ref: string) => {
      const context = store.context(ref);
      const { timing: _timing, childrenTiming } = store.detailTiming(ref);
      return {
        ancestors: titles(context.ancestors),
        children: titles(context.children),
        timed: Object.keys(childrenTiming),
        plan: store.planSummary(ref) !== null,
        blockedBy: titles(context.blockedBy),
        blocks: titles(context.blocks),
        findings: titles(context.findings),
        foundIn: context.foundIn?.title ?? null,
        sparked: titles(context.sparked),
        sparkedBy: context.sparkedBy?.title ?? null,
      };
    };
    const none = { ancestors: [], children: [], timed: [], plan: false, blockedBy: [], blocks: [], findings: [], foundIn: null, sparked: [], sparkedBy: null };
    expect(read(here.id)).toEqual({ ...none, ancestors: ["Parent"], children: ["Child"], timed: [child.identifier], plan: true, blockedBy: ["Blocker"], blocks: ["Dependent"], findings: ["Finding"], sparked: ["Sparked"] });
    expect(read(finding.id)).toEqual({ ...none, foundIn: "Here" });

    voidedElsewhere(child.id, blocker.id, dependent.id, finding.id, sparked.id, parent.id);
    expect(read(here.id)).toEqual(none);
    expect(store.unresolvedBlockersOf(here.id)).toEqual([]);

    // Named by its own ref it is still read, says it is voided, and what it names is filtered the same.
    expect(store.context(finding.id).issue.voided).toMatchObject({ by: VP });
    voidedElsewhere(here.id);
    expect(read(finding.id).foundIn).toBeNull();
    expect(read(sparked.id).sparkedBy).toBeNull();
  });

  it("rolls up as if the voided child had never been filed", () => {
    const at = "2026-12-20T00:00:00.000Z";
    const rollup = (ref: string) => {
      const { timing } = store.detailTiming(ref);
      const { labor, coverage, criticalPath, remainingPath } = store.planSummary(ref)!;
      return JSON.stringify({ timing, labor, coverage, criticalPath, remainingPath }).replaceAll(/TST-\d+/g, "N");
    };
    const family = (wrong: boolean) => {
      const epic = task("Epic", { kind: "epic", allowDuplicate: true });
      task("Right", { parent: epic.id, estimatedSeconds: 60 });
      if (wrong) {
        const child = task("Wrong", { parent: epic.id, estimatedSeconds: 3600 });
        // Work another device filed under it, which is under nothing that stands.
        task("Filed under it", { parent: child.id, estimatedSeconds: 7200 });
        voidedElsewhere(child.id);
      }
      return epic.id;
    };
    const [clean, mistaken] = [family(false), family(true)];
    store.db.prepare("UPDATE issues SET created_at = ?, updated_at = ?").run(at, at);
    store.db.prepare("UPDATE events SET created_at = ?").run(at);
    expect(rollup(mistaken)).toBe(rollup(clean));
  });

  it("rests no criterion of its own on a voided ticket, a document or a file on one", () => {
    const here = task("Here", { acceptanceCriteria: ["Done", "Written", "Filed"] });
    const wrong = task("Wrong");
    store.updateIssue(wrong.id, { status: "done" }, "bot");
    store.putDocument(wrong.id, "report", "It works", { author: "bot" });
    const file = store.attachFile(wrong.id, { filename: "proof.txt", bytes: Buffer.from("proof"), author: "bot" }).id;
    const cites = [wrong.identifier, `${wrong.identifier}:report`, `attachment:${file}`];
    cites.forEach((evidence, index) => markCriterion(store, here.id, index + 1, { verdict: "met", evidence: [evidence] }, "bot"));
    expect(ticketCriteriaMarks(store, here.id)).toEqual({ met: 3, total: 3, unmet: [] });
    voidedElsewhere(wrong.id);
    expect(ticketCriteriaMarks(store, here.id)).toEqual({ met: 0, total: 3, unmet: [1, 2, 3] });
    expect(criteriaMarks(store, store.getIssue(here.id))!.criteria.flatMap((criterion) => criterion.evidence.map((item) => item.status))).toEqual([null, null, null]);
    for (const evidence of cites) {
      expect(() => markCriterion(store, here.id, 1, { verdict: "met", evidence: [evidence] }, "bot"), evidence).toThrow(/was voided by Ada Person/);
    }
  });

  it("plans around no voided blocker from outside", () => {
    const epic = task("Epic", { kind: "epic" });
    const child = task("Child", { parent: epic.id, estimatedSeconds: 60 });
    const [wrong, right] = [task("Wrong"), task("Right")];
    store.setBlockedBy(child.id, [wrong.id, right.id], "agent");
    const outside = () => store.planSummary(epic.id)!.criticalPath.crossSubtreeBlockers.map((entry) => entry.blocker);
    expect(outside()).toEqual([wrong.identifier, right.identifier]);
    voidedElsewhere(wrong.id);
    expect(outside()).toEqual([right.identifier]);
    expect(JSON.stringify(store.comparePlans([epic.id]))).not.toContain(wrong.identifier);
  });

  it("does not say it was scaffolded from a voided idea, and a restore still reads which it was", () => {
    const idea = store.plan().capture({ title: "Idea" }, "agent");
    const made = task("Made", { parent: task("Elsewhere", { kind: "epic" }).id, originKind: "plan-row", originId: `${idea.id}/row-1` });
    expect(store.context(made.id).scaffoldedFrom).toMatchObject({ title: "Idea" });
    voided(idea.id);
    expect(store.context(made.id).scaffoldedFrom).toBeNull();
    store.db.prepare("UPDATE issues SET scaffold_generation = 1 WHERE id = ?").run(idea.id);
    voided(made.id);
    expect(() => restore(made.id)).toThrow(/was made by a scaffold of "Idea" that has been undone/);
  });

  it("carries no instruction of a voided ancestor, and the one above it still reaches", () => {
    const top = task("Top", { kind: "epic" });
    const wrong = task("Wrong", { kind: "epic", parent: top.id });
    const here = task("Here", { parent: wrong.id });
    store.putDocument(top.id, "house", "Be kind.", { author: VP, instructions: true });
    store.putDocument(wrong.id, "rules", "Do the wrong thing.", { author: "bot", instructions: true });
    const since = latestEventSeq(store.db);
    store.putDocument(wrong.id, "rules", "Do it harder.", { author: "bot", instructions: true });
    const keys = () => store.instructions(here.id).map((entry) => entry.key);
    expect(keys()).toEqual(["rules", "house"]);
    expect(instructionChangesSince(store.db, since)).toHaveLength(1);
    voidedElsewhere(wrong.id);
    expect(keys()).toEqual(["house"]);
    expect(instructionChangesSince(store.db, since)).toEqual([]);
    // Its own, on the record a person names.
    expect(store.instructions(wrong.id).map((entry) => entry.key)).toEqual(["rules", "house"]);
  });

  it("has no branch, no rolled-up pull request, no connection and no catch-up of a voided one", () => {
    const epic = task("Epic", { kind: "epic" });
    const [wrong, right] = [task("Wrong", { parent: epic.id }), task("Right", { parent: epic.id })];
    store.setBlockedBy(right.id, [wrong.id], "agent");
    store.addComment(wrong.id, "Branch pointer: branch feat/app-12, base abc1234", "bot", "agent");
    const pull = (n: number, id: string) => {
      const item = { ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "R1", id: `P${n}`, kind: "pull_request" as const }, key: `acme/app#${n}`, url: `https://github.com/acme/app/pull/${n}`, title: `PR ${n}` };
      store.externalLinks().link(id, item as never, "bot");
    };
    pull(1, wrong.id);
    pull(2, right.id);
    const read = () => ({
      branch: ticketBranches(store, [wrong.id]).size,
      pulls: subtreePullRequestsFor(store, [epic.id]).get(epic.id)?.map((pr) => pr.key),
      connected: ticketConnections(store, right.id, []).incoming.map((row) => row.title),
      dependents: ticketConnections(store, wrong.id, []).outgoing.map((row) => row.title),
      catchup: catchupReport(store, { ref: epic.identifier }).entries.length,
    });
    expect(read()).toEqual({ branch: 1, pulls: ["acme/app#1", "acme/app#2"], connected: ["Wrong"], dependents: ["Right"], catchup: 3 });
    voidedElsewhere(wrong.id);
    expect(read()).toEqual({ branch: 0, pulls: ["acme/app#2"], connected: [], dependents: ["Right"], catchup: 2 });
    const parentOf = () => catchupReport(store, { ref: right.identifier }).entries[0]!.parent;
    expect(parentOf()).toBe(epic.identifier);
    voidedElsewhere(epic.id);
    expect(parentOf()).toBeNull();
    voidedElsewhere(right.id);
    expect(read()).toMatchObject({ pulls: undefined, dependents: [] });
  });
});

it("a conversation's cards say it was voided, and name it beside nothing else", () => {
  const [epic, here] = [task("Epic", { kind: "epic" }), task("Here")];
  const [child, right] = [task("Child", { parent: epic.id }), task("Right", { parent: epic.id })];
  store.setBlockedBy(here.id, [child.id], "agent");
  const item = { ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "R1", id: "P9", kind: "pull_request" as const }, key: "acme/app#9", url: "https://github.com/acme/app/pull/9", title: "PR 9" };
  for (const id of [child.id, right.id]) store.externalLinks().link(id, item as never, "bot");
  const resource = store.externalLinks().list(child.id)[0]!.resource.id;
  const refs = [...[epic.id, here.id, child.id].map((id) => ({ kind: "issue" as const, id })), { kind: "pull_request" as const, id: resource }];
  const read = () => {
    const { items } = threadSnapshot(store, { kind: "list", items: refs });
    const [onEpic, onHere, onChild, onPull] = refs.map((ref) => items.find((entry) => entry.ref.id === ref.id));
    const listed = listThread(store, { refs: [child.identifier, "https://github.com/acme/app/pull/9"] }).items;
    return {
      children: titles(onEpic!.children?.items ?? []),
      count: onEpic!.children?.count,
      blockedBy: onHere!.blockedBy.identifiers,
      child: onChild!.missing?.message ?? onChild!.issue!.title,
      linkedTo: onPull!.pullRequest!.linkedTo,
      listed: listed.map((entry) => entry.key ?? entry.title ?? entry.available),
      ticket: listed.at(-1)!.ticket,
    };
  };
  expect(read()).toEqual({ children: ["Child", "Right"], count: 2, blockedBy: [child.identifier], child: "Child", linkedTo: [child.identifier, right.identifier], listed: ["Child", "acme/app#9"], ticket: child.identifier });
  voidedElsewhere(child.id);
  expect(read()).toEqual({
    children: ["Right"],
    count: 1,
    blockedBy: [],
    child: `${child.identifier} was voided: it should never have existed. Drop what you read of it.`,
    linkedTo: [right.identifier],
    listed: [false, "acme/app#9"],
    ticket: right.identifier,
  });
});

it("the usage view names no attempt on one", () => {
  const home = mkdtempSync(join(tmpdir(), "staple-hide-usage-"));
  try {
    const wrong = task("Wrong");
    store.checkoutIssue(wrong.id, "bot", undefined, { attempt: { harness: "codex" } });
    store.releaseIssue(wrong.id, "bot");
    const recent = () => readUsage(home, { workspaces: [{ slug: "test", store }], autoProbe: false }).agents.flatMap((agent) => agent.recentTickets.map((ticket) => ticket.title));
    expect(recent()).toEqual(["Wrong"]);
    voidedElsewhere(wrong.id);
    expect(recent()).toEqual([]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("graphs", () => {
  it("draw no voided node and no edge to one", () => {
    const [wrong, first, second] = [task("Wrong"), task("First"), task("Second")];
    store.setBlockedBy(second.id, [first.id, wrong.id], "agent");
    store.setBlockedBy(wrong.id, [first.id], "agent");
    expect(store.edges()).toHaveLength(3);
    voidedElsewhere(wrong.id);
    expect(store.edges()).toEqual([{ blocker: first.identifier, blocked: second.identifier }]);
  });

  it("leave a voided sub-idea out of a scope", () => {
    const epic = task("Feature", { kind: "epic" });
    const idea = store.plan().capture({ title: "Sub-idea" }, "agent");
    expect(scopeFactsOf(store, "test", epic.identifier).ideas.map((node) => node.title)).toEqual(["Sub-idea"]);
    voided(idea.id);
    expect(scopeFactsOf(store, "test", epic.identifier).ideas).toEqual([]);
  });
});

describe("pickup", () => {
  it("never offers one, queued or not, counts no place for it, and still lets the rest be ordered", () => {
    const [first, wrong, last, loose] = [task("First"), task("Wrong"), task("Last"), task("Loose")];
    for (const id of [first.id, wrong.id, last.id]) store.queue().enqueue(id, {}, "alice");
    voidedElsewhere(wrong.id);
    const plan = () => store.queue().entries({ all: true }).map((entry) => [entry.title, entry.planPosition]);
    expect(plan()).toEqual([["First", 1], ["Last", 2]]);
    const { effective, entries } = store.queue().view({ all: true });
    expect(titles(effective)).toEqual(["First", "Last", "Loose"]);
    expect(titles(entries)).toEqual(["First", "Last"]);
    expect(titles([...store.inbox().ready, ...store.inbox().blocked])).toEqual(["First", "Last", "Loose"]);

    store.queue().reorder([last.id, first.id], {}, "alice");
    expect(plan()).toEqual([["Last", 1], ["First", 2]]);
    store.queue().enqueue(loose.id, { at: 2 }, "alice");
    expect(plan()).toEqual([["Last", 1], ["Loose", 2], ["First", 3]]);
    expect(() => store.queue().reorder([last.id, first.id], {}, "alice")).toThrow(`missing ${loose.identifier}.`);
    // Its place is counted over what is shown, asked for and told alike.
    const [third, fourth] = [task("Third"), task("Fourth")];
    store.db.prepare("UPDATE queue_entries SET rank = -5000 WHERE issue_id = ?").run(wrong.id);
    store.queue().enqueue(third.id, { at: 3 }, "alice");
    expect(plan().map(([title]) => title)).toEqual(["Last", "Loose", "Third", "First"]);
    store.queue().enqueue(fourth.id, {}, "alice");
    const told = store.listEvents(0, 5000).filter((event) => event.kind === "queue_enqueued").slice(-2);
    expect(told.map((event) => event.payload.position)).toEqual([3, 5]);
    for (const id of [third.id, fourth.id]) store.queue().dequeue(id, {}, "alice");
    // Nor is one named as the parent of an entry that stands.
    const under = task("Under", { parent: task("Wrong parent", { kind: "epic" }).id });
    store.queue().enqueue(under.id, {}, "alice");
    const parentOf = () => store.queue().entries().find((entry) => entry.issueId === under.id)!.parent;
    expect(parentOf()).not.toBeNull();
    voidedElsewhere(under.parentId!);
    expect(parentOf()).toBeNull();
    store.queue().dequeue(under.id, {}, "alice");
    // Its entry is still there to take away.
    expect(store.queue().prune({}, "alice").entries).toHaveLength(3);
    expect(store.db.prepare("SELECT 1 FROM queue_entries WHERE issue_id = ?").get(wrong.id)).toBeUndefined();
  });

  it("offers a ticket whose only child is voided, and scopes to no voided epic", () => {
    const parent = task("Parent");
    const child = task("Child", { parent: parent.id });
    expect(store.queue().effectiveQueue().rows.map((row) => row.title)).toEqual(["Child"]);
    voidedElsewhere(child.id);
    expect(store.queue().effectiveQueue().next?.title).toBe("Parent");
    expect(() => store.queue().effectiveQueue({ scope: parent.identifier })).toThrow(/no children/);
    const epic = task("Wrong epic", { kind: "epic" });
    voided(epic.id);
    expect(() => store.queue().effectiveQueue({ scope: epic.identifier })).toThrow(/was voided by Ada Person/);
  });

  it("finds work beneath a voided ticket under the ancestor above it, for a scope, a run and a milestone", () => {
    const { milestone } = store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string; identifier: string } };
    const top = task("Top", { kind: "epic" });
    const mid = task("Mid", { kind: "epic", parent: top.id });
    const low = task("Low", { kind: "epic", parent: mid.id });
    const leaf = task("Leaf", { parent: low.id });
    store.milestones().addMember(milestone.id, top.id, {}, "alice");
    store.queue().enqueue(top.id, {}, "alice");
    voidedElsewhere(mid.id, low.id);
    expect(nested(store.tree(top.identifier))).toEqual([["Top", ["Leaf"]]]);
    const row = { title: "Leaf", planPosition: 1, via: top.identifier, parent: top.identifier, epicPath: [top.identifier], eligibility: "eligible" };
    expect(store.queue().effectiveQueue().rows).toMatchObject([row]);
    expect(store.queue().effectiveQueue({ scope: top.identifier }).rows).toMatchObject([row]);
    const view = store.milestones().get(milestone.id);
    expect(view.next).toMatchObject({ identifier: leaf.identifier });
    expect(view.progress).toMatchObject({ countable: 1, counts: { done: 0 } });
    expect(store.milestones().leafProgress(milestone.id).countable).toBe(1);
    for (const actor of ["one", "two"]) store.runs().start({ actor, scope: milestone.identifier });
    const [group] = listGroupedMilestoneRuns(null, [{ slug: "test", store }]);
    expect(group!.tiles.total).toBe(1);
    expect(group!.upNext.map((entry) => entry.identifier)).toEqual([leaf.identifier]);
    store.runs().start({ actor: "bot", scope: top.identifier });
    expect(store.runs().continue({ actor: "bot" })).toMatchObject({ action: "take", ref: leaf.identifier });
  });

  it("follows up on nothing when what it was found in is voided: it is work of its own", () => {
    store.setSetting("queue.followUps", "band", VP, PERSON.person);
    const origin = task("Origin");
    const finding = task("Finding", { foundIn: origin.id });
    const row = () => store.queue().effectiveQueue().rows.find((entry) => entry.issueId === finding.id)!;
    expect(row()).toMatchObject({ band: "follow_up", followUp: { foundIn: origin.identifier } });
    voided(origin.id);
    expect(row()).toMatchObject({ band: "unqueued", followUp: null });
  });

  it("holds none of it behind a gate, and a parent of nothing else has nothing to gate", () => {
    const epic = task("Epic", { kind: "epic" });
    const [wrong, open] = [task("Wrong", { parent: epic.id, kind: "epic" }), task("Open", { parent: epic.id })];
    const beneath = task("Filed meanwhile", { parent: wrong.id });
    store.gateIssue(epic.id, { owner: VP }, "agent");
    expect(store.gateQueueOf(epic.id).map((entry) => entry.title)).toEqual(["Wrong", "Filed meanwhile", "Open"]);
    voidedElsewhere(wrong.id);
    expect(store.gateQueueOf(epic.id).map((entry) => [entry.title, entry.depth])).toEqual([["Filed meanwhile", 1], ["Open", 1]]);
    store.approveGate(epic.id, { children: [beneath.identifier, open.identifier] }, VP);
    expect(store.gateReleasesOf(epic.id).map((entry) => entry.title)).toEqual(["Filed meanwhile", "Open"]);

    // A ticket whose only child is voided is the work itself, and the checklist offers it.
    const other = task("Other epic", { kind: "epic" });
    const leaf = task("Leaf", { parent: other.id });
    const under = task("Under it", { parent: leaf.id });
    voidedElsewhere(under.id);
    store.gateIssue(other.id, { owner: VP }, "agent");
    expect(store.gateQueueOf(other.id).map((entry) => entry.title)).toEqual(["Leaf"]);
    expect(store.queuedBy(leaf.id)).toMatchObject({ identifier: other.identifier });
    store.approveGate(other.id, { children: [leaf.identifier] }, VP);
    expect(store.gateReleasesOf(other.id).map((entry) => entry.title)).toEqual(["Leaf"]);
    // Released, and voided since: it is no release to look at or to recall.
    voidedElsewhere(leaf.id);
    expect(store.gateReleasesOf(other.id)).toEqual([]);

    // A voided sub-idea keeps its open status, and is no open work under a ticket whose own is done.
    const third = task("Third epic", { kind: "epic" });
    const done = task("All done", { parent: third.id, kind: "epic" });
    task("Still open", { parent: third.id });
    store.updateIssue(task("Finished", { parent: done.id }).id, { status: "done" }, "bot");
    store.updateIssue(done.id, { status: "todo" }, VP);
    const idea = store.plan().capture({ title: "Voided sub-idea" }, "agent");
    store.db.prepare("UPDATE issues SET parent_id = ? WHERE id = ?").run(done.id, idea.id);
    store.gateIssue(third.id, { owner: VP }, "agent");
    const held = () => store.gateQueueOf(third.id).map((entry) => entry.title);
    expect(held()).toContain("All done");
    voidedElsewhere(idea.id);
    expect(held()).toEqual(["Still open"]);

    const alone = task("Alone", { kind: "epic" });
    voided(task("Only child", { parent: alone.id }).id);
    expect(() => store.gateIssue(alone.id, { owner: VP }, "agent")).toThrow(/has no children/);
    expect(store.updateIssue(alone.id, { pickupHold: { owner: VP, action: "decide" } }, "agent").pickupHold).toBeDefined();
  });

  it("asks nobody's attention for it", () => {
    const wrong = task("Wrong");
    store.updateIssue(wrong.id, { status: "blocked", unblockOwner: VP, unblockAction: "decide" }, "agent");
    const kinds = () => attentionList([{ slug: "test", store }]).rows.filter((row) => row.ref === wrong.identifier).map((row) => row.kind);
    expect(kinds()).toEqual(["person_blocked"]);
    voided(wrong.id);
    expect(kinds()).toEqual([]);
  });
});

describe("milestones and runs", () => {
  it("a milestone counts no voided member, nor one under a member, and takes no evidence from one", () => {
    const { milestone } = store.milestones().create({ title: "October", acceptanceCriteria: ["Works", "Documented"] }, "agent") as { milestone: { id: string; identifier: string } };
    const epic = task("Member epic", { kind: "epic", estimatedSeconds: 3600 });
    const [left, wrongChild] = [task("Left", { parent: epic.id, estimatedSeconds: 60 }), task("Wrong child", { parent: epic.id })];
    const [wrong, last] = [task("Wrong member"), task("Last member", { estimatedSeconds: 60 })];
    for (const id of [epic.id, wrong.id, last.id]) store.milestones().addMember(milestone.id, id, {}, "alice");
    const file = store.attachFile(wrong.id, { filename: "proof.txt", bytes: Buffer.from("proof"), author: "bot" }).id;
    store.putDocument(wrong.id, "report", "It works", { author: "bot" });
    store.milestones().markCriterion(milestone.id, 1, { verdict: "met", evidence: [`${wrong.identifier}:report`] }, "bot");
    store.milestones().markCriterion(milestone.id, 2, { verdict: "met", evidence: [`attachment:${file}`] }, "bot");
    const read = () => {
      const view = store.milestones().get(milestone.id);
      return {
        members: view.members.map((member) => [member.title, member.position]),
        leaves: view.progress.countable,
        listed: store.milestones().list()[0]!.memberCount,
        open: view.remaining.unestimated,
        unplanned: view.goal.pace.unplannedRefs,
        met: view.goal.counts.met,
      };
    };
    expect(read()).toEqual({ members: [["Member epic", 1], ["Wrong member", 2], ["Last member", 3]], leaves: 4, listed: 3, open: 2, unplanned: [wrongChild.identifier, wrong.identifier], met: 2 });

    voidedElsewhere(wrong.id, wrongChild.id);
    expect(read()).toEqual({ members: [["Member epic", 1], ["Last member", 2]], leaves: 2, listed: 2, open: 0, unplanned: [], met: 0 });
    expect(() => store.milestones().markCriterion(milestone.id, 1, { verdict: "met", evidence: [wrong.identifier] }, "bot")).toThrow(/was voided by Ada Person/);
    // A person orders what they see; the leftover membership stays out of their way.
    store.milestones().reorderMembers(milestone.id, [last.id, epic.id], {}, "alice");
    expect(read().members).toEqual([["Last member", 1], ["Member epic", 2]]);
    store.milestones().moveMember(last.id, { at: 2 }, "alice");
    expect(read().members).toEqual([["Member epic", 1], ["Last member", 2]]);
    // A member whose every child is voided is a leaf again, and one filed under a voided ticket has no parent to name.
    voidedElsewhere(left.id);
    expect(read()).toMatchObject({ leaves: 2 });
    expect(store.milestones().leafProgress(milestone.id).countable).toBe(2);
    const beneath = task("Beneath", { parent: task("Wrong parent", { kind: "epic" }).id });
    store.milestones().addMember(milestone.id, beneath.id, {}, "alice");
    const parentOf = () => store.milestones().get(milestone.id).members.find((member) => member.issueId === beneath.id)!.parent;
    expect(parentOf()).not.toBeNull();
    voidedElsewhere(beneath.parentId!);
    expect(parentOf()).toBeNull();
  });

  it("names no voided member as what puts a ticket in a milestone, and still finds the one above it", () => {
    const milestoneOf = (title: string) => (store.milestones().create({ title }, "agent") as { milestone: { id: string; identifier: string } }).milestone;
    const [october, november] = [milestoneOf("October"), milestoneOf("November")];
    const top = task("Top", { kind: "epic" });
    const wrong = task("Wrong", { kind: "epic", parent: top.id });
    const leaf = task("Leaf", { parent: wrong.id });
    store.milestones().addMember(november.id, top.id, {}, "alice");
    store.milestones().addMember(october.id, wrong.id, {}, "alice");
    const read = () => ({
      effective: [store.milestones().effectiveMilestone(leaf.id)?.title, store.milestones().effectiveMilestone(leaf.id)?.via?.title],
      milestone: store.milestones().milestoneOf(leaf.id),
      listed: store.milestones().milestonesOf([leaf.id], new Set()).get(leaf.id)!.map((entry) => [entry.title, entry.via]),
    });
    expect(read()).toEqual({ effective: ["October", "Wrong"], milestone: october.identifier, listed: [["October", wrong.identifier], ["November", top.identifier]] });
    voidedElsewhere(wrong.id);
    expect(read()).toEqual({ effective: ["November", "Top"], milestone: november.identifier, listed: [["November", top.identifier]] });
    voidedElsewhere(top.id);
    expect(store.milestones().effectiveMilestone(leaf.id)).toBeNull();
    expect(store.milestones().milestonesOf([leaf.id], new Set()).size).toBe(0);
  });

  it("counts a member's place over the ones shown, asked for and told alike", () => {
    const { milestone } = store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string } };
    const [wrong, first, second, third] = [task("Wrong"), task("First"), task("Second"), task("Third", { parent: task("Wrong parent", { kind: "epic" }).id })];
    for (const id of [wrong.id, first.id, second.id]) store.milestones().addMember(milestone.id, id, {}, "alice");
    voidedElsewhere(wrong.id, third.parentId!);
    // The view an edit answers with is read outside a read scope, by its own queries.
    const added = store.milestones().addMember(milestone.id, third.id, { at: 2 }, "alice");
    expect(added.members.map((member) => [member.title, member.position, member.parent])).toEqual([["First", 1, null], ["Third", 2, null], ["Second", 3, null]]);
    expect(store.listEvents(0, 5000).filter((event) => event.kind === "milestone_member_added").at(-1)!.payload).toMatchObject({ identifier: third.identifier, position: 2 });
  });

  it("tells who owns a milestone that its work landed, naming no voided member", () => {
    const { milestone } = store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string; identifier: string } };
    const [wrong, right] = [task("Wrong"), task("Right")];
    for (const id of [wrong.id, right.id]) store.milestones().addMember(milestone.id, id, {}, "alice");
    voidedElsewhere(wrong.id);
    store.updateIssue(right.id, { status: "done" }, "bot");
    const landed = store.listEvents(0, 1000).filter((event) => event.kind === "children_complete" && event.issueId === milestone.id);
    expect(landed.map((event) => titles(event.payload.children as Array<{ title: string }>))).toEqual([["Right"]]);
  });

  it("a horizon lists no voided ticket the plan put on it", () => {
    const plan = store.plan();
    const horizon = plan.view().horizons[0]!.id;
    const idea = plan.capture({ title: "Idea", plan: READY_PLAN }, "agent").id;
    const [wrong, right] = [task("Wrong"), task("Right")];
    plan.update(idea, { maturity: "shaped", horizon }, VP, PERSON);
    for (const ticket of [wrong, right]) plan.adopt(idea, ticket.id, "alice");
    const members = () => titles(store.milestones().get(horizon).members);
    expect(members()).toEqual(["Wrong", "Right"]);
    voidedElsewhere(wrong.id);
    expect(members()).toEqual(["Right"]);
  });

  it("a milestone's autopilot counts none among its members, nor one under a member", () => {
    const { milestone } = store.milestones().create({ title: "October" }, "agent") as { milestone: { id: string; identifier: string } };
    const epic = task("Epic", { kind: "epic" });
    const [deep, alone] = [task("Deep", { parent: epic.id }), task("Alone")];
    task("Left", { parent: epic.id });
    for (const id of [epic.id, alone.id]) store.milestones().addMember(milestone.id, id, {}, "alice");
    // Two make a group.
    for (const actor of ["bot", "other"]) store.runs().start({ actor, scope: milestone.identifier });
    const took = () => listGroupedMilestoneRuns(null, [{ slug: "test", store }])[0]!.ticketsTaken.map((ticket) => ticket.identifier);
    const { ref: first } = store.runs().continue({ actor: "bot" }) as { ref: string };
    const { ref: second } = store.runs().continue({ actor: "other" }) as { ref: string };
    expect(took().sort()).toEqual([first, second].sort());
    store.updateIssue(first, { status: "in_review" }, "bot");
    voidedElsewhere(store.getIssue(first).id);
    expect(took()).toEqual([second]);
    store.db.prepare("UPDATE issues SET status = 'in_review', voided_at = NULL, void_root = NULL WHERE identifier = ?").run(first);
    const total = () => listGroupedMilestoneRuns(null, [{ slug: "test", store }])[0]!.tiles.total;
    expect(total()).toBe(3);
    voidedElsewhere(deep.id);
    expect(total()).toBe(2);
    voidedElsewhere(alone.id);
    expect(total()).toBe(1);
  });

  it("a run finds nothing left in a scope whose work is voided, and starts over none", () => {
    const epic = task("Epic", { kind: "epic" });
    const [first, second] = [task("First", { parent: epic.id, status: "todo" }), task("Second", { parent: epic.id, status: "todo" })];
    const run = store.runs().start({ actor: "bot", scope: epic.identifier });
    const status = () => store.runs().status(run.id).decision;
    expect(status()).toMatchObject({ stop: false });
    voidedElsewhere(first.id);
    expect(store.runs().status(run.id).facts!.workable.map((row) => row.identifier)).toEqual([second.identifier]);
    voidedElsewhere(second.id);
    expect(status()).toMatchObject({ stop: true, reason: "scope_empty" });
    voidedElsewhere(epic.id);
    expect(status()).toMatchObject({ stop: true, reason: "scope_gone" });

    const parent = task("Parent");
    voided(task("Only child", { parent: parent.id }).id);
    expect(() => store.runs().start({ actor: "bot", scope: parent.identifier })).toThrow(/has no children/);
  });

  it("a goal run gets the place of a voided ticket back, and never reuses its number", () => {
    const { milestone } = store.milestones().create({ title: "Goal", acceptanceCriteria: ["Works"] }, "agent") as { milestone: { id: string; identifier: string } };
    store.milestones().addMember(milestone.id, task("Member").id, {}, "alice");
    const run = store.runs().start({ actor: "bot", scope: milestone.identifier, goalChildCap: 2 });
    const file = (title: string) => store.runs().createGoalChild(run.id, "follow_up", { title });
    const [one] = [file("One"), file("Two")];
    expect(() => file("Three")).toThrow(/created its cap of 2/);
    voidedElsewhere(one.id);
    expect(titles(store.runs().get(run.id).goal!.children)).toEqual(["Two"]);
    expect(titles(store.runs().list({ actor: "bot" })[0]!.goal!.children)).toEqual(["Two"]);
    expect(file("Three").originId).toBe(`${run.id}/3`);
    expect(() => file("Four")).toThrow(/created its cap of 2/);
  });
});

describe("feeds and duplicate checks", () => {
  it("drop what happened to it, keep the void itself, and never stall a follower", () => {
    const wrong = task("Wrong");
    const right = task("Right");
    store.addComment(wrong.id, "misleading", "bot", "agent");
    const from = store.listEvents(0, 1000).at(-1)!.seq;
    voided(wrong.id);
    store.addComment(right.id, "useful", "bot", "agent");
    const feed = store.listEvents(0, 1000);
    expect(feed.filter((event) => event.issueId === wrong.id).map((event) => event.kind)).toEqual(["issue_voided"]);
    expect(feed.filter((event) => event.issueId === right.id).map((event) => event.kind)).toContain("comment_added");
    // Pages count what is shown.
    const paged: number[] = [];
    for (let after = 0; ; ) {
      const page = store.listEvents(after, 1);
      if (page.length === 0) break;
      paged.push(after = page[0]!.seq);
    }
    expect(paged).toEqual(feed.map((event) => event.seq));
    restore(wrong.id);
    expect(store.listEvents(from, 1000).filter((event) => event.issueId === wrong.id).map((event) => event.kind)).toEqual(["issue_voided", "retraction_restored"]);
  });

  it("do not take a voided import for the work an external issue already has", () => {
    const item = { ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "R1", id: "I7", kind: "issue" as const }, key: "acme/app#7", url: "https://github.com/acme/app/issues/7", title: "Broken" };
    const work = new ExternalWork(store);
    const [byText, byComment, linked] = [task("Copied", { description: `From ${item.url}` }), task("Mentioned"), task("Linked")];
    store.addComment(byComment.id, `See ${item.url}`, "bot", "agent");
    store.externalLinks().link(linked.id, item as never, "bot");
    const read = () => {
      const preview = work.preview(item as never);
      return { associations: titles(preview.associations), candidates: titles(preview.candidates.map((candidate) => candidate.issue)).sort() };
    };
    expect(read()).toEqual({ associations: ["Linked"], candidates: ["Copied", "Linked", "Mentioned"] });
    voidedElsewhere(byText.id, byComment.id, linked.id);
    expect(read()).toEqual({ associations: [], candidates: [] });
    expect(work.create({ ...item, body: "" } as never, { requestKey: "again", actor: "bot" }).replayed).toBe(false);
  });
});

describe("the hub", () => {
  let home: string;
  const before = process.env.STAPLE_HOME;
  afterEach(() => {
    if (before === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = before;
    rmSync(home, { recursive: true, force: true });
  });

  it("holds nothing back for a voided blocker, and draws, lists and feeds no link of one", () => {
    home = mkdtempSync(join(tmpdir(), "staple-hide-hub-"));
    process.env.STAPLE_HOME = home;
    const [here, there] = ["here", "there"].map((slug) => initWorkspace({ slug, global: true }));
    const hub = Hub.open();
    try {
      const waits = here!.store.createIssue({ title: "Waits" });
      const other = here!.store.createIssue({ title: "Other" });
      const blocker = there!.store.createIssue({ title: "Wrong elsewhere" });
      const done = there!.store.createIssue({ title: "Done elsewhere" });
      hub.addCrossLink(blocker.identifier, waits.identifier);
      hub.addCrossLink(done.identifier, waits.identifier);
      hub.addCrossLink(done.identifier, other.identifier);
      const held = () => here!.store.queue().effectiveQueue().rows.find((row) => row.issueId === waits.id)!.eligibility;
      const blocking = () => hub.crossBlockersOf(waits.identifier).map((row) => row.identifier);
      expect(blocking()).toEqual([blocker.identifier, done.identifier]);
      there!.store.updateIssue(done.id, { status: "done" }, "bot");
      hub.notifyResolved("there", done.identifier);
      expect(held()).toBe("blocked");
      expect(hub.shownCrossLinks()).toHaveLength(3);
      expect(hub.graph().edges).toHaveLength(3);

      // Voided on another machine, whose hub is its own: this one keeps the link.
      there!.store.db.prepare("UPDATE issues SET status = 'cancelled', voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE id = ?").run(blocker.id);
      expect(hub.listCrossLinks()).toHaveLength(3);
      expect(hub.shownCrossLinks().map((link) => link.blockerIdentifier)).toEqual([done.identifier, done.identifier]);
      expect(hub.graph().edges.map((edge) => edge.from)).toEqual([done.identifier, done.identifier]);
      // The waiting end voided takes its links along the same way.
      here!.store.db.prepare("UPDATE issues SET status = 'cancelled', voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE id = ?").run(waits.id);
      expect(hub.graph().edges.map((edge) => edge.to)).toEqual([other.identifier]);
      expect(hub.shownCrossLinks().map((link) => link.blockedIdentifier)).toEqual([other.identifier]);
      here!.store.db.prepare("UPDATE issues SET status = 'backlog', voided_at = NULL, void_root = NULL WHERE id = ?").run(waits.id);
      expect(blocking()).toEqual([done.identifier]);
      expect(held()).toBe("eligible");
      expect(titles(hub.unifiedIssues().map((row) => row.issue))).toEqual(["Waits", "Other"]);

      const feed = () => hub.listHubEvents(0, 1).map((event) => event.payload.identifier);
      expect(feed()).toEqual([other.identifier]);
      hub.notifyResolved("there", done.identifier);
      expect(hub.listHubEvents().map((event) => event.payload.blockers)).toEqual([[done.identifier], [done.identifier]]);
      here!.store.db.prepare("UPDATE issues SET status = 'cancelled', voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE id = ?").run(other.id);
      expect(feed()).toEqual([waits.identifier]);
    } finally {
      hub.close();
      here!.store.db.close();
      there!.store.db.close();
    }
  });
});

it("the list of workspaces, and the look at a folder before it is added, count no voided ticket", () => {
  const before = process.env.STAPLE_HOME;
  const root = mkdtempSync(join(tmpdir(), "staple-hide-count-"));
  process.env.STAPLE_HOME = join(root, "home");
  try {
    const dir = join(root, "app");
    mkdirSync(dir);
    const made = initWorkspace({ dir });
    const hub = Hub.open();
    try {
      for (const title of ["Wrong", "Right"]) made.store.createIssue({ title });
      const read = () => {
        const entry = hub.list()[0]!;
        const row = inventoryRow(entry, { store: made.store }, null as never, () => false);
        return [row.tasks, row.open, inspectWorkspaceTarget({ intent: "add", path: dir }, [entry]).stats?.tasks];
      };
      expect(read()).toEqual([2, 2, 2]);
      made.store.db.prepare("UPDATE issues SET status = 'cancelled', voided_at = '2026-12-01T00:00:00.000Z', void_root = id WHERE title = 'Wrong'").run();
      expect(read()).toEqual([1, 1, 1]);
    } finally {
      hub.close();
      made.store.db.close();
    }
  } finally {
    if (before === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = before;
    rmSync(root, { recursive: true, force: true });
  }
});

describe("the predicate", () => {
  it("adds no statement to a list, a context or a queue read, however many are voided", () => {
    const epic = task("Epic", { kind: "epic" });
    for (let index = 0; index < 5; index += 1) task(`Right ${index}`, { parent: epic.id });
    const statements = (read: () => unknown) => {
      const prepare = store.db.prepare.bind(store.db);
      const stmt = store.stmt.bind(store);
      let count = 0;
      store.db.prepare = ((sql: string) => (count++, prepare(sql))) as typeof store.db.prepare;
      store.stmt = ((sql: string) => (count++, stmt(sql))) as typeof store.stmt;
      try {
        read();
        return count;
      } finally {
        store.db.prepare = prepare;
        store.stmt = stmt;
      }
    };
    const reads = [() => store.listIssues(), () => store.context(epic.id), () => store.queue().view(), () => store.tree(), () => store.inbox()];
    for (const read of reads) read();
    const costs = () => reads.map(statements);
    const clean = costs();
    for (let index = 0; index < 20; index += 1) voidedElsewhere(task(`Wrong ${index}`, { parent: epic.id }).id);
    expect(costs()).toEqual(clean);
  });

  it("is true of every row where the column does not exist yet", () => {
    const db = openDb(":memory:");
    db.exec("CREATE TABLE issues (id TEXT); INSERT INTO issues VALUES ('a')");
    expect(db.prepare(`SELECT id FROM issues WHERE ${visibleSql(db)}`).all()).toHaveLength(1);
    db.close();
  });
});
