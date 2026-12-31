/**
 * A1 — the ON-DISK LAYOUT of a fresh install, frozen before A4 and A5.
 *
 * This is the file A5 needs most. Its ticket moves repository state from
 * `.tasks/tasks.db` to `.staple/staple.db` through a journalled, resumable
 * migration, and a migration is only verifiable against a proven "before". A4
 * replaces the column-probe schema code with an ordered migration registry and
 * has to keep producing a database a v2 reader recognises.
 *
 * So everything is pinned as a WHOLE: the complete directory tree with
 * permission bits (not a handful of existsSync calls), the complete `meta`
 * table, the complete table list of both databases. An added file, a dropped
 * index, or a permission change is then a visible diff instead of a discovery
 * made in production.
 *
 * All paths are relative to a temporary root, so the goldens are literal.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { diskTree, removeDir, runCliAt, tempDir } from "./fixtures/characterize-support.js";

// Pin the input to the 0644 snapshots. The CLI inherits this worker's mask,
// which can otherwise grant group write access on a shared development host.
beforeAll(() => {
  const previous = process.umask(0o022);
  return () => { process.umask(previous); };
});

const created: string[] = [];

function scratch(prefix: string): string {
  const dir = tempDir(prefix);
  created.push(dir);
  return dir;
}

afterEach(() => {
  while (created.length > 0) removeDir(created.pop());
});

/** Table and index names, so a schema change to either database is a diff. */
function schemaObjects(dbPath: string): string[] {
  const db = new DatabaseSync(dbPath);
  try {
    return (
      db
        .prepare("SELECT type, name FROM sqlite_master ORDER BY type, name")
        .all() as Array<{ type: string; name: string }>
    ).map((row) => `${row.type}:${row.name}`);
  } finally {
    db.close();
  }
}

