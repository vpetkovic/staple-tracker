/**
 * THE FOLLOW-UP SETTINGS, SHOWN. Under Settings → Follow-up findings, a card that redraws on
 * every edit (saved or not) with what the five settings do to sample tickets: the order an agent
 * picks work up in, what an autopilot run over an epic does with what it found, and when each
 * follow-up shows up in the Inbox.
 *
 * Every answer is followup-preview-model.ts's, which asks core's own follow-up functions; this
 * file only draws. Rows keep their key across settings, so a row that changes band slides there
 * (a FLIP), unless the reader prefers reduced motion.
 */
import { useContext, useId, useLayoutEffect, useRef, type RefObject } from "react";
import { SessionContext } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { FieldsGroupContext } from "../FieldsForm";
import {
  previewInbox,
  previewQueue,
  previewRun,
  previewSettings,
  previewSummary,
  sample,
  type PreviewBand,
  type PreviewRow,
  type RunStep,
} from "./followup-preview-model";

/** The workspace's prefix for the sample references, when the page knows it. */
export function useSamplePrefix(ws: string | undefined): string | undefined {
  const session = useContext(SessionContext);
  if (!session || !ws) return undefined;
  return session.workspaces.find((ref) => ref.slug === ws)?.prefix;
}

// ---------- motion ----------

export interface Place {
  top: number;
  left: number;
}

/** How far each row that stayed on screen moved, from where it was to where it is. */
export function flipDeltas(before: ReadonlyMap<string, Place>, after: ReadonlyMap<string, Place>): Array<{ key: string; dx: number; dy: number }> {
  const moves: Array<{ key: string; dx: number; dy: number }> = [];
  for (const [key, to] of after) {
    const from = before.get(key);
    if (!from) continue;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) moves.push({ key, dx, dy });
  }
  return moves;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Slide rows (`data-flip-key`) from where they were to where they are, and mark them a moment. */
function useFlip(root: RefObject<HTMLElement | null>, signature: string) {
  const places = useRef<Map<string, Place>>(new Map());
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const origin = element.getBoundingClientRect();
    const rows = new Map<string, HTMLElement>();
    const now = new Map<string, Place>();
    element.querySelectorAll<HTMLElement>("[data-flip-key]").forEach((row) => {
      const rect = row.getBoundingClientRect();
      rows.set(row.dataset.flipKey!, row);
      now.set(row.dataset.flipKey!, { top: rect.top - origin.top, left: rect.left - origin.left });
    });
    const moves = flipDeltas(places.current, now);
    places.current = now;
    if (moves.length === 0 || prefersReducedMotion()) return;
    const timers: number[] = [];
    const movedRows: HTMLElement[] = [];
    const animations: Animation[] = [];
    for (const { key, dx, dy } of moves) {
      const row = rows.get(key)!;
      const animation = row.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], {
        duration: 280,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      });
      if (animation) animations.push(animation);
      row.setAttribute("data-moved", "");
      movedRows.push(row);
      timers.push(window.setTimeout(() => row.removeAttribute("data-moved"), 900));
    }
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      animations.forEach((animation) => animation.cancel());
      movedRows.forEach((row) => row.removeAttribute("data-moved"));
    };
  }, [root, signature]);
}

// ---------- parts ----------

const ROW = "flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-label transition-shadow duration-500 motion-reduce:transition-none data-[moved]:ring-2 data-[moved]:ring-[var(--plain-tight-border)]";

function PriorityPill({ word, priority }: { word: string; priority: string }) {
  const urgent = priority === "high" || priority === "critical";
  return (
    <span
      data-followup-priority={priority}
      className={cn("shrink-0 rounded-full border px-1.5 text-caption leading-4 font-medium", !urgent && "text-text-secondary")}
      style={urgent ? { color: "var(--plain-tight-fg)", borderColor: "var(--plain-tight-border)" } : undefined}
    >
      {word}
    </span>
  );
}

function SampleRow({ row, dim = false }: { row: PreviewRow; dim?: boolean }) {
  return (
    <li data-flip-key={row.key} data-followup-preview-row={row.ref} className={ROW}>
      <span className={cn("shrink-0 font-mono tabular-nums", dim ? "text-text-tertiary" : "text-text-secondary")}>{row.ref}</span>
      <span className={cn("min-w-0 truncate", dim ? "text-text-secondary" : "text-foreground")} title={row.title}>
        {row.title}
      </span>
      {row.followUp ? (
        <span className="ml-auto flex min-w-0 shrink items-center gap-1.5">
          <PriorityPill word={row.followUp.word} priority={row.followUp.priority} />
          <span className="truncate text-caption text-text-tertiary" data-followup-from={row.followUp.foundIn}>
            from {row.followUp.foundIn}
          </span>
        </span>
      ) : null}
    </li>
  );
}

function Band({ band }: { band: PreviewBand }) {
  const surface =
    band.id === "plan"
      ? "border-l-2 border-foreground/50 pl-1"
      : band.id === "follow_up"
        ? "rounded-md border"
        : "pl-1";
  return (
    <div
      data-followup-band={band.id}
      className={cn("min-w-0", surface)}
      style={band.id === "follow_up" ? { backgroundColor: "var(--plain-tight-bg)", borderColor: "var(--plain-tight-border)" } : undefined}
    >
      <p
        className={cn("m-0 flex min-w-0 items-baseline gap-1.5 px-2 pt-1 text-caption font-medium", band.id === "follow_up" ? "" : "text-text-secondary")}
        style={band.id === "follow_up" ? { color: "var(--plain-tight-fg)" } : undefined}
      >
        <span className="shrink-0">{band.title}</span>
        <span className="min-w-0 truncate font-normal text-text-tertiary">{band.hint}</span>
      </p>
      <ol className="m-0 list-none p-0 pb-1" aria-label={band.title}>
        {band.rows.map((row) => (
          <SampleRow key={row.key} row={row} dim={band.id === "unqueued"} />
        ))}
      </ol>
    </div>
  );
}

