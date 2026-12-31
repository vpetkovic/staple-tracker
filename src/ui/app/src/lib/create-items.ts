import { MILESTONE_KIND } from "../detail/plain-actions";
import type { CreateIssueRequest } from "./shell-events";

export type CreateItemId = "task" | "epic" | "idea" | "milestone" | "page";

interface IssueCreateItem {
  id: Exclude<CreateItemId, "page">;
  label: string;
  hint: string;
  /** The key that does the same from anywhere but a field, or null. */
  key: string | null;
  request: CreateIssueRequest;
}

/** Shared by the create menu and the command palette. Pages has its own palette group. */
export const CREATE_ITEMS: readonly IssueCreateItem[] = [
  { id: "task", label: "New task", hint: "One piece of work", key: "C", request: {} },
  { id: "epic", label: "New epic", hint: "A feature you start now. No plan needed", key: "E", request: { kind: "epic" } },
  { id: "idea", label: "New idea", hint: "A feature to think through first", key: "I", request: { idea: true } },
  { id: "milestone", label: "New milestone", hint: "A date, work from anywhere, and what must be true", key: null, request: { kind: MILESTONE_KIND } },
];

const PAGE_ITEM = { id: "page", label: "New page", hint: "A living document for this workspace", key: null } as const;

export function issueItemsFor(ideas: boolean) {
  return ideas ? CREATE_ITEMS : CREATE_ITEMS.filter(item => item.id !== "idea");
}

export interface CreateScope {
  ideas: boolean;
  pages: boolean;
  unified: boolean;
}

export function createItemsFor({ ideas, pages, unified }: CreateScope) {
  const items = unified ? issueItemsFor(ideas) : CREATE_ITEMS.filter(item => item.id === "task");
  return pages ? [...items, PAGE_ITEM] : items;
}
