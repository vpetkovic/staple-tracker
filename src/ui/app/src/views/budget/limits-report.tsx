/**
 * The plan-limit report's parts, moved here unchanged from BudgetView.tsx so the Usage page's
 * board (`limits-board.tsx`) and the standalone report (`BudgetReportView`) draw one account
 * the same way: the plain limit card with its MEASURED and FORECAST frames, the technical blocks
 * behind its Show details, the live-check sentence, and one account's section.
 *
 * Every figure is a field of `GET /api/budget`, formatted by lib/budget-text.ts. An unknown figure
 * is the word "Unknown" with the payload's reason, never 0. The unsafe state is a word, an icon and
 * a hatched frame, never a colour alone.
 */
import { AlertTriangle, CheckCircle2, CircleHelp, Info } from "lucide-react";
import { accountLiveLine, idleLimits, type LiveLine, type ProxyAccountRef } from "@/lib/live-usage";
import type { PollingProviderStatus } from "@/lib/telemetry-types";
import {
  PRESSURE_WARNING_TEXT,
  accountAbsentText,
  ageText,
  clockText,
  exhaustionText,
  noWindowText,
  percentText,
  perHourText,
  pressureRatioText,
  pressureStateText,
  reachText,
  remainingText,
  sourceText,
  tickSeconds,
  whyUnknown,
  type PressureTone,
} from "@/lib/budget-text";
import { formatDuration } from "@/lib/forecast-text";
import type { BudgetAccountView, BudgetLimitReading, BudgetView as BudgetPayload } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConfidenceBadge, WarningChips } from "@/detail/ForecastSection";
import { BudgetGauge } from "@/components/plain/BudgetGauge";
import { PlainCard, ShowDetails } from "@/components/plain/PlainCard";
import { StatusPill } from "@/components/plain/StatusPill";
import {
  PROVISIONAL_WORDS,
  boundText,
  budgetAbsentPlain,
  forecastLine,
  limitName,
  measuredLine,
  plainAge,
  pressureSentence,
  pressureStatus,
  providerName,
  readingGaugeDescription,
  unreadableLine,
} from "@/lib/plain-language";

/** A control drawn at 24px whose tap reaches 46px on a touch screen. */
export const SMALL_TAP = "relative pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-[11px] pointer-coarse:before:content-['']";

const EYEBROW = "text-[10px] font-medium tracking-[var(--tracking-eyebrow)] text-text-tertiary uppercase";
export const UNKNOWN = "text-[11px] text-muted-foreground italic";

