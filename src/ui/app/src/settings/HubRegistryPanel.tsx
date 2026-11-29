/**
 * THE HUB REGISTRY PANEL — STA-289.
 *
 * The hub's own leg to a sync service, on the page: its identity, its connection,
 * the publish switch and a Publish button, hub backups on the service, restore and
 * adopt. Until this, the page had the publish switch and nothing else, so on any
 * machine that had not connected the hub from a terminal the switch sat disabled
 * with no way forward.
 *
 * ── TWO HALVES, LIKE THE REST OF THE PAGE ────────────────────────────────────
 *
 * `HubRegistryPanel` is a pure function of the hub report, a state object and some
 * handlers; `useHubRegistry` is the thing that holds the state and makes the calls.
 * The split is `CloudSection`'s, for its reason: the suite renders to a string and
 * never runs an effect, so every state this panel can be in has to be reachable by
 * passing a value.
 *
 * ── NOTHING HERE FIRES WITHOUT A PRESS ───────────────────────────────────────
 *
 * The panel draws from `report.self.registry`, which comes from the page's one
 * network-free read. Every call that reaches the service — connect, publish, the
 * backup switch, the backup list, taking a backup, restore, adopt — is inside a
 * handler. The one effect in this file tracks whether the section is still mounted
 * and calls nothing. A panel that listed backups when it opened would be a request
 * to the service on every visit to settings.
 */
import { useCallback, useRef, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, Check, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  adoptHubIdentity,
  adoptHubRegistry,
  connectHubRegistry,
  createHubBackup,
  disconnectHubRegistry,
  listHubBackups,
  mintHubIdentity,
  previewHubRegistryConnect,
  publishHubRegistry,
  restoreHubRegistry,
  setHubBackupConsent,
  setHubRegistryConsent,
} from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import type {
  AdoptionReport,
  ConnectPreview,
  ConsentTicket,
  HubCloudReport,
  HubRestoreNotice,
  HubRestoreReport,
  PublishReport,
  RemoteBackup,
} from "@/lib/types";
import { ConnectFields, EMPTY_DRAFT, Facts, type ConnectDraft } from "./cloud-fields";
import { connectFormProblem, hubRegistryControl } from "./cloud-settings";
import { DestructiveConfirm, Field, InlineError } from "./form/primitives";
import {
  HUB_CONNECT_DISCLOSURE,
  HUB_DISCONNECT_WARNING,
  adoptionSummary,
  applyLabel,
  backupFacts,
  decisionLabel,
  hubPreviewFacts,
  hubRegistryBlocks,
  hubRegistryStage,
  linkLabel,
  publishGroups,
  publishSummary,
  restoreConfirmLabel,
  restoreSummary,
  shortId,
  showsReason,
  type HubRegistryAction,
} from "./hub-registry-settings";
import {
  CONTROL,
  Details,
  Facts as FactList,
  ICON_BUTTON,
  Notice,
  PageGroup,
  Row,
  Rows,
  StateChip,
  TAP,
} from "./page/blocks";

/** What an identity press ended in. `notice` is the core's orphan sentence, or null. */
export interface HubIdentityOutcome {
  kind: "minted" | "existing" | "adopted" | "unchanged";
  hubId: string;
  notice: string | null;
}

export interface HubRegistryState {
  /** The press in flight. One at a time: every control here disables while any is. */
  busy: HubRegistryAction | null;
  /** The last refusal, in the server's words. Drawn in this panel only. */
  error: string | null;
  identity: {
    open: boolean;
    draft: string;
    /**
     * The server asked before replacing an identity. `notice` is what it said, and
     * `previousHubId` is the id it said it about — the confirm carries it back, and the
     * server refuses if that is no longer the stored one.
     */
    confirm: { hubId: string; notice: string; previousHubId: string | null } | null;
    outcome: HubIdentityOutcome | null;
  };
  connectDraft: ConnectDraft;
  /** The preview shown and waiting on a yes. */
  connectPending: { preview: ConnectPreview; consent: ConsentTicket } | null;
  disconnecting: boolean;
  publish: PublishReport | null;
  /** The backup switch's warning when the service could not be told it was turned off. */
  backupWarning: string | null;
  /** Null until somebody presses the button that asks the service. */
  backups: RemoteBackup[] | null;
  restoreNotice: HubRestoreNotice | null;
  /** The backup whose restore is being confirmed. */
  restoring: RemoteBackup | null;
  /** What the last restore did on the service. */
  restored: HubRestoreReport | null;
  /**
   * An adoption preview, from the adopt button or from a restore, waiting on an apply.
   * `retiring` is the server's `retiresOptOuts`: identities whose opt-out the apply clears.
   */
  adoption: { report: AdoptionReport; digest: string; retiring: readonly string[] } | null;
  /** The last applied adoption, with the opt-outs it cleared. */
  applied: { report: AdoptionReport; retiring: readonly string[] } | null;
}

export const IDLE_REGISTRY: HubRegistryState = {
  busy: null,
  error: null,
  identity: { open: false, draft: "", confirm: null, outcome: null },
  connectDraft: EMPTY_DRAFT,
  connectPending: null,
  disconnecting: false,
  publish: null,
  backupWarning: null,
  backups: null,
  restoreNotice: null,
  restoring: null,
  restored: null,
  adoption: null,
  applied: null,
};

