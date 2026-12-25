/**
 * A FIXED SET OF TICKETS AS ONE FILTER VALUE — how a figure on another page opens exactly the
 * tickets behind it in Tasks.
 *
 * `Finished:APP-1.4.9.DOC-2`: what the set is, for the chip, then the identifiers, each prefix
 * written once. It is one value and not one per ticket, so it is one chip and one thing to take off,
 * and the address of a few hundred tickets stays an address.
 */
export const TICKETS_DIMENSION = "ticket";

export function ticketSetValue(label: string, refs: readonly string[]): string {
  let prefix = "";
  const written = refs.map((ref) => {
    const at = ref.lastIndexOf("-") + 1;
    if (ref.slice(0, at) === prefix) return ref.slice(at);
    prefix = ref.slice(0, at);
    return ref;
  });
  return `${label.replaceAll(":", " ")}:${written.join(".")}`;
}

interface TicketSet {
  readonly label: string;
  readonly refs: ReadonlySet<string>;
}

function parse(value: string): TicketSet {
  const at = value.lastIndexOf(":");
  let prefix = "";
  const refs = value.slice(at + 1).split(".").filter(Boolean).map((part) => {
    const end = part.lastIndexOf("-") + 1;
    if (end > 0) prefix = part.slice(0, end);
    return end > 0 ? part : prefix + part;
  });
  return { label: value.slice(0, Math.max(0, at)) || "Chosen", refs: new Set(refs) };
}

/** The last one read: it is asked once per row. */
let held: { value: string; set: TicketSet } | null = null;

export function ticketSet(value: string): TicketSet {
  if (held?.value !== value) held = { value, set: parse(value) };
  return held.set;
}

/** "Finished (3)": the set, as its chip names it. */
export function ticketSetLabel(value: string): string {
  const { label, refs } = ticketSet(value);
  return `${label} (${refs.size.toLocaleString("en-US")})`;
}
