/** Small pieces the update dialog and the two Settings sections share. */
import { Check, Copy } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SEGMENT, SEGMENT_IDLE, SEGMENT_PRESSED, SEGMENT_TRACK } from "@/components/ui/segmented";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { getSkillDiff } from "@/lib/api";
import { useResource } from "@/lib/useStaple";
import { HARNESS_NAME, homePath, versionText } from "@/lib/update-text";
import type { SkillDiffLine, SkillLocation } from "@/lib/update-types";
import { cn } from "@/lib/utils";
import { copyText } from "@/settings/InviteBox";
import { CONTROL, TAP } from "@/settings/page/blocks";

/** The update surfaces' button: 32px at every width, 44px to a finger. */
export const BUTTON = cn(CONTROL, TAP);

/**
 * Text to copy, whole and selectable. Over plain http (a phone on the tailnet) there is no clipboard,
 * so the press selects it instead and says what to do.
 */
export function CopyBlock({ text, label = "Copy", className }: { text: string; label?: string; className?: string }) {
  const code = useRef<HTMLElement>(null);
  const [result, setResult] = useState<"idle" | "copied" | "fallback">("idle");
  const copy = async () => {
    const outcome = await copyText(text, navigator.clipboard, window.isSecureContext);
    if (outcome === "fallback" && code.current) window.getSelection()?.selectAllChildren(code.current);
    setResult(outcome);
  };
  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex min-w-0 items-start gap-2 rounded-lg border bg-surface-sunken py-1.5 pr-1.5 pl-3">
        <code ref={code} data-copy-text="" className="min-w-0 flex-1 self-center font-mono text-label whitespace-pre-wrap wrap-anywhere">
          {text}
        </code>
        <Button variant="outline" className={cn(BUTTON, "h-7 bg-card px-2 text-label")} onClick={() => void copy()}>
          {result === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
          {result === "copied" ? "Copied" : label}
        </Button>
      </div>
      {result === "fallback" ? <p role="status" className="mt-1 mb-0 text-label text-text-tertiary">The text is selected. Copy it with your keyboard or the selection menu.</p> : null}
    </div>
  );
}

export const TEXT_BUTTON = "relative min-h-0 rounded-sm text-label font-medium text-text-secondary underline decoration-border-strong underline-offset-2 before:absolute before:-inset-2 pointer-coarse:before:-inset-y-3.5 hover:text-foreground focus-ring disabled:opacity-60";

/** One choice of a few: a radio group, so the arrows move it and Tab passes it once. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  wide = false,
  hook,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** As wide as its column on a phone. */
  wide?: boolean;
  hook?: string;
}) {
  const at = options.findIndex((option) => option.value === value);
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-segmented={hook}
      className={cn(SEGMENT_TRACK, "max-w-full", wide && "max-md:flex max-md:min-w-0 max-md:flex-1", disabled && "opacity-60")}
      onKeyDown={(event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step || disabled) return;
        event.preventDefault();
        const next = (at + step + options.length) % options.length;
        onChange(options[next]!.value);
        event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
      }}
    >
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={index === at}
          // Not `disabled`: a choice that is being saved would drop the focus it was made with.
          aria-disabled={disabled || undefined}
          tabIndex={index === Math.max(at, 0) ? 0 : -1}
          data-option={option.value}
          onClick={() => index !== at && !disabled && onChange(option.value)}
          className={cn(SEGMENT, "min-w-0", wide && "max-md:flex-1", index === at ? SEGMENT_PRESSED : SEGMENT_IDLE)}
        >
          <span className="truncate">{option.label}</span>
        </button>
      ))}
    </div>
  );
}

export interface TimeWindow {
  start: string;
  end: string;
}

/** A field's text: 16px on a phone, where anything smaller makes the browser zoom in on focus. */
export const FIELD_TEXT = "h-8 min-h-0 text-base tabular-nums md:text-body";

/** Two times, "02:00 to 05:00". Both or neither: one alone is no window. */
export function WindowFields({ value, onChange, onDone, disabled = false, label }: { value: TimeWindow; onChange: (value: TimeWindow) => void; onDone?: (value: TimeWindow) => void; disabled?: boolean; label: string }) {
  const field = (end: "start" | "end", name: string) => (
    <label className={cn(TAP, "block [&>input]:relative")}>
      <Input
        type="time"
        aria-label={`${label}, ${name}`}
        data-window={end}
        value={value[end]}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, [end]: event.target.value })}
        className={cn(FIELD_TEXT, "w-[8.25rem] px-2 md:w-[6.75rem]")}
      />
    </label>
  );
  return (
    <span
      className="inline-flex items-center gap-1.5"
      // Done when the focus leaves the pair, not when it moves from one to the other.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onDone?.(value);
      }}
    >
      {field("start", "from")}
      <span className="text-label text-text-tertiary">to</span>
      {field("end", "until")}
    </span>
  );
}

