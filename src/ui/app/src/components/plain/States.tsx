/**
 * The page's three waiting-and-nothing states, in the plain-language voice: empty, loading,
 * and "something went wrong". One recipe each, and the only one: no view draws its own.
 *
 *   EmptyState    an icon in a soft tile, one short title that says what is (not) here, one
 *                 sentence that says what will be here or what to do, and at most one action.
 *                 Never wider than a readable column, and nothing in it can widen the page.
 *
 *                 WHY it is empty is `kind`, and it is on the element (`data-empty-state`):
 *                   empty     nothing has been made here yet. The icon is the page's own (its
 *                             nav icon), so an empty page still looks like that page.
 *                   done      there is work, and all of it is finished and hidden.
 *                   filtered  the reader narrowed it to nothing; the action undoes that.
 *                   missing   a link to something that is not here (a ticket, a run).
 *                   locked    it exists and is turned off: a view behind a Labs experiment
 *                             that is off where the page is. Its title is an `h2` under the
 *                             page's `h1`, because it stands in for the whole page.
 *
 *                 WHERE it sits is `size`:
 *                   page      the whole page, or a whole drawer, has nothing. Centred in the
 *                             height left under the page's toolbar: its auto margins do it in
 *                             any region that carries `empty-host` (styles/system-tokens.css),
 *                             which is a column only while a page empty state is its child.
 *                   pane      one part has nothing: a column, a tab, a popover, or a block
 *                             above a list that still has rows. Smaller, and in the flow.
 *
 *                 A one-line hint inside a populated list ("Nothing scheduled here yet") is
 *                 not this component: it is one tertiary sentence at the list's own size, on
 *                 the rows' left edge, with no icon and no button (design/web-ui.md).
 *   EmptyStateAction  the action: one outline button, drawn 32px at every width, with a 44px
 *                 tap on a touch screen through an invisible area. While an empty state
 *                 carries an action nothing else on screen draws it: not the page's header,
 *                 and not the shell's New task (styles/app.css hides it for `data-new-task`). Only a
 *                 filtered state carries several (one per fix; "Clear all" only when there is none).
 *   CommandLine   a command to run, with Copy. It wraps and never scrolls.
 *   LoadingState  skeleton rows at the list's own rhythm (36px rows, 1px apart), so the page
 *                 does not jump when the rows arrive. Announced once as "Loading" for a
 *                 screen reader; the bars themselves are decoration.
 *   ProblemState  the plain sentence of what failed, in the at-risk tone, with an optional
 *                 retry. The raw message stays available under it.
 *   StaleLine     a refresh failed while the page still shows what it loaded: the content
 *                 stays, under one slim at-risk line that says it may be old. Full width at the
 *                 top of the content region, in the flow; the raw message is its tooltip.
 *
 * Tokens only: text-title / text-reading for the words, bg-surface-sunken for the tile, the
 * --plain-risk-* family for a problem.
 */
