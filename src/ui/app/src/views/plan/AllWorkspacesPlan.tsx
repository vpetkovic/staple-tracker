/**
 * FEATURES ON ALL WORKSPACES (unified workflow): every workspace's features on one page, a section
 * per workspace in the order the server lists them, from one read (`/api/plan?scope=all`). Never a
 * card asking to pick a workspace first.
 *
 * Each section opens with a 36px sticky header on the sunken surface: the workspace's tile, its
 * name, its prefix and what it holds ("2 started · 3 shaped · 2 exploring"). Then the lens:
 *
 * - Roadmap: the workspace's horizons as 32px sub-headers, only those holding something, in plan
 *   order, each with its features as on one workspace's Roadmap (track glyph, plain epics with
 *   "No plan", shipped ones on a shelf), and Not scheduled last, folded.
 * - Ideas and Timeline: the workspace's own lens, in its section; Ideas keeps Raw's capture field,
 *   so an idea is captured into the workspace whose section it is typed in.
 *
 * A workspace with no features is one quiet line, "No features yet", and is not hidden; one whose
 * planning is not set up says so in one line. Every row opens in the shared drawer, in its own
 * workspace. Folds and shelves are view state for the visit; the lens is remembered under the
 * All-workspaces plan memory (`ALL_WORKSPACES`), which the palette's "Features › Roadmap" writes.
 */
import { ChevronDown, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { GuardRefusal } from "@/components/GuardRefusal";
import { EmptyState } from "@/components/plain/States";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkspaceTile } from "@/components/workspaces/InspectPreview";
import { personActor } from "@/detail/parts/person";
import { getAllWorkspacesPlan, planWrite, type AuthError } from "@/lib/api";
import { ALL_WORKSPACES } from "@/lib/features-lens";
import { afterHistorySettles, replaceUrl, traversalKind } from "@/lib/back-to-close";
import { namesIdeaNumber, type AllWorkspacesPlanData, type HorizonData, type PlainEpicFeatureData, type PlanData } from "@/lib/plan-types";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { onPlanLensRequest } from "@/lib/shell-events";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useMediaQuery } from "@/lib/use-media";
import { useResource } from "@/lib/useStaple";
import { ErrorState } from "@/views/ViewChrome";
import { VoidedIdeas, VoidedMenuRow, VoidedPlanButton } from "@/components/voided/VoidedSection";
import { useShowVoided } from "@/lib/show-voided";
import { FeaturesLensControl } from "./FeaturesLensControl";
import { IdeasBoard } from "./IdeasLens";
import { PlanTimeline } from "./PlanTimeline";
import { PlanTree } from "./PlanTree";
import { RoadmapRows } from "./FeatureRows";
import type { Write } from "./plan-board";
import { focusPlan, focusing } from "./plan-focus";
import { dayLabel, horizonDone, inIdeasLens, lensHolds, type Lens } from "./plan-model";
import { loadPlanMemory, readPlanLens, savePlanMemory, withPlanLens } from "./plan-memory";
import { SegmentedBar } from "./plan-parts";
import { percentText } from "./plan-tree";
import { hasFeatures, sectionHolds, sectionRows, workspaceSummary } from "./roadmap-model";
import { PlanSearch } from "./plan-search";

type Section = AllWorkspacesPlanData["workspaces"][number];

/** The lens the page opens on: the address's, when it asks for Features with no workspace, else the one remembered here. */
function firstLens(): Lens {
  const params = new URLSearchParams(window.location.search);
  const asked = params.get("view") === "plan" && !params.get("ws") ? readPlanLens(window.location.search) : null;
  return asked ?? loadPlanMemory(ALL_WORKSPACES).lens;
}

