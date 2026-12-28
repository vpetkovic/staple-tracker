/**
 * THE FLOWS PAGE: how a workspace's tickets move from a claim to done, and where each one is.
 *
 * On a desk the flow is drawn in a band as tall as it needs, with the tickets on it listed underneath by
 * who has to move, and a stage or a ticket opens in one panel beside both. On a phone the strip and list
 * can give way to the graph. Both open the same sheet. The page keeps its place in the address (`lib/flows-place.ts`).
 *
 * Editing is a mode of the same page. The canvas that draws the published flow draws its draft, at the
 * page's height, and the rows round it become the editor's (`edit/`). On a phone the draft is a list.
 */
import { CloudDownload, History, PanelBottomClose, PanelBottomOpen, Workflow, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { FlowSummary } from "../../../../../core/flow-actions";
import type { FlowTicket, FlowTicketState } from "../../../../../core/flow-tickets";
import type { Flow } from "../../../../../core/flows/model";
import { paletteEntries } from "../../../../../core/flows/editor-model";
import { serializeFlow } from "../../../../../core/flows/stored-form";
import { FlowDiagram, type FlowDiagramEdit, type FlowGraphScreen } from "@/components/flows/FlowDiagram";
import { layoutFlow, placeStage } from "@/components/flows/flow-layout";
import { readFlow, STATE_WORDS, stageFacts, workedStages } from "@/components/flows/flow-words";
import { StageView } from "@/components/flows/StageView";
import { TicketView } from "@/components/flows/TicketView";
import { useTrail } from "@/components/flows/use-trail";
import { BottomSheet } from "@/components/nav/BottomSheet";
import { FlowsWorkspaceMenu, useFlowsWorkspace } from "@/components/nav/FlowsWorkspaceMenu";
import { EmptyState, EmptyStateAction, LoadingState, ProblemState, StaleLine } from "@/components/plain/States";
import { useNow } from "@/detail/parts/RelativeTime";
import { Button } from "@/components/ui/button";
import { LensControl } from "@/components/nav/LensControl";
import { GraphFullscreen } from "@/views/graph/GraphFullscreen";
import { getFlow, getFlowEditor, getFlows, getFlowTickets, type AuthError } from "@/lib/api";
import { replaceUrl, useBackToClose, whenHistoryIsFree } from "@/lib/back-to-close";
import { NOTHING_OPEN, setFlowsPlace, useFlowsPlace, withFlowsPlace } from "@/lib/flows-place";
import { useFlowsWaiting } from "@/lib/flows-waiting";
import { floatingSurfaceIsOpen, isTyping } from "@/lib/keyboard";
import { recordPageState } from "@/lib/record-page";
import { usePhoneHeaderSlot } from "@/lib/phone-header-slot";
import { isAllWorkspaces, useSession } from "@/lib/session";
import { PAGE_SLOT, useTopBarLensSlot, VERBS_SLOT } from "@/lib/top-bar-lens-slot";
import { useIsDesk } from "@/lib/use-media";
import { useResource } from "@/lib/useStaple";
import { cn } from "@/lib/utils";
import { useElementWidth } from "@/views/plan/plan-parts";
import { NOWHERE, type Scope } from "./edit/AppliesTo";
import { addFrom, EditStrip, EditToolbar, EditVerbs, PublishButton, stageEntries } from "./edit/EditorBar";
import { EditorQuestions } from "./edit/EditorQuestions";
import { EditPanel } from "./edit/EditPanel";
import { addOutcome, canRemove, flagWords, removeOutcome, removeStage } from "./edit/flow-edits";
import { OlderStrip } from "./edit/OlderStrip";
import { Outline } from "./edit/Outline";
import { hasNothingToTest } from "./edit/TestResults";
import { useDraftTest } from "./edit/use-draft-test";
import { editable, useFlowEditor, type FlowEditor } from "./edit/use-flow-editor";
import { FlowControls, StoredFormDialog, type FlowDialog } from "./FlowControls";
import { FlowPanel, usePeek } from "./FlowPanel";
import { FlowTicketList, StateDot } from "./FlowTicketList";
import { NewFlowDialog } from "./NewFlowDialog";
import { AdoptQuestion, DismissDialog, ProposalStrip, ProposalView, waitingProposals } from "./ProposalStrip";
import { PublishDialog, type Published } from "./PublishDialog";
import { VersionsSheet } from "./VersionsSheet";
import { appliesWords, emptyWords, flowName, groupTickets, isUnsynced, openingFlow, startOfDay, versionWords, dayWords } from "./flows-model";

const PHONE_VIEWS = [{ id: "list", label: "List" }, { id: "graph", label: "Graph" }];
const PANEL_WIDTH = 384;
const PANEL_BESIDE = 860;

export function FlowsView({ onAuthError }: { onAuthError: (error: AuthError) => void }) {
  const workspace = useFlowsWorkspace();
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
  const [fill, setFill] = useState(false);
  const [phoneGraph, setPhoneGraph] = useState(false);
  const [full, setFull] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<FlowDialog>(null);
  const [published, setPublished] = useState<Published | null>(null);

  const list = useResource((signal) => getFlows(workspace, signal), [workspace, version], onAuthError, workspace, false, { stable: true });
  const flows = list.data?.flows;
  // The first answer picks the flow, and it stays picked: a count that changes under the page does not turn it over.
  const opened = useRef<string | null>(null);
  // A link to a ticket that names no flow opens on the ticket's.
  const { ticket } = place;
  const trail = useTrail(workspace, ticket, version, onAuthError);
  // One removed elsewhere while it is edited stays on the page until its editor has asked what becomes of the work.
  const last = useRef<FlowSummary | null>(null);
  const flow = flows && (place.mode === "edit" && last.current?.id === place.flow && !flows.some(({ id }) => id === place.flow) ? last.current! : openingFlow(flows, place.flow ?? trail.data?.flow.id ?? opened.current, waiting));
  if (flow) {
    opened.current = flow.id;
    last.current = flow;
  }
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
  const openStage = useCallback((next: string) => setFlowsPlace({ flow: id, stage: next, ticket: null, proposal: null }), [id]);
  const openTicket = useCallback((ref: string) => setFlowsPlace({ flow: id, stage: null, ticket: ref, proposal: null }), [id]);
  const choose = useCallback((next: string) => setFlowsPlace({ flow: next, ...NOTHING_OPEN }), []);
  // Another flow, and what was said of the last one is over.
  useEffect(() => {
    setOnly(null);
    setFill(false);
    setPhoneGraph(false);
    setFull(false);
    setPublished(null);
  }, [id]);
  const changed = useCallback(() => void refresh(), [refresh]);

  // ---- editing. A flow just made is named by the address before the list has it: nothing else is edited meanwhile.
  const asked = place.mode === "edit" && (place.flow === null || place.flow === id);
  const waits = useMemo(() => waitingProposals(detail.data), [detail.data]);
  const context = useResource((signal) => getFlowEditor(workspace, id, signal), [workspace, id, version], onAuthError, id, !id || !(asked || dialog || waits.length), { stable: true });
  const editor = useFlowEditor({ active: asked, workspace, detail: detail.data, context: context.data, stage: place.stage, onChanged: changed });
  const test = useDraftTest({ workspace, id, version, active: asked || dialog?.kind === "publish", editor, onAuthError });
  const canEdit = useMemo(() => editable(detail.data) !== null, [detail.data]);
  const edit = useCallback(() => setFlowsPlace({ flow: id, ticket: null, proposal: null, mode: "edit" }), [id]);
  useEffect(() => {
    if (asked && detail.data && !canEdit && !editor) setFlowsPlace({ mode: null });
  }, [asked, detail.data, canEdit, editor]);
  // Where a flow made here is meant to apply, until it is published. It is asked again there.
  const [meant, setMeant] = useState<{ flow: string; scope: Scope } | null>(null);
  const scope = meant?.flow === id ? meant.scope : NOWHERE;
  const [panel, setPanel] = useState(false);

  // ---- a version that waits on a person: drawn until something else is opened, or it is closed.
  const [closed, setClosed] = useState<string | null>(null);
  const named = detail.data?.proposals.find((each) => each.id === place.proposal);
  const proposal = waits.find((each) => each.id === place.proposal) ?? waits.find((each) => each.id !== closed) ?? waits[0] ?? null;
  const proposed = useMemo(() => readFlow(proposal?.stored), [proposal?.stored]);
  const drawsProposal = proposal !== null && !asked && !place.stage && !ticket && (place.proposal === proposal.id || (desk && proposal.id !== closed));
  const close = useCallback(() => {
    if (proposal && !place.stage && !place.ticket) setClosed(proposal.id);
    setFlowsPlace({ stage: null, ticket: null, proposal: null });
  }, [proposal, place.stage, place.ticket]);

  const publishDraft = useCallback(async () => {
    if (!editor?.ready || editor.busy) return;
    // What is published is what is on the screen as it is pressed: nothing is typed into it on its way.
    editor.lock(true);
    const saved = await editor.save();
    if (saved) setDialog({ kind: "publish", next: { name: saved.flow.name, stored: serializeFlow(saved.flow), revision: saved.revision, proposal: null, note: "" } });
    else editor.lock(false);
  }, [editor]);
  const closeDialog = () => {
    setDialog(null);
    editor?.lock(false);
  };
  useEffect(() => {
    if (editor) setPublished(null);
  }, [editor !== null]);

  const drawn = editor?.flow ?? (drawsProposal ? proposed : null) ?? text;
  const expanded = desk && !editor && !!drawn && fill;
  const canSwitch = !editor && worked.length > 0;
  const graphShown = desk ? !!drawn && !editor : canSwitch && phoneGraph;
  const fullscreen = graphShown && full;
  const all = isAllWorkspaces(session);
  // Full screen owns a history entry. When it closes, write the current selection
  // back onto the page beneath it, after the shell has restored that entry.
  useEffect(() => whenHistoryIsFree(() => {
    if (new URL(window.location.href).searchParams.get("view") !== "flows") return;
    const href = withFlowsPlace(window.location.href, { ...place, workspace }, all);
    if (href !== window.location.href) replaceUrl(href);
  }), [place, workspace, all, fullscreen]);

  useEffect(() => {
    if (!graphShown) setFull(false);
  }, [graphShown]);
  const screen = { fullscreen, compact: !desk, onToggleFullscreen: () => setFull(!fullscreen) };
  const expandLabel = expanded ? "Restore flow graph" : "Expand flow graph";
  const keys = useRef<(event: globalThis.KeyboardEvent) => void>(() => {});
  keys.current = (event) => {
    if (event.defaultPrevented || recordPageState() !== null) return;
    if (fullscreen) {
      // Clicking plain text or dismissing the Key can leave focus on the body.
      // Menus and sheets portalled above the graph still own their own keys.
      const root = frame.current;
      if (!root || root.closest('[aria-hidden="true"]') || (event.target !== document.body && !root.contains(event.target as Node))) return;
    } else if (floatingSurfaceIsOpen()) return;
    const chord = event.metaKey || event.ctrlKey;
    if (editor) {
      if (!editorKey(event, editor, () => void publishDraft())) return;
      event.preventDefault();
      if (chord) event.stopPropagation();
      return;
    }
    if (chord || isTyping(event.target)) return;
    if (event.key === "Escape") {
      if (place.ticket || place.stage || drawsProposal) close();
      else if (fullscreen) setFull(false);
      else if (expanded) setFill(false);
      else setOnly(null);
      if (fullscreen) event.preventDefault();
    } else if (graphShown && event.key.toLowerCase() === "f" && !event.altKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (fullscreen || !desk || event.shiftKey) setFull(!fullscreen);
      else setFill(!expanded);
    } else if (!fullscreen && event.key === "e" && !event.altKey && detail.data) {
      event.preventDefault();
      if (canEdit) edit();
      else if (flow?.builtIn) setDialog({ kind: "new", from: id, copy: true });
    }
  };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => keys.current(event);
    // A chord is the editor's before the field or the button with the focus reads it, and E is Edit here before it is New epic.
    const first = (event: globalThis.KeyboardEvent) => { if (event.metaKey || event.ctrlKey || event.key === "e") keys.current(event); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", first, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", first, true);
    };
  }, []);

  // The finished ticket a test is looked at by: the way it would have gone is lit on the draft.
  const tested = editor?.tab === "test" ? test.picked : null;
  const testedWay = useMemo(() => tested?.path.map(({ stage, to, line, outcome, recorded }) => ({ stage, to, line, assumed: !recorded, kind: outcome === null ? "move" as const : "outcome" as const })), [tested]);
  const phoneSlot = usePhoneHeaderSlot();
  const deskSlot = useTopBarLensSlot(PAGE_SLOT);
  const verbsSlot = useTopBarLensSlot(VERBS_SLOT);
  const canvas = useCanvasEdit(editor);
  const slot = desk ? deskSlot : phoneSlot;

  if (!flows || !flow) {
    return list.error
      ? <div className="p-4"><ProblemState title="Flows could not be loaded" message={list.error.message} action={<EmptyStateAction onClick={list.reload}>Try again</EmptyStateAction>} /></div>
      : <LoadingState label="Opening flows" />;
  }

  // Under this the diagram beside a panel would be too small to read.
  // In full screen the inspector docks so it never covers Exit or the zoom controls.
  const over = !fullscreen && width < PANEL_BESIDE;
  const open = tickets.filter((each) => each.state !== "finished");
  const failure = list.error ?? detail.error ?? read.error ?? (asked ? context.error : undefined);
  const next = (flow.published?.number ?? 0) + 1;
  const controls = !desk && editor ? <PublishButton editor={editor} onPublish={() => void publishDraft()} className="h-[30px] min-h-0 px-2.5 text-body" /> : (
    <FlowControls flows={flows} flow={flow} detail={detail.data} text={text} waiting={waiting} workspace={workspace} compact={!desk} editing={editor ? { name: editor.flow.name, version: next } : null} onChoose={choose} onEdit={canEdit ? edit : undefined} onDialog={setDialog} />
  );
  const chosen = tickets.find((each) => each.ref === ticket) ?? trail.data?.ticket ?? null;
  const stageView = stage ? <StageView flow={text!} stage={stage} builtIn={flow.builtIn} tickets={open.filter((each) => each.stage.id === stage.id)} now={now} phone={!desk} onDuplicate={() => setDialog({ kind: "new", from: flow.id, copy: true })} onEdit={canEdit ? edit : undefined} onTicket={openTicket} /> : null;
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

  const showProposal = () => proposal && setFlowsPlace({ stage: null, ticket: null, proposal: proposal.id });
  const strip = !proposal || !detail.data || asked ? null : (
    <ProposalStrip
      detail={detail.data} proposal={proposal} waiting={waits.length} shown={drawsProposal} compact={!desk} onShow={showProposal}
      onNext={() => setFlowsPlace({ stage: null, ticket: null, proposal: waits[(waits.indexOf(proposal) + 1) % waits.length]!.id })}
      onPublish={() => setDialog({ kind: "publish", next: { name: proposed?.name ?? flowName(flow), stored: proposal.stored, revision: detail.data!.revision, proposal: proposal.id, note: proposal.note ?? "" } })}
      onDraft={() => setDialog({ kind: "adopt", proposal: proposal.id })} onDismiss={() => setDialog({ kind: "dismiss", proposal: proposal.id })}
    />
  );
  const proposalView = drawsProposal && detail.data ? <ProposalView detail={detail.data} proposal={proposal} phone={!desk} onDraft={() => setDialog({ kind: "adopt", proposal: proposal.id })} /> : null;
  // A link outlives what it names.
  const answered = named?.decision && !asked ? <p className="m-0 shrink-0 border-b bg-surface-sunken px-page py-2 text-label text-text-secondary" data-proposal-answered="">{named.decision.by} {named.decision.state === "adopted" ? "opened that proposal as a draft" : `${named.decision.state} that proposal`} {dayWords(named.decision.at)}.{named.decision.note ? ` ${named.decision.note}` : ""}</p> : null;
  const parts = editor && detail.data ? { editor, test, detail: detail.data, workspace, onChanged: changed } : null;
  const older = parts ? <OlderStrip editor={parts.editor} detail={parts.detail} workspace={workspace} onAuthError={onAuthError} /> : null;
  // While it is published nothing on the page takes a key or a press.
  const inert = editor?.locked || undefined;
  const newStages = editor?.added ?? (drawsProposal && proposed && text ? new Set(proposed.stages.filter((each) => !text.stages.some(({ id: had }) => had === each.id)).map((each) => each.id)) : undefined);
  const beside = editor ? !over || editor.selection !== null || editor.tab !== "inspect" || panel : false;

  const page = (
    <div ref={frame} className={fullscreen ? "staple-graph-frame" : "relative flex h-full min-h-0 flex-col"}
      data-flows-page={flow.id} data-mode={editor ? "edit" : "view"} data-graph-fullscreen={fullscreen ? "on" : undefined}
      role={fullscreen ? "dialog" : undefined} aria-modal={fullscreen || undefined} aria-label={fullscreen ? flowName(flow) : undefined}>
      {editor && verbsSlot ? createPortal(<div className="contents" inert={inert}><EditVerbs editor={editor} testing={test.running} onTest={() => { editor.openTab("test"); if (!hasNothingToTest(editor)) test.run(); }} onPublish={() => void publishDraft()} /></div>, verbsSlot) : null}
      {slot ? createPortal(desk ? controls : (
        <div className="flex min-w-0 items-center justify-end gap-1.5 max-[360px]:gap-1 [&_[data-flows-workspace]]:shrink-0">
          {canSwitch ? <LensControl label="Flows views" className="max-[360px]:[&_[data-lens]]:px-1.5" items={PHONE_VIEWS} active={phoneGraph ? "graph" : "list"} onChoose={(view) => setPhoneGraph(view === "graph")} /> : null}
          {all ? <FlowsWorkspaceMenu compact /> : null}
          {controls}
        </div>
      ), slot) : null}
      {failure && read.data ? <StaleLine message={failure.message} /> : null}
      {desk ? (
        <>
          {fullscreen ? null : editor ? <EditToolbar editor={editor} onPanel={over && !beside ? () => setPanel(true) : undefined} /> : <div className="staple-flow-mode flex h-11 shrink-0 items-center gap-2 border-b px-page">
            {open.length ? <StateChips tickets={open} only={only} onChoose={setOnly} /> : <span className="truncate text-label text-text-tertiary">{appliesWords(flow, flows, workspace)}</span>}
            <span className="min-w-0 flex-1 truncate pl-3 text-right text-label text-text-tertiary">{versionWords(flow, clock)}</span>
            {flow.builtIn || !flow.published ? null : <Button variant="ghost" size="sm" className="h-7 min-h-0 shrink-0 text-label" onClick={() => setDialog({ kind: "versions" })}><History aria-hidden className="size-3.5" />Versions</Button>}
            {drawn ? (
              <Button variant="ghost" size="icon-sm" className="relative -mr-2 min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']"
                aria-label={expandLabel} title={`${expandLabel} (F)`} aria-keyshortcuts="F" aria-pressed={expanded} onClick={() => setFill(!expanded)}>
                {expanded ? <PanelBottomOpen aria-hidden /> : <PanelBottomClose aria-hidden />}
              </Button>
            ) : null}
          </div>}
          {fullscreen ? null : parts ? <EditStrip editor={parts.editor} detail={parts.detail} onLeave={() => parts.editor.leave()} /> : strip}
          {older}
          {fullscreen ? null : answered}
          <div className="relative flex min-h-0 flex-1" inert={inert}>
            <div className="flex min-w-0 flex-1 flex-col">
              {drawn ? (
                <Band flow={drawn} whole={editor !== null || expanded || fullscreen}>
                  <FlowDiagram
                    screen={editor ? undefined : screen} fullPage={expanded || fullscreen}
                    key={id} flow={drawn} peeked={peeked} onPeek={onPeek} tickets={editor ? NO_TICKETS : tickets} selected={{ stage: place.stage, ticket }} steps={trail.data?.steps} state={only} added={newStages}
                    onStage={canvas ? canvas.onStage : drawsProposal ? (picked) => worked.some((each) => each.id === picked) && openStage(picked) : openStage} onTicket={openTicket} edit={canvas?.edit}
                    way={testedWay} hint={tested ? `Showing the path ${tested.ref} would take` : editor ? "Drag a block on to the canvas. Drag from a stage's handle to another stage to add an outcome." : drawsProposal ? `Showing the proposed v${next}. ${flow.published ? `Agents follow v${flow.published.number}.` : ""}` : undefined}
                    covered={over && (editor ? beside : stage || ticket) ? PANEL_WIDTH : 0} className="size-full"
                  />
                </Band>
              ) : undrawn ? <div className="shrink-0 border-b bg-surface-sunken" data-flow-undrawn="">{undrawn}</div> : <div className="h-[360px] max-h-[50%] shrink-0 border-b bg-surface-sunken" aria-hidden />}
              {editor ? null : <div hidden={expanded || fullscreen} className="empty-host staple-flow-mode min-h-0 flex-1 overflow-y-auto">{body()}</div>}
            </div>
            {parts ? beside ? <EditPanel {...parts} over={over} onClose={() => { setPanel(false); parts.editor.select(null); }} /> : null : proposalView && !(over && place.proposal !== proposal!.id) ? (
              <FlowPanel over={over} focusKey={proposal!.id} onClose={close} crumbs={[{ label: flowName(flow), onClick: close }, { label: "Proposal" }]}>{proposalView}</FlowPanel>
            ) : stageView || ticketView ? (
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
      ) : parts ? (
        <>
          <EditStrip phone editor={parts.editor} detail={parts.detail} onLeave={() => parts.editor.leave()} />
          {older}
          <div className="flex min-h-0 flex-1 flex-col" inert={inert}><Outline {...parts} /></div>
        </>
      ) : (
        <>
          {fullscreen ? null : strip}
          {fullscreen ? null : answered}
          <PhoneFlow
            key={id} flow={text} tickets={open} onDetails={openStage} onTicket={openTicket} graph={phoneGraph} screen={screen}
            foot={<p className="m-0 px-4 py-5 text-center text-label text-text-tertiary">{[versionWords(flow, clock), open.length ? null : appliesWords(flow, flows, workspace)].filter(Boolean).join(" · ")}{flow.builtIn || !flow.published ? null : <button type="button" onClick={() => setDialog({ kind: "versions" })} className="focus-ring relative ml-2 min-h-0 rounded-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 before:absolute before:-inset-3 before:content-['']">Versions</button>}</p>}
          >
            {undrawn ? <div className="shrink-0 border-b bg-surface-sunken" data-flow-undrawn="">{undrawn}</div> : null}
            {body()}
          </PhoneFlow>
          <PhoneSheet open={stageView !== null || ticketView !== null || proposalView !== null} title={ticket ? chosen?.title ?? ticket : stage?.name ?? "Proposed changes"} description={ticket ? `${ticket} · ${flowName(flow)}` : undefined} onClose={close}>
            {ticketView ?? stageView ?? proposalView}
          </PhoneSheet>
        </>
      )}
      {editor ? <EditorQuestions editor={editor} /> : null}
      {published && !editor && !stageView && !ticketView && !proposalView ? <PublishedNotice {...published} onVersions={() => { setPublished(null); setDialog({ kind: "versions" }); }} onClose={() => setPublished(null)} /> : null}
      {dialog?.kind === "new" ? (
        <NewFlowDialog
          flows={flows} from={dialog.from} copy={dialog.copy} workspace={workspace} kinds={context.data?.kinds ?? []} onClose={() => setDialog(null)}
          onMade={(made, scope) => {
            setDialog(null);
            setMeant({ flow: made, scope });
            setFlowsPlace({ flow: made, ...NOTHING_OPEN, mode: "edit" });
            changed();
          }}
        />
      ) : null}
      {dialog?.kind === "publish" && detail.data && context.data ? (
        <PublishDialog
          workspace={workspace} detail={detail.data} next={dialog.next} test={test} scope={scope} onScope={(next) => setMeant({ flow: id, scope: next })} kinds={context.data.kinds} offerMove={context.data.offerBulkMove} onClose={closeDialog} onChanged={changed}
          onPublished={(done) => {
            closeDialog();
            setPublished(done);
            setMeant(null);
            setFlowsPlace(NOTHING_OPEN);
            changed();
          }}
        />
      ) : null}
      {dialog?.kind === "versions" && detail.data ? (
        <VersionsSheet
          workspace={workspace} detail={detail.data} version={version} unsaved={editor?.unsaved ?? 0} onAuthError={onAuthError} onClose={() => setDialog(null)}
          onOpenDraft={() => { setDialog(null); edit(); }} onRestored={() => { setDialog(null); editor?.forget(); edit(); changed(); }}
        />
      ) : null}
      {dialog?.kind === "dismiss" && proposal && detail.data ? <DismissDialog workspace={workspace} detail={detail.data} proposal={proposal} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setFlowsPlace({ proposal: null }); changed(); }} /> : null}
      {dialog?.kind === "adopt" && proposal && detail.data ? <AdoptQuestion workspace={workspace} detail={detail.data} proposal={proposal} onClose={() => setDialog(null)} onDone={() => { setDialog(null); edit(); changed(); }} /> : null}
      {dialog?.kind === "stored" && stored ? <StoredFormDialog name={flowName(flow)} stored={stored} draft={!detail.data?.stored} onClose={() => setDialog(null)} /> : null}
    </div>
  );
  return <GraphFullscreen frame={frame} open={fullscreen} onClose={() => setFull(false)}>{page}</GraphFullscreen>;
}

