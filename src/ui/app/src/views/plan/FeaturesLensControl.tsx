/**
 * FEATURES' LENSES — Ideas, Roadmap, Timeline, in the order a feature lives — as the app's
 * segmented control beside the page name (unified workflow). On a desk it is portalled into the
 * top bar's lens slot, with Ideas' count after its label; on a phone into the content header's
 * slot, without counts. The ids are the plan-lens ids the page always keyed on (`horizons` is
 * Roadmap), so a remembered lens and an address keep working.
 */
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { LensControl } from "@/components/nav/LensControl";
import { FEATURE_LENSES } from "@/lib/unified-views";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useIsDesk } from "@/lib/use-media";
import type { Lens } from "./plan-model";

/** The top bar's lens slot (AppShell's `[data-top-bar-lens-slot]`), drawn only while the unified workflow is on, or null. */
function useTopBarLensSlot(): HTMLElement | null {
  const desk = useIsDesk();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.querySelector<HTMLElement>("[data-top-bar-lens-slot]")), [desk]);
  return slot;
}

export function FeaturesLensControl({ lens, onLens, ideas }: { lens: Lens; onLens: (lens: Lens) => void; ideas: number | null }) {
  const phone = usePhoneHeaderSlot();
  const top = useTopBarLensSlot();
  const slot = phone ?? top;
  if (!slot) return null;
  const items = FEATURE_LENSES.map((item) => ({ id: item.lens, label: item.label, count: phone === null && item.lens === "ideas" ? ideas : null }));
  return createPortal(<LensControl label="Features views" items={items} active={lens} onChoose={(next) => onLens(next as Lens)} className="ml-1" />, slot);
}
