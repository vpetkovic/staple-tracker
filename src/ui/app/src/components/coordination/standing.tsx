/**
 * WHERE WORK STANDS AGAINST ITS SOURCES, as marks (I-STA-9 DESIGN-SPEC §3.2–3.4): the revision
 * pill, the verdict dot and the verdict as a word with its figure. One component each, read the
 * same way on the milestone page, the drawer, the Map and the Inbox.
 *
 * Filled means confirmed, hollow means not yet: Behind its source is a filled amber dot and an
 * amber pill; May be behind is a hollow amber ring and a dashed neutral pill. The word is always
 * there, so colour is never the only signal (§7).
 */
import { FolderGit2, GitMerge, PenLine, Tag, type LucideIcon } from "lucide-react";
import type { PillState, RevisionPill, SourceDefinition, StandingTone, StandingVerdict } from "@/lib/types";
import { cn } from "@/lib/utils";

/** The pill's text alternative spells the state: "behind, r1, source is at r2". */
export function pillLabel(pill: Pick<RevisionPill, "state" | "text">): string {
  const [from, to] = pill.text.split(" → ");
  switch (pill.state) {
    case "behind":
      return to ? `behind, ${from}, source is at ${to}` : `behind, ${pill.text}`;
    case "may_be_behind":
      return to ? `may be behind, ${from}, ${to} is not released` : `may be behind, ${pill.text}`;
    case "not_tracked_here":
      return "not tracked here";
    case "unknown":
      return `unknown, ${pill.text}`;
    default:
      return `current, ${pill.text}`;
  }
}

/** `.rev`: 16px, mono 10px. Neutral `r2`, amber `r1 → r2`, dashed `v1.20 → v1.21 draft`, tertiary `not tracked here`. */
export function Rev({ pill, className }: { pill: { state?: PillState; text: string }; className?: string }) {
  const state = pill.state ?? "current";
  return (
    <span className={cn("rev", className)} data-rev={state} data-state={state} role="img" aria-label={pillLabel({ state, text: pill.text })}>
      <span aria-hidden>{pill.text}</span>
    </span>
  );
}

/** A 6px dot: filled for good, warn and bad; a hollow amber ring for May be behind; grey for the rest. */
export function VerdictDot({ tone, className }: { tone: StandingTone; className?: string }) {
  return <span aria-hidden className={cn("verdict-dot", className)} data-tone={tone} />;
}

/** The dot and the word, then its figure: `● Behind · at r1, source r2`. */
export function VerdictWord({ verdict, figure = true, className }: { verdict: StandingVerdict; figure?: boolean; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)} data-verdict={verdict.verdict} data-tone={verdict.tone}>
      <VerdictDot tone={verdict.tone} />
      <span className={cn("min-w-0 truncate", verdict.tone === "warn" && "text-[var(--plain-tight-fg)]")}>
        {verdict.verdict}
        {figure && verdict.detail ? <span className="text-text-tertiary"> · {verdict.detail}</span> : null}
      </span>
    </span>
  );
}

/** A verdict that arrives as words only (`Behind · at r1, source r2`): its tone from its first word. */
export function toneOfWords(text: string): StandingTone {
  const word = text.split(" · ")[0];
  if (word === "Behind" || word === "Re-verify") return "warn";
  if (word === "May be behind") return "hollow";
  if (word === "Current" || word === "Verified") return "good";
  return "neutral";
}

/** A state's pill tone, where a row has only the pill: behind is warn, may be behind hollow. */
export function toneOfPill(state: PillState | undefined): StandingTone {
  return state === "behind" ? "warn" : state === "may_be_behind" ? "hollow" : state === "current" ? "good" : "neutral";
}

/** Each kind of source's icon (§3.2): repo paths, release tags, a ticket's outcome, manual. */
export const SOURCE_KIND_ICON: Record<SourceDefinition["kind"], LucideIcon> = {
  paths: FolderGit2,
  tags: Tag,
  outcome: GitMerge,
  manual: PenLine,
};

export function SourceKindIcon({ kind, className }: { kind: SourceDefinition["kind"] | null | undefined; className?: string }) {
  const Icon = kind ? SOURCE_KIND_ICON[kind] : FolderGit2;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0 text-text-tertiary", className)} />;
}
