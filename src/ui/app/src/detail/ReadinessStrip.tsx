/**
 * THE READINESS STRIP (I-STA-9 DESIGN-SPEC §3.5, §4.6 A, §4.14): a ticket's row of the readiness
 * matrix turned on its side, directly under the status line. The five dimensions qualify the
 * status: "Done" beside "Behind" is the point of the layer.
 *
 * Desktop: five cells in one hairline box, 52px high, split by hairlines. Each cell is the
 * dimension in 11px tertiary, the verdict (6px dot and a word in 12px medium), then one figure
 * line in 11px tertiary. The order never changes.
 *
 * Phone (below 768px): one 36px line, the five dots in order, then the one verdict that matters
 * most with its figure (`Behind · at r1, source r2`), then a chevron. A tap opens the five as
 * 40px rows.
 *
 * It is a list of five items, each named by the dimension, the verdict and the figure
 * ("Compatibility: Behind, at r1, source r2"). Absent when the server sends no readiness.
 */
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { VerdictDot } from "@/components/coordination/standing";
import type { StandingVerdict, TicketReadiness } from "@/lib/types";
import { cn } from "@/lib/utils";

export const STRIP_DIMENSIONS = ["execution", "dependencies", "compatibility", "integration", "verification"] as const;
type Dimension = (typeof STRIP_DIMENSIONS)[number];

const NAMES: Record<Dimension, string> = {
  execution: "Execution",
  dependencies: "Dependencies",
  compatibility: "Compatibility",
  integration: "Integration",
  verification: "Verification",
};

/** "Compatibility: Behind, at r1, source r2". */
export function cellName(dimension: Dimension, verdict: StandingVerdict): string {
  return `${NAMES[dimension]}: ${verdict.verdict}${verdict.detail ? `, ${verdict.detail}` : ""}`;
}

/**
 * The one verdict the phone line leads with: what asks for something first (amber), then what is
 * wrong (red), then what may be coming (the hollow ring), else where the work is.
 */
export function leadingDimension(readiness: TicketReadiness): Dimension {
  for (const tone of ["warn", "bad", "hollow"] as const) {
    const found = STRIP_DIMENSIONS.find((dimension) => readiness[dimension].tone === tone);
    if (found) return found;
  }
  return "execution";
}

export function ReadinessStrip({ readiness, className }: { readiness: TicketReadiness; className?: string }) {
  const [open, setOpen] = useState(false);
  const lead = leadingDimension(readiness);
  const leading = readiness[lead];
  return (
    <div className={cn("min-w-0", className)} data-readiness-strip="">
      {/* Desk: five cells, 52px. */}
      <ul aria-label="Readiness" className="m-0 hidden h-[52px] list-none grid-cols-5 divide-x overflow-hidden rounded-lg border p-0 md:grid" data-readiness-strip-desk="">
        {STRIP_DIMENSIONS.map((dimension) => {
          const verdict = readiness[dimension];
          return (
            <li key={dimension} aria-label={cellName(dimension, verdict)} className="flex min-w-0 flex-col justify-center gap-px px-2.5" data-readiness-cell={dimension} data-tone={verdict.tone}>
              <span aria-hidden className="truncate text-[11px] leading-[14px] text-text-tertiary">{NAMES[dimension]}</span>
              <span aria-hidden className={cn("flex min-w-0 items-center gap-1.5 text-[12px] leading-[16px] font-medium", verdict.tone === "warn" && "text-[var(--plain-tight-fg)]")}>
                <VerdictDot tone={verdict.tone} />
                <span className="truncate">{verdict.verdict}</span>
              </span>
              <span aria-hidden className="truncate text-[11px] leading-[14px] text-text-tertiary" title={verdict.detail ?? undefined}>{verdict.detail ?? " "}</span>
            </li>
          );
        })}
      </ul>
      {/* Phone: one 36px line that opens to five 40px rows. */}
      <div className="overflow-hidden rounded-lg border md:hidden" data-readiness-strip-phone="">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="focus-ring-inset flex h-9 w-full min-w-0 items-center gap-2 px-3 text-left text-label pointer-coarse:h-9 pointer-coarse:min-h-0"
          aria-label={`Readiness: ${cellName(lead, leading)}. ${open ? "Hide" : "Show"} all five`}
        >
          <span aria-hidden className="flex shrink-0 items-center gap-1">
            {STRIP_DIMENSIONS.map((dimension) => <VerdictDot key={dimension} tone={readiness[dimension].tone} />)}
          </span>
          <span aria-hidden className={cn("min-w-0 flex-1 truncate font-medium", leading.tone === "warn" && "text-[var(--plain-tight-fg)]")}>
            {leading.verdict}
            {leading.detail ? <span className="font-normal text-text-tertiary"> · {leading.detail}</span> : null}
          </span>
          <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-text-tertiary motion-safe:transition-transform", open && "rotate-180")} />
        </button>
        {open ? (
          <ul aria-label="Readiness" className="m-0 list-none border-t p-0">
            {STRIP_DIMENSIONS.map((dimension) => {
              const verdict = readiness[dimension];
              return (
                <li key={dimension} aria-label={cellName(dimension, verdict)} className="flex h-10 min-w-0 items-center gap-3 border-b px-3 text-label last:border-b-0" data-readiness-row={dimension}>
                  <span aria-hidden className="w-28 shrink-0 text-text-tertiary">{NAMES[dimension]}</span>
                  <span aria-hidden className={cn("flex min-w-0 flex-1 items-center gap-1.5", verdict.tone === "warn" && "text-[var(--plain-tight-fg)]")}>
                    <VerdictDot tone={verdict.tone} />
                    <span className="truncate font-medium">{verdict.verdict}</span>
                    {verdict.detail ? <span className="truncate text-text-tertiary">· {verdict.detail}</span> : null}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
