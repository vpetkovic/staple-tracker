/**
 * "Open | Shipped" (unified workflow), each lens with its count on a desk, as Features' lenses are.
 *
 * On one workspace it leads the index's toolbar line on a desk (`MilestonesLensTabs`, drawn by the
 * toolbar), so the line under the page name holds the lens and the page's actions together; on a
 * phone it sits beside the page name in the content header's slot, with the fold and Done. All
 * workspaces has no toolbar line, so there it sits in the top bar's lens slot on a desk.
 */
import { createPortal } from "react-dom";
import { LensControl } from "@/components/nav/LensControl";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useTopBarLensSlot } from "@/lib/top-bar-lens-slot";
import { MILESTONES_LENSES, type MilestonesLens as Lens } from "./milestones-lens";

export interface MilestonesLensProps {
  lens: Lens;
  onLens: (lens: Lens) => void;
  counts: Record<Lens, number> | null;
}

/** The lens beside the page name: the phone header's slot, or on a desk the top bar's unless `inToolbar` (the toolbar draws it then). */
export function MilestonesLensControl({ lens, onLens, counts, inToolbar = false }: MilestonesLensProps & { inToolbar?: boolean }) {
  const phone = usePhoneHeaderSlot();
  const top = useTopBarLensSlot();
  if (phone) return createPortal(<MilestonesLensTabs lens={lens} onLens={onLens} counts={null} />, phone);
  if (inToolbar || !top) return null;
  return createPortal(<MilestonesLensTabs lens={lens} onLens={onLens} counts={counts} />, top);
}

/** The control itself. */
export function MilestonesLensTabs({ lens, onLens, counts, className = "ml-1" }: MilestonesLensProps & { className?: string }) {
  const items = MILESTONES_LENSES.map((item) => ({ id: item.id, label: item.label, count: counts ? counts[item.id] : null }));
  return <LensControl label="Milestones views" items={items} active={lens} onChoose={(next) => onLens(next as Lens)} className={className} />;
}
