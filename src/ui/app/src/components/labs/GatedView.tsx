/**
 * The view, or its locked state while its experiment is off where the page is (`viewGate`).
 * On All workspaces with the experiment on in some workspaces only, the view is told which
 * (`useGatedWorkspaces`), so it shows those and the line under the top bar is true. A view
 * that is part of Staple passes straight through.
 */
import type { ReactNode } from "react";
import { GatedWorkspacesContext, useLabs } from "@/lib/labs";
import type { ViewName } from "@/lib/session";
import { LockedView } from "./LockedView";

export function GatedView({ view, children }: { view: ViewName; children: ReactNode }) {
  const gate = useLabs().viewGate(view);
  if (gate.state === "off") return <LockedView view={view} gate={gate} />;
  return <GatedWorkspacesContext value={gate.state === "mixed" ? gate.on : null}>{children}</GatedWorkspacesContext>;
}
