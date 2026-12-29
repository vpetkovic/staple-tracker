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
import { openRecordPage } from "@/lib/record-page";
import { namesIdeaNumber, type AllWorkspacesPlanData, type PlainEpicFeatureData } from "@/lib/plan-types";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { onPlanLensRequest } from "@/lib/shell-events";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { useMediaQuery } from "@/lib/use-media";
import { useResource } from "@/lib/useStaple";
import { ErrorState } from "@/views/ViewChrome";
import { VoidedIdeas, VoidedMenuRow } from "@/components/voided/VoidedSection";
import { History as HistoryIcon, Inbox, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useShowVoided } from "@/lib/show-voided";
import { FeaturesLensControl } from "./FeaturesLensControl";
import { IdeasBoard } from "./IdeasLens";
import { PlanTimeline } from "./PlanTimeline";
import { FeatureColumns } from "./PlanTree";
import { roadmapFinds, usePlanSub, type FeaturesKit, type PlanSub, type Send, type Write } from "./plan-board";
import { focusPlan, focusing } from "./plan-focus";
import { inIdeasLens, lensHolds, type Lens } from "./plan-model";
import { hasRememberedLens, loadPlanMemory, readPlanLens, savePlanMemory, withPlanLens } from "./plan-memory";
import { hasFeatures, sectionHolds, sectionRows, workspaceSummary, type UnifiedRow } from "./roadmap-model";
import { PlanSearch } from "./plan-search";
import { RoadmapSections } from "./HorizonsLens";
import { HistoryView } from "./HistoryView";
import { NotScheduledView, SubViewBar } from "./NotScheduledView";
import { PlanNotice, type Notice } from "./PlanNotice";

type Section = AllWorkspacesPlanData["workspaces"][number];

/** The lens the page opens on: the address's, when it asks for Features with no workspace, else the one remembered here. */
function firstLens(): Lens {
  const params = new URLSearchParams(window.location.search);
  const asked = params.get("view") === "plan" && !params.get("ws") ? readPlanLens(window.location.search) : null;
  // Features opens on the Roadmap until a lens is remembered here.
  return asked ?? (hasRememberedLens(ALL_WORKSPACES) ? loadPlanMemory(ALL_WORKSPACES).lens : "horizons");
}

export function AllWorkspacesPlan({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  const load = useCallback(() => getAllWorkspacesPlan(), []);
  const resource = useResource(load, [session.version], onAuthError);
  const [lens, setLens] = useState<Lens>(firstLens);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // Each workspace's folds, by the Roadmap's keys (`roadmapFoldKey`, `historyFoldKey`); for the visit only.
  const [folds, setFolds] = useState<Record<string, Record<string, boolean>>>({});
  const subNav = usePlanSub();
  // Lens requests from a menu, counted: the same lens asked for again still lands in the address.
  const [asked, setAsked] = useState(0);
  const sub = subNav.sub;
  const [subQuery, setSubQuery] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  // The row being dragged and its workspace: only that workspace's sections are targets.
  const [dragging, setDragging] = useState<{ workspace: string; row: UnifiedRow } | null>(null);
  const openSub = (next: PlanSub | null) => {
    setSubQuery("");
    subNav.open(next);
  };
  // A lens asked for while History or Not scheduled is open is that lens's own page.
  useEffect(
    () =>
      onPlanLensRequest((next) => {
        setLens(next);
        subNav.open(null, { replace: true });
        // The same lens asked for again changes no lens: the count re-runs the effect that writes it into the address.
        setAsked((count) => count + 1);
      }),
    // Once: the request's handler reads only refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    const onPop = () => {
      // An overlay closing (the palette that just asked for a lens) steps back onto the entry it
      // opened over, whose address still names the lens before: that is no person going Back.
      if (traversalKind() === "close") return;
      const next = readPlanLens(window.location.search);
      if (next) setLens(next);
      subNav.fromAddress();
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
  }, [lens, asked]);

  const text = session.filters.text;
  const setText = (next: string) => session.setFilters({ ...session.filters, text: next });
  // Every write goes to the workspace whose section it was made in, and to no other.
  const sendFor = useCallback(
    (ws: string): Send =>
      async (verb, body) => {
        setRefusal(null);
        try {
          const result = await planWrite(verb, { ws, actor: personActor() ?? "ui", ...body });
          // The fresh read follows the refresh, as every other view's does.
          session.refresh();
          return result;
        } catch (error) {
          setRefusal(describeRefusal(error));
          return null;
        }
      },
    [session],
  );
  const writeFor = useCallback((ws: string): Write => { const send = sendFor(ws); return async (verb, body) => (await send(verb, body)) !== null; }, [sendFor]);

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
    sendFor,
    open: (workspace, ref) => session.open(workspace, ref),
    openPage: (workspace, ref) => openRecordPage(session, workspace, ref),
    selection: session.selection,
    folds,
    onFold: (workspace, changes) => setFolds((current) => ({ ...current, [workspace]: { ...(current[workspace] ?? {}), ...changes } })),
    notify: setNotice,
    sub: lens === "horizons" ? sub : null,
    subQuery,
    onSub: openSub,
    dragging,
    onDrag: setDragging,
  };
  const subView = lens === "horizons" ? sub : null;
  return (
    <div className="@container/plan relative flex h-full min-h-0 flex-col" data-plan-view={ALL_WORKSPACES} data-plan-all="" data-touch-reach="">
      {subView ? (
        <SubViewBar title={subView === "history" ? "History" : "Not scheduled"} onBack={() => openSub(null)} collapse={false} query={subQuery} onQuery={setSubQuery} placeholder={subView === "history" ? "Filter archived horizons & shipped features…" : "Search not scheduled…"} />
      ) : phoneSlot ? (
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
        <AllMore lens={lens} onSub={openSub} />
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
        <div className="min-h-0 flex-1 overflow-y-auto pb-16" data-plan-board data-plan-lens-on={lens}>
          {lens === "horizons" && data.workspaces.length > 0 ? <FeatureColumns first={subView === "history" ? "Horizon or feature" : "Feature"} /> : null}
          {data.workspaces.length === 0 ? (
            <EmptyState kind="empty" title="No workspaces yet" data-plan-all-none="" />
          ) : (
            data.workspaces.map((section) => <WorkspaceSection key={section.workspace} section={section} context={context} />)
          )}
          {/* A phone's title row has no room for it beside the lens and the filter. */}
          {phoneSlot ? <VoidedMenuRow className="focus-ring-inset flex min-h-11 w-full items-center gap-2 px-3 text-left text-label text-text-secondary" /> : null}
        </div>
      )}
      <PlanNotice notice={notice} onDismiss={() => setNotice(null)} />
    </div>
  );
}

