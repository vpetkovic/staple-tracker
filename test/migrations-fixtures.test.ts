import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/core/db.js";
import { migrateHub, migrateWorkspace } from "../src/core/schema.js";
import { describeSchema, runMigrations } from "../src/core/migrations/runner.js";
import type { MigrationTarget } from "../src/core/migrations/types.js";
import { normalizedSchema } from "../src/core/migrations/dump.js";
import { WORKSPACE_TARGET } from "../src/core/migrations/workspace/index.js";
import { HUB_TARGET } from "../src/core/migrations/hub/index.js";
import { WorkspaceStore } from "../src/core/store.js";
import { FIXTURES, schemaObjects, withFixture } from "./fixtures/schema/support.js";

/** The plan columns migration 020 adds: null on every issue that existed before it. */
const NO_PLAN = {
  plan_maturity: null,
  plan_horizon_id: null,
  plan_start: null,
  plan_target: null,
  plan_baseline_start: null,
  plan_baseline_target: null,
  plan_rank: null,
  plan_run_mode: null,
  // Migration 021: the day a record was delivered outside the tracker.
  plan_delivered_on: null,
  // Migration 024: the ticket branch, NULL on every row nobody set it on.
  branch: null,
  base_commit: null,
  // Migration 026: the number a promoted idea keeps, NULL on every row that never was one.
  plan_idea_number: null,
  // Migration 028: the ticket number a converted idea keeps, NULL on every row that never was one.
  plan_ticket_number: null,
  // 029: an idea made more complete while raw.
  plan_explored: null,
  flow_id: null,
  flow_version_id: null,
  flow_stage: null,
  flow_round: null,
  flow_cap_extra: null,
  flow_state_version: null,
  flow_status: null,
  plan_archived: null,
  pickup_hold: null,
  gate_recalled_by: null,
  source: null,
  paths: null,
  // 039: a voided record and its scaffold's history, NULL on every row nobody voided or scaffolded.
  voided_at: null,
  voided_by: null,
  void_reason: null,
  void_root: null,
  void_prior: null,
  scaffold_generation: null,
  scaffold_promoted: null,
};

/**
 * Real old-format database files, walked forward.
 *
 * The fixtures in `test/fixtures/schema/` were written by running a PREFIX of
 * the migration list and then leaving them alone — they are artefacts, not
 * reconstructions. A test that rebuilds "what v1 looked like" from today's
 * source drifts with today's source and stops being evidence about the files
 * already sitting on people's disks. These are copied to a temp directory
 * before every open, so the checked-in originals never get upgraded.
 *
 * The bar for each: the schema ends up identical to a fresh database, the rows
 * survive untouched, the new guarantees work on the upgraded file, and doing it
 * again changes nothing.
 */

/**
 * Everything migration 004 (STA-140, workspace settings) adds to `sqlite_master`.
 *
 * Spelled out rather than diffed so an accidental THIRD table in a later
 * migration fails here loudly instead of being absorbed by a lenient comparison.
 * The `sqlite_autoindex_*` rows are the evidence that each table really got its
 * TEXT PRIMARY KEY.
 */
const SETTINGS_SCHEMA_OBJECTS = [
  "index:sqlite_autoindex_workspace_kinds_1",
  "index:sqlite_autoindex_workspace_statuses_1",
  "index:workspace_kinds_order_idx",
  "index:workspace_statuses_order_idx",
  "table:workspace_kinds",
  "table:workspace_statuses",
];

/**
 * Everything migration 007 (STA-172, milestones) adds: two tables, their TEXT
 * primary keys, the `(milestone_id, rank)` uniqueness and the member-order index.
 * Spelled out for the same reason the settings list is.
 */
const MILESTONE_SCHEMA_OBJECTS = [
  "index:milestone_members_milestone_idx",
  "index:sqlite_autoindex_milestone_members_1",
  "index:sqlite_autoindex_milestone_members_2",
  "index:sqlite_autoindex_milestone_meta_1",
  "table:milestone_members",
  "table:milestone_meta",
];

/**
 * Everything migration 008 (STA-167, the pickup queue) adds: one table and the
 * two autoindexes its `issue_id` primary key and its `UNIQUE (rank)` mint. Same
 * reason as the lists above — an accidental second table in a later migration
 * fails here rather than being absorbed.
 */
const QUEUE_SCHEMA_OBJECTS = [
  "index:sqlite_autoindex_queue_entries_1",
  "index:sqlite_autoindex_queue_entries_2",
  "table:queue_entries",
];

/**
 * Everything migration 009 (tracked projects) adds: the projects table, the two
 * autoindexes its `id` primary key and its `UNIQUE (slug)` mint, and the partial
 * index over `issues.project_id`. The column itself appends to the stored CREATE
 * text and mints no object, exactly as 003 and 005 did.
 */
const PROJECT_SCHEMA_OBJECTS = [
  "index:issues_project_idx",
  "index:sqlite_autoindex_projects_1",
  "index:sqlite_autoindex_projects_2",
  "table:projects",
];

/**
 * Everything migration 010 (the local sync tables) adds: eight tables, the eight
 * autoindexes their TEXT and composite primary keys and `sync_outbox`'s
 * `UNIQUE (client_seq)` mint, and the two partial indexes over the pending
 * outbox and the unresolved conflicts.
 *
 * `sync_state` is the one table here that mints NO autoindex: its `id INTEGER
 * PRIMARY KEY CHECK (id = 1)` is a rowid alias, not a separate index. That
 * asymmetry is the evidence the singleton really is declared as an INTEGER
 * primary key rather than as another TEXT one.
 *
 * Spelled out for the same reason every list above is: 010 is meant to be purely
 * additive, and an accidental ninth table — or a stray column added to `issues`
 * — fails right here instead of being absorbed.
 */
