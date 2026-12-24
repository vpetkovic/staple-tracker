/**
 * The Usage page's plan limits: one board with a row per subscription and a column per limit
 * window, so every account's 5-hour and weekly meters line up and the whole set reads at a glance.
 *
 * - The rows come from `planGroups` (usage-data.ts): one group per CLIProxyAPI hub, then this
 *   computer's Claude Code and Codex folders. An account is named by its display, never its ref.
 *   A subscription signed in twice on a hub is one row (`foldDuplicates`): one allowance, not two.
 * - The columns are derived once across every row (`boardColumns`): one per window length,
 *   shortest first, at most {@link MAX_COLUMNS}; the rest are behind the row's details.
 * - Each cell is a figure, a meter with the reserve tick and one caption. At risk is a word, an
 *   icon and the hatched edge, never colour alone; a limit with no reading is a dash and a hollow
 *   meter, never 0.
 * - A row with stored readings opens (a native disclosure) to the account's plain limit cards,
 *   the same `AccountSection` the standalone report draws (limits-report.tsx).
 *
 * `limitsHeadline` is the page's Plan limits tile: the same readings in one sentence.
 *
 * The grid is a container query on the board (`@container/limits`): from `@3xl` the header and
 * every row share one column template; below it each window stacks under the account's name.
 */
import { AlertTriangle, ChevronRight, CircleCheck, CircleDashed, RefreshCw } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";
import { HelpToggle, ShowDetails } from "@/components/plain/PlainCard";
import { StatusPill } from "@/components/plain/StatusPill";
import { Button } from "@/components/ui/button";
import { BUDGET_REFRESH_MS, clockText, pressureRatioText, reserveText, tickSeconds } from "@/lib/budget-text";
import { proxyAccountFor, proxyLiveStatus, providerFor } from "@/lib/live-usage";
import { PROVISIONAL_WORDS, barPercent, limitName, plainAge, plainCountdown, pressureSentence, pressureStatus, readingGaugeDescription } from "@/lib/plain-language";
import type { PollingStatus, UsageView } from "@/lib/telemetry-types";
import type { BudgetAccountView, BudgetLimitReading } from "@/lib/types";
import { cn } from "@/lib/utils";
import { checkedText } from "@/settings/proxy-sources";
import { AccountSection, SMALL_TAP, UNSAFE_HATCH } from "./limits-report";
import { PLAN_STALE_SECONDS, planGroups, type PlanAccountCheck, type PlanAccountRow, type PlanGroup, type PlanWindowRow } from "./usage-data";

/** How many window columns the board draws; further windows are in the row's details. */
export const MAX_COLUMNS = 4;

const EYEBROW = "text-caption font-medium tracking-[var(--tracking-eyebrow)] text-text-tertiary uppercase";

// ---------------------------------------------------------------- words

/** "5-hour", "Weekly", "Weekly Opus": a limit's name without " limit". */
const shortName = (limitKey: string, windowSeconds: number | null): string => limitName({ limitKey, windowSeconds }).replace(/ limit$/, "");

/** The name inside a sentence: "5-hour", "weekly", "weekly Opus". */
const sentenceName = (limitKey: string, windowSeconds: number | null): string =>
  shortName(limitKey, windowSeconds)
    .split(" ")
    .map((word) => (word === "Opus" ? word : word.toLowerCase()))
    .join(" ");

const reserveWords = (percent: number): string => `${Math.round(percent * 10) / 10}%`;

/** Why an at-risk limit is at risk, as the end of a sentence: "reaches the 20% reserve in 1h 19m". */
export function riskReason(limit: BudgetLimitReading): string {
  const { pressure } = limit;
  const reserve = reserveWords(pressure.reservePercent);
  const reach = pressure.reserveReach;
  if (reach?.atPace === "before_reset" && reach.seconds !== null) return `reaches the ${reserve} reserve in ${plainCountdown(reach.seconds)}`;
  if (reach?.atPace === "already" || pressure.missing.ratio === "reserve_reached") return `is at or below the ${reserve} reserve`;
  return "uses everything above the reserve by its reset";
}