interface SectionContext {
  lens: Lens;
  text: string;
  filtering: boolean;
  onLens: (lens: Lens) => void;
  writeFor: (ws: string) => Write;
  sendFor: (ws: string) => Send;
  open: (workspace: string, ref: string) => void;
  openPage: (workspace: string, ref: string) => void;
  selection: { workspace: string; ref: string; id?: string } | null;
  folds: Record<string, Record<string, boolean>>;
  onFold: (workspace: string, changes: Record<string, boolean>) => void;
  notify: (notice: Notice | null) => void;
  /** History or all of Not scheduled, each workspace's in its own section; null on the Roadmap. */
  sub: PlanSub | null;
  subQuery: string;
  onSub: (sub: PlanSub | null) => void;
  dragging: { workspace: string; row: UnifiedRow } | null;
  onDrag: (dragging: { workspace: string; row: UnifiedRow } | null) => void;
}

/** All workspaces' ⋯, as one workspace's: History and All not scheduled on the Roadmap, and Show voided. */
function AllMore({ lens, onSub }: { lens: Lens; onSub: (sub: PlanSub) => void }) {
  const [open, setOpen] = useState(false);
  const row = "focus-ring-inset flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-body hover:bg-surface-hover pointer-coarse:min-h-11";
  const choose = (sub: PlanSub) => () => {
    setOpen(false);
    onSub(sub);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="icon" className="relative size-8 min-h-0" aria-label="More" data-plan-more="">
          <MoreHorizontal aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="w-64 max-w-[calc(100vw-1rem)] p-1.5" data-touch-reach="" data-plan-more-menu="">
        {lens === "horizons" ? (
          <>
            <button type="button" className={row} onClick={choose("history")} data-plan-more-history="">
              <HistoryIcon aria-hidden className="size-4 shrink-0 text-text-secondary" />
              History
            </button>
            <button type="button" className={row} onClick={choose("not-scheduled")} data-plan-more-not-scheduled="">
              <Inbox aria-hidden className="size-4 shrink-0 text-text-secondary" />
              All not scheduled
            </button>
          </>
        ) : null}
        <VoidedMenuRow className={row} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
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
  const send = useMemo(() => context.sendFor(workspace), [context.sendFor, workspace]);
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
  // This workspace's own kit: its writes, its move targets, its folds; nothing reaches another workspace.
  const kit: FeaturesKit = {
    plan,
    shown,
    send,
    write,
    notify: context.notify,
    onOpen: openIdea,
    onOpenFeature: openFeature,
    onOpenPage: (row) => context.openPage(workspace, row.item.kind === "idea" ? (row.item.idea.identifier ?? row.item.idea.number ?? row.item.idea.id) : row.item.feature.identifier),
    filtering: context.filtering,
    text: context.text,
    selected: selectedIdea ?? selectedFeature,
    folded: context.folds[workspace] ?? {},
    onFold: (changes) => context.onFold(workspace, changes),
    onSub: context.onSub,
    stick: "workspace",
    dragging: context.dragging?.workspace === workspace ? context.dragging.row : null,
    onDrag: (row) => context.onDrag(row ? { workspace, row } : null),
    workspace,
  };
  let body: ReactNode;
  if (!plan.enabled) body = <Quiet data-plan-workspace-off="">Planning is not set up in this workspace yet.</Quiet>;
  // History and Not scheduled have their own search, and History holds what no live feature does: neither waits on the Roadmap's.
  else if (context.lens === "horizons" && context.sub === "history") body = <HistoryView kit={kit} onBack={() => context.onSub(null)} embedded={{ query: context.subQuery }} />;
  else if (context.lens === "horizons" && context.sub === "not-scheduled") body = <NotScheduledView kit={kit} onBack={() => context.onSub(null)} embedded={{ query: context.subQuery }} />;
  // On Ideas a workspace with nothing yet still gets Raw's capture field: that is where its first feature starts.
  else if (!hasFeatures(plan) && !(context.lens === "ideas" && !context.filtering)) body = <Quiet data-plan-workspace-empty="">No features yet</Quiet>;
  // The Roadmap's search also finds horizons by name and what History holds, as on one workspace.
  else if (context.filtering && !lensHolds(context.lens, shown) && !(context.lens === "horizons" && roadmapFinds(plan, context.text))) body = <Quiet data-plan-workspace-nothing="">Nothing here matches.</Quiet>;
  else if (context.lens === "horizons") body = <WorkspaceRoadmap kit={kit} context={context} />;
  else if (context.lens === "ideas") {
    body = (
      <div data-plan-workspace-ideas="">
        <IdeasBoard plan={shown} write={write} onOpen={openIdea} selected={selectedIdea} filtering={context.filtering} capture={(title) => write("capture", { title })} kit={kit} />
      </div>
    );
  } else {
    // The timeline scrolls inside its own frame, so its section is given a height for its rows.
    const rows = shown.ideas.filter((idea) => idea.maturity !== "dropped").length + shown.horizons.length;
    body = (
      <div style={{ height: Math.min(560, Math.max(220, 34 * (rows + 2) + 44)) }} data-plan-workspace-timeline="">
        <PlanTimeline plan={shown} write={write} onOpen={openIdea} selected={selectedIdea} filtering={context.filtering} roadmap onOpenFeature={openFeature} />
      </div>
    );
  }
  return (
    <section aria-label={workspace} data-plan-workspace={workspace}>
      <header className={`sticky top-0 z-20 flex h-9 min-w-0 items-center gap-2 border-b bg-surface-sunken px-4 @max-[760px]/plan:px-3 ${context.lens === "horizons" ? "@min-[740px]/plan:top-7" : ""}`} data-plan-workspace-header={workspace}>
        <WorkspaceTile name={prefix || workspace} size="sm" />
        <h2 className="m-0 min-w-0 truncate text-body font-semibold">{workspace}</h2>
        <span className="shrink-0 font-mono text-caption text-text-tertiary">{prefix}</span>
        {summary ? <span className="ms-auto min-w-0 truncate text-label text-text-secondary" data-plan-workspace-summary="">{summary}</span> : null}
      </header>
      {body}
    </section>
  );
}

/** One workspace's Roadmap: its horizons that hold something, Not scheduled, and its finished line. */
function WorkspaceRoadmap({ kit, context }: { kit: FeaturesKit; context: SectionContext }) {
  const horizons = kit.plan.horizons.filter((horizon) => sectionHolds(kit.plan, horizon.id));
  const unscheduled = sectionHolds(kit.plan, null);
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
  return <RoadmapSections kit={kit} hideEmpty />;
}

/** "3 features · 2 started · 1 not started": a section's top rows, ideas and plain epics alike; a plain epic nothing under has begun is not started. */
export function sectionWords(rows: ReturnType<typeof sectionRows>): string {
  const states = [...rows.ideas.map((row) => row.idea.state), ...rows.features.map((row) => row.feature.state)];
  const started = states.filter((state) => state === "started").length;
  const notStarted = states.filter((state) => state === "not_started").length;
  return `${states.length} feature${states.length === 1 ? "" : "s"}${started > 0 ? ` · ${started} started` : ""}${notStarted > 0 ? ` · ${notStarted} not started` : ""}`;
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
