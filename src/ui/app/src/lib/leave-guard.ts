/**
 * WHAT IS ASKED BEFORE A PAGE IS LEFT with work on it nobody saved. The page holds one guard while it is
 * worked on. The shell's setters of the view and the workspace, and the Flows page's of its flow and its
 * workspace, go through `leaving`, so no way of getting there can go round it: the guard may keep the
 * step and take it once the person has said what becomes of the work. Back is the page's own to hold, and
 * closing the tab is the browser's to ask about.
 *
 * A step made of several (another workspace, and a page of it) is asked about once: what it does inside is
 * part of it.
 */
type Guard = (go: () => void) => void;
let guard: Guard | null = null;
let going = false;

/** Hold the way out until the answer releases it. */
export function holdLeaving(next: Guard): () => void {
  guard = next;
  return () => {
    if (guard === next) guard = null;
  };
}

/** Go now, or once whoever holds the way out lets it. */
export function leaving(go: () => void): void {
  const step = () => {
    const within = going;
    going = true;
    try {
      go();
    } finally {
      going = within;
    }
  };
  if (guard && !going) guard(step);
  else step();
}
