/**
 * A ticket in its flow. On a desk: the diagram with the ticket's stage ringed and the way it took lit,
 * its trail beside it, and in the foot the version it is on. On a phone: a sheet of its stages with the
 * one it is at opened, and what a person decides in the foot; the diagram is a screen of its own.
 */
import { ArrowLeft, ArrowUpRight, CloudDownload, Workflow, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useCallback, useMemo, useState } from "react";
import type { FlowTicket, FlowTrail as Trail } from "../../../../../core/flow-tickets";
import { STAPLE_DEFAULT_FLOW_ID } from "../../../../../core/flows/staple-default";
import { BottomSheet } from "@/components/nav/BottomSheet";
import { EmptyState, ProblemState } from "@/components/plain/States";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useNow } from "@/detail/parts/RelativeTime";
import { getFlowTickets } from "@/lib/api";
import { useBackToClose, whenHistoryIsFree } from "@/lib/back-to-close";
import { openInFlows } from "@/lib/open-in-flows";
import { useSession } from "@/lib/session";
import type { FlowModalRequest } from "@/lib/shell-events";
import { useIsDesk } from "@/lib/use-media";
import { useResource } from "@/lib/useStaple";
import { FlowCue } from "./FlowCue";
import { FlowDiagram } from "./FlowDiagram";
import { FlowTrail } from "./FlowTrail";
import { StageView } from "./StageView";
import { MoveLine, NoTrail, TicketView } from "./TicketView";
import { readFlow } from "./flow-words";
import { endWords, roundWords, standingWords, versionTag } from "./ticket-words";
import { useTrail } from "./use-trail";

/** An expired token is said once, over the page. */
const elsewhere = () => {};
/** Under these a stage's name is too small to read: the diagram is centred on the ticket instead of fitted. */
const LEGIBLE = { desk: 0.7, phone: 1 };

interface FlowModalProps extends FlowModalRequest {
  open: boolean;
  onClose: () => void;
  /** It closed: where the focus goes. */
  onRefocus: (event: Event) => void;
}

export function FlowModal({ workspace, issueRef, open, onClose, onRefocus }: FlowModalProps) {
  const session = useSession();
  const desk = useIsDesk();
  const { version } = session;
  // Closed, it only fades: what it read stays, and nothing is read again.
  const trail = useTrail(workspace, issueRef, version, elsewhere, !open);
  const flowId = trail.data?.flow.id ?? "";
  const read = useResource((signal) => getFlowTickets(workspace, flowId, undefined, signal), [workspace, flowId, version], elsewhere, `${workspace}/${flowId}`, !open || !flowId, { stable: true });
  const ticket = trail.data?.ticket ?? null;
  // The list of a flow and the trail are two reads: the ticket itself is on the diagram from the first.
  const tickets = useMemo(() => (ticket ? [ticket, ...(read.data?.tickets ?? []).filter((each) => each.ref !== ticket.ref)] : []), [ticket, read.data]);
  const openTicket = useCallback(() => {
    onClose();
    whenHistoryIsFree(() => session.open(workspace, issueRef));
  }, [onClose, session, workspace, issueRef]);
  const Form = desk ? DeskModal : PhoneSheet;
  return <Form trail={trail} tickets={tickets} workspace={workspace} issueRef={issueRef} open={open} onClose={onClose} onRefocus={onRefocus} onOpenTicket={openTicket} onOpenFlows={flowId === STAPLE_DEFAULT_FLOW_ID ? undefined : () => openInFlows(session, { workspace, flow: flowId, ticket: issueRef })} onChanged={() => void session.refresh()} />;
}

interface FormProps {
  trail: ReturnType<typeof useTrail>;
  tickets: readonly FlowTicket[];
  workspace: string;
  issueRef: string;
  open: boolean;
  onClose: () => void;
  onRefocus: (event: Event) => void;
  onOpenTicket: () => void;
  /** Absent for a ticket on Staple's own flow, whose page lists none. */
  onOpenFlows?: () => void;
  onChanged: () => void;
}

const flowWords = ({ flow, ticket }: Trail): string => [flow.name ?? "Its flow", versionTag(ticket.version)].filter(Boolean).join(" · ");

function DeskModal({ trail, tickets, workspace, issueRef, open, onClose, onRefocus, onOpenTicket, onOpenFlows, onChanged }: FormProps) {
  const now = useNow().getTime();
  const { data } = trail;
  const flow = useMemo(() => readFlow(data?.flow.stored), [data?.flow.stored]);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        data-flow-modal={issueRef} onCloseAutoFocus={onRefocus}
        className="flex h-[600px] max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-[1280px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1280px] [&>[data-slot=dialog-close]]:top-3"
      >
        <header className="flex h-14 shrink-0 items-center gap-3 border-b pr-16 pl-5">
          <span className="shrink-0 font-mono text-label text-text-tertiary">{issueRef}</span>
          <DialogTitle className="min-w-0 truncate text-title font-semibold" data-panel-title="" tabIndex={-1}>{data?.ticket.title ?? "This ticket in its flow"}</DialogTitle>
          {data ? <span className="flex min-w-0 shrink-[2] items-center gap-1.5 rounded-md border px-2 py-0.5 text-label text-text-secondary"><Workflow aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{flowWords(data)}</span></span> : null}
          <DialogDescription className="sr-only">{issueRef} in its flow: the diagram, and what happened to it stage by stage.</DialogDescription>
        </header>
        {data ? (
          <>
            <div className="flex min-h-0 flex-1">
              {flow
                ? <FlowDiagram className="min-w-0 flex-1" flow={flow} tickets={tickets} selected={{ stage: null, ticket: issueRef }} steps={data.steps} legible={LEGIBLE.desk} />
                : <div className="flex min-w-0 flex-1 items-center bg-surface-sunken"><Undrawn trail={data} /></div>}
              <div className="flex w-[400px] shrink-0 flex-col gap-4 overflow-y-auto border-l p-4 max-lg:w-[320px]" data-flow-modal-trail="">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  {data.ticket.state === "finished" ? <span className="text-label text-text-tertiary">{endWords(data.ticket, true)}</span> : <FlowCue ticket={data.ticket} />}
                  {data.ticket.state === "finished" ? null : <span className="text-label text-text-tertiary">{standingWords(data.ticket, now)}</span>}
                </div>
                <FlowTrail trail={data} now={now} />
              </div>
            </div>
            <footer className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-5 py-2.5">
              <div className="min-w-0 flex-1">{data.move ? <MoveLine key={data.ticket.stateVersion} inline trail={data} workspace={workspace} onChanged={onChanged} /> : null}</div>
              <div className="flex shrink-0 items-center gap-2">
                {onOpenFlows ? <Button size="sm" variant="ghost" onClick={onOpenFlows}><ArrowUpRight aria-hidden />Open in Flows</Button> : null}
                <Button size="sm" variant="outline" onClick={onOpenTicket}>Open ticket</Button>
              </div>
            </footer>
          </>
        ) : <div className="flex-1 py-4"><NoTrail trail={trail} /></div>}
      </DialogContent>
    </Dialog>
  );
}

