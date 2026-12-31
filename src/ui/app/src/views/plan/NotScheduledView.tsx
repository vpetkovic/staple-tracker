/**
 * NOT SCHEDULED (Features, unified workflow): open features no horizon carries, never anything
 * shipped (that is History's). On the Roadmap, a `PlanSection` after the open horizons with In
 * progress and Shaped, five rows each, parents folded, and View all N. The full view
 * (`← Roadmap / Not scheduled`) adds Not started, Quiet and In a milestone (folded until opened),
 * the origin, milestone and research filters, the sort, its own search, 25 rows at a time, and
 * checkboxes (or `x`) that pick rows for one Move to milestone…, each refusal listed by name.
 * N is always `totalOpen`: the open top-level features, the same on both.
 */
import { ArrowLeft, ArrowRight, ChevronDown, ChevronsDownUp, ChevronsUpDown, Search } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useTouchReach, useFieldText } from "@/lib/unified-workflow";
import { canMove, kitMenu, moveRows, rowContextOf, useRowDrop, type FeaturesKit } from "./plan-board";
import { PlanSection, SectionCount } from "./PlanSection";
import { FeatureColumns, PlanTree } from "./PlanTree";
import { ROADMAP_NONE } from "./plan-memory";
import { moveTargetHorizons, notScheduledBuckets, type NotScheduledBuckets, type NotScheduledOptions, type UnifiedRow } from "./roadmap-model";

/** How many rows a bucket shows on the Roadmap, and per page in the full view. */
export const PREVIEW_ROWS = 5;
export const PAGE_ROWS = 25;

type Bucket = "inProgress" | "shaped" | "notStarted" | "quiet" | "inMilestone";
const BUCKETS: ReadonlyArray<{ id: Bucket; label: string; hint: string; folded: boolean }> = [
  { id: "inProgress", label: "In progress", hint: "started, off the Roadmap", folded: false },
  { id: "shaped", label: "Shaped", hint: "ready for the Roadmap", folded: false },
  { id: "notStarted", label: "Not started", hint: "epics with no work begun", folded: true },
  { id: "quiet", label: "Quiet", hint: "nothing moving for 30 days", folded: true },
  { id: "inMilestone", label: "In a milestone", hint: "already promised to one", folded: true },
];

const WORDS: Record<Bucket, string> = { inProgress: "in progress", shaped: "shaped", notStarted: "not started", quiet: "quiet", inMilestone: "in a milestone" };

/** "2 in progress · 6 not started": what Not scheduled holds, by bucket, the empty ones left out. */
export function notScheduledWords(buckets: NotScheduledBuckets): string {
  return BUCKETS.filter((bucket) => buckets[bucket.id].length > 0).map((bucket) => `${buckets[bucket.id].length} ${WORDS[bucket.id]}`).join(" · ");
}

