/**
 * What a conversation follows, through MCP: the `thread` input that create and claim tools carry,
 * and the follow, unfollow and list tools (`core/thread-selections.ts` holds the store).
 *
 * ## The binding is carried, never inferred
 *
 * A host that has a reliable identity for the conversation passes it on each call as
 * `thread.binding`; one that has none carries the selection's opaque key as `thread.collection`,
 * or lists explicit references for a one-off list. Nothing here derives a conversation from an
 * agent name, a workspace path, the MCP connection or a harness session: a call without `thread`
 * belongs to no conversation and adds nothing anywhere.
 *
 * ## The write comes first
 *
 * A create or claim commits before its item is tracked, and tracking never undoes it. If tracking
 * fails (an unknown key, a hub that cannot be opened) the result keeps the write's outcome and
 * says so in `thread`, with the call that recovers. Only a real create or a fresh claim adds:
 * an idempotent replay, a crash-recovery re-claim, a preview, a refusal or a read adds nothing.
 *
 * ## Machine state
 *
 * Selections live in this machine's hub. Following and unfollowing write nothing in the
 * workspace, so they never reach its synced journal.
 */
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { stapleHome } from "./config/home.js";
import type { WorkspaceStore } from "./core/store.js";
import {
  MAX_EXPLICIT_REFERENCES,
  THREAD_PAGE_DEFAULT,
  THREAD_PAGE_MAX,
  ThreadSelections,
  resolveReferences,
  threadScope,
  type ThreadCollection,
  type ThreadItemRef,
  type ThreadItemSource,
} from "./core/thread-selections.js";
import { isIdeaNumber } from "./core/idea-numbers.js";
import { StapleError, errorEnvelope, nowIso } from "./core/types.js";
import { visibleSql } from "./core/visibility.js";

/** The conversation a call belongs to: a host's identity for it, or a selection's key. */
export interface ThreadInput {
  readonly binding?: string;
  readonly collection?: string;
}

export const threadInputSchema = z
  .object({
    binding: z
      .string()
      .optional()
      .describe(
        "The host's own stable identifier for this conversation, when it gives you one. Stored only as a digest. Never an agent name, workspace path, connection or session id.",
      ),
    collection: z
      .string()
      .optional()
      .describe("The opaque key (thr_...) of a selection an earlier result returned, for a host with no reliable conversation identifier."),
  })
  .describe(
    "The conversation this call belongs to: exactly one of binding or collection. Omit it when the host gives you neither; then nothing is followed.",
  );

const MAX_BINDING_LENGTH = 512;
const MAX_COLLECTION_LENGTH = 256;

const hasBinding = (thread: ThreadInput): boolean => typeof thread.binding === "string" && thread.binding.trim() !== "";

/**
 * Refuses a thread that names neither or both, or one longer than a selection can hold, before
 * anything is written: a create or claim it would ride on is refused with it.
 */
export function assertThreadInput(thread: ThreadInput | undefined): void {
  if (thread === undefined) return;
  const binding = hasBinding(thread);
  const collection = typeof thread.collection === "string" && thread.collection.trim() !== "";
  if (binding === collection) {
    throw new StapleError("validation", "A thread is exactly one of binding (the host's conversation identifier) or collection (a selection key).");
  }
  if (binding && thread.binding!.trim().length > MAX_BINDING_LENGTH) {
    throw new StapleError("validation", `A conversation binding is at most ${MAX_BINDING_LENGTH} characters.`);
  }
  if (collection && thread.collection!.trim().length > MAX_COLLECTION_LENGTH) {
    throw new StapleError("validation", `A selection key is at most ${MAX_COLLECTION_LENGTH} characters.`);
  }
}

/** What tracking did for the write a create or claim just made. */
export interface ThreadTracking {
  /** The selection's key to carry on later calls; null when none could be resolved. */
  collection: string | null;
  bound: boolean;
  /** This call added the item. */
  added: boolean;
  /** The item is in the selection now. */
  tracked: boolean;
  /** Why nothing was added although the write succeeded. */
  reason?: "replayed";
  /** Tracking failed; the write still stands. */
  error?: { code: string; message: string };
  /** The call that tracks the item anyway. */
  recovery?: string;
}

export const threadTrackingSchema = z
  .object({
    collection: z.string().nullable().describe("The selection's key; carry it as thread.collection when the host has no conversation identifier"),
    bound: z.boolean().describe("The selection belongs to a host conversation identifier"),
    added: z.boolean().describe("This call added the item to the selection"),
    tracked: z.boolean().describe("The item is in the selection now"),
    reason: z.enum(["replayed"]).optional().describe("Why a successful call added nothing: replayed, an idempotent replay of an earlier create"),
    error: z.object({ code: z.string(), message: z.string() }).optional().describe("Tracking failed; the write itself still stands"),
    recovery: z.string().optional().describe("The call that tracks the item anyway"),
  })
  .optional()
  .describe("Present when the call carried thread: what following did. A tracking failure never undoes the write.");

