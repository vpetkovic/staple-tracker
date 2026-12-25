/**
 * Where a ticket is in its flow, in a line: a pip for each stage where work is done, the stage's name,
 * the round past the first, and the version while a newer one is published. The pip it is at is larger
 * and in the state's colour, or a ring while nobody holds the ticket.
 */
import type { FlowTicket } from "../../../../../core/flow-tickets";
import { cn } from "@/lib/utils";
import { stateSentence } from "./flow-words";
import "./flows.css";

export function FlowCue({ ticket, name = true, className }: { ticket: FlowTicket; name?: boolean; className?: string }) {
  const { place, stage, state, round, cap, version, newer } = ticket;
  const words = [
    stage.name, place && `stage ${place.index} of ${place.count}`, round > 1 && `round ${round}${cap === null ? "" : ` of ${cap}`}`, newer && version.number !== null && `on v${version.number}`, stateSentence(ticket),
  ].filter(Boolean).join(", ");
  return (
    <span className={cn("staple-flow-cue", className)} data-flow-cue="" data-state={state} role="img" aria-label={words} title={words}>
      {place ? (
        <span className="staple-flow-pips">
          {Array.from({ length: place.count }, (_, index) => (
            <span key={index} data-pip={index + 1 < place.index ? "passed" : index + 1 === place.index ? "at" : "ahead"} />
          ))}
        </span>
      ) : null}
      {name ? <span className="staple-flow-cue-name">{stage.name}</span> : null}
      {round > 1 ? <span className="staple-flow-round" data-at-cap={cap !== null && round >= cap ? "" : undefined}>r{round}</span> : null}
      {newer && version.number !== null ? <span className="staple-flow-older">v{version.number}</span> : null}
    </span>
  );
}
