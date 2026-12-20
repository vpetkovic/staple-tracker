import { cn } from "@/lib/utils";
import type { CheckpointLine } from "../milestone-model";

/** A workspace's tile: its initial in a 16px square. */
export function Tile({ name }: { name: string }) {
  return (
    <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-foreground text-[10px] leading-none font-semibold text-background">
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

export function CheckpointMarker({ line }: { line: CheckpointLine }) {
  return (
    <span
      aria-label={line.status === "met" ? "Met" : line.status === "reverify" ? "To verify again" : "Not met"}
      className={cn(
        "mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full border text-[10px] font-semibold tabular-nums",
        line.status === "met" && "border-transparent bg-[var(--status-task-done)] text-background",
        line.status === "reverify" && "border-[var(--plain-tight-fg)] text-[var(--plain-tight-fg)]",
        line.status === "unmet" && "text-text-tertiary",
      )}
    >
      {line.status === "met" ? "✓" : line.position}
    </span>
  );
}
