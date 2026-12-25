/**
 * Which flow a ticket follows, nearest first:
 *
 *  1. `ticket`: a flow whose scope is the ticket.
 *  2. `parent`: one whose scope is an ancestor, the nearest first.
 *  3. `milestone`: one whose scope is the ticket's effective milestone.
 *  4. `kind`: the flow `flows.byKind` names for the ticket's task type.
 *  5. `workspace`: the flow `flows.default` names.
 *  6. `built-in`: Staple's default flow.
 *
 * The walk to an ancestor and a milestone is the one instruction documents take
 * (`instructions.ts`). Only a published version answers: a draft, a removed flow and a setting that
 * names either are passed over. An idea, a milestone and a horizon hold work and are not work, so
 * they follow no flow; a flow set on a milestone is for the tickets in it.
 *
 * Resolving writes nothing, and with no flow published costs two reads.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import { flowNameIn, flowVersions, readFlowRow } from "./flow-records.js";
import { STAPLE_DEFAULT_FLOW, STAPLE_DEFAULT_FLOW_ID } from "./flows/staple-default.js";
import { serializeFlow } from "./flows/stored-form.js";
import { flowVersionId } from "./flows/version-id.js";
import { instructionSources } from "./instructions.js";
import { MILESTONE_KIND } from "./milestones.js";
import { IDEA_KIND } from "./plan.js";
import { FLOWS_BY_KIND, FLOWS_DEFAULT } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, type PersonDecision } from "./types.js";

/** The kinds that hold work and are not work. */
export const FLOWLESS_KINDS: readonly string[] = [IDEA_KIND, MILESTONE_KIND];

export interface FlowSource {
  readonly kind: "ticket" | "parent" | "milestone" | "kind" | "workspace" | "built-in";
  /** The issue's identifier, or the task type's id. Null for the workspace and Staple's own. */
  readonly ref: string | null;
}

interface PublishedFlow {
  readonly flowId: string;
  readonly name: string | null;
  readonly versionId: string;
  /** The version's place among its flow's versions: to show, never to pin. */
  readonly number: number;
  readonly stored: string;
}

export interface ResolvedFlow extends PublishedFlow {
  readonly source: FlowSource;
}

export interface FlowResolution {
  /** Null for an issue that follows no flow. */
  readonly flow: ResolvedFlow | null;
  /** The flows a nearer one hides, nearest first. Staple's own, which is always beneath them, is not listed. */
  readonly shadowed: readonly Omit<ResolvedFlow, "stored">[];
}

const builtInStored = serializeFlow(STAPLE_DEFAULT_FLOW);
export const BUILT_IN_FLOW: PublishedFlow = {
  flowId: STAPLE_DEFAULT_FLOW_ID, name: STAPLE_DEFAULT_FLOW.name, versionId: flowVersionId(builtInStored), number: 1, stored: builtInStored,
};

export function resolveFlow(store: WorkspaceStore, issueId: string): FlowResolution {
  const { db } = store;
  const issue = stmt(db, "SELECT kind FROM issues WHERE id = ?").get(issueId) as { kind: string } | undefined;
  if (!issue) throw new StapleError("not_found", `No issue "${issueId}".`);
  if (FLOWLESS_KINDS.includes(issue.kind)) return { flow: null, shadowed: [] };

  const found: ResolvedFlow[] = [];
  if (stmt(db, "SELECT 1 FROM flows WHERE head_version_id IS NOT NULL AND retired_at IS NULL LIMIT 1").get()) {
    for (const { flowId, source } of flowPlaces(store, issueId, issue.kind)) {
      const flow = found.some((nearer) => nearer.flowId === flowId) ? null : publishedFlow(db, flowId);
      if (flow) found.push({ ...flow, source });
    }
  }
  const [flow = { ...BUILT_IN_FLOW, source: { kind: "built-in" as const, ref: null } }, ...rest] = found;
  return { flow, shadowed: rest.map(({ stored: _, ...shadowed }) => shadowed) };
}

