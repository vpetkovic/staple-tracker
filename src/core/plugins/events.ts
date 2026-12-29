import { z } from "zod/v4";
import { STATUS_CATEGORIES, type Issue, type StatusCategory } from "../types.js";
import { PLUGIN_LIMITS as limits, pluginTitle } from "./limits.js";
import { documentKeySchema } from "./ids.js";

export const EVENT_CATALOG_VERSION = 1;
export interface PluginEventRow {
  kind: string;
  issue_id: string | null;
  actor: string | null;
  payload: string;
  dedup_key: string | null;
  created_at: string;
  origin_device: string | null;
}

export interface EventLookup {
  issue(id: string): Pick<Issue, "identifier" | "kind" | "title" | "status"> | null;
  category(status: string): StatusCategory | null | undefined;
}

const id = z.string().min(1).max(limits.id);
const category = z.enum(STATUS_CATEGORIES);
const common = {
  version: z.literal(EVENT_CATALOG_VERSION), key: z.string().min(1).max(limits.text),
  issueId: id, identifier: id, title: z.string().min(1).max(limits.text),
  status: id, category, actor: id.nullable(), createdAt: z.iso.datetime(), resolvesConflict: z.boolean(),
};
const transition = { from: id.nullable(), fromCategory: category.nullable() };
const schema = <const N extends string>(name: N) => z.strictObject({ ...common, name: z.literal(name) });

function entry<S extends z.ZodObject>(kinds: string[], schema: S) {
  const name = schema.shape.name.value as string;
  function project(row: PluginEventRow, lookup: EventLookup): z.output<S> | null {
    if (!kinds.includes(row.kind) || !row.issue_id || !row.dedup_key) return null;
    const issue = lookup.issue(row.issue_id);
    if (!issue || issue.kind === "idea") return null;
    let data: Record<string, unknown>;
    try { data = JSON.parse(row.payload); } catch { return null; }
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;

    const status = row.kind === "status_changed" ? data.to : row.kind === "issue_created" ? data.status : issue.status;
    if (typeof status !== "string") return null;
    const title = row.kind === "issue_created" ? data.title : issue.title;
    if (typeof title !== "string") return null;
    const category = lookup.category(status);
    const fields: Record<string, unknown> = {};
    if (row.kind === "status_changed") {
      const fromCategory = typeof data.from === "string" ? lookup.category(data.from) : undefined;
      if (name === "task.completed" && (category !== "done" || !fromCategory || fromCategory === "done")) return null;
      fields.from = data.from;
      fields.fromCategory = fromCategory ?? null;
    }
    if (row.kind === "comment_added") fields.commentId = data.commentId;
    if (row.kind === "doc_updated") {
      fields.documentKey = data.key;
      fields.revision = data.revision;
    }
    const parsed = schema.safeParse({
      version: EVENT_CATALOG_VERSION, name, key: [row.origin_device ?? "local", row.dedup_key, name].join(":"),
      issueId: row.issue_id, identifier: issue.identifier, title: pluginTitle(title),
      status, category, actor: row.actor, createdAt: row.created_at,
      resolvesConflict: typeof data.resolvesConflict === "string" && data.resolvesConflict.length > 0, ...fields,
    });
    return parsed.success ? parsed.data : null;
  }
  return { schema, project };
}

// Declaration order is delivery order. Origin and actor filtering belong to the watcher.
export const eventCatalog = {
  "task.created": entry(["issue_created"], schema("task.created")),
  "task.statusChanged": entry(["status_changed"], schema("task.statusChanged").extend(transition)),
  "task.completed": entry(["status_changed"], schema("task.completed").extend({
    category: z.literal("done"), from: id, fromCategory: category.exclude(["done"]),
  })),
  "task.claimed": entry(["checkout"], schema("task.claimed")),
  "task.released": entry(["release", "claim_released_stale"], schema("task.released")),
  "task.blockersResolved": entry(["blockers_resolved"], schema("task.blockersResolved")),
  "comment.added": entry(["comment_added"], schema("comment.added").extend({ commentId: id })),
  "document.updated": entry(["doc_updated"], schema("document.updated").extend({
    documentKey: documentKeySchema, revision: z.int().positive(),
  })),
};
export type PublicEventName = keyof typeof eventCatalog;
export const publicEventNames = Object.keys(eventCatalog) as PublicEventName[];
export const publicEventSchema = z.union(Object.values(eventCatalog).map(e => e.schema));
export type PublicEvent = z.infer<typeof publicEventSchema>;

export function projectEvents(row: PluginEventRow, lookup: EventLookup): PublicEvent[] {
  return Object.values(eventCatalog).map(e => e.project(row, lookup)).filter(e => e !== null);
}
