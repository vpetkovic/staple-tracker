/**
 * What the attention list costs in statements. With no flow, the two that find there is none; with
 * tickets that wait on a person, the same few for one of them as for forty.
 *
 * The list also looks at this computer's hub, which costs a statement where there is one, and three with
 * coordination on. The test home is shared by a whole run, so another file may leave a hub in it: this
 * one has its own home, with an empty hub, and the numbers are the same whatever ran before.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { StatementSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { workspaceAttention } from "../src/core/attention.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { markCriterion } from "../src/core/criterion-marks.js";
import { openDb } from "../src/core/db.js";
import { writeFlows, type FlowActor } from "../src/core/flow-actions.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import { Hub } from "../src/core/hub.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";
import { setTicketBranch } from "../src/core/ticket-branch.js";
import { buildAndReview, withStage } from "./flow-fixtures.js";

const SAM: FlowActor = { actor: "sam", person: { via: "cli" } };

const shared = process.env.STAPLE_HOME;
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "staple-attention-cost-"));
  process.env.STAPLE_HOME = home;
  Hub.open().close();
});
afterAll(() => {
  if (shared === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = shared;
  rmSync(home, { recursive: true, force: true });
});

function workspace(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  return new WorkspaceStore(db, "test", "APP");
}

/** The statements `read` runs, once what is made on a first use is there. */
function cost(read: () => unknown): number {
  read();
  const proto = StatementSync.prototype as unknown as Record<"all" | "get", (...args: unknown[]) => unknown>;
  const { all, get } = proto;
  let count = 0;
  proto.all = function (this: unknown, ...args) { count += 1; return all.apply(this, args); };
  proto.get = function (this: unknown, ...args) { count += 1; return get.apply(this, args); };
  try { read(); } finally { Object.assign(proto, { all, get }); }
  return count;
}

/** Every gate a person's stage takes, and one round. */
const everyGate = withStage("approval", {
  gates: ["person-decision", "findings-classified", "pr-linked", "checks-passing", "criteria-marked", "sources-current", "verified-current", "checkpoints-met"].map((kind) => ({ kind, fields: {} })),
}, { ...buildAndReview, fields: { ...buildAndReview.fields, roundCap: 1 } });

it("is what it was and two more, in a workspace with no flow", () => {
  const store = workspace();
  for (const title of ["One", "Two", "Three"]) store.createIssue({ title });
  expect(cost(() => workspaceAttention(store))).toBe(19);
});

it.each([false, true])("does not grow with the tickets that wait on a person (coordination on: %s)", async (coordination) => {
  const store = workspace();
  if (coordination) {
    writeStoredRepositoryId(store.db, randomUUID());
    store.setSetting("labs.coordination", true, "sam", { via: "cli" });
  }
  const write = (action: string, command: object): any => writeFlows(store, { action, ...command }, SAM);
  const copy = write("duplicate", { flow: "staple-default" }).flow;
  const { revision } = write("draft", { flow: copy.id, stored: serializeFlow(everyGate), baseRevision: copy.revision }).flow;
  write("publish", { flow: copy.id, note: "First", baseRevision: revision, scope: "workspace" });
  const done = store.createIssue({ title: "Cited", kind: "epic" });
  store.updateIssue(done.id, { status: "done" }, "sam");
  let made = 0;
  /** One at the person's stage with something for each gate to read, and one the cap blocked. */
  const add = async () => {
    made += 1;
    const [ticket, capped] = ["Waits", "Capped"].map((title) => {
      const issue = store.createIssue({ title: `${title} ${made}`, acceptanceCriteria: ["Tests pass", "Docs written"] });
      store.checkoutIssue(issue.id, "bot");
      writeCheckpoint(store, issue.id, { done: "built", next: "ship it", filesTouched: "a.ts" }, "bot");
      return issue;
    }) as [ReturnType<typeof store.createIssue>, ReturnType<typeof store.createIssue>];
    setTicketBranch(store, ticket.id, { branch: `feat/${made}` }, "bot");
    markCriterion(store, ticket.id, 1, { verdict: "met", evidence: [done.identifier] }, "bot");
    markCriterion(store, ticket.id, 2, { verdict: "met", evidence: [`${ticket.identifier}:worklog`] }, "bot");
    recordReview(store, ticket.id, { verdict: "pass", reviewer: "reviewer", findings: 2 }, "codex");
    store.addComment(ticket.id, "review: fine", "codex", "agent");
    store.externalLinks().link(ticket.id, {
      ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(made), kind: "pull_request" },
      key: `acme/api#${made}`, url: `https://github.com/acme/api/pull/${made}`, title: "Export", body: null, status: { id: "open", name: "open" }, fetchedAt: new Date().toISOString(),
      pullRequest: { headBranch: `feat/${made}`, headSha: "a".repeat(40), checks: { state: "passing", failing: [], completedAt: null } },
    } as ExternalItem, "bot");
    for (const outcome of ["done", "pass"]) await recordOutcome(store, ticket.id, { outcome }, { actor: "bot" });
    for (const outcome of ["done", "fail"]) await recordOutcome(store, capped.id, { outcome }, { actor: "bot" });
  };
  const rows = () => workspaceAttention(store).filter(({ kind }) => kind === "stage_reached");

  await add();
  const [one] = [cost(rows)];
  while (made < 20) await add();
  expect(rows()).toHaveLength(40);
  // The gates were read, and read right.
  expect(rows().find(({ title }) => title === "Waits 7")!.stage!.gates.map(({ gate, state }) => [gate, state])).toEqual([
    ["findings-classified", "missing"], ["pr-linked", "met"], ["checks-passing", "met"], ["criteria-marked", "met"], ["sources-current", "met"], ["verified-current", "met"], ["checkpoints-met", "met"],
  ]);
  expect(cost(rows)).toBe(one);
  expect(one).toBe(coordination ? 50 : 39);
}, 60_000);