const SYNC_SCHEMA_OBJECTS = [
  "index:sqlite_autoindex_sync_applied_1",
  "index:sqlite_autoindex_sync_conflicts_1",
  "index:sqlite_autoindex_sync_devices_1",
  "index:sqlite_autoindex_sync_entity_versions_1",
  "index:sqlite_autoindex_sync_leases_1",
  "index:sqlite_autoindex_sync_outbox_1",
  "index:sqlite_autoindex_sync_outbox_2",
  "index:sqlite_autoindex_sync_tombstones_1",
  "index:sync_conflicts_open_idx",
  "index:sync_outbox_pending_idx",
  "table:sync_applied",
  "table:sync_conflicts",
  "table:sync_devices",
  "table:sync_entity_versions",
  "table:sync_leases",
  "table:sync_outbox",
  "table:sync_state",
  "table:sync_tombstones",
];

/**
 * Everything migration 011 (STA-261, field-write provenance) adds: ONE table and
 * the autoindex for its composite primary key. No secondary index — every read
 * is `(entity, entity_id)` prefixed, which the primary key already serves.
 *
 * Spelled out for the same reason every list above is. 011 is meant to be as
 * purely additive as 010 was, and a second table appearing here without an
 * argument for it should fail loudly.
 */
const FIELD_WRITE_SCHEMA_OBJECTS = [
  "index:sqlite_autoindex_sync_field_writes_1",
  "table:sync_field_writes",
];

/**
 * Everything migration 013 (execution attempts) adds: two tables, their primary keys and
 * four secondary indexes — an issue's attempts in order, the stored-open attempts, the
 * idempotency lookup, and an attempt's transitions in order. Its two `sync_state` columns
 * are columns, not schema objects.
 */
const ATTEMPT_SCHEMA_OBJECTS = [
  "index:attempt_transitions_attempt_idx",
  "index:attempts_idempotency_idx",
  "index:attempts_issue_idx",
  "index:attempts_stored_open_idx",
  "index:sqlite_autoindex_attempt_transitions_1",
  "index:sqlite_autoindex_attempts_1",
  "table:attempt_transitions",
  "table:attempts",
];

/**
 * Everything migration 015 (autopilot runs) adds: two tables, their primary keys, the
 * partial unique index that is the one-live-run rule, and the run list's order.
 */
const RUN_SCHEMA_OBJECTS = [
  "index:runs_live_scope_uq",
  "index:runs_started_idx",
  "index:sqlite_autoindex_run_tickets_1",
  "index:sqlite_autoindex_runs_1",
  "table:run_tickets",
  "table:runs",
];

/** Everything migration 016 (milestone goal mode) adds: the criterion marks table and its primary key. */
const GOAL_SCHEMA_OBJECTS = ["index:sqlite_autoindex_milestone_criterion_marks_1", "table:milestone_criterion_marks"];

/** Everything migration 017 (derived status) adds besides its column: the triggers that hold it to the status. */
const DERIVED_STATUS_SCHEMA_OBJECTS = ["trigger:issues_derived_status_cleared", "trigger:issues_derived_status_created"];

/** Everything migration 025 (the attempt heartbeat) adds: one machine-local table and its primary key. */
const HEARTBEAT_SCHEMA_OBJECTS = ["index:sqlite_autoindex_attempt_heartbeats_1", "table:attempt_heartbeats"];

/** Everything migration 026 (idea numbers) adds besides its column: the partial index of the kept number. */
const IDEA_NUMBER_SCHEMA_OBJECTS = ["index:issues_plan_idea_number"];

/** Everything migration 028 (the kept ticket number) adds besides its column: its partial index. */
const TICKET_NUMBER_SCHEMA_OBJECTS = ["index:issues_plan_ticket_number"];

const COORDINATION_SCHEMA_OBJECTS = [
  "index:foreign_relations_producer_idx",
  "index:sqlite_autoindex_foreign_relations_1",
  "index:sqlite_autoindex_foreign_relations_2",
  "index:sqlite_autoindex_milestone_checkpoint_links_1",
  "index:sqlite_autoindex_milestone_refs_1",
  "index:sqlite_autoindex_milestone_streams_1",
  "table:foreign_relations",
  "table:milestone_checkpoint_links",
  "table:milestone_refs",
  "table:milestone_streams",
];

/** Everything migration 036 (source verdicts) adds: the verdict log, its primary key and two indexes. */
const VERDICT_SCHEMA_OBJECTS = [
  "index:source_verdicts_edge_idx",
  "index:source_verdicts_source_idx",
  "index:sqlite_autoindex_source_verdicts_1",
  "table:source_verdicts",
];

/** Everything migration 040 (flows) adds besides its columns: six tables, their primary keys and six indexes. */
const FLOW_SCHEMA_OBJECTS = [
  "index:flow_proposals_flow_idx",
  "index:flow_publications_flow_idx",
  "index:flow_records_issue_idx",
  "index:flow_stage_entries_flow_idx",
  "index:flow_stage_entries_issue_idx",
  "index:flows_scope_idx",
  "index:sqlite_autoindex_flow_proposals_1",
  "index:sqlite_autoindex_flow_publications_1",
  "index:sqlite_autoindex_flow_records_1",
  "index:sqlite_autoindex_flow_stage_entries_1",
  "index:sqlite_autoindex_flow_versions_1",
  "index:sqlite_autoindex_flows_1",
  "table:flow_proposals",
  "table:flow_publications",
  "table:flow_records",
  "table:flow_stage_entries",
  "table:flow_versions",
  "table:flows",
];

