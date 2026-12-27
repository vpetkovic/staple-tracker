/**
 * Which tickets go with a published version, and what a person still has to say before they can. A ticket
 * keeps its stage where the new version has it. One whose stage is gone has none to keep, and neither has
 * one begun before any flow applied: a person names its stage, and nothing is guessed.
 */
import type { MovableTicket, MoveRequest } from "../../../../../core/flow-moves";

export type MoveChoice = "all" | "choose" | "none";
export type Pick = "move" | "stay";
/** What was picked, by ticket: whether it goes, and to which stage where it has none to keep. */
export interface Picked {
  readonly versions: Readonly<Record<string, Pick>>;
  readonly stages: Readonly<Record<string, string>>;
}
export const NOTHING_PICKED: Picked = { versions: {}, stages: {} };

/** Whether a ticket goes, chosen one at a time. One with a stage to go to does until it is said to stay; the others wait to be asked. */
export const pickOf = ({ ref, to }: MovableTicket, { versions, stages }: Picked): Pick | null => versions[ref] ?? (to !== null || stages[ref] ? "move" : null);

export interface MovePlan {
  readonly moves: readonly MoveRequest[];
  /** Tickets nobody said the version of, and those that go with no stage to go to. */
  readonly noVersion: number;
  readonly noStage: number;
}

export function planMoves(tickets: readonly MovableTicket[], choice: MoveChoice, picked: Picked): MovePlan {
  const going = (ticket: MovableTicket) => (choice === "none" ? "stay" : choice === "all" ? "move" : pickOf(ticket, picked));
  const moving = tickets.filter((ticket) => going(ticket) === "move");
  const stageOf = ({ ref, to }: MovableTicket) => (to === null ? picked.stages[ref] : undefined);
  return {
    moves: moving.map((ticket) => ({ ref: ticket.ref, stateVersion: ticket.stateVersion, ...(stageOf(ticket) ? { stage: stageOf(ticket)! } : {}) })),
    noVersion: tickets.filter((ticket) => going(ticket) === null).length,
    noStage: moving.filter((ticket) => ticket.to === null && !stageOf(ticket)).length,
  };
}

/** Tickets with no stage to keep for one reason: the stage they are at is gone, or (null) they are on no flow. One answer does for all of them. */
export interface Unplaced {
  readonly key: string;
  readonly stage: string | null;
  readonly refs: readonly string[];
}

export function unplacedOf(tickets: readonly MovableTicket[]): Unplaced[] {
  const groups = new Map<string, { stage: string | null; refs: string[] }>();
  for (const { ref, from, to } of tickets) {
    if (to !== null) continue;
    const key = from ? `${from.flowId}/${from.stage}` : "";
    const group = groups.get(key) ?? { stage: from && (from.stageName ?? from.stage), refs: [] };
    group.refs.push(ref);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({ key, ...group }));
}
