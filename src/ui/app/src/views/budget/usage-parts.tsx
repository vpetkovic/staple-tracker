/**
 * The Usage page's blocks, each a pure function of `GET /api/usage` (`usage-data.ts` says what
 * the figures are): the bar with the sources and the page's controls, the KPI band, the agent
 * activity board, and the one closed line plan limits are when nothing is tracked. The plan
 * limits board itself is `limits-board.tsx`.
 *
 * Built from the analytics widgets (`components/analytics`): stat tiles, one stacked column
 * chart with its table twin, and the settings page's state chip, so a hub or a hook reads the
 * same here as in Settings. Every chip opens Settings → Usage at the group that manages it.
 */
import { ChevronRight, CircleCheck, CircleDashed, RefreshCw, Settings2 } from "lucide-react";
import { ColumnChart, columnChartTable } from "@/components/analytics/ColumnChart";
import { formatCount } from "@/components/analytics/format";
import { StatTile } from "@/components/analytics/StatTile";
import { Widget } from "@/components/analytics/Widget";
import { Button } from "@/components/ui/button";
import { clockText } from "@/lib/budget-text";
import { visibleRefreshLines } from "@/lib/live-usage";
import { plainAge } from "@/lib/plain-language";
import type { UsageAgentActivity, UsageView } from "@/lib/telemetry-types";
import { cn } from "@/lib/utils";
import { hookChip } from "@/settings/hook-manager";
import { StateChip, type Tone } from "@/settings/page/blocks";
import { hubChip } from "@/settings/proxy-sources";
import { openUsageSettings } from "@/settings/telemetry-anchor";
import type { RefreshState } from "./BudgetView";
import { limitsHeadline } from "./limits-board";
import { SMALL_TAP } from "./limits-report";
import { UNMEASURED, agentColor, agentTurns, cacheBreakdown, costText, listedAgents, tokensText, totalTurns, turnPoints, turnSeries, turnsWord, usageKpis } from "./usage-data";

/** An agent's hook as a chip. A harness can also report through ACP or its host. */
function agentChip(agent: UsageAgentActivity): { label: string; tone: Tone } {
  if (agent.hook) return hookChip(agent.hook.state);
  return { label: agent.provider === null ? (agent.hostUsage ? "Host" : "ACP") : "No hook", tone: "neutral" };
}

/** A chip that is a button: drawn at the chip's 20px, its tap grows invisibly on a touch screen. */
const CHIP_BUTTON = cn("focus-ring flex min-h-0 shrink-0 rounded-full hover:[&>span]:border-border-strong", SMALL_TAP);

// ---------------------------------------------------------------- the bar

