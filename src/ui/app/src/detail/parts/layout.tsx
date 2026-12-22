/**
 * The layout primitives every part of the detail is built from, so the frame, the tabs and the
 * record pages read as one design (STA-810 §6, "one vocabulary for content"):
 *
 *   SectionHeading   one heading: 13px semibold in the text colour, its count and its action on
 *                    the same line. A semantic `h3` unless told otherwise.
 *   DetailCard       a frame, for things that are OBJECTS only: the gate, a comment, a code
 *                    block, a canvas, a group of figures. Never around a list or a section.
 *   DetailRows/Row   one row for tasks, links, relations and files: a hover fill, no box.
 *   FactsLine/Fact   the header's line of facts: 28px borderless buttons that read as text.
 *   DetailNotice     the notice slot's one shape, in five tones.
 *   DetailQuote      an excerpt (worklog, instructions) behind a left rule, not in a box.
 *   StatGroup/Stat   figures side by side in one hairline frame.
 *   DetailEmptyState nothing here: one quiet line (`inline`) or a framed block (`block`).
 *
 * Tokens only. No colour, radius or type size here that the token sheets do not define.
 */
import { ChevronDown } from "lucide-react";
import { forwardRef, type ComponentProps, type ReactNode } from "react";
import { cn } from "./cn";

// ─────────────────────────────────────────────────────────────── heading

/**
 * A section heading in sentence case, never ALL CAPS: 13px semibold in the text colour, so a
 * long tab has a visible outline. `count` follows the words in the tertiary grey; `action` sits
 * at the right end of the same line ("Show all", "Link", "Full worklog").
 */
