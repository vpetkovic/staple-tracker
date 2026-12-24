/**
 * THE AGENT HOOK MANAGER, WITHOUT REACT: the words a hook row is said in, and the state and
 * handlers behind `HookHealthGroup` (the same split as `telemetry-controller.ts`).
 *
 * Rows come from `GET /api/hooks`. Until that answers (and in a string render, where it never
 * does) the manager shows the rows `GET /api/budget/collection` carried, brought to the same
 * shape by `toManagedRow`.
 *
 * A change is never written on the press. The press asks the server for a plan
 * (`POST /api/hooks/plan`), the row shows exactly what would be written and where, and only
 * Confirm spends the plan's consent ticket (`POST /api/hooks/apply`). One action at a time.
 */
import { describeRefusal } from "@/lib/refusal";
import type {
  HookAction,
  HookApplyResponse,
  HookHealth,
  HookManagedMode,
  HookPlanResponse,
  HookReadinessState,
  HookVerifyResponse,
  HooksStatusResponse,
  ManagedHookRow,
  PlanConsentTicket,
} from "@/lib/telemetry-types";
import type { Tone } from "./page/blocks";
import { agoText } from "./telemetry-settings";

// ---------------------------------------------------------------- words

const CHIPS: Record<HookReadinessState, { label: string; tone: Tone }> = {
  active: { label: "Active", tone: "ok" },
  ready: { label: "Ready", tone: "ok" },
  bound: { label: "Paired", tone: "ok" },
  needs_trust: { label: "Needs trust", tone: "warn" },
  ambiguous: { label: "Choose session", tone: "warn" },
  failing: { label: "Failing", tone: "danger" },
  changed: { label: "Changed outside Staple", tone: "warn" },
  invalid: { label: "Invalid settings", tone: "danger" },
  manual: { label: "Manual", tone: "neutral" },
  absent: { label: "Not installed", tone: "neutral" },
  unsupported: { label: "Unavailable", tone: "neutral" },
};

/** A hook's state as a chip: the same word and tone in Settings and on the Usage page. */
export function hookChip(state: string): { label: string; tone: Tone } {
  return (CHIPS as Record<string, { label: string; tone: Tone }>)[state] ?? { label: state, tone: "neutral" };
}

export const MODE_LABEL: Record<HookManagedMode, string> = { observe: "Observe", assist: "Assist", autopilot: "Autopilot" };

/** What each mode does, for the selector's tooltips. */
export const MODE_HELP: Record<HookManagedMode, string> = {
  observe: "Records that a turn ended. Changes no ticket.",
  assist: "Observes, and lets you pair a session with a ticket.",
  autopilot: "Lets a bound autopilot run continue the session's turns.",
};

/** States whose `next` sentence is the thing to act on, so it is said on the row itself. */
const NEEDS_A_STEP = new Set<HookReadinessState>(["ambiguous", "failing", "changed", "invalid"]);
export const needsAStep = (row: ManagedHookRow): boolean => NEEDS_A_STEP.has(row.state);

/** The mode a quick Install uses: what `staple install` picks for this agent. */
export function installMode(row: ManagedHookRow): HookManagedMode {
  return row.availableModes.includes("assist") ? "assist" : "observe";
}

/** Whether live turns have reached staple: "Last turn 12 min ago", or that it is waiting. */
export function deliveryText(row: ManagedHookRow, now: number): string {
  if (!row.configured) return "No delivery yet";
  if (row.lastDelivery === null) return "Waiting for first turn";
  return `Last turn ${agoText(Math.max(0, Math.round((now - Date.parse(row.lastDelivery)) / 1000)))}`;
}

/** The local test's last pass, or null when it has not passed (a failure is said on its own line). */
export function probeText(row: ManagedHookRow, now: number): string | null {
  if (row.probe === null || !row.probe.ok) return null;
  return `Verified ${agoText(Math.max(0, Math.round((now - Date.parse(row.probe.at)) / 1000)))}`;
}

// ---------------------------------------------------------------- one row shape

/** The states the collection status spelled differently. Anything else already matches. */
const LEGACY_STATE: Record<string, HookReadinessState> = { error: "failing", unverified: "ready", observed: "active", stale: "active" };

/**
 * A row from either read, in the manager's shape. A collection-status row does not say
 * whether the agent is on this machine, so it counts as detected: the list then reads as it
 * always did until `/api/hooks` answers.
 */
export function toManagedRow(row: HookHealth | ManagedHookRow): ManagedHookRow {
  if ("requirements" in row) return row;
  const state = LEGACY_STATE[row.state] ?? (row.state in CHIPS ? (row.state as HookReadinessState) : "ready");
  return {
    provider: row.provider,
    label: row.label,
    scope: "user",
    event: row.event,
    detected: true,
    settingsPath: null,
    configured: state !== "absent" && state !== "unsupported",
    managed: row.mode !== null,
    state,
    mode: row.mode,
    availableModes: row.pairing ? ["observe", "assist", "autopilot"] : ["observe", "autopilot"],
    pairing: row.pairing,
    sessionCount: row.sessionCount,
    lastDelivery: row.lastDelivery,
    lastError: row.lastError,
    probe: null,
    requirements: [],
    next: row.next,
  };
}