import type { LucideIcon } from "lucide-react";
import { Check, CircleCheck, Copy, FilterX, Inbox, Lock, SearchX, TriangleAlert } from "lucide-react";
import { forwardRef, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Why there is nothing here. */
export type EmptyKind = "empty" | "done" | "filtered" | "missing" | "locked";
/** Where the empty state sits: the whole page, or one part of it. */
export type EmptySize = "page" | "pane";

const KIND_ICON: Record<EmptyKind, LucideIcon> = { empty: Inbox, done: CircleCheck, filtered: FilterX, missing: SearchX, locked: Lock };

/** A control drawn at desk size whose tap reaches 44px on a touch screen. */
const TAP = "relative min-h-0 before:absolute before:inset-x-0 before:-inset-y-1 pointer-coarse:before:-inset-y-2";

export function EmptyState({
  kind = "empty",
  size = "page",
  icon,
  title,
  children,
  action,
  footer,
  className,
  ...data
}: {
  kind?: EmptyKind;
  size?: EmptySize;
  /** The page's own icon for `empty`; the other kinds have theirs. */
  icon?: LucideIcon;
  /** What is (not) here, in a few words and no full stop: "No tasks match these filters". */
  title: string;
  /** One sentence: what will be here, or what to do about it. */
  children?: ReactNode;
  /** An `EmptyStateAction` (several only when `kind` is filtered), or a `CommandLine`. */
  action?: ReactNode;
  /** A quiet last line for whoever wants more: a "Show details" disclosure. */
  footer?: ReactNode;
  className?: string;
} & { [key: `data-${string}`]: string | undefined }) {
  const Icon = icon ?? KIND_ICON[kind];
  const page = size === "page";
  // A locked page stands in for the whole view: its title is the content's heading.
  const Title = kind === "locked" ? "h2" : "p";
  return (
    <div
      data-slot="empty-state"
      data-empty-state={kind}
      data-empty-size={size}
      {...data}
      className={cn(
        "mx-auto flex w-full max-w-readable min-w-0 flex-col items-center text-center",
        page ? "my-auto gap-3 px-6 py-10" : "gap-2 px-4 py-6",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex shrink-0 items-center justify-center rounded-xl bg-surface-sunken text-text-tertiary",
          page ? "size-12 [&_svg]:size-5" : "size-9 [&_svg]:size-4",
        )}
      >
        <Icon />
      </span>
      <Title className={cn("m-0 max-w-full font-semibold wrap-anywhere text-balance text-foreground", page ? "text-title" : "text-body")}>{title}</Title>
      {children ? (
        <div className={cn("w-full max-w-[34rem] min-w-0 wrap-anywhere text-pretty text-muted-foreground", page ? "text-reading" : "text-label")}>{children}</div>
      ) : null}
      {action ? <div className="mt-1 flex w-full min-w-0 flex-wrap items-center justify-center gap-2">{action}</div> : null}
      {/* The margin keeps the disclosure's touch area clear of the action's. */}
      {footer ? <div className="mt-2 w-full max-w-[34rem] min-w-0 text-label text-text-tertiary">{footer}</div> : null}
    </div>
  );
}

let emptyNewTaskCount = 0;

/** The empty state's button. Forwards its ref, so it can be a popover's trigger (`asChild`). */
export const EmptyStateAction = forwardRef<HTMLButtonElement, ComponentProps<typeof Button>>(function EmptyStateAction(
  { className, variant = "outline", size = "sm", ...props },
  ref,
) {
  const hasNewTask = "data-new-task" in props && (props as Record<string, unknown>)["data-new-task"] !== undefined;
  useEffect(() => {
    if (!hasNewTask) return;
    emptyNewTaskCount += 1;
    document.querySelector("[data-shell]")?.setAttribute("data-empty-new-task", "");
    return () => {
      emptyNewTaskCount = Math.max(0, emptyNewTaskCount - 1);
      if (emptyNewTaskCount === 0) document.querySelector("[data-shell]")?.removeAttribute("data-empty-new-task");
    };
  }, [hasNewTask]);
  return <Button ref={ref} variant={variant} size={size} className={cn(TAP, "h-8", className)} {...props} />;
});

/** A command to run in a terminal, with Copy. The text wraps: it never scrolls or widens what holds it. */
export function CommandLine({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  return (
    <div
      data-slot="command-line"
      className={cn("inline-flex max-w-full min-w-0 items-start gap-2 rounded-lg border bg-surface-sunken py-1 pr-1 pl-3 text-left", className)}
    >
      <code className="min-w-0 py-1 font-mono text-label wrap-anywhere text-foreground select-all">{text}</code>
      {clipboard ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={copied ? "Copied" : "Copy the command"}
          title="Copy"
          className="relative size-7 min-h-0 shrink-0 text-text-secondary before:absolute before:-inset-1 pointer-coarse:before:-inset-2"
          onClick={() => {
            clipboard.writeText(text).then(
              () => setCopied(true),
              () => setCopied(false),
            );
          }}
        >
          {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
        </Button>
      ) : null}
    </div>
  );
}

export function LoadingState({ rows = 6, className, label = "Loading" }: { rows?: number; className?: string; label?: string }) {
  return (
    <div data-slot="loading-state" role="status" aria-live="polite" className={cn("flex flex-col gap-px py-2", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden className="flex h-9 items-center gap-3 px-page">
          <Skeleton className="size-4 shrink-0 rounded-full" />
          <Skeleton className="h-3 rounded-full" style={{ width: `${[62, 48, 71, 39, 56, 44][i % 6]}%` }} />
          <Skeleton className="ml-auto h-3 w-10 shrink-0 rounded-full" />
        </div>
      ))}
    </div>
  );
}

export function ProblemState({
  title = "This could not be loaded",
  message,
  action,
  className,
}: {
  title?: string;
  /** The underlying message, shown as the detail line. */
  message?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="problem-state"
      role="alert"
      className={cn(
        "mx-auto my-6 flex w-full max-w-readable items-start gap-3 rounded-xl border px-4 py-3",
        "border-[var(--plain-risk-border)] bg-[var(--plain-risk-bg)] text-[var(--plain-risk-fg)]",
        className,
      )}
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-body font-semibold">{title}</p>
        {message ? <p className="mt-0.5 text-label break-words opacity-90">{message}</p> : null}
      </div>
      {action}
    </div>
  );
}

/** A refresh failed and the page keeps what it had: one row-height line above it. */
export function StaleLine({
  message,
  className,
  ...data
}: {
  message: string;
  /** Only to reach the region's edges past its padding: `-mx-gutter`. */
  className?: string;
} & { [key: `data-${string}`]: string | undefined }) {
  return (
    <div
      data-slot="stale-line"
      role="status"
      title={message}
      {...data}
      className={cn(
        "flex min-h-[38px] shrink-0 items-center gap-2.5 border-b border-[var(--plain-risk-border)] bg-[var(--plain-risk-bg)] py-2 pr-3 pl-4 text-label text-[var(--plain-risk-fg)]",
        className,
      )}
    >
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">The last refresh failed. This page may be out of date.</span>
    </div>
  );
}
