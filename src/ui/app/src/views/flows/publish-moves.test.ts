/** What each way of moving tickets asks before a version can be published. */
import { expect, it } from "vitest";
import type { MovableTicket } from "../../../../../core/flow-moves";
import { NOTHING_PICKED, pickOf, planMoves, unplacedOf, type Picked } from "./publish-moves";

const at = (ref: string, stage: string | null, to: string | null, stageName: string | null = stage): MovableTicket => ({
  ref, title: ref, status: "in_progress", heldBy: null, round: 1, stateVersion: 3, to,
  from: stage === null ? null : { flowId: "f", name: "Flow", versionId: "v1", number: 1, stage, stageName },
});
/** One that keeps its stage, two whose stage is gone, one begun before any flow applied. */
const TICKETS = [at("A-1", "build", "build"), at("A-2", "checks", null, "Checks"), at("A-3", "checks", null, "Checks"), at("A-4", null, null)];
const plan = (choice: "all" | "choose" | "none", picked: Partial<Picked> = {}) => {
  const { moves, noVersion, noStage } = planMoves(TICKETS, choice, { ...NOTHING_PICKED, ...picked });
  return [moves.map(({ ref, stage }) => (stage ? `${ref} ${stage}` : ref)), noVersion, noStage];
};

it("moves all of them, once each with no stage to keep has one", () => {
  expect(plan("all")).toEqual([["A-1", "A-2", "A-3", "A-4"], 0, 3]);
  expect(plan("all", { stages: { "A-2": "build", "A-3": "build" } })).toEqual([["A-1", "A-2 build", "A-3 build", "A-4"], 0, 1]);
  // Whatever was said of a ticket on its own does not count here.
  expect(plan("all", { versions: { "A-1": "stay" }, stages: { "A-2": "build", "A-3": "build", "A-4": "build" } })).toEqual([["A-1", "A-2 build", "A-3 build", "A-4 build"], 0, 0]);
});

it("moves none, and asks nothing", () => {
  expect(plan("none", { versions: { "A-1": "move" } })).toEqual([[], 0, 0]);
});

it("takes them one at a time: those that keep their stage go, and the others wait for an answer", () => {
  expect(TICKETS.map((ticket) => pickOf(ticket, NOTHING_PICKED))).toEqual(["move", null, null, null]);
  expect(plan("choose")).toEqual([["A-1"], 3, 0]);
  expect(plan("choose", { versions: { "A-1": "stay", "A-2": "move", "A-3": "stay" } })).toEqual([["A-2"], 1, 1]);
  // A stage said for all of them is an answer, until the ticket is said to stay.
  expect(plan("choose", { versions: { "A-3": "stay" }, stages: { "A-2": "review", "A-3": "review" } })).toEqual([["A-1", "A-2 review"], 1, 0]);
});

it("never names a stage for a ticket that keeps its own, and sends the version of it that was read", () => {
  expect(planMoves(TICKETS, "all", { versions: {}, stages: { "A-1": "review", "A-2": "build" } }).moves.slice(0, 2)).toEqual([{ ref: "A-1", stateVersion: 3 }, { ref: "A-2", stateVersion: 3, stage: "build" }]);
});

it("asks once for each reason a ticket has no stage to keep", () => {
  expect(unplacedOf(TICKETS)).toEqual([{ key: "f/checks", stage: "Checks", refs: ["A-2", "A-3"] }, { key: "", stage: null, refs: ["A-4"] }]);
  expect(unplacedOf([TICKETS[0]!])).toEqual([]);
});