/** Agents on this machine (or already wired) first; the rest sit behind "Other supported agents". */
export function splitRows(rows: readonly ManagedHookRow[]): { detected: ManagedHookRow[]; other: ManagedHookRow[] } {
  return { detected: rows.filter((row) => row.detected || row.configured), other: rows.filter((row) => !row.detected && !row.configured) };
}

// ---------------------------------------------------------------- the controller

export interface HookApi {
  list(): Promise<HooksStatusResponse>;
  plan(input: { provider: string; action: HookAction; mode?: HookManagedMode }): Promise<HookPlanResponse>;
  apply(consent: PlanConsentTicket): Promise<HookApplyResponse>;
  verify(provider: string): Promise<HookVerifyResponse>;
}

/** What a row last did: a test's verdict, a change's outcome, or why either was refused. */
export interface HookFeedback {
  tone: "ok" | "danger";
  text: string;
  /** The server's own sentence when `text` is not it. */
  detail?: string;
}

export interface HookManagerState {
  /** The machine the settings files are on; null until `/api/hooks` has answered. */
  host: string | null;
  rows: readonly ManagedHookRow[];
  busy: { provider: string; kind: "plan" | "apply" | "verify" } | null;
  /** The change waiting for Confirm, shown under its row. */
  pending: HookPlanResponse | null;
  feedback: Readonly<Record<string, HookFeedback>>;
}

export interface HookHandlers {
  onChange(provider: string, action: HookAction, mode?: HookManagedMode): Promise<void>;
  onConfirm(): Promise<void>;
  onCancel(): void;
  onTest(provider: string): Promise<void>;
}

export interface HookController {
  get(): HookManagerState;
  subscribe(listener: () => void): () => void;
  /** Reads `/api/hooks`. A failed read keeps the rows already shown. */
  reload(): Promise<void>;
  /** The collection status's rows, used only until `/api/hooks` has answered. */
  seed(rows: ReadonlyArray<HookHealth | ManagedHookRow>): void;
  handlers: HookHandlers;
}

const APPLIED: Record<HookAction, string> = { install: "Installed.", mode: "Mode changed.", remove: "Removed.", adopt: "Now managed by Staple." };

function refusal(error: unknown): HookFeedback {
  const described = describeRefusal(error);
  return { tone: "danger", text: described.message, ...(described.serverMessage ? { detail: described.serverMessage } : {}) };
}

function probeFeedback(probe: HookVerifyResponse["probe"]): HookFeedback {
  return probe.ok ? { tone: "ok", text: "Test passed." } : { tone: "danger", text: probe.message ?? "The test did not pass." };
}

export function createHookController(api: HookApi, initial: ReadonlyArray<HookHealth | ManagedHookRow> = []): HookController {
  let state: HookManagerState = { host: null, rows: initial.map(toManagedRow), busy: null, pending: null, feedback: {} };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<HookManagerState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const withRow = (row: ManagedHookRow) => state.rows.map((existing) => (existing.provider === row.provider ? row : existing));
  const say = (provider: string, feedback: HookFeedback | null) => {
    const { [provider]: _previous, ...rest } = state.feedback;
    return feedback === null ? rest : { ...rest, [provider]: feedback };
  };

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async reload() {
      try {
        const answer = await api.list();
        set({ host: answer.host, rows: answer.hooks });
      } catch {
        // The rows already shown stay; a press says why if the server still cannot be reached.
      }
    },
    seed(rows) {
      if (state.host === null) set({ rows: rows.map(toManagedRow) });
    },
    handlers: {
      async onChange(provider, action, mode) {
        if (state.busy !== null) return;
        set({ busy: { provider, kind: "plan" }, pending: null, feedback: say(provider, null) });
        try {
          set({ busy: null, pending: await api.plan({ provider, action, ...(mode ? { mode } : {}) }) });
        } catch (error) {
          set({ busy: null, feedback: say(provider, refusal(error)) });
        }
      },
      async onConfirm() {
        const pending = state.pending;
        if (pending === null || state.busy !== null) return;
        const { provider } = pending.plan;
        set({ busy: { provider, kind: "apply" } });
        try {
          const applied = await api.apply(pending.consent);
          const failed = applied.probe !== null && !applied.probe.ok;
          set({
            busy: null,
            pending: null,
            rows: withRow(applied.row),
            feedback: say(provider, failed ? { tone: "danger", text: `${APPLIED[applied.applied]} ${applied.probe?.message ?? "The test did not pass."}` } : { tone: "ok", text: APPLIED[applied.applied] }),
          });
        } catch (error) {
          // A spent or outdated ticket cannot be confirmed again: the plan goes, the reason stays.
          set({ busy: null, pending: null, feedback: say(provider, refusal(error)) });
        }
      },
      onCancel() {
        if (state.busy === null) set({ pending: null });
      },
      async onTest(provider) {
        if (state.busy !== null) return;
        set({ busy: { provider, kind: "verify" }, feedback: say(provider, null) });
        try {
          const verified = await api.verify(provider);
          set({ busy: null, rows: withRow(verified.row), feedback: say(provider, probeFeedback(verified.probe)) });
        } catch (error) {
          set({ busy: null, feedback: say(provider, refusal(error)) });
        }
      },
    },
  };
}
