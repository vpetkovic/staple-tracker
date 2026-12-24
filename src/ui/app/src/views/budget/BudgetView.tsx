/**
 * The Usage destination: what every agent on this machine has been doing, and (optionally) this
 * machine's plan limits with each one's session pressure, as `staple budget` reads them
 * (design/execution-telemetry.md, "Pressure"; design/web-ui.md, "Budget").
 *
 * ## The page
 *
 * `BudgetView` reads `GET /api/usage` and draws `UsageReportView`, full width at every size:
 *
 * - On the desk, a bar above the scrolling page: the sources (one chip per CLIProxyAPI hub and
 *   one for the agents' hooks, each opening its group in Settings → Usage), when the page was
 *   read, and the page's one Refresh. On the phone the sources are the first row and the
 *   controls sit in the shell's header beside the page name.
 * - The KPI band: the plan limits in one tile (how many are at risk, or the lowest), then the
 *   agents' activity figures.
 * - The plan limits board (`limits-board.tsx`): a row per subscription, a column per limit
 *   window, each row opening to its plain limit cards.
 * - Agent activity (turns counted by the hooks, with tokens and cost only where an agent reported
 *   them), then the live ACP sessions.
 *
 * Activity needs no account linked. Plan limits are optional: with none tracked and no hub saved
 * they are one closed line at the end with the way to Settings, never an empty page.
 *
 * ## The machine's, not a workspace's
 *
 * Usage and budget readings live in this machine's hub and never synchronize, so the view takes
 * no `ws` and reads the same whichever workspace the switcher names. The rail lists it in its own
 * Machine group.
 *
 * ## One Refresh
 *
 * The page re-reads every 30 seconds. Refresh runs a real collection when there is something to
 * collect (`POST /api/budget/collection/refresh`: the passive scan, when live checks are on one
 * check with each linked provider, and one with each CLIProxyAPI hub), else only re-reads. It
 * shows that it is working, then says what happened: one all-good line in the bar, anything else
 * (a reason per provider or hub) at the top of the page, for a minute. With live checks on, each
 * account says when it was last checked, and when that check failed it says why, so an old figure
 * is never shown without its reason (`lib/live-usage.ts`). Between reads the reset countdowns and
 * the readings' ages tick by the seconds the page has held the answer (`tickSeconds`).
 *
 * ## Rendered, never recomputed
 *
 * Every figure is a field of the payload. An unknown figure is a dash or the word "Unknown" with
 * the payload's reason, never 0. The unsafe state is a word, an icon and a hatched edge, never a
 * colour alone.
 *
 * `BudgetReportView` (the standalone limits report) and `UsageReportView` take the payload (and
 * the seconds held) as props and read no context, so a test renders them from a server's answer;
 * `BudgetView` is the fetch and the clock.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCw } from "lucide-react";
import "@/components/analytics/analytics.css";
import { AuthError, getBudgetPolling, getUsage, refreshBudget } from "@/lib/api";
import { REFRESH_RESULT_MS, providerFor, proxyAccountFor, proxyLiveStatus, refreshLines, visibleRefreshLines, type LiveLine } from "@/lib/live-usage";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useSession } from "@/lib/session";
import type { PollingStatus, ProxySourceStatus, UsageView } from "@/lib/telemetry-types";
import { BUDGET_REFRESH_MS, clockText, machineAbsentText, pressureRatioText, reserveText } from "@/lib/budget-text";
import type { AcpUsage, BudgetView as BudgetPayload } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ShowDetails } from "@/components/plain/PlainCard";
import { StatusPill } from "@/components/plain/StatusPill";
import { PROVISIONAL_WORDS, budgetNothingPlain } from "@/lib/plain-language";
import { viewIcon } from "@/components/nav/nav-model";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { openUsageSettings } from "@/settings/telemetry-anchor";
import { ErrorState, LoadingState } from "@/views/ViewChrome";
import { PlanLimitsBoard } from "./limits-board";
import { AccountSection, LiveNote, UNKNOWN } from "./limits-report";
import { AgentActivity, PhoneSources, PlanLimitsOff, UsageBar, UsageControls, UsageKpis, refreshLinesInPage } from "./usage-parts";

/** What Refresh is doing: working, or what it did last and when (`Date.now()`), shown for a minute. */
export interface RefreshState {
  readonly busy: boolean;
  readonly lines: readonly LiveLine[] | null;
  readonly finishedAt: number | null;
}

