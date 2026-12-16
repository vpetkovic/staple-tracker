/**
 * What a conversation follows: a resumable selection of items, kept on this machine (hub
 * migration 009).
 *
 * A person working in two conversations about one workspace asks each of them "where are we
 * here?" and should see only what that conversation followed or worked on. So a selection is a
 * small list of stable item references under an opaque key, and nothing more: no transcript, no
 * copy of the items, no conversation text.
 *
 * ## Scope
 *
 * Every selection belongs to one workspace, one local user and one host, and every read and write
 * here filters on all three. A key is 24 random bytes, never derived from a path, an agent name,
 * a connection or a session. A key that is unknown, malformed, or real but held by another
 * workspace, user or host gets the same answer: nothing matches. So a guessed or copied key
 * resolves nothing outside its own scope, and the answer does not say whether it exists
 * elsewhere.
 *
 * ## Bindings
 *
 * A host that has a reliable conversation identity can bind it to a selection
 * ({@link ThreadSelections.bind}); the identity is stored only as a SHA-256 digest. A host without
 * one carries the key itself, or a list of explicit references ({@link resolveReferences}) that
 * recreate a one-off list, which has no read history until it is saved.
 *
 * ## Items
 *
 * An issue (ticket, epic, milestone or idea) is held by its id, never its identifier, so a
 * renumber keeps it; a linked pull request by its external resource id. An item whose record has
 * since gone stays in the list until it is removed, so the rest of the list never breaks on it.
 *
 * ## Machine state
 *
 * The rows live in `hub.db` only. Nothing here writes the workspace database, so a selection
 * never enters its synced journal, and the registry export carries none of it. Removing an item,
 * clearing a selection or dropping it changes only these rows: tickets, gates, queue order and
 * other selections are untouched.
 */
import { createHash, randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDb, tx } from "./db.js";
import { hostFingerprint } from "./host-id.js";
import { migrateHub } from "./schema.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, nowIso } from "./types.js";

/** Whose selections these are: one workspace, one local user, one host. */
export interface ThreadScope {
  readonly workspace: string;
  readonly localUser: string;
  readonly host: string;
}

export type ThreadItemKind = "issue" | "pull_request";

/** A stable reference to one followed item. */
export interface ThreadItemRef {
  readonly kind: ThreadItemKind;
  readonly id: string;
}

/** How an item entered a selection. */
export type ThreadItemSource = "created" | "claimed" | "followed" | "listed";

export interface ThreadItem extends ThreadItemRef {
  /** Insertion order within the selection; the continuation of a page. */
  readonly seq: number;
  readonly source: ThreadItemSource;
  readonly addedAt: string;
  /** The reader's last acknowledged position on this item, opaque here; null until one is recorded. */
  readonly readPosition: string | null;
  readonly readAt: string | null;
}

