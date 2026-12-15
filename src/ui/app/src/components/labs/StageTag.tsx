/**
 * An experiment's stage, as a neutral tag: "Experimental" with a dashed hairline and no fill
 * (dashed already means "not set up yet" here), "Beta" with a solid hairline on the sunken
 * surface. No colour: a hue on this page means a task status. The word carries the meaning; the
 * edge is decoration.
 *
 * With `onClick` it is a button (beside a page's title, opening Labs on that experiment); hover
 * darkens the dashes and the word.
 */
import { cn } from "@/lib/utils";

export type ShownStage = "experimental" | "beta";

export const STAGE_WORDS: Record<ShownStage, { label: string; title: string }> = {
  experimental: { label: "Experimental", title: "Unfinished. It can change or be removed in any release." },
  beta: { label: "Beta", title: "Finished, and being checked on real work before it is on for everyone." },
};

const TAG =
  "inline-flex h-[18px] shrink-0 items-center rounded-[6.4px] border px-1.5 text-[11px] leading-[14px] font-medium text-text-secondary forced-colors:border-[ButtonText]";
const LOOK: Record<ShownStage, string> = {
  experimental: "border-dashed border-[var(--ds-gray-600)] dark:border-[var(--ds-gray-700)]",
  beta: "border-solid border-border bg-surface-sunken",
};

export function StageTag({ stage, onClick, title, className }: { stage: ShownStage; onClick?: () => void; title?: string; className?: string }) {
  const words = STAGE_WORDS[stage];
  const classes = cn(TAG, LOOK[stage], className);
  if (onClick) {
    return (
      <button
        type="button"
        data-stage-tag={stage}
        title={title ?? words.title}
        onClick={onClick}
        className={cn(classes, "relative min-h-0 cursor-pointer before:absolute before:-inset-2 hover:border-[var(--ds-gray-800)] hover:text-foreground focus-ring")}
      >
        {words.label}
      </button>
    );
  }
  return (
    <span data-stage-tag={stage} title={title ?? words.title} className={classes}>
      {words.label}
    </span>
  );
}