const PAGE_SCHEMA_OBJECTS = [
  "index:page_links_issue_idx",
  "index:page_links_pin_idx",
  "index:page_revisions_history_idx",
  "index:pages_archived_idx",
  "index:pages_project_idx",
  "index:pages_updated_idx",
  "index:sqlite_autoindex_page_links_1",
  "index:sqlite_autoindex_page_links_2",
  "index:sqlite_autoindex_page_revisions_1",
  "index:sqlite_autoindex_page_revisions_2",
  "index:sqlite_autoindex_pages_1",
  "index:sqlite_autoindex_pages_2",
  "table:page_links",
  "table:page_revisions",
  "table:pages",
  "table:pages_fts",
  "table:pages_fts_config",
  "table:pages_fts_content",
  "table:pages_fts_data",
  "table:pages_fts_docsize",
  "table:pages_fts_idx",
];

const OVERLAP_SCHEMA_OBJECTS = [
  "index:overlap_decisions_issue_idx",
  "index:sqlite_autoindex_overlap_decisions_1",
  "table:overlap_decisions",
];

/** Everything migration 030 (idea blockers) adds: one table and its primary key. */
const PLAN_BLOCKER_SCHEMA_OBJECTS = ["index:sqlite_autoindex_plan_blockers_1", "table:plan_blockers"];

/** Everything migration 031 (hot-path indexes) adds: nine indexes and no table. */
const PERF_INDEX_SCHEMA_OBJECTS = [
  "index:events_kind_issue_seq_idx",
  "index:events_kind_seq_idx",
  "index:external_resources_kind_idx",
  "index:external_resources_url_idx",
  "index:issues_kind_idx",
  "index:issues_origin_idx",
  "index:issues_plan_maturity_idx",
  "index:plan_links_issue_idx",
  "index:runs_state_scope_idx",
];

/** Migrations 022/023: permanent links plus a private cache excluded from replication. */
const EXTERNAL_SCHEMA_OBJECTS = [
  "index:external_links_resource_idx",
  "index:sqlite_autoindex_external_private_cache_1",
  "index:sqlite_autoindex_external_links_1",
  "index:sqlite_autoindex_external_links_2",
  "index:sqlite_autoindex_external_resources_1",
  "index:sqlite_autoindex_external_resources_2",
  "table:external_private_cache",
  "table:external_links",
  "table:external_resources",
];

const PLAN_SCHEMA_OBJECTS = [
  "index:issues_plan_ranked_idx",
  "index:plan_members_milestone_idx",
  "index:sqlite_autoindex_plan_links_1",
  "index:sqlite_autoindex_plan_members_1",
  "index:sqlite_autoindex_plan_rows_1",
  "table:plan_links",
  "table:plan_members",
  "table:plan_rows",
];

/** Everything migration 018 (attachments) adds: two tables, their primary keys, two indexes, and the blob trigger. */
const ATTACHMENT_SCHEMA_OBJECTS = [
  "index:attachments_issue_idx",
  "index:attachments_sha_idx",
  "index:sqlite_autoindex_attachment_bytes_1",
  "index:sqlite_autoindex_attachments_1",
  "table:attachment_bytes",
  "table:attachments",
  "trigger:attachments_drop_bytes",
];

/** The schema a database created today has — the target every upgrade converges on. */
function freshWorkspaceSchema(): string {
  const db = new DatabaseSync(":memory:");
  try {
    migrateWorkspace(db);
    return normalizedSchema(db);
  } finally {
    db.close();
  }
}

function freshHubSchema(): string {
  const db = new DatabaseSync(":memory:");
  try {
    migrateHub(db);
    return normalizedSchema(db);
  } finally {
    db.close();
  }
}

