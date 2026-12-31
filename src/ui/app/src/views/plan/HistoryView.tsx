/**
 * HISTORY (`← Roadmap / History`): what is done with. Finished milestones (shipped, waiting to be
 * archived), Archived horizons by quarter, Unused milestones (archived holding nothing), and
 * features Shipped without a milestone. Every one is a `PlanSection`, and each horizon inside one is
 * a nested `PlanSection` with its features as `PlanTree` rows on the same full-width grid as the
 * Roadmap's. Its own search (horizon names and numbers, feature titles and numbers) unfolds what
 * it finds; Collapse all folds every section. Folds are remembered (`historyFoldKey`).
 *
 * With the Labs flag off (`LegacyHistory`) Plan's History lists the archived horizons only, each
 * with today's idea rows: no plain epics and no new row.
 */
import { MoreHorizontal, RotateCcw, Archive } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { HorizonData, PlanData } from "@/lib/plan-types";
import { horizonActionItems, offers, type PlanItem } from "@/detail/plain-actions";
import { useTouchReach } from "@/lib/unified-workflow";
import { RenameField, HorizonMenuItem } from "./HorizonHeader";
import { archiveAllOf, archiveHorizons } from "./FinishedLine";
import { kitMenu, rowContextOf, type FeaturesKit, type Write } from "./plan-board";
import { HISTORY_SECTIONS, historyFoldKey } from "./plan-memory";
import { dayLabel } from "./plan-model";
import { planTree } from "./plan-tree";
import { PlanSection, SectionCount } from "./PlanSection";
import { FeatureColumns, PlanTree } from "./PlanTree";
import { SubViewBar } from "./NotScheduledView";
import { newestShippedFirst } from "./feature-row";
import { horizonCounts, roadmapHorizons, shippedWithoutHorizon, unifiedSection, liftOpenFromShipped, type UnifiedRow } from "./roadmap-model";

/** How many features Shipped without a milestone shows before Show more. */
export const HISTORY_ROWS = 12;

/** "Q3 2026": the quarter a horizon finished in (its shipped day, else its date). */
export function quarterOf(horizon: Pick<HorizonData, "shippedAt" | "date">): string {
  const day = horizon.shippedAt ?? horizon.date;
  if (!day) return "Undated";
  const month = Number(day.slice(5, 7));
  return `Q${Math.floor((month - 1) / 3) + 1} ${day.slice(0, 4)}`;
}

/** Archived horizons by the quarter they finished in, newest first. */
export function byQuarter(horizons: readonly HorizonData[]): Array<{ quarter: string; horizons: HorizonData[] }> {
  const sorted = [...horizons].sort((a, b) => (b.shippedAt ?? b.date ?? "").localeCompare(a.shippedAt ?? a.date ?? ""));
  const out: Array<{ quarter: string; horizons: HorizonData[] }> = [];
  for (const horizon of sorted) {
    const quarter = quarterOf(horizon);
    const last = out[out.length - 1];
    if (last && last.quarter === quarter) last.horizons.push(horizon);
    else out.push({ quarter, horizons: [horizon] });
  }
  return out;
}

const matchRow = (row: UnifiedRow, q: string): boolean => row.title.toLowerCase().includes(q) || row.ref?.toLowerCase() === q || row.children.some((child) => matchRow(child, q));
const nameMatch = (horizon: HorizonData, q: string) => horizon.name.toLowerCase().includes(q) || horizon.identifier.toLowerCase() === q;

/** A horizon's rows in History: its live ones (a reopened one), then what shipped, newest first, every part in place. */
function horizonRows(plan: PlanData, horizonId: string): UnifiedRow[] {
  const { live, shipped } = liftOpenFromShipped(unifiedSection(plan, horizonId));
  return [...live, ...newestShippedFirst(shipped)];
}

