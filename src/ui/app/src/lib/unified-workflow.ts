/**
 * IS THE UNIFIED WORKFLOW ON? Tasks, Features and Milestones as the three kinds of work, a
 * computer experiment (`src/core/labs-registry.ts`, `unifiedWorkflow`), off until a person
 * turns it on in Settings → Labs.
 *
 * Every surface the consolidated workflow adds or changes reads this, from the bootstrap's
 * `labs` map, and draws exactly what it drew before while it is off. It fails closed: no map,
 * or a map without the id (a server from before the experiment), reads as off. A computer
 * experiment reads the same whichever workspace is in scope, All workspaces included.
 */
import { useLabs, type LabsMap } from "./labs";

/** The experiment's id in the Labs registry. */
export const UNIFIED_WORKFLOW = "unifiedWorkflow";

/** Whether the bootstrap's `labs` map has the unified workflow on for this computer. */
export function unifiedWorkflowOn(labs: LabsMap | undefined): boolean {
  return labs?.computer[UNIFIED_WORKFLOW] === true;
}

/** The page's answer, refetched with the bootstrap when a person flips it. */
export function useUnifiedWorkflow(): boolean {
  return unifiedWorkflowOn(useLabs().labs);
}