/** Not scheduled on the Roadmap: In progress and Shaped, five rows each, then View all. */
export function NotScheduledPreview({ kit }: { kit: FeaturesKit }) {
  const whole = useMemo(() => notScheduledBuckets(kit.plan), [kit.plan]);
  const shown = useMemo(() => notScheduledBuckets(kit.shown), [kit.shown]);
  const { mark, handlers, state } = useRowDrop(kit, null);
  const folded = !kit.filtering && (kit.folded[ROADMAP_NONE] ?? false);
  if (kit.filtering && shown.inProgress.length + shown.shaped.length + shown.notStarted.length + shown.quiet.length + shown.inMilestone.length === 0) return null;
  const targets = moveTargetHorizons(kit.plan);
  // Each group's heading counts all it holds; a capped one ends with a quiet link to the rest.
  // While filtering every match shows, in every bucket and uncapped; otherwise In progress and
  // Shaped, five rows each, their headings counting all they hold, a capped one ending with a link.
  const groups = (kit.filtering ? BUCKETS : BUCKETS.slice(0, 2)).map((bucket) => {
    const all = shown[bucket.id];
    const left = kit.filtering ? 0 : all.length - PREVIEW_ROWS;
    return { key: bucket.id, label: bucket.label, hint: bucket.hint, rows: kit.filtering ? all : all.slice(0, PREVIEW_ROWS), total: all.length, more: left > 0 ? `${left} more ${WORDS[bucket.id]}` : null };
  });
  // The buckets the Roadmap leaves to the full view (Not started, Quiet, In a milestone).
  const more = !kit.filtering && shown.notStarted.length + shown.quiet.length + shown.inMilestone.length > 0;
  return (
    <PlanSection
      id="none"
      name="Not scheduled"
      title="Not scheduled"
      folded={folded}
      onFold={kit.filtering ? null : () => kit.onFold({ [ROADMAP_NONE]: !folded })}
      stick={kit.stick}
      drop={mark}
      dropHandlers={handlers}
      dropState={state}
      data={{ "data-plan-column": "h:", "data-plan-ready": "" }}
      facts={<span className="min-w-0 truncate text-label text-text-secondary" data-plan-ready-words="">{whole.totalOpen === 0 ? "nothing here" : notScheduledWords(whole)}</span>}
      actions={
        whole.totalOpen > 0 ? (
          <button type="button" className="focus-ring inline-flex h-7 items-center gap-1 rounded-md px-2 text-label font-medium text-text-secondary hover:bg-surface-hover hover:text-foreground" onClick={() => kit.onSub("not-scheduled")} data-plan-view-all-ready="">
            View all {whole.totalOpen}
            <ArrowRight aria-hidden className="size-3.5" />
          </button>
        ) : null
      }
    >
      {whole.totalOpen === 0 ? (
        <p className="m-0 py-3.5 pr-4 pl-[47px] text-label text-text-tertiary @max-[740px]/plan:pl-3">Nothing here. A shaped idea or an epic off the Roadmap lands here.</p>
      ) : (
        <>
          <PlanTree
            track
            groups={groups}
            label="Not scheduled"
            onOpen={kit.onOpen}
            onOpenFeature={kit.onOpenFeature}
            onOpenPage={kit.onOpenPage}
            context={{ ...rowContextOf(kit.plan), activeWhenUnplanned: true }}
            selected={kit.selected}
            unfold={kit.filtering}
            defaultOpen={false}
            menu={kitMenu(kit, targets)}
            drag={{ movable: (row) => targets.some((target) => canMove(row, target.id)), onDrag: kit.onDrag }}
            onMore={() => kit.onSub("not-scheduled")}
          />
          {more ? (
            <button type="button" className="focus-ring-inset flex min-h-9 w-full items-center gap-2 border-b border-border/70 pr-4 pl-12 text-left text-label font-medium text-text-secondary hover:bg-surface-hover hover:text-foreground @max-[740px]/plan:pl-3" onClick={() => kit.onSub("not-scheduled")} data-plan-ready-more="">
              View all {shown.totalOpen}
              <ArrowRight aria-hidden className="size-3.5" />
            </button>
          ) : null}
        </>
      )}
    </PlanSection>
  );
}

