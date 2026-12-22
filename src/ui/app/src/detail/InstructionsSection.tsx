/**
 * The instructions a ticket is worked under (`core/instructions.ts`): its own instruction
 * documents, then its parents', then its milestone's, nearest first. On a milestone or an
 * epic the list is what it hands down; on a child ticket, what it inherits and from where.
 *
 * Every agent that takes the ticket receives exactly this list (get_task, checkout, the run's
 * take), so a person reading the ticket sees the rules the agent was given, with the source of
 * each. A run's own instructions are not here: a run is machine-local and the detail is not
 * read for one.
 */
import { ScrollText } from "lucide-react";
import { useSession } from "@/lib/session";
import { Markdown } from "@/lib/markdown";
import type { InstructionSource, ResolvedInstruction } from "@/lib/types";
import { cn } from "./parts/cn";
import { DetailQuote, RelativeTime, SectionHeading } from "./parts";
import { openDetailTab } from "./tabs/open-tab";

/** Where an instruction comes from, in words: "This ticket", "Parent", "Milestone", "Run". */
export function sourceLabel(source: InstructionSource, kind: string): string {
  switch (source.kind) {
    case "self":
      return kind === "epic" || kind === "milestone" ? `This ${kind}` : "This ticket";
    case "parent":
      return "Parent";
    case "milestone":
      return "Milestone";
    case "run":
      return "Run";
  }
}

/** Where it comes from, as text in the quote's by-line. The link that opens the source sits under the rules (`SourceLink`). */
function SourceText({ source, kind }: { source: InstructionSource; kind: string }) {
  const label = sourceLabel(source, kind);
  return (
    <span className="inline-flex min-w-0 items-center gap-1" title={source.title && source.ref ? `${source.ref} · ${source.title}` : undefined}>
      <span>{label}</span>
      {source.kind !== "self" && source.ref ? <span className="font-medium">{source.ref}</span> : null}
      {source.kind !== "self" && source.title ? <span className="min-w-0 truncate max-sm:hidden">{source.title}</span> : null}
    </span>
  );
}

function SourceLink({ source, workspace, onOpen }: { source: InstructionSource; workspace: string; onOpen: (workspace: string, ref: string) => void }) {
  if (source.kind === "self" || source.kind === "run" || source.ref === null) return null;
  return (
    <button type="button" onClick={() => onOpen(workspace, source.ref!)} className={LINK} data-instruction-source={source.ref}>
      Open {source.ref}
    </button>
  );
}

const LINK = "focus-ring rounded text-label text-text-secondary underline-offset-2 hover:text-foreground hover:underline pointer-coarse:min-h-10";

/**
 * The section: a heading with its count, one line saying who receives these, then each
 * instruction as a quote (STA-810 §5): who it comes from, when and which version above the
 * rule, the rules themselves under it. One that a nearer instruction overrides says so and
 * keeps its text one press away.
 */
export function InstructionsSection({
  instructions,
  issueKind,
  issueRef,
  workspace,
  className,
}: {
  instructions: readonly ResolvedInstruction[];
  issueKind: string;
  issueRef: string;
  workspace: string;
  className?: string;
}) {
  const session = useSession();
  if (instructions.length === 0) return null;
  const own = instructions.filter((entry) => entry.source.kind === "self");
  const inherited = instructions.length - own.length;
  const caption =
    own.length > 0 && inherited === 0
      ? `Handed to every agent that works this ${issueKind === "milestone" || issueKind === "epic" ? `${issueKind} or anything inside it` : "ticket"}.`
      : "Every agent that works this ticket is given these, nearest first. Where two set the same key, the nearer one is in effect.";
  return (
    <section aria-label="Instructions" className={cn("mt-7", className)} data-instructions="">
      <SectionHeading count={instructions.length}>Instructions</SectionHeading>
      <p className="m-0 -mt-1 mb-2 text-label text-text-tertiary">{caption}</p>
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {instructions.map((entry) => (
          <li key={`${entry.source.kind}:${entry.source.issueId ?? entry.source.runId}:${entry.key}`} data-instruction={entry.key} data-effective={entry.effective ? "true" : "false"}>
            <DetailQuote
              className={cn(!entry.effective && "opacity-70")}
              by={
                <>
                  <ScrollText aria-hidden className="size-3.5 shrink-0" />
                  <span className="font-medium text-foreground">{entry.title ?? entry.key}</span>
                  <span aria-hidden className="text-text-tertiary">·</span>
                  <SourceText source={entry.source} kind={issueKind} />
                  {entry.updatedAt ? (
                    <>
                      <span aria-hidden className="text-text-tertiary">·</span>
                      <RelativeTime iso={entry.updatedAt} inSentence />
                    </>
                  ) : null}
                  {entry.revision !== null ? (
                    <span className="ml-auto text-text-tertiary" title={`Revision ${entry.revision}`}>
                      Version {entry.revision}
                    </span>
                  ) : null}
                </>
              }
            >
              {!entry.effective && entry.shadowedBy ? (
                <p className="m-0 text-label text-text-secondary" data-instruction-shadowed="">
                  Not in effect: {sourceLabel(entry.shadowedBy, issueKind).toLowerCase()}
                  {entry.shadowedBy.ref ? ` ${entry.shadowedBy.ref}` : ""} sets "{entry.key}" too, and the nearer one wins.
                </p>
              ) : null}
              {entry.effective ? (
                <Markdown text={entry.body} className="staple-detail-prose" />
              ) : (
                <details className="group mt-1">
                  <summary className={cn(LINK, "inline-flex cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>Show its text</summary>
                  <Markdown text={entry.body} className="staple-detail-prose mt-1" />
                </details>
              )}
              <div className="mt-1.5 flex flex-wrap gap-x-3 empty:hidden">
                <SourceLink source={entry.source} workspace={workspace} onOpen={session.open} />
                {entry.source.kind === "self" ? (
                  <button type="button" onClick={() => openDetailTab("documents", entry.key, issueRef)} className={LINK}>
                    Open in Documents
                  </button>
                ) : null}
              </div>
            </DetailQuote>
          </li>
        ))}
      </ul>
    </section>
  );
}
