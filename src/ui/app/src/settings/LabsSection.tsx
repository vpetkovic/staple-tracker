/**
 * SETTINGS → LABS. Features a person can try before they are finished, in two groups whose
 * headings are their scope: "This computer" (stored in `config.json`, never synced) and
 * "Workspace" (stored in the workspace, synced to its devices and members), beside the same
 * picker the nav uses. With several workspaces the picker has one more option, first: All
 * workspaces, where each experiment is drawn once with a switch per workspace. The page never
 * asks "which workspace?".
 *
 * The server owns every value (`/api/labs`). A press flips the thumb at once and takes no second
 * press until the server answers; a refusal puts the thumb back with the store's sentence. A
 * press in a shared workspace asks first (SharedChangeConfirm). A change from the CLI, another
 * tab or a sync arrives within one poll, is applied in place, tints the row once and is said
 * once in the live region.
 *
 * Only a person reaches this page's writes: `POST /api/labs` carries the person's decision.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Archive, ArrowLeftRight, FlaskConical, GraduationCap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { postLabs } from "@/lib/api";
import { replaceUrl } from "@/lib/back-to-close";
import { describeRefusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { asksForWorkspace } from "@/lib/session-workspace";
import { settingValueIn, type WorkspaceSettingsEnvelope } from "@/lib/settings";
import { openSettings } from "@/lib/shell-events";
import type { LabFlagReport, LabsMembers, LabsReport, LabsWorkspaceReport, WorkspaceRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { LoadingState } from "@/views/ViewChrome";
import { EmptyState, Notice, PageGroup, Row, Rows, StateChip, TAP } from "./page/blocks";
import { readLabsRoute, withLabsScope } from "./settings-shell";
import { FlagRow, IDLE_PRESS, type PressState } from "./labs/FlagRow";
import { WorkspaceRows } from "./labs/WorkspaceRows";
import { SharedChangeConfirm } from "./labs/SharedChangeConfirm";
import { labsSnapshot, loadLabs, putLabs, queryKey, useLabsReport, type LabsQuery } from "./labs/labs-store";
import {
  acrossCount,
  asksFirst,
  changedElsewhere,
  computerHint,
  confirmCopy,
  dependentsOf,
  flagsByPlace,
  formerLine,
  formerSince,
  hasNoExperiments,
  isRemotePage,
  mergeReport,
  movedPlaces,
  orderWorkspaces,
  ownPlaces,
  placeKey,
  readerActor,
  recentFormer,
  refusalLine,
  workspaceFlagIds,
  workspaceHint,
} from "./labs/labs-model";

const ALL = "__all__";
/** How long a row changed from elsewhere wears the hover surface before it fades (240ms). */
const TINT_MS = 1200;

export interface LabsSectionProps {
  /** The page's own settings: the reader's name. */
  settings: WorkspaceSettingsEnvelope;
  /** The workspace Settings is pointed at (`settings-ws`), or "" when none is chosen. */
  target: string;
  /** The nav picker's own choose: changing either picker changes both. */
  chooseWorkspace?: (slug: string) => void;
}

/** The DOM id of a row, for the deep link and focus. */
export function labsRowId(flag: Pick<LabFlagReport, "id">): string {
  return `labs-flag-${flag.id}`;
}

interface ConfirmRequest {
  id: string;
  ws: string;
  value: boolean;
  /** The switch that asked: focus goes back to it when the dialog closes. */
  switchKey: string;
}

/** Focus a switch by its `data-labs-switch`, after the dialog that covered it has gone. */
function focusSwitch(key: string): void {
  setTimeout(() => document.querySelector<HTMLElement>(`[data-labs-switch="${CSS.escape(key)}"]`)?.focus(), 0);
}