export interface ThreadCollection {
  readonly key: string;
  readonly workspace: string;
  readonly bound: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ThreadItemPage {
  readonly items: ThreadItem[];
  readonly total: number;
  /** Pass as `after` for the next page; null when this page reaches the end. */
  readonly next: number | null;
}

const KEY_PREFIX = "thr_";
const KEY_BYTES = 24;
const KEY_PATTERN = /^thr_[A-Za-z0-9_-]{32}$/;
const MAX_BINDING_LENGTH = 512;
export const THREAD_PAGE_DEFAULT = 50;
export const THREAD_PAGE_MAX = 200;
export const MAX_EXPLICIT_REFERENCES = 200;
const ITEM_KINDS: readonly ThreadItemKind[] = ["issue", "pull_request"];
const ITEM_SOURCES: readonly ThreadItemSource[] = ["created", "claimed", "followed", "listed"];

/** The local user's name for scoping: the account the server runs as. */
export function localUserName(): string {
  try {
    const name = userInfo().username.trim();
    if (name) return name;
  } catch {
    // No user database entry: fall back to the environment.
  }
  return process.env.USER?.trim() || process.env.USERNAME?.trim() || "local";
}

/** The scope a server on this machine uses for one workspace. */
export function threadScope(workspace: string, overrides: { localUser?: string; host?: string } = {}): ThreadScope {
  if (!workspace.trim()) throw new StapleError("validation", "A conversation selection needs a workspace.");
  return { workspace, localUser: overrides.localUser ?? localUserName(), host: overrides.host ?? hostFingerprint() };
}

function mintKey(): string {
  return `${KEY_PREFIX}${randomBytes(KEY_BYTES).toString("base64url")}`;
}

function bindingDigest(binding: string): string {
  const trimmed = binding.trim();
  if (!trimmed) throw new StapleError("validation", "A conversation binding cannot be empty.");
  if (trimmed.length > MAX_BINDING_LENGTH) {
    throw new StapleError("validation", `A conversation binding is at most ${MAX_BINDING_LENGTH} characters.`);
  }
  return createHash("sha256").update(`staple-thread-binding\0${trimmed}`).digest("hex");
}

function assertItemRef(ref: ThreadItemRef): void {
  if (!ITEM_KINDS.includes(ref.kind)) {
    throw new StapleError("validation", `Unknown item kind "${String(ref.kind)}". Valid: ${ITEM_KINDS.join(", ")}`);
  }
  if (typeof ref.id !== "string" || !ref.id.trim()) throw new StapleError("validation", "An item reference needs an id.");
}

interface CollectionRow {
  key: string;
  workspace: string;
  binding_digest: string | null;
  created_at: string;
  updated_at: string;
}

interface ItemRow {
  item_kind: ThreadItemKind;
  item_id: string;
  seq: number;
  source: ThreadItemSource;
  added_at: string;
  read_position: string | null;
  read_at: string | null;
}

const toCollection = (row: CollectionRow): ThreadCollection => ({
  key: row.key,
  workspace: row.workspace,
  bound: row.binding_digest !== null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toItem = (row: ItemRow): ThreadItem => ({
  kind: row.item_kind,
  id: row.item_id,
  seq: row.seq,
  source: row.source,
  addedAt: row.added_at,
  readPosition: row.read_position,
  readAt: row.read_at,
});

export class ThreadSelections {
  /**
   * @param db a hub database connection at version 9 or later
   * @param ownsDb whether {@link close} closes it
   */
  constructor(
    readonly db: DatabaseSync,
    readonly scope: ThreadScope,
    private readonly now: () => string = nowIso,
    private readonly ownsDb = false,
  ) {}

  /** The selections of a staple home's hub, opened (and migrated) for this scope. */
  static openAt(home: string, scope: ThreadScope, now: () => string = nowIso): ThreadSelections {
    const db = openDb(join(home, "hub.db"));
    try {
      migrateHub(db);
    } catch (error) {
      db.close();
      throw error;
    }
    return new ThreadSelections(db, scope, now, true);
  }

  close(): void {
    if (this.ownsDb && this.db.isOpen) this.db.close();
  }

  /** A new, unbound selection, optionally holding `items` already (a one-off list being saved). */
  create(items: readonly ThreadItemRef[] = [], source: ThreadItemSource = "listed"): ThreadCollection {
    items.forEach(assertItemRef);
    return tx(this.db, () => {
      const at = this.now();
      const key = mintKey();
      this.db
        .prepare("INSERT INTO thread_collections (key, workspace, local_user, host, binding_digest, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)")
        .run(key, this.scope.workspace, this.scope.localUser, this.scope.host, at, at);
      for (const item of items) this.insertItem(key, item, source, at);
      return this.requireRow(key);
    });
  }

  /**
   * The selection bound to a host's conversation identity, made on first use. A retry, a second
   * server process or a concurrent call with the same binding gets the same selection.
   */
  bind(binding: string): { collection: ThreadCollection; created: boolean } {
    const digest = bindingDigest(binding);
    return tx(this.db, () => {
      const held = this.rowByDigest(digest);
      if (held) return { collection: toCollection(held), created: false };
      const at = this.now();
      const key = mintKey();
      this.db
        .prepare("INSERT INTO thread_collections (key, workspace, local_user, host, binding_digest, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(key, this.scope.workspace, this.scope.localUser, this.scope.host, digest, at, at);
      return { collection: this.requireRow(key), created: true };
    });
  }

  /** The selection bound to this identity in this scope, or null; never makes one. */
  findByBinding(binding: string): ThreadCollection | null {
    const row = this.rowByDigest(bindingDigest(binding));
    return row ? toCollection(row) : null;
  }

  /** The selection under `key` in this scope, or null for any key that does not match one here. */
  get(key: string): ThreadCollection | null {
    const row = this.row(key);
    return row ? toCollection(row) : null;
  }

  /** Like {@link get}, refusing with `not_found` instead of answering null. */
  require(key: string): ThreadCollection {
    return this.requireRow(key);
  }

  /** One page of a selection's items in the order they were added. */
  items(key: string, page: { after?: number | null; limit?: number } = {}): ThreadItemPage {
    const limit = Math.min(Math.max(1, Math.trunc(page.limit ?? THREAD_PAGE_DEFAULT)), THREAD_PAGE_MAX);
    return this.readItems(key, page.after ?? 0, limit);
  }

  /** Add one item. Adding an item already held changes nothing and answers `added: false`. */
  add(key: string, item: ThreadItemRef, source: ThreadItemSource): { added: boolean; item: ThreadItem } {
    assertItemRef(item);
    if (!ITEM_SOURCES.includes(source)) {
      throw new StapleError("validation", `Unknown item source "${String(source)}". Valid: ${ITEM_SOURCES.join(", ")}`);
    }
    return tx(this.db, () => {
      this.requireRow(key);
      const at = this.now();
      const added = this.insertItem(key, item, source, at);
      if (added) this.touch(key, at);
      return { added, item: this.itemRow(key, item)! };
    });
  }

  /** Remove one item from this selection only. Removing one it does not hold answers `removed: false`. */
  remove(key: string, item: ThreadItemRef): { removed: boolean } {
    assertItemRef(item);
    return tx(this.db, () => {
      this.requireRow(key);
      const removed = Number(
        this.db.prepare("DELETE FROM thread_items WHERE collection_key = ? AND item_kind = ? AND item_id = ?").run(key, item.kind, item.id).changes,
      ) > 0;
      if (removed) this.touch(key, this.now());
      return { removed };
    });
  }

  /** Empty this selection, keeping its key and binding. */
  clear(key: string): { removed: number } {
    return tx(this.db, () => {
      this.requireRow(key);
      const removed = Number(this.db.prepare("DELETE FROM thread_items WHERE collection_key = ?").run(key).changes);
      if (removed > 0) this.touch(key, this.now());
      return { removed };
    });
  }

  /** Forget this selection, its items and its binding. */
  drop(key: string): { removedItems: number } {
    return tx(this.db, () => {
      this.requireRow(key);
      const removedItems = Number(this.db.prepare("DELETE FROM thread_items WHERE collection_key = ?").run(key).changes);
      this.db.prepare("DELETE FROM thread_collections WHERE key = ?").run(key);
      return { removedItems };
    });
  }

  /**
   * Record the reader's acknowledged position on one held item. The position is opaque here; the
   * caller advances it only for content the reader acknowledged.
   */
  markRead(key: string, item: ThreadItemRef, position: string): { changed: boolean; item: ThreadItem } {
    assertItemRef(item);
    if (typeof position !== "string" || !position.trim()) throw new StapleError("validation", "A read position cannot be empty.");
    return tx(this.db, () => {
      this.requireRow(key);
      const held = this.itemRow(key, item);
      if (!held) throw new StapleError("not_found", "That item is not in this conversation's selection.");
      if (held.readPosition === position) return { changed: false, item: held };
      const at = this.now();
      this.db
        .prepare("UPDATE thread_items SET read_position = ?, read_at = ? WHERE collection_key = ? AND item_kind = ? AND item_id = ?")
        .run(position, at, key, item.kind, item.id);
      return { changed: true, item: this.itemRow(key, item)! };
    });
  }

  // ---------- internals ----------

  private readItems(key: string, after: number, limit: number): ThreadItemPage {
    this.requireRow(key);
    const total = Number((this.db.prepare("SELECT COUNT(*) AS n FROM thread_items WHERE collection_key = ?").get(key) as { n: number }).n);
    const rows = this.db
      .prepare("SELECT * FROM thread_items WHERE collection_key = ? AND seq > ? ORDER BY seq LIMIT ?")
      .all(key, after, limit + 1) as unknown as ItemRow[];
    const more = rows.length > limit;
    const items = rows.slice(0, limit).map(toItem);
    return { items, total, next: more ? items[items.length - 1]!.seq : null };
  }

  private insertItem(key: string, item: ThreadItemRef, source: ThreadItemSource, at: string): boolean {
    const next = Number(
      (this.db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM thread_items WHERE collection_key = ?").get(key) as { seq: number }).seq,
    );
    const result = this.db
      .prepare(
        `INSERT INTO thread_items (collection_key, item_kind, item_id, seq, source, added_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (collection_key, item_kind, item_id) DO NOTHING`,
      )
      .run(key, item.kind, item.id, next, source, at);
    return Number(result.changes) > 0;
  }

  private itemRow(key: string, item: ThreadItemRef): ThreadItem | null {
    const row = this.db
      .prepare("SELECT * FROM thread_items WHERE collection_key = ? AND item_kind = ? AND item_id = ?")
      .get(key, item.kind, item.id) as unknown as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  private touch(key: string, at: string): void {
    this.db.prepare("UPDATE thread_collections SET updated_at = ? WHERE key = ?").run(at, key);
  }

  private row(key: string): CollectionRow | null {
    if (typeof key !== "string" || !KEY_PATTERN.test(key)) return null;
    const { workspace, localUser, host } = this.scope;
    return (
      (this.db
        .prepare("SELECT key, workspace, binding_digest, created_at, updated_at FROM thread_collections WHERE key = ? AND workspace = ? AND local_user = ? AND host = ?")
        .get(key, workspace, localUser, host) as unknown as CollectionRow | undefined) ?? null
    );
  }

  private requireRow(key: string): ThreadCollection {
    const row = this.row(key);
    // One answer for unknown, malformed and out-of-scope keys: it does not say which.
    if (!row) throw new StapleError("not_found", `No conversation selection matches that key in workspace ${this.scope.workspace}.`);
    return toCollection(row);
  }

  private rowByDigest(digest: string): CollectionRow | null {
    const { workspace, localUser, host } = this.scope;
    return (
      (this.db
        .prepare("SELECT key, workspace, binding_digest, created_at, updated_at FROM thread_collections WHERE workspace = ? AND local_user = ? AND host = ? AND binding_digest = ?")
        .get(workspace, localUser, host, digest) as unknown as CollectionRow | undefined) ?? null
    );
  }
}

/**
 * Explicit references to stable items, for a host with no conversation binding or a list
 * reopened on another machine. Each reference is any spelling the workspace answers to (an
 * identifier, an id, an idea number, an identifier an issue used to carry) or the URL of a linked
 * pull request. Duplicates collapse; what names nothing is returned in `missing`. Reads only.
 */
export function resolveReferences(store: WorkspaceStore, refs: readonly string[]): { items: ThreadItemRef[]; missing: string[] } {
  if (refs.length > MAX_EXPLICIT_REFERENCES) {
    throw new StapleError("validation", `At most ${MAX_EXPLICIT_REFERENCES} references at a time.`);
  }
  const items: ThreadItemRef[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  const pullRequest = store.db.prepare("SELECT id FROM external_resources WHERE kind = 'pull_request' AND url = ? ORDER BY created_at, id LIMIT 1");
  for (const raw of refs) {
    const ref = typeof raw === "string" ? raw.trim() : "";
    if (!ref) continue;
    let item: ThreadItemRef | null = null;
    if (/^https?:\/\//i.test(ref)) {
      const row = pullRequest.get(ref) as { id: string } | undefined;
      if (row) item = { kind: "pull_request", id: row.id };
    } else {
      try {
        item = { kind: "issue", id: store.getIssue(ref).id };
      } catch (error) {
        if (!(error instanceof StapleError && error.code === "not_found")) throw error;
      }
    }
    if (!item) {
      missing.push(ref);
      continue;
    }
    const id = `${item.kind}:${item.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push(item);
  }
  return { items, missing };
}