/** A sub-view's bar: `← Roadmap / Name N`, its own Collapse all and search. */
export function SubViewBar({ title, count, onBack, collapse, onCollapse, query, onQuery, placeholder, children }: { title: string; count?: number; onBack: () => void; collapse: boolean; onCollapse?: () => void; query: string; onQuery: (query: string) => void; placeholder: string; children?: ReactNode }) {
  const field = useFieldText("text-body");
  const Icon = collapse ? ChevronsDownUp : ChevronsUpDown;
  return (
    <div className="flex min-h-11 flex-none flex-wrap items-center gap-2.5 border-b px-gutter py-[7px]" data-plan-sub-bar={title}>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-[15px] leading-[22px] font-semibold tracking-[-0.021em]">
        <button type="button" className="focus-ring inline-flex min-h-0 items-center gap-1.5 rounded-sm font-medium text-text-secondary hover:text-foreground" onClick={onBack} data-plan-sub-back="">
          <ArrowLeft aria-hidden className="size-4" />
          Roadmap
        </button>
        <span aria-hidden className="text-text-tertiary">/</span>
        <h2 className="m-0 truncate text-inherit" aria-current="page">
          {title}
        </h2>
        {count !== undefined ? <span className="text-label font-normal text-text-tertiary tabular-nums">{count}</span> : null}
      </nav>
      <span aria-hidden className="ms-auto" />
      {children}
      {onCollapse ? (
        <Button variant="ghost" size="sm" className="h-8" onClick={onCollapse} data-plan-sub-collapse="">
          <Icon aria-hidden />
          <span className="@max-[620px]/plan:hidden">{collapse ? "Collapse all" : "Expand all"}</span>
        </Button>
      ) : null}
      <div className="relative w-[290px] max-w-full @max-[620px]/plan:w-full">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-text-tertiary" />
        <Input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            // An empty field is left, never the page.
            event.stopPropagation();
            if (query !== "") onQuery("");
            else event.currentTarget.blur();
          }}
          placeholder={placeholder}
          aria-label={placeholder.replace(/…$/, "")}
          className={cn("h-8 pl-8", field)}
          data-plan-filter=""
        />
      </div>
    </div>
  );
}

const SORTS: ReadonlyArray<{ id: NonNullable<NotScheduledOptions["sort"]>; label: string }> = [
  { id: "activity", label: "Recent activity" },
  { id: "oldest", label: "Oldest first" },
  { id: "title", label: "Title" },
];

