/**
 * ROLLED BACK: the one condition of the whole computer that gets a strip under the top bar, until
 * someone retries or puts it away. A failure before the switch changed nothing and gets none.
 *
 * The surface is neutral and only the icon is amber. The second line says plainly whether a workspace
 * was migrated, because going back does not undo that, and a workspace on the newer schema stays
 * closed on the older version.
 */
import { Undo2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { dismissUpdateNotice } from "@/lib/api";
import { openUpdate } from "@/lib/shell-events";
import { andReload, useUpdateState } from "@/lib/update";
import { rollbackText } from "@/lib/update-text";
import type { UpdateRollback } from "@/lib/update-types";
import { cn } from "@/lib/utils";
import { CONTROL, TAP } from "@/settings/page/blocks";

export function RecoveryStripView({ rollback, onRetry, onDetails, onDismiss }: { rollback: UpdateRollback; onRetry: () => void; onDetails: () => void; onDismiss: () => void }) {
  const { line, detail } = rollbackText(rollback);
  const button = cn(CONTROL, TAP, "px-2.5");
  return (
    <section
      aria-label="Update rolled back"
      data-update-recovery={rollback.migratedWorkspaces.length > 0 ? "migrated" : "unchanged"}
      className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 border-b bg-surface-sunken px-page py-2.5 text-body"
    >
      <Undo2 aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--plain-tight-fg)]" />
      <div className="min-w-56 flex-1">
        <p className="m-0 font-medium tabular-nums">{line}</p>
        <p className="m-0 text-label text-text-secondary wrap-anywhere">{detail}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="outline" className={button} data-update-retry="" onClick={onRetry}>
          Retry update
        </Button>
        <Button variant="ghost" className={button} data-update-recovery-details="" onClick={onDetails}>
          Details
        </Button>
        <Button variant="ghost" aria-label="Dismiss: update rolled back" className={cn(CONTROL, TAP, "w-8 px-0 text-text-tertiary")} data-update-recovery-dismiss="" onClick={onDismiss}>
          <X aria-hidden />
        </Button>
      </div>
    </section>
  );
}

export function RecoveryStrip() {
  const { state, status } = useUpdateState();
  const [put, setPut] = useState<string | null>(null);
  const rollback = status?.lastRollback;
  if (state !== "rolled_back" || !rollback || rollback.updateId === put) return null;
  return (
    <RecoveryStripView
      rollback={rollback}
      onRetry={() => openUpdate("review")}
      onDetails={() => openUpdate("progress")}
      onDismiss={() => {
        setPut(rollback.updateId);
        andReload(dismissUpdateNotice({ clearRollback: true })).catch(() => setPut(null));
      }}
    />
  );
}
