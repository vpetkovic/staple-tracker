/**
 * Where a ticket is in its flow, in a line: a pip for each stage where work is done, the stage's name,
 * the round past the first, and the version while a newer one is published. The pip it is at is larger
 * and in the state's colour, or a ring while nobody holds the ticket.
 */
import type { FlowPlace } from "../../../../../core/flow-rows";
import { cn } from "@/lib/utils";
import { placeWords, roundWords, stateSentence, versionTag } from "./ticket-words";
import "./flows.css";

/** The cue as a sentence: "Build, stage 1 of 4, round 2 of 3, on v1, claude is working". */
export const cueWords = (ticket: FlowPlace): string => [
  ticket.stage.name, placeWords(ticket), ticket.round > 1 && roundWords(ticket), ticket.newer && ticket.version.number !== null && `on ${versionTag(ticket.version)}`, stateSentence(ticket),
].filter(Boolean).join(", ");

export function FlowCue({ ticket, name = true, among, silent = false, className }: {
  ticket: FlowPlace;
  name?: boolean;
  /**
   * On a row: the names of the flow's stages. The cue is then as wide at each of them and in each round,
   * so nothing beside it moves when the ticket does, and it says no version. Where the row is crowded the
   * name goes, whole, and then nothing more: the track and the round are never cut.
   */
  among?: readonly string[];
  /** What it is drawn in says its words. */
  silent?: boolean;
  className?: string;
}) {
  const { place, stage, state, round, cap, version, newer } = ticket;
  const pill = round > 1 ? <span className="staple-flow-round" data-at-cap={cap !== null && round >= cap ? "" : undefined}>r{round}</span> : null;
  const words = cueWords(ticket);
  return (
    <span className={cn("staple-flow-cue", className)} data-flow-cue="" data-state={state} data-steady={among ? "" : undefined} {...(silent ? { "aria-hidden": true } : { role: "img", "aria-label": words, title: words })}>
      <span className="staple-flow-track">
        {place ? (
          <span className="staple-flow-pips">
            {Array.from({ length: place.count }, (_, index) => (
              <span key={index} data-pip={index + 1 < place.index ? "passed" : index + 1 === place.index ? "at" : "ahead"} />
            ))}
          </span>
        ) : null}
        {name ? <span className="staple-flow-cue-name" data-among={among?.join("\n")}><span>{stage.name}</span></span> : null}
      </span>
      {among ? <span className="staple-flow-round-room">{pill}</span> : pill}
      {!among && newer && version.number !== null ? <span className="staple-flow-older">{versionTag(version)}</span> : null}
    </span>
  );
}
