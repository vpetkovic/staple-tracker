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
 * the scope's pages that are not tabs (Graph, Autopilot, Queue, Flows); its projects (each narrows
 * Tasks to itself, each with its settings, then New project); and This computer (an update while
 * there is one, then its pages as one row of tiles). Autopilot and Queue say what is going on in a
 * second line of their own row, so the sheet is as tall with ten live runs as with one and fits a
 * 320x568 phone without scrolling until projects lengthen it. Edit, for the order of the pages, and
 * the theme switch are in its title row.
 * More wears a dot while a row in it needs a person, which a live run does not, and is
 * drawn as current while one of its views is on screen. The sheet closes before any dialog it opens,
 * so a dialog never stacks on it.
 *
 * The bar sits on the home-indicator safe area and never covers content: it is a flex item
 * below `<main>`, not an overlay, so every view's own scroll container ends above it.
 */
import { Cog, FolderKanban, Moon, MoreHorizontal, Plug, Plus, Settings, Sun } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useInboxBadge } from "@/lib/attention";
import { useBackToClose } from "@/lib/back-to-close";
import { usePendingJoinRequests } from "@/lib/pending-requests";
import { autopilotStatus } from "@/lib/nav-status";
import { useQueueStatus } from "@/lib/queue-status";
import { useFlowsAttention } from "@/lib/flows-waiting";
import { isAllWorkspaces, machineName, navigateTo, useSessionNav, VIEW_LABELS, type ViewName } from "@/lib/session";
import { SHEET_FEATURE_LIMIT, useStartedFeatures, type RailFeature } from "@/lib/started-features";
import { navOwnerOf, viewLabelFor } from "@/lib/unified-views";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useLabs } from "@/lib/labs";
import { useTheme } from "@/lib/theme";
import { openProjectDialog, openSettings, openUpdate } from "@/lib/shell-events";
import { lazyNamed, preloadView } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import { BottomSheet, SHEET_LABEL_CLASS, SHEET_ROW_CLASS, SHEET_STATUS_ROW_CLASS, SheetStatusText } from "./BottomSheet";
import { projectCaption, viewIcon } from "./nav-model";
import { NAV_TILES_CLASS, NavTile, navPillClass } from "./NavTile";
import { AccentDot, AutopilotLiveMark, CornerDot, countBadgeClass, FlowsWaitingMark, MARK_CLASS, STALE_MARKS_CLASS, pendingWords, QueueReadyMark, useFocusOnClose, useIntegrationsAttention, useScopeProjects, useWorkspaceAttention } from "./nav-shared";
import { useLiveScopes, useReconnecting } from "./phone-nav-model";
import { openRecordPage, recordPageView, useRecordPage } from "@/lib/record-page";
import { UpdateAnnouncer, UpdateRowContent } from "@/components/update/UpdateRailRow";
import { WrappedSheetRow } from "@/components/wrapped/WrappedCue";
import { useUpdateState } from "@/lib/update";
import { railRow } from "@/lib/update-text";
import { LoadingState } from "@/views/ViewChrome";
import { useNavigationReset } from "./nav-order-reset";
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
  onIntent,
  popup,
}: {
  id: string;
  label: string;
  name: string;
  icon: ReactNode;
  current: boolean;
  mark?: ReactNode;
  onClick: () => void;
  onIntent?: () => void;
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
      onPointerEnter={onIntent}
      onFocus={onIntent}
      className={TAB_CLASS}
    >
      <span aria-hidden className={navPillClass(current)}>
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
            onIntent={() => preloadView(tab)}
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

/** A group of the sheet, under its label when it has one: its rows, then its tiles. */
function SheetSection({ id, label, children, tiles }: { id: string; label?: string; children: ReactNode; tiles?: ReactNode }) {
  return (
    <section aria-labelledby={label ? `more-${id}` : undefined} data-more-section={id}>
      {label ? (
        <h3 id={`more-${id}`} className={SHEET_LABEL_CLASS}>
          {label}
        </h3>
      ) : null}
      <ul role="list" className="flex flex-col empty:hidden">
        {children}
      </ul>
      {tiles}
    </section>
  );
}

/** A page's row, with its mark. `status` is what it says of itself: the row is then 52px and holds that instead of the bare name. */
function ViewRow({
  entry,
  view,
  onChoose,
  unified = false,
  mark,
  status,
  spoken,
  ...rest
}: {
  entry: ViewName;
  view: ViewName;
  onChoose: () => void;
  unified?: boolean;
  mark?: ReactNode;
  status?: { line: string; reference?: string } | null;
  /** The whole row in words, for one with a status. */
  spoken?: string;
} & Record<`data-${string}`, string | undefined>) {
  const Icon = viewIcon(entry, unified);
  const name = viewLabelFor(entry, unified);
  const warm = () => preloadView(entry);
  return (
    <li>
      <button
        type="button"
        data-more-view={entry}
        aria-current={navOwnerOf(view, unified) === entry ? "page" : undefined}
        aria-label={spoken}
        onClick={onChoose}
        onPointerEnter={warm}
        onFocus={warm}
        className={status ? SHEET_STATUS_ROW_CLASS : SHEET_ROW_CLASS}
        {...rest}
      >
        <Icon aria-hidden />
        {status ? (
          <SheetStatusText name={name} mark={mark} {...status} />
        ) : (
          <>
            <span className="truncate">{name}</span>
            {mark}
          </>
        )}
      </button>
    </li>
  );
}

/** Autopilot: how much is live and, on its second line, what it is doing. With one run of one agent it opens that run. */
function AutopilotRow({ onOpenRun, ...row }: { view: ViewName; onChoose: () => void; onOpenRun?: (target: string) => void }) {
  const status = autopilotStatus(useLiveScopes());
  const { countText, line, soleRun } = status;
  return (
    <ViewRow
      entry="autopilot"
      {...row}
      onChoose={soleRun !== null && onOpenRun ? () => onOpenRun(soleRun) : row.onChoose}
      mark={<AutopilotLiveMark status={status} />}
      status={line === null ? null : { line }}
      spoken={line === null ? undefined : `Autopilot, ${countText}. ${line}`}
      data-more-run={soleRun ?? undefined}
    />
  );
}

/** Queue: how much is ready and, on its second line, what an agent asking now is handed. */
function QueueRow(row: { view: ViewName; onChoose: () => void }) {
  const status = useQueueStatus();
  const { mark, next } = status;
  return (
    <ViewRow
      entry="queue"
      {...row}
      mark={<QueueReadyMark status={status} />}
      status={next && { line: `${next.lead} · ${next.title}`, reference: next.ref }}
      spoken={next ? `${["Queue", mark].filter(Boolean).join(", ")}. ${next.lead}: ${next.ref}, ${next.title}` : undefined}
    />
  );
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
  onOpenRun,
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
  /** The one live run, when one agent works it: Autopilot's row opens it. */
  onOpenRun?: (target: string) => void;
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
        {views.map((entry) => {
          const row = { view, onChoose: () => onChoose(entry) };
          if (entry === "autopilot") return <AutopilotRow key={entry} {...row} onOpenRun={onOpenRun} />;
          if (entry === "queue") return <QueueRow key={entry} {...row} />;
          if (entry === "plan" && featureRows.length > 0)
            return (
              <li key={entry}>
                <ul role="list" className="flex flex-col">
                  <ViewRow entry={entry} {...row} unified />
                  {featureRows}
                </ul>
              </li>
            );
          return <ViewRow key={entry} entry={entry} {...row} unified={unified !== null} mark={entry === "flows" ? <FlowsWaitingMark /> : null} />;
        })}
      </ul>
    </>
  );
}