describe.each([
  ["stamped '1'", FIXTURES.workspaceV1],
  ["present but never stamped", FIXTURES.workspaceV1Unstamped],
])("a v1 workspace (%s)", (_label, fixture) => {
  it("is detected as version 1 with migrations 2 through 42 pending", () => {
    withFixture(fixture, (path) => {
      const db = new DatabaseSync(path);
      try {
        const state = describeSchema(db, WORKSPACE_TARGET);
        expect(state.current).toBe(1);
        expect(state.latest).toBe(42);
        // Ordered and complete: a v1 file has to walk BOTH steps, and it has to
        // walk them in this order — 003 assumes 002 already ran. This list
        // grows by one every time a migration is appended, and that is the
        // point: a migration that never reaches an old file is the bug this
        // assertion exists to catch.
        expect(state.pending).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
      } finally {
        db.close();
      }
    });
  });

  it("walks forward to exactly the schema a fresh database has", () => {
    withFixture(fixture, (path) => {
      const db = openDb(path);
      try {
        migrateWorkspace(db);
        expect(normalizedSchema(db)).toBe(freshWorkspaceSchema());
      } finally {
        db.close();
      }
      // …and the object list matches the characterization pin, from the other
      // direction: an upgraded file is indistinguishable from an `init` one.
      expect(schemaObjects(path)).toContain("index:comments_idempotency_uq");
    });
  });

  it("keeps every row it had, in every table", () => {
    withFixture(fixture, (path) => {
      const db = openDb(path);
      try {
        migrateWorkspace(db);
        const store = new WorkspaceStore(db, "legacyrepo", "LEG");

        // Raw, not `listIssues()`: that filters to open statuses and LEG-2 is
        // done, and the question here is whether the ROWS survived.
        expect(db.prepare("SELECT identifier FROM issues ORDER BY identifier").all()).toEqual([
          { identifier: "LEG-1" },
          { identifier: "LEG-2" },
        ]);
        expect(store.listIssues().map((i) => i.identifier)).toEqual(["LEG-1"]);

        const parent = store.getIssue("LEG-1");
        expect(parent.title).toBe("Existing work");
        expect(parent.status).toBe("in_progress");
        expect(parent.statusVersion).toBe(3);
        expect(parent.assignee).toBe("claude");
        expect(parent.labels).toEqual(["legacy"]);

        const comments = store.listComments(parent.id);
        expect(comments).toHaveLength(1);
        expect(comments[0]!.body).toBe("historic note");
        // The column arrived empty for rows that predate it, rather than
        // defaulting to something that would collide with a real key later.
        expect(comments[0]!.idempotencyKey).toBeNull();

        expect(store.getDocument(parent.id, "plan")?.body).toBe("# Legacy plan");
        expect(
          (db.prepare("SELECT count(*) AS n FROM relations").get() as { n: number }).n,
        ).toBe(1);
        expect((db.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(1);
      } finally {
        db.close();
      }
    });
  });

  it("gains the guarantee migration 002 exists for", () => {
    withFixture(fixture, (path) => {
      const db = openDb(path);
      try {
        migrateWorkspace(db);
        const store = new WorkspaceStore(db, "legacyrepo", "LEG");
        const issue = store.getIssue("LEG-1");

        const first = store.addCommentResult(issue.id, "retry me", "claude", "agent", {
          idempotencyKey: "r1",
        });
        const retry = store.addCommentResult(issue.id, "retry me", "claude", "agent", {
          idempotencyKey: "r1",
        });
        expect(retry.replayed).toBe(true);
        expect(retry.comment.id).toBe(first.comment.id);
        expect(store.listComments(issue.id)).toHaveLength(2); // historic + one new
      } finally {
        db.close();
      }
    });
  });

  it("is stamped '40' as TEXT, the representation an old binary can still read", () => {
    withFixture(fixture, (path) => {
      const db = openDb(path);
      try {
        migrateWorkspace(db);
        const row = db
          .prepare("SELECT typeof(value) AS t, value FROM meta WHERE key='schema_version'")
          .get() as { t: string; value: string };
        // TEXT is the load-bearing half of this assertion, not the number: an
        // older binary reads the stamp as a string, and an INTEGER here would
        // make it unreadable rather than merely too new.
        expect(row).toEqual({ t: "text", value: "42" });
      } finally {
        db.close();
      }
    });
  });

  it("reopens as a no-op — schema and data byte-stable across four opens", () => {
    withFixture(fixture, (path) => {
      let schema = "";
      let commentCount = 0;
      for (let i = 0; i < 4; i += 1) {
        const db = openDb(path);
        try {
          migrateWorkspace(db);
          const next = normalizedSchema(db);
          const count = (db.prepare("SELECT count(*) AS n FROM comments").get() as { n: number }).n;
          if (i === 0) {
            schema = next;
            commentCount = count;
          } else {
            expect(next).toBe(schema);
            expect(count).toBe(commentCount);
          }
        } finally {
          db.close();
        }
      }
    });
  });
});

/**
 * STA-81: this fixture is now the PRE-ESTIMATE artefact.
 *
 * It was written by walking migrations 001 and 002 and then left alone, so it is
 * a real file from before `estimated_seconds` existed — exactly the kind of
 * database sitting in repos that adopted staple before this feature landed. What
 * matters is not that it upgrades, but that upgrading it leaves every row it
 * already had untouched and every issue correctly reading as UN-estimated rather
 * than estimated-at-zero.
 */
describe("a v2 workspace — the last shape before estimates", () => {
  it("is detected as version 2 with migrations 3 through 42 pending", () => {
    withFixture(FIXTURES.workspaceV2, (path) => {
      const db = new DatabaseSync(path);
      try {
        expect(describeSchema(db, WORKSPACE_TARGET)).toEqual({
          current: 2,
          latest: 42,
          pending: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42],
          detection: "stamped",
        });
      } finally {
        db.close();
      }
    });
  });

  it("has no estimate column at all before the walk", () => {
    withFixture(FIXTURES.workspaceV2, (path) => {
      const db = new DatabaseSync(path);
      try {
        const columns = (
          db.prepare("PRAGMA table_info(issues)").all() as unknown as Array<{ name: string }>
        ).map((c) => c.name);
        expect(columns).not.toContain("estimated_seconds");
      } finally {
        db.close();
      }
    });
  });

  it("walks forward keeping every existing row, with estimates NULL not zero", () => {
    withFixture(FIXTURES.workspaceV2, (path) => {
      const before = schemaObjects(path);
      const db = openDb(path);
      try {
        migrateWorkspace(db);
        const store = new WorkspaceStore(db, "legacyrepo", "LEG");
        const issue = store.getIssue("LEG-1");

        // Everything the fixture carried is still exactly as it was.
        expect(store.listComments(issue.id)[0]!.idempotencyKey).toBe("seed-key-1");
        expect(issue.title).toBe("Existing work");
        expect(issue.status).toBe("in_progress");

        // The whole reason the column is nullable with no DEFAULT: a task
        // written before estimates existed has NO estimate, which is a different
        // fact from "estimated at 0" and must not be reported as one.
        expect(issue.estimatedSeconds).toBeNull();
        for (const row of store.listIssues({ includeResolved: true })) {
          expect(row.estimatedSeconds).toBeNull();
        }

        // Derived timing works on the upgraded file: LEG-1 is in_progress with
        // a started_at, LEG-2 is done but was never started.
        const timing = store.timing("LEG-1");
        expect(timing.estimatedSeconds).toBeNull();
        expect(timing.childCount).toBe(1);
        expect(timing.childrenEstimatedSeconds).toBeNull();
        expect(store.timing("LEG-2").activeSeconds).toBeNull();
        /**
         * STA-90: this legacy fixture is exactly the case the fallback exists
         * for. Its rows were written by hand with no event log at all, so the
         * interval replay has nothing to replay and the struct must SAY the
         * number is approximate rather than quietly reporting a reconstructed
         * figure it did not reconstruct. A migrated-in workspace from another
         * tool lands here too.
         */
        expect(timing.approximate).toBe(true);
        expect(store.timing("LEG-2").approximate).toBe(true);

        // And the new write path lands on the old file.
        store.updateIssue("LEG-1", { estimatedSeconds: 5400 }, "vlad");
        expect(store.getIssue("LEG-1").estimatedSeconds).toBe(5400);
        expect(store.timing("LEG-1").estimatedSeconds).toBe(5400);
      } finally {
        db.close();
      }
      /**
       * ADD COLUMN appends to the stored CREATE text and mints no new
       * `sqlite_master` entries, so 003 and 005 are both invisible here. 004
       * (STA-140) is the first migration that creates TABLES, so the list grows by
       * its two tables and their indexes; 006 (STA-143) adds seven more columns
       * AND one partial index, so it contributes exactly that index. The list
       * grows by those objects and by NOTHING else, which is the real assertion:
       * an upgrade must add what its migrations declare and not one object more —
       * a migration that quietly rebuilt `issues` would show up right here. 007
       * (STA-172) creates the two milestone tables and their indexes, and 008
       * (STA-167) the one queue table and its two autoindexes — nothing else.
       */
      expect(schemaObjects(path)).toEqual(
        [
          ...before,
          ...SETTINGS_SCHEMA_OBJECTS,
          "index:issues_gate_state_idx",
          ...MILESTONE_SCHEMA_OBJECTS,
          ...QUEUE_SCHEMA_OBJECTS,
          ...PROJECT_SCHEMA_OBJECTS,
          ...SYNC_SCHEMA_OBJECTS,
          ...FIELD_WRITE_SCHEMA_OBJECTS,
          ...ATTEMPT_SCHEMA_OBJECTS,
          ...RUN_SCHEMA_OBJECTS,
          ...GOAL_SCHEMA_OBJECTS,
          ...DERIVED_STATUS_SCHEMA_OBJECTS,
          ...ATTACHMENT_SCHEMA_OBJECTS,
          ...PLAN_SCHEMA_OBJECTS,
          ...EXTERNAL_SCHEMA_OBJECTS,
          ...HEARTBEAT_SCHEMA_OBJECTS,
          ...IDEA_NUMBER_SCHEMA_OBJECTS,
          ...TICKET_NUMBER_SCHEMA_OBJECTS,
          ...PLAN_BLOCKER_SCHEMA_OBJECTS,
          ...PERF_INDEX_SCHEMA_OBJECTS,
          ...COORDINATION_SCHEMA_OBJECTS,
          ...VERDICT_SCHEMA_OBJECTS,
          ...OVERLAP_SCHEMA_OBJECTS,
          ...FLOW_SCHEMA_OBJECTS,
          ...PAGE_SCHEMA_OBJECTS,
        ].sort(),
      );
    });
  });

  it("reaches exactly the schema a fresh database has", () => {
    withFixture(FIXTURES.workspaceV2, (path) => {
      const db = openDb(path);
      try {
        migrateWorkspace(db);
        expect(normalizedSchema(db)).toBe(freshWorkspaceSchema());
      } finally {
        db.close();
      }
    });
  });
});

describe("a v2 workspace created by the SHIPPED pre-A4 fresh-create path", () => {
  /**
   * Version 2 shipped as two different physical layouts. The old code created a
   * fresh database from one `CREATE ... IF NOT EXISTS` blob with
   * `idempotency_key` declared inline in `comments`, while an UPGRADED database
   * got the same column appended by `ALTER TABLE`. Both stamped '2'. Databases
   * with each layout exist on disk right now.
   *
   * The runner must leave both alone. Rewriting a table to normalise column
   * order would be a far bigger risk — a full table copy under a write lock,
   * on live data — than the inconsistency it fixes, and nothing depends on the
   * order (every query in `store.ts` names its columns; `SELECT *` results are
   * read as objects). New databases converge on the walked layout from here on;
   * existing ones stay as they are.
   */
  it("takes the estimate migration without its old column order being disturbed", () => {
    withFixture(FIXTURES.workspaceV2LegacyDdl, (path) => {
      const before = schemaObjects(path);
      const db = openDb(path);
      try {
        // STA-81: this used to be `[]`. The legacy layout is still version 2, so
        // it walks 003 like any other v2 file — which is the point. A shape the
        // runner "recognises as current" must not become a shape it forgets to
        // migrate the moment a new column is appended.
        expect(describeSchema(db, WORKSPACE_TARGET).pending).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42]);
        expect(() => migrateWorkspace(db)).not.toThrow();

        // The layout really is the old one: idempotency_key sits in the middle.
        const columns = (
          db.prepare("PRAGMA table_info(comments)").all() as unknown as Array<{ name: string }>
        ).map((c) => c.name);
        expect(columns).toEqual([
          "id",
          "issue_id",
          "author",
          "author_type",
          "body",
          "idempotency_key",
          "deleted_at",
          "created_at",
          // 039's, appended after.
          "retracted_by",
          "retraction_reason",
        ]);
      } finally {
        db.close();
      }
      // Same as above: 004's two tables, 006's index, 007's milestone tables and
      // 008's queue table arrive; the legacy layout is otherwise untouched.
      expect(schemaObjects(path)).toEqual(
        [
          ...before,
          ...SETTINGS_SCHEMA_OBJECTS,
          "index:issues_gate_state_idx",
          ...MILESTONE_SCHEMA_OBJECTS,
          ...QUEUE_SCHEMA_OBJECTS,
          ...PROJECT_SCHEMA_OBJECTS,
          ...SYNC_SCHEMA_OBJECTS,
          ...FIELD_WRITE_SCHEMA_OBJECTS,
          ...ATTEMPT_SCHEMA_OBJECTS,
          ...RUN_SCHEMA_OBJECTS,
          ...GOAL_SCHEMA_OBJECTS,
          ...DERIVED_STATUS_SCHEMA_OBJECTS,
          ...ATTACHMENT_SCHEMA_OBJECTS,
          ...PLAN_SCHEMA_OBJECTS,
          ...EXTERNAL_SCHEMA_OBJECTS,
          ...HEARTBEAT_SCHEMA_OBJECTS,
          ...IDEA_NUMBER_SCHEMA_OBJECTS,
          ...TICKET_NUMBER_SCHEMA_OBJECTS,
          ...PLAN_BLOCKER_SCHEMA_OBJECTS,
          ...PERF_INDEX_SCHEMA_OBJECTS,
          ...COORDINATION_SCHEMA_OBJECTS,
          ...VERDICT_SCHEMA_OBJECTS,
          ...OVERLAP_SCHEMA_OBJECTS,
          ...FLOW_SCHEMA_OBJECTS,
          ...PAGE_SCHEMA_OBJECTS,
        ].sort(),
      );
    });
  });

  it("behaves identically to the walked layout for every guarantee that matters", () => {
    withFixture(FIXTURES.workspaceV2LegacyDdl, (path) => {
      const db = openDb(path);
      try {
        migrateWorkspace(db);
        const store = new WorkspaceStore(db, "legacyrepo", "LEG");
        const issue = store.getIssue("LEG-1");

        expect(store.listComments(issue.id)[0]!.idempotencyKey).toBe("seed-key-1");
        const first = store.addCommentResult(issue.id, "retry me", "claude", "agent", {
          idempotencyKey: "r1",
        });
        const retry = store.addCommentResult(issue.id, "retry me", "claude", "agent", {
          idempotencyKey: "r1",
        });
        expect(retry.comment.id).toBe(first.comment.id);
      } finally {
        db.close();
      }
    });
  });

  it("has the same object list as the walked layout, differing only in column order", () => {
    withFixture(FIXTURES.workspaceV2LegacyDdl, (legacy) => {
      withFixture(FIXTURES.workspaceV2, (walked) => {
        expect(schemaObjects(legacy)).toEqual(schemaObjects(walked));
      });
    });
  });
});

