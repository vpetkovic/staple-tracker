import { z } from "zod";

// Each array is a separate sync field. Missing means unchanged, [] explicitly clears it.
// Validate the whole replacement before deleting anything, including duplicate natural keys.
const text = z.string().min(1);
const rank = z.number().int().safe();
const portable = { repositoryId: text, issueId: text, identifier: text };
const added = { addedBy: text, addedAt: text };
const created = { createdBy: z.string().nullable(), createdAt: text };
export const observedBlockers = z.record(text, z.object(created));
const reference = z.object({ ...portable, ...added, streamKey: text.nullish(), rank, note: z.string().nullish() });
const stream = z.object({
  key: text, name: text, kind: z.enum(["workspace", "epic"]), repositoryId: text,
  epicIssueId: text.nullish(), epicIdentifier: text.nullish(), rank,
});
function streamList(value: unknown) {
  const rows = collection(stream, value, item => [item.key]);
  if (!rows) return;
  const targets = new Set<string>();
  for (const row of rows) {
    if (!row.name.trim() || !row.key.trim()) return;
    if (row.kind === "epic" ? !row.epicIssueId || !row.epicIdentifier : row.epicIssueId != null || row.epicIdentifier != null) return;
    targets.add(JSON.stringify([row.repositoryId, row.epicIssueId ?? null]));
  }
  if (targets.size === rows.length) return rows;
}

const checkpoint = z.object({ ...portable, ...added, criterionId: text, position: rank, criterionText: text });
const edge = z.union([
  z.object({ ...portable, ...created, id: text, type: z.enum(["blocks", "contract", "may-affect"]), scope: z.array(text).nullish() }),
  // A malformed foreign edge must never fall back to a local issue with the same UUID.
  z.object({
    issueId: text, ...created, type: z.enum(["contract", "may-affect"]),
    repositoryId: z.undefined(), id: z.undefined(), identifier: z.undefined(), scope: z.undefined(),
  }),
]);

function collection<T>(schema: z.ZodType<T>, value: unknown, key: (item: T) => string[]): T[] | undefined {
  if (!Array.isArray(value)) return;
  const parsed = schema.array().safeParse(value);
  if (!parsed.success) return;
  const keys = new Set(parsed.data.map((item) => JSON.stringify(key(item))));
  if (keys.size === parsed.data.length) return parsed.data;
}

export type TypedEdge = z.infer<typeof edge>;

export function typedEdges(owner: string, value: unknown): TypedEdge[] | undefined {
  const edges = collection(edge, value, (item) => item.repositoryId
    ? ["foreign", item.repositoryId, item.issueId]
    : ["local", item.issueId, item.type]);
  if (!edges) return;
  const ids = new Set<string>();
  for (const item of edges) {
    if (item.repositoryId === undefined) {
      if (item.issueId === owner) return;
    } else {
      if (ids.has(item.id)) return;
      ids.add(item.id);
    }
  }
  return edges;
}

export const milestoneFields = {
  refs: (value: unknown) => collection(reference, value, (item) => [item.repositoryId, item.issueId]),
  streams: streamList,
  checkpointLinks: (value: unknown) => collection(checkpoint, value, (item) => [item.criterionId, item.repositoryId, item.issueId]),
};

// The service fold, client tail fold and incremental reader must all keep the same
// last valid write. Keep the original JSON (including unknown fields) on success.
export function coordinationPayload(entity: string, owner: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (entity === "relation" && "typed" in payload && !typedEdges(owner, payload.typed)) {
    // Blocker ids, attribution and typed edges form one relation replacement.
    const { typed, blockedBy, edges, ...rest } = payload;
    return rest;
  }
  if (entity === "issue" && "source" in payload && (typeof payload.source !== "object" || Array.isArray(payload.source))) {
    const { source, ...rest } = payload;
    return rest;
  }
  if (entity === "milestone") {
    for (const [key, parse] of Object.entries(milestoneFields)) {
      if (key in payload && !parse(payload[key])) {
        const { [key]: invalid, ...rest } = payload;
        payload = rest;
      }
    }
  }
  return payload;
}
