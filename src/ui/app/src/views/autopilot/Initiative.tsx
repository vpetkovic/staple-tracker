import { useState } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { Button } from "@/components/ui/button";
import { personActor } from "@/detail/parts/person";
import { controlRunGroup, getRuns, type AuthError } from "@/lib/api";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { stopKey } from "@/lib/run-stops";
import { clockText, isLiveRun } from "@/lib/run-text";
import { claimKey, useRuns } from "@/lib/runs";
import { markStopsSeen } from "@/lib/stop-seen-store";
import type { RunEntry, RunTicket } from "@/lib/types";
import { useResource } from "@/lib/useStaple";
import { ConfirmDialog } from "@/settings/form/ConfirmDialog";
import { endedAt, outcomeWord, runPill, runTitle } from "./autopilot-text";

export function InitiativeProgress({ progress }: { progress: NonNullable<RunEntry["scopeProgress"]> }) {
  const { done, total, active, review } = progress;
  return (
    <div className="mt-2 text-label text-text-secondary tabular-nums">
      {done} of {total} done · {active} active · {review} in review
      {total > 0 ? <div aria-hidden className="mt-1 h-1 overflow-hidden rounded-full bg-surface-sunken">
        <div className="h-full bg-primary" style={{ width: `${100 * done / total}%` }} />
      </div> : null}
    </div>
  );
}

export function InitiativeControls({ live, scopeId }: { live: RunEntry[]; scopeId: string }) {
  const { refresh } = useRuns();
  const [confirming, setConfirming] = useState<RunEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  async function act(action: "pause" | "resume" | "stop", targets: RunEntry[]) {
    setBusy(true);
    setRefusal(null);
    try {
      const ids = targets.map(({ run }) => run.id);
      await controlRunGroup({ ws: targets[0]!.workspace, scopeId, ids, action, actor: personActor() });
      if (action === "stop") markStopsSeen(targets.map(stopKey));
    } catch (error) {
      setRefusal(describeRefusal(error));
    } finally {
      setConfirming(null);
      setBusy(false);
      refresh();
    }
  }
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {live.some(({ run }) => run.state === "active") ? (
        <Button type="button" size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={() => void act("pause", live)}>Pause all</Button>
      ) : null}
      {live.some(({ run }) => run.state === "paused") ? (
        <Button type="button" size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={() => void act("resume", live)}>Resume all</Button>
      ) : null}
      <Button type="button" size="sm" variant="outline" className="text-[var(--plain-risk-fg)] pointer-coarse:h-11" disabled={busy} onClick={() => setConfirming(live)}>Stop all</Button>
      {refusal ? <GuardRefusal refusal={refusal} onDismiss={() => setRefusal(null)} className="basis-full" /> : null}
      {confirming ? (
        <ConfirmDialog
          open
          title={`Stop all ${confirming.length} workers on ${runTitle(confirming[0]!)}?`}
          description="This ends their sessions and releases the tickets they hold. Stopped runs cannot be resumed."
          confirmLabel="Stop all workers"
          cancelLabel="Cancel"
          destructive
          busy={busy}
          onConfirm={() => void act("stop", confirming)}
          onCancel={() => setConfirming(null)}
        />
      ) : null}
    </div>
  );
}

interface HistoryEvent {
  entry: RunEntry;
  at: string;
  label: string;
  ticket?: RunTicket;
}

/** Number retries by issue identity across actors, even when the identifier has changed. */
export function initiativeHistory(entries: readonly RunEntry[]) {
  const events: HistoryEvent[] = [];
  for (const entry of entries) {
    const { run } = entry;
    events.push({ entry, at: run.startedAt, label: "Started" });
    for (const ticket of run.tickets) {
      const ref = entry.issues.find((issue) => issue.issueId === ticket.issueId)?.identifier ?? ticket.identifier;
      events.push({ entry, at: ticket.takenAt, label: `${ref} · ${outcomeWord(ticket)}`, ticket });
    }
    if (!isLiveRun(run)) events.push({ entry, at: endedAt(run), label: runPill(entry).text });
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  const seen = new Set<string>();
  for (const event of events) {
    if (!event.ticket) continue;
    if (seen.has(event.ticket.issueId)) event.label += " · Retry";
    seen.add(event.ticket.issueId);
    event.at = event.ticket.recordedAt ?? event.at;
  }
  return events.reverse().sort((a, b) => b.at.localeCompare(a.at));
}

export function InitiativeHistory({ ws, scopeId, now, onSelectRun, onAuthError }: {
  ws: string;
  scopeId: string;
  now: Date;
  onSelectRun: (id: string) => void;
  onAuthError?: (error: AuthError) => void;
}) {
  const [open, setOpen] = useState(false);
  const runs = useRuns();
  const history = useResource((signal) => getRuns({ ws, scopeId }, signal), [ws, scopeId, runs.now, open], onAuthError ?? (() => {}), `${ws}/${scopeId}`, !open);
  return (
    <details className="border-b px-4 text-label text-text-secondary" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary data-history-scope={claimKey(ws, scopeId)} className="focus-ring-inset cursor-pointer py-2 font-medium pointer-coarse:py-3">History</summary>
      {open && history.error ? <p role="alert">Could not load this initiative’s history. Close and reopen to retry.</p> : null}
      {open && history.loading ? <p role="status">Loading history…</p> : null}
      {open && history.data ? (
        <ol className="m-0 list-none p-0 pb-2">
          {initiativeHistory(history.data.runs).map(({ entry, at, label, ticket }) => (
            <li key={`${entry.run.id}/${ticket?.seq ?? label}`}>
              <button type="button" className="focus-ring-inset flex w-full items-baseline justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-hover" onClick={() => onSelectRun(entry.run.id)}>
                <span className="min-w-0 wrap-anywhere">
                  <span className="block font-medium text-foreground">{label}</span>
                  {entry.run.actor}{ticket?.reason ? ` · ${ticket.reason}` : null}
                </span>
                <time dateTime={at} className="shrink-0 tabular-nums">{clockText(at, now)}</time>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </details>
  );
}
