/**
 * THE FLOWS PAGE: how a workspace's tickets move from a claim to done, and where each one is.
 *
 * On a desk the flow is drawn in a band as tall as it needs, with the tickets on it listed underneath by
 * who has to move, and a stage or a ticket opens in one panel beside both. On a phone the band is a strip
 * of stages and the panel a sheet. The page keeps its place in the address (`lib/flows-place.ts`).
 */
import { CloudDownload, Workflow } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { FlowTicketState } from "../../../../../core/flow-tickets";
import type { Flow } from "../../../../../core/flows/model";
import { FlowDiagram } from "@/components/flows/FlowDiagram";
import { layoutFlow } from "@/components/flows/flow-layout";
import { readFlow, STATE_WORDS, stageFacts, workedStages } from "@/components/flows/flow-words";
import { StageView } from "@/components/flows/StageView";
import { TicketView } from "@/components/flows/TicketView";
import { useTrail } from "@/components/flows/use-trail";
import { BottomSheet } from "@/components/nav/BottomSheet";
import { FlowsWorkspaceMenu, useFlowsWorkspace } from "@/components/nav/FlowsWorkspaceMenu";
import { EmptyState, EmptyStateAction, LoadingState, ProblemState, StaleLine } from "@/components/plain/States";
import { useNow } from "@/detail/parts/RelativeTime";
import { getFlow, getFlows, getFlowTickets, type AuthError } from "@/lib/api";
import { replaceUrl, useBackToClose, whenHistoryIsFree } from "@/lib/back-to-close";
import { setFlowsPlace, useFlowsPlace, withFlowsPlace } from "@/lib/flows-place";
import { useFlowsWaiting } from "@/lib/flows-waiting";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { isAllWorkspaces, useSession } from "@/lib/session";
import { PAGE_SLOT, useTopBarLensSlot } from "@/lib/top-bar-lens-slot";
import { useIsDesk } from "@/lib/use-media";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { useElementWidth } from "@/views/plan/plan-parts";
import { FlowControls, NewFlowDialog, StoredFormDialog, type FlowDialog } from "./FlowControls";
import { FlowPanel, usePeek } from "./FlowPanel";
import { FlowTicketList, StateDot } from "./FlowTicketList";
import { appliesWords, emptyWords, flowName, groupTickets, isUnsynced, openingFlow, startOfDay, versionWords } from "./flows-model";

const PANEL_WIDTH = 384;
const PANEL_BESIDE = 860;

export function FlowsView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  const workspace = useFlowsWorkspace();
  const place = useFlowsPlace();
  const all = isAllWorkspaces(session);

  // Written after the shell's own address for the page, which may be arriving here now.
  useEffect(() => whenHistoryIsFree(() => {
    if (new URL(window.location.href).searchParams.get("view") !== "flows") return;
    const href = withFlowsPlace(window.location.href, { ...place, workspace: workspace ?? "" }, all);
    if (href !== window.location.href) replaceUrl(href);
  }), [place, workspace, all]);

  const { ref, width } = useElementWidth<HTMLDivElement>();
  return (
    <div ref={ref} className="h-full min-h-0">
      {workspace === null ? <LoadingState label="Opening flows" /> : <WorkspaceFlows key={workspace} workspace={workspace} width={width ?? 1200} onAuthError={onAuthError} />}
    </div>
  );
}

