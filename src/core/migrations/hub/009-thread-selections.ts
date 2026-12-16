import type { DatabaseSync } from "node:sqlite";
import type { Migration } from "../types.js";

/**
 * Hub version 9: the items a conversation follows (`src/core/thread-selections.ts`).
 *
 * Two tables:
 *
 *   thread_collections   one selection, under an opaque random key, scoped to a workspace,
 *                        the local user and this host. `binding_digest` is the SHA-256 of a
 *                        host's conversation identity when one was given, never the identity
 *                        itself, and at most one collection holds a digest per scope.
 *                        `next_seq` numbers its items and never goes back, so a removed or
 *                        cleared item's number is never handed out again and a continuation
 *                        stays valid.
 *   thread_items         what a selection holds: a stable item id (an issue's id, never its
 *                        identifier, so a renumber keeps it; or an external resource's id for a
 *                        pull request), the order it was added in, how, and the reader's last
 *                        acknowledged position on it.
 *
 * Machine state, like the rest of the hub: it never replicates, nothing in the sync code reads
 * it, and the registry export does not carry it. Thread membership is deliberately not shared
 * across devices; another machine reopens a list from explicit references.
 *
 * ## Why 9
 *
 * 008 (the forgotten budget readings) is the latest, and this is the next number.
 */
export const migration: Migration = {
  version: 9,
  name: "thread-selections",
  up(db: DatabaseSync): void {
    db.exec(`CREATE TABLE thread_collections (
  key TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  local_user TEXT NOT NULL,
  host TEXT NOT NULL,
  binding_digest TEXT,
  next_seq INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
    db.exec(`CREATE UNIQUE INDEX thread_collections_binding_uq
  ON thread_collections(workspace, local_user, host, binding_digest) WHERE binding_digest IS NOT NULL`);
    db.exec(`CREATE TABLE thread_items (
  collection_key TEXT NOT NULL REFERENCES thread_collections(key) ON DELETE CASCADE,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('issue', 'pull_request')),
  item_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('created', 'claimed', 'followed', 'listed')),
  added_at TEXT NOT NULL,
  read_position TEXT,
  read_at TEXT,
  PRIMARY KEY (collection_key, item_kind, item_id)
)`);
    db.exec(`CREATE UNIQUE INDEX thread_items_order_uq ON thread_items(collection_key, seq)`);
  },
};
