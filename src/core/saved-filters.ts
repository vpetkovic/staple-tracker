/**
 * Saved filters: a page's address kept under a name, so a person reopens it from the command
 * palette. One registered workspace setting, `filters.saved`, holds the whole list, so every
 * browser and device of the workspace sees the same names. Pure: no database, no DOM.
 *
 * The address is the query string the web UI already writes for the page (`?view=tasks&
 * status=in_review&q=login`): the view, the filters, the search and whether finished work
 * shows. This module checks only that it is one, and that it names a view; what each
 * parameter means is the web UI's (src/ui/app/src/lib/session-url.ts).
 */

/** How many filters a workspace keeps: the palette lists every one. */
export const MAX_SAVED_FILTERS = 50;
/** The longest name, in characters. */
export const MAX_SAVED_FILTER_NAME = 80;
/** The longest address, in characters. */
export const MAX_SAVED_FILTER_ADDRESS = 2000;

export interface SavedFilter {
  name: string;
  address: string;
}

const CONTROL = /[\x00-\x1f\x7f\u2028\u2029]/;
/** Something a reader can see: a name of only zero-width or format characters is not a name. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * Parameters a page's address carries that are not a way of looking at the work: the
 * workspace (the list belongs to one), the open ticket, the settings sheet, a milestone focus,
 * a run, and the access token. A saved address never holds them.
 */
const NOT_A_FILTER = ["ws", "token", "issue", "issue-ws", "settings", "settings-ws", "focus", "run"] as const;

/** A name in the one spelling it is stored and compared in: trimmed, Unicode NFC. */
export function savedFilterName(name: string): string {
  return name.trim().normalize("NFC");
}

/** Two names are the same name when they differ only in case, padding or Unicode spelling. */
export function sameSavedFilterName(a: string, b: string): boolean {
  return savedFilterName(a).toLowerCase() === savedFilterName(b).toLowerCase();
}

/** Why a name cannot name a saved filter, or null. */
export function savedFilterNameProblem(name: string): string | null {
  const clean = savedFilterName(name);
  if (clean === "" || !VISIBLE.test(clean)) return "a saved filter needs a name";
  if (clean.length > MAX_SAVED_FILTER_NAME) return `a saved filter's name is at most ${MAX_SAVED_FILTER_NAME} characters`;
  if (CONTROL.test(clean)) return "a saved filter's name is one line with no control characters";
  if (clean !== name) return `"${clean}" is not in its one spelling (no spaces at either end, Unicode NFC)`;
  return null;
}

/** Why an address is not a page's address, or null. */
export function savedFilterAddressProblem(address: string): string | null {
  if (!address.startsWith("?")) return "an address is a query string starting with ?";
  if (address.length > MAX_SAVED_FILTER_ADDRESS) return `an address is at most ${MAX_SAVED_FILTER_ADDRESS} characters`;
  if (CONTROL.test(address)) return "an address holds no control characters";
  const params = new URLSearchParams(address);
  if (!params.get("view")) return "an address names the view it opens (view=…)";
  const extra = NOT_A_FILTER.find((key) => params.has(key));
  if (extra) return `an address keeps only the view, its filters, the search and done; it carries "${extra}"`;
  return null;
}

/**
 * Why a value is not a list of saved filters, or null: the setting's validator. Worded to
 * follow "must be", which is how the settings registry reports it.
 */
export function savedFiltersProblem(value: unknown): string | null {
  if (!Array.isArray(value)) return 'a JSON list of {"name", "address"} entries, such as [{"name":"In review","address":"?view=tasks&status=in_review"}]';
  if (value.length > MAX_SAVED_FILTERS) return `a list of at most ${MAX_SAVED_FILTERS} saved filters`;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return 'a list of {"name", "address"} objects';
    const { name, address, ...rest } = entry as Record<string, unknown>;
    if (typeof name !== "string" || typeof address !== "string") return 'a list of {"name", "address"} objects, each with a string name and a string address';
    const extra = Object.keys(rest);
    if (extra.length > 0) return `a list of {"name", "address"} objects and nothing else ("${name}" carries ${extra.map((key) => `"${key}"`).join(", ")})`;
    const nameProblem = savedFilterNameProblem(name);
    if (nameProblem !== null) return `a list of saved filters with usable names (${JSON.stringify(name)}: ${nameProblem})`;
    const addressProblem = savedFilterAddressProblem(address);
    if (addressProblem !== null) return `a list of saved filters with page addresses ("${name}": ${addressProblem})`;
    const key = name.toLowerCase();
    if (seen.has(key)) return `a list in which each name is used once ("${name}" is used twice, ignoring case)`;
    seen.add(key);
  }
  return null;
}
