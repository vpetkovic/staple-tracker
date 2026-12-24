/** An update state's 16px icon. The icon and the words change together, so colour is never the only sign. */
import { CircleArrowUp, CircleCheck, Hourglass, LoaderCircle, RotateCw, TriangleAlert, Undo2 } from "lucide-react";
import type { RailIcon, RailTone } from "@/lib/update-text";
import { cn } from "@/lib/utils";

const ICONS = { arrow: CircleArrowUp, working: LoaderCircle, restart: RotateCw, waiting: Hourglass, failed: TriangleAlert, back: Undo2, done: CircleCheck } as const;

/** `!`: the rows an update sits in tint their own icons, and here the icon carries the state. */
const TONE: Record<RailTone, string> = {
  quiet: "text-text-tertiary!",
  accent: "text-[var(--status-task-in_progress)]!",
  warn: "text-[var(--plain-tight-fg)]!",
  danger: "text-[var(--plain-risk-fg)]!",
  ok: "text-[var(--plain-ok-fg)]!",
};

/** The circle's length at radius 6.5 in a 16px box. */
const AROUND = 2 * Math.PI * 6.5;

/** How much has arrived. With no size to measure against it turns, or stands as a fixed arc under reduced motion. */
export function ProgressRing({ percent, className }: { percent: number | null; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      role="progressbar"
      aria-label="Download"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      data-update-ring=""
      className={cn("size-4 shrink-0 -rotate-90", percent === null && "motion-safe:animate-spin", className)}
    >
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <circle
        cx="8"
        cy="8"
        r="6.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={AROUND}
        strokeDashoffset={AROUND * (1 - (percent ?? 30) / 100)}
        className="transition-[stroke-dashoffset] duration-(--motion-duration-base) ease-(--motion-ease-out) motion-reduce:transition-none"
      />
    </svg>
  );
}

export function UpdateIcon({ icon, tone, percent = null, className }: { icon: RailIcon; tone: RailTone; percent?: number | null; className?: string }) {
  const tint = cn("shrink-0", TONE[tone], className);
  if (icon === "ring") return <ProgressRing percent={percent} className={tint} />;
  const Icon = ICONS[icon];
  return <Icon aria-hidden className={cn(tint, icon === "working" && "motion-safe:animate-spin")} />;
}
