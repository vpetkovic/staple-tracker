/**
 * GENERATED — do not edit by hand.
 * Regenerate with: npx tsx scripts/regen-migration-snapshots.ts
 *
 * The `sqlite_master` dump of a workspace database that walked migrations
 * 001, 002, 003, 004, 005, 006, 007, 008, 009, 010, 011, 012, 013, 014, 015, 016, 017, 018, 019, 020, 021, 022, 023, 024, 025, 026, 027, 028, 029, 030, 031, 032, 033, 034, 035, 036, 037, 038, 039, 040, 041, 042. Executed verbatim by the runner when — and only when —
 * version detection proved the file has no tables at all.
 *
 * No `IF NOT EXISTS` anywhere, deliberately: reaching this text with tables
 * already present is a bug in the runner, and it should fail rather than
 * silently no-op. Statement order is SQLite's own creation order, so replaying
 * it recreates the internal `sqlite_autoindex_*` and `sqlite_sequence` rows at
 * the same points the walk did.
 */
export const CONSOLIDATED_DDL = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE issues (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  normalized_title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'backlog',
  status_version INTEGER NOT NULL DEFAULT 0,
  priority TEXT NOT NULL DEFAULT 'medium',
  parent_id TEXT REFERENCES issues(id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  assignee TEXT,
  created_by TEXT,
  labels TEXT NOT NULL DEFAULT '[]',
  acceptance_criteria TEXT,
  block_parent_until_done INTEGER NOT NULL DEFAULT 0,
  unblock_owner TEXT,
  unblock_action TEXT,
  origin_kind TEXT NOT NULL DEFAULT 'manual',
  origin_id TEXT,
  idempotency_key TEXT,
  checkout_agent TEXT,
  checkout_at TEXT,
  blocked_transition_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
, estimated_seconds INTEGER, kind TEXT NOT NULL DEFAULT 'task', gate_state TEXT, gate_owner TEXT, gate_requested_by TEXT, gate_requested_at TEXT, gate_resolved_by TEXT, gate_resolved_at TEXT, gate_released INTEGER NOT NULL DEFAULT 0, project_id TEXT, derived_status TEXT, plan_maturity TEXT, plan_horizon_id TEXT, plan_start TEXT, plan_target TEXT, plan_baseline_start TEXT, plan_baseline_target TEXT, plan_rank INTEGER, plan_run_mode TEXT, plan_delivered_on TEXT, branch TEXT, base_commit TEXT, plan_idea_number TEXT, plan_ticket_number TEXT, plan_explored INTEGER, pickup_hold TEXT, gate_recalled_by TEXT, source TEXT, paths TEXT, voided_at TEXT, voided_by TEXT, void_reason TEXT, void_root TEXT, void_prior TEXT, scaffold_generation INTEGER, scaffold_promoted INTEGER CHECK (scaffold_promoted IN (0, 1)), flow_id TEXT, flow_version_id TEXT, flow_stage TEXT, flow_round INTEGER, flow_cap_extra INTEGER, flow_state_version INTEGER, flow_status TEXT, plan_archived INTEGER);

CREATE UNIQUE INDEX issues_idempotency_uq
  ON issues(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE INDEX issues_normalized_title_open_idx
  ON issues(normalized_title) WHERE status NOT IN ('done','cancelled');

CREATE UNIQUE INDEX issues_live_origin_uq
  ON issues(origin_kind, origin_id)
  WHERE origin_kind <> 'manual' AND origin_id IS NOT NULL
    AND status NOT IN ('done','cancelled');

CREATE INDEX issues_status_idx ON issues(status);

CREATE INDEX issues_parent_idx ON issues(parent_id);

CREATE INDEX issues_assignee_status_idx ON issues(assignee, status);

CREATE INDEX issues_updated_idx ON issues(updated_at);

CREATE TABLE relations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  blocker_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'blocks',
  created_by TEXT,
  created_at TEXT NOT NULL, scope TEXT,
  UNIQUE (blocker_id, blocked_id, type)
);

CREATE INDEX relations_blocked_idx ON relations(blocked_id);

CREATE INDEX relations_blocker_idx ON relations(blocker_id);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  author_type TEXT NOT NULL DEFAULT 'user',
  body TEXT NOT NULL,
  deleted_at TEXT,
  created_at TEXT NOT NULL
, idempotency_key TEXT, retracted_by TEXT, retraction_reason TEXT);

CREATE INDEX comments_issue_idx ON comments(issue_id, created_at);