const NO_TICKETS: readonly FlowTicket[] = [];

/** What the canvas asks for while a draft is edited, as acts on it. */
function useCanvasEdit(editor: FlowEditor | null): { edit: FlowDiagramEdit; onStage: (stage: string) => void } | null {
  const latest = useRef(editor);
  latest.current = editor;
  const flow = editor?.flow;
  const problems = editor?.problems;
  const clashes = editor?.clashes;
  const version = editor?.version;
  const flags = useMemo(() => (flow && problems && clashes ? [
    ...problems.flatMap((problem) => (problem.stage === undefined ? [] : [{ stage: problem.stage, outcome: problem.outcome, words: flagWords(flow, problem), message: problem.message }])),
    ...clashes.flatMap(({ stage, message }) => (stage === null ? [] : [{ stage, words: `v${version} changed this too`, message, look: true as const }])),
  ] : []), [flow, problems, clashes, version]);
  const acts = useMemo(() => {
    const at = () => latest.current!;
    return {
      onOutcome: (stage: string, outcome: number) => at().select({ stage, outcome }),
      onClear: () => at().select(null),
      onPlace: (stage: string, to: { x: number; y: number }) => at().edit(placeStage(at().flow, stage, to)),
      kinds: (stage: string) => paletteEntries("outcome", at().flow.stages.find(({ id }) => id === stage)?.kind),
      onConnect: (from: string, to: string, kind: string) => {
        const { flow, edit, select } = at();
        const entry = paletteEntries("outcome", flow.stages.find(({ id }) => id === from)!.kind).find(({ id }) => id === kind)!;
        const added = addOutcome(flow, from, entry, to);
        edit(added.flow);
        select({ stage: from, outcome: added.index });
      },
      onDrop: (block: string, to: { x: number; y: number }) => {
        const entry = stageEntries().find(({ id }) => id === block);
        if (entry) addFrom(at(), entry, to);
      },
    };
  }, []);
  const outcome = editor?.selection?.outcome ?? null;
  const onStage = useCallback((stage: string) => latest.current!.select({ stage, outcome: null }), []);
  const edit = useMemo(() => ({ ...acts, outcome, flags }), [acts, outcome, flags]);
  return editor ? { edit, onStage } : null;
}

