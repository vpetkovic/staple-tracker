/**
 * The Sync now control and its result line, as the sync popup and Workspace → Cloud sync
 * both draw it. Presentational: the state comes in (`lib/sync-now.ts` makes it).
 */
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SyncNowState } from "@/lib/sync-now";
import { cn } from "@/lib/utils";

export function SyncNowRow({
  state,
  onPress,
  disabled = false,
}: {
  state: SyncNowState;
  onPress: () => void;
  disabled?: boolean;
}) {
  const running = state.phase === "running";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-sync-now
        disabled={running || disabled}
        aria-busy={running}
        onClick={onPress}
      >
        <RefreshCw aria-hidden className={cn("size-3.5", running && "animate-spin")} />
        {running ? "Syncing…" : "Sync now"}
      </Button>
      {state.phase === "done" ? (
        <p
          role="status"
          data-sync-result={state.ok ? "ok" : "failed"}
          className={cn("min-w-0 text-[12px] leading-snug wrap-anywhere", state.ok ? "text-muted-foreground" : "text-[var(--status-task-icon-blocked)]")}
        >
          {state.text}
        </p>
      ) : null}
    </div>
  );
}