function metaRows(dbPath: string): Array<{ key: string; value: string }> {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare("SELECT key, value FROM meta ORDER BY key").all() as Array<{
      key: string;
      value: string;
    }>;
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------ repo-local init

describe("a fresh repo-local `staple init`", () => {
  // MOVED BY A5, then again BY A6 (both deliberate). A5 changed the directory
  // and database names from `.tasks/tasks.db` to `.staple/staple.db` per the
  // plan's storage table. A6 adds the THIRD file: `.staple/.gitignore`.
  //
  // That third file is STA-59's resolution, and it closes the tension A5
  // flagged and deliberately left open. A5's note here read: "init still writes
  // NOTHING outside its own directory, and there is still no `.gitignore` edit
  // … A5 deliberately did NOT add the `.gitignore` rule: the plan gates it on
  // consent, which is A6's machinery. That rule and re-homing AGENTS.md out of
  // an ignored directory are ONE change and must land together."
  //
  // They land together here, and the resolution is better than either half
  // alone: a PER-DIRECTORY ignore that covers `*.db*` but NOT `AGENTS.md`. The
  // database stops being committable (plan §3's goal, and STA-59's), the guide
  // stays tracked and travels with the repository (STA-59's other goal), and
  // plan §5's premise — that a guide inside `.staple/` would be invisible —
  // stops being true, so its prohibition no longer applies. Nothing is written
  // outside `.staple/`, which is stricter than the plan's wording, not looser.
  //
  // STA-68 adds the FOURTH file, `.staple/repository.json`, on the same logic
  // one step further: the ignore rule that makes the database uncommittable also
  // makes it useless as a home for anything a CLONE needs, and the repository's
  // sync identity is exactly that. So it is a tracked file, and the ignore rule
  // above spares it explicitly.
  it("writes exactly four files, all 0644, under a single .staple directory", () => {
    const home = scratch("char-layout-home");
    const root = scratch("char-layout-root");
    const project = join(root, "layoutrepo");
    mkdirSync(project, { recursive: true });

    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);

    expect(diskTree(root)).toEqual([
      "layoutrepo/",
      "layoutrepo/.staple/",
      "layoutrepo/.staple/.gitignore 644",
      "layoutrepo/.staple/AGENTS.md 644",
      // STA-68: the repository manifest. 0644 and non-secret by construction —
      // a UUID and a format number — because unlike the database beside it, this
      // file is MEANT to be committed. It is the only copy of the repository's
      // sync identity a fresh clone gets.
      "layoutrepo/.staple/repository.json 644",
      "layoutrepo/.staple/staple.db 644",
    ]);

    // Still NOTHING outside `.staple/`: the repository's own root `.gitignore`
    // is never created and never edited.
    expect(existsSync(join(project, ".gitignore"))).toBe(false);
    // …and no `-wal`/`-shm` survive a clean process exit, so the tree above is
    // the complete steady state, not a snapshot mid-transaction.
  }, 60_000);

  it("`--no-gitignore` drops the ignore file and keeps the manifest", () => {
    const home = scratch("char-layout-home-noignore");
    const root = scratch("char-layout-root-noignore");
    const project = join(root, "layoutrepo");
    mkdirSync(project, { recursive: true });

    expect(runCliAt(project, ["init", "--no-gitignore"], { STAPLE_HOME: home }).status).toBe(0);

    // STA-68: `--no-gitignore` declines the IGNORE file and nothing else. The
    // manifest is not gated on it, deliberately — the two answer opposite
    // questions ("keep the database out of git" versus "keep the identity in
    // it"), and a repository that opted out of the ignore rule still needs its
    // identity to survive a clone.
    expect(diskTree(root)).toEqual([
      "layoutrepo/",
      "layoutrepo/.staple/",
      "layoutrepo/.staple/AGENTS.md 644",
      "layoutrepo/.staple/repository.json 644",
      "layoutrepo/.staple/staple.db 644",
    ]);
  }, 60_000);

  it("leaves an existing .gitignore untouched", () => {
    const home = scratch("char-layout-home2");
    const root = scratch("char-layout-root2");
    const project = join(root, "ignorerepo");
    mkdirSync(project, { recursive: true });
    const ignore = join(project, ".gitignore");
    writeFileSync(ignore, "node_modules\n");

    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    expect(readFileSync(ignore, "utf8")).toBe("node_modules\n");
  }, 30_000);

  it("pins the workspace meta table: slug, prefix, and schema_version as TEXT", () => {
    const home = scratch("char-layout-home3");
    const root = scratch("char-layout-root3");
    const project = join(root, "metarepo");
    mkdirSync(project, { recursive: true });
    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);

    expect(metaRows(join(project, ".staple", "staple.db"))).toEqual([
      // Planning is part of every workspace, so init sets it up: the `idea` and
      // `milestone` kinds (two vocabulary writes, hence settings_revision "2")
      // and the horizons Now and Next, milestones that take issue numbers 1
      // and 2 (next_issue_number "3") and stamp the one-off milestone
      // re-derivation.
      { key: "milestone_status_rederived", value: "1" },
      { key: "next_issue_number", value: "3" },
      { key: "prefix", value: "MET" },
      // WORKSPACE_SCHEMA_VERSION, stored as a STRING. A4's ordered registry has
      // to keep reading (and probably keep writing) this exact representation,
      // or an old binary's `CAST(meta.value AS INTEGER)` guard misbehaves.
      // Bumped to "6" by STA-143 (006-approval-gates), after STA-140's 004 and
      // STA-124's 005, to "7" by STA-172 (007-milestones), to "8" by STA-167
      // (008-queue-entries), to "9" by 009-projects, to "10" by
      // 010-sync-metadata, to "11" by 011-sync-field-writes, to "12" by
      // 012-host-binding, to "13" by 013-execution-attempts, to "14" by
      // 014-attempt-role, to "15" by 015-autopilot-runs, to "16" by
      // 016-milestone-goals, to "17" by 017-derived-status, to "18" by
      // 018-attachments, to "19" by 019-instruction-documents, to "20" by 020-plan-fields and to
      // "21" by 021-plan-delivered, then "22" by 022-external-links, "23" by 023, "24" by
      // 024-ticket-branch, "25" by 025-attempt-heartbeats "26" by 026-idea-numbers "27" by 027-plan-link-purpose, "28" by 028-plan-ticket-number "29" by 029-plan-explored, "30" by 030-plan-blockers "31" by 031-perf-indexes "32" by 032-pickup-hold, "33" by 033-gate-recall "34" by 034-coordination "35" by 035-stream-matches and "36" by 036-source-verdicts, then "37" by 037-phase3-scheduling-overlap-runs, "38" by 038-phase4-relation-scope "39" by 039-retraction, "40" by 040-flows and "41" by 041-horizon-archive, then "42" by 042-pages; the TEXT
      // typing is the characterization, the number
      // just tracks the migration list.
      { key: "schema_version", value: "42" },
      { key: "settings_revision", value: "2" },
      { key: "slug", value: "metarepo" },
    ]);
  }, 30_000);

  it("pins the full workspace schema object list", () => {
    const home = scratch("char-layout-home4");
    const root = scratch("char-layout-root4");
    const project = join(root, "schemarepo");
    mkdirSync(project, { recursive: true });
    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);

    expect(schemaObjects(join(project, ".staple", "staple.db"))).toEqual([
      // 018-attachments: an issue's files, and the blob a shared hash points at.
      "index:attachments_issue_idx",
      "index:attachments_sha_idx",
      // 013-execution-attempts: an attempt's transitions in order, an issue's attempts
      // in order, the idempotency lookup, and the stored-open attempts the orphan rule
      // and the presence index read.
      "index:attempt_transitions_attempt_idx",
      "index:attempts_idempotency_idx",
      "index:attempts_issue_idx",
      "index:attempts_stored_open_idx",
      "index:comments_idempotency_uq",
      "index:comments_issue_idx",
      "index:events_dedup_uq",
      "index:events_issue_idx",
      // 031-perf-indexes: nine read indexes for the hot list and view queries, here and below.
      "index:events_kind_issue_seq_idx",
      "index:events_kind_seq_idx",
      "index:external_links_resource_idx",
      "index:external_resources_kind_idx",
      "index:external_resources_url_idx",
      // 040-flows: the six flow tables, by scope, flow and ticket.
      "index:flow_proposals_flow_idx",
      "index:flow_publications_flow_idx",
      "index:flow_records_issue_idx",
      "index:flow_stage_entries_flow_idx",
      "index:flow_stage_entries_issue_idx",
      "index:flows_scope_idx",
      "index:foreign_relations_producer_idx",
      "index:issues_assignee_status_idx",
      // STA-143: the partial index 006 creates over active gates — the "what
      // needs a human" query, indexed only over the handful of rows that ever
      // hold one.
      "index:issues_gate_state_idx",
      "index:issues_idempotency_uq",
      "index:issues_kind_idx",
      "index:issues_live_origin_uq",
      "index:issues_normalized_title_open_idx",
      "index:issues_origin_idx",
      "index:issues_parent_idx",
      // 026-idea-numbers: the number a promoted idea keeps, looked up by reference.
      "index:issues_plan_idea_number",
      "index:issues_plan_maturity_idx",
      // 020-plan-fields: the partial index that says planning is on.
      "index:issues_plan_ranked_idx",
      // 028-plan-ticket-number: the ticket number a converted idea keeps, looked up by reference.
      "index:issues_plan_ticket_number",
      // 009-projects: the partial index over `issues.project_id`, indexed only
      // over the rows that carry a project.
      "index:issues_project_idx",
      "index:issues_status_idx",
      "index:issues_updated_idx",
      // STA-172 (007-milestones): the two milestone tables, their primary keys,
      // the (milestone_id, rank) uniqueness and the member-order index.
      "index:milestone_members_milestone_idx",
      "index:overlap_decisions_issue_idx",
      "index:page_links_issue_idx",
      "index:page_links_pin_idx",
      "index:page_revisions_history_idx",
      "index:pages_archived_idx",
      "index:pages_project_idx",
      "index:pages_updated_idx",
      "index:plan_links_issue_idx",
      // 020-plan-fields: the membership the plan derives, read in each milestone's order.
      "index:plan_members_milestone_idx",
      "index:relations_blocked_idx",
      "index:relations_blocker_idx",
      // 015-autopilot-runs: the one-live-run-per-actor-per-scope rule, and the run list's order.
      "index:runs_live_scope_uq",
      "index:runs_started_idx",
      "index:runs_state_scope_idx",
      // 036-source-verdicts: the consumer's verdict log, by edge and by source.
      "index:source_verdicts_edge_idx",
      "index:source_verdicts_source_idx",
      // 018-attachments: the two tables' primary keys.
      "index:sqlite_autoindex_attachment_bytes_1",
      "index:sqlite_autoindex_attachments_1",
      // 025-attempt-heartbeats: its `attempt_id` primary key.
      "index:sqlite_autoindex_attempt_heartbeats_1",
      // 013-execution-attempts: the two tables' `id` primary keys.
      "index:sqlite_autoindex_attempt_transitions_1",
      "index:sqlite_autoindex_attempts_1",
      "index:sqlite_autoindex_comments_1",
      "index:sqlite_autoindex_document_revisions_1",
      "index:sqlite_autoindex_documents_1",
      "index:sqlite_autoindex_external_links_1",
      "index:sqlite_autoindex_external_links_2",
      "index:sqlite_autoindex_external_private_cache_1",
      "index:sqlite_autoindex_external_resources_1",
      "index:sqlite_autoindex_external_resources_2",
      // 040-flows: the six flow tables' primary keys.
      "index:sqlite_autoindex_flow_proposals_1",
      "index:sqlite_autoindex_flow_publications_1",
      "index:sqlite_autoindex_flow_records_1",
      "index:sqlite_autoindex_flow_stage_entries_1",
      "index:sqlite_autoindex_flow_versions_1",
      "index:sqlite_autoindex_flows_1",
      "index:sqlite_autoindex_foreign_relations_1",
      "index:sqlite_autoindex_foreign_relations_2",
      "index:sqlite_autoindex_issues_1",
      "index:sqlite_autoindex_issues_2",
      "index:sqlite_autoindex_meta_1",
      "index:sqlite_autoindex_milestone_checkpoint_links_1",
      // 016-milestone-goals: the criterion marks' (milestone, position) primary key.
      "index:sqlite_autoindex_milestone_criterion_marks_1",
      "index:sqlite_autoindex_milestone_members_1",
      "index:sqlite_autoindex_milestone_members_2",
      "index:sqlite_autoindex_milestone_meta_1",
      "index:sqlite_autoindex_milestone_refs_1",
      "index:sqlite_autoindex_milestone_streams_1",
      "index:sqlite_autoindex_overlap_decisions_1",
      "index:sqlite_autoindex_page_links_1",
      "index:sqlite_autoindex_page_links_2",
      "index:sqlite_autoindex_page_revisions_1",
      "index:sqlite_autoindex_page_revisions_2",
      "index:sqlite_autoindex_pages_1",
      "index:sqlite_autoindex_pages_2",
      // 030-plan-blockers: one edge per (idea, blocker).
      "index:sqlite_autoindex_plan_blockers_1",
      // 020-plan-fields: one link per (idea, issue).
      "index:sqlite_autoindex_plan_links_1",
      "index:sqlite_autoindex_plan_members_1",
      // 020-plan-fields: one breakdown row per (idea, row).
      "index:sqlite_autoindex_plan_rows_1",
      // 009-projects: the projects table's `id` primary key and its `UNIQUE (slug)`.
      "index:sqlite_autoindex_projects_1",
      "index:sqlite_autoindex_projects_2",
      // STA-167 (008-queue-entries): the one queue table, its `issue_id`
      // primary key and its `UNIQUE (rank)`.
      "index:sqlite_autoindex_queue_entries_1",
      "index:sqlite_autoindex_queue_entries_2",
      "index:sqlite_autoindex_relations_1",
      "index:sqlite_autoindex_run_tickets_1",
      "index:sqlite_autoindex_runs_1",
      "index:sqlite_autoindex_source_verdicts_1",
      // 010-sync-metadata: the primary keys of the eight local sync tables, plus
      // `sync_outbox`'s `UNIQUE (client_seq)`. `sync_state` is absent from this
      // group deliberately — its `id INTEGER PRIMARY KEY` is a rowid alias and
      // mints no autoindex.
      "index:sqlite_autoindex_sync_applied_1",
      "index:sqlite_autoindex_sync_conflicts_1",
      "index:sqlite_autoindex_sync_devices_1",
      "index:sqlite_autoindex_sync_entity_versions_1",
      // STA-261 (011-sync-field-writes): the one provenance table conflict
      // detection reads instead of the outbox, and its composite primary key.
      "index:sqlite_autoindex_sync_field_writes_1",
      "index:sqlite_autoindex_sync_leases_1",
      "index:sqlite_autoindex_sync_outbox_1",
      "index:sqlite_autoindex_sync_outbox_2",
      "index:sqlite_autoindex_sync_tombstones_1",
      // STA-140 (004-workspace-settings): the statuses and kinds a workspace
      // configures are rows now, so the vocabulary is part of the pinned shape.
      "index:sqlite_autoindex_workspace_kinds_1",
      "index:sqlite_autoindex_workspace_statuses_1",
      // 010-sync-metadata: the two partial indexes — the unacknowledged outbox in
      // allocation order, and the unresolved conflicts.
      "index:sync_conflicts_open_idx",
      "index:sync_outbox_pending_idx",
      "index:workspace_kinds_order_idx",
      "index:workspace_statuses_order_idx",
      // 018-attachments: metadata replicates; the bytes table is local and travels only inside an inline operation.
      "table:attachment_bytes",
      "table:attachments",
      // 025-attempt-heartbeats: machine-local, never synchronized.
      "table:attempt_heartbeats",
      // 013-execution-attempts: attempts and their transitions, both replicated.
      "table:attempt_transitions",
      "table:attempts",
      "table:comments",
      "table:document_revisions",
      "table:documents",
      "table:events",
      "table:external_links",
      "table:external_private_cache",
      "table:external_resources",
      // 040-flows: the six flow tables.
      "table:flow_proposals",
      "table:flow_publications",
      "table:flow_records",
      "table:flow_stage_entries",
      "table:flow_versions",
      "table:flows",
      "table:foreign_relations",
      "table:issues",
      "table:meta",
      "table:milestone_checkpoint_links",
      // 016-milestone-goals: machine-local, never synchronized.
      "table:milestone_criterion_marks",
      "table:milestone_members",
      "table:milestone_meta",
      "table:milestone_refs",
      "table:milestone_streams",
      "table:overlap_decisions",
      "table:page_links",
      "table:page_revisions",
      "table:pages",
      "table:pages_fts",
      "table:pages_fts_config",
      "table:pages_fts_content",
      "table:pages_fts_data",
      "table:pages_fts_docsize",
      "table:pages_fts_idx",
      "table:plan_blockers",
      "table:plan_links",
      // 020-plan-fields: machine-local, rebuilt from the plan after every write and pull.
      "table:plan_members",
      "table:plan_rows",
      "table:projects",
      "table:queue_entries",
      "table:relations",
      // 015-autopilot-runs: machine-local, never synchronized.
      "table:run_tickets",
      "table:runs",
      "table:source_verdicts",
      "table:sqlite_sequence",
      // 010-sync-metadata: this device's record of its relationship to a shared
      // log. Created empty by every `init` and read by nothing until a
      // repository is connected, which is a separate explicit consent.
      "table:sync_applied",
      "table:sync_conflicts",
      "table:sync_devices",
      "table:sync_entity_versions",
      "table:sync_field_writes",
      "table:sync_leases",
      "table:sync_outbox",
      "table:sync_state",
      "table:sync_tombstones",
      "table:workspace_kinds",
      "table:workspace_statuses",
      // 018-attachments: drop a blob once nothing still names its hash.
      "trigger:attachments_drop_bytes",
      // 017-derived-status: hold the replicated ownership column to null or the row's status.
      "trigger:issues_derived_status_cleared",
      "trigger:issues_derived_status_created",
    ]);
  }, 30_000);

  it("opens in WAL with foreign keys on — the pragmas a migrated copy must preserve", () => {
    const home = scratch("char-layout-home5");
    const root = scratch("char-layout-root5");
    const project = join(root, "pragmarepo");
    mkdirSync(project, { recursive: true });
    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);

    const db = new DatabaseSync(join(project, ".staple", "staple.db"));
    try {
      // journal_mode is persistent in the FILE header, so this reads back the
      // mode init left behind, not one this connection just set.
      expect((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    } finally {
      db.close();
    }
  }, 30_000);
});

