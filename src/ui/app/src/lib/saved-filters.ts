/**
 * SAVED FILTERS — a page's address kept under a name, reopened from the command palette.
 *
 * The address is the one the page already writes (lib/session-url.ts): the view, the filter
 * dimensions, the search and whether finished work shows, in `withShellState`'s own order. The
 * workspace is not in it: the list is a workspace setting (`filters.saved`, src/core/
 * saved-filters.ts), so the workspace holding it is the one it opens in. Nor are the milestone
 * focus, the run or an open ticket: a saved filter is a way of looking at the work, not a place
 * in it.
 *
 * Every operation here is pure over a list and answers the new list or the sentence that says
 * why not, so the palette only has to write what it is handed.
 */
import {
  MAX_SAVED_FILTERS,
  sameSavedFilterName,
  savedFilterAddressProblem,
  savedFilterName,
  savedFilterNameProblem,
  type SavedFilter,
} from "../../../../core/saved-filters";
import type { FilterState } from "./filters";
import type { SettingExpectOp, SettingOp } from "./settings";
import { readShellUrl, withShellState } from "./session-url";
import type { ViewName } from "./session";

export type { SavedFilter };

/** The workspace setting that holds the list. */
export const SAVED_FILTERS_KEY = "filters.saved";

/** Any absolute base: only the query string the page would write is kept. */
const BASE = "http://staple.invalid/";

/** The address of a view with these filters: `?view=tasks&status=in_review&q=login`. */
export function pageAddress(view: ViewName, filters: FilterState): string {
  return new URL(withShellState(BASE, { ws: "", view, filters, focus: null, run: null })).search;
}

/** What a saved address opens: its view and its filters, or null when it names no view this build has. */
export function readPageAddress(address: string): { view: ViewName; filters: FilterState } | null {
  const read = readShellUrl(address);
  return read ? { view: read.view, filters: read.filters } : null;
}

/**
 * The saved filters a setting value holds, in its order. Lenient on purpose: an entry this build
 * cannot read is left out of the palette rather than breaking it, and the store's validator is
 * what keeps a bad one from being written in the first place.
 */
export function savedFiltersOf(value: unknown): SavedFilter[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is SavedFilter =>
      typeof entry === "object" && entry !== null && typeof entry.name === "string" && typeof entry.address === "string",
  );
}

export type SavedFilterChange = { ok: true; list: SavedFilter[] } | { ok: false; problem: string };

function find(list: readonly SavedFilter[], name: string): SavedFilter | undefined {
  return list.find((entry) => sameSavedFilterName(entry.name, name));
}

/** Add `address` under `name`. A name already in the list is refused, whatever its case. */
export function saveFilter(list: readonly SavedFilter[], name: string, address: string): SavedFilterChange {
  const clean = savedFilterName(name);
  const nameProblem = savedFilterNameProblem(clean);
  if (nameProblem) return { ok: false, problem: nameProblem };
  const taken = find(list, clean);
  if (taken) return { ok: false, problem: `“${taken.name}” is already a saved filter. Choose another name, or delete that one first.` };
  if (list.length >= MAX_SAVED_FILTERS) return { ok: false, problem: `A workspace keeps at most ${MAX_SAVED_FILTERS} saved filters. Delete one first.` };
  const addressProblem = savedFilterAddressProblem(address);
  if (addressProblem) return { ok: false, problem: addressProblem };
  return { ok: true, list: [...list, { name: clean, address }] };
}

/** Rename `from` to `to`, in place. Only a change of case keeps a name another filter does not hold. */
export function renameFilter(list: readonly SavedFilter[], from: string, to: string): SavedFilterChange {
  const current = find(list, from);
  if (!current) return { ok: false, problem: `There is no saved filter named “${savedFilterName(from)}”.` };
  const clean = savedFilterName(to);
  const nameProblem = savedFilterNameProblem(clean);
  if (nameProblem) return { ok: false, problem: nameProblem };
  const taken = find(list, clean);
  if (taken && taken !== current) return { ok: false, problem: `“${taken.name}” is already a saved filter. Choose another name.` };
  return { ok: true, list: list.map((entry) => (entry === current ? { ...entry, name: clean } : entry)) };
}

/** Remove `name`. */
export function deleteFilter(list: readonly SavedFilter[], name: string): SavedFilterChange {
  const current = find(list, name);
  if (!current) return { ok: false, problem: `There is no saved filter named “${savedFilterName(name)}”.` };
  return { ok: true, list: list.filter((entry) => entry !== current) };
}

/**
 * The settings batch that replaces the list: first `expect` the value it was read as, then
 * `set` the new one. The store refuses the batch (`conflict`) when another device changed the
 * list in between, so a save, rename or delete never silently undoes somebody else's.
 */
export function savedFiltersOps(read: unknown, next: readonly SavedFilter[]): [SettingExpectOp, SettingOp] {
  return [
    { op: "expect", key: SAVED_FILTERS_KEY, value: read },
    { op: "set", key: SAVED_FILTERS_KEY, value: next },
  ];
}