describe("a v6 workspace — the last shape before milestones", () => {
  /**
   * There is no checked-in v6 fixture: 006 added only columns and a partial
   * index, so a v2 fixture walked to exactly 6 IS a v6 file, and it carries the
   * rows the fixture was written with. The kind and the milestone-kinded issue
   * are added at v6, before 007 has run, so that what 007 preserves is data it
   * did not create. The full `migrateWorkspace` at the end walks 008 too, which
   * is why the file lands at 8; what 008 preserves has its own case below.
   */
  const THROUGH_006: MigrationTarget = {
    ...WORKSPACE_TARGET,
    migrations: WORKSPACE_TARGET.migrations.filter((m) => m.version <= 6),
  };

  it("the milestone migration preserves every issue and every configured kind and creates no rows", () => {
    withFixture(FIXTURES.workspaceV2, (path) => {
      const db = openDb(path);
      try {
        runMigrations(db, THROUGH_006);
        expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 6, pending: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42] });
        const store = new WorkspaceStore(db, "legacyrepo", "LEG");
        store.addKind({ id: "milestone", label: "Milestone" }, "vlad");
        store.addKind({ id: "initiative", label: "Initiative", after: "epic" }, "vlad");
        // Re-kind rather than create: the fixture predates the issue-number
        // counter, so a create would mint LEG-1 again. The point is the same —
        // a milestone-kinded row exists BEFORE 007 runs.
        expect(() => store.updateIssue("LEG-1", { kind: "milestone" }, "vlad")).not.toThrow();
        expect(store.isHorizon(store.getIssue("LEG-1").id)).toBe(false);
        const kindsBefore = store.getKinds();
        const issuesBefore = db.prepare("SELECT * FROM issues ORDER BY identifier").all();
        expect(kindsBefore.map((k) => k.id)).toContain("milestone");

        migrateWorkspace(db);
        expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 42, pending: [] });
        expect(store.getKinds()).toEqual(kindsBefore);
        // Every row exactly as it was, plus the one column 009 appends — at NULL,
        // which is what "in no project" reads as for work that predates projects —
        // and 017's, NULL too: no event in this fixture says derivation set a status.
        expect(db.prepare("SELECT * FROM issues ORDER BY identifier").all()).toEqual(
          issuesBefore.map((row) => ({ ...(row as Record<string, unknown>), project_id: null, derived_status: null, ...NO_PLAN })),
        );
        expect(db.prepare("SELECT COUNT(*) AS n FROM milestone_meta").get()).toEqual({ n: 0 });
        expect(db.prepare("SELECT COUNT(*) AS n FROM milestone_members").get()).toEqual({ n: 0 });
        // The pre-existing milestone-kinded issue is a milestone now, with nothing seeded for it.
        expect(store.milestones().get("LEG-1")).toMatchObject({ revision: 0, members: [] });
        expect(store.milestones().get("LEG-1").milestone).toMatchObject({ targetDate: null, startDate: null, state: "planned" });
      } finally {
        db.close();
      }
      expect(schemaObjects(path)).toEqual(expect.arrayContaining(MILESTONE_SCHEMA_OBJECTS));
    });
  });
});