/** The editor's keys. Whether the key was one. */
function editorKey(event: globalThis.KeyboardEvent, editor: FlowEditor, publish: () => void): boolean {
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) {
    if (key === "z") (event.shiftKey ? editor.redo : editor.undo)();
    else if (key === "y") editor.redo();
    else if (key === "s") void editor.save();
    else if (key === "enter") publish();
    else return false;
    return true;
  }
  if (event.altKey || isTyping(event.target)) return false;
  const { flow, selection } = editor;
  // What is selected goes only from the canvas: on a button of the panel the key is a slip.
  const canvas = (event.target as HTMLElement).closest<HTMLElement>("[data-flow-diagram]");
  if (key === "escape") {
    if (selection) editor.select(null);
    else editor.leave();
    return true;
  }
  const stage = flow.stages.find(({ id }) => id === selection?.stage);
  if ((key !== "delete" && key !== "backspace") || !selection || !stage || !canvas) return false;
  if (selection.outcome !== null) {
    if (stage.outcomes[selection.outcome]!.unknown) return true;
    editor.edit(removeOutcome(flow, stage.id, selection.outcome));
    editor.select({ stage: stage.id, outcome: null });
  } else if (canRemove(stage)) {
    editor.edit(removeStage(flow, stage.id));
    editor.select(null);
    // The stage had the focus, and is gone.
    canvas.focus({ preventScroll: true });
  }
  return true;
}