export interface HubRegistryActions {
  /**
   * The publish consent — S22 (STA-283). Takes the sentence the switch rendered,
   * from the report, because `setRegistryConsent` requires it back as evidence.
   */
  onConsent: (enabled: boolean, disclosure: string) => void;
  onMint: () => void;
  onIdentityOpen: (open: boolean) => void;
  onIdentityDraft: (value: string) => void;
  /** Take on the drafted id. Asks first when it would replace one. */
  onIdentitySubmit: () => void;
  /** Say yes to the replacement the server asked about. */
  onIdentityConfirm: () => void;
  onConnectDraft: (patch: Partial<ConnectDraft>) => void;
  onConnectPreview: () => void;
  onConnectCancel: () => void;
  onConnect: () => void;
  onAskDisconnect: (asking: boolean) => void;
  onDisconnect: () => void;
  onPublish: () => void;
  onBackupConsent: (enabled: boolean) => void;
  onBackups: () => void;
  onBackupCreate: () => void;
  onAskRestore: (backup: RemoteBackup | null) => void;
  onRestore: (backup: RemoteBackup) => void;
  onAdoptPreview: () => void;
  onApply: () => void;
  onDismissAdoption: () => void;
}

export interface HubRegistryPanelProps {
  report: HubCloudReport;
  state: HubRegistryState;
  actions: HubRegistryActions;
  /** Something else on the hub is in flight. Nothing here may start. */
  locked: boolean;
}

/** Where a step is: done, the next thing to do, or waiting on an earlier step. */
type StepState = "done" | "ready" | "waiting";

/** The step's number in a small circle, or a check once it is done. */
function StepMarker({ step, state }: { step: number; state: StepState }) {
  if (state === "done") return <Check aria-hidden className="text-[var(--plain-ok-fg)]" />;
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-4 items-center justify-center rounded-full border text-[10px] leading-none font-medium tabular-nums",
        state === "ready" ? "border-border-strong text-foreground" : "text-text-tertiary",
      )}
    >
      {step}
    </span>
  );
}

/** A step's title: muted while it waits, and numbered for a screen reader as it is on screen. */
function StepTitle({ step, state, children }: { step: number; state: StepState; children: ReactNode }) {
  return (
    <span className={cn(state === "waiting" && "text-text-tertiary")}>
      <span className="sr-only">Step {step}: </span>
      {children}
    </span>
  );
}

/** The state chip a step that cannot be acted on yet carries: which step it waits for. */
function Waiting({ step }: { step: number }) {
  return <StateChip>After step {step}</StateChip>;
}

/**
 * A press button. `title` carries the reason it is unavailable; the step's chip says
 * which step it waits for, so the page does not repeat a sentence per button.
 */
function Press({
  action,
  label,
  busyLabel,
  state,
  locked,
  blocked,
  onPress,
  variant = "outline",
}: {
  action: HubRegistryAction;
  label: string;
  busyLabel: string;
  state: HubRegistryState;
  locked: boolean;
  blocked: string | null;
  onPress: () => void;
  variant?: "outline" | "default" | "ghost";
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={cn(CONTROL, TAP)}
      data-hub-registry-action={action}
      data-disabled={blocked !== null ? "true" : "false"}
      disabled={blocked !== null || locked || state.busy !== null}
      title={blocked ?? undefined}
      onClick={onPress}
    >
      {state.busy === action ? busyLabel : label}
    </Button>
  );
}

/** A plain button inside a step's `below`: a form's submit, a cancel, a close. */
const SMALL = cn(CONTROL, TAP);

/**
 * The page's switch, drawn over a real checkbox. The input stays the control: the
 * publish consent's evidence travels through its `onChange`, and a screen reader and
 * the suite both read it as the input it is. The thumb is its picture.
 */
function SwitchBox({ children }: { children: ReactNode }) {
  return (
    <label className="relative inline-flex shrink-0 cursor-pointer before:absolute before:-inset-2 pointer-coarse:before:-inset-x-1.5 pointer-coarse:before:-inset-y-[13px] has-disabled:cursor-not-allowed">
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute top-[2px] left-[2px] size-3.5 rounded-full bg-background shadow-sm transition-transform peer-checked:translate-x-[14px]"
      />
    </label>
  );
}

/** The input's own classes: the track. Pair with `SwitchBox`. */
const SWITCH_INPUT =
  "peer m-0 h-[18px] min-h-0 w-8 cursor-pointer appearance-none rounded-full bg-surface-active transition-colors checked:bg-primary focus-ring disabled:cursor-not-allowed disabled:opacity-50";

/**
 * A step's buttons sit on its row while the list is wide, and drop under the row when
 * it is narrow, so a phone keeps the title and the state chip readable. The list is the
 * container (`Rows` carries `@container`); each set is rendered in both places and the
 * other is `display: none`, so only one is ever reachable.
 */
const WIDE_ONLY = "hidden @min-[40rem]:contents";
const NARROW_ONLY = "@min-[40rem]:hidden";
/** On a row whose `below` holds nothing but the narrow copy: no empty gap when wide. */
const BELOW_IS_NARROW_ONLY = "@min-[40rem]:[&>div:last-child]:hidden";

/** A small group of buttons under a step. */
function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

/** What a step opens — a form, a preview, a list — on a sunken surface with no second border. */
function Opened({ children, className, ...rest }: { children: ReactNode; className?: string } & Record<`data-${string}`, string | undefined>) {
  return (
    <div className={cn("space-y-3 rounded-md bg-surface-sunken px-3 py-3", className)} {...rest}>
      {children}
    </div>
  );
}

/**
 * Step 2 while there is nothing to review yet: the connect form, closed until asked
 * for. It opens itself when it mounts holding a draft, the shape the workspace connect
 * form uses, for its reason.
 */
