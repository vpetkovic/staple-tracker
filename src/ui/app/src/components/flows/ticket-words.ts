/**
 * What a ticket on a flow says of itself in a line: who has it or has to act, for how long, and in which
 * round. A row in a list says these too, so nothing here reads a flow's own text (`flow-words.ts` does).
 */
import type { FlowPlace } from "../../../../../core/flow-rows";
import type { FlowTicket } from "../../../../../core/flow-tickets";
import { formatAgo } from "@/lib/claim";

/** "4m", "2h", "3d": how long ago, or nothing for a time this page has not heard of. */
export function timeIn(since: string | null, now: number): string {
  return since === null ? "" : formatAgo(Math.max(0, Math.floor((now - Date.parse(since)) / 1000)));
}

type Holder = Pick<FlowTicket, "state" | "heldBy" | "waitsOn">;

export function holderWords(ticket: Holder): string {
  if (ticket.state === "needs_you") return ticket.waitsOn ?? "A person";
  if (ticket.state === "blocked") return ticket.waitsOn ? `Blocked on ${ticket.waitsOn}` : "Blocked";
  return ticket.heldBy ?? (ticket.state === "waiting" ? "Nobody" : "");
}

/** What a ticket's state is, in a sentence without its time. */
export function stateSentence(ticket: Holder): string {
  if (ticket.state === "needs_you") return `waiting on ${ticket.waitsOn ?? "a person"}`;
  if (ticket.state === "working") return `${ticket.heldBy} is working`;
  if (ticket.state === "blocked") return ticket.waitsOn ? `blocked on ${ticket.waitsOn}` : "blocked";
  return ticket.state === "waiting" ? "nobody holds it" : "finished";
}

export const versionTag = (version: FlowTicket["version"]): string => (version.number === null ? "" : `v${version.number}`);

/** "round 2 of 3"; nothing for the one round of a flow that counts none. */
export const roundWords = ({ round, cap }: Pick<FlowPlace, "round" | "cap">): string => (cap === null && round === 1 ? "" : `round ${round}${cap === null ? "" : ` of ${cap}`}`);

/** "stage 1 of 4", from its place among the stages where work is done. */
export const placeWords = ({ place }: Pick<FlowPlace, "place">): string => (place ? `stage ${place.index} of ${place.count}` : "");

/** Who has it, or who it waits on, and for how long: "claude · 41m", "Waiting on sam · 2h", "Nobody holds it · 3h". */
export function standingWords(ticket: Pick<FlowTicket, "state" | "heldBy" | "waitsOn" | "since">, now: number, after = ""): string {
  const who = ticket.state === "needs_you" ? `Waiting on ${ticket.waitsOn ?? "a person"}` : ticket.state === "waiting" ? "Nobody holds it" : holderWords(ticket);
  const time = timeIn(ticket.since, now);
  return [who, time && `${time}${after}`].filter(Boolean).join(" · ");
}

/** How a finished one ended: "Done · 2 rounds". `on` names the version: "Done on v3 · 2 rounds". */
export const endWords = ({ cancelled, round, version }: Pick<FlowTicket, "cancelled" | "round" | "version">, on = false): string =>
  `${cancelled ? "Cancelled" : "Done"}${on && version.number !== null ? ` on ${versionTag(version)}` : ""} · ${round} ${round === 1 ? "round" : "rounds"}`;

/** "v3 is published. This ticket is on v2." */
export const olderWords = ({ version, newer }: Pick<FlowPlace, "version" | "newer">): string =>
  newer ? `v${newer.number} is published. This ticket is on ${versionTag(version) || "an older one"}.` : "";

/** What a small control needs to be easy to tap. */
export const TAP = "relative min-h-0 pointer-coarse:before:absolute pointer-coarse:before:-inset-1.5 pointer-coarse:before:content-['']";
