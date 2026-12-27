/**
 * THE PHONE'S NAVIGATION: a bottom tab bar of five (Inbox, Tasks, Plan, Milestones, More) and
 * the More sheet, which is the rest of the desk's rail. A phone has no rail and no drawer:
 * these two are its one menu.
 *
 * Why a tab bar: a phone's bottom edge is where the thumb already is, and a tab bar keeps the
 * top destinations one tap away and always visible, and says where you are without reading a
 * header. It is the pattern both iOS (UITabBar) and Android (Material navigation bar) teach
 * for this job, and both cap it at five: past five, each tab is too narrow to name and to hit.
 *
 * Why these four (`phoneTabs` in top-nav-model.ts): Inbox, then the first three pages of the one
 * order the rail reads (`navOrder` in lib/session.ts), so the phone and the desk lead with the same
 * work. Each tab wears the mark its view has.
 *
 * The fifth tab is More, a sheet in the rail's order: the features in progress (unified workflow);
 * the scope's pages that are not tabs (Graph, Autopilot with how many groups are live, Queue,
 * Flows); its projects (each narrows Tasks to itself, each with its settings, then New project);
 * and This computer (an update while there is one, Usage, Integrations, Analytics, Settings, Dark
 * mode). More wears a dot while a row in it needs a person, which a live run does not, and is drawn
 * as current while one of its views is on screen. The sheet closes before any dialog it opens, so a
 * dialog never stacks on it.
 *
 * The bar sits on the home-indicator safe area and never covers content: it is a flex item
 * below `<main>`, not an overlay, so every view's own scroll container ends above it.
 */
import { Cog, FolderKanban, Moon, MoreHorizontal, Plug, Plus, Settings, Sun } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useInboxBadge } from "@/lib/attention";
import { useBackToClose } from "@/lib/back-to-close";
import { usePendingJoinRequests } from "@/lib/pending-requests";
import { autopilotStatus, liveScopes, type AutopilotStatus } from "@/lib/nav-status";
import { useQueueStatus } from "@/lib/queue-status";
import { useRuns } from "@/lib/runs";
import { useConnection } from "@/lib/useStaple";
import { useFlowsAttention } from "@/lib/flows-waiting";
import { isAllWorkspaces, machineName, navigateTo, useSessionNav, type ViewName } from "@/lib/session";
import { SHEET_FEATURE_LIMIT, useStartedFeatures, type RailFeature } from "@/lib/started-features";
import { navOwnerOf, viewLabelFor } from "@/lib/unified-views";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useLabs } from "@/lib/labs";
import { useTheme } from "@/lib/theme";
import { openProjectDialog, openSettings, openUpdate } from "@/lib/shell-events";
import { cn } from "@/lib/utils";
import { BottomSheet } from "./BottomSheet";
import { projectCaption, viewIcon } from "./nav-model";
import { AccentDot, AttentionMark, AutopilotLiveMark, countBadgeClass, FlowsWaitingMark, FORCED_CURRENT_CLASS, MARK_CLASS, STALE_MARKS_CLASS, PendingMark, QueueReadyMark, useFocusOnClose, useIntegrationsAttention, useScopeProjects, useWorkspaceAttention, WorkspaceAttentionMark } from "./nav-shared";
import { openRecordPage, recordPageView, useRecordPage } from "@/lib/record-page";
import { UpdateAnnouncer, UpdateRowContent } from "@/components/update/UpdateRailRow";
import { WrappedSheetRow } from "@/components/wrapped/WrappedCue";
import { useUpdateState } from "@/lib/update";
import { railRow } from "@/lib/update-text";
import { autopilotTabLabel, inboxTabLabel, moreIsCurrent, moreSheetViews, phoneTabs, tabBadgeText } from "./top-nav-model";

const TAB_CLASS = cn(
  "flex min-h-[3.25rem] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 pt-1.5 pb-1 outline-none",
  "focus-ring-inset focus-visible:bg-surface-hover active:bg-surface-hover",
  "text-text-tertiary aria-[current]:text-foreground",
);