/** The full Not scheduled view. */
export function NotScheduledView({ kit, onBack, embedded }: { kit: FeaturesKit; onBack: () => void; /** All workspaces: inside a workspace's section, under the page's bar and its search; the filters keep their defaults. */ embedded?: { query: string } }) {
  const reach = useTouchReach();
  const [origin, setOrigin] = useState<NonNullable<NotScheduledOptions["origin"]>>("all");
  const [withoutMilestone, setWithoutMilestone] = useState(false);
  const [includeResearch, setIncludeResearch] = useState(false);
  const [sort, setSort] = useState<NonNullable<NotScheduledOptions["sort"]>>("activity");
  const [own, setQuery] = useState(kit.text);
  const query = embedded ? embedded.query : own;
  const [folds, setFolds] = useState<Partial<Record<Bucket, boolean>>>({});
  const [pages, setPages] = useState<Partial<Record<Bucket, number>>>({});
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const buckets = useMemo(() => notScheduledBuckets(kit.plan, { origin, withoutMilestone, includeResearch, sort, query }), [kit.plan, origin, withoutMilestone, includeResearch, sort, query]);
  // The origin tabs' and research toggle's counts: every origin's own, the query and the origin aside.
  const counts = useMemo(
    () => ({
      all: notScheduledBuckets(kit.plan, { origin: "all", withoutMilestone, includeResearch }).totalOpen,
      ideas: notScheduledBuckets(kit.plan, { origin: "ideas", withoutMilestone, includeResearch }).totalOpen,
      epics: notScheduledBuckets(kit.plan, { origin: "epics", withoutMilestone, includeResearch }).totalOpen,
      research: notScheduledBuckets(kit.plan, { origin: "all", withoutMilestone, includeResearch: false }).researchHiddenCount,
    }),
    [kit.plan, withoutMilestone, includeResearch],
  );
  const targets = moveTargetHorizons(kit.plan);
  const searching = query.trim() !== "";
  const isFolded = (bucket: (typeof BUCKETS)[number]) => !searching && (folds[bucket.id] ?? bucket.folded);
  const anyOpen = BUCKETS.some((bucket) => buckets[bucket.id].length > 0 && !isFolded(bucket));
  // A part can be picked as well as its parent: the bulk move takes both.
  const flat = (rows: readonly UnifiedRow[]): UnifiedRow[] => rows.flatMap((row) => [row, ...flat(row.children)]);
  const everyRow = flat(BUCKETS.flatMap((bucket) => buckets[bucket.id]));
  const pickedRows = everyRow.filter((row) => picked.has(row.key));
  const toggle = (row: UnifiedRow) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(row.key)) next.add(row.key);
      return next;
    });
  const moveTo = async (horizonId: string) => {
    const result = await moveRows(kit.send, kit.plan, pickedRows, horizonId, kit.notify);
    if (result === null) return;
    // What moved leaves the picks; what was refused stays picked, so it can be dealt with.
    const refused = new Set((result.refused ?? []).map((refusal) => refusal.ref));
    setPicked(new Set(pickedRows.filter((row) => refused.has(row.id)).map((row) => row.key)));
  };
  const seg = "focus-ring-inset inline-flex h-6 min-h-0 items-center gap-1 rounded-[6.4px] border border-transparent px-2.5 text-label font-medium whitespace-nowrap text-text-secondary";
  const tog = (on: boolean) => cn("focus-ring inline-flex h-[26px] min-h-0 items-center gap-1.5 rounded-full border px-2.5 text-label whitespace-nowrap", on ? "border-primary bg-primary text-primary-foreground" : "text-text-secondary hover:bg-surface-hover");
  const sections = BUCKETS.map((bucket) => {
          const rows = buckets[bucket.id];
          if (rows.length === 0) return null;
          const folded = isFolded(bucket);
          const shown = rows.slice(0, (pages[bucket.id] ?? 1) * PAGE_ROWS);
          const all = rows.every((row) => picked.has(row.key));
          const some = !all && rows.some((row) => picked.has(row.key));
          return (
            <PlanSection
              key={bucket.id}
              id={`ns:${bucket.id}`}
              name={bucket.label}
              title={bucket.label}
              folded={folded}
              onFold={searching ? null : () => setFolds((current) => ({ ...current, [bucket.id]: !folded }))}
              stick={kit.stick}
              lead={
                <input
                  type="checkbox"
                  // The header line starts 4px left of a row's: the box moves over to sit above the rows' boxes.
                  className="ms-1 size-[15px] shrink-0 accent-[var(--color-primary)] @max-[740px]/plan:ms-0"
                  checked={all}
                  ref={(element) => {
                    if (element) element.indeterminate = some;
                  }}
                  onChange={() => setPicked((current) => {
                    const next = new Set(current);
                    for (const row of rows) all ? next.delete(row.key) : next.add(row.key);
                    return next;
                  })}
                  aria-label={`Pick every ${bucket.label.toLowerCase()} feature`}
                  data-plan-pick-all={bucket.id}
                />
              }
              facts={
                <>
                  <SectionCount>{rows.length}</SectionCount>
                  <span className="min-w-0 truncate text-label text-text-tertiary">{bucket.hint}</span>
                </>
              }
            >
              <PlanTree
                track
                groups={[{ key: bucket.id, label: null, rows: shown }]}
                label={bucket.label}
                onOpen={kit.onOpen}
                onOpenFeature={kit.onOpenFeature}
                onOpenPage={kit.onOpenPage}
                context={{ ...rowContextOf(kit.plan), activeWhenUnplanned: true }}
                selected={kit.selected}
                unfold={searching}
                defaultOpen={false}
                menu={kitMenu(kit, targets)}
                pick={{ picked, onPick: toggle }}
              />
              {rows.length > shown.length ? (
                <button type="button" className="focus-ring-inset flex min-h-9 w-full items-center gap-2 border-b border-border/70 pr-4 pl-12 text-left text-label font-medium text-text-secondary hover:bg-surface-hover hover:text-foreground" onClick={() => setPages((current) => ({ ...current, [bucket.id]: (current[bucket.id] ?? 1) + 1 }))} data-plan-ns-more={bucket.id}>
                  Show {Math.min(PAGE_ROWS, rows.length - shown.length)} more
                </button>
              ) : null}
            </PlanSection>
          );
        });
  const bulk = pickedRows.length > 0 ? (
        <div role="region" aria-label="Picked features" className={cn("flex flex-none items-center gap-2 border-t bg-card px-gutter py-2 shadow-[0_-1px_0_var(--color-border)]", embedded && "sticky bottom-0 z-[6]")} data-plan-bulk-bar="" data-touch-reach={reach ? "" : undefined}>
          <span className="text-body font-medium tabular-nums">{pickedRows.length} picked</span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" className="h-8" disabled={targets.length === 0} data-plan-bulk-move="">
                Move to milestone…
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" data-touch-reach={reach ? "" : undefined}>
              {targets.map((target) => (
                <DropdownMenuItem key={target.id} onSelect={() => void moveTo(target.id)} data-plan-bulk-target={target.identifier}>
                  <span aria-hidden className="text-text-tertiary">◇</span>
                  {target.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" variant="ghost" className="h-8" onClick={() => setPicked(new Set())} data-plan-bulk-clear="">
            Clear
          </Button>
        </div>
      ) : null;
  if (embedded) {
    return (
      <div data-plan-not-scheduled="">
        {buckets.totalOpen === 0 ? <p className="m-0 border-b px-gutter py-3 text-label text-text-tertiary">Nothing here.</p> : sections}
        {bulk}
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col" data-plan-not-scheduled="">
      <SubViewBar
        title="Not scheduled"
        count={buckets.totalOpen}
        onBack={onBack}
        collapse={anyOpen}
        onCollapse={() => setFolds(Object.fromEntries(BUCKETS.map((bucket) => [bucket.id, anyOpen])))}
        query={query}
        onQuery={setQuery}
        placeholder="Search not scheduled…"
      />
      <div className="flex min-h-11 flex-none flex-wrap items-center gap-2 border-b px-gutter py-[7px]" data-plan-ns-controls="" data-touch-reach={reach ? "" : undefined}>
        <div role="group" aria-label="Origin" className="inline-flex h-7 items-center gap-0.5 rounded-lg bg-[var(--ds-gray-200)] p-0.5">
          {(["all", "ideas", "epics"] as const).map((id) => (
            <button key={id} type="button" aria-pressed={origin === id} className={cn(seg, origin === id && "border-border bg-card text-foreground shadow-xs")} onClick={() => setOrigin(id)} data-plan-ns-origin={id}>
              {id === "all" ? "All" : id === "ideas" ? "From ideas" : "Direct epics"}
              <span className="font-normal text-text-tertiary tabular-nums">{counts[id]}</span>
            </button>
          ))}
        </div>
        <button type="button" aria-pressed={withoutMilestone} className={tog(withoutMilestone)} onClick={() => setWithoutMilestone((on) => !on)} data-plan-ns-milestone="">
          Without milestone
        </button>
        <button type="button" aria-pressed={includeResearch} className={tog(includeResearch)} onClick={() => setIncludeResearch((on) => !on)} data-plan-ns-research="">
          Include research{counts.research > 0 && !includeResearch ? ` (${counts.research})` : ""}
        </button>
        <span aria-hidden className="ms-auto" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="h-7" data-plan-ns-sort={sort}>
              {SORTS.find((one) => one.id === sort)!.label}
              <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" data-touch-reach={reach ? "" : undefined}>
            {SORTS.map((one) => (
              <DropdownMenuItem key={one.id} onSelect={() => setSort(one.id)} data-plan-ns-sort-option={one.id}>
                {one.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-16" data-plan-scroll-key="sub-not-scheduled">
        <FeatureColumns />
        {buckets.totalOpen === 0 ? <p className="m-0 px-gutter py-6 text-label text-text-tertiary">Nothing here. Every open feature is on the Roadmap.</p> : null}
        {sections}
      </div>
      {bulk}
    </div>
  );
}
