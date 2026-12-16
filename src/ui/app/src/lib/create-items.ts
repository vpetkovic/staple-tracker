/**
 * WHAT A PERSON CAN START — the create menu's four items (unified workflow), in order, each with
 * the line that says when to use it and its key. Read by the top bar's split button
 * (`components/nav/CreateMenu.tsx`) and the palette's Create commands, so the two never disagree.
 */
import { MILESTONE_KIND } from "../detail/plain-actions";
import type { CreateIssueRequest } from "./shell-events";

export type CreateItemId = "task" | "epic" | "idea" | "milestone";

export interface CreateItem {
  id: CreateItemId;
  label: string;
  hint: string;
  /** The key that does the same from anywhere but a field, or null. */
  key: string | null;
  request: CreateIssueRequest;
}

/** The menu's four items, in order, and what each asks the create mount for. */
export const CREATE_ITEMS: readonly CreateItem[] = [
  { id: "task", label: "New task", hint: "One piece of work", key: "C", request: {} },
  { id: "epic", label: "New epic", hint: "A feature you start now. No plan needed", key: "E", request: { kind: "epic" } },
  { id: "idea", label: "New idea", hint: "A feature to think through first", key: "I", request: { idea: true } },
  { id: "milestone", label: "New milestone", hint: "A date, work from anywhere, and what must be true", key: null, request: { kind: MILESTONE_KIND } },
];

/**
 * The items this page offers: every one, except New idea where the page's one workspace has
 * planning off (its plan tools refuse an idea). All workspaces offers it, and the capture asks where.
 */
export function createItemsFor(scope: { ideas: boolean }): readonly CreateItem[] {
  return scope.ideas ? CREATE_ITEMS : CREATE_ITEMS.filter((item) => item.id !== "idea");
}