/** One tab: the icon in its pill (filled when current), a mark at the icon's top right, the name under it. */
function Tab({
  id,
  label,
  name,
  icon,
  current,
  mark,
  onClick,
  popup,
}: {
  id: string;
  label: string;
  name: string;
  icon: ReactNode;
  current: boolean;
  mark?: ReactNode;
  onClick: () => void;
  popup?: { expanded: boolean };
}) {
  return (
    <button
      type="button"
      data-view-tab={id}
      aria-current={current ? "page" : undefined}
      aria-label={label}
      aria-haspopup={popup ? "dialog" : undefined}
      aria-expanded={popup ? popup.expanded : undefined}
      onClick={onClick}
      className={TAB_CLASS}
    >
      <span
        aria-hidden
        className={cn(
          "relative flex h-7 w-12 items-center justify-center rounded-full transition-colors",
          // Forced colours replace the fill: the current tab's pill is outlined in Highlight instead.
          current && "bg-surface-selected forced-colors:outline-2 forced-colors:outline-[Highlight] forced-colors:-outline-offset-2",
        )}
      >
        {icon}
        {mark}
      </span>
      <span className={cn("max-w-full truncate text-[10.5px] leading-tight", current && "font-semibold")}>{name}</span>
    </button>
  );
}

/** The dot a tab's icon wears at its top right: a run is live, a ticket waits on a person. */
function TabDot({ color, ...rest }: { color: string } & Record<`data-${string}`, string | boolean>) {
  return <span data-nav-mark className="absolute top-0.5 left-[1.875rem] size-2 rounded-full ring-2 ring-card forced-color-adjust-none" style={{ backgroundColor: color }} {...rest} />;
}

/**
 * The bar, from what it is given — presentational, so a test renders it to markup. `waiting`
 * is the Inbox badge's count in the page's scope, `live` how many scopes agents work (the
 * rail's "n live"), `liveTone` their dot's tone and `flows` what waits on a person in Flows.
 */
export function ViewTabs({
  view,
  waiting,
  fresh = false,
  stale = false,
  live,
  liveTone,
  flows = null,
  moreOpen,
  onSelect,
  onMore,
  moreMarked = false,
  hidden,
  unified = false,
}: {
  view: ViewName;
  waiting: number;
  /** Some of what waits is new to this browser: the badge takes the accent. */
  fresh?: boolean;
  /** The server is not answering: the badge and the dot are the last ones heard, and dim. */
  stale?: boolean;
  live: number;
  liveTone: "ok" | "tight" | null;
  /** "1 needs you", or null while no ticket in Flows waits on a person. */
  flows?: string | null;
  moreOpen: boolean;
  onSelect: (view: ViewName) => void;
  onMore: () => void;
  /** Some row inside More wears a mark, so its tab wears a dot: a phone sees that something waits there. */
  moreMarked?: boolean;
  /** Views not offered in this scope (`lib/labs.ts`): never a tab. */
  hidden?: ReadonlySet<ViewName>;
  /** The unified workflow is on: Plan is Features, and the Graph lens of Tasks is the Tasks tab. */
  unified?: boolean;
}) {
  const badge = tabBadgeText(waiting);
  const tabs = phoneTabs(hidden, unified);
  const more = moreIsCurrent(view, tabs, unified);
  return (
    <nav
      aria-label="Views"
      data-view-tabs
      data-stale={stale ? "" : undefined}
      className={cn(STALE_MARKS_CLASS, "flex shrink-0 border-t bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur supports-[backdrop-filter]:bg-card/85")}
    >
      {tabs.map((tab) => {
        const Icon = viewIcon(tab, unified);
        const current = navOwnerOf(view, unified) === tab;
        let mark: ReactNode = null;
        const name = viewLabelFor(tab, unified);
        let label = name;
        if (tab === "attention") {
          label = inboxTabLabel(waiting);
          mark = badge ? (
            <span
              data-view-tab-badge
              data-nav-mark
              className={cn("absolute -top-0.5 left-[1.6875rem]", countBadgeClass(fresh, "card"))}
            >
              {badge}
            </span>
          ) : null;
        } else if (tab === "autopilot") {
          label = autopilotTabLabel(live);
          mark = liveTone ? <TabDot color={`var(--plain-${liveTone}-fg)`} data-view-tab-live={liveTone} /> : null;
        } else if (tab === "flows" && flows !== null) {
          label = `${name}, ${flows}`;
          mark = <TabDot color="var(--status-task-in_review)" data-view-tab-flows />;
        }
        return (
          <Tab
            key={tab}
            id={tab}
            label={label}
            name={name}
            icon={<Icon className="size-[1.2rem]" strokeWidth={current ? 2.25 : 1.75} />}
            current={current}
            mark={mark}
            onClick={() => onSelect(tab)}
          />
        );
      })}
      <Tab
        id="more"
        label={moreMarked ? "More, something needs a look" : "More"}
        name="More"
        icon={<MoreHorizontal className="size-[1.2rem]" strokeWidth={more ? 2.25 : 1.75} />}
        current={more}
        mark={moreMarked ? <AccentDot data-more-mark="" data-nav-mark="" className="absolute top-0.5 left-[1.875rem] size-2 ring-2 ring-card" /> : null}
        onClick={onMore}
        popup={{ expanded: moreOpen }}
      />
    </nav>
  );
}

