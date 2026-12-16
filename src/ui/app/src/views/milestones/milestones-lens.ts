/**
 * THE MILESTONES INDEX'S LENSES (unified workflow): Open, the open milestones in plan order, and
 * Shipped, the finished and cancelled ones, the most recently closed first. Horizons are not
 * milestones there: `/api/milestones` leaves them out while the experiment is on.
 *
 * The lens is remembered per browser under its own key. Off, there is no lens: the page is the
 * outline with its Finished shelf, as it always was.
 */
export type MilestonesLens = "open" | "shipped";

export const MILESTONES_LENSES: ReadonlyArray<{ id: MilestonesLens; label: string }> = [
  { id: "open", label: "Open" },
  { id: "shipped", label: "Shipped" },
];

export const MILESTONES_LENS_KEY = "staple.milestones.lens";

export function loadMilestonesLens(storage: Pick<Storage, "getItem"> | undefined): MilestonesLens {
  try {
    return storage?.getItem(MILESTONES_LENS_KEY) === "shipped" ? "shipped" : "open";
  } catch {
    return "open";
  }
}

export function saveMilestonesLens(storage: Pick<Storage, "setItem"> | undefined, lens: MilestonesLens): void {
  try {
    storage?.setItem(MILESTONES_LENS_KEY, lens);
  } catch {
    // A browser that keeps nothing keeps the lens for the visit.
  }
}

export function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
