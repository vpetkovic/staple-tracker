/**
 * Where a ticket is in its flow, for its row in a list: the Flows page's own reading of it, without what
 * a row does not say. `flows.rowCue` says which rows wear one: the tickets on a flow the workspace made,
 * every active ticket, or none. A ticket that is finished, or never started, has none in any case.
 *
 * It costs a list the same few statements however many tickets there are, one beside the workspace's
 * statuses where none is on a flow, and none where no row wears one (`test/flow-rows.test.ts`).
 */
import { stmt } from "./db.js";
import { flowReads, rowsOf, ticketsOf, type FlowTicket, type FlowTicketRow, type FlowTrail } from "./flow-tickets.js";
import type { StageBlock } from "./flows/model.js";
import { STAPLE_DEFAULT_FLOW, STAPLE_DEFAULT_FLOW_ID } from "./flows/staple-default.js";
import { serializeFlow } from "./flows/stored-form.js";
import { stageRole } from "./flows/validate.js";
import { FLOWS_ROW_CUE, type FLOW_ROW_CUES } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { visibleSql } from "./visibility.js";

export type FlowRowCue = (typeof FLOW_ROW_CUES)[number];

/** What a cue draws of a ticket. */
export type FlowPlace = Pick<FlowTicket, "state" | "stage" | "place" | "round" | "cap" | "version" | "newer" | "heldBy" | "waitsOn">;

export interface RowFlow extends FlowPlace {
  readonly id: string;
  /** Null while this device does not hold the ticket's version. */
  readonly name: string | null;
  /** The names of the stages where work is done, in order: a cue is as wide as the widest, whichever it is at. */
  readonly stages: readonly string[];
}

const flowRowCue = (store: WorkspaceStore): FlowRowCue => store.getSetting(FLOWS_ROW_CUE) as FlowRowCue;

const workedStages = (stages: readonly StageBlock[]): StageBlock[] => stages.filter((stage) => stageRole(stage) === undefined);

/** By ticket id. One that wears no cue is not in it. `asked` in place of what the workspace's setting says. */
export function rowFlows(store: WorkspaceStore, asked?: FlowRowCue): ReadonlyMap<string, RowFlow> {
  // The setting is read with the rows, so the settings are looked at once for both.
  return store.readScope(() => {
    const shown = asked ?? flowRowCue(store);
    if (shown === "never") return new Map();
    const rows = rowsOf(store, {});
    const flows = flowReads(store, rows);
    const versions = new Map(rows.map((row) => [row.id, flows.get(row.flow_id)!.version(row.flow_version_id)?.flow ?? null]));
    const made = ticketsOf(store, rows, flows).map((ticket) => {
      const flow = versions.get(ticket.id);
      return [ticket.id, rowFlow(ticket, flow?.name ?? null, flow?.stages ?? [])] as const;
    });
    const staples = shown === "every" ? onStaplesFlow(store).map((ticket) => [ticket.id, rowFlow(ticket, STAPLE_DEFAULT_FLOW.name, STAPLE_DEFAULT_FLOW.stages)] as const) : [];
    return new Map([...made, ...staples]);
  });
}

const rowFlow = ({ flowId, state, stage, place, round, cap, version, newer, heldBy, waitsOn }: FlowTicket, name: string | null, stages: readonly StageBlock[]): RowFlow =>
  ({ id: flowId, name, stages: workedStages(stages).map((each) => each.name), state, stage, place, round, cap, version, newer, heldBy, waitsOn });

// ------------------------------------------------------------------------ Staple's own flow

/**
 * The tickets being worked by today's protocol. No flow state is written for them, so where each one is
 * is read off its status: being worked, or in review. One with tickets under it is worked through them.
 */
function onStaplesFlow(store: WorkspaceStore, only: string | null = null): FlowTicket[] {
  const working = store.openStatusOrder().filter((status) => stapleStage(store, status) !== null);
  const rows = stmt(store.db, `SELECT * FROM issues WHERE flow_id IS NULL AND ($only IS NULL OR id = $only) AND status IN (SELECT value FROM json_each($working))
      AND ${visibleSql(store.db)} AND NOT EXISTS (SELECT 1 FROM issues child WHERE child.parent_id = issues.id AND ${visibleSql(store.db, "child")}) ORDER BY created_at, rowid`)
    .all({ $working: JSON.stringify(working), $only: only }) as unknown as FlowTicketRow[];
  return rows.flatMap((row) => stapleTicket(store, row) ?? []);
}

function stapleStage(store: WorkspaceStore, status: string): StageBlock | null {
  const category = store.categoryOf(status);
  const id = category === "active" ? "work" : category === "review" ? "in-review" : null;
  return STAPLE_DEFAULT_FLOW.stages.find((stage) => stage.id === id) ?? null;
}

function stapleTicket(store: WorkspaceStore, row: FlowTicketRow): FlowTicket | null {
  const stage = stapleStage(store, row.status);
  if (!stage) return null;
  const { id, name, kind } = stage;
  const stages = workedStages(STAPLE_DEFAULT_FLOW.stages);
  return {
    id: row.id, ref: row.identifier, title: row.title, status: row.status, state: row.checkout_agent === null ? "waiting" : "working",
    flowId: STAPLE_DEFAULT_FLOW_ID, version: { id: "", number: null }, newer: null, stage: { id, name, kind }, place: { index: stages.indexOf(stage) + 1, count: stages.length },
    round: 1, cap: null, blockedAtCap: false, heldBy: row.checkout_agent, waitsOn: null, unblock: null, since: null, finishedAt: null, cancelled: false, stateVersion: 0,
  };
}

/** What a cue on a ticket that follows Staple's own flow opens: where it is, and no history, since none is kept. Null where no such row wears one. */
export function stapleTrail(store: WorkspaceStore, ref: string, shown: FlowRowCue = flowRowCue(store)): FlowTrail | null {
  if (shown !== "every") return null;
  const [ticket] = onStaplesFlow(store, store.getIssue(ref).id);
  return !ticket ? null : {
    ticket, flow: { id: STAPLE_DEFAULT_FLOW_ID, name: STAPLE_DEFAULT_FLOW.name, stored: serializeFlow(STAPLE_DEFAULT_FLOW) },
    steps: [], gates: null, told: null, decisions: [], roundsSpent: false, move: null,
  };
}