/** One 48px sheet row's look; the current one is filled. */
const SHEET_ROW_CLASS = cn(
  "flex h-12 w-full min-w-0 items-center gap-3 rounded-lg px-3 text-left text-[15px] text-foreground focus-ring-inset",
  "hover:bg-surface-hover active:bg-surface-hover aria-[current]:bg-surface-selected aria-[current]:font-medium",
  "[&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-text-tertiary aria-[current]:[&_svg]:text-foreground",
  FORCED_CURRENT_CLASS,
);

/** A labelled group of the sheet. */
function SheetSection({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`more-${id}`} data-more-section={id}>
      <h3 id={`more-${id}`} className="m-0 px-3 pt-3 pb-1 text-label font-normal text-text-tertiary">
        {label}
      </h3>
      <ul role="list" className="flex flex-col">
        {children}
      </ul>
    </section>
  );
}

function ViewRow({ entry, view, onChoose, unified = false }: { entry: ViewName; view: ViewName; onChoose: (view: ViewName) => void; unified?: boolean }) {
  const Icon = viewIcon(entry, unified);
  return (
    <li>
      <button
        type="button"
        data-more-view={entry}
        aria-current={navOwnerOf(view, unified) === entry ? "page" : undefined}
        onClick={() => onChoose(entry)}
        className={SHEET_ROW_CLASS}
      >
        <Icon aria-hidden />
        <span className="truncate">{viewLabelFor(entry, unified)}</span>
        {entry === "autopilot" ? <AutopilotSheetMark /> : null}
        {entry === "queue" ? <QueueSheetMark /> : null}
        {entry === "workspaces" ? <WorkspacesSheetMark /> : null}
        {entry === "flows" ? <FlowsWaitingMark /> : null}
      </button>
    </li>
  );
}

/** Autopilot's mark in the sheet, as on the rail: the runs' state dot and "n live". */
function AutopilotSheetMark() {
  return <AutopilotLiveMark status={useAutopilotStatus()} />;
}

/** Queue's mark in the sheet, as on the rail. */
function QueueSheetMark() {
  return <QueueReadyMark status={useQueueStatus()} />;
}

/** What the live runs come to, from the page's read. */
function useAutopilotStatus(): AutopilotStatus {
  const { live, groups } = useRuns();
  return autopilotStatus(liveScopes(live, groups, { allWorkspaces: isAllWorkspaces(useSessionNav()) }));
}

/** Workspaces' mark in the sheet, as on the rail: the amber dot and how many need attention. */
function WorkspacesSheetMark() {
  return <WorkspaceAttentionMark attention={useWorkspaceAttention()} />;
}

/**
 * The sheet's first rows: the scope's pages that are not on the bar, with no label. While the unified
 * workflow is on, the features in progress lead them under their own label when Features is a tab,
 * and are listed under its row when it is not.
 */