describe("a v7 workspace — the last shape before the pickup queue", () => {
  /**
   * Same construction as the v6 case above, one migration later: a v2 fixture
   * walked to exactly 7 IS a v7 file, carrying the rows the fixture shipped
   * with. The issues, the comment and the milestone all exist BEFORE 008 runs,
   * so what 008 preserves is data it did not create — and the queue it hands
   * over is empty, which is the whole promise of design/queue.md's "Storage": an
   * upgraded workspace behaves exactly as it did until a human queues something.
   */
  const THROUGH_007: MigrationTarget = {
    ...WORKSPACE_TARGET,
    migrations: WORKSPACE_TARGET.migrations.filter((m) => m.version <= 7),
  };

  it("the queue migration preserves every issue and leaves the queue empty", () => {
    withFixture(FIXTURES.workspaceV2, (path) => {
      const db = openDb(path);
      try {
        runMigrations(db, THROUGH_007);
        expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 7, pending: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42] });
        const store = new WorkspaceStore(db, "legacyrepo", "LEG");
        const issuesBefore = db.prepare("SELECT * FROM issues ORDER BY identifier").all();
        const metaBefore = db.prepare("SELECT key, value FROM meta ORDER BY key").all();
        const commentsBefore = store.listComments("LEG-1").length;

        migrateWorkspace(db);

        expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 42, pending: [] });
        // Every row exactly as it was, plus the one column 009 appends — at NULL,
        // which is what "in no project" reads as for work that predates projects.
        expect(db.prepare("SELECT * FROM issues ORDER BY identifier").all()).toEqual(
          issuesBefore.map((row) => ({ ...(row as Record<string, unknown>), project_id: null, derived_status: null, ...NO_PLAN })),
        );
        expect(store.listComments("LEG-1")).toHaveLength(commentsBefore);
        // The table exists and is empty, and no `queue_revision` row was seeded:
        // the only `meta` change is the version stamp the runner writes.
        expect(db.prepare("SELECT COUNT(*) AS n FROM queue_entries").get()).toEqual({ n: 0 });
        expect(store.queue().entries()).toEqual([]);
        expect(store.queue().revision()).toBe(0);
        expect(db.prepare("SELECT key, value FROM meta ORDER BY key").all()).toEqual(
          metaBefore.map((row) =>
            (row as { key: string }).key === "schema_version" ? { key: "schema_version", value: "42" } : row,
          ),
        );

        // And the new write path lands on the old file.
        store.queue().enqueue("LEG-1", {}, "vlad");
        expect(store.queue().entries().map((entry) => entry.identifier)).toEqual(["LEG-1"]);
        expect(store.queue().revision()).toBe(1);
      } finally {
        db.close();
      }
      expect(schemaObjects(path)).toEqual(expect.arrayContaining(QUEUE_SCHEMA_OBJECTS));
    });
  });
});

