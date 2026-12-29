/**
 * The Return lens: what the work would have cost to hire, against what it cost with AI.
 *
 *   the answer      the return on total cost as one big figure with its verdict, beside a scale
 *                   that shows where break-even is and which side of it the work landed
 *   five figures    to hire, it cost, saved, leverage, team to match (the Overview's tile row)
 *   role by role    each role the work would need: its rate, the hours of its work counted two
 *                   ways, what hiring it would cost, and what its agents cost. A role opens to
 *                   the tickets it caught and how it is recognized.
 *
 * Every figure is the server's (`RoiResponse`, through `returnView`). The page only reads the
 * cost model; every figure the person owns is set in Cost setup, a dialog opened from here and
 * from nowhere else, and a figure still at its default wears an "assumed" mark.
 */
import { ChevronRight, CircleCheck, OctagonAlert, Settings2, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { formatDayRange, formatEffortHours, formatMoney, formatMultiple, formatNumber, formatPercent } from "@/components/analytics/format";
import { ReturnRange } from "@/components/analytics/ReturnRange";
import { StatTile } from "@/components/analytics/StatTile";
import { HelpToggle, ShowDetails } from "@/components/plain/PlainCard";
import { ProblemState } from "@/components/plain/States";
import { Skeleton } from "@/components/ui/skeleton";
import type { AnalyticsQuery, RoiResponse } from "@/lib/analytics-api";
import type { AuthError } from "@/lib/api";
import { afterHistorySettles, replaceUrl } from "@/lib/back-to-close";
import { cn } from "@/lib/utils";
import { CostSetupDialog, SCENARIOS } from "./CostSetupDialog";
import { costEdits } from "./cost-edits";
import { AssumedTag, Segmented, type CostApi } from "./return-parts";
import { RolePage } from "./RolePage";
import { aiDetail, assumedFigures, assumedWords, isAssumed, netFigure, peopleWords, returnView, scenarioWords, sharePercent, shareWords, type ReturnView, type RoleView } from "./return-model";

export function ReturnPage({ roi, stale = false, cost, error, onRetry, query, onAuthError, onOpenTicket }: {
  roi: RoiResponse | undefined;
  /** `roi` answers an earlier period or workspace while the new one loads: shown dimmed, and never kept past a failed read. */
  stale?: boolean;
  cost: CostApi | null;
  error: Error | undefined;
  onRetry: () => void;
  query: AnalyticsQuery;
  onAuthError: (error: AuthError) => void;
  onOpenTicket: (workspace: string, ref: string) => void;
}) {
  const [setup, setSetup] = useState(false);
  const [roleId, setRoleId] = useState<string | null>(() => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("role")));
  const root = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  // A role is a page of its own: opening it starts at the top, and Back returns to where the table was.
  const scroller = () => root.current?.closest<HTMLElement>("[data-analytics-scroll]") ?? null;
  const openRole = (id: string) => {
    place.current = scroller()?.scrollTop ?? 0;
    setRoleId(id);
  };
  // The focus follows the page: to the role's heading when it opens, back to its row when it closes.
  const shown = useRef<string | null>(roleId);
  useEffect(() => {
    const was = shown.current;
    shown.current = roleId;
    if (was === roleId) return;
    const within = root.current;
    if (!within) return;
    if (roleId) within.querySelector<HTMLElement>("[data-role-heading]")?.focus({ preventScroll: true });
    else if (was) [...within.querySelectorAll<HTMLElement>(`[data-role-row="${CSS.escape(was)}"] button, [data-role-card="${CSS.escape(was)}"] button, [data-role-absent="${CSS.escape(was)}"]`)].find((item) => item.offsetParent !== null)?.focus({ preventScroll: true });
  }, [roleId]);
  useLayoutEffect(() => {
    const box = scroller();
    if (box) box.scrollTop = roleId ? 0 : place.current;
    afterHistorySettles(() => {
      const url = new URL(window.location.href);
      if (url.searchParams.get("view") !== "analytics") return;
      roleId ? url.searchParams.set("role", roleId) : url.searchParams.delete("role");
      replaceUrl(url.toString());
    });
  }, [roleId]);
  if (error && (!roi || stale)) return <ProblemState title="The return could not be worked out" message={error.message} action={<button type="button" onClick={onRetry} className="focus-ring relative min-h-0 rounded-md border px-2.5 py-1 text-label font-medium before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']">Try again</button>} />;
  if (!roi || !cost) return <ReturnSkeleton />;
  const view = returnView(roi, cost.model);
  const role = view.all.find((item) => item.roleId === roleId);
  const dialog = <CostSetupDialog open={setup} onOpenChange={setSetup} view={view} cost={cost} />;
  if (role) {
    return (
      <div ref={root} className={cn("transition-opacity", stale && "opacity-60")} aria-busy={stale || undefined} data-stale={stale ? "" : undefined}>
        <RolePage role={role} view={view} cost={cost} query={query} onAuthError={onAuthError} onBack={() => setRoleId(null)} onSetup={() => setSetup(true)} onOpenTicket={onOpenTicket} />
        {dialog}
      </div>
    );
  }
  return (
    <div ref={root} className={cn("flex flex-col gap-5 transition-opacity", stale && "opacity-60")} aria-busy={stale || undefined} data-stale={stale ? "" : undefined} data-return>
      <Answer view={view} cost={cost} onSetup={() => setSetup(true)} />
      <Figures view={view} />
      <RoleByRole view={view} cost={cost} onOpenRole={openRole} onSetup={() => setSetup(true)} />
      <ReturnMethod view={view} />
      {dialog}
    </div>
  );
}

