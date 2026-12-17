/**
 * THE "USAGE & BUDGET" SECTION. In the settings shell; not a workspace setting.
 *
 * Backed by the machine-local budget routes, never `/api/settings` (see
 * `telemetry-settings.ts`): `GET /api/budget/collection` is the whole read, and the writes
 * are the same store and service methods `staple budget capture|bind|unbind|setup|unsetup|
 * collect` call.
 *
 * Three parts. `TelemetryPanel` is a pure function of the state and the handlers (the suite
 * renders it to a string from real server payloads). `telemetry-controller.ts` holds the
 * state and the handlers, so a test drives the real ones against the real server.
 * `TelemetrySection` subscribes to a controller built on `lib/api.ts` and renders the panel.
 *
 * Built from the settings page blocks (`page/blocks.tsx`): groups of rows, each with a state
 * chip and its action; what a row means sits behind a disclosure on that row, and "Show
 * details" holds the server's own sentences for power users and agents.
 *
 * Nothing here fires without a press except the one status read on mount. Automatic
 * collection is turned on and off only through the server's consent ticket (`telemetry-flow.ts`).
 */
import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, CircleCheck, Download, Loader2, MonitorSmartphone, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  applyBudgetCollection,
  bindBudgetSource,
  collectBudgetNow,
  getBootstrap,
  getBudgetCollection,
  planBudgetCollection,
  setBudgetCapture,
  setLivePolling,
  unbindBudgetSource,
} from "@/lib/api";
import type { BindingSourceFlag, KnownBinding, PlanStep } from "@/lib/telemetry-types";
import { cn } from "@/lib/utils";
import { DestructiveConfirm, InlineError } from "./form/primitives";
import { HookHealthGroup } from "./HookHealthGroup";
import { CONTROL, Details, EmptyState, Facts, ICON_BUTTON, Notice, PageGroup, Row, Rows, StateChip, TAP, type Tone } from "./page/blocks";
import {
  createTelemetryController,
  type BindingEditor,
  type SetupDraft,
  type TelemetryApi,
  type TelemetryBusy,
  type TelemetryHandlers,
  type TelemetryNotice,
  type TelemetryState,
} from "./telemetry-controller";
import type { ShownPlan } from "./telemetry-flow";
import {
  AUTOMATIC_COLLECTION_HELP,
  LIVE_CHECKS_HELP,
  LIVE_CHECKS_NOTE,
  LIVE_PRIVACY_NOTE,
  PRIVACY_NOTE,
  SOURCE_WORDS,
  WHAT_THIS_MEANS,
  agoText,
  bindingDir,
  collectResultText,
  collectionInstalled,
  glanceOf,
  planHeadline,
  plainPlan,
  problemRows,
  remoteFromLocation,
  sourceRows,
  type GlanceState,
} from "./telemetry-settings";

export type { TelemetryHandlers, TelemetryState } from "./telemetry-controller";

/** The state the panel renders: the controller's, once the status has been read. */
export type TelemetryView = TelemetryState & { status: NonNullable<TelemetryState["status"]> };

// ---------------------------------------------------------------- small pieces

/** The one sentence a page open from another device shows, as every section says it. */
const REMOTE_NOTE = "You're viewing this from another device, so changes are off here.";

const GLANCE_TONE: Record<GlanceState, Tone> = { on: "ok", off: "neutral", attention: "warn" };

/**
 * A button in a row: the desk's size at every width, the tap grown on touch. Two pixels more
 * than `TAP` on touch, because the list's border and hairlines take one from each side.
 */
const ROW_BUTTON = cn(CONTROL, TAP, "pointer-coarse:before:-inset-y-2");
/**
 * A label that wraps its control and grows the tap like `TAP` does, with the control drawn
 * above that invisible area so a press on the field still lands in it.
 */
const FIELD_TAP = cn(TAP, "pointer-coarse:before:-inset-y-2 block [&>input]:relative [&>input]:z-[1]");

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

