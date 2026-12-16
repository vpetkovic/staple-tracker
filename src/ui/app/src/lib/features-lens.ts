/**
 * Open Features on one of its lenses, from a menu (the palette, the rail's "n more"). The lens is
 * written into the plan memory of the workspace the page will show, so a Features page that opens
 * now opens on it (and the address carries it, App.tsx), and a Features page already on screen is
 * told to switch (`requestPlanLens`). The view ids stay: Features is the `plan` view.
 */
import { loadPlanMemory, savePlanMemory } from "@/views/plan/plan-memory";
import type { Lens } from "@/views/plan/plan-model";
import { requestPlanLens } from "./shell-events";
import type { SessionNav } from "./session";

/** The workspace the Features page shows: the one in scope, or a page's only one; "" on All workspaces. */
export function featuresWorkspace(scope: Pick<SessionNav, "ws" | "mode" | "workspaces">): string {
  return scope.ws || (scope.workspaces.length === 1 || scope.mode === "workspace" ? scope.workspaces[0]?.slug : "") || "";
}

export function openFeaturesLens(session: Pick<SessionNav, "ws" | "mode" | "workspaces" | "setView">, lens: Lens): void {
  const workspace = featuresWorkspace(session);
  savePlanMemory(workspace, { ...loadPlanMemory(workspace), lens });
  requestPlanLens(lens);
  session.setView("plan");
}
