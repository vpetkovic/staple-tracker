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
import { use } from "react";
import { useLabs, type LabsMap } from "./labs";
import { SessionContext } from "./session";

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

/**
 * The workflow's answer for a part that may render outside the app (a test's markup): read from
 * the session if there is one, off if there is none. The same value `useUnifiedWorkflow` reads.
 */
function useOnInSession(): boolean {
  return unifiedWorkflowOn(use(SessionContext)?.labs);
}

/** A field's text at each width, while the unified workflow is on: 16px under `md`, so focusing never zooms a phone. */
const FIELD_TEXT = { "text-label": "text-base md:text-label", "text-body": "text-base md:text-body", native: "max-md:text-base" } as const;

/**
 * A field's text size on a page the unified workflow shares (Milestones, Features): the page's
 * own size while it is off, exactly as before; with it on, 16px under `md` and the page's size
 * above. `native`: a field that keeps the browser's own size, so off it adds nothing.
 */
export function useFieldText(desk: keyof typeof FIELD_TEXT): string {
  return useOnInSession() ? FIELD_TEXT[desk] : desk === "native" ? "" : desk;
}

/**
 * Whether a shared page's small controls reach 44px under a finger (`styles/touch-reach.css`):
 * the unified workflow is on. A menu opened from the page is portalled out of the page's frame,
 * so it carries the marker itself.
 */
export function useTouchReach(): boolean {
  return useOnInSession();
}
