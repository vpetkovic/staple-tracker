/**
 * THE CLOUD SECTION — S13 (STA-258). In the settings shell; not a workspace setting.
 *
 * ── WHAT THIS IS BACKED BY ────────────────────────────────────────────────────
 *
 * Not `settings-registry.ts`. Every other section in this shell reads and writes
 * `/api/settings`, which is the WORKSPACE DATABASE, and the workspace database
 * synchronizes — a credential written there would replicate to every device, and
 * an `auto` flag written there would let one laptop spend every other laptop's
 * consent. So this section reads `/api/cloud/status` and writes the cloud routes,
 * which act on `~/.staple/cloud/<repositoryId>.json`. Same place in the UI,
 * different store. `cloud-settings.ts` states it again beside the category
 * object, because nothing in the types can.
 *
 * ── TWO COMPONENTS, AND WHY ───────────────────────────────────────────────────
 *
 * `CloudPanel` is a pure function of a report and some handlers, exactly like
 * `CloudStrip`. `CloudSection` is the thin thing that fetches, holds state and
 * calls it. That split is not tidiness: the suite has no DOM and renders to a
 * string, so effects never run — a component that fetched its own report inside
 * its own render tree could only ever be tested in its loading state, and the
 * property that matters most here ("a disconnected workspace renders quietly") is
 * a property of the CONNECTED-STATE-ABSENT markup.
 *
 * ── THE DISCONNECTED CASE IS THE ONE THAT MATTERS ─────────────────────────────
 *
 * *"Fresh installs and unconnected workspaces make zero Staple-owned DNS socket
 * or HTTP calls."* The classic way a settings panel breaks that is by pinging on
 * open to show you status. This one makes exactly ONE request when it mounts —
 * `GET /api/cloud/status`, same-origin loopback — and that route is network-free
 * by construction: it has no `refresh` parameter and `localCloudStatus` reads
 * files. It is the same request `CloudStrip` makes for the same reason.
 *
 * Nothing else here fires without a press. In particular the device list, which
 * is the one control on the page that leaves the machine, is behind a button and
 * is never fetched on mount — a panel that listed devices when you opened it
 * would have turned opening settings into a request to Cloudflare.
 *
 * ── CONNECT IS TWO STEPS, AND THAT IS THE CONSENT MECHANISM ───────────────────
 *
 * `previewCloudConnect` then `cloudConnect`. The second call has no endpoint
 * parameter and neither does the route behind it: the only thing it carries is a
 * consent id the server minted while returning the preview. So this component
 * physically cannot connect to a service without having first received, and
 * therefore been able to display, the description of it. Reordering the JSX could
 * not break that; deleting the confirm screen could not break that. See
 * `src/core/cloud/consent.ts`.
 *
 * ── WHY THIS FORM DOES NOT REPORT ITSELF DIRTY ────────────────────────────────
 *
 * The shell guards closing over unsaved edits, and every other editor reports
 * through `onDirtyChange`. This one does not, deliberately: the guard's sentence
 * is "you have unsaved changes", and a half-typed endpoint is not an unsaved
 * change to anything — nothing here has a saved version. Raising that dialog on a
 * page somebody opened to READ their cloud state would be a false alarm on the
 * common path to prevent a small loss on the rare one.
 */
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Archive, Cloud, CloudOff, MoreHorizontal, RefreshCw, Server } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { sharedRow, useSharedWorkspaces } from "@/lib/shared-workspaces";
import { isAllWorkspaces, useOptionalSession } from "@/lib/session";
import {
  cloudConnect,
  cloudDisconnect,
  connectHub,
  connectWorkspace,
  disconnectHub,
  disconnectWorkspace,
  getCloudStatus,
  backupHub,
  getCloudWorkspaces,
  listCloudDevices,
  previewCloudConnect,
  previewHubConnect,
  previewUnregisterWorkspace,
  previewWorkspaceConnect,
  revokeCloudDevice,
  setCloudConsent,
  setWorkspaceConsent,
  syncHub,
  syncWorkspace,
  unregisterWorkspace,
} from "@/lib/api";
import { describeRefusal } from "@/lib/refusal";
import { offersSyncNow, syncFailingSentence, syncThisWorkspace, type SyncNowState } from "@/lib/sync-now";
import { announceCloudStatusChanged, onCloudStatusChanged, openSettings } from "@/lib/shell-events";
import type {
  CloudSurfaceReport,
  ConnectPreview,
  ConsentTicket,
  HubCloudReport,
  HubConnectPreview,
  HubFanOut,
  HubWorkspaceOutcome,
  HubWorkspaceReport,
  RemoteDevice,
} from "@/lib/types";
import { LoadingState } from "@/views/ViewChrome";
import { DestructiveConfirm, InlineError, Section } from "./form/primitives";
import { ConnectFieldRows, EMPTY_DRAFT, type ConnectDraft } from "./cloud-fields";
import { HubRegistryPanel, useHubRegistry, type HubRegistryPanelProps } from "./HubRegistryPanel";
import { useViewedFromAnotherDevice } from "./another-device";
import {
  CONTROL,
  Details,
  EmptyState,
  Facts,
  FieldRow,
  ICON_BUTTON,
  Notice,
  PageGroup,
  Row,
  Rows,
  StateChip,
  Switch,
  TAP,
  type Tone,
} from "./page/blocks";
import {
  CONNECT_DISCLOSURE,
  PURGE_NOTICE,
  canOfferConnect,
  connectFormProblem,
  connectionFacts,
  consentControls,
  counterFacts,
  describeDevice,
  groupSharedReasons,
  hubFanOutSummary,
  hubGroups,
  hubSelfSummary,
  hubRowControls,
  hubRowActed,
  hubWideActed,
  connectFailure,
  hubWideFailure,
  hubUnreachableDescription,
  hubWideControls,
  hubWideDisconnectWarning,
  joinLabels,
  orderDevices,
  previewFacts,
  removeWarning,
  revokeWarning,
  type CloudFact,
  type HubRowAction,
  type HubRowControl,
  type HubRowView,
  type HubWideAction,
  type HubWideControl,
} from "./cloud-settings";

/** Which action is in flight. One at a time: every control disables while any is. */
export type CloudBusy =
  | null
  | "preview"
  | "connect"
  | "consent"
  | "disconnect"
  | "devices"
  | "revoke";

export type { ConnectDraft };

/**
 * Does this press change the machine's sync state? Then the rest of the page is told
 * (`announceCloudStatusChanged`): the top bar's sync pill and the sync card read the cloud
 * status only on that event, and connection files are not in the data fingerprint, so a
 * Connect, Disconnect or consent change made here was invisible outside Settings until a
 * reload. Reading a preview or the device list changes nothing.
 */
export function cloudBusyWrites(kind: Exclude<CloudBusy, null>): boolean {
  return kind !== "preview" && kind !== "devices";
}

export interface CloudPanelProps {
  report: CloudSurfaceReport;
  /** The last refusal, as the store or the server worded it. */
  error: string | null;
  busy: CloudBusy;
  draft: ConnectDraft;
  onDraft: (patch: Partial<ConnectDraft>) => void;
  /** The preview that has been shown and is waiting on a yes. */
  pending: { preview: ConnectPreview; consent: ConsentTicket } | null;
  /** `null` means "we have not left this machine and will not until you press the button". */
  devices: readonly RemoteDevice[] | null;
  /**
   * Every registered workspace and its own connection state — S16 (STA-275).
   *
   * `null` while the one request for it is in flight, or when it failed. A
   * failure here does NOT take the panel down: the rest of this surface is about
   * one workspace and is perfectly usable without the list.
   */
  workspaces: HubCloudReport | null;
  /**
   * The workspace the page is on, which the hub list marks "(this one)". Absent: the status
   * report's. `null` on All workspaces, where that report is only the server's first workspace
   * and marking it would point at a workspace nobody chose.
   */
  pageRepositoryId?: string | null;
  /**
   * Everything the per-row half of the list is doing — S17/S19/S21.
   *
   * One object rather than eight props, and keyed by SLUG throughout. That is the
   * mechanism behind *"an action on one row does not act on another"* at the
   * rendering layer: a row reads `hub.busy?.slug === row.slug`, so a press on one
   * row cannot spin another's spinner, and it reads `hub.outcomes[row.slug]`, so
   * an outcome cannot be drawn against a row it is not about. The outcomes map is
   * keyed on the slug the SERVER reported, not the one the client sent.
   */
  hub: HubPanelState;
  revoking: string | null;
  confirmDisconnect: boolean;
  onPreview: () => void;
  onCancelPreview: () => void;
  onConnect: () => void;
  onConsent: (consent: "auto" | "backup", value: boolean) => void;
  onDevices: () => void;
  onAskRevoke: (deviceId: string | null) => void;
  onRevoke: (deviceId: string) => void;
  onAskDisconnect: (asking: boolean) => void;
  onDisconnect: () => void;
  /** Sync now for this workspace, and how the last press went. Absent: no button. */
  syncNow?: SyncNowState;
  onSyncNow?: () => void;
  /** The per-row half. Every one takes the slug it acts on; none defaults. */
  hubActions: HubActions;
  /** The hub's own leg to a sync service — STA-289. Drawn below the hub panel. */
  registry: HubRegistryPanelProps["state"];
  registryActions: HubRegistryPanelProps["actions"];
}

/** What one row is in the middle of. Null when nothing on the list is busy. */
export interface HubBusy {
  slug: string;
  action: HubRowAction;
}

export interface HubPanelState {
  /** Null when nothing on the list is in flight. */
  busy: HubBusy | null;
  /** True while the list is being re-enumerated. Not a row action. */
  refreshing: boolean;
  /** A hub backup is in flight. Separate from `busy`, which is per-row. */
  backingUp: boolean;
  /**
   * The last outcome for each row, keyed by slug.
   *
   * Persisted across other rows' actions on purpose: *"a row shows the outcome
   * of the last operation on it"*, and a map that cleared on every press would
   * lose the answer to "what happened when I synced that one" the moment the
   * next row was touched.
   */
  outcomes: Record<string, HubWorkspaceOutcome | undefined>;
  /** The row whose connect flow is open, with its own draft and its own preview. */
  connecting: {
    slug: string;
    draft: ConnectDraft;
    /** The preview shown and waiting on a yes, or null before Review is pressed. */
    pending: { preview: ConnectPreview; consent: ConsentTicket } | null;
    /** The server's sentence when it would SKIP this row rather than connect it. */
    skipped: string | null;
  } | null;
  /** The row whose removal is being confirmed, with what the server said it would do. */
  removing: { slug: string; crossLinks: number } | null;
  /** The row whose disconnect is being confirmed. */
  disconnecting: string | null;
  /** The last refusal from a per-row call. Shown on the row it came from. */
  error: { slug: string; message: string } | null;
  /**
   * Everything the HUB-WIDE half is doing — S18 (STA-279).
   *
   * A nested object rather than more fields on this one, and the nesting is the
   * statement: nothing in here is keyed by slug, because none of it is about a
   * row. `busy` here does not lock a row's spinner and a refusal here is drawn in
   * the hub panel, never against a workspace — which is the same discipline
   * `outcome.slug` enforces one level down, applied to the thing that has no
   * slug.
   */
  wide: HubWideState;
}

