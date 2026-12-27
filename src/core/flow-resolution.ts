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
 * (`instructions.ts`). Only a published version answers. A place that names a flow without one,
 * which two devices working apart can leave, is passed over and reported as `ignored`. An idea, a milestone and a horizon hold work and are not work, so
 * they follow no flow; a flow set on a milestone is for the tickets in it. A voided ticket follows
 * none either, and a flow set on something voided reaches nobody.
 *
 * Resolving writes nothing, and in a workspace with no flow costs two reads.
 */
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "./db.js";
import { flowNameIn, flowVersions, isRetired, listFlows, readFlowRow } from "./flow-records.js";
import { STAPLE_DEFAULT_FLOW, STAPLE_DEFAULT_FLOW_ID } from "./flows/staple-default.js";
import { serializeFlow } from "./flows/stored-form.js";
import { flowVersionId } from "./flows/version-id.js";
import { instructionSources } from "./instructions.js";
import { MILESTONE_KIND } from "./milestones.js";
import { IDEA_KIND } from "./plan.js";
import { FLOWS_BY_KIND, FLOWS_DEFAULT, settingMetaKey } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, type PersonDecision } from "./types.js";
import { visibleSql } from "./visibility.js";

/** The kinds that hold work and are not work. */
export const FLOWLESS_KINDS: readonly string[] = [IDEA_KIND, MILESTONE_KIND];

export interface FlowSource {
  readonly kind: "ticket" | "parent" | "milestone" | "kind" | "workspace" | "built-in";
  /** The issue's identifier, or the task type's id. Null for the workspace and Staple's own. */
  readonly ref: string | null;
}

