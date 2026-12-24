/**
 * The wire shapes of the budget-collection and binding routes, mirrored from
 * `src/core/telemetry/collection/service.ts` and `src/core/telemetry/budget-config.ts`
 * (`GET /api/budget/collection`, `POST /api/budget/collection/*`, `GET /api/budget/bindings`,
 * `POST /api/budget/bindings/*`, `POST /api/budget/capture`, `POST /api/budget/live`,
 * `GET /api/budget/polling`), and of `src/core/telemetry/polling/run.ts`. The same payloads
 * as `staple budget status|setup|unsetup|collect|bindings|bind|unbind|capture|live --json`.
 *
 * Kept apart from lib/types.ts only so this lane's mirror is one file; the rule is the
 * same: a mirror, field for field, and nothing the server does not send.
 *
 * Also the agent-hook routes (`GET /api/hooks`, `POST /api/hooks/plan|apply|verify`) and the
 * multi-agent usage read (`GET /api/usage`), at the end of the file.
 */
import type { AcpUsage, BudgetView } from "./types";

export type BindingSource = "claude_code_statusline" | "codex_rollout";

export type KnownBinding =
  | { source: "claude_code_statusline"; configDir: string; provider: string; accountRef: string }
  | { source: "codex_rollout"; home: string; provider: string; accountRef: string };

export interface BudgetConfigView {
  budgetCapture: boolean;
  /** Live polling (`telemetry.livePolling`): collect also asks each bound provider. */
  livePolling: boolean;
  bindings: KnownBinding[];
  unknownBindings: number;
  invalidBindings: Array<{ index: number; problem: string }>;
}

export type StepPart = "capture" | "claude_binding" | "codex_binding" | "statusline" | "watcher" | "live_polling" | "record";
export type StepAction = "change" | "unchanged" | "skip" | "refuse";

export interface PlanStep {
  part: StepPart;
  action: StepAction;
  summary: string;
  path: string | null;
  target?: string;
}

export interface CollectionPlan {
  action: "setup" | "unsetup";
  steps: PlanStep[];
  changes: number;
  refusals: number;
  platform: string;
}

export interface PlanConsentTicket {
  id: string;
  digest: string;
  expiresAt: string;
}

export interface CollectionPlanResponse {
  plan: CollectionPlan;
  /** Null when the plan changes nothing or refuses something: there is nothing to consent to. */
  consent: PlanConsentTicket | null;
}

/** The options `/plan` takes for setup (the CLI's `staple budget setup` flags). */
export interface CollectionSetupOptions {
  claudeAccount?: string;
  codexAccount?: string;
  claudeConfigDir?: string;
  codexHome?: string;
  statusline?: boolean;
  watcher?: boolean;
  intervalMinutes?: number;
  livePolling?: boolean;
}

export interface CollectionProblem {
  code: string;
  message: string;
}

export interface SourceStatus {
  source: BindingSource;
  dir: string;
  provider: string;
  accountRef: string;
  lastReading: { observedAt: string; recordedAt: string; sampleCount: number; ageSeconds: number } | null;
}

export type StatuslineState = "installed" | "hand_wrapped" | "not_installed" | "missing_file" | "invalid_json" | "unsupported";

export interface StatuslineStatus {
  configDir: string;
  settingsPath: string;
  state: StatuslineState;
  recorded: boolean;
  backupPath: string | null;
}

export interface CollectRunSummary {
  at: string;
  ok: boolean;
  skippedReason: "capture_disabled" | "no_codex_binding" | "locked" | null;
  scanned: number;
  changed: number;
  ingested: number;
  deferred: number;
  storedCount: number;
  errors: Array<{ file: string; message: string }>;
}

export interface WatcherStatus {
  supported: boolean;
  plistPath: string | null;
  installed: boolean;
  loaded: boolean | null;
  intervalMinutes: number | null;
  lastRun: CollectRunSummary | null;
  lastRunAgeSeconds: number | null;
  lastError: { at: string; message: string } | null;
  logPath: string;
  cronLine: string | null;
}

/** A hook row as `GET /api/budget/collection` first sent it; `/api/hooks` sends {@link ManagedHookRow}. */
export interface HookHealth {
  provider: string;
  label: string;
  event: string;
  configured: boolean;
  mode: "observe" | "assist" | "autopilot" | null;
  state: HookReadinessState;
  pairing: boolean;
  sessionCount: number;
  lastDelivery: string | null;
  lastError: string | null;
  next: string;
}

export interface CollectionStatus {
  hooks?: Array<HookHealth | ManagedHookRow>;
  budgetCapture: boolean;
  platform: string;
  bindings: KnownBinding[];
  sources: SourceStatus[];
  statusline: StatuslineStatus[];
  watcher: WatcherStatus;
  setup: { recorded: boolean; setupAt: string | null; path: string };
  polling: PollingStatus;
  problems: CollectionProblem[];
}

export interface CollectionOutcome {
  plan: CollectionPlan;
  applied: PlanStep[];
  status: CollectionStatus;
}