export function HistoryView({ kit, onBack, embedded, landing = null }: { kit: FeaturesKit; onBack: () => void; /** All workspaces: drawn inside a workspace's section, under the page's own bar and its search. */ embedded?: { query: string }; /** A link's horizon (identifier or id): scrolled to and marked for a moment. */ landing?: string | null }) {
  const [own, setQuery] = useState("");
  const query = embedded ? embedded.query : own;
  const [more, setMore] = useState(1);
  const target = landing === null ? null : (kit.plan.horizons.find((horizon) => horizon.identifier === landing || horizon.id === landing) ?? null);
  const [landed, setLanded] = useState<string | null>(null);
  useEffect(() => {
    if (target === null) return;
    setLanded(target.id);
    const scroll = window.setTimeout(() => document.querySelector(`[data-plan-history-horizon="${CSS.escape(target.identifier)}"]`)?.scrollIntoView({ block: "start" }), 80);
    const mark = window.setTimeout(() => setLanded((current) => (current === target.id ? null : current)), 1600);
    return () => {
      window.clearTimeout(scroll);
      window.clearTimeout(mark);
    };
  }, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = query.trim().toLowerCase();
  const groups = useMemo(() => roadmapHorizons(kit.plan), [kit.plan]);
  const shippedAlone = useMemo(() => shippedWithoutHorizon(kit.plan), [kit.plan]);
  const searching = q !== "";
  const keep = (horizon: HorizonData) => !searching || nameMatch(horizon, q) || horizonRows(kit.plan, horizon.id).some((row) => matchRow(row, q));
  const finished = groups.finished.filter(keep);
  const archived = groups.archived.filter(keep);
  const unused = groups.unused.filter(keep);
  const alone = searching ? shippedAlone.filter((row) => matchRow(row, q)) : shippedAlone;
  const sectionKeys = HISTORY_SECTIONS.map(historyFoldKey);
  const horizonKeys = [...groups.finished, ...groups.archived].map((horizon) => historyFoldKey(horizon.id));
  const keys = [...sectionKeys, ...horizonKeys];
  // Sections start open; a horizon inside one starts folded.
  const isFolded = (key: string, byDefault: boolean) => !searching && (kit.folded[key] ?? byDefault);
  const anyOpen = sectionKeys.some((key) => !isFolded(key, false)) || horizonKeys.some((key) => !isFolded(key, true));
  const fold = (key: string, byDefault: boolean) => (searching ? null : () => kit.onFold({ [key]: !isFolded(key, byDefault) }));
  const section = (id: string, title: string, count: number, word: string, children: ReactNode, actions?: ReactNode) => {
    const key = historyFoldKey(id);
    return (
      <PlanSection id={`history:${id}`} name={title} title={title} folded={isFolded(key, false)} onFold={fold(key, false)} stick={kit.stick} facts={<SectionCount>{`${count} ${word}${count === 1 ? "" : "s"}`}</SectionCount>} actions={actions}>
        {children}
      </PlanSection>
    );
  };
  const horizonSection = (horizon: HorizonData, kind: "finished" | "archived" | "unused") => (
    <HistoryHorizon key={horizon.id} kit={kit} horizon={horizon} kind={kind} query={q} landed={landed === horizon.id} folded={kind === "unused" || isFolded(historyFoldKey(horizon.id), true)} onFold={kind === "unused" ? null : fold(historyFoldKey(horizon.id), true)} />
  );
  const all = archiveAllOf(finished, searching);
  const nothing = finished.length + archived.length + unused.length + alone.length === 0;
  const body = (
    <>

        {nothing ? <p className="m-0 px-gutter py-6 text-label text-text-tertiary" data-plan-history-empty="">{searching ? "Nothing in History matches." : "Nothing in History yet. Finished milestones and work shipped without one land here."}</p> : null}
        {finished.length > 0
          ? section(
              "finished",
              "Finished milestones",
              finished.length,
              "milestone",
              finished.map((horizon) => horizonSection(horizon, "finished")),
              all.refs.length > 0 ? (
                <Button variant="ghost" size="sm" className="h-7" onClick={() => void archiveHorizons(kit, all.refs)} title={all.held ?? undefined} data-plan-archive-all={all.refs.length}>
                  <Archive aria-hidden />
                  {all.label}
                </Button>
              ) : null,
            )
          : null}
        {archived.length > 0
          ? section(
              "archived",
              "Archived milestones",
              archived.length,
              "milestone",
              byQuarter(archived).map(({ quarter, horizons }) => (
                <div key={quarter} data-plan-history-quarter={quarter}>
                  <div className="flex min-h-[30px] items-center border-b bg-surface-sunken pr-4 pl-[22px] text-label font-semibold text-foreground @max-[740px]/plan:pl-3">{quarter}</div>
                  {horizons.map((horizon) => horizonSection(horizon, "archived"))}
                </div>
              )),
            )
          : null}
        {unused.length > 0 ? section("unused", "Unused milestones", unused.length, "milestone", unused.map((horizon) => horizonSection(horizon, "unused"))) : null}
        {alone.length > 0
          ? section(
              "shipped-without-horizon",
              "Shipped without a milestone",
              alone.length,
              "feature",
              <>
                <PlanTree
                  track
                  groups={[{ key: "alone", label: null, rows: alone.slice(0, more * HISTORY_ROWS), settled: true }]}
                  label="Shipped without a milestone"
                  onOpen={kit.onOpen}
                  onOpenFeature={kit.onOpenFeature}
                  onOpenPage={kit.onOpenPage}
                  context={rowContextOf(kit.plan)}
                  selected={kit.selected}
                  unfold={searching}
                  defaultOpen={false}
                  menu={kitMenu(kit, [])}
                />
                {alone.length > more * HISTORY_ROWS ? (
                  <button type="button" className="focus-ring-inset flex min-h-9 w-full items-center pr-4 pl-12 text-left text-label font-medium text-text-secondary hover:bg-surface-hover hover:text-foreground" onClick={() => setMore((page) => page + 1)} data-plan-history-more="">
                    Show {Math.min(HISTORY_ROWS, alone.length - more * HISTORY_ROWS)} more
                  </button>
                ) : null}
              </>,
            )
          : null}
    </>
  );
  if (embedded) return <div data-plan-history="">{body}</div>;
  return (
    <div className="flex h-full min-h-0 flex-col" data-plan-history="">
      <SubViewBar
        title="History"
        onBack={onBack}
        collapse={anyOpen}
        onCollapse={() => kit.onFold(Object.fromEntries(keys.map((key) => [key, anyOpen])))}
        query={query}
        onQuery={setQuery}
        placeholder="Filter archived milestones & shipped features…"
      />
      <div className="min-h-0 flex-1 overflow-y-auto pb-10" data-plan-scroll-key="sub-history">
        <FeatureColumns first="Milestone or feature" />
        {body}
      </div>
    </div>
  );
}

/** A horizon inside a History section: the same section line, nested, with its features as rows. */
function HistoryHorizon({ kit, horizon, kind, query, folded, onFold, landed = false }: { kit: FeaturesKit; horizon: HorizonData; kind: "finished" | "archived" | "unused"; query: string; folded: boolean; onFold: (() => void) | null; landed?: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const reach = useTouchReach();
  const counts = horizonCounts(kit.plan, horizon.id);
  const all = horizonRows(kit.plan, horizon.id);
  const rows = query && !nameMatch(horizon, query) ? all.filter((row) => matchRow(row, query)) : all;
  const items = horizonActionItems("", horizon, true);
  const primary = items.find((item) => item.id === (kind === "finished" ? "archive" : "unarchive"));
  const features = counts.open + counts.shipped;
  const when = horizon.shippedAt ? dayLabel(horizon.shippedAt.slice(0, 10), false) : kind === "unused" ? "Never used" : horizon.date ? dayLabel(horizon.date, false) : "";
  const run = (item: PlanItem) => item.call?.route === "plan" && void kit.write(item.call.verb, item.call.body);
  return (
    <PlanSection
      id={`history:${horizon.identifier}`}
      name={horizon.name}
      title={renaming ? <RenameField horizon={horizon} write={kit.write} onClose={() => setRenaming(false)} /> : horizon.name}
      onTitle={renaming ? undefined : () => kit.onOpen(horizon.id)}
      mark={kind === "unused" ? "horizon" : "finished"}
      nested
      landed={landed}
      folded={folded}
      onFold={rows.length > 0 ? onFold : null}
      data={{ "data-plan-history-horizon": horizon.identifier, "data-plan-history-kind": kind }}
      facts={
        <span className="min-w-0 truncate text-label text-text-tertiary" data-plan-history-facts="">
          {features} feature{features === 1 ? "" : "s"}
          {horizon.units.total > 0 ? ` · ${horizon.units.total} tasks` : ""}
        </span>
      }
      cells={{
        stage: `${features} feature${features === 1 ? "" : "s"}`,
        progress: horizon.units.total > 0 ? `${horizon.units.total} tasks` : null,
        next: primary ? (
          <Button variant="outline" size="sm" className="h-7" disabled={Boolean(primary.disabledReason)} title={primary.disabledReason} onClick={() => (primary.id === "archive" ? void archiveHorizons(kit, [horizon.id]) : run(primary))} data-plan-history-action={primary.id}>
            {primary.id === "archive" ? <Archive aria-hidden /> : <RotateCcw aria-hidden />}
            {primary.id === "archive" ? "Archive" : "Restore"}
          </Button>
        ) : null,
        dates: <span data-plan-history-when="">{when}</span>,
        menu: (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7 text-text-tertiary" aria-label={`${horizon.name} options`} data-plan-horizon-menu={horizon.identifier}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" data-touch-reach={reach ? "" : undefined}>
              <DropdownMenuItem onSelect={() => kit.onOpen(horizon.id)}>Open milestone</DropdownMenuItem>
              {offers(horizon, "rename") ? <DropdownMenuItem onSelect={() => setRenaming(true)}>Rename</DropdownMenuItem> : null}
              {items
                .filter((item) => item.id !== "queue" && item.id !== "run" && item.id !== primary?.id)
                .map((item) => (
                  <HorizonMenuItem key={item.id} item={item.id === "unarchive" ? { ...item, label: "Restore to the Roadmap" } : item} identifier={horizon.identifier} onChoose={(call) => void kit.write(call.verb, call.body)} />
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ),
      }}
    >
      {rows.length > 0 ? (
        <PlanTree
          track
          groups={[{ key: horizon.id, label: null, rows, settled: true }]}
          label={horizon.name}
          onOpen={kit.onOpen}
          onOpenFeature={kit.onOpenFeature}
          onOpenPage={kit.onOpenPage}
          context={rowContextOf(kit.plan)}
          selected={kit.selected}
          unfold={query !== ""}
          defaultOpen={false}
          indent={1}
          menu={kitMenu(kit, [])}
        />
      ) : null}
    </PlanSection>
  );
}

/**
 * History with the Labs flag off: the archived horizons, each folded under its header with
 * Restore, and today's idea rows inside (`PlanTree` without `track`). Nothing else changes.
 */
export function LegacyHistory({ plan, write, onOpen, onBack }: { plan: PlanData; write: Write; onOpen: (id: string) => void; onBack: () => void }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const archived = plan.horizons.filter((horizon) => horizon.effectivelyArchived && (q === "" || nameMatch(horizon, q)));
  return (
    <div className="flex h-full min-h-0 flex-col" data-plan-history="" data-plan-history-legacy="">
      <SubViewBar title="History" onBack={onBack} collapse={open.size > 0} onCollapse={() => setOpen(open.size > 0 ? new Set() : new Set(archived.map((horizon) => horizon.id)))} query={query} onQuery={setQuery} placeholder="Filter archived horizons…" />
      <div className="min-h-0 flex-1 overflow-y-auto pb-10" data-plan-scroll-key="sub-history">
        {archived.length === 0 ? <p className="m-0 px-gutter py-6 text-label text-text-tertiary">No archived horizons.</p> : null}
        {archived.map((horizon) => {
          const folded = !open.has(horizon.id);
          const restore = horizonActionItems("", horizon).find((item) => item.id === "unarchive");
          const rows = planTree({ horizonId: horizon.id, ideas: plan.ideas, horizons: plan.horizons });
          return (
            <PlanSection
              key={horizon.id}
              id={`history:${horizon.identifier}`}
              name={horizon.name}
              title={horizon.name}
              onTitle={() => onOpen(horizon.id)}
              mark="finished"
              stick="none"
              folded={folded}
              onFold={() => setOpen((current) => { const next = new Set(current); if (!next.delete(horizon.id)) next.add(horizon.id); return next; })}
              data={{ "data-plan-history-horizon": horizon.identifier }}
              facts={<span className="text-label text-text-tertiary">{horizon.shippedAt ? dayLabel(horizon.shippedAt.slice(0, 10), false) : horizon.date ? dayLabel(horizon.date, false) : ""}</span>}
              actions={
                restore ? (
                  <Button variant="outline" size="sm" className="h-7" disabled={Boolean(restore.disabledReason)} title={restore.disabledReason} onClick={() => restore.call?.route === "plan" && void write(restore.call.verb, restore.call.body)} data-plan-history-action="unarchive">
                    <RotateCcw aria-hidden />
                    Restore
                  </Button>
                ) : null
              }
            >
              {rows.length > 0 ? <PlanTree rows={rows} opener={{ onOpen }} label={horizon.name} /> : <p className="m-0 py-3 pr-4 pl-[47px] text-label text-text-tertiary">Nothing on it.</p>}
            </PlanSection>
          );
        })}
      </div>
    </div>
  );
}