export function MoreSheetRows({
  view,
  hidden,
  onChoose,
  unified = null,
  features = [],
  onOpenFeature,
}: {
  view: ViewName;
  /** Views not offered in this scope: behind a Labs experiment that is off everywhere in it. */
  hidden?: ReadonlySet<ViewName>;
  onChoose: (view: ViewName) => void;
  /** The unified workflow is on, and whether the page is on All workspaces. */
  unified?: { allWorkspaces: boolean } | null;
  /** The features in progress, while the unified workflow is on. */
  features?: readonly RailFeature[];
  onOpenFeature?: (feature: RailFeature) => void;
}) {
  const { views } = moreSheetViews(hidden, unified !== null);
  const featureRows =
    unified === null
      ? []
      : features
          .slice(0, SHEET_FEATURE_LIMIT)
          .map((feature) => <FeatureSheetRow key={`${feature.workspace}/${feature.ref}`} feature={feature} showWorkspace={unified.allWorkspaces} onOpen={onOpenFeature} />);
  return (
    <>
      {featureRows.length > 0 && phoneTabs(hidden, true).includes("plan") ? (
        <SheetSection id="features" label="Features in progress">
          {featureRows}
        </SheetSection>
      ) : null}
      <ul role="list" data-more-views className="flex flex-col">
        {views.map((entry) =>
          entry === "plan" && featureRows.length > 0 ? (
            <li key={entry}>
              <ul role="list" className="flex flex-col">
                <ViewRow entry={entry} view={view} onChoose={onChoose} unified />
                {featureRows}
              </ul>
            </li>
          ) : (
            <ViewRow key={entry} entry={entry} view={view} onChoose={onChoose} unified={unified !== null} />
          ),
        )}
      </ul>
    </>
  );
}

/** A feature in progress in the More sheet: an indented 44px row, its whole title (cut with an ellipsis where the row ends), its workspace on All workspaces, and the percent done. */
function FeatureSheetRow({ feature, showWorkspace, onOpen }: { feature: RailFeature; showWorkspace: boolean; onOpen?: (feature: RailFeature) => void }) {
  return (
    <li>
      <button
        type="button"
        data-more-feature={feature.ref}
        title={feature.title}
        aria-label={[feature.title, `${feature.percent}% done`, showWorkspace ? feature.workspace : null].filter(Boolean).join(", ")}
        onClick={() => onOpen?.(feature)}
        className={cn(SHEET_ROW_CLASS, "h-11 pl-11 text-body")}
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full forced-color-adjust-none" style={{ backgroundColor: "var(--status-task-in_progress)" }} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{feature.title}</span>
          {showWorkspace ? <span className="truncate text-label font-normal text-text-tertiary">{feature.workspace}</span> : null}
        </span>
        <span aria-hidden className={MARK_CLASS}>
          {feature.percent}%
        </span>
      </button>
    </li>
  );
}

/** The scope's projects: tap one to narrow Tasks to it, its gear for its settings, then New project. */
function MoreSheetProjects({ onClose, onCloseThen }: { onClose: () => void; onCloseThen: (open: () => void) => void }) {
  const session = useSessionNav();
  const projects = useScopeProjects();
  return (
    <SheetSection id="projects" label="Projects">
      {projects.rows.map((row) => {
        const { project } = row;
        const caption = projectCaption(row.workspace, projects.workspaces);
        const open = projects.openCounts.get(project.id) ?? 0;
        return (
          <li key={`${row.workspace}/${project.id}`} className="flex items-center gap-1">
            <button
              type="button"
              data-more-project={project.id}
              aria-current={projects.activeId === project.id ? "true" : undefined}
              title={caption ? `${project.name} · ${row.workspace}` : project.name}
              onClick={() => {
                onClose();
                session.focusProject(project.id);
              }}
              className={SHEET_ROW_CLASS}
            >
              <FolderKanban aria-hidden />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{project.name}</span>
                {caption ? <span className="truncate text-label font-normal text-text-tertiary">{caption}</span> : null}
              </span>
              <span aria-label={`${open} open`} className={MARK_CLASS}>
                {open}
              </span>
            </button>
            <button
              type="button"
              aria-label={`Project settings: ${project.name}`}
              data-more-project-settings={project.id}
              onClick={() => onCloseThen(() => openProjectDialog({ mode: "edit", row }))}
              className="flex size-11 shrink-0 items-center justify-center rounded-lg text-text-tertiary hover:bg-surface-hover hover:text-foreground focus-ring-inset"
            >
              <Cog aria-hidden className="size-5" />
            </button>
          </li>
        );
      })}
      <li>
        <button
          type="button"
          data-more-new-project
          onClick={() => onCloseThen(() => openProjectDialog({ mode: "create", workspace: session.ws || undefined }))}
          className={SHEET_ROW_CLASS}
        >
          <Plus aria-hidden />
          <span className="truncate">New project</span>
        </button>
      </li>
    </SheetSection>
  );
}