// ---------------------------------------------------------------- the answer

type Verdict = { tone: "ok" | "risk"; icon: LucideIcon; word: string };
function verdictOf(view: ReturnView): Verdict | null {
  const { multiple, hours } = view.primary;
  if (view.spendStatus !== "confirmed" || multiple === null || !hours) return null;
  return multiple >= 1
    ? { tone: "ok", icon: CircleCheck, word: "Paid for itself" }
    : { tone: "risk", icon: OctagonAlert, word: "Cost more than it returned" };
}

function Answer({ view, cost, onSetup }: { view: ReturnView; cost: CostApi; onSetup: () => void }) {
  const money = (value: number) => formatMoney(value, view.sign);
  const words = scenarioWords(view.mode);
  const { primary, measured, planned, estimates, spendStatus } = view;
  const unknown = spendStatus === "unknown";
  const verdict = verdictOf(view);
  const figures = assumedFigures(cost.model);
  const assumed = assumedWords(figures, scenarioWords(cost.model.scenario.mode).whose);
  const defaults = view.caveats.default_cost_model;
  return (
    <section aria-label="Return on total cost" className="flex flex-col gap-4" data-return-answer>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-label font-medium text-muted-foreground">
          Return on total cost · {formatDayRange(view.period.from, view.period.to)} · {view.scope}
        </p>
        <div className="flex items-center gap-2">
          <span className="text-label text-muted-foreground max-sm:hidden">Profile</span>
          <Segmented label="Profile: who pays" value={cost.model.scenario.mode} options={SCENARIOS} onChange={(mode) => cost.apply(costEdits.scenario(cost.model, mode))} />
          <button type="button" onClick={onSetup} className="focus-ring relative inline-flex h-control-md min-h-0 items-center gap-1.5 rounded-md border bg-card px-2.5 text-body font-medium transition-colors before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] hover:bg-surface-hover max-md:h-[30px]" data-cost-setup>
            <Settings2 aria-hidden className="size-3.5 text-text-tertiary" />
            Cost setup
          </button>
        </div>
      </div>
      <div className="text-body text-text-secondary">
        <p className="font-medium text-foreground">
          {planned ? `Based on estimates for ${estimates.covered} of ${estimates.total} completed tickets` : "Agent-time equivalent · No completed tickets with estimates"}
        </p>
        {planned ? <p>Staple estimates do not guarantee human completion times. Tickets without estimates add no hiring value here.</p> : null}
      </div>
      {unknown ? (
        <Notice tone="tight" action={<NoticeButton onClick={onSetup}>Set AI cost</NoticeButton>} data="no_ai_spend">
          AI spend is unknown for this period. Enter your bills or confirm a free setup to see the return.
        </Notice>
      ) : primary.multiple === null ? (
        <h2 className="text-display font-semibold" data-nothing-spent>Nothing was spent in this period, so there is no return to work out.</h2>
      ) : primary.hours === 0 ? (
        <p>No agent hours or completed estimates to price in this period.</p>
      ) : (
        <div className="grid items-center gap-x-10 gap-y-4 lg:grid-cols-[minmax(0,auto)_minmax(0,1fr)]">
          <div className="min-w-0">
            <p className="text-[48px] leading-none font-semibold tracking-tight md:text-[56px]" data-figure>
              {formatMultiple(primary.multiple)}
            </p>
            <p className="mt-2 text-reading font-medium">{spendStatus === "assumed" ? "Estimated return on total cost" : "Return on total cost"}</p>
            <p className="text-label text-muted-foreground">
              Hiring value ÷ (AI spend + {words.personShort})
            </p>
            {verdict ? (
              <p className="mt-3">
                <span className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-label leading-none font-medium" style={{ color: `var(--plain-${verdict.tone}-fg)`, backgroundColor: `var(--plain-${verdict.tone}-bg)`, borderColor: `var(--plain-${verdict.tone}-border)` }} data-verdict={verdict.tone}>
                  <verdict.icon aria-hidden className="size-3.5" strokeWidth={2.25} />
                  {verdict.word}
                </span>
              </p>
            ) : null}
          </div>
          <div className="min-w-0 max-w-3xl">
            <p className="text-reading text-pretty text-text-secondary" data-answer-sentence>
              Hiring value is <b className="font-semibold text-foreground">{money(primary.value)}</b> and total cost is <b className="font-semibold text-foreground">{money(view.cost)}</b>.
              {view.roiPercent !== null ? <> ROI is {formatNumber(view.roiPercent, 1)}%.</> : null}
              {view.aiMultiple !== null ? <> Return on AI spend alone is {formatMultiple(view.aiMultiple)}.</> : null}
            </p>
            <ReturnRange compact className="mt-4" low={{ value: primary.multiple, label: planned ? "completed-ticket estimates" : "agent-time equivalent" }} high={null} />
            <p className="text-label text-muted-foreground">Break-even is 1×{view.breakEvenRate !== null ? ` at ${money(view.breakEvenRate)} per hour` : ""}.</p>
          </div>
        </div>
      )}
      {planned ? (
        <p className="text-body text-text-secondary" data-secondary>
          <b className="font-medium text-foreground">Agent-time equivalent{!unknown && measured.multiple !== null && measured.hours > 0 ? ` · ${formatMultiple(measured.multiple)}` : ""}</b>
          {" · "}{formatEffortHours(measured.hours)} at role rates, worth {money(measured.value)}. Sessions can include retries, failed attempts and unfinished work.
        </p>
      ) : null}
      {figures.length > 0 ? (
        <Notice action={<NoticeButton onClick={onSetup}>Set your figures</NoticeButton>} data="assumed">
          <AssumedTag className="mr-2 align-middle" />
          {defaults && defaults.count === defaults.of ? "Cost setup is not saved yet. " : null}
          {figures.length === 1 ? "One figure is a default" : `${figures.length} figures are defaults`}, not yours yet: {assumed.join(", ")}.
        </Notice>
      ) : null}
    </section>
  );
}