/** A row's name. A hub account whose display fell back to its raw ref (its hub since removed) is named by its provider instead. */
function rowName(row: Pick<PlanAccountRow, "id" | "label" | "providerLabel">): string {
  return row.label === row.id && row.id.startsWith("cliproxy-") ? `${row.providerLabel} subscription` : row.label;
}

const readable = (limit: BudgetLimitReading): boolean => limit.status === "current" && limit.remainingPercent !== null;

/** The stored account behind a row, and a window's stored limit: engineering's join when the view model carries it, else by key. */
function joinedAccount(row: PlanAccountRow, accounts: readonly BudgetAccountView[]): BudgetAccountView | null {
  return (row as PlanAccountRow & { account?: BudgetAccountView | null }).account ?? accounts.find((account) => account.accountRef === row.id) ?? null;
}

function joinedLimit(window: PlanWindowRow, account: BudgetAccountView | null): BudgetLimitReading | null {
  return (window as PlanWindowRow & { limit?: BudgetLimitReading | null }).limit ?? account?.limits.find((limit) => limit.limitKey === window.key) ?? null;
}

// ---------------------------------------------------------------- one row per subscription

/** A row as the board draws it: one subscription, with the other sign-ins of it folded in. */
export interface BoardRow {
  readonly row: PlanAccountRow;
  /** The names of the other sign-ins of this same subscription on the hub (`duplicateOf`); usually none. */
  readonly alsoSignedInAs: readonly string[];
}

export interface BoardGroup {
  readonly group: PlanGroup;
  readonly rows: readonly BoardRow[];
}

/**
 * A subscription signed in twice on a hub is one allowance, read twice: its sign-ins fold into
 * one row, so the board, its counts and the tile never show one subscription as two. The row
 * drawn is the first sign-in with a stored reading (else the first), and it names the others.
 * A `duplicateOf` that names no row of the same group folds nothing.
 */
export function foldDuplicates(groups: readonly PlanGroup[], hasReading: (row: PlanAccountRow) => boolean): BoardGroup[] {
  return groups.map((group) => {
    const byId = new Map(group.accounts.map((row) => [row.id, row] as const));
    // The sign-in a row is a duplicate of, followed to its end; a loop stops where it started.
    const rootOf = (row: PlanAccountRow): PlanAccountRow => {
      const seen = new Set<string>();
      let at = row;
      while (!seen.has(at.id)) {
        seen.add(at.id);
        const next = at.duplicateOf ? byId.get(at.duplicateOf) : undefined;
        if (next === undefined || seen.has(next.id)) break;
        at = next;
      }
      return at;
    };
    const clusters = new Map<string, PlanAccountRow[]>();
    for (const row of group.accounts) {
      const root = rootOf(row).id;
      clusters.set(root, [...(clusters.get(root) ?? []), row]);
    }
    const rows = [...clusters].map(([root, members]): BoardRow => {
      // The first sign-in leads, as the hub lists it; a later one stands in only when it alone has a reading.
      const ordered = [byId.get(root)!, ...members.filter((member) => member.id !== root)];
      const row = ordered.find(hasReading) ?? ordered[0]!;
      return { row, alsoSignedInAs: ordered.filter((member) => member !== row).map(rowName) };
    });
    return { group, rows };
  });
}

/** The board's groups for a view: `planGroups`, one row per subscription. */
function boardGroups(view: Pick<UsageView, "planLimits" | "proxySources">, nowMs: number): BoardGroup[] {
  const stored = new Set((view.planLimits?.accounts ?? []).map((account) => account.accountRef));
  return foldDuplicates(planGroups(view, nowMs), (row) => stored.has(row.id));
}

// ---------------------------------------------------------------- the tile

export interface LimitsHeadline {
  readonly label: string;
  /** Null when nothing is readable: the tile says so in words. */
  readonly value: string | null;
  readonly unit?: string;
  readonly risk: boolean;
  readonly sentence?: string;
  readonly note?: string;
}

/**
 * The Plan limits tile, from the current readings: how many limits are at risk and why the soonest
 * one is, or else the lowest limit and how many are on track. Pure: `nowMs` is the page's clock.
 */
