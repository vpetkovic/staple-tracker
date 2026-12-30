/**
 * THE ORDER OF THE NAVIGATION, one for the rail, the phone and the palette: its default, and how the
 * order a person saved for this computer (`machine.navigation`) is read, repaired and changed.
 *
 * The stored value is the views in order with one divider between the two groups:
 * `tree,plan,milestones,graph/autopilot,queue,flows`. Empty is the default. Inbox always leads and
 * the computer's pages stay at the foot, so neither is in it.
 *
 * A value is repaired as it is read, so nothing stored can take a page out of the menu:
 *
 *   an id this build does not know   is not drawn, and keeps its place in the value
 *   an id twice                      counts once, where it is first
 *   a page that is missing           goes after the page it follows by default, in that one's group
 *   anything unreadable              is the default
 *
 * What is in the value and not on screen (a page not offered now, as Graph is while it is a lens of
 * Tasks, or another version's) goes with the row above it, so a move over it and back is no move.
 */
import type { ViewName } from "./session";

/** `first` is the work a person does, `second` what agents do. */
export interface NavOrder {
  readonly first: readonly ViewName[];
  readonly second: readonly ViewName[];
}

export const DEFAULT_NAV_ORDER: NavOrder = {
  first: ["tree", "plan", "milestones", "graph", "pages"],
  second: ["autopilot", "queue", "flows"],
};

/** Where the second group starts, in the stored value and in the editor's list. */
export const NAV_DIVIDER = "/";

/** The value as a list: page ids, ids of pages this build does not know, and one `NAV_DIVIDER`. */
export type NavTokens = readonly string[];

const DEFAULT_TOKENS: NavTokens = [...DEFAULT_NAV_ORDER.first, NAV_DIVIDER, ...DEFAULT_NAV_ORDER.second];
const ORDERED: ReadonlySet<string> = new Set([...DEFAULT_NAV_ORDER.first, ...DEFAULT_NAV_ORDER.second]);

export function isOrderedView(token: string): token is ViewName {
  return ORDERED.has(token);
}

/** What a stored value may be, besides empty. The registry holds the same rule (`NAVIGATION_PATTERN`). */
const READABLE = /^[A-Za-z0-9,-]*\/[A-Za-z0-9,-]*$/;

/** The whole value, repaired: every ordered page once, one divider, unknown ids where they were. */
export function readNavTokens(value: unknown): NavTokens {
  if (typeof value !== "string" || !READABLE.test(value)) return DEFAULT_TOKENS;
  const tokens = [...new Set(value.replace(NAV_DIVIDER, `,${NAV_DIVIDER},`).split(",").filter(Boolean))];
  DEFAULT_TOKENS.forEach((token, index) => {
    // The divider is always there; the first page of a group with nobody before it leads the group.
    if (!tokens.includes(token)) tokens.splice(index === 0 ? 0 : tokens.indexOf(DEFAULT_TOKENS[index - 1]!) + 1, 0, token);
  });
  return tokens;
}

/** What is stored for a list: nothing for the default, so a later default reaches whoever uses it. */
export function writeNavTokens(tokens: NavTokens): string {
  if (tokens.join() === DEFAULT_TOKENS.join()) return "";
  // Leave the implicit Pages position out of saved orders, including when Labs hides it.
  if (tokens.indexOf("pages") === tokens.indexOf("graph") + 1) tokens = tokens.filter(token => token !== "pages");
  const divider = tokens.indexOf(NAV_DIVIDER);
  return `${tokens.slice(0, divider).join()}${NAV_DIVIDER}${tokens.slice(divider + 1).join()}`;
}

export function navOrderOf(tokens: NavTokens): NavOrder {
  const divider = tokens.indexOf(NAV_DIVIDER);
  return { first: tokens.slice(0, divider).filter(isOrderedView), second: tokens.slice(divider + 1).filter(isOrderedView) };
}

/** Do the pages stand in the default order? An id this build does not know says nothing about that. */
export function isDefaultNavOrder(value: string): boolean {
  return readNavTokens(value).filter((token) => token === NAV_DIVIDER || isOrderedView(token)).join() === DEFAULT_TOKENS.join();
}

/**
 * The value after `moved` is put where `target` stands among the editor's `rows`: after it going down
 * the list, before it going up. A row takes along what stands behind it unseen.
 */
export function moveInNav(value: string, rows: readonly string[], moved: string, target: string): string {
  if (moved === target || moved === NAV_DIVIDER || !rows.includes(moved) || !rows.includes(target)) return value;
  /** What stands before the first row, then each row with the unseen that follow it. */
  const unseenFirst: string[] = [];
  const groups: string[][] = [];
  for (const token of readNavTokens(value)) {
    if (rows.includes(token)) groups.push([token]);
    else (groups.at(-1) ?? unseenFirst).push(token);
  }
  const at = (row: string) => groups.findIndex((group) => group[0] === row);
  const [from, to] = [at(moved), at(target)];
  groups.splice(to, 0, ...groups.splice(from, 1));
  return writeNavTokens([...unseenFirst, ...groups.flat()]);
}

/** What the editor lists: the pages `offered`, and the divider. */
export function navRows(value: string, offered: (view: ViewName) => boolean): string[] {
  return readNavTokens(value).filter((token) => token === NAV_DIVIDER || (isOrderedView(token) && offered(token)));
}

/** "2 of 7, first group": where a page stands among the `rows` of the editor. */
export function navPlace(rows: readonly string[], view: string): string {
  const pages = rows.filter((row) => row !== NAV_DIVIDER);
  return `${pages.indexOf(view) + 1} of ${pages.length}, ${rows.indexOf(view) < rows.indexOf(NAV_DIVIDER) ? "first" : "second"} group`;
}
