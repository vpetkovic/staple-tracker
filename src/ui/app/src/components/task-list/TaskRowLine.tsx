import { ExternalLinkBadges } from "@/integrations/ExternalLinkBadges";
/**
 * THE task row — R4 (STA-102), and originally V5 (STA-97) §3, §4, §11, §12, §13.
 *
 * The brief in one line: NOBODY SHOULD HAVE TO OPEN A TASK TO SEE ITS STATE. The row is the
 * product; the drawer is for editing, not for finding out. Thirteen elements, and each one
 * has to earn its width — if an element is absent it occupies no space, except the columns
 * that must align down the whole list (select, disclosure, priority, identifier) plus the
 * actions slot. Alignment is worth reserved space; garnish is not.
 *
 * ── WHAT R4 CHANGED, AND WHAT IT DID NOT ──────────────────────────────────────────────
 *
 * This file used to be `views/tree/IssueRowLine.tsx` and could only ever be a tree row. It
 * now takes a `TaskListConfig` (see config.ts) and serves three containers: the tree, the
 * detail panel's children list, and the command palette. NOTHING about the tree's rendering
 * changed — the `tree` preset is the old behaviour, element for element and class for class,
 * which is why STA-97's evidence script still passes against it unmodified.
 *
 * The two things that are genuinely new:
 *
 *   COLUMNS. An element that is off is ABSENT FROM THE DOM. Not `display: none`, not a
 *   reserved invisible box — in a 420px drawer, reserved width is width stolen from the
 *   title, which is the one element that always wants more.
 *
 *   SEMANTICS. `grid` is a treegrid row; `list` is an option in a listbox; `bare` renders
 *   the line with no role and no tab stop at all, for a host like cmdk that already owns
 *   both. A treegrid row inside a detail panel that is not a treegrid is a lie told to a
 *   screen reader, and it is the sort of lie that only shows up in an audit.
 *
 * ── IT IS NOT A <button>, AND THAT IS NOT A NICETY ────────────────────────────────────
 *
 * The original row was a `<button>` wrapping its content. This one can contain a checkbox, a
 * chevron, a breadcrumb, and a PR anchor — interactive elements nested inside a button is
 * invalid HTML, and browsers genuinely disagree about the nested hit areas. It stays a div
 * in every preset, including the ones where no nested interactive survives, because one
 * markup shape that is always correct beats two that are each correct sometimes.
 *
 * ── NOTHING SHIFTS ON HOVER ───────────────────────────────────────────────────────────
 *
 * The checkbox and the `⋯` fade in on hover and focus-within, and both hold their space
 * permanently. If a title reflows when the pointer crosses a row, the build is wrong — and
 * at 36px with a hairline separator, even a 1px shift reads as the whole list twitching.
 * For the same reason the row transitions `background-color` and `opacity` only, never a
 * transform and never a layout property.
 */
import { memo, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useVocabulary } from "@/lib/settings";
import { VoidedBadge } from "@/components/voided/VoidedBadge";
import { DependencyBadges } from "./DependencyBadges";
import { KindGlyph } from "./KindGlyph";
import { LabelPills } from "./LabelPills";
import { ParentRollupBar } from "./ParentRollup";
import { PrBadge } from "./PrBadge";
import { isSubtreeSet, rowEntry, worstChecks } from "@/integrations/pull-requests";
import { PrioritySignal } from "./PrioritySignal";
import { AxesCompactChip, DeskPickupCue, HorizonCompactChip, HorizonCue, MilestoneChip, MilestoneCue, PickupCue, PickupPill } from "./RowCues";
import { rowAxisCues, rowMilestoneCue } from "./row-cues";
import { StatusIcon } from "./StatusIcon";
import { Avatar, RowClaimSlot } from "./WorkingPill";
import { AutopilotBadge } from "@/components/autopilot/AutopilotBadge";
import { WorklogCue } from "./WorklogCue";
import { WhoCue } from "./WhoCue";
import { FlowCueButton } from "@/components/flows/FlowCueButton";
import "./desktop-row.css";
import type { TaskListConfig } from "./config";
import { useLongPress } from "./long-press";
import { elbowWidth, guideX, indentPx, isSubtask, ROW_PAD_LEFT, type TaskRow } from "./model";
import { formatRowDate } from "./row-date";
import { FULL_ROW_PLAN, type RowGeometry } from "./row-layout";

function Chevron() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path
        d="M4.2 2.4 L8.2 6 L4.2 9.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The three dots. Hand-rolled for the reason `Chevron` and `SubtaskGlyph` are — at 14px a
 * 24-unit lucide glyph needs a size override — and hoisted out of the row so the menu
 * trigger and the open-details button cannot drift into two different `⋯`.
 */
function ActionsDots() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <circle cx="3" cy="7" r="1.2" fill="currentColor" />
      <circle cx="7" cy="7" r="1.2" fill="currentColor" />
      <circle cx="11" cy="7" r="1.2" fill="currentColor" />
    </svg>
  );
}

/**
 * The desktop row's labels: a label that only restates the priority the row already draws
 * (`p1`, `priority:high`) is left off when the priority column is on. It stays on the task.
 */
export function deskLabels(labels: readonly string[], priorityShown: boolean): string[] {
  return priorityShown ? labels.filter((label) => !/^(p[0-4]|priority[:=/-].+)$/i.test(label.trim())) : [...labels];
}

