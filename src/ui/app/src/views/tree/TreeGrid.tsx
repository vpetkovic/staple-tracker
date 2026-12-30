/**
 * The task list proper — V5 (STA-97) §6, §12, §13, made optional by R1 (STA-100).
 *
 * Owns four things and delegates everything else: whether there are group headers at all,
 * where they are, which row has the keyboard, and what is selected. Since R4 (STA-102) the
 * row itself, the geometry, the stylesheet and the one-tab-stop contract all live in
 * `components/task-list/`.
 *
 * ── FLAT IS THE DEFAULT, AND IT IS NOT "GROUPED MINUS HEADERS" ────────────────────────
 *
 * Status grouping places a task in the group of its OWN status, which is what makes the
 * header honest — every task under "In Progress" really is in progress — and which is also
 * what splits a parent from its child whenever their statuses differ. That is the right
 * trade for triage and the wrong one for the default view, because the first question anybody
 * asks a tracker is "what does this project look like".
 *
 * So flat mode is a genuinely different reading: ONE bucket, lineage nests normally, and no
 * breadcrumb chip is needed for a parent that is on the screen directly above. Both modes run
 * the same flatten pass in tree-model.ts; grouped mode simply runs it once per status bucket.
 *
 * ── GROUPED BY STATUS, AND THE HEADERS ARE NOT EPICS ──────────────────────────────────
 *
 * A group header has no relationship to `parentId`. It is a status, its count, and a fold.
 * Order comes from `GROUP_ORDER`, derived from `OPEN_STATUS_ORDER` + `RESOLVED_STATUSES`
 * rather than retyped — two constants that both know the column order would drift.
 *
 * ── KEYBOARD: ONE TAB STOP, ARROWS DO THE REST ────────────────────────────────────────
 *
 * Roving `tabIndex` (`useRovingFocus`): exactly one element in the grid is tabbable, and the
 * arrow keys move that. Group headers participate in the sequence when they exist, which is
 * the only way to reach a fold from the keyboard.
 *
 * ── STICKY HEADERS RESOLVE AGAINST THE VIEW'S OWN SCROLLER ────────────────────────────
 *
 * `position: sticky` resolves against the nearest scrolling ancestor. V2 (STA-87) moved the
 * scroll container out of the shell and into each view precisely so this ticket could own
 * that decision; the container lives in TreeView.tsx, one level up. R1's scroll-into-view
 * relies on the same fact.
 */
import { createContext, Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, KeyboardEvent, ReactNode, SetStateAction } from "react";
import { CircleDashed, Hourglass, Minus, PlayCircle, CheckCircle2, UserCheck } from "lucide-react";
import {
  KindGlyph,
  resolveTaskListConfig,
  StatusIcon,
  TaskRowLine,
  type TaskRow,
} from "@/components/task-list";
import { clampIndex, onRowItself, useRovingFocus } from "@/components/task-list/roving";
import type { RowMenuControl } from "@/components/task-list/TaskRowLine";
import { useRowPlan } from "@/components/task-list/useRowPlan";
import "@/components/task-list/task-list.css";
import type { Selection } from "@/lib/session";
import { statusLabel } from "@/lib/settings";
import type { Issue, IssueRow, UiMode } from "@/lib/types";
import type { GroupBy } from "@/lib/view-prefs";
import { useTreeExpansion } from "./expansion";
import { EMPTY_PICKUP_INDEX, type PickupIndex, type PickupSectionId } from "./pickup-model";
import { DEFAULT_SORT, type SortPref } from "@/lib/sort-modes";
import { buildList, sectionsOf, visibleOrder, type GroupKey, type ListShape } from "./tree-model";
import {
  buildGroupedLayout,
  computeFlatWindow,
  computeGroupedWindow,
  computeNearestScrollTop,
  findScrollContainer,
  GROUP_HEADER_HEIGHT,
  VIRTUALIZE_THRESHOLD,
} from "./virtualize";

/**
 * A pickup header's glyph must weigh the same as a status header's — STA-118.
 *
 * The BOX is settled in CSS by `--group-icon-size`, on the class both families wear. The
 * STROKE cannot be, because the two families draw in different coordinate systems and a
 * single `stroke-width` would land differently in each: `StatusIcon` strokes 1.5 in a
 * 16-unit viewBox, lucide defaults to 2 in a 24-unit one. Scaled into the same square that
 * is 1.5px against 1.33px — close enough to look like a mistake and not close enough to be
 * one. Same rendered hairline therefore means 1.5 restated in lucide's units.
 *
 * Written as the arithmetic rather than as `2.25` so it stays honest if either box changes.
 */
const STATUS_ICON_STROKE = 1.5;
const PICKUP_ICON_STROKE = STATUS_ICON_STROKE * (24 / 16);

/**
 * A pickup section's icon. Deliberately NOT a `StatusIcon` — these sections are not
 * statuses, and borrowing the status glyphs would quietly imply that "Up next" is a status
 * a ticket can be in. Geist-weight lucide strokes, matching the rest of the chrome.
 */
const PICKUP_ICONS: Record<PickupSectionId, ReactNode> = {
  up_next: <CircleDashed className="staple-group-icon" strokeWidth={PICKUP_ICON_STROKE} aria-hidden />,
  in_flight: <PlayCircle className="staple-group-icon" strokeWidth={PICKUP_ICON_STROKE} aria-hidden />,
  waiting: <Hourglass className="staple-group-icon" strokeWidth={PICKUP_ICON_STROKE} aria-hidden />,
  /**
   * A PERSON, not another clock — Q2 (STA-144). Waiting next door already owns the
   * hourglass, and the difference between the two sections is not how long they have
   * been stuck but WHO CAN UNSTICK THEM: Waiting resolves itself as other work lands,
   * a gate resolves only when a named human decides. The tick beside the figure is the
   * decision; the figure is who owes it.
   */
  pending_approval: <UserCheck className="staple-group-icon" strokeWidth={PICKUP_ICON_STROKE} aria-hidden />,
  resolved: <CheckCircle2 className="staple-group-icon" strokeWidth={PICKUP_ICON_STROKE} aria-hidden />,
};

/**
 * THE KIND GLYPH ON A GROUP HEADER — the shared mark, since O1c (STA-130).
 *
 * O3d (STA-129) drew a marked PLACEHOLDER here: a local lucide map, because O1b's shared
 * glyph lived on another branch and the acceptance criterion still needed a mark. Both
 * branches have landed, so this is the swap that placeholder existed to receive — one
 * component, one import, and the five lucide icons it alone used are gone from the file.
 * Two glyph sets for one vocabulary is how the header and the row start disagreeing about
 * what an epic looks like.
 *
 * `size={16}` is the header's box (`--group-icon-size`), not the row's 12; `KindGlyph`
 * draws from a 16-unit viewBox at a stroke chosen to render correctly at both, which is why
 * one set of paths serves both call sites. It needs no `strokeWidth` for the same reason
 * the pickup glyphs above need one: it is already in `StatusIcon`'s coordinate system.
 *
 * `labelled={false}` because THIS header already names the kind in text — the label beside
 * the glyph IS `kindLabel(kind)`, and the `aria-label` reads "Epic, 12 tasks". The prop
 * exists for exactly this caller; two readings of one fact is worse than none.
 *
 * ── THE SEAM IS NOW SPELLED `data-issue-kind` ─────────────────────────────────────────
 *
 * O3d asked for `data-kind` to survive the swap, and it could not have known why it cannot:
 * the shared glyph had already chosen `data-issue-kind` on the other branch, because the
 * ROW carries `data-kind` on its avatars, where it means human-or-agent. Wrapping this in a
 * span whose only job is to carry a second spelling would recreate exactly the collision
 * that rename exists to prevent, on the one surface that had escaped it. The seam survives;
 * it is spelled the way the shared component spells it everywhere else.
 */