CREATE TABLE documents (
  issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  current_revision INTEGER NOT NULL,
  title TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (issue_id, key)
);

CREATE TABLE document_revisions (
  issue_id TEXT NOT NULL,
  key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL,
  author TEXT,
  change_summary TEXT,
  created_at TEXT NOT NULL, instructions INTEGER NOT NULL DEFAULT 0 CHECK (instructions IN (0, 1)), retracted INTEGER NOT NULL DEFAULT 0 CHECK (retracted IN (0, 1)),
  PRIMARY KEY (issue_id, key, revision)
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  issue_id TEXT,
  actor TEXT,
  payload TEXT NOT NULL DEFAULT '{}',
  dedup_key TEXT,
  created_at TEXT NOT NULL
, origin_device TEXT, origin_seq INTEGER);

CREATE UNIQUE INDEX events_dedup_uq
  ON events(dedup_key) WHERE dedup_key IS NOT NULL;

CREATE INDEX events_issue_idx ON events(issue_id, seq);

CREATE UNIQUE INDEX comments_idempotency_uq
         ON comments(issue_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE workspace_statuses (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  category TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX workspace_statuses_order_idx ON workspace_statuses(sort_order);

CREATE TABLE workspace_kinds (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX workspace_kinds_order_idx ON workspace_kinds(sort_order);

CREATE INDEX issues_gate_state_idx
         ON issues(gate_state) WHERE gate_state IS NOT NULL;

CREATE TABLE milestone_meta (
         issue_id         TEXT    PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
         target_date      TEXT,
         start_date       TEXT,
         members_revision INTEGER NOT NULL DEFAULT 0,
         updated_at       TEXT    NOT NULL
       );

CREATE TABLE milestone_members (
         issue_id     TEXT    PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
         milestone_id TEXT    NOT NULL    REFERENCES issues(id) ON DELETE CASCADE,
         rank         INTEGER NOT NULL,
         added_by     TEXT    NOT NULL,
         added_at     TEXT    NOT NULL,
         note         TEXT,
         UNIQUE (milestone_id, rank)
       );

CREATE INDEX milestone_members_milestone_idx ON milestone_members(milestone_id, rank);

CREATE TABLE queue_entries (
         issue_id TEXT    PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
         rank     INTEGER NOT NULL UNIQUE,
         added_by TEXT    NOT NULL,
         added_at TEXT    NOT NULL,
         note     TEXT
       );

CREATE TABLE projects (
         id          TEXT PRIMARY KEY,
         slug        TEXT NOT NULL UNIQUE,
         name        TEXT NOT NULL,
         kind        TEXT NOT NULL DEFAULT 'unmanaged',
         source_kind TEXT,
         source      TEXT,
         created_at  TEXT NOT NULL,
         updated_at  TEXT NOT NULL
       );

CREATE INDEX issues_project_idx ON issues(project_id) WHERE project_id IS NOT NULL;

CREATE TABLE sync_entity_versions (
         entity    TEXT    NOT NULL,
         entity_id TEXT    NOT NULL,
         version   INTEGER NOT NULL DEFAULT 0,
         PRIMARY KEY (entity, entity_id)
       );

CREATE TABLE sync_outbox (
         op_id            TEXT    PRIMARY KEY,
         client_seq       INTEGER NOT NULL UNIQUE,
         entity           TEXT    NOT NULL,
         entity_id        TEXT    NOT NULL,
         verb             TEXT    NOT NULL,
         base_version     INTEGER,
         payload          TEXT    NOT NULL,
         actor            TEXT,
         created_at       TEXT    NOT NULL,
         acknowledged_seq INTEGER
       );

CREATE INDEX sync_outbox_pending_idx ON sync_outbox(client_seq) WHERE acknowledged_seq IS NULL;

CREATE TABLE sync_applied (
         op_id      TEXT    PRIMARY KEY,
         seq        INTEGER NOT NULL,
         applied_at TEXT    NOT NULL
       );

CREATE TABLE sync_tombstones (
         entity     TEXT NOT NULL,
         entity_id  TEXT NOT NULL,
         deleted_at TEXT NOT NULL,
         device_id  TEXT,
         op_id      TEXT,
         PRIMARY KEY (entity, entity_id)
       );

CREATE TABLE sync_conflicts (
         id               TEXT PRIMARY KEY,
         entity           TEXT NOT NULL,
         entity_id        TEXT NOT NULL,
         field            TEXT NOT NULL,
         base_value       TEXT,
         local_value      TEXT,
         remote_value     TEXT,
         local_op_id      TEXT,
         remote_op_id     TEXT,
         local_device_id  TEXT,
         remote_device_id TEXT,
         local_at         TEXT,
         remote_at        TEXT,
         detected_at      TEXT NOT NULL,
         resolved_at      TEXT,
         resolved_by      TEXT,
         resolution       TEXT
       , decided_seq INTEGER);

CREATE INDEX sync_conflicts_open_idx ON sync_conflicts(detected_at) WHERE resolved_at IS NULL;

CREATE TABLE sync_leases (
         entity_id         TEXT    PRIMARY KEY,
         fencing_token     INTEGER NOT NULL,
         holder            TEXT    NOT NULL,
         device_id         TEXT,
         server_expires_at TEXT    NOT NULL,
         acquired_at       TEXT    NOT NULL,
         renewed_at        TEXT
       );

CREATE TABLE sync_devices (
         device_id    TEXT PRIMARY KEY,
         label        TEXT,
         last_seen_at TEXT,
         revoked_at   TEXT
       );

CREATE TABLE sync_state (
         id                    INTEGER PRIMARY KEY CHECK (id = 1),
         repository_id         TEXT,
         epoch                 INTEGER NOT NULL DEFAULT 0,
         cursor                TEXT,
         head_seq              INTEGER NOT NULL DEFAULT 0,
         client_seq_high_water INTEGER NOT NULL DEFAULT 0,
         last_sync_at          TEXT,
         bootstrap_cursor      TEXT
       , origin_host TEXT, head_reached_cursor TEXT, head_reached_at TEXT);

CREATE TABLE sync_field_writes (
         entity       TEXT    NOT NULL,
         entity_id    TEXT    NOT NULL,
         field        TEXT    NOT NULL,
         base_version INTEGER NOT NULL,
         op_id        TEXT,
         device_id    TEXT,
         written_at   TEXT    NOT NULL,
         PRIMARY KEY (entity, entity_id, field)
       );

CREATE TABLE attempts (
        id                  TEXT PRIMARY KEY,
        issue_id            TEXT NOT NULL,
        agent               TEXT NOT NULL,
        state               TEXT NOT NULL,
        outcome             TEXT,
        end_reason          TEXT,
        end_detection       TEXT,
        ended_by            TEXT,
        opened_by           TEXT NOT NULL,
        resumes_attempt_id  TEXT,
        started_at          TEXT NOT NULL,
        ended_at            TEXT,
        ended_at_source     TEXT,
        device_id           TEXT,
        claim_scope         TEXT NOT NULL,
        claim_fencing_token INTEGER,
        harness             TEXT,
        provider_binding    TEXT,
        estimate_at_start   TEXT NOT NULL,
        idempotency_key     TEXT,
        provenance          TEXT NOT NULL,
        missing             TEXT NOT NULL DEFAULT '{}'
      , role TEXT NOT NULL DEFAULT 'worker');

CREATE INDEX attempts_issue_idx ON attempts (issue_id, started_at, id);

CREATE INDEX attempts_stored_open_idx ON attempts (state) WHERE state <> 'ended';

CREATE INDEX attempts_idempotency_idx ON attempts (issue_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE attempt_transitions (
        id          TEXT PRIMARY KEY,
        attempt_id  TEXT NOT NULL,
        kind        TEXT NOT NULL,
        at          TEXT NOT NULL,
        actor       TEXT,
        detection   TEXT,
        reason      TEXT,
        detail      TEXT NOT NULL DEFAULT '{}',
        concurrency TEXT NOT NULL DEFAULT '{}'
      );

CREATE INDEX attempt_transitions_attempt_idx ON attempt_transitions (attempt_id, at, id);

CREATE TABLE runs (
        id              TEXT PRIMARY KEY,
        actor           TEXT NOT NULL,
        scope_kind      TEXT NOT NULL,
        scope_key       TEXT NOT NULL,
        scope_issue_id  TEXT,
        state           TEXT NOT NULL,
        max_tickets     INTEGER,
        until_at        TEXT,
        ceiling_percent REAL,
        ceiling_account TEXT,
        override_reason TEXT,
        stop_reason     TEXT,
        stop_detail     TEXT NOT NULL DEFAULT '{}',
        stopped_by      TEXT,
        stop_note       TEXT,
        started_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        ended_at        TEXT
      , goal_gate_owner TEXT, goal_child_cap INTEGER, goal_gated_at TEXT, instructions TEXT, instructions_seq INTEGER, started_by TEXT, scope_milestone_ref TEXT);

CREATE UNIQUE INDEX runs_live_scope_uq ON runs (actor, scope_key) WHERE state IN ('active', 'paused');

CREATE INDEX runs_started_idx ON runs (started_at, id);

CREATE TABLE run_tickets (
        run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        seq         INTEGER NOT NULL,
        issue_id    TEXT NOT NULL,
        identifier  TEXT NOT NULL,
        taken_at    TEXT NOT NULL,
        outcome     TEXT,
        reason      TEXT,
        attempt_id  TEXT,
        recorded_at TEXT, workspace TEXT, speculative TEXT,
        PRIMARY KEY (run_id, seq)
      );

CREATE TABLE milestone_criterion_marks (
        milestone_id TEXT    NOT NULL,
        position     INTEGER NOT NULL,
        criterion    TEXT    NOT NULL,
        verdict      TEXT    NOT NULL,
        evidence     TEXT    NOT NULL DEFAULT '[]',
        note         TEXT,
        marked_by    TEXT    NOT NULL,
        run_id       TEXT,
        marked_at    TEXT    NOT NULL, revisions TEXT,
        PRIMARY KEY (milestone_id, position)
      );

CREATE TRIGGER issues_derived_status_cleared
      AFTER UPDATE OF status, derived_status, checkout_agent, checkout_at ON issues
      WHEN NEW.derived_status IS NOT NULL
       AND (
             NEW.derived_status IS NOT NEW.status
          OR (    NEW.derived_status IS OLD.derived_status
              AND OLD.derived_status IS OLD.status
              AND (NEW.status IS NOT OLD.status OR NEW.checkout_agent IS NOT OLD.checkout_agent OR NEW.checkout_at IS NOT OLD.checkout_at))
           )
      BEGIN
        UPDATE issues SET derived_status = NULL WHERE id = NEW.id;
      END;

CREATE TRIGGER issues_derived_status_created
      AFTER INSERT ON issues
      WHEN NEW.derived_status IS NOT NULL AND NEW.derived_status IS NOT NEW.status
      BEGIN
        UPDATE issues SET derived_status = NULL WHERE id = NEW.id;
      END;

CREATE TABLE attachments (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        media_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        author TEXT,
        caption TEXT,
        byte_sync TEXT NOT NULL CHECK (byte_sync IN ('inline', 'local')),
        created_at TEXT NOT NULL
      );

CREATE INDEX attachments_issue_idx ON attachments(issue_id);

CREATE INDEX attachments_sha_idx ON attachments(sha256);

CREATE TABLE attachment_bytes (
        sha256 TEXT PRIMARY KEY,
        bytes BLOB NOT NULL
      );

CREATE TRIGGER attachments_drop_bytes
      AFTER DELETE ON attachments
      WHEN NOT EXISTS (SELECT 1 FROM attachments WHERE sha256 = OLD.sha256)
      BEGIN
        DELETE FROM attachment_bytes WHERE sha256 = OLD.sha256;
      END;

CREATE INDEX issues_plan_ranked_idx ON issues(kind) WHERE plan_rank IS NOT NULL;

CREATE TABLE plan_links (
        idea_id   TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        issue_id  TEXT NOT NULL,
        linked_by TEXT NOT NULL,
        linked_at TEXT NOT NULL, purpose TEXT NOT NULL DEFAULT 'delivery' CHECK (purpose IN ('delivery', 'exploration')),
        PRIMARY KEY (idea_id, issue_id)
      );

CREATE TABLE plan_rows (
        idea_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        row_id  TEXT NOT NULL,
        body    TEXT NOT NULL,
        rank    REAL NOT NULL,
        PRIMARY KEY (idea_id, row_id)
      );

CREATE TABLE plan_members (
        issue_id     TEXT    PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
        milestone_id TEXT    NOT NULL    REFERENCES issues(id) ON DELETE CASCADE,
        position     INTEGER NOT NULL
      );

CREATE INDEX plan_members_milestone_idx ON plan_members(milestone_id, position);

CREATE TABLE external_resources (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        host TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        container_id TEXT NOT NULL,
        remote_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull_request')),
        display_key TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT,
        body TEXT,
        status_json TEXT,
        fetched_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, context_shared INTEGER NOT NULL DEFAULT 0 CHECK (context_shared IN (0,1)),
        UNIQUE (provider_id, host, scope_id, container_id, kind, remote_id)
      );

CREATE TABLE external_links (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        resource_id TEXT NOT NULL REFERENCES external_resources(id),
        parent_resource_id TEXT REFERENCES external_resources(id),
        position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (issue_id, resource_id),
        CHECK (parent_resource_id IS NULL OR parent_resource_id <> resource_id)
      );

CREATE INDEX external_links_resource_idx ON external_links(resource_id);

CREATE TABLE external_private_cache (
        resource_id TEXT PRIMARY KEY REFERENCES external_resources(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        body TEXT,
        status_json TEXT,
        fetched_at TEXT NOT NULL
      );

CREATE TABLE attempt_heartbeats (
        attempt_id TEXT PRIMARY KEY,
        at         TEXT NOT NULL
      );

CREATE INDEX issues_plan_idea_number ON issues(plan_idea_number) WHERE plan_idea_number IS NOT NULL;

CREATE INDEX issues_plan_ticket_number ON issues(plan_ticket_number) WHERE plan_ticket_number IS NOT NULL;

CREATE TABLE plan_blockers (
        idea_id    TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        blocker_id TEXT NOT NULL,
        PRIMARY KEY (idea_id, blocker_id)
      );

CREATE INDEX events_kind_seq_idx ON events(kind, seq);

CREATE INDEX events_kind_issue_seq_idx ON events(kind, issue_id, seq);

CREATE INDEX issues_plan_maturity_idx ON issues(plan_maturity) WHERE plan_maturity IS NOT NULL;

CREATE INDEX issues_kind_idx ON issues(kind);

CREATE INDEX issues_origin_idx ON issues(origin_kind, origin_id);

CREATE INDEX plan_links_issue_idx ON plan_links(issue_id);

CREATE INDEX external_resources_url_idx ON external_resources(url);

CREATE INDEX external_resources_kind_idx ON external_resources(kind);

CREATE INDEX runs_state_scope_idx ON runs(state, scope_issue_id);

CREATE TABLE milestone_refs (
        milestone_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        repository_id TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        identifier TEXT NOT NULL,
        stream_key TEXT,
        rank INTEGER NOT NULL,
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        note TEXT,
        PRIMARY KEY (milestone_id, repository_id, issue_id)
      );

CREATE TABLE milestone_streams (
        milestone_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('workspace', 'epic')),
        repository_id TEXT NOT NULL,
        epic_issue_id TEXT,
        epic_identifier TEXT,
        rank INTEGER NOT NULL, matches TEXT,
        PRIMARY KEY (milestone_id, key)
      );

CREATE TABLE milestone_checkpoint_links (
        milestone_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        criterion_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        criterion_text TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        identifier TEXT NOT NULL,
        added_by TEXT NOT NULL,
        added_at TEXT NOT NULL,
        PRIMARY KEY (milestone_id, criterion_id, repository_id, issue_id)
      );

CREATE TABLE foreign_relations (
        id TEXT NOT NULL,
        local_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        other_repository_id TEXT NOT NULL,
        other_issue_id TEXT NOT NULL,
        other_identifier TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('blocks', 'contract', 'may-affect')),
        scope TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (local_issue_id, id),
        UNIQUE (local_issue_id, other_repository_id, other_issue_id)
      );

CREATE INDEX foreign_relations_producer_idx ON foreign_relations(other_repository_id, other_issue_id);

CREATE TABLE source_verdicts (
        id TEXT PRIMARY KEY,
        consumer_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        source_repository_id TEXT NOT NULL,
        source_issue_id TEXT NOT NULL,
        source_identifier TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('pin', 'verify', 'not_affected', 'follow_up', 'withdraw', 'assessing')),
        commit_sha TEXT,
        digest TEXT,
        number INTEGER,
        tag TEXT,
        evidence TEXT,
        reason TEXT,
        follow_up_issue_id TEXT,
        supersedes TEXT,
        actor TEXT NOT NULL,
        at TEXT NOT NULL,
        expires_at TEXT,
        assumed INTEGER NOT NULL DEFAULT 0
      );

CREATE INDEX source_verdicts_edge_idx ON source_verdicts(consumer_issue_id, source_repository_id, source_issue_id, at);

CREATE INDEX source_verdicts_source_idx ON source_verdicts(source_repository_id, source_issue_id);

CREATE TABLE overlap_decisions (
        pair_key TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        other_repository_id TEXT NOT NULL,
        other_issue_id TEXT NOT NULL,
        other_identifier TEXT NOT NULL,
        files_json TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('defer', 'proceed')),
        actor TEXT NOT NULL,
        at TEXT NOT NULL,
        cleared_at TEXT
      );

CREATE INDEX overlap_decisions_issue_idx ON overlap_decisions(issue_id, decision) WHERE cleared_at IS NULL;

CREATE TABLE flows (
        id TEXT PRIMARY KEY,
        scope TEXT,
        draft TEXT,
        head_version_id TEXT,
        protected INTEGER NOT NULL DEFAULT 0,
        settings TEXT,
        retired_at TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

CREATE INDEX flows_scope_idx ON flows(json_extract(scope, '$.kind'), json_extract(scope, '$.id'));

CREATE TABLE flow_versions (
        flow_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        number INTEGER NOT NULL,
        stored TEXT NOT NULL,
        author TEXT NOT NULL,
        note TEXT,
        published_at TEXT NOT NULL,
        PRIMARY KEY (flow_id, version_id)
      );

CREATE TABLE flow_publications (
        id TEXT PRIMARY KEY,
        flow_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        author TEXT NOT NULL,
        note TEXT NOT NULL,
        published_at TEXT NOT NULL
      );

CREATE INDEX flow_publications_flow_idx ON flow_publications(flow_id, published_at);

CREATE TABLE flow_proposals (
        id TEXT PRIMARY KEY,
        flow_id TEXT NOT NULL,
        base_version_id TEXT,
        stored TEXT NOT NULL,
        note TEXT,
        proposed_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        decision TEXT,
        updated_at TEXT NOT NULL
      );

CREATE INDEX flow_proposals_flow_idx ON flow_proposals(flow_id, created_at);

CREATE TABLE flow_stage_entries (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        flow_id TEXT NOT NULL,
        version_id TEXT NOT NULL,
        stage TEXT NOT NULL,
        round INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('enter', 'claim', 'outcome', 'refused', 'move', 'override', 'release', 'cap')),
        outcome TEXT,
        to_stage TEXT,
        state_version INTEGER NOT NULL,
        actor TEXT NOT NULL,
        session TEXT,
        gates TEXT,
        conditions TEXT,
        evidence_ids TEXT,
        review_ids TEXT,
        note TEXT,
        detail TEXT,
        at TEXT NOT NULL
      );

CREATE INDEX flow_stage_entries_issue_idx ON flow_stage_entries(issue_id, state_version, at);

CREATE INDEX flow_stage_entries_flow_idx ON flow_stage_entries(flow_id, at);

CREATE TABLE flow_records (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('review', 'evidence', 'finding')),
        flow_id TEXT,
        version_id TEXT,
        stage TEXT,
        round INTEGER,
        actor TEXT NOT NULL,
        session TEXT,
        provider TEXT,
        model TEXT,
        data TEXT NOT NULL,
        at TEXT NOT NULL
      );