/** "Open this task" — the desktop row's second quick action. */
function OpenArrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
      <path
        d="M4.5 9.5 L9.5 4.5 M5.2 4.5 H9.5 V8.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * "This belongs to something" — O5 (STA-137).
 *
 * A ring, a rounded elbow, a node: the shape of a thing hanging off another thing. It is
 * VP's reference drawn at 12 units, minus the reference's colour, because nothing else in
 * the identifier cluster carries a hue and a single green glyph there would read as a status
 * rather than as a relation.
 *
 * Hand-rolled rather than lucide, for the same two reasons `Chevron` and the actions dots
 * are: at 12px a 24-unit glyph needs the size override the group headers had to invent
 * (`--group-icon-size`), and the stroke weight here has to match a hairline elbow drawn one
 * column to the left, which a stock icon has no reason to agree with.
 */
function SubtaskGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <circle cx="3.6" cy="3.5" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M3.6 6.5 V8.4 A1.4 1.4 0 0 0 5 9.8 H6.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <circle cx="8.9" cy="9.8" r="1.5" fill="currentColor" />
    </svg>
  );
}

/**
 * Rails and the elbow, as absolutely-positioned bordered divs.
 *
 * BORDERS, NOT SVG. Rows are 36px, the list will be long, and it will eventually be
 * virtualised. Two bordered divs per level cost nothing and survive being recycled by a
 * windowing library; a per-row `<svg>` does not.
 *
 * `guides[i]` answers "does a rail continue below this row at level i". The last entry is
 * this row's own level: true means more siblings follow, so the vertical carries on past
 * the elbow to the bottom of the row. False is what makes the elbow read as a terminal.
 */
function Connectors({
  guides,
  hasSelectColumn,
  geometry,
}: {
  guides: boolean[];
  hasSelectColumn: boolean;
  geometry: RowGeometry;
}) {
  if (guides.length === 0) return null;
  const own = guides.length - 1;

  return (
    <span aria-hidden="true" className="staple-row-guides">
      {guides.slice(0, own).map((continues, level) =>
        continues ? (
          <span
            key={level}
            className="staple-guide-rail"
            style={{ left: guideX(level, hasSelectColumn, geometry) }}
          />
        ) : null,
      )}
      <span className="staple-guide-elbow" style={{ left: guideX(own, hasSelectColumn, geometry) }} />
      {guides[own] ? (
        <span
          key="own"
          className="staple-guide-rail staple-guide-rail-lower"
          style={{ left: guideX(own, hasSelectColumn, geometry) }}
        />
      ) : null}
    </span>
  );
}

/**
 * Who owns the role and the tab stop.
 *
 *   grid — a `role="row"` in a `role="treegrid"`, content inside one `role="gridcell"`.
 *   list — a `role="option"` in a `role="listbox"`. Same roving tab stop, no cell.
 *   bare — nothing. The host (cmdk's `CommandItem`, today) is already the option and
 *          already owns focus; adding a second role would nest two options.
 */
export type TaskRowSemantics = "grid" | "list" | "bare";

/**
 * The row's own hold on its menu, so a long-press on a phone can open the same menu the `⋯`
 * opens. A caller that ignores it still gets a working `⋯`; it only loses the long-press.
 */
export interface RowMenuControl {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export interface TaskRowLineProps {
  row: TaskRow;
  config: TaskListConfig;
  now: Date;
  semantics?: TaskRowSemantics;
  isExpanded?: boolean;
  isSelected?: boolean;
  /** Open in the detail drawer — "I am looking at this". */
  isCurrent?: boolean;
  /** Holds the list's single tabIndex=0. */
  isFocused?: boolean;
  /** Any row selected anywhere: every checkbox becomes visible. */
  anySelected?: boolean;
  /**
   * ONE muted trailing sentence about this row, inside the title cell — STA-118.
   *
   * Additive and per-ROW, which is why it is not a column: a column is a decision the
   * CONTAINER makes for every row it draws ("this surface is too narrow for the date"),
   * and this is a fact only some rows have ("waiting on VP: …", "blocked by STA-61").
   * Undefined means ABSENT FROM THE DOM, per the column rule above — the row's height is
   * identical with and without it, which is the whole point of putting it in the title
   * cell rather than under the row.
   *
   * It shares the title's `minmax(0, 1fr)` track, so it can only ever eat space the title
   * was going to have; it cannot push the meta cluster or collide with it at any width.
   * Truncated with an ellipsis, full text in `title` — the same bargain the title itself
   * makes one element to the left.
   */
  caption?: string;
  onOpen?: () => void;
  onOpenParent?: (identifier: string) => void;
  /**
   * R4c (STA-188). Open the Milestones view with this milestone focused. Absent on every
   * surface that has no view to route to — the marker still renders and still names the
   * milestone in its tooltip; only the navigation is missing, which is honest. The row's
   * workspace rides along, because on All workspaces the milestone is that workspace's, and
   * whether the marker names a horizon, which opens where the plan shows it.
   */
  onOpenMilestone?: (identifier: string, workspace: string, horizon: boolean) => void;
  onToggleExpand?: () => void;
  /**
   * THE `⋯` AS A MENU — the slot V5 promised and left empty.
   *
   * This component does not know what a menu IS, deliberately: it hands the caller a
   * ready-made trigger button — correct class, correct accessible name, `stopPropagation`
   * already wired so opening a menu never also opens the drawer — and the caller wraps it in
   * whatever it wants. That keeps `components/ui/dropdown-menu` out of the row's imports,
   * which matters because the row is rendered by the palette and by static-markup tests that
   * have no business pulling in a portal.
   *
   * Absent means the `⋯` keeps its original behaviour exactly: it opens the detail drawer,
   * which is what every surface without a menu still wants.
   */
  actionsMenu?: (trigger: ReactNode, control: RowMenuControl) => ReactNode;
  /**
   * The desktop row's quick status action. Like `actionsMenu`, a builder: the row hands over
   * a ready-made trigger and the caller wraps it in a menu that knows how to write. Absent
   * means the row draws no status action (a read-only surface).
   */
  statusMenu?: (trigger: ReactNode, control: RowMenuControl) => ReactNode;
  onToggleSelect?: () => void;
  onFocus?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  registerRef?: (element: HTMLDivElement | null) => void;
}

/**
 * Two values the same for a row's purposes: identical, or plain arrays/objects whose members
 * are (a few levels down). A list rebuilds its rows on every keystroke of a search, and a
 * rebuilt row is a new object holding the same issue, the same guides and the same rollup;
 * comparing by identity alone would re-render every row the search kept.
 */
function sameValue(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true;
  if (depth === 0 || typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameValue(item, b[i], depth - 1));
  }
  if (Array.isArray(b) || Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => key in right && sameValue(left[key], right[key], depth - 1));
}