export interface HubWideState {
  /** Which hub-wide verb is in flight, or null. One at a time. */
  busy: HubWideAction | null;
  /**
   * The hub-wide connect flow: its own draft, and its own two-step preview.
   *
   * Separate from `connecting` above, which is one row's flow, because the two
   * are genuinely different decisions holding two different enrollment secrets —
   * and opening either closes the other, by construction, since two half-filled
   * connect forms is a state in which the wrong secret gets sent.
   */
  connecting: {
    draft: ConnectDraft;
    /**
     * The ENUMERATION shown and waiting on a yes, with one ticket per actionable
     * row. Null before Review is pressed.
     *
     * The tickets travel together because the confirm is a confirm of the whole
     * enumeration: the server re-derives it and refuses if a workspace has been
     * registered or connected since this was drawn.
     */
    pending: {
      preview: HubConnectPreview;
      consents: Array<{ slug: string; consent: ConsentTicket }>;
    } | null;
  } | null;
  /** True while the hub-wide disconnect confirmation is up. */
  disconnecting: boolean;
  /**
   * The last hub-wide result, as a per-workspace TABLE.
   *
   * This is the resolution of the recorded refusal that a fan-out *"produces a
   * per-workspace outcome a dialog has nowhere to put"*. It has somewhere to go:
   * here, rendered as rows. A toast was the wrong container, not the outcome the
   * wrong shape.
   */
  fanOut: HubFanOut | null;
  /** The last hub-wide refusal. Drawn in the hub panel; never on a row. */
  error: string | null;
}

export interface HubActions {
  onOpenConnect: (slug: string | null) => void;
  onDraft: (patch: Partial<ConnectDraft>) => void;
  onPreview: () => void;
  onConnect: () => void;
  onSync: (slug: string) => void;
  onConsent: (slug: string, consent: "auto" | "backup", value: boolean) => void;
  onAskDisconnect: (slug: string | null) => void;
  onDisconnect: (slug: string) => void;
  onAskRemove: (slug: string | null) => void;
  onRemove: (slug: string, removeCrossLinks: boolean) => void;
  /** Re-enumerates the registry, so a workspace registered since load appears. */
  onRefresh: () => void;
  /**
   * Back up the hub itself — the registry and its cross-links, never tasks.
   *
   * Takes no slug, unlike every other action on this interface, and that is the
   * signature saying what it acts on: the hub is not one of the rows.
   */
  onBackup: () => void;

  /**
   * ─── THE HUB-WIDE VERBS — S18 (STA-279) ────────────────────────────────────
   *
   * Seven members, and **none of them takes a slug.** That is the same statement
   * `onBackup`'s signature makes, extended to the three verbs: the hub is not one
   * of the rows, so there is no workspace for these to name. A `slug` parameter
   * appearing on any of them later would mean one of two things — either it had
   * quietly become a per-row action, in which case it belongs above beside the
   * others, or a hub-wide verb had acquired a way to be scoped, which is the
   * per-row family's job and is already done. Either way it is the review moment.
   *
   * Connect is THREE members rather than one because it is a two-step consent,
   * exactly as the per-row connect is: `onHubPreview` fetches the enumeration and
   * `onHubConnect` redeems the tickets it issued. There is no shape either can
   * produce that connects without the enumeration having been returned first —
   * the route accepts no endpoint, so it is not a matter of this component's
   * diligence.
   */
  onHubOpenConnect: (open: boolean) => void;
  onHubDraft: (patch: Partial<ConnectDraft>) => void;
  onHubPreview: () => void;
  onHubConnect: () => void;
  /** EGRESSES, once per connected workspace. Never called on mount. */
  onHubSync: () => void;
  onHubAskDisconnect: (asking: boolean) => void;
  onHubDisconnect: () => void;
  /*
   * The hub's own publish consent (S22, STA-283) was a member here. STA-289 moved
   * it, with its switch, into `HubRegistryPanel.tsx`'s own actions, beside the
   * Publish button it unlocks — see `useHubRegistry`.
   */
}

/**
 * Which part of the surface a Settings section shows. Settings lists the hub (Cloud), the
 * hub's registry (Hub registry) and one workspace's connection (Cloud sync, per workspace)
 * as three sections; `all` is the whole surface in one, as it was before the split.
 */
export type CloudPart = "all" | "machine" | "registry" | "workspace";

/** Why the automatic-sync switch cannot be turned off in a shared workspace. */
export const AUTO_LOCKED_REASON = "Shared workspaces always sync automatically. Leave or disconnect to stop.";

/** The one line both sync pages lead with when they are read from another device. */
export const VIEWED_REMOTELY =
  "You're viewing this from another device. This computer refuses changes made from here.";

// ------------------------------------------------------------------ small pieces

/** A Button at the desk's height everywhere, with a 44px tap on a touch screen. */
const BUTTON = cn("min-h-0", TAP);

/**
 * A confirmation step (`DestructiveConfirm`, shared and not this file's), with its buttons
 * held at the desk's height on a touch screen and their tap grown the way `TAP` grows it.
 */
function Confirm(props: Parameters<typeof DestructiveConfirm>[0]) {
  return (
    <div className="[&_button]:relative [&_button]:min-h-0 [&_button]:before:absolute [&_button]:before:inset-x-0 [&_button]:before:-inset-y-1 pointer-coarse:[&_button]:before:-inset-y-1.5">
      <DestructiveConfirm {...props} />
    </div>
  );
}

/** "2 minutes ago", for a reader. The absolute time goes in `title`. */
export function agoWords(iso: string, now: number = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 45) return "just now";
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (seconds < 3600) return unit(Math.max(1, Math.round(seconds / 60)), "minute");
  if (seconds < 86400) return unit(Math.round(seconds / 3600), "hour");
  return unit(Math.round(seconds / 86400), "day");
}

function Ago({ iso }: { iso: string }) {
  const at = new Date(iso);
  return (
    <time dateTime={iso} title={Number.isNaN(at.getTime()) ? iso : at.toLocaleString()}>
      {agoWords(iso)}
    </time>
  );
}

/** Ids and addresses read better in a fixed-width face. */
const MONO_FACTS = new Set(["Service", "Repository", "This device", "Device", "Cursor", "Credential file"]);

/** `CloudFact`s (a null value means "no row") as the page's `Facts` items. */
function factItems(facts: readonly CloudFact[]) {
  return facts
    .filter((fact): fact is CloudFact & { value: string } => fact.value !== null)
    .map((fact) => ({ label: fact.label, value: fact.value, mono: MONO_FACTS.has(fact.label) }));
}

/** The "what happens if you say yes" list every consent screen shows, from the one copy. */
function Disclosure() {
  return (
    <div>
      <p className="text-label font-medium">What happens if you say yes:</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-label text-muted-foreground">
        {CONNECT_DISCLOSURE.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** Why a connect form's Review button is off, beside it, muted: a form being filled in is not an error. */
function FormProblem({ problem }: { problem: string | null }) {
  return problem === null ? null : (
    <span data-cloud-form-problem="" className="text-label text-text-tertiary">
      {problem}
    </span>
  );
}

/** A `⋯` button that opens a row's (or a group's) menu. */
function MenuTrigger({ label, ...rest }: { label: string } & Record<`data-${string}`, string | undefined>) {
  return (
    <DropdownMenuTrigger asChild>
      <button type="button" aria-label={label} title={label} className={ICON_BUTTON} {...rest}>
        <MoreHorizontal aria-hidden className="size-4" />
      </button>
    </DropdownMenuTrigger>
  );
}

/**
 * Skeleton rows inside one bordered list, the shape the page will draw, while the first
 * read is out. With a title, inside the page's first group.
 */
export function CloudLoading({ title, rows = 3 }: { title?: string; rows?: number }) {
  const list = (
    <Rows>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex h-9 items-center gap-2.5 px-3">
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="ml-auto h-3 w-16" />
        </li>
      ))}
    </Rows>
  );
  return (
    <div data-cloud-loading className="space-y-6">
      {title ? <PageGroup title={title}>{list}</PageGroup> : list}
    </div>
  );
}

// ------------------------------------------------------------------ the panel

/**
 * The whole surface, as a pure function of a report.
 *
 * Every branch below reads a VALUE — `mode`, `auto`, `backup`, `credentialPresent`
 * — and never parses `detail` or `failure.summary`, which are rendered as
 * sentences for a human and are never inputs to a decision.
 */