/** Every flow set on something the ticket is in, published or not, nearest first. */
function flowPlaces(store: WorkspaceStore, issueId: string, kind: string): Array<{ flowId: string; source: FlowSource }> {
  const sources = instructionSources(store.db, issueId);
  const scoped = stmt(store.db, `SELECT id, json_extract(scope, '$.id') AS issue_id FROM flows
      WHERE json_extract(scope, '$.kind') = 'issue' AND json_extract(scope, '$.id') IN (SELECT value FROM json_each(?))
      ORDER BY created_at, id`)
    .all(JSON.stringify(sources.map(({ row }) => row.id))) as Array<{ id: string; issue_id: string }>;
  const pointers = flowPointers(store);
  const byKind = pointers.byKind[kind];
  return [
    // Two devices can each set a flow on one issue. The older one stands, the same on every device.
    ...sources.flatMap(({ kind: reach, row }) => scoped.filter((flow) => flow.issue_id === row.id)
      .map((flow) => ({ flowId: flow.id, source: { kind: reach === "self" ? "ticket" as const : reach, ref: row.identifier } }))),
    ...(byKind === undefined ? [] : [{ flowId: byKind, source: { kind: "kind" as const, ref: kind } }]),
    // Set to Staple's own, the workspace says nothing that is not already beneath it.
    ...(pointers.workspace === STAPLE_DEFAULT_FLOW_ID ? [] : [{ flowId: pointers.workspace, source: { kind: "workspace" as const, ref: null } }]),
  ];
}

/** The version of a flow in effect; null when it has none this device holds, or the flow was removed. */
function publishedFlow(db: DatabaseSync, flowId: string): PublishedFlow | null {
  if (flowId === STAPLE_DEFAULT_FLOW_ID) return BUILT_IN_FLOW;
  const flow = readFlowRow(db, "flow", flowId);
  if (!flow?.headVersionId || flow.retiredAt !== null) return null;
  const head = flowVersions(db, flowId).find((version) => version.versionId === flow.headVersionId);
  return head ? { flowId, name: flowNameIn(head.stored), versionId: head.versionId, number: head.number, stored: head.stored } : null;
}

// ---------------------------------------------------------------- the settings

export interface FlowPointers {
  /** `flows.default`. */
  readonly workspace: string;
  /** `flows.byKind`. */
  readonly byKind: Readonly<Record<string, string>>;
}

export function flowPointers(store: WorkspaceStore): FlowPointers {
  return { workspace: store.getSetting(FLOWS_DEFAULT) as string, byKind: store.getSetting(FLOWS_BY_KIND) as Record<string, string> };
}

/** Refuse a flow setting that names a flow or a task type that is not there. An entry it already held is let be. */
export function assertFlowPointers(store: WorkspaceStore, key: string, next: unknown): void {
  if (key === FLOWS_DEFAULT) assertFlowToFollow(store.db, next as string);
  if (key !== FLOWS_BY_KIND) return;
  const { byKind } = flowPointers(store);
  for (const [kind, flowId] of Object.entries(next as Record<string, string>)) {
    if (byKind[kind] === flowId) continue;
    assertKindFollows(store, kind);
    assertFlowToFollow(store.db, flowId);
  }
}

export function assertKindFollows(store: WorkspaceStore, kind: string): void {
  store.assertConfiguredKind(kind);
  if (FLOWLESS_KINDS.includes(kind)) throw new StapleError("validation", `A ticket of the type ${kind} holds work and follows no flow itself. Set the flow on the milestone, for the tickets in it.`, { kind });
}

function assertFlowToFollow(db: DatabaseSync, flowId: string): void {
  if (flowId === STAPLE_DEFAULT_FLOW_ID) return;
  const flow = readFlowRow(db, "flow", flowId);
  if (!flow || flow.retiredAt !== null) {
    throw new StapleError("validation", `${flow ? "That flow was removed" : "No flow has that id"}: ${flowId}. \`staple flow list\` prints the ids.`, { flowId });
  }
}

export function writeFlowsByKind(store: WorkspaceStore, byKind: Readonly<Record<string, string>>, actor: string | null | undefined, person: PersonDecision | null | undefined): void {
  if (Object.keys(byKind).length > 0) store.setSetting(FLOWS_BY_KIND, byKind, actor, person);
  else store.resetSetting(FLOWS_BY_KIND, actor, person);
}
