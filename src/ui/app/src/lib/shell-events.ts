/**
 * The shell verbs, as window events — V2 (STA-87), a third added by O7b (STA-141).
 *
 * The command palette and the create dialog are mounted ABOVE the shell, deliberately:
 * a palette has to outlive view switches, and a create dialog has to be triggerable from
 * anywhere without any one surface owning it. That placement is correct and it is why
 * neither of them can simply be handed a prop by the header that now needs to open them.
 *
 * The alternatives were a third context just for "open this dialog", or lifting two
 * booleans into App.tsx and drilling them down. Both put the open-state of a dialog
 * somewhere other than the dialog, which is the thing the mounts were designed to avoid.
 * An event says the same thing in ten lines and keeps each mount the only owner of its
 * own flag.
 *
 * This is the same idiom lib/api.ts already uses to get an AuthError past a catch block
 * that would otherwise swallow it, so the file introduces a pattern the app already has
 * rather than a new one.
 */

import type { ProjectRow } from "./types";

const CREATE_ISSUE = "staple:open-create-issue";
const COMMAND_PALETTE = "staple:open-command-palette";
/** O7b (STA-141) — the workspace vocabulary editor. Third verb, same idiom. */
const SETTINGS = "staple:open-settings";

/** What the create dialog opens with: a kind chosen in advance (the Milestones page asks for a milestone). */
export interface CreateIssueRequest {
  kind?: string;
  /**
   * Capture an idea instead of creating a ticket (the create menu's New idea and its `I` key,
   * unified workflow): a title for Features › Ideas, not a kind, since an idea is never pickup work.
   */
  idea?: boolean;
}

/** Ask whatever owns the create dialog to open it. No-op if nothing is listening. */
export function openCreateIssue(request: CreateIssueRequest = {}): void {
  window.dispatchEvent(new CustomEvent<CreateIssueRequest>(CREATE_ISSUE, { detail: request }));
}

/** Ask whatever owns the palette to open it. No-op if nothing is listening. */
export function openCommandPalette(): void {
  window.dispatchEvent(new CustomEvent(COMMAND_PALETTE));
}

/** Subscribe a mount to its verb. Returns the unsubscribe, shaped for useEffect. */
export function onOpenCreateIssue(handler: (request: CreateIssueRequest) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<CreateIssueRequest | null>).detail ?? {});
  window.addEventListener(CREATE_ISSUE, listener);
  return () => window.removeEventListener(CREATE_ISSUE, listener);
}

export function onOpenCommandPalette(handler: () => void): () => void {
  window.addEventListener(COMMAND_PALETTE, handler);
  return () => window.removeEventListener(COMMAND_PALETTE, handler);
}

/**
 * Where Settings should open: a section id (`statuses`, `telemetry`, `cloud`, …) and, for a
 * per-workspace section, which workspace. Both optional — the gear opens on the list.
 */
export interface SettingsRequest {
  section?: string;
  workspace?: string;
  /** Labs only: the experiment whose row opens with its Details shown (`labs-flag`). */
  flag?: string;
  /** Labs only: open its workspace group on All workspaces (`labs-scope=all`), not one workspace. */
  labsAll?: true;
}

/** Ask whatever owns the settings dialog to open it. No-op if nothing is listening. */
export function openSettings(request: SettingsRequest = {}): void {
  window.dispatchEvent(new CustomEvent<SettingsRequest>(SETTINGS, { detail: request }));
}

export function onOpenSettings(handler: (request: SettingsRequest) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<SettingsRequest | null>).detail ?? {});
  window.addEventListener(SETTINGS, listener);
  return () => window.removeEventListener(SETTINGS, listener);
}

/**
 * The project dialog — the fourth verb, and the first that carries a payload. The rail's
 * `+` on the Tasks row opens it to create; the gear on a project row opens it on that
 * project. Same idiom: the mount owns the open flag and the dialog owns the form.
 */
const PROJECT_DIALOG = "staple:open-project-dialog";

export type ProjectDialogRequest =
  | { mode: "create"; workspace?: string }
  | { mode: "edit"; row: ProjectRow };

export function openProjectDialog(request: ProjectDialogRequest): void {
  window.dispatchEvent(new CustomEvent<ProjectDialogRequest>(PROJECT_DIALOG, { detail: request }));
}

export function onOpenProjectDialog(handler: (request: ProjectDialogRequest) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<ProjectDialogRequest>).detail);
  window.addEventListener(PROJECT_DIALOG, listener);
  return () => window.removeEventListener(PROJECT_DIALOG, listener);
}

