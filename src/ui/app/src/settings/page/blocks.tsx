/**
 * THE SETTINGS PAGE'S BUILDING BLOCKS. Every section page is made of these and nothing else, so
 * ten pages read as one screen:
 *
 *   PageGroup   a titled group: heading, optional hint beside it, optional action at the right
 *   Rows / Row  ONE bordered list of rows per group (the Integrations page's list)
 *   FieldRow    a setting as a row: name and what it does on the left, its control on the right
 *   Switch      on/off, for a setting that is a yes or a no
 *   StateChip   a small state with a dot: Connected, Off, Needs attention
 *   Notice      one line that something is so: read-only here, could not refresh, a warning
 *   EmptyState  nothing here yet, and the one thing to do about it
 *   Details     diagnostics behind a disclosure; Facts is the label/value list inside it
 *   PageFooter  the bar pinned to the pane's bottom edge (Save / Discard)
 *
 * Sizes: controls are the desk's size at every width (`CONTROL`, 32px); on a touch screen the
 * tap grows to 44px through an invisible area (`TAP`), never through a taller control. Text is
 * `text-body` (13px) for rows and `text-label` (12px) for secondary lines.
 */
import { createContext, useContext, useId, useLayoutEffect, useRef, type ComponentType, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** A control's height at every width. Pair with `TAP` on anything pressable. */
export const CONTROL = "h-8 min-h-0 text-body";
/** A small icon button inside a row (24px drawn). */
export const ICON_BUTTON =
  "relative inline-flex size-6 min-h-0 shrink-0 items-center justify-center rounded-md text-text-tertiary before:absolute before:-inset-1 pointer-coarse:before:-inset-3 hover:bg-surface-active hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-50";
/** Grows the tap area without growing the control. The element must be `relative`. */
export const TAP = "relative before:absolute before:-inset-y-1 before:inset-x-0 pointer-coarse:before:-inset-y-2";

/** A button in a row: the desk's size at every width, the tap grown on touch. */
export const ROW_BUTTON = `${CONTROL} ${TAP}`;

export function PageGroup({
  title,
  hint,
  action,
  children,
  className,
  ...rest
}: {
  title: ReactNode;
  /** A few words beside the title: what the group is, a count, who it applies to. */
  hint?: ReactNode;
  /** One control at the right of the heading row. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("min-w-0", className)} {...rest}>
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 px-0.5 pb-1.5">
        <h4 id={id} className="text-body font-medium">
          {title}
        </h4>
        {hint ? <span className="min-w-0 text-label text-text-tertiary">{hint}</span> : null}
        {action ? <span className="ml-auto flex shrink-0 items-center gap-1.5">{action}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** One bordered list. Rows are divided by hairlines; the list never has a second border inside. */
export function Rows({ children, className, ...rest }: { children: ReactNode; className?: string } & Record<`data-${string}`, string | undefined>) {
  return (
    <ul className={cn("m-0 list-none divide-y overflow-hidden rounded-lg border bg-surface-raised p-0", className)} {...rest}>
      {children}
    </ul>
  );
}

/**
 * A row: what it is on the left (icon, title, a secondary line under or beside it), its state
 * and controls on the right. `below` spans the row's full width under the first line, for a
 * reason, an inline editor or a disclosure's content.
 */
export function Row({
  icon,
  title,
  aside,
  secondary,
  trailing,
  below,
  className,
  ...rest
}: {
  icon?: ReactNode;
  title: ReactNode;
  /** Beside the title on the same line, muted: an id, a tag. */
  aside?: ReactNode;
  /** Under the title, muted: one sentence at most. */
  secondary?: ReactNode;
  /** Right edge: a state chip, a count, a switch, a menu button. */
  trailing?: ReactNode;
  below?: ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <li className={cn("px-3 py-1.5", className)} {...rest}>
      <div className="flex min-h-6 items-center gap-2.5">
        {icon ? <span className="flex size-4 shrink-0 items-center justify-center text-text-tertiary [&_svg]:size-4">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate text-body">{title}</span>
            {aside ? <span className="min-w-0 truncate text-label text-text-tertiary">{aside}</span> : null}
          </div>
          {secondary ? <div className="text-label text-text-tertiary">{secondary}</div> : null}
        </div>
        {trailing ? <div className="flex shrink-0 items-center gap-2">{trailing}</div> : null}
      </div>
      {below ? <div className={cn("pt-1.5 pb-0.5", icon && "pl-[1.625rem]")}>{below}</div> : null}
    </li>
  );
}

/**
 * A setting as a row. Wide, the control sits at the right of its name and description; narrow
 * (the container, not the viewport), it drops under them. `changed` marks a value that differs
 * from the default, or says who changed it; `actions` is for that row's own Reset.
 */
export function FieldRow({
  label,
  htmlFor,
  description,
  control,
  error,
  note,
  changed = false,
  actions,
  stacked = false,
  inline = false,
  className,
  ...rest
}: {
  label: ReactNode;
  htmlFor?: string;
  description?: ReactNode;
  control: ReactNode;
  /** Why the value was refused. Announced. */
  error?: ReactNode;
  /** A line under the control: a state the control alone cannot say. */
  note?: ReactNode;
  changed?: ReactNode;
  actions?: ReactNode;
  /** The control IS the content (a list of described choices): it sits under the label at every width. */
  stacked?: boolean;
  /** The control is small enough for a phone (a switch, a short menu): it stays at the right at every width. */
  inline?: boolean;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  const side = !stacked;
  const noted = <p className={cn("w-full text-label text-text-tertiary", side && "@min-[34rem]:text-right")}>{note}</p>;
  return (
    <li className={cn("@container px-3 py-2.5", className)} {...rest}>
      <div className={cn("flex gap-x-6 gap-y-2", inline ? "flex-row" : "flex-col", side && "@min-[34rem]:flex-row", (inline || side) && (description ? "@min-[34rem]:items-start" : "@min-[34rem]:items-center"), inline && (description ? "items-start" : "items-center"))}>
        <div className="min-w-0 flex-1">
          <div className="flex min-h-6 flex-wrap items-center gap-x-2">
            <label htmlFor={htmlFor} className="text-body font-medium">
              {label}
            </label>
            {changed ? (
              <span className="text-label text-text-tertiary" title={changed === true ? "Differs from the default" : undefined}>
                {changed === true ? "Changed" : changed}
              </span>
            ) : null}
          </div>
          {description ? <p className="max-w-readable text-label text-muted-foreground">{description}</p> : null}
        </div>
        <div className={cn("flex min-w-0 shrink-0 flex-col gap-1", side && "@min-[34rem]:w-64 @min-[34rem]:items-end")}>
          <div className={cn("flex w-full min-w-0 items-center gap-2", inline && "min-h-6 justify-end", side && "@min-[34rem]:justify-end")}>
            {control}
            {actions}
          </div>
          {note && !inline ? noted : null}
        </div>
      </div>
      {/* Beside a small control there is no room for a sentence: it goes under the row. */}
      {note && inline ? <div className="pt-1">{noted}</div> : null}
      {error ? (
        <p role="alert" className="pt-1.5 text-label text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * On or off. A setting that applies at once flips it directly; a drafted one flips the draft.
 *
 * A switch that cannot be pressed (`disabled`: locked by the environment, waiting on another
 * setting, a write under way) stays in the tab order with `aria-disabled`, so a screen reader
 * still reaches it and reads why; a press, Space or Enter does nothing. Locked and on is drawn
 * at half strength; locked and off is drawn hollow, because the off track at half strength all
 * but disappears in light mode. In dark mode the off thumb is a light grey, so it is lighter
 * than its track (the page's own background would be darker than the track it sits on).
 *
 * `busy` (a write under way) is not a lock: the switch keeps its look, says `aria-busy`, and
 * takes no second press until the write answers.
 */
export function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  busy = false,
  id,
  label,
  ...rest
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  /** A write is under way: presses wait for it, and nothing about the look changes. */
  busy?: boolean;
  id?: string;
  /** The accessible name when no visible label points at `id`. */
  label?: string;
  /** The ids of the sentences that describe it (what it does, why it was refused). */
  "aria-describedby"?: string;
  "aria-labelledby"?: string;
  "aria-invalid"?: boolean;
  title?: string;
} & Record<`data-${string}`, string | undefined>) {
  const hollow = disabled && !checked;
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-busy={busy || undefined}
      data-switch-state={hollow ? "locked-off" : disabled ? "locked-on" : checked ? "on" : "off"}
      onClick={() => {
        if (!disabled && !busy) onCheckedChange(!checked);
      }}
      className={cn(
        // A border would shrink the 44px target (`before:` insets are measured from the padding
        // box), so the hollow look draws its hairline as an inset ring instead.
        "relative inline-flex h-[18px] min-h-0 w-8 shrink-0 items-center rounded-full px-px transition-colors duration-150 focus-ring motion-reduce:transition-none",
        "before:absolute before:-inset-2 pointer-coarse:before:-inset-y-[14px]",
        hollow ? "bg-transparent ring-1 ring-border-strong ring-inset" : checked ? "bg-primary" : "bg-surface-active",
        // Forced colours drop the fills: the on track keeps an outline so on and off still differ.
        "forced-colors:border forced-colors:border-[ButtonText]",
        checked && !hollow && "forced-colors:bg-[Highlight] forced-colors:forced-color-adjust-none",
        disabled && "cursor-not-allowed",
        disabled && !hollow && "opacity-50",
      )}
      {...rest}
    >
      <span
        aria-hidden
        className={cn(
          "block size-3.5 rounded-full shadow-sm transition-transform duration-150 motion-reduce:transition-none",
          hollow ? "bg-[var(--ds-gray-500)] shadow-none" : checked ? "bg-background" : "bg-background dark:bg-[var(--ds-gray-800)]",
          "forced-colors:forced-color-adjust-none",
          checked && !hollow ? "forced-colors:bg-[HighlightText]" : "forced-colors:bg-[ButtonText]",
          checked ? "translate-x-[16px]" : "translate-x-0",
        )}
      />
    </button>
  );
}

/** `info`: under way or waiting for you, and nothing is wrong. */
export type Tone = "neutral" | "info" | "ok" | "warn" | "danger";

const TONE_DOT: Record<Tone, string> = {
  neutral: "bg-text-tertiary",
  info: "bg-[var(--status-task-in_progress)]",
  ok: "bg-[var(--plain-ok-fg)]",
  warn: "bg-[var(--plain-tight-fg)]",
  danger: "bg-[var(--plain-risk-fg)]",
};

/** A state in two or three words, with a dot that says how it is going. */
export function StateChip({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span data-tone={tone} className={cn("inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border bg-surface-sunken px-2 text-label text-text-secondary", className)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", TONE_DOT[tone])} />
      {children}
    </span>
  );
}

const NOTICE_TONE: Record<Tone, string> = {
  neutral: "border-border bg-surface-sunken text-text-secondary",
  info: "border-border bg-surface-sunken text-text-secondary",
  ok: "border-[var(--plain-ok-border)] bg-[var(--plain-ok-bg)] text-[var(--plain-ok-fg)]",
  warn: "border-[var(--plain-tight-border)] bg-[var(--plain-tight-bg)] text-[var(--plain-tight-fg)]",
  danger: "border-[var(--plain-risk-border)] bg-[var(--plain-risk-bg)] text-[var(--plain-risk-fg)]",
};

/** One line that something is so, with at most one thing to do about it. */
export function Notice({
  tone = "neutral",
  icon: Icon,
  children,
  action,
  className,
  ...rest
}: {
  tone?: Tone;
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border px-3 py-2 text-label", NOTICE_TONE[tone], className)}
      {...rest}
    >
      {Icon ? <Icon aria-hidden className="size-3.5 shrink-0" /> : null}
      <div className="min-w-0 flex-1">{children}</div>
      {action ? <div className="flex shrink-0 items-center gap-1.5">{action}</div> : null}
    </div>
  );
}

/** Nothing here yet: what that means in one sentence, and the one thing to do. */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  className,
  ...rest
}: {
  icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
} & Record<`data-${string}`, string | undefined>) {
  return (
    <div className={cn("flex flex-col items-start gap-1.5 rounded-lg border border-dashed px-4 py-4", className)} {...rest}>
      {Icon ? <Icon aria-hidden className="mb-0.5 size-4 text-text-tertiary" /> : null}
      <p className="text-body font-medium">{title}</p>
      {children ? <div className="max-w-readable text-label text-muted-foreground">{children}</div> : null}
      {action ? <div className="flex flex-wrap items-center gap-2 pt-1.5">{action}</div> : null}
    </div>
  );
}

/** Diagnostics and anything else a person rarely needs: closed until asked for. */
export function Details({ summary, children, className, defaultOpen = false }: { summary: ReactNode; children: ReactNode; className?: string; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen || undefined} className={cn("group/details", className)}>
      <summary className="relative inline-flex min-h-0 cursor-pointer list-none items-center gap-1 rounded text-label text-text-tertiary before:absolute before:-inset-2 pointer-coarse:before:-inset-y-3.5 hover:text-foreground focus-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-3.5 transition-transform group-open/details:rotate-90" />
        {summary}
      </summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}

/** Label and value pairs. Values that are ids or addresses are `mono`. */
export function Facts({ items, className }: { items: ReadonlyArray<{ label: string; value: ReactNode; mono?: boolean }>; className?: string }) {
  return (
    <dl className={cn("m-0 grid grid-cols-[minmax(7rem,max-content)_1fr] gap-x-4 gap-y-1 text-label", className)}>
      {items.map((item) => (
        <div key={item.label} className="contents">
          <dt className="text-text-tertiary">{item.label}</dt>
          <dd className={cn("m-0 min-w-0 break-words text-text-secondary", item.mono && "font-mono")}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Where a page's footer is drawn. The shell provides an element under the section's scroll
 * area, so the bar sits at the pane's bottom edge whether the page is long or short. With no
 * slot (a page rendered on its own, a string render in a test) the footer falls back to a
 * sticky bar at the end of the page.
 */
export const PageFooterSlot = createContext<HTMLElement | null>(null);

/**
 * The bar at the bottom edge of the section's pane (Save / Discard): as wide as the pane and
 * flush with its edge. Render it as the LAST child of the page, and only while there is
 * something to save. The pane's padding reaches it as `--settings-pad-x` / `--settings-pad-b`.
 */
export function PageFooter({ children, className, ...rest }: { children: ReactNode; className?: string } & Record<`data-${string}`, string | undefined>) {
  const slot = useContext(PageFooterSlot);
  const ref = useRef<HTMLDivElement>(null);
  /**
   * The bar exists only while there is something to save, so pressing Save or Discard removes
   * the very button that has focus. Hand focus to the section's heading instead of letting it
   * fall to the dialog: the next Tab then starts at the top of the page that was just saved.
   */
  useLayoutEffect(() => {
    const bar = ref.current;
    return () => {
      const active = document.activeElement;
      // Save disables itself while it writes, which already dropped focus to the dialog.
      const dropped = active === document.body || (active instanceof HTMLElement && active.matches("[data-settings-dialog]"));
      if (!bar || !(bar.contains(active) || dropped)) return;
      document.querySelector<HTMLElement>('[data-settings-content]:not([hidden]) [id^="settings-category-"]')?.focus({ preventScroll: true });
    };
  }, []);
  const bar = (
    <div
      ref={ref}
      className={cn(
        "z-[1] flex flex-wrap items-center gap-2 border-t bg-surface-raised px-[var(--settings-pad-x,0px)] py-2.5",
        "pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-8px_12px_-10px_var(--elevation)]",
        // In the shell's slot it is simply the pane's last row; on its own it sticks to the scroll edge.
        !slot && "sticky bottom-0 mt-4 -mx-[var(--settings-pad-x,0px)] -mb-[var(--settings-pad-b,0px)]",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
  return slot ? createPortal(bar, slot) : bar;
}