export function CloudPanel(props: CloudPanelProps & { part?: CloudPart; autoLocked?: boolean; viewedRemotely?: boolean }) {
  const { report, part = "all" } = props;
  const showsHub = part === "all" || part === "machine";
  const showsRegistry = part === "all" || part === "registry";
  const showsWorkspace = part === "all" || part === "workspace";
  const remote = props.viewedRemotely === true && part !== "registry" ? (
    <Notice data-cloud-viewed-remotely="">{VIEWED_REMOTELY}</Notice>
  ) : null;

  return (
    <div data-cloud-section data-mode={report.mode} className="space-y-6">
      {remote}
      {/*
        The machine's half first: the list people come for, then the hub it hangs off.
        `HubWorkspaceList` and `HubSelfPanel` render nothing until the list has been read.
      */}
      {showsHub ? (
        <HubWorkspaceList
          report={props.workspaces}
          currentRepositoryId={props.pageRepositoryId === undefined ? report.repositoryId : props.pageRepositoryId}
          hub={props.hub}
          actions={props.hubActions}
        />
      ) : null}
      {showsHub ? (
        <HubSelfPanel report={props.workspaces} hub={props.hub} actions={props.hubActions} outcome={props.hub.outcomes[""]} />
      ) : null}
      {/* The hub's own leg to a sync service — STA-289. Its own page; drawn by its own panel. */}
      {showsRegistry && props.workspaces !== null ? (
        <HubRegistryPanel
          report={props.workspaces}
          state={props.registry}
          actions={props.registryActions}
          locked={props.hub.busy !== null || props.hub.wide.busy !== null || props.hub.backingUp}
        />
      ) : null}
      {showsWorkspace ? <WorkspaceSync {...props} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ This workspace

/** The status row's words, read off VALUES (`state`, `autoSyncFailing`), never off `detail`. */
function workspaceStatus(report: CloudSurfaceReport): { title: string; chip: string; tone: Tone; icon: ReactNode } {
  const failing = <AlertTriangle aria-hidden />;
  if (report.state === "revoked") return { title: "This device was revoked", chip: "Revoked", tone: "danger", icon: failing };
  if (report.state === "removed") return { title: "Removed from this shared workspace", chip: "Removed", tone: "danger", icon: failing };
  if (report.state === "auth_failed") return { title: "This computer's credential is missing", chip: "Needs attention", tone: "danger", icon: failing };
  if (report.autoSyncFailing) return { title: "Sync is failing", chip: "Failing", tone: "danger", icon: failing };
  if (report.state === "offline") return { title: "Can't reach the sync service", chip: "Offline", tone: "warn", icon: <CloudOff aria-hidden /> };
  if (report.mode === "automatic") return { title: "Syncing automatically", chip: "Automatic", tone: "ok", icon: <Cloud aria-hidden /> };
  return { title: "Connected, syncs when you ask", chip: "Manual", tone: "ok", icon: <Cloud aria-hidden /> };
}

/**
 * One workspace's connection (`part="workspace"`): a status row with Sync now, the two
 * decisions, the devices, the diagnostics behind a disclosure, and Disconnect last.
 * Not connected, it is an empty state that opens into the connect form.
 */
function WorkspaceSync(props: CloudPanelProps & { autoLocked?: boolean }) {
  const { report, busy, draft, pending, devices } = props;
  const connected = report.mode !== "disconnected";
  const formProblem = connectFormProblem({ endpoint: draft.endpoint, token: draft.enrollment });
  const refusal = props.error ? (
    <Notice tone="danger" data-section-error="">
      {props.error}
    </Notice>
  ) : null;
  const warnings = report.warnings.map((warning) => (
    <Notice key={warning} tone="warn">
      {warning}
    </Notice>
  ));

  /*
    DISCONNECTED. An empty state and nothing else: no probe, no reachability check. On a
    workspace with no repository identity there is not even a form: the empty state says
    why, and a form that would be refused is worse than none.
  */
  if (!connected) {
    return (
      <div data-cloud-workspace-part className="space-y-6">
        {refusal}
        {warnings}
        {canOfferConnect(report) ? (
          <>
            {report.failure ? (
              <Notice tone="warn" data-cloud-failure="">
                {report.failure.summary} {report.failure.remedy}
              </Notice>
            ) : null}
            {pending === null ? (
              <ConnectStart hasDraft={draft.endpoint !== "" || draft.enrollment !== ""}>
                {(close) => (
                  <Rows>
                    <ConnectFieldRows idPrefix="cloud" draft={draft} onDraft={props.onDraft} />
                    <li className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                      <Button
                        type="button"
                        size="sm"
                        className={BUTTON}
                        data-cloud-preview
                        title={formProblem ?? undefined}
                        disabled={formProblem !== null || busy !== null}
                        onClick={props.onPreview}
                      >
                        {busy === "preview" ? "Reading…" : "Review connection"}
                      </Button>
                      <Button type="button" size="sm" variant="ghost" className={BUTTON} onClick={close}>
                        Cancel
                      </Button>
                      <FormProblem problem={formProblem} />
                    </li>
                  </Rows>
                )}
              </ConnectStart>
            ) : (
              /*
                THE CONSENT SCREEN. Everything the CLI prints before it asks, as values plus
                the disclosure sentences, including the two least comfortable ones, which is
                the point of showing it at all. Never collapsed.
              */
              <PageGroup
                title={pending.preview.alreadyConnected ? "Re-connect this workspace" : "Review the connection"}
                hint="Nothing has been sent yet"
                data-cloud-consent=""
              >
                <Rows>
                  <li className="px-3 py-2.5">
                    <Facts items={factItems(previewFacts(pending.preview))} />
                  </li>
                  <li className="px-3 py-2.5">
                    <Disclosure />
                  </li>
                  <li className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                    <Button type="button" size="sm" className={BUTTON} data-cloud-connect disabled={busy !== null} onClick={props.onConnect}>
                      {busy === "connect" ? "Connecting…" : "Connect"}
                    </Button>
                    <Button type="button" variant="ghost" size="sm" className={BUTTON} disabled={busy !== null} onClick={props.onCancelPreview}>
                      Cancel
                    </Button>
                    <span className="text-label text-text-tertiary">
                      This confirmation expires; if it does, review the connection again.
                    </span>
                  </li>
                </Rows>
              </PageGroup>
            )}
          </>
        ) : (
          <EmptyState icon={CloudOff} title="This workspace can't sync yet" data-cloud-failure={report.failure?.code ?? ""}>
            {report.failure ? `${report.failure.summary} ${report.failure.remedy}` : report.detail}
          </EmptyState>
        )}
      </div>
    );
  }

  const status = workspaceStatus(report);
  const secondary = [
    report.lastSyncAt ? (
      <span key="last">
        Last synced <Ago iso={report.lastSyncAt} />
      </span>
    ) : (
      <span key="last">Not synced yet</span>
    ),
    report.pending > 0 ? (
      <span key="pending">
        {report.pending} {report.pending === 1 ? "change" : "changes"} waiting
      </span>
    ) : null,
  ].filter((part) => part !== null);
  const syncNow = props.syncNow ?? { phase: "idle" as const };
  const running = syncNow.phase === "running";

  return (
    <div data-cloud-workspace-part className="space-y-6">
      {refusal}

      <PageGroup title="Sync" data-cloud-workspace-status="">
        <Rows className="@container">
          <Row
            icon={status.icon}
            title={status.title}
            secondary={secondary.flatMap((part, index) => (index === 0 ? [part] : [" · ", part]))}
            trailing={
              <>
                <StateChip tone={status.tone} className="hidden @min-[30rem]:inline-flex">
                  {status.chip}
                </StateChip>
                {props.onSyncNow && offersSyncNow(report) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className={BUTTON}
                    data-sync-now
                    disabled={running || busy !== null}
                    aria-busy={running}
                    onClick={props.onSyncNow}
                  >
                    <RefreshCw aria-hidden className={cn("size-3.5", running && "animate-spin")} />
                    {running ? "Syncing…" : "Sync now"}
                  </Button>
                ) : null}
              </>
            }
            below={
              syncNow.phase === "done" ? (
                <p
                  role="status"
                  data-sync-result={syncNow.ok ? "ok" : "failed"}
                  className={cn("text-label wrap-anywhere", syncNow.ok ? "text-text-tertiary" : "text-[var(--plain-risk-fg)]")}
                >
                  {syncNow.text}
                </p>
              ) : undefined
            }
          />
        </Rows>
        <div className="space-y-2 empty:hidden [&:not(:empty)]:mt-2">
          {report.autoSyncFailing ? (
            <Notice tone="danger" icon={AlertTriangle} data-cloud-failure="sync_failing">
              {syncFailingSentence(report.autoSyncFailing)}
            </Notice>
          ) : report.failure ? (
            <Notice tone="warn" icon={AlertTriangle} data-cloud-failure="">
              {report.failure.summary} {report.failure.remedy}
            </Notice>
          ) : null}
          {report.conflicts.open > 0 ? (
            <Notice tone="warn" data-cloud-conflicts="">
              {report.conflicts.open} {report.conflicts.open === 1 ? "change was" : "changes were"} set differently on two
              devices. Both are kept until you choose: <code>staple cloud conflicts</code>
            </Notice>
          ) : null}
          {warnings}
        </div>
      </PageGroup>

      <PageGroup title="Decisions" hint="Each is for this computer only">
        <Rows>
          {consentControls(report).map((control) => {
            // A shared workspace always syncs automatically: shown on, and not a choice here.
            const locked = control.key === "auto" && props.autoLocked === true;
            return (
              <FieldRow
                key={control.key}
                htmlFor={`cloud-consent-${control.key}`}
                label={control.label}
                description={locked ? AUTO_LOCKED_REASON : CONSENT_COPY[control.key]}
                control={
                  <Switch
                    id={`cloud-consent-${control.key}`}
                    data-cloud-consent-toggle={control.key}
                    data-locked={locked ? "" : undefined}
                    checked={locked ? true : control.value}
                    disabled={busy !== null || locked}
                    onCheckedChange={(next) => props.onConsent(control.key, next)}
                  />
                }
              />
            );
          })}
        </Rows>
      </PageGroup>

      <PageGroup title="Devices" hint={devices === null ? undefined : `${devices.length} ${devices.length === 1 ? "device" : "devices"}`}>
        <Rows data-cloud-device-list={devices === null ? undefined : ""}>
          <Row
            title="Enrolled devices"
            secondary={
              devices === null
                ? "Nothing has been asked yet. Showing them asks the service."
                : "Every computer enrolled for this workspace, as the service knows it."
            }
            trailing={
              <Button type="button" size="sm" variant="outline" className={BUTTON} data-cloud-devices disabled={busy !== null} onClick={props.onDevices}>
                {busy === "devices" ? "Asking the service…" : devices === null ? "Show devices" : "Refresh"}
              </Button>
            }
          />
          {(devices ?? []).map((device) => (
            <Row
              key={device.deviceId}
              data-cloud-device={device.deviceId}
              title={device.label ?? device.deviceId}
              aside={device.self ? "this computer" : undefined}
              secondary={describeDevice(device)}
              trailing={
                device.revokedAt === null ? (
                  <DropdownMenu>
                    <MenuTrigger label={`More for ${device.label ?? device.deviceId}`} data-cloud-revoke-menu={device.deviceId} />
                    <DropdownMenuContent align="end" className="min-w-44">
                      <DropdownMenuItem
                        variant="destructive"
                        data-cloud-revoke={device.deviceId}
                        disabled={busy !== null}
                        onSelect={() => props.onAskRevoke(device.deviceId)}
                      >
                        Revoke this device
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <StateChip>Revoked</StateChip>
                )
              }
              below={
                props.revoking === device.deviceId ? (
                  <Confirm
                    message={revokeWarning(device)}
                    confirmLabel={busy === "revoke" ? "Revoking…" : "Revoke"}
                    disabled={busy !== null}
                    onConfirm={() => props.onRevoke(device.deviceId)}
                    onCancel={() => props.onAskRevoke(null)}
                  />
                ) : undefined
              }
            />
          ))}
        </Rows>
      </PageGroup>

      <div data-cloud-connection-details="">
        <Details summary="Connection details">
          <Facts items={factItems([...connectionFacts(report), ...counterFacts(report), { label: "State", value: report.detail }])} />
        </Details>
      </div>

      <PageGroup title="Disconnect">
        <Rows>
          <Row
            title="Disconnect this workspace"
            secondary="This computer stops syncing it. Your data stays here, and other devices are unaffected."
            trailing={
              props.confirmDisconnect ? undefined : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={cn(BUTTON, "text-destructive hover:text-destructive")}
                  data-cloud-disconnect
                  disabled={busy !== null}
                  onClick={() => props.onAskDisconnect(true)}
                >
                  Disconnect
                </Button>
              )
            }
            below={
              <div className="space-y-2">
                {props.confirmDisconnect ? (
                  <Confirm
                    message="This computer stops talking to the service. Re-connecting later needs an enrollment credential."
                    confirmLabel={busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
                    disabled={busy !== null}
                    onConfirm={props.onDisconnect}
                    onCancel={() => props.onAskDisconnect(false)}
                  />
                ) : null}
                <Details summary="Deleting the copy on the service">
                  <p className="max-w-readable text-label text-muted-foreground">{PURGE_NOTICE}</p>
                </Details>
              </div>
            }
          />
        </Rows>
      </PageGroup>
    </div>
  );
}

/** The two decisions' one-line descriptions. The long form is `consentControls`'. */
const CONSENT_COPY: Record<"auto" | "backup", string> = {
  auto: "Sync in the background. Off, nothing moves until you press Sync now.",
  backup: "Let this computer create and list backups on the service. Separate from sync.",
};

/**
 * Not connected: an empty state whose one action opens the connect form in place.
 *
 * Opens itself when it mounts holding a draft. It remounts every time the consent screen
 * is cancelled, and the usual reason to cancel is a wrong endpoint shown back on that
 * screen, so landing on a closed form with the draft hidden would add a step to exactly
 * the correction path. The draft lives in the section, so closing the form loses nothing.
 */
function ConnectStart({ hasDraft, children }: { hasDraft: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(hasDraft);
  if (!open) {
    return (
      <EmptyState
        icon={CloudOff}
        title="This workspace isn't syncing"
        data-cloud-setup-form="closed"
        action={
          <Button type="button" size="sm" className={BUTTON} data-cloud-open-connect onClick={() => setOpen(true)}>
            Connect
          </Button>
        }
      >
        Nothing about it leaves this computer until you connect it.
      </EmptyState>
    );
  }
  return (
    <PageGroup title="Connect this workspace" hint="Nothing is sent until you confirm the next screen" data-cloud-setup-form="open">
      {children(() => setOpen(false))}
    </PageGroup>
  );
}

// ------------------------------------------------------------------ All workspaces

/**
 * The hub, as an object — S18 (STA-279): its own small group under the list.
 *
 * Nothing in here reads a workspace. It renders even for one workspace, where the list
 * does not: the hub is a thing whether or not there is more than one workspace in it.
 *
 * ## Why backup is not behind a connection check
 *
 * VP: *"the main hub should always have option to backup."* The control is always
 * rendered and enabled by nothing but other work in flight. Pressing it walks through
 * whatever is missing; the affordance never disappears.
 */
function HubSelfPanel({
  report,
  hub,
  actions,
  outcome,
}: {
  report: HubCloudReport | null;
  hub: HubPanelState;
  actions: HubActions;
  /** The hub's own outcome, keyed on the empty slug — a backup receipt, so far. */
  outcome: HubWorkspaceOutcome | undefined;
}) {
  if (report === null) return null;
  const { registered, absent, crossLinks } = report.self;
  /**
   * Any hub-wide verb in flight locks the backup too: these are one-at-a-time operations
   * against one registry and one staple home.
   */
  const locked = hub.wide.busy !== null || hub.backingUp || hub.busy !== null;
  const counts = [
    `${registered} ${registered === 1 ? "workspace" : "workspaces"}`,
    absent > 0 ? `${absent} not on this computer` : null,
    crossLinks > 0 ? `${crossLinks} ${crossLinks === 1 ? "link" : "links"} between them` : null,
  ].filter((part): part is string => part !== null);

  return (
    <PageGroup title="This computer's hub" data-cloud-hub-self="">
      <Rows>
        <Row icon={<Server aria-hidden />} title={counts.join(" · ")} data-cloud-hub-counts="" />
        <Row
          icon={<Archive aria-hidden />}
          title="Back up the hub"
          /*
            Not a tooltip and not behind the disclosure. A person will reasonably read "back
            up the hub" as "back up my work", and it is not: there is no issues table in
            hub.db at all. The sentence that corrects that sits under the button, every time.
          */
          secondary={<span data-cloud-hub-backup-note="">{report.self.backupHeadline}</span>}
          trailing={
            <Button size="sm" variant="outline" className={BUTTON} data-cloud-hub-backup onClick={actions.onBackup} disabled={locked}>
              {hub.backingUp ? "Backing up…" : "Back up"}
            </Button>
          }
          below={
            <div className="space-y-2">
              {/*
                The hub's own refusals (a backup that could not be written, a list that could
                not be re-read), stored under the EMPTY slug: no row matches it, so they go here.
              */}
              {hub.error !== null && hub.error.slug === "" ? (
                <Notice tone="danger" data-cloud-hub-error="">
                  {hub.error.message}
                </Notice>
              ) : null}
              {outcome ? (
                <p data-cloud-hub-outcome={outcome.action} data-status={outcome.status} className="text-label text-text-tertiary wrap-anywhere">
                  {outcome.status === "failed" ? "Did not work: " : ""}
                  {outcome.detail}
                </p>
              ) : null}
              <Details summary="What a hub backup contains">
                <div data-cloud-hub-backup-details="" className="space-y-1 text-label text-muted-foreground">
                  <ul className="m-0 list-disc space-y-0.5 pl-4">
                    {report.self.backupContents.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <ul className="m-0 list-disc space-y-0.5 pl-4">
                    {report.self.backupExclusions.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              </Details>
            </div>
          }
        />
      </Rows>
    </PageGroup>
  );
}

/**
 * The bulk actions, as a menu in the Workspaces heading — S18 (STA-279).
 *
 * All three, always, each carrying the count it will act on ("Connect 4 workspaces", never
 * "Connect all"). Enablement is `disabledReason` and never omission: an unavailable item
 * stays in the menu with its reason as its second line and its `title`. Disconnect is last,
 * after a separator, and keeps its confirmation.
 */
function HubBulkMenu({ report, hub, actions }: { report: HubCloudReport; hub: HubPanelState; actions: HubActions }) {
  const controls = hubWideControls(report);
  const locked = hub.wide.busy !== null || hub.backingUp || hub.busy !== null;
  const press = (control: HubWideControl) => {
    if (control.action === "connect") actions.onHubOpenConnect(true);
    else if (control.action === "sync") actions.onHubSync();
    else actions.onHubAskDisconnect(true);
  };
  const item = (control: HubWideControl) => (
    <DropdownMenuItem
      key={control.action}
      variant={control.destructive === true ? "destructive" : "default"}
      data-cloud-hub-action={control.action}
      disabled={control.disabledReason !== null || locked}
      reason={control.disabledReason ?? undefined}
      onSelect={() => press(control)}
    >
      {hub.wide.busy === control.action ? "Working…" : control.label}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <MenuTrigger
        label="Actions for every workspace"
        data-cloud-hub-wide=""
        data-actions={controls.map((control) => control.action).join(" ")}
      />
      <DropdownMenuContent align="end" className="max-w-72 min-w-56">
        {controls.filter((control) => control.destructive !== true).map(item)}
        <DropdownMenuSeparator />
        {controls.filter((control) => control.destructive === true).map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * What the hub-wide verbs are in the middle of, drawn under the Workspaces list: the
 * connect form and its enumeration, the disconnect confirmation, the last refusal and the
 * per-workspace outcome TABLE (a fan-out produces one outcome per workspace; it renders as
 * rows, including the skipped ones, never squeezed into a toast).
 */
function HubWideFlows({ report, hub, actions }: { report: HubCloudReport; hub: HubPanelState; actions: HubActions }) {
  const wide = hub.wide;
  const locked = wide.busy !== null || hub.backingUp || hub.busy !== null;
  const controls = hubWideControls(report);
  const draftProblem =
    wide.connecting === null
      ? null
      : connectFormProblem({ endpoint: wide.connecting.draft.endpoint, token: wide.connecting.draft.enrollment });

  return (
    <>
      {wide.disconnecting || wide.error !== null ? (
        <div className="space-y-2">
          {wide.disconnecting ? (
            <Confirm
              message={hubWideDisconnectWarning(report)}
              /*
                The control's OWN label, not a sentence rebuilt from its count: rebuilding it
                produced "Disconnect 1 workspaces" in the one dialog whose job is being read.
              */
              confirmLabel={
                wide.busy === "disconnect" ? "Disconnecting…" : controls.find((control) => control.action === "disconnect")!.label
              }
              disabled={locked}
              onConfirm={actions.onHubDisconnect}
              onCancel={() => actions.onHubAskDisconnect(false)}
            />
          ) : null}
          {wide.error !== null ? (
            <Notice tone="danger" data-cloud-hub-wide-error="">
              {wide.error}
            </Notice>
          ) : null}
        </div>
      ) : null}

      {/*
        THE HUB-WIDE CONNECT FLOW. Fields, then the ENUMERATION, then the confirm: two
        steps, because `/api/hub/connect` accepts no endpoint, only the tickets the server
        minted while returning the enumeration it therefore had to show first.
      */}
      {wide.connecting !== null ? (
        wide.connecting.pending === null ? (
          <PageGroup title="Connect every workspace that can be" hint="Nothing is sent until you confirm the next screen" data-cloud-hub-connect="">
            <Rows>
              <ConnectFieldRows idPrefix="cloud-hub" draft={wide.connecting.draft} onDraft={actions.onHubDraft} />
              <li className="space-y-2 px-3 py-2.5">
                {/*
                  The one sentence this form adds over the per-row one: the secret is offered
                  to each workspace in turn. Said before it is typed, not after.
                */}
                <p className="max-w-readable text-label text-muted-foreground">
                  The enrollment credential is offered to each workspace in turn. A workspace whose service does not
                  accept it is reported and skipped; the rest still connect. Each keeps its own credential.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className={BUTTON}
                    data-cloud-hub-preview
                    title={draftProblem ?? undefined}
                    disabled={locked || draftProblem !== null}
                    onClick={actions.onHubPreview}
                  >
                    {wide.busy === "connect" ? "Reading…" : "Review what would be connected"}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" className={BUTTON} disabled={locked} onClick={() => actions.onHubOpenConnect(false)}>
                    Cancel
                  </Button>
                  <FormProblem problem={draftProblem} />
                </div>
              </li>
            </Rows>
          </PageGroup>
        ) : (
          <HubConnectConsent preview={wide.connecting.pending.preview} busy={wide.busy === "connect"} locked={locked} actions={actions} />
        )
      ) : null}

      {wide.fanOut !== null ? (
        <PageGroup title="Last result" hint={hubFanOutSummary(wide.fanOut)} data-cloud-hub-fanout={wide.fanOut.action}>
          <Rows>
            {wide.fanOut.workspaces.map((row) => (
              <Row
                key={row.slug}
                data-cloud-hub-fanout-row={row.slug}
                data-status={row.status}
                title={row.slug}
                secondary={row.detail}
                trailing={
                  <StateChip tone={row.status === "ok" ? "ok" : row.status === "failed" ? "danger" : "neutral"}>
                    {row.status === "ok" ? "Done" : row.status === "failed" ? "Failed" : "Skipped"}
                  </StateChip>
                }
              />
            ))}
          </Rows>
        </PageGroup>
      ) : null}
    </>
  );
}

/**
 * THE HUB-WIDE CONSENT SCREEN — the enumeration, per workspace, and then the ask.
 *
 * It asks for exactly as much as the CLI preview does: every registered workspace appears,
 * including every one that will be skipped and why, and each actionable row names its own
 * service, repository, device, label and credential store through `previewFacts`, the same
 * function the single-workspace consent screen uses. The disclosure is `CONNECT_DISCLOSURE`,
 * the one copy, because a second copy is a second place for a consent promise to drift.
 */
function HubConnectConsent({
  preview,
  busy,
  locked,
  actions,
}: {
  preview: HubConnectPreview;
  busy: boolean;
  locked: boolean;
  actions: HubActions;
}) {
  const acting = preview.entries.filter((entry) => entry.preview !== null);
  const skipping = preview.entries.filter((entry) => entry.preview === null);
  const count = `${acting.length} ${acting.length === 1 ? "workspace" : "workspaces"}`;
  return (
    <PageGroup title={`Connect ${count}`} hint={preview.endpoint} data-cloud-hub-consent="">
      <Rows>
        {acting.map((entry) => (
          <Row
            key={entry.slug}
            data-cloud-hub-consent-row={entry.slug}
            data-action={entry.action}
            title={entry.slug}
            aside={entry.action}
            below={<Facts items={factItems(previewFacts(entry.preview!))} />}
          />
        ))}
        {/*
          THE SKIPPED ROWS, rendered and not hidden: they answer "why is my other workspace
          not in this list?" before it is asked. Dropping them would turn "4 of 7" into "4".
        */}
        {skipping.length > 0 ? (
          <li data-cloud-hub-consent-skipped="" className="px-3 py-2.5">
            <p className="text-label font-medium">Not included ({skipping.length}), and left exactly as they are:</p>
            <ul className="m-0 mt-1 list-none space-y-0.5 p-0">
              {skipping.map((entry) => (
                <li key={entry.slug} data-cloud-hub-consent-skip={entry.slug} className="text-label text-muted-foreground">
                  <span className="font-medium">{entry.slug}</span>: {entry.reason}
                </li>
              ))}
            </ul>
          </li>
        ) : null}
        <li className="px-3 py-2.5">
          <Disclosure />
        </li>
        <li className="flex flex-wrap items-center gap-2 px-3 py-2.5">
          <Button type="button" size="sm" className={BUTTON} data-cloud-hub-confirm disabled={locked} onClick={actions.onHubConnect}>
            {busy ? "Connecting…" : `Connect ${count}`}
          </Button>
          <Button type="button" variant="ghost" size="sm" className={BUTTON} disabled={locked} onClick={() => actions.onHubOpenConnect(false)}>
            Cancel
          </Button>
          <span className="text-label text-text-tertiary">
            This confirmation expires, and it covers exactly the workspaces above. If one is registered or connected in
            the meantime, you will be asked to look again.
          </span>
        </li>
      </Rows>
    </PageGroup>
  );
}

/**
 * Every registered workspace, one row each, with its own state and controls —
 * S17 (STA-278), S19 (STA-280), S21 (STA-282). The bulk actions sit in the group's
 * heading, as a menu; every control on a row acts on the one workspace whose row it is.
 *
 * ## Why a row can act at all
 *
 * Every row control posts to `/api/cloud/workspace/*` or `/api/hub/unregister`, which
 * address the machine registry by SLUG. They deliberately do not reuse the `/api/cloud/*`
 * routes This workspace uses: those resolve their workspace through the server's
 * `handleFor`, which in single-workspace mode ignores the slug, so a per-row press through
 * them would disconnect the wrong workspace, silently, on the common configuration.
 *
 * ## No rows for one workspace or none
 *
 * A "list" of one restates what that workspace's own page says; the group says so and
 * points there instead. The bulk menu stays, because the hub-wide verbs never disappear.
 *
 * ## The rows not on this computer
 *
 * Grouped under their own heading, below. Subordinate is not hidden: an unreachable row
 * keeps Disconnect (its credential is on THIS computer) and Remove, which is the point of
 * it being on screen. The grouping key is `available`, a fact about the world, never a
 * list of slugs.
 */
function HubWorkspaceList({
  report,
  currentRepositoryId,
  hub,
  actions,
}: {
  report: HubCloudReport | null;
  currentRepositoryId: string | null;
  hub: HubPanelState;
  actions: HubActions;
}) {
  if (report === null) return null;
  const { counts } = report;
  const listed = report.workspaces.length >= 2;
  const groups = hubGroups(report, { currentRepositoryId });
  const byslug = new Map(report.workspaces.map((row) => [row.slug, row]));
  const renderRow = (view: HubRowView, omit?: (control: HubRowControl) => boolean) => {
    const row = byslug.get(view.slug);
    return row ? <HubRow key={view.slug} row={row} view={view} hub={hub} actions={actions} omit={omit} /> : null;
  };

  // What every row not on this computer shares, stated once for that group — see
  // `groupSharedReasons`. Reachable rows are never passed through this.
  const debris = groupSharedReasons(
    groups.unreachable.flatMap((view) => {
      const row = byslug.get(view.slug);
      return row ? [hubRowControls(row, { current: view.current })] : [];
    }),
  );

  const hint =
    counts.total === 0
      ? undefined
      : [
          `${counts.connected} of ${counts.total} connected`,
          counts.failing > 0 ? `${counts.failing} failing` : null,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <>
      <PageGroup
        title="Workspaces"
        hint={hint}
        data-cloud-hub-list=""
        action={
          // Wider apart on a touch screen, so the two 44px taps do not overlap.
          <span className="flex items-center gap-1.5 pointer-coarse:gap-5">
            {hub.wide.busy !== null ? (
              <span role="status" className="text-label text-text-tertiary">
                Working…
              </span>
            ) : null}
            <button
              type="button"
              className={ICON_BUTTON}
              aria-label="Refresh the list"
              title="Refresh the list. Reads this computer's list again, so a workspace registered since you opened this appears. Contacts nobody."
              data-cloud-workspaces-refresh
              disabled={hub.busy !== null || hub.refreshing}
              onClick={actions.onRefresh}
            >
              <RefreshCw aria-hidden className={cn("size-3.5", hub.refreshing && "animate-spin")} />
            </button>
            <HubBulkMenu report={report} hub={hub} actions={actions} />
          </span>
        }
      >
        <div className="space-y-2">
          {listed ? (
            <Rows className="@container" data-cloud-workspaces="">
              {groups.reachable.map((view) => renderRow(view))}
            </Rows>
          ) : counts.total === 0 ? (
            <EmptyState icon={Server} title="No workspaces on this computer yet">
              {hubSelfSummary(report)}
            </EmptyState>
          ) : (
            <Rows>
              <Row
                title={`${report.workspaces[0]!.slug} is the only workspace on this computer`}
                secondary="Its connection is on its own sync page."
                trailing={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className={BUTTON}
                    onClick={() => openSettings({ section: "workspace-cloud", workspace: report.workspaces[0]!.slug })}
                  >
                    Open
                  </Button>
                }
              />
            </Rows>
          )}
          <HubWideFlows report={report} hub={hub} actions={actions} />
        </div>
      </PageGroup>

      {listed && groups.unreachable.length > 0 ? (
        <PageGroup
          title="Not on this computer"
          hint={`${groups.unreachable.length} registered`}
          data-cloud-workspaces-unreachable=""
        >
          <div className="space-y-2">
            <Details summary="Why these are here">
              <div className="space-y-1 text-label text-muted-foreground">
                <p className="max-w-readable">{hubUnreachableDescription(groups.unreachable.length)}</p>
                {debris.shared.length > 0 ? (
                  <ul data-cloud-workspaces-unreachable-unavailable="" className="m-0 list-none space-y-0.5 p-0">
                    {debris.shared.map((group) => (
                      <li key={group.reason}>
                        <span className="font-medium">{joinLabels(group.labels)}</span>
                        {group.labels.length > 1 ? " are unavailable" : " is unavailable"}
                        {/* Per-row sentences ("It is not connected…"), so the lead-in is distributive. */}
                        {groups.unreachable.length > 1 ? " on each: " : ": "}
                        {group.reason}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </Details>
            <Rows className="@container">{groups.unreachable.map((view) => renderRow(view, debris.covers))}</Rows>
          </div>
        </PageGroup>
      ) : null}
    </>
  );
}

/** A row's tone, from `row.state` (the value), never from `view.state` (the sentence). */
const ROW_TONE: Record<HubWorkspaceReport["state"], Tone> = {
  automatic: "ok",
  manual: "ok",
  auth_failed: "danger",
  removed: "danger",
  disconnected: "neutral",
};

/**
 * What the row needs said beyond its state, in a few words, or null. Most rows need
 * nothing: their state chip says it. The long version is behind the row's Details.
 */
function rowNote(row: HubWorkspaceReport): string | null {
  if (!row.available) return "Not on this computer right now";
  if (row.skip === "problem") return "Its sync identity could not be read";
  if (row.autoSyncFailing) return "Automatic sync is failing";
  if (row.state === "removed") return `Removed by ${row.removedBy ?? "the owner"}`;
  if (row.state === "auth_failed") return "Credential missing. Disconnect, then connect again";
  if (row.skip === "no_identity" && !row.actionable) return "Needs a sync identity first";
  return null;
}

/** One entry of a row's `⋯` menu. */
export interface RowMenuEntry {
  action: HubRowAction | "open";
  label: string;
  /** Why it cannot be chosen, or null. Drawn as the item's second line and its `title`. */
  reason: string | null;
  destructive: boolean;
  /** The current value, for Backup (a checkbox item). */
  checked?: boolean;
}

/**
 * What a row's `⋯` menu offers, in order: Connect or Disconnect (whichever applies), Backup,
 * open this workspace's own sync page, Remove from list. Sync now and Automatic sync are on
 * the row itself. A control the enclosing group already explains (`omit`) is not offered.
 *
 * Pure, so the suite (which renders to a string, where a closed menu draws nothing) can
 * read the menu a row would open.
 */
export function rowMenuEntries(
  row: HubWorkspaceReport,
  controls: readonly HubRowControl[],
): RowMenuEntry[] {
  const by = new Map(controls.map((control) => [control.action, control]));
  const entry = (action: HubRowAction): RowMenuEntry[] => {
    const control = by.get(action);
    return control
      ? [
          {
            action,
            label: control.label,
            reason: control.disabledReason,
            destructive: control.destructive === true,
            checked: action === "backup" ? control.value === true : undefined,
          },
        ]
      : [];
  };
  return [
    ...entry(row.state === "disconnected" ? "connect" : "disconnect"),
    ...entry("backup"),
    {
      action: "open",
      label: "Open this workspace's sync page",
      reason: row.available ? null : "Its database is not on this computer right now.",
      destructive: false,
    },
    ...entry("remove"),
  ];
}

/**
 * One row: the slug, its state, Automatic sync, Sync now and a `⋯` menu with the rest. A
 * disabled control carries its reason in `title` (and a menu item as its second line);
 * nothing is written under a row unless that row has a form, a confirmation, a refusal or
 * an outcome open, or a reader opens its Details.
 */
function HubRow({
  row,
  view,
  hub,
  actions,
  omit,
}: {
  row: HubWorkspaceReport;
  view: HubRowView;
  hub: HubPanelState;
  actions: HubActions;
  /** Controls whose reason the enclosing GROUP already states ("Not on this computer" only). */
  omit?: (control: HubRowControl) => boolean;
}) {
  const sharedRows = useSharedWorkspaces();
  const controls = hubRowControls(row, { current: view.current }).filter((control) => !omit?.(control));
  const by = new Map(controls.map((control) => [control.action, control]));
  const outcome = hub.outcomes[row.slug];
  const busyHere = hub.busy?.slug === row.slug ? hub.busy.action : null;
  // Any row busy locks every row's controls: one registry, one staple home, and a second
  // press mid-flight would race a file write.
  const locked = hub.busy !== null;
  const connecting = hub.connecting?.slug === row.slug ? hub.connecting : null;
  const removing = hub.removing?.slug === row.slug ? hub.removing : null;
  const error = hub.error?.slug === row.slug ? hub.error.message : null;
  const menu = rowMenuEntries(row, controls);
  const rowProblem =
    connecting === null ? null : connectFormProblem({ endpoint: connecting.draft.endpoint, token: connecting.draft.enrollment });

  const auto = by.get("auto");
  const sync = by.get("sync");
  // A shared workspace always syncs automatically: this row shows it on, and not as a choice.
  const autoLocked = sharedRow(sharedRows, row.slug)?.autoSyncLocked === true;
  const autoDisabled = auto ? auto.disabledReason !== null || autoLocked : true;
  const syncDisabled = sync ? sync.disabledReason !== null : true;

  const note = busyHere !== null && busyHere !== "sync" ? "Working…" : rowNote(row);
  const press = (action: RowMenuEntry["action"]) => {
    if (action === "connect") actions.onOpenConnect(row.slug);
    else if (action === "disconnect") actions.onAskDisconnect(row.slug);
    else if (action === "remove") actions.onAskRemove(row.slug);
    else if (action === "open") openSettings({ section: "workspace-cloud", workspace: row.slug });
  };

  const hasBelow =
    connecting !== null || hub.disconnecting === row.slug || removing !== null || error !== null || outcome !== undefined || view.rationale !== null || row.endpoint !== null;
  const below = !hasBelow ? undefined : (
    <div className="space-y-2">
      {/*
        The per-row connect flow: fields, then the preview, then the confirm. Two steps,
        because `/api/cloud/workspace/connect` accepts no endpoint, only a ticket the server
        minted while returning a preview it therefore had to show first.
      */}
      {connecting !== null ? (
        <div data-cloud-workspace-connect={row.slug} className="space-y-2 pb-1">
          {connecting.skipped !== null ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-label">{connecting.skipped}</p>
              <Button type="button" variant="ghost" size="sm" className={BUTTON} onClick={() => actions.onOpenConnect(null)}>
                Close
              </Button>
            </div>
          ) : connecting.pending === null ? (
            <>
              <ul className="m-0 -mx-3 list-none divide-y border-y p-0">
                <ConnectFieldRows idPrefix={`cloud-ws-${row.slug}`} draft={connecting.draft} onDraft={actions.onDraft} />
              </ul>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  className={BUTTON}
                  data-cloud-workspace-preview={row.slug}
                  title={rowProblem ?? undefined}
                  disabled={locked || rowProblem !== null}
                  onClick={actions.onPreview}
                >
                  {busyHere === "connect" ? "Reading…" : "Review connection"}
                </Button>
                <Button type="button" variant="ghost" size="sm" className={BUTTON} disabled={locked} onClick={() => actions.onOpenConnect(null)}>
                  Cancel
                </Button>
                {rowProblem !== null ? (
                  <FormProblem problem={rowProblem} />
                ) : (
                  <span className="text-label text-text-tertiary">Nothing is sent until you confirm the next screen.</span>
                )}
              </div>
            </>
          ) : (
            <>
              <p className="text-body font-medium">
                {connecting.pending.preview.alreadyConnected ? "Re-connect" : "Connect"} {row.slug}
              </p>
              <Facts items={factItems(previewFacts(connecting.pending.preview))} />
              <Disclosure />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" className={BUTTON} data-cloud-workspace-confirm={row.slug} disabled={locked} onClick={actions.onConnect}>
                  {busyHere === "connect" ? "Connecting…" : `Connect ${row.slug}`}
                </Button>
                <Button type="button" variant="ghost" size="sm" className={BUTTON} disabled={locked} onClick={() => actions.onOpenConnect(null)}>
                  Cancel
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {hub.disconnecting === row.slug ? (
        <Confirm
          message={`${row.slug} stops talking to ${row.endpoint ?? "the service"}. Its data, including queued changes and unsettled conflicts, is untouched, and no other device is affected. Re-connecting later needs an enrollment credential.`}
          confirmLabel={busyHere === "disconnect" ? "Disconnecting…" : "Disconnect"}
          disabled={locked}
          onConfirm={() => actions.onDisconnect(row.slug)}
          onCancel={() => actions.onAskDisconnect(null)}
        />
      ) : null}

      {removing !== null ? (
        <Confirm
          message={removeWarning(row, removing.crossLinks)}
          confirmLabel={busyHere === "remove" ? "Removing…" : "Remove from list"}
          disabled={locked}
          onConfirm={() => actions.onRemove(row.slug, removing.crossLinks > 0)}
          onCancel={() => actions.onAskRemove(null)}
        />
      ) : null}

      {error !== null ? (
        <Notice tone="danger" data-cloud-workspace-error={row.slug}>
          {error}
        </Notice>
      ) : null}

      {/*
        PER-ROW OUTCOME — S19. Keyed on `outcome.slug`, the slug the SERVER reported, so a
        result can never be drawn against a row it is not about.
      */}
      {outcome ? (
        <p data-cloud-workspace-outcome={outcome.slug} data-status={outcome.status} className="text-label text-text-tertiary wrap-anywhere">
          {outcome.status === "failed" ? "Did not work: " : ""}
          {outcome.detail}
        </p>
      ) : null}

      {view.rationale !== null || row.endpoint !== null ? (
        <Details summary="Details">
          <div className="space-y-1">
            {row.endpoint !== null ? <Facts items={[{ label: "Service", value: row.endpoint, mono: true }]} /> : null}
            {view.rationale !== null ? (
              <p data-cloud-workspace-details="" className="max-w-readable text-label wrap-anywhere text-muted-foreground">
                {view.rationale}
              </p>
            ) : null}
          </div>
        </Details>
      ) : null}
    </div>
  );

  return (
    <Row
      data-cloud-workspace={row.slug}
      data-cloud-workspace-reachable={view.reachable ? "true" : "false"}
      data-cloud-workspace-actionable={view.actionable ? "true" : "false"}
      title={<span className={view.current ? "font-medium" : undefined}>{row.slug}</span>}
      aside={view.current ? "this one" : undefined}
      secondary={
        <>
          {/* Narrow, the state is said here; wide, by the chip. */}
          <span className="@min-[30rem]:hidden">
            {view.state}
            {note ? " · " : ""}
          </span>
          {note}
        </>
      }
      trailing={
        // Wider apart on a touch screen, so the controls' 44px taps do not overlap.
        <span className="flex items-center gap-2 pointer-coarse:gap-5">
          <StateChip tone={row.autoSyncFailing ? "danger" : ROW_TONE[row.state]} className="hidden @min-[30rem]:inline-flex">
            {row.autoSyncFailing ? "Sync failing" : view.state}
          </StateChip>
          {auto ? (
            <label
              data-cloud-workspace-control="auto"
              data-disabled={autoDisabled ? "true" : "false"}
              title={autoLocked ? AUTO_LOCKED_REASON : (auto.disabledReason ?? auto.effect)}
              className={cn("flex items-center gap-1.5 text-label text-text-secondary", autoDisabled || locked ? "" : "cursor-pointer")}
            >
              <span className="hidden @min-[36rem]:inline">Auto</span>
              <Switch
                label={`Automatic sync for ${row.slug}`}
                data-cloud-workspace-toggle={`${row.slug}:auto`}
                data-locked={autoLocked ? "" : undefined}
                checked={autoLocked || auto.value === true}
                disabled={autoDisabled || locked}
                onCheckedChange={(next) => actions.onConsent(row.slug, "auto", next)}
              />
            </label>
          ) : null}
          {sync ? (
            <button
              type="button"
              className={ICON_BUTTON}
              aria-label={`Sync ${row.slug} now`}
              title={sync.disabledReason ?? sync.effect}
              data-cloud-workspace-action={`${row.slug}:sync`}
              data-disabled={syncDisabled ? "true" : "false"}
              disabled={syncDisabled || locked}
              aria-busy={busyHere === "sync"}
              onClick={() => actions.onSync(row.slug)}
            >
              <RefreshCw aria-hidden className={cn("size-3.5", busyHere === "sync" && "animate-spin")} />
              {busyHere === "sync" ? <span className="sr-only">Working…</span> : null}
            </button>
          ) : null}
          <DropdownMenu>
            <MenuTrigger
              label={`More for ${row.slug}`}
              data-cloud-workspace-menu={row.slug}
              data-actions={menu.map((item) => item.action).join(" ")}
            />
            <DropdownMenuContent align="end" className="max-w-72 min-w-56">
              {menu.map((item, index) => {
                const disabled = item.reason !== null || locked;
                const separated = item.action === "open" || (item.action === "remove" && index > 0);
                return (
                  <Fragment key={item.action}>
                    {separated ? <DropdownMenuSeparator /> : null}
                    {item.action === "backup" ? (
                      <DropdownMenuCheckboxItem
                        data-cloud-workspace-toggle={`${row.slug}:backup`}
                        checked={item.checked === true}
                        disabled={disabled}
                        title={item.reason ?? undefined}
                        onCheckedChange={(next) => actions.onConsent(row.slug, "backup", next === true)}
                      >
                        <span className="flex flex-col gap-0.5">
                          <span>{busyHere === "backup" ? "Working…" : item.label}</span>
                          {item.reason ? <span className="text-[11px] text-muted-foreground">{item.reason}</span> : null}
                        </span>
                      </DropdownMenuCheckboxItem>
                    ) : (
                      <DropdownMenuItem
                        variant={item.destructive ? "destructive" : "default"}
                        data-cloud-workspace-action={`${row.slug}:${item.action}`}
                        disabled={disabled}
                        reason={item.reason ?? undefined}
                        onSelect={() => press(item.action)}
                      >
                        {busyHere === item.action ? "Working…" : item.label}
                      </DropdownMenuItem>
                    )}
                  </Fragment>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      }
      below={below}
    />
  );
}

/** Nothing hub-wide is happening. The state the panel mounts in and returns to. */
const IDLE_WIDE: HubWideState = {
  busy: null,
  connecting: null,
  disconnecting: false,
  fanOut: null,
  error: null,
};

/** The data half: one read on mount, and one round trip per press. */
export function CloudSection({ ws, part = "all" }: { ws?: string; part?: CloudPart }) {
  const [report, setReport] = useState<CloudSurfaceReport | null>(null);
  const pageSession = useOptionalSession();
  const viewedRemotely = useViewedFromAnotherDevice();
  const hasReport = useRef(false);
  hasReport.current = report !== null;
  // A shared workspace locks automatic sync on (local: this machine's member list).
  const sharedRows = useSharedWorkspaces();
  const autoLocked = ws ? sharedRow(sharedRows, ws)?.autoSyncLocked === true : false;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<CloudBusy>(null);
  const [draft, setDraft] = useState<ConnectDraft>(EMPTY_DRAFT);
  const [pending, setPending] = useState<{ preview: ConnectPreview; consent: ConsentTicket } | null>(null);
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [workspaces, setWorkspaces] = useState<HubCloudReport | null>(null);
  const [syncNow, setSyncNow] = useState<SyncNowState>({ phase: "idle" });
  /**
   * Whether the list read has come back, either way. `workspaces` alone cannot
   * say: a failed read is swallowed to `null`, which is also its value while
   * loading. The panel waits for both reads before its first paint, because the
   * hub and the list now render ABOVE this workspace's sections — painting as
   * soon as the status arrived would drop them in on top of content already on
   * screen. Both reads are local, so the wait is short; a failed list still
   * settles, so losing it never takes away the connect form.
   */
  const [workspacesSettled, setWorkspacesSettled] = useState(false);
  /** The list read's refusal, drawn only where the list is the section (`part === "registry"`). */
  const [workspacesError, setWorkspacesError] = useState<string | null>(null);
  /** Bumped by Retry: read the status, or the list, again now. */
  const [statusNonce, setStatusNonce] = useState(0);
  const [listNonce, setListNonce] = useState(0);

  /**
   * The per-row half — S17/S19/S21. One state object, all of it keyed by slug.
   *
   * `busy` holds the slug AND the verb rather than a bare boolean, because the
   * two questions a row asks are "am I the one working" and "which control of
   * mine is". A shared boolean would spin every row's button on one press, which
   * is the visual form of the very confusion S19 exists to remove.
   */
  const [hub, setHub] = useState<HubPanelState>({
    busy: null,
    refreshing: false,
    backingUp: false,
    outcomes: {},
    connecting: null,
    removing: null,
    disconnecting: null,
    error: null,
    wide: IDLE_WIDE,
  });
  const patchHub = useCallback(
    (patch: Partial<HubPanelState>) => setHub((current) => ({ ...current, ...patch })),
    [],
  );
  const patchWide = useCallback(
    (patch: Partial<HubWideState>) =>
      setHub((current) => ({ ...current, wide: { ...current.wide, ...patch } })),
    [],
  );

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * THE ONE REQUEST ON MOUNT. Loopback, and network-free on the far side.
   *
   * Not on the fingerprint poll: connection state changes when a human runs a
   * command, not while they read a page, so polling it would be a great deal of
   * traffic to learn nothing — and it is the shape most likely to be quietly
   * upgraded into a probe later. The same argument `CloudStrip` makes.
   */
  useEffect(() => {
    let live = true;
    // `ws` so a per-workspace section reads ITS workspace, not whichever the server defaults to.
    const read = () =>
      getCloudStatus({ ws })
        .then((next) => {
          if (live) {
            setReport(next);
            setLoadError(null);
          }
        })
        .catch((caught: unknown) => {
          // Only a FIRST read that fails replaces the section. A re-read after an action (or a
          // Sync now) failing must not take away a report, and the action's result, already on
          // screen: the next good read brings it up to date.
          if (live && !hasReport.current) setLoadError(describeRefusal(caught).message);
        });
    void read();
    // And again when a Sync now finishes, here or in the sync card.
    const off = onCloudStatusChanged(() => void read());
    return () => {
      live = false;
      off();
    };
  }, [ws, statusNonce]);

  /**
   * The hub-wide list — S16 (STA-275). One request, once, on mount.
   *
   * A SEPARATE effect from the status read above, not a `Promise.all` with it,
   * and the reason is the error handling. `loadError` from the status read
   * replaces the whole panel, because without a report there is nothing to draw.
   * The list is different: it is one section of several, and losing it must not
   * take away the connect form. So its failure is swallowed to `null` and the
   * section simply does not render — see `HubWorkspaceList`.
   *
   * Not keyed on `ws`. The list is about the MACHINE and is identical whichever
   * workspace the dialog was opened on; re-fetching it when `ws` changes would be
   * a request for a value that cannot have changed. `currentRepositoryId` is what
   * marks the current row, and that comes from the status report.
   */
  useEffect(() => {
    let live = true;
    getCloudWorkspaces()
      .then((next) => {
        if (live) {
          setWorkspaces(next);
          setWorkspacesError(null);
        }
      })
      .catch((caught: unknown) => {
        // Silent where the list is one section of several; "Workspaces on this computer" IS the
        // list, so there the refusal is drawn with a Retry instead of a blank section.
        if (live) {
          setWorkspaces(null);
          setWorkspacesError(describeRefusal(caught).message);
        }
      })
      .finally(() => {
        if (live) setWorkspacesSettled(true);
      });
    return () => {
      live = false;
    };
  }, [listNonce]);

  /**
   * Every mutation answers with the refreshed report, so acting and re-reading
   * are one round trip rather than two. A second GET would be a window in which
   * the page shows the state before the thing it just did.
   */
  const run = useCallback(
    async <T,>(kind: Exclude<CloudBusy, null>, work: () => Promise<T>): Promise<T | null> => {
      setBusy(kind);
      setError(null);
      try {
        const result = await work();
        if (cloudBusyWrites(kind)) announceCloudStatusChanged();
        return result;
      } catch (caught) {
        if (alive.current) setError(describeRefusal(caught).message);
        return null;
      } finally {
        if (alive.current) setBusy(null);
      }
    },
    [],
  );

  /**
   * One row's round trip — S19 (STA-280).
   *
   * The whole of "an action on one row does not act on another" at this layer,
   * and it is three properties of these few lines:
   *
   *  - `busy` carries the SLUG, so only the pressed row locks and only its
   *    control spins. A shared boolean would spin all seven, which is the visual
   *    form of exactly the confusion this ticket removes.
   *  - a refusal is stored WITH its slug, so an error is drawn on the row that
   *    produced it rather than at the top of a list of seven.
   *  - the outcome is keyed on `answer.outcome.slug` — the slug the SERVER
   *    reported — and not on the one this function sent. If the two ever
   *    disagreed, the outcome would appear on the row it actually happened to,
   *    which is the honest failure. Drawing it on the row that was pressed is
   *    the dishonest one.
   *
   * The refreshed list is applied from the same response, so acting and
   * re-reading are one round trip and a row never renders the state that existed
   * before the thing it just did.
   */
  const runRow = useCallback(
    async <T,>(slug: string, action: HubRowAction, work: () => Promise<T>): Promise<T | null> => {
      setHub((current) => ({ ...current, busy: { slug, action }, error: null }));
      try {
        const result = await work();
        // Every row action changes that workspace's sync state (`cloudBusyWrites`).
        announceCloudStatusChanged();
        return result;
      } catch (caught) {
        if (alive.current) {
          const refusal = describeRefusal(caught);
          setHub((current) => ({ ...current, error: { slug, message: refusal.message } }));
        }
        return null;
      } finally {
        if (alive.current) setHub((current) => ({ ...current, busy: null }));
      }
    },
    [],
  );

  /** Apply what a per-row route answered: the outcome on its own row, and the fresh list. */
  const applyRowResult = useCallback(
    (answer: { outcome: HubWorkspaceOutcome; report: HubCloudReport }) => {
      if (!alive.current) return;
      setWorkspaces(answer.report);
      // `hubRowActed` in the pure half; the mirror of `hubWideActed`.
      setHub((current) => hubRowActed(current, answer.outcome.slug, answer.outcome));
    },
    [],
  );

  /**
   * One hub-wide round trip — S18 (STA-279).
   *
   * The sibling of `runRow`, and the differences are all consequences of the hub
   * not being a row:
   *
   *  - `busy` carries only the VERB, because there is no slug. It is a separate
   *    field from `hub.busy` so that a hub-wide press cannot spin a workspace's
   *    spinner and a workspace's press cannot spin the hub's — the same "an
   *    action on one row does not act on another" discipline, applied to the one
   *    subject that is not a row.
   *  - a refusal is stored on `wide.error`, drawn in the hub panel. Putting it in
   *    `hub.error` would draw a machine-wide refusal against whichever workspace
   *    happened to match its slug, and the empty slug is already the backup's.
   *  - the previous `fanOut` table is CLEARED on a new press. It is a result, not
   *    a log: leaving last run's rows on screen under a spinner would show
   *    somebody a table describing a state that no longer exists.
   */
  const runWide = useCallback(
    async <T,>(action: HubWideAction, work: () => Promise<T>): Promise<T | null> => {
      setHub((current) => ({
        ...current,
        wide: { ...current.wide, busy: action, error: null, fanOut: null },
      }));
      try {
        const result = await work();
        announceCloudStatusChanged();
        return result;
      } catch (caught) {
        if (alive.current) {
          const refusal = describeRefusal(caught);
          /**
           * The transition is `hubWideFailure`, in the pure half, because the
           * rule it encodes — **a refused confirm returns to the FORM, never to
           * the consent screen** — is subtle enough to have been got wrong once
           * and cannot be tested from inside a `catch` by a suite with no DOM.
           * See its comment for why tickets are already spent by the time most
           * refusals land here.
           */
          setHub((current) => ({ ...current, wide: hubWideFailure(current.wide, refusal.message) }));
          /**
           * **A REFUSAL REFRESHES THE LIST TOO.**
           *
           * Only the success paths carried a report, so after *"Confirming
           * bravo: This machine's connection state changed…"* the control above
           * still read "Connect 3 workspaces" — a button contradicting the
           * message directly beneath it, and stale in exactly the case where the
           * refusal EXISTS because the counts moved.
           *
           * A local re-read rather than a report on the refusal envelope:
           * `deny` is shared by every route on this server and its shape is
           * pinned by `test/contract-http.test.ts`, so widening it would put a
           * registry read behind every 400 the API can produce. This is one
           * network-free request, the same one `onRefresh` makes.
           *
           * Its own failure is swallowed. The refusal already on screen is the
           * thing the reader needs; replacing it with a complaint about the
           * refresh would lose the message that explains what just happened.
           */
          getCloudWorkspaces()
            .then((next) => {
              if (alive.current) setWorkspaces(next);
            })
            .catch(() => {});
        }
        return null;
      } finally {
        if (alive.current) {
          setHub((current) => ({ ...current, wide: { ...current.wide, busy: null } }));
        }
      }
    },
    [],
  );

  /**
   * Apply what a hub-wide route answered: the TABLE, and the fresh list.
   *
   * The table is kept whole rather than folded into `outcomes` keyed by slug, and
   * that is deliberate. Scattering a fan-out's rows onto the workspace list below
   * would put a machine-wide result in N places and lose the one thing a reader
   * needs from it — that these rows are one action, taken together, with totals.
   * The rows still carry the slug the SERVER reported, so nothing is drawn
   * against a workspace it is not about.
   */
  /**
   * The hub registry leg — STA-289. Its own state, because none of it is about a
   * row or a fan-out; every response's refreshed report lands in `workspaces`, the
   * one report the whole page draws from.
   */
  const registry = useHubRegistry(setWorkspaces);

  const applyFanOut = useCallback((answer: { fanOut: HubFanOut; report: HubCloudReport }) => {
    if (!alive.current) return;
    setWorkspaces(answer.report);
    // `hubWideActed` in the pure half, so the rule is tested as a transition.
    setHub((current) => hubWideActed(current, answer.fanOut));
  }, []);

  const hubActions: HubActions = {
    /**
     * Opening one row's form closes any other's, by construction: `connecting`
     * holds a single slug. Two half-filled connect forms holding two enrollment
     * secrets is not a state worth supporting, and it is a state in which the
     * wrong secret gets sent.
     */
    onOpenConnect: (slug) =>
      patchHub({
        connecting:
          slug === null ? null : { slug, draft: EMPTY_DRAFT, pending: null, skipped: null },
        removing: null,
        disconnecting: null,
        error: null,
      }),
    onDraft: (patch) =>
      setHub((current) =>
        current.connecting === null
          ? current
          : {
              ...current,
              connecting: {
                ...current.connecting,
                draft: { ...current.connecting.draft, ...patch },
              },
            },
      ),
    onPreview: () => {
      const open = hub.connecting;
      if (open === null) return;
      void runRow(open.slug, "connect", async () => {
        const answer = await previewWorkspaceConnect({
          slug: open.slug,
          endpoint: open.draft.endpoint.trim(),
          label: open.draft.label.trim() || undefined,
          credentialFile: open.draft.credentialFile,
        });
        if (!alive.current) return;
        setWorkspaces(answer.report);
        setHub((current) =>
          current.connecting === null || current.connecting.slug !== open.slug
            ? current
            : {
                ...current,
                connecting: {
                  ...current.connecting,
                  /**
                   * A skipped row gets the fan-out's own sentence and NO ticket.
                   * The server minted none, because a consent for something that
                   * will not happen is a consent with no subject.
                   */
                  skipped:
                    answer.preview === null || answer.consent === null ? answer.reason : null,
                  pending:
                    answer.preview === null || answer.consent === null
                      ? null
                      : { preview: answer.preview, consent: answer.consent },
                },
              },
        );
      });
    },
    onConnect: () => {
      const open = hub.connecting;
      if (open === null || open.pending === null) return;
      const consent = open.pending.consent;
      const token = open.draft.enrollment;
      void runRow(open.slug, "connect", async () => {
        try {
          applyRowResult(await connectWorkspace({ slug: open.slug, consent, token }));
        } catch (caught) {
          // The ticket was spent before the refusal: back to the form (`connectFailure`).
          if (alive.current) setHub((current) => connectFailure(current));
          throw caught;
        }
        // The secret has been spent. Holding it in React state after the server
        // has stored it is a copy of a credential nobody needs.
        if (alive.current) patchHub({ connecting: null });
      });
    },
    onSync: (slug) =>
      void runRow(slug, "sync", async () => {
        /**
         * EGRESSES, and a failed row comes back 200 with `status: "failed"`.
         * `applyRowResult` renders it either way — the fan-out reports a failure
         * as a row carrying the service's own message, and turning that back
         * into a thrown error here would discard exactly the `offline` /
         * `revoked` / `rate_limited` distinction it exists to keep.
         */
        applyRowResult(await syncWorkspace({ slug }));
      }),
    onConsent: (slug, consent, value) =>
      void runRow(slug, consent, async () => {
        applyRowResult(await setWorkspaceConsent({ slug, consent, value }));
      }),
    onAskDisconnect: (slug) =>
      patchHub({ disconnecting: slug, connecting: null, removing: null, error: null }),
    onDisconnect: (slug) =>
      void runRow(slug, "disconnect", async () => {
        applyRowResult(await disconnectWorkspace({ slug }));
        if (alive.current) patchHub({ disconnecting: null });
      }),
    /**
     * Asking to remove PREVIEWS first, on the server, and writes nothing.
     *
     * The confirmation then states a fact rather than a hope: how many
     * cross-workspace links name this row, and therefore whether saying yes also
     * changes another workspace's blockers. Guessing at that in the browser
     * would mean either a warning that is usually wrong or no warning at all.
     */
    onAskRemove: (slug) => {
      if (slug === null) {
        patchHub({ removing: null });
        return;
      }
      void runRow(slug, "remove", async () => {
        const answer = await previewUnregisterWorkspace({ slug });
        if (!alive.current) return;
        setWorkspaces(answer.report);
        patchHub({
          removing: { slug, crossLinks: answer.preview.crossLinks.length },
          connecting: null,
          disconnecting: null,
        });
      });
    },
    onRemove: (slug, removeCrossLinks) =>
      void runRow(slug, "remove", async () => {
        applyRowResult(await unregisterWorkspace({ slug, removeCrossLinks }));
        if (alive.current) patchHub({ removing: null });
      }),
    /**
     * *"A workspace registered after page load appears on refresh."* One local
     * read of the registry; `GET /api/cloud/workspaces` opens no workspace
     * database and nothing in its import graph can reach the transport, so this
     * contacts nobody.
     */
    onRefresh: () => {
      patchHub({ refreshing: true, error: null });
      getCloudWorkspaces()
        .then((next) => {
          if (alive.current) setWorkspaces(next);
        })
        .catch((caught: unknown) => {
          if (alive.current) {
            setHub((current) => ({
              ...current,
              error: { slug: "", message: describeRefusal(caught).message },
            }));
          }
        })
        .finally(() => {
          if (alive.current) patchHub({ refreshing: false });
        });
    },

    /**
     * Back up the hub. Never disabled by connection state — see `HubSelfPanel`.
     *
     * Reports the receipt through the same per-row outcome channel, keyed on the
     * empty slug, because the hub is not a row and must not light one up. A key
     * that collided with a real slug would put a hub result inside a workspace's
     * row, which is the precise class of bug S19 pinned `outcome.slug` to catch.
     */
    onBackup: () => {
      patchHub({ backingUp: true, error: null });
      backupHub()
        .then((answer) => {
          if (!alive.current) return;
          setWorkspaces(answer.report);
          setHub((current) => ({
            ...current,
            outcomes: {
              ...current.outcomes,
              "": {
                slug: "",
                action: "backup",
                status: "ok",
                detail: `Wrote ${answer.workspaces} ${answer.workspaces === 1 ? "workspace" : "workspaces"} and ${answer.crossLinks} ${answer.crossLinks === 1 ? "link" : "links"} to ${answer.path}. No tasks are in this file.`,
                at: new Date().toISOString(),
              },
            },
          }));
        })
        .catch((caught: unknown) => {
          if (alive.current) {
            setHub((current) => ({
              ...current,
              error: { slug: "", message: describeRefusal(caught).message },
            }));
          }
        })
        .finally(() => {
          if (alive.current) patchHub({ backingUp: false });
        });
    },

    // ─── the hub-wide verbs — S18 (STA-279) ────────────────────────────────

    /**
     * Opening the hub-wide connect closes any ROW's connect form, and vice
     * versa, by construction: `connecting` here and `connecting` on the row
     * state are two fields and both are cleared. Two half-filled connect forms
     * holding two enrollment secrets is not a state worth supporting, and it is
     * a state in which the wrong secret gets sent — the same argument
     * `onOpenConnect` makes between rows, extended to the one form that is not a
     * row.
     */
    onHubOpenConnect: (open) =>
      setHub((current) => ({
        ...current,
        connecting: null,
        removing: null,
        disconnecting: null,
        error: null,
        wide: {
          ...current.wide,
          connecting: open ? { draft: EMPTY_DRAFT, pending: null } : null,
          disconnecting: false,
          error: null,
        },
      })),

    onHubDraft: (patch) =>
      setHub((current) =>
        current.wide.connecting === null
          ? current
          : {
              ...current,
              wide: {
                ...current.wide,
                connecting: {
                  ...current.wide.connecting,
                  draft: { ...current.wide.connecting.draft, ...patch },
                },
              },
            },
      ),

    onHubPreview: () => {
      const open = hub.wide.connecting;
      if (open === null) return;
      void runWide("connect", async () => {
        const answer = await previewHubConnect({
          endpoint: open.draft.endpoint.trim(),
          label: open.draft.label.trim() || undefined,
          credentialFile: open.draft.credentialFile,
        });
        if (!alive.current) return;
        setWorkspaces(answer.report);
        setHub((current) =>
          current.wide.connecting === null
            ? current
            : {
                ...current,
                wide: {
                  ...current.wide,
                  connecting: {
                    ...current.wide.connecting,
                    pending: { preview: answer.preview, consents: answer.consents },
                  },
                },
              },
        );
      });
    },

    onHubConnect: () => {
      const open = hub.wide.connecting;
      if (open === null || open.pending === null) return;
      const consents = open.pending.consents;
      const token = open.draft.enrollment;
      void runWide("connect", async () => {
        /**
         * Every ticket goes together, because the confirm is a confirm of the
         * whole enumeration. Sending them one at a time would turn one decision
         * into N requests, each of which could succeed while the next was
         * refused — which is exactly the partial state the enumeration check
         * exists to make impossible.
         */
        applyFanOut(await connectHub({ consents, token }));
        // The secret has been spent. Holding it in React state after the server
        // has stored N credentials is a copy of a credential nobody needs.
        if (alive.current) patchWide({ connecting: null });
      });
    },

    /**
     * EGRESSES, once per connected workspace, and only on this press. A failed
     * row comes back inside a 200 with `status: "failed"`; `applyFanOut` renders
     * it as a row, because turning it back into a thrown error here would discard
     * exactly the `offline` / `revoked` / `rate_limited` distinction the fan-out
     * exists to keep.
     */
    onHubSync: () =>
      void runWide("sync", async () => {
        applyFanOut(await syncHub());
      }),

    onHubAskDisconnect: (asking) =>
      setHub((current) => ({
        ...current,
        connecting: null,
        removing: null,
        disconnecting: null,
        wide: { ...current.wide, disconnecting: asking, connecting: null, error: null },
      })),

    onHubDisconnect: () =>
      void runWide("disconnect", async () => {
        applyFanOut(await disconnectHub());
        if (alive.current) patchWide({ disconnecting: false });
      }),
  };

  /** The two sync pages draw a refused read as the page system's danger Notice, with Retry. */
  const readFailed = (message: string, retry: () => void) => (
    <Notice
      tone="danger"
      icon={AlertTriangle}
      data-cloud-read-error=""
      action={
        <Button type="button" size="sm" variant="outline" className={cn(CONTROL, TAP)} onClick={retry}>
          Try again
        </Button>
      }
    >
      {message}
    </Notice>
  );
  if (loadError !== null && part !== "registry") return readFailed(loadError, () => setStatusNonce((n) => n + 1));
  if (part === "machine" && workspacesSettled && workspaces === null && workspacesError !== null) {
    return readFailed(workspacesError, () => setListNonce((n) => n + 1));
  }
  if (loadError !== null) {
    return (
      <Section>
        <InlineError>{loadError}</InlineError>
        <Button type="button" size="sm" variant="outline" onClick={() => setStatusNonce((n) => n + 1)}>
          Try again
        </Button>
      </Section>
    );
  }
  if (part === "registry" && workspacesSettled && workspaces === null && workspacesError !== null) {
    return (
      <Section>
        <InlineError>{workspacesError}</InlineError>
        <Button type="button" size="sm" variant="outline" onClick={() => setListNonce((n) => n + 1)}>
          Try again
        </Button>
      </Section>
    );
  }
  if (report === null || !workspacesSettled) {
    if (part === "workspace") return <CloudLoading title="Sync" />;
    if (part === "machine") return <CloudLoading title="Workspaces" />;
    // The registry page is five steps: five rows, before its panel mounts.
    if (part === "registry") return <CloudLoading rows={5} />;
    return <LoadingState rows={3} />;
  }

  return (
    <CloudPanel
      part={part}
      autoLocked={autoLocked}
      viewedRemotely={viewedRemotely}
      report={report}
      pageRepositoryId={pageSession && isAllWorkspaces(pageSession) ? null : report.repositoryId}
      error={error}
      busy={busy}
      draft={draft}
      onDraft={(patch) => setDraft((current) => ({ ...current, ...patch }))}
      pending={pending}
      devices={devices}
      workspaces={workspaces}
      hub={hub}
      hubActions={hubActions}
      registry={registry.state}
      registryActions={registry.actions}
      revoking={revoking}
      confirmDisconnect={confirmDisconnect}
      onPreview={() =>
        void run("preview", async () => {
          const answer = await previewCloudConnect({
            ws,
            endpoint: draft.endpoint.trim(),
            label: draft.label.trim() || undefined,
            credentialFile: draft.credentialFile,
          });
          if (alive.current) setPending(answer);
        })
      }
      onCancelPreview={() => setPending(null)}
      onConnect={() =>
        void run("connect", async () => {
          if (!pending) return;
          let answer: Awaited<ReturnType<typeof cloudConnect>>;
          try {
            answer = await cloudConnect({ ws, consent: pending.consent, token: draft.enrollment });
          } catch (caught) {
            // The server redeemed the ticket before it connected, so a refusal spent it: back to
            // the form with the draft kept (`connectFailure`), rather than a Connect that can
            // only be refused again.
            if (alive.current) setPending(null);
            throw caught;
          }
          if (!alive.current) return;
          setReport(answer.report);
          setPending(null);
          // The secret has been spent. Holding it in a React state after the
          // server has stored it is a copy of a credential nobody needs.
          setDraft(EMPTY_DRAFT);
          setDevices(null);
        })
      }
      onConsent={(consent, value) =>
        void run("consent", async () => {
          const answer = await setCloudConsent({ ws, consent, value });
          if (alive.current) setReport(answer.report);
        })
      }
      onDevices={() =>
        void run("devices", async () => {
          const answer = await listCloudDevices({ ws });
          if (alive.current) setDevices(orderDevices(answer.devices));
        })
      }
      onAskRevoke={setRevoking}
      onRevoke={(deviceId) =>
        void run("revoke", async () => {
          const answer = await revokeCloudDevice({ ws, deviceId });
          if (!alive.current) return;
          setReport(answer.report);
          setRevoking(null);
          // Re-read rather than patch the row: the server's list is the
          // authority, and this is the one moment we know it changed.
          const refreshed = await listCloudDevices({ ws });
          if (alive.current) setDevices(orderDevices(refreshed.devices));
        })
      }
      onAskDisconnect={setConfirmDisconnect}
      syncNow={syncNow}
      onSyncNow={() => {
        setSyncNow({ phase: "running" });
        void syncThisWorkspace(report, ws ?? "", workspaces).then((result) => {
          if (!alive.current) return;
          setSyncNow(result.state);
          if (result.hub) setWorkspaces(result.hub);
        });
      }}
      onDisconnect={() =>
        void run("disconnect", async () => {
          const answer = await cloudDisconnect({ ws });
          if (!alive.current) return;
          setReport(answer.report);
          setConfirmDisconnect(false);
          setDevices(null);
        })
      }
    />
  );
}
