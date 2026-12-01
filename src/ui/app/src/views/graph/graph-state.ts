/**
 * WHY THE GRAPH IS EMPTY, decided once from what the canvas took off.
 *
 *   content   something is drawn.
 *   filtered  the filters took every node off: the filter explanation says which.
 *   done      only finished work is left, and "hide done" took it off. No filter is on, so the
 *             filter explanation would describe a narrowing that is not there.
 *   empty     nothing depends on anything.
 */
export type GraphState = "empty" | "done" | "filtered" | "content";

export function graphState(input: {
  /** Nodes on the canvas. */
  drawn: number;
  /** The canvas's nodes before anything was hidden, by id. */
  candidates: readonly string[];
  /** Taken off by the filters. */
  hiddenByFilter: ReadonlySet<string>;
  /** Taken off as finished work (empty unless done work is hidden). */
  hiddenAsDone: ReadonlySet<string>;
}): GraphState {
  if (input.drawn > 0) return "content";
  if (input.candidates.some((id) => input.hiddenByFilter.has(id))) return "filtered";
  if (input.candidates.some((id) => input.hiddenAsDone.has(id))) return "done";
  return "empty";
}
