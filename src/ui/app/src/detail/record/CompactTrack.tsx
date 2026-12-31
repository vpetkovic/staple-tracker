/**
 * THE TRACK IN ITS COMPACT FORM, for the drawer of a feature or a milestone (DESIGN-SPEC §6.3
 * "Drawer to page"): the five-bar glyph, the state and its figure on one line ("Started 4 of 11
 * tasks done"); for a milestone, its checkpoints met. Drawn only where the drawer offers Open full view,
 * which is only while the unified workflow is on.
 */
import { Flag } from "lucide-react";
import { TrackGlyph } from "@/components/plain/FeatureTrack";
import { statusCategory } from "@/lib/settings";
import type { IssueDetail } from "@/lib/types";
import { checkpointTrack, compactCheckpointWords, compactTrackWords, featureTrack, recordKindOf } from "./record-model";

export function CompactTrack({ detail }: { detail: IssueDetail }) {
  const kind = recordKindOf(detail);
  if (kind === "feature") {
    const model = featureTrack(detail, statusCategory);
    const words = compactTrackWords(model);
    return (
      <span className="mr-1.5 flex min-w-0 items-center gap-1.5 text-label" data-detail-compact-track="feature" title={model.summary}>
        <TrackGlyph model={model} className="shrink-0" />
        <span aria-hidden className="shrink-0 font-medium text-foreground">
          {words.state}
        </span>
        {words.figure ? (
          <span aria-hidden className="min-w-0 truncate text-text-tertiary">
            {words.figure}
          </span>
        ) : null}
      </span>
    );
  }
  if (kind === "milestone") {
    const model = checkpointTrack(detail);
    const words = compactCheckpointWords(model);
    return (
      <span className="mr-1.5 flex min-w-0 items-center gap-1.5 text-label text-text-secondary" data-detail-compact-track="milestone" title={words}>
        <Flag aria-hidden className="size-3.5 shrink-0 text-text-tertiary" />
        <span className="min-w-0 truncate">{words}</span>
      </span>
    );
  }
  return null;
}