export interface LinkExternalRequest { workspace?: string; ref?: string; kind?: "issue" | "pull_request" }
const LINK_EXTERNAL = "staple:link-external";
export function openLinkExternal(request: LinkExternalRequest = {}): void {
  window.dispatchEvent(new CustomEvent<LinkExternalRequest>(LINK_EXTERNAL, {detail:request}));
}
export function onLinkExternal(handler: (request: LinkExternalRequest) => void): () => void {
  const listener=(event: Event)=>handler((event as CustomEvent<LinkExternalRequest>).detail ?? {});
  window.addEventListener(LINK_EXTERNAL,listener);
  return ()=>window.removeEventListener(LINK_EXTERNAL,listener);
}

/**
 * Cloud status changed on this computer: a Sync now finished, in the sync card or in
 * Settings. Whatever shows a workspace's sync state reads `/api/cloud/status` again (a
 * local read), so the top-bar pill follows a press made in Settings.
 */
const CLOUD_STATUS_CHANGED = "staple:cloud-status-changed";

export function announceCloudStatusChanged(): void {
  window.dispatchEvent(new CustomEvent(CLOUD_STATUS_CHANGED));
}

export function onCloudStatusChanged(handler: () => void): () => void {
  window.addEventListener(CLOUD_STATUS_CHANGED, handler);
  return () => window.removeEventListener(CLOUD_STATUS_CHANGED, handler);
}

/**
 * Add, find or locate a workspace: the switcher's "Add workspace…", the palette's Workspaces
 * group and the Workspaces page ask for it, and the mount above the shell owns the dialog
 * (`components/workspaces/WorkspaceDialogMount.tsx`). `mode` is the way in: a folder (the
 * default), a workspace without a folder, a search of a folder, a teammate's share link, or
 * locating a listed workspace (`slug`) that is not where the list says. A folder request may
 * name the folder to start on (`path`), as if it had been chosen there: `?add=` does.
 */
const WORKSPACE_DIALOG = "staple:open-workspace-dialog";

export type WorkspaceDialogRequest =
  | { mode: "folder"; path?: string }
  | { mode: "global" }
  | { mode: "find" }
  | { mode: "link" }
  | { mode: "locate"; slug: string };

export function openWorkspaceDialog(request: WorkspaceDialogRequest = { mode: "folder" }): void {
  window.dispatchEvent(new CustomEvent<WorkspaceDialogRequest>(WORKSPACE_DIALOG, { detail: request }));
}

export function onOpenWorkspaceDialog(handler: (request: WorkspaceDialogRequest) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<WorkspaceDialogRequest | null>).detail ?? { mode: "folder" });
  window.addEventListener(WORKSPACE_DIALOG, listener);
  return () => window.removeEventListener(WORKSPACE_DIALOG, listener);
}

/**
 * Go to the Workspaces page from somewhere that is not the shell's navigation: Settings' "Add,
 * find or remove workspaces" link. Settings closes and the page moves once its history entry
 * has gone (App.tsx, SettingsMount.tsx).
 */
const WORKSPACES_PAGE = "staple:open-workspaces-page";

export function openWorkspacesPage(): void {
  window.dispatchEvent(new CustomEvent(WORKSPACES_PAGE));
}

export function onOpenWorkspacesPage(handler: () => void): () => void {
  window.addEventListener(WORKSPACES_PAGE, handler);
  return () => window.removeEventListener(WORKSPACES_PAGE, handler);
}

/**
 * A share link pasted into the page: the join dialog (components/join/LinkJoinMount.tsx) opens on
 * it exactly as it does for `?join=<link>` in the address, preview first.
 */
const JOIN_LINK = "staple:open-join-link";

export function openJoinLink(link: string): void {
  window.dispatchEvent(new CustomEvent<string>(JOIN_LINK, { detail: link }));
}

export function onOpenJoinLink(handler: (link: string) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<string>).detail);
  window.addEventListener(JOIN_LINK, listener);
  return () => window.removeEventListener(JOIN_LINK, listener);
}

/**
 * The workspace on screen left this page's list, and the page moved to All workspaces
 * (App.tsx). The removal notice hears it to say "Showing All workspaces."
 */
const WORKSPACE_LEFT_SCREEN = "staple:workspace-left-screen";

export function announceWorkspaceLeftScreen(slug: string): void {
  window.dispatchEvent(new CustomEvent<string>(WORKSPACE_LEFT_SCREEN, { detail: slug }));
}