/** A row's mark that names its workspace first, on All workspaces: "acme · 25%". The name gives way before the row's own does. */
function WorkspaceMark({ workspace, children }: { workspace: string | null; children: ReactNode }) {
  return (
    <span className={cn(MARK_CLASS, "max-w-[45%] gap-1")}>
      {workspace ? (
        <>
          <span className="truncate">{workspace}</span>
          <span aria-hidden>·</span>
        </>
      ) : null}
      {children}
    </span>
  );
}

/** A feature in progress in the More sheet: its state's dot where the other rows have an icon, its whole title (cut with an ellipsis where the row ends), its workspace on All workspaces, and the percent done. */
function FeatureSheetRow({ feature, showWorkspace, onOpen }: { feature: RailFeature; showWorkspace: boolean; onOpen?: (feature: RailFeature) => void }) {
  return (
    <li>
      <button
        type="button"
        data-more-feature={feature.ref}
        title={feature.title}
        aria-label={[feature.title, `${feature.percent}% done`, showWorkspace ? feature.workspace : null].filter(Boolean).join(", ")}
        onClick={() => onOpen?.(feature)}
        className={SHEET_ROW_CLASS}
      >
        <span aria-hidden className="flex size-5 shrink-0 items-center justify-center">
          <AccentDot />
        </span>
        <span className="truncate">{feature.title}</span>
        <WorkspaceMark workspace={showWorkspace ? feature.workspace : null}>
          <span>{feature.percent}%</span>
        </WorkspaceMark>
      </button>
    </li>
  );
}

