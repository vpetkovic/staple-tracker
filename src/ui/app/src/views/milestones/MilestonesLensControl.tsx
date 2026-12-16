/**
 * "Open | Shipped" beside the page name (unified workflow): on a desk in the top bar's lens slot,
 * on a phone in the content header's slot, as Features' lenses are. Each lens carries its count
 * on a desk.
 */
import { createPortal } from "react-dom";
import { LensControl } from "@/components/nav/LensControl";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useTopBarLensSlot } from "@/lib/top-bar-lens-slot";
import { MILESTONES_LENSES, type MilestonesLens } from "./milestones-lens";

export function MilestonesLensControl({ lens, onLens, counts }: { lens: MilestonesLens; onLens: (lens: MilestonesLens) => void; counts: Record<MilestonesLens, number> | null }) {
  const phone = usePhoneHeaderSlot();
  const top = useTopBarLensSlot();
  const slot = phone ?? top;
  if (!slot) return null;
  const items = MILESTONES_LENSES.map((item) => ({ id: item.id, label: item.label, count: phone === null && counts ? counts[item.id] : null }));
  return createPortal(<LensControl label="Milestones views" items={items} active={lens} onChoose={(next) => onLens(next as MilestonesLens)} className="ml-1" />, slot);
}
