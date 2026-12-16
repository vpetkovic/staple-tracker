/**
 * The MCP half of "what changed since the last read" (`src/core/thread-snapshot.ts`):
 * `thread_snapshot` reads one page of a conversation's followed items with what changed on each
 * since the reader's last acknowledged read, and `mark_thread_read` acknowledges what the reader
 * was shown. Both act on this machine's selections (hub.db), scoped to the workspace, the local
 * user and this host; nothing here writes the workspace or reaches a provider.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { stapleHome } from "./config/home.js";
import type { WorkspaceStore } from "./core/store.js";
import { acknowledgeReads, threadSnapshot, threadSnapshotText, type ThreadSnapshot } from "./core/thread-snapshot.js";
import {
  MAX_EXPLICIT_REFERENCES,
  THREAD_PAGE_MAX,
  ThreadSelections,
  resolveReferences,
  threadScope,
  type ThreadCollection,
} from "./core/thread-selections.js";
import { StapleError } from "./core/types.js";

type Fail = (error: unknown) => { content: Array<{ type: "text"; text: string }>; isError: true };

export const threadSchema = z
  .object({
    binding: z.string().optional().describe("The host's own identity for this conversation, when it has a reliable one"),
    collection: z.string().optional().describe("The opaque selection key a host without a binding carries"),
  })
  .describe("Which conversation's selection: exactly one of binding or collection");

const changeShape = z.record(z.string(), z.unknown());

const snapshotShape = z.object({
  asOf: z.string(),
  workspace: z.string(),
  kind: z.enum(["selection", "list", "unbound"]).describe("A saved selection, a one-off list of explicit references, or a binding nothing is followed under yet"),
  collection: z.object({ key: z.string(), bound: z.boolean() }).nullable(),
  page: z.object({ total: z.number(), shown: z.number(), next: z.number().nullable() }),
  counts: z.record(z.string(), z.number()),
  items: z.array(
    z
      .object({
        ref: z.object({ kind: z.enum(["issue", "pull_request"]), id: z.string() }),
        seq: z.number(),
        group: z.enum(["needs_you", "blocked", "changed", "unchanged", "missing"]),
        read: z.object({ state: z.enum(["baseline", "read", "unsaved", "unknown"]), at: z.string().nullable() }),
        changes: z.array(changeShape),
        position: z.string().nullable(),
      })
      .passthrough(),
  ),
  unresolved: z.array(z.string()),
});

/** The selection a `thread` input names in this scope, or null for a binding nothing is followed under yet. */
function selectionFor(selections: ThreadSelections, thread: { binding?: string; collection?: string }): ThreadCollection | null {
  const binding = thread.binding?.trim();
  const collection = thread.collection?.trim();
  if (Boolean(binding) === Boolean(collection)) throw new StapleError("validation", "thread names exactly one of binding or collection.");
  // A read never makes a selection: a binding with none has nothing followed yet.
  return binding ? selections.findByBinding(binding) : selections.require(collection!);
}