describe("a v8 workspace — the last shape before projects", () => {
  /**
   * Same construction again, one migration later: a v2 fixture walked to exactly
   * 8 IS a v8 file. The issues and the comment exist BEFORE 009 runs, so what 009
   * preserves is data it did not create; the projects table it adds is empty and
   * every existing issue reads as being in no project.
   */
  const THROUGH_008: MigrationTarget = {
    ...WORKSPACE_TARGET,
    migrations: WORKSPACE_TARGET.migrations.filter((m) => m.version <= 8),
  };

  it("the projects migration preserves every issue, files none of them, and creates no project", () => {
    withFixture(FIXTURES.workspaceV2, (path) => {
      const db = openDb(path);
      try {
        runMigrations(db, THROUGH_008);
        expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 8, pending: [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42] });
        const store = new WorkspaceStore(db, "legacyrepo", "LEG");
        const issuesBefore = db.prepare("SELECT * FROM issues ORDER BY identifier").all();
        const commentsBefore = store.listComments("LEG-1").length;

        migrateWorkspace(db);

        expect(describeSchema(db, WORKSPACE_TARGET)).toMatchObject({ current: 42, pending: [] });
        expect(db.prepare("SELECT * FROM issues ORDER BY identifier").all()).toEqual(
          issuesBefore.map((row) => ({ ...(row as Record<string, unknown>), project_id: null, derived_status: null, ...NO_PLAN })),
        );
        expect(store.listComments("LEG-1")).toHaveLength(commentsBefore);
        expect(db.prepare("SELECT COUNT(*) AS n FROM projects").get()).toEqual({ n: 0 });
        expect(store.projects().list()).toEqual([]);
        expect(store.getIssue("LEG-1").projectId).toBeNull();

        // And the new write path lands on the old file.
        const project = store.projects().create({ name: "Legacy" }, "vlad");
        expect(store.projects().assign("LEG-1", project.slug, "vlad").projectId).toBe(project.id);
      } finally {
        db.close();
      }
      expect(schemaObjects(path)).toEqual(expect.arrayContaining(PROJECT_SCHEMA_OBJECTS));
    });
  });
});