function GroupKindGlyph({ kind }: { kind: string | null }) {
  // `null` is the "No epic" bucket: it names no issue, so there is no kind to draw and the
  // glyph says exactly that rather than borrowing one. Every KIND bucket is non-null by
  // construction — see `buildKindGroups` — so this branch belongs to the epic axis alone.
  if (kind === null) {
    return (
      <Minus
        className="staple-group-icon"
        strokeWidth={PICKUP_ICON_STROKE}
        data-issue-kind="none"
        aria-hidden
      />
    );
  }
  return <KindGlyph kind={kind} size={16} className="staple-group-icon" labelled={false} />;
}

// Only mounted menus subscribe. The row itself stays memoized while its choices load.
type MenuBuilder = (row: TaskRow, trigger: ReactNode, control: RowMenuControl) => ReactNode;
const RowMenus = createContext<{ actions?: MenuBuilder; status?: MenuBuilder }>({});

/** One entry in the linear keyboard sequence: a group header or a row. */
/** A row's (or a group header's) handlers: made once per key, see `handlersFor`. */
interface RowHandlers {
  onOpen: () => void;
  onOpenParent: (identifier: string) => void;
  onToggleExpand: () => void;
  onToggleSelect: () => void;
  onToggleGroup: () => void;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  actionsMenu: (trigger: ReactNode, control: RowMenuControl) => ReactNode;
  statusMenu: (trigger: ReactNode, control: RowMenuControl) => ReactNode;
}

type NavItem =
  | { kind: "group"; key: string; group: GroupKey; sectionIndex: number }
  | { kind: "row"; key: string; row: TaskRow; sectionIndex?: number; rowIndex?: number };