export function registerThreadSnapshotTools(
  server: McpServer,
  helpers: { storeFor: (ws?: string) => WorkspaceStore; wsSchema: z.ZodTypeAny; fail: Fail },
): void {
  const { storeFor, wsSchema, fail } = helpers;

  server.registerTool(
    "thread_snapshot",
    {
      description:
        "What a conversation follows and what changed on it since the reader last looked: one page of its tickets, epics, milestones, ideas and linked pull requests, ordered needs you (a pending gate, a review, an idea's open questions), blocked, changed, unchanged, then missing. Each item carries its status, gate, blockers, a milestone's progress, its pull requests' last-read checks with their age, and its changes since the last read: new comments (including ones synced in late), events, status, gate, progress and check changes. Name the selection with thread (binding or collection), or pass refs for a one-off list that keeps no read history. The first read of a saved item records where its history starts (a baseline on this machine); later reads never move it, so a refresh or an older card cannot clear a change: only mark_thread_read does. Reads the cached provider copy and makes no provider call. Paged: pass page.next back as after.",
      inputSchema: {
        thread: threadSchema.optional(),
        refs: z
          .array(z.string())
          .max(MAX_EXPLICIT_REFERENCES)
          .optional()
          .describe("A one-off list instead of a saved selection: identifiers, ids, idea numbers or linked pull request URLs"),
        after: z.number().optional().describe("The page.next of the previous page"),
        limit: z.number().optional().describe(`Page size, default 50, at most ${THREAD_PAGE_MAX}`),
        ws: wsSchema,
      },
      outputSchema: { snapshot: snapshotShape },
      // The tracker is never written. A saved item's first read records its baseline in this
      // machine's hub, write-once and never moved by a read, so a host need not ask first.
      annotations: { title: "Thread snapshot", readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ thread, refs, after, limit, ws }: { thread?: { binding?: string; collection?: string }; refs?: string[]; after?: number; limit?: number; ws?: string }) => {
      try {
        if ((thread === undefined) === (refs === undefined)) throw new StapleError("validation", "Pass exactly one of thread or refs.");
        const store = storeFor(ws);
        let snapshot: ThreadSnapshot;
        if (refs !== undefined) {
          const { items, missing } = resolveReferences(store, refs);
          snapshot = threadSnapshot(store, { kind: "list", items, unresolved: missing }, { after, limit });
        } else {
          const selections = ThreadSelections.openAt(stapleHome(), threadScope(store.slug));
          try {
            const collection = selectionFor(selections, thread!);
            snapshot = collection
              ? threadSnapshot(store, { kind: "selection", selections, key: collection.key, bound: collection.bound }, { after, limit })
              : threadSnapshot(store, { kind: "list", items: [] }, { after, limit, unbound: true });
          } finally {
            selections.close();
          }
        }
        return { content: [{ type: "text" as const, text: threadSnapshotText(snapshot) }], structuredContent: { snapshot } };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "mark_thread_read",
    {
      description:
        "Acknowledge that the reader saw these followed items as a thread_snapshot showed them: pass each item's ref and the position that snapshot returned. Clears their changes from later snapshots. A position only moves forward: one older than the recorded read (an older card) answers stale and changes nothing, the same position again answers unchanged, and an item the selection no longer holds answers not_held. A position from another item or conversation, one dated ahead of this machine's clock, or one counting from activity the item does not have is refused, and the call records nothing. Writes only this machine's read positions; the tracker is untouched.",
      inputSchema: {
        thread: threadSchema,
        items: z
          .array(z.object({ kind: z.enum(["issue", "pull_request"]), id: z.string(), position: z.string() }))
          .min(1)
          .max(THREAD_PAGE_MAX)
          .describe("Each item's ref (kind and id) and position, from a thread_snapshot of this selection"),
        ws: wsSchema,
      },
      outputSchema: {
        collection: z.object({ key: z.string(), bound: z.boolean() }),
        results: z.array(
          z.object({
            ref: z.object({ kind: z.enum(["issue", "pull_request"]), id: z.string() }),
            outcome: z.enum(["advanced", "unchanged", "stale", "not_held"]),
            readAt: z.string().nullable(),
          }),
        ),
      },
      annotations: { title: "Mark thread read", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ thread, items, ws }: { thread: { binding?: string; collection?: string }; items: Array<{ kind: "issue" | "pull_request"; id: string; position: string }>; ws?: string }) => {
      try {
        const store = storeFor(ws);
        const selections = ThreadSelections.openAt(stapleHome(), threadScope(store.slug));
        try {
          const collection = selectionFor(selections, thread);
          if (!collection) throw new StapleError("not_found", "Nothing is followed in this conversation yet.");
          const results = acknowledgeReads(
            store,
            selections,
            collection.key,
            items.map(({ kind, id, position }) => ({ ref: { kind, id }, position })),
          );
          const count = (outcome: string) => results.filter((r) => r.outcome === outcome).length;
          const text = [
            `Marked read: ${count("advanced")} advanced, ${count("unchanged")} already read there, ${count("stale")} stale (a newer read is recorded), ${count("not_held")} no longer followed.`,
            ...results.filter((r) => r.outcome !== "advanced").map((r) => `  ${r.ref.kind}:${r.ref.id} ${r.outcome}`),
          ].join("\n");
          return {
            content: [{ type: "text" as const, text }],
            structuredContent: { collection: { key: collection.key, bound: collection.bound }, results },
          };
        } finally {
          selections.close();
        }
      } catch (error) {
        return fail(error);
      }
    },
  );
}