/** The update's row, first under This computer while there is one: the rail's words at the sheet's size. */
function UpdateSheetRow({ onCloseThen }: { onCloseThen: (open: () => void) => void }) {
  const row = railRow(useUpdateState());
  if (!row) return null;
  return (
    <li>
      <button
        type="button"
        data-more-update={row.kind}
        aria-label={row.name}
        aria-haspopup="dialog"
        onClick={() => onCloseThen(() => openUpdate(row.step))}
        className={cn(SHEET_ROW_CLASS, row.kind === "raised" && "font-medium")}
      >
        <UpdateRowContent row={row} />
      </button>
    </li>
  );
}

/** This computer: an update while there is one, Usage, Integrations, Analytics, Settings and the theme, the same whichever workspace is chosen. */
function MoreSheetMachine({
  machine,
  foot,
  view,
  onChoose,
  onCloseThen,
}: {
  machine: readonly ViewName[];
  /** The views listed under Integrations, as on the rail. */
  foot: readonly ViewName[];
  view: ViewName;
  onChoose: (view: ViewName) => void;
  onCloseThen: (open: () => void) => void;
}) {
  const attention = useIntegrationsAttention();
  const host = useSessionNav().host;
  const pending = usePendingJoinRequests();
  // A pure control over the page's theme (lib/theme.ts): it reads the one state and records a pick.
  const [dark, choose] = useTheme();
  return (
    // "This computer" on the computer itself; its name on any other device.
    <SheetSection id="machine" label={machineName(host)}>
      <UpdateSheetRow onCloseThen={onCloseThen} />
      <WrappedSheetRow className={SHEET_ROW_CLASS} onCloseThen={onCloseThen} />
      {machine.map((entry) => (
        <ViewRow key={entry} entry={entry} view={view} onChoose={onChoose} />
      ))}
      <li>
        <button
          type="button"
          data-more-integrations
          onClick={() => onCloseThen(() => openSettings({ section: "integrations" }))}
          className={SHEET_ROW_CLASS}
        >
          <Plug aria-hidden />
          <span className="truncate">Integrations</span>
          {attention ? <AttentionMark /> : null}
        </button>
      </li>
      {foot.map((entry) => (
        <ViewRow key={entry} entry={entry} view={view} onChoose={onChoose} />
      ))}
      <li>
        <button
          type="button"
          data-more-settings
          onClick={() => onCloseThen(() => openSettings())}
          className={SHEET_ROW_CLASS}
        >
          <Settings aria-hidden />
          <span className="truncate">Settings</span>
          <PendingMark pending={pending} />
        </button>
      </li>
      <li>
        <button
          type="button"
          role="switch"
          aria-checked={dark}
          data-more-theme
          onClick={() => choose(!dark)}
          className={SHEET_ROW_CLASS}
        >
          {dark ? <Sun aria-hidden /> : <Moon aria-hidden />}
          <span className="truncate">Dark mode</span>
          <span
            aria-hidden
            className={cn(
              "ml-auto flex h-5 w-8 shrink-0 items-center rounded-full p-0.5 transition-colors",
              dark ? "justify-end bg-foreground" : "justify-start bg-surface-active",
            )}
          >
            <span className="size-4 rounded-full bg-background shadow-xs" />
          </span>
        </button>
      </li>
    </SheetSection>
  );
}