/** One label and its value (or its named absence). */
function Figure({ label, testId, children }: { label: string; testId: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-baseline gap-x-3 py-1 text-[12px]" data-testid={testId}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Unknown({ children }: { children: React.ReactNode }) {
  return (
    <span className={UNKNOWN} data-unknown>
      {children}
    </span>
  );
}

const TONE_ICON: Record<PressureTone, typeof AlertTriangle> = { unsafe: AlertTriangle, within: CheckCircle2, unknown: CircleHelp };

/** The pressure state: a word and an icon, in a frame that is hatched when unsafe and dashed when unknown. */
function PressureBadge({ tone, word, provisional }: { tone: PressureTone; word: string; provisional: boolean }) {
  const Icon = TONE_ICON[tone];
  return (
    <span
      data-pressure-badge={tone}
      title={provisional ? `${word}, by the provisional pressure rule` : undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
        tone === "unsafe" && "border-destructive text-destructive",
        tone === "within" && "text-muted-foreground",
        tone === "unknown" && "border-dashed text-muted-foreground",
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {word}
      {provisional ? <span className="sr-only"> (provisional)</span> : null}
    </span>
  );
}

/** The hatch an unsafe card wears down its left edge: a pattern, so the state never rests on colour alone. */
export const UNSAFE_HATCH = {
  backgroundImage: "repeating-linear-gradient(135deg, var(--destructive) 0 3px, transparent 3px 7px)",
} as const;

function MeasuredBlock({ limit, heldSeconds }: { limit: BudgetLimitReading; heldSeconds: number }) {
  const { pressure } = limit;
  const remaining = remainingText(limit);
  const sample = limit.latestSample;
  return (
    <section aria-label="Measured" data-block="measured" className="min-w-0 rounded-md border px-3 py-2">
      <h4 className={EYEBROW}>Measured</h4>
      <dl>
        <Figure label="Remaining" testId="budget-remaining">
          {remaining.value !== null ? (
            <>
              <span className="font-mono text-[15px] font-medium tabular-nums">{percentText(limit.remainingPercent!)}</span>
              <span className="text-[12px]"> left</span>
            </>
          ) : (
            <Unknown>{remaining.absent}</Unknown>
          )}
          {limit.highWaterPercent !== null ? <span className="text-[11px] text-muted-foreground"> (high-water {percentText(limit.highWaterPercent)} used)</span> : null}
        </Figure>
        <Figure label="Resets in" testId="budget-reset">
          {pressure.secondsToReset !== null ? (
            <>
              <span className="font-mono tabular-nums" data-countdown>
                {formatDuration(tickSeconds(pressure.secondsToReset, heldSeconds, "down"))}
              </span>
              {limit.window?.resetsAt ? <span className="text-[11px] text-muted-foreground"> · at {clockText(limit.window.resetsAt)}</span> : null}
            </>
          ) : (
            <Unknown>Unknown: {whyUnknown(pressure, "secondsToReset") ?? "no reason given"}</Unknown>
          )}
        </Figure>
        <Figure label="Observed pace" testId="budget-observed">
          {pressure.observed ? (
            <>
              <span className="font-mono tabular-nums">{perHourText(pressure.observed.percentPerHour)}</span>
              <span className="text-[11px] text-muted-foreground">
                {" "}
                · {percentText(pressure.observed.fromPercent)} to {percentText(pressure.observed.toPercent)} over {formatDuration(pressure.observed.spanSeconds)}, {pressure.observed.readings} readings
              </span>
            </>
          ) : (
            <Unknown>Unknown: {whyUnknown(pressure, "observed") ?? "no reason given"}</Unknown>
          )}
        </Figure>
        <Figure label="Last reading" testId="budget-last-reading">
          {pressure.lastReadingAgeSeconds !== null ? (
            <>
              <span className="font-mono tabular-nums" data-age>
                {ageText(tickSeconds(pressure.lastReadingAgeSeconds, heldSeconds, "up"))}
              </span>
              {sample ? <span className="text-[11px] text-muted-foreground"> · {sourceText(sample.source.kind)}</span> : null}
              {limit.stale ? (
                <span className="ml-1 rounded border border-dashed px-1 text-[10px] text-muted-foreground" data-stale>
                  stale: over 10 minutes old
                </span>
              ) : null}
            </>
          ) : (
            <Unknown>Unknown: {whyUnknown(pressure, "lastReadingAgeSeconds") ?? "no reason given"}</Unknown>
          )}
        </Figure>
      </dl>
    </section>
  );
}

function ForecastBlock({ limit, asOf }: { limit: BudgetLimitReading; asOf: string }) {
  const { pressure } = limit;
  return (
    <section aria-label="Forecast" data-block="forecast" className="min-w-0 rounded-md border border-dashed px-3 py-2">
      <h4 className={EYEBROW}>
        Forecast <span className="normal-case tracking-normal">· provisional, as of {clockText(asOf)}</span>
      </h4>
      <dl>
        <Figure label="Sustainable pace" testId="budget-sustainable">
          {pressure.sustainablePercentPerHour !== null ? (
            <>
              <span className="font-mono tabular-nums">{perHourText(pressure.sustainablePercentPerHour)}</span>
              <span className="text-[11px] text-muted-foreground"> keeps {percentText(pressure.reservePercent)} at the reset</span>
            </>
          ) : (
            <Unknown>Unknown: {whyUnknown(pressure, "sustainablePercentPerHour") ?? "no reason given"}</Unknown>
          )}
        </Figure>
        <Figure label="Pressure" testId="budget-pressure">
          {pressure.ratio !== null ? (
            <span className="font-mono tabular-nums">{pressureRatioText(pressure.ratio)}</span>
          ) : (
            <Unknown>Unknown: {whyUnknown(pressure, "ratio") ?? "no reason given"}</Unknown>
          )}
        </Figure>
        <Figure label="Runs out" testId="budget-exhaustion">
          {pressure.exhaustion ? <span>{exhaustionText(pressure.exhaustion)}</span> : <Unknown>Unknown: {whyUnknown(pressure, "exhaustion") ?? "no reason given"}</Unknown>}
        </Figure>
        <Figure label="Reaches reserve" testId="budget-reach">
          {pressure.reserveReach ? (
            <span className={cn(pressure.reserveReach.atPace === "before_reset" || pressure.reserveReach.atPace === "already" ? "font-medium" : undefined)}>
              {reachText(pressure.reserveReach)}
            </span>
          ) : (
            <Unknown>Unknown: {whyUnknown(pressure, "reserveReach") ?? "no reason given"}</Unknown>
          )}
        </Figure>
        <Figure label="Safe concurrency" testId="budget-concurrency">
          <Unknown>Not defined yet: {whyUnknown(pressure, "safeConcurrency") ?? "no reason given"}</Unknown>
        </Figure>
        <Figure label="Confidence" testId="budget-confidence">
          {pressure.confidence ? (
            <>
              <ConfidenceBadge label={pressure.confidence.label} text={pressure.confidence.label === "low" ? "Low confidence" : "Medium confidence"} />
              <span className="text-[11px] text-muted-foreground">
                {" "}
                {pressure.confidence.readings} readings over {formatDuration(pressure.confidence.spanSeconds)}
              </span>
              <WarningChips codes={pressure.confidence.warnings} table={PRESSURE_WARNING_TEXT} label="Pressure confidence warnings" />
            </>
          ) : (
            <Unknown>Unknown: {whyUnknown(pressure, "confidence") ?? "no reason given"}</Unknown>
          )}
        </Figure>
      </dl>
    </section>
  );
}

/** The technical header and blocks of a limit, exactly as the panel drew them: behind Show details. */
function LimitTechnical({ limit, asOf, unsafeAt, heldSeconds }: { limit: BudgetLimitReading; asOf: string; unsafeAt: number; heldSeconds: number }) {
  const state = pressureStateText(limit.pressure, unsafeAt);
  return (
    <div className="space-y-2" data-limit-technical={limit.limitKey}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate font-mono text-[12px] font-medium" title={limit.limitKey}>
          {limit.limitKey}
        </span>
        {limit.window?.label ? <span className="text-[11px] text-muted-foreground">{limit.window.label}</span> : null}
        <span className="ml-auto" />
        <PressureBadge tone={state.tone} word={state.word} provisional={state.tone !== "unknown"} />
      </header>
      <p className={cn("text-[11px]", state.tone === "unsafe" ? "text-destructive" : "text-muted-foreground")} data-testid="budget-state-detail">
        {state.tone === "unknown" ? `${state.word}: ${state.detail}` : `${state.word} (provisional): ${state.detail}`}
      </p>
      <div className="grid gap-2 @2xl:grid-cols-2">
        <MeasuredBlock limit={limit} heldSeconds={heldSeconds} />
        <ForecastBlock limit={limit} asOf={asOf} />
      </div>
    </div>
  );
}

/** A limit with no current window, the technical way: the one line that says why. */
function NoWindowTechnical({ limit }: { limit: BudgetLimitReading }) {
  const noWindow = noWindowText(limit);
  if (!noWindow) return null;
  return (
    <div data-limit={limit.limitKey} data-testid="budget-no-window">
      <p className={UNKNOWN} data-unknown>
        {noWindow.reason}
      </p>
      {noWindow.hint ? <p className="mt-0.5 text-[11px] text-muted-foreground">{noWindow.hint}</p> : null}
    </div>
  );
}

/**
 * One limit with a current reading, as a plain card: its status word (`pressureStatus`, the
 * store's provisional state, said as such), what is left, the verdict, and two frames that never
 * share a figure — MEASURED (solid: the gauge with the reserve line, the observed pace, the
 * reading's age) and FORECAST (dashed: an early rule of thumb until a budget policy is set). The
 * panel's technical header and blocks are behind Show details, unchanged.
 */
export function LimitCard({ limit, asOf, unsafeAt, heldSeconds }: { limit: BudgetLimitReading; asOf: string; unsafeAt: number; heldSeconds: number }) {
  const state = pressureStateText(limit.pressure, unsafeAt);
  const { status } = pressureStatus(limit);
  const { pressure } = limit;
  const reset = pressure.secondsToReset !== null ? tickSeconds(pressure.secondsToReset, heldSeconds, "down") : null;
  const age = pressure.lastReadingAgeSeconds !== null ? tickSeconds(pressure.lastReadingAgeSeconds, heldSeconds, "up") : null;
  const remaining = limit.remainingPercent!;
  return (
    <PlainCard
      data-limit={limit.limitKey}
      data-pressure-state={state.tone}
      title={limitName({ limitKey: limit.limitKey, windowSeconds: limit.window?.windowSeconds ?? null })}
      className={cn("@container relative overflow-hidden", state.tone === "unsafe" && "border-destructive")}
      pill={<StatusPill status={status} />}
      figure={
        <>
          {Math.round(remaining)}% left
          {limit.stale && age !== null ? (
            <span className="text-[15px] font-normal text-muted-foreground" data-testid="budget-age">
              {" "}
              · {plainAge(age)} ago
            </span>
          ) : null}
        </>
      }
      headline={pressureSentence(limit, reset)}
      headlineTestId="budget-headline"
      help={
        <>
          Your subscription allows a certain amount of use in each window, then resets. The bar is that allowance: blue is what is
          left, grey is already used, and the dashed line is the safety reserve we try not to dip into. &ldquo;Measured&rdquo; is
          what the provider reported; &ldquo;Forecast&rdquo; is what your recent pace suggests, {PROVISIONAL_WORDS}.
        </>
      }
      details={<LimitTechnical limit={limit} asOf={asOf} unsafeAt={unsafeAt} heldSeconds={heldSeconds} />}
    >
      {state.tone === "unsafe" ? <span aria-hidden data-unsafe-hatch className="absolute inset-y-0 left-0 w-1.5" style={UNSAFE_HATCH} /> : null}
      <div className="grid items-start gap-2 @2xl:grid-cols-2">
        <section aria-label="Measured" data-plain-block="measured" className="min-w-0 space-y-2 rounded-lg border px-3 py-2.5">
          <h4 className={EYEBROW}>Measured</h4>
          <BudgetGauge
            testId="budget-gauge"
            remaining={remaining}
            after={null}
            reserve={pressure.reservePercent}
            lowerBound={false}
            description={readingGaugeDescription(remaining, pressure.reservePercent)}
          />
          <p className="text-[13px]" data-testid="budget-measured-line">
            {measuredLine(limit, age)}
          </p>
        </section>
        <section aria-label="Forecast" data-plain-block="forecast" className="min-w-0 space-y-1.5 rounded-lg border border-dashed px-3 py-2.5">
          <h4 className={EYEBROW}>
            Forecast <span className="normal-case tracking-normal">· {PROVISIONAL_WORDS}</span>
          </h4>
          <p className="text-[13px]" data-testid="budget-forecast-line">
            {forecastLine(limit)}
          </p>
        </section>
      </div>
    </PlainCard>
  );
}

const LIVE_ICON = { ok: CheckCircle2, info: Info, warn: AlertTriangle } as const;

/** One live-check sentence: a word and an icon, never a colour alone. */
export function LiveNote({ line, testId }: { line: LiveLine; testId: string }) {
  const Icon = LIVE_ICON[line.tone];
  return (
    <p
      data-testid={testId}
      data-live-tone={line.tone}
      className={cn(
        "flex items-start gap-1.5 text-[13px] leading-relaxed",
        line.tone === "warn" ? "rounded-lg border px-3 py-2" : "text-muted-foreground",
      )}
      style={line.tone === "warn" ? { borderColor: "var(--plain-risk-border)" } : undefined}
    >
      <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" style={line.tone === "warn" ? { color: "var(--plain-risk-fg)" } : undefined} />
      <span className="min-w-0">{line.text}</span>
    </p>
  );
}

/**
 * One account's limits. `proxy` is the CLIProxyAPI hub account behind it, when a hub pools it:
 * it is then named by the hub's label for it (never the long account ref) and said to be read
 * through that hub rather than "not set up on this computer". `heading={false}` leaves out the
 * account's name line where the page has already named it.
 */
export function AccountSection({
  account,
  view,
  heldSeconds,
  live,
  proxy = null,
  heading = true,
}: {
  account: BudgetAccountView;
  view: BudgetPayload;
  heldSeconds: number;
  live: PollingProviderStatus | null;
  proxy?: ProxyAccountRef | null;
  /** False where the account is already named (a row of the Usage page's board): no heading of its own. */
  heading?: boolean;
}) {
  const absent = account.limits.length === 0 ? accountAbsentText(account, view.budgetCapture) : null;
  const provider = providerName(account.provider, account.accountRef);
  const names = proxy ? { name: proxy.account.label, short: provider.short } : provider;
  const readable = account.limits.filter((limit) => limit.status === "current" && limit.remainingPercent !== null);
  const idle = idleLimits(live);
  const resting = account.limits.filter((limit) => !(limit.status === "current" && limit.remainingPercent !== null) && idle.has(limit.limitKey));
  const unreadable = account.limits.filter((limit) => !(limit.status === "current" && limit.remainingPercent !== null) && !idle.has(limit.limitKey));
  const line = unreadableLine(unreadable, names.short, readable.length > 0);
  // Aged on the page's own clock: the instant the server read, plus the seconds held since.
  const liveLine = accountLiveLine(live, Date.parse(view.asOf) + heldSeconds * 1000);
  return (
    <section aria-label={`Account ${proxy ? proxy.account.label : account.accountRef}`} data-account={account.accountRef} data-account-hub={proxy?.source.id} className="space-y-2">
      {heading ? (
        <h2 className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-medium">
          <span>{names.name}</span>
          {proxy ? (
            <span className="text-[12px] font-normal text-muted-foreground" data-bound="hub">
              {provider.name} · through the {proxy.source.label} hub
            </span>
          ) : (
            <>
              {names.name !== account.accountRef ? <span className="text-[12px] font-normal text-muted-foreground break-all">{account.accountRef}</span> : null}
              <span className="text-[12px] font-normal text-muted-foreground" data-bound={account.bound ? "yes" : "no"}>
                {boundText(account.bound)}
              </span>
            </>
          )}
        </h2>
      ) : null}
      {liveLine ? <LiveNote line={liveLine} testId="budget-live-line" /> : null}
      {absent ? (
        <p className="text-[14px]" data-testid="budget-account-plain">
          {budgetAbsentPlain(account.missing.limits, view.budgetCapture, account.bound)}
        </p>
      ) : null}
      {readable.length > 0 ? (
        <div className="grid items-start gap-3 @4xl:grid-cols-2">
          {readable.map((limit) => (
            <LimitCard key={limit.limitKey} limit={limit} asOf={view.asOf} unsafeAt={view.pressureRule.unsafeAtRatio} heldSeconds={heldSeconds} />
          ))}
        </div>
      ) : null}
      {resting.map((limit) => (
        <p key={limit.limitKey} className="text-[13px] text-muted-foreground" data-testid="budget-idle" data-limit-idle={limit.limitKey}>
          {limitName({ limitKey: limit.limitKey, windowSeconds: limit.window?.windowSeconds ?? null })}: nothing used since it last reset, so the full allowance is
          there. It starts counting again with your next use.
        </p>
      ))}
      {line !== null ? (
        <p className="text-[13px] text-muted-foreground" data-testid="budget-unreadable">
          {line}
        </p>
      ) : null}
      <ShowDetails label="Show account details">
        <p className="font-mono text-[10px] text-muted-foreground">
          {account.accountRef}
          {account.provider ? ` · ${account.provider}` : ""} · {proxy ? `read through the CLIProxyAPI hub ${proxy.source.id}` : account.bound ? "bound on this machine" : "not bound on this machine"}
        </p>
        {absent ? (
          <div data-testid="budget-account-unknown">
            <p className={UNKNOWN} data-unknown>
              {absent.reason}
            </p>
            {absent.hint ? <p className="mt-1 text-[11px] text-muted-foreground">{absent.hint}</p> : null}
          </div>
        ) : null}
        {unreadable.map((limit) => (
          <NoWindowTechnical key={limit.limitKey} limit={limit} />
        ))}
      </ShowDetails>
    </section>
  );
}