export function LabsSection({ settings, target, chooseWorkspace }: LabsSectionProps) {
  const session = useSession();
  const multi = asksForWorkspace(session);
  const [route] = useState(() => (typeof window === "undefined" ? { all: false, flag: "" } : readLabsRoute(window.location.search)));
  /** All workspaces: asked for in the address, or nothing chosen in a window that serves several. */
  const [allChosen, setAllChosen] = useState(route.all);
  const all = multi && (allChosen || target === "");
  // The nav picker chose a workspace: both pickers now say it, so Labs leaves All workspaces.
  const chosen = useRef(target);
  useEffect(() => {
    if (chosen.current === target) return;
    chosen.current = target;
    if (!target) return;
    setAllChosen(false);
    if (readLabsRoute(window.location.search).all) replaceUrl(withLabsScope(window.location.href, { workspace: "" }));
  }, [target]);
  const workspace = multi ? target : (session.workspaces[0]?.slug ?? target);
  const query: LabsQuery = useMemo(() => (all ? { all: true } : { ws: workspace || undefined }), [all, workspace]);
  const { report, error } = useLabsReport(query, session.version, true);
  const me = readerActor(String(settingValueIn(settings, "machine.humanName")?.value ?? ""));
  const now = new Date();

  const [presses, setPresses] = useState<Record<string, PressState>>({});
  const pressOf = (key: string) => presses[key] ?? IDLE_PRESS;
  const setPress = useCallback((key: string, next: Partial<PressState> | null) => {
    setPresses((current) => {
      const merged = next === null ? IDLE_PRESS : { ...(current[key] ?? IDLE_PRESS), ...next };
      return { ...current, [key]: merged };
    });
  }, []);
  /**
   * Places this page wrote, and the value written, until a read shows it: a move to that value is
   * this page's own, never "changed elsewhere".
   */
  const own = useRef(new Map<string, boolean>());
  const [announcement, setAnnouncement] = useState("");

  // A poll moved a value this page did not write: say so in place, and once aloud.
  const previous = useRef<{ key: string; report: LabsReport } | null>(null);
  const scopeKey = queryKey(query);
  useEffect(() => {
    if (!report) return;
    // Only two reads of the same place compare: another scope is another set of rows.
    const before = previous.current?.key === scopeKey ? previous.current.report : null;
    previous.current = { key: scopeKey, report };
    const places = flagsByPlace(report);
    const moved = movedPlaces(before, report, ownPlaces(own.current.keys(), places));
    for (const [key, value] of own.current) if (places.get(key)?.flag.effective === value) own.current.delete(key);
    if (moved.length === 0) return;
    const said: string[] = [];
    for (const key of moved) {
      const place = places.get(key);
      if (!place) continue;
      const words = changedElsewhere(place.flag, me, place.ws);
      setPress(key, { changed: words.line, tint: true, error: null });
      said.push(words.announce);
    }
    setAnnouncement(said.join(" "));
    const timer = setTimeout(() => {
      for (const key of moved) setPress(key, { tint: false });
    }, TINT_MS);
    return () => clearTimeout(timer);
  }, [report, scopeKey, me, setPress]);

  // `?labs-flag=<id>`: scroll to that row, its Details open, focus on its switch. Once.
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || !report || !route.flag) return;
    linked.current = true;
    const row = document.getElementById(labsRowId({ id: route.flag }));
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    (row.querySelector<HTMLElement>('[role="switch"]') ?? row.querySelector<HTMLElement>("summary"))?.focus({ preventScroll: true });
  }, [report, route.flag]);

  const write = useCallback(
    async (flag: LabFlagReport, ws: string | null, value: boolean): Promise<boolean> => {
      const key = placeKey(flag, ws);
      setPress(key, { pending: value, error: null, changed: null, tint: false });
      own.current.set(key, value);
      try {
        // A computer experiment names no workspace of its own; the answer is about the one shown.
        const answer = await postLabs({ op: "set", id: flag.id, value, ...(ws ?? query.ws ? { ws: ws ?? query.ws } : {}), ...(all ? { all: true } : {}) });
        putLabs(query, mergeReport(labsSnapshot(query).report, answer));
        setPress(key, { pending: null });
        // Gates elsewhere on the page (the rail, the bootstrap's labs map) read again.
        session.refresh();
        return true;
      } catch (caught) {
        own.current.delete(key);
        setPress(key, { pending: null, error: refusalLine(value, describeRefusal(caught).message) });
        return false;
      }
    },
    [all, query, session, setPress],
  );

  const resolve = useCallback(
    async (flag: LabFlagReport, ws: string, take: "local" | "remote") => {
      const key = placeKey(flag, ws);
      setPress(key, { error: null, changed: null });
      own.current.set(key, take === "local" ? flag.conflict?.local === true : flag.conflict?.remote === true);
      try {
        const answer = await postLabs({ op: "resolve", id: flag.id, take, ws, ...(all ? { all: true } : {}) });
        putLabs(query, mergeReport(labsSnapshot(query).report, answer));
        session.refresh();
      } catch (caught) {
        own.current.delete(key);
        setPress(key, { error: describeRefusal(caught).message });
      }
    },
    [all, query, session, setPress],
  );

  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const press = (flag: LabFlagReport, ws: string | null, members: LabsMembers | null, value: boolean) => {
    if (pressOf(placeKey(flag, ws)).pending !== null) return;
    // The press clears the line a change from elsewhere left.
    setPress(placeKey(flag, ws), { changed: null });
    if (ws && asksFirst(flag, members)) {
      setConfirm({ id: flag.id, ws, value, switchKey: all ? `${flag.id}:${ws}` : flag.id });
      return;
    }
    void write(flag, ws, value);
  };

  /** Re-point the Workspace group: a workspace through the nav's own picker, or All workspaces. */
  const choose = (value: string) => {
    if (value === ALL) {
      setAllChosen(true);
      replaceUrl(withLabsScope(window.location.href, { all: true }));
      return;
    }
    setAllChosen(false);
    replaceUrl(withLabsScope(window.location.href, { workspace: "" }));
    if (value !== target) chooseWorkspace?.(value);
  };

  if (error && !report) {
    return (
      <Notice tone="danger" icon={AlertTriangle} action={<Button type="button" variant="outline" size="sm" className={cn("h-7 min-h-0", TAP)} onClick={() => loadLabs(query, session.version, true)}>Retry</Button>}>
        <span className="font-medium">Labs couldn't be loaded.</span> {error.message}
      </Notice>
    );
  }
  if (!report) return <LoadingState rows={4} />;

  const empty = hasNoExperiments(report);
  const remote = typeof window !== "undefined" && isRemotePage(window.location.hostname);
  const wsReport = all ? null : (report.workspaces.find((entry) => entry.slug === workspace) ?? report.workspaces[0] ?? null);
  const former = recentFormer(report.noLongerExperiments, report.release);
  const since = formerSince(report.release);
  const confirmPlace = confirm ? report.workspaces.find((entry) => entry.slug === confirm.ws) : null;
  const confirmFlag = confirm ? confirmPlace?.flags.find((flag) => flag.id === confirm.id) : null;
  const copy =
    confirm && confirmPlace && confirmFlag
      ? confirmCopy({ flag: confirmFlag, value: confirm.value, ws: confirm.ws, members: confirmPlace.members, dependents: dependentsOf(confirm.id, confirmPlace.flags), me, now })
      : null;

  return (
    <div data-labs-section className="@container space-y-6">
      {/* Always rendered, so a change from elsewhere is said the first time. */}
      <p data-labs-live aria-live="polite" role="status" className="sr-only">
        {announcement}
      </p>

      {empty ? (
        <EmptyState data-labs-empty="" icon={FlaskConical} title="No experiments in this version">
          When Staple has a feature to try before it is finished, it shows up here. Nothing on this page is needed for everyday work.
        </EmptyState>
      ) : (
        <>
          {report.computer.flags.length > 0 ? (
            <PageGroup data-labs-group="computer" title="This computer" hint={computerHint(remote, report.computer.name)}>
              <Rows>
                {report.computer.flags.map((flag) => (
                  <FlagRow
                    key={flag.id}
                    rowId={labsRowId(flag)}
                    flag={flag}
                    siblings={report.computer.flags}
                    ws={null}
                    me={me}
                    now={now}
                    press={pressOf(placeKey(flag, null))}
                    onPress={(value) => press(flag, null, null, value)}
                    onResolve={() => {}}
                    workspaces={session.workspaces}
                    defaultOpen={route.flag === flag.id}
                  />
                ))}
              </Rows>
            </PageGroup>
          ) : null}

          {workspaceFlagIds(report).length > 0 ? (
            <WorkspaceGroup
              multi={multi}
              all={all}
              workspace={wsReport?.slug ?? workspace}
              members={wsReport?.members ?? null}
              workspaces={session.workspaces}
              onChoose={choose}
            >
              {all ? (
                <Rows>
                  {workspaceFlagIds(report).map((id) => {
                    const places = orderWorkspaces(report.workspaces, session.workspaces, session.ws)
                      .map((entry) => ({ workspace: entry, flag: entry.flags.find((flag) => flag.id === id) }))
                      .filter((place): place is { workspace: LabsWorkspaceReport; flag: LabFlagReport } => place.flag !== undefined);
                    const first = places[0];
                    if (!first) return null;
                    return (
                      <FlagRow
                        key={id}
                        rowId={labsRowId(first.flag)}
                        flag={first.flag}
                        siblings={first.workspace.flags}
                        ws={null}
                        me={me}
                        now={now}
                        onPress={() => {}}
                        onResolve={() => {}}
                        workspaces={session.workspaces}
                        defaultOpen={route.flag === id}
                        across={{
                          count: acrossCount(id, report.workspaces),
                          rows: (
                            <WorkspaceRows
                              title={first.flag.title}
                              places={places}
                              current={session.ws}
                              me={me}
                              now={now}
                              pressOf={(ws) => pressOf(placeKey(first.flag, ws))}
                              onPress={(ws, value) => {
                                const place = places.find((entry) => entry.workspace.slug === ws)!;
                                press(place.flag, ws, place.workspace.members, value);
                              }}
                              onResolve={(ws, take) => {
                                const place = places.find((entry) => entry.workspace.slug === ws)!;
                                void resolve(place.flag, ws, take);
                              }}
                            />
                          ),
                        }}
                      />
                    );
                  })}
                </Rows>
              ) : wsReport ? (
                <Rows>
                  {wsReport.flags.map((flag) => (
                    <FlagRow
                      key={flag.id}
                      rowId={labsRowId(flag)}
                      flag={flag}
                      siblings={wsReport.flags}
                      ws={wsReport.slug}
                      me={me}
                      now={now}
                      press={pressOf(placeKey(flag, wsReport.slug))}
                      onPress={(value) => press(flag, wsReport.slug, wsReport.members, value)}
                      onResolve={(take) => void resolve(flag, wsReport.slug, take)}
                      workspaces={session.workspaces}
                      defaultOpen={route.flag === flag.id}
                    />
                  ))}
                </Rows>
              ) : null}
            </WorkspaceGroup>
          ) : null}

          <p data-labs-closing className="max-w-readable text-label text-text-tertiary">
            Only a person can turn an experiment on or off, here or with <code className="font-mono">staple labs on|off --person</code>. Agents can
            see which ones are on.
          </p>
        </>
      )}

      {former.length > 0 ? (
        <PageGroup data-labs-group="former" title="No longer experiments" hint={since ? `Since v${since}` : undefined}>
          <Rows>
            {former.map((entry) => (
              <Row
                key={entry.id}
                data-labs-former={entry.id}
                icon={entry.outcome === "graduated" ? <GraduationCap /> : <Archive />}
                title={entry.title ?? <span className="font-mono">{entry.id}</span>}
                secondary={formerLine(entry)}
                trailing={<StateChip>{entry.outcome === "graduated" ? "Graduated" : "Removed"}</StateChip>}
              />
            ))}
          </Rows>
        </PageGroup>
      ) : null}

      <SharedChangeConfirm
        open={copy !== null}
        copy={copy}
        names={confirmPlace?.members.names ?? []}
        busy={confirmBusy}
        onCancel={() => {
          if (confirmBusy || !confirm) return;
          setConfirm(null);
          focusSwitch(confirm.switchKey);
        }}
        onConfirm={() => {
          if (!confirm || !confirmFlag) return;
          setConfirmBusy(true);
          const asked = confirm;
          void write(confirmFlag, asked.ws, asked.value).finally(() => {
            setConfirmBusy(false);
            setConfirm(null);
            focusSwitch(asked.switchKey);
          });
        }}
      />
    </div>
  );
}