/** The scope's projects: tap one to narrow Tasks to it, its gear for its settings, then New project. */
function MoreSheetProjects({ onClose, onCloseThen }: { onClose: () => void; onCloseThen: (open: () => void) => void }) {
  const session = useSessionNav();
  const projects = useScopeProjects();
  return (
    <SheetSection id="projects" label={projects.rows.length > 0 ? "Projects" : undefined}>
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
              <span className="truncate">{project.name}</span>
              <WorkspaceMark workspace={caption}>
                <span aria-label={`${open} open`}>{open}</span>
              </WorkspaceMark>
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

/** This computer: an update and the year's Wrapped while there is one, then its pages as one row of tiles, the same whichever workspace is chosen. */
function MoreSheetMachine({
  machine,
  foot,
  view,
  onChoose,
  onCloseThen,
}: {
  machine: readonly ViewName[];
  /** The views after Integrations, as on the rail. */
  foot: readonly ViewName[];
  view: ViewName;
  onChoose: (view: ViewName) => void;
  onCloseThen: (open: () => void) => void;
}) {
  const attention = useIntegrationsAttention();
  const workspaces = useWorkspaceAttention();
  const host = useSessionNav().host;
  const pending = usePendingJoinRequests();
  const viewTile = (entry: ViewName) => (
    <li key={entry}>
      <NavTile
        data-more-view={entry}
        icon={viewIcon(entry)}
        name={VIEW_LABELS[entry]}
        current={view === entry}
        onClick={() => onChoose(entry)}
        onIntent={() => preloadView(entry)}
        {...(entry === "workspaces" && workspaces.count > 0
          ? { hint: workspaces.words, mark: <CornerDot color="var(--status-task-todo)" data-workspaces-attention={String(workspaces.count)} /> }
          : {})}
      />
    </li>
  );
  const tiles = (
    // To 2px from the sheet's edges: five names need it on a 320px phone. A mark is ringed in the
    // surface it sits on, which here is the sheet's.
    <ul role="list" data-more-tiles className={cn(NAV_TILES_CLASS, "-mx-1.5 [--card:var(--popover)] [--sidebar:var(--popover)]")}>
      {machine.map(viewTile)}
      <li>
        <NavTile
          data-more-integrations
          icon={Plug}
          name="Integrations"
          hint={attention ? "needs attention" : null}
          mark={attention ? <CornerDot color="var(--status-task-todo)" data-integrations-attention /> : null}
          onClick={() => onCloseThen(() => openSettings({ section: "integrations" }))}
        />
      </li>
      {foot.map(viewTile)}
      <li>
        <NavTile
          data-more-settings
          icon={Settings}
          name="Settings"
          hint={pendingWords(pending)}
          mark={
            pending > 0 ? (
              <span aria-hidden data-settings-badge={pending} data-nav-mark className={cn("absolute -top-2 left-2", countBadgeClass(false, "card"))}>
                {tabBadgeText(pending)}
              </span>
            ) : null
          }
          onClick={() => onCloseThen(() => openSettings())}
        />
      </li>
    </ul>
  );
  return (
    // "This computer" on the computer itself; its name on any other device.
    <SheetSection id="machine" label={machineName(host)} tiles={tiles}>
      <UpdateSheetRow onCloseThen={onCloseThen} />
      <WrappedSheetRow className={SHEET_ROW_CLASS} onCloseThen={onCloseThen} />
    </SheetSection>
  );
}

/** The theme switch in the sheet's title row: a 32px icon, its 44px of touch an invisible area round it. */
export function MoreThemeSwitch() {
  // A pure control over the page's theme (lib/theme.ts): it reads the one state and records a pick.
  const [dark, choose] = useTheme();
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark mode"
      data-more-theme
      onClick={() => choose(!dark)}
      className="relative flex size-8 min-h-0 shrink-0 items-center justify-center rounded-lg text-text-tertiary focus-ring before:absolute before:-inset-1.5 before:content-[''] hover:bg-surface-hover hover:text-foreground active:bg-surface-hover"
    >
      <Icon aria-hidden className="size-[18px]" />
    </button>
  );
}

/** The controls in More's title row: Edit, for the order of the pages, and the theme. */
export function MoreActions({ onEdit }: { onEdit: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" data-more-edit aria-label="Edit navigation" aria-haspopup="dialog" onClick={onEdit} className={SHEET_TEXT_BUTTON_CLASS}>
        Edit
      </button>
      <MoreThemeSwitch />
    </div>
  );
}

/** The editor's list, and the drag it is built on, load with the first More sheet. */
const NavOrderEditor = lazyNamed(() => import("./NavOrderEditor"), "NavOrderEditor", <LoadingState rows={7} />);

/** A text button in a sheet's title row: 32px high, its 44px of touch an invisible area round it. */
const SHEET_TEXT_BUTTON_CLASS =
  "relative inline-flex h-8 min-h-0 min-w-11 shrink-0 items-center justify-center rounded-lg px-2 text-[13px] font-medium text-text-secondary focus-ring before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-[''] hover:bg-surface-hover hover:text-foreground active:bg-surface-hover aria-disabled:pointer-events-none aria-disabled:opacity-50";

/** Edit navigation: the order of the pages, on the phone. The bar and More follow each move. */
function EditNavigationSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { atDefault, reset } = useNavigationReset();
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Edit navigation"
      name="edit-navigation"
      description="Inbox is always the first tab. The next three here are tabs; the rest is in More."
      actions={
        <button type="button" data-nav-order-reset aria-disabled={atDefault || undefined} onClick={reset} className={SHEET_TEXT_BUTTON_CLASS}>
          Reset
        </button>
      }
    >
      <NavOrderEditor.Component place="sheet" />
    </BottomSheet>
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
          openRecordPage(session, feature.workspace, feature.ref, { crumb: { noun: "Features", title: feature.title } });
        }}
        onOpenRun={(target) => {
          onClose();
          session.openRun(target);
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
  const reconnecting = useReconnecting();
  const autopilot = autopilotStatus(useLiveScopes());
  const hidden = useLabs().hiddenViews;
  const [moreOpen, setMoreOpen] = useState(false);
  const closeMore = () => setMoreOpen(false);
  // A dialog the sheet opens waits for the sheet to go and the More tab to take the focus.
  const afterClose = useRef<(() => void) | null>(null);
  const closeMoreThen = (open: () => void) => {
    afterClose.current = open;
    closeMore();
  };
  const [editOpen, setEditOpen] = useState(false);
  // Phone Back closes a sheet rather than leaving the page.
  useBackToClose(moreOpen, closeMore);
  useBackToClose(editOpen, () => setEditOpen(false));
  // When the sheet closes, the More tab takes the focus back.
  useFocusOnClose(moreOpen, () => document.querySelector<HTMLElement>('[data-view-tab="more"]'), true, afterClose);
  useFocusOnClose(editOpen, () => document.querySelector<HTMLElement>('[data-view-tab="more"]'));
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
        stale={reconnecting}
        live={autopilot.count}
        liveTone={autopilot.tone}
        flows={flows.words}
        moreOpen={moreOpen}
        onSelect={(view) => navigateTo(session, view)}
        onMore={() => {
          void NavOrderEditor.preload().catch(() => {});
          setMoreOpen(true);
        }}
        hidden={hidden}
        unified={unified}
      />
      <BottomSheet open={moreOpen} onOpenChange={setMoreOpen} title="More" name="more-views" actions={<MoreActions onEdit={() => closeMoreThen(() => setEditOpen(true))} />}>
        <MoreSheetBody onChoose={choose} onClose={closeMore} onCloseThen={closeMoreThen} />
      </BottomSheet>
      <EditNavigationSheet open={editOpen} onOpenChange={setEditOpen} />
    </>
  );
}
