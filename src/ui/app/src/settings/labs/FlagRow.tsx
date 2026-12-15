/**
 * ONE EXPERIMENT, AS A ROW of the Labs page (an `<li>` of `Rows`). Name, stage tag and one
 * sentence on the left; the switch on the right, with its note under it. A line under the row
 * appears only when the switch cannot do what it looks like it does (locked by the environment,
 * waiting on another experiment), a notice when something needs saying (a restart, a conflict
 * with its two answers), and Details holds what turning it on and off does.
 *
 * Presentation only: every word comes from labs-model.ts, every value from the report, and the
 * press state (in flight, refused, changed elsewhere) from the section.
 *
 * On All workspaces the row is the experiment once: its control cell holds the count ("On in 1
 * of 3") and its workspaces' own switches follow Details (`across`).
 */
import { useEffect, useId, useState, type ReactNode } from "react";
import { AlertTriangle, CornerDownRight, Loader2, Lock, RefreshCw, RotateCw, SquareTerminal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StageTag } from "@/components/labs/StageTag";
import type { LabFlagReport, WorkspaceRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Details, Facts, Notice, Switch, TAP } from "../page/blocks";
import {
  commandFor,
  conflictWords,
  detailsItems,
  ideaHref,
  ideaWorkspace,
  provenance,
  restartNotice,
  rowCondition,
  rowWords,
  storedWords,
  switchView,
  takesEffectWords,
} from "./labs-model";

/** What the section knows about one place's press. */
export interface PressState {
  /** The value a press asked for, until the server answers. */
  pending: boolean | null;
  /** The store's refusal of the last press, worded for the row. */
  error: string | null;
  /** A poll brought somebody else's change: the line under the row. */
  changed: string | null;
  /** The row wears the hover surface once, after a change from elsewhere. */
  tint: boolean;
}

export const IDLE_PRESS: PressState = { pending: null, error: null, changed: null, tint: false };

/** "Saving…" and the spinner wait 400ms: on loopback most presses answer long before. */
export function useSlow(active: boolean, delay = 400): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), delay);
    return () => clearTimeout(timer);
  }, [active, delay]);
  return slow;
}

/** The lock or the spinner before a switch, decorative: the note says it in words. */
export function SwitchLead({ locked, saving }: { locked: boolean; saving: boolean }) {
  if (saving) return <Loader2 aria-hidden data-labs-spinner className="size-3.5 shrink-0 animate-spin text-text-tertiary motion-reduce:animate-none" />;
  if (locked) return <Lock aria-hidden data-labs-lock className="size-3.5 shrink-0 text-text-tertiary" />;
  return null;
}

/** `STAPLE_LABS` in a sentence, drawn as the variable it is. */
function withVariable(text: string) {
  const parts = text.split("STAPLE_LABS");
  return parts.flatMap((part, index) => (index === 0 ? [part] : [<code key={index} className="font-mono">STAPLE_LABS</code>, part]));
}

/**
 * The lines under a row or a workspace's row: why it is locked, what a poll changed, the
 * refusal. `quiet`: a workspace's compact row keeps its reason for assistive tech only, its note
 * already says it.
 */
export function RowLines({ flag, reason, reasonId, press, quiet = false }: { flag: LabFlagReport; reason: string | null; reasonId: string; press: PressState; quiet?: boolean }) {
  const condition = rowCondition(flag);
  return (
    <>
      {reason ? (
        <p id={reasonId} data-labs-reason className={quiet ? "sr-only" : "mt-1.5 flex items-start gap-1.5 text-label text-text-secondary"}>
          {quiet ? null : condition === "env" ? <SquareTerminal aria-hidden className="mt-px size-3.5 shrink-0" /> : <CornerDownRight aria-hidden className="mt-px size-3.5 shrink-0" />}
          <span className="min-w-0">{withVariable(reason)}</span>
        </p>
      ) : null}
      {press.changed ? (
        <p data-labs-changed className="mt-1.5 flex items-start gap-1.5 text-label text-text-secondary">
          <RefreshCw aria-hidden className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0">{press.changed}</span>
        </p>
      ) : null}
      {press.error ? (
        <p role="alert" data-labs-error className="mt-1.5 text-label text-destructive">
          {press.error}
        </p>
      ) : null}
    </>
  );
}

/** The notices under a row: a flag waiting for the next start, and a sync conflict with its two answers. */
export function RowNotices({ flag, onResolve, compact = false }: { flag: LabFlagReport; onResolve: (take: "local" | "remote") => void; compact?: boolean }) {
  const conflict = conflictWords(flag);
  return (
    <>
      {rowCondition(flag) === "restart" ? (
        <Notice data-labs-restart="" icon={RotateCw} className={cn("mt-2 animate-in fade-in-0 duration-150 motion-reduce:animate-none", compact && "py-1.5")}>
          {restartNotice(flag)}
        </Notice>
      ) : null}
      {conflict ? (
        <Notice
          data-labs-conflict=""
          tone="warn"
          icon={AlertTriangle}
          className={cn("mt-2 animate-in fade-in-0 duration-150 motion-reduce:animate-none", compact && "py-1.5")}
          action={
            <>
              {[conflict.keep, conflict.take].map((answer) => (
                <Button
                  key={answer.take}
                  type="button"
                  variant="outline"
                  size="sm"
                  data-labs-resolve={answer.take}
                  onClick={() => onResolve(answer.take)}
                  className={cn("h-7 min-h-0 bg-card text-label", TAP)}
                >
                  {answer.label}
                </Button>
              ))}
            </>
          }
        >
          {conflict.text}
        </Notice>
      ) : null}
    </>
  );
}