/**
 * The Workspace group's heading: its title, the picker (several workspaces) or the workspace's
 * name (one), the hint that says what a change reaches, and the shared badge at the right. Under
 * 34rem the picker takes the row, the hint takes its own line and names the count, and the badge
 * is not drawn.
 */
function WorkspaceGroup({
  multi,
  all,
  workspace,
  members,
  workspaces,
  onChoose,
  children,
}: {
  multi: boolean;
  all: boolean;
  workspace: string;
  members: LabsMembers | null;
  workspaces: readonly WorkspaceRef[];
  onChoose: (value: string) => void;
  children: React.ReactNode;
}) {
  const lens = all ? null : members;
  const shared = lens?.shared === true;
  const picker = multi ? (
    <Select value={all ? ALL : workspace || undefined} onValueChange={onChoose}>
      <SelectTrigger
        data-labs-picker
        aria-label="Workspace these experiments change"
        className={cn("h-7 min-h-0 w-44 gap-1 px-2 text-body text-foreground md:text-body data-[size=default]:h-7 @max-[34rem]:w-auto @max-[34rem]:flex-1", TAP)}
      >
        <SelectValue placeholder="Choose…" />
      </SelectTrigger>
      <SelectContent position="popper" align="start">
        <SelectItem value={ALL} className="min-h-8">
          All workspaces
        </SelectItem>
        {workspaces.map((entry) => (
          <SelectItem key={entry.slug} value={entry.slug} className="min-h-8">
            {entry.slug}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : null;
  return (
    <PageGroup
      data-labs-group="workspace"
      title={
        multi ? (
          "Workspace"
        ) : (
          <>
            Workspace <span className="font-normal text-text-secondary">{workspace}</span>
          </>
        )
      }
      hint={
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @max-[34rem]:w-full">
          {picker}
          <span data-labs-ws-hint className={cn(shared && "@max-[34rem]:hidden")}>
            {workspaceHint(lens)}
          </span>
          {shared && lens ? (
            <span data-labs-ws-hint-narrow className="basis-full @min-[34rem]:hidden">
              {workspaceHint(lens, true)}
            </span>
          ) : null}
        </span>
      }
      action={shared && lens ? <SharedBadgeButton workspace={workspace} members={lens} /> : undefined}
    >
      {children}
    </PageGroup>
  );
}

/** "Shared · 3 members" and the member discs, without the sync dot. Opens Members. */
function SharedBadgeButton({ workspace, members }: { workspace: string; members: LabsMembers }) {
  return (
    <button
      type="button"
      data-labs-shared-badge
      title={`Members of ${workspace}`}
      onClick={() => openSettings({ section: "members", workspace })}
      className={cn(
        "inline-flex h-6 min-h-0 items-center gap-1.5 rounded-full border px-2 text-label text-text-secondary hover:bg-surface-hover hover:text-foreground focus-ring @max-[34rem]:hidden",
        TAP,
      )}
    >
      <ArrowLeftRight aria-hidden className="size-3.5" />
      Shared · {members.count} members
      <span aria-hidden className="inline-flex -space-x-1">
        {members.names.slice(0, 3).map((name) => (
          <span key={name} className="flex size-[18px] items-center justify-center rounded-full border border-card bg-surface-selected text-[9px] font-semibold text-foreground uppercase">
            {name.slice(0, 1)}
          </span>
        ))}
      </span>
    </button>
  );
}