/** Offset of `root` relative to the top of its scroll container's scrollable content. */
function measureGridOffsetTop(root: HTMLElement | null, scroller: HTMLElement | null): number {
  if (!root || !scroller) return 0;
  return root.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/**
 * Initial viewport estimate before `useLayoutEffect` measures `scroller.clientHeight`.
 * In SSR (`typeof window === "undefined"`) or jsdom (no `ResizeObserver`), returns `0` so
 * virtualization stays disabled and every row renders directly for markup/DOM unit tests.
 * In a real browser, returns `window.innerHeight` so the very first render of a 4,000-row
 * workspace never mounts all 4,000 DOM rows only to unmount 3,955 of them one tick later.
 */
function initialViewportHeight(): number {
  if (typeof window === "undefined" || typeof ResizeObserver === "undefined") return 0;
  return window.innerHeight > 0 ? window.innerHeight : 0;
}

/**
 * THE ROVING-FOCUS KEY FOR A ROW — O8c (STA-151).
 *
 * `issue.id` for a real row, `ghost:<issue.id>` for a context row. The prefix exists
 * because a ghost's `issue.id` IS a real row's id and both can be on the page at once: one
 * key for two elements makes the roving `tabIndex` ambiguous and hands `focus.register`
 * the same id twice. It is the same device the group headers (`group:<key>`) and
 * `renderGhost`'s React key already use.
 *
 * ONE FUNCTION, used by `nav`, by `registerRef` and by `isFocused`, because those three
 * agreeing is the whole contract — a key minted in three places is a key that drifts in
 * two of them, and it surfaces as a row that cannot be focused rather than as an error.
 */
const navKeyOf = (row: TaskRow): string => (row.ghost ? `ghost:${row.issue.id}` : row.issue.id);

/**
 * One group header, for either axis — V5 (STA-111) generalised it.
 *
 * It used to take an `IssueStatus` and derive its own label and icon from it. It now takes
 * the LABEL and the ICON, because a pickup section has neither a status nor a status icon
 * and faking one would have meant inventing a status that does not exist. `groupKey` is
 * still passed for `data-*` and the fold, so nothing that keys off the DOM had to change.
 */
function GroupHeader({
  groupKey,
  label,
  prefix,
  icon,
  hint,
  count,
  progress,
  collapsed,
  focused,
  onToggle,
  onFocus,
  onKeyDown,
  registerRef,
}: {
  groupKey: GroupKey;
  label: string;
  /**
   * O3d (STA-129). The epic's identifier, between the glyph and the title. `null` on every
   * axis whose key is its own name.
   */
  prefix?: string | null;
  icon: ReactNode;
  /** Tooltip. Present for pickup sections, where membership is derived and worth stating. */
  hint?: string;
  count: number;
  /**
   * O3d (STA-129). O3b's rollup for the issue this group is named after, over the
   * UNFILTERED list — `3/7` in the trailing slot.
   *
   * IT REPLACES THE COUNT rather than joining it. Two numbers derived two different ways,
   * eight pixels apart, in the corner a reader glances at: "5" would mean rows in this
   * group right now and "3/7" would mean descendants in the workspace, and nobody holds
   * both readings at once. The count is not lost — it stays in the `aria-label`, which
   * gains the rollup too, so a screen reader hears both facts named.
   */
  progress?: { resolved: number; total: number } | null;
  collapsed: boolean;
  focused: boolean;
  onToggle: () => void;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  registerRef: (element: HTMLDivElement | null) => void;
}) {
  return (
    <div
      ref={registerRef}
      role="row"
      data-testid="group-header"
      /* Unchanged attribute name: it has always carried the group's key, and for the status
         axis that key is still the status. Pickup sections put their own id here. */
      data-status={groupKey}
      title={hint}
      aria-expanded={!collapsed}
      /*
       * O3d: the identifier is read FIRST when there is one, because "STA-119, Tree
       * ordering, 4 tasks" is how somebody scanning by ticket number finds the group. The
       * rollup is appended rather than substituted for the count — the eye can only hold
       * one number in that corner, but a listener loses nothing by hearing both.
       */
      aria-label={[
        `${prefix ? `${prefix}, ` : ""}${label}`,
        `${count} ${count === 1 ? "task" : "tasks"}`,
        ...(progress ? [`${progress.resolved} of ${progress.total} resolved`] : []),
      ].join(", ")}
      tabIndex={focused ? 0 : -1}
      onClick={onToggle}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      className="staple-group-header"
    >
      <div role="gridcell" className="staple-group-cell">
        <span className="staple-group-triangle" data-collapsed={collapsed} aria-hidden="true">
          <svg width="8" height="8" viewBox="0 0 8 8" focusable="false">
            <path d="M1 2.4 L4 5.6 L7 2.4" fill="currentColor" />
          </svg>
        </span>
        {icon}
        {/*
          O3d. Styled with the app's Tailwind arbitrary-token idiom rather than a new class
          in task-list.css — that stylesheet belongs to O1b (STA-125) this sprint, and one
          declaration is not worth a conflict in somebody else's file. Same size and colour
          as the count, so the two ends of the header weigh the same; tabular so a header
          under STA-9 lines up with one under STA-10.
        */}
        {prefix ? (
          <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">{prefix}</span>
        ) : null}
        <span className="staple-group-name">{label}</span>
        {/* The count is the entire reason a collapsed group is still informative, so it is
            never hidden by the fold. Bare number, no parentheses — or, on an axis whose
            groups are issues, the rollup that answers the same question better. */}
        <span className="staple-group-count">
          {progress ? `${progress.resolved}/${progress.total}` : count}
        </span>
      </div>
    </div>
  );
}

export function TreeGrid({
  rows,
  allRows,
  mode,
  groupBy,
  projectLabel,
  sort = DEFAULT_SORT,
  pickup = EMPTY_PICKUP_INDEX,
  captions,
  currentRef,
  showResolved,
  hiddenParents,
  onOpen,
  onOpenPage,
  onOpenMilestone,
  rowActionsMenu,
  rowStatusMenu,
  rowNotice,
  onCloseDrawer,
  onVisibleOrder,
  selection,
}: {
  rows: IssueRow[];
  /**
   * THE SAME LIST BEFORE `applyFilters` — O3b (STA-127), and read for exactly one purpose:
   * the collapsed-parent rollup's counts.
   *
   * `rows` above has already been filtered, and `done` is hidden by default, so a rollup
   * built from it would tell an epic with three finished children and two open ones that it
   * is `0/2`. The unfiltered array is already in `TreeView` and already in memory — this is
   * a reference, not a fetch. Membership, ordering, grouping, the keyboard sequence and the
   * published visible order all still come from `rows` and nothing else.
   *
   * Optional, and the model defaults it to `rows`, so a caller that has no wider list still
   * renders a coherent rollup over what it does have.
   */
  allRows?: IssueRow[];
  /**
   * Only reaches `data-mode` on the container. Hub mode does not split the list by
   * workspace — status is the primary axis when there is one at all — and the workspace
   * prefix chip §6.3 asked for turned out to be the first three characters of the identifier
   * beside it (`STA STA-22`), so it was dropped. See TaskRowLine.
   */
  mode: UiMode;
  /** R1 (STA-100). `"none"` is the default and renders no headers at all. */
  groupBy: GroupBy;
  /** Group: Project's section names. Passed only on that axis. */
  projectLabel?: (projectId: string) => string;
  /**
   * R4a (STA-186). WHICH ORDER, of the eight in `lib/sort-modes.ts`. Defaulted to
   * `DEFAULT_SORT` — the activity order this view had before the control existed — so a
   * surface that has no sort preference (the palette, a test, a panel preset) renders the
   * list it always rendered.
   */
  sort?: SortPref;
  /**
   * V5 (STA-111). `/api/inbox`, indexed — the ONE definition of ready, borrowed rather than
   * re-derived. Only consulted when `groupBy` is `"pickup"`; the empty index is a valid
   * state and is what the list uses for the instant before the fetch answers.
   */
  pickup?: PickupIndex;
  /**
   * `issue.id -> one muted trailing sentence`, for rows that have one REGARDLESS OF
   * GROUPING — Q2 (STA-144). Today that is the gate pair: "awaiting VP" on a parked
   * parent, "Queued · awaiting VP on STA-108" on the work it holds.
   *
   * It is a separate input from the Waiting section's `waitingOn` because the two are
   * scoped differently, and the difference is the whole reason this prop exists.
   * `waitingOn` is a property of a SECTION — pickup order builds it, and flat and
   * status modes have no equivalent, so a blocked row wears no caption there. A gate
   * is a property of the ROW: it is true of that ticket in every mode, and the
   * ticket's own requirement is that it show in pickup-order AND in flat/status
   * grouping. Folding it into `waitingOn` would have meant teaching two more shapes to
   * build one, and it would still have said nothing in flat mode.
   *
   * The section's caption wins where both exist — a blocked row in Waiting is in that
   * section BECAUSE of the blocker, so the blocker is the sentence the heading has
   * promised. In practice they cannot collide: `pickupSectionOf` ranks the gate above
   * Waiting, so a gated row is never in the Waiting section to begin with.
   */
  captions?: ReadonlyMap<string, string>;
  /** Identifier currently open in the detail drawer. */
  currentRef: string | null;
  /** V4 (STA-89) owns the hide-resolved decision; the list only reads it. */
  showResolved: boolean;
  /** V4's `hiddenParents()` — breadcrumbs for children whose parent a filter removed. */
  hiddenParents?: ReadonlyMap<string, Issue>;
  onOpen: (workspace: string, identifier: string) => void;
  /**
   * The unified workflow's page of a feature or a milestone (lib/record-page.ts): a breadcrumb
   * ("Part of") naming one goes straight to it. Absent while the experiment is off, when it opens
   * the drawer as it always did. `kind` is null: the view looks the parent up.
   */
  onOpenPage?: (workspace: string, identifier: string, kind: string | null) => void;
  /**
   * R4c (STA-188). What the milestone marker does: switch to the Milestones view with that
   * milestone focused. Optional, because a container without a view to route to still wants
   * the marker — the tooltip names the milestone either way. Called with the row's workspace
   * and whether the marker names a horizon.
   */
  onOpenMilestone?: (identifier: string, workspace: string, horizon: boolean) => void;
  /**
   * THE `⋯` MENU, BUILT PER ROW — the slot `TaskRowLine.actionsMenu` opened.
   *
   * A BUILDER rather than data, so this grid never learns what a menu is: it hands over the
   * row and the ready-made trigger button and renders whatever comes back. Absent means the
   * `⋯` keeps its original behaviour — it opens the drawer — which is what the palette and
   * every static-markup test still want.
   */
  rowActionsMenu?: (row: TaskRow, trigger: ReactNode, control?: RowMenuControl) => ReactNode;
  /** The desktop row's quick status menu, built per row — see `TaskRowLine.statusMenu`. */
  rowStatusMenu?: (row: TaskRow, trigger: ReactNode, control: RowMenuControl) => ReactNode;
  /**
   * A notice that belongs to one row — today, a refused status change — drawn directly under
   * that row, where the reader's eye already is. Null for every other row.
   */
  rowNotice?: (row: TaskRow) => ReactNode;
  onCloseDrawer: () => void;
  /** R6's contract (STA-106): the visible rows, in screen order. See lib/session.ts. */
  onVisibleOrder: (order: readonly Selection[]) => void;
  /**
   * The selected issue ids, held by a container that acts on them (the Tasks view's selection
   * actions). Absent, the grid keeps its own set, as it always did.
   */
  selection?: {
    selected: ReadonlySet<string>;
    setSelected: Dispatch<SetStateAction<ReadonlySet<string>>>;
  };
}) {
  const expansion = useTreeExpansion();
  /**
   * What the row keeps at this width — row-layout.ts. It replaces the label cap this file
   * used to measure on its own: the cap is one rung of the same ladder now, so the labels,
   * the date and the one-line compact row cannot disagree about how wide the screen is.
   */
  const plan = useRowPlan();
  const [ownSelected, setOwnSelected] = useState<ReadonlySet<string>>(() => new Set());
  const selected = selection?.selected ?? ownSelected;
  const setSelected = selection?.setSelected ?? setOwnSelected;
  const rootRef = useRef<HTMLDivElement | null>(null);

  /**
   * The tree is the `tree` preset — the full row — with one live override: the row plan,
   * which is a measurement of the viewport and cannot be a constant.
   */
  const config = useMemo(() => resolveTaskListConfig("tree", { plan, desk: true }), [plan]);
  /** The desktop row applies on a line plan only; the phone keeps its compact row. */
  const desk = plan.layout === "line";

  // One clock reading per render rather than one per row, so twenty rows cannot disagree
  // about what "3h" means. The 1.5s poll re-renders and refreshes it.
  /*
   * Re-read when the rows change, as before, but kept for a minute: a search keystroke
   * rebuilds the rows, and a fresh clock on every one hands every memoized row a new prop.
   */
  const clock = useRef(new Date());
  const now = useMemo(() => {
    if (Date.now() - clock.current.getTime() >= 60_000) clock.current = new Date();
    return clock.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  /**
   * Only the EXPLICIT choice is injected. The DEFAULT — which parents open on first sight —
   * is the model's, because it differs between the two shapes and only the model knows which
   * one it is building. See tree-model.ts `subtreesHoldingActiveWork`.
   */
  const build = useMemo(
    () => ({
      isExpanded: expansion.explicit,
      showResolved,
      hiddenParents,
      rollupSource: allRows,
      // R4a (STA-186). The active order, straight through to the model — which applies it in
      // every shape, not only the flat one. See `BuildOptions.sort`.
      sort,
      /**
       * O3c (STA-128). A ghost needs an INDENT to be legible, and `columns.disclosure` is
       * the existing switch that means "this container has one" — the `panel` and `popup`
       * presets turn it off. Reusing it rather than inventing a second flag is what keeps
       * "where is the ghost row on and where is the breadcrumb chip" a single answer: a
       * surface that cannot nest keeps the chip, automatically, for free, and would not
       * have to be remembered when a fourth preset arrives.
       */
      ghostParents: config.columns.disclosure,
      ...(projectLabel ? { projectLabel } : {}),
    }),
    [expansion.explicit, showResolved, hiddenParents, allRows, sort, config.columns.disclosure, projectLabel],
  );

  /**
   * The list in whichever shape the preference asks for. A tagged union, so the render
   * cannot half-use one shape while displaying the other.
   */
  const shape = useMemo<ListShape>(
    () => buildList(rows, groupBy, build, pickup),
    [rows, groupBy, build, pickup],
  );

  /**
   * THE RENDERABLE SECTIONS — the one place the two grouped shapes become one thing.
   *
   * `sectionsOf` in the model gives the key and the rows, which is all the KEYBOARD and
   * `visibleOrder` need. The header additionally needs a name, a glyph, a count and a
   * tooltip, and those come from different places per axis: a status derives them from
   * `STATUS_LABEL`/`StatusIcon`, a pickup section carries its own from its registry. This
   * memo is that join, and it exists so the JSX below has exactly one loop rather than two
   * near-identical ones that drift.
   */
  const sections = useMemo(() => {
    if (shape.kind === "flat") return [];
    if (shape.kind === "grouped") {
      return shape.groups.map((group) => {
        /**
         * O3d (STA-129). THE BRANCH IS ON THE HEADING, NOT ON `groupBy`.
         *
         * `groupBy` is in scope right here and reading it would have been one character
         * shorter. It would also have made every future axis a `groupBy` case in this file
         * — and the point of putting `heading` on the group is that the MODEL is the only
         * thing holding the unfiltered source a header has to be named out of. O1c's
         * group-by-kind adds a builder and nothing here.
         */
        const heading = group.heading ?? null;
        return {
          key: group.status,
          /*
           * O8d (STA-152). The third state of "what does this group's head look like": a
           * status key names itself, a heading names an issue or a kind, and `headedByRow`
           * says the head is the first ROW and there is no header to draw at all. Read off
           * the model for the same reason `heading` is — the view does not know which axis
           * it is on, and adding a `groupBy` case here is how it would start to.
           */
          headedByRow: group.headedByRow === true,
          /*
           * O7b's wiring (STA-141). `statusLabel()` rather than `STATUS_LABEL[...]`: the
           * record is a `Record<IssueStatus, string>` over the built-in seven, so a
           * workspace's own `pairing` status rendered as `undefined`. The accessor
           * title-cases an id it has never seen, which is the right failure.
           */
          label: heading ? heading.label : statusLabel(group.status),
          prefix: heading?.identifier ?? null,
          icon: heading ? (
            <GroupKindGlyph kind={heading.kind} />
          ) : (
            <StatusIcon status={group.status} className="staple-group-icon" />
          ),
          // An epic's title is elided by the header's width long before a status label
          // would be, so the untruncated reading goes in the tooltip.
          hint: (heading?.issue ? `${heading.identifier} · ${heading.label}` : undefined) as
            | string
            | undefined,
          count: group.count,
          progress: heading?.rollup
            ? { resolved: heading.rollup.resolved, total: heading.rollup.total }
            : null,
          rows: group.rows,
          // Status groups have no waiting annotations; the field is present so the render
          // path does not have to know which shape it is drawing.
          waitingOn: undefined as ReadonlyMap<string, string> | undefined,
        };
      });
    }
    return shape.groups.map((group) => ({
      key: group.id as GroupKey,
      headedByRow: false,
      label: group.label,
      prefix: null as string | null,
      icon: PICKUP_ICONS[group.id],
      hint: group.hint as string | undefined,
      count: group.count,
      progress: null as { resolved: number; total: number } | null,
      rows: group.rows,
      waitingOn: group.waitingOn as ReadonlyMap<string, string> | undefined,
    }));
  }, [shape]);

  /** The keyboard sequence: headers (when there are any) and the rows that are on screen. */
  const nav = useMemo<NavItem[]>(() => {
    if (shape.kind === "flat") {
      return shape.rows.map((row, rowIndex) => ({ kind: "row", key: navKeyOf(row), row, rowIndex }));
    }
    // Derived from `sectionsOf`, the SAME accessor `visibleOrder` uses. If the keyboard
    // sequence and the published order were built from two walks over the shape, a third
    // shape could be added to one and forgotten in the other — and it would surface as an
    // off-by-one that only appears once a section is collapsed.
    const out: NavItem[] = [];
    const listSections = sectionsOf(shape);
    for (let sectionIndex = 0; sectionIndex < listSections.length; sectionIndex++) {
      const section = listSections[sectionIndex]!;
      /*
       * O8d (STA-152). A section whose head is a ROW contributes no header entry and cannot
       * be group-collapsed: its first row IS the head, it is already in this list, and its
       * chevron is the fold. Two entries over one set of rows — a header stop and a row stop
       * that fold the same thing differently — is the defect STA-148 raises.
       */
      if (!section.headedByRow) {
        out.push({ kind: "group", key: `group:${section.key}`, group: section.key, sectionIndex });
        if (expansion.isGroupCollapsed(section.key)) continue;
      }
      for (let rowIndex = 0; rowIndex < section.rows.length; rowIndex++) {
        const row = section.rows[rowIndex]!;
        out.push({ kind: "row", key: navKeyOf(row), row, sectionIndex, rowIndex });
      }
    }
    return out;
  }, [shape, expansion]);

  const navKeys = useMemo(() => nav.map((item) => item.key), [nav]);
  const focus = useRovingFocus(navKeys);
  const activeKey = focus.activeKey;

  /**
   * ── VIRTUALIZATION STATE ─────────────────────────────────────────────────────────────
   *
   * Renders only the visible slice (+ overscan) when running in a real browser viewport
   * with more than `VIRTUALIZE_THRESHOLD` rows. In SSR / jsdom (`clientHeight === 0`) or
   * small lists, every row renders directly with zero spacers.
   */
  const defaultRowHeight = plan.layout === "compact" ? 48 : desk ? 40 : config.density === "compact" ? 28 : 36;
  const scrollerRef = useRef<HTMLElement | null>(null);
  const [viewport, setViewport] = useState<{
    scrollTop: number;
    height: number;
    gridOffsetTop: number;
    rowHeight: number;
    headerHeight: number;
  }>(() => ({
    scrollTop: 0,
    height: initialViewportHeight(),
    gridOffsetTop: 0,
    rowHeight: defaultRowHeight,
    headerHeight: GROUP_HEADER_HEIGHT,
  }));

  const rowHeight = viewport.rowHeight > 0 ? viewport.rowHeight : defaultRowHeight;
  const headerHeight = viewport.headerHeight > 0 ? viewport.headerHeight : GROUP_HEADER_HEIGHT;
  const relScrollTop = Math.max(0, viewport.scrollTop - viewport.gridOffsetTop);

  const groupedLayout = useMemo(() => {
    if (shape.kind === "flat") return null;
    return buildGroupedLayout(
      sections.map((section) => ({
        key: section.key,
        headedByRow: section.headedByRow,
        collapsed: !section.headedByRow && expansion.isGroupCollapsed(section.key),
        rowCount: section.rows.length,
      })),
      rowHeight,
      headerHeight,
      groupBy === "parent",
    );
  }, [shape.kind, sections, expansion, rowHeight, headerHeight, groupBy]);

  const flatWindow = useMemo(
    () =>
      shape.kind === "flat"
        ? computeFlatWindow(shape.rows.length, rowHeight, relScrollTop, viewport.height)
        : null,
    [shape, rowHeight, relScrollTop, viewport.height],
  );

  const groupedWindow = useMemo(
    () =>
      groupedLayout
        ? computeGroupedWindow(groupedLayout, rowHeight, relScrollTop, viewport.height)
        : null,
    [groupedLayout, rowHeight, relScrollTop, viewport.height],
  );

  const totalVisibleRows =
    shape.kind === "flat" ? shape.rows.length : (groupedLayout?.totalVisibleRows ?? 0);
  const needsScrollTracking = totalVisibleRows > VIRTUALIZE_THRESHOLD;

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = findScrollContainer(root);
    scrollerRef.current = scroller;
    if (!scroller) return;

    const measure = () => {
      const nextHeight = scroller.clientHeight;
      const nextScrollTop = scroller.scrollTop;
      const nextOffset = measureGridOffsetTop(root, scroller);
      const sampleRow = root.querySelector<HTMLElement>('[data-testid="task-row"]');
      const sampleHeader = root.querySelector<HTMLElement>('[data-testid="group-header"]');
      const measuredRow = sampleRow ? Math.round(sampleRow.getBoundingClientRect().height) : 0;
      const measuredHeader = sampleHeader ? Math.round(sampleHeader.getBoundingClientRect().height) : 0;
      const nextRowHeight = measuredRow > 0 ? measuredRow : defaultRowHeight;
      const nextHeaderHeight = measuredHeader > 0 ? measuredHeader : GROUP_HEADER_HEIGHT;

      setViewport((prev) => {
        const sameGeometry =
          prev.height === nextHeight &&
          prev.gridOffsetTop === nextOffset &&
          prev.rowHeight === nextRowHeight &&
          prev.headerHeight === nextHeaderHeight;
        if (sameGeometry) {
          const prevBucket = Math.floor(Math.max(0, prev.scrollTop - prev.gridOffsetTop) / prev.rowHeight);
          const nextBucket = Math.floor(Math.max(0, nextScrollTop - nextOffset) / nextRowHeight);
          if (prevBucket === nextBucket) return prev;
        }
        return {
          scrollTop: nextScrollTop,
          height: nextHeight,
          gridOffsetTop: nextOffset,
          rowHeight: nextRowHeight,
          headerHeight: nextHeaderHeight,
        };
      });
    };

    measure();
    if (!needsScrollTracking) return;

    let rafId: number | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };

    scroller.addEventListener("scroll", scheduleMeasure, { passive: true });
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
    observer?.observe(scroller);

    return () => {
      scroller.removeEventListener("scroll", scheduleMeasure);
      observer?.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [defaultRowHeight, needsScrollTracking, shape.kind]);

  /** Pixel offset `[top, height]` of a nav key relative to the grid's top edge. */
  const itemPositionOf = useCallback(
    (key: string): { top: number; height: number } | null => {
      const idx = latest.current.navIndex.get(key);
      if (idx === undefined) return null;
      const item = latest.current.nav[idx];
      if (!item) return null;
      if (shape.kind === "flat") {
        return { top: idx * rowHeight, height: rowHeight };
      }
      if (!groupedLayout) return null;
      if (item.kind === "group") {
        const m = groupedLayout.sections[item.sectionIndex];
        return m ? { top: m.boxTop, height: m.headerHeight } : null;
      }
      const m = item.sectionIndex !== undefined ? groupedLayout.sections[item.sectionIndex] : undefined;
      if (!m || item.rowIndex === undefined) return null;
      return { top: m.rowsTop + item.rowIndex * rowHeight, height: rowHeight };
    },
    [shape.kind, groupedLayout, rowHeight],
  );

  /** Move roving focus to `key`, scrolling the virtualized window first so the target mounts in the same render. */
  const goToKey = useCallback(
    (key: string) => {
      const pos = latest.current.itemPositionOf(key);
      const scroller = scrollerRef.current;
      if (pos && scroller && scroller.clientHeight > 0) {
        const gridOffsetTop = measureGridOffsetTop(rootRef.current, scroller);
        const nextScrollTop = computeNearestScrollTop(
          pos.top,
          pos.height,
          gridOffsetTop,
          scroller.scrollTop,
          scroller.clientHeight,
        );
        if (nextScrollTop !== scroller.scrollTop) {
          scroller.scrollTop = nextScrollTop;
        }
        setViewport((prev) =>
          prev.scrollTop === nextScrollTop &&
          prev.height === scroller.clientHeight &&
          prev.gridOffsetTop === gridOffsetTop
            ? prev
            : { ...prev, scrollTop: nextScrollTop, height: scroller.clientHeight, gridOffsetTop },
        );
      }
      focus.go(key);
    },
    [focus],
  );

  /**
   * PUBLISH THE VISIBLE ORDER — R6 (STA-106) navigates by this.
   *
   * Same derivation the keyboard sequence uses (`visibleRows` in tree-model.ts), which is the
   * point: if the arrows and the keyboard computed "what is visible" separately, they would
   * eventually disagree, and it would be an off-by-one that only appears once a group is
   * collapsed. App holds the result behind an identity guard, so republishing an unchanged
   * order on the 1.5s poll costs nothing downstream.
   */
  const order = useMemo<Selection[]>(
    () => visibleOrder(shape, expansion.isGroupCollapsed),
    [shape, expansion.isGroupCollapsed],
  );

  useEffect(() => {
    onVisibleOrder(order);
  }, [onVisibleOrder, order]);

  // Unmount only — `onVisibleOrder` is stable, so this cleanup does not run on every change.
  // Without it, switching to the graph would leave the drawer navigating a list that is no
  // longer on screen.
  useEffect(() => () => onVisibleOrder([]), [onVisibleOrder]);

  /**
   * KEEP THE OPEN ROW IN VIEW — r-detail's request on STA-100, for STA-106.
   *
   * `currentRef` already drives `aria-current`, so the highlight follows `session.open()` for
   * free. Paging with the detail arrows then walks that highlight past the fold, and a
   * highlight nobody can see is telling nobody anything.
   *
   * Three deliberate constraints:
   *   - keyed on `currentRef` ALONE. Keying it on the row list too would let the 1.5s poll
   *     yank the scroll position out from under someone who is reading.
   *   - `block: "nearest"`, which does NOTHING when the row is already fully visible. That is
   *     precisely what stops it fighting an ordinary click.
   *   - skipped for a row inside a collapsed group. It is in the DOM (so the fold can
   *     animate) but it is not visible, and scrolling to it would move the page to a place
   *     with nothing to look at.
   */
  useEffect(() => {
    if (!currentRef) return;
    const row = rootRef.current?.querySelector<HTMLElement>(
      // `:not([data-ghost])` — O3c (STA-128). `data-identifier` stopped being unique the
      // moment a parent could appear as a dimmed context row inside another group, and
      // scrolling to the context copy would park the reader next to a row that is not the
      // one the drawer just opened.
      `[data-testid="task-row"][data-identifier="${CSS.escape(currentRef)}"]:not([data-ghost])`,
    );
    if (row) {
      if (row.closest('[data-collapsed="true"]')) return;
      row.scrollIntoView({ block: "nearest" });
      return;
    }
    // Virtualized out of the DOM: locate the non-ghost row in `nav` (which already skips
    // collapsed groups) and scroll the container so it comes into view.
    const match = latest.current.nav.find(
      (item) => item.kind === "row" && !item.row.ghost && item.row.issue.identifier === currentRef,
    );
    if (!match) return;
    const pos = latest.current.itemPositionOf(match.key);
    const scroller = scrollerRef.current;
    if (!pos || !scroller || scroller.clientHeight <= 0) return;
    const gridOffsetTop = measureGridOffsetTop(rootRef.current, scroller);
    const nextScrollTop = computeNearestScrollTop(
      pos.top,
      pos.height,
      gridOffsetTop,
      scroller.scrollTop,
      scroller.clientHeight,
    );
    if (nextScrollTop !== scroller.scrollTop) {
      scroller.scrollTop = nextScrollTop;
      setViewport((prev) => ({ ...prev, scrollTop: nextScrollTop, height: scroller.clientHeight, gridOffsetTop }));
    }
  }, [currentRef]);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [setSelected]);

  const openIssue = useCallback(
    (row: TaskRow) => onOpen(row.workspace, row.issue.identifier),
    [onOpen],
  );

  const handleKey = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, index: number) => {
      const item = nav[index];
      if (!item) return;
      const at = (i: number) => nav[clampIndex(i, nav.length)];

      /*
       * O8c (STA-151). A GHOST IS NOT SELECTABLE, and this is one of the two places that
       * has to say so. `toggleSelect` is keyed by issue id, so selecting from a ghost
       * would tick the parent's REAL row over in another group — a selection made in a
       * bucket the ghost is not in. The fold and the open are the ghost's interactions;
       * the checkbox column is a spacer on it for the same reason (see TaskRowLine).
       */
      const extendTo = (i: number) => {
        const target = at(i);
        if (target?.kind === "row" && !target.row.ghost) toggleSelect(target.row.issue.id);
        if (target) goToKey(target.key);
      };

      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          if (event.shiftKey) extendTo(index + 1);
          else goToKey(at(index + 1)!.key);
          return;

        case "ArrowUp":
          event.preventDefault();
          if (event.shiftKey) extendTo(index - 1);
          else goToKey(at(index - 1)!.key);
          return;

        case "ArrowRight": {
          event.preventDefault();
          if (item.kind === "group") {
            if (expansion.isGroupCollapsed(item.group)) expansion.toggleGroup(item.group);
            else goToKey(at(index + 1)!.key);
            return;
          }
          const { row } = item;
          if (row.hasChildren && !row.isExpanded) expansion.toggleRow(row.issue, false);
          // Already open (or a leaf): step into the subtree, which is the next row.
          else if (row.hasChildren) goToKey(at(index + 1)!.key);
          return;
        }

        case "ArrowLeft": {
          event.preventDefault();
          if (item.kind === "group") {
            if (!expansion.isGroupCollapsed(item.group)) expansion.toggleGroup(item.group);
            return;
          }
          const { row } = item;
          if (row.hasChildren && row.isExpanded) {
            expansion.toggleRow(row.issue, true);
            return;
          }
          // Collapsed or a leaf: walk back to the nearest shallower row, i.e. the parent.
          for (let i = index - 1; i >= 0; i--) {
            const candidate = nav[i]!;
            if (candidate.kind === "group" || candidate.row.depth < row.depth) {
              goToKey(candidate.key);
              return;
            }
          }
          return;
        }

        case "Enter":
          if (!onRowItself(event)) return;
          event.preventDefault();
          if (item.kind === "group") expansion.toggleGroup(item.group);
          else openIssue(item.row);
          return;

        case " ":
          // The other half of the ghost's selection guard — see `extendTo` above.
          if (item.kind !== "row" || item.row.ghost || !onRowItself(event)) return;
          event.preventDefault();
          toggleSelect(item.row.issue.id);
          return;

        case "Home":
          event.preventDefault();
          goToKey(nav[0]!.key);
          return;

        case "End":
          event.preventDefault();
          goToKey(nav[nav.length - 1]!.key);
          return;

        case "Escape":
          // Two meanings, in the order that keeps Escape predictable: it always undoes the
          // most recent, most reversible thing first. Clearing a selection you cannot see
          // the effect of would be worse than closing the drawer you are looking at.
          event.preventDefault();
          if (selected.size > 0) setSelected(new Set());
          else onCloseDrawer();
          return;

        default:
          return;
      }
    },
    [nav, expansion, goToKey, toggleSelect, openIssue, selected.size, setSelected, onCloseDrawer],
  );

  /**
   * One row, wherever it sits. `index` is its position in the keyboard sequence.
   *
   * `caption` is the Waiting section's "who this row waits on" (STA-118). It is a per-row
   * string rather than a second element, because it has to travel inside the row: the
   * separate caption ROW it replaced gave every waiting item its own hairline and a 53px
   * pitch against the 36px of Up next and In flight.
   *
   * The `?? captions` fallback (Q2, STA-144) is what makes the gate caption appear in
   * FLAT and STATUS modes as well as pickup order: every path into a row goes through
   * this one function, so there is exactly one place the two sources are reconciled and
   * no shape can be taught about one and not the other. Section beats row — see the
   * `captions` prop.
   */
  /** Where each key sits in `nav`: what a row's keyboard handler needs to know about itself. */
  const navIndex = useMemo(() => new Map(nav.map((item, i) => [item.key, i])), [nav]);

  /*
   * ONE SET OF HANDLERS PER ROW, FOR THE LIFE OF THE LIST. Each one looks the row up when it
   * runs, through `latest`, so it never goes stale and never changes identity — which is
   * what lets `TaskRowLine`'s memo skip every row a keystroke, a poll or a focus move did not
   * touch. Fresh closures per render made every row re-render on every one of those.
   */
  const latest = useRef({ nav, navIndex, itemPositionOf, openIssue, onOpen, onOpenPage, onOpenMilestone, expansion, toggleSelect, focus, handleKey });
  latest.current = { nav, navIndex, itemPositionOf, openIssue, onOpen, onOpenPage, onOpenMilestone, expansion, toggleSelect, focus, handleKey };
  // The caller's milestone handler is often a fresh closure per render; the rows get one that is not.
  const openMilestone = useCallback(
    (identifier: string, workspace: string, horizon: boolean) => latest.current.onOpenMilestone?.(identifier, workspace, horizon),
    [],
  );
  const handlers = useRef(new Map<string, RowHandlers>());
  const handlersFor = (key: string): RowHandlers => {
    const known = handlers.current.get(key);
    if (known) return known;
    const rowOf = (): TaskRow | null => {
      const item = latest.current.nav[latest.current.navIndex.get(key) ?? -1];
      return item?.kind === "row" ? item.row : null;
    };
    const withRow = (act: (row: TaskRow) => void) => () => {
      const row = rowOf();
      if (row) act(row);
    };
    const made: RowHandlers = {
      onOpen: withRow((row) => latest.current.openIssue(row)),
      onOpenParent: (identifier) => {
        const row = rowOf();
        if (!row) return;
        // A "Part of" link names a feature: its page, once the view says whether the parent is one.
        if (latest.current.onOpenPage) latest.current.onOpenPage(row.workspace, identifier, null);
        else latest.current.onOpen(row.workspace, identifier);
      },
      onToggleExpand: withRow((row) => latest.current.expansion.toggleRow(row.issue, row.isExpanded)),
      onToggleSelect: withRow((row) => latest.current.toggleSelect(row.issue.id)),
      onToggleGroup: () => {
        const item = latest.current.nav[latest.current.navIndex.get(key) ?? -1];
        if (item?.kind === "group") latest.current.expansion.toggleGroup(item.group);
      },
      onFocus: () => latest.current.focus.set(key),
      onKeyDown: (event) => {
        const index = latest.current.navIndex.get(key);
        if (index !== undefined) latest.current.handleKey(event, index);
      },
      actionsMenu: (trigger, control) => {
        const row = rowOf();
        return row && <RowMenus.Consumer>{({ actions }) => actions?.(row, trigger, control)}</RowMenus.Consumer>;
      },
      statusMenu: (trigger, control) => {
        const row = rowOf();
        return row && <RowMenus.Consumer>{({ status }) => status?.(row, trigger, control)}</RowMenus.Consumer>;
      },
    };
    handlers.current.set(key, made);
    return made;
  };

  // Keep a single tab stop inside the rendered slice even if the user scrolled away from `activeKey`.
  const tabKey = useMemo(() => {
    if (!activeKey) return null;
    if (shape.kind === "flat" && flatWindow?.virtualized) {
      const idx = navIndex.get(activeKey);
      if (idx !== undefined && idx >= flatWindow.start && idx < flatWindow.end) return activeKey;
      const firstRow = shape.rows[flatWindow.start];
      return firstRow ? navKeyOf(firstRow) : activeKey;
    }
    if (shape.kind !== "flat" && groupedWindow?.virtualized) {
      for (const slice of groupedWindow.slices) {
        const section = sections[slice.index]!;
        if (!section.headedByRow && `group:${section.key}` === activeKey) return activeKey;
        if (!expansion.isGroupCollapsed(section.key)) {
          for (let i = slice.rowStart; i < slice.rowEnd; i++) {
            const row = section.rows[i];
            if (row && navKeyOf(row) === activeKey) return activeKey;
          }
        }
      }
      const firstSlice = groupedWindow.slices[0];
      if (firstSlice) {
        const firstSection = sections[firstSlice.index]!;
        if (!firstSection.headedByRow) return `group:${firstSection.key}`;
        const firstRow = firstSection.rows[firstSlice.rowStart];
        if (firstRow) return navKeyOf(firstRow);
      }
    }
    return activeKey;
  }, [activeKey, shape, flatWindow, groupedWindow, navIndex, sections, expansion]);

  const renderRow = (row: TaskRow, caption?: string) => {
    const key = navKeyOf(row);
    const on = handlersFor(key);
    const notice = rowNotice?.(row) ?? null;
    const line = (
    <TaskRowLine
      key={row.issue.id}
      row={row}
      config={config}
      caption={caption ?? captions?.get(row.issue.id)}
      semantics="grid"
      isExpanded={row.isExpanded}
      isSelected={selected.has(row.issue.id)}
      isCurrent={currentRef === row.issue.identifier}
      isFocused={tabKey === row.issue.id}
      now={now}
      onOpen={on.onOpen}
      onOpenParent={on.onOpenParent}
      onOpenMilestone={onOpenMilestone ? openMilestone : undefined}
      actionsMenu={rowActionsMenu ? on.actionsMenu : undefined}
      statusMenu={rowStatusMenu ? on.statusMenu : undefined}
      onToggleExpand={on.onToggleExpand}
      onToggleSelect={on.onToggleSelect}
      onFocus={on.onFocus}
      onKeyDown={on.onKeyDown}
      registerRef={focus.register(key)}
    />
    );
    if (!notice) return line;
    return (
      <Fragment key={row.issue.id}>
        {line}
        {notice}
      </Fragment>
    );
  };

  /**
   * A GHOST PARENT CONTEXT ROW — O3c (STA-128), rewritten by O8c (STA-151).
   *
   * It is an ordinary row now, and that is the ticket: the same component, the same
   * chevron, the same keyboard handler, the same per-issue expansion state. What still
   * makes it a ghost is what the MODEL says about it (dimmed, uncounted, out of
   * `visibleOrder`) plus the two props it is still not given:
   *
   *   NO `isSelected`/`onToggleSelect`. It is not in this bucket, so it cannot be part of
   *   a selection made in it. `handleKey` guards the keyboard half.
   *   NO `isCurrent`. The drawer's highlight belongs on the parent's REAL row, in the
   *   group its own status put it in; lighting up both says one ticket is in two groups.
   *
   * `onOpen` is the "clicking the title opens the parent" half and needs nothing special:
   * the ghost carries the parent's identifier and the child's workspace, and `parentId` is
   * intra-workspace by construction. The chevron `stopPropagation`s, so the fold does not
   * also open the drawer.
   *
   * Both keys are prefixed — the React key and the roving-focus key, through `navKeyOf`.
   * A ghost's `issue.id` is a real row's id and the two are on the page at once.
   */
  const renderGhost = (row: TaskRow) => {
    const key = navKeyOf(row);
    const on = handlersFor(key);
    return (
      <TaskRowLine
        key={key}
        row={row}
        config={config}
        semantics="grid"
        isExpanded={row.isExpanded}
        isFocused={tabKey === key}
        now={now}
        onOpen={on.onOpen}
        onToggleExpand={on.onToggleExpand}
        onFocus={on.onFocus}
        onKeyDown={on.onKeyDown}
        registerRef={focus.register(key)}
      />
    );
  };

  const menus = useMemo(() => ({ actions: rowActionsMenu, status: rowStatusMenu }), [rowActionsMenu, rowStatusMenu]);
  const tree = (
    <div
      ref={rootRef}
      role="treegrid"
      aria-label="Issues"
      className="staple-tree"
      data-mode={mode}
      data-group-by={groupBy}
      data-density={config.density}
      data-desk={desk ? "" : undefined}
      data-selecting={selected.size > 0 ? "true" : undefined}
    >
      {shape.kind === "flat" ? (
        // Still a treegrid: flat mode removes the STATUS axis, not the hierarchy. A parent
        // and its children nest exactly as they do inside a group, which is the whole reason
        // this is the better default.
        <div role="rowgroup" className="staple-group staple-group-flat">
          {flatWindow?.virtualized && flatWindow.topSpacer > 0 ? (
            <div aria-hidden="true" data-virtual-spacer="top" style={{ height: flatWindow.topSpacer }} />
          ) : null}
          {(flatWindow?.virtualized
            ? shape.rows.slice(flatWindow.start, flatWindow.end)
            : shape.rows
          ).map((row) => renderRow(row))}
          {flatWindow?.virtualized && flatWindow.bottomSpacer > 0 ? (
            <div aria-hidden="true" data-virtual-spacer="bottom" style={{ height: flatWindow.bottomSpacer }} />
          ) : null}
        </div>
      ) : (
        /**
         * BOTH grouped shapes render through here. They differ only in what a section is
         * called, which glyph it wears, and whether its rows carry a "waiting on" line —
         * the fold, the keyboard index, the `inert` body and the animation are identical.
         * Duplicating this block per axis is exactly how two sections quietly stop
         * behaving the same way six months from now.
         */
        <>
          {groupedWindow?.virtualized && groupedWindow.topSpacer > 0 ? (
            <div aria-hidden="true" data-virtual-spacer="top" style={{ height: groupedWindow.topSpacer }} />
          ) : null}
          {(groupedWindow?.slices ?? []).map((slice) => {
            const section = sections[slice.index]!;
            /*
             * O8d (STA-152). A section whose head is a ROW never folds as a group and never
             * takes a header index — both mirrored from `nav` above, and both read off the
             * same `headedByRow` the model published, so the render and the keyboard sequence
             * cannot drift apart about how many stops this section has.
             */
            const collapsed = !section.headedByRow && expansion.isGroupCollapsed(section.key);
            const headerKey = `group:${section.key}`;
            const header = handlersFor(headerKey);
            const visibleRows = collapsed
              ? null
              : groupedWindow?.virtualized
                ? section.rows.slice(slice.rowStart, slice.rowEnd)
                : section.rows;

            return (
              <div
                role="rowgroup"
                key={section.key}
                className="staple-group"
                /* The key was only ever addressable through the header's `data-status`. With
                   no header there is nothing to address, so it moves to the group itself —
                   for a test, an evidence script, or the browser. */
                data-group-key={section.key}
                data-headed-by-row={section.headedByRow ? "true" : undefined}
              >
                {section.headedByRow ? null : (
                  <GroupHeader
                    groupKey={section.key}
                    label={section.label}
                    prefix={section.prefix}
                    icon={section.icon}
                    hint={section.hint}
                    count={section.count}
                    progress={section.progress}
                    collapsed={collapsed}
                    focused={tabKey === headerKey}
                    onToggle={header.onToggleGroup}
                    onFocus={header.onFocus}
                    onKeyDown={header.onKeyDown}
                    registerRef={focus.register(headerKey)}
                  />
                )}

                {/*
                  The body stays while folded, `inert` — out of the tab order AND the
                  accessibility tree in one attribute — but its ROWS do not: a folded group of
                  two hundred tasks is two hundred rows nobody can see, laid out and re-rendered
                  on every poll. Unfolding mounts them, and the height transition still runs
                  from the body's collapsed track to its open one.
                */}
                <div
                  className="staple-group-body"
                  data-collapsed={collapsed}
                  inert={collapsed}
                  aria-hidden={collapsed || undefined}
                >
                  <div className="staple-group-rows">
                    {collapsed ? null : (
                      <>
                        {groupedWindow?.virtualized && slice.rowTopSpacer > 0 ? (
                          <div aria-hidden="true" data-virtual-spacer="row-top" style={{ height: slice.rowTopSpacer }} />
                        ) : null}
                        {visibleRows?.map((row) => {
                          if (row.ghost) return renderGhost(row);
                          return renderRow(row, section.waitingOn?.get(row.issue.id));
                        })}
                        {groupedWindow?.virtualized && slice.rowBottomSpacer > 0 ? (
                          <div aria-hidden="true" data-virtual-spacer="row-bottom" style={{ height: slice.rowBottomSpacer }} />
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {groupedWindow?.virtualized && groupedWindow.bottomSpacer > 0 ? (
            <div aria-hidden="true" data-virtual-spacer="bottom" style={{ height: groupedWindow.bottomSpacer }} />
          ) : null}
        </>
      )}
    </div>
  );
  return <RowMenus.Provider value={menus}>{tree}</RowMenus.Provider>;
}