function Notice({ children, action, tone, data }: { children: ReactNode; action?: ReactNode; tone?: "tight"; data?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border px-3 py-2 text-label", tone === "tight" ? "border-[var(--plain-tight-border)] bg-[var(--plain-tight-bg)] text-[var(--plain-tight-fg)]" : "border-transparent bg-surface-sunken text-text-secondary")} data-notice={data ?? ""}>
      <p className="min-w-0 flex-1 basis-64">{children}</p>
      {action}
    </div>
  );
}
function NoticeButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="focus-ring relative h-6 min-h-0 shrink-0 rounded-md border bg-card px-2 text-label font-medium text-foreground before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-[''] hover:bg-surface-hover">
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- the five figures

function Figures({ view }: { view: ReturnView }) {
  const money = (value: number) => formatMoney(value, view.sign);
  const solo = view.mode === "solo";
  const words = scenarioWords(view.mode);
  const { primary, spendStatus } = view;
  const unknown = spendStatus === "unknown";
  const weeks = formatNumber(view.period.weeks);
  const net = spendStatus === "confirmed" ? netFigure(primary.net, null, money) : {
    label: "Estimated net value", value: unknown ? null : money(primary.net), sentence: "Hiring value less the assumed cost.",
  };
  const aiShare = view.cost > 0 ? view.aiSpend / view.cost : 0;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 max-xl:[&>*:last-child]:col-span-2" data-return-figures>
      <StatTile label="To hire the team" value={money(primary.value)} sentence={<>{formatEffortHours(primary.hours)} of {view.planned ? "completed-ticket estimates" : "agent time"} at role rates.</>} />
      <StatTile label={spendStatus === "confirmed" ? "It cost with AI" : "Estimated total cost"} value={unknown ? null : money(view.cost)} emptyText={`AI spend unknown. Directing time costs ${money(view.director.cost)}.`} sentence={<>{money(view.aiSpend)} of AI spend and {formatEffortHours(view.director.hours)} of {words.personShort}.</>}>
        <span role="img" aria-label={`AI spend is ${formatPercent(aiShare)} of the cost; the rest is ${words.personShort}`} className="mt-1 flex h-2 w-full gap-[2px]">
          {view.aiSpend > 0 ? <span className="min-w-[3px] rounded-full bg-[var(--viz-series-2)]" style={{ flexGrow: view.aiSpend, flexBasis: 0 }} /> : null}
          {view.director.cost > 0 ? <span className="min-w-[3px] rounded-full bg-[var(--viz-accent)]" style={{ flexGrow: view.director.cost, flexBasis: 0 }} /> : null}
        </span>
        <span aria-hidden className="flex flex-wrap gap-x-3 text-caption text-muted-foreground">
          <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-[var(--viz-series-2)]" />AI</span>
          <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-[var(--viz-accent)]" />{solo ? "Your time" : "Employee"}</span>
        </span>
      </StatTile>
      <StatTile label={net.label} value={net.value} emptyText="Needs AI spend" sentence={net.sentence} />
      <StatTile
        label={solo ? "Your leverage" : "Output per employee"}
        value={primary.leverage === null ? null : formatMultiple(primary.leverage)}
        sentence={`${view.planned ? "Estimated hours" : "Agent hours"} per hour spent directing.`}
        emptyText="No directing time counted"
      />
      <StatTile label="Team to match it" value={peopleWords(primary.fte)} unit="people" sentence={`Full-time for these ${weeks} weeks, to put in the same hours.`} />
    </div>
  );
}