function openSelections(store: WorkspaceStore, hubDb?: DatabaseSync): ThreadSelections {
  return hubDb
    ? new ThreadSelections(hubDb, threadScope(store.slug), nowIso, false)
    : ThreadSelections.openAt(stapleHome(), threadScope(store.slug));
}

function withSelections<T>(store: WorkspaceStore, fn: (selections: ThreadSelections) => T, hubDb?: DatabaseSync): T {
  const selections = openSelections(store, hubDb);
  try {
    return fn(selections);
  } finally {
    selections.close();
  }
}

/** The selection a thread names: made on first use for a binding when `make`, else only found. */
function resolveCollection(selections: ThreadSelections, thread: ThreadInput, make: boolean): ThreadCollection | null {
  if (hasBinding(thread)) {
    return make ? selections.bind(thread.binding!).collection : selections.findByBinding(thread.binding!);
  }
  return make ? selections.require(thread.collection!.trim()) : selections.get(thread.collection!.trim());
}

/**
 * A call that recovers, as it can be run: into the selection when one was resolved, else into a
 * new list (follow_items without thread), since the thread given is the one that failed.
 */
function recoveryFor(identifier: string, collection: string | null): string {
  return collection === null
    ? `Call follow_items with refs ["${identifier}"] and no thread to save it in a new list, then carry the key it returns.`
    : `Call follow_items with thread {"collection": "${collection}"} and refs ["${identifier}"] to follow it.`;
}

/**
 * Track the item a successful create or claim produced. `skip` names why this call must add
 * nothing (an idempotent replay of an earlier create): the selection is then only read. A claim
 * the agent already held is not skipped: another conversation may be resuming it, and a retry in
 * the same conversation finds the item held and adds nothing.
 */
export function trackWrite(
  store: WorkspaceStore,
  thread: ThreadInput | undefined,
  item: { id: string; identifier: string },
  source: Extract<ThreadItemSource, "created" | "claimed">,
  skip?: ThreadTracking["reason"],
  hubDb?: DatabaseSync,
): ThreadTracking | undefined {
  if (thread === undefined) return undefined;
  const ref: ThreadItemRef = { kind: "issue", id: item.id };
  let collection: ThreadCollection | null = null;
  try {
    return withSelections(store, (selections) => {
      collection = resolveCollection(selections, thread, skip === undefined);
      if (skip !== undefined) {
        const tracked = collection !== null && selections.holds(collection.key, ref);
        return {
          collection: collection?.key ?? null,
          bound: collection?.bound ?? hasBinding(thread),
          added: false,
          tracked,
          reason: skip,
          ...(tracked ? {} : { recovery: recoveryFor(item.identifier, collection?.key ?? null) }),
        };
      }
      const { added } = selections.add(collection!.key, ref, source);
      return { collection: collection!.key, bound: collection!.bound, added, tracked: true };
    }, hubDb);
  } catch (error) {
    const envelope = errorEnvelope(error);
    const held = collection as ThreadCollection | null;
    return {
      collection: held?.key ?? null,
      bound: held?.bound ?? hasBinding(thread),
      added: false,
      tracked: false,
      error: { code: envelope.code, message: envelope.message },
      recovery: recoveryFor(item.identifier, held?.key ?? null),
    };
  }
}

/** The text note a tracking failure adds beside a result, so a reader of the text sees it too. */
export function trackingNote(tracking: ThreadTracking | undefined): string | null {
  if (tracking?.error === undefined) return null;
  return `note: the write succeeded but was not followed in this conversation (${tracking.error.message}). ${tracking.recovery ?? ""}`.trim();
}

// ---------- follow, unfollow, list ----------

export const threadRefsSchema = z
  .array(z.string())
  .min(1)
  .max(MAX_EXPLICIT_REFERENCES)
  .describe(
    "Items by reference: a ticket, epic or milestone identifier, an idea number (I-APP-3), an id, or the URL of a pull request linked to a record in this workspace",
  );

export interface FollowResult {
  collection: string;
  bound: boolean;
  /** A new selection was made for this call (a one-off list saved, or a binding's first use). */
  created: boolean;
  added: string[];
  alreadyFollowed: string[];
  missing: string[];
  total: number;
}