function WorkspaceFlows({ workspace, width, onAuthError }: { workspace: string; width: number; onAuthError: (error: AuthError) => void }) {
  const session = useSession();
  const { version, refresh } = session;
  const place = useFlowsPlace();
  const desk = useIsDesk();
  const clock = useNow();
  const now = clock.getTime();
  const waiting = useFlowsWaiting()?.workspaces.find((each) => each.workspace === workspace)?.flows ?? {};
  const [only, setOnly] = useState<FlowTicketState | null>(null);
  const [dialog, setDialog] = useState<FlowDialog>(null);

  const list = useResource((signal) => getFlows(workspace, signal), [workspace, version], onAuthError, workspace, false, { stable: true });
  const flows = list.data?.flows;
  // The first answer picks the flow, and it stays picked: a count that changes under the page does not turn it over.
  const opened = useRef<string | null>(null);
  // A link to a ticket that names no flow opens on the ticket's.
  const { ticket } = place;
  const trail = useTrail(workspace, ticket, version, onAuthError);
  const flow = flows && openingFlow(flows, place.flow ?? trail.data?.flow.id ?? opened.current, waiting);
  if (flow) opened.current = flow.id;
  const id = flow?.id ?? "";
  const since = startOfDay(clock);
  const detail = useResource((signal) => getFlow(workspace, id, signal), [workspace, id, version], onAuthError, id, !id, { stable: true });
  const read = useResource((signal) => getFlowTickets(workspace, id, since, signal), [workspace, id, since, version], onAuthError, id, !id, { stable: true });
  const stored = detail.data ? detail.data.stored ?? detail.data.draft?.stored : undefined;
  const text = useMemo(() => readFlow(stored), [stored]);
  const tickets = useMemo(() => read.data?.tickets ?? [], [read.data]);

  // A ticket ends at one of the others, and there is nothing to open there.
  const worked = useMemo(() => (text ? workedStages(text) : []), [text]);
  const stage = worked.find((each) => each.id === place.stage) ?? null;
  const { peeked, onPeek } = usePeek(workspace, version, onAuthError);
  const close = useCallback(() => setFlowsPlace({ stage: null, ticket: null }), []);
  const openStage = useCallback((next: string) => setFlowsPlace({ flow: id, stage: next, ticket: null }), [id]);
  const openTicket = useCallback((ref: string) => setFlowsPlace({ flow: id, stage: null, ticket: ref }), [id]);
  const choose = useCallback((next: string) => {
    setOnly(null);
    setFlowsPlace({ flow: next, stage: null, ticket: null });
  }, []);
  const changed = useCallback(() => void refresh(), [refresh]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isTyping(event.target) || floatingSurfaceIsOpen()) return;
      if (place.ticket || place.stage) close();
      else setOnly(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [place.ticket, place.stage, close]);

  const phoneSlot = usePhoneHeaderSlot();
  const deskSlot = useTopBarLensSlot(PAGE_SLOT);
  const slot = desk ? deskSlot : phoneSlot;

  if (!flows || !flow) {
    return list.error
      ? <div className="p-4"><ProblemState title="Flows could not be loaded" message={list.error.message} action={<EmptyStateAction onClick={list.reload}>Try again</EmptyStateAction>} /></div>
      : <LoadingState label="Opening flows" />;
  }

  // Under this the diagram beside a panel would be too small to read.
  const over = width < PANEL_BESIDE;
  const open = tickets.filter((each) => each.state !== "finished");
  const failure = list.error ?? detail.error ?? read.error;
  const controls = (
    <FlowControls flows={flows} flow={flow} detail={detail.data} text={text} waiting={waiting} workspace={workspace} compact={!desk} onChoose={choose} onDialog={setDialog} />
  );
  const chosen = tickets.find((each) => each.ref === ticket) ?? trail.data?.ticket ?? null;
  const stageView = stage ? <StageView flow={text!} stage={stage} builtIn={flow.builtIn} tickets={open.filter((each) => each.stage.id === stage.id)} now={now} phone={!desk} onDuplicate={() => setDialog({ kind: "new", from: flow.id })} onTicket={openTicket} /> : null;
  const ticketView = ticket ? <TicketView trail={trail} workspace={workspace} now={now} phone={!desk} onOpenTicket={desk ? undefined : () => { close(); whenHistoryIsFree(() => session.open(workspace, ticket)); }} onChanged={changed} /> : null;

  // The tickets are listed all the same, as far as they can be read without it.
  const undrawn = !detail.data || text ? null : isUnsynced(flow) || !stored
    ? <EmptyState size="pane" icon={CloudDownload} title="This flow has not synced to this computer yet">{tickets.length ? "Its tickets are listed below. Their stages are drawn once it is here." : "Its stages are drawn once it is here."}</EmptyState>
    : <ProblemState title="A newer Staple wrote this flow" message="Update Staple to see its stages here. It is kept as written." />;

  const body = (): ReactNode => {
    if (!read.data) return read.error ? <ProblemState title="The tickets on this flow could not be loaded" message={read.error.message} action={<EmptyStateAction onClick={read.reload}>Try again</EmptyStateAction>} /> : <LoadingState rows={4} label="Loading the tickets on this flow" />;
    if (tickets.length === 0) {
      const { title, sentence } = emptyWords(flow, flows, workspace);
      return <EmptyState icon={Workflow} title={title}>{sentence}</EmptyState>;
    }
    if (groupTickets(tickets, only).length === 0) return <EmptyState kind="filtered" title="No tickets waiting here" action={<EmptyStateAction onClick={() => setOnly(null)}>Show all</EmptyStateAction>} />;
    return <FlowTicketList phone={!desk} tickets={tickets} only={only} selected={ticket} workspace={workspace} now={now} onSelect={openTicket} onOpen={(ref) => session.open(workspace, ref)} />;
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-flows-page={flow.id}>
      {slot ? createPortal(desk ? controls : <div className="flex min-w-0 items-center justify-end gap-1.5">{isAllWorkspaces(session) ? <FlowsWorkspaceMenu compact /> : null}{controls}</div>, slot) : null}
      {failure && read.data ? <StaleLine message={failure.message} /> : null}
      {desk ? (
        <>
          <div className="flex h-11 shrink-0 items-center gap-2 border-b px-page">
            {open.length ? <StateChips tickets={open} only={only} onChoose={setOnly} /> : <span className="truncate text-label text-text-tertiary">{appliesWords(flow, flows, workspace)}</span>}
            <span className="min-w-0 flex-1 truncate pl-3 text-right text-label text-text-tertiary">{versionWords(flow, clock)}</span>
          </div>
          <div className="relative flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
              {text ? <Band flow={text}><FlowDiagram key={id} flow={text} peeked={peeked} onPeek={onPeek} tickets={tickets} selected={{ stage: place.stage, ticket }} steps={trail.data?.steps} state={only} onStage={openStage} onTicket={openTicket} covered={over && (stage || ticket) ? PANEL_WIDTH : 0} className="size-full" /></Band> : undrawn ? <div className="shrink-0 border-b bg-surface-sunken" data-flow-undrawn="">{undrawn}</div> : <div className="h-[360px] max-h-[50%] shrink-0 border-b bg-surface-sunken" aria-hidden />}
              <div className="empty-host min-h-0 flex-1 overflow-y-auto">{body()}</div>
            </div>
            {stageView || ticketView ? (
              <FlowPanel
                over={over} focusKey={ticket ?? place.stage!} onClose={close} onOpenTicket={ticket ? () => session.open(workspace, ticket) : undefined}
                crumbs={ticketView
                  ? [{ label: flowName(flow), onClick: close }, ...(chosen ? [{ label: chosen.stage.name, onClick: worked.some((each) => each.id === chosen.stage.id) ? () => openStage(chosen.stage.id) : undefined }] : []), { label: ticket!, mono: true }]
                  : [{ label: flowName(flow), onClick: close }, { label: stage!.name }]}
              >
                {ticketView ?? stageView}
              </FlowPanel>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <PhoneFlow
            flow={text} tickets={open} onDetails={openStage}
            foot={<p className="m-0 px-4 py-5 text-center text-label text-text-tertiary">{[versionWords(flow, clock), open.length ? null : appliesWords(flow, flows, workspace)].filter(Boolean).join(" · ")}</p>}
          >
            {undrawn ? <div className="shrink-0 border-b bg-surface-sunken" data-flow-undrawn="">{undrawn}</div> : null}
            {body()}
          </PhoneFlow>
          <PhoneSheet open={stageView !== null || ticketView !== null} title={ticket ? chosen?.title ?? ticket : stage?.name ?? ""} description={ticket ? `${ticket} · ${flowName(flow)}` : undefined} onClose={close}>
            {ticketView ?? stageView}
          </PhoneSheet>
        </>
      )}
      {dialog?.kind === "new" ? (
        <NewFlowDialog
          flows={flows} from={dialog.from} workspace={workspace} onClose={() => setDialog(null)}
          onMade={(made) => {
            setDialog(null);
            choose(made);
            changed();
          }}
        />
      ) : null}
      {dialog?.kind === "stored" && stored ? <StoredFormDialog name={flowName(flow)} stored={stored} draft={!detail.data?.stored} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

/** The diagram's band: 360px for a flow on one row, up to half the page for one with a raised branch. It does not change with the tickets on it. */
function Band({ flow, children }: { flow: Flow; children: ReactNode }) {
  const height = useMemo(() => layoutFlow(flow).bounds.height, [flow]);
  return <div className="max-h-[50%] shrink-0 border-b" style={{ height: Math.max(360, height + 140) }} data-flow-band="">{children}</div>;
}

const CHIP = "focus-ring relative inline-flex h-7 min-h-0 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-label transition-colors hover:bg-surface-hover aria-pressed:border-border-strong aria-pressed:bg-surface-selected pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']";

function StateChips({ tickets, only, onChoose }: { tickets: Parameters<typeof groupTickets>[0]; only: FlowTicketState | null; onChoose: (state: FlowTicketState | null) => void }) {
  return (
    <div role="group" aria-label="Show tickets that" className="flex max-w-full shrink-0 items-center gap-2 overflow-x-auto py-1">
      <button type="button" className={CHIP} aria-pressed={only === null} onClick={() => onChoose(null)}>All <span className="text-text-tertiary tabular-nums">{tickets.length}</span></button>
      {groupTickets(tickets).map(({ state, tickets: own }) => (
        <button key={state} type="button" data-state={state} data-flow-chip={state} className={cn("staple-flow-state", CHIP)} aria-pressed={only === state} onClick={() => onChoose(only === state ? null : state)}><StateDot />{STATE_WORDS[state]} <span className="text-text-tertiary tabular-nums">{own.length}</span></button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------------ the phone

/** The stages as a strip over the list. It opens on the first one that waits on a person. */
function PhoneFlow({ flow, tickets, onDetails, foot, children }: { flow: Flow | null; tickets: Parameters<typeof groupTickets>[0]; onDetails: (stage: string) => void; foot: ReactNode; children: ReactNode }) {
  const stages = useMemo(() => (flow ? workedStages(flow) : []), [flow]);
  const first = stages.find((stage) => tickets.some((ticket) => ticket.stage.id === stage.id && ticket.state === "needs_you"))?.id ?? stages[0]?.id;
  const [picked, setPicked] = useState<string | null>(null);
  const shown = stages.find((stage) => stage.id === picked) ?? stages.find((stage) => stage.id === first);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector(`[aria-pressed="true"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shown?.id]);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = stages[stages.findIndex((stage) => stage.id === shown?.id) + step];
    if (step === 0 || !next) return;
    event.preventDefault();
    setPicked(next.id);
    strip.current?.querySelector<HTMLElement>(`[data-strip-stage="${CSS.escape(next.id)}"]`)?.focus();
  };
  const facts = shown && stageFacts(shown);
  return (
    <div className="empty-host flex min-h-0 flex-1 flex-col overflow-y-auto">
      {shown && facts ? (
        <div className="shrink-0 border-b bg-card">
          <div ref={strip} role="group" aria-label="Stages" onKeyDown={onKeyDown} className="flex items-center gap-1 overflow-x-auto px-3 py-2.5 [scrollbar-width:none]">
            {stages.map((stage, index) => {
              const here = tickets.filter((ticket) => ticket.stage.id === stage.id);
              const waits = here.some((ticket) => ticket.state === "needs_you");
              return (
                <span key={stage.id} className="flex shrink-0 items-center gap-1">
                  {index > 0 ? <span aria-hidden className="text-label text-text-tertiary">›</span> : null}
                  <button type="button" data-strip-stage={stage.id} aria-pressed={stage.id === shown.id} onClick={() => setPicked(stage.id)} className="focus-ring relative inline-flex h-8 min-h-0 items-center gap-1.5 rounded-lg border px-2 text-label font-medium whitespace-nowrap before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] aria-pressed:border-border-strong aria-pressed:bg-surface-selected">
                    {stage.name}
                    {here.length ? <span className={cn("staple-flow-count staple-flow-state", !waits && "font-normal")} data-waiting={waits ? "" : undefined}>{here.length}</span> : null}
                  </button>
                </span>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-3 border-t px-4 py-2 text-label text-text-tertiary">
            <span className="truncate">{shown.name} · {facts.kind.toLowerCase()} · {facts.gates.length} {facts.gates.length === 1 ? "gate" : "gates"} to leave</span>
            <button type="button" onClick={() => onDetails(shown.id)} className="focus-ring relative min-h-0 shrink-0 rounded-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 before:absolute before:-inset-3 before:content-['']">Stage details</button>
          </div>
        </div>
      ) : null}
      {children}
      {foot}
    </div>
  );
}

function PhoneSheet({ open, title, description, onClose, children }: { open: boolean; title: string; description?: string; onClose: () => void; children: ReactNode }) {
  useBackToClose(open, onClose);
  // The words stay while the sheet slides away.
  const held = useRef({ title, description, children });
  if (open) held.current = { title, description, children };
  return (
    <BottomSheet open={open} onOpenChange={(next) => !next && onClose()} title={held.current.title} description={held.current.description} name="flow-details">
      <div className="-mx-2">{held.current.children}</div>
    </BottomSheet>
  );
}