/** How full the model's context window is: a thin bar beside the two numbers it is drawn from. */
function ContextBar({ used, size }: { used: number; size: number }) {
  const share = Math.min(1, Math.max(0, used / size));
  return (
    <span
      role="meter"
      aria-label="Context window used"
      aria-valuemin={0}
      aria-valuemax={size}
      aria-valuenow={used}
      data-context-bar
      className="inline-block h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-surface-sunken align-middle"
    >
      <span aria-hidden className="block h-full rounded-full" style={{ width: `${share * 100}%`, background: share >= 0.9 ? "var(--plain-tight-fg)" : "var(--viz-accent)" }} />
    </span>
  );
}

function SessionUsage({ sessions, title = "Recent ACP sessions" }: { sessions: readonly AcpUsage[]; title?: string }) {
  const number = new Intl.NumberFormat("en-US");
  const tokens = (value: number | null) => value === null ? "unknown" : number.format(value);
  return (
    <section aria-label="ACP sessions" className="min-w-0 rounded-xl border bg-card text-card-foreground" data-testid="usage-sessions">
      <header className="px-3.5 pt-3.5 pb-1">
        <h3 className="text-body font-semibold">{title}</h3>
        <p className="text-label text-muted-foreground">Agent readings on this computer. Context shows how much of the conversation fits in the model’s window. Subscription limits are tracked separately.</p>
      </header>
      <ul className="m-0 list-none divide-y p-0 text-label">
        {sessions.map((row) => (
          <li key={row.sessionRef} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="break-all font-semibold">{row.harness}</p>
              <p className="text-text-secondary">{row.sessionRef.slice(0, 8)} · <time dateTime={row.observedAt}>{clockText(row.observedAt)}</time></p>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 tabular-nums">
              {row.totalTokens !== null && <span>{number.format(row.totalTokens)} tokens in {row.reportedTurns} reported {row.reportedTurns === 1 ? "turn" : "turns"}</span>}
              {row.context && (
                <span className="inline-flex items-center gap-2">
                  {row.context.used !== null && row.context.size ? <ContextBar used={row.context.used} size={row.context.size} /> : null}
                  <span>Context {tokens(row.context.used)} / {tokens(row.context.size)}</span>
                </span>
              )}
              {row.cost && <span>{row.cost.amount} {row.cost.currency}</span>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const NO_HUBS: readonly ProxySourceStatus[] = [];

/**
 * The standalone limits report, from one `GET /api/budget` payload and the seconds the page has
 * held it: every account's plain limit cards, with the reserve, the rule and Refresh above them.
 * The Usage page draws its limits as the board (`limits-board.tsx`) and opens each row to the
 * same `AccountSection`; this report is what the end-to-end suites (budget-e2e, live-e2e) render
 * from a real server's answer.
 */
export function BudgetReportView({
  view,
  heldSeconds,
  onRefresh,
  polling = null,
  refresh = { busy: false, lines: null, finishedAt: null },
  proxySources = NO_HUBS,
}: {
  view: BudgetPayload;
  heldSeconds: number;
  onRefresh?: () => void;
  polling?: PollingStatus | null;
  refresh?: RefreshState;
  /** The CLIProxyAPI hubs, so an account one of them pools is named and checked as the hub's. */
  proxySources?: readonly ProxySourceStatus[];
}) {
  const absent = machineAbsentText(view);
  const unsafe = view.accounts.flatMap((account) => account.limits).filter((limit) => limit.pressure.state === "unsafe").length;
  const sessions = view.acpSessions?.length ? <SessionUsage sessions={view.acpSessions} /> : null;
  if (absent && sessions) return sessions;
  if (absent) {
    // Nothing is collected on this computer: the page is its empty state, and nothing else.
    return (
      <EmptyState
        icon={viewIcon("budget")}
        title="No usage readings yet"
        data-budget=""
        action={
          view.budgetCapture ? (
            onRefresh ? (
              <EmptyStateAction onClick={onRefresh} disabled={refresh.busy} aria-busy={refresh.busy || undefined} data-testid="budget-refresh" data-busy={refresh.busy ? "" : undefined}>
                <RefreshCw aria-hidden className={cn(refresh.busy && "animate-spin")} />
                {refresh.busy ? "Checking…" : "Refresh"}
              </EmptyStateAction>
            ) : null
          ) : (
            <EmptyStateAction onClick={() => openUsageSettings()} data-budget-settings="">
              Open usage settings
            </EmptyStateAction>
          )
        }
        footer={
          <>
            <div aria-live="polite" data-testid="budget-refresh-result" className="mb-2 space-y-1 text-left empty:hidden">
              {visibleRefreshLines(refresh)?.map((line, index) => (
                <LiveNote key={index} line={line} testId="budget-refresh-line" />
              ))}
            </div>
            <ShowDetails dense>
              <div className="text-left" data-testid="budget-none">
                <p className={UNKNOWN} data-unknown>
                  {absent.reason}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">{absent.hint}</p>
              </div>
            </ShowDetails>
          </>
        }
      >
        <span data-testid="budget-none-plain">{budgetNothingPlain(view.budgetCapture)}</span>
      </EmptyState>
    );
  }
  return (
    <div className="@container space-y-5" data-budget>
      <header className="space-y-2">
        <p className="text-[15px] leading-relaxed" data-testid="budget-intro">
          {`Your subscription limits on this computer, and whether your recent pace keeps a safety reserve of ${Math.round(view.reserve.percent * 10) / 10}%${
            view.reserve.source === "provisional_default" ? " (a default until you set one)" : ""
          }. The pace check is ${PROVISIONAL_WORDS}.`}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
          {unsafe > 0 ? <StatusPill status="at_risk" label={`${unsafe} limit${unsafe === 1 ? "" : "s"} at risk`} /> : null}
          <span>Updated {clockText(view.asOf)}</span>
          {onRefresh ? (
            <Button
              variant="outline"
              size="xs"
              // Drawn at 24px beside the timestamp; on touch a ::before carries a 46px target.
              className="ml-auto relative pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-[11px] pointer-coarse:before:content-['']"
              onClick={onRefresh}
              disabled={refresh.busy}
              aria-busy={refresh.busy || undefined}
              data-testid="budget-refresh"
              data-busy={refresh.busy ? "" : undefined}
            >
              <RefreshCw aria-hidden className={cn(refresh.busy && "animate-spin")} />
              {refresh.busy ? "Checking…" : "Refresh"}
            </Button>
          ) : null}
        </div>
        <div aria-live="polite" data-testid="budget-refresh-result" className="space-y-1 empty:hidden">
          {visibleRefreshLines(refresh)?.map((line, index) => (
            <LiveNote key={index} line={line} testId="budget-refresh-line" />
          ))}
        </div>
        <ShowDetails label="Show rule details">
          <p className="text-[11px] text-muted-foreground" data-testid="budget-reserve">
            Protected reserve: {reserveText(view.reserve)}.
          </p>
          <p className="text-[11px] text-muted-foreground" data-testid="budget-rule">
            Pressure is the observed pace over the sustainable pace (what is left above the reserve over the time to the reset); unsafe at{" "}
            {pressureRatioText(view.pressureRule.unsafeAtRatio)} or over. Provisional until an admission policy defines it.
          </p>
          <p className="text-[11px] text-muted-foreground" data-testid="budget-as-of">
            Read at {clockText(view.asOf)}, every {BUDGET_REFRESH_MS / 1000} s. Capture {view.budgetCapture ? "on" : "off"}. Live checks{" "}
            {polling === null ? "unknown" : polling.active ? "on" : polling.livePolling ? "on, but capture is off" : "off"}.
            {unsafe > 0 ? <span data-testid="budget-unsafe-count"> {unsafe} unsafe limit{unsafe === 1 ? "" : "s"}.</span> : null}
          </p>
        </ShowDetails>
      </header>
      {sessions}
      {view.accounts.map((account) => {
        const proxy = proxyAccountFor(proxySources, account.accountRef);
        return (
          <AccountSection
            key={`${account.provider}:${account.accountRef}`}
            account={account}
            view={view}
            heldSeconds={heldSeconds}
            live={proxy ? proxyLiveStatus(proxy) : providerFor(polling, account.provider, account.accountRef)}
            proxy={proxy}
          />
        );
      })}
    </div>
  );
}

/**
 * The Usage page, from one `GET /api/usage` answer and the seconds the page has held it: the bar
 * (desk) or the sources row (phone), Refresh's lines, the KPI band, the plan limits board, agent
 * activity, the live sessions, and plan limits' closed line when nothing is tracked.
 */
export function UsageReportView({
  view,
  heldSeconds,
  onRefresh,
  refresh,
  polling = null,
  onOpenTicket,
  controls = true,
  readError = null,
}: {
  view: UsageView;
  heldSeconds: number;
  /** The page's one Refresh: a collection when there is something to collect, else a re-read. */
  onRefresh?: () => void;
  refresh?: RefreshState;
  polling?: PollingStatus | null;
  onOpenTicket?: (workspace: string, ref: string) => void;
  /** False when the page's controls are drawn elsewhere (the phone header, beside the page name). */
  controls?: boolean;
  /** The last re-read failed: the page says so and keeps showing the previous read. */
  readError?: Error | null;
}) {
  const nowMs = Date.parse(view.asOf) + heldSeconds * 1000;
  const limits = view.planLimits;
  const tracked = limits !== null && limits.accounts.length > 0;
  const board = tracked || view.proxySources.length > 0;
  const lines = refreshLinesInPage(refresh);
  return (
    <div data-usage className="flex h-full min-h-0 flex-col">
      {controls ? <UsageBar view={view} refresh={refresh} onRefresh={onRefresh} /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="empty-host min-h-full px-page py-4 max-md:px-3 max-md:py-3">
          <div className="@container flex flex-col gap-3">
            {controls ? null : <PhoneSources view={view} refresh={refresh} />}
            <div aria-live="polite" data-testid="budget-refresh-result" className="space-y-1 empty:hidden">
              {lines?.map((line, index) => (
                <LiveNote key={index} line={line} testId="budget-refresh-line" />
              ))}
            </div>
            {readError ? <p className={UNKNOWN}>The last refresh failed ({readError.message}); showing the previous read.</p> : null}
            <UsageKpis view={view} nowMs={nowMs} />
            {board ? <PlanLimitsBoard view={view} heldSeconds={heldSeconds} polling={polling} onRefresh={onRefresh} busy={refresh?.busy} /> : null}
            <AgentActivity view={view} now={nowMs} onOpenTicket={onOpenTicket} />
            {view.sessions.length > 0 ? <SessionUsage sessions={view.sessions} title="Live ACP sessions" /> : null}
            {board ? null : <PlanLimitsOff why={limits ? machineAbsentText(limits)?.reason : "Plan limits are not tracked on this computer."} />}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Seconds since `since` (a `Date.now()`), ticking once a second. */
function useHeldSeconds(since: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  return Math.max(0, Math.floor((Math.max(now, since) - since) / 1000));
}

/** One read and the instant the page received it, set together so a countdown never ticks from the previous answer's clock. */
interface Held {
  readonly view: UsageView;
  readonly receivedAt: number;
  /** Live polling's status, read when plan limits are tracked; null without them or when that read failed (the page still works). */
  readonly polling: PollingStatus | null;
}

/**
 * The usage, re-read every {@link BUDGET_REFRESH_MS} while the page is visible and at once when
 * it becomes visible again. Usage lives in the hub, not in a workspace, so the page's workspace
 * fingerprint says nothing about it and is not a reason to re-read.
 */
function useLiveUsage(onAuthError: (error: AuthError) => void): { held: Held | null; error: Error | null; reload: () => Promise<void> } {
  const [held, setHeld] = useState<Held | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const authRef = useRef(onAuthError);
  authRef.current = onAuthError;
  const alive = useRef(true);
  const reload = useCallback(() => {
    return getUsage()
      .then(async (view) => [view, view.planLimits ? await getBudgetPolling().catch(() => null) : null] as const)
      .then(([view, polling]) => {
        if (!alive.current) return;
        setHeld({ view, receivedAt: Date.now(), polling });
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!alive.current) return;
        if (caught instanceof AuthError) authRef.current(caught);
        else setError(caught instanceof Error ? caught : new Error(String(caught)));
      });
  }, []);
  useEffect(() => {
    alive.current = true;
    void reload();
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, BUDGET_REFRESH_MS);
    const onVisible = () => {
      if (!document.hidden) void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);
  return { held, error, reload };
}

/**
 * Refresh, the page's one: with something to collect (capture on, or a hub turned on), one
 * collection now and then a re-read, after which the lines say what happened per provider and
 * per hub; with nothing to collect, only a re-read and no lines. Busy while it runs, and never
 * twice at once. A failure of the request itself (the server gone, say) is said too, and the page
 * re-reads what is stored either way.
 */
function useRefresh(reload: () => Promise<void>, onAuthError: (error: AuthError) => void, collect: boolean): { state: RefreshState; run: () => void } {
  const [state, setState] = useState<RefreshState>({ busy: false, lines: null, finishedAt: null });
  const busy = useRef(false);
  const authRef = useRef(onAuthError);
  authRef.current = onAuthError;
  const collectRef = useRef(collect);
  collectRef.current = collect;
  const run = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    setState((previous) => ({ ...previous, busy: true }));
    if (!collectRef.current) {
      void reload().finally(() => {
        busy.current = false;
        setState({ busy: false, lines: null, finishedAt: null });
      });
      return;
    }
    refreshBudget()
      .then((result) => refreshLines(result))
      .catch((caught: unknown): LiveLine[] => {
        if (caught instanceof AuthError) authRef.current(caught);
        return [{ tone: "warn", text: `The check didn't run (${caught instanceof Error ? caught.message : String(caught)}). Showing what is stored.` }];
      })
      .then(async (lines) => {
        await reload();
        busy.current = false;
        setState({ busy: false, lines, finishedAt: Date.now() });
      });
  }, [reload]);
  // The lines say "just now": gone after a minute, when the account lines carry the age.
  useEffect(() => {
    if (state.finishedAt === null) return;
    const timer = window.setTimeout(() => setState((previous) => (previous.finishedAt === state.finishedAt ? { ...previous, lines: null, finishedAt: null } : previous)), REFRESH_RESULT_MS);
    return () => window.clearTimeout(timer);
  }, [state.finishedAt]);
  return { state, run };
}

export function BudgetView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const { held, error, reload } = useLiveUsage(onAuthError);
  const heldSeconds = useHeldSeconds(held?.receivedAt ?? 0);
  const collect = held !== null && (held.view.capture || held.view.proxySources.some((source) => source.enabled));
  const refresh = useRefresh(reload, onAuthError, collect);
  const session = useSession();
  // On the phone the page's controls sit beside its name, in the shell's header.
  const slot = usePhoneHeaderSlot();
  const header = slot
    ? createPortal(
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1" data-usage-header>
          <UsageControls compact onRefresh={refresh.run} busy={refresh.state.busy} />
        </div>,
        slot,
      )
    : null;

  if (held) {
    return (
      <>
        {header}
        <UsageReportView
          view={held.view}
          heldSeconds={heldSeconds}
          onRefresh={refresh.run}
          refresh={refresh.state}
          polling={held.polling}
          onOpenTicket={session.open}
          controls={slot === null}
          readError={error}
        />
      </>
    );
  }
  return (
    <div className="h-full overflow-y-auto">
      {header}
      <div className="empty-host min-h-full px-page py-4 max-md:px-3 max-md:py-3">{error ? <ErrorState error={error} /> : <LoadingState rows={3} />}</div>
    </div>
  );
}
