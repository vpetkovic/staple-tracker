/**
 * THE "USAGE" SECTION. In the settings shell; not a workspace setting.
 *
 * Backed by the machine-local telemetry routes, never `/api/settings` (see
 * `telemetry-settings.ts`):
 * - Agent hooks (`HookHealthGroup`): record agent activity with no account linked.
 * - Usage tracking: turns automatic 5-minute plan-limit collection on or off and lets you
 *   trigger a collection now.
 * - CLIProxyAPI hubs (`ProxySourcesGroup`): pooled subscription sources for plan limits.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, CircleCheck, Download, Loader2, MonitorSmartphone, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { collectBudgetNow, getBudgetCollection, setBudgetCapture } from "@/lib/api";
import { cn } from "@/lib/utils";
import { HookHealthGroup } from "./HookHealthGroup";
import { ProxySourcesGroup } from "./ProxySourcesGroup";
import { takeTelemetryAnchor, type TelemetryAnchor } from "./telemetry-anchor";
import { Details, ICON_BUTTON, Notice, PageGroup, ROW_BUTTON, Row, Rows, StateChip, type Tone } from "./page/blocks";
import {
  createTelemetryController,
  type TelemetryApi,
  type TelemetryHandlers,
  type TelemetryNotice,
  type TelemetryState,
} from "./telemetry-controller";
import {
  PRIVACY_NOTE,
  WHAT_THIS_MEANS,
  collectResultText,
  glanceOf,
  type GlanceState,
} from "./telemetry-settings";

export type { TelemetryHandlers, TelemetryState } from "./telemetry-controller";

/** The state the panel renders: the controller's, once the status has been read. */
export type TelemetryView = TelemetryState & { status: NonNullable<TelemetryState["status"]> };

// ---------------------------------------------------------------- small pieces

const GLANCE_TONE: Record<GlanceState, Tone> = { on: "ok", off: "neutral", attention: "warn" };
/** A status read before the server sent hook rows: one array, so the manager is not re-seeded on every render. */
const NO_HOOKS: NonNullable<TelemetryView["status"]["hooks"]> = [];