/**
 * The sheet's sections, from the page's session: the features in progress and the other views, Projects, This computer.
 * `onCloseThen` closes the sheet and opens a dialog once the More tab has the focus back, so the
 * dialog returns the focus there when it closes.
 */
export function MoreSheetBody({
  onChoose,
  onClose,
  onCloseThen,
}: {
  onChoose: (view: ViewName) => void;
  onClose: () => void;
  onCloseThen: (open: () => void) => void;
}) {
  const session = useSessionNav();
  const hidden = useLabs().hiddenViews;
  const on = useUnifiedWorkflow();
  const unified = on ? { allWorkspaces: isAllWorkspaces(session) } : null;
  const features = useStartedFeatures().features;
  const { machine, foot } = moreSheetViews(hidden, on);
  // As the tab bar: a feature's or a milestone's page open over another page is its own page's place.
  const page = useRecordPage();
  const view = (on ? recordPageView(page) : null) ?? session.view;
  return (
    <>
      <MoreSheetRows
        view={view}
        hidden={hidden}
        onChoose={onChoose}
        unified={unified}
        features={features}
        onOpenFeature={(feature) => {
          onClose();
          openRecordPage(session, feature.workspace, feature.ref);
        }}
      />
      {/* While the unified workflow is on, projects are a filter of Tasks: the sheet lists none. */}
      {on ? null : <MoreSheetProjects onClose={onClose} onCloseThen={onCloseThen} />}
      <MoreSheetMachine machine={machine} foot={foot} view={view} onChoose={onChoose} onCloseThen={onCloseThen} />
    </>
  );
}

export function ViewTabBar() {
  const session = useSessionNav();
  const unified = useUnifiedWorkflow();
  const page = useRecordPage();
  const { waiting, unseen } = useInboxBadge();
  const connection = useConnection();
  const autopilot = useAutopilotStatus();
  const hidden = useLabs().hiddenViews;
  const [moreOpen, setMoreOpen] = useState(false);
  const closeMore = () => setMoreOpen(false);
  // A dialog the sheet opens waits for the sheet to go and the More tab to take the focus.
  const afterClose = useRef<(() => void) | null>(null);
  const closeMoreThen = (open: () => void) => {
    afterClose.current = open;
    closeMore();
  };
  // Phone Back closes the sheet rather than leaving the page.
  useBackToClose(moreOpen, closeMore);
  // When the sheet closes, the More tab takes the focus back.
  useFocusOnClose(moreOpen, () => document.querySelector<HTMLElement>('[data-view-tab="more"]'), true, afterClose);
  const choose = (view: ViewName) => {
    closeMore();
    navigateTo(session, view);
  };
  // A feature's or a milestone's page open over the view (unified workflow): its page is the current one.
  const recordView = unified ? recordPageView(page) : null;
  const update = useUpdateState();
  const pending = usePendingJoinRequests();
  const integrations = useIntegrationsAttention();
  const workspaces = useWorkspaceAttention();
  const flows = useFlowsAttention();
  // Flows' waiting tickets mark More only while Flows is in it: as a tab it wears its own dot.
  const flowsInMore = moreSheetViews(hidden, unified).views.includes("flows");
  const moreMarked = railRow(update)?.kind === "raised" || pending > 0 || integrations || workspaces.count > 0 || (flowsInMore && flows.count > 0);
  return (
    <>
      <UpdateAnnouncer />
      <ViewTabs
        view={recordView ?? session.view}
        waiting={waiting}
        fresh={unseen > 0}
        moreMarked={moreMarked}
        stale={connection === "reconnecting" && update.restart === null}
        live={autopilot.count}
        liveTone={autopilot.tone}
        flows={flows.words}
        moreOpen={moreOpen}
        onSelect={(view) => navigateTo(session, view)}
        onMore={() => setMoreOpen(true)}
        hidden={hidden}
        unified={unified}
      />
      <BottomSheet open={moreOpen} onOpenChange={setMoreOpen} title="More" name="more-views">
        <MoreSheetBody onChoose={choose} onClose={closeMore} onCloseThen={closeMoreThen} />
      </BottomSheet>
    </>
  );
}
