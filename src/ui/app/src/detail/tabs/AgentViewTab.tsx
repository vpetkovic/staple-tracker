import { Check, ChevronDown, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StaleLine } from "@/components/plain/States";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { CHARS_PER_TOKEN, thousands, type PayloadSlice } from "../agentPayload";
import { DetailCard, Stat, StatGroup, cn } from "../parts";
import type { TabProps } from "./registry";
import { useAgentViewTab } from "./use-agent-view-tab";
import "./tabs.css";

export const amount = (n: number, noun: string) => `${thousands(n)} ${noun}${n === 1 ? "" : "s"}`;

const COLORS = ["bg-[var(--status-task-in_progress)]", "bg-[var(--status-task-in_review)]",
  "bg-[var(--status-task-icon-done)]", "bg-text-tertiary", "bg-[var(--status-task-icon-todo)]", "bg-[var(--plain-tight-fg)]"];

/** Shares come from the compact wire JSON. Keep every field, including metadata, in the total. */
function SizeBreakdown({ slices, idea }: { slices: PayloadSlice[]; idea: boolean }) {
  const groups = new Map<string, number>();
  for (const slice of slices) {
    const label = ["blockedBy", "blocks", "crossBlockers", "ancestors", "children", "linked", "exploration", "parent", "horizon", "findings", "sparked"].includes(slice.key)
      ? "Connections" : idea
        ? ({ plan: "Plan", questions: "Questions", decisions: "Decisions" }[slice.key] ?? "Idea")
        : ({ comments: "Comments", instructions: "Instructions", documents: "Documents", pages: "Pages" }[slice.key] ?? "Task");
    groups.set(label, (groups.get(label) ?? 0) + slice.share);
  }
  const parts = [...groups].sort((a, b) => b[1] - a[1]);
  return (
    <section aria-label="Where the size goes" className="space-y-2.5">
      <div className="flex h-2 overflow-hidden rounded-full" aria-hidden>
        {parts.map(([label, share], i) => <span key={label} className={COLORS[i]} style={{ width: share * 100 + "%" }} />)}
      </div>
      <ul className="flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-label text-text-secondary">
        {parts.map(([label, share], i) => (
          <li key={label} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2.5 rounded-[3px]", COLORS[i])} />
            {label} {share < 0.005 ? "<1" : Math.round(share * 100)}%
          </li>
        ))}
      </ul>
    </section>
  );
}

export interface AgentStats {
  pretty: string;
  tokens: number;
  chars: number;
  slices: PayloadSlice[];
}

/** Only the reading copy is abbreviated. Copy always receives the complete wire response. */
export function AgentPayload({ tool, stats, carries, connections, guidance, controls, note, copied, copy, holdScroll, error }: {
  tool: "get_task" | "get_idea";
  stats?: AgentStats;
  carries?: ReactNode;
  connections?: ReactNode;
  guidance?: ReactNode;
  controls?: ReactNode;
  note?: ReactNode;
  copied: boolean;
  copy: () => void;
  holdScroll?: () => void;
  error?: Error;
}) {
  const [expanded, setExpanded] = useState(false);
  const idea = tool === "get_idea";
  const lines = stats?.pretty.split("\n") ?? [];
  const limit = 24;
  return (
    <div className="@container w-full min-w-0 space-y-5">
      {error && stats && <StaleLine message={error.message} />}
      <p className="text-reading text-foreground">This is exactly what an AI agent receives when it opens this {idea ? "idea" : "task"}.</p>
      {stats && <>
        <StatGroup label="Agent context">
          <Stat label="Context" value={<span title={`Estimate based on ${CHARS_PER_TOKEN} characters per token`}>About {amount(stats.tokens, "token")}</span>}
            note={amount(stats.chars, "character")} />
          {carries}
          {connections}
        </StatGroup>
        <SizeBreakdown slices={stats.slices} idea={idea} />
      </>}
      {guidance}
      <DetailCard padded={false} role="region" aria-label="Agent payload" className="overflow-hidden bg-surface-sunken">
        <header className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-card px-3 py-1 text-label text-text-secondary">
          <code className="mr-auto font-mono">{tool}</code>
          {controls}
          <Button size="xs" variant="ghost" disabled={!stats} className="relative pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']" onClick={copy} aria-live="polite">
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </header>
        {note && <div className="px-3 pt-2 text-label text-text-secondary">{note}</div>}
        {stats ? (
          <pre data-idea-agent-payload={idea ? "" : undefined}
            className="tab-code m-0 overflow-x-auto px-3.5 py-3 font-mono text-label leading-[19px] text-foreground"
          >{expanded ? stats.pretty : lines.slice(0, limit).join("\n")}</pre>
        ) : error ? <ErrorState error={error} /> : <LoadingState rows={3} />}
        {lines.length > limit && (
          <button type="button" aria-expanded={expanded}
            onClick={() => { if (expanded) holdScroll?.(); setExpanded(!expanded); }}
            className="focus-ring-inset flex min-h-9 w-full items-center justify-center gap-1 border-t border-border text-body text-text-secondary hover:bg-surface-hover pointer-coarse:min-h-11">
            <ChevronDown aria-hidden className={cn("size-4", expanded && "rotate-180")} />
            {expanded ? "Show fewer lines" : `Show all ${thousands(lines.length)} lines`}
          </button>
        )}
      </DetailCard>
    </div>
  );
}