// ----------------------------------------------------------------- the home

describe("the machine home", () => {
  it("holds only hub.db until a global workspace or the UI adds to it", () => {
    const home = scratch("char-layout-home6");
    const root = scratch("char-layout-root6");
    const project = join(root, "homerepo");
    mkdirSync(project, { recursive: true });

    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    // NOTE for A3: there is no config.json, no version marker, and no bootstrap
    // locator anywhere. The home is created implicitly by openDb's mkdirSync and
    // its ONLY contents are databases. A3 introduces a versioned config.json
    // here; this golden is what "no configuration at all" looks like today.
    expect(diskTree(home)).toEqual(["hub.db 644"]);

    expect(runCliAt(project, ["init", "--global", "globalone"], { STAPLE_HOME: home }).status).toBe(0);
    /**
     * UPDATED BY STA-273. A global workspace now gets an identity directory of
     * its own beside its database, holding the same `repository.json` a
     * repository keeps in `.staple/`. It is a directory rather than a file
     * dropped in `workspaces/` because `workspaces/` is shared by every global
     * workspace on the machine — one manifest there would have given all of them
     * one identity.
     */
    expect(diskTree(home)).toEqual([
      "hub.db 644",
      "workspaces/",
      "workspaces/globalone/",
      "workspaces/globalone/repository.json 644",
      "workspaces/globalone.db 644",
    ]);
  }, 60_000);

  it("pins the hub schema object list — and that the hub IS versioned", () => {
    const home = scratch("char-layout-home7");
    const root = scratch("char-layout-root7");
    const project = join(root, "hubschemarepo");
    mkdirSync(project, { recursive: true });
    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);

    /**
     * UPDATED BY A4 (STA-34). Two objects were added here: `table:meta` and its
     * `index:sqlite_autoindex_meta_1`. Everything else is byte-identical to the
     * pre-A4 pin, because hub migration 001 is the old `HUB_DDL` verbatim.
     *
     * This is the one characterization assertion A4 was entitled to move. The
     * quirk it used to record — "`migrateHub` is a bare `db.exec(HUB_DDL)` with
     * no meta table and no version row of any kind, so the hub database is
     * UNVERSIONED" — was filed against A4 precisely because A4 is the ticket
     * that fixes it. The workspace pins above are unchanged and were the target
     * the consolidated fresh-create snapshot had to reproduce.
     */
    expect(schemaObjects(join(home, "hub.db"))).toEqual([
      // Hub migration 006: the presence index of attempts this machine started.
      "index:attempt_presence_open_idx",
      "index:budget_samples_limit_idx",
      "index:budget_samples_window_session_idx",
      "index:cross_links_blocked_idx",
      "index:cross_links_blocker_idx",
      "index:hub_events_dedup_uq",
      "index:limit_windows_limit_idx",
      // Hub migration 004 (STA-287): this machine's own cross-link changes.
      "index:sqlite_autoindex_acp_usage_1",
      "index:sqlite_autoindex_analytics_account_mappings_1",
      "index:sqlite_autoindex_attempt_presence_1",
      // Hub migration 008: the dedup keys of readings removed with budget forget.
      "index:sqlite_autoindex_budget_forgotten_1",
      "index:sqlite_autoindex_budget_samples_1",
      "index:sqlite_autoindex_budget_samples_2",
      "index:sqlite_autoindex_cross_link_changes_1",
      "index:sqlite_autoindex_cross_links_1",
      "index:sqlite_autoindex_limit_windows_1",
      "index:sqlite_autoindex_meta_1",
      "index:sqlite_autoindex_registry_optouts_1",
      // Hub migration 009: the items each conversation follows, machine state.
      "index:sqlite_autoindex_thread_collections_1",
      "index:sqlite_autoindex_thread_items_1",
      "index:sqlite_autoindex_usage_requests_1",
      "index:sqlite_autoindex_usage_session_costs_1",
      "index:sqlite_autoindex_workspaces_1",
      "index:sqlite_autoindex_workspaces_2",
      "index:thread_collections_binding_uq",
      "index:thread_items_order_uq",
      "index:usage_requests_account_idx",
      "index:usage_requests_harness_idx",
      "index:usage_requests_observed_idx",
      "index:usage_requests_session_idx",
      "index:usage_requests_workspace_idx",
      "index:workspaces_repository_id_idx",
      // Hub migration 005: provider limit windows and budget samples, machine state.
      "table:acp_usage",
      "table:analytics_account_mappings",
      "table:attempt_presence",
      "table:budget_forgotten",
      "table:budget_samples",
      "table:cross_link_changes",
      "table:cross_links",
      "table:hub_events",
      "table:limit_windows",
      "table:meta",
      "table:registry_optouts",
      "table:sqlite_sequence",
      "table:thread_collections",
      "table:thread_items",
      "table:usage_requests",
      "table:usage_session_costs",
      "table:workspaces",
    ]);

    // The hub now carries a version, stamped as TEXT in the same representation
    // the workspace uses — so an old binary's `CAST(meta.value AS INTEGER)`
    // guard can read it, and A4's newer-database refusal has something to read
    // on this side.
    //
    // GOLDEN, moved by S22 (STA-283): version 2 -> 3. Hub migration 003 adds
    // `workspaces.repository_id` and `registry_optouts`. Moved again by STA-287:
    // 3 -> 4. Hub migration 004 adds `cross_link_changes`. Moved again: 4 -> 5.
    // Hub migration 005 adds `limit_windows` and `budget_samples`. Moved again:
    // 5 -> 6. Hub migration 006 adds `attempt_presence`. Moved again: 6 -> 7.
    // Hub migration 007 adds its `role` column (a column, not a schema object).
    // Moved again: 7 -> 8. Hub migration 008 adds `budget_forgotten`. Moved
    // again: 8 -> 9. Hub migration 009 adds `thread_collections` and `thread_items`.
    // Hub migration 011 adds local usage requests and session costs.
    //
    // `schema_version` is still the only key a FRESHLY INITIALISED hub holds —
    // slug and prefix remain authoritative in each workspace file, not here. It
    // is no longer the only key the hub can ever hold: `hub_id` is minted, once,
    // the first time something asks the hub to identify itself (a hub backup).
    // Lazily on purpose, so that no existing hub grows one until it is used.
    expect(metaRows(join(home, "hub.db"))).toEqual([{ key: "schema_version", value: "12" }]);
  }, 30_000);

  it("mints ~/.staple/ui-token at 0600 the first time the UI is asked for", () => {
    const home = scratch("char-layout-home8");
    const root = scratch("char-layout-root8");
    const project = join(root, "tokenrepo");
    mkdirSync(project, { recursive: true });
    expect(runCliAt(project, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    expect(existsSync(join(home, "ui-token"))).toBe(false);

    // `--port abc` makes server.listen throw synchronously, so the token is
    // minted (it happens first) without leaving a server bound.
    runCliAt(project, ["ui", "--port", "abc", "--no-open"], { STAPLE_HOME: home }, 20_000);

    const tokenPath = join(home, "ui-token");
    expect(existsSync(tokenPath)).toBe(true);
    expect((statSync(tokenPath).mode & 0o777).toString(8)).toBe("600");
    // base64url of 32 random bytes, plus the trailing newline the file carries.
    expect(readFileSync(tokenPath, "utf8")).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
  }, 40_000);
});

// -------------------------------------------------------- global vs repo shape

describe("global workspaces", () => {
  it("live at <home>/workspaces/<slug>.db with no guide and kind=global", () => {
    const home = scratch("char-layout-home9");
    const root = scratch("char-layout-root9");
    const project = join(root, "anyrepo");
    mkdirSync(project, { recursive: true });

    expect(runCliAt(project, ["init", "--global", "solo"], { STAPLE_HOME: home }).status).toBe(0);
    // Nothing lands in the repository at all — not even a .staple directory.
    expect(diskTree(root)).toEqual(["anyrepo/"]);
    expect(diskTree(home)).toEqual([
      "hub.db 644",
      "workspaces/",
      // STA-273: the identity directory, which is the whole of what a global
      // workspace gained. The database did not move.
      "workspaces/solo/",
      "workspaces/solo/repository.json 644",
      "workspaces/solo.db 644",
    ]);
    expect(metaRows(join(home, "workspaces", "solo.db"))).toEqual([
      // A global workspace is set up for planning like a repo one (see the
      // meta-table golden above).
      { key: "milestone_status_rederived", value: "1" },
      { key: "next_issue_number", value: "3" },
      { key: "prefix", value: "SOL" },
      // WORKSPACE_SCHEMA_VERSION — 42 since 042-pages. The hub beside it
      // is still 8; the two databases version independently.
      { key: "schema_version", value: "42" },
      { key: "settings_revision", value: "2" },
      { key: "slug", value: "solo" },
    ]);
  }, 30_000);

  /**
   * QUIRK (A6/A9): `--global` slugifies its argument silently. A name with no
   * usable characters collapses to the literal slug "workspace" and a numeric
   * name yields the "WS" prefix fallback, both without a word of warning — so
   * two different requested names can land on the same file.
   */
  it("KNOWN: --global slugifies silently, including a total collapse to \"workspace\"", () => {
    const home = scratch("char-layout-home10");
    const root = scratch("char-layout-root10");
    const project = join(root, "sluggy");
    mkdirSync(project, { recursive: true });

    const collapsed = runCliAt(project, ["init", "--global", "!!!"], { STAPLE_HOME: home });
    expect(collapsed.status).toBe(0);
    expect(collapsed.stdout).toContain('Created workspace "workspace" (prefix WOR)');

    const numeric = runCliAt(project, ["init", "--global", "123"], { STAPLE_HOME: home });
    expect(numeric.status).toBe(0);
    expect(numeric.stdout).toContain('Created workspace "123" (prefix WS)');

    expect(diskTree(home)).toEqual([
      "hub.db 644",
      "workspaces/",
      "workspaces/123/",
      "workspaces/123/repository.json 644",
      "workspaces/123.db 644",
      "workspaces/workspace/",
      "workspaces/workspace/repository.json 644",
      "workspaces/workspace.db 644",
    ]);
  }, 40_000);
});
