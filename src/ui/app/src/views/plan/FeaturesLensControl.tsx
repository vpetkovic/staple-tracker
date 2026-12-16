/**
 * FEATURES' LENSES — Ideas, Roadmap, Timeline, in the order a feature lives — as the app's
 * segmented control (unified workflow). It leads the page's one controls line, Features' bar, at
 * every width: on a desk with Ideas' count after its label and the page's actions on the same
 * line, on a phone without counts and with the page's few controls beside it. The ids are the
 * plan-lens ids the page always keyed on (`horizons` is Roadmap), so a remembered lens and an
 * address keep working.
 */
import { LensControl } from "@/components/nav/LensControl";
import { FEATURE_LENSES } from "@/lib/unified-views";
import { useIsDesk } from "@/lib/use-media";
import type { Lens } from "./plan-model";

export function FeaturesLensControl({ lens, onLens, ideas }: { lens: Lens; onLens: (lens: Lens) => void; ideas: number | null }) {
  const desk = useIsDesk();
  const items = FEATURE_LENSES.map((item) => ({ id: item.lens, label: item.label, count: desk && item.lens === "ideas" ? ideas : null }));
  return <LensControl label="Features views" items={items} active={lens} onChoose={(next) => onLens(next as Lens)} />;
}