/**
 * What the agent is told about coordination (board 9-07): speculative work, an overlap, a contract
 * no longer agreed, a deferral. The same lines its run brief and `get_task` carry, word for word.
 */
export function CoordinationGuidance({ lines }: { lines: readonly string[] }) {
  return (
    <section aria-label="What the agent is told about coordination" className="rounded-xl border border-border bg-surface-sunken px-3.5 py-3" data-agent-guidance="">
      <p className="m-0 text-label font-medium text-text-secondary">What the agent is told about coordination</p>
      <p className="m-0 mt-0.5 text-caption text-text-tertiary">These lines reach the agent in its brief and in the task it opens, exactly as written here.</p>
      <div className="mt-2 flex flex-col gap-1 text-body text-foreground wrap-anywhere whitespace-pre-wrap">
        {lines.map((line, index) => <p key={index} className="m-0" data-guidance-line="">{line}</p>)}
      </div>
    </section>
  );
}

export function AgentViewTab(props: TabProps) {
  const { withDocuments, setWithDocuments, copied, copy, stats, documentCost, error } = useAgentViewTab(props);
  const payload = stats?.payload;
  const pages = payload?.pages;
  const behind = pages?.filter(p => p.behind > 0 && p.state !== "retracted").length ?? 0;
  const cost = pages?.reduce((sum, page) => sum + page.tokens, 0) ?? 0;
  const waiting = (payload?.blockedBy.length ?? 0) + (payload?.crossBlockers.length ?? 0);
  const holding = payload?.blocks.length ?? 0;
  const guidance = payload?.coordination?.guidanceLines ?? props.detail.coordination?.guidanceLines ?? [];
  return (
    <AgentPayload tool="get_task" key={props.detail.issue.id} stats={stats} error={error} copy={copy} copied={copied} holdScroll={props.holdScroll}
      guidance={guidance.length ? <CoordinationGuidance lines={guidance} /> : null}
      carries={payload && <Stat label="Carries" value={amount(payload.comments.length, "comment")}
        note={amount(payload.documents.length, "document") + (withDocuments ? " with bodies" : " by name")} />}
      connections={<>
        <Stat label="Connections" value={amount(waiting + holding, "task")} note={`Waits on ${waiting} · holds up ${holding}`} />
        {pages && <Stat label="Pages" value={amount(pages.length, "page")} note={behind
          ? <span className="text-[var(--plain-tight-fg)]">{behind === 1 ? "1 pin is behind" : `${behind} pins are behind`}</span>
          : "By name only"} />}
      </>}
      controls={
        <button type="button" role="switch" aria-checked={withDocuments}
          onClick={() => { props.holdScroll?.(); setWithDocuments(!withDocuments); }}
          className="focus-ring relative inline-flex h-7 items-center gap-2 rounded-md pointer-coarse:min-h-0 pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2 pointer-coarse:before:content-['']">
          <span aria-hidden className={cn("inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5",
            withDocuments ? "bg-foreground" : "bg-text-tertiary/45")}>
            <span className={cn("size-3 rounded-full bg-background shadow-sm motion-safe:transition-transform", withDocuments && "translate-x-3")} />
          </span>
          Include document bodies
        </button>
      }
      note={pages?.length || documentCost !== undefined ? <>
        {pages?.length ? <div>The {pages.length === 1 ? "linked page is" : `${pages.length} linked pages are`} named here, not included. Reading {pages.length === 1 ? "it" : "them"} adds about {amount(cost, "token")}, and only when the agent calls get_page.</div> : null}
        {documentCost === undefined ? null : documentCost === 0 ? "This task has no document text to add."
          : `Adds about ${amount(documentCost, "token")}. Agents get these only when they ask.`}
      </> : null}
    />
  );
}
