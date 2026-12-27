/**
 * HOW MANY TICKETS WAIT ON A PERSON at a stage of a flow, by workspace and flow: read once for the page
 * (App.tsx) as the Inbox is, so the rail's mark, the phone's More sheet, the crumb's menu and the flow
 * picker cannot disagree. Outside `<App/>` nothing waits.
 */
import { createContext, useContext } from "react";

export interface FlowsWaiting {
  readonly workspaces: readonly { readonly workspace: string; readonly flows: Readonly<Record<string, number>> }[];
}

/** `undefined` until the first answer. `inScope`: how many in the page's scope, one workspace or every one. */
export const FlowsWaitingContext = createContext<(FlowsWaiting & { readonly inScope: number }) | undefined>(undefined);
export const useFlowsWaiting = () => useContext(FlowsWaitingContext);

const sum = (counts: Readonly<Record<string, number>>): number => Object.values(counts).reduce((total, count) => total + count, 0);

export const waitingByWorkspace = (read: FlowsWaiting | undefined): ReadonlyMap<string, number> | undefined =>
  read && new Map(read.workspaces.map(({ workspace, flows }) => [workspace, sum(flows)]));

/** What waits in the page's scope: one workspace's, or every one's. */
export function waitingInScope(read: FlowsWaiting | undefined, ws: string): number {
  return (read?.workspaces ?? []).filter(({ workspace }) => ws === "" || workspace === ws).reduce((total, { flows }) => total + sum(flows), 0);
}

/** "1 needs you", "3 need you"; null at none. */
export const needsYouWords = (count: number): string | null => (count === 0 ? null : `${count} ${count === 1 ? "needs" : "need"} you`);

/** What waits in the page's scope, for a mark: how many, and in words. */
export function useFlowsAttention(): { count: number; words: string | null } {
  const count = useFlowsWaiting()?.inScope ?? 0;
  return { count, words: needsYouWords(count) };
}