export function SectionHeading({
  children,
  as: Tag = "h3",
  count,
  action,
  id,
  className,
}: {
  children: ReactNode;
  as?: "h2" | "h3" | "h4";
  /** A plain count after the words; nothing is drawn for null or undefined. */
  count?: number | string | null;
  action?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <div className={cn("mb-2 flex min-h-6 min-w-0 items-center gap-2", className)} data-section-heading="">
      <Tag id={id} className="m-0 min-w-0 truncate text-body font-semibold text-foreground">
        {children}
      </Tag>
      {count !== undefined && count !== null ? (
        <span className="shrink-0 text-label text-text-tertiary tabular-nums" data-section-count="">
          {count}
        </span>
      ) : null}
      {action ? <div className="ml-auto flex shrink-0 items-center gap-1 text-label text-text-secondary">{action}</div> : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── card

/**
 * A card: the raised surface, a 12px radius and a hairline border. No shadow. Kept for things
 * that are objects (a gate, a comment, a code block, a canvas, a stat group); a list or a
 * section is never boxed. `padded` (the default) gives it the standard 16px inset; pass `false`
 * for a card whose rows reach the edges.
 */
export function DetailCard({
  padded = true,
  className,
  children,
  ...rest
}: { padded?: boolean } & ComponentProps<"div">) {
  return (
    <div data-detail-card="" className={cn("min-w-0 rounded-xl border border-border bg-surface-raised", padded && "p-4", className)} {...rest}>
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── rows

/**
 * The list a set of rows sits in. Pulled out by the rows' own 8px inset, so the row text lines
 * up with the section heading above it while the hover fill reaches past it.
 */
export function DetailRows({ className, children, ...rest }: ComponentProps<"ul">) {
  return (
    <ul data-detail-rows="" className={cn("-mx-2 m-0 flex list-none flex-col p-0", className)} {...rest}>
      {children}
    </ul>
  );
}

type RowTarget =
  | { href: string; onClick?: never; external?: boolean }
  | { onClick: () => void; href?: never; external?: never }
  | { href?: never; onClick?: never; external?: never };

/**
 * One row of a list: a lead mark, the title (one line, truncated), an optional second line,
 * then quiet meta, the reference and a trailing slot. A link when given `href`, a button when
 * given `onClick`, else static. No border and no card: the hover fill is the only frame.
 */
export function DetailRow({
  lead,
  title,
  sub,
  meta,
  reference,
  trailing,
  done = false,
  label,
  className,
  href,
  onClick,
  external,
  ...data
}: {
  lead?: ReactNode;
  title: ReactNode;
  /** A second line under the title; the row grows to two lines. */
  sub?: ReactNode;
  meta?: ReactNode;
  /** The record's number, in the quietest register. Never truncates. */
  reference?: ReactNode;
  trailing?: ReactNode;
  /** A finished thing: the title steps back to the secondary colour. */
  done?: boolean;
  /** The accessible name when the visible text is not enough. */
  label?: string;
  className?: string;
} & RowTarget & { [key: `data-${string}`]: string | undefined }) {
  const two = sub !== undefined && sub !== null;
  const body = (
    <>
      {lead ? <span className={cn("flex shrink-0 items-center text-text-secondary", two && "mt-0.5 self-start")}>{lead}</span> : null}
      {two ? (
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className={cn("min-w-0 truncate text-body", done ? "text-text-secondary" : "text-foreground")}>{title}</span>
          <span className="min-w-0 truncate text-label text-text-secondary">{sub}</span>
        </span>
      ) : (
        <span className={cn("min-w-0 flex-1 truncate text-body", done ? "text-text-secondary" : "text-foreground")}>{title}</span>
      )}
      {meta ? <span className="shrink-0 text-label whitespace-nowrap text-text-secondary">{meta}</span> : null}
      {reference ? <span className="shrink-0 text-label whitespace-nowrap text-text-tertiary tabular-nums">{reference}</span> : null}
      {trailing ? <span className="flex shrink-0 items-center gap-1">{trailing}</span> : null}
    </>
  );
  const rowClass = cn(
    "flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left",
    two ? "min-h-11 py-1.5" : "min-h-9",
    (href || onClick) && "focus-ring hover:bg-surface-hover",
    className,
  );
  return (
    <li className="min-w-0" {...data}>
      {href ? (
        <a href={href} aria-label={label} className={rowClass} {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}>
          {body}
        </a>
      ) : onClick ? (
        <button type="button" aria-label={label} onClick={onClick} className={rowClass}>
          {body}
        </button>
      ) : (
        <div className={rowClass} aria-label={label}>
          {body}
        </div>
      )}
    </li>
  );
}

// ─────────────────────────────────────────────────────────────── facts

/**
 * A fact's look, shared with the editors that ARE facts (InlineProperties' `fact` variant):
 * 28px, 8px across, no border, so the line reads as text, with a hover fill. Under a finger an
 * invisible `::before` reaches 44px, so the line never grows (the touch ruling: controls at
 * desk size, reached at 44px).
 *
 * Sizes are arbitrary values (`text-[13px]`), not the `text-body` token: a Select trigger
 * merges these through the shared `cn`, which drops a size token beside a colour (parts/cn.ts).
 */
export const FACT_CLASS =
  "focus-ring relative inline-flex h-7 max-w-[16.25rem] min-w-0 shrink-0 items-center gap-1.5 rounded-md border-0 bg-transparent px-2 py-0 text-[13px] whitespace-nowrap md:text-[13px] data-[size=sm]:h-7 text-foreground shadow-none hover:bg-surface-hover data-[state=open]:bg-surface-hover pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']";

/**
 * A Select trigger drawn as a fact: its own trailing chevron becomes the fact's caret, shown on
 * hover, focus or while its menu is open.
 */
export const FACT_CARET_CLASS =
  "[&>svg:last-child]:size-3 [&>svg:last-child]:opacity-0 [&>svg:last-child]:transition-opacity hover:[&>svg:last-child]:opacity-60 focus-visible:[&>svg:last-child]:opacity-60 data-[state=open]:[&>svg:last-child]:opacity-60";

/**
 * The facts line: wraps, and is pulled out by a fact's own 8px so its first word lines up with
 * the title. A `group` with a name, so a screen reader hears it as one set.
 */
export function FactsLine({ className, children, label = "Facts", ...rest }: ComponentProps<"div"> & { label?: string }) {
  return (
    <div role="group" aria-label={label} data-detail-facts="" className={cn("-mx-2 flex min-w-0 flex-wrap items-center gap-0.5", className)} {...rest}>
      {children}
    </div>
  );
}

/**
 * One fact as a button. Its accessible name says the property, the value and what pressing it
 * does ("Priority: Medium. Change priority"), because the visible text is the value alone.
 * `quiet` for an absence that is still information (Unassigned); `caret` for a fact that opens
 * a menu, its caret shown on hover and focus.
 */
export const FactItem = forwardRef<
  HTMLButtonElement,
  ComponentProps<"button"> & { property: string; value: string; verb?: string; quiet?: boolean; caret?: boolean }
>(function FactItem({ property, value, verb, quiet = false, caret = false, className, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-fact={property.toLowerCase()}
      aria-label={`${property}: ${value}.${verb ? ` ${verb}` : ""}`}
      className={cn("group/fact", FACT_CLASS, quiet && "text-text-secondary", className)}
      {...rest}
    >
      {children}
      {caret ? (
        <ChevronDown
          aria-hidden
          data-fact-caret=""
          className="-ml-0.5 size-3 shrink-0 opacity-0 transition-opacity group-hover/fact:opacity-60 group-focus-visible/fact:opacity-60 group-data-[state=open]/fact:opacity-60"
        />
      ) : null}
    </button>
  );
});

/**
 * A fact that is not a control (a value the reader cannot change here): the same 28px box and
 * 8px inset with no hover, its property said to a screen reader before the value.
 */
export function FactText({ property, className, children }: { property: string; className?: string; children: ReactNode }) {
  return (
    <span data-fact={property.toLowerCase()} className={cn("inline-flex h-7 max-w-[16.25rem] min-w-0 shrink-0 items-center gap-1.5 px-2 text-body whitespace-nowrap text-foreground", className)}>
      <span className="sr-only">{property}: </span>
      {children}
    </span>
  );
}

/**
 * The hairline between the facts that say what it is and the facts that say how it is going.
 * Not on a phone, where the line wraps and a hairline would end a row.
 */
export function FactSeparator() {
  return <span aria-hidden data-fact-separator="" className="mx-1 h-3.5 w-px shrink-0 bg-border max-md:hidden" />;
}

// ─────────────────────────────────────────────────────────────── notice

export type NoticeTone = "review" | "blocked" | "live" | "ok" | "neutral";

const NOTICE_TONE: Record<NoticeTone, string> = {
  review:
    "border-[color-mix(in_oklab,var(--status-task-in_review)_32%,transparent)] bg-[color-mix(in_oklab,var(--status-task-in_review)_6%,var(--card))] [&>[data-notice-icon]]:text-[var(--status-task-icon-in_review)]",
  blocked:
    "border-[color-mix(in_oklab,var(--status-task-blocked)_35%,transparent)] bg-[color-mix(in_oklab,var(--status-task-blocked)_6%,var(--card))] [&>[data-notice-icon]]:text-[var(--status-task-blocked)]",
  live: "border-[color-mix(in_oklab,var(--status-task-in_progress)_30%,transparent)] bg-[color-mix(in_oklab,var(--status-task-in_progress)_5%,var(--card))] [&>[data-notice-icon]]:text-[var(--status-task-in_progress)]",
  ok: "border-[var(--plain-ok-border)] bg-[var(--plain-ok-bg)] dark:border-[color-mix(in_oklab,var(--plain-ok-fg)_40%,transparent)] [&>[data-notice-icon]]:text-[var(--plain-ok-fg)]",
  neutral: "border-border bg-surface-sunken [&>[data-notice-icon]]:text-text-secondary",
};

/**
 * The notice slot's one shape: a 10px radius, 12px across, an icon, one sentence, an optional
 * second line, and its actions at the right. Five tones. A live region (`status`), so a notice
 * that appears is read out without taking the focus; pass `role="alert"` for a refusal.
 */
export function DetailNotice({
  tone = "neutral",
  icon,
  title,
  detail,
  actions,
  className,
  children,
  role = "status",
  ...data
}: {
  tone?: NoticeTone;
  icon?: ReactNode;
  /** The one sentence. */
  title: ReactNode;
  /** The optional second line. */
  detail?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** A body under the sentence (the gate's rows); most notices have none. */
  children?: ReactNode;
  role?: "status" | "alert" | "none";
} & { [key: `data-${string}`]: string | undefined }) {
  return (
    <div
      role={role === "none" ? undefined : role}
      data-detail-notice={tone}
      className={cn("flex min-w-0 items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-body", NOTICE_TONE[tone], className)}
      {...data}
    >
      {icon ? (
        <span aria-hidden data-notice-icon="" className="mt-0.5 flex size-4 shrink-0 items-center justify-center [&>svg]:size-4">
          {icon}
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="m-0 text-foreground wrap-anywhere">{title}</p>
        {detail ? <p className="m-0 mt-0.5 text-label leading-[18px] text-text-secondary wrap-anywhere">{detail}</p> : null}
        {children}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── quote

/**
 * An excerpt behind a left rule, not in a box: the worklog under "Where the work stands", an
 * instruction. `by` is the attribution line above it (who, when, which version).
 */
export function DetailQuote({ by, className, children, ...rest }: { by?: ReactNode } & ComponentProps<"blockquote">) {
  return (
    <blockquote data-detail-quote="" className={cn("m-0 min-w-0 border-l-2 border-border-strong py-0.5 pl-3.5", className)} {...rest}>
      {by ? <div className="mb-1 flex min-w-0 flex-wrap items-center gap-1.5 text-label text-text-secondary">{by}</div> : null}
      <div className="min-w-0 text-body text-text-secondary wrap-anywhere">{children}</div>
    </blockquote>
  );
}

// ─────────────────────────────────────────────────────────────── stats

/**
 * Figures side by side in one hairline frame (Time's forecast, For agents' context). The
 * columns stack under a narrow container, each divided from the next by the same hairline.
 */
export function StatGroup({ className, children, label, ...rest }: ComponentProps<"div"> & { label?: string }) {
  return (
    <div className="@container min-w-0">
      <div
        role={label ? "group" : undefined}
        aria-label={label}
        data-stat-group=""
        className={cn(
          "grid min-w-0 grid-cols-1 overflow-hidden rounded-xl border border-border @md:auto-cols-fr @md:grid-flow-col",
          "[&>*+*]:border-t [&>*+*]:border-border @md:[&>*+*]:border-t-0 @md:[&>*+*]:border-l",
          className,
        )}
        {...rest}
      >
        {children}
      </div>
    </div>
  );
}

/** One figure: its name, the figure at 18px, and a quiet line under it. */
export function Stat({ label, value, note, icon }: { label: ReactNode; value: ReactNode; note?: ReactNode; icon?: ReactNode }) {
  return (
    <div data-stat="" className="min-w-0 px-4 py-3.5">
      <div className="flex min-w-0 items-center gap-1.5 text-label text-text-secondary">
        {icon}
        <span className="min-w-0 truncate">{label}</span>
      </div>
      <div className="mt-1 text-heading font-semibold text-foreground tabular-nums">{value}</div>
      {note ? <div className="mt-0.5 text-label leading-[18px] text-text-secondary">{note}</div> : null}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── empty

/**
 * Nothing here. `inline` is one quiet line inside a section, with its action beside it where
 * the app has one. `block` is a whole tab with nothing: a glyph, a title, a sentence, then the
 * action or the command that writes the first one.
 */
export function DetailEmptyState({
  form = "inline",
  icon,
  title,
  children,
  action,
  command,
  className,
  ...data
}: {
  form?: "inline" | "block";
  icon?: ReactNode;
  /** The block's heading. The inline form reads `children` alone. */
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  /** The CLI line that writes the first one, set in mono. Block form only. */
  command?: string;
  className?: string;
} & { [key: `data-${string}`]: string | undefined }) {
  if (form === "inline") {
    return (
      <div data-detail-empty="inline" className={cn("flex min-h-8 min-w-0 flex-wrap items-center gap-2 text-body text-text-tertiary", className)} {...data}>
        <span className="min-w-0">{children ?? title}</span>
        {action}
      </div>
    );
  }
  return (
    <div data-detail-empty="block" className={cn("flex flex-col items-center gap-1.5 px-6 pt-12 pb-8 text-center", className)} {...data}>
      {icon ? (
        <span aria-hidden className="mb-2 flex size-10 items-center justify-center rounded-xl bg-surface-sunken text-text-secondary [&>svg]:size-[18px]">
          {icon}
        </span>
      ) : null}
      {title ? <h3 className="m-0 text-reading font-semibold text-foreground">{title}</h3> : null}
      {children ? <p className="m-0 max-w-[44ch] text-body text-balance text-text-secondary">{children}</p> : null}
      {action ? <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div> : null}
      {command ? <code className="mt-3 rounded-lg bg-surface-sunken px-2.5 py-1.5 font-mono text-label text-text-secondary">{command}</code> : null}
    </div>
  );
}
