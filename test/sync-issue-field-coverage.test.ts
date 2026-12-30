/**
 * Every `issues` column is either replicated or explicitly excluded.
 *
 * This exists because of a real bug, and it pins the invariant rather than the
 * instance. The merged mutation seam journaled ten of the twenty-four columns
 * `createIssue` writes, and the missing ones — `description`, `labels`,
 * `acceptance_criteria`, `created_by`, `estimated_seconds` among them — were
 * silently unreplicated. A second device hydrating from a snapshot got issues
 * with no description and no acceptance criteria, and nothing anywhere failed.
 *
 * A create is the ONLY operation that will ever carry most of these columns:
 * nothing journals an update for a field set once at birth and never touched
 * again, so a field missing from the create is a field that never reaches another
 * device at all.
 *
 * So the test is not "does the payload contain description". It is: take the
 * `issues` schema as it actually is, and require every column to be accounted
 * for. The next column added to that table has to make the replication decision
 * explicitly, in the exclusion list below, with a reason — which is the only
 * mechanism that survives the eleventh column nobody thought about.
 */
import { describe, expect, it } from "vitest";
import { ISSUE_COLUMNS } from "../src/core/cloud/apply.js";
import { openDb } from "../src/core/db.js";
import { bindJournal } from "../src/core/journal.js";
import { writeStoredRepositoryId } from "../src/core/repo-identity.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

const REPO_ID = "0e77fa01-1111-4222-8333-444455556666";

/**
 * Columns that deliberately do not travel in an `issue.create`, and why.
 *
 * Each entry is a decision, not an oversight. Deleting one from this list without
 * adding the field to the payload is what the test is for.
 */
const EXCLUDED: Record<string, string> = {
  id: "the entity id itself — it is the envelope's `entityId`, not a payload field",
  status_version:
    "0 by schema default on every device; the optimistic-concurrency token, carried by the operations that move status",
  checkout_agent:
    "never a plain field write — the projection of a lease (design/sync.md, 'Claims')",
  checkout_at: "as checkout_agent",
  blocked_transition_at:
    "null at create; every transition into or out of a blocked status journals it (test/cloud-blocked-transition.test.ts)",
  pickup_hold: "null at create; hold and resolution journal the owner and action (test/pickup-hold.test.ts)",
  completed_at: "null at create by construction; set by the status transition that journals it",
  cancelled_at: "as completed_at",
  gate_state: "null at create; every gate transition journals its own update",
  gate_owner: "as gate_state",
  gate_requested_by: "as gate_state",
  gate_requested_at: "as gate_state",
  gate_resolved_by: "as gate_state",
  gate_resolved_at: "as gate_state",
  gate_released: "0 at create; as gate_state",
  source: "null at create, sparse until a producer is declared (test/cloud-coordination.test.ts)",
  gate_recalled_by: "null at create; recall and reapproval journal gate IDs (test/cloud-gate-recall.test.ts)",
  plan_maturity:
    "null on every issue but an idea or a horizon, and left out of a create while null; the plan layer's own writes journal it (test/cloud-plan-sync.test.ts)",
  plan_horizon_id: "as plan_maturity",
  plan_start: "as plan_maturity",
  plan_target: "as plan_maturity",
  plan_baseline_start: "as plan_maturity",
  plan_baseline_target: "as plan_maturity",
  plan_rank: "as plan_maturity",
  plan_run_mode: "null at create; the person's horizon setting journals it (test/cloud-plan-sync.test.ts)",
  plan_delivered_on: "null at create; the person's delivered-outside-the-tracker mark journals it (test/cloud-plan-sync.test.ts)",
  branch: "null at create, and left out of a create while null; `staple branch` journals it (test/ticket-branch.test.ts)",
  base_commit: "as branch",
  plan_idea_number: "null at create; promotion journals the number a promoted idea keeps, and the plan layer journals a legacy record's (test/cloud-idea-numbers.test.ts)",
  plan_ticket_number: "null at create; converting a ticket into an idea journals the ticket number it keeps (test/plan-convert-ticket.test.ts)",
  plan_explored: "null at create; the plan layer journals it when a write makes a raw idea more complete (test/plan-maturity-enrichment.test.ts)",
  plan_archived: "null at create; the plan layer journals it when the person archives a horizon (test/plan-horizon-archive.test.ts)",
  voided_at: "null at create, and left out of a create while null; a void journals it (test/cloud-retraction.test.ts)",
  voided_by: "as voided_at",
  void_reason: "as voided_at",
  void_root: "as voided_at",
  void_prior: "as voided_at",
  scaffold_generation: "null at create; undoing a scaffold journals it (test/cloud-retraction.test.ts)",
  scaffold_promoted: "null at create; the scaffold that makes the record an epic journals it (test/cloud-retraction.test.ts)",
  flow_id: "null at create, and left out of a create while null; the write that puts a ticket on a flow journals all seven flow columns (test/cloud-flows.test.ts)",
  flow_version_id: "as flow_id",
  flow_stage: "as flow_id",
  flow_round: "as flow_id",
  flow_cap_extra: "as flow_id",
  flow_state_version: "as flow_id",
  flow_status: "as flow_id",
};

