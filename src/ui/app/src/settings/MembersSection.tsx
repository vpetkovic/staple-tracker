/**
 * SETTINGS → MEMBERS: the people who share this workspace, their devices, and the
 * requests waiting to join.
 *
 * Two components, the split `CloudSection` uses. `MembersPanel` is a pure function of state
 * and handlers, so the suite (which renders to a string) can pin what an owner sees and what
 * a member sees. `MembersSection` fetches and holds the state.
 *
 * Opening this section fetches from the service every time: it is a person's action, and the
 * list on the service is the authority. Every change here (approve, deny, rename, remove)
 * answers with the refreshed list, which the server has already written to the local cache
 * the rest of the page reads.
 *
 * Owner-only controls are not shown to a member. The service refuses them anyway, and when it
 * does, its sentence is shown as it came.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CircleCheck, Loader2, MoreHorizontal, Pencil, RefreshCw, Trash2, UserPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  approveJoinRequest,
  denyJoinRequest,
  fetchMembers,
  removeMember,
  renameMember,
  revokeMemberDevice,
} from "@/lib/api";
import { setPendingJoinRequests } from "@/lib/pending-requests";
import { currentWorkspace, useOptionalSession } from "@/lib/session";
import { openSettings } from "@/lib/shell-events";
import type { CloudJoinRequest, CloudMember, CloudMemberDevice, CloudMemberList, CloudMembersResponse } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./form/ConfirmDialog";
import { InviteBox } from "./InviteBox";
import { InlineError } from "./form/primitives";
import { CONTROL, Details, EmptyState, ICON_BUTTON, Notice, PageGroup, Row, Rows, TAP } from "./page/blocks";
import {
  approveChoices,
  deviceCount,
  mayRemoveDevice,
  mayRemoveMember,
  mayRename,
  memberInitials,
  memberLastSeen,
  orderMembers,
  relativeTime,
  removeConfirmMatches,
  selfOf,
  publishesPendingCount,
  requestsAfter,
} from "./members-settings";

/** What one pending request's card has chosen so far. */
export interface ApproveDraft {
  mode: "new" | "existing";
  name: string;
  memberId: string;
}

export interface MembersState {
  list: CloudMemberList | null;
  requests: CloudJoinRequest[];
  loading: boolean;
  /** The service's own sentence for the last refusal, or a load failure. */
  error: string | null;
  /** What is in flight, so its button reads busy and the rest wait. */
  busy: string | null;
  drafts: Record<string, ApproveDraft>;
  renaming: { memberId: string; name: string } | null;
  removing: { memberId: string; typed: string } | null;
  /** The last thing that worked, said once. */
  notice: string | null;
  /** False when this computer never connected the workspace: no members, nobody asked. */
  connected: boolean;
}

export const IDLE_MEMBERS: MembersState = {
  list: null,
  requests: [],
  loading: true,
  error: null,
  busy: null,
  drafts: {},
  renaming: null,
  removing: null,
  notice: null,
  connected: true,
};

export interface MembersActions {
  onDraft: (code: string, draft: ApproveDraft) => void;
  onApprove: (request: CloudJoinRequest) => void;
  onDeny: (request: CloudJoinRequest) => void;
  onRenameStart: (member: CloudMember) => void;
  onRenameDraft: (name: string) => void;
  onRenameSave: () => void;
  onRenameCancel: () => void;
  onRemoveAsk: (member: CloudMember) => void;
  onRemoveTyped: (typed: string) => void;
  onRemoveConfirm: () => void;
  onRemoveCancel: () => void;
  onRemoveDevice: (deviceId: string) => void;
  onReload: () => void;
}

/**
 * The default choice for a request: a new member for the owner, yourself for a member. A
 * request that came from a share link carries the name the link suggested, prefilled for the
 * owner to keep or change.
 */
export function defaultDraft(list: CloudMemberList, request?: Pick<CloudJoinRequest, "invitedAs">): ApproveDraft {
  const choices = approveChoices(list);
  const self = selfOf(list);
  return choices.canAdmitNew
    ? { mode: "new", name: request?.invitedAs?.trim() ?? "", memberId: self?.memberId ?? "" }
    : { mode: "existing", name: "", memberId: self?.memberId ?? "" };
}

