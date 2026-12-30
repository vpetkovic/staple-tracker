/**
 * The Plan destination (design/plan.md): ideas and horizons above the tracker.
 *
 * Three lenses on the same ideas under one toolbar: Ideas (columns by maturity, capture at the
 * top of Raw), Horizons (Not scheduled and each horizon in order) and Timeline (planned, baseline
 * and actual windows on a month axis). The toolbar's "Show only" focus and filter narrow every
 * lens alike, keeping each match's parents. Any card or row opens the idea in the shared detail
 * drawer, the same one every issue opens in; the drawer chooses its tabs and actions by the
 * record's kind and lifecycle state. The layout follows the Plan container's width
 * (`@container/plan`), not the viewport's.
 *
 * The page is the person: the server records every write here as the person's, which is what
 * lets it set maturity, horizons, dates and the baseline that an agent may not.
 */
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, FileUp, History as HistoryIcon, Inbox, Lightbulb, MoreHorizontal, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { GuardRefusal } from "@/components/GuardRefusal";
import { useDeferredWrite } from "@/lib/deferred-write";
import { WorkspaceTile } from "@/components/nav/WorkspaceSwitcher";
import { PlainCard } from "@/components/plain/PlainCard";
import { EmptyState, EmptyStateAction } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { DetailTabStrip } from "@/detail/tabs/DetailTabStrip";
import { useIsDesk } from "@/lib/use-media";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { afterHistorySettles, replaceUrl, traversalKind } from "@/lib/back-to-close";
import { personActor } from "@/detail/parts/person";
import { getPlan, planWrite, type AuthError } from "@/lib/api";
import { openRecordPage } from "@/lib/record-page";
import { namesIdeaNumber, type PlainEpicFeatureData, type PlanData } from "@/lib/plan-types";
import { useRecordPage } from "@/lib/record-page";
import { describeRefusal, type Refusal } from "@/lib/refusal";
import { useSession } from "@/lib/session";
import { onPlanLensRequest } from "@/lib/shell-events";
import { useUnifiedWorkflow } from "@/lib/unified-workflow";
import { useResource } from "@/lib/useStaple";
import type { WorkspaceRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ErrorState } from "@/views/ViewChrome";
import { workspaceScope } from "@/views/workspace-scope";
import { AddHorizon, foldAll, FoldAll, HorizonsBoard, NONE } from "./HorizonsLens";
import { IdeasBoard, IdeasNothing } from "./IdeasLens";
import { ImportForm, ImportIdea } from "./ImportIdea";
import { PlanFilesDialog } from "./PlanFiles";
import { PlanTimeline } from "./PlanTimeline";
import { roadmapFinds, usePlanSub, type BoardProps, type FeaturesKit, type PlanSub, type Send, type Write } from "./plan-board";
import { focusCounts, focusing, focusPlan, type PlanFocus } from "./plan-focus";
import { inIdeasLens, LENSES, lensHolds, type Lens } from "./plan-model";
import { PlanSearch } from "./plan-search";
import { CaptureForm, PLAN_WIDTH, useElementWidth } from "./plan-parts";
import { hasRememberedLens, historyFoldKey, keepFolds, loadPlanMemory, readPlanLens, roadmapFoldKeys, savePlanMemory, withPlanLens } from "./plan-memory";
import { HistoryView, LegacyHistory } from "./HistoryView";
import { NotScheduledView } from "./NotScheduledView";
import { NewHorizonDialog } from "./NewHorizonDialog";
import { PlanNotice, type Notice } from "./PlanNotice";
import { roadmapHorizons, type UnifiedRow } from "./roadmap-model";
import { AllWorkspacesPlan } from "./AllWorkspacesPlan";
import { FeaturesLensControl } from "./FeaturesLensControl";
import { VoidedIdeas, VoidedMenuRow, VoidedPlanButton } from "@/components/voided/VoidedSection";
import { useShowVoided } from "@/lib/show-voided";
import "@/styles/touch-reach.css";

export function PlanView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  const unified = useUnifiedWorkflow();
  const scope = workspaceScope(session.mode, session.ws, session.workspaces);
  if (scope.kind === "choose") {
    // Features on All workspaces: every workspace's, a section each, never a card asking to pick one.
    return unified ? <AllWorkspacesPlan onAuthError={onAuthError} /> : <ChoosePlanWorkspace workspaces={scope.workspaces} onChoose={session.setWs} />;
  }
  // The server refuses the plan of a workspace without planning: the page says so instead of asking.
  if (session.planningEnabled !== true) return <PlanNotSetUp workspace={scope.slug} unified={unified} />;
  return <WorkspacePlan key={scope.slug} workspace={scope.slug} onAuthError={onAuthError} unified={unified} />;
}

/**
 * Plan on All workspaces: which workspace's? A row each, from the list the page already holds, in
 * the switcher's row anatomy. Choosing one switches the page to it, which stays on Plan.
 */
