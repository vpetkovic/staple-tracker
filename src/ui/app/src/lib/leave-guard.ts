/**
 * WHAT IS ASKED BEFORE A PAGE IS LEFT with work on it nobody saved. The page holds one guard while it has
 * some; whatever takes the page away (another view, another workspace) goes through `leaving`, and the guard
 * may keep it and run it once the person has said what becomes of the work. Back is the page's own to hold,
 * and closing the tab is the browser's to ask about.
 */
type Guard = (go: () => void) => void;
let guard: Guard | null = null;

/** Hold the way out until the answer releases it. */
export function holdLeaving(next: Guard): () => void {
  guard = next;
  return () => {
    if (guard === next) guard = null;
  };
}

/** Go now, or once whoever holds the way out lets it. */
export function leaving(go: () => void): void {
  if (guard) guard(go);
  else go();
}