/** An account label, kept on one line: "claude-max" never breaks at its dash. */
function Account({ label }: { label: string }) {
  return <span className="whitespace-nowrap">“{label}”</span>;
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
  const { polling } = status;
  const glance = glanceOf(status);
  const sources = sourceRows(status);
  // With no account linked, the empty state already says so; the rest are listed.
  const problems = problemRows(status).filter((problem) => problem.code !== "capture_off" && !(sources.length === 0 && problem.code === "no_binding"));
  const installed = collectionInstalled(status);
  const locked = busy !== null;
  /** From another device nothing can be written; the buttons say so by being off, and the note says why. */
  const writeLocked = locked || view.remote;
  const why = view.remote ? "Changes can only be made from this computer's browser" : undefined;
  const live = polling.active ? "on" : polling.livePolling ? "waiting" : "off";

  return (
    <div data-telemetry-section data-remote={view.remote ? "" : undefined} className="space-y-6">
      {view.remote ? (
        <Notice icon={MonitorSmartphone} data-remote-note="">
          {REMOTE_NOTE}
        </Notice>
      ) : null}
      {view.notice ? <OutcomeNotice notice={view.notice} /> : null}

      <PageGroup
        title="Tracking"
        data-testid="telemetry-glance"
        action={
          <>
            <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={writeLocked} title={why ?? "Read new readings now"} onClick={() => void on.onCollect()} data-action="collect">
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
            title="Usage tracking"
            secondary={<span data-testid="telemetry-headline">{glance.headline}</span>}
            trailing={
              <>
                <StateChip tone={GLANCE_TONE[glance.state]}>{glance.word}</StateChip>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className={ROW_BUTTON}
                  disabled={writeLocked}
                  title={why}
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
                {view.captureConfirm ? (
                  <ConfirmStrip
                    label="Confirm usage tracking"
                    data-capture-confirm=""
                    actions={
                      <>
                        <Button type="button" size="sm" className={ROW_BUTTON} disabled={writeLocked} onClick={() => void on.onCaptureConfirm()} data-action="capture-confirm">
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
                      ? "Turn usage tracking off? Nothing new will be recorded. Readings already saved are kept, and your account links stay."
                      : `Turn usage tracking on? staple will record how much of your Claude and Codex plan limits is left, from the accounts linked below. ${PRIVACY_NOTE}`}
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
                    <Explain data-testid="telemetry-privacy">{polling.active ? LIVE_PRIVACY_NOTE : PRIVACY_NOTE}</Explain>
                    <Explain>{WHAT_THIS_MEANS}</Explain>
                  </div>
                </Details>
              </div>
            }
          />
          <Row
            title="Live checks"
            data-testid="telemetry-live"
            secondary={
              <span data-testid="telemetry-live-headline">
                {live === "on"
                  ? "Every 5 minutes staple asks Claude and Codex how much of your plan is left."
                  : live === "waiting"
                    ? "Live checks are on, but usage tracking is off, so nothing is asked yet."
                    : "Off. New readings arrive only while Claude Code or Codex is running."}
              </span>
            }
            trailing={
              <>
                <StateChip tone={live === "on" ? "ok" : live === "waiting" ? "warn" : "neutral"}>{live === "on" ? "On" : live === "waiting" ? "Waiting" : "Off"}</StateChip>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className={ROW_BUTTON}
                  disabled={writeLocked}
                  title={why}
                  aria-label={polling.livePolling ? "Turn live checks off" : "Turn live checks on"}
                  onClick={on.onLiveAsk}
                  data-action={polling.livePolling ? "live-off" : "live-on"}
                >
                  {polling.livePolling ? "Turn off" : "Turn on"}
                </Button>
              </>
            }
            below={
              <div className="space-y-2">
                {view.liveConfirm ? (
                  <ConfirmStrip
                    label="Confirm live checks"
                    data-live-confirm=""
                    actions={
                      <>
                        <Button type="button" size="sm" className={ROW_BUTTON} disabled={writeLocked} onClick={() => void on.onLiveConfirm()} data-action="live-confirm">
                          <Spinner on={busy === "live"} />
                          {polling.livePolling ? "Yes, turn them off" : "Yes, turn them on"}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={view.busy !== null} onClick={on.onLiveCancel}>
                          Cancel
                        </Button>
                      </>
                    }
                  >
                    {polling.livePolling
                      ? "Turn live checks off? staple stops asking Claude and Codex. Readings already saved are kept."
                      : `Turn live checks on? ${LIVE_CHECKS_NOTE}`}
                  </ConfirmStrip>
                ) : null}
                {polling.providers.length > 0 ? (
                  <ul className="m-0 list-none space-y-1 p-0" data-testid="telemetry-live-providers">
                    {polling.providers.map((provider) => (
                      <li key={`${provider.poller}:${provider.dir}`} data-live-provider={provider.poller} className="text-label">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <span className="text-text-secondary">{provider.name}</span>
                          <span className="text-text-tertiary">
                            <Account label={provider.accountRef} /> · asks {provider.host}
                          </span>
                          <span
                            className="ml-auto text-text-tertiary"
                            title={provider.lastAttemptAt === null ? undefined : new Date(provider.lastAttemptAt).toLocaleString()}
                          >
                            {provider.lastAttemptAt === null ? "not checked yet" : `checked ${relativeAgo(Date.parse(provider.lastAttemptAt))}`}
                          </span>
                        </div>
                        {provider.failure !== null ? (
                          <p data-live-failure={provider.failure.code} className="flex items-start gap-1.5 text-[var(--plain-tight-fg)]">
                            <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                            {provider.failure.message}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <Details summary="What live checks do">
                  <div className="space-y-1.5">
                    <Explain>{LIVE_CHECKS_HELP}</Explain>
                    {polling.providers.length === 0 ? <Explain>No Claude or Codex folder is linked yet, so there is nothing to check.</Explain> : null}
                  </div>
                </Details>
              </div>
            }
          />
        </Rows>
      </PageGroup>

      <PageGroup
        title="Where readings come from"
        hint={sources.length === 0 ? undefined : sources.length === 1 ? "1 linked account" : `${sources.length} linked accounts`}
        data-testid="telemetry-sources"
      >
        {sources.length > 0 ? (
          <Rows>
            {sources.map((row) => (
              <Row
                key={row.key}
                data-source={row.source}
                data-account={row.account}
                title={row.what}
                aside={<Account label={row.account} />}
                secondary={
                  <>
                    <span data-reading data-fresh={row.fresh ? "" : undefined}>
                      {row.reading}
                    </span>
                    {" · "}
                    <span data-feed={row.feedOk ? "ok" : "off"}>{row.feed}</span>
                  </>
                }
                trailing={<StateChip tone={row.feedOk ? "ok" : "warn"}>{row.feedOk ? "Recording" : "Not recording"}</StateChip>}
              />
            ))}
          </Rows>
        ) : (
          <EmptyState title="No account is linked yet">Add one under Accounts, or turn on automatic collection.</EmptyState>
        )}
        {problems.length > 0 ? (
          <ul data-testid="telemetry-problems" className="m-0 mt-2 list-none space-y-1.5 p-0">
            {problems.map((problem, index) => (
              <li key={`${problem.code}-${index}`} data-problem={problem.code}>
                <Notice tone="warn" icon={AlertTriangle}>
                  {problem.text}
                </Notice>
              </li>
            ))}
          </ul>
        ) : null}
        {sources.length > 0 || problems.length > 0 ? (
          <Details summary="Show details" className="mt-2 px-0.5">
            <div className="space-y-2">
              {sources.length > 0 ? (
                <Facts items={sources.map((row) => ({ label: `${row.what}, ${row.account}`, value: row.folder, mono: true }))} />
              ) : null}
              {problems.map((problem, index) => (
                <p key={index} className="font-mono text-[11px] wrap-anywhere text-text-tertiary">
                  {problem.detail}
                </p>
              ))}
            </div>
          </Details>
        ) : null}
      </PageGroup>

      {status.hooks && <HookHealthGroup hooks={status.hooks} />}

      <PageGroup title="Automatic collection" data-testid="telemetry-automatic">
        <Rows>
          <Row
            title="Collect readings automatically"
            secondary={
              <>
                {installed ? "Set up on this computer." : "Not set up. Readings are only recorded if you set them up by hand."}
                {status.setup.setupAt && installed ? <span title={new Date(status.setup.setupAt).toLocaleString()}> Since {relativeAgo(Date.parse(status.setup.setupAt))}.</span> : null}
              </>
            }
            trailing={
              <>
                <StateChip tone={installed ? "ok" : "neutral"}>{installed ? "Set up" : "Off"}</StateChip>
                {view.plan === null && view.setupForm === null ? (
                  <>
                    {installed ? (
                      <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={writeLocked} title={why} onClick={() => void on.onPlan("unsetup")} data-action="unsetup-plan">
                        <Spinner on={busy === "plan"} />
                        Turn off
                      </Button>
                    ) : null}
                    <Button type="button" size="sm" variant="outline" className={ROW_BUTTON} disabled={writeLocked} title={why} onClick={on.onOpenSetup} data-action="setup-open">
                      {installed ? "Check or repair" : "Turn on"}
                    </Button>
                  </>
                ) : null}
              </>
            }
            below={
              <div className="space-y-2">
                {view.setupForm !== null && view.plan === null ? (
                  <SetupForm draft={view.setupForm} busy={busy} disabled={writeLocked} onDraft={on.onSetupDraft} onPlan={() => void on.onPlan("setup")} onCancel={on.onCancelPlan} />
                ) : null}
                {view.plan !== null ? (
                  <PlanView shown={view.plan} why={view.planWhy} busy={busy} disabled={writeLocked} onConfirm={() => void on.onConfirmPlan()} onCancel={on.onCancelPlan} />
                ) : null}
                <Details summary="What automatic collection does">
                  <Explain>{AUTOMATIC_COLLECTION_HELP}</Explain>
                </Details>
              </div>
            }
          />
        </Rows>
      </PageGroup>

      <PageGroup title="Accounts" hint="Which account each Claude or Codex folder uses" data-testid="telemetry-bindings">
        <Rows>
          {status.bindings.map((binding) => {
            const dir = bindingDir(binding);
            const editingThis = view.editor !== null && view.editor.editing !== null && sameBinding(view.editor.editing, binding);
            const removingThis = view.removing !== null && sameBinding(view.removing, binding);
            return (
              <Row
                key={`${binding.source}:${dir}`}
                data-binding={`${SOURCE_WORDS[binding.source].flag}:${dir}`}
                title={SOURCE_WORDS[binding.source].what}
                aside={
                  <>
                    <Account label={binding.accountRef} />
                    <span data-provider> ({binding.provider})</span>
                  </>
                }
                secondary={<span className="block truncate font-mono text-[11px]" title={dir}>{dir}</span>}
                trailing={
                  <>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" className={ICON_BUTTON} disabled={writeLocked} aria-label={`More for the link of ${dir}`} title={why ?? "Edit or remove"} data-binding-menu={dir}>
                          <MoreHorizontal aria-hidden className="size-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => on.onEditorOpen(binding)} aria-label={`Edit the link of ${dir}`}>
                          <Pencil aria-hidden />
                          Edit
                        </DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onSelect={() => on.onRemoveAsk(binding)} aria-label={`Remove the link of ${dir}`}>
                          <Trash2 aria-hidden />
                          Remove
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                }
                below={
                  removingThis ? (
                    <DestructiveConfirm
                      message={`Remove this link? Readings for “${binding.accountRef}” already saved are kept; new ones from this folder stop.`}
                      confirmLabel="Remove link"
                      disabled={writeLocked}
                      onConfirm={() => void on.onRemoveConfirm()}
                      onCancel={on.onRemoveCancel}
                    />
                  ) : editingThis && view.editor ? (
                    <BindingForm editor={view.editor} busy={busy} disabled={writeLocked} on={on} />
                  ) : undefined
                }
              />
            );
          })}
          {view.editor !== null && view.editor.editing === null ? (
            <li className="px-3 py-2.5">
              <BindingForm editor={view.editor} busy={busy} disabled={writeLocked} on={on} />
            </li>
          ) : (
            <li>
              <button
                type="button"
                disabled={writeLocked || view.editor !== null}
                title={why}
                onClick={() => on.onEditorOpen(null)}
                data-action="binding-add"
                className="flex h-9 min-h-0 w-full items-center gap-2.5 px-3 text-left text-body text-text-secondary hover:bg-surface-hover hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-60"
              >
                <Plus aria-hidden className="size-4 shrink-0 text-text-tertiary" />
                <span className="shrink-0">Add an account link</span>
                {status.bindings.length === 0 ? <span className="min-w-0 truncate text-label text-text-tertiary">No account links yet</span> : null}
              </button>
            </li>
          )}
        </Rows>
      </PageGroup>
    </div>
  );
}

/** "4 min ago" from an epoch-millisecond time. */
function relativeAgo(at: number): string {
  return agoText(Math.max(0, Math.round((Date.now() - at) / 1000)));
}

function sameBinding(a: KnownBinding, b: KnownBinding): boolean {
  return a.source === b.source && bindingDir(a) === bindingDir(b);
}

// ---------------------------------------------------------------- setup form and plan

function Check({ id, checked, onChange, children }: { id: string; checked: boolean; onChange: (value: boolean) => void; children: ReactNode }) {
  return (
    <label htmlFor={id} className={cn(TAP, "flex min-h-8 items-start gap-2 py-1 text-[13px] leading-relaxed [&>input]:relative [&>input]:z-[1]")}>
      <input id={id} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-1 size-4 shrink-0" />
      <span>{children}</span>
    </label>
  );
}

function TextField({ id, label, hint, value, placeholder, onChange }: { id: string; label: string; hint?: string; value: string; placeholder?: string; onChange: (value: string) => void }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-[12px] font-medium">
        {label}
      </label>
      <label className={FIELD_TAP}>
        <Input
          id={id}
          value={value}
          placeholder={placeholder}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className={CONTROL}
        />
      </label>
      {hint ? (
        <p id={`${id}-hint`} className="text-[11px] leading-snug text-text-tertiary">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function SetupForm({
  draft,
  busy,
  disabled,
  onDraft,
  onPlan,
  onCancel,
}: {
  draft: SetupDraft;
  busy: TelemetryBusy;
  disabled: boolean;
  onDraft: (draft: SetupDraft) => void;
  onPlan: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      data-setup-form
      className="space-y-3 rounded-md bg-surface-sunken px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        onPlan();
      }}
    >
      <p className="text-body">Which accounts should usage be recorded for? Leave one empty to skip it.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id="telemetry-setup-claude" label="Claude account label" hint="e.g. claude-max" value={draft.claudeAccount} onChange={(value) => onDraft({ ...draft, claudeAccount: value })} />
        <TextField id="telemetry-setup-codex" label="Codex account label" hint="e.g. codex-plus" value={draft.codexAccount} onChange={(value) => onDraft({ ...draft, codexAccount: value })} />
      </div>
      <div className="space-y-1.5">
        <Check id="telemetry-setup-statusline" checked={draft.statusline} onChange={(value) => onDraft({ ...draft, statusline: value })}>
          Add a small step to my Claude status line so it records usage (a backup is kept)
        </Check>
        <Check id="telemetry-setup-watcher" checked={draft.watcher} onChange={(value) => onDraft({ ...draft, watcher: value })}>
          Check my Codex sessions in the background every 5 minutes
        </Check>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className={ROW_BUTTON} disabled={disabled} data-action="setup-plan">
          <Spinner on={busy === "plan"} />
          Show me what will change
        </Button>
        <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={busy !== null} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p className="text-label text-text-tertiary">Nothing is changed until you confirm on the next step.</p>
    </form>
  );
}

const STEP_MARK: Record<PlanStep["action"], string> = { change: "Will do", unchanged: "Already so", skip: "Skipped", refuse: "Blocked" };

function PlanView({ shown, why, busy, disabled, onConfirm, onCancel }: { shown: ShownPlan; why: string | null; busy: TelemetryBusy; disabled: boolean; onConfirm: () => void; onCancel: () => void }) {
  const { plan, consent } = shown.response;
  const steps = plainPlan(plan, shown.options);
  const doing = steps.filter((step) => step.action === "change" || step.action === "refuse");
  const rest = steps.filter((step) => step.action !== "change" && step.action !== "refuse");
  return (
    <div role="group" aria-label="What will change" data-plan={plan.action} data-replanned={shown.replanned ? "" : undefined} className="space-y-3 rounded-md bg-surface-sunken px-3 py-3">
      {why ? (
        <p role="alert" data-plan-why className="text-body leading-relaxed text-[var(--plain-tight-fg)]">
          {why}
        </p>
      ) : null}
      <p className="text-body font-medium" data-plan-headline>
        {planHeadline(plan)}
      </p>
      {doing.length > 0 ? (
        <ul className="space-y-1.5">
          {doing.map((step, index) => (
            <li key={index} data-step={step.part} data-step-action={step.action} className="flex items-start gap-2 text-[13px] leading-relaxed">
              {step.action === "refuse" ? (
                <AlertTriangle aria-hidden className="mt-1 size-3.5 shrink-0" style={{ color: "var(--plain-risk-fg)" }} />
              ) : (
                <CircleCheck aria-hidden className="mt-1 size-3.5 shrink-0" />
              )}
              <span>{step.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {rest.length > 0 ? (
        <ul className="space-y-1 text-[12px] leading-relaxed text-muted-foreground">
          {rest.map((step, index) => (
            <li key={index} data-step={step.part} data-step-action={step.action}>
              {step.text}
            </li>
          ))}
        </ul>
      ) : null}
      <Raw>
        {plan.steps.map((step, index) => (
          <p key={index}>
            [{STEP_MARK[step.action]}] {step.part}: {step.summary}
            {step.path ? ` (${step.path})` : ""}
          </p>
        ))}
      </Raw>
      <div className="flex flex-wrap gap-2">
        {consent !== null ? (
          <Button type="button" size="sm" variant={plan.action === "unsetup" ? "destructive" : "default"} className={ROW_BUTTON} disabled={disabled} onClick={onConfirm} data-action="plan-confirm">
            <Spinner on={busy === "confirm"} />
            {plan.action === "setup" ? "Confirm and turn on" : "Confirm and turn off"}
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={busy !== null} onClick={onCancel} data-action="plan-cancel">
          {consent !== null ? "Cancel" : "Close"}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- binding form

function BindingForm({ editor, busy, disabled, on }: { editor: BindingEditor; busy: TelemetryBusy; disabled: boolean; on: TelemetryHandlers }) {
  const { draft } = editor;
  const words = SOURCE_WORDS[draft.source === "claude-statusline" ? "claude_code_statusline" : "codex_rollout"];
  const prefix = editor.editing === null ? "telemetry-bind-new" : "telemetry-bind-edit";
  return (
    <form
      data-binding-form={editor.editing === null ? "add" : "edit"}
      className="space-y-3 rounded-md bg-surface-sunken px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void on.onEditorSave();
      }}
    >
      <fieldset className="space-y-1">
        <legend className="text-[12px] font-medium">What it reads</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {(["claude-statusline", "codex-rollout"] as BindingSourceFlag[]).map((flag) => (
            <label key={flag} className={cn(TAP, "flex min-h-8 items-center gap-1.5 text-[13px] [&>input]:relative [&>input]:z-[1]")}>
              <input type="radio" name={`${prefix}-source`} value={flag} checked={draft.source === flag} onChange={() => on.onEditorSource(flag)} className="size-4" />
              {flag === "claude-statusline" ? "Claude status line" : "Codex sessions"}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id={`${prefix}-account`}
          label="Account label"
          hint="Lowercase letters, digits and dashes, e.g. claude-max"
          value={draft.account}
          onChange={(value) => on.onEditorDraft({ ...draft, account: value })}
        />
        <TextField
          id={`${prefix}-folder`}
          label={words.folderLabel}
          hint={`Leave empty for the usual one (${words.defaultFolder}); otherwise a full path, or one starting with ~`}
          placeholder={words.defaultFolder}
          value={draft.folder}
          onChange={(value) => on.onEditorDraft({ ...draft, folder: value })}
        />
      </div>
      <Details summary="Advanced: provider" className="py-1">
        <div className="max-w-72">
          <TextField
            id={`${prefix}-provider`}
            label="Provider"
            hint={`Leave empty for ${draft.source === "claude-statusline" ? "anthropic" : "openai"}`}
            value={draft.provider}
            onChange={(value) => on.onEditorDraft({ ...draft, provider: value })}
          />
        </div>
      </Details>
      {editor.error ? (
        <div data-binding-error className="space-y-1">
          <InlineError>{editor.error.text}</InlineError>
          {editor.error.detail ? <Raw>{editor.error.detail}</Raw> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className={ROW_BUTTON} disabled={disabled} data-action="binding-save">
          <Spinner on={busy === "bind"} />
          {editor.editing === null ? "Add link" : "Save link"}
        </Button>
        <Button type="button" size="sm" variant="ghost" className={ROW_BUTTON} disabled={busy !== null} onClick={on.onEditorCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- the wiring

/** The page's API: `lib/api.ts`, nothing else. */
export const PAGE_TELEMETRY_API: TelemetryApi = {
  status: getBudgetCollection,
  plan: planBudgetCollection,
  apply: applyBudgetCollection,
  collect: collectBudgetNow,
  capture: setBudgetCapture,
  live: setLivePolling,
  bind: bindBudgetSource,
  unbind: unbindBudgetSource,
  writeOrigins: async () => (await getBootstrap()).writeOrigins,
};

export function TelemetrySection() {
  const controller = useMemo(
    () => createTelemetryController(PAGE_TELEMETRY_API, {
        remote: remoteFromLocation(typeof location === "undefined" ? undefined : location),
        ...(typeof location === "undefined" ? {} : { origin: location.origin }),
      }),
    [],
  );
  const state = useSyncExternalStore(controller.subscribe, controller.get, controller.get);

  useEffect(() => {
    // No dispose on cleanup: under StrictMode the effect runs twice on one controller, and a
    // late answer after unmount only notifies listeners that are already gone.
    void controller.reload();
  }, [controller]);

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
        {["Tracking", "Where readings come from"].map((title) => (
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
