/**
 * STEP 3, PROGRESS: the seven phases on the left, what the current one is doing on the right. The
 * update runs in a process of its own, so closing this stops nothing, and any page of this computer
 * can watch it.
 */
import { Check, CircleAlert, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { count } from "@/lib/plain-language";
import {
  PHASES, blockerText, downloadPercent, elapsedText, failedAfterSwitch, listText, phaseNumber, phaseStatus, risingWorkspaces, rollbackText, sizeText, versionText, waitingLabel,
  type PhaseStatus,
} from "@/lib/update-text";
import type { UpdateProgress, UpdateStatus } from "@/lib/update-types";
import type { UpdateView } from "@/lib/update";
import { Facts, Notice } from "@/settings/page/blocks";
import { cn } from "@/lib/utils";
import { CopyBlock } from "./parts";
import { ProgressRing } from "./UpdateIcon";

/** What the step is about: under way, ready for a restart, or how it ended. */
export type ProgressKind = "none" | "running" | "restart" | "downloaded" | "failed" | "rolled_back" | "cancelled" | "installed";

export function progressKind({ state, status, progress }: Pick<UpdateView, "state" | "status" | "progress">): ProgressKind {
  if (state === "rolled_back") return "rolled_back";
  if (state === "ready" && status?.externalSwap) return "restart";
  switch (progress?.state) {
    case "running":
    case "waiting":
      return "running";
    case "failed":
    case "cancelled":
    case "installed":
    case "rolled_back":
    case "downloaded":
      return progress.state;
    default:
      return "none";
  }
}

export function progressTitle(kind: ProgressKind, view: Pick<UpdateView, "progress" | "status">): { title: string; line: string } {
  const { progress, status } = view;
  const target = progress ? versionText(progress.targetVersion) : "the new version";
  const running = status ? versionText(status.running.version) : "the version it had";
  switch (kind) {
    case "running":
      return { title: `Updating to ${target}`, line: "You can close this. The update keeps going, and its row under This computer shows where it is." };
    case "restart":
      return { title: `Restart to load ${versionText(status?.externalSwap?.selected.version ?? "")}`, line: `It is installed on this computer. This page is still on ${running}.` };
    case "downloaded":
      return { title: `Ready to update to ${target}`, line: "Downloaded and verified; nothing is installed until you choose Restart to update." };
    case "failed":
      return failedAfterSwitch(progress)
        ? { title: "The update did not finish", line: "The new version was already selected when it stopped." }
        : { title: "The update did not install", line: `Nothing changed. This computer is still on ${running}.` };
    case "rolled_back": {
      const rollback = status?.lastRollback;
      return { title: "The update was rolled back", line: rollback ? rollbackText(rollback).line : `This computer is on ${running} again.` };
    }
    case "cancelled":
      return { title: "The update was cancelled", line: `Nothing changed. This computer is still on ${running}.` };
    case "installed":
      return { title: `Updated to ${target}`, line: "Installed on this computer." };
    default:
      return { title: "No update is running", line: `This computer is on ${running}.` };
  }
}

/** Everything a bug report needs, as text. */
export function failureDetails({ progress, status }: Pick<UpdateView, "progress" | "status">): string {
  const rollback = status?.state === "rolled_back" ? status.lastRollback : null;
  const phase = PHASES.find((entry) => entry.id === progress?.phase)?.label ?? "Before the download";
  return [
    `Staple ${versionText(status?.running.version ?? "")} to ${versionText(rollback?.failedVersion ?? progress?.targetVersion ?? "")}`,
    `Stopped at: ${phase}`,
    rollback?.error ?? progress?.error ?? "No error was recorded.",
    ...(progress?.warnings ?? []),
  ].join("\n");
}

/** One phase's own line: the figure when there is one, what it does when there is not. */
function phaseLine(phase: (typeof PHASES)[number], status: PhaseStatus, progress: UpdateProgress | null): string {
  if (status === "not_run") return "Not run";
  if (status === "current" && phase.id === "download" && progress?.receivedBytes) {
    return progress.totalBytes ? `${sizeText(progress.receivedBytes)} of ${sizeText(progress.totalBytes)}` : sizeText(progress.receivedBytes);
  }
  if (status === "current" && progress?.state === "waiting") {
    const runs = progress.waitingOnRuns?.length ?? 0;
    return runs > 0 ? `After ${count(runs, "live run")} ${runs === 1 ? "finishes" : "finish"}` : "When this computer is idle";
  }
  return phase.line;
}

function PhaseMark({ status, percent }: { status: PhaseStatus; percent: number | null }) {
  switch (status) {
    case "done":
      return <Check aria-label="Done" className="size-4 text-[var(--plain-ok-fg)]" />;
    case "failed":
      return <CircleAlert aria-label="Stopped here" className="size-4 text-[var(--plain-risk-fg)]" />;
    case "current":
      return percent !== null ? (
        <ProgressRing percent={percent} className="text-[var(--status-task-in_progress)]" />
      ) : (
        <LoaderCircle aria-label="Working" className="size-4 text-[var(--status-task-in_progress)] motion-safe:animate-spin" />
      );
    default:
      return <span aria-hidden className="size-1.5 rounded-full bg-border-strong" />;
  }
}

function PhaseFacts({ id, status, progress, full }: { id: string; status: PhaseStatus; progress: UpdateProgress | null; full: UpdateStatus | null }) {
  const rising = risingWorkspaces(full?.preflightSummary?.databases ?? []);
  if (id === "rehearse" && rising.length > 0) {
    return <Facts items={rising.map((entry) => ({ label: entry.slug, value: `schema ${entry.fromSchema} → ${entry.toSchema}` }))} />;
  }
  if (id === "download" && progress?.receivedBytes) {
    return <Facts items={[{ label: "Received", value: `${sizeText(progress.receivedBytes)}${progress.totalBytes ? ` of ${sizeText(progress.totalBytes)}` : ""}` }]} />;
  }
  if (id === "switch" && status === "current" && progress?.state === "waiting" && progress.waitingOnRuns?.length) {
    return <Facts items={progress.waitingOnRuns.map((run) => ({ label: run.workspace, value: run.ticket ?? "Between tickets" }))} />;
  }
  return null;
}

export function ProgressStep({ view, now, watching, address }: { view: UpdateView; now: number; watching: boolean; address: string }) {
  const { progress, status } = view;
  const [picked, setPicked] = useState<number | null>(null);
  const kind = progressKind(view);
  if (kind === "none") return <p data-update-step="progress" className="m-0 text-body text-text-secondary">Nothing is being installed on this computer.</p>;
  if (kind === "restart") {
    return (
      <p data-update-step="progress" className="m-0 max-w-readable text-body text-text-secondary">
        Another window or a terminal selected this version. The server restarts on <span className="font-mono">{address}</span> and this page reloads by itself. Your workspaces open once it answers.
      </p>
    );
  }
  const at = phaseNumber(progress);
  // The panel follows the current phase until the person looks at another.
  const shown = picked ?? at;
  const phase = PHASES[shown - 1]!;
  const shownStatus = phaseStatus(progress, shown);
  const stopped = kind === "failed" || kind === "rolled_back";
  const refusedFirst = kind === "failed" && progress?.phase === "preflight";
  const rollback = kind === "rolled_back" ? (status?.lastRollback ?? null) : null;
  const percent = progress?.phase === "download" ? downloadPercent(progress) : null;
  const elapsed = view.jobStartedAt === null || stopped ? null : elapsedText(now - view.jobStartedAt);
  return (
    <div data-update-step="progress" data-progress-kind={kind} className="space-y-4">
      {/* The step by name as it changes. The figures beside it move every second and are not announced. */}
      <p role="status" className="sr-only">{kind === "running" ? `Step ${at} of 7, ${PHASES[at - 1]!.label}` : ""}</p>
      {watching ? <Notice data-update-watching="">Started from another window. You can watch it here.</Notice> : null}
      <div className="grid gap-6 md:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="min-w-0">
          <p className="mt-0 mb-2 text-label text-text-tertiary tabular-nums" data-update-meter="">
            {refusedFirst ? "Stopped before the first step" : `${stopped || kind === "cancelled" ? "Stopped at step" : "Step"} ${at} of 7`}
            {elapsed && kind === "running" ? ` · ${elapsed}` : ""}
          </p>
          <ol className="m-0 list-none space-y-px p-0">
            {PHASES.map((entry, index) => {
              const state = phaseStatus(progress, index + 1);
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    data-phase={entry.id}
                    data-phase-status={state}
                    aria-current={shown === index + 1 ? "step" : undefined}
                    onClick={() => setPicked(index + 1 === at ? null : index + 1)}
                    className="flex min-h-0 w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-surface-hover aria-[current]:bg-surface-selected focus-ring-inset pointer-coarse:min-h-11"
                  >
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                      <PhaseMark status={state} percent={entry.id === "download" ? percent : null} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("block text-body", state === "current" || state === "failed" ? "font-medium" : state === "done" ? "" : "text-text-secondary")}>{entry.label}</span>
                      <span className="block truncate text-label text-text-tertiary tabular-nums">{phaseLine(entry, state, progress)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
        <div data-phase-detail={phase.id} className="flex h-fit min-w-0 flex-col gap-3 rounded-lg border bg-surface-sunken p-4">
          <h3 className="m-0 text-title font-semibold">{refusedFirst ? "Before the download" : phase.label}</h3>
          {stopped && (refusedFirst || shownStatus === "failed") ? (
            <>
              {rollback ? <p className="m-0 text-body text-text-secondary">{rollbackText(rollback).detail}</p> : null}
              {kind === "failed" && !failedAfterSwitch(progress) && !refusedFirst ? (
                <p className="m-0 text-body text-text-secondary">
                  {progress?.phase === "verify"
                    ? "A check failed, so Staple deleted the download and stopped. That can be a broken download or a package someone changed. Try again later, and do not install this version by hand."
                    : "Staple stopped here and removed what it had prepared."}
                </p>
              ) : null}
              <CopyBlock text={failureDetails(view)} label="Copy details" />
              {kind === "failed" && failedAfterSwitch(progress) ? (
                <p className="m-0 text-body text-text-secondary">On this computer, run <code className="font-mono text-label">staple install status</code> to see which version is selected and what to do next.</p>
              ) : null}
            </>
          ) : (
            <>
              <p className="m-0 text-body text-text-secondary">
                {shownStatus === "current" && progress?.state === "waiting"
                  ? `${waitingLabel(progress.waitingOnRuns)}. Everything before this is done and checked. The install starts by itself.`
                  : phase.detail}
              </p>
              <PhaseFacts id={phase.id} status={shownStatus} progress={progress} full={status} />
            </>
          )}
          {kind === "running" && at <= 5 && !view.restart && (progress?.state === "waiting" || at < 5) ? (
            <p className="m-0 border-t pt-3 text-label text-text-tertiary">
              Nothing on this computer has changed yet. Cancel leaves {status ? versionText(status.running.version) : "it"} exactly as it is.
            </p>
          ) : null}
          {(progress?.warnings?.length ?? 0) > 0 && !stopped ? (
            <Notice tone="warn">{listText(progress!.warnings!.map(blockerText))}</Notice>
          ) : null}
        </div>
      </div>
    </div>
  );
}
