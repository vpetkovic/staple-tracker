/**
 * The view, or its locked state while its experiment is off where the page is (`viewGate`).
 * A view that is part of Staple passes straight through.
 */
import type { ReactNode } from "react";
import { useLabs } from "@/lib/labs";
import type { ViewName } from "@/lib/session";
import { LockedView } from "./LockedView";

export function GatedView({ view, children }: { view: ViewName; children: ReactNode }) {
  const gate = useLabs().viewGate(view);
  return gate.state === "off" ? <LockedView view={view} gate={gate} /> : children;
}
