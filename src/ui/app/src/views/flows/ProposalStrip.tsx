/**
 * A version an agent proposed, waiting on a person: the strip over the diagram that draws it, what it
 * changes in the panel, and turning it down. Publishing it is the publish dialog's, which says which tickets
 * it moves. One made from a version since replaced would undo what came between, so it is opened as a draft.
 */
import { Bot, ChevronRight, PencilLine } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { FlowDetail } from "../../../../../core/flow-actions";
import { TAP } from "@/components/flows/ticket-words";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { adoptFlowProposal, dismissFlowProposal } from "@/lib/api";
import { useBackToClose } from "@/lib/back-to-close";
import { cn } from "@/lib/utils";
import { ChangeList, changesBetween } from "./ChangeList";
import { FIELD, Problem } from "./edit/BlockForm";
import { Choice } from "./edit/EditorQuestions";
import { dayWords, flowName } from "./flows-model";

export type FlowProposal = FlowDetail["proposals"][number];

/** Those nobody has answered, the newest first. */
export const waitingProposals = (detail: FlowDetail | undefined): FlowProposal[] => (detail?.proposals ?? []).filter(({ decision }) => decision === null).reverse();
/** Whether it can be published as it stands. */
export const publishable = (proposal: FlowProposal): boolean => !proposal.stale && proposal.problems.length === 0;

export function ProposalStrip({ detail, proposal, waiting, shown, compact, onShow, onNext, onPublish, onDraft, onDismiss }: {
  detail: FlowDetail; proposal: FlowProposal; waiting: number; /** The diagram draws it. */ shown: boolean; compact: boolean;
  onShow: () => void; onNext: () => void; onPublish: () => void; onDraft: () => void; onDismiss: () => void;
}) {
  const next = (detail.published?.number ?? 0) + 1;
  const ready = publishable(proposal);
  return (
    <div className="staple-flow-proposal flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-page py-2 text-label" data-proposal-strip={proposal.id} data-stale={proposal.stale ? "" : undefined}>
      <Bot aria-hidden className="size-4 shrink-0 text-[var(--status-task-in_review)] max-md:hidden" />
      <p className="m-0 min-w-0 flex-1 basis-64 text-text-secondary">
        <span className="font-medium text-foreground">{proposal.proposedBy} proposes v{next} of {flowName(detail)}.</span> <span className="wrap-anywhere max-md:line-clamp-2">{proposal.note}</span>{" "}
        <span className="text-text-tertiary">Proposed {dayWords(proposal.createdAt)}.</span>
        {proposal.stale ? <span className="font-medium text-[var(--plain-tight-fg)]"> v{detail.published?.number} was published since, so it goes into a draft first.</span> : proposal.problems.length ? <span className="font-medium text-[var(--plain-risk-fg)]"> It cannot be published as it stands.</span> : null}
      </p>
      <span className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full">
        {waiting > 1 ? <Button variant="ghost" size="sm" className={cn(TAP, "h-7")} onClick={onNext}>{waiting} wait<ChevronRight aria-hidden /></Button> : null}
        {shown && !compact ? null : <Button variant="ghost" size="sm" className={cn(TAP, "h-7")} onClick={onShow}>See changes</Button>}
        <Button variant="ghost" size="sm" className={cn(TAP, "h-7")} onClick={onDismiss}>Dismiss</Button>
        {ready ? <Button size="sm" className={cn(TAP, "h-7 max-md:ml-auto")} onClick={onPublish}>Review and publish…</Button> : <Button size="sm" className={cn(TAP, "h-7 max-md:ml-auto")} onClick={onDraft}>Open as a draft…</Button>}
      </span>
    </div>
  );
}

export function ProposalView({ detail, proposal, phone, onDraft }: { detail: FlowDetail; proposal: FlowProposal; phone: boolean; onDraft: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-proposal-view={proposal.id}>
      <header className="flex flex-col gap-1 border-b px-4 pb-3 max-md:pt-1">
        <h2 data-panel-title={proposal.id} tabIndex={-1} className={cn("m-0 text-title font-semibold outline-none", phone && "sr-only")}>Proposed changes</h2>
        <p className="m-0 text-label text-text-tertiary">{proposal.proposedBy} · {dayWords(proposal.createdAt)}</p>
      </header>
      <div className="flex flex-col gap-5 p-4">
        <ChangeList changes={changesBetween(detail.stored, proposal.stored)} label="What it changes" />
        {proposal.problems.length ? <div className="flex flex-col gap-1.5"><h3 className="m-0 text-label font-medium text-text-tertiary">What is wrong with it</h3>{proposal.problems.map(({ message }, index) => <Problem key={index}>{message}</Problem>)}</div> : null}
        {proposal.note ? <div className="flex flex-col gap-1.5"><h3 className="m-0 text-label font-medium text-text-tertiary">Note from {proposal.proposedBy}</h3><p className="m-0 border-l-2 pl-3 text-body whitespace-pre-line wrap-anywhere text-text-secondary">{proposal.note}</p></div> : null}
        <Button variant="outline" size="sm" className={cn(TAP, "self-start")} onClick={onDraft}><PencilLine aria-hidden />Open as a draft…</Button>
      </div>
    </div>
  );
}

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function DismissDialog({ workspace, detail, proposal, onClose, onDone }: { workspace: string; detail: FlowDetail; proposal: FlowProposal; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  useBackToClose(true, onClose);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await dismissFlowProposal({ ws: workspace, flow: detail.id, proposal: proposal.id, ...(note.trim() ? { note: note.trim() } : {}) });
      onDone();
    } catch (error) {
      setRefusal(said(error));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-0 p-5 sm:max-w-md" data-dismiss-proposal="">
        <DialogTitle className="pr-8 text-title font-semibold">Dismiss this proposal?</DialogTitle>
        <DialogDescription className="mt-1.5 text-body">{proposal.proposedBy} is told it was not taken.</DialogDescription>
        <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-body font-medium">Why (optional)<Textarea autoFocus rows={2} value={note} onChange={(event) => setNote(event.target.value)} className={FIELD} /></label>
          {refusal ? <Problem>{refusal}</Problem> : null}
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button><Button type="submit" size="sm" disabled={busy}>Dismiss</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A proposal opened as the draft, on the version in effect now. The draft that is there is asked about first. */
export function AdoptQuestion({ workspace, detail, proposal, onClose, onDone }: { workspace: string; detail: FlowDetail; proposal: FlowProposal; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const adopt = async () => {
    setBusy(true);
    try {
      await adoptFlowProposal({ ws: workspace, flow: detail.id, proposal: proposal.id, baseRevision: detail.revision, ...(detail.draft ? { replace: true } : {}) });
      onDone();
    } catch (error) {
      setRefusal(said(error));
      setBusy(false);
    }
  };
  return (
    <Choice name="adopt" title="Open this proposal as a draft?" safe="Cancel" onSafe={onClose} others={<Button size="sm" disabled={busy} onClick={() => void adopt()}>{detail.draft ? "Replace the draft" : "Open as a draft"}</Button>}>
      {detail.draft ? `This replaces the draft ${detail.draft.author} saved ${dayWords(detail.draft.savedAt)}. ` : ""}It stops waiting, and becomes the draft you edit.{proposal.stale ? ` It was made from an older version, so look at what it takes back of v${detail.published?.number}.` : ""}
      {refusal ? <span role="alert" className="mt-2 block text-[var(--plain-risk-fg)]">{refusal}</span> : null}
    </Choice>
  );
}