/** `React.memo`'s test: every prop identical, except the row, which is compared by value. */
export function sameRowLineProps(prev: TaskRowLineProps, next: TaskRowLineProps): boolean {
  const keys = Object.keys(next) as (keyof TaskRowLineProps)[];
  if (keys.length !== Object.keys(prev).length) return false;
  return keys.every((key) => (key === "row" ? sameValue(prev.row, next.row, 3) : prev[key] === next[key]));
}

/**
 * A row's menu before it has ever opened is its trigger alone: the same button, wearing the
 * attributes the menu's trigger would, whose click opens it. A menu root per row of a long
 * list costs more than the row, so the menu mounts on first use and then stays mounted,
 * which keeps focus returning to its trigger on close.
 */
function useDeferredMenu(open: boolean, setOpen: (open: boolean) => void) {
  const [used, setUsed] = useState(open);
  if (open && !used) setUsed(true);
  const live = used || open;
  return {
    live,
    /** Spread onto the trigger. */
    trigger: live
      ? { onClick: (event: MouseEvent) => event.stopPropagation() }
      : {
          "aria-haspopup": "menu" as const,
          "aria-expanded": false,
          "data-state": "closed",
          onClick: (event: MouseEvent) => {
            // The row's own onClick is one element up and would open the drawer on the way past.
            event.stopPropagation();
            setOpen(true);
          },
        },
    /** The menu once it is live; until then the trigger alone. */
    render: (
      menu: ((trigger: ReactNode, control: RowMenuControl) => ReactNode) | undefined,
      trigger: ReactNode,
      control: RowMenuControl,
    ): ReactNode => (menu ? (live ? menu(trigger, control) : trigger) : null),
  };
}

export const TaskRowLine = memo(TaskRowLineBody, sameRowLineProps);