/** One collect run (`staple budget collect --json`): the passive scan, then the live poll. */
export interface CollectResult extends CollectRunSummary {
  homes: Array<{ home: string; sessionsDir: string; accountRef: string; present: boolean }>;
  cursorPath: string;
  logPath: string;
  poll: PollRun;
  /** The CLIProxyAPI hubs' part of the run: asked whatever live polling says. */
  proxies: ProxyRun;
}

// ------------------------------------------------------------------ live polling

export type PollFailureCode =
  | "signed_out"
  | "expired"
  | "unsupported_login"
  | "rejected"
  | "rate_limited"
  | "timeout"
  | "network"
  | "provider_error"
  | "unexpected_response";

export interface PollFailureView {
  code: PollFailureCode;
  /** One plain sentence, written by the server's poller. */
  message: string;
  at: string;
}

export type PollOutcomeKind = "stored" | "failed" | "fresh" | "deferred" | "busy" | "skipped";

export interface PollOutcome {
  poller: string;
  name: string;
  provider: string;
  accountRef: string;
  dir: string;
  outcome: PollOutcomeKind;
  storedCount: number;
  idle: string[];
  failure: PollFailureView | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
}

export interface PollRun {
  at: string;
  enabled: boolean;
  skippedReason: "capture_disabled" | "live_polling_off" | null;
  outcomes: PollOutcome[];
}

export interface PollingProviderStatus {
  poller: string;
  name: string;
  host: string;
  provider: string;
  accountRef: string;
  dir: string;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  failure: PollFailureView | null;
  retryAt: string | null;
  idle: string[];
}

/** `GET /api/budget/polling` (`staple budget live --json`). */
export interface PollingStatus {
  livePolling: boolean;
  active: boolean;
  budgetCapture: boolean;
  providers: PollingProviderStatus[];
}

/** `POST /api/budget/collection/refresh`: one collection now, and the polling status after it. */
export interface RefreshResult {
  collect: CollectResult;
  polling: PollingStatus;
}

// ------------------------------------------------------------------ CLIProxyAPI hubs

/** How a pooled account's last check went (`polling/cliproxy-run.ts`). */
export type ProxyAccountState = "ok" | "idle" | "error" | "unsupported" | "pending";

export interface ProxyAccountStatus {
  accountRef: string;
  /** Safe to show: never an email. `<hub label> · <name>`. */
  label: string;
  /** The label without the hub's (`Claude #1`, or the hub's own label for the sign-in). Absent from an older server. */
  name?: string;
  /** 1-based place among the hub's accounts of one provider. Absent from an older server. */
  ordinal?: number;
  /** The ref of the account this one is the same subscription as (signed in twice on the hub), or null. Absent from an older server. */
  duplicateOf?: string | null;
  /** `claude`, `codex`, `antigravity`, `gemini`, or the hub's own word for one staple cannot read. */
  provider: string;
  status: ProxyAccountState;
  limitsCount: number;
  idle: string[];
  error: string | null;
  errorCode: PollFailureCode | null;
  unavailable: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  retryAt: string | null;
}

/** A hub as every read shows it. `hasKey` is all that is ever said about its management key. */
export interface ProxySourceStatus {
  id: string;
  kind: "cliproxy";
  label: string;
  url: string;
  enabled: boolean;
  hasKey: boolean;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastErrorCode: PollFailureCode | null;
  accounts: ProxyAccountStatus[];
}

export interface ProxySourceOutcome {
  id: string;
  label: string;
  outcome: "polled" | "failed" | "fresh" | "busy";
  accounts: number;
  accountsFailed: number;
  readingsAdded: number;
  message: string | null;
}

/** `POST /api/budget/proxies/refresh`, and the hubs' part of a collection. */
export interface ProxyRun {
  at: string;
  enabled: boolean;
  skippedReason: "capture_disabled" | null;
  outcomes: ProxySourceOutcome[];
  sources: ProxySourceStatus[];
  refreshedCount: number;
  readingsAdded: number;
}

/** `GET /api/budget/proxies`. */
export interface ProxySourcesResponse {
  sources: ProxySourceStatus[];
}

/** `POST /api/budget/proxies/save`. Without `id`, a new hub; without `managementKey` on an edit, the saved key is kept. */
export interface ProxySaveInput {
  id?: string;
  label?: string;
  url?: string;
  managementKey?: string;
  enabled?: boolean;
}

/** `POST /api/budget/proxies/test`: a saved hub by `id`, or one being typed. */
export interface ProxyTestInput {
  id?: string;
  label?: string;
  url?: string;
  managementKey?: string;
}

export interface ProxyTestResult {
  ok: boolean;
  error: string | null;
  errorCode: PollFailureCode | null;
  providers: Array<{ provider: string; name: string; count: number; supported: boolean }>;
  accounts: Array<{ accountRef: string; label: string; provider: string; supported: boolean }>;
}

/** What a binding write sends: `source` as the CLI spells it, and the directory of that source. */
export type BindingSourceFlag = "claude-statusline" | "codex-rollout";

export interface BindingHomeInput {
  source: BindingSourceFlag;
  configDir?: string;
  codexHome?: string;
}