function armed(): WorkspaceStore {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  writeStoredRepositoryId(db, REPO_ID);
  bindJournal(db, "device-coverage");
  return new WorkspaceStore(db, "test", "TST");
}

function issueColumns(store: WorkspaceStore): string[] {
  return (store.db.prepare("PRAGMA table_info(issues)").all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

/** The payload of the one `issue.create` a fully-populated create journals. */
function createPayload(store: WorkspaceStore): Record<string, unknown> {
  const blocker = store.createIssue({ title: "A blocker" });
  const parent = store.createIssue({ title: "A parent" });
  const before = (
    store.db.prepare("SELECT COUNT(*) AS n FROM sync_outbox").get() as { n: number }
  ).n;

  store.createIssue({
    title: "Every field populated",
    description: "a description that must travel",
    priority: "high",
    parent: parent.identifier,
    assignee: "agent-a",
    createdBy: "agent-b",
    labels: ["one", "two"],
    acceptanceCriteria: ["it converges"],
    paths: ["src/**"],
    blockedBy: [blocker.identifier],
    estimatedSeconds: 7200,
    idempotencyKey: "idem-1",
    originKind: "github",
    originId: "gh-7",
  });

  const rows = store.db
    .prepare(
      "SELECT entity, verb, payload FROM sync_outbox ORDER BY client_seq LIMIT -1 OFFSET ?",
    )
    .all(before) as Array<{ entity: string; verb: string; payload: string }>;
  const create = rows.find((row) => row.entity === "issue" && row.verb === "create");
  expect(create, "createIssue must journal exactly one issue.create").toBeDefined();
  return JSON.parse(create!.payload) as Record<string, unknown>;
}

describe("issue.create replicates every issues column, or says why not", () => {
  it("accounts for every column in the issues table", () => {
    const store = armed();
    const payload = createPayload(store);

    // The payload keys are mapped to columns through the SAME table the applier
    // uses, so a key the applier cannot place does not count as coverage.
    const covered = new Set<string>();
    for (const key of Object.keys(payload)) {
      const mapped = ISSUE_COLUMNS[key];
      if (mapped) covered.add(mapped.column);
    }

    const unaccounted = issueColumns(store).filter(
      (column) => !covered.has(column) && !(column in EXCLUDED),
    );

    expect(
      unaccounted,
      `These issues columns are neither journaled by issue.create nor on the documented ` +
        `exclusion list in this file. A column that is neither never reaches another device. ` +
        `Add it to the payload in WorkspaceStore.createIssue, or add it to EXCLUDED with the ` +
        `reason it does not travel.`,
    ).toEqual([]);
    store.db.close();
  });

  it("excludes nothing that no longer exists", () => {
    const store = armed();
    const columns = new Set(issueColumns(store));
    const stale = Object.keys(EXCLUDED).filter((column) => !columns.has(column));
    expect(stale, "EXCLUDED names columns the schema no longer has").toEqual([]);
    store.db.close();
  });

  it("carries the fields whose absence was the original bug", () => {
    const store = armed();
    const payload = createPayload(store);

    expect(payload.description).toBe("a description that must travel");
    expect(payload.labels).toEqual(["one", "two"]);
    expect(payload.acceptanceCriteria).toEqual(["it converges"]);
    expect(payload.createdBy).toBe("agent-b");
    expect(payload.estimatedSeconds).toBe(7200);
    expect(payload.idempotencyKey).toBe("idem-1");
    expect(payload.originKind).toBe("github");
    expect(payload.originId).toBe("gh-7");
    // `blockedBy` is not an issues column; it rides inside the create so a
    // receiver never sees an issue whose declared blockers have not arrived.
    expect(Array.isArray(payload.blockedBy)).toBe(true);
    store.db.close();
  });

  it("leaves the plan and branch fields out of a task's create, so it carries what it carried before them", () => {
    const store = armed();
    const payload = createPayload(store);
    const sparse = Object.keys(payload).filter((key) => key.startsWith("plan") || key === "branch" || key === "baseCommit");
    expect(sparse, "a sparse field null on a task travels as no key at all (SPARSE_ISSUE_FIELDS)").toEqual([]);
    store.db.close();
  });

  it("maps every payload key it carries onto a real column, except blockedBy, its edges and the events it narrates", () => {
    const store = armed();
    const payload = createPayload(store);
    const columns = new Set(issueColumns(store));

    const unplaceable = Object.keys(payload).filter(
      // `originEvents` is not written to a column: the applier re-emits them as local events (`cloud/reemit.ts`).
      (key) => key !== "blockedBy" && key !== "edges" && key !== "originEvents" && !(ISSUE_COLUMNS[key] && columns.has(ISSUE_COLUMNS[key]!.column)),
    );
    expect(
      unplaceable,
      "the seam journals a field the applier cannot write, so it would be silently dropped on arrival",
    ).toEqual([]);
    store.db.close();
  });
});