/**
 * Follow items in a conversation. Without a thread the items are saved as a new selection whose
 * key comes back to carry. A reference that names nothing is returned in `missing` and adds
 * nothing; when none resolves, nothing is written.
 */
export function followItems(store: WorkspaceStore, thread: ThreadInput | undefined, refs: readonly string[], hubDb?: DatabaseSync): FollowResult {
  assertThreadInput(thread);
  const resolved = resolveNamed(store, refs);
  if (resolved.items.length === 0) {
    throw new StapleError("not_found", `Nothing to follow: no item in workspace ${store.slug} matches ${resolved.missing.map((ref) => `"${ref}"`).join(", ") || "those references"}.`, {
      missing: resolved.missing,
    });
  }
  return withSelections(store, (selections) => {
    let created = false;
    let collection: ThreadCollection;
    if (thread === undefined) {
      collection = selections.create([], "followed");
      created = true;
    } else if (hasBinding(thread)) {
      const bound = selections.bind(thread.binding!);
      collection = bound.collection;
      created = bound.created;
    } else {
      collection = selections.require(thread.collection!.trim());
    }
    const added: string[] = [];
    const alreadyFollowed: string[] = [];
    for (const { ref, name } of resolved.items) {
      (selections.add(collection.key, ref, "followed").added ? added : alreadyFollowed).push(name);
    }
    const total = selections.items(collection.key, { limit: 1 }).total;
    return { collection: collection.key, bound: collection.bound, created, added, alreadyFollowed, missing: resolved.missing, total };
  }, hubDb);
}

export interface UnfollowResult {
  collection: string;
  /** How many items this call removed. */
  removedCount: number;
  /** The references removed, as passed; empty for all. */
  removed: string[];
  notFollowed: string[];
  missing: string[];
  total: number;
}

/** Remove items from one selection only: tickets, gates, queue order and other selections stay as they are. */
export function unfollowItems(store: WorkspaceStore, thread: ThreadInput | undefined, refs: readonly string[] | undefined, all: boolean, hubDb?: DatabaseSync): UnfollowResult {
  if (thread === undefined) throw new StapleError("validation", "Name the thread to stop following in: thread.binding or thread.collection.");
  assertThreadInput(thread);
  if (all === (refs !== undefined && refs.length > 0)) throw new StapleError("validation", "Pass refs to remove, or all: true to clear the selection; not both.");
  return withSelections(store, (selections) => {
    const collection = resolveCollection(selections, thread, false);
    if (collection === null) throw new StapleError("not_found", `No conversation selection matches that thread in workspace ${store.slug}.`);
    const removed: string[] = [];
    const notFollowed: string[] = [];
    const missing: string[] = [];
    let removedCount = 0;
    if (all) {
      removedCount = selections.clear(collection.key).removed;
    } else {
      const resolved = resolveNamed(store, refs!);
      // What no longer resolves (a record that has gone, a pull request since unlinked) is still
      // removable by what the selection holds: the id list_thread shows, or the pull request's URL.
      for (const raw of resolved.unresolved) {
        const held = heldRef(store, selections, collection.key, raw);
        if (held) resolved.items.push({ ref: held, name: shownRef(raw) });
        else missing.push(shownRef(raw));
      }
      for (const { ref, name } of resolved.items) (selections.remove(collection.key, ref).removed ? removed : notFollowed).push(name);
      removedCount = removed.length;
    }
    return { collection: collection.key, removedCount, removed, notFollowed, missing, total: selections.items(collection.key, { limit: 1 }).total };
  }, hubDb);
}

/** A held item a reference names by its stored id or, for a pull request, its exact URL. */
function heldRef(store: WorkspaceStore, selections: ThreadSelections, key: string, raw: string): ThreadItemRef | null {
  const ref = raw.trim();
  if (!ref || ref.length > 256) return null;
  if (/^https?:\/\//i.test(ref)) {
    const row = store.db
      .prepare("SELECT id FROM external_resources WHERE kind = 'pull_request' AND url = ? ORDER BY created_at, id")
      .all(ref) as Array<{ id: string }>;
    const held = row.find((candidate) => selections.holds(key, { kind: "pull_request", id: candidate.id }));
    return held ? { kind: "pull_request", id: held.id } : null;
  }
  for (const kind of ["issue", "pull_request"] as const) if (selections.holds(key, { kind, id: ref })) return { kind, id: ref };
  return null;
}

/**
 * A reference as a result repeats it: a URL without its query or fragment, which may carry a
 * signature or a token, so no answer echoes one.
 */
