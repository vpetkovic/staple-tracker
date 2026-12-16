/**
 * THE UNIFIED WORKFLOW EXPERIMENT: Tasks, Features and Milestones as the web app's three kinds
 * of work. A computer experiment in `labs-registry.ts`, off until a person turns it on in
 * Settings → Labs or with `staple labs on unifiedWorkflow --person`.
 *
 * Everything the consolidated workflow adds or changes on the server (a route payload field, a
 * route behaviour) reads `unifiedWorkflowOn` once per request and is unchanged while it is off.
 * The page reads the same value from the bootstrap's `labs` map (`ui/app/src/lib/unified-workflow.ts`).
 * A computer flag opens no workspace, so the read costs one `stat` of `config.json`.
 */
import { flagEnabled, type FlagSources } from "./labs-registry.js";
import { surfaceFlagSources } from "./labs-gates.js";

/** The experiment's id in the Labs registry. */
export const UNIFIED_WORKFLOW = "unifiedWorkflow";

/**
 * Is the unified workflow on for this process? This computer's stored choice, or what this
 * process's `STAPLE_LABS` forces. Fails closed: an unreadable `config.json` reads as off.
 */
export function unifiedWorkflowOn(sources: Omit<FlagSources, "workspace"> = surfaceFlagSources()): boolean {
  return flagEnabled(UNIFIED_WORKFLOW, sources);
}