/** Can this draft be approved as it stands? A new member needs a name. */
export function draftReady(draft: ApproveDraft): boolean {
  return draft.mode === "new" ? draft.name.trim().length > 0 : draft.memberId.length > 0;
}

function MemberChip({ name, removed }: { name: string; removed?: boolean }) {
  return (
    <span
      aria-hidden
      data-member-chip
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
        removed ? "bg-surface-sunken text-text-tertiary" : "bg-primary/15 text-primary",
      )}
    >
      {memberInitials(name)}
    </span>
  );
}

/**
 * A label that wraps its control and grows the tap like `TAP` does, with the control drawn
 * above that invisible area so a press on the field still lands in it.
 */
const FIELD_TAP = cn(TAP, "pointer-coarse:before:-inset-y-2 block [&>input]:relative [&>input]:z-[1] [&>select]:relative [&>select]:z-[1]");

/**
 * A button in a row: the desk's size at every width, the tap grown on touch. Two pixels more
 * than `TAP` on touch, because the list's border and hairlines take one from each side.
 */
const ROW_BUTTON = cn(CONTROL, TAP, "pointer-coarse:before:-inset-y-2");

/** The `⋯` button a row's menu hangs off. `offers` names what the menu holds, for a reader of the markup. */
function MoreButton({ label, offers, disabled, ...rest }: { label: string; offers: string; disabled?: boolean } & Record<`data-${string}`, string | undefined>) {
  return (
    <DropdownMenuTrigger asChild>
      <button type="button" aria-label={label} title={label} disabled={disabled} data-offers={offers} className={ICON_BUTTON} {...rest}>
        <MoreHorizontal aria-hidden className="size-4" />
      </button>
    </DropdownMenuTrigger>
  );
}

