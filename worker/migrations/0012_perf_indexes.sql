-- 0012_perf_indexes.sql
--
-- Additive indexes for hot paths that otherwise fall back to full per-repository
-- scans when SQLite has no ANALYZE statistics or lacks a matching leading prefix:
--
--   1. `fold_versions_attachment` and `ops_attachment_create`: partial indexes for
--      `holdsAttachmentBytes` (`backups.ts`) so `beginRestore` probes only attachment
--      rows instead of scanning every folded entity and operation in the repository.
--   2. `ops_epoch_seq`: epoch-scoped sequence index on `ops` for non-truncating
--      multi-epoch logs — avoids scanning dead pre-restore epoch rows in `catchUpFolds`,
--      post-restore `GET /ops` pulls, `commitRestore`'s intruder check, and `beginRestore`'s
--      orphaned-epoch check.
--   3. `join_requests_expires`: lets `createJoinRequest`'s retention cleanup range-scan
--      expired rows by `(repo_id, expires_at)` instead of scanning every historical join
--      request in the repository via `join_requests_status (repo_id, status, expires_at)`.

CREATE INDEX IF NOT EXISTS fold_versions_attachment
  ON fold_versions (repo_id, epoch, seq)
  WHERE entity = 'attachment';

CREATE INDEX IF NOT EXISTS ops_attachment_create
  ON ops (repo_id, epoch, seq)
  WHERE entity = 'attachment' AND verb = 'create';

CREATE INDEX IF NOT EXISTS ops_epoch_seq
  ON ops (repo_id, epoch, seq);

CREATE INDEX IF NOT EXISTS join_requests_expires
  ON join_requests (repo_id, expires_at);