export function onWorkspaceLeftScreen(handler: (slug: string) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<string>).detail);
  window.addEventListener(WORKSPACE_LEFT_SCREEN, listener);
  return () => window.removeEventListener(WORKSPACE_LEFT_SCREEN, listener);
}

/** The palette's "Open All workspaces" on a page for one workspace: the door opens its popover. */
const ALL_WORKSPACES_DOOR = "staple:open-all-workspaces-door";

export function openAllWorkspacesDoor(): void {
  window.dispatchEvent(new CustomEvent(ALL_WORKSPACES_DOOR));
}

export function onOpenAllWorkspacesDoor(handler: () => void): () => void {
  window.addEventListener(ALL_WORKSPACES_DOOR, handler);
  return () => window.removeEventListener(ALL_WORKSPACES_DOOR, handler);
}

/**
 * Features on one of its lenses (Ideas, Roadmap, Timeline), asked for from outside the page: the
 * palette's "Features › Roadmap", the rail's "n more". The Features page on screen switches to it;
 * one that is not on screen opens on it from its remembered lens (`lib/features-lens.ts`).
 */
const PLAN_LENS = "staple:open-plan-lens";

export function requestPlanLens(lens: "ideas" | "horizons" | "timeline"): void {
  window.dispatchEvent(new CustomEvent(PLAN_LENS, { detail: lens }));
}

export function onPlanLensRequest(handler: (lens: "ideas" | "horizons" | "timeline") => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<"ideas" | "horizons" | "timeline">).detail);
  window.addEventListener(PLAN_LENS, listener);
  return () => window.removeEventListener(PLAN_LENS, listener);
}

export type RelateRequest = {
  workspace?: string;
  ref?: string;
  change?: { producer: string; type: "blocks" | "contract" | "may-affect" };
};
const RELATE = "staple:relate";
export function openRelate(request: RelateRequest = {}) {
  window.dispatchEvent(new CustomEvent(RELATE, { detail: request }));
}
export function onOpenRelate(handler: (request: RelateRequest) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<RelateRequest>).detail);
  window.addEventListener(RELATE, listener);
  return () => window.removeEventListener(RELATE, listener);
}

/** Open the source review ("See what changed", DESIGN-SPEC §4.10) over whatever page is showing. */
const SOURCE_REVIEW = "staple:open-source-review";
export type SourceReviewRequest = import("./session-url").ReviewRequest;
export function openSourceReview(request: SourceReviewRequest): void {
  window.dispatchEvent(new CustomEvent(SOURCE_REVIEW, { detail: request }));
}
export function onOpenSourceReview(handler: (request: SourceReviewRequest) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<SourceReviewRequest>).detail);
  window.addEventListener(SOURCE_REVIEW, listener);
  return () => window.removeEventListener(SOURCE_REVIEW, listener);
}

/**
 * The update dialog (`components/update/UpdateMount.tsx`), from the rail's row, the notices, the
 * recovery strip, Settings and the palette. Without a step it opens where the update is, and on
 * Settings when there is none. `consent` is the phone's "Check for updates?" sheet.
 */
const UPDATE = "staple:open-update";

export type UpdateStep = "whats-new" | "review" | "progress" | "consent";

export function openUpdate(step?: UpdateStep): void {
  window.dispatchEvent(new CustomEvent<UpdateStep | undefined>(UPDATE, { detail: step }));
}

export function onOpenUpdate(handler: (step: UpdateStep | undefined) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<UpdateStep | null>).detail ?? undefined);
  window.addEventListener(UPDATE, listener);
  return () => window.removeEventListener(UPDATE, listener);
}

/**
 * A ticket in its flow (`components/flows/FlowModalMount.tsx`), from its cue on a row or in its details:
 * the diagram with its trail on a desk, a sheet of its stages on a phone.
 */
const FLOW_MODAL = "staple:open-flow-modal";

export interface FlowModalRequest {
  workspace: string;
  issueRef: string;
}

export function openFlowModal(request: FlowModalRequest): void {
  window.dispatchEvent(new CustomEvent<FlowModalRequest>(FLOW_MODAL, { detail: request }));
}

export function onOpenFlowModal(handler: (request: FlowModalRequest) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<FlowModalRequest>).detail);
  window.addEventListener(FLOW_MODAL, listener);
  return () => window.removeEventListener(FLOW_MODAL, listener);
}