function ConnectFormStep({
  state: stepState,
  hasDraft,
  disabledReason,
  chip,
  secondary,
  form,
}: {
  state: StepState;
  hasDraft: boolean;
  /** Why the form cannot be opened yet, or null. */
  disabledReason: string | null;
  chip: ReactNode;
  secondary: ReactNode;
  form: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(hasDraft);
  const opener = (
    <Button
      type="button"
      size="sm"
      className={SMALL}
      aria-expanded={false}
      data-hub-registry-connect-open
      disabled={disabledReason !== null}
      title={disabledReason ?? undefined}
      onClick={() => setOpen(true)}
    >
      Connect
    </Button>
  );
  return (
    <Row
      className={open ? undefined : BELOW_IS_NARROW_ONLY}
      data-hub-registry-step="connection"
      data-step-state={stepState}
      icon={<StepMarker step={2} state={stepState} />}
      title={<StepTitle step={2} state={stepState}>Connect to your sync service</StepTitle>}
      secondary={secondary}
      trailing={
        <>
          {chip}
          {open ? null : <span className={WIDE_ONLY}>{opener}</span>}
        </>
      }
      below={
        open ? (
          <div data-hub-registry-disclosure="connect">{form(() => setOpen(false))}</div>
        ) : (
          <div className={NARROW_ONLY}>
            <Actions>{opener}</Actions>
          </div>
        )
      }
    />
  );
}

/**
 * One adoption, listed: a row per incoming workspace and a row per link, each with
 * its outcome, and its sentence wherever the sentence says something the label does
 * not. Used for the adopt preview, the restore's preview, and what an apply did.
 */
export function AdoptionView({
  report,
  retiring,
}: {
  report: AdoptionReport;
  /** Identities whose stale opt-out this adoption clears. Their rows keep their sentence. */
  retiring: readonly string[];
}) {
  const clears = (id: string | null) => id !== null && retiring.includes(id);
  return (
    <div data-hub-registry-adoption={report.dryRun ? "preview" : "applied"} className="space-y-2">
      <p className="text-label">{adoptionSummary(report)}</p>
      <ul className="m-0 list-none divide-y rounded-md border bg-surface-raised p-0">
        {report.decisions.map((decision) => (
          <li
            key={`${decision.entry.repositoryId ?? "none"}:${decision.entry.slug}`}
            data-hub-registry-decision={decision.entry.slug}
            data-outcome={decision.outcome}
            className="px-3 py-1.5"
          >
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-body">{decision.entry.slug}</span>
              <span className="text-label text-text-tertiary">{decision.entry.prefix}</span>
              <span className="ml-auto text-label text-text-secondary">{decisionLabel(decision, report.dryRun)}</span>
              {clears(decision.entry.repositoryId) ? (
                <span className="text-label text-text-secondary">
                  {report.dryRun ? "opt-out to clear" : "opt-out cleared"}
                </span>
              ) : null}
            </div>
            {showsReason(decision.outcome) || clears(decision.entry.repositoryId) ? (
              <p className="text-label wrap-anywhere text-text-tertiary">{decision.reason}</p>
            ) : null}
          </li>
        ))}
        {report.crossLinkDecisions.map((decision) => (
          <li
            key={`${decision.link.blockerIdentifier}>${decision.link.blockedIdentifier}`}
            data-hub-registry-link={`${decision.link.blockerIdentifier}>${decision.link.blockedIdentifier}`}
            data-outcome={decision.outcome}
            className="px-3 py-1.5"
          >
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-body">
                {decision.link.blockerIdentifier} blocks {decision.link.blockedIdentifier}
              </span>
              <span className="ml-auto text-label text-text-secondary">{linkLabel(decision, report.dryRun)}</span>
            </div>
            {showsReason(decision.outcome) ? (
              <p className="text-label wrap-anywhere text-text-tertiary">{decision.reason}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What a publish did: its line, then every list it carries that is not empty. */
export function PublishView({ report }: { report: PublishReport }) {
  return (
    <div data-hub-registry-publish-report className="space-y-2">
      <p className="text-label">{publishSummary(report)}</p>
      {publishGroups(report).map((group) => (
        <div key={group.key} data-hub-registry-publish-group={group.key}>
          <p className="text-label font-medium">{group.title}</p>
          <ul className="m-0 mt-0.5 list-disc space-y-0.5 pl-4">
            {group.lines.map((line, index) => (
              <li key={`${index}:${line}`} className="text-label wrap-anywhere text-text-tertiary">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * THE HUB'S PUBLISH CONSENT — S22 (STA-283), moved here from the hub panel by STA-289
 * so it sits with the Publish button it unlocks. Step 3 of the page.
 *
 * The disclosure is rendered from the report, never retyped: `REGISTRY_DISCLOSURE` —
 * *"a machine that publishes its registry tells the service the
 * names, prefixes and identities of every workspace on it, and that they sit together"* — is the one
 * sentence that has to appear wherever this consent is granted, the
 * browser cannot import `src/core`, and a copy here would drift silently. The switch
 * hands back the sentence it rendered, which is what `setRegistryConsent` requires
 * as evidence a surface displayed it.
 */
function PublishStep({
  report,
  state,
  locked,
  blocks,
  onConsent,
  onPublish,
}: {
  report: HubCloudReport;
  state: HubRegistryState;
  locked: boolean;
  blocks: Record<HubRegistryAction, string | null>;
  onConsent: (enabled: boolean, disclosure: string) => void;
  onPublish: () => void;
}) {
  const control = hubRegistryControl(report);
  const disabled = control.disabledReason !== null;
  const busy = state.busy === "consent";
  const stepState: StepState = disabled ? "waiting" : control.value ? "done" : "ready";
  const publishNow = (
    <Press
      action="publish"
      label="Publish now"
      busyLabel="Publishing…"
      state={state}
      locked={locked}
      blocked={blocks.publish}
      onPress={onPublish}
    />
  );
  return (
    <Row
      className={state.publish === null ? BELOW_IS_NARROW_ONLY : undefined}
      data-hub-registry-step="publish"
      data-step-state={stepState}
      data-cloud-hub-registry=""
      icon={<StepMarker step={3} state={stepState} />}
      title={<StepTitle step={3} state={stepState}>Publish the list</StepTitle>}
      secondary={
        <span data-cloud-hub-registry-disclosure>
          {report.self.registry.disclosure.charAt(0).toUpperCase()}
          {report.self.registry.disclosure.slice(1)}
        </span>
      }
      trailing={
        <>
          {busy ? (
            <StateChip>Saving…</StateChip>
          ) : disabled ? (
            <Waiting step={2} />
          ) : (
            <StateChip tone={control.value ? "ok" : "neutral"}>{control.value ? "On" : "Off"}</StateChip>
          )}
          <span className={WIDE_ONLY}>{publishNow}</span>
          <SwitchBox>
            <input
              id="cloud-hub-registry"
              type="checkbox"
              role="switch"
              aria-label="Publish this computer's workspace list"
              data-cloud-hub-registry-toggle
              aria-checked={control.value}
              checked={control.value}
              disabled={disabled || locked || state.busy !== null}
              title={control.disabledReason ?? control.description}
              onChange={(event) => onConsent(event.target.checked, report.self.registry.disclosure)}
              className={SWITCH_INPUT}
            />
          </SwitchBox>
        </>
      }
      below={
        <div className="space-y-2">
          <div className={NARROW_ONLY}>
            <Actions>{publishNow}</Actions>
          </div>
          {state.publish !== null ? <PublishView report={state.publish} /> : null}
        </div>
      }
    />
  );
}

/** The whole panel, as a pure function of the report and the state. */
export function HubRegistryPanel(props: HubRegistryPanelProps) {
  const { report, state, actions } = props;
  const stage = hubRegistryStage(report);
  const blocks = hubRegistryBlocks(report);
  const locked = props.locked;
  const registry = report.self.registry;
  const press = (action: HubRegistryAction, label: string, busyLabel: string, onPress: () => void, variant?: "outline" | "default" | "ghost") => (
    <Press
      action={action}
      label={label}
      busyLabel={busyLabel}
      state={state}
      locked={locked}
      blocked={blocks[action]}
      onPress={onPress}
      variant={variant}
    />
  );

  const identityState: StepState = registry.hubId === null ? "ready" : "done";
  const connectionState: StepState = stage === "connected" ? "done" : stage === "no_identity" ? "waiting" : "ready";
  const backupState: StepState = blocks.backupConsent !== null ? "waiting" : registry.backup ? "done" : "ready";
  const restoreState: StepState = blocks.adopt !== null ? "waiting" : state.applied !== null ? "done" : "ready";

  const backupPresses = (
    <>
      {press("backups", state.backups === null ? "Show backups" : "Refresh", "Asking…", actions.onBackups)}
      {press("backupCreate", "Take a backup", "Backing up…", actions.onBackupCreate)}
    </>
  );
  const identityForm =
    state.identity.open && state.identity.confirm === null ? (
      <Opened data-hub-registry-identity-form="">
        <Field
          id="hub-registry-identity"
          label="Id"
          description="The id another computer published under, kept with its enrollment secret."
        >
          {(aria) => (
            /* The wrapping label is the field's 44px target on a touch screen; the field stays 32px. */
            <label className="relative block before:absolute before:inset-x-0 before:-inset-y-1 pointer-coarse:before:-inset-y-1.5">
              <Input
                {...aria}
                value={state.identity.draft}
                autoComplete="off"
                spellCheck={false}
                className={cn(CONTROL, "font-mono")}
                onChange={(event) => actions.onIdentityDraft(event.target.value)}
              />
            </label>
          )}
        </Field>
        <Actions>
          <Button
            type="button"
            size="sm"
            className={SMALL}
            data-hub-registry-identity-submit
            disabled={locked || state.busy !== null || state.identity.draft.trim() === ""}
            onClick={actions.onIdentitySubmit}
          >
            {state.busy === "identity" ? "Working…" : "Use this id"}
          </Button>
          <Button type="button" size="sm" variant="ghost" className={SMALL} disabled={state.busy !== null} onClick={() => actions.onIdentityOpen(false)}>
            Cancel
          </Button>
        </Actions>
      </Opened>
    ) : null;

  const identityPrimary = registry.hubId === null ? press("mint", "Create an id", "Creating…", actions.onMint, "default") : null;
  const identitySecondary = state.identity.open ? null : (
    <Press
      action="identity"
      label={registry.hubId === null ? "Use an existing id" : "Use another id"}
      busyLabel="Working…"
      state={state}
      locked={locked}
      blocked={blocks.identity}
      onPress={() => actions.onIdentityOpen(true)}
    />
  );
  const identityExtras = identityForm !== null || state.identity.confirm !== null || state.identity.outcome !== null;
  const adoptPreview = press("adopt", "Preview", "Reading…", actions.onAdoptPreview);


  return (
    <div data-hub-registry data-stage={stage} className="space-y-6 [&_[data-destructive-confirm]_button]:min-h-0">
      {state.error ? (
        <Notice tone="danger" icon={AlertTriangle} data-section-error="">
          {state.error}
        </Notice>
      ) : null}

      <PageGroup title="Set up">
        <Rows className="@container">
          {/* ─── 1. IDENTITY ──────────────────────────────────────────────── */}
          <Row
            className={identityExtras ? undefined : BELOW_IS_NARROW_ONLY}
            data-hub-registry-step="identity"
            data-step-state={identityState}
            icon={<StepMarker step={1} state={identityState} />}
            title={<StepTitle step={1} state={identityState}>Identity</StepTitle>}
            secondary="This computer's id for its workspace list."
            trailing={
              <>
                <StateChip tone={registry.hubId === null ? "neutral" : "ok"}>{registry.hubId === null ? "Not set" : "Set"}</StateChip>
                <span className={WIDE_ONLY}>
                  {identitySecondary}
                  {identityPrimary}
                </span>
              </>
            }
            below={
              identityPrimary !== null || identitySecondary !== null || identityExtras ? (
                <div className="space-y-2">
                  {identityPrimary !== null || identitySecondary !== null ? (
                    <div className={NARROW_ONLY}>
                      <Actions>
                        {identityPrimary}
                        {identitySecondary}
                      </Actions>
                    </div>
                  ) : null}
                  {identityForm}
                  {/*
                    THE ORPHAN NOTICE, before the yes. Its text is the server's
                    `describeIdentityReplacement` — stated whenever there is a previous id,
                    never branched on whether that id was used, because a disconnect leaves
                    no evidence either way.
                  */}
                  {state.identity.confirm !== null ? (
                    <DestructiveConfirm
                      message={state.identity.confirm.notice}
                      confirmLabel={state.busy === "identity" ? "Working…" : `Use ${shortId(state.identity.confirm.hubId)}`}
                      disabled={locked || state.busy !== null}
                      onConfirm={actions.onIdentityConfirm}
                      onCancel={() => actions.onIdentityOpen(false)}
                    />
                  ) : null}
                  {state.identity.outcome !== null ? (
                    <div data-hub-registry-identity-outcome={state.identity.outcome.kind} className="space-y-1">
                      <p className="text-label text-text-secondary">
                        {state.identity.outcome.kind === "minted"
                          ? "Created and stored on this computer. It is not a secret: give it to whoever runs the sync service so they can set it up there."
                          : state.identity.outcome.kind === "existing"
                            ? "This computer already had an id; nothing was created."
                            : state.identity.outcome.kind === "unchanged"
                              ? "That is already this computer's id. Nothing changed."
                              : "This computer now uses that id. Connect it in step 2."}
                      </p>
                      {state.identity.outcome.notice !== null ? (
                        <p data-hub-registry-orphan-notice className="text-label">
                          {state.identity.outcome.notice}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : undefined
            }
          />

          {/* ─── 2. CONNECTION ────────────────────────────────────────────── */}
          {stage === "connected" ? (
            <Row
              data-hub-registry-step="connection"
              data-step-state={connectionState}
              icon={<StepMarker step={2} state={connectionState} />}
              title={<StepTitle step={2} state={connectionState}>Connect to your sync service</StepTitle>}
              secondary="This computer's own connection, separate from each workspace's."
              trailing={
                <>
                  <StateChip tone="ok">Connected</StateChip>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" aria-label="More for the connection" className={ICON_BUTTON}>
                        <MoreHorizontal aria-hidden />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        variant="destructive"
                        data-hub-registry-action="disconnect"
                        disabled={blocks.disconnect !== null || locked || state.busy !== null}
                        reason={blocks.disconnect ?? undefined}
                        onSelect={() => actions.onAskDisconnect(true)}
                      >
                        {state.busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              }
              below={
                state.disconnecting ? (
                  <DestructiveConfirm
                    message={HUB_DISCONNECT_WARNING}
                    confirmLabel={state.busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
                    disabled={locked || state.busy !== null}
                    onConfirm={actions.onDisconnect}
                    onCancel={() => actions.onAskDisconnect(false)}
                  />
                ) : undefined
              }
            />
          ) : state.connectPending !== null ? (
            <Row
              data-hub-registry-step="connection"
              data-step-state={connectionState}
              icon={<StepMarker step={2} state={connectionState} />}
              title={<StepTitle step={2} state={connectionState}>Connect to your sync service</StepTitle>}
              secondary="Check what connecting does, then confirm."
              trailing={<StateChip>Not connected</StateChip>}
              below={
                /*
                  THE CONSENT SCREEN, never collapsed. The facts are the workspace
                  connect's own renderer; the confirm carries only the ticket.
                */
                <Opened data-hub-registry-consent="">
                  <p className="text-body font-medium">
                    {state.connectPending.preview.alreadyConnected ? "Connect this computer again" : "Connect this computer"}
                  </p>
                  <Facts facts={hubPreviewFacts(state.connectPending.preview)} />
                  <ul className="m-0 list-disc space-y-1 pl-5 text-label text-text-secondary">
                    {HUB_CONNECT_DISCLOSURE.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <Actions>
                    <Button
                      type="button"
                      size="sm"
                      className={SMALL}
                      data-hub-registry-connect-confirm
                      disabled={locked || state.busy !== null}
                      onClick={actions.onConnect}
                    >
                      {state.busy === "connect" ? "Connecting…" : "Connect"}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className={SMALL} disabled={state.busy !== null} onClick={actions.onConnectCancel}>
                      Cancel
                    </Button>
                  </Actions>
                </Opened>
              }
            />
          ) : (
            <ConnectFormStep
              state={connectionState}
              hasDraft={state.connectDraft.endpoint !== "" || state.connectDraft.enrollment !== ""}
              disabledReason={blocks.connect}
              chip={connectionState === "waiting" ? <Waiting step={1} /> : <StateChip>Not connected</StateChip>}
              secondary="This computer's own connection, separate from each workspace's."
              form={(close) => (
                <Opened className="[&_input:not([type=checkbox])]:h-8 [&_input:not([type=checkbox])]:min-h-0">
                  <ConnectFields
                    idPrefix="hub-registry"
                    draft={state.connectDraft}
                    problem={connectFormProblem({
                      endpoint: state.connectDraft.endpoint,
                      token: state.connectDraft.enrollment,
                    })}
                    onDraft={actions.onConnectDraft}
                    enrollmentDescription="The secret whoever runs the service created for this computer's list, or an existing device token from a computer already connected to it."
                  />
                  <Actions>
                    <Button
                      type="button"
                      size="sm"
                      className={SMALL}
                      data-hub-registry-connect-preview
                      disabled={
                        blocks.connect !== null ||
                        locked ||
                        state.busy !== null ||
                        connectFormProblem({
                          endpoint: state.connectDraft.endpoint,
                          token: state.connectDraft.enrollment,
                        }) !== null
                      }
                      onClick={actions.onConnectPreview}
                    >
                      {state.busy === "connect" ? "Reading…" : "Review connection"}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className={SMALL} disabled={state.busy !== null} onClick={close}>
                      Cancel
                    </Button>
                    <span className="text-label text-text-tertiary">Nothing is sent until you confirm.</span>
                  </Actions>
                </Opened>
              )}
            />
          )}

          {/* ─── 3. PUBLISH ───────────────────────────────────────────────── */}
          <PublishStep
            report={report}
            state={state}
            locked={locked}
            blocks={blocks}
            onConsent={actions.onConsent}
            onPublish={actions.onPublish}
          />

          {/* ─── 4. BACKUPS ON THE SERVICE ────────────────────────────────── */}
          <Row
            className={state.backupWarning === null && state.backups === null && state.restored === null ? BELOW_IS_NARROW_ONLY : undefined}
            data-hub-registry-step="backups"
            data-step-state={backupState}
            icon={<StepMarker step={4} state={backupState} />}
            title={<StepTitle step={4} state={backupState}>Keep backups</StepTitle>}
            secondary="Point-in-time copies, so a lost computer can be restored to a moment. Separate from publishing."
            trailing={
              <>
                {state.busy === "backupConsent" ? (
                  <StateChip>Saving…</StateChip>
                ) : backupState === "waiting" ? (
                  <Waiting step={2} />
                ) : (
                  <StateChip tone={registry.backup ? "ok" : "neutral"}>{registry.backup ? "On" : "Off"}</StateChip>
                )}
                <span className={WIDE_ONLY}>{backupPresses}</span>
                <SwitchBox>
                  <input
                    id="hub-registry-backup"
                    type="checkbox"
                    role="switch"
                    aria-label="Keep backups of the list on the service"
                    data-hub-registry-backup-toggle
                    aria-checked={registry.backup}
                    checked={registry.backup}
                    disabled={blocks.backupConsent !== null || locked || state.busy !== null}
                    title={blocks.backupConsent ?? undefined}
                    onChange={(event) => actions.onBackupConsent(event.target.checked)}
                    className={SWITCH_INPUT}
                  />
                </SwitchBox>
              </>
            }
            below={
              <div className="space-y-2">
                {state.backupWarning !== null ? <InlineError>{state.backupWarning}</InlineError> : null}
                <div className={NARROW_ONLY}>
                  <Actions>{backupPresses}</Actions>
                </div>
                {state.backups !== null && state.backups.length === 0 ? (
                  <p className="text-label text-text-tertiary">The service holds no backups of the list yet.</p>
                ) : null}
                {state.backups !== null && state.backups.length > 0 ? (
                  <ul data-hub-registry-backups className="m-0 list-none divide-y rounded-md bg-surface-sunken p-0">
                    {state.backups.map((backup) => (
                      <li key={backup.backupId} data-hub-registry-backup={backup.backupId} data-kind={backup.kind} className="px-3 py-1.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono text-label">{shortId(backup.backupId)}</span>
                          <StateChip>{backup.backupId === state.restored?.preRestoreBackupId ? "undo" : backup.kind}</StateChip>
                          <span className="min-w-[13rem] flex-1 text-label text-text-tertiary">{backupFacts(backup)}</span>
                          {state.restoring?.backupId === backup.backupId ? null : (
                            <Press
                              action="restore"
                              label="Restore…"
                              busyLabel="Restoring…"
                              state={state}
                              locked={locked}
                              blocked={blocks.restore}
                              onPress={() => actions.onAskRestore(backup)}
                            />
                          )}
                        </div>
                        {/*
                          THE RESTORE CONFIRMATION. The CLI's disclosure, from the server,
                          then a button whose label IS the enumeration — which backup,
                          which epoch, how many entities. The server compares those three
                          with its own list and restores nothing if they differ.
                        */}
                        {state.restoring?.backupId === backup.backupId && state.restoreNotice !== null ? (
                          <div data-hub-registry-restore-confirm className="mt-2 space-y-2 rounded-md border border-dashed px-3 py-2">
                            <p className="text-body font-medium">{state.restoreNotice.headline}</p>
                            <ul className="m-0 list-disc space-y-0.5 pl-5 text-label text-text-secondary">
                              {state.restoreNotice.bullets.map((line) => (
                                <li key={line}>{line}</li>
                              ))}
                            </ul>
                            <p className="font-mono text-label wrap-anywhere text-text-tertiary">{backup.backupId}</p>
                            <Actions>
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                className={SMALL}
                                data-hub-registry-restore-confirm-button
                                disabled={locked || state.busy !== null}
                                onClick={() => actions.onRestore(backup)}
                              >
                                {state.busy === "restore" ? "Restoring…" : restoreConfirmLabel(backup)}
                              </Button>
                              <Button type="button" size="sm" variant="ghost" className={SMALL} disabled={state.busy !== null} onClick={() => actions.onAskRestore(null)}>
                                Cancel
                              </Button>
                            </Actions>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {state.restored !== null ? (
                  <Opened data-hub-registry-restored="" className="space-y-1">
                    <p className="text-label">{restoreSummary(state.restored)}</p>
                    {state.restored.preRestoreBackupId !== null ? (
                      <p data-hub-registry-undo className="text-label wrap-anywhere text-text-tertiary">
                        Undo: restore {state.restored.preRestoreBackupId}, the copy taken just before. It is in the list above.
                      </p>
                    ) : null}
                    <p className="text-label text-text-tertiary">
                      {state.adoption !== null && applyLabel(state.adoption.report, state.adoption.retiring) !== null
                        ? "This machine's hub is unchanged until you apply the adoption below. No workspace is removed from it either way."
                        : "No workspace is removed from this machine's list by a restore."}
                    </p>
                  </Opened>
                ) : null}
              </div>
            }
          />

          {/* ─── 5. RESTORE ON ANOTHER COMPUTER (ADOPT) ───────────────────── */}
          <Row
            className={state.adoption === null && state.applied === null ? BELOW_IS_NARROW_ONLY : undefined}
            data-hub-registry-step="adopt"
            data-step-state={restoreState}
            icon={<StepMarker step={5} state={restoreState} />}
            title={<StepTitle step={5} state={restoreState}>Restore on another computer</StepTitle>}
            secondary="Bring the list the service holds onto this computer."
            trailing={
              <>
                {restoreState === "waiting" ? (
                  <Waiting step={2} />
                ) : state.applied !== null ? (
                  <StateChip tone="ok">Applied</StateChip>
                ) : state.adoption !== null ? (
                  <StateChip>Previewed</StateChip>
                ) : null}
                <span className={WIDE_ONLY}>{adoptPreview}</span>
              </>
            }
            below={
              <div className="space-y-2">
                <div className={NARROW_ONLY}>
                  <Actions>{adoptPreview}</Actions>
                </div>
                {state.adoption !== null ? (
                  <Opened data-hub-registry-adopt-preview="">
                    <AdoptionView report={state.adoption.report} retiring={state.adoption.retiring} />
                    <Actions>
                      {applyLabel(state.adoption.report, state.adoption.retiring) === null ? (
                        <p className="text-label text-text-tertiary">Nothing to apply: this machine already has all it can take.</p>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          className={SMALL}
                          data-hub-registry-apply
                          disabled={locked || state.busy !== null}
                          onClick={actions.onApply}
                        >
                          {state.busy === "apply" ? "Applying…" : applyLabel(state.adoption.report, state.adoption.retiring)}
                        </Button>
                      )}
                      <Button type="button" size="sm" variant="ghost" className={SMALL} disabled={state.busy !== null} onClick={actions.onDismissAdoption}>
                        Close
                      </Button>
                    </Actions>
                  </Opened>
                ) : state.applied !== null ? (
                  <Opened data-hub-registry-applied="">
                    <AdoptionView report={state.applied.report} retiring={state.applied.retiring} />
                    <Actions>
                      <Button type="button" size="sm" variant="ghost" className={SMALL} onClick={actions.onDismissAdoption}>
                        Close
                      </Button>
                    </Actions>
                  </Opened>
                ) : null}
              </div>
            }
          />
        </Rows>
      </PageGroup>

      <Details summary="Details">
        <FactList
          items={[
            {
              label: "Registry id",
              value: registry.hubId === null ? "None" : <span data-hub-registry-id>{registry.hubId}</span>,
              mono: registry.hubId !== null,
            },
            { label: "Service", value: registry.endpoint ?? "Not connected", mono: registry.endpoint !== null },
            { label: "Publishing", value: registry.consent ? "On" : "Off" },
            { label: "Backups on the service", value: registry.backup ? "On" : "Off" },
          ]}
        />
      </Details>
    </div>
  );
}


/**
 * The state and the calls. `onReport` hands each response's refreshed hub report
 * back to the section, so acting and re-reading are one round trip and the tiles
 * never describe the state before the thing just done.
 */
export function useHubRegistry(onReport: (report: HubCloudReport) => void): {
  state: HubRegistryState;
  actions: HubRegistryActions;
} {
  const [state, setState] = useState<HubRegistryState>(IDLE_REGISTRY);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const patch = useCallback((next: Partial<HubRegistryState>) => {
    if (alive.current) setState((current) => ({ ...current, ...next }));
  }, []);

  /** One press: busy while in flight, the server's refusal on failure, the report on success. */
  const run = useCallback(
    async (action: HubRegistryAction, work: () => Promise<void>) => {
      setState((current) => ({ ...current, busy: action, error: null }));
      try {
        await work();
      } catch (caught) {
        if (alive.current) setState((current) => ({ ...current, error: describeRefusal(caught).message }));
      } finally {
        if (alive.current) setState((current) => ({ ...current, busy: null }));
      }
    },
    [],
  );
  const report = useCallback(
    (answer: { report: HubCloudReport }) => {
      if (alive.current) onReport(answer.report);
    },
    [onReport],
  );

  const actions: HubRegistryActions = {
    onConsent: (enabled, disclosure) =>
      void run("consent", async () => {
        report(await setHubRegistryConsent(enabled, disclosure));
      }),
    onMint: () =>
      void run("mint", async () => {
        const answer = await mintHubIdentity();
        report(answer);
        patch({
          identity: {
            ...IDLE_REGISTRY.identity,
            outcome: { kind: answer.minted ? "minted" : "existing", hubId: answer.hubId, notice: null },
          },
        });
      }),
    onIdentityOpen: (open) =>
      setState((current) => ({
        ...current,
        // Opening the form clears the last outcome: a notice about the PREVIOUS
        // replacement left on screen under a new one reads as being about the new one.
        identity: open
          ? { ...current.identity, open, confirm: null, outcome: null }
          : { ...current.identity, open, confirm: null, draft: "" },
      })),
    onIdentityDraft: (value) =>
      setState((current) => ({ ...current, identity: { ...current.identity, draft: value } })),
    onIdentitySubmit: () => {
      const hubId = state.identity.draft.trim();
      void run("identity", async () => {
        const answer = await adoptHubIdentity(hubId);
        report(answer);
        if (answer.needsConfirm && answer.notice !== null) {
          patch({
            identity: {
              ...state.identity,
              confirm: { hubId: answer.hubId, notice: answer.notice, previousHubId: answer.previousHubId },
            },
          });
          return;
        }
        patch({
          identity: {
            ...IDLE_REGISTRY.identity,
            outcome: { kind: answer.adopted ? "adopted" : "unchanged", hubId: answer.hubId, notice: answer.notice },
          },
        });
      });
    },
    onIdentityConfirm: () => {
      const confirm = state.identity.confirm;
      if (confirm === null) return;
      void run("identity", async () => {
        const answer = await adoptHubIdentity(confirm.hubId, confirm.previousHubId);
        report(answer);
        patch({
          identity: {
            ...IDLE_REGISTRY.identity,
            outcome: { kind: answer.adopted ? "adopted" : "unchanged", hubId: answer.hubId, notice: answer.notice },
          },
        });
      });
    },
    onConnectDraft: (next) =>
      setState((current) => ({ ...current, connectDraft: { ...current.connectDraft, ...next } })),
    onConnectPreview: () => {
      const draft = state.connectDraft;
      void run("connect", async () => {
        const answer = await previewHubRegistryConnect({
          endpoint: draft.endpoint.trim(),
          label: draft.label.trim() || undefined,
          credentialFile: draft.credentialFile,
        });
        report(answer);
        patch({ connectPending: { preview: answer.preview, consent: answer.consent } });
      });
    },
    onConnectCancel: () => patch({ connectPending: null }),
    onConnect: () => {
      const pending = state.connectPending;
      const token = state.connectDraft.enrollment;
      if (pending === null) return;
      void run("connect", async () => {
        try {
          report(await connectHubRegistry({ consent: pending.consent, token }));
          // The secret has been spent; holding it in React state is a copy nobody needs.
          // The identity's last outcome goes too: "connect it below" is done.
          patch({ connectPending: null, connectDraft: EMPTY_DRAFT, identity: IDLE_REGISTRY.identity });
        } catch (caught) {
          // The ticket is spent whatever the refusal was, so back to the form.
          patch({ connectPending: null });
          throw caught;
        }
      });
    },
    onAskDisconnect: (asking) => patch({ disconnecting: asking }),
    onDisconnect: () =>
      void run("disconnect", async () => {
        report(await disconnectHubRegistry());
        patch({ ...IDLE_REGISTRY, identity: state.identity });
      }),
    onPublish: () =>
      void run("publish", async () => {
        const answer = await publishHubRegistry();
        report(answer);
        patch({ publish: answer.publish });
      }),
    onBackupConsent: (enabled) =>
      void run("backupConsent", async () => {
        const answer = await setHubBackupConsent(enabled);
        report(answer);
        patch({ backupWarning: answer.backup.warning, ...(enabled ? {} : { backups: null, restoring: null }) });
      }),
    onBackups: () =>
      void run("backups", async () => {
        const answer = await listHubBackups();
        report(answer);
        patch({ backups: answer.backups, restoreNotice: answer.restoreNotice });
      }),
    onBackupCreate: () =>
      void run("backupCreate", async () => {
        const answer = await createHubBackup();
        report(answer);
        patch({ backups: answer.backups, restoreNotice: answer.restoreNotice });
      }),
    onAskRestore: (backup) => patch({ restoring: backup }),
    onRestore: (backup) =>
      void run("restore", async () => {
        const answer = await restoreHubRegistry(backup);
        report(answer);
        patch({
          publish: null,
          restoring: null,
          restored: answer.restore,
          backups: answer.backups,
          adoption: { report: answer.restore.adoption, digest: answer.digest, retiring: answer.retiresOptOuts },
          applied: null,
        });
      }),
    onAdoptPreview: () =>
      void run("adopt", async () => {
        const answer = await adoptHubRegistry();
        report(answer);
        patch({
          adoption: { report: answer.adoption, digest: answer.digest, retiring: answer.retiresOptOuts },
          applied: null,
        });
      }),
    onApply: () => {
      const adoption = state.adoption;
      if (adoption === null) return;
      void run("apply", async () => {
        const answer = await adoptHubRegistry(adoption.digest);
        report(answer);
        patch({
          adoption: null,
          applied: { report: answer.adoption, retiring: answer.retiresOptOuts },
          publish: null,
        });
      });
    },
    onDismissAdoption: () => patch({ adoption: null, applied: null }),
  };

  return { state, actions };
}
