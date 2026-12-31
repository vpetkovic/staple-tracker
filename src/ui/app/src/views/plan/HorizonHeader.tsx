/**
 * A horizon section's sticky header in the Horizons lens: a first line with the fold chevron, the
 * name and date with their inline editors, and on the right Queue, the run setting and the `⋯` menu
 * (only the `⋯` under 760px of the Plan container; the menu holds Queue and the run setting too, as
 * the horizon's offered actions); then the shared `HorizonSummary` without its heading. Every
 * action is one the horizon's state offers. Under 760px each small control (the fold, the name,
 * clear, add a date) takes a 32px tap without changing how it looks.
 *
 * Under 760px only the first line sticks, at most 44px, with the server's percent at its right:
 * the header box gives way (`contents`), so the line sticks for the whole section while the bar,
 * flags, counts and the date link below it scroll away with the content. Once content runs under
 * the stuck line it grows a hairline, as the drawer's stuck tab strip does.
 */
import { CalendarPlus, ChevronDown, ChevronRight, ListPlus, Milestone, MoreHorizontal, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import type { HorizonData } from "@/lib/plan-types";
import { cn } from "@/lib/utils";
import { horizonActionItems, offers, type PlanItem } from "@/detail/plain-actions";
import { RunSettingDialog, runSettingLabel } from "./RunSetting";
import { openMilestoneIn } from "@/views/milestones/open-milestone";
import { useOptionalSession } from "@/lib/session";
import { stayedNotes } from "@/lib/plan-placement";
import { canMove, kitMenu, liveRowsDeep, moveRows, rowContextOf, useRowDrop, type FeaturesKit, type Write } from "./plan-board";
import { DateField, Flag, HorizonSummary, HorizonWhen, SegmentedBar } from "./plan-parts";
import { PlanSection } from "./PlanSection";
import { PlanTree } from "./PlanTree";
import { horizonLine, inProgressOrder } from "./feature-row";
import type { FeatureGroup } from "./plan-outline";
import { horizonPhases, moveTargetHorizons, notScheduledBuckets, type SectionCounts } from "./roadmap-model";
import { percentText } from "./plan-tree";
import { unifiedWorkflowOn, useTouchReach } from "@/lib/unified-workflow";

/** Under 760px the header is two boxes, so a drop target's ring is drawn as one: open below the line, open above the block. */
const RING_LINE = "@max-[760px]/plan:shadow-[inset_0_2px_0_0_var(--color-ring),inset_2px_0_0_0_var(--color-ring),inset_-2px_0_0_0_var(--color-ring)]";
const RING_BLOCK = "@max-[760px]/plan:shadow-[inset_0_-2px_0_0_var(--color-ring),inset_2px_0_0_0_var(--color-ring),inset_-2px_0_0_0_var(--color-ring)]";

/**
 * A section's fold chevron, at the start of its header's first line; under 760px it takes a 32px
 * tap without changing how it looks. With no `onFold` (a focus or filter is on) it keeps its room.
 */
export function FoldButton({ name, folded, onFold, ...data }: { name: string; folded: boolean; onFold: (() => void) | null } & Record<`data-${string}`, string>) {
  if (onFold === null) return <span aria-hidden className="-ml-1 size-5 shrink-0" />;
  return (
    <button
      type="button"
      aria-expanded={!folded}
      aria-label={`${folded ? "Show" : "Hide"} ${name}`}
      {...data}
      onClick={onFold}
      className="focus-ring relative -ml-1 inline-flex size-5 min-h-0 shrink-0 self-center items-center justify-center rounded text-text-tertiary hover:bg-surface-hover @max-[760px]/plan:before:absolute @max-[760px]/plan:before:-inset-1.5 @max-[760px]/plan:before:content-['']"
    >
      {folded ? <ChevronRight className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
    </button>
  );
}

/** How the header shows a drag over its section: a target it may drop on, the one under the pointer, or nothing. */
export type DropMark = "allowed" | "over" | null;

export function HorizonHeader({
  horizon,
  today,
  write,
  onOpen,
  done,
  folded,
  onFold,
  drop,
  noun = "idea",
}: {
  horizon: HorizonData;
  today: string;
  write: Write;
  onOpen: (id: string) => void;
  done: boolean;
  folded: boolean;
  /** Null while a focus or filter is on: the section shows every match and cannot fold. */
  onFold: (() => void) | null;
  drop: DropMark;
  /** What its counts call a record: "feature" on Features › Roadmap. */
  noun?: string;
}) {
  const [running, setRunning] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [dating, setDating] = useState(false);
  const dateRef = useRef<HTMLInputElement>(null);
  const reach = useTouchReach();
  const sentinel = useRef<HTMLSpanElement>(null);
  const stuck = useStuck(sentinel);
  useEffect(() => {
    if (dating) dateRef.current?.focus();
  }, [dating]);
  const canRename = offers(horizon, "rename");
  const canDate = offers(horizon, "date");
  const items = horizonActionItems("", horizon);
  const queue = items.find((item) => item.id === "queue");
  const run = items.find((item) => item.id === "run");
  const percent = percentText(horizon.percent, horizon.complete);
  // Clear, or add a date: on the first line from 760px, under it below that.
  const dateLink = (
    horizon.date ? (
      canDate ? (
        <button type="button" className="focus-ring flex min-h-6 items-center gap-0.5 rounded-sm underline-offset-2 hover:underline @max-[760px]/plan:-my-1 @max-[760px]/plan:min-h-8" onClick={() => void write("horizon-update", { ref: horizon.id, date: null })} aria-label={`Clear ${horizon.name} date`} data-plan-horizon-clear-date={horizon.identifier}>
          <X className="size-3" aria-hidden /> clear
        </button>
      ) : null
    ) : canDate ? (
      <button type="button" className="focus-ring flex min-h-6 items-center gap-1 rounded-sm underline-offset-2 hover:underline @max-[760px]/plan:-my-1 @max-[760px]/plan:min-h-8" onClick={() => setDating(true)} data-plan-horizon-date={horizon.identifier}>
        <CalendarPlus className="size-3" aria-hidden /> add a date
      </button>
    ) : null
  );
  const over = drop === "over" && "bg-surface-hover";
  return (
    <header
      className={cn(
        "sticky top-0 z-10 border-b bg-card px-4 pt-3 pb-2.5 @max-[760px]/plan:contents",
        drop !== null && "shadow-[inset_0_0_0_2px_var(--color-ring)]",
        over,
      )}
      data-plan-horizon={horizon.identifier}
      data-plan-horizon-done={done ? "" : undefined}
    >
      {/* Zero height at the section's top under 760px: once it scrolls out, the first line is stuck. */}
      <span ref={sentinel} aria-hidden className="block h-0" />
      {/* The chevron and the actions share the name's line, so the bar and its flags below take the header's whole width. */}
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5",
          "@max-[760px]/plan:sticky @max-[760px]/plan:top-0 @max-[760px]/plan:z-10 @max-[760px]/plan:h-11 @max-[760px]/plan:flex-nowrap @max-[760px]/plan:items-center @max-[760px]/plan:gap-x-2 @max-[760px]/plan:border-b @max-[760px]/plan:border-transparent @max-[760px]/plan:bg-card @max-[760px]/plan:px-3",
          stuck && "@max-[760px]/plan:border-border",
          drop !== null && RING_LINE,
          over,
        )}
        data-plan-horizon-line={horizon.identifier}
        data-stuck={stuck ? "" : undefined}
      >
        <FoldButton name={horizon.name} folded={folded} onFold={onFold} data-plan-horizon-fold={horizon.identifier} />
        {renaming ? (
          <RenameField horizon={horizon} write={write} onClose={() => setRenaming(false)} />
        ) : (
          <h2 className="m-0 min-w-0 text-title font-semibold">
            {canRename ? (
              <button type="button" className="focus-ring min-h-0 max-w-full truncate rounded-sm text-left @max-[760px]/plan:-my-[5px] @max-[760px]/plan:py-[5px]" onClick={() => setRenaming(true)} title="Rename">
                {horizon.name}
              </button>
            ) : (
              <span className="block truncate">{horizon.name}</span>
            )}
          </h2>
        )}
        {/* Under 760px the date gives way before the name: it shrinks a hundred times faster and truncates. */}
        <span className={cn("flex items-center gap-2 text-caption text-text-tertiary", !dating && "@max-[760px]/plan:block @max-[760px]/plan:min-w-0 @max-[760px]/plan:shrink-[100] @max-[760px]/plan:truncate")}>
          {dating ? (
            <DateField
              ref={dateRef}
              defaultValue={horizon.date ?? ""}
              aria-label={`${horizon.name} date`}
              className="h-8 rounded-md border bg-field px-2"
              after="text-foreground"
              onChange={(event) => {
                if (event.target.value) {
                  setDating(false);
                  void write("horizon-update", { ref: horizon.id, date: event.target.value });
                }
              }}
              onBlur={() => setDating(false)}
            />
          ) : (
            <>
              {horizon.date ? <HorizonWhen date={horizon.date} today={today} /> : null}
              {dateLink ? <span className="contents @max-[760px]/plan:hidden">{dateLink}</span> : null}
            </>
          )}
        </span>
        <div className="ms-auto flex shrink-0 items-center gap-1.5 self-center">
          {percent !== null && !renaming && !dating ? (
            <span className="hidden text-label font-semibold tabular-nums text-foreground @max-[760px]/plan:inline" data-plan-horizon-percent={horizon.identifier}>
              {percent}
            </span>
          ) : null}
          {queue ? (
            <Button
              variant="outline"
              size="sm"
              className="h-7 @max-[760px]/plan:hidden"
              disabled={Boolean(queue.disabledReason)}
              title={queue.disabledReason}
              data-plan-horizon-queue={horizon.identifier}
              onClick={() => queue.call?.route === "plan" && void write(queue.call.verb, queue.call.body)}
            >
              <ListPlus aria-hidden />
              {queue.disabledReason ? "Queued" : "Queue"}
            </Button>
          ) : null}
          {run ? (
            <Button
              variant="outline"
              size="sm"
              className="h-7 @max-[760px]/plan:hidden"
              disabled={Boolean(run.disabledReason)}
              title={run.disabledReason ?? "How far agents take this horizon when they pick its work up"}
              data-plan-horizon-run={horizon.identifier}
              onClick={() => setRunning(true)}
            >
              <SlidersHorizontal aria-hidden />
              {runSettingLabel(horizon.runMode)}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7 text-text-tertiary @max-[760px]/plan:-my-2.5 @max-[760px]/plan:size-9" aria-label={`${horizon.name} options`} data-plan-horizon-menu={horizon.identifier}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" data-touch-reach={reach ? "" : undefined}>
              <DropdownMenuItem onSelect={() => onOpen(horizon.id)} data-plan-horizon-open={horizon.identifier}>
                Open the horizon
              </DropdownMenuItem>
              {/* From the horizon's offered actions: an active one is not removed, a held-back one says why. */}
              {canRename ? <DropdownMenuItem onSelect={() => setRenaming(true)}>Rename</DropdownMenuItem> : null}
              {canDate ? <DropdownMenuItem onSelect={() => setDating(true)}>{horizon.date ? "Change date" : "Add a date"}</DropdownMenuItem> : null}
              {items.map((item) => (
                <HorizonMenuItem key={item.id} item={item} identifier={horizon.identifier} onChoose={(call) => void write(call.verb, call.body)} onOpen={() => setRunning(true)} />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {/* The bar beside it says the percent from 760px; under that the first line does. */}
      <div className={cn("mt-1.5 @max-[760px]/plan:mt-0 @max-[760px]/plan:border-b @max-[760px]/plan:bg-card @max-[760px]/plan:px-3 @max-[760px]/plan:pb-2.5", drop !== null && RING_BLOCK, over)}>
        <HorizonSummary horizon={horizon} today={today} heading={null} noun={noun} className="[&>div:first-child]:mt-0 @max-[760px]/plan:[&_[data-plan-tree-bar]>span]:hidden" />
        {dateLink ? <div className="mt-1 hidden text-caption text-text-tertiary @max-[760px]/plan:flex">{dateLink}</div> : null}
      </div>
      {running ? <RunSettingDialog horizon={horizon} write={write} onClose={() => setRunning(false)} /> : null}
    </header>
  );
}

/** Whether the element after `sentinel` is stuck: the sentinel has scrolled out above the lens's scroller. */
function useStuck(sentinel: RefObject<HTMLElement | null>): boolean {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const element = sentinel.current;
    const root = element?.closest("[data-plan-board]");
    if (!element || !root || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => setStuck(!entry!.isIntersecting && entry!.boundingClientRect.top < (entry!.rootBounds?.top ?? 0) + 1), { root, threshold: 0 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [sentinel]);
  return stuck;
}

/**
 * The inline rename. It writes once: on submit, and on blur only when the name changed, no write
 * is in flight and it is not the name just refused. A refused write leaves it open with the name
 * as typed, so the person can fix it; Escape or an unchanged name closes it.
 */
export function RenameField({ horizon, write, onClose }: { horizon: Pick<HorizonData, "id" | "identifier" | "name">; write: Write; onClose: () => void }) {
  const unified = unifiedWorkflowOn(useOptionalSession()?.labs);
  const [name, setName] = useState(horizon.name);
  const busy = useRef(false);
  const refused = useRef<string | null>(null);
  const submit = async () => {
    const clean = name.trim();
    if (busy.current) return;
    if (!clean || clean === horizon.name) {
      onClose();
      return;
    }
    busy.current = true;
    if (await write("horizon-update", { ref: horizon.id, name: clean })) {
      // Closing: a blur as the field goes away must not write it again.
      onClose();
      return;
    }
    busy.current = false;
    refused.current = clean;
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="min-w-0 flex-1"
      data-plan-horizon-rename={horizon.identifier}
    >
      <Input
        value={name}
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
        onBlur={() => {
          if (busy.current || name.trim() === refused.current) return;
          void submit();
        }}
        aria-label={unified ? "Milestone name" : "Horizon name"}
        className="h-8"
      />
    </form>
  );
}

/**
 * One of the horizon's one-click actions in its menu. An action its state offers but cannot run
 * yet (Remove while it is queued) is shown disabled, with the reason under its label.
 */
export function HorizonMenuItem({ item, identifier, onChoose, onOpen }: { item: PlanItem; identifier: string; onChoose: (call: { verb: string; body: Record<string, unknown> }) => void; onOpen?: () => void }) {
  const call = item.call?.route === "plan" ? item.call : null;
  return (
    <DropdownMenuItem
      disabled={Boolean(item.disabledReason)}
      onSelect={() => (call ? onChoose(call) : item.opens === "run" ? onOpen?.() : undefined)}
      data-plan-horizon-remove={item.id === "remove" ? identifier : undefined}
      data-plan-horizon-action={item.id}
      className={item.disabledReason ? "flex-col items-start" : undefined}
    >
      <span className="inline-flex items-center gap-2">
        {item.id === "remove" ? <Trash2 aria-hidden /> : null}
        {item.label}
      </span>
      {item.disabledReason ? (
        <span className="text-caption text-text-tertiary" data-plan-horizon-held={item.id}>
          {item.disabledReason}
        </span>
      ) : null}
    </DropdownMenuItem>
  );
}

// ──────────────────────────────────────── Features › Roadmap (unified workflow): a horizon's section

/** "2 in progress · 12 done, 16 open" and the risk words: a horizon's second line, and what its popover breaks down. */
function horizonFacts(horizon: HorizonData, counts: SectionCounts) {
  const risks: Array<{ text: string; tone: "you" | "late" | "warn"; id: string }> = [];
  if (horizon.needsYou > 0) risks.push({ id: "you", text: `${horizon.needsYou} need${horizon.needsYou === 1 ? "s" : ""} you`, tone: "you" });
  if (!horizon.shipped && horizon.lateCount > 0) risks.push({ id: "late", text: `${horizon.lateCount} overdue`, tone: "late" });
  if (!horizon.shipped && horizon.notStartedCount > 0) risks.push({ id: "start", text: `${horizon.notStartedCount} start overdue`, tone: "warn" });
  const noFeatures = counts.open === 0 && counts.shipped === 0;
  return { line: noFeatures && horizon.memberCount > 0 ? "No features scheduled" : horizonLine(counts, horizon.units), risks };
}

const RISK_TONE = { you: "text-flag-you", late: "text-flag-late", warn: "text-flag-todo" } as const;
const FLAG_TONE = { you: "you", late: "late", warn: "notStarted" } as const;

/**
 * A horizon on the Roadmap: one `PlanSection` and its rows by phase. Line 1 is the chevron, ◇,
 * the name (it opens the horizon), the date (it opens the editor, with Clear inside), the bar and
 * the server's percent, Reopened, the run setting only when one is set, Queue and ⋯; folded, up to
 * two risk flags. Line 2 scrolls away: its counts by phase (they open the breakdown), its risks,
 * and Finish milestone… once more has shipped than is open. Finishing narrows the section to what
 * is left, with Move remaining to….
 */
export function RoadmapHorizonSection({
  kit,
  horizon,
  above,
  below,
  folded,
  onFold,
  landed = false,
}: {
  kit: FeaturesKit;
  horizon: HorizonData;
  /** The horizons drawn above and below it, for Move up and Move down. */
  above: HorizonData | null;
  below: HorizonData | null;
  folded: boolean;
  onFold: (() => void) | null;
  landed?: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  const [dating, setDating] = useState(false);
  const [running, setRunning] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const session = useOptionalSession();
  const reach = useTouchReach();
  const whole = useMemo(() => horizonPhases(kit.plan, horizon.id), [kit.plan, horizon.id]);
  const counts = useMemo<SectionCounts>(
    () => ({
      open: whole.inProgress.length + whole.upNext.length + whole.exploring.length,
      inProgress: whole.inProgress.length,
      upNext: whole.upNext.length,
      exploring: whole.exploring.length,
      shipped: whole.shipped.length,
    }),
    [whole],
  );
  const phases = useMemo(() => (kit.shown === kit.plan ? whole : horizonPhases(kit.shown, horizon.id)), [kit.shown, kit.plan, whole, horizon.id]);
  const facts = useMemo(() => horizonFacts(horizon, counts), [horizon, counts]);
  const otherWork = horizon.otherWorkCount ?? 0;
  const workLink = otherWork > 0 ? (
    <button type="button" className="focus-ring min-h-0 rounded-sm text-text-secondary underline underline-offset-[3px] hover:text-foreground"
      onClick={() => kit.onOpen(horizon.id, { tab: "work" })} data-plan-milestone-work={horizon.identifier}>
      Other work · {otherWork} {otherWork === 1 ? "item" : "items"}
    </button>
  ) : null;
  const items = horizonActionItems("", horizon, true);
  const queue = items.find((item) => item.id === "queue");
  const archive = items.find((item) => item.id === "archive");
  const remove = items.find((item) => item.id === "remove");
  const unarchive = items.find((item) => item.id === "unarchive");
  const others = items.filter((item) => !["queue", "archive", "remove", "run", "unarchive"].includes(item.id));
  const canRename = offers(horizon, "rename");
  const canDate = offers(horizon, "date");
  const canRun = offers(horizon, "run");
  const canReorder = offers(horizon, "reorder");
  const targets = useMemo(() => moveTargetHorizons(kit.plan), [kit.plan]);
  const rowContext = useMemo(() => rowContextOf(kit.plan), [kit.plan]);
  const isTarget = targets.some((target) => target.id === horizon.id);
  const finishable = counts.shipped > 0 && counts.open > 0;
  const { mark, handlers, state } = useRowDrop(kit, horizon.id);
  const percent = percentText(horizon.percent, horizon.complete);
  const groups = useMemo<FeatureGroup[]>(() => {
    const live = phases.inProgress.filter((row) => row.activeWork !== null || row.underway).length;
    return [
      { key: "inProgress", label: phases.hasMultiplePhases ? "In progress" : null, note: phases.hasMultiplePhases && live > 0 ? `${live} being worked on now` : null, rows: inProgressOrder(phases.inProgress) },
      { key: "upNext", label: phases.hasMultiplePhases ? "Up next" : null, rows: phases.upNext },
      { key: "exploring", label: phases.hasMultiplePhases ? "Exploring" : null, rows: phases.exploring },
    ];
  }, [phases]);
  // Finishing works on the whole horizon, as its counts do, never only on what a filter left.
  const remaining = useMemo(() => (finishing ? liveRowsDeep([...whole.inProgress, ...whole.upNext, ...whole.exploring]) : []), [finishing, whole]);
  const reorder = (before: string | null) => void kit.write("horizon-update", { ref: horizon.id, before });
  const after = (horizonId: string) => {
    // Move down: before the horizon that follows the one below, or to the end.
    const index = kit.plan.horizons.findIndex((candidate) => candidate.id === horizonId);
    return kit.plan.horizons[index + 1]?.id ?? null;
  };
  const finishTo = async (target: string | null) => {
    const result = await moveRows(kit.send, kit.plan, remaining, target, kit.notify);
    if (result === null) return;
    setFinishing(false);
    // Said finished only when the server says the horizon shipped.
    const now = result.plan.horizons.find((candidate) => candidate.id === horizon.id);
    if (now?.shipped && !now.awaitingApproval) {
      const archiveNow = now.actions.find((action) => action.id === "archive" && !action.disabledReason);
      kit.notify({
        key: `finished:${horizon.id}:${Date.now()}`,
        text: `${horizon.name} is finished. ${(result.moved ?? []).length} moved to ${target === null ? "Not scheduled" : (kit.plan.horizons.find((candidate) => candidate.id === target)?.name ?? "the milestone")}.`,
        detail: stayedNotes(result),
        actions: archiveNow ? [{ id: "archive", label: "Archive", run: () => { kit.notify(null); void kit.send("horizon-archive", { ref: horizon.id }); } }] : [],
      });
    }
  };
  const riskFlags = facts.risks.slice(0, 2);
  const title = renaming ? <RenameField horizon={horizon} write={kit.write} onClose={() => setRenaming(false)} /> : horizon.name;
  return (
    <PlanSection
      id={horizon.identifier}
      name={horizon.name}
      title={title}
      onTitle={renaming ? undefined : () => kit.onOpen(horizon.id)}
      mark="horizon"
      folded={folded && !finishing}
      onFold={finishing ? null : onFold}
      stick={kit.stick}
      landed={landed}
      drop={mark}
      dropHandlers={handlers}
      dropState={state}
      data={{ "data-plan-column": `h:${horizon.id}`, "data-plan-horizon": horizon.identifier, "data-plan-horizon-reopened": horizon.reopened ? "" : undefined }}
      facts={
        renaming ? null : (
          <>
            <HorizonDate horizon={horizon} today={kit.plan.today} canDate={canDate} open={dating} onOpenChange={setDating} write={kit.write} />
            {horizon.percent !== null ? (
              <SegmentedBar meter units={horizon.units} percent={horizon.percent} complete={horizon.complete} className="ms-1.5 w-[160px] flex-none text-label font-semibold text-foreground @max-[740px]/plan:hidden [&>div]:w-[120px] [&>div]:flex-none" />
            ) : null}
            {percent !== null ? <span className="hidden shrink-0 text-label font-semibold tabular-nums @max-[740px]/plan:inline" data-plan-horizon-percent={horizon.identifier}>{percent}</span> : null}
            {horizon.reopened ? (
              <span className="inline-flex h-[18px] shrink-0 items-center rounded border border-border-strong px-1.5 text-caption font-medium text-text-secondary" data-plan-horizon-reopened-badge="">
                Reopened
              </span>
            ) : null}
            {folded ? riskFlags.map((risk) => <Flag key={risk.id} tone={FLAG_TONE[risk.tone]} className="@max-[740px]/plan:hidden">{risk.text}</Flag>) : null}
          </>
        )
      }
      actions={
        <>
          <Button variant="outline" size="sm" className="h-7 @max-[740px]/plan:hidden" onClick={() => kit.onOpen(horizon.id)} data-plan-open-milestone={horizon.identifier}>
            <Milestone aria-hidden />
            Open milestone
          </Button>
          {horizon.runMode !== null && canRun ? (
            <button type="button" className="focus-ring hidden h-7 shrink-0 items-center rounded-md px-2 text-label text-text-secondary hover:bg-surface-hover hover:text-foreground @min-[1040px]/plan:inline-flex" onClick={() => setRunning(true)} data-plan-horizon-run={horizon.identifier}>
              {runSettingLabel(horizon.runMode)}
            </button>
          ) : null}
          {queue ? (
            <Button variant="outline" size="sm" className="h-7 @max-[740px]/plan:hidden" disabled={Boolean(queue.disabledReason)} title={queue.disabledReason} data-plan-horizon-queue={horizon.identifier} onClick={() => queue.call?.route === "plan" && void kit.write(queue.call.verb, queue.call.body)}>
              <ListPlus aria-hidden />
              {queue.disabledReason ? "Queued" : "Queue"}
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7 text-text-tertiary" aria-label={`${horizon.name} options`} data-plan-horizon-menu={horizon.identifier}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56" data-touch-reach={reach ? "" : undefined}>
              <DropdownMenuItem onSelect={() => kit.onOpen(horizon.id)} data-plan-horizon-open={horizon.identifier}>Open milestone</DropdownMenuItem>
              {session && <DropdownMenuItem onSelect={() => openMilestoneIn(session, kit.workspace ?? session.ws, horizon.identifier)}>
                Show in Milestones
              </DropdownMenuItem>}
              {canRename ? <DropdownMenuItem onSelect={() => setRenaming(true)} data-plan-horizon-action="rename">Rename</DropdownMenuItem> : null}
              {canDate ? <DropdownMenuItem onSelect={() => setDating(true)} data-plan-horizon-action="date">{horizon.date ? "Date" : "Add a date"}</DropdownMenuItem> : null}
              {canRun ? <DropdownMenuItem onSelect={() => setRunning(true)} data-plan-horizon-action="run">Agents…</DropdownMenuItem> : null}
              {isTarget ? <DropdownMenuItem onSelect={() => setAdding(true)} data-plan-horizon-action="add-features">Add features…</DropdownMenuItem> : null}
              {finishable ? <DropdownMenuItem onSelect={() => setFinishing(true)} data-plan-horizon-action="finish">Finish milestone…</DropdownMenuItem> : null}
              {queue ? <HorizonMenuItem item={queue} identifier={horizon.identifier} onChoose={(call) => void kit.write(call.verb, call.body)} /> : null}
              {others.map((item) => (
                <HorizonMenuItem key={item.id} item={item} identifier={horizon.identifier} onChoose={(call) => void kit.write(call.verb, call.body)} />
              ))}
              {canReorder && above ? <DropdownMenuItem onSelect={() => reorder(above.id)} data-plan-horizon-action="move-up">Move up</DropdownMenuItem> : null}
              {canReorder && below ? <DropdownMenuItem onSelect={() => reorder(after(below.id))} data-plan-horizon-action="move-down">Move down</DropdownMenuItem> : null}
              {archive || remove || unarchive ? <DropdownMenuSeparator /> : null}
              {unarchive ? <HorizonMenuItem item={{ ...unarchive, label: "Keep on Roadmap" }} identifier={horizon.identifier} onChoose={(call) => void kit.write(call.verb, call.body)} /> : null}
              {archive ? <HorizonMenuItem item={archive} identifier={horizon.identifier} onChoose={(call) => void kit.write(call.verb, call.body)} /> : null}
              {remove ? (
                <DropdownMenuItem disabled={Boolean(remove.disabledReason)} onSelect={() => setRemoving(true)} data-plan-horizon-remove={horizon.identifier} data-plan-horizon-action="remove" className={remove.disabledReason ? "flex-col items-start" : undefined}>
                  <span className="inline-flex items-center gap-2">
                    <Trash2 aria-hidden />
                    Remove milestone…
                  </span>
                  {remove.disabledReason ? <span className="text-caption text-text-tertiary" data-plan-horizon-held="remove">{remove.disabledReason}</span> : null}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
      line2={
        <>
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="focus-ring min-h-0 rounded-sm text-left underline-offset-[3px] hover:text-foreground hover:underline" data-plan-horizon-counts={horizon.identifier}>
                {facts.line}
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-3 text-label" data-plan-horizon-breakdown={horizon.identifier}>
              <Breakdown horizon={horizon} counts={counts} />
            </PopoverContent>
          </Popover>
          {workLink}
          {facts.risks.map((risk) => (
            <span key={risk.id} className={RISK_TONE[risk.tone]} data-plan-horizon-risk={risk.id}>
              {risk.text}
            </span>
          ))}
          {finishable && counts.shipped > counts.open && !finishing ? (
            <button type="button" className="focus-ring min-h-0 rounded-sm font-medium text-text-secondary underline-offset-[3px] hover:text-foreground hover:underline" onClick={() => setFinishing(true)} data-plan-horizon-finish={horizon.identifier}>
              Finish milestone…
            </button>
          ) : null}
          {horizon.reopened ? (
            <span className="inline-flex items-center gap-1.5" data-plan-horizon-reopened-line="">
              archives again when done
              {unarchive ? (
                <button type="button" className="focus-ring min-h-0 rounded-sm font-medium text-text-secondary underline-offset-[3px] hover:text-foreground hover:underline" onClick={() => unarchive.call?.route === "plan" && void kit.write(unarchive.call.verb, unarchive.call.body)} data-plan-horizon-keep={horizon.identifier}>
                  Keep on Roadmap
                </button>
              ) : null}
            </span>
          ) : null}
        </>
      }
    >
      {finishing ? (
        <div className="flex flex-wrap items-center gap-2.5 border-b bg-[color-mix(in_oklab,var(--color-ring)_7%,var(--color-card))] py-2 pr-4 pl-[47px] text-label text-text-secondary @max-[740px]/plan:pl-3" data-plan-finish-strip={horizon.identifier}>
          <span>
            Finish <b className="font-semibold text-foreground">{horizon.name}</b> · {remaining.length} {remaining.length === 1 ? "feature" : "features"} left.
          </span>
          {(horizon.openOtherWorkCount ?? 0) > 0 ? <span>Other open work stays on this milestone.</span> : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" className="h-7" disabled={remaining.length === 0} data-plan-finish-move="">
                Move remaining to…
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" data-touch-reach={reach ? "" : undefined}>
              {targets.filter((target) => target.id !== horizon.id).map((target) => (
                <DropdownMenuItem key={target.id} onSelect={() => void finishTo(target.id)} data-plan-finish-target={target.identifier}>
                  <span aria-hidden className="text-text-tertiary">◇</span>
                  {target.name}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem onSelect={() => void finishTo(null)} data-plan-finish-target="none">Not scheduled</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" variant="ghost" className="h-7" onClick={() => setFinishing(false)} data-plan-finish-cancel="">
            Cancel
          </Button>
        </div>
      ) : null}
      {phases.inProgress.length + phases.upNext.length + phases.exploring.length + phases.shipped.length === 0 ? (
        <p className="m-0 flex flex-wrap items-center gap-2.5 py-3.5 pr-4 pl-[47px] text-label text-text-tertiary @max-[740px]/plan:pl-3" data-plan-section-empty="">
          {kit.filtering ? "Nothing here matches." : horizon.memberCount > 0 ? "Add features to plan alongside this work." : "Nothing scheduled here yet. Drag a feature in, use a row's menu, or add features."}
          {kit.filtering || !isTarget ? null : (
            <button type="button" className="focus-ring min-h-0 rounded-sm font-medium text-text-secondary underline underline-offset-2 hover:text-foreground" onClick={() => setAdding(true)} data-plan-section-add="">
              Add features…
            </button>
          )}
        </p>
      ) : (
        <PlanTree
          track
          groups={groups}
          shipped={finishing ? [] : phases.shipped}
          label={horizon.name}
          onOpen={kit.onOpen}
          onOpenFeature={kit.onOpenFeature}
          onOpenPage={kit.onOpenPage}
          context={rowContext}
          selected={kit.selected}
          unfold={kit.filtering}
          menu={kitMenu(kit, targets)}
          drag={{ movable: (row) => targets.some((target) => canMove(row, target.id)) || canMove(row, null), onDrag: kit.onDrag }}
        />
      )}
      {running ? <RunSettingDialog horizon={horizon} write={kit.write} onClose={() => setRunning(false)} /> : null}
      {removing ? <RemoveHorizonDialog horizon={horizon} counts={counts} archive={archive} write={kit.write} onClose={() => setRemoving(false)} /> : null}
      {adding ? <AddFeaturesDialog kit={kit} horizon={horizon} onClose={() => setAdding(false)} /> : null}
    </PlanSection>
  );
}

/** The horizon's date on its line: "Jan 9 · in 11 days", or Add a date; either opens the editor, with Clear inside. */
function HorizonDate({ horizon, today, canDate, open, onOpenChange, write }: { horizon: HorizonData; today: string; canDate: boolean; open: boolean; onOpenChange: (open: boolean) => void; write: Write }) {
  const when = horizon.date ? <HorizonWhen date={horizon.date} today={today} /> : null;
  if (!canDate) return when ? <span className="shrink-0 truncate px-1 @max-[740px]/plan:hidden">{when}</span> : null;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button type="button" className="focus-ring shrink-0 truncate rounded px-1 py-0.5 text-label text-text-secondary hover:bg-surface-hover hover:text-foreground @max-[740px]/plan:hidden [&_.font-medium]:font-normal [&_.text-foreground]:text-inherit" data-plan-horizon-date={horizon.identifier}>
          {when ?? (
            <span className="inline-flex items-center gap-1 text-text-tertiary">
              <CalendarPlus className="size-3" aria-hidden /> Add a date
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-auto items-center gap-2 p-2" data-plan-horizon-date-editor={horizon.identifier}>
        <DateField
          autoFocus
          defaultValue={horizon.date ?? ""}
          aria-label={`${horizon.name} date`}
          className="h-8 rounded-md border bg-field px-2"
          onChange={(event) => {
            if (!event.target.value) return;
            onOpenChange(false);
            void write("horizon-update", { ref: horizon.id, date: event.target.value });
          }}
        />
        {horizon.date ? (
          <Button size="sm" variant="ghost" className="h-8" onClick={() => { onOpenChange(false); void write("horizon-update", { ref: horizon.id, date: null }); }} data-plan-horizon-clear-date={horizon.identifier}>
            <X aria-hidden /> Clear
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** The full breakdown line 2 opens: features by phase, the work under them, and what needs attention. */
function Breakdown({ horizon, counts }: { horizon: HorizonData; counts: SectionCounts }) {
  const rows: Array<[string, number | string]> = [
    ["In progress", counts.inProgress],
    ["Up next", counts.upNext],
    ["Exploring", counts.exploring],
    ["Shipped", counts.shipped],
  ];
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 font-semibold text-foreground">{horizon.name}</p>
      <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-text-secondary">{label}</dt>
            <dd className="m-0 text-right tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {horizon.units.total > 0 ? <p className="m-0 text-text-secondary">{`Tasks: ${horizon.units.done} done, ${horizon.units.open} open, ${horizon.units.planned} planned`}</p> : null}
      {horizon.unsizedCount > 0 ? <p className="m-0 text-text-secondary">{`${horizon.unsizedCount} without a size`}</p> : null}
      {horizon.needsYou > 0 ? <p className="m-0 text-flag-you">{`${horizon.needsYou} need${horizon.needsYou === 1 ? "s" : ""} you`}</p> : null}
      {horizon.lateCount > 0 ? <p className="m-0 text-flag-late">{`${horizon.lateCount} overdue`}</p> : null}
      {horizon.notStartedCount > 0 ? <p className="m-0 text-flag-todo">{`${horizon.notStartedCount} start overdue`}</p> : null}
    </div>
  );
}

/** Remove…: how many features lose their horizon, Archive instead when it is offered, and no undo. */
function RemoveHorizonDialog({ horizon, counts, archive, write, onClose }: { horizon: HorizonData; counts: SectionCounts; archive: PlanItem | undefined; write: Write; onClose: () => void }) {
  const archiveCall = archive && !archive.disabledReason && archive.call?.route === "plan" ? archive.call : null;
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-md" data-plan-remove-dialog={horizon.identifier}>
        <DialogTitle>Remove {horizon.name}?</DialogTitle>
        <DialogDescription>
          {counts.open === 0 ? "No open feature is on it." : `${counts.open === 1 ? "1 feature loses" : `${counts.open} features lose`} this milestone and go${counts.open === 1 ? "es" : ""} to Not scheduled.`}{" "}
          {counts.shipped > 0 ? `What shipped on it moves to Shipped without a milestone, in History. ` : ""}This cannot be undone.
        </DialogDescription>
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          {archiveCall ? (
            <Button variant="outline" onClick={() => { onClose(); void write(archiveCall.verb, archiveCall.body); }} data-plan-remove-archive="">
              Archive instead
            </Button>
          ) : null}
          <Button variant="destructive" onClick={() => { onClose(); void write("horizon-remove", { ref: horizon.id }); }} data-plan-remove-confirm="">
            Remove
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Add features…: pick open features no horizon carries and move them onto this one, in one write. */
function AddFeaturesDialog({ kit, horizon, onClose }: { kit: FeaturesKit; horizon: HorizonData; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const buckets = notScheduledBuckets(kit.plan, { query });
  const rows = [...buckets.inProgress, ...buckets.shaped, ...buckets.notStarted, ...buckets.quiet, ...buckets.inMilestone].filter((row) => canMove(row, horizon.id));
  const chosen = rows.filter((row) => picked.has(row.key));
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-lg" data-plan-add-features={horizon.identifier}>
        <DialogTitle>Add features to {horizon.name}</DialogTitle>
        <DialogDescription>Open features off the Roadmap.</DialogDescription>
        <Input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search not scheduled…" aria-label="Search not scheduled" className="h-8" />
        <ul className="m-0 max-h-[50vh] list-none overflow-y-auto p-0" data-plan-add-features-list="">
          {rows.length === 0 ? <li className="py-3 text-label text-text-tertiary">Nothing to add.</li> : null}
          {rows.map((row) => (
            <li key={row.key}>
              <label className="flex min-h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 text-body hover:bg-surface-hover">
                <input type="checkbox" className="size-[15px] accent-[var(--color-primary)]" checked={picked.has(row.key)} onChange={() => setPicked((current) => { const next = new Set(current); if (!next.delete(row.key)) next.add(row.key); return next; })} data-plan-add-pick={row.key} />
                <span className="min-w-0 flex-1 truncate">{row.title}</span>
                {row.ref ? <span className="shrink-0 font-mono text-caption text-text-tertiary">{row.ref}</span> : null}
              </label>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={chosen.length === 0} onClick={() => { onClose(); void moveRows(kit.send, kit.plan, chosen, horizon.id, kit.notify); }} data-plan-add-confirm="">
            Add {chosen.length > 0 ? chosen.length : ""}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