export function shownRef(raw: string): string {
  const ref = raw.trim();
  if (!/^https?:\/\//i.test(ref)) return ref;
  const cut = ref.search(/[?#]/);
  return cut === -1 ? ref : ref.slice(0, cut);
}

/**
 * References resolved, each paired with the name it is reported by (the caller's spelling, as
 * `shownRef` repeats it); `unresolved` keeps the raw spelling of what named nothing.
 */
function resolveNamed(store: WorkspaceStore, refs: readonly string[]): { items: Array<{ ref: ThreadItemRef; name: string }>; missing: string[]; unresolved: string[] } {
  const items: Array<{ ref: ThreadItemRef; name: string }> = [];
  const unresolved: string[] = [];
  const seen = new Set<string>();
  // One reference at a time keeps each item paired with the spelling the caller used.
  for (const raw of refs) {
    const { items: found, missing: none } = resolveReferences(store, [raw]);
    unresolved.push(...none);
    for (const ref of found) {
      const key = `${ref.kind}:${ref.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ ref, name: shownRef(raw) });
    }
  }
  return { items, missing: unresolved.map(shownRef), unresolved };
}

export interface ThreadListItem {
  kind: "issue" | "pull_request";
  id: string;
  /** Position in the list; pass the last one as `after` for the next page. */
  seq: number;
  source: ThreadItemSource;
  addedAt: string | null;
  /** False when the record has gone or is no longer readable here; the rest of the list stands. */
  available: boolean;
  identifier: string | null;
  ideaNumber: string | null;
  title: string | null;
  issueKind: string | null;
  status: string | null;
  /** A pull request's provider key (owner/repo#12) and URL, and the ticket it is linked to. */
  key: string | null;
  url: string | null;
  ticket: string | null;
}

export interface ThreadList {
  collection: string | null;
  bound: boolean;
  /** The list is a saved selection. A one-off list (from refs) is not, and has no read history. */
  saved: boolean;
  total: number;
  next: number | null;
  items: ThreadListItem[];
  missing: string[];
  asOf: string;
}

/**
 * One page of what a conversation follows, or of a one-off list from explicit references. A read:
 * it never makes a selection, so a binding nothing was followed under yet answers an empty list.
 * Item facts come from two batched reads (issues, pull requests), never a read per row.
 */
export function listThread(
  store: WorkspaceStore,
  input: { thread?: ThreadInput; refs?: readonly string[]; after?: number; limit?: number },
  hubDb?: DatabaseSync,
): ThreadList {
  return store.readScope(() => {
    const asOf = nowIso();
    const hasRefs = input.refs !== undefined && input.refs.length > 0;
    if ((input.thread === undefined) === !hasRefs) throw new StapleError("validation", "Pass thread to resume a selection, or refs to open a one-off list; not both.");
    const limit = Math.min(Math.max(1, Math.trunc(input.limit ?? THREAD_PAGE_DEFAULT)), THREAD_PAGE_MAX);
    const after = input.after ?? 0;
    if (!Number.isInteger(after) || after < 0) throw new StapleError("validation", "after is the next of an earlier page.");
    if (input.thread === undefined) {
      const { items, missing: unresolved } = resolveReferences(store, input.refs!);
      const missing = unresolved.map(shownRef);
      const page = items.slice(after, after + limit);
      const rows = page.map((ref, index) => ({ ...ref, seq: after + index + 1, source: "listed" as const, addedAt: null }));
      return { collection: null, bound: false, saved: false, total: items.length, next: after + limit < items.length ? after + limit : null, items: describeItems(store, rows), missing, asOf };
    }
    assertThreadInput(input.thread);
    const thread = input.thread;
    return withSelections(store, (selections) => {
      const collection = resolveCollection(selections, thread, false);
      if (collection === null) {
        if (thread.collection !== undefined) throw new StapleError("not_found", `No conversation selection matches that key in workspace ${store.slug}.`);
        return { collection: null, bound: true, saved: false, total: 0, next: null, items: [], missing: [], asOf };
      }
      const page = selections.items(collection.key, { after, limit });
      const rows = page.items.map((item) => ({ kind: item.kind, id: item.id, seq: item.seq, source: item.source, addedAt: item.addedAt }));
      return { collection: collection.key, bound: collection.bound, saved: true, total: page.total, next: page.next, items: describeItems(store, rows), missing: [], asOf };
    }, hubDb);
  });
}

type PageRow = ThreadItemRef & { seq: number; source: ThreadItemSource; addedAt: string | null };

function describeItems(store: WorkspaceStore, rows: readonly PageRow[]): ThreadListItem[] {
  const issueIds = rows.filter((row) => row.kind === "issue").map((row) => row.id);
  const prIds = rows.filter((row) => row.kind === "pull_request").map((row) => row.id);
  const issues = new Map(
    (issueIds.length === 0
      ? []
      : (store.db
          .prepare(`SELECT id, identifier, title, kind, status, plan_idea_number FROM issues WHERE id IN (SELECT value FROM json_each(?)) AND ${visibleSql(store.db)}`)
          .all(JSON.stringify(issueIds)) as Array<{ id: string; identifier: string; title: string; kind: string; status: string; plan_idea_number: string | null }>)
    ).map((row) => [row.id, row]),
  );
  const pulls = new Map(
    (prIds.length === 0
      ? []
      : (store.db
          .prepare(
            `SELECT r.id, r.display_key, r.url,
                    CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at >= r.fetched_at) THEN p.title ELSE r.title END AS title,
                    (SELECT i.identifier FROM external_links l JOIN issues i ON i.id = l.issue_id
                      WHERE l.resource_id = r.id AND ${visibleSql(store.db, "i")} ORDER BY l.created_at, l.rowid LIMIT 1) AS ticket
               FROM external_resources r LEFT JOIN external_private_cache p ON p.resource_id = r.id
              WHERE r.kind = 'pull_request' AND r.id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(prIds)) as Array<{ id: string; display_key: string; url: string; title: string | null; ticket: string | null }>)
    ).map((row) => [row.id, row]),
  );
  return rows.map((row) => {
    const base = { kind: row.kind, id: row.id, seq: row.seq, source: row.source, addedAt: row.addedAt };
    const none = { identifier: null, ideaNumber: null, title: null, issueKind: null, status: null, key: null, url: null, ticket: null };
    if (row.kind === "issue") {
      const issue = issues.get(row.id);
      if (!issue) return { ...base, available: false, ...none };
      return { ...base, available: true, ...none, identifier: issue.identifier, ideaNumber: issue.plan_idea_number ?? (isIdeaNumber(issue.identifier) ? issue.identifier : null), title: issue.title, issueKind: issue.kind, status: issue.status };
    }
    const pull = pulls.get(row.id);
    if (!pull) return { ...base, available: false, ...none };
    return { ...base, available: true, ...none, title: pull.title, key: pull.display_key, url: pull.url, ticket: pull.ticket };
  });
}