/** What publishing did, in the corner until it is read. */
function PublishedNotice({ number, moved, onVersions, onClose }: Published & { onVersions: () => void; onClose: () => void }) {
  return (
    <div role="status" data-published-notice="" className="absolute right-4 bottom-4 z-30 flex w-80 max-w-[calc(100%-2rem)] items-start gap-3 rounded-lg border bg-popover p-3 text-body shadow-lg">
      <div className="min-w-0 flex-1">
        <p className="m-0 font-medium">v{number} is published.</p>
        <p className="m-0 text-label text-text-secondary">{moved ? `${moved} ${moved === 1 ? "ticket" : "tickets"} moved to it.` : "No ticket was moved."}</p>
        <Button variant="outline" size="xs" className="mt-2" onClick={onVersions}>Show in Versions</Button>
      </div>
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onClose} className="shrink-0 text-text-tertiary"><X aria-hidden /></Button>
    </div>
  );
}

/** The diagram's band: 360px for a flow on one row, up to half the page for a raised branch, and all of it when expanded or editing. */
function Band({ flow, whole, children }: { flow: Flow; whole: boolean; children: ReactNode }) {
  const height = useMemo(() => layoutFlow(flow).bounds.height, [flow]);
  return <div className={whole ? "min-h-0 flex-1" : "max-h-[50%] shrink-0 border-b"} style={whole ? undefined : { height: Math.max(360, height + 140) }} data-flow-band="">{children}</div>;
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

/** The strip and the graph share a stage, initially the first one that waits on a person. */
function PhoneFlow({ flow, tickets, onDetails, onTicket, foot, children, graph, screen }: {
  graph: boolean;
  screen: FlowGraphScreen;
  flow: Flow | null;
  tickets: readonly FlowTicket[];
  onDetails: (stage: string) => void;
  onTicket: (ref: string) => void;
  foot: ReactNode;
  children: ReactNode;
}) {
  const stages = useMemo(() => (flow ? workedStages(flow) : []), [flow]);
  const first = stages.find((stage) => tickets.some((ticket) => ticket.stage.id === stage.id && ticket.state === "needs_you"))?.id ?? stages[0]?.id;
  const [picked, setPicked] = useState<string | null>(null);
  const shown = stages.find((stage) => stage.id === picked) ?? stages.find((stage) => stage.id === first);
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector(`[aria-pressed="true"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shown?.id, graph]);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = stages[stages.findIndex((stage) => stage.id === shown?.id) + step];
    if (step === 0 || !next) return;
    event.preventDefault();
    setPicked(next.id);
    strip.current?.querySelector<HTMLElement>(`[data-strip-stage="${CSS.escape(next.id)}"]`)?.focus();
  };
  const facts = shown && stageFacts(shown);
  const list = (
    <div hidden={graph && !!shown} className="empty-host flex min-h-0 flex-1 flex-col overflow-y-auto">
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
  if (!flow || !shown) return list;
  return (
    <>
      {list}
      {graph ? (
        <FlowDiagram
          flow={flow} tickets={tickets} selected={{ stage: shown.id, ticket: null }}
          onStage={(id) => { setPicked(id); onDetails(id); }} onTicket={onTicket}
          screen={screen} fullPage legible={1} className="min-h-0 flex-1"
        />
      ) : null}
    </>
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
