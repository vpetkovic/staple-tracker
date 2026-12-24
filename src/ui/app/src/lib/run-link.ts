/**
 * WHERE "VIEW RUN" GOES (Phase 3, DESIGN-SPEC §4.12): a ticket worked by a run inside a
 * milestone group opens the group, every other run opens itself.
 *
 * A group rides the Autopilot page's one `run` parameter as `group:<groupKey>`
 * (`?view=autopilot&run=group:<repository>:<issue>`), so `session.openRun` and `runHref` reach it
 * unchanged and Back returns from it like from any run. A run id is a uuid and never starts with
 * the prefix, so the two cannot be mistaken for one another.
 */
export const GROUP_RUN_PREFIX = "group:";

/** The `run` value that opens a milestone group. */
export function groupRunTarget(groupKey: string): string {
  return `${GROUP_RUN_PREFIX}${groupKey}`;
}

/** The group a `run` value names, else null (a plain run id, or no run). */
export function groupKeyFromRunTarget(run: string | null | undefined): string | null {
  if (!run || !run.startsWith(GROUP_RUN_PREFIX)) return null;
  const key = run.slice(GROUP_RUN_PREFIX.length);
  return key === "" ? null : key;
}

/** The `run` value a `View run` link opens: the group when the run is in one, else the run; null with neither. */
export function viewRunTarget(target: { runId?: string | null; groupKey?: string | null }): string | null {
  if (target.groupKey) return groupRunTarget(target.groupKey);
  return target.runId ?? null;
}

/** The milestone group a live run is in, else null: an Inbox `View run` that names only a run id opens its group. */
export function groupKeyOfRun(groups: ReadonlyArray<{ groupKey: string; runs: ReadonlyArray<{ runId: string }> }>, runId: string): string | null {
  return groups.find((group) => group.runs.some((run) => run.runId === runId))?.groupKey ?? null;
}