export function limitsHeadline(view: Pick<UsageView, "planLimits" | "proxySources">, nowMs: number): LimitsHeadline {
  // Only the rows the board draws count: a second sign-in of one subscription is not a second set of limits.
  const names = new Map(boardGroups(view, nowMs).flatMap((group) => group.rows.map(({ row }) => [row.id, rowName(row)] as const)));
  const accounts = (view.planLimits?.accounts ?? []).filter((account) => names.has(account.accountRef));
  const limits = accounts.flatMap((account) => account.limits.filter(readable).map((limit) => ({ limit, label: names.get(account.accountRef)!, status: pressureStatus(limit).status })));
  if (limits.length === 0) return { label: "Plan limits", value: null, risk: false };
  const atRisk = limits.filter((entry) => entry.status === "at_risk");
  const onTrack = limits.filter((entry) => entry.status === "on_track").length;
  const unknown = limits.filter((entry) => entry.status === "unknown").length;
  const name = (limit: BudgetLimitReading) => sentenceName(limit.limitKey, limit.window?.windowSeconds ?? null);
  if (atRisk.length > 0) {
    const soonest = [...atRisk].sort((a, b) => (a.limit.pressure.reserveReach?.seconds ?? Infinity) - (b.limit.pressure.reserveReach?.seconds ?? Infinity))[0]!;
    const more = atRisk.length > 1 ? ` ${atRisk.length - 1} more at risk.` : "";
    return {
      label: "Plan limits",
      value: String(atRisk.length),
      unit: "at risk",
      risk: true,
      sentence: `${soonest.label}'s ${name(soonest.limit)} limit ${riskReason(soonest.limit)}.${more}`,
      note: unknown > 0 ? `Pace not measured yet for ${unknown} of ${limits.length}` : undefined,
    };
  }
  const lowest = [...limits].sort((a, b) => a.limit.remainingPercent! - b.limit.remainingPercent!)[0]!;
  return {
    label: "Lowest plan limit",
    value: `${Math.round(lowest.limit.remainingPercent!)}%`,
    unit: "left",
    risk: false,
    sentence: `${lowest.label}, ${name(lowest.limit)}. ${onTrack} of ${limits.length} on track${unknown ? `, ${unknown} with no pace measured yet` : ""}.`,
  };
}

// ---------------------------------------------------------------- columns

export interface BoardColumn {
  /** `w:<seconds>`, or `k:<limit key>` for a window of no known length (or a second one of the same length). */
  readonly key: string;
  readonly label: string;
  readonly seconds: number | null;
}

/** Each window's column key, per row: by length, the later of two same-length windows (by key) by its own key. */
function rowColumnKeys(row: Pick<PlanAccountRow, "windows">): Map<string, string> {
  const keys = new Map<string, string>();
  const taken = new Set<number>();
  for (const window of [...row.windows].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    if (window.windowSeconds !== null && !taken.has(window.windowSeconds)) {
      taken.add(window.windowSeconds);
      keys.set(window.key, `w:${window.windowSeconds}`);
    } else keys.set(window.key, `k:${window.key}`);
  }
  return keys;
}

/** The board's columns, derived once across every row: shortest window first, unknown lengths last, at most {@link MAX_COLUMNS}. */
export function boardColumns(rows: readonly Pick<PlanAccountRow, "windows">[]): { columns: BoardColumn[]; keysByRow: Map<string, string>[]; hidden: number } {
  const all = new Map<string, BoardColumn>();
  const keysByRow = rows.map((row) => {
    const keys = rowColumnKeys(row);
    for (const window of row.windows) {
      const key = keys.get(window.key)!;
      if (!all.has(key)) all.set(key, { key, seconds: window.windowSeconds, label: key.startsWith("w:") ? shortName(window.key, window.windowSeconds) : shortName(window.key, null) });
    }
    return keys;
  });
  const sorted = [...all.values()].sort(
    (a, b) =>
      (a.seconds ?? Number.MAX_SAFE_INTEGER) - (b.seconds ?? Number.MAX_SAFE_INTEGER) ||
      (a.key.startsWith("w:") ? 0 : 1) - (b.key.startsWith("w:") ? 0 : 1) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  return { columns: sorted.slice(0, MAX_COLUMNS), keysByRow, hidden: Math.max(0, sorted.length - MAX_COLUMNS) };
}

/** The shared column template, as a custom property the `@3xl/limits` grid reads. */
function gridStyle(count: number): CSSProperties {
  return { "--limits-cols": `minmax(10rem, 15rem) repeat(${Math.max(1, count)}, minmax(0, 1fr)) 1.5rem` } as CSSProperties;
}

/** Phone: the name and chevron on one line, each window under it. From `@3xl/limits`: one shared template. */
const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_1.5rem] gap-y-2.5 @3xl/limits:grid-cols-(--limits-cols) @3xl/limits:items-center @3xl/limits:gap-x-7 @3xl/limits:gap-y-0";

