/**
 * AN UPDATE'S ONE CORNER NOTICE, beside the Autopilot ones (`RunStopNotices`): the bottom-right
 * corner on a desk, a strip above the tab bar on a phone.
 *
 * Two things earn it. A release this computer has not shown yet, once per release (and once more a
 * day after "Remind me tomorrow"), and the update that just finished. After that only the rail's
 * row remains. No dialog ever opens by itself.
 *
 * "Shown" is this computer's, kept by the server, so dismissing it on the desk is dismissing it on
 * the phone.
 */
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { NoticePlacement } from "@/components/autopilot/RunStopNotices";
import { dismissUpdateNotice, snoozeUpdate } from "@/lib/api";
import { openUpdate } from "@/lib/shell-events";
import { andReload, useUpdateState, type UpdateView } from "@/lib/update";
import { firstSightingDue, highlightsLine, updatedLine, versionText } from "@/lib/update-text";
import { cn } from "@/lib/utils";
import { CONTROL, TAP } from "@/settings/page/blocks";

export interface UpdateNoticeCopy {
  kind: "available" | "updated";
  version: string;
  heading: string;
  line: string;
}

/** What the notice says now, or null. */
export function noticeFor({ state, status }: UpdateView, now: number): UpdateNoticeCopy | null {
  if (!status) return null;
  if (state === "updated") {
    const { version } = status.running;
    return { kind: "updated", version, heading: `Updated to ${versionText(version)}`, line: updatedLine(status) };
  }
  if ((state !== "available" && state !== "blocked") || !status.latest || !firstSightingDue(status, now)) return null;
  const { version } = status.latest;
  return { kind: "available", version, heading: `Staple ${versionText(version)} is available`, line: highlightsLine(status.releases) };
}

/**
 * This notice has been seen: by dismissing it, or by opening what it is about. A reminder that came
 * due is spent with it, so it does not come back on the next poll.
 */
export async function settleNotice(notice: Pick<UpdateNoticeCopy, "kind" | "version">, snoozed: boolean): Promise<void> {
  await dismissUpdateNotice(notice.kind === "updated" ? { clearUpdated: true } : { version: notice.version });
  if (notice.kind === "available" && snoozed) await snoozeUpdate(null);
}

export function UpdateNoticeCard({ notice, raised = false, onOpen, onDismiss }: { notice: UpdateNoticeCopy; raised?: boolean; onOpen: () => void; onDismiss: () => void }) {
  return (
    <article
      data-update-notice={notice.kind}
      aria-label={`${notice.heading}. ${notice.line}`}
      className={cn("flex min-w-0 items-start gap-2.5 rounded-xl border bg-surface-raised py-2.5 pr-1.5 pl-3 text-body", raised && "shadow-md")}
    >
      <span
        aria-hidden
        className="mt-1.5 size-2 shrink-0 rounded-full forced-color-adjust-none"
        style={{ backgroundColor: notice.kind === "updated" ? "var(--plain-ok-fg)" : "var(--status-task-in_progress)" }}
      />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <p className="m-0 max-w-full truncate font-semibold text-foreground tabular-nums">{notice.heading}</p>
        {notice.line ? <p className="m-0 max-w-full text-label text-text-secondary wrap-anywhere">{notice.line}</p> : null}
        <button
          type="button"
          data-update-notice-open=""
          onClick={onOpen}
          className={cn("mt-1 inline-flex h-7 min-h-0 shrink-0 items-center rounded-md border border-border-strong bg-card px-2.5 text-label font-medium text-foreground hover:bg-surface-hover focus-ring", TAP)}
        >
          What&apos;s new
        </button>
      </div>
      <button
        type="button"
        aria-label={`Dismiss: ${notice.heading}`}
        data-update-notice-dismiss=""
        onClick={onDismiss}
        className={cn("-mt-1 inline-flex w-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-foreground focus-ring", CONTROL, TAP)}
      >
        <X aria-hidden className="size-4" />
      </button>
    </article>
  );
}

export function UpdateNotice({ placement }: { placement: Exclude<NoticePlacement, "drawer"> }) {
  const view = useUpdateState();
  // Put away at once; the server's answer then keeps it away.
  const [put, setPut] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const until = view.status?.snoozedUntil ?? null;
  useEffect(() => {
    setNow(Date.now());
    const wait = until === null ? 0 : Date.parse(until) - Date.now();
    if (wait <= 0) return;
    // A browser's timer holds at most 24.8 days; a snooze is a day, and a longer one waits for a reload.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(wait, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [until]);
  const found = noticeFor(view, now);
  const key = found ? `${found.kind}/${found.version}/${until ?? ""}` : null;
  const notice = key === put ? null : found;
  const settle = () => {
    setPut(key);
    if (notice) void andReload(settleNotice(notice, until !== null)).catch(() => setPut(null));
  };
  return (
    <section
      aria-label="Update notices"
      aria-live="polite"
      data-update-notices={placement}
      className={cn(notice && (placement === "corner" ? "staple-update-enter pointer-events-auto w-[26rem] max-w-[calc(100vw-2rem)]" : "staple-update-enter border-t bg-card px-2 py-1.5"))}
    >
      {notice ? (
        <UpdateNoticeCard
          notice={notice}
          raised={placement === "corner"}
          onOpen={() => {
            // The dialog tells the server it was read, however it was opened.
            setPut(key);
            openUpdate("whats-new");
          }}
          onDismiss={settle}
        />
      ) : null}
    </section>
  );
}
