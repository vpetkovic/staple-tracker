import { flagEnabled, type FlagSources } from "./labs-registry.js";
import { surfaceFlagSources } from "./labs-gates.js";

export const PAGES_LAB = "pages";

export function pagesOn(sources: Omit<FlagSources, "workspace"> = surfaceFlagSources()): boolean {
  return flagEnabled(PAGES_LAB, sources);
}
