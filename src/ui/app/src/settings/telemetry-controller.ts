/**
 * The "Usage" section's state and handlers, apart from React.
 *
 * `TelemetrySection` is a thin hook over this: it subscribes to the controller and renders
 * `TelemetryPanel` from its state with its handlers. Keeping the wiring here, not in the
 * component, is what lets a test with no DOM drive the REAL handlers against the real
 * server (`telemetry-e2e.test.tsx`).
 *
 * One action at a time; the status is re-read after every action, refused or not. A page
 * holding the UI token writes from any origin (`writeAllowed` in `src/ui/server.ts`), so
 * there is no client-side remote lock; a 403 `cross_origin` refusal from the server still
 * surfaces as its own notice.
 */
import { describeRefusal } from "@/lib/refusal";
import type { BudgetConfigView, CollectResult, CollectionStatus } from "@/lib/telemetry-types";
import { plainRefusal, type PlainRefusal } from "./telemetry-settings";

export type TelemetryBusy = null | "refresh" | "capture" | "collect";

/** The outcome line under the section's actions. `cross_origin` is its own tone: nothing about the change was wrong. */
export interface TelemetryNotice {
  tone: "ok" | "error" | "cross_origin";
  text: string;
  lines?: string[];
  details?: string;
}

export interface TelemetryState {
  status: CollectionStatus | null;
  loadError: string | null;
  busy: TelemetryBusy;
  notice: TelemetryNotice | null;
  captureConfirm: boolean;
  lastCollect: CollectResult | null;
}

export interface TelemetryHandlers {
  onRefresh(): Promise<void>;
  onCaptureAsk(): void;
  onCaptureConfirm(): Promise<void>;
  onCaptureCancel(): void;
  onCollect(): Promise<void>;
}

/** The calls the section makes: `lib/api.ts` in the page. */
export interface TelemetryApi {
  status(): Promise<CollectionStatus>;
  collect(): Promise<CollectResult>;
  capture(enabled: boolean): Promise<BudgetConfigView>;
}

export interface TelemetryController {
  get(): TelemetryState;
  subscribe(listener: () => void): () => void;
  reload(): Promise<void>;
  handlers: TelemetryHandlers;
  dispose(): void;
}

function reasonOf(error: unknown): string | null {
  const detail = (error as { detail?: Record<string, unknown> } | null)?.detail;
  const reason = detail?.["reason"];
  return typeof reason === "string" ? reason : null;
}

/** A refusal in the section's words: the cross-origin sentence, or the server's. */
export function refusalOf(error: unknown): PlainRefusal & { crossOrigin: boolean } {
  const described = describeRefusal(error);
  const words = plainRefusal({ message: described.message, reason: reasonOf(error), serverMessage: described.serverMessage });
  return { ...words, crossOrigin: reasonOf(error) === "cross_origin" };
}

function noticeOf(error: unknown): TelemetryNotice {
  const refusal = refusalOf(error);
  return { tone: refusal.crossOrigin ? "cross_origin" : "error", text: refusal.text, ...(refusal.detail ? { details: refusal.detail } : {}) };
}

export function createTelemetryController(api: TelemetryApi): TelemetryController {
  let state: TelemetryState = {
    status: null,
    loadError: null,
    busy: null,
    notice: null,
    captureConfirm: false,
    lastCollect: null,
  };
  const listeners = new Set<() => void>();
  let disposed = false;
  const set = (patch: Partial<TelemetryState>): void => {
    if (disposed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  /** The notice a failed re-read put up, by identity, so the next good read can take it down. */
  let rereadNotice: TelemetryNotice | null = null;
  const reload = async (): Promise<void> => {
    try {
      const status = await api.status();
      // A good read ends the "couldn't read again" notice; any other notice is the last action's.
      set({ status, loadError: null, ...(state.notice === rereadNotice ? { notice: null } : {}) });
    } catch (error) {
      const message = describeRefusal(error).message;
      if (state.status === null) set({ loadError: message });
      else {
        rereadNotice = { tone: "error", text: `Couldn't read Usage again, so what is shown may be out of date. ${message}` };
        set({ loadError: message, notice: rereadNotice });
      }
    }
  };

  const run = async (kind: Exclude<TelemetryBusy, null>, work: () => Promise<void>): Promise<void> => {
    if (state.busy !== null) return;
    set({ busy: kind });
    try {
      await work();
    } finally {
      await reload();
      set({ busy: null });
    }
  };

  const handlers: TelemetryHandlers = {
    onRefresh: () => run("refresh", async () => {}),
    onCaptureAsk: () => set({ notice: null, captureConfirm: true }),
    onCaptureCancel: () => set({ captureConfirm: false }),
    onCaptureConfirm: () =>
      run("capture", async () => {
        const enable = !(state.status?.budgetCapture ?? false);
        try {
          await api.capture(enable);
          set({ notice: { tone: "ok", text: enable ? "Usage tracking is on." : "Usage tracking is off. Readings already saved are kept." } });
        } catch (error) {
          set({ notice: noticeOf(error) });
        } finally {
          set({ captureConfirm: false });
        }
      }),
    onCollect: () =>
      run("collect", async () => {
        set({ notice: null });
        try {
          set({ lastCollect: await api.collect() });
        } catch (error) {
          set({ notice: noticeOf(error) });
        }
      }),
  };

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reload,
    handlers,
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
  };
}
