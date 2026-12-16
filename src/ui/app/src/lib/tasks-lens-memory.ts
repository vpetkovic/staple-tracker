/**
 * THE ROWS CHECKED IN TASKS, KEPT WHILE ITS GRAPH LENS IS ON SCREEN (unified workflow).
 *
 * The list's checkboxes are the list's own state and the list unmounts when Graph opens. A lens
 * is another way of looking at the same page, so going List → Graph → List finds the same rows
 * checked: the list leaves them here when it unmounts and takes them back when it mounts. Any
 * other navigation forgets them (App), so going somewhere else and coming back starts clean, as
 * it always did. Without the experiment nothing is ever left here.
 */
let kept: { workspace: string; ids: ReadonlySet<string> } | null = null;

/** The list unmounting with rows checked, while the experiment is on. */
export function keepCheckedRows(workspace: string, ids: ReadonlySet<string>): void {
  kept = ids.size > 0 ? { workspace, ids } : null;
}

/** The list mounting: the rows it left for this workspace, once, else none. */
export function takeCheckedRows(workspace: string): ReadonlySet<string> {
  const found = kept && kept.workspace === workspace ? kept.ids : new Set<string>();
  kept = null;
  return found;
}

/** What the Graph lens reads, without taking it: the rows the list left checked in this workspace. */
export function peekCheckedRows(workspace: string): ReadonlySet<string> {
  return kept && kept.workspace === workspace ? kept.ids : new Set<string>();
}

/** A navigation that is not a lens switch. */
export function forgetCheckedRows(): void {
  kept = null;
}