function Undrawn({ trail }: { trail: Trail }) {
  return trail.flow.stored === null
    ? <EmptyState size="pane" icon={CloudDownload} title="This version has not synced to this computer yet">Its stages are drawn once it is here.</EmptyState>
    : <ProblemState title="A newer Staple wrote this flow" message="Update Staple to see its stages here. It is kept as written." />;
}

// ------------------------------------------------------------------------ the phone

function PhoneSheet({ trail, tickets, workspace, issueRef, open, onClose, onRefocus, onOpenTicket, onChanged }: FormProps) {
  const now = useNow().getTime();
  const [drawn, setDrawn] = useState(false);
  const { data } = trail;
  const flow = useMemo(() => readFlow(data?.flow.stored), [data?.flow.stored]);
  return (
    <>
      <BottomSheet
        open={open} onOpenChange={(next) => !next && onClose()} onCloseAutoFocus={onRefocus} name="flow-stage"
        title={data?.ticket.title ?? issueRef} description={data ? [issueRef, [data.flow.name ?? "Its flow", versionTag(data.ticket.version)].filter(Boolean).join(" "), data.ticket.state === "finished" ? endWords(data.ticket) : roundWords(data.ticket)].filter(Boolean).join(" · ") : undefined}
      >
        <div className="-mx-2"><TicketView phone trail={trail} workspace={workspace} now={now} onOpenDiagram={flow ? () => setDrawn(true) : undefined} onOpenTicket={onOpenTicket} onChanged={onChanged} /></div>
      </BottomSheet>
      {data && flow && open && drawn ? <DiagramScreen trail={data} flow={flow} tickets={tickets} now={now} onBack={() => setDrawn(false)} onClose={() => { setDrawn(false); onClose(); }} /> : null}
    </>
  );
}

/** The diagram, as wide as the phone and at its own size, over the stage in view: the ticket's, until another is tapped. */
function DiagramScreen({ trail: { ticket, flow: { name }, steps, gates }, flow, tickets, now, onBack, onClose }: { trail: Trail; flow: NonNullable<ReturnType<typeof readFlow>>; tickets: readonly FlowTicket[]; now: number; onBack: () => void; onClose: () => void }) {
  const [tapped, setTapped] = useState<string | null>(null);
  useBackToClose(true, onBack);
  const stage = flow.stages.find(({ id }) => id === (tapped ?? ticket.stage.id));
  const button = "flex size-11 shrink-0 items-center justify-center rounded-full text-text-secondary hover:bg-surface-hover focus-ring";
  return (
    <DialogPrimitive.Root open onOpenChange={(next) => !next && onBack()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content data-flow-diagram-screen="" className="fixed inset-0 z-50 flex flex-col bg-surface-overlay pt-[env(safe-area-inset-top)] text-popover-foreground outline-none">
          <header className="flex h-12 shrink-0 items-center gap-1 border-b px-1">
            <button type="button" aria-label="Back to the stages" className={button} onClick={onBack}><ArrowLeft aria-hidden className="size-5" /></button>
            <DialogPrimitive.Title className="min-w-0 flex-1 truncate text-[15px] font-semibold">{ticket.ref} in {name ?? "its flow"}</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">Tap a stage to read it.</DialogPrimitive.Description>
            <button type="button" aria-label="Close" className={button} onClick={onClose}><XIcon aria-hidden className="size-5" /></button>
          </header>
          <div className="relative h-[45%] shrink-0 border-b">
            <FlowDiagram className="size-full" flow={flow} tickets={tickets} selected={{ stage: tapped, ticket: ticket.ref }} steps={steps} onStage={setTapped} legible={LEGIBLE.phone} />
            <p aria-hidden className="pointer-events-none absolute inset-x-0 bottom-3 z-10 m-0 text-center"><span className="rounded-full border bg-card px-3 py-1.5 text-label text-text-tertiary">Drag to move. Pinch to zoom.</span></p>
          </div>
          {stage ? <StageView key={stage.id} flow={flow} stage={stage} tickets={tickets.filter((each) => each.state !== "finished" && each.stage.id === stage.id)} now={now} judged={stage.id === ticket.stage.id && ticket.state !== "blocked" ? gates : null} /> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
