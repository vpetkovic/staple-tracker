/**
 * A look at where a ticket is in its flow, beside its cue: the stages, what it still takes to leave the
 * one it is at, who has it and for how long. What the row knows is drawn at once; the gates are read then.
 */
import { Info } from "lucide-react";
import type { RowFlow } from "../../../../../core/flow-rows";
import { STAPLE_DEFAULT_FLOW_ID } from "../../../../../core/flows/staple-default";
import { useNow } from "@/detail/parts/RelativeTime";
import { openInFlows } from "@/lib/open-in-flows";
import { useSession } from "@/lib/session";
import { FlowStepper } from "./FlowStepper";
import { GateList, judgedGate } from "./GateList";
import { olderWords, placeWords, roundWords, standingWords, versionTag } from "./ticket-words";
import { useTrail } from "./use-trail";

/** An expired token is said once, over the page. */
const elsewhere = () => {};

export function FlowCard({ flow, workspace, issueRef, onClose }: { flow: RowFlow; workspace: string; issueRef: string; onClose: () => void }) {
  const session = useSession();
  const now = useNow().getTime();
  const { data, error } = useTrail(workspace, issueRef, session.version, elsewhere);
  const place = placeWords(flow);
  const gates = data?.gates ?? [];
  // Staple's own flow keeps no place for its tickets, so its page lists none.
  const staples = flow.id === STAPLE_DEFAULT_FLOW_ID;
  return (
    <div className="flex flex-col gap-3" data-flow-card={issueRef}>
      <div className="flex items-baseline justify-between gap-3">
        <p className="m-0 min-w-0 truncate text-body font-medium text-foreground">{[flow.name ?? "This ticket's flow", versionTag(flow.version)].filter(Boolean).join(" · ")}</p>
        <span className="shrink-0 text-label text-text-tertiary tabular-nums">{place && place[0]!.toUpperCase() + place.slice(1)}</span>
      </div>
      {flow.newer ? <p className="m-0 flex items-start gap-2 rounded-lg border bg-surface-sunken px-2.5 py-2 text-label text-text-secondary"><Info aria-hidden className="mt-px size-3.5 shrink-0" />{olderWords(flow)}</p> : null}
      {flow.stages.length ? <FlowStepper stages={flow.stages.map((name) => ({ name }))} ticket={flow} /> : null}
      {error ? <p role="alert" className="m-0 text-label text-[var(--plain-risk-fg)]">What it takes to leave could not be read. {error.message}</p> : null}
      {data === undefined && !error ? <p className="m-0 border-t pt-3 text-label text-text-tertiary">Reading what it takes to leave {flow.stage.name}…</p> : null}
      {gates.length && flow.state !== "blocked" ? (
        <section className="-mx-3 flex flex-col gap-2 border-t px-3 pt-3">
          <h3 className="m-0 text-label font-normal text-text-tertiary">To leave {flow.stage.name}</h3>
          <GateList label={`To leave ${flow.stage.name}`} gates={gates.map((gate) => judgedGate(gate))} />
        </section>
      ) : null}
      <div className="-mx-3 flex flex-col gap-2 border-t px-3 pt-3 text-label">
        <p className="m-0 wrap-anywhere text-text-secondary">{[standingWords({ ...flow, since: data?.ticket.since ?? null }, now, flow.state === "working" || flow.state === "waiting" ? " in this stage" : ""), roundWords(flow)].filter(Boolean).join(" · ")}</p>
        <p className="m-0 flex items-center justify-between gap-3">
          <button type="button" className="focus-ring min-h-0 rounded-sm text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground" onClick={() => { onClose(); if (staples) session.open(workspace, issueRef); else openInFlows(session, { workspace, flow: flow.id, ticket: issueRef }); }}>{staples ? "Open ticket" : "Open in Flows"}</button>
          <span className="text-text-tertiary">Click the stage for the diagram</span>
        </p>
      </div>
    </div>
  );
}