function ChoosePlanWorkspace({ workspaces, onChoose }: { workspaces: readonly WorkspaceRef[]; onChoose: (slug: string) => void }) {
  if (workspaces.length === 0) return <div className="empty-host h-full overflow-y-auto"><EmptyState kind="empty" title="No workspaces yet" /></div>;
  return (
    <div className="h-full overflow-y-auto px-4 py-8" data-plan-choose>
      <section aria-labelledby="plan-choose" className="mx-auto max-w-[520px] rounded-xl border bg-card p-1.5">
        <h2 id="plan-choose" className="mx-2.5 mt-2.5 mb-0.5 text-[15px] leading-[22px] font-semibold">
          Plan belongs to one workspace
        </h2>
        <p className="mx-2.5 mt-0 mb-2 text-body text-text-secondary">Pick the workspace whose plan you want. The page switches to it.</p>
        <ul role="list" className="flex flex-col">
          {workspaces.map((workspace) => (
            <li key={workspace.slug}>
              <button
                type="button"
                data-plan-workspace={workspace.slug}
                onClick={() => onChoose(workspace.slug)}
                className="flex h-12 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-[15px] font-medium transition-colors hover:bg-surface-hover focus-ring-inset md:h-11 md:text-body"
              >
                <WorkspaceTile workspace={workspace} />
                <span className="min-w-0 flex-1 truncate">{workspace.slug}</span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-text-tertiary" />
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function WorkspacePlan({ workspace, onAuthError, unified }: { workspace: string; onAuthError: (error: AuthError) => void; unified: boolean }) {
  const session = useSession();
  const ws = workspace || undefined;
  const load = useCallback(() => getPlan({ ws }), [ws]);
  const resource = useResource(load, [ws, session.version], onAuthError);
  const [written, setWritten] = useState<PlanData | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // View state only: it starts again with each workspace (this component is keyed by it) and is not remembered.
  const [focus, setFocus] = useState<PlanFocus>("all");
  const memory = useRef(loadPlanMemory(workspace));
  const [folded, setFolded] = useState(() => memory.current.folded);
  // The Horizons sections a link unfolded for this visit, by horizon id; not remembered.
  const [visit, setVisit] = useState<ReadonlySet<string>>(() => new Set());
  const [lens, setLens] = useState<Lens>(() => {
    const params = new URLSearchParams(window.location.search);
    const sameWorkspace = !params.get("ws") || params.get("ws") === workspace;
    // Features opens on the Roadmap until a lens is remembered here.
    return (params.get("view") === "plan" && sameWorkspace ? readPlanLens(window.location.search) : null) ?? (unified && !hasRememberedLens(workspace) ? "horizons" : memory.current.lens);
  });
  // History or all of Not scheduled, over the Roadmap (or Plan's History with the flag off): in the address, so Back returns.
  const subNav = usePlanSub();
  // Lens requests from a menu, counted: the same lens asked for again still lands in the address.
  const [asked, setAsked] = useState(0);
  const sub = subNav.sub;
  const openSub = (next: PlanSub | null) => subNav.open(next);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [newHorizon, setNewHorizon] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const scrollReady = useRef(false);
  const deferScroll = useDeferredWrite(200);
  const restored = useRef(false);
  const chooseLens = (next: Lens) => {
    scrollReady.current = false;
    setLens(next);
  };
  useEffect(() => {
    const onPop = () => {
      // Features (unified workflow): the palette closing after "Features › Roadmap" steps back onto
      // an address naming the lens before; an overlay closing is no person going Back.
      if (unified && traversalKind() === "close") return;
      const next = readPlanLens(window.location.search);
      if (next) chooseLens(next);
      subNav.fromAddress();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [unified]);
  // A lens asked for from a menu (the palette's "Features › Roadmap"): lib/features-lens.ts.
  // A lens asked for while History or Not scheduled is open is the Roadmap's (or the lens's) own page.
  useEffect(
    () =>
      onPlanLensRequest((next) => {
        chooseLens(next);
        subNav.open(null, { replace: true });
        // The same lens asked for again changes no lens: the count re-runs the effect that writes it into the address.
        setAsked((count) => count + 1);
      }),
    // Once: the request's handler reads only refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  // A link to a horizon that is History's (finished, archived or unused) lands there: History opens
  // with its section and the horizon unfolded, and the horizon is scrolled to and marked.
  const landingPlan = written ?? resource.data;
  const landedOn = useRef<string | null>(null);
  useEffect(() => {
    const target = session.milestoneFocus;
    if (!unified || !landingPlan?.enabled || !target || landedOn.current === target) return;
    const horizon = landingPlan.horizons.find((candidate) => candidate.identifier === target || candidate.id === target);
    if (!horizon) return;
    const groups = roadmapHorizons(landingPlan);
    const section = groups.finished.includes(horizon) ? "finished" : groups.archived.includes(horizon) ? "archived" : groups.unused.includes(horizon) ? "unused" : null;
    if (section === null) return;
    landedOn.current = target;
    const ids = landingPlan.horizons.map((candidate) => candidate.id);
    memory.current.folded = keepFolds(memory.current.folded, { [historyFoldKey(section)]: false, [historyFoldKey(horizon.id)]: false }, [NONE, ...ids, ...roadmapFoldKeys(ids)]);
    savePlanMemory(workspace, memory.current);
    setFolded(memory.current.folded);
    chooseLens("horizons");
    subNav.open("history");
    // Once per landing, when the plan is there to say where the horizon is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.milestoneFocus, landingPlan, unified]);
  useEffect(() => {
    memory.current.lens = lens;
    savePlanMemory(workspace, memory.current);
    afterHistorySettles(() => {
      const url = new URL(window.location.href);
      if (url.searchParams.get("view") === "plan") replaceUrl(withPlanLens(url.href, lens));
    });
  }, [lens, workspace, asked]);
  // The open ticket is shown as its page, straight from the rail or turned from a drawer (Open full view).
  const asPage = useRecordPage() !== null;
  // Navigation closes the old drawer first. Restore only after that history operation settles.
  useEffect(() => {
    const id = requestAnimationFrame(() => afterHistorySettles(() => {
      const requested = new URLSearchParams(window.location.search).get("issue");
      restored.current = true;
      if (!requested && memory.current.record) session.open(workspace, memory.current.record);
    }));
    return () => cancelAnimationFrame(id);
  }, [workspace]);
  useEffect(() => {
    // Not before the restore: a ticket still open here is the last page's, and this navigation is closing it.
    if (!restored.current) return;
    // A feature's page is a place of its own, not a drawer over the plan: it is not brought back as one.
    const drawer = session.selection?.workspace === workspace && !asPage;
    memory.current.record = drawer ? session.selection!.id ?? session.selection!.ref : null;
    savePlanMemory(workspace, memory.current);
  }, [session.selection, asPage, workspace]);
  const rememberScroll = (target: HTMLElement) => {
    if (!scrollReady.current) return;
    if (!target.matches("[data-plan-board], [data-plan-timeline-frame], [data-plan-scroll-key]")) return;
    const key = target.dataset.planScrollKey ? `${lens}:${target.dataset.planScrollKey}` : lens;
    memory.current.scroll[key] = { left: target.scrollLeft, top: target.scrollTop };
    // Once the scrolling stops, not per frame; only the positions, over what is stored then.
    const scroll = { ...memory.current.scroll };
    deferScroll(() => savePlanMemory(workspace, { ...loadPlanMemory(workspace), scroll }));
  };
  useLayoutEffect(() => {
    scrollReady.current = false;
    const saved = { ...memory.current.scroll };
    // Boards mount after the request. Run after their own initial layout, including timeline centering.
    const id = requestAnimationFrame(() => {
      for (const element of frame.current?.querySelectorAll<HTMLElement>("[data-plan-board], [data-plan-timeline-frame], [data-plan-scroll-key]") ?? []) {
        const key = element.dataset.planScrollKey ? `${lens}:${element.dataset.planScrollKey}` : lens;
        const position = saved[key];
        if (position) { element.scrollLeft = position.left; element.scrollTop = position.top; }
      }
      scrollReady.current = true;
    });
    return () => cancelAnimationFrame(id);
  }, [lens, sub, resource.data !== undefined]);

  const showVoided = useShowVoided();
  const [filesOpen, setFilesOpen] = useState(false);
  // `/` puts the cursor in the page's filter (the sub-view's own search there), unless typing already.
  useEffect(() => {
    if (!unified) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]")) return;
      // The field that is drawn: a narrower page's is hidden behind its button until opened.
      const field = [...(frame.current?.querySelectorAll<HTMLInputElement>("[data-plan-filter]") ?? [])].find((input) => input.offsetParent !== null);
      if (field) {
        event.preventDefault();
        field.focus();
        return;
      }
      const toggle = frame.current?.querySelector<HTMLButtonElement>("[data-plan-search-toggle]");
      if (toggle && toggle.offsetParent !== null) {
        event.preventDefault();
        toggle.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [unified]);
  // A fresh read replaces what the last write answered.
  useEffect(() => setWritten(null), [resource.data]);

  // Every write, with what it answered whole (the batch verbs' lists); null when it was refused.
  const send: Send = useCallback(
    async (verb, body) => {
      setRefusal(null);
      try {
        const result = await planWrite(verb, { ws, actor: personActor() ?? "ui", ...body });
        setWritten(result.plan);
        // The drawer and every other view read the same records: tell them it changed.
        session.refresh();
        return result;
      } catch (error) {
        setRefusal(describeRefusal(error));
        return null;
      }
    },
    [ws, session],
  );
  const write: Write = useCallback(async (verb, body) => (await send(verb, body)) !== null, [send]);
  const [dragging, setDragging] = useState<UnifiedRow | null>(null);

  const plan = written ?? resource.data;
  const text = session.filters.text;
  const shown = useMemo(() => (plan?.enabled ? focusPlan(plan, focus, text) : null), [plan, focus, text]);
  const roadmapFold = useMemo(() => (plan?.enabled && unified && lens === "horizons" ? foldAll(plan, folded, visit, true) : null), [plan, unified, lens, folded, visit]);
  if (!plan) return resource.error ? <ErrorState error={resource.error} /> : <PlanSkeleton lens={lens} unified={unified} />;
  if (!plan.enabled) return <PlanNotSetUp workspace={workspace} unified={unified} />;

  // An idea opens by its idea number, a promoted one by its ticket number, both in the shared drawer; by its id only while unnumbered.
  const open = (id: string) => {
    const idea = plan.ideas.find((candidate) => candidate.id === id);
    const horizon = plan.horizons.find((candidate) => candidate.id === id);
    session.open(workspace, idea?.identifier ?? idea?.number ?? horizon?.identifier ?? id);
  };
  // A plain epic (Features › Roadmap) opens by its ticket number.
  const openFeature = (feature: PlainEpicFeatureData) => session.open(workspace, feature.identifier);
  const selected = session.selection && session.selection.workspace === workspace ? (plan.ideas.find((idea) => idea.id === session.selection!.ref || idea.identifier === session.selection!.ref || namesIdeaNumber(idea, session.selection!.ref))?.id ?? plainEpicSelected(plan, session.selection)) : null;
  const setText = (next: string) => session.setFilters({ ...session.filters, text: next });
  // A fold is remembered with the rest; a horizon that is gone takes its fold with it. It ends the
  // visit's unfold of each section it names: one section's own fold, or all of them.
  const fold = (changes: Record<string, boolean>) => {
    setVisit((current) => new Set([...current].filter((id) => !(id in changes) && !(`roadmap:${id}` in changes))));
    const ids = plan.horizons.map((horizon) => horizon.id);
    memory.current.folded = keepFolds(memory.current.folded, changes, unified ? [NONE, ...ids, ...roadmapFoldKeys(ids)] : [NONE, ...ids]);
    savePlanMemory(workspace, memory.current);
    setFolded(memory.current.folded);
  };
  // Capture never moves the page: the idea lands in Raw, and the toolbar offers a way there.
  const capture = (title: string) => write("capture", { title });
  const filtering = focusing(focus, text);
  const filteredPlan = shown ?? plan;
  // Features (unified workflow): what the Roadmap, its sub-views and Ideas' notice draw from.
  const kit: FeaturesKit | undefined = unified
    ? {
        plan,
        shown: filteredPlan,
        send,
        write,
        notify: setNotice,
        onOpen: open,
        onOpenFeature: openFeature,
        onOpenPage: (row) => openRecordPage(session, workspace, row.item.kind === "idea" ? (row.item.idea.identifier ?? row.item.idea.number ?? row.item.idea.id) : row.item.feature.identifier),
        filtering,
        text,
        selected,
        folded,
        onFold: fold,
        onSub: openSub,
        stick: "columns",
        dragging,
        onDrag: setDragging,
      }
    : undefined;
  // A sub-view is the Roadmap's (the Horizons lens's); on any other lens the address's is ignored.
  const subView = lens === "horizons" ? sub : null;
  return (
    <div ref={frame} className="@container/plan relative flex h-full min-h-0 flex-col" data-plan-view={workspace} data-touch-reach={unified ? "" : undefined} onScrollCapture={event => rememberScroll(event.target as HTMLElement)}>
      <Tabs value={lens} onValueChange={value => chooseLens(value as Lens)} className="min-h-0 flex-1 gap-0">
      {subView && unified ? null : (
      <PlanBar
        lens={lens}
        plan={plan}
        focus={focus}
        onFocus={setFocus}
        text={text}
        onText={setText}
        onCapture={capture}
        onImport={(body) => write("import", body)}
        onPlanFiles={() => setFilesOpen(true)}
        onViewIdeas={() => chooseLens("ideas")}
        onLens={unified ? chooseLens : undefined}
        tools={
          lens === "horizons" && !unified ? (
            <>
              <FoldAll plan={plan} folded={folded} visit={visit} onFold={fold} filtering={focusing(focus, text)} />
              <AddHorizon write={write} />
            </>
          ) : null
        }
        roadmapFold={roadmapFold && !filtering ? { collapse: roadmapFold.collapse, run: () => fold(roadmapFold.changes) } : null}
        onSub={unified ? (next) => { if (lens !== "horizons") chooseLens("horizons"); openSub(next); } : undefined}
        onNewHorizon={unified ? () => setNewHorizon(true) : undefined}
      />
      )}
      <PlanFilesDialog
        ws={ws}
        actor={personActor() ?? "ui"}
        open={filesOpen}
        onOpenChange={setFilesOpen}
        onWritten={(next) => {
          setWritten(next);
          session.refresh();
        }}
        onOpenIdea={open}
      />
      {refusal ? (
        <div className="px-gutter pt-2" data-plan-refusal>
          <GuardRefusal refusal={refusal} onDismiss={() => setRefusal(null)} />
        </div>
      ) : null}
      {showVoided ? <VoidedIdeas workspace={workspace} onAuthError={onAuthError} /> : null}
      <TabsContent value={lens} className="min-h-0 flex-1 overflow-hidden">
        {subView === "history" ? (
          kit ? <HistoryView kit={kit} onBack={() => openSub(null)} landing={session.milestoneFocus} /> : <LegacyHistory plan={plan} write={write} onOpen={open} onBack={() => openSub(null)} />
        ) : subView === "not-scheduled" && kit ? (
          <NotScheduledView kit={kit} onBack={() => openSub(null)} />
        ) : (
        <PlanLens
          lens={lens}
          plan={plan}
          shown={filteredPlan}
          focus={focus}
          text={text}
          onClear={() => { setFocus("all"); setText(""); }}
          write={write}
          onOpen={open}
          selected={selected}
          capture={capture}
          folded={folded}
          onFold={fold}
          landing={session.milestoneFocus}
          visit={visit}
          onLand={(id) => setVisit((current) => (current.has(id) ? current : new Set(current).add(id)))}
          roadmap={unified}
          onOpenFeature={openFeature}
          kit={kit}
          onHistory={unified ? undefined : () => openSub("history")}
        />
        )}
      </TabsContent>
      </Tabs>
      {unified ? <NewHorizonDialog plan={plan} write={write} open={newHorizon} onOpenChange={setNewHorizon} /> : null}
      {unified ? <PlanNotice notice={notice} onDismiss={() => setNotice(null)} /> : null}
    </div>
  );
}

/** The plain epic the drawer has open (Features › Roadmap), by its id; null with none, or off (no features on the plan). */
function plainEpicSelected(plan: PlanData, selection: { ref: string; id?: string }): string | null {
  return plan.features?.find((feature) => feature.identifier === selection.ref || feature.id === selection.id)?.id ?? null;
}

/** The active lens, drawn from the plan narrowed to the focus and the filter text. */
export function PlanLens({ lens, plan, shown: prefiltered, focus, text, onClear, ...board }: Omit<BoardProps, "filtering"> & { lens: Lens; shown?: PlanData; focus: PlanFocus; text: string; onClear: () => void }) {
  const shown = useMemo(() => prefiltered ?? focusPlan(plan, focus, text), [prefiltered, plan, focus, text]);
  const filtering = focusing(focus, text);
  // The Roadmap's search finds horizons by name and what History holds, too.
  const finds = board.kit !== undefined && lens === "horizons" && roadmapFinds(plan, text);
  if (filtering && !lensHolds(lens, shown) && !finds) {
    const nothing = (
      <EmptyState
        kind="filtered"
        title={board.roadmap ? "No feature matches" : "Nothing in the plan matches"}
        action={
          <EmptyStateAction onClick={onClear} data-plan-clear-filter="">
            Clear filter
          </EmptyStateAction>
        }
        data-plan-nothing=""
      />
    );
    // On Ideas the capture field is the lens's only one: a filter never takes it away.
    return lens === "ideas" && board.capture ? (
      <IdeasNothing plan={shown} write={board.write} capture={board.capture}>
        {nothing}
      </IdeasNothing>
    ) : (
      <div className="empty-host h-full overflow-y-auto">{nothing}</div>
    );
  }
  // A horizon's header counts the whole plan's plain epics, as the server counts its ideas: a filter narrows rows, not totals.
  const props = { ...board, plan: shown, filtering, countedFeatures: plan.features, kit: board.kit ? { ...board.kit, shown } : undefined };
  return lens === "ideas" ? <IdeasBoard {...props} /> : lens === "horizons" ? <HorizonsBoard {...props} /> : <PlanTimeline {...props} />;
}

/** Planning is in every workspace; this shows only until it is set up, or where issues hold the idea kind for other work. */
function PlanNotSetUp({ workspace, unified = false }: { workspace: string; unified?: boolean }) {
  return (
    <div className="h-full overflow-y-auto" data-plan-off={workspace}>
      <div className="mx-auto max-w-2xl px-4 py-5">
        <PlainCard
          title={unified ? "Features" : "Plan"}
          headline={`Planning is not set up in ${workspace} yet.`}
          help={
            <>
              The plan sets itself up the next time the workspace is opened or synchronized: the{" "}
              <span className="font-mono">idea</span> and <span className="font-mono">milestone</span> kinds and two
              horizons, Now and Next, which are milestones. A workspace whose issues already use the{" "}
              <span className="font-mono">idea</span> kind for other work keeps them as they are, and planning stays
              unavailable there.
            </>
          }
        />
      </div>
    </div>
  );
}

const PILLS: ReadonlyArray<{ id: Exclude<PlanFocus, "all">; label: string; dot: string }> = [
  { id: "you", label: "Needs you", dot: "bg-[color:var(--status-task-in_progress)]" },
  { id: "late", label: "Late", dot: "bg-destructive" },
  { id: "notStarted", label: "Not started", dot: "bg-[color:var(--status-task-todo)]" },
];

/**
 * The one toolbar: lens tabs with their counts, the "Show only" pills, the lens's own tools, the
 * filter, Import (an idea from a file) and, outside Ideas (whose capture sits at the top of Raw), the capture button. On a phone
 * the tabs sit beside the page name in the shell's header (a portal keeps them in the `Tabs` root),
 * and under 620px of the Plan container the rest is one 44px row of compact controls, each with a
 * 40px tap through an invisible inset.
 */
export function PlanBar(props: PlanBarProps) {
  // Features (unified workflow) is one controls line of its own; off, the bar is exactly as it was.
  return props.onLens ? <FeaturesBar {...props} onLens={props.onLens} /> : <PlainPlanBar {...props} />;
}

type PlanBarProps = {
  lens: Lens;
  plan: PlanData;
  focus: PlanFocus;
  onFocus: (focus: PlanFocus) => void;
  text: string;
  onText: (text: string) => void;
  onCapture: (title: string) => Promise<boolean>;
  /** Import an idea from a file (`ImportIdea`); left out, the bar offers no import. */
  onImport?: (body: Record<string, unknown>) => Promise<boolean>;
  /** Open the Plan files tray (`PlanFiles.tsx`), offered under the Import form. */
  onPlanFiles?: () => void;
  onViewIdeas: () => void;
  /** Features (unified workflow): the lenses are the line's segmented control (`FeaturesLensControl`), switching with this; left out, the bar draws its own tabs. */
  onLens?: (lens: Lens) => void;
  tools: ReactNode;
  /** Features' Roadmap (unified workflow): Collapse all / Expand all, in ⋯; null while nothing folds or a filter is on. */
  roadmapFold?: { collapse: boolean; run: () => void } | null;
  /** Features (unified workflow): History and all of Not scheduled, from ⋯. */
  onSub?: (sub: PlanSub) => void;
  /** Features (unified workflow): + New › Horizon. */
  onNewHorizon?: () => void;
};

function PlainPlanBar({ lens, plan, focus, onFocus, text, onText, onCapture, onImport, onPlanFiles, onViewIdeas, tools }: PlanBarProps) {
  const desk = useIsDesk();
  const slot = usePhoneHeaderSlot();
  const { ref, width } = useElementWidth<HTMLDivElement>();
  // The segmented control under the phone width of the Plan container; before it is measured, the shell's.
  const sheet = width === null ? !desk : width < PLAN_WIDTH.phone;
  const counts = useMemo(() => focusCounts(plan), [plan]);
  const lenses = LENSES.map((item) => ({ ...item, count: item.id === "ideas" ? plan.ideas.filter((idea) => inIdeasLens(plan, idea)).length : item.id === "horizons" ? plan.horizons.length : null }));
  // A pill with nothing to show is left out, unless it is the one on: it stays so it can be turned off.
  const pills = PILLS.filter((pill) => counts[pill.id] > 0 || focus === pill.id);
  const tabs = <DetailTabStrip sheet={slot !== null || sheet} compact label="Plan lens" items={lenses} active={lens} marker="data-plan-lens" />;
  return (
    // One row from 620px of the Plan container: the pills give way and scroll before anything wraps.
    <div ref={ref} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-gutter py-2 @max-[620px]/plan:pt-1.5 @max-[620px]/plan:pb-[5px] @min-[620px]/plan:flex-nowrap" data-plan-bar>
      {slot ? (
        createPortal(tabs, slot)
      ) : (
        <div className="min-w-0 shrink-0 @max-[620px]/plan:basis-full">{tabs}</div>
      )}
      {pills.length > 0 ? (
        // Under 620px the group's box reaches 5px past the pills, so their 40px taps are not clipped by its scroll.
        // A tap inset is measured from inside the border: 6px on a bordered pill, 5px on the outlined filter, 4px on + Idea.
        <div role="group" aria-label="Show only" className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] @max-[620px]/plan:-my-[5px] @max-[620px]/plan:flex-1 @max-[620px]/plan:gap-1 @max-[620px]/plan:py-[5px] @min-[620px]/plan:ml-1 @min-[620px]/plan:border-l @min-[620px]/plan:pl-3">
          {pills.map((pill) => {
            const on = focus === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={on}
                data-plan-focus={pill.id}
                onClick={() => onFocus(on ? "all" : pill.id)}
                className={cn(
                  "focus-ring-inset relative inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-label text-text-secondary transition-colors hover:bg-surface-hover",
                  "@max-[620px]/plan:h-[30px] @max-[620px]/plan:min-h-0 @max-[620px]/plan:gap-1 @max-[620px]/plan:px-2 @max-[620px]/plan:text-[12px] @max-[620px]/plan:before:absolute @max-[620px]/plan:before:-inset-y-1.5 @max-[620px]/plan:before:inset-x-0 @max-[620px]/plan:before:content-['']",
                  on && "border-primary bg-primary text-primary-foreground hover:bg-primary",
                )}
              >
                <span aria-hidden className={cn("size-1.5 rounded-full", pill.dot)} />
                {pill.label}
                <span className="font-semibold tabular-nums">{counts[pill.id]}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <span aria-hidden className="ms-auto @max-[620px]/plan:hidden" />
      {/* Under 900px a lens's tools move into the lens (Horizons draws + Horizon at its end). */}
      {tools ? <span className="contents @max-[900px]/plan:hidden">{tools}</span> : null}
      {/* A phone's bar is full: there Show voided is beside the open filter, as it is in Tasks' Filter menu. */}
      <PlanSearch text={text} onText={onText} beside={<VoidedPlanButton className="size-[38px]" />} />
      <VoidedPlanButton className="@max-[620px]/plan:hidden" />
      {onImport ? <ImportIdea onImport={onImport} onViewIdeas={onViewIdeas} onPlanFiles={onPlanFiles} compact={lens !== "ideas"} /> : null}
      {lens === "ideas" ? null : <CapturePopover onCapture={onCapture} onImport={onImport} onPlanFiles={onPlanFiles} onViewIdeas={onViewIdeas} />}
    </div>
  );
}

/** Features' "Show only" pills: what waits on the person, what is past its date, what should have started. */
const FEATURE_PILLS: ReadonlyArray<{ id: Exclude<PlanFocus, "all">; label: string; dot: string }> = [
  { id: "you", label: "Needs you", dot: "bg-[color:var(--status-task-in_progress)]" },
  { id: "late", label: "Overdue", dot: "bg-destructive" },
  { id: "notStarted", label: "Start overdue", dot: "bg-[color:var(--status-task-todo)]" },
];

/**
 * FEATURES' CONTROLS (unified workflow): one line under the page name. On the left the lens with
 * Ideas' count and the "Show only" pills (Needs you, Overdue, Start overdue, counting plain epics
 * where they apply); on the right the filter, ⋯ (Collapse all, History, All not scheduled, Import,
 * Show voided) and + New (an idea, a horizon). Under 1100px of the page the filter is a button
 * that opens it. On a phone the filter, + New and ⋯ sit beside the page name, as Tasks' controls
 * do, and the line under it is the lens and the pills, scrolling sideways.
 *
 * Every control is drawn at desk size and reaches 44px under a finger (styles/touch-reach.css).
 */
function FeaturesBar(props: PlanBarProps & { onLens: (lens: Lens) => void }) {
  const { lens, plan, focus, onFocus, text, onText, onLens } = props;
  const slot = usePhoneHeaderSlot();
  const counts = useMemo(() => focusCounts(plan), [plan]);
  const ideas = useMemo(() => plan.ideas.filter((idea) => inIdeasLens(plan, idea)).length, [plan]);
  // A pill with nothing to show is left out, unless it is the one on: it stays so it can be turned off.
  const pills = FEATURE_PILLS.filter((pill) => counts[pill.id] > 0 || focus === pill.id);
  if (slot) return <FeaturesPhoneBar {...props} slot={slot} pills={pills} counts={counts} ideas={ideas} />;
  return (
    // Under 620px an open filter lies over the line; what it covers is hidden, so Tab and a screen reader skip it too.
    <div className="relative flex min-w-0 flex-nowrap items-center gap-x-2 border-b px-gutter py-2 @max-[620px]/plan:gap-x-1 @max-[620px]/plan:pt-1.5 @max-[620px]/plan:pb-[5px] @max-[620px]/plan:[&:has(>[data-plan-search-field][data-open])>:not([data-plan-search-field])]:invisible" data-plan-bar data-plan-bar-line="">
      <FeaturesLensControl lens={lens} onLens={onLens} ideas={ideas} />
      {pills.length > 0 ? (
        <div role="group" aria-label="Show only" className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
          {pills.map((pill) => (
            <FocusPill key={pill.id} pill={pill} count={counts[pill.id]} on={focus === pill.id} onFocus={onFocus} />
          ))}
        </div>
      ) : null}
      <span aria-hidden className="ms-auto" />
      <PlanSearch text={text} onText={onText} label="Filter features" overlay />
      <FeaturesMore {...props} />
      <NewMenu {...props} />
    </div>
  );
}

/**
 * Features on a phone: the icon controls go beside the page name (the shell's header slot), and
 * the line under it is the lens and the "Show only" pills, scrolling sideways as Tasks' quick
 * filters do. With no pill to show the lens takes the line's width, so it is never one control
 * beside empty space. A pill that is on is scrolled into view.
 */
function FeaturesPhoneBar(props: PlanBarProps & {
  onLens: (lens: Lens) => void;
  slot: HTMLElement;
  pills: typeof FEATURE_PILLS;
  counts: Record<Exclude<PlanFocus, "all">, number>;
  ideas: number;
}) {
  const { lens, focus, onFocus, onLens, slot, pills, counts, ideas } = props;
  const line = useRef<HTMLDivElement>(null);
  // The pill that is on comes first, right after the lens (as Tasks' lit filters lead its strip), and the line shows it.
  const ordered = [...pills.filter((pill) => pill.id === focus), ...pills.filter((pill) => pill.id !== focus)];
  useLayoutEffect(() => {
    const scroller = line.current;
    const lit = scroller?.querySelector<HTMLElement>('[data-plan-focus][aria-pressed="true"]');
    if (!scroller || !lit) return;
    const box = scroller.getBoundingClientRect();
    const own = lit.getBoundingClientRect();
    // Back to the start when the lens and the lit pill fit there; otherwise just far enough to show the pill.
    const fromStart = own.right - box.left + scroller.scrollLeft;
    scroller.scrollLeft = fromStart <= box.width - 16 ? 0 : fromStart - box.width + 16;
  }, [focus, lens]);
  return (
    <>
      {createPortal(<FeaturesHeaderControls {...props} />, slot)}
      {/* 8px above and below the 28px lens: the 44px reach of a segment and a pill fits inside the scroller. */}
      <div ref={line} className="staple-no-scrollbar flex min-w-0 items-center gap-1.5 overflow-x-auto border-b px-gutter py-2" data-plan-bar data-plan-bar-line="" data-plan-phone-line="">
        <FeaturesLensControl lens={lens} onLens={onLens} ideas={ideas} fill={pills.length === 0} />
        {pills.length > 0 ? (
          <div role="group" aria-label="Show only" className="flex shrink-0 items-center gap-1.5">
            {ordered.map((pill) => (
              <FocusPill key={pill.id} pill={pill} count={counts[pill.id]} on={focus === pill.id} onFocus={onFocus} />
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

/**
 * Features' icon controls beside the page name on a phone, each 32px with a 44px reach: the
 * filter, + New and ⋯. An open filter takes the name's row over, as Tasks' search does; what it
 * covers is hidden, so Tab and a screen reader skip it.
 */
function FeaturesHeaderControls(props: PlanBarProps) {
  return (
    <div className="flex items-center gap-2.5 [&:has(>[data-plan-search-field][data-open])>:not([data-plan-search-field])]:invisible" data-touch-reach="" data-plan-header-controls="">
      <PlanSearch text={props.text} onText={props.onText} label="Filter features" overlay="header" />
      <NewMenu {...props} icon />
      <FeaturesMore {...props} />
    </div>
  );
}

/** One "Show only" pill: 26px, reaching 44px under a finger (10px past its border's inside, above and below). */
function FocusPill({ pill, count, on, onFocus }: { pill: (typeof PILLS)[number]; count: number; on: boolean; onFocus: (focus: PlanFocus) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      data-plan-focus={pill.id}
      onClick={() => onFocus(on ? "all" : pill.id)}
      className={cn(
        "focus-ring-inset relative inline-flex h-[26px] min-h-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-label text-text-secondary transition-colors hover:bg-surface-hover",
        "pointer-coarse:before:absolute pointer-coarse:before:-inset-y-[10px] pointer-coarse:before:inset-x-0 pointer-coarse:before:content-['']",
        on && "border-primary bg-primary text-primary-foreground hover:bg-primary",
      )}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", pill.dot)} />
      {pill.label}
      <span className="font-semibold tabular-nums">{count}</span>
    </button>
  );
}

/**
 * Features' ⋯: Collapse all (the Roadmap), History, All not scheduled, Import an idea from a file,
 * and Show voided. The same menu on a desk's line and beside a phone's page name.
 */
function FeaturesMore({ lens, onImport, onPlanFiles, onViewIdeas, roadmapFold, onSub }: PlanBarProps) {
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const row = "focus-ring-inset flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-body hover:bg-surface-hover pointer-coarse:min-h-11";
  const Fold = roadmapFold?.collapse ? ChevronsDownUp : ChevronsUpDown;
  const choose = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setImporting(false);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="icon" className="relative size-8 min-h-0" aria-label="More" data-plan-more="">
          <MoreHorizontal aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="w-72 max-w-[calc(100vw-1rem)] p-1.5" data-touch-reach="" data-plan-more-menu="">
        {importing && onImport ? (
          <div className="p-1.5">
            <ImportForm onImport={onImport} onViewIdeas={onViewIdeas} onDone={() => setOpen(false)} onPlanFiles={onPlanFiles} />
          </div>
        ) : (
          <>
            {lens === "horizons" && roadmapFold ? (
              <button type="button" className={row} onClick={choose(roadmapFold.run)} data-plan-more-fold="">
                <Fold aria-hidden className="size-4 shrink-0 text-text-secondary" />
                {roadmapFold.collapse ? "Collapse all" : "Expand all"}
              </button>
            ) : null}
            {onSub ? (
              <>
                <button type="button" className={row} onClick={choose(() => onSub("history"))} data-plan-more-history="">
                  <HistoryIcon aria-hidden className="size-4 shrink-0 text-text-secondary" />
                  History
                </button>
                <button type="button" className={row} onClick={choose(() => onSub("not-scheduled"))} data-plan-more-not-scheduled="">
                  <Inbox aria-hidden className="size-4 shrink-0 text-text-secondary" />
                  All not scheduled
                </button>
              </>
            ) : null}
            {onImport ? (
              <button type="button" className={row} onClick={() => setImporting(true)} data-plan-more-import="">
                <FileUp aria-hidden className="size-4 shrink-0 text-text-secondary" />
                Import an idea from a file
              </button>
            ) : null}
            <VoidedMenuRow className={row} onDone={() => setOpen(false)} />
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** + New: an idea (the capture field, landing in Raw) or a horizon (`NewHorizonDialog`). */
function NewMenu({ onCapture, onViewIdeas, onNewHorizon, icon = false }: PlanBarProps & { icon?: boolean }) {
  const [open, setOpen] = useState(false);
  const [idea, setIdea] = useState(false);
  const [captured, setCaptured] = useState(false);
  const row = "focus-ring-inset flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-body hover:bg-surface-hover pointer-coarse:min-h-11";
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setIdea(false);
          setCaptured(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        {/* Outlined: the app header's solid + New task sits just above it. */}
        <Button variant="outline" size="sm" className={icon ? "relative size-8 min-h-0 px-0" : "relative h-8 @max-[900px]/plan:w-8 @max-[900px]/plan:px-0"} aria-label="New" data-plan-new="">
          <Plus aria-hidden />
          {icon ? null : <span className="@max-[900px]/plan:hidden">New</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className={idea ? "w-80 max-w-[calc(100vw-2rem)] p-3" : "w-56 p-1.5"} data-touch-reach="" data-plan-new-menu="">
        {idea ? (
          <>
            <CaptureForm
              autoFocus
              onCapture={async (title) => {
                const ok = await onCapture(title);
                if (ok) setCaptured(true);
                return ok;
              }}
            />
            {captured ? (
              <p role="status" className="m-0 mt-2 text-label text-text-secondary" data-plan-captured>
                Captured to Raw.{" "}
                <button type="button" className="focus-ring rounded-sm font-medium text-foreground underline underline-offset-2" onClick={() => { setOpen(false); onViewIdeas(); }} data-plan-captured-view>
                  View
                </button>
              </p>
            ) : null}
          </>
        ) : (
          <>
            <button type="button" className={row} onClick={() => setIdea(true)} data-plan-new-idea="" data-plan-capture-open="">
              <Lightbulb aria-hidden className="size-4 shrink-0 text-text-secondary" />
              Idea
            </button>
            {onNewHorizon ? (
              <button type="button" className={row} onClick={() => { setOpen(false); onNewHorizon(); }} data-plan-new-horizon-open="">
                <span aria-hidden className="mx-1 size-[8px] shrink-0 rotate-45 border border-text-secondary" />
                Horizon
              </button>
            ) : null}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * `+ Idea` on Horizons and the Timeline: a field in a popover. The idea lands in Raw and the lens
 * stays put. "Import a file instead" turns it into the Import form, which is how a phone, whose
 * bar has no room for Import beside + Idea, imports from these lenses.
 */
function CapturePopover({ onCapture, onImport, onPlanFiles, onViewIdeas, icon = false }: { onCapture: (title: string) => Promise<boolean>; onImport?: (body: Record<string, unknown>) => Promise<boolean>; onPlanFiles?: () => void; onViewIdeas: () => void; /** Always icon-only: a phone's title row (unified workflow). */ icon?: boolean }) {
  const [open, setOpen] = useState(false);
  const [captured, setCaptured] = useState(false);
  const [importing, setImporting] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setCaptured(false);
          setImporting(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        {/* Icon-only under 900px, where the bar has no room for the word. */}
        <Button size="sm" className={icon ? "relative size-8 min-h-0 px-0" : "relative h-8 @max-[900px]/plan:w-8 @max-[900px]/plan:px-0 @max-[620px]/plan:min-h-0 @max-[620px]/plan:before:absolute @max-[620px]/plan:before:-inset-1 @max-[620px]/plan:before:content-['']"} aria-label="Capture an idea" data-plan-capture-open>
          <Plus aria-hidden />
          {icon ? null : <span className="@max-[900px]/plan:hidden">Idea</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={icon ? 8 : undefined} className="w-80 max-w-[calc(100vw-2rem)] p-3">
        {importing && onImport ? (
          <ImportForm onImport={onImport} onViewIdeas={onViewIdeas} onDone={() => setOpen(false)} onPlanFiles={onPlanFiles} />
        ) : (
        <>
        <CaptureForm
          autoFocus
          onCapture={async (title) => {
            const ok = await onCapture(title);
            if (ok) setCaptured(true);
            return ok;
          }}
        />
        {captured ? (
          <p role="status" className="m-0 mt-2 text-label text-text-secondary" data-plan-captured>
            Captured to Raw.{" "}
            <button
              type="button"
              className="focus-ring rounded-sm font-medium text-foreground underline underline-offset-2"
              onClick={() => {
                setOpen(false);
                onViewIdeas();
              }}
              data-plan-captured-view
            >
              View
            </button>
          </p>
        ) : null}
        {onImport ? (
          <button type="button" className="focus-ring mt-2 block rounded-sm text-label text-text-secondary underline underline-offset-2 hover:text-foreground" onClick={() => setImporting(true)} data-plan-capture-import>
            Import a file instead
          </button>
        ) : null}
        </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * While the plan loads: the toolbar, then the shape of the lens it will show, at the layout the
 * Plan container's width gives that lens. Horizons: a section header and its rows. Timeline: the
 * axis, a group and its bars, with the name column only from 760px. Ideas: Raw's list beside
 * Exploring's cards, stacked under 760px.
 */
function PlanSkeleton({ lens, unified = false }: { lens: Lens; unified?: boolean }) {
  const shellSlot = usePhoneHeaderSlot();
  // Features (unified workflow): the lens leads the bar's line at every width, as `FeaturesBar` draws it.
  const slot = unified ? null : shellSlot;
  const phoneLine = unified && shellSlot !== null;
  const tabs = unified ? <Skeleton className="h-7 w-[202px] shrink-0 rounded-lg" /> : <Skeleton className={cn("h-8 w-[232px] shrink-0", slot ? "h-10 w-[220px] rounded-xl" : "@max-[620px]/plan:h-10 @max-[620px]/plan:w-full")} />;
  return (
    <div className="@container/plan flex h-full min-h-0 flex-col overflow-hidden" aria-busy="true" data-plan-loading={lens}>
      <span role="status" className="sr-only">
        Loading the plan
      </span>
      {/* Features on a phone (unified workflow): its icon controls' places beside the page name, so the name never stands alone while the plan loads. */}
      {phoneLine
        ? createPortal(
            <div className="flex items-center gap-2.5" aria-hidden data-plan-header-controls-loading="">
              {/* The filter, + New and More, on every lens. */}
              {Array.from({ length: 3 }, (_, index) => (
                <Skeleton key={index} className="size-8 shrink-0" />
              ))}
            </div>,
            shellSlot!,
          )
        : null}
      <div className={phoneLine ? "flex items-center gap-1.5 overflow-hidden border-b px-gutter py-2" : "flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-gutter py-2 @max-[620px]/plan:pt-1.5 @max-[620px]/plan:pb-[5px] @min-[620px]/plan:flex-nowrap"}>
        {slot ? createPortal(tabs, slot) : tabs}
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden @max-[620px]/plan:flex-1 @max-[620px]/plan:gap-1 @min-[620px]/plan:ml-1 @min-[620px]/plan:border-l @min-[620px]/plan:pl-3">
          {[92, 64, 100].map((width) => (
            <Skeleton key={width} className={cn("h-[26px] shrink-0 rounded-full", phoneLine ? null : "@max-[620px]/plan:h-[30px]")} style={{ width }} />
          ))}
        </div>
        {/* Features on a phone (unified workflow): its icon controls sit beside the page name, not on this line. */}
        {phoneLine ? null : (
          <>
            <span className="ms-auto @max-[620px]/plan:hidden" />
            <Skeleton className="h-8 w-[200px] shrink-0 @max-[1100px]/plan:w-8" />
            {lens === "ideas" ? null : <Skeleton className="h-8 w-[68px] shrink-0 @max-[900px]/plan:w-8" />}
          </>
        )}
      </div>
      {lens === "horizons" ? <HorizonsSkeleton /> : lens === "timeline" ? <TimelineSkeleton /> : <IdeasSkeleton />}
    </div>
  );
}

const SKELETON_ROWS = [1, 2, 3, 4, 5, 6, 7, 8];
/** A title's length on a skeleton row: varied, the same on every render. */
const skeletonWidth = (row: number, min: number, spread: number) => min + ((row * 67) % spread);

function HorizonsSkeleton() {
  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-start gap-3 border-b px-gutter py-3">
        <Skeleton className="mt-1 size-4 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-3.5 w-36" />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Skeleton className="h-2 w-[340px] max-w-full @max-[760px]/plan:w-full" />
            <Skeleton className="h-3.5 w-9" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-20" />
          </div>
          <Skeleton className="h-3 w-[420px] max-w-full" />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Skeleton className="h-7 w-16 @max-[760px]/plan:hidden" />
          <Skeleton className="h-7 w-48 @max-[760px]/plan:hidden" />
          <Skeleton className="size-8" />
        </div>
      </div>
      <div className="h-7 border-b bg-surface-sunken @max-[760px]/plan:hidden" />
      {SKELETON_ROWS.map((row) => (
        <div
          key={row}
          className="grid min-h-9 grid-cols-[minmax(0,1fr)_150px_250px_140px_28px] items-center gap-x-3 border-b px-gutter @max-[1040px]/plan:grid-cols-[minmax(0,1fr)_130px_200px_28px] @max-[760px]/plan:min-h-[52px] @max-[760px]/plan:grid-cols-[minmax(0,1fr)_28px]"
        >
          <div className="flex min-w-0 flex-col gap-1.5" style={{ paddingInlineStart: row % 3 === 0 ? 18 : 0 }}>
            <div className="flex items-center gap-2">
              <Skeleton className="size-3.5 shrink-0 rounded-full" />
              <Skeleton className="h-3.5" style={{ width: skeletonWidth(row, 140, 220), maxWidth: "100%" }} />
            </div>
            <Skeleton className="ms-[22px] hidden h-2.5 w-40 @max-[760px]/plan:block" />
          </div>
          <div className="flex items-center gap-2 @max-[760px]/plan:hidden">
            <Skeleton className="h-1.5 flex-1" />
            <Skeleton className="h-3 w-7" />
          </div>
          <Skeleton className="h-3 @max-[760px]/plan:hidden" style={{ width: `${50 + ((row * 23) % 40)}%` }} />
          <Skeleton className="ms-auto h-3 w-24 @max-[1040px]/plan:hidden" />
          <span />
        </div>
      ))}
    </div>
  );
}

function TimelineSkeleton() {
  const bar = (row: number) => ({ marginInlineStart: `${(row * 11) % 45}%`, width: `${16 + ((row * 13) % 30)}%` });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex h-[34px] shrink-0 items-center border-b">
          <div className="flex h-full w-[300px] shrink-0 items-center border-e px-gutter @max-[1040px]/plan:w-[220px] @max-[760px]/plan:hidden">
            <Skeleton className="h-6 w-44" />
          </div>
          <div className="flex flex-1 items-center justify-around px-3">
            {SKELETON_ROWS.slice(0, 6).map((month) => (
              <Skeleton key={month} className="h-3 w-8" />
            ))}
          </div>
        </div>
        <div className="flex h-[34px] shrink-0 items-center gap-3 border-b bg-surface-sunken px-gutter">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-1.5 w-[90px]" />
        </div>
        {SKELETON_ROWS.map((row) => (
          <div key={row} className="flex h-[34px] shrink-0 items-center border-b @max-[760px]/plan:h-[50px] @max-[760px]/plan:flex-col @max-[760px]/plan:items-stretch @max-[760px]/plan:justify-center @max-[760px]/plan:gap-2.5 @max-[760px]/plan:px-gutter">
            <div className="flex h-full w-[300px] shrink-0 items-center gap-2 border-e px-gutter @max-[1040px]/plan:w-[220px] @max-[760px]/plan:h-auto @max-[760px]/plan:w-auto @max-[760px]/plan:border-e-0 @max-[760px]/plan:px-0">
              <Skeleton className="size-3.5 shrink-0 rounded-full" style={{ marginInlineStart: row % 3 === 0 ? 16 : 0 }} />
              <Skeleton className="h-3.5" style={{ width: skeletonWidth(row, 90, 110) }} />
            </div>
            <div className="flex-1 px-3 @max-[760px]/plan:flex-none @max-[760px]/plan:px-0">
              <Skeleton className="h-3" style={bar(row)} />
            </div>
          </div>
        ))}
      </div>
      <div className="flex h-11 shrink-0 items-center gap-2 border-t px-gutter">
        <Skeleton className="h-3 w-64 @max-[760px]/plan:w-40" />
        <span className="ms-auto" />
        <Skeleton className="h-7 w-14" />
        <Skeleton className="h-7 w-28 @max-[760px]/plan:w-14" />
      </div>
    </div>
  );
}

function IdeasSkeleton() {
  const heading = (width: number) => (
    <div className="flex items-baseline gap-2 px-4 pt-3 pb-2 @max-[760px]/plan:px-3">
      <Skeleton className="h-5" style={{ width }} />
      <Skeleton className="h-3 w-4" />
    </div>
  );
  return (
    <div className="min-h-0 flex-1 overflow-hidden @min-[760px]/plan:grid @min-[760px]/plan:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]">
      <div className="min-w-0">
        {heading(40)}
        <div className="px-4 pb-2 @max-[760px]/plan:px-3">
          <div className="flex h-9 items-center gap-2 rounded-lg border border-dashed border-border-strong px-2.5 @max-[760px]/plan:h-[42px]">
            <Skeleton className="h-3 w-32" />
          </div>
        </div>
        {SKELETON_ROWS.slice(0, 4).map((row) => (
          <div key={row} className="flex items-start gap-2.5 border-t border-border/60 px-4 py-2.5 @max-[760px]/plan:px-3">
            <Skeleton className="mt-0.5 size-3.5 shrink-0 rounded-full" />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5" style={{ width: `${60 + ((row * 17) % 35)}%` }} />
              <Skeleton className="h-2.5 w-20" />
            </div>
          </div>
        ))}
      </div>
      <div className="min-w-0 @min-[760px]/plan:border-l @max-[760px]/plan:border-t">
        {heading(84)}
        <div className="grid gap-3 px-4 pt-1 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))] @max-[760px]/plan:grid-cols-1 @max-[760px]/plan:px-3">
          {SKELETON_ROWS.slice(0, 6).map((row) => (
            <div key={row} className="flex flex-col gap-2.5 rounded-[10px] border px-3.5 py-3">
              <div className="flex items-center gap-2">
                <Skeleton className="size-3.5 shrink-0 rounded-full" />
                <Skeleton className="h-4" style={{ width: `${45 + ((row * 19) % 40)}%` }} />
              </div>
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-3/5" />
              <div className="mt-1 flex items-center gap-2.5">
                <Skeleton className="h-2.5 w-28" />
                <Skeleton className="h-3 w-16" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