// ---------- output schemas ----------

const sourceSchema = z.enum(["created", "claimed", "followed", "listed"]);

export const followOutputShape = {
  collection: z.string().describe("The selection's key; carry it as thread.collection when the host has no conversation identifier"),
  bound: z.boolean(),
  created: z.boolean().describe("A new selection was made by this call"),
  added: z.array(z.string()).describe("References this call added"),
  alreadyFollowed: z.array(z.string()).describe("References already followed: nothing changed for them"),
  missing: z.array(z.string()).describe("References that name nothing in this workspace: nothing added"),
  total: z.number().int().describe("Items in the selection now"),
};

export const unfollowOutputShape = {
  collection: z.string(),
  removedCount: z.number().int().describe("How many items this call removed"),
  removed: z.array(z.string()).describe("The references this call removed, as passed; empty when all were cleared"),
  notFollowed: z.array(z.string()).describe("References the selection did not hold: nothing changed"),
  missing: z.array(z.string()).describe("References that name nothing in this workspace"),
  total: z.number().int().describe("Items left in the selection"),
};

export const threadListOutputShape = {
  collection: z.string().nullable().describe("The selection's key; null for a one-off list or a binding nothing was followed under yet"),
  bound: z.boolean(),
  saved: z.boolean().describe("A saved selection. A one-off list is not saved and has no read history; follow_items without thread saves it"),
  total: z.number().int(),
  next: z.number().int().nullable().describe("Pass as after for the next page; null at the end"),
  items: z.array(
    z.object({
      kind: z.enum(["issue", "pull_request"]),
      id: z.string(),
      seq: z.number().int(),
      source: sourceSchema,
      addedAt: z.string().nullable(),
      available: z.boolean().describe("False when the record has gone or cannot be read here; the rest of the list stands"),
      identifier: z.string().nullable(),
      draft: z.boolean().optional(),
      ideaNumber: z.string().nullable(),
      title: z.string().nullable(),
      issueKind: z.string().nullable(),
      status: z.string().nullable(),
      key: z.string().nullable().describe("A pull request's provider key"),
      url: z.string().nullable().describe("A pull request's URL"),
      ticket: z.string().nullable().describe("The ticket a pull request is linked to"),
    }),
  ),
  missing: z.array(z.string()).describe("References of a one-off list that name nothing here"),
  asOf: z.string().describe("When this snapshot was read"),
};
