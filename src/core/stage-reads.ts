/**
 * What judging a stage reads of the tickets at it (`stage-gates.ts`), and what the attention list says
 * of them: each kind of it once for all of the tickets, and not before something asks. One ticket is a
 * list of one, so there is one way to read it however many are judged.
 *
 * It is what the tables held as it was read. Nothing written since is in it.
 */
import { coordinationFlowGatesOf, type CoordinationFlowGateBlock } from "./coordination/flow-gates.js";
import { ticketsCriteriaMarks } from "./criterion-marks.js";
import { stmt } from "./db.js";
import { reviewRecordsOf } from "./flow-evidence.js";
import { stageHistories, versionsOfFlows, type FlowVersion } from "./flow-records.js";
import type { Flow } from "./flows/model.js";
import type { WorkspaceStore } from "./store.js";
import { ticketBranches } from "./ticket-branch.js";
import { readableFlow, type FlowRow, type StageLine } from "./ticket-flow.js";
import { visibleSql } from "./visibility.js";

/** The whole row, of which this names the columns it reads. */
export type StageRow = FlowRow & { readonly flow_id: string; readonly flow_version_id: string; readonly flow_stage: string; readonly flow_round: number; readonly flow_cap_extra: number | null; readonly flow_state_version: number; readonly acceptance_criteria: string | null };

export type StageReads = ReturnType<typeof stageReads>;

const once = <T>(load: () => T): (() => T) => {
  let held: { readonly value: T } | undefined;
  return () => (held ??= { value: load() }).value;
};

export function stageReads(store: WorkspaceStore, rows: readonly StageRow[]) {
  const { db } = store;
  const ids = rows.map(({ id }) => id);
  const versions = once(() => versionsOfFlows(db, [...new Set(rows.map((row) => row.flow_id))]));
  const parsed = new Map<string, Flow | null>();
  const histories = once(() => stageHistories(db, ids));
  const records = once(() => reviewRecordsOf(db, ids));
  const links = once(() => store.externalLinks().pullRequests(ids));
  const heads = once(() => store.externalLinks().resources([...links().values()].flat().map(({ resourceId }) => resourceId)));
  const criteria = once(() => ticketsCriteriaMarks(store, rows.map(({ id, acceptance_criteria }) => ({ id, criteria: acceptance_criteria === null ? [] : JSON.parse(acceptance_criteria) as string[] }))));
  const branches = once(() => ticketBranches(store, ids));
  const coordination = once(() => coordinationFlowGatesOf(store, rows.map(({ id, identifier }) => ({ id, ref: identifier }))));
  const blockers = once(() => {
    const held = stmt(db, `SELECT r.blocked_id AS id, b.identifier FROM relations r JOIN issues b ON b.id = r.blocker_id
        WHERE r.type = 'blocks' AND r.blocked_id IN (SELECT value FROM json_each(?)) AND ${visibleSql(db, "b")}`)
      .all(JSON.stringify(ids)) as Array<{ id: string; identifier: string }>;
    return new Set(held.map(({ id, identifier }) => `${id} ${identifier}`));
  });
  const version = (flowId: string, versionId: string): FlowVersion | undefined => {
    // A line of a ticket's history can be of a flow it has since left.
    if (!versions().has(flowId)) versions().set(flowId, versionsOfFlows(db, [flowId]).get(flowId) ?? []);
    return versions().get(flowId)!.find((each) => each.versionId === versionId);
  };
  return {
    version,
    /** Null where this device does not hold the version or cannot read it. */
    flow: (flowId: string, versionId: string): Flow | null => {
      const key = `${flowId}/${versionId}`;
      if (!parsed.has(key)) parsed.set(key, readableFlow(version(flowId, versionId)?.stored ?? ""));
      return parsed.get(key)!;
    },
    history: (id: string): readonly StageLine[] => histories().get(id) ?? [],
    records: (id: string) => records()(id),
    pullRequests: (id: string) => links().get(id) ?? [],
    pullRequestHead: (resourceId: string) => heads().get(resourceId)?.pullRequest,
    mergeCommit: (resourceId: string): string | null => heads().get(resourceId)?.mergeCommit ?? null,
    criteria: (id: string) => criteria().get(id)!,
    branch: (id: string): string | null => branches().get(id)?.name ?? null,
    isBlockedBy: (id: string, identifier: string): boolean => blockers().has(`${id} ${identifier}`),
    coordination: (id: string, block: CoordinationFlowGateBlock) => coordination()(id, block),
  };
}