CREATE INDEX flow_records_issue_idx ON flow_records(issue_id, at);

CREATE TABLE pages (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        head_revision_id TEXT,
        current_revision INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        archived_by TEXT,
        source_issue_id TEXT REFERENCES issues(id) ON DELETE SET NULL,
        source_document_key TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

CREATE INDEX pages_updated_idx ON pages(updated_at);

CREATE INDEX pages_project_idx ON pages(project_id);

CREATE INDEX pages_archived_idx ON pages(archived_at);

CREATE TABLE page_revisions (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        base_revision_id TEXT,
        body TEXT NOT NULL,
        author TEXT,
        change_summary TEXT,
        retracted INTEGER NOT NULL DEFAULT 0 CHECK (retracted IN (0, 1)),
        retracted_reason TEXT,
        restored_from_revision_id TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (page_id, revision)
      );

CREATE INDEX page_revisions_history_idx ON page_revisions(page_id, revision DESC);

CREATE TABLE page_links (
        id TEXT PRIMARY KEY,
        page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
        issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
        pinned_revision_id TEXT REFERENCES page_revisions(id) ON DELETE RESTRICT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (page_id, issue_id)
      );

CREATE INDEX page_links_issue_idx ON page_links(issue_id);

CREATE INDEX page_links_pin_idx ON page_links(pinned_revision_id);

CREATE VIRTUAL TABLE pages_fts USING fts5(page_id UNINDEXED, name, title, tags, change_summary, body, tokenize = 'porter unicode61 remove_diacritics 2');
`;
