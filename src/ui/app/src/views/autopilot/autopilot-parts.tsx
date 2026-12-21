/**
 * Small parts the run list and the run detail share: the state dot, the workspace pill and a
 * block heading with its quiet count.
 */
import { FastForward, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { OVERLAP_POLICY_TEXT } from "@/lib/overlap-policy";
import type { RunTone } from "@/lib/run-text";
import type { OverlapPolicy } from "@/lib/types";
import { cn } from "@/lib/utils";
import "@/components/task-list/task-list.css";
import "./autopilot.css";

/** An 8px dot in the state's tone; it breathes only for a run that is working. Decoration: the pill beside it says the state. */
export function RunDot({ tone, pulse = false, className }: { tone: RunTone; pulse?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      data-run-dot={tone}
      data-pulse={pulse ? "" : undefined}
      className={cn("block size-2 shrink-0 rounded-full", pulse && "autopilot-pulse", className)}
      style={{ backgroundColor: `var(--plain-${tone}-fg)` }}
    />
  );
}

/** The workspace's slug, as the task list prints it; here it has room for a whole slug before it truncates. */
export function WorkspacePill({ workspace }: { workspace: string }) {
  return (
    <span className="staple-row-workspace" style={{ maxWidth: "24ch" }} title={workspace}>
      {workspace}
    </span>
  );
}

/** "Tickets  3 tickets, 4 takes". */
export function BlockHeading({ children, count }: { children: ReactNode; count?: ReactNode }) {
  return (
    <h3 className="m-0 mb-2 flex items-baseline gap-2 text-body font-semibold text-foreground">
      {children}
      {count ? <span className="text-label font-normal text-text-tertiary">{count}</span> : null}
    </h3>
  );
}

/** A workspace as a small tile: its first letter on the foreground, the name beside it when asked. */
export function WorkspaceTile({ workspace, named = false, className }: { workspace: string; named?: boolean; className?: string }) {
  return (
    <span data-ws-tile={workspace} title={workspace} className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <span aria-hidden className="flex size-[18px] shrink-0 items-center justify-center rounded-[5px] bg-foreground text-[10px] leading-none font-semibold text-background">
        {(workspace || "?").slice(0, 1).toUpperCase()}
      </span>
      {named ? <span className="min-w-0 truncate">{workspace}</span> : <span className="sr-only">{workspace}</span>}
    </span>
  );
}

/** Speculative: neutral, built against a contract whose ticket is agreed and not done. */
export function SpeculativeCue({ title, className }: { title?: string; className?: string }) {
  return (
    <span data-cue="speculative" title={title} className={cn("inline-flex shrink-0 items-center gap-1 rounded-[4px] bg-surface-sunken px-1.5 text-caption leading-[18px] text-text-secondary", className)}>
      <FastForward aria-hidden className="size-3" />
      Speculative
    </span>
  );
}

/** Overlaps EXE-532: amber, another live ticket is changing the same files. */
export function OverlapCue({ text, title, className }: { text: string; title?: string; className?: string }) {
  return (
    <span data-cue="overlap" title={title} className={cn("inline-flex min-w-0 shrink-0 items-center gap-1 rounded-[4px] border border-[var(--warn-ground-border)] bg-[var(--warn-ground)] px-1.5 text-caption leading-[16px] text-[var(--plain-tight-fg)]", className)}>
      <TriangleAlert aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{text}</span>
    </span>
  );
}

/** `Overlaps: warn` / `Overlaps: hold`, with what it means on hover; `workspace` prefixes it when policies differ. */
export function OverlapsTag({ policy, workspace }: { policy: OverlapPolicy; workspace?: string }) {
  return (
    <span
      data-overlaps-tag={policy}
      title={OVERLAP_POLICY_TEXT[policy].body}
      className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-caption text-text-secondary"
    >
      {workspace ? <span className="text-text-tertiary">{workspace}</span> : null}
      Overlaps: {policy}
    </span>
  );
}

/** An agent as a round initial and its name. */
export function AgentBadge({ agent, className }: { agent: string; className?: string }) {
  return (
    <span data-agent={agent} className={cn("inline-flex min-w-0 items-center gap-1.5 text-label text-text-secondary", className)}>
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-[9px] leading-none font-semibold text-foreground">
        {(agent || "?").slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 truncate">{agent}</span>
    </span>
  );
}

/**
 * A ticket a group names, in any workspace: its identifier and title, opening the drawer in its
 * own workspace. The group payload carries no status, so there is no status glyph here.
 */
export function GroupTicketChip({
  workspace,
  identifier,
  title,
  onOpen,
  className,
}: {
  workspace: string;
  identifier: string;
  title?: string | null;
  onOpen?: (workspace: string, ref: string) => void;
  className?: string;
}) {
  const body = (
    <>
      <span className="shrink-0 font-mono text-label text-text-secondary">{identifier}</span>
      {title ? <span className="min-w-0 truncate text-body text-foreground">{title}</span> : null}
    </>
  );
  const base = cn("-ml-1 inline-flex max-w-full min-w-0 items-center gap-[7px] rounded-[6px] px-1.5 py-0.5 text-left", className);
  if (!onOpen) {
    return (
      <span data-ticket-chip={identifier} title={title ?? identifier} className={base}>
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-ticket-chip={identifier}
      title={title ?? identifier}
      aria-label={title ? `${identifier}: ${title}` : identifier}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(workspace, identifier);
      }}
      className={cn(base, "focus-ring cursor-pointer hover:bg-surface-hover pointer-coarse:min-h-11")}
    >
      {body}
    </button>
  );
}