/** Refresh and the way to Settings → Usage. `compact` is the phone header's icon-only pair. */
export function UsageControls({ onRefresh, busy = false, compact = false }: { onRefresh?: () => void; busy?: boolean; compact?: boolean }) {
  return (
    <>
      {onRefresh ? (
        <Button
          variant="outline"
          size={compact ? "icon-xs" : "xs"}
          className={SMALL_TAP}
          onClick={onRefresh}
          disabled={busy}
          aria-busy={busy || undefined}
          aria-label={compact ? "Refresh" : undefined}
          data-testid="usage-refresh"
          data-busy={busy ? "" : undefined}
        >
          <RefreshCw aria-hidden className={cn(busy && "animate-spin")} />
          {compact ? null : "Refresh"}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size={compact ? "icon-xs" : "xs"}
        className={SMALL_TAP}
        onClick={() => openUsageSettings()}
        aria-label="Usage settings"
        title="Open Settings → Usage"
        data-usage-settings=""
      >
        <Settings2 aria-hidden />
        {compact ? null : <span className="hidden xl:inline">Usage settings</span>}
      </Button>
    </>
  );
}

/** The agents' hooks in one chip: how many are on, and how many need a step in Settings. Null with no agent found. */
export function hooksSummary(view: Pick<UsageView, "agents">): { label: string; tone: Tone } | null {
  const hooked = view.agents.filter((agent) => agent.detected && agent.hook !== null);
  if (!view.agents.some((agent) => agent.detected)) return null;
  // When no agent supports a hook, "0 of 0" says nothing.
  if (hooked.length === 0) return { label: "Hooks · none needed", tone: "neutral" };
  const on = hooked.filter((agent) => agent.hook!.configured).length;
  const tones = hooked.map((agent) => hookChip(agent.hook!.state).tone);
  const attention = tones.filter((tone) => tone === "warn" || tone === "danger").length;
  const tone: Tone = tones.includes("danger") ? "danger" : tones.includes("warn") ? "warn" : on > 0 ? "ok" : "neutral";
  return { label: `Hooks · ${on} of ${hooked.length} on${attention > 0 ? ` · ${attention} ${attention === 1 ? "needs" : "need"} a step` : ""}`, tone };
}

/** What feeds the page: each CLIProxyAPI hub, the agents' hooks, or the way to set plan limits up. Each chip opens its group in Settings. */
export function SourcesStrip({ view, wrap = false }: { view: UsageView; wrap?: boolean }) {
  const hooks = hooksSummary(view);
  const tracked = (view.planLimits?.accounts.length ?? 0) > 0;
  return (
    <ul
      aria-label="Sources"
      data-testid="usage-sources"
      className={cn("m-0 flex min-w-0 list-none items-center gap-1.5 p-0", wrap ? "max-w-full flex-wrap" : "flex-1 flex-nowrap overflow-x-auto [scrollbar-width:none]")}
    >
      {view.proxySources.map((hub) => {
        const chip = hubChip(hub);
        return (
          <li key={hub.id} className="flex shrink-0">
            <button
              type="button"
              onClick={() => openUsageSettings("telemetry-proxies")}
              title={`Manage the ${hub.label} hub in Settings → Usage`}
              data-hub={hub.id}
              data-hub-state={chip.tone}
              className={CHIP_BUTTON}
            >
              <StateChip tone={chip.tone}>
                {hub.label} · {chip.label}
              </StateChip>
            </button>
          </li>
        );
      })}
      <li className="flex shrink-0">
        <button type="button" onClick={() => openUsageSettings("telemetry-hooks")} title="Manage the agents' hooks in Settings → Usage" data-hooks-chip className={CHIP_BUTTON}>
          <StateChip tone={hooks?.tone ?? "neutral"}>{hooks?.label ?? "No agent found"}</StateChip>
        </button>
      </li>
      {view.proxySources.length === 0 && !tracked ? (
        <li className="flex shrink-0">
          <button type="button" onClick={() => openUsageSettings("telemetry-proxies")} title="Set up plan limits in Settings → Usage" data-limits-chip className={CHIP_BUTTON}>
            <StateChip tone="neutral">Plan limits · Set up</StateChip>
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/**
 * When the page was read and on which computer; "Checking…" while Refresh runs; and a Refresh
 * that came back all good says so here for its minute, so the page below does not move.
 */
function AsOf({ view, refresh, className }: { view: UsageView; refresh?: RefreshState; className?: string }) {
  const lines = refresh ? visibleRefreshLines(refresh) : null;
  const settled = lines !== null && lines.length === 1 && lines[0]!.tone === "ok" ? lines[0]! : null;
  return (
    <span data-testid="usage-as-of" aria-live="polite" className={cn("inline-flex min-w-0 items-center gap-1", className)}>
      {refresh?.busy ? (
        "Checking…"
      ) : settled ? (
        <>
          <CircleCheck aria-hidden className="size-3.5 shrink-0" />
          {settled.text} · {view.host}
        </>
      ) : (
        `Updated ${clockText(view.asOf)} · ${view.host}`
      )}
    </span>
  );
}

/** Whether Refresh's lines are said in the page (anything but one all-good line, which the bar says). */
export function refreshLinesInPage(refresh: RefreshState | undefined) {
  const lines = refresh ? visibleRefreshLines(refresh) : null;
  if (lines === null || (lines.length === 1 && lines[0]!.tone === "ok")) return null;
  return lines;
}

/** The desk's bar above the page: the sources on the left, the time and the controls on the right. */
export function UsageBar({ view, refresh, onRefresh }: { view: UsageView; refresh?: RefreshState; onRefresh?: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-gutter py-2" data-usage-bar data-testid="usage-header">
      <SourcesStrip view={view} />
      <div className="ml-auto flex shrink-0 items-center gap-2 text-label text-muted-foreground">
        <AsOf view={view} refresh={refresh} />
        <UsageControls onRefresh={onRefresh} busy={refresh?.busy} />
      </div>
    </div>
  );
}

/** The phone's first row: the same sources, wrapping, with the time on the right. Its controls are in the shell's header. */
export function PhoneSources({ view, refresh }: { view: UsageView; refresh?: RefreshState }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5" data-testid="usage-header">
      <SourcesStrip view={view} wrap />
      <AsOf view={view} refresh={refresh} className="ml-auto shrink-0 text-label text-text-tertiary" />
    </div>
  );
}

// ---------------------------------------------------------------- KPI band

function scrollToLimits() {
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  document.getElementById("usage-plan-limits")?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
}

/** The page's headline figures: plan limits first when they are tracked, then the agents' activity. */
export function UsageKpis({ view, nowMs }: { view: UsageView; nowMs: number }) {
  const kpis = usageKpis(view);
  const cost = costText(kpis.costs);
  const tracked = (view.planLimits?.accounts.length ?? 0) > 0;
  const head = tracked ? limitsHeadline(view, nowMs) : null;
  const partial = kpis.turnsPartial === true ? "Some agents' turns aren't counted" : undefined;
  return (
    <div className={cn("grid grid-cols-2 gap-3 @4xl:grid-cols-4", tracked && "@5xl:grid-cols-5")} data-testid="usage-kpis">
      {head ? (
        <StatTile
          label={head.label}
          value={head.value === null ? null : head.risk ? <span className="text-[var(--plain-risk-fg)]">{head.value}</span> : head.value}
          unit={head.unit}
          sentence={head.sentence}
          note={head.note}
          emptyText="No current reading"
          onOpen={scrollToLimits}
          openLabel="Go to plan limits"
          className="col-span-2 @4xl:col-span-4 @5xl:col-span-1"
        />
      ) : null}
      <StatTile label="Active agents" value={kpis.activeAgents.toLocaleString("en-US")} sentence={`of ${kpis.detectedAgents} on this computer worked in the last 7 days.`} />
      <StatTile
        label="Turns today"
        value={kpis.turnsToday === null ? UNMEASURED : formatCount(kpis.turnsToday)}
        sentence={!view.capture ? "Usage capture is off." : kpis.turnsToday === null ? "No hook is installed, so turns are not counted yet." : "Since midnight UTC."}
        note={partial}
      />
      <StatTile
        label="Turns, last 7 days"
        value={kpis.turns7d === null ? UNMEASURED : formatCount(kpis.turns7d)}
        trend={kpis.turns7d === null ? undefined : view.series.map((point) => point.totalTurns)}
        sentence={!view.capture ? "Usage capture is off." : kpis.turns7d === null ? "Install a hook in Settings → Usage to start counting." : "Every agent with a hook."}
        note={partial}
      />
      <StatTile
        label="Measured tokens"
        value={tokensText(kpis.tokens) ?? UNMEASURED}
        note={cacheBreakdown(view.agents)}
        sentence={
          <>
            Cost <span data-testid="usage-cost">{cost ?? UNMEASURED}</span>. {!view.capture ? "Usage capture is off." : kpis.tokens === null ? "No token counts received." : "Last 7 days."}
          </>
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------- agent activity

function TurnsChart({ view }: { view: UsageView }) {
  const series = turnSeries(view);
  const points = turnPoints(view);
  const total = totalTurns(view);
  return (
    <Widget
      title="Turns per day"
      sentence={`${turnsWord(total)} from ${series.length === 1 ? "1 agent" : `${series.length} agents`} in the last ${points.length} days.`}
      state={total > 0 ? { kind: "ready" } : { kind: "empty", title: "No turns in the last 7 days", hint: "A turn is counted each time an agent with a hook ends one. Nothing needs to be linked first." }}
      table={columnChartTable("Day", series, points)}
      help="Each column is one day (UTC), stacked by the agent whose hook reported the turn. Hover or use the arrow keys to read a day."
      minBodyHeight={168}
    >
      <ColumnChart series={series} points={points} format={turnsWord} totalLabel="All agents" ariaLabel={`Turns per day by agent: ${turnsWord(total)} in the last ${points.length} days.`} />
    </Widget>
  );
}

type Ticket = { ref: string; title: string; workspace: string };

function TicketBadge({ ticket, active, onOpen }: { ticket: Ticket; active: boolean; onOpen?: (workspace: string, ref: string) => void }) {
  const body = (
    <>
      {active ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--plain-ok-fg)]" /> : null}
      {ticket.ref}
      {active ? <span className="sr-only"> (in progress)</span> : null}
    </>
  );
  const frame = "inline-flex h-5 min-h-0 shrink-0 items-center gap-1 rounded-md border bg-surface-sunken px-1.5 font-mono text-[11px] text-text-secondary";
  return onOpen ? (
    <button type="button" title={ticket.title} onClick={() => onOpen(ticket.workspace, ticket.ref)} data-ticket={ticket.ref} data-ticket-active={active ? "" : undefined} className={cn(frame, "focus-ring hover:border-border-strong hover:text-foreground", SMALL_TAP)}>
      {body}
    </button>
  ) : (
    <span title={ticket.title} data-ticket={ticket.ref} data-ticket-active={active ? "" : undefined} className={frame}>
      {body}
    </span>
  );
}

/** How many recent tickets a row lists before "+N more". */
const RECENT_TICKETS = 6;

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <span className="whitespace-nowrap">
      <span className="font-semibold text-foreground tabular-nums">{value}</span> {label}
    </span>
  );
}

function AgentRow({ agent, view, now, onOpenTicket }: { agent: UsageAgentActivity; view: UsageView; now: number; onOpenTicket?: (workspace: string, ref: string) => void }) {
  const chip = agentChip(agent);
  const active = new Set(agent.activeTickets.map((ticket) => ticket.ref));
  const recent = agent.recentTickets.filter((ticket) => !active.has(ticket.ref));
  const tokens = tokensText(agent.tokens);
  const cost = costText(agent.costs);
  const turns = agentTurns(agent);
  const counted = turns.week !== null;
  return (
    <li className="space-y-1.5 px-3.5 py-2.5" data-agent={agent.harness}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span aria-hidden className="size-2.5 shrink-0 rounded-[3px]" style={{ background: agentColor(view, agent.harness) }} />
        <span className="min-w-0 truncate text-body font-medium">{agent.label}</span>
        <button
          type="button"
          onClick={() => openUsageSettings("telemetry-hooks")}
          title={`Manage the ${agent.label} hook in Settings → Usage`}
          data-agent-chip={agent.harness}
          className={CHIP_BUTTON}
        >
          <StateChip tone={chip.tone}>{chip.label}</StateChip>
        </button>
        <span className="ml-auto flex flex-wrap gap-x-3 text-label text-muted-foreground" data-agent-turns>
          <Stat value={turns.today === null ? UNMEASURED : formatCount(turns.today)} label="today" />
          <Stat value={turns.week === null ? UNMEASURED : formatCount(turns.week)} label="in 7 days" />
          <Stat value={counted || agent.sessions7d > 0 ? formatCount(agent.sessions7d) : UNMEASURED} label={agent.sessions7d === 1 ? "session" : "sessions"} />
        </span>
      </div>
      <p className="text-label text-muted-foreground">
        <span data-agent-models>{agent.models.length > 0 ? agent.models.join(", ") : "No model seen yet"}</span>
        {" · "}
        <span data-agent-last title={agent.lastActiveAt ? new Date(agent.lastActiveAt).toLocaleString() : undefined}>
          {agent.lastActiveAt ? `Last active ${plainAge(Math.max(0, (now - Date.parse(agent.lastActiveAt)) / 1000))} ago` : "Not active yet"}
        </span>
      </p>
      {agent.activeTickets.length + recent.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-agent-tickets>
          {agent.activeTickets.map((ticket) => (
            <TicketBadge key={ticket.ref} ticket={ticket} active onOpen={onOpenTicket} />
          ))}
          {recent.slice(0, RECENT_TICKETS).map((ticket) => (
            <TicketBadge key={ticket.ref} ticket={ticket} active={false} onOpen={onOpenTicket} />
          ))}
          {recent.length > RECENT_TICKETS ? <span className="text-label text-text-tertiary">+{recent.length - RECENT_TICKETS} more</span> : null}
        </div>
      ) : null}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-label text-muted-foreground" data-agent-measured>
        <Stat value={tokens ?? UNMEASURED} label="tokens" />
        <Stat value={cost ?? UNMEASURED} label="cost" />
        {cacheBreakdown([agent])}
        {agent.measurementNote ? (
          <span className="inline-flex items-center gap-1 italic" data-agent-note>
            <CircleDashed aria-hidden className="size-3 shrink-0" />
            {agent.measurementNote}
          </span>
        ) : null}
      </p>
    </li>
  );
}

/** The daily turns and each agent's row: it needs no account linked, only an agent's hook. */
export function AgentActivity({ view, now, onOpenTicket }: { view: UsageView; now: number; onOpenTicket?: (workspace: string, ref: string) => void }) {
  const agents = listedAgents(view);
  const unlisted = view.agents.length - agents.length;
  return (
    <section aria-label="Agent activity" className="grid gap-3 @5xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" data-testid="usage-activity">
      <TurnsChart view={view} />
      <section aria-label="Agents" className="min-w-0 rounded-xl border bg-card text-card-foreground">
        <h3 className="px-3.5 pt-3.5 pb-1 text-body font-semibold">Agents</h3>
        {agents.length > 0 ? (
          <ul className="m-0 list-none divide-y p-0" data-testid="usage-agents">
            {agents.map((agent) => (
              <AgentRow key={agent.harness} agent={agent} view={view} now={now} onOpenTicket={onOpenTicket} />
            ))}
          </ul>
        ) : (
          <p className="px-3.5 pb-3.5 text-label text-muted-foreground" data-testid="usage-agents">
            No supported agent was found on this computer, and none has reported a turn.
          </p>
        )}
        {unlisted > 0 ? (
          <p className="border-t px-3.5 py-2 text-label text-text-tertiary">
            {unlisted} other supported {unlisted === 1 ? "agent is" : "agents are"} not on this computer.{" "}
            <button
              type="button"
              onClick={() => openUsageSettings("telemetry-hooks")}
              className={cn("focus-ring min-h-0 rounded-sm text-text-secondary underline underline-offset-2 hover:text-foreground", SMALL_TAP)}
            >
              See all in Settings
            </button>
          </p>
        ) : null}
      </section>
    </section>
  );
}

// ---------------------------------------------------------------- plan limits, off

const SUMMARY = "focus-ring relative inline-flex min-h-6 cursor-pointer list-none items-center gap-1.5 rounded-md before:absolute before:inset-x-0 before:-inset-y-1 pointer-coarse:before:-inset-y-2.5 [&::-webkit-details-marker]:hidden";

/** Plan limits are optional: with nothing tracked and no hub saved, they are one closed line and the way to Settings, never an empty page. */
export function PlanLimitsOff({ why }: { why?: string | null }) {
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border bg-card px-3.5 py-2.5" data-testid="usage-plan-limits" data-plan-limits="off">
      <details className="group/limits min-w-0 flex-1">
        <summary className={cn(SUMMARY, "flex-wrap")}>
          <ChevronRight aria-hidden className="size-3.5 text-text-tertiary transition-transform group-open/limits:rotate-90 motion-reduce:transition-none" />
          <h3 className="text-body font-medium">Plan limits (optional)</h3>
          <span className="text-label text-muted-foreground">Connect a CLIProxyAPI hub in Settings</span>
        </summary>
        <p className="max-w-readable pt-2 pl-5 text-label text-muted-foreground">
          {why ? `${why} ` : null}
          Add a CLIProxyAPI hub, or link a Claude Code or Codex account, in Settings → Usage and this section shows what is left in each 5-hour and 7-day window and whether your pace keeps a
          reserve. Agent activity above does not depend on it.
        </p>
      </details>
      <Button variant="outline" size="xs" className={SMALL_TAP} onClick={() => openUsageSettings("telemetry-proxies")} data-budget-settings="">
        Set up in Settings
      </Button>
    </div>
  );
}