// ---------------------------------------------------------------- the meter

/**
 * One limit's allowance as a bar: blue is what is left, the track is what is used, the dashed
 * tick is the reserve. Hollow when there is no reading: an unknown is never drawn as an empty bar.
 */
export function LimitMeter({ remaining, reservePercent, stale = false }: { remaining: number | null; reservePercent: number; stale?: boolean }) {
  if (remaining === null) {
    return (
      <div role="img" aria-label="No reading" className="relative h-3" data-meter="hollow">
        <div className="absolute inset-x-0 inset-y-0.5 rounded-full border border-dashed border-[var(--viz-track-edge)] bg-transparent" />
      </div>
    );
  }
  return (
    <div role="img" aria-label={readingGaugeDescription(remaining, reservePercent)} className="relative h-3" data-meter="reading">
      <div className="absolute inset-x-0 inset-y-0.5 overflow-hidden rounded-full border border-[var(--viz-track-edge)] bg-[var(--viz-track)]">
        <div
          className={cn("h-full transition-[width] duration-300 motion-reduce:transition-none", remaining <= reservePercent ? "bg-[var(--plain-risk-fg)]" : "bg-[var(--viz-likely)]", stale && "opacity-50")}
          style={{ width: `${barPercent(remaining, 100)}%` }}
          data-fill
        />
      </div>
      <span
        aria-hidden
        data-mark="reserve"
        className="absolute top-0 h-3 w-0 border-l-2 border-dashed border-[var(--viz-marker)] shadow-[0_0_0_1.5px_var(--card)]"
        style={{ left: `${barPercent(reservePercent, 100)}%` }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- cells

const CAPTION = "text-label text-muted-foreground";

function WindowCell({ window, column, limit, reservePercent, heldSeconds }: { window: PlanWindowRow; column: BoardColumn; limit: BudgetLimitReading | null; reservePercent: number; heldSeconds: number }) {
  const label = (
    <span className="shrink-0 text-label text-muted-foreground @3xl/limits:sr-only" data-column-label>
      {column.label}
    </span>
  );
  const frame = "col-span-full grid min-w-0 gap-1 @3xl/limits:col-span-1";
  const attrs = { "data-window": window.key, "data-window-state": window.state, "data-column": column.key };
  if (window.state === "reading" && window.remainingPercent !== null) {
    const status = limit ? pressureStatus(limit).status : "unknown";
    const reserve = limit?.pressure.reservePercent ?? reservePercent;
    const reset = limit?.pressure.secondsToReset != null ? tickSeconds(limit.pressure.secondsToReset, heldSeconds, "down") : null;
    const age = window.ageSeconds ?? (limit?.pressure.lastReadingAgeSeconds != null ? tickSeconds(limit.pressure.lastReadingAgeSeconds, heldSeconds, "up") : null);
    let suffix: ReactNode = null;
    if (status === "at_risk" && limit) suffix = <span className="text-[var(--plain-risk-fg)]"> · {riskReason(limit)}</span>;
    else if (window.stale && age !== null) suffix = <span className="text-text-tertiary"> · read {plainAge(age)} ago</span>;
    else if (status === "unknown") suffix = <span className="text-text-tertiary"> · pace not measured yet</span>;
    return (
      <div className={frame} {...attrs} title={limit ? pressureSentence(limit, reset) : undefined}>
        <div className="flex items-baseline gap-2">
          {label}
          <span className="text-body font-semibold tabular-nums" data-cell-figure>
            {Math.round(window.remainingPercent)}% left
          </span>
          {status === "at_risk" ? (
            <span className="ml-auto inline-flex items-center gap-1 text-label font-medium text-[var(--plain-risk-fg)]" data-verdict="at_risk">
              <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
              At risk
            </span>
          ) : status === "on_track" ? (
            <span className="ml-auto inline-flex items-center gap-1 text-label font-medium text-muted-foreground" data-verdict="on_track">
              <CircleCheck aria-hidden className="size-3.5 shrink-0" />
              On track
            </span>
          ) : null}
        </div>
        <LimitMeter remaining={window.remainingPercent} reservePercent={reserve} stale={window.stale} />
        <p className={CAPTION}>
          {reset !== null ? `Resets in ${plainCountdown(reset)}` : "Reset time unknown"}
          {suffix}
        </p>
      </div>
    );
  }
  if (window.state === "idle") {
    return (
      <div className={frame} {...attrs}>
        <div className="flex items-baseline gap-2">
          {label}
          <span className="text-body font-semibold tabular-nums" data-cell-figure>
            100% left
          </span>
        </div>
        <LimitMeter remaining={100} reservePercent={limit?.pressure.reservePercent ?? reservePercent} />
        <p className={CAPTION}>Not started. Counts from your next use.</p>
      </div>
    );
  }
  const caption =
    window.state === "not_reported" ? (
      <p className="text-label text-text-tertiary italic">Not reported on the last check</p>
    ) : window.state === "elapsed" ? (
      <p className={CAPTION}>Window ended. No newer reading yet.</p>
    ) : (
      <p className={CAPTION}>Couldn&rsquo;t be read. Open for the reason.</p>
    );
  return (
    <div className={frame} {...attrs}>
      <div className="flex items-baseline gap-2">
        {label}
        <span className="text-body font-semibold text-text-tertiary" data-cell-figure>
          —
        </span>
      </div>
      <LimitMeter remaining={null} reservePercent={reservePercent} />
      {caption}
    </div>
  );
}

/** Why a hub account has no window to show, in a few words. */
function checkWords(check: PlanAccountCheck | null): string {
  if (check === null) return "No reading yet.";
  if (check.error) return check.error;
  switch (check.state) {
    case "never":
    case "pending":
      return "Not checked yet.";
    case "unsupported":
      return "Limits can't be read for this provider yet.";
    case "off":
      return "The hub is turned off.";
    case "hub_error":
    case "error":
      return "The last check failed.";
    default:
      return "No limits were reported on the last check.";
  }
}

/** The identity cell's second line, when there is something to say. */
function identityNote(row: PlanAccountRow): ReactNode {
  const { check } = row;
  if (row.listed === false) return "No longer listed on the hub";
  if (check && (check.state === "error" || check.state === "hub_error")) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 text-[var(--plain-tight-fg)]" title={check.error ?? undefined} data-check-failed>
        <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
        Couldn&rsquo;t check
      </span>
    );
  }
  if (check?.unavailable) return "Resting on the hub";
  if (check?.state === "off") return "Hub turned off";
  if (check?.state === "never" || check?.state === "pending") return "Not checked yet";
  if (check?.state === "unsupported") return "Limits not readable yet";
  if (row.sourceKind === "local") return row.providerLabel;
  return row.planLabel ?? null;
}

/** "2 sign-ins" when the subscription is signed in more than once on the hub. */
const signInsWord = (also: readonly string[]): string | null => (also.length === 0 ? null : `${also.length + 1} sign-ins`);

// ---------------------------------------------------------------- rows

function AccountRow({
  row,
  alsoSignedInAs,
  columns,
  keys,
  account,
  view,
  heldSeconds,
  polling,
  open,
  onToggle,
}: {
  row: PlanAccountRow;
  alsoSignedInAs: readonly string[];
  columns: readonly BoardColumn[];
  keys: Map<string, string>;
  account: BudgetAccountView | null;
  view: UsageView;
  heldSeconds: number;
  polling: PollingStatus | null;
  open: boolean;
  onToggle: (id: string, open: boolean) => void;
}) {
  const name = rowName(row);
  const reservePercent = view.planLimits?.reserve.percent ?? 20;
  const limits = row.windows.map((window) => ({ window, limit: joinedLimit(window, account) }));
  const unsafe = limits.some(({ limit }) => limit !== null && pressureStatus(limit).status === "at_risk");
  const known = limits.some(({ window, limit }) => window.state === "reading" && limit !== null && pressureStatus(limit).status === "on_track");
  const pressure = unsafe ? "unsafe" : known ? "within" : "unknown";
  const shown = new Set(columns.map((column) => column.key));
  const more = row.windows.filter((window) => !shown.has(keys.get(window.key)!)).length;
  const note = identityNote(row);
  const signIns = signInsWord(alsoSignedInAs);
  const sameAs = alsoSignedInAs.length > 0 ? `Also signed in as ${alsoSignedInAs.join(" and ")} on this hub. It is the same subscription, so there is one allowance.` : null;

  const identity = (
    <div className="col-start-1 row-start-1 min-w-0 @3xl/limits:col-auto @3xl/limits:row-auto" data-identity>
      <p className="truncate text-body font-medium">{name}</p>
      {note !== null || signIns !== null ? (
        <p className="truncate text-label text-text-tertiary">
          {note}
          {signIns !== null ? (
            <span data-sign-ins title={sameAs ?? undefined}>
              {note !== null ? " · " : null}
              {signIns}
            </span>
          ) : null}
        </p>
      ) : null}
      {more > 0 ? <p className="text-label text-text-tertiary">+{more} more in details</p> : null}
    </div>
  );
  const cells =
    row.windows.length === 0 ? (
      <p className="col-span-full min-w-0 text-label text-text-tertiary italic @3xl/limits:col-[2/-2]" data-row-reason>
        {checkWords(row.check)}
      </p>
    ) : (
      columns.map((column) => {
        const hit = limits.find(({ window }) => keys.get(window.key) === column.key);
        return hit ? (
          <WindowCell key={column.key} window={hit.window} column={column} limit={hit.limit} reservePercent={reservePercent} heldSeconds={heldSeconds} />
        ) : (
          <div key={column.key} aria-hidden className="hidden @3xl/limits:block" data-column={column.key} data-blank />
        );
      })
    );
  const style = gridStyle(columns.length);
  const hatch = unsafe ? <span aria-hidden data-unsafe-hatch className="absolute inset-y-0 left-0 w-1" style={UNSAFE_HATCH} /> : null;
  const rowAttrs = { "data-account-row": row.id, "data-pressure": pressure };

  if (account === null) {
    return (
      <div {...rowAttrs} className="relative border-b last:border-b-0">
        {hatch}
        <div className={cn(ROW_GRID, "px-3.5 py-2.5")} style={style}>
          {identity}
          {cells}
          <span aria-hidden className="hidden @3xl/limits:block" />
        </div>
      </div>
    );
  }
  const proxy = proxyAccountFor(view.proxySources, account.accountRef);
  return (
    <details {...rowAttrs} open={open} onToggle={(event) => onToggle(row.id, event.currentTarget.open)} className="group/row relative border-b last:border-b-0">
      <summary className={cn(ROW_GRID, "focus-ring-inset relative cursor-pointer list-none px-3.5 py-2.5 hover:bg-surface-hover [&::-webkit-details-marker]:hidden")} style={style}>
        {/* The hatch is the summary's: an open row's cards wear their own, so the edge is never hatched twice. */}
        {hatch}
        {identity}
        {cells}
        <span className="col-start-2 row-start-1 flex justify-end self-center @3xl/limits:col-auto @3xl/limits:row-auto">
          <ChevronRight aria-hidden className="size-3.5 text-text-tertiary group-open/row:rotate-90 motion-safe:transition-transform" />
          <span className="sr-only">Show details for {name}</span>
        </span>
      </summary>
      {open && view.planLimits ? (
        <div className="@container space-y-2 border-t bg-background px-3.5 py-3" data-row-details>
          {sameAs !== null ? (
            <p className="text-label text-muted-foreground" data-row-duplicates>
              {sameAs}
            </p>
          ) : null}
          <AccountSection
            account={account}
            view={view.planLimits}
            heldSeconds={heldSeconds}
            live={proxy ? proxyLiveStatus(proxy) : providerFor(polling, account.provider, account.accountRef)}
            proxy={proxy}
            heading={false}
          />
        </div>
      ) : null}
    </details>
  );
}

/** A hub's last check older than this is said as out of date (the age at which a reading goes stale). */
const HUB_STALE_MS = PLAN_STALE_SECONDS * 1000;

function GroupHeader({ group, count, nowMs }: { group: PlanGroup; count: number; nowMs: number }) {
  const n = count;
  const hub = group.sourceKind === "cliproxy";
  const outOfDate = group.hub !== null && group.hub.enabled && group.hub.lastCheckedAt !== null && nowMs - Date.parse(group.hub.lastCheckedAt) > HUB_STALE_MS;
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2 border-b bg-background px-3.5 py-1.5" data-plan-group={group.key}>
        <span className={EYEBROW}>{group.sourceLabel}</span>
        <span className="text-caption text-text-tertiary">{hub ? `CLIProxyAPI hub · ${n} ${n === 1 ? "subscription" : "subscriptions"}` : `Claude Code and Codex folders · ${n}`}</span>
        {group.hub ? (
          <span
            className={cn("ml-auto inline-flex items-center gap-1 text-caption", outOfDate ? "text-[var(--plain-tight-fg)]" : "text-text-tertiary")}
            data-hub-checked
            data-out-of-date={outOfDate ? "" : undefined}
            title={group.hub.lastCheckedAt ? new Date(group.hub.lastCheckedAt).toLocaleString() : undefined}
          >
            {outOfDate ? <CircleDashed aria-hidden className="size-3 shrink-0" /> : null}
            {group.hub.enabled ? checkedText(group.hub, nowMs) : "turned off"}
            {outOfDate ? ", out of date" : null}
          </span>
        ) : null}
      </div>
      {group.hub?.enabled && group.hub.lastError ? (
        <p data-hub-error className="flex items-start gap-1.5 border-b px-3.5 py-2 text-label wrap-anywhere text-[var(--plain-risk-fg)]">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">{group.hub.lastError} Showing the last good readings.</span>
        </p>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- the board

export function PlanLimitsBoard({
  view,
  heldSeconds,
  polling = null,
  onRefresh,
  busy = false,
  defaultOpen = [],
}: {
  view: UsageView;
  heldSeconds: number;
  polling?: PollingStatus | null;
  onRefresh?: () => void;
  busy?: boolean;
  /** Rows open on first draw, by account ref (a static render shows an open row this way). */
  defaultOpen?: readonly string[];
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(defaultOpen));
  const toggle = (id: string, next: boolean) =>
    setOpen((previous) => {
      if (previous.has(id) === next) return previous;
      const copy = new Set(previous);
      if (next) copy.add(id);
      else copy.delete(id);
      return copy;
    });
  const nowMs = Date.parse(view.asOf) + heldSeconds * 1000;
  const groups = boardGroups(view, nowMs);
  const rows = groups.flatMap((group) => group.rows.map((entry) => entry.row));
  const { columns, keysByRow } = boardColumns(rows);
  const keysFor = new Map(rows.map((row, index) => [row, keysByRow[index]!] as const));
  const limits = view.planLimits;
  const stored = limits?.accounts ?? [];
  const n = rows.length;
  const drawn = new Set(rows.map((row) => row.id));
  const unsafe = stored
    .filter((account) => drawn.has(account.accountRef))
    .flatMap((account) => account.limits)
    .filter((limit) => pressureStatus(limit).status === "at_risk").length;
  const style = gridStyle(columns.length);

  return (
    <section
      id="usage-plan-limits"
      aria-label="Plan limits"
      data-testid="usage-plan-limits"
      data-plan-limits="tracked"
      className="@container/limits min-w-0 scroll-mt-3 rounded-xl border bg-card text-card-foreground"
    >
      <header className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3.5 pt-3.5 pb-2.5">
        <div className="min-w-0 flex-1">
          <h3 className="text-body font-semibold">Plan limits</h3>
          <p className="text-label text-muted-foreground" data-testid="usage-limits-sentence">
            {`${n} ${n === 1 ? "subscription" : "subscriptions"}.`}
            {limits
              ? ` Staple keeps ${reserveWords(limits.reserve.percent)} of each limit in reserve${limits.reserve.source === "provisional_default" ? " (a default until you set one)" : ""}.`
              : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-label text-muted-foreground">
          {unsafe > 0 ? <StatusPill status="at_risk" label={`${unsafe} ${unsafe === 1 ? "limit" : "limits"} at risk`} /> : null}
          <span aria-hidden className="hidden items-center gap-3.5 @3xl/limits:flex" data-limits-legend>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-3.5 rounded-full bg-[var(--viz-likely)]" />
              Left
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-3.5 rounded-full border border-[var(--viz-track-edge)] bg-[var(--viz-track)]" />
              Used
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-0 border-l-2 border-dashed border-[var(--viz-marker)]" />
              Reserve
            </span>
          </span>
        </div>
      </header>
      {columns.length > 0 ? (
        <div aria-hidden className={cn("hidden border-b px-3.5 pb-1.5 @3xl/limits:grid @3xl/limits:grid-cols-(--limits-cols) @3xl/limits:gap-x-7", EYEBROW)} style={style} data-limits-columns>
          <span>Subscription</span>
          {columns.map((column) => (
            <span key={column.key} data-column-head={column.key}>
              {column.label}
            </span>
          ))}
          <span />
        </div>
      ) : null}
      <div>
        {groups.map(({ group, rows: groupRows }) => (
          <div key={group.key} className="not-first:border-t" data-plan-group-body={group.key}>
            <GroupHeader group={group} count={groupRows.length} nowMs={nowMs} />
            {groupRows.length === 0 ? (
              // A hub turned off says so in its header; one turned on with nothing read yet offers the Refresh that asks it.
              group.hub?.enabled ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pr-3.5">
                <p data-testid="usage-hubs-empty" className="px-3.5 py-3 text-label text-muted-foreground">
                  No reading yet. Refresh asks each hub for its subscriptions&rsquo; limits.
                </p>
                {onRefresh ? (
                  <Button
                    variant="outline"
                    size="xs"
                    className={cn("ml-auto", SMALL_TAP)}
                    onClick={onRefresh}
                    disabled={busy}
                    aria-busy={busy || undefined}
                    data-testid="usage-hubs-refresh"
                    data-busy={busy ? "" : undefined}
                  >
                    <RefreshCw aria-hidden className={cn(busy && "animate-spin")} />
                    Refresh
                  </Button>
                ) : null}
              </div>
              ) : null
            ) : (
              groupRows.map(({ row, alsoSignedInAs }) => (
                <AccountRow
                  key={row.id}
                  row={row}
                  alsoSignedInAs={alsoSignedInAs}
                  columns={columns}
                  keys={keysFor.get(row)!}
                  account={joinedAccount(row, stored)}
                  view={view}
                  heldSeconds={heldSeconds}
                  polling={polling}
                  open={open.has(row.id)}
                  onToggle={toggle}
                />
              ))
            )}
          </div>
        ))}
      </div>
      <footer className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t px-3.5 py-2">
        <HelpToggle dense>
          Each bar is one limit&rsquo;s allowance for its window: blue is what is left, grey is used, and the dashed line is the reserve. At risk means your
          recent pace would reach the reserve before the limit resets; it is {PROVISIONAL_WORDS}. Open a subscription for its measured pace and forecast.
        </HelpToggle>
        {limits ? (
          <ShowDetails dense label="Show rule details">
            <p className="text-[11px] text-muted-foreground" data-testid="budget-reserve">
              Protected reserve: {reserveText(limits.reserve)}.
            </p>
            <p className="text-[11px] text-muted-foreground" data-testid="budget-rule">
              Pressure is the observed pace over the sustainable pace (what is left above the reserve over the time to the reset); unsafe at{" "}
              {pressureRatioText(limits.pressureRule.unsafeAtRatio)} or over. Provisional until an admission policy defines it.
            </p>
            <p className="text-[11px] text-muted-foreground" data-testid="budget-as-of">
              Read at {clockText(limits.asOf)}, every {BUDGET_REFRESH_MS / 1000} s. Capture {limits.budgetCapture ? "on" : "off"}. Live checks{" "}
              {polling === null ? "unknown" : polling.active ? "on" : polling.livePolling ? "on, but capture is off" : "off"}.
              {unsafe > 0 ? (
                <span data-testid="budget-unsafe-count">
                  {" "}
                  {unsafe} unsafe limit{unsafe === 1 ? "" : "s"}.
                </span>
              ) : null}
            </p>
          </ShowDetails>
        ) : null}
      </footer>
    </section>
  );
}