/** The outcome of the last action, said once at the top of the page. */
function OutcomeNotice({ notice }: { notice: TelemetryNotice }) {
  const tone: Tone = notice.tone === "ok" ? "ok" : notice.tone === "cross_origin" ? "warn" : "danger";
  const Icon = notice.tone === "ok" ? CircleCheck : notice.tone === "cross_origin" ? MonitorSmartphone : AlertTriangle;
  return (
    <Notice tone={tone} icon={Icon} data-notice={notice.tone}>
      <div className="space-y-1">
        <p>{notice.text}</p>
        {notice.lines && notice.lines.length > 0 ? (
          <ul className="list-disc space-y-0.5 pl-5">
            {notice.lines.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        ) : null}
        {notice.details ? <Raw>{notice.details}</Raw> : null}
      </div>
    </Notice>
  );
}

/** The server's sentences, unchanged, behind "Show details". */
function Raw({ children }: { children: ReactNode }) {
  return (
    <Details summary="Show details">
      <div className="space-y-1 font-mono text-[11px] leading-relaxed wrap-anywhere text-text-tertiary">{children}</div>
    </Details>
  );
}

function Spinner({ on }: { on: boolean }) {
  return on ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null;
}

/** "Turn X on?" with its consequence, under the row it is about. */
function ConfirmStrip({ label, children, actions, ...rest }: { label: string; children: ReactNode; actions: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return (
    <div role="group" aria-label={label} className="space-y-2 rounded-md bg-surface-sunken px-3 py-2 text-label leading-relaxed text-text-secondary" {...rest}>
      <p className="max-w-readable">{children}</p>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

/** A paragraph of explanation inside a row's disclosure. */
function Explain({ children, ...rest }: { children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return (
    <p className="max-w-readable text-label leading-relaxed text-text-secondary" {...rest}>
      {children}
    </p>
  );
}

// ---------------------------------------------------------------- the panel

export function TelemetryPanel({ view, on }: { view: TelemetryView; on: TelemetryHandlers }) {
  const { status, busy } = view;
  const glance = glanceOf(status);
  const locked = busy !== null;

  return (
    <div data-telemetry-section className="space-y-6">
      {view.notice ? <OutcomeNotice notice={view.notice} /> : null}

      <HookHealthGroup hooks={status.hooks ?? NO_HOOKS} />

      <PageGroup
        title={<span data-testid="telemetry-plan-limits">Usage tracking</span>}
        className="scroll-mt-3"
        data-testid="telemetry-glance"
        action={
          <>
            <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked} title="Read new readings now" onClick={() => void on.onCollect()} data-action="collect">
              {busy === "collect" ? <Spinner on /> : <Download aria-hidden className="size-3.5" />}
              Collect now
            </Button>
            <button type="button" className={ICON_BUTTON} disabled={locked} aria-label="Check again" title="Check again" onClick={() => void on.onRefresh()} data-action="refresh">
              <RefreshCw aria-hidden className={cn("size-3.5", busy === "refresh" && "animate-spin")} />
            </button>
          </>
        }
      >
        <Rows>
          <Row
            title="Tracking"
            secondary={<span data-testid="telemetry-headline">{glance.headline}</span>}
            trailing={
              <>
                <StateChip tone={GLANCE_TONE[glance.state]}>{glance.word}</StateChip>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className={ROW_BUTTON}
                  disabled={locked}
                  aria-label={status.budgetCapture ? "Turn usage tracking off" : "Turn usage tracking on"}
                  onClick={on.onCaptureAsk}
                  data-action={status.budgetCapture ? "capture-off" : "capture-on"}
                >
                  {status.budgetCapture ? "Turn off" : "Turn on"}
                </Button>
              </>
            }
            below={
              <div className="space-y-2">
                <Explain>With tracking on, enabled hubs are checked automatically every 5 minutes while Staple is running.</Explain>
                {view.captureConfirm ? (
                  <ConfirmStrip
                    label="Confirm usage tracking"
                    data-capture-confirm=""
                    actions={
                      <>
                        <Button type="button" size="sm" className={ROW_BUTTON} disabled={locked} onClick={() => void on.onCaptureConfirm()} data-action="capture-confirm">
                          <Spinner on={busy === "capture"} />
                          {status.budgetCapture ? "Yes, turn it off" : "Yes, turn it on"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={locked} onClick={on.onCaptureCancel}>
                          Cancel
                        </Button>
                      </>
                    }
                  >
                    {status.budgetCapture
                      ? "Turn usage tracking off? Automatic checks stop. Saved readings and configured hubs stay in place."
                      : `Turn usage tracking on? Staple will collect plan limits from enabled CLIProxyAPI hubs. ${PRIVACY_NOTE}`}
                  </ConfirmStrip>
                ) : null}
                {view.lastCollect ? (
                  <div data-testid="telemetry-collect-result" className="space-y-1 text-label text-text-secondary">
                    <p>{collectResultText(view.lastCollect)}</p>
                    {view.lastCollect.errors.length > 0 ? (
                      <Raw>
                        {view.lastCollect.errors.map((error) => (
                          <p key={error.file}>
                            {error.file}: {error.message}
                          </p>
                        ))}
                      </Raw>
                    ) : null}
                  </div>
                ) : null}
                <Details summary="What this records">
                  <div className="space-y-1.5">
                    <Explain data-testid="telemetry-privacy">{PRIVACY_NOTE}</Explain>
                    <Explain>{WHAT_THIS_MEANS}</Explain>
                  </div>
                </Details>
              </div>
            }
          />
        </Rows>
      </PageGroup>

      <ProxySourcesGroup />
    </div>
  );
}

// ---------------------------------------------------------------- the wiring

/** The page's API: `lib/api.ts`, nothing else. */
export const PAGE_TELEMETRY_API: TelemetryApi = {
  status: getBudgetCollection,
  collect: collectBudgetNow,
  capture: setBudgetCapture,
};

// ---------------------------------------------------------------- landing on a group

/** What landing on a group needs from the page; a test passes its own. */
export interface AnchorLandingEnv {
  find: (selector: string) => HTMLElement | null;
  frame: (run: () => void) => number;
  cancelFrame: (id: number) => void;
  later: (run: () => void, ms: number) => number;
  cancelLater: (id: number) => void;
  reducedMotion: () => boolean;
}

/** How long the ring stays on the group that was asked for. */
export const ANCHOR_RING_MS = 1_200;

/** The ring drawn round the group that was asked for, then taken off again. */
const ANCHOR_RING = { outline: "2px solid var(--ring)", outlineOffset: "4px", borderRadius: "var(--radius)" } as const;

const browserLanding = (): AnchorLandingEnv => ({
  find: (selector) => document.querySelector<HTMLElement>(selector),
  frame: (run) => window.requestAnimationFrame(run),
  cancelFrame: (id) => window.cancelAnimationFrame(id),
  later: (run, ms) => window.setTimeout(run, ms),
  cancelLater: (id) => window.clearTimeout(id),
  reducedMotion: () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
});

/**
 * Scroll the section's group `anchor` to the top of the pane and ring it briefly. Looks on the
 * next frame, and once more on the one after: the hook rows are drawn from the status a frame
 * after the panel. Returns a cancel that also takes the ring off.
 */
export function landOnTelemetryAnchor(anchor: TelemetryAnchor, env: AnchorLandingEnv = browserLanding()): () => void {
  const selector = `[data-telemetry-section] [data-testid="${anchor}"]`;
  let frameId: number | null = null;
  let timerId: number | null = null;
  let ringed: { target: HTMLElement; before: Record<keyof typeof ANCHOR_RING, string> } | null = null;

  const unring = () => {
    if (ringed === null) return;
    Object.assign(ringed.target.style, ringed.before);
    delete ringed.target.dataset.telemetryLanded;
    ringed = null;
  };
  const land = (target: HTMLElement) => {
    target.scrollIntoView({ block: "start", behavior: env.reducedMotion() ? "auto" : "smooth" });
    const { outline, outlineOffset, borderRadius } = target.style;
    ringed = { target, before: { outline, outlineOffset, borderRadius } };
    Object.assign(target.style, ANCHOR_RING);
    target.dataset.telemetryLanded = "";
    timerId = env.later(() => {
      timerId = null;
      unring();
    }, ANCHOR_RING_MS);
  };
  const look = (retry: boolean) => {
    frameId = env.frame(() => {
      frameId = null;
      const target = env.find(selector);
      if (target !== null) land(target);
      else if (retry) look(false);
    });
  };
  look(true);

  return () => {
    if (frameId !== null) env.cancelFrame(frameId);
    if (timerId !== null) env.cancelLater(timerId);
    unring();
  };
}

export function TelemetrySection() {
  const controller = useMemo(() => createTelemetryController(PAGE_TELEMETRY_API), []);
  const state = useSyncExternalStore(controller.subscribe, controller.get, controller.get);
  const ready = state.status !== null;
  // Taken once per mount (undefined until then), and kept across StrictMode's second run.
  const anchor = useRef<TelemetryAnchor | null | undefined>(undefined);

  useEffect(() => {
    // No dispose on cleanup: under StrictMode the effect runs twice on one controller, and a
    // late answer after unmount only notifies listeners that are already gone.
    void controller.reload();
  }, [controller]);

  // Opened from a Usage chip: land on the group it asked for, once the panel has drawn.
  useEffect(() => {
    if (!ready) return;
    if (anchor.current === undefined) anchor.current = takeTelemetryAnchor();
    return anchor.current === null ? undefined : landOnTelemetryAnchor(anchor.current);
  }, [ready]);

  if (state.status === null) {
    if (state.loadError !== null) {
      return (
        <Notice
          tone="danger"
          icon={AlertTriangle}
          action={
            <Button type="button" size="sm" variant="outline" className={ROW_BUTTON} onClick={() => void controller.reload()}>
              Retry
            </Button>
          }
        >
          {state.loadError}
        </Notice>
      );
    }
    return (
      <div className="space-y-6" data-telemetry-loading="">
        {["Agent hooks", "Usage tracking", "CLIProxyAPI hubs"].map((title) => (
          <PageGroup key={title} title={title}>
            <Rows>
              {[0, 1].map((index) => (
                <li key={index} aria-hidden className="flex h-9 items-center gap-2.5 px-3">
                  <span className="h-3 w-40 animate-pulse rounded bg-surface-sunken" />
                  <span className="ml-auto h-4 w-14 animate-pulse rounded-full bg-surface-sunken" />
                </li>
              ))}
            </Rows>
          </PageGroup>
        ))}
      </div>
    );
  }
  return <TelemetryPanel view={state as TelemetryView} on={controller.handlers} />;
}
