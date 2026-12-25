/**
 * A ticket's flow in its details: a row of the properties with its cue, and a section that folds with the
 * stages, what whoever holds it is told, and what has happened. Neither is drawn for a ticket on no flow.
 */
import { ChevronDown } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { RowFlow } from "../../../../core/flow-rows";
import type { FlowTrail as Trail } from "../../../../core/flow-tickets";
import { FlowCueButton } from "@/components/flows/FlowCueButton";
import { FlowTrail } from "@/components/flows/FlowTrail";
import { MoveLine, NoTrail, TicketStages, Told } from "@/components/flows/TicketView";
import { readFlow, workedStages } from "@/components/flows/flow-words";
import { endWords } from "@/components/flows/ticket-words";
import { useTrail } from "@/components/flows/use-trail";
import { useSession } from "@/lib/session";
import type { IssueDetail } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useNow } from "./parts";

/** An expired token is said once, over the page. */
const elsewhere = () => {};
const useOwnTrail = (detail: IssueDetail) => useTrail(detail.workspace, detail.issue.identifier, useSession().version, elsewhere);

const flowTitle = ({ name, number }: NonNullable<IssueDetail["flow"]>): string => [name ?? "A flow this computer does not have", number !== null && `v${number}`].filter(Boolean).join(" · ");

/** The value of the Flow property: the cue the ticket's row wears, and the flow. */
export function FlowValue({ detail }: { detail: IssueDetail }) {
  const { data } = useOwnTrail(detail);
  const cue = useMemo(() => (data && data.ticket.state !== "finished" ? cueOf(data) : null), [data]);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1">
      {cue ? <FlowCueButton flow={cue} workspace={detail.workspace} issueRef={detail.issue.identifier} older={false} /> : null}
      <span className="min-w-0 text-text-secondary wrap-anywhere">{data?.ticket.state === "finished" ? endWords(data.ticket, true) : flowTitle(detail.flow!)}</span>
    </span>
  );
}

function cueOf({ ticket, flow }: Trail): RowFlow {
  const stored = readFlow(flow.stored);
  return { ...ticket, id: flow.id, name: flow.name, stages: stored ? workedStages(stored).map(({ name }) => name) : [] };
}

export function FlowSection({ detail, refresh, className }: { detail: IssueDetail; refresh: () => void; className?: string }) {
  const session = useSession();
  const trail = useOwnTrail(detail);
  const now = useNow().getTime();
  const [open, setOpen] = useState(true);
  const body = useId();
  const { data } = trail;
  const flow = useMemo(() => readFlow(data?.flow.stored), [data?.flow.stored]);
  const staged = data && flow && data.ticket.state !== "finished";
  const changed = () => {
    refresh();
    void session.refresh();
  };
  return (
    <section aria-label="Flow" className={className} data-overview-flow="">
      <h3 className="m-0 mb-2 flex min-h-6 min-w-0 items-center gap-2 text-body font-semibold">
        <button type="button" aria-expanded={open} aria-controls={body} onClick={() => setOpen(!open)} className="focus-ring -ml-1 flex min-h-6 items-center gap-1 rounded-sm px-1 pointer-coarse:min-h-10">
          <ChevronDown aria-hidden className={cn("size-3.5 text-text-tertiary motion-safe:transition-transform", !open && "-rotate-90")} />
          Flow
        </button>
        <span className="min-w-0 truncate text-label font-normal text-text-tertiary">{data?.ticket.state === "finished" ? endWords(data.ticket, true) : flowTitle(detail.flow!)}</span>
      </h3>
      {open ? (
        <div id={body} className="flex max-w-[70ch] min-w-0 flex-col gap-4">
          {data ? (
            <>
              {data.move ? <MoveLine key={data.ticket.stateVersion} trail={data} workspace={detail.workspace} onChanged={changed} /> : null}
              {staged ? <TicketStages told flow={flow} trail={data} now={now} /> : null}
              {data.told ? <Told ticket={data.ticket} text={data.told} /> : null}
              <FlowTrail folded trail={data} now={now} gates={!staged} />
            </>
          ) : <NoTrail trail={trail} />}
        </div>
      ) : null}
    </section>
  );
}