export function FlagRow({
  flag,
  siblings,
  ws,
  me,
  now,
  press = IDLE_PRESS,
  onPress,
  onResolve,
  workspaces,
  defaultOpen = false,
  across,
  rowId,
}: {
  flag: LabFlagReport;
  /** The flags of the same scope and place: requirement titles. */
  siblings: readonly LabFlagReport[];
  /** The workspace a workspace flag is read in; null for a computer flag, and on All workspaces. */
  ws: string | null;
  me: string;
  now: Date;
  press?: PressState;
  onPress: (value: boolean) => void;
  onResolve: (take: "local" | "remote") => void;
  /** This computer's workspaces: an idea reference is drawn only when its workspace is here. */
  workspaces: readonly WorkspaceRef[];
  defaultOpen?: boolean;
  /** All workspaces: the count for the control cell, and each workspace's own row. */
  across?: { count: string; rows: ReactNode };
  rowId: string;
}) {
  const base = useId();
  const titleId = `${base}-title`;
  const summaryId = `${base}-summary`;
  const noteId = `${base}-note`;
  const reasonId = `${base}-reason`;
  const saving = useSlow(press.pending !== null);
  const view = switchView(flag, press.pending);
  // On All workspaces each workspace's row carries its own note; the experiment's line has none.
  const words = across ? { note: null, noteTitle: undefined, reason: null } : rowWords(flag, siblings, me, now, saving);
  const items = detailsItems(flag, siblings);
  const ideaWs = ideaWorkspace(flag.ideaRef, workspaces);
  const changed = across ? null : provenance(flag, me, now);
  const facts: Array<{ label: string; value: ReactNode; mono?: boolean }> = [
    { label: "When on", value: flag.whenOn },
    { label: "When off", value: flag.whenOff },
    { label: "Takes effect", value: takesEffectWords(flag) },
    { label: "Stored", value: storedWords(flag) },
  ];
  if (changed) facts.push({ label: "Changed", value: <span title={changed.title}>{changed.text}</span> });
  facts.push({
    label: "Command",
    value: across ? `staple labs on|off ${flag.id} --ws <workspace> --person` : commandFor(flag, ws),
    mono: true,
  });
  // The idea, only where its workspace is registered; a docs page for everybody. One row.
  const idea = ideaWs && flag.ideaRef ? flag.ideaRef : null;
  if (idea || flag.docsUrl) {
    facts.push({
      label: "Idea",
      value: (
        <span className="inline-flex flex-wrap gap-x-3">
          {idea && ideaWs ? (
            <a data-labs-idea className="underline decoration-border underline-offset-2 hover:text-foreground" href={ideaHref(typeof window === "undefined" ? "http://localhost/" : window.location.href, idea, ideaWs)}>
              Idea {idea}
            </a>
          ) : null}
          {flag.docsUrl ? (
            <a data-labs-docs className="underline decoration-border underline-offset-2 hover:text-foreground" href={flag.docsUrl} target="_blank" rel="noreferrer">
              Read more
            </a>
          ) : null}
        </span>
      ),
    });
  }
  const describedBy = [summaryId, words.note ? noteId : null, words.reason ? reasonId : null].filter(Boolean).join(" ");
  const stage = flag.stage === "beta" ? "beta" : "experimental";
  return (
    <li
      id={rowId}
      data-labs-flag={flag.id}
      data-labs-condition={rowCondition(flag)}
      data-labs-changed-row={press.changed ? "" : undefined}
      className={cn("@container scroll-mt-4 px-3 py-2.5 transition-colors duration-[240ms] motion-reduce:transition-none", press.tint && "bg-surface-hover")}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-0.5">
        <div className="col-start-1 row-start-1 flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span id={titleId} className="text-body font-medium text-foreground">
            {flag.title}
          </span>
          <StageTag stage={stage} />
        </div>
        <div className="col-start-2 row-start-1 flex h-6 items-center justify-end gap-2">
          {across ? (
            <span data-labs-across-count className="text-label text-text-secondary tabular-nums">
              {across.count}
            </span>
          ) : (
            <>
              <SwitchLead locked={view.locked} saving={saving} />
              <Switch
                checked={view.checked}
                disabled={view.locked}
                busy={press.pending !== null}
                aria-labelledby={titleId}
                aria-describedby={describedBy}
                data-labs-switch={flag.id}
                onCheckedChange={onPress}
              />
            </>
          )}
        </div>
        <p id={summaryId} className="col-span-2 col-start-1 row-start-2 max-w-[45rem] text-label text-muted-foreground @min-[34rem]:col-span-1">
          {flag.summary}
        </p>
        {words.note ? (
          <p
            id={noteId}
            data-labs-note
            title={words.noteTitle}
            className="col-span-2 col-start-1 row-start-3 text-label text-text-tertiary @min-[34rem]:col-span-1 @min-[34rem]:col-start-2 @min-[34rem]:row-start-2 @min-[34rem]:text-right @min-[34rem]:whitespace-nowrap"
          >
            {words.note}
          </p>
        ) : null}
      </div>
      {across ? null : <RowLines flag={flag} reason={words.reason} reasonId={reasonId} press={press} />}
      <Details
        className="mt-1.5"
        defaultOpen={defaultOpen}
        summary={
          <span data-labs-details-summary className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
            <span className="text-text-secondary">Details</span>
            <span className="sr-only">, {flag.title}</span>
            {items.map((item) => (
              <span key={item} className="text-text-tertiary">
                <span aria-hidden>· </span>
                {item}
              </span>
            ))}
          </span>
        }
      >
        <Facts className="pl-[18px]" items={facts} />
      </Details>
      {across ? across.rows : <RowNotices flag={flag} onResolve={onResolve} />}
    </li>
  );
}