export interface BindInput extends BindingHomeInput {
  account: string;
  provider?: string;
  /** Edit: the binding this one replaces, removed in the same write. */
  replacing?: BindingHomeInput;
}

// ------------------------------------------------------------------ agent hooks

export type HookManagedMode = "observe" | "assist" | "autopilot";
export type HookAction = "install" | "mode" | "remove" | "adopt";

export type HookReadinessState =
  | "absent"
  | "unsupported"
  | "ready"
  | "needs_trust"
  | "active"
  | "bound"
  | "failing"
  | "changed"
  | "invalid"
  | "manual";

export interface HookRequirement {
  readonly id: string;
  readonly text: string;
  readonly satisfied: boolean;
}

export interface HookProbeResult {
  readonly ok: boolean;
  readonly at: string;
  readonly errorKind?: string | null;
  readonly message?: string | null;
}

export interface ManagedHookRow {
  readonly provider: string;
  readonly label: string;
  readonly scope: "user" | "project" | "local";
  readonly event: string;
  readonly detected: boolean;
  readonly settingsPath: string | null;
  readonly configured: boolean;
  readonly managed: boolean;
  readonly state: HookReadinessState;
  readonly mode: HookManagedMode | "manual" | null;
  readonly availableModes: readonly HookManagedMode[];
  readonly pairing: boolean;
  readonly sessionCount: number;
  readonly lastDelivery: string | null;
  readonly lastError: string | null;
  readonly errorKind?: string | null;
  readonly probe: HookProbeResult | null;
  readonly requirements: readonly HookRequirement[];
  readonly next: string;
}

/** `GET /api/hooks`. */
export interface HooksStatusResponse {
  readonly host: string;
  readonly hooks: readonly ManagedHookRow[];
}

export interface HookChangePlan {
  readonly provider: string;
  readonly label: string;
  readonly host: string;
  readonly action: HookAction;
  readonly mode: HookManagedMode | null;
  readonly path: string;
  readonly backupPath: string | null;
  readonly before: unknown;
  readonly after: unknown;
  readonly summary: string;
  readonly warnings: readonly string[];
}

/** `POST /api/hooks/plan`: what would be written, and the ticket that consents to exactly that. */
export interface HookPlanResponse {
  readonly plan: HookChangePlan;
  readonly consent: PlanConsentTicket;
}

/** `POST /api/hooks/apply`. */
export interface HookApplyResponse {
  readonly applied: HookAction;
  readonly backup: string | null;
  readonly probe: HookProbeResult | null;
  readonly row: ManagedHookRow;
}

/** `POST /api/hooks/verify`. */
export interface HookVerifyResponse {
  readonly probe: HookProbeResult;
  readonly row: ManagedHookRow;
}

// ------------------------------------------------------------------ multi-agent usage

export interface UsageBreakdown {
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly cacheReadTokens?: number | null;
  readonly cacheWriteTokens?: number | null;
  readonly reasoningTokens?: number | null;
}

export interface UsageCostTotal {
  readonly costProvenance?: "reported" | "api_equivalent" | "model_priced";
  readonly sessionLifetime?: boolean;
  readonly amount: number;
  readonly currency: string;
}

export interface UsageAgentActivity extends UsageBreakdown {
  readonly hostUsage?: boolean;
  readonly harness: string;
  readonly provider: string | null;
  readonly label: string;
  readonly detected: boolean;
  readonly hook: ManagedHookRow | null;
  readonly lastActiveAt: string | null;
  readonly turnsToday: number;
  readonly turns7d: number;
  /**
   * False when the turn counts are unknown rather than counted (capture off, nothing could count
   * them, or the hook delivered a turn that was not logged): show "—", never 0. Absent from an
   * older server: then the old rule (a configured hook or a logged turn) applies.
   */
  readonly turnsMeasured?: boolean;
  readonly sessions7d: number;
  readonly models: readonly string[];
  readonly tokens: number | null;
  readonly costs: readonly UsageCostTotal[];
  readonly activeTickets: readonly { ref: string; title: string; workspace: string }[];
  readonly recentTickets: readonly { ref: string; title: string; workspace: string; lastAt: string }[];
  readonly measurementNote: string | null;
}

export interface UsageDailyPoint {
  readonly day: string; // YYYY-MM-DD (UTC)
  readonly totalTurns: number;
  readonly byHarness: Readonly<Record<string, number>>;
}

/** `GET /api/usage`: every agent's activity on this machine, with the plan limits when they are tracked. */
export interface UsageView extends UsageBreakdown {
  readonly tokens?: number | null;
  readonly costs?: readonly UsageCostTotal[];
  readonly asOf: string;
  readonly host: string;
  readonly capture: boolean;
  readonly agents: readonly UsageAgentActivity[];
  readonly series: readonly UsageDailyPoint[];
  readonly sessions: readonly AcpUsage[];
  readonly planLimits: BudgetView | null;
  /** The configured CLIProxyAPI hubs, each with its pooled accounts' last check. */
  readonly proxySources: readonly ProxySourceStatus[];
}