export interface PublishedFlow {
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

/** A place that names a flow no ticket can be given. */
export interface IgnoredFlow {
  readonly flowId: string;
  readonly name: string | null;
  readonly source: FlowSource;
  /** `removed`: or its issue is gone or voided. `missing`: this device does not hold it, or not its version in effect. */
  readonly reason: "removed" | "unpublished" | "missing";
}

export interface FlowResolution {
  /** Null for an issue that follows no flow. */
  readonly flow: ResolvedFlow | null;
  /** The flows a nearer one hides, nearest first. Staple's own, which is always beneath them, is not listed. */
  readonly shadowed: readonly Omit<ResolvedFlow, "stored">[];
  /** The nearer and farther places that name a flow without a version to give. */
  readonly ignored: readonly IgnoredFlow[];
}

/** Where a person says a flow applies; null is nowhere. */
export type FlowTarget = { readonly kind: "issue" | "kind"; readonly id: string } | { readonly kind: "workspace" } | null;

/** A publish that has not happened: the version, and the one place the flow would then apply, where that is said too. */
export interface FlowTrial {
  readonly flow: PublishedFlow;
  readonly target?: FlowTarget;
}

const builtInStored = serializeFlow(STAPLE_DEFAULT_FLOW);
export const BUILT_IN_FLOW: PublishedFlow = {
  flowId: STAPLE_DEFAULT_FLOW_ID, name: STAPLE_DEFAULT_FLOW.name, versionId: flowVersionId(builtInStored), number: 1, stored: builtInStored,
};

/** `trial`: the answer after a publish, before it. */
export function resolveFlow(store: WorkspaceStore, issueId: string, trial?: FlowTrial): FlowResolution {
  const { db } = store;
  const issue = stmt(db, `SELECT kind, ${visibleSql(db)} AS shown FROM issues WHERE id = ?`).get(issueId) as { kind: string; shown: number } | undefined;
  if (!issue) throw new StapleError("not_found", `No issue "${issueId}".`);
  if (issue.shown !== 1 || FLOWLESS_KINDS.includes(issue.kind)) return { flow: null, shadowed: [], ignored: [] };

  const found: ResolvedFlow[] = [];
  const ignored: IgnoredFlow[] = [];
  if (stmt(db, "SELECT 1 FROM flows UNION ALL SELECT 1 FROM meta WHERE key IN (?, ?) LIMIT 1").get(settingMetaKey(FLOWS_DEFAULT), settingMetaKey(FLOWS_BY_KIND))) {
    for (const { flowId, source } of flowPlaces(store, issueId, issue.kind, trial)) {
      if (found.some((nearer) => nearer.flowId === flowId)) continue;
      const { flow, name, reason }: FlowToFollow = flowId === trial?.flow.flowId ? { flow: trial.flow } : flowToFollow(db, flowId);
      if (flow) found.push({ ...flow, source });
      else ignored.push({ flowId, name, source, reason });
    }
  }
  const [flow = { ...BUILT_IN_FLOW, source: { kind: "built-in" as const, ref: null } }, ...rest] = found;
  return { flow, shadowed: rest.map(({ stored: _, ...shadowed }) => shadowed), ignored };
}

/** Every flow set on something the ticket is in, published or not, nearest first. */
function flowPlaces(store: WorkspaceStore, issueId: string, kind: string, trial?: FlowTrial): Array<{ flowId: string; source: FlowSource }> {
  const sources = instructionSources(store.db, issueId);
  const held = stmt(store.db, `SELECT id, json_extract(scope, '$.id') AS issue_id FROM flows
      WHERE json_extract(scope, '$.kind') = 'issue' AND json_extract(scope, '$.id') IN (SELECT value FROM json_each(?))
      ORDER BY created_at, id`)
    .all(JSON.stringify(sources.map(({ row }) => row.id))) as Array<{ id: string; issue_id: string }>;
  const at = trial?.target;
  const scoped = at === undefined ? held
    : [...(at?.kind === "issue" ? [{ id: trial!.flow.flowId, issue_id: at.id }] : []), ...held.filter(({ id }) => id !== trial!.flow.flowId)];
  const pointers = at === undefined ? flowPointers(store) : pointersAt(flowPointers(store), trial!.flow.flowId, at);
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

type FlowToFollow = { flow: PublishedFlow; name?: undefined; reason?: undefined } | { flow: null; name: string | null; reason: IgnoredFlow["reason"] };

/** The version of a flow in effect, or why it has none to give. */
function flowToFollow(db: DatabaseSync, flowId: string): FlowToFollow {
  if (flowId === STAPLE_DEFAULT_FLOW_ID) return { flow: BUILT_IN_FLOW };
  const held = readFlowRow(db, "flow", flowId);
  if (!held) return { flow: null, name: null, reason: "missing" };
  const head = flowVersions(db, flowId).find((version) => version.versionId === held.headVersionId);
  const name = flowNameIn(head?.stored ?? held.draft?.stored);
  if (isRetired(db, held)) return { flow: null, name, reason: "removed" };
  if (!head) return { flow: null, name, reason: held.headVersionId === null ? "unpublished" : "missing" };
  return { flow: { flowId, name, versionId: head.versionId, number: head.number, stored: head.stored } };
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

/** The settings once the flow applies at `target` and nowhere else. */
export function pointersAt({ workspace, byKind }: FlowPointers, flowId: string, target: FlowTarget): FlowPointers {
  const kinds = Object.fromEntries(Object.entries(byKind).filter(([, pointed]) => pointed !== flowId));
  return {
    workspace: target?.kind === "workspace" ? flowId : workspace === flowId ? STAPLE_DEFAULT_FLOW_ID : workspace,
    byKind: target?.kind === "kind" ? { ...kinds, [target.id]: flowId } : kinds,
  };
}

/** Refuse a flow setting that names a task type that is not there, or a flow with nothing to follow. An entry it already held is let be. */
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

/** A flow is put somewhere once it has a version to give there: a draft would take the place of one that works. */
export function assertFlowToFollow(db: DatabaseSync, flowId: string): void {
  const { flow, name, reason } = flowToFollow(db, flowId);
  if (flow) return;
  throw new StapleError("validation", {
    removed: `${name ?? flowId} was removed, or the ticket it was set on is gone.`,
    unpublished: `${name ?? flowId} has no published version for a ticket to follow. Publish it first, and say where it applies as you do.`,
    missing: `No flow has the id "${flowId}" here. \`staple flow list\` prints the ids.`,
  }[reason], { flowId, reason });
}

/** A flow as a setting names it. `reason`: it has no version to give, so the tickets it is set for follow the next flow. */
export interface FlowChoice {
  readonly flowId: string;
  readonly name: string | null;
  readonly reason: IgnoredFlow["reason"] | null;
}

/** What `flows.default` and `flows.byKind` can say: every flow with a version to follow, Staple's own first, and any they name without one. */
export function flowChoices(store: WorkspaceStore): FlowChoice[] {
  const { workspace, byKind } = flowPointers(store);
  const pointed = new Set([workspace, ...Object.values(byKind)]);
  return [...new Set([STAPLE_DEFAULT_FLOW_ID, ...listFlows(store.db).map(({ id }) => id), ...pointed])]
    .map((flowId): FlowChoice => {
      const { flow, name = null, reason = null } = flowToFollow(store.db, flowId);
      return { flowId, name: flow?.name ?? name, reason };
    })
    .filter(({ flowId, reason }) => reason === null || pointed.has(flowId));
}

export function writeFlowsByKind(store: WorkspaceStore, byKind: Readonly<Record<string, string>>, actor: string | null | undefined, person: PersonDecision | null | undefined): void {
  if (Object.keys(byKind).length > 0) store.setSetting(FLOWS_BY_KIND, byKind, actor, person);
  else store.resetSetting(FLOWS_BY_KIND, actor, person);
}