function RequestRow({
  request,
  list,
  draft,
  busy,
  now,
  actions,
  slug,
}: {
  request: CloudJoinRequest;
  list: CloudMemberList;
  draft: ApproveDraft;
  busy: string | null;
  now: number;
  actions: MembersActions;
  slug: string;
}) {
  const choices = approveChoices(list);
  const self = selfOf(list);
  const ownOnly = !choices.canAdmitNew;
  const id = `join-${request.code}`;
  const suggested = request.invitedAs?.trim();
  return (
    <Row
      data-join-request={request.code}
      title={suggested || (request.label ?? "A device")}
      secondary={
        <>
          {suggested ? `${request.label ?? "A device"} · ` : null}
          code{" "}
          <span data-join-request-code className="font-mono font-semibold tracking-wider text-foreground">
            {request.code}
          </span>{" "}
          · {relativeTime(request.createdAt, now)}
        </>
      }
      trailing={
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={ROW_BUTTON}
            disabled={busy !== null}
            onClick={() => actions.onDeny(request)}
            data-deny={request.code}
          >
            {busy === `deny:${request.code}` ? "Declining…" : "Decline"}
          </Button>
          <Button
            type="button"
            size="sm"
            className={ROW_BUTTON}
            disabled={busy !== null || !draftReady(draft)}
            onClick={() => actions.onApprove(request)}
            data-approve={request.code}
            data-approve-slug={slug}
          >
            {busy === `approve:${request.code}` ? "Approving…" : ownOnly ? "Approve as mine" : "Approve"}
          </Button>
        </>
      }
      below={
        <fieldset className="m-0 min-w-0 space-y-2 border-0 p-0 pointer-coarse:space-y-4" aria-label={`Who ${request.label ?? "this device"} belongs to`}>
          <p className="text-label text-text-tertiary">Check that this matches the code on their screen before you approve.</p>
          <div
            className={cn("flex flex-wrap items-center gap-x-2 gap-y-4 text-body", ownOnly && "text-text-tertiary")}
            data-approve-new
            data-disabled={ownOnly ? "" : undefined}
          >
            <label className={cn(FIELD_TAP, "flex min-h-8 items-center gap-2")}>
              <input
                type="radio"
                name={`${id}-mode`}
                checked={draft.mode === "new"}
                disabled={ownOnly}
                onChange={() => actions.onDraft(request.code, { ...draft, mode: "new" })}
              />
              New member
            </label>
            {ownOnly ? (
              <span className="text-label">owner only</span>
            ) : (
              <label className={cn(FIELD_TAP, "w-44 max-md:w-full")}>
                <Input
                  aria-label="New member's name"
                  placeholder="their name"
                  value={draft.name}
                  onChange={(event) => actions.onDraft(request.code, { ...draft, mode: "new", name: event.target.value })}
                  className={CONTROL}
                />
              </label>
            )}
          </div>
          {choices.existing.length > 0 ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-4 text-body" data-approve-existing>
              <label className={cn(FIELD_TAP, "flex min-h-8 items-center gap-2")}>
                <input
                  type="radio"
                  name={`${id}-mode`}
                  checked={draft.mode === "existing"}
                  onChange={() => actions.onDraft(request.code, { ...draft, mode: "existing" })}
                />
                {choices.existing.length === 1 ? (
                  <span>
                    {ownOnly ? "Add to:" : "Add to existing:"} {choices.existing[0]!.name}
                    {choices.existing[0]!.memberId === self?.memberId ? " (you)" : ""}
                  </span>
                ) : (
                  <span>Add to existing:</span>
                )}
              </label>
              {choices.existing.length > 1 ? (
                <label className={FIELD_TAP}>
                  <select
                    aria-label="Existing member"
                    value={draft.memberId}
                    onChange={(event) =>
                      actions.onDraft(request.code, { ...draft, mode: "existing", memberId: event.target.value })
                    }
                    className={cn(CONTROL, "rounded-md border bg-background px-2 focus-ring")}
                  >
                    {choices.existing.map((member) => (
                      <option key={member.memberId} value={member.memberId}>
                        {member.name}
                        {member.memberId === self?.memberId ? " (you)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}
          {ownOnly && choices.ownerName ? (
            <p className="text-label text-text-tertiary" data-owner-only-note>
              Only {choices.ownerName} can admit new people.
            </p>
          ) : null}
        </fieldset>
      }
    />
  );
}

function DeviceLine({
  device,
  member,
  list,
  state,
  now,
  actions,
}: {
  device: CloudMemberDevice;
  member: CloudMember;
  list: CloudMemberList;
  state: MembersState;
  now: number;
  actions: MembersActions;
}) {
  const removable = mayRemoveDevice(list, member, device.deviceId);
  const name = device.label ?? "unnamed device";
  return (
    <li data-device={device.deviceId} className={cn("flex min-h-8 items-center gap-2 text-label", device.revoked ? "text-text-tertiary" : "text-text-secondary")}>
      <span className="min-w-0 truncate">{name}</span>
      <span className="shrink-0 text-text-tertiary">
        ·{" "}
        {device.deviceId === list.self.deviceId
          ? "this device"
          : device.revoked
            ? "removed"
            : `last seen ${relativeTime(device.lastSeenAt, now)}`}
      </span>
      {removable ? (
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {state.busy === `device:${device.deviceId}` ? <Loader2 aria-label="Removing" className="size-3.5 animate-spin" /> : null}
          <DropdownMenu>
            <MoreButton label={`More for ${name}`} offers="remove" disabled={state.busy !== null} data-device-menu={device.deviceId} />
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onSelect={() => actions.onRemoveDevice(device.deviceId)} data-remove-device={device.deviceId}>
                <Trash2 aria-hidden />
                Remove this device
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      ) : null}
    </li>
  );
}

function MemberRow({
  member,
  list,
  state,
  now,
  actions,
}: {
  member: CloudMember;
  list: CloudMemberList;
  state: MembersState;
  now: number;
  actions: MembersActions;
}) {
  const isSelf = member.memberId === list.self.memberId;
  const renaming = state.renaming?.memberId === member.memberId ? state.renaming : null;
  const canRename = !renaming && mayRename(list, member);
  const canRemove = !renaming && mayRemoveMember(list, member);
  const active = member.devices.filter((device) => !device.revoked);
  const removed = member.devices.filter((device) => device.revoked);
  const lines = (devices: CloudMember["devices"]) =>
    devices.map((device) => <DeviceLine key={device.deviceId} device={device} member={member} list={list} state={state} now={now} actions={actions} />);
  return (
    <Row
      data-member={member.name}
      data-removed={member.removed ? "" : undefined}
      icon={<MemberChip name={member.name} removed={member.removed} />}
      title={<span className={cn(member.removed && "text-text-tertiary line-through")}>{member.name}</span>}
      aside={[member.isOwner ? "owner" : null, isSelf ? "you" : null, member.removed ? "removed" : null].filter(Boolean).join(" · ") || undefined}
      secondary={
        <span data-member-summary>
          {member.removed ? "No access" : `${deviceCount(member)} · last seen ${relativeTime(memberLastSeen(member), now)}`}
        </span>
      }
      trailing={
        canRename || canRemove ? (
          <DropdownMenu>
            <MoreButton
              label={`More for ${member.name}`}
              offers={[canRename ? "rename" : null, canRemove ? "remove" : null].filter(Boolean).join(" ")}
              data-member-menu={member.name}
            />
            <DropdownMenuContent align="end">
              {canRename ? (
                <DropdownMenuItem onSelect={() => actions.onRenameStart(member)} data-rename={member.name}>
                  <Pencil aria-hidden />
                  Rename
                </DropdownMenuItem>
              ) : null}
              {canRemove ? (
                <DropdownMenuItem variant="destructive" onSelect={() => actions.onRemoveAsk(member)} data-remove-member={member.name}>
                  <Trash2 aria-hidden />
                  Remove {member.name}…
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null
      }
      below={
        member.devices.length > 0 || renaming ? (
          <div className="space-y-1">
            {renaming ? (
              <form
                className="flex flex-wrap items-center gap-2 pb-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  actions.onRenameSave();
                }}
              >
                <label className={cn(FIELD_TAP, "block w-48 max-md:flex-1")}>
                  <Input
                    aria-label={`New name for ${member.name}`}
                    value={renaming.name}
                    onChange={(event) => actions.onRenameDraft(event.target.value)}
                    className={CONTROL}
                  />
                </label>
                <Button type="submit" size="sm" className={ROW_BUTTON} disabled={state.busy !== null || renaming.name.trim().length === 0}>
                  {state.busy === "rename" ? "Saving…" : "Save"}
                </Button>
                <Button type="button" variant="ghost" size="sm" className={ROW_BUTTON} onClick={actions.onRenameCancel}>
                  Cancel
                </Button>
              </form>
            ) : null}
            {active.length > 0 ? <ul className="m-0 list-none p-0 pt-1">{lines(active)}</ul> : null}
            {removed.length > 0 ? (
              <Details summary={`${removed.length} removed ${removed.length === 1 ? "device" : "devices"}`}>
                <ul className="m-0 list-none p-0">{lines(removed)}</ul>
              </Details>
            ) : null}
          </div>
        ) : undefined
      }
    />
  );
}

/** Three grey rows where the members will be, while the service answers. */
function SkeletonRows() {
  return (
    <Rows data-members-skeleton="">
      {[0, 1, 2].map((index) => (
        <li key={index} aria-hidden className="flex h-9 items-center gap-2.5 px-3">
          <span className="size-6 shrink-0 animate-pulse rounded-full bg-surface-sunken" />
          <span className="h-3 w-32 animate-pulse rounded bg-surface-sunken" />
          <span className="ml-auto h-3 w-20 animate-pulse rounded bg-surface-sunken" />
        </li>
      ))}
    </Rows>
  );
}

export function MembersPanel({
  state,
  actions,
  slug,
  now = Date.now(),
}: {
  state: MembersState;
  actions: MembersActions;
  slug: string;
  now?: number;
}) {
  // Whether the invite row is open: presentation only, the invite keeps its own state.
  const [inviting, setInviting] = useState(false);
  const { list } = state;

  if (!state.connected) {
    return (
      <div data-members-panel data-not-connected="">
        <EmptyState
          icon={Users}
          title="This workspace isn't shared yet"
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={ROW_BUTTON}
              onClick={() => openSettings({ section: "workspace-cloud", workspace: slug })}
              data-open-workspace-sync
            >
              Open this workspace's sync
            </Button>
          }
        >
          People appear here once this workspace syncs. Connect it, or open an invite link someone sent you.
        </EmptyState>
      </div>
    );
  }

  const reload = (
    <button type="button" aria-label="Refresh the member list" title="Refresh" onClick={actions.onReload} disabled={state.busy !== null} className={ICON_BUTTON} data-members-reload>
      <RefreshCw aria-hidden className={cn("size-3.5", state.loading && "animate-spin")} />
    </button>
  );
  const retry = (
    <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} onClick={actions.onReload} data-members-retry>
      Retry
    </Button>
  );

  if (list === null) {
    return (
      <div data-members-panel data-loading={state.loading ? "" : undefined} className="space-y-6">
        {state.loading ? (
          <PageGroup title="Members" hint={`Asking the sync service who is in ${slug}…`}>
            <SkeletonRows />
          </PageGroup>
        ) : (
          <Notice tone="danger" icon={AlertTriangle} action={retry}>
            {state.error ?? "The member list could not be read."}
          </Notice>
        )}
      </div>
    );
  }

  const ordered = orderMembers(list);
  const current = ordered.filter((member) => !member.removed);
  const removing = state.removing ? list.members.find((member) => member.memberId === state.removing!.memberId) ?? null : null;
  const people = `${current.length} ${current.length === 1 ? "person" : "people"}`;

  return (
    <div data-members-panel className="space-y-6">
      {state.notice ? (
        <Notice tone="ok" icon={CircleCheck} data-members-notice="">
          {state.notice}
        </Notice>
      ) : null}
      {state.error && removing === null ? (
        <Notice tone="danger" icon={AlertTriangle} action={retry}>
          {state.error}
        </Notice>
      ) : null}

      {state.requests.length > 0 ? (
        <PageGroup
          title="Waiting to join"
          hint={state.requests.length === 1 ? "1 request" : `${state.requests.length} requests`}
          data-join-requests=""
        >
          <Rows>
            {state.requests.map((request) => (
              <RequestRow
                key={request.code}
                request={request}
                list={list}
                draft={state.drafts[request.code] ?? defaultDraft(list, request)}
                busy={state.busy}
                now={now}
                actions={actions}
                slug={slug}
              />
            ))}
          </Rows>
        </PageGroup>
      ) : null}

      <PageGroup
        title="Members"
        hint={
          <span data-members-count={String(current.length)}>
            {people}
            {state.requests.length === 0 ? <span data-no-requests> · No one is waiting to join</span> : null}
          </span>
        }
        action={
          <span className="flex items-center gap-3">
            {reload}
            {/* Any member may invite: the link admits nobody until a member approves the code. */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={ROW_BUTTON}
              aria-expanded={inviting}
              onClick={() => setInviting((open) => !open)}
              data-invite-open
            >
              <UserPlus aria-hidden />
              Invite
            </Button>
          </span>
        }
      >
        <Rows>
          {inviting ? <InviteBox slug={slug} onClose={() => setInviting(false)} /> : null}
          {ordered.map((member) => (
            <MemberRow key={member.memberId} member={member} list={list} state={state} now={now} actions={actions} />
          ))}
        </Rows>
      </PageGroup>

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name} from ${slug}?` : ""}
        description={
          removing
            ? `Their ${deviceCount(removing)} stop${removing.devices.filter((d) => !d.revoked).length === 1 ? "s" : ""} syncing on the next request. ` +
              "Their local copy stays on their machine. Tasks assigned to them keep the name until you reassign them."
            : ""
        }
        confirmLabel={state.busy === "remove" ? "Removing…" : "Remove"}
        destructive
        busy={state.busy !== null || removing === null || !removeConfirmMatches(state.removing?.typed ?? "", removing.name)}
        onConfirm={actions.onRemoveConfirm}
        onCancel={actions.onRemoveCancel}
      >
        {removing ? (
          <div className="mt-3 space-y-1.5">
            <label htmlFor="remove-member-confirm" className="text-[12px] text-muted-foreground">
              Type <span className="font-medium text-foreground">{removing.name}</span> to confirm
            </label>
            <Input
              id="remove-member-confirm"
              data-remove-confirm
              autoComplete="off"
              value={state.removing?.typed ?? ""}
              onChange={(event) => actions.onRemoveTyped(event.target.value)}
            />
            {state.error ? <InlineError>{state.error}</InlineError> : null}
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}

/** The controller: fetch on open, run each action, keep the panel's state. */
export function MembersSection({ ws }: { ws?: string }) {
  const slug = ws ?? "";
  const [state, setState] = useState<MembersState>(IDLE_MEMBERS);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const session = useOptionalSession();
  const pageSlug = session ? currentWorkspace(session)?.slug : undefined;
  const apply = useCallback((answer: CloudMembersResponse, patch: Partial<MembersState> = {}, acted?: string) => {
    if (!alive.current) return;
    setState((current) => ({
      ...current,
      list: answer.members ?? current.list,
      requests: requestsAfter(current.requests, answer.requests, acted),
      connected: answer.connected !== false,
      loading: false,
      error: null,
      busy: null,
      ...patch,
    }));
    if (answer.requests && publishesPendingCount(slug, pageSlug)) setPendingJoinRequests(answer.requests.length);
  }, [slug, pageSlug]);

  const fail = useCallback((error: unknown) => {
    if (!alive.current) return;
    setState((current) => ({
      ...current,
      loading: false,
      busy: null,
      error: error instanceof Error ? error.message : String(error),
    }));
  }, []);

  const load = useCallback(() => {
    if (!slug) return;
    setState((current) => ({ ...current, loading: current.list === null, error: null }));
    fetchMembers({ slug }).then((answer) => apply(answer), fail);
  }, [slug, apply, fail]);

  // Opening the section is a person's action: always ask the service.
  useEffect(() => {
    setState(IDLE_MEMBERS);
    load();
  }, [load]);

  const run = (
    busy: string,
    work: () => Promise<CloudMembersResponse>,
    patch: (answer: CloudMembersResponse) => Partial<MembersState>,
    acted?: string,
  ) => {
    setState((current) => ({ ...current, busy, error: null, notice: null }));
    work().then((answer) => apply(answer, patch(answer), acted), fail);
  };

  const actions: MembersActions = {
    onDraft: (code, draft) => setState((current) => ({ ...current, drafts: { ...current.drafts, [code]: draft } })),
    onApprove: (request) => {
      const draft = state.drafts[request.code] ?? (state.list ? defaultDraft(state.list, request) : null);
      if (!draft) return;
      run(
        `approve:${request.code}`,
        () =>
          approveJoinRequest(
            draft.mode === "new"
              ? { slug, code: request.code, newMember: draft.name.trim() }
              : { slug, code: request.code, memberId: draft.memberId },
          ),
        (answer) => {
          const approved = (answer as { approved?: { member: { name: string } | null; newMember: boolean } }).approved;
          return {
            notice: approved?.newMember
              ? `Approved ${request.code}: ${approved.member?.name ?? "they"} joined as a new member.`
              : `Approved ${request.code}: the device was added to ${approved?.member?.name ?? "the member"}.`,
          };
        },
        request.code,
      );
    },
    onDeny: (request) =>
      run(
        `deny:${request.code}`,
        () => denyJoinRequest({ slug, code: request.code }),
        () => ({ notice: `Declined ${request.code}. Nothing is stored on that device.` }),
        request.code,
      ),
    onRenameStart: (member) => setState((current) => ({ ...current, renaming: { memberId: member.memberId, name: member.name } })),
    onRenameDraft: (name) => setState((current) => (current.renaming ? { ...current, renaming: { ...current.renaming, name } } : current)),
    onRenameSave: () => {
      const renaming = state.renaming;
      if (!renaming) return;
      run("rename", () => renameMember({ slug, memberId: renaming.memberId, name: renaming.name.trim() }), () => ({
        renaming: null,
        notice: `Renamed to ${renaming.name.trim()}.`,
      }));
    },
    onRenameCancel: () => setState((current) => ({ ...current, renaming: null })),
    onRemoveAsk: (member) => setState((current) => ({ ...current, removing: { memberId: member.memberId, typed: "" }, error: null })),
    onRemoveTyped: (typed) => setState((current) => (current.removing ? { ...current, removing: { ...current.removing, typed } } : current)),
    onRemoveConfirm: () => {
      const removing = state.removing;
      if (!removing) return;
      run("remove", () => removeMember({ slug, memberId: removing.memberId, confirm: removing.typed }), (answer) => ({
        removing: null,
        notice: `Removed ${(answer as { removed?: { name: string } }).removed?.name ?? "the member"}. Their devices lose access on their next request.`,
      }));
    },
    onRemoveCancel: () => setState((current) => ({ ...current, removing: null, error: null })),
    onRemoveDevice: (deviceId) =>
      run(`device:${deviceId}`, () => revokeMemberDevice({ slug, deviceId }), () => ({
        notice: "Device removed. It loses access on its next request.",
      })),
    onReload: load,
  };

  return <MembersPanel state={state} actions={actions} slug={slug} />;
}
