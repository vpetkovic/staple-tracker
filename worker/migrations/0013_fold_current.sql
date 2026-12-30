-- 0013_fold_current.sql
--
-- Head-pointer projection of `fold_versions`: one row per entity per (repo_id, epoch),
-- holding the newest folded version at `fold_current_head.seq`.
--
-- Maintained inside the same atomic batch as `fold_versions` and `fold_marks`. When a
-- read's cutoff equals `fold_current_head.seq`, it reads `fold_current` directly without
-- `MAX(seq)` / `NOT EXISTS` scans over superseded versions. Historical cutoffs (or any
-- epoch whose `fold_marks` was truncated or cleared) fall back cleanly to `fold_versions`.
--
-- ADDITIVE ONLY: two new tables, three secondary indexes on `fold_current`, and a backfill
-- from existing `fold_versions` / `fold_marks`.

CREATE TABLE fold_current (
  repo_id      TEXT    NOT NULL,
  epoch        INTEGER NOT NULL,
  ord          TEXT    NOT NULL,
  seq          INTEGER NOT NULL,
  entity       TEXT    NOT NULL,
  entity_id    TEXT    NOT NULL,
  version      INTEGER NOT NULL,
  deleted_at   INTEGER,
  last_seq     INTEGER NOT NULL,
  superseded   INTEGER NOT NULL,
  state        TEXT    NOT NULL,
  field_writes TEXT    NOT NULL,
  created_seq  INTEGER,
  created_at   TEXT,
  created_by   TEXT,
  stage_order  INTEGER NOT NULL,
  doc          TEXT,
  rev          REAL,
  body_key     TEXT,
  PRIMARY KEY (repo_id, epoch, ord)
) WITHOUT ROWID, STRICT;

-- Head restore paging in stage order without NOT EXISTS probes over superseded versions.
CREATE INDEX fold_current_stage ON fold_current (repo_id, epoch, stage_order, ord);

-- Live document revision runs at head: covering partial index on (repo_id, epoch, doc, rev, deleted_at)
-- restricted to live revisions, so `runsStatement` needs zero table lookups and zero NOT EXISTS.
CREATE INDEX fold_current_revisions ON fold_current (repo_id, epoch, doc, rev, deleted_at)
  WHERE doc IS NOT NULL AND deleted_at IS NULL;

-- Live document revision body matches at head.
CREATE INDEX fold_current_revision_bodies ON fold_current (repo_id, epoch, doc, body_key, rev)
  WHERE doc IS NOT NULL AND deleted_at IS NULL;

-- The mark seq that `fold_current` reflects for each (repo_id, epoch).
-- A read uses `fold_current` ONLY when its target mark's `seq` equals this row's `seq`.
CREATE TABLE fold_current_head (
  repo_id TEXT    NOT NULL,
  epoch   INTEGER NOT NULL,
  seq     INTEGER NOT NULL,
  PRIMARY KEY (repo_id, epoch)
) WITHOUT ROWID, STRICT;

-- Backfill from any existing checkpoint already in `fold_versions` / `fold_marks`.
INSERT OR REPLACE INTO fold_current_head (repo_id, epoch, seq)
SELECT repo_id, epoch, MAX(seq)
  FROM fold_marks
 GROUP BY repo_id, epoch;

INSERT OR REPLACE INTO fold_current
  (repo_id, epoch, ord, seq, entity, entity_id, version, deleted_at, last_seq, superseded,
   state, field_writes, created_seq, created_at, created_by, stage_order, doc, rev, body_key)
SELECT v.repo_id, v.epoch, v.ord, v.seq, v.entity, v.entity_id, v.version, v.deleted_at, v.last_seq, v.superseded,
       v.state, v.field_writes, v.created_seq, v.created_at, v.created_by, v.stage_order, v.doc, v.rev, v.body_key
  FROM fold_versions v
  JOIN fold_current_head h
    ON h.repo_id = v.repo_id AND h.epoch = v.epoch
 WHERE v.seq = (
   SELECT MAX(w.seq) FROM fold_versions w
    WHERE w.repo_id = v.repo_id AND w.epoch = v.epoch AND w.ord = v.ord AND w.seq <= h.seq
 );
