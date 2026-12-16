/**
 * Whether the record page's Details panel is open: one choice per browser, kept across tabs and
 * records (DESIGN-SPEC §6.3). Until a person chooses, it is open from 1680px wide, where the
 * Overview's lists still have their width beside it, and closed below.
 *
 * Storage can refuse (private mode, blocked site data); the default answers then, and losing the
 * choice is not worth an exception (drawer.ts argues the same for the detail's mode).
 */
export const DETAILS_KEY = "staple:record-details";
export const DETAILS_OPEN_FROM = 1680;

export function detailsOpenByDefault(viewportWidth: number): boolean {
  return viewportWidth >= DETAILS_OPEN_FROM;
}

export function loadDetailsOpen(storage: Storage | undefined, fallback: boolean): boolean {
  if (!storage) return fallback;
  try {
    const stored = storage.getItem(DETAILS_KEY);
    return stored === "open" ? true : stored === "closed" ? false : fallback;
  } catch {
    return fallback;
  }
}

export function saveDetailsOpen(storage: Storage | undefined, open: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(DETAILS_KEY, open ? "open" : "closed");
  } catch {
    /* the choice lasts for this page load */
  }
}
