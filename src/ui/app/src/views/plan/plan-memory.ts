import type { Lens } from "./plan-model.js";

export interface PlanMemory {
  lens: Lens;
  record: string | null;
  scroll: Record<string, { left: number; top: number }>;
  column: Record<string, string>;
  /** The Horizons lens's sections as the person folded them, by horizon id and `"none"` for Not scheduled. */
  folded: Record<string, boolean>;
}
const defaults = (): PlanMemory => ({ lens: "ideas", record: null, scroll: {}, column: {}, folded: {} });
const key = (workspace: string) => `staple:plan:v1:${workspace}`;
export const isLens = (value: unknown): value is Lens => value === "ideas" || value === "horizons" || value === "timeline";

/** Catch the getter too: browsers can refuse access before getItem is called. */
export function browserStorage(): Storage | undefined {
  try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; }
}
export function loadPlanMemory(workspace: string, storage = browserStorage()): PlanMemory {
  try {
    const value = JSON.parse(storage?.getItem(key(workspace)) ?? "null");
    if (!value || typeof value !== "object") return defaults();
    const result = defaults();
    if (isLens(value.lens)) result.lens = value.lens;
    if (typeof value.record === "string" && value.record.trim()) result.record = value.record;
    for (const lens of ["ideas", "horizons", "timeline", ...Object.keys(value.scroll ?? {}).filter(key => /^(ideas|horizons):[mh]:/.test(key))]) {
      const position = value.scroll?.[lens];
      if (position && Number.isFinite(position.left) && Number.isFinite(position.top)) result.scroll[lens] = { left: Math.max(0, position.left), top: Math.max(0, position.top) };
      if (typeof value.column?.[lens] === "string") result.column[lens] = value.column[lens];
    }
    if (value.folded && typeof value.folded === "object" && !Array.isArray(value.folded)) {
      for (const [section, folded] of Object.entries(value.folded)) if (section && typeof folded === "boolean") result.folded[section] = folded;
    }
    return result;
  } catch { return defaults(); }
}
/**
 * The fold keys, by surface, so the classic Horizons lens and Features › Roadmap never share one:
 * the Horizons lens keys Not scheduled `none` and a horizon by its id, as it always has; the Roadmap
 * keys Not scheduled `roadmap:none`, a horizon `roadmap:<id>`, and each History section `history:<section>`.
 */
export const ROADMAP_NONE = "roadmap:none";
export const roadmapFoldKey = (horizonId: string | null): string => (horizonId === null ? ROADMAP_NONE : `roadmap:${horizonId}`);
export const historyFoldKey = (section: string): string => `history:${section}`;

/** History's sections on the Roadmap: finished horizons, archived ones, unused ones, and work shipped without a horizon. */
export const HISTORY_SECTIONS = ["finished", "archived", "unused", "shipped-without-horizon"] as const;

/** Every fold key the Roadmap keeps for a plan: Not scheduled, each horizon, and History's sections and archived horizons. */
export function roadmapFoldKeys(horizonIds: readonly string[]): string[] {
  return [ROADMAP_NONE, ...horizonIds.map((id) => roadmapFoldKey(id)), ...HISTORY_SECTIONS.map(historyFoldKey), ...horizonIds.map((id) => historyFoldKey(id))];
}

/** The folds to save: the remembered ones with the new choices over them, only for sections the plan still has. */
export function keepFolds(folded: Record<string, boolean>, changes: Record<string, boolean>, sections: readonly string[]): Record<string, boolean> {
  const next = { ...folded, ...changes };
  return Object.fromEntries(sections.filter((section) => typeof next[section] === "boolean").map((section) => [section, next[section]!]));
}
/** Whether a viewer chose a lens here before: Features opens on the Roadmap until one has. */
export function hasRememberedLens(workspace: string, storage = browserStorage()): boolean {
  try { return isLens(JSON.parse(storage?.getItem(key(workspace)) ?? "null")?.lens); } catch { return false; }
}
export function savePlanMemory(workspace: string, memory: PlanMemory, storage = browserStorage()): void {
  try { storage?.setItem(key(workspace), JSON.stringify(memory)); } catch { /* Best effort per-viewer preference. */ }
}
export function readPlanLens(search: string): Lens | null {
  const value = new URLSearchParams(search).get("plan-lens");
  return isLens(value) ? value : null;
}
export function withPlanLens(href: string, lens: Lens): string {
  const url = new URL(href);
  url.searchParams.set("plan-lens", lens);
  return url.toString();
}
