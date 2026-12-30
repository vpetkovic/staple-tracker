/**
 * What the Ideas and Horizons lenses share: the props a lens takes, and a record's ⋯ menu, which
 * lists the moves its state offers and is how a phone or a keyboard moves it.
 */
import { MoreHorizontal } from "lucide-react";
import { useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { openRecordPage } from "@/lib/record-page";
import type { PlanMoveResult } from "@/lib/types";
import { pushPage, replaceUrl } from "@/lib/back-to-close";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { HorizonData, IdeaData, PlainEpicFeatureData, PlanData, PlanWriteResult } from "@/lib/plan-types";
import { moveActionOf, moveOffered, planActionItems, type PlanItem } from "@/detail/plain-actions";
import { dropBody, dropChanges, type BoardColumn, type DropTarget } from "./plan-model";
import { useTouchReach } from "@/lib/unified-workflow";
import { cn } from "@/lib/utils";
import { moveTargetHorizons, searchArchivedMatches } from "./roadmap-model";
import type { Notice } from "./PlanNotice";
import type { FeatureMenuProps } from "./PlanTree";
import type { UnifiedRow } from "./roadmap-model";

export type Write = (verb: string, body: Record<string, unknown>) => Promise<boolean>;

export interface BoardProps {
  plan: PlanData;
  write: Write;
  onOpen: (id: string) => void;
  selected: string | null;
  /** A focus or filter text is on: fold nothing away, so every match shows. */
  filtering?: boolean;
  /** The Horizons lens's folds as the person chose them (plan memory), and how one is chosen. */
  folded?: Record<string, boolean>;
  onFold?: (changes: Record<string, boolean>) => void;
  /** The horizon a link landed on (its identifier or id; the address's `focus`): the Horizons lens scrolls to it, unfolds it for the visit and marks it. */
  landing?: string | null;
  /** The sections a landing unfolded for this visit, by horizon id, and how a landing adds one. A fold of a section ends its own. */
  visit?: ReadonlySet<string>;
  onLand?: (id: string) => void;
  /** Captures a raw idea; the Ideas lens draws its field at the top of Raw. */
  capture?: (title: string) => Promise<boolean>;
  /** The Horizons lens as Features › Roadmap (the unified workflow): plain epics, the track glyph, the shipped shelf, Not scheduled last. */
  roadmap?: boolean;
  /**
   * The plain epics a horizon's header counts on the Roadmap: the whole plan's, not the ones a
   * filter left, because the header's other figures are the server's whole counts. Left out, `plan.features`.
   */
  countedFeatures?: PlainEpicFeatureData[];
  /** Opens a plain epic (a Roadmap row) in the drawer. */
  onOpenFeature?: (feature: PlainEpicFeatureData) => void;
  /** Features (unified workflow): everything the Roadmap, Timeline and Ideas draw from; with it the Horizons lens is the Roadmap. */
  kit?: FeaturesKit;
  /** The Horizons lens with the flag off: its History line, while any horizon is archived. */
  onHistory?: () => void;
}

/**
 * What a card's menu lists: the columns of this board it may move to, and every other one-click
 * action its state offers. A move this board has a column for is listed as a move; the rest
 * (shaping, back to exploring, drop, restore, promote, the baseline) after it.
 */
export function cardMenuItems(idea: IdeaData, column: BoardColumn, columns: BoardColumn[]): { moves: BoardColumn[]; others: PlanItem[] } {
  const moves = columns.filter((target) => target.key !== column.key && dropChanges(idea, target.drop) && moveOffered(idea, target.drop));
  const asMoves = new Set(columns.map((target) => moveActionOf(idea, target.drop)).filter((id): id is string => id !== null));
  const others = planActionItems("", idea).filter((item) => !asMoves.has(item.id) && !["open_epic", "scaffold"].includes(item.id) && !(item.id === "explore" && idea.maturity === "exploring"));
  return { moves, others };
}

/**
 * The card's ⋯: the column moves its state offers, then its other one-click actions (promote,
 * drop, restore, reset the baseline). All of it from the idea's offered actions; a move a state
 * does not offer is not listed, and an idea whose state offers nothing has no menu.
 */
export function MoveMenu({ idea, column, columns, write, tabIndex }: { idea: IdeaData; column: BoardColumn; columns: BoardColumn[]; write: Write; tabIndex?: number }) {
  const { moves, others } = cardMenuItems(idea, column, columns);
  const reach = useTouchReach();
  const move = (target: DropTarget) => void write("update", { ref: idea.id, ...dropBody(target) });
  if (moves.length === 0 && others.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="-mr-1.5 -mt-1 size-8 shrink-0 text-text-tertiary"
          aria-label={`Move ${idea.title}`}
          tabIndex={tabIndex}
          data-plan-card-menu={idea.id}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()} data-touch-reach={reach ? "" : undefined}>
        {moves.length > 0 ? <DropdownMenuLabel>Move to</DropdownMenuLabel> : null}
        {moves.map((target) => (
          <DropdownMenuItem key={target.key} onSelect={() => move(target.drop)} data-plan-move={target.key}>
            {target.title}
          </DropdownMenuItem>
        ))}
        {moves.length > 0 && others.length > 0 ? <DropdownMenuSeparator /> : null}
        {others.map((item) => (
          <DropdownMenuItem
            key={item.id}
            disabled={Boolean(item.disabledReason)}
            title={item.disabledReason}
            onSelect={() => item.call?.route === "plan" && void write(item.call.verb, item.call.body)}
            data-plan-action={item.id}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function openOnKey(event: KeyboardEvent, open: () => void): void {
  if (event.target !== event.currentTarget) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    open();
  }
}

// ──────────────────────────────────────── Features (unified workflow): moves, undo and the row's ⋯

/** What a write answered, whole: the plan, and the batch verbs' lists (`archived`, `moved`, `refused`). Null when it was refused. */
export type SendResult = PlanWriteResult & PlanMoveResult & { archived?: string[] };
export type Send = (verb: string, body: Record<string, unknown>) => Promise<SendResult | null>;

export function stayedNotes(result: PlanMoveResult): string[] {
  return (result.stayedOnMilestone ?? []).map(item => `${item.identifier} stayed on ${item.milestoneTitle} (added directly).`);
}

/** A single move made by the Ideas editor has no bulk-move notice of its own. */
export function notifyPlacement(result: PlanMoveResult, notify: (notice: Notice) => void) {
  const detail = stayedNotes(result);
  if (detail.length) notify({ key: `placement:${Date.now()}`, text: "Directly added work stayed in place.", detail });
}

/** The horizon a row sits on now, as the server stores it: an idea's `horizonId` (never `carriedBy`), a plain epic's. */
export function horizonIdOf(row: UnifiedRow): string | null {
  return row.item.kind === "idea" ? row.item.idea.horizonId : row.item.feature.horizonId;
}

/** Whether a row may be moved onto `horizonId` (null: off every horizon): the move its state offers, and not held back. */
export function canMove(row: UnifiedRow, horizonId: string | null): boolean {
  if (row.state === "shipped" || row.state === "dropped" || row.where !== null) return false;
  if (horizonIdOf(row) === horizonId) return false;
  // An idea already carried there (its parent's horizon) would not move.
  if (row.item.kind === "idea" && row.item.idea.carriedBy === horizonId) return false;
  if (row.item.kind === "idea") return moveOffered(row.item.idea, { horizon: horizonId });
  const schedule = row.item.feature.actions.find((action) => action.id === "schedule");
  return schedule !== undefined && !schedule.disabledReason;
}

const name = (plan: Pick<PlanData, "horizons">, horizonId: string | null) => (horizonId === null ? "Not scheduled" : (plan.horizons.find((horizon) => horizon.id === horizonId)?.name ?? "the milestone"));
const count = (n: number, word = "feature") => (n === 1 ? `1 ${word}` : `${n} ${word}s`);

/**
 * Move rows onto a horizon (or off every one) with `bulk-schedule`, each held to its own state, and
 * say what happened: how many moved, with Undo, and each refusal by name. Undo puts each record
 * back on the horizon it was on (`horizonId`), grouped so it is one write per horizon.
 */
export async function moveRows(send: Send, plan: Pick<PlanData, "horizons">, rows: readonly UnifiedRow[], horizonId: string | null, notify: (notice: Notice | null) => void, words?: (moved: number) => string): Promise<SendResult | null> {
  if (rows.length === 0) return null;
  const before = new Map(rows.map((row) => [row.id, horizonIdOf(row)]));
  const result = await send("bulk-schedule", { refs: rows.map((row) => row.id), horizonId });
  if (result === null) return null;
  const moved = result.moved ?? [];
  const refused = result.refused ?? [];
  const titleOf = new Map(rows.map((row) => [row.id, row.title]));
  // An archived horizon takes no work back (the server refuses it): a move off one is offered no Undo.
  const archived = new Set(plan.horizons.filter((horizon) => horizon.archived).map((horizon) => horizon.id));
  const undoable = moved.length > 0 && moved.every((id) => !archived.has(before.get(id) ?? ""));
  const undo = async () => {
    notify(null);
    const groups = new Map<string | null, string[]>();
    for (const id of moved) {
      const was = before.get(id) ?? null;
      groups.set(was, [...(groups.get(was) ?? []), id]);
    }
    const back: Array<{ ref: string; message: string }> = [];
    const stayed: string[] = [];
    for (const [was, refs] of groups) {
      const answer = await send("bulk-schedule", { refs, horizonId: was });
      back.push(...(answer?.refused ?? []));
      if (answer) stayed.push(...stayedNotes(answer));
    }
    // What could not go back is said, by name, never dropped.
    if (back.length || stayed.length) notify({
      key: `undo:${Date.now()}`,
      text: back.length ? `${count(back.length)} could not be moved back.` : "Move undone.",
      detail: [...back.map(refusal => `${titleOf.get(refusal.ref) ?? refusal.ref}: ${refusal.message}`), ...stayed],
    });
  };
  const target = name(plan, horizonId);
  const text = words && moved.length > 0 ? words(moved.length) : moved.length === 0 ? `Nothing moved to ${target}.` : moved.length === 1 && rows.length === 1 ? `Moved ${rows[0]!.title} to ${target}.` : `Moved ${count(moved.length)} to ${target}.`;
  notify({
    key: `move:${Date.now()}`,
    text: refused.length > 0 && moved.length > 0 ? `${text} ${refused.length} could not move.` : text,
    actions: undoable ? [{ id: "undo", label: "Undo", run: () => void undo() }] : [],
    detail: [...refused.map(refusal => `${titleOf.get(refusal.ref) ?? refusal.ref}: ${refusal.message}`), ...stayedNotes(result)],
  });
  return result;
}

/** A section's live rows and every live row under them that is carried here: what "Move remaining" moves. */
export function liveRowsDeep(rows: readonly UnifiedRow[]): UnifiedRow[] {
  return rows.flatMap((row) => [row, ...liveRowsDeep(row.children.filter((child) => child.where === null && child.state !== "shipped" && child.state !== "dropped"))]);
}

/** Where a Features page's sub-view is: the Roadmap (null), History, or all of Not scheduled. */
export type PlanSub = "history" | "not-scheduled";

/**
 * Everything a Features section draws from, on one workspace and on each of All workspaces'
 * (whose `send`, `write` and move targets are that workspace's own): the plan whole and as the
 * focus and filter narrow it, the writes, the notice, the openers, the folds and the drag.
 */
export interface FeaturesKit {
  /** The workspace's plan, whole: a section's counts are the whole plan's, as the server's are. */
  plan: PlanData;
  /** The plan the focus and the filter leave: the rows drawn. */
  shown: PlanData;
  send: Send;
  write: Write;
  notify: (notice: Notice | null) => void;
  onOpen: (id: string, options?: { tab: "work" }) => void;
  onOpenFeature: (feature: PlainEpicFeatureData) => void;
  onOpenPage?: (row: UnifiedRow) => void;
  filtering: boolean;
  text: string;
  selected: string | null;
  folded: Record<string, boolean>;
  onFold: (changes: Record<string, boolean>) => void;
  onSub: (sub: PlanSub | null) => void;
  /** Where section headers stick: under the column header, or under a workspace's header too. */
  stick: "columns" | "workspace";
  dragging: UnifiedRow | null;
  onDrag: (row: UnifiedRow | null) => void;
  /** All workspaces: the workspace's name, for its sub-view's sections. */
  workspace?: string;
}

/** The same navigation in a single workspace and in each section of All workspaces. */
export function planOpener(
  session: { open: (workspace: string, ref: string) => void },
  workspace: string,
  plan: Pick<PlanData, "ideas" | "horizons">,
  unified: boolean,
): FeaturesKit["onOpen"] {
  return (id, options) => {
    const horizon = plan.horizons.find(candidate => candidate.id === id);
    if (horizon && unified) return openRecordPage(session, workspace, horizon.identifier, options);
    const idea = plan.ideas.find(candidate => candidate.id === id);
    session.open(workspace, idea?.identifier ?? idea?.number ?? horizon?.identifier ?? id);
  };
}

/** What a row of this plan needs to know: the plan's day, and each horizon's date. */
export function rowContextOf(plan: Pick<PlanData, "horizons" | "today">) {
  const dates = new Map(plan.horizons.map((horizon) => [horizon.id, horizon.date]));
  return { today: plan.today, horizonDate: (id: string) => dates.get(id) ?? null };
}

/** A row's ⋯ for a kit: its moves onto the horizons work may go to, in this workspace only. */
export function kitMenu(kit: FeaturesKit, targets: readonly HorizonData[]) {
  return (row: UnifiedRow, menu: FeatureMenuProps) => (
    <FeatureMenu
      row={row}
      plan={kit.plan}
      targets={targets}
      send={kit.send}
      write={kit.write}
      notify={kit.notify}
      onOpen={() => (row.item.kind === "idea" ? kit.onOpen(row.item.idea.id) : kit.onOpenFeature(row.item.feature))}
      onOpenPage={kit.onOpenPage ? () => kit.onOpenPage!(row) : undefined}
      menu={menu}
    />
  );
}

/**
 * A Features row's ⋯, the same for an idea and a plain epic: Open, Open page, then the moves the
 * row's offered actions allow (each horizon work may be moved onto, and Not scheduled), then an
 * idea's other one-click actions. Controlled, so the row's `m` key opens it.
 */
export function FeatureMenu({
  row,
  plan,
  targets,
  send,
  write,
  notify,
  onOpen,
  onOpenPage,
  menu,
}: {
  row: UnifiedRow;
  plan: Pick<PlanData, "horizons">;
  targets: readonly HorizonData[];
  send: Send;
  write: Write;
  notify: (notice: Notice | null) => void;
  onOpen: () => void;
  onOpenPage?: () => void;
  menu: FeatureMenuProps;
}) {
  const reach = useTouchReach();
  if (!menu.open) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="size-7 shrink-0 text-text-tertiary"
        aria-label={`${row.title} options`}
        aria-haspopup="menu"
        aria-expanded={false}
        tabIndex={-1}
        data-plan-row-menu={row.key}
        onClick={(event) => {
          event.stopPropagation();
          menu.onOpenChange(true);
        }}
      >
        <MoreHorizontal aria-hidden />
      </Button>
    );
  }
  const moves = [...targets.filter((horizon) => canMove(row, horizon.id)).map((horizon) => ({ id: horizon.id as string | null, title: horizon.name })), ...(canMove(row, null) ? [{ id: null, title: "Not scheduled" }] : [])];
  const others = row.item.kind === "idea" ? planActionItems("", row.item.idea).filter((item) => item.id !== "schedule" && !["open_epic", "scaffold"].includes(item.id) && item.call) : [];
  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7 shrink-0 text-text-tertiary" aria-label={`${row.title} options`} tabIndex={-1} data-plan-row-menu={row.key} onClick={(event) => event.stopPropagation()}>
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()} data-touch-reach={reach ? "" : undefined} data-plan-row-menu-content={row.key}>
        <DropdownMenuItem onSelect={onOpen} data-plan-row-open="">Open</DropdownMenuItem>
        {onOpenPage ? <DropdownMenuItem onSelect={onOpenPage} data-plan-row-open-page="">Open page</DropdownMenuItem> : null}
        {moves.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Move to</DropdownMenuLabel>
            {moves.map((target) => (
              <DropdownMenuItem key={target.id ?? "none"} onSelect={() => void moveRows(send, plan, [row], target.id, notify)} data-plan-move={target.id ?? "none"}>
                {target.id === null ? null : <span aria-hidden className="text-text-tertiary">◇</span>}
                {target.title}
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
        {others.length > 0 ? <DropdownMenuSeparator /> : null}
        {others.map((item) => (
          <DropdownMenuItem key={item.id} disabled={Boolean(item.disabledReason)} title={item.disabledReason} onSelect={() => item.call?.route === "plan" && void write(item.call.verb, item.call.body)} data-plan-action={item.id}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A Features section (a horizon, or Not scheduled: `null`) as a drop target for a dragged row. It
 * is one only when the row's state offers the move and it changes where the row is; otherwise it
 * is not marked and the pointer says no drop. A drop moves it as the menu does, with Undo.
 */
export function useRowDrop(kit: Pick<FeaturesKit, "plan" | "send" | "notify" | "dragging" | "onDrag">, horizonId: string | null) {
  const [over, setOver] = useState(false);
  const { dragging } = kit;
  const allowed = dragging !== null && canMove(dragging, horizonId) && (horizonId === null || moveTargetHorizons(kit.plan).some((horizon) => horizon.id === horizonId));
  const mark: "allowed" | "over" | null = !allowed ? null : over ? "over" : "allowed";
  const handlers = {
    onDragOver: (event: DragEvent) => {
      if (!allowed) {
        event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setOver(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setOver(false);
      const row = kit.dragging;
      kit.onDrag(null);
      if (row && allowed) void moveRows(kit.send, kit.plan, [row], horizonId, kit.notify);
    },
  };
  return { mark, handlers, state: dragging === null ? undefined : allowed ? "allowed" : "refused" };
}

/** Pinned at the top while a row is dragged: one target per horizon work may be moved onto, and Not scheduled. */
export function FeatureDropRail({ kit }: { kit: Pick<FeaturesKit, "plan" | "send" | "notify" | "dragging" | "onDrag"> }) {
  return (
    <div role="group" aria-label="Move to" className="absolute inset-x-0 top-0 z-20 flex flex-wrap items-center gap-1.5 border-b bg-card px-4 py-1.5 shadow-sm" data-plan-drop-rail>
      <span className="shrink-0 text-caption text-text-tertiary">Move to</span>
      {[...moveTargetHorizons(kit.plan).map((horizon) => ({ id: horizon.id as string | null, name: horizon.name })), { id: null, name: "Not scheduled" }].map((target) => (
        <RailTarget key={target.id ?? "none"} kit={kit} horizonId={target.id} name={target.name} />
      ))}
    </div>
  );
}

function RailTarget({ kit, horizonId, name }: { kit: Pick<FeaturesKit, "plan" | "send" | "notify" | "dragging" | "onDrag">; horizonId: string | null; name: string }) {
  const { mark, handlers, state } = useRowDrop(kit, horizonId);
  return (
    <div
      {...handlers}
      data-plan-drop-target={horizonId ?? "none"}
      data-plan-drop={state}
      className={cn("inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-label", mark === null ? "border-dashed text-text-tertiary" : "border-dashed border-[var(--ds-gray-700)] text-foreground", mark === "over" && "border-solid border-ring bg-surface-selected")}
    >
      {horizonId ? <span aria-hidden>◇</span> : null}
      {name}
    </div>
  );
}

/** The sub-view an address asks for (`plan-sub`), or null for the Roadmap. */
export function readPlanSub(search: string): PlanSub | null {
  const value = new URLSearchParams(search).get("plan-sub");
  return value === "history" || value === "not-scheduled" ? value : null;
}

/** The address with the sub-view set, or taken off for the Roadmap. */
export function withPlanSub(href: string, sub: PlanSub | null): string {
  const url = new URL(href);
  if (sub === null) url.searchParams.delete("plan-sub");
  else url.searchParams.set("plan-sub", sub);
  return url.toString();
}

/**
 * A Features page's sub-view, kept in the address (`plan-sub`). Opened from the Roadmap it pushes
 * an entry, so Back (and ← Roadmap, which goes back) returns to the Roadmap where it was. From one
 * sub-view to the other, or leaving one the page was opened on (a link, a fresh tab), it replaces
 * the address instead, so leaving never steps out of Staple. `replace` (the palette's lens
 * request, which is closing its own overlay entry) always replaces.
 */
export function usePlanSub() {
  const [sub, setSub] = useState<PlanSub | null>(() => readPlanSub(window.location.search));
  const pushed = useRef(false);
  const open = (next: PlanSub | null, { replace = false }: { replace?: boolean } = {}) => {
    const now = readPlanSub(window.location.search);
    if (next !== null) {
      if (now === null && !replace) {
        pushPage(withPlanSub(window.location.href, next));
        pushed.current = true;
      } else if (now !== next) replaceUrl(withPlanSub(window.location.href, next));
      setSub(next);
      return;
    }
    if (pushed.current && now !== null && !replace) {
      // The popstate that follows puts the Roadmap back.
      pushed.current = false;
      window.history.back();
      return;
    }
    pushed.current = false;
    if (now !== null) replaceUrl(withPlanSub(window.location.href, null));
    setSub(null);
  };
  /** After a Back or Forward: the sub-view the address names. */
  const fromAddress = () => {
    const next = readPlanSub(window.location.search);
    if (next === null) pushed.current = false;
    setSub(next);
  };
  return { sub, open, fromAddress };
}

/** Whether the Roadmap's search finds anything beyond the rows a filter keeps: a horizon by its name, or what History holds. */
export function roadmapFinds(plan: Pick<PlanData, "ideas" | "horizons" | "features">, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (q === "") return false;
  if (plan.horizons.some((horizon) => horizon.name.toLowerCase().includes(q))) return true;
  const found = searchArchivedMatches(plan, text);
  return found.horizons.length + found.features.length > 0;
}