describe("a pre-A4 hub (no meta table at all)", () => {
  it("is detected as version 1, inferred from the sentinel table", () => {
    withFixture(FIXTURES.hubV1, (path) => {
      const db = new DatabaseSync(path);
      try {
        // GOLDEN, moved by S22 (STA-283): latest 2 -> 3, pending gains 3. Moved
        // again by STA-287: latest 3 -> 4, pending gains 4 (cross_link_changes).
        // `current` and `detection` are deliberately unmoved — a pre-A4 hub is
        // still inferred as version 1 from the sentinel table, which is the
        // property this case exists to pin. Only the distance it has to travel
        // changed. Moved again by hub 005 (limit windows and budget samples):
        // latest 4 -> 5, pending gains 5. And by hub 006 (the attempt presence
        // index): latest 5 -> 6, pending gains 6. And by hub 007 (the presence
        // index's lane column): latest 6 -> 7, pending gains 7. And by hub 008 (the
        // forgotten budget readings): latest 7 -> 8, pending gains 8. And by hub 009
        // (conversation selections): latest 8 -> 9, pending gains 9. Hub 010 adds ACP usage and 011 adds request measurements.
        expect(describeSchema(db, HUB_TARGET)).toEqual({
          current: 1,
          latest: 12,
          pending: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
          detection: "unstamped",
        });
        // Nothing to read: this is the quirk A4 exists to close.
        expect(
          db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").all(),
        ).toEqual([]);
      } finally {
        db.close();
      }
    });
  });

  it("gains meta and a version, and matches a fresh hub exactly", () => {
    withFixture(FIXTURES.hubV1, (path) => {
      const db = openDb(path);
      try {
        migrateHub(db);
        expect(normalizedSchema(db)).toBe(freshHubSchema());
        const row = db
          .prepare("SELECT typeof(value) AS t, value FROM meta WHERE key='schema_version'")
          .get() as { t: string; value: string };
        // GOLDEN, moved by S22 (STA-283): "2" -> "3", and by STA-287: "3" -> "4". Still TEXT, which is the
        // part that matters here — an old binary's `CAST(value AS INTEGER)`
        // guard has to be able to read it.
        // Moved again by hub 005 (budget samples): "4" -> "5", and by hub 006
        // (attempt presence): "5" -> "6", and by hub 007 (presence role): "6" -> "7",
        // and by hub 008 (forgotten budget readings): "7" -> "8", and by hub 009
        // (conversation selections): "8" -> "9". Hub 010 adds ACP usage and 011 adds request measurements.
        expect(row).toEqual({ t: "text", value: "12" });
      } finally {
        db.close();
      }
    });
  });

  it("keeps its registry, links, and events", () => {
    withFixture(FIXTURES.hubV1, (path) => {
      const db = openDb(path);
      try {
        migrateHub(db);
        expect(db.prepare("SELECT slug, prefix, kind FROM workspaces").all()).toEqual([
          { slug: "legacyrepo", prefix: "LEG", kind: "repo" },
        ]);
        expect(
          (db.prepare("SELECT count(*) AS n FROM cross_links").get() as { n: number }).n,
        ).toBe(1);
        expect(
          (db.prepare("SELECT count(*) AS n FROM hub_events").get() as { n: number }).n,
        ).toBe(1);
      } finally {
        db.close();
      }
    });
  });

  it("reopens as a no-op", () => {
    withFixture(FIXTURES.hubV1, (path) => {
      const db = openDb(path);
      try {
        migrateHub(db);
        const schema = normalizedSchema(db);
        migrateHub(db);
        migrateHub(db);
        expect(normalizedSchema(db)).toBe(schema);
      } finally {
        db.close();
      }
    });
  });
});

it("upgrades version 34 without inventing matches or dropping a saved stream", () => {
  withFixture(FIXTURES.workspaceV2, path => {
    const db = openDb(path);
    try {
      runMigrations(db, { ...WORKSPACE_TARGET, migrations: WORKSPACE_TARGET.migrations.filter(m => m.version <= 34) });
      db.exec(`INSERT INTO milestone_streams (milestone_id, key, name, kind, repository_id, rank)
        SELECT id, 'sdk', 'SDK', 'workspace', 'library', 1024 FROM issues WHERE identifier = 'LEG-1'`);
      migrateWorkspace(db);
      expect(db.prepare("SELECT key, name, repository_id, rank, matches FROM milestone_streams").all())
        .toEqual([{ key: "sdk", name: "SDK", repository_id: "library", rank: 1024, matches: null }]);
    } finally { db.close(); }
  });
});
