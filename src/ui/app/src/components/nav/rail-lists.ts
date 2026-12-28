/**
 * The lists that open under a row of the full rail, as rules without a DOM: how many lines one
 * draws, what order it keeps while someone is in it, and what this browser remembers of it.
 * `RailList.tsx` draws them.
 */

/** The most lines a list draws, "n more" among them: the rail never grows past it. */
export const RAIL_LIST_LIMIT = 5;

/** Every item while they fit; from one more than that, room is left for the line that opens the rest. */
export function railListLines<T>(items: readonly T[]): { shown: readonly T[]; more: readonly T[] } {
  const end = items.length <= RAIL_LIST_LIMIT ? items.length : RAIL_LIST_LIMIT - 1;
  return { shown: items.slice(0, end), more: items.slice(end) };
}

/** `items` in the order they were last drawn in (`keys`), what is new at the end: nothing moves under a pointer or the focus. */
export function heldOrder<T>(items: readonly T[], keys: readonly string[], keyOf: (item: T) => string): readonly T[] {
  const place = (item: T) => {
    const at = keys.indexOf(keyOf(item));
    return at < 0 ? keys.length : at;
  };
  return [...items].sort((a, b) => place(a) - place(b));
}

/** Set while the live runs are open under Autopilot: they start closed. */
export const AUTOPILOT_OPEN_KEY = "staple:rail:autopilot-open:v1";

/** Set while the projects are closed under Tasks: they start open. */
export const PROJECTS_CLOSED_KEY = "staple:rail:projects-closed:v1";

/** Set while the features with work moving are closed under Features (unified workflow): they start open. */
export const FEATURES_CLOSED_KEY = "staple:rail:features-folded:v1";

/** A per-browser yes: only when this browser said so; storage that cannot be read is a no. */
export function loadRailFlag(key: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function saveRailFlag(key: string, on: boolean): void {
  try {
    if (on) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    /* A per-browser preference, best effort. */
  }
}