// ---------------------------------------------------------------- role by role

/** Role | rate | the two counts of the work, each with its hours and what hiring would cost | the AI instead | open. */
const ROW = "grid grid-cols-[minmax(9rem,1fr)_6rem_minmax(18rem,23rem)_minmax(10rem,15rem)_1.5rem] items-start gap-x-5";
const LEDGER = "grid grid-cols-[minmax(0,1fr)_4.5rem_5.5rem] gap-x-3";

/**
 * Show roles with work or a charge in this scope. From 820px it is a table. Each narrower row is a card
 * with the two figures that matter (to hire, with AI) and the rest behind the role's page.
 */
function RoleByRole({ view, cost, onOpenRole, onSetup }: { view: ReturnView; cost: CostApi; onOpenRole: (roleId: string) => void; onSetup: () => void }) {
  const money = (value: number) => formatMoney(value, view.sign);
  const words = scenarioWords(view.mode);
  const high = view.planned;
  const sign = view.sign;
  const directorAssumed = isAssumed(cost.model, "director.hourlyRate") || isAssumed(cost.model, "director.hoursPerActiveDay");
  const present = [...view.roles, ...view.absent.filter((role) => role.aiCost > 0)];
  const inactive = view.absent.filter((role) => role.aiCost === 0);
  const unknown = view.spendStatus === "unknown";
  const total = { amount: unknown ? "Unknown" : money(view.cost), detail: `${unknown ? "Unknown" : money(view.aiSpend)} AI + ${money(view.director.cost)} ${words.personShort}`, muted: false };
  const estimatedAll = present.reduce((sum, role) => sum + role.estimatedTickets, 0);
  const ticketsAll = present.reduce((sum, role) => sum + role.tickets, 0);
  const scope = view.hub ? "this work" : view.scope;
  const daily = `${view.estimatedDays} days agents ran × ${formatNumber(view.director.hoursPerActiveDay)} h a day`;
  const actual = `${formatEffortHours(view.actualHours)} from monthly hours`;
  const time = view.actualHours || view.estimatedDays < view.director.activeDays ? actual + (view.estimatedDays ? ` + ${daily}` : "") : daily;
  const personDetail = time + (view.share < 1 ? shareWords(view.share, "hub activity") : "");
  const aiOf = (role: RoleView) => ({ amount: role.aiLines.length > 0 ? money(role.aiCost) : "—", detail: role.aiLines.length > 0 ? aiDetail(role.aiLines, sign, view.hub ? null : role.share, "its agent time") : "No AI cost assigned", muted: role.aiLines.length === 0 });
  const sharedDetail = aiDetail(view.shared.lines, sign, view.hub ? null : view.share, "agent time");
  // Said after a row's own figures: what opening it shows. One hidden sentence per role, for the table and the cards.
  const openHints = (
    <div hidden>
      {present.map((role) => (
        <span key={role.roleId} id={`open-role-${role.roleId}`}>
          Opens {role.title}: its tickets, how it is worked out and how it is recognized.
        </span>
      ))}
    </div>
  );
  const rate = (value: number) => `${sign}${formatNumber(value)}`;
  return (
    <section aria-label="Role by role" className="@container/roles rounded-xl border bg-card p-4" data-role-table>
      {openHints}
      <h3 className="text-title font-semibold">Role by role</h3>
      <p className="mt-0.5 max-w-4xl text-label text-pretty text-muted-foreground">
        {high ? "Completed-ticket estimates lead each row. Agent time prices recorded sessions separately." : "Agent time prices recorded sessions at each role’s rate."} Open a role for its tickets.
      </p>
      {view.unallocated > 0 ? (
        <p className="mt-1 text-label text-muted-foreground">{money(view.unallocated)} of hub AI spend has no activity to allocate to a workspace. It counts once in the hub total.</p>
      ) : null}

      {/* ── a desk: the table ── */}
      <div className="@max-[820px]/roles:hidden" data-role-layout="table">
        <div aria-hidden className={cn(ROW, "mt-3 border-b pb-1.5 text-caption font-medium tracking-[var(--tracking-eyebrow)] text-text-tertiary uppercase")}>
          <span>Role</span>
          <span className="text-right">Hourly rate</span>
          <span className={LEDGER}>
            <span>Counted by</span>
            <span className="text-right">Hours</span>
            <span className="text-right">To hire</span>
          </span>
          <span className="text-right">With AI instead</span>
          <span />
        </div>
        <ul>
          {present.map((role) => (
            <li key={role.roleId} className="border-b" data-role-row={role.roleId}>
              <button type="button" aria-describedby={`open-role-${role.roleId}`} onClick={() => onOpenRole(role.roleId)} className={cn(ROW, "focus-ring-inset group/role w-full min-h-0 py-3 text-left transition-colors hover:bg-surface-hover")}>
                <span className="min-w-0">
                  <span className="block truncate text-body font-medium group-hover/role:underline">{role.title}</span>
                  <span className="block text-label text-muted-foreground tabular-nums">{role.present ? `${role.tickets.toLocaleString("en-US")} tickets` : "Idle · paid AI only"}</span>
                </span>
                <span className="flex items-center justify-end gap-1.5 text-body tabular-nums">
                  <span className="font-medium">{rate(role.rate)}<span className="font-normal text-muted-foreground">/h</span></span>
                  {isAssumed(cost.model, `roles.${role.roleId}.hourlyRate`) ? <AssumedDot /> : null}
                </span>
                <Ledger measured={{ hours: role.measuredHours, cost: money(role.measuredValue) }} planned={{ hours: role.plannedHours, cost: role.estimatedTickets ? money(role.plannedValue) : "—", note: `${role.estimatedTickets} of ${role.tickets} tickets` }} />
                <AiCell {...aiOf(role)} />
                <ChevronRight aria-hidden className="mt-0.5 size-4 justify-self-end text-text-tertiary" />
              </button>
            </li>
          ))}
          {view.shared.lines.length > 0 ? (
            <li className={cn(ROW, "border-b py-3")} data-role-row="shared">
              <span className="min-w-0">
                <span className="block truncate text-body font-medium">AI shared by the whole team</span>
                <span className="block text-label text-muted-foreground">Counted once, not divided between roles</span>
              </span>
              <span />
              <span />
              <AiCell amount={money(view.shared.cost)} detail={sharedDetail} />
              <span />
            </li>
          ) : null}
          <li className={cn(ROW, "border-b py-3")} data-role-row="person">
            <span className="min-w-0">
              <span className="block truncate text-body font-medium">{words.person}, directing the agents</span>
              <span className="block text-label text-muted-foreground tabular-nums">{personDetail}</span>
            </span>
            <span className="flex items-center justify-end gap-1.5 text-body tabular-nums">
              <span className="font-medium">{rate(view.director.rate)}<span className="font-normal text-muted-foreground">/h</span></span>
              {directorAssumed ? <AssumedDot /> : null}
            </span>
            <span />
            <AiCell amount={money(view.director.cost)} detail={`${formatEffortHours(view.director.hours)} × ${rate(view.director.rate)} an hour`} />
            <span />
          </li>
          <li className={cn(ROW, "pt-3")} data-role-row="total">
            <span className="text-body font-semibold">In total</span>
            <span />
            <Ledger strong measured={{ hours: view.measured.hours, cost: money(view.measured.value) }} planned={{ hours: high?.hours ?? 0, cost: high ? money(high.value) : "—", note: `${estimatedAll} of ${ticketsAll} tickets` }} />
            <AiCell strong {...total} />
            <span />
          </li>
        </ul>
      </div>

      {/* ── narrow: one card per role, two figures each ── */}
      <ul className="mt-3 flex flex-col gap-2 @min-[820px]/roles:hidden" data-role-layout="cards">
        {present.map((role) => {
          const ai = aiOf(role);
          return (
            <li key={role.roleId} data-role-card={role.roleId}>
              <button type="button" aria-describedby={`open-role-${role.roleId}`} onClick={() => onOpenRole(role.roleId)} className="focus-ring flex w-full min-h-0 flex-col gap-2.5 rounded-lg border p-3 text-left transition-colors hover:bg-surface-hover">
                <span className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-body font-semibold">{role.title}</span>
                    <span className="block text-label text-muted-foreground tabular-nums">
                      {role.present ? `${role.tickets.toLocaleString("en-US")} tickets · ${rate(role.rate)}/h` : "Idle · paid AI only"}
                    </span>
                  </span>
                  <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-text-tertiary" />
                </span>
                <CardFigures hire={[{ label: "estimates", value: role.estimatedTickets ? money(role.plannedValue) : "—" }, { label: "agent time", value: money(role.measuredValue) }]} ai={ai} />
              </button>
            </li>
          );
        })}
        {view.shared.lines.length > 0 ? (
          <li className="flex items-baseline justify-between gap-3 rounded-lg border border-dashed p-3" data-role-card="shared">
            <span className="min-w-0">
              <span className="block text-body font-medium">AI shared by the whole team</span>
              <span className="block text-label text-muted-foreground">{sharedDetail}</span>
            </span>
            <span className="shrink-0 text-body font-medium tabular-nums">{money(view.shared.cost)}</span>
          </li>
        ) : null}
        <li className="flex items-baseline justify-between gap-3 rounded-lg border border-dashed p-3" data-role-card="person">
          <span className="min-w-0">
            <span className="block text-body font-medium">{words.person}, directing the agents</span>
            <span className="block text-label text-muted-foreground tabular-nums">{formatEffortHours(view.director.hours)} × {rate(view.director.rate)}/h</span>
          </span>
          <span className="shrink-0 text-body font-medium tabular-nums">{money(view.director.cost)}</span>
        </li>
        <li className="flex flex-col gap-2.5 rounded-lg bg-surface-sunken p-3" data-role-card="total">
          <span className="text-body font-semibold">In total</span>
          <CardFigures strong hire={[{ label: "estimates", value: high ? money(high.value) : "—" }, { label: "agent time", value: money(view.measured.value) }]} ai={total} />
        </li>
      </ul>

      {view.fallbacks.length > 0 ? (
        <p className="mt-3 text-label text-pretty text-[var(--plain-tight-fg)]" data-caveat="mapping_fallback">
          {fallbackWords(view)}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        {inactive.length > 0 ? (
          <p className="text-label text-muted-foreground" data-roles-absent>
            No activity or allocated cost for {scope} from{" "}
            {inactive.map((role, index) => (
              <span key={role.roleId}>
                {index > 0 ? ", " : null}
                <button type="button" onClick={() => onOpenRole(role.roleId)} className="focus-ring relative min-h-0 rounded-sm underline decoration-dotted underline-offset-2 before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-[''] hover:text-foreground" data-role-absent={role.roleId}>
                  {role.title}
                </button>
              </span>
            ))}
            .
          </p>
        ) : null}
        <button type="button" onClick={onSetup} className="focus-ring relative inline-flex h-6 min-h-0 items-center gap-1 rounded-md text-label font-medium text-muted-foreground before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] hover:text-foreground">
          <Settings2 aria-hidden className="size-3.5" />
          Change rates and AI cost
        </button>
        <HelpToggle dense>
          Agent time can include failed attempts, retries and unfinished work. Staple uses ticket labels, titles, kinds, workspaces and agent names to infer roles. Open a role to change its rules.
        </HelpToggle>
      </div>
    </section>
  );
}

/** The `mapping_fallback` caveat in words: which kind of work or rule names a role the list no longer has. */
function fallbackWords(view: ReturnView): string {
  const used = view.fallbacks[0]?.usedTitle ?? "the first role";
  const what = view.fallbacks.map((fallback) => (fallback.type !== null ? `${fallback.type} work` : `rule ${(fallback.rule ?? 0) + 1}`));
  return `${what.join(", ")} ${what.length === 1 ? "names a role" : "name roles"} no longer in the list, so ${what.length === 1 ? "its hours are" : "their hours are"} priced as ${used}. Open a role and add that kind of work to it to move ${what.length === 1 ? "it" : "them"}.`;
}

/** A card's two figures side by side: what hiring would cost (both counts) and what the AI cost. */
function CardFigures({ hire, ai, strong = false }: { hire: readonly { label: string; value: string }[]; ai: { amount: string; detail: string; muted: boolean }; strong?: boolean }) {
  const weight = strong ? "font-semibold" : "font-medium";
  return (
    <span className="grid grid-cols-2 gap-3">
      <span className="min-w-0">
        <span className="block text-caption font-medium tracking-[var(--tracking-eyebrow)] text-text-tertiary uppercase">To hire</span>
        {hire.filter((line) => line.value !== "—").map((line) => (
          <span key={line.label} className="flex items-baseline gap-1.5 tabular-nums">
            <span className={cn("text-body", weight)}>{line.value}</span>
            <span className="truncate text-label text-muted-foreground">{line.label}</span>
          </span>
        ))}
      </span>
      <span className="min-w-0">
        <span className="block text-caption font-medium tracking-[var(--tracking-eyebrow)] text-text-tertiary uppercase">With AI instead</span>
        <span className={cn("block text-body tabular-nums", weight, ai.muted && "font-normal text-muted-foreground")}>{ai.amount}</span>
        <span className={cn("block text-label text-pretty text-muted-foreground", ai.muted && "italic")}>{ai.detail}</span>
      </span>
    </span>
  );
}

/** The two counts of one role's work, each on its own labelled line: the hours, and what hiring for them costs. */
function Ledger({ measured, planned, strong = false }: { measured: { hours: number; cost: string }; planned: { hours: number; cost: string; note?: string }; strong?: boolean }) {
  const weight = strong ? "font-semibold" : "font-medium";
  return (
    <span className="block min-w-0 text-body tabular-nums" data-ledger>
      {planned.cost !== "—" ? (
        <span className={LEDGER}>
          <span className="truncate text-label leading-5 text-muted-foreground">
            Estimates{planned.note ? <span className="text-text-tertiary"> · {planned.note}</span> : null}
          </span>
          <span className="text-right">{formatEffortHours(planned.hours)}</span>
          <span className={cn("text-right", weight)}>{planned.cost}</span>
        </span>
      ) : null}
      <span className={LEDGER}>
        <span className="truncate text-label leading-5 text-muted-foreground">Agent time</span>
        <span className="text-right">{formatEffortHours(measured.hours)}</span>
        <span className={cn("text-right", weight)}>{measured.cost}</span>
      </span>
    </span>
  );
}

/** What was paid instead: the amount for the period, and under it what that is made of. */
function AiCell({ amount, detail, muted = false, strong = false }: { amount: string; detail: string; muted?: boolean; strong?: boolean }) {
  return (
    <span className="block min-w-0 text-right" data-ai-cell>
      <span className={cn("block text-body tabular-nums", strong ? "font-semibold" : "font-medium", muted && "font-normal text-muted-foreground")} data-ai-amount>{amount}</span>
      <span className={cn("block text-label text-pretty text-muted-foreground", muted && "italic")}>{detail}</span>
    </span>
  );
}
/** The assumed mark, small enough for a table cell; its words are in the title and for a screen reader. */
function AssumedDot() {
  return (
    <span title="A default, not your figure. Change it in Cost setup." className="inline-flex" data-assumed>
      <span className="sr-only">assumed</span>
      <span aria-hidden className="size-2.5 rounded-full border border-dashed border-[var(--viz-track-edge)]" />
    </span>
  );
}

// ---------------------------------------------------------------- method, loading

function ReturnMethod({ view }: { view: ReturnView }) {
  return (
    <ShowDetails dense label="How the return is worked out">
      <ul className="max-w-3xl list-disc space-y-1.5 pl-5 text-body text-text-secondary">
        <li>Return = value of the work ÷ (AI spend + the directing person&apos;s time). Value = each role&apos;s hours × that role&apos;s rate.</li>
        <li>Completed tickets contribute their estimates unless a descendant carries the plan. Agent time counts sessions separately, capped at {view.attemptCapHours} hours each.</li>
        <li>Directing time uses actual monthly hours prorated by calendar day when entered. Other months use hours per active day across the hub. Approval wait time is excluded.</li>
        <li>Subscriptions and monthly API bills count by day between their effective months, including paid seats on idle roles.</li>
        {view.spendStatus !== "unknown" && view.costPerItem !== null && view.aiCostPerItem !== null ? (
          <li>Cost per completed ticket is {formatMoney(view.costPerItem, view.sign)}, including {formatMoney(view.aiCostPerItem, view.sign)} for AI.</li>
        ) : null}
        {view.share < 1 ? (
          <li data-method-share>
            This is one workspace: it carries {sharePercent(view.share)} of the shared AI spend and of the directing time, based on agent hours. Role expenses use each role’s own hours. Where there are no hours, completed tickets determine the share.
          </li>
        ) : null}
        <li>The role of a ticket is read from the kind of agent work it was and from your rules (labels, title words, agent names, kinds, workspaces). You can see and change that by opening the role; it is not a recorded fact.</li>
        <li data-method-estimates>Estimates cover {view.estimates.covered.toLocaleString("en-US")} of {view.estimates.total.toLocaleString("en-US")} finished tickets; the rest add nothing to the estimates line.</li>
      </ul>
    </ShowDetails>
  );
}

function ReturnSkeleton() {
  return (
    <div className="flex flex-col gap-5" role="status" aria-busy="true" data-return-skeleton>
      <span className="sr-only">Working out the return</span>
      <div className="space-y-3">
        <Skeleton className="h-3 w-56 rounded-full" />
        <Skeleton className="h-14 w-64 rounded-md" />
        <Skeleton className="h-4 w-full max-w-3xl rounded-full" />
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-28 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
