/** What the Flows page decides without a screen: which flow it opens on, how its tickets are grouped, and what it says of a flow. */
import type { FlowPlace, FlowSummary } from "../../../../../core/flow-actions";
import type { FlowTicket, FlowTicketState } from "../../../../../core/flow-tickets";
import { FLOW_FIELDS } from "../../../../../core/flows/registry";
import { fieldValue } from "../../../../../core/flows/fields";
import type { Flow } from "../../../../../core/flows/model";
import { parseFlow } from "../../../../../core/flows/stored-form";
import { formatRowDate } from "@/components/task-list/row-date";
import { kindLabel } from "@/lib/settings";

/** The list's groups, by who has to move. */
export const GROUPS: readonly FlowTicketState[] = ["needs_you", "blocked", "working", "waiting", "finished"];

export interface TicketGroup {
  readonly state: FlowTicketState;
  readonly tickets: readonly FlowTicket[];
}

/** The groups that have tickets, or with `only` the one. */
export const groupTickets = (tickets: readonly FlowTicket[], only: FlowTicketState | null = null): TicketGroup[] =>
  GROUPS.filter((state) => only === null || state === only)
    .map((state) => ({ state, tickets: tickets.filter((ticket) => ticket.state === state) })).filter((group) => group.tickets.length > 0);

/** The start of the reader's day: a ticket finished since is still listed. */
export function startOfDay(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

/** The flow asked for while it exists, else one that waits on a person, else the workspace's, else the first a person made. Staple's own is what is left. */
export function openingFlow(flows: readonly FlowSummary[], asked: string | null, waiting: Readonly<Record<string, number>>): FlowSummary | undefined {
  return flows.find(({ id }) => id === asked)
    ?? flows.find(({ id }) => (waiting[id] ?? 0) > 0)
    ?? flows.find((flow) => !flow.builtIn && flow.published && flow.appliesTo.some(({ kind }) => kind === "workspace"))
    ?? flows.find((flow) => !flow.builtIn && flow.published)
    ?? flows[0];
}

/** The flow a text says, or null where there is none or a newer Staple wrote it. */
export function readFlow(stored: string | null | undefined): Flow | null {
  if (!stored) return null;
  try {
    const flow = parseFlow(stored);
    return flow.raw === undefined ? flow : null;
  } catch {
    return null;
  }
}

/** Another device's flow with neither a version nor a draft here yet. A flow is made with a draft, so it has one somewhere. */
export const isUnsynced = (flow: Pick<FlowSummary, "builtIn" | "published" | "draft">): boolean => !flow.builtIn && !flow.published && !flow.draft;

export const flowName = (flow: Pick<FlowSummary, "id" | "name">): string => flow.name ?? `Flow ${flow.id.slice(0, 8)}`;

function placeWords(place: FlowPlace): string {
  if (place.kind === "workspace") return "Workspace default";
  return place.kind === "kind" ? `Task type: ${kindLabel(place.id)}` : `${place.ref} and what is in it`;
}

/** Where a flow applies: its second line in the picker. */
export function scopeWords(flow: Pick<FlowSummary, "builtIn" | "appliesTo" | "published" | "draft">): string {
  if (flow.builtIn) return "Built in · protected";
  if (isUnsynced(flow)) return "Not synced to this computer yet";
  if (!flow.published) return "Not published yet";
  return flow.appliesTo.length ? flow.appliesTo.map(placeWords).join(" · ") : "Applies to nothing yet";
}

/** Whether tickets nothing nearer sends elsewhere follow Staple's own flow. */
export const isStaplesWorkspace = (flows: readonly FlowSummary[]): boolean => !flows.some((flow) => !flow.builtIn && flow.published && flow.appliesTo.some(({ kind }) => kind === "workspace"));

/** The toolbar row's left end while the flow has no tickets. */
export function appliesWords(flow: FlowSummary, flows: readonly FlowSummary[], workspace: string): string {
  if (flow.builtIn) return `Built in · ${isStaplesWorkspace(flows) ? "workspace default" : `applies to nothing in ${workspace} now`}`;
  if (!flow.published && !isUnsynced(flow)) return "Draft · agents do not see it until it is published";
  return scopeWords(flow);
}

/** What the empty list says. */
export function emptyWords(flow: FlowSummary, flows: readonly FlowSummary[], workspace: string): { title: string; sentence: string } {
  const name = flowName(flow);
  if (flow.builtIn) {
    return {
      title: `No tickets on ${name}`,
      sentence: isStaplesWorkspace(flows)
        ? `Tickets in ${workspace} are worked as they always were, with no stage to show. Duplicate this flow and publish the copy to see tickets move through its stages here.`
        : `Nothing in ${workspace} follows it now.`,
    };
  }
  if (isUnsynced(flow)) return { title: "No tickets here yet", sentence: "The ones on this flow are listed once they sync to this computer." };
  if (!flow.published) return { title: "This flow is a draft", sentence: "No ticket follows it yet. It takes tickets once it is published and applies somewhere." };
  if (!flow.appliesTo.length) return { title: `No tickets on ${name}`, sentence: "It applies to nothing yet, so no ticket follows it." };
  return { title: `No tickets on ${name} right now`, sentence: "A ticket appears here when an agent claims one this flow applies to." };
}

/** "v3 · published Dec 2 by Pat"; Staple's own says who changes it. */
export function versionWords(flow: FlowSummary, now?: Date): string | null {
  if (flow.builtIn) return "Changes only with a Staple release";
  const { published } = flow;
  if (!published?.publishedAt) return null;
  return `v${published.number} · published ${dayWords(published.publishedAt, now)} by ${published.author}`;
}

/** "Dec 2", or how long ago today. */
export function dayWords(iso: string, now?: Date): string {
  const words = formatRowDate(iso, now);
  return /^\d+[smh]$/.test(words) ? `${words} ago` : words;
}

/** The flow's own rules, for its menu: "Round cap 3 · A person merges". */
export function ruleWords(flow: Flow): string {
  const [cap, merge] = ["roundCap", "merge"].map((key) => FLOW_FIELDS.find((field) => field.key === key)!);
  const value = fieldValue(merge!, flow.fields);
  const merging = merge!.type === "select" ? merge!.options.find((option) => option.value === value)?.label : undefined;
  return [`Round cap ${String(fieldValue(cap!, flow.fields))}`, merging].filter(Boolean).join(" · ");
}
