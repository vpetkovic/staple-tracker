import type { Issue } from "@/lib/types";
import { cn } from "@/lib/utils";
import { voidedWords } from "./voided-model";

/** The badge a voided record wears wherever it is listed; who, when and why are its tooltip where they are not beside it. */
export function VoidedBadge({ voided, className }: { voided: NonNullable<Issue["voided"]>; className?: string }) {
  return (
    <span
      className={cn("inline-flex h-[18px] shrink-0 items-center rounded-full border border-border-strong px-1.5 text-caption font-medium text-text-secondary", className)}
      title={voidedWords(voided)}
      data-voided-badge=""
    >
      Voided
    </span>
  );
}