function Step({ step, n }: { step: RunStep; n: number }) {
  const left = step.kind === "leave";
  return (
    <li data-followup-step={step.kind} data-followup-step-ref={step.ticket?.ref} className="flex min-w-0 items-start gap-2 py-1 text-label">
      <span
        aria-hidden
        className={cn(
          "mt-px flex size-[18px] shrink-0 items-center justify-center rounded-full border text-caption tabular-nums",
          left ? "border-dashed text-text-tertiary" : "text-text-secondary",
        )}
      >
        {n}
      </span>
      <span className={cn("min-w-0 flex-1", left ? "text-text-tertiary" : "text-foreground")}>
        <span className="block truncate" title={step.text}>
          {step.text}
        </span>
      </span>
      {step.tag ? (
        <span
          data-followup-step-tag=""
          className={cn("shrink-0 rounded-full border px-1.5 text-caption leading-4 tabular-nums", left ? "border-dashed text-text-tertiary" : "text-text-secondary")}
        >
          {step.tag}
        </span>
      ) : null}
    </li>
  );
}

// ---------- the card ----------

export function FollowUpPreview({ group, prefix }: { group: Pick<FieldsGroupContext, "dirty" | "valid" | "read" | "saved">; prefix?: string }) {
  const id = useId();
  const pickupRef = useRef<HTMLDivElement>(null);
  const s = sample(prefix);
  const settings = previewSettings(group.read, group.saved);
  const bands = previewQueue(settings.pickup, s);
  const run = previewRun(settings.policy, settings.cap, s, settings.queuePolicy);
  const inbox = previewInbox(settings.urgent, settings.staleDays, s);
  useFlip(pickupRef, bands.map((band) => `${band.id}:${band.rows.map((row) => row.key).join(",")}`).join("|"));
  const fallback = settings.fallbacks.length > 0;

  return (
    <section
      role="group"
      aria-labelledby={`${id}-title`}
      data-followup-preview=""
      data-followup-pickup={settings.pickup}
      data-followup-policy={settings.policy}
      className="@container mt-3 min-w-0 rounded-lg border bg-surface-sunken px-3 py-3 @min-[560px]:px-4"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pb-3">
        <h5 id={`${id}-title`} className="m-0 text-body font-medium">
          What happens with these settings
        </h5>
        <span className="text-label text-text-tertiary">Sample tickets</span>
        {group.dirty ? (
          <span data-followup-preview-unsaved="" className="ml-auto rounded-full border px-1.5 text-caption leading-4 font-medium" style={{ color: "var(--plain-tight-fg)", borderColor: "var(--plain-tight-border)" }}>
            Unsaved
          </span>
        ) : null}
        {fallback ? (
          <p data-followup-preview-invalid="" className="m-0 w-full text-label text-text-tertiary">
            A number above isn't valid yet, so this uses its saved value.
          </p>
        ) : null}
      </header>

      <div className="grid min-w-0 gap-4 @min-[560px]:grid-cols-2">
        <div ref={pickupRef} className="min-w-0" data-followup-preview-pickup="">
          <h6 className="m-0 pb-1.5 text-label font-medium text-text-secondary">Pickup order</h6>
          <div className="flex min-w-0 flex-col gap-1.5">
            {bands.map((band) => (
              <Band key={band.id} band={band} />
            ))}
          </div>
        </div>
        <div className="min-w-0" data-followup-preview-run="">
          <h6 className="m-0 flex min-w-0 items-baseline gap-1.5 pb-1.5 text-label font-medium text-text-secondary">
            <span className="shrink-0">Autopilot over</span>
            <span className="min-w-0 truncate">
              <span className="font-mono">{s.epicA.ref}</span> {s.epicA.title}
            </span>
          </h6>
          <ol className="m-0 list-none p-0" aria-label={`Autopilot over ${s.epicA.ref} ${s.epicA.title}`}>
            {run.steps.map((step, index) => (
              <Step key={step.key} step={step} n={index + 1} />
            ))}
          </ol>
          {run.strictBlocked ? (
            <p data-followup-preview-strict="" className="m-0 pt-1.5 text-caption" style={{ color: "var(--plain-tight-fg)" }}>
              Strict queue order is on: {s.epicB.ref} is still in your plan, so an {s.epicA.title} run leaves unqueued follow-ups unless started with an override.
            </p>
          ) : null}
          <p className="m-0 pt-1.5 text-caption text-text-tertiary">
            Blockers found in {s.epicA.title}'s tickets are always taken and never count. Goal runs drain follow-ups only while waiting on other work.
          </p>
        </div>
      </div>

      <div data-followup-preview-inbox="" className="mt-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2.5 text-label">
        <span className="font-medium text-text-secondary">Inbox</span>
        {inbox.map((line) => (
          <span key={line.key} data-followup-inbox={line.ref} data-followup-inbox-tone={line.tone} className="inline-flex min-w-0 items-center gap-1.5">
            <span className="font-mono text-text-secondary">{line.ref}</span>
            <PriorityPill word={line.word} priority={line.priority} />
            <span
              className={cn(line.tone === "never" ? "text-text-tertiary" : "text-foreground")}
              style={line.tone === "now" ? { color: "var(--plain-tight-fg)" } : undefined}
            >
              {line.when}
            </span>
          </span>
        ))}
      </div>

      <p aria-live="polite" className="sr-only" data-followup-preview-summary="">
        {previewSummary(settings, s)}
      </p>
    </section>
  );
}