function TaskRowLineBody({
  row,
  config,
  now,
  semantics = "grid",
  isExpanded = false,
  isSelected = false,
  isCurrent = false,
  isFocused = false,
  anySelected = false,
  caption,
  onOpen,
  onOpenParent,
  onOpenMilestone,
  onToggleExpand,
  actionsMenu,
  statusMenu,
  onToggleSelect,
  onFocus,
  onKeyDown,
  registerRef,
}: TaskRowLineProps) {
  // Memoized, so a vocabulary change has to reach the row's status and kind marks directly.
  useVocabulary();
  const { issue, claim, depth, hasChildren, childCount, guides, breadcrumb, rollup } = row;
  /**
   * R4c (STA-188). Absent on every surface that has not joined the pickup queue — the
   * palette, the detail panel, a fixture — so the cues are gated on the DATA rather than on
   * a column switch. A container that has nothing to say draws nothing, per the column rule
   * at the top of this file.
   */
  const cues = row.cues ?? null;
  /**
   * The unified workflow draws the horizon and the milestone as two cues (`rowAxisCues`, read off
   * the row: the server sends `milestones` only while it is on). Without it, one marker as before.
   */
  const axes = rowAxisCues(row);
  const milestoneCue = axes ? null : rowMilestoneCue(row);
  const openMilestone = onOpenMilestone ? (identifier: string) => onOpenMilestone(identifier, row.workspace, milestoneCue?.horizon === true) : undefined;
  const openHorizon = onOpenMilestone ? (identifier: string) => onOpenMilestone(identifier, row.workspace, true) : undefined;
  const openPlainMilestone = onOpenMilestone ? (identifier: string) => onOpenMilestone(identifier, row.workspace, false) : undefined;
  const { columns, labelMax } = config;
  /**
   * What this width keeps — row-layout.ts. Every element below that the ladder can drop is
   * gated on the plan AND its column: the column is the container's decision ("this surface
   * never shows a date"), the plan is the width's ("not at 390px").
   */
  const plan = config.plan ?? FULL_ROW_PLAN;
  /**
   * The pull request badge draws this row's pull requests; the counted link badge then leaves
   * them out. A parent's subtree set keeps its badge on a phone held upright, folded to a glyph
   * and the total: the counted link badge that would stand in knows only the parent's own.
   */
  const prBadge = Boolean(columns.pr && row.pullRequests?.length && (plan.prBadge || isSubtreeSet(row.pullRequests, issue.identifier, row.pullRequestCounts)));
  /** Last of the signals. The server sends a place only for a row that wears a cue, so any other row has no element here. */
  const flowCue = columns.flow && row.flow && !row.ghost ? <FlowCueButton row flow={row.flow} workspace={row.workspace} issueRef={issue.identifier} name={plan.stageName} /> : null;
  /** Without the badge, the counted link badge carries the checks mark for the row's pull requests. */
  const prChecks = prBadge ? null : worstChecks((row.pullRequests ?? []).map((pr) => rowEntry(pr, issue.identifier)));
  /**
   * On a compact row the claim is an avatar, and when the holder IS the assignee the second
   * avatar would repeat the same initials beside it. One is drawn; the claim's carries more.
   */
  const claimHolder = claim?.heldBy ?? issue.checkoutAgent;
  const geometry = plan.geometry;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuControl: RowMenuControl = { open: menuOpen, onOpenChange: setMenuOpen };
  const [statusOpen, setStatusOpen] = useState(false);
  const statusControl: RowMenuControl = { open: statusOpen, onOpenChange: setStatusOpen };
  const actionsDeferred = useDeferredMenu(menuOpen, setMenuOpen);
  const statusDeferred = useDeferredMenu(statusOpen, setStatusOpen);
  // Long-press opens the row's menu on touch. Only where there IS a menu: a row whose `⋯`
  // would only open the drawer already does that on a plain tap.
  // `bare` rows get it too: the Queue's plan rows are bare (the reorder list owns their
  // role) and they are the rows whose menu carries the moves.
  const longPress = useLongPress(actionsMenu ? () => setMenuOpen(true) : null);
  const collapsedParent = columns.disclosure && hasChildren && !isExpanded;
  const bare = semantics === "bare";
  /**
   * ── THE GHOST VARIANT — O3c (STA-128) ────────────────────────────────────────────────
   *
   * A parent that is not in this bucket, drawn inside it so the children that ARE can nest
   * under it. It is CONTEXT, not content: dimmed, absent from the group's count and from
   * `visibleOrder`, and it opens the PARENT when clicked — which is what the row's own
   * `onClick` already does.
   *
   * ── WHAT O8c (STA-151) CHANGED ────────────────────────────────────────────────────────
   *
   * IT FOLDS. O3c replaced the chevron with a static glyph because "a fold on a ghost
   * would remove real rows from the group they belong to". STA-148 rejects the premise:
   * a group is a way of DISPLAYING rows, so a fold hides rows from the display and changes
   * nothing about membership — and the group's `count` is `bucket.length`, which no fold
   * can reach. The chevron is now the ordinary button, wearing the ordinary label, driven
   * by the ordinary per-issue expansion state, so folding this bracket and folding the
   * parent's own row in the flat view are one act recorded once.
   *
   * TWO elements still come off, and each for a reason that survived that argument:
   *
   *   THE CHECKBOX. A ghost is not in this bucket, so it cannot be part of a selection
   *   made in it.
   *
   *   THE `⋯`. It is a second way to do the one thing the whole row already does.
   *
   * Everything else the parent genuinely has, it shows, dimmed — a context row that
   * abbreviated the parent's status or age would be worse than no context row. What it
   * does NOT show is a claim: the model gives a ghost `claim: null` deliberately, so
   * `RowClaimSlot` renders nothing and the parent's own row stays the single place its
   * liveness is written down. See views/tree/tree-model.ts.
   */
  const ghost = row.ghost === true;
  /**
   * PHONE ROWS (row-layout.ts, the 480px rung): the identifier column goes — the sheet's
   * header carries it and the row keeps it as screen-reader text — and a plain task's kind
   * glyph goes with it. Any other kind keeps its glyph, moved to the front of the title.
   */
  const idColumn = columns.identifier && plan.identifier;
  /**
   * THE DESKTOP ROW (config.ts `desk`). Only on a `line` plan: a compact plan is the phone,
   * and the phone row stays exactly as shipped.
   */
  const desk = config.desk === true && plan.layout === "line";
  const kindGlyph = plan.plainKindGlyph || issue.kind !== "task" ? <KindGlyph kind={issue.kind} /> : null;
  /**
   * On the desktop row the identifier column holds the identifier alone, so every
   * identifier in the list shares one left edge. A kind that says something (an epic, a
   * bug) leads the title instead; a plain task says nothing and draws nothing.
   */
  const deskKind = desk && issue.kind !== "task" ? <KindGlyph kind={issue.kind} /> : null;
  const relationText = (
    <>
      {isSubtask(row) ? <span className="sr-only">Subtask</span> : null}
      {ghost ? <span className="sr-only"> parent shown for context</span> : null}
    </>
  );

  const cell = (
    <div role={semantics === "grid" ? "gridcell" : undefined} className="staple-row-cell">
      {columns.select ? (
        ghost ? (
          /* The column is a GRID TRACK, so the element cannot simply be dropped — the
             chevron would slide into the select column and every glyph on this one row
             would sit a track left of the list it is inside. A spacer keeps the geometry
             and removes the affordance, which is the only combination that is correct. */
          <span className="staple-row-check-spacer" aria-hidden="true" />
        ) : (
          <input
            type="checkbox"
            data-slot="checkbox"
            className="staple-row-check"
            checked={isSelected}
            aria-label={`Select ${issue.identifier}`}
            onClick={(event) => event.stopPropagation()}
            onChange={() => onToggleSelect?.()}
          />
        )
      ) : null}

      {/*
        NO `ghost` BRANCH HERE — O8c (STA-151). O3c drew a static glyph, on the grounds
        that a fold would take real rows out of the group they belong to. STA-148 answers
        that a group is a way of DISPLAYING rows: a fold hides rows from the display and
        changes nothing about membership, and the group's `count` is `bucket.length`,
        which no fold can reach. So the ghost gets the ordinary chevron, with the ordinary
        label — one control, not two that look alike and behave differently.

        The `stopPropagation` below is what keeps "the chevron folds, the rest of the row
        opens the parent" true on a ghost without a second rule for it.
      */}
      {columns.disclosure ? (
        hasChildren ? (
          <button
            type="button"
            className="staple-row-chevron"
            data-expanded={isExpanded}
            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${issue.identifier}`}
            // Without this the chevron toggles AND opens the drawer.
            onClick={(event) => {
              event.stopPropagation();
              onToggleExpand?.();
            }}
          >
            <Chevron />
          </button>
        ) : (
          <span className="staple-row-chevron-spacer" aria-hidden="true" />
        )
      ) : null}

      {columns.priority ? <PrioritySignal priority={issue.priority} /> : null}

      {/*
        NO WORKSPACE PREFIX CHIP HERE, and this is a deliberate departure from spec §6.3.
        The spec asks for a 3-char workspace chip before the identifier in hub mode. Built
        as written it renders `STA STA-22` and `WOR WOR-1`, because a staple identifier IS
        `${prefix}-${n}` — the chip is the first three characters of the thing it sits next
        to. The workspace PILL below is a different element for a different reason: it
        carries the slug, which the prefix does not, and it is only on where a surface
        mixes workspaces with no heading to say so. See config.ts.
      */}
      {/*
        THE IDENTIFIER CLUSTER, not a bare label — O5 (STA-137).

        The connector glyph goes INSIDE this box rather than in a grid track of its own,
        because a new track changes the column template for all three presets and every §14
        breakpoint at once to say one thing about one row. This element was already a
        `display:flex; gap:4px` cluster; the glyph is simply its first child.

        IT IS INLINE AND UNRESERVED, which is the shape VP asked for on review. The first cut
        held a fixed 12px slot on every row so the identifiers kept one left edge; that
        renders as an empty gap in front of every top-level identifier and costs 16px of
        title track everywhere to align something most rows do not have. A child's identifier
        therefore sits one glyph right of a top-level one until O1b (STA-125) gives every row
        a real kind glyph and restores the edge by filling the space rather than reserving it.
      */}
      {idColumn ? (
        <span className="staple-row-id">
          {/*
            THE KIND GLYPH — O1b (STA-125). First child, so it is left of everything.

            It is here and not in a grid track of its own for the reason the connector
            glyph is: a new track changes the column template for all three presets and
            every §14 breakpoint at once. It is on EVERY row rather than on epics only,
            which is what finally pays O5's bill above — the space in front of the
            identifier is now filled rather than reserved, so `--row-id-width` could go
            back to the 76px O5 measured (see task-list.css) and every identifier in the
            list has one left edge again.

            NO `ghost` GUARD, deliberately. A dimmed epic that does not look like an epic
            defeats the point of the context row, and `.staple-row-ghost` is a single
            `opacity` rule on the row, so this dims with everything else for free. It is
            also gated on `columns.identifier` rather than on a switch of its own: every
            preset that draws an identifier wants the type of the thing it identifies,
            and the palette (R5) gets it through this component with no code of its own.
          */}
          {desk ? null : kindGlyph}
          {isSubtask(row) ? (
            <>
              {/* Compact rows drop the glyph: the indent and the guide line already draw the
                  relation, and 15px of identifier cluster is 15px of title on a phone. The
                  desktop row drops it for the same reason: the guide line says it. */}
              {plan.subtaskGlyph && !desk ? (
                <span className="staple-row-kin" data-testid="subtask-glyph" aria-hidden="true">
                  <SubtaskGlyph />
                </span>
              ) : null}
              {/* The glyph is decoration; THIS is the relation. A flat surface (the pickup
                  queue, the palette) has no indent and may have no breadcrumb chip, so
                  without this a screen reader gets no parent signal at all. */}
              <span className="sr-only">Subtask</span>
            </>
          ) : null}
          {issue.identifier}
          {/* O3c (STA-128). The dimming is the whole signal for a sighted reader and no
              signal at all for a screen reader, which would otherwise hear this parent as
              a member of a group it is not in. Said once, after the identifier, so the row
              still reads "STA-1, parent shown for context, The epic". */}
          {ghost ? <span className="sr-only"> parent shown for context</span> : null}
        </span>
      ) : null}

      {columns.status ? <StatusIcon status={issue.status} className="staple-row-status" /> : null}

      <span className="staple-row-title-cell">
        {/*
          THE TWO CUES — R4c (STA-188). First in the title cell, so they sit immediately
          right of the identifier and status cluster, which is where the ticket asks for
          them and the only place they can go without a new grid track. They cost no
          height: see RowCues.tsx.
        */}
        {columns.identifier && !idColumn ? (
          <>
            {kindGlyph ? <span className="staple-row-kind-lead">{kindGlyph}</span> : null}
            <span className="sr-only">{issue.identifier} </span>
            {relationText}
          </>
        ) : null}
        {/* A fixed slot on the desktop row, empty for a plain task, so every title in the
            list starts at one left edge whatever its kind. */}
        {desk ? (
          <span className="staple-row-kind-lead" data-kind-slot="">
            {deskKind}
          </span>
        ) : null}
        {/* The desktop row says where a task stands in the plan with the phone's plain pill
            ("Next", "Queued"), after the title, never with the marks before it. */}
        {cues?.pickup && plan.cues === "marks" && !desk ? <PickupCue cue={cues.pickup} compact={!plan.cueWords} /> : null}
        {milestoneCue && plan.milestoneMark && !desk ? <MilestoneCue cue={milestoneCue} onOpen={openMilestone} /> : null}
        {axes && plan.milestoneMark && !desk ? (
          <>
            {axes.horizon ? <HorizonCue cue={axes.horizon} onOpen={openHorizon} glyph /> : null}
            {axes.milestone ? <MilestoneChip cue={axes.milestone} others={axes.others} onOpen={openPlainMilestone} glyph /> : null}
          </>
        ) : null}
        {columns.workspace ? (
          <span className="staple-row-workspace" data-testid="workspace-pill" title={`Workspace: ${row.workspace}`}>
            {row.workspace}
          </span>
        ) : null}
        {breadcrumb ? (
          <button
            type="button"
            className="staple-row-breadcrumb"
            title={breadcrumb.title}
            aria-label={`Parent ${breadcrumb.identifier}: ${breadcrumb.title}`}
            onClick={(event) => {
              event.stopPropagation();
              onOpenParent?.(breadcrumb.identifier);
            }}
          >
            {breadcrumb.identifier} <span aria-hidden="true">›</span>
          </button>
        ) : null}
        {/* Full text in `title`, because one line plus an ellipsis is the price of a
            fixed row height and the tooltip is what pays it back. */}
        <span className="staple-row-title" title={issue.title}>
          {issue.title || <span className="staple-row-untitled">(untitled)</span>}
        </span>
        {/* Voided on one device while another worked on it: still listed, and nothing may be written to it until a person decides. */}
        {issue.voided ? <VoidedBadge voided={issue.voided} /> : null}
        {/* A collapsed parent still declares what it is hiding. `+N` is DIRECT children in
            this bucket — literally the rows the fold removed — and it stays collapsed-only,
            because "+3" printed above three visible children would be a lie. */}
        {cues?.pickup && desk ? <DeskPickupCue cue={cues.pickup} /> : null}
        {cues?.pickup && plan.cues === "pill" && !desk ? <PickupPill cue={cues.pickup} /> : null}
        {collapsedParent ? (
          desk ? (
            <span
              className="staple-row-childcount"
              data-testid="row-childcount"
              title={`${childCount} ${childCount === 1 ? "task is" : "tasks are"} folded inside this one. Open the arrow to show ${childCount === 1 ? "it" : "them"}.`}
            >
              {childCount} inside
            </span>
          ) : (
            <span className="staple-row-childcount">+{childCount}</span>
          )
        ) : null}
        {/*
          O3b (STA-127). Immediately after `+N` and inside the title cell, which is the slot
          the ticket names and the only one that can take it: the meta cluster is fixed
          content by contract, and below 720px §14 moves that cluster to line 2, which would
          strand a parent's progress away from the parent.

          BOTH STATES RENDER, and the component decides which. Collapsed gets the count, the
          bar and the child-live dot; expanded gets only the count — the bar restates rows
          that are on the screen, but the count cannot be recovered by looking, because the
          filter may be hiding some of the descendants it counts.

          A leaf has no `rollup` at all and this is absent from the DOM, per the column rule
          at the top of this file.
        */}
        {/*
          A parent whose children the filter hid all of (a milestone whose epic is done while one
          of its tasks is not) still has a count to declare: the rows are elsewhere or hidden, so
          it reads as folded — the count and the bar, the way the milestone's own page counts it.
        */}
        {columns.disclosure && rollup && (hasChildren || rollup.total > 0) ? (
          <ParentRollupBar
            rollup={rollup}
            collapsed={collapsedParent || !hasChildren}
            // R7c (STA-194): the rolled-up plan rides beside the bar only where density
            // permits — the comfortable preset. Compact rows keep the count and the bar.
            showPlan={config.density === "comfortable" && plan.rollupPlan}
            plainPlan={desk}
            progress={plan.rollup}
          />
        ) : null}
        {/* Last in the cell, so it reads as an aside on the title and never as part of it —
            and so it is the element the flexbox squeezes first when the title is long. */}
        {caption ? (
          <span className="staple-row-caption" data-testid="row-caption" title={caption}>
            {caption}
          </span>
        ) : null}
      </span>

      {desk ? (
        <span className="staple-row-meta" data-cue-cluster="">
          {/*
            ONE CUE CLUSTER. The facts that vary per row (blockers, pull request, labels, the
            handoff note) sit together and right-aligned; the two slots after them have fixed
            widths, so who is on each task and when it last moved form columns down the list.
          */}
          <span className="staple-row-signals">
            {/* A live autopilot run holds this row, works through it, or (folded) works inside it (lib/runs.ts); a ghost row shows no claim. */}
            {columns.claim && !ghost ? <AutopilotBadge workspace={row.workspace} issueId={issue.id} folded={collapsedParent} /> : null}
            {columns.deps ? <DependencyBadges row={row} merged={plan.deps === "merged"} words /> : null}
            {milestoneCue && plan.milestoneMark ? <MilestoneCue cue={milestoneCue} onOpen={openMilestone} chip /> : null}
            {axes && plan.milestoneMark ? (
              <>
                {axes.horizon ? <HorizonCue cue={axes.horizon} onOpen={openHorizon} /> : null}
                {axes.milestone ? <MilestoneChip cue={axes.milestone} others={axes.others} onOpen={openPlainMilestone} /> : null}
              </>
            ) : null}
            {columns.labels && plan.labels !== "none" ? (
              <LabelPills labels={deskLabels(issue.labels, columns.priority)} max={labelMax} />
            ) : null}
            {columns.worklog && plan.worklog ? (
              <WorklogCue worklog={row.worklog} claim={claim} checkoutAgent={issue.checkoutAgent} now={now} />
            ) : null}
            {/* Last of the signals, so the who slot and the trailing slot after them stay clean columns. */}
            <ExternalLinkBadges summary={row.externalLinks} workspace={row.workspace} issueId={issue.id} issueRef={issue.identifier} withoutPullRequests={prBadge} pullRequestChecks={prChecks} />
            {prBadge ? <PrBadge pullRequests={row.pullRequests} counts={row.pullRequestCounts} showNumber={plan.prNumber} counted={!plan.prBadge} workspace={row.workspace} issueId={issue.id} issueRef={issue.identifier} /> : null}
            {flowCue}
          </span>
          {columns.claim || columns.assignee ? (
            <WhoCue
              claim={columns.claim ? claim : null}
              checkoutAgent={columns.claim ? issue.checkoutAgent : null}
              assignee={columns.assignee ? issue.assignee : null}
              showWord={plan.workingLabel}
            />
          ) : null}
          {/*
            THE TRAILING SLOT. The date, and in the same fixed box, as wide as they are, the
            quick actions, which fade in over it on hover, keyboard focus, and on the open and
            selected rows. Swapping two things inside one box is what keeps the row from moving,
            and keeping them inside it is what leaves every cue before it reachable.
          */}
          <span className="staple-row-trail">
            {columns.date && plan.date ? (
              <time className="staple-row-date" dateTime={issue.updatedAt} title={`Last changed ${issue.updatedAt}`}>
                {formatRowDate(issue.updatedAt, now)}
              </time>
            ) : null}
            {columns.actions && !ghost ? (
              <span className="staple-row-quick" data-testid="row-quick-actions">
                {statusDeferred.render(
                  statusMenu,
                  <button
                    type="button"
                    className="staple-row-quick-btn"
                    data-quick="status"
                    aria-label={`Change status of ${issue.identifier}`}
                    aria-keyshortcuts="S"
                    title="Change status (S)"
                    // Pointer shortcuts: the keyboard opens the task with Enter and changes
                    // it there, so these do not add a tab stop to every row.
                    tabIndex={-1}
                    {...statusDeferred.trigger}
                  >
                    <StatusIcon status={issue.status} />
                  </button>,
                  statusControl,
                )}
                <button
                  type="button"
                  className="staple-row-quick-btn"
                  data-quick="open"
                  aria-label={`Open details for ${issue.identifier}`}
                  title="Open"
                  tabIndex={-1}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen?.();
                  }}
                >
                  <OpenArrow />
                </button>
                {actionsDeferred.render(
                  actionsMenu,
                  <button
                    type="button"
                    className="staple-row-actions staple-row-quick-btn"
                    data-quick="menu"
                    aria-label={`Actions for ${issue.identifier}`}
                    title="More actions"
                    {...actionsDeferred.trigger}
                  >
                    <ActionsDots />
                  </button>,
                  menuControl,
                )}
              </span>
            ) : null}
          </span>
        </span>
      ) : (
      <span className="staple-row-meta">
        {milestoneCue?.horizon && plan.horizonChip === "compact" && !desk ? <HorizonCompactChip cue={milestoneCue} onOpen={openMilestone} /> : null}
        {axes && plan.horizonChip === "compact" && !desk ? (
          <AxesCompactChip horizon={axes.horizon} milestone={axes.milestone} others={axes.others} onOpenHorizon={openHorizon} onOpenMilestone={openPlainMilestone} />
        ) : null}
        {/*
          FIRST in the meta cluster — O6 (STA-138), and therefore the element nearest the
          title. VP's reference puts the warning triangle immediately beside the priority
          mark, i.e. adjacent to the text it is about; on this row the meta cluster is
          right-aligned, so "adjacent to the title" means leading the cluster rather than
          trailing it. It also puts the two most diagnostic elements on the row furthest from
          the edge that gets clipped first.
        */}
        {columns.deps ? <DependencyBadges row={row} merged={plan.deps === "merged"} /> : null}
        {columns.labels && plan.labels !== "none" ? <LabelPills labels={issue.labels} max={labelMax} /> : null}
        {/*
          W4 (STA-116). Immediately LEFT of the claim slot, which is where §3C's mockup
          puts it and where its §14 drop position says it belongs: more diagnostic than a
          PR number, less than liveness. The adjacency is the point — "someone is on this"
          and "and here is what they wrote down" are read together or not at all.

          It must stay ABOVE `RowClaimSlot` in this list and never merge into it. The
          claim slot is the single place the liveness rule is written down; this is a
          different fact from a different clock, and the moment one component owned both
          they would start agreeing with each other instead of with the server.
        */}
        {columns.worklog && plan.worklog ? (
          <WorklogCue
            worklog={row.worklog}
            claim={claim}
            checkoutAgent={issue.checkoutAgent}
            now={now}
          />
        ) : null}
        {/* Beside the claim it qualifies: the holder is a run. The glyph alone on a phone row. */}
        {columns.claim && !ghost ? <AutopilotBadge workspace={row.workspace} issueId={issue.id} folded={collapsedParent} compact={plan.claim === "avatar"} /> : null}
        {columns.claim ? (
          <RowClaimSlot
            claim={claim}
            checkoutAgent={issue.checkoutAgent}
            variant={plan.claim}
            showLabel={plan.workingLabel}
            staleShort={plan.staleClaim === "short"}
          />
        ) : null}
        {columns.assignee && issue.assignee && !(plan.claim === "avatar" && claimHolder === issue.assignee) ? (
          <Avatar name={issue.assignee} kind="human" size={20} className="staple-row-assignee" />
        ) : null}
        <ExternalLinkBadges summary={row.externalLinks} workspace={row.workspace} issueId={issue.id} issueRef={issue.identifier} withoutPullRequests={prBadge} pullRequestChecks={prChecks} />
        {prBadge ? <PrBadge pullRequests={row.pullRequests} counts={row.pullRequestCounts} showNumber={plan.prNumber} counted={!plan.prBadge} workspace={row.workspace} issueId={issue.id} issueRef={issue.identifier} /> : null}
        {flowCue}
        {columns.date && plan.date ? (
          <time className="staple-row-date" dateTime={issue.updatedAt} title={issue.updatedAt}>
            {formatRowDate(issue.updatedAt, now)}
          </time>
        ) : null}
        {/*
          The `⋯` slot. Its 20px is reserved permanently so the date never moves when the
          pointer arrives. What it DOES is deliberately modest: this app has no row-action
          menu, and V5's job was the row, not inventing a command surface. It opens the
          same detail drawer the row does — which is a real affordance for a touch or
          keyboard user who would otherwise have to guess that the row body is clickable —
          and it will be where a real menu hangs the day one exists. Off in every narrow
          preset, where the whole row is already a single-purpose target.
        */}
        {columns.actions && ghost && plan.layout === "line" ? (
          /* Reserved, never drawn: the `⋯` is a second way to do the one thing the whole
             ghost row already does, but its 20px is what keeps this row's date aligned
             with the dates above and below it. */
          <span className="staple-row-actions-spacer" aria-hidden="true" />
        ) : null}
        {columns.actions && !ghost ? (
          actionsMenu ? (
            actionsDeferred.render(
              actionsMenu,
              <button
                type="button"
                className="staple-row-actions"
                aria-label={`Actions for ${issue.identifier}`}
                // Without the stopPropagation it carries, opening the menu ALSO opens the
                // drawer behind it — the row's own onClick is one element up.
                {...actionsDeferred.trigger}
              >
                <ActionsDots />
              </button>,
              menuControl,
            )
          ) : plan.layout === "compact" ? /* The whole row opens the details on a phone; a
               second `⋯` that does the same would only take width from the title. */ null : (
            <button
              type="button"
              className="staple-row-actions"
              aria-label={`Open details for ${issue.identifier}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpen?.();
              }}
            >
              <ActionsDots />
            </button>
          )
        ) : null}
      </span>
      )}
    </div>
  );

  return (
    <div
      ref={registerRef}
      role={semantics === "grid" ? "row" : semantics === "list" ? "option" : undefined}
      data-status={issue.status}
      data-testid="task-row"
      data-identifier={issue.identifier}
      /*
       * O3c (STA-128). The attribute a QUERY has to be able to exclude: `data-identifier`
       * is no longer unique in the document, because the same parent can be a real row in
       * its own group and a ghost in another. Anything that finds a row BY IDENTIFIER —
       * TreeGrid's scroll-into-view, an evidence script, a test — must say
       * `:not([data-ghost])` or it will act on the context copy.
       */
      data-ghost={ghost ? "true" : undefined}
      // Which columns are on drives the grid template — see task-list.css. Attributes
      // rather than an inline style, so the §14 media queries can still override the
      // whole template at the narrow breakpoints (an inline style could not be beaten).
      data-select={columns.select ? "on" : "off"}
      data-disclosure={columns.disclosure ? "on" : "off"}
      // Also on the row, not only on the list root, so a row rendered `bare` inside a host
      // that knows nothing about this module (cmdk) still gets its own geometry.
      data-density={config.density}
      data-layout={plan.layout}
      data-desk={desk ? "" : undefined}
      data-id-column={columns.identifier && !idColumn ? "off" : undefined}
      aria-level={semantics === "grid" ? depth + 1 : undefined}
      aria-expanded={semantics === "grid" && hasChildren ? isExpanded : undefined}
      // A ghost is not in this bucket, so it cannot be part of a selection made in it, and
      // `aria-selected="false"` would advertise that it could be.
      aria-selected={bare || ghost ? undefined : isSelected}
      aria-current={isCurrent ? "true" : undefined}
      // Exactly one row in the whole list is tabbable, so the list is a single tab stop and
      // arrow keys do the moving — the standard treegrid/listbox contract.
      tabIndex={bare ? undefined : isFocused ? 0 : -1}
      onClick={bare ? undefined : onOpen}
      onClickCapture={longPress.onClickCapture}
      onPointerDown={longPress.onPointerDown}
      onPointerMove={longPress.onPointerMove}
      onPointerUp={longPress.onPointerEnd}
      onPointerCancel={longPress.onPointerEnd}
      onContextMenu={longPress.onContextMenu}
      onFocus={bare ? undefined : onFocus}
      onKeyDown={
        bare
          ? undefined
          : (event) => {
              /*
               * S changes the status of the focused row, on the desk row that offers it: the
               * keyboard's way to the quick action the pointer gets on hover. Only a bare
               * key on the row itself, so typing in a field inside it is never taken.
               */
              if (
                desk &&
                statusMenu &&
                !ghost &&
                event.target === event.currentTarget &&
                (event.key === "s" || event.key === "S") &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey
              ) {
                event.preventDefault();
                event.stopPropagation();
                setStatusOpen(true);
                return;
              }
              onKeyDown?.(event);
            }
      }
      className={cn(
        "staple-row",
        anySelected && !ghost && "staple-row-selecting",
        bare && "staple-row-bare",
        ghost && "staple-row-ghost",
      )}
      style={
        {
          paddingLeft: ROW_PAD_LEFT + indentPx(columns.disclosure ? depth : 0, geometry),
          // The geometry the rails were positioned from, handed to the grid, so the chevron
          // column and the elbow cannot disagree with `guideX` at any width.
          "--col-disclosure-w": `${geometry.disclosure}px`,
          "--guide-elbow-w": `${elbowWidth(geometry)}px`,
        } as CSSProperties
      }
    >
      {columns.disclosure ? (
        <Connectors guides={guides} hasSelectColumn={columns.select} geometry={geometry} />
      ) : null}
      {cell}
    </div>
  );
}

/** The skeleton, shaped to the same grid so nothing reflows when real rows arrive. */
export function RowSkeleton({ children }: { children?: ReactNode }) {
  return (
    <div className="staple-row staple-row-skeleton" aria-hidden="true">
      <div className="staple-row-cell">
        <span className="staple-row-chevron-spacer" />
        <span className="staple-row-chevron-spacer" />
        <span className="staple-skeleton-block" style={{ width: 16 }} />
        <span className="staple-skeleton-block" style={{ width: 44 }} />
        <span className="staple-skeleton-block staple-skeleton-round" style={{ width: 16 }} />
        <span className="staple-row-title-cell">
          <span className="staple-skeleton-block" style={{ width: "40%" }} />
        </span>
        {children}
      </div>
    </div>
  );
}
