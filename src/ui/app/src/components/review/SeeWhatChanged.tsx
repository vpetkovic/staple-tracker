/**
 * "See what changed": the one way into the source review (DESIGN-SPEC §4.10) from the drawer's
 * Behind card, Readiness, a source's revisions, an Inbox row, the Map and a checkpoint. It writes
 * the review's address, so Back closes it and a reload keeps it.
 */
import { GitCompareArrows } from "lucide-react";
import type { ReactNode } from "react";
import { reviewRef } from "@/lib/session-url";
import { openSourceReview } from "@/lib/shell-events";
import { cn } from "@/lib/utils";

export interface ReviewTarget {
  source: { ref: string; workspace?: string | null };
  /** The revision under review; absent opens the source's revision now. */
  to?: string | null;
  /** The tickets to open it on. */
  for?: Array<{ ref: string; workspace?: string | null }>;
}

/** Open the review on a source, optionally at a revision and on some tickets. */
export function openReview(target: ReviewTarget): void {
  openSourceReview({
    source: reviewRef(target.source.ref, target.source.workspace),
    ...(target.to ? { to: target.to } : {}),
    ...(target.for?.length ? { for: target.for.map((ticket) => reviewRef(ticket.ref, ticket.workspace)) } : {}),
  });
}

/** The link: quiet text at the right of a heading, or an outline button where it is the next step. */
export function SeeWhatChanged({
  target,
  children = "See what changed",
  className,
  icon = false,
  tabIndex,
}: {
  target: ReviewTarget;
  children?: ReactNode;
  className?: string;
  icon?: boolean;
  tabIndex?: number;
}) {
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      className={cn(
        "focus-ring inline-flex shrink-0 items-center gap-1 rounded-sm text-label font-medium text-text-secondary underline-offset-2 hover:text-foreground hover:underline",
        className,
      )}
      data-see-what-changed={target.source.ref}
      onClick={(event) => {
        event.stopPropagation();
        openReview(target);
      }}
    >
      {icon ? <GitCompareArrows aria-hidden className="size-3.5" /> : null}
      {children}
    </button>
  );
}