// ---------------------------------------------------------------- a skill against Staple's copy

export type DiffRow = { kind: "pair"; left: SkillDiffLine | null; right: SkillDiffLine | null } | { kind: "gap"; hidden: number };

/** Unchanged lines kept on each side of a change. */
const CONTEXT = 3;

/** The diff as two columns: a run of removed lines beside the run that replaced it, long unchanged stretches folded. */
export function diffRows(lines: readonly SkillDiffLine[]): DiffRow[] {
  const rows: DiffRow[] = [];
  for (let at = 0; at < lines.length; ) {
    let end = at;
    if (lines[at]!.kind === "same") {
      while (end < lines.length && lines[end]!.kind === "same") end += 1;
      const run = lines.slice(at, end);
      const before = at === 0 ? 0 : CONTEXT;
      const after = end === lines.length ? 0 : CONTEXT;
      const hidden = run.length - before - after;
      const pair = (line: SkillDiffLine): DiffRow => ({ kind: "pair", left: line, right: line });
      if (hidden > 1) rows.push(...run.slice(0, before).map(pair), { kind: "gap", hidden }, ...run.slice(run.length - after).map(pair));
      else rows.push(...run.map(pair));
    } else {
      while (end < lines.length && lines[end]!.kind !== "same") end += 1;
      const run = lines.slice(at, end);
      const left = run.filter((line) => line.kind === "remove");
      const right = run.filter((line) => line.kind === "add");
      for (let row = 0; row < Math.max(left.length, right.length); row += 1) rows.push({ kind: "pair", left: left[row] ?? null, right: right[row] ?? null });
    }
    at = end;
  }
  return rows;
}

function DiffCell({ line, number }: { line: SkillDiffLine | null; number: number | null }) {
  const changed = line !== null && line.kind !== "same";
  return (
    <div
      data-diff={line?.kind ?? "none"}
      className={cn("flex min-w-0 gap-2 px-2", line === null && "bg-surface-sunken", changed && (line.kind === "add" ? "bg-[var(--plain-ok-bg)]" : "bg-[var(--plain-risk-bg)]"))}
    >
      <span aria-hidden className="w-7 shrink-0 text-right text-text-tertiary select-none">{number ?? ""}</span>
      {/* The sign, so the side is not told by colour alone. */}
      <span className="w-2 shrink-0 select-none">{changed ? (line.kind === "add" ? "+" : "-") : ""}</span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">{line?.text ?? ""}</span>
    </div>
  );
}

export function SkillDiffView({ lines }: { lines: readonly SkillDiffLine[] }) {
  return (
    <div data-skill-diff="" className="overflow-hidden rounded-lg border font-mono text-caption leading-5">
      <div className="grid grid-cols-2 divide-x border-b bg-surface-sunken font-sans text-label text-text-secondary">
        <span className="px-3 py-1.5">Your copy</span>
        <span className="px-3 py-1.5">Staple&apos;s copy</span>
      </div>
      {diffRows(lines).map((row, at) =>
        row.kind === "gap" ? (
          <p key={at} className="m-0 border-y bg-surface-sunken px-3 py-0.5 text-center font-sans text-label text-text-tertiary">{row.hidden} unchanged lines</p>
        ) : (
          <div key={at} className="grid grid-cols-2 divide-x">
            <DiffCell line={row.left} number={row.left?.oldNo ?? null} />
            <DiffCell line={row.right} number={row.right?.newNo ?? null} />
          </div>
        ),
      )}
    </div>
  );
}

/** What a person changed in one skill, side by side with the copy this version of Staple ships. Read only. */
export function SkillDiffDialog({ skill, version, onClose }: { skill: Pick<SkillLocation, "harness" | "path">; version: string; onClose: () => void }) {
  const diff = useResource(() => getSkillDiff(skill.path), [skill.path], () => {});
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent data-skill-diff-dialog="" className="flex max-h-[calc(100dvh-4rem)] flex-col gap-3 sm:max-w-[57.5rem] max-md:max-h-dvh max-md:px-4">
        <div className="shrink-0 pr-8">
          <DialogTitle>Your changes in {HARNESS_NAME[skill.harness]}</DialogTitle>
          <DialogDescription className="text-label">
            <span className="font-mono wrap-anywhere">{homePath(skill.path)}</span> beside the copy in {versionText(version)}. Read only.
          </DialogDescription>
        </div>
        <div className="staple-momentum min-h-0 flex-1 overflow-y-auto">
          {diff.error ? (
            <p role="alert" className="m-0 text-body text-destructive">{diff.error.message}</p>
          ) : !diff.data ? (
            <p role="status" className="m-0 text-body text-text-secondary">Comparing the two…</p>
          ) : diff.data.identical ? (
            <p className="m-0 text-body text-text-secondary">The two copies are the same.</p>
          ) : (
            <SkillDiffView lines={diff.data.lines} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