export function AllWorkspacesPlan({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  const load = useCallback(() => getAllWorkspacesPlan(), []);
  const resource = useResource(load, [session.version], onAuthError);
  const [lens, setLens] = useState<Lens>(firstLens);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // A section's fold and its shipped shelf, by "<workspace> <horizon id | none>"; for the visit only.
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const [shelves, setShelves] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => onPlanLensRequest(setLens), []);
  useEffect(() => {
    const onPop = () => {
      // An overlay closing (the palette that just asked for a lens) steps back onto the entry it
      // opened over, whose address still names the lens before: that is no person going Back.
      if (traversalKind() === "close") return;
      const next = readPlanLens(window.location.search);
      if (next) setLens(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    savePlanMemory(ALL_WORKSPACES, { ...loadPlanMemory(ALL_WORKSPACES), lens });
    afterHistorySettles(() => {
      const url = new URL(window.location.href);
      if (url.searchParams.get("view") === "plan") replaceUrl(withPlanLens(url.href, lens));
    });
  }, [lens]);

  const text = session.filters.text;
  const setText = (next: string) => session.setFilters({ ...session.filters, text: next });
  const writeFor = useCallback(
    (ws: string): Write =>
      async (verb, body) => {
        setRefusal(null);
        try {
          await planWrite(verb, { ws, actor: personActor() ?? "ui", ...body });
          // The fresh read follows the refresh, as every other view's does.
          session.refresh();
          return true;
        } catch (error) {
          setRefusal(describeRefusal(error));
          return false;
        }
      },
    [session],
  );

  const showVoided = useShowVoided();
  const phoneSlot = usePhoneHeaderSlot();
  const roomy = useMediaQuery("(min-width: 352px)", true);
  const data = resource.data;
  const ideas = useMemo(() => (data ? data.workspaces.reduce((sum, { plan }) => sum + (plan.enabled ? plan.ideas.filter((idea) => inIdeasLens(plan, idea)).length : 0), 0) : null), [data]);
  const filtering = focusing("all", text);
  const context: SectionContext = {
    lens,
    text,
    filtering,
    onLens: setLens,
    writeFor,
    open: (workspace, ref) => session.open(workspace, ref),
    selection: session.selection,
    folds,
    onFold: (key, folded) => setFolds((current) => ({ ...current, [key]: folded })),
    shelves,
    onShelf: (key) =>
      setShelves((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  };
  return (
    <div className="@container/plan relative flex h-full min-h-0 flex-col" data-plan-view={ALL_WORKSPACES} data-plan-all="" data-touch-reach="">
      {phoneSlot ? (
        // A phone: the lens and the filter beside the page name (as Milestones' do), no line under it; an open filter takes the name's row over.
        // Under 352px they do not both fit beside the name: the lens fills a line of its own under it, as a single workspace's does with no pill.
        <>
          {createPortal(
            <div className="flex min-w-0 items-center gap-2.5 [&:has(>[data-plan-search-field][data-open])>:not([data-plan-search-field])]:invisible" data-touch-reach="" data-plan-header-controls="">
              {roomy ? <FeaturesLensControl lens={lens} onLens={setLens} ideas={ideas} /> : null}
              <PlanSearch text={text} onText={setText} label="Filter features" overlay="header" />
            </div>,
            phoneSlot,
          )}
          {roomy ? null : (
            <div className="flex min-w-0 items-center border-b px-gutter py-2" data-plan-bar data-plan-bar-line="" data-plan-phone-line="">
              <FeaturesLensControl lens={lens} onLens={setLens} ideas={ideas} fill />
            </div>
          )}
        </>
      ) : (
      /* Features' one controls line: the lens on the left, the filter on the right. */
      <div className="relative flex min-h-[49px] flex-nowrap items-center gap-x-2 border-b px-gutter py-2 @max-[620px]/plan:min-h-0 @max-[620px]/plan:gap-x-1 @max-[620px]/plan:pt-1.5 @max-[620px]/plan:pb-[5px] @max-[620px]/plan:[&:has(>[data-plan-search-field][data-open])>:not([data-plan-search-field])]:invisible" data-plan-bar data-plan-bar-line="">
        <FeaturesLensControl lens={lens} onLens={setLens} ideas={ideas} />
        <span aria-hidden className="ms-auto" />
        <PlanSearch text={text} onText={setText} label="Filter features" overlay />
        <VoidedPlanButton />
      </div>
      )}
      {refusal ? (
        <div className="px-gutter pt-2" data-plan-refusal>
          <GuardRefusal refusal={refusal} onDismiss={() => setRefusal(null)} />
        </div>
      ) : null}
      {showVoided ? <VoidedIdeas workspace={null} onAuthError={onAuthError} /> : null}
      {!data ? (
        resource.error ? <ErrorState error={resource.error} /> : <AllSkeleton />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pb-6" data-plan-board data-plan-lens-on={lens}>
          {data.workspaces.length === 0 ? (
            <EmptyState kind="empty" title="No workspaces yet" data-plan-all-none="" />
          ) : (
            data.workspaces.map((section) => <WorkspaceSection key={section.workspace} section={section} context={context} />)
          )}
          {/* A phone's title row has no room for it beside the lens and the filter. */}
          {phoneSlot ? <VoidedMenuRow className="focus-ring-inset flex min-h-11 w-full items-center gap-2 px-3 text-left text-label text-text-secondary" /> : null}
        </div>
      )}
    </div>
  );
}

interface SectionContext {
  lens: Lens;
  text: string;
  filtering: boolean;
  onLens: (lens: Lens) => void;
  writeFor: (ws: string) => Write;
  open: (workspace: string, ref: string) => void;
  selection: { workspace: string; ref: string; id?: string } | null;
  folds: Record<string, boolean>;
  onFold: (key: string, folded: boolean) => void;
  shelves: ReadonlySet<string>;
  onShelf: (key: string) => void;
}

/** A quiet line under a workspace's header: nothing here, and why. */
function Quiet({ children, ...data }: { children: ReactNode } & Record<`data-${string}`, string>) {
  return (
    <p {...data} className="m-0 border-b py-2.5 pr-4 pl-4 text-label text-text-tertiary @max-[760px]/plan:px-3">
      {children}
    </p>
  );
}

function WorkspaceSection({ section, context }: { section: Section; context: SectionContext }) {
  const { workspace, prefix, plan } = section;
  const shown = useMemo(() => (plan.enabled ? focusPlan(plan, "all", context.text) : plan), [plan, context.text]);
  const summary = plan.enabled ? workspaceSummary(plan) : null;
  const write = useMemo(() => context.writeFor(workspace), [context.writeFor, workspace]);
  const selected = context.selection && context.selection.workspace === workspace ? context.selection : null;
  // The drawer's open record, as a row knows it: an idea by its id, a plain epic by its ticket number.
  const selectedIdea = selected ? (plan.ideas.find((idea) => idea.id === selected.ref || idea.id === selected.id || idea.identifier === selected.ref || namesIdeaNumber(idea, selected.ref))?.id ?? null) : null;
  const selectedFeature = selected ? ((plan.features ?? []).find((feature) => feature.identifier === selected.ref || feature.id === selected.id)?.id ?? null) : null;
  const openIdea = (id: string) => {
    const idea = plan.ideas.find((candidate) => candidate.id === id);
    const horizon = plan.horizons.find((candidate) => candidate.id === id);
    context.open(workspace, idea?.identifier ?? idea?.number ?? horizon?.identifier ?? id);
  };
  const openFeature = (feature: PlainEpicFeatureData) => context.open(workspace, feature.identifier);
  let body: ReactNode;
  if (!plan.enabled) body = <Quiet data-plan-workspace-off="">Planning is not set up in this workspace yet.</Quiet>;
  // On Ideas a workspace with nothing yet still gets Raw's capture field: that is where its first feature starts.
  else if (!hasFeatures(plan) && !(context.lens === "ideas" && !context.filtering)) body = <Quiet data-plan-workspace-empty="">No features yet</Quiet>;
  else if (context.filtering && !lensHolds(context.lens, shown)) body = <Quiet data-plan-workspace-nothing="">Nothing here matches.</Quiet>;
  else if (context.lens === "horizons") body = <WorkspaceRoadmap workspace={workspace} plan={shown} context={context} selectedIdea={selectedIdea} selectedFeature={selectedFeature} onOpenIdea={openIdea} onOpenFeature={openFeature} />;
  else if (context.lens === "ideas") {
    body = (
      <div data-plan-workspace-ideas="">
        <IdeasBoard plan={shown} write={write} onOpen={openIdea} selected={selectedIdea} filtering={context.filtering} capture={(title) => write("capture", { title })} />
      </div>
    );
  } else {
    // The timeline scrolls inside its own frame, so its section is given a height for its rows.
    const rows = shown.ideas.filter((idea) => idea.maturity !== "dropped").length + shown.horizons.length;
    body = (
      <div style={{ height: Math.min(560, Math.max(220, 34 * (rows + 2) + 44)) }} data-plan-workspace-timeline="">
        <PlanTimeline plan={shown} write={write} onOpen={openIdea} selected={selectedIdea} filtering={context.filtering} />
      </div>
    );
  }
  return (
    <section aria-label={workspace} data-plan-workspace={workspace}>
      <header className="sticky top-0 z-20 flex h-9 min-w-0 items-center gap-2 border-b bg-surface-sunken px-4 @max-[760px]/plan:px-3" data-plan-workspace-header={workspace}>
        <WorkspaceTile name={prefix || workspace} size="sm" />
        <h2 className="m-0 min-w-0 truncate text-body font-semibold">{workspace}</h2>
        <span className="shrink-0 font-mono text-caption text-text-tertiary">{prefix}</span>
        {summary ? <span className="ms-auto min-w-0 truncate text-label text-text-secondary" data-plan-workspace-summary="">{summary}</span> : null}
      </header>
      {body}
    </section>
  );
}

/** One workspace's Roadmap: its horizons that hold something, then Not scheduled, folded. */
function WorkspaceRoadmap({
  workspace,
  plan,
  context,
  selectedIdea,
  selectedFeature,
  onOpenIdea,
  onOpenFeature,
}: {
  workspace: string;
  plan: PlanData;
  context: SectionContext;
  selectedIdea: string | null;
  selectedFeature: string | null;
  onOpenIdea: (id: string) => void;
  onOpenFeature: (feature: PlainEpicFeatureData) => void;
}) {
  const horizons = plan.horizons.filter((horizon) => sectionHolds(plan, horizon.id));
  const unscheduled = sectionHolds(plan, null);
  if (horizons.length === 0 && !unscheduled) {
    // What it holds is still being thought through: on Ideas, one click away.
    return (
      <Quiet data-plan-workspace-unplanned="">
        Nothing on the roadmap yet.{" "}
        <button type="button" className="focus-ring rounded-sm font-medium text-text-secondary underline underline-offset-2 hover:text-foreground" onClick={() => context.onLens("ideas")} data-plan-workspace-to-ideas="">
          See its ideas
        </button>
      </Quiet>
    );
  }
  const section = (horizon: HorizonData | null) => {
    const key = `${workspace} ${horizon?.id ?? "none"}`;
    const rows = sectionRows(plan, horizon?.id ?? null);
    // Not scheduled starts folded, a done horizon too; a filter unfolds everything.
    const folded = !context.filtering && (context.folds[key] ?? (horizon === null || horizonDone(horizon)));
    return (
      <div key={key} data-plan-column={horizon ? `h:${horizon.id}` : "none"}>
        <SubHeader horizon={horizon} rows={rows} folded={folded} onFold={context.filtering ? null : () => context.onFold(key, !folded)} />
        {folded ? null : (
          <RoadmapRows
            section={key}
            ideas={rows.ideas}
            features={rows.features}
            tree={(shown) => <PlanTree rows={shown} opener={{ onOpen: onOpenIdea }} unfold={context.filtering} selected={selectedIdea} label={horizon?.name ?? "Not scheduled"} track />}
            onOpenFeature={onOpenFeature}
            selected={selectedFeature}
            filtering={context.filtering}
            shelfOpen={context.shelves.has(key)}
            onShelf={() => context.onShelf(key)}
          />
        )}
      </div>
    );
  };
  return (
    <>
      {horizons.map((horizon) => section(horizon))}
      {unscheduled ? section(null) : null}
    </>
  );
}

/** "3 features · 2 started · 1 not started": a section's top rows, ideas and plain epics alike; a plain epic nothing under has begun is not started. */
export function sectionWords(rows: ReturnType<typeof sectionRows>): string {
  const states = [...rows.ideas.map((row) => row.idea.state), ...rows.features.map((row) => row.feature.state)];
  const started = states.filter((state) => state === "started").length;
  const notStarted = states.filter((state) => state === "not_started").length;
  return `${states.length} feature${states.length === 1 ? "" : "s"}${started > 0 ? ` · ${started} started` : ""}${notStarted > 0 ? ` · ${notStarted} not started` : ""}`;
}

/** A horizon's 32px sub-header on All workspaces (or Not scheduled's): fold, `◇`, name, date, counts, and its bar and percent. */
function SubHeader({ horizon, rows, folded, onFold }: { horizon: HorizonData | null; rows: ReturnType<typeof sectionRows>; folded: boolean; onFold: (() => void) | null }) {
  const name = horizon?.name ?? "Not scheduled";
  const Icon = folded ? ChevronRight : ChevronDown;
  const percent = horizon ? percentText(horizon.percent, horizon.complete) : null;
  return (
    <div className="sticky top-9 z-10 flex h-8 min-w-0 items-center gap-2 border-b bg-card px-4 @max-[760px]/plan:px-3" data-plan-sub-horizon={horizon?.identifier ?? "none"}>
      {onFold ? (
        <button type="button" aria-expanded={!folded} aria-label={`${folded ? "Show" : "Hide"} ${name}`} onClick={onFold} className="focus-ring relative -ml-1 inline-flex size-5 min-h-0 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover pointer-coarse:before:absolute pointer-coarse:before:-inset-3 pointer-coarse:before:content-['']" data-plan-sub-fold="">
          <Icon aria-hidden className="size-3.5" />
        </button>
      ) : (
        <span aria-hidden className="-ml-1 size-5 shrink-0" />
      )}
      {horizon ? <span aria-hidden className="ms-0.5 me-0.5 size-[7px] shrink-0 rotate-45 border border-text-tertiary" data-plan-horizon-mark="" /> : null}
      <h3 className="m-0 min-w-0 truncate text-body font-semibold">{name}</h3>
      {horizon ? <span className="shrink-0 text-caption text-text-tertiary">{horizon.date ? dayLabel(horizon.date, false) : "no date"}</span> : null}
      <span className="min-w-0 truncate text-caption text-text-tertiary" data-plan-sub-words="">
        {sectionWords(rows)}
      </span>
      {horizon && horizon.percent !== null ? (
        <span className="ms-auto flex shrink-0 items-center gap-2 @max-[620px]/plan:hidden">
          <SegmentedBar units={horizon.units} percent={horizon.percent} complete={horizon.complete} className="mt-0 w-[160px] flex-none [&>div]:w-[120px] [&>div]:flex-none [&>span]:text-caption" />
        </span>
      ) : null}
      {horizon && percent !== null ? <span className="ms-auto hidden shrink-0 text-caption font-semibold tabular-nums @max-[620px]/plan:inline">{percent}</span> : null}
    </div>
  );
}

/** While the read is on its way: three ghost sections with two ghost rows each. */
function AllSkeleton() {
  return (
    <div className="min-h-0 flex-1 overflow-hidden" aria-busy="true" data-plan-loading="all">
      <span role="status" className="sr-only">
        Loading features
      </span>
      {[0, 1, 2].map((section) => (
        <div key={section}>
          <div className="flex h-9 items-center gap-2 border-b bg-surface-sunken px-4">
            <Skeleton className="size-6 rounded-md" />
            <Skeleton className="h-3.5 w-28" />
          </div>
          {[0, 1].map((row) => (
            <div key={row} className="flex h-10 items-center gap-3 border-b px-4">
              <Skeleton className="h-1 w-[38px]" />
              <Skeleton className="h-3.5" style={{ width: 140 + ((section * 2 + row) * 67) % 200 }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
