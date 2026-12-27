/**
 * What a person or an agent does to a flow: the one service the CLI, MCP and HTTP all call, so they
 * refuse the same things in the same words. The rows are written by `flow-store.ts`, and which flow
 * a ticket follows is `flow-resolution.ts`.
 *
 * - **Agents see only what is published.** A draft and a proposal change nothing until a person
 *   publishes them.
 * - **What agents follow is a person's.** Publishing, restoring, adopting, dismissing, choosing
 *   where a flow applies and removing one need a `PersonDecision`. An agent may write a draft
 *   nobody else holds, duplicate a flow, and propose a version.
 * - **Nothing is overwritten unseen.** A write to a draft or a head names the `revision` it was
 *   made from, and a stale one is refused with `revision_conflict`. Replacing a draft, or taking a
 *   place another flow has, is refused until `replace` says so.
 * - **Staple's default flow is not a row.** It is read and copied, and never written.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { insertEvent } from "./event-log.js";
import { flowNameIn, flowProposals, flowPublications, flowVersions, isRetired, listFlows, readFlow, stageHistory, ticketFlowState, type FlowPayload, type FlowVersion, type WithId } from "./flow-records.js";
import {
  BUILT_IN_FLOW, assertFlowToFollow, assertKindFollows, flowPointers, pointersAt, resolveFlow, writeFlowsByKind,
  type FlowResolution, type FlowTarget, type IgnoredFlow, type PublishedFlow,
} from "./flow-resolution.js";
import { flowContext } from "./flow-editor.js";
import { moveTicket, movableTickets, type MovableTicket, type MoveRequest, type MovedTicket } from "./flow-moves.js";
import { keepTest, readingOnly, testDraft, type FlowTest } from "./flow-test.js";
import { addFlowProposal, addFlowPublication, addFlowVersion, createFlow, decideFlowProposal, updateFlow } from "./flow-store.js";
import { indentedJson } from "./flows/json-source.js";
import type { Flow, GateBlock, ListItem } from "./flows/model.js";
import { flowNameProblem, isStaplesName } from "./flows/names.js";
import { REVIEWER_INDEPENDENCE } from "./flows/registry.js";
import { STAPLE_DEFAULT_FLOW_ID } from "./flows/staple-default.js";
import { FlowFormatError, parseFlow, serializeFlow } from "./flows/stored-form.js";
import { validateFlow, type FlowProblem } from "./flows/validate.js";
import { flowVersionId } from "./flows/version-id.js";
import { IDEA_KIND } from "./plan.js";
import { FLOWS_AGENT_PROPOSALS, FLOWS_DEFAULT, FLOWS_DEFAULTS_FOR_NEW, FLOWS_PUBLISHERS, type NewFlowDefaults } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { flowRow, readTicketFlow, watchFlows, type FlowChangedTicket, type FlowRow, type TicketFlowRead } from "./ticket-flow.js";
import { StapleError, type PersonDecision } from "./types.js";

// ------------------------------------------------------------------- the command

export const FLOW_READ_ACTIONS = ["list", "show", "resolve", "versions", "version", "compare", "moves", "test"] as const;
/** The ones only a person may do. */
const PERSON_ACTIONS = {
  publish: "publish a flow", restore: "restore a version of a flow", adopt: "adopt a proposal", dismiss: "dismiss a proposal",
  scope: "choose where a flow applies", remove: "remove a flow", move: "move a ticket to another version",
} as const;
type PersonAction = keyof typeof PERSON_ACTIONS;
export const FLOW_WRITE_ACTIONS = ["draft", "discard", "duplicate", "propose", "publish", "restore", "adopt", "dismiss", "scope", "remove", "move"] as const;

const version = "a version: its number, its fv_ id, or `current`";
export const flowCommandSchema = z.object({
  action: z.enum([...FLOW_READ_ACTIONS, ...FLOW_WRITE_ACTIONS]),
  flow: z.string().optional().describe(`The flow: its id, the start of its id, or its name. ${STAPLE_DEFAULT_FLOW_ID} is Staple's own. move: whose version it is, when a ticket is on one flow and another applies to it`),
  ref: z.string().optional().describe("resolve: the ticket whose flow to find"),
  all: z.boolean().optional().describe("list: removed flows too"),
  version: z.string().optional().describe(`version, restore, duplicate, move: ${version}`),
  from: z.string().optional().describe(`compare: ${version}, \`draft\`, or a proposal's id. Default: the published version`),
  to: z.string().optional().describe("compare: as `from`. Default: the draft"),
  stored: z.string().optional().describe("draft, propose: the whole flow in its stored form, the text `show` answers"),
  baseRevision: z.string().optional().describe("draft, discard, publish, restore, adopt: the flow's `revision` you read. remove: refused when the flow is at another"),
  baseVersion: z.string().optional().describe(`draft, propose: the version you changed, ${version}. draft: \`none\` for no version. Default: the published one`),
  proposal: z.string().optional().describe("adopt, dismiss, publish, moves: the proposal's id"),
  note: z.string().optional().describe("publish: what changed (required). propose: why (required). dismiss: why. remove: why, for the agents whose proposals go with the flow"),
  name: z.string().optional().describe("duplicate: the copy's name"),
  scope: z.string().optional().describe("scope, publish, moves: where the flow applies, once it has a published version: a ticket, an epic or a milestone by its ref, `kind:<task type>`, `workspace`, or `none`"),
  moves: z.array(z.object({
    ref: z.string().describe("The ticket"),
    stage: z.string().optional().describe("The id of the stage it goes to, when the version has none of its own"),
    stateVersion: z.number({ required_error: "say where you read the ticket: its stateVersion in `moves` or on the ticket, 0 on no flow" }).int().nonnegative().describe("The ticket's stateVersion as you read it, in `moves` or on the ticket; 0 on no flow. A ticket that moved since is refused"),
  }).strict()).optional().describe("publish, move: the tickets to move to the version, all of them or none"),
  tickets: z.array(z.string()).optional().describe("test: the finished tickets to test, by ref. Default: the ones finished on this flow since `since`"),
  since: z.string().optional().describe("test: how far back to take finished tickets from, a number of days (30d, the default) or a date"),
  replace: z.boolean().optional().describe("restore, adopt: replace the draft that is there. scope, publish: take the place of the flow that is there"),
});
type Command = z.infer<typeof flowCommandSchema>;

/** Who asks. A surface passes `person` only for a person's own decision, never for an agent's. */
export interface FlowActor {
  readonly actor: string;
  readonly person?: PersonDecision | null;
}

export function readFlows(store: WorkspaceStore, input: unknown) {
  const command = commandIn(input, FLOW_READ_ACTIONS);
  return store.readScope(() => {
    switch (command.action) {
      case "list": return { flows: flowSummaries(store, command.all === true) };
      case "resolve": return resolved(store, needed(command, "ref"));
      case "show": return detail(store, find(store, needed(command, "flow")));
      case "versions": return versionList(store, find(store, needed(command, "flow")));
      case "version": return oneVersion(store, find(store, needed(command, "flow")), needed(command, "version"));
      case "test": return test(store, command);
      case "moves": return moves(store, find(store, needed(command, "flow")), command);
      default: return compare(store, find(store, needed(command, "flow")), command.from ?? "current", command.to ?? "draft");
    }
  });
}

export function writeFlows(store: WorkspaceStore, input: { readonly action: "move" } & Record<string, unknown>, by: FlowActor): { moved: MovedTicket[] };
export function writeFlows(store: WorkspaceStore, input: unknown, by: FlowActor): ReturnType<typeof writeFlow>;
export function writeFlows(store: WorkspaceStore, input: unknown, by: FlowActor) {
  const command = commandIn(input, FLOW_WRITE_ACTIONS);
  const { action } = command;
  // Before anything is judged, so an agent learns who decides and not what to send.
  if (action in PERSON_ACTIONS) assertPerson(store, action as PersonAction, by);
  else assertAgentsWrite(store, by);
  return store.journaled(() => (action === "move" ? { moved: move(store, command, by) } : writeFlow(store, command, by)));
}

function writeFlow(store: WorkspaceStore, command: Command, by: FlowActor) {
  const flow = find(store, needed(command, "flow"));
  if (command.action === "duplicate") return duplicate(store, flow, command, by);
  assertEditable(store, flow);
  switch (command.action) {
    case "draft": return saveDraft(store, flow, command, by);
    case "discard": return discardDraft(store, flow, command, by);
    case "restore": return restore(store, flow, command, by);
    case "propose": return propose(store, flow, command, by);
    case "adopt": return adopt(store, flow, command, by);
    case "dismiss": return dismiss(store, flow, command, by);
    case "publish": return sayingWhatChanged(store, () => publish(store, flow, command, by));
    case "scope": return sayingWhatChanged(store, () => scope(store, flow, command, by));
    default: return sayingWhatChanged(store, () => remove(store, flow, command, by));
  }
}

function commandIn(input: unknown, actions: readonly string[]): Command {
  const parsed = flowCommandSchema.strict().safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new StapleError("validation", `${issue.path.join(".") || "The command"}: ${issue.message}`);
  }
  if (!actions.includes(parsed.data.action)) throw new StapleError("validation", `"${parsed.data.action}" is not one of ${actions.join(", ")}.`);
  return parsed.data;
}

function needed(command: Command, field: "flow" | "ref" | "version" | "stored" | "baseRevision" | "proposal" | "note" | "scope"): string {
  const value = command[field];
  if (value?.trim()) return value;
  const why = field === "baseRevision" ? " Read the flow first and pass the revision it answers." : field === "note" ? " Say what changed, or why." : "";
  throw new StapleError("validation", `${command.action} needs ${field}.${why}`, { field });
}

// ------------------------------------------------------------------------- reads

type Proposal = WithId<FlowPayload<"flowProposal">>;
/** A flow row, or Staple's own in the same shape. */
type Held = Omit<FlowPayload<"flow">, "createdAt" | "updatedAt"> & { readonly id: string; readonly name: string | null; readonly createdAt: string | null; readonly updatedAt: string | null };

const BUILT_IN: Held = {
  id: STAPLE_DEFAULT_FLOW_ID, name: BUILT_IN_FLOW.name, scope: null, draft: null, headVersionId: BUILT_IN_FLOW.versionId,
  protected: true, settings: null, retiredAt: null, createdBy: "staple", createdAt: null, updatedAt: null,
};


export type FlowPlace =
  | { readonly kind: "issue"; readonly id: string; readonly ref: string; readonly title: string; readonly issueKind: string }
  | { readonly kind: "kind"; readonly id: string }
  | { readonly kind: "workspace" };

/** One time a version was put in effect. */
interface Publication {
  readonly author: string;
  readonly note: string | null;
  /** Null for Staple's own, which a release changes. */
  readonly publishedAt: string | null;
}

/** A version, with who last put it in effect, when and why. */
export interface FlowVersionInfo extends Publication, Pick<FlowVersion, "versionId" | "number"> {
  /** The one tickets are given. */
  readonly current: boolean;
  /** Every time it was put in effect, newest first: a flow taken back to it has more than one. */
  readonly publications: readonly Publication[];
}

export interface FlowSummary {
  readonly id: string;
  readonly name: string | null;
  readonly builtIn: boolean;
  /** It takes no draft, no version and no removal. A copy of it does. */
  readonly protected: boolean;
  /** Removed, or the ticket it was set on is gone or voided. Its versions stay, for the tickets pinned to them. */
  readonly retired: boolean;
  /** Where it is set. Tickets are given it there once it has a published version. */
  readonly appliesTo: readonly FlowPlace[];
  /** Names the draft and the published version as they stand: the `baseRevision` of the next write. */
  readonly revision: string;
  readonly published: FlowVersionInfo | null;
  /** `person`: a person saved it, so no agent writes over it. */
  readonly draft: { readonly name: string | null; readonly author: string; readonly person: boolean; readonly savedAt: string; readonly baseVersionId: string | null; readonly stale: boolean } | null;
  readonly waitingProposals: number;
  readonly createdBy: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

/** Staple's own first, then the workspace's, oldest first. */
function flowSummaries(store: WorkspaceStore, removed = false): FlowSummary[] {
  return [BUILT_IN, ...listFlows(store.db)]
    .map((flow) => summary(store, flow))
    .filter((flow) => removed || !flow.retired);
}

function summary(store: WorkspaceStore, flow: Held): FlowSummary {
  const { draft } = flow;
  return {
    id: flow.id, name: flow.name, builtIn: flow === BUILT_IN, protected: flow.protected,
    retired: isRetired(store.db, flow),
    appliesTo: placesOf(store, flow),
    revision: revisionOf(flow),
    published: versionList(store, flow).versions.find((held) => held.current) ?? null,
    draft: draft && { name: flowNameIn(draft.stored), author: draft.author, person: draft.person, savedAt: draft.savedAt, baseVersionId: draft.baseVersionId, stale: draft.baseVersionId !== flow.headVersionId },
    waitingProposals: waiting(store, flow).length,
    createdBy: flow.createdBy, createdAt: flow.createdAt, updatedAt: flow.updatedAt,
  };
}

/** One flow, whole: its published text, its draft and every proposal. */
export type FlowDetail = ReturnType<typeof detail>;
function detail(store: WorkspaceStore, flow: Held) {
  const { draft, ...head } = summary(store, flow);
  return {
    ...head,
    stored: storedOf(store, flow, flow.headVersionId),
    draft: flow.draft && { ...draft!, stored: flow.draft.stored, problems: problemsIn(store, flow.draft.stored) },
    proposals: flowProposals(store.db, flow.id).map((proposal) => proposalView(store, flow, proposal)),
  };
}

function proposalView(store: WorkspaceStore, flow: Held, proposal: Proposal) {
  const { flowId: _, ...rest } = proposal;
  return {
    ...rest,
    /** Another version was published since. A person adopts it into a draft before publishing it. */
    stale: proposal.decision === null && proposal.baseVersionId !== flow.headVersionId,
    problems: proposal.decision === null ? problemsIn(store, proposal.stored) : [],
  };
}

const waiting = (store: WorkspaceStore, flow: Held): Proposal[] => flowProposals(store.db, flow.id).filter((proposal) => proposal.decision === null);

function versionsOf(store: WorkspaceStore, flow: Held): Array<FlowVersionInfo & { readonly stored: string }> {
  if (flow === BUILT_IN) {
    const { versionId, number, stored } = BUILT_IN_FLOW;
    const release = { author: "staple", note: "Changes only with a Staple release.", publishedAt: null };
    return [{ versionId, number, stored, ...release, current: true, publications: [release] }];
  }
  const all = flowPublications(store.db, flow.id);
  return flowVersions(store.db, flow.id).map(({ versionId, number, stored, ...first }) => {
    const own = all.filter((each) => each.versionId === versionId);
    // The version's row says who published it first, as its first publication does.
    const publications = (own.length ? own : [first]).map(({ author, note, publishedAt }) => ({ author, note, publishedAt }));
    return { versionId, number, stored, ...publications[0]!, current: versionId === flow.headVersionId, publications };
  });
}

const storedOf = (store: WorkspaceStore, flow: Held, versionId: string | null): string | null =>
  versionsOf(store, flow).find((held) => held.versionId === versionId)?.stored ?? null;

function versionList(store: WorkspaceStore, flow: Held): { flow: string; versions: FlowVersionInfo[] } {
  return { flow: flow.id, versions: versionsOf(store, flow).map(({ stored: _, ...held }) => held) };
}

function oneVersion(store: WorkspaceStore, flow: Held, named: string) {
  const held = versionsOf(store, flow);
  const token = named.trim().toLowerCase();
  const number = /^v?(\d+)$/.exec(token)?.[1];
  const matches = held.filter((each) => token === "current" ? each.current : number ? each.number === Number(number) : each.versionId.startsWith(token) && token.length > "fv_".length);
  if (matches.length === 1) return { flow: flow.id, ...matches[0]! };
  throw new StapleError("not_found", matches.length ? `"${named}" starts the id of ${matches.length} versions of ${titleOf(flow)}. Give more of it.` : `${titleOf(flow)} has no version "${named}".`, { flowId: flow.id });
}

/** Two texts of a flow, on indented lines for a line diff. */
function compare(store: WorkspaceStore, flow: Held, from: string, to: string) {
  const side = (named: string) => {
    const token = named.trim().toLowerCase();
    if (token === "draft") {
      if (!flow.draft) throw new StapleError("not_found", `${titleOf(flow)} has no draft.`, { flowId: flow.id });
      return { label: "draft", stored: flow.draft.stored };
    }
    const proposal = proposalNamed(store, flow, token);
    if (proposal) return { label: `proposal ${proposal.id.slice(0, 8)}`, stored: proposal.stored };
    const { number, stored } = oneVersion(store, flow, token);
    return { label: `v${number}`, stored };
  };
  const read = (named: string) => {
    const { label, stored } = side(named);
    return { label, versionId: flowVersionId(stored), text: `${indentedJson(stored.trim())}\n` };
  };
  return { flow: flow.id, name: flow.name, from: read(from), to: read(to) };
}

/** What a ticket on a flow answers: where it is, how it got there, and the flow as it is pinned. */
export interface TicketFlowResolution extends Pick<TicketFlowRead, "flowChanged" | "flowMoved" | "floorChanged"> {
  readonly ref: string;
  readonly flow: Omit<TicketFlowRead["flow"], "shadowed"> & Pick<TicketFlowRead, "stored">;
  readonly shadowed: TicketFlowRead["flow"]["shadowed"];
  readonly ignored: readonly IgnoredFlow[];
  readonly history: ReturnType<typeof stageHistory>;
}

function resolved(store: WorkspaceStore, ref: string): (FlowResolution & { readonly ref: string }) | TicketFlowResolution {
  const issue = store.getIssue(ref);
  const follows = resolveFlow(store, issue.id);
  const read = readTicketFlow(store, flowRow(store.db, issue.id));
  if (!read) return { ref: issue.identifier, ...follows };
  const { flow: { shadowed, ...flow }, stored, ...notices } = read;
  return { ref: issue.identifier, flow: { ...flow, stored }, shadowed, ignored: follows.ignored, ...notices, history: stageHistory(store.db, issue.id) };
}

/** What publishing the draft or a proposal could move, or the published version when there is neither: each ticket, and the stage it would keep. */
function moves(store: WorkspaceStore, flow: Held, command: Command): { flow: string; revision: string; versionId: string; stages: Array<{ id: string; name: string }>; tickets: MovableTicket[] } {
  assertEditable(store, flow);
  const stored = (command.proposal === undefined ? flow.draft : findProposal(store, flow, command.proposal))?.stored ?? storedOf(store, flow, flow.headVersionId);
  if (stored === null) throw new StapleError("validation", `${titleOf(flow)} has nothing a ticket could move to.`, { flowId: flow.id });
  const versionId = flowVersionId(stored);
  const version = { flowId: flow.id, name: flowNameIn(stored), versionId, number: 0, stored };
  return { flow: flow.id, revision: revisionOf(flow), versionId, ...movableTickets(store, { flow: version, ...(command.scope === undefined ? {} : { target: targetIn(store, command.scope) }) }) };
}

/** What the draft would have done with finished tickets. It writes nothing to the workspace (`flow-test.ts`). */
function test(store: WorkspaceStore, command: Command): FlowTest {
  const { result, stored } = readingOnly(store, (reading) => {
    const flow = find(reading, needed(command, "flow"));
    return { result: testDraft(reading, flow, revisionOf(flow), command), stored: flow.draft!.stored };
  });
  keepTest(store, result, stored);
  return result;
}

// ----------------------------------------------------------------------- finding

function find(store: WorkspaceStore, named: string): Held {
  const token = named.trim().toLowerCase();
  if (isStaplesName(token)) return BUILT_IN;
  const flows = listFlows(store.db);
  const exact = flows.find((flow) => flow.id === token);
  if (exact) return exact;
  const called = flows.filter((flow) => !isRetired(store.db, flow) && flow.name?.trim().toLowerCase() === token);
  const matches = called.length ? called : flows.filter((flow) => token.length >= 8 && flow.id.startsWith(token));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) throw new StapleError("not_found", `No flow "${named}". \`staple flow list\` prints the flows.`, { flow: named });
  throw new StapleError("validation", `${matches.length} flows match "${named}". Name one by its id: ${matches.map((flow) => flow.id).join(", ")}.`, { flows: matches.map((flow) => flow.id) });
}

function findProposal(store: WorkspaceStore, flow: Held, named: string): Proposal {
  const proposal = proposalNamed(store, flow, named.trim().toLowerCase());
  if (!proposal) throw new StapleError("not_found", `${titleOf(flow)} has no proposal "${named}".`, { flowId: flow.id });
  const { id, decision } = proposal;
  if (decision) throw new StapleError("conflict", `${decision.by} already ${decision.state} that proposal.`, { proposal: id, decision });
  return proposal;
}

/** The proposal with this id, or the only one whose id starts so. */
function proposalNamed(store: WorkspaceStore, flow: Held, token: string): Proposal | undefined {
  const [proposal, other] = flowProposals(store.db, flow.id).filter((each) => each.id === token || (token.length >= 8 && each.id.startsWith(token)));
  if (other) throw new StapleError("validation", `"${token}" starts the id of more than one proposal. Give more of it.`, { flowId: flow.id });
  return proposal;
}

const titleOf = (flow: Held): string => flow.name ?? `The flow ${flow.id.slice(0, 8)}`;

/** The draft and the head as they stand. Equal texts are one revision: there is nothing to lose between them. */
function revisionOf({ headVersionId, draft }: Held): string {
  const state = JSON.stringify([headVersionId, draft && [flowVersionId(draft.stored), draft.baseVersionId]]);
  return `fr_${createHash("sha256").update(state).digest("hex").slice(0, 16)}`;
}

// --------------------------------------------------------------------- refusals

function assertPerson(store: WorkspaceStore, action: PersonAction, { person }: FlowActor): void {
  if (person) return;
  const enable = `staple flow ${action} ${action === "move" ? "<ref> --to-version <version>" : "<flow>"} … --ws ${store.slug} --person`;
  throw new StapleError("validation", `Only a person can ${PERSON_ACTIONS[action]}, with \`${enable}\`. An agent can propose a version with \`staple flow propose\`.`, { action, enable });
}

function assertAgentsWrite(store: WorkspaceStore, { person }: FlowActor): void {
  if (person || store.getSetting(FLOWS_AGENT_PROPOSALS) === true) return;
  throw new StapleError("validation", `Agents write no drafts and no proposals in this workspace: a person turned ${FLOWS_AGENT_PROPOSALS} off.`, { setting: FLOWS_AGENT_PROPOSALS });
}

function assertPublisher(store: WorkspaceStore, { actor }: FlowActor): void {
  const names = store.getSetting(FLOWS_PUBLISHERS) as readonly string[];
  const plain = (name: string) => name.trim().toLowerCase();
  if (names.length === 0 || names.some((name) => plain(name) === plain(actor))) return;
  throw new StapleError("validation", `${actor} may not publish in this workspace. ${FLOWS_PUBLISHERS} names ${names.join(", ")}.`, { setting: FLOWS_PUBLISHERS, publishers: names });
}

function assertEditable(store: WorkspaceStore, flow: Held): void {
  if (flow.protected) {
    throw new StapleError("validation", `${titleOf(flow)} is protected${flow === BUILT_IN ? ": it changes only with a Staple release" : ""}. Duplicate it, and edit the copy: \`staple flow duplicate ${flow.id}\`.`, { flowId: flow.id, protected: true });
  }
  if (isRetired(store.db, flow)) throw new StapleError("validation", `${titleOf(flow)} ${flow.retiredAt === null ? "went with the ticket it was set on" : "was removed"}. Duplicate it to use it again: \`staple flow duplicate ${flow.id}\`.`, { flowId: flow.id });
}

function assertRevision(flow: Held, command: Command): void {
  const base = needed(command, "baseRevision");
  const revision = revisionOf(flow);
  if (base === revision) return;
  throw new StapleError("revision_conflict", `${titleOf(flow)} changed since you read it: it is at ${revision}, not ${base}. Read it again and make your change on what is there.`, {
    flowId: flow.id, revision, headVersionId: flow.headVersionId, draft: flow.draft && { author: flow.draft.author, savedAt: flow.draft.savedAt },
  });
}

/**
 * An agent never writes over a draft a person saved, or another agent's, even one it has read. The
 * name it acts under does not make it that person.
 */
function assertOwnDraft({ draft, ...flow }: Held, { actor, person }: FlowActor): void {
  if (person || !draft || (!draft.person && draft.author === actor)) return;
  throw new StapleError("conflict", `${draft.author} has a draft of ${flow.name ?? "this flow"}. Propose a version beside it: \`staple flow propose\`.`, { flowId: flow.id, author: draft.author, savedAt: draft.savedAt });
}

function assertMayReplace({ draft, id: flowId }: Held, { replace }: Command): void {
  if (!draft || replace) return;
  throw new StapleError("conflict", `This replaces the draft ${draft.author} saved ${draft.savedAt}. Pass replace to go on.`, { flowId, author: draft.author, savedAt: draft.savedAt, confirm: "replace" });
}

// --------------------------------------------------------------- the stored form

function parsed(stored: string): Flow {
  try {
    return parseFlow(stored);
  } catch (error) {
    if (error instanceof FlowFormatError) throw new StapleError("validation", error.message, { field: "stored" });
    throw error;
  }
}

const NOT_LEGACY = "Only Staple's default flow describes work without a flow. Leave `executes` out.";

/** Half of what one synced operation may carry (`JOURNAL_MAX_OP_BYTES`): the text travels as a JSON string, its quotes escaped. */
const STORED_MAX_BYTES = 256 * 1024;

/** A text somebody wrote, as it is stored. */
function canonical(store: WorkspaceStore, stored: string): string {
  const flow = parsed(stored);
  if (flow.executes) throw new StapleError("validation", NOT_LEGACY, { field: "stored" });
  return textOf(store, flow);
}

/** The one way a new text gets in: under a name that finds it again, at a size that can be sent. */
function textOf(store: WorkspaceStore, flow: Flow): string {
  const problem = flowNameProblem(flow.name, store.prefix);
  if (problem) throw new StapleError("validation", problem, { field: "name" });
  const text = serializeFlow(flow);
  if (Buffer.byteLength(text) > STORED_MAX_BYTES) throw new StapleError("validation", `A flow is at most ${STORED_MAX_BYTES} bytes.`, { field: "stored" });
  return text;
}

function problemsIn(store: WorkspaceStore, stored: string): FlowProblem[] {
  let flow: Flow;
  try {
    flow = parseFlow(stored);
  } catch (error) {
    if (error instanceof FlowFormatError) return [{ message: error.message }];
    throw error;
  }
  // The validator allows it on a text that is Staple's own, which no flow here is.
  if (flow.executes) return [{ field: "executes", message: NOT_LEGACY }];
  return validateFlow(flow, flowContext(store));
}

function stageIdsIn(stored: string): string[] {
  try {
    return parseFlow(stored).stages.map(({ id }) => id).filter(Boolean);
  } catch (error) {
    if (error instanceof FlowFormatError) return [];
    throw error;
  }
}

/**
 * A stage that was removed does not come back as another one under its old id: the tickets still at it on
 * an older version would be moved to the new one as if it were the same. `carried` are the versions the text
 * takes its stages from, the one in effect aside. A text begun before the first version takes from none.
 */
function assertNoStageReused(store: WorkspaceStore, flow: Held, stored: string, baseVersionId: string | null, ...carried: Array<string | undefined>): void {
  if (baseVersionId === null) return;
  const versions = versionsOf(store, flow).map(({ versionId, number, current, stored: text }) => ({ versionId, number, kept: current || versionId === baseVersionId || carried.includes(versionId), ids: stageIdsIn(text) }));
  const kept = new Set(versions.filter((version) => version.kept).flatMap(({ ids }) => ids));
  for (const { id, name } of parsed(stored).stages) {
    const last = kept.has(id) ? undefined : versions.filter(({ ids }) => ids.includes(id)).sort((a, b) => b.number - a.number)[0];
    if (last) {
      throw new StapleError("validation", `The stage "${name}" has the id "${id}", which a stage of v${last.number} had before it was removed. Give it a new id: a ticket still at the old one would be moved to it as if they were the same.`, {
        flowId: flow.id, stage: id, versionId: last.versionId, field: "stored",
      });
    }
  }
}

// ------------------------------------------------------------------------ writes

function written(store: WorkspaceStore, action: Command["action"], flowId: string, by: FlowActor, more: Record<string, unknown> = {}) {
  const flow = summary(store, readFlow(store.db, flowId)!);
  insertEvent(store.db, { kind: "flow_changed", actor: by.actor, payload: { action, flowId, name: flow.name, ...more } });
  return { flow, ...more };
}

const draftOf = (store: WorkspaceStore, stored: string, baseVersionId: string | null, { actor, person }: FlowActor, restored?: string) =>
  ({ stored, baseVersionId, author: actor, person: !!person, savedAt: store.journal.mutationAt(), ...(restored === undefined ? {} : { restored }) });

/**
 * Saved with whatever problems it has: only publishing refuses them. Its base is the head the writer read,
 * unless they say their text was made from another: then it stays older than the version in effect.
 */
function saveDraft(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  const stored = canonical(store, needed(command, "stored"));
  assertRevision(flow, command);
  assertOwnDraft(flow, by);
  const base = command.baseVersion === undefined ? flow.headVersionId : command.baseVersion.trim().toLowerCase() === "none" ? null : oneVersion(store, flow, command.baseVersion).versionId;
  // What a person restored into the draft is still there to be changed.
  const restored = flow.draft?.restored;
  assertNoStageReused(store, flow, stored, base, restored);
  updateFlow(store, flow.id, { draft: draftOf(store, stored, base, by, restored) }, by.actor);
  return { ...written(store, "draft", flow.id, by), problems: problemsIn(store, stored) };
}

function discardDraft(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  assertRevision(flow, command);
  assertOwnDraft(flow, by);
  if (!flow.draft) throw new StapleError("validation", `${titleOf(flow)} has no draft to discard.`, { flowId: flow.id });
  updateFlow(store, flow.id, { draft: null }, by.actor);
  return written(store, "discard", flow.id, by);
}

/** An older version's text, byte for byte, as the draft. Tickets keep the published version until it is published. */
function restore(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  const { stored, versionId, number } = oneVersion(store, flow, needed(command, "version"));
  assertRevision(flow, command);
  assertMayReplace(flow, command);
  updateFlow(store, flow.id, { draft: draftOf(store, stored, flow.headVersionId, by, versionId) }, by.actor);
  return { ...written(store, "restore", flow.id, by, { version: { versionId, number } }), problems: problemsIn(store, stored) };
}

/** A new flow, as a draft. It applies nowhere until it is published. */
function duplicate(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  if (command.scope !== undefined) throw new StapleError("validation", "A copy applies nowhere until it is published. Say where as you publish it.", { field: "scope" });
  const source = command.version !== undefined ? oneVersion(store, flow, command.version).stored : storedOf(store, flow, flow.headVersionId) ?? flow.draft?.stored;
  if (source === undefined) throw new StapleError("validation", `${titleOf(flow)} has nothing to copy.`, { flowId: flow.id });
  const { executes, ...original } = parsed(source);
  if (original.raw !== undefined) throw new StapleError("validation", `A newer Staple wrote ${titleOf(flow)}. Update this one to copy it.`, { flowId: flow.id });
  const copy: Flow = { ...startedWith(store, original, executes !== undefined, by), name: command.name?.trim() || `${original.name} copy` };
  const stored = textOf(store, copy);
  const { id } = createFlow(store, { draft: draftOf(store, stored, null, by) }, by.actor);
  return { ...written(store, "duplicate", id, by, { from: flow.id }), problems: problemsIn(store, stored) };
}

/**
 * What a copy starts with. Staple's own flow describes work nothing runs, so a copy of it takes the
 * workspace's settings for a new flow, and the person who made it is who waits at its round cap when
 * nobody else is named. Where they do not say who may review, a new session does; the gate that judges
 * it comes along, unless anyone may. A copy of any other flow keeps what that one says.
 */
function startedWith(store: WorkspaceStore, flow: Flow, staples: boolean, { actor, person }: FlowActor): Flow {
  const { independence = REVIEWER_INDEPENDENCE.default as string, ...settings } = store.getSetting(FLOWS_DEFAULTS_FOR_NEW) as NewFlowDefaults;
  const owner = settings.escalationOwner?.trim() || (person && staples ? actor : "");
  if (!staples) return flow.fields.escalationOwner || !owner ? flow : { ...flow, fields: { ...flow.fields, escalationOwner: owner } };
  const reviewer = (item: ListItem): ListItem => ({ ...item, fields: { ...item.fields, independence } });
  const judged = (gates: readonly GateBlock[]): readonly GateBlock[] =>
    (independence === "none" || gates.some(({ kind }) => kind === "independent-review") ? gates : [...gates, { kind: "independent-review", fields: {} }]);
  return {
    ...flow, fields: { ...flow.fields, ...settings, ...(owner ? { escalationOwner: owner } : {}) },
    stages: flow.stages.map((stage) => (!stage.unknown && Array.isArray(stage.fields.reviewers)
      ? { ...stage, fields: { ...stage.fields, reviewers: (stage.fields.reviewers as readonly ListItem[]).map(reviewer) }, gates: judged(stage.gates) } : stage)),
  };
}

function propose(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  const stored = canonical(store, needed(command, "stored"));
  const note = noteIn(command);
  const baseVersionId = command.baseVersion === undefined ? flow.headVersionId : oneVersion(store, flow, command.baseVersion).versionId;
  assertNoStageReused(store, flow, stored, baseVersionId);
  if (baseVersionId === flowVersionId(stored)) throw new StapleError("validation", "The proposal says what its base version already says.", { field: "stored" });
  const proposal = addFlowProposal(store, { flowId: flow.id, baseVersionId, stored, note }, by.actor);
  return { ...written(store, "propose", flow.id, by, { proposalId: proposal.id, note }), proposal: proposalView(store, flow, proposal) };
}

/** A proposal's text as the draft, on the version in effect now: how a stale one is brought up to date. */
function adopt(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  const proposal = findProposal(store, flow, needed(command, "proposal"));
  assertRevision(flow, command);
  assertMayReplace(flow, command);
  assertNoStageReused(store, flow, proposal.stored, flow.headVersionId);
  updateFlow(store, flow.id, { draft: draftOf(store, proposal.stored, flow.headVersionId, by) }, by.actor);
  decideFlowProposal(store, proposal.id, "adopted", null, by.actor);
  return { ...written(store, "adopt", flow.id, by, { proposalId: proposal.id }), problems: problemsIn(store, proposal.stored) };
}

function dismiss(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  const proposal = findProposal(store, flow, needed(command, "proposal"));
  const note = command.note?.trim() ? noteIn(command) : null;
  decideFlowProposal(store, proposal.id, "dismissed", note, by.actor);
  return written(store, "dismiss", flow.id, by, { proposalId: proposal.id, note });
}

/**
 * The draft, or a proposal as it stands, becomes the version tickets are given. It must have been
 * made from the version in effect: one made from an older version would undo what came between.
 */
function publish(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  assertPublisher(store, by);
  const note = noteIn(command);
  assertRevision(flow, command);
  const proposal = command.proposal === undefined ? null : findProposal(store, flow, command.proposal);
  const next = proposal ?? flow.draft;
  if (!next) throw new StapleError("validation", `${titleOf(flow)} has no draft to publish.`, { flowId: flow.id });
  if (next.baseVersionId !== flow.headVersionId) {
    throw new StapleError("revision_conflict", `A newer version of ${titleOf(flow)} was published since this ${proposal ? "was proposed. Adopt it into a draft" : "draft was begun. Take in what that version changed, save the draft again"} and publish that.`, {
      flowId: flow.id, baseVersionId: next.baseVersionId, headVersionId: flow.headVersionId, revision: revisionOf(flow),
    });
  }
  if (flowVersionId(next.stored) === flow.headVersionId) throw new StapleError("validation", "This says what the published version already says.", { flowId: flow.id });
  // A draft can come from another device, so what its save refuses is refused here too.
  assertNoStageReused(store, flow, next.stored, next.baseVersionId, proposal ? undefined : flow.draft?.restored);
  const problems = problemsIn(store, next.stored);
  if (problems.length) throw new StapleError("validation", `Not published: ${problems.map((problem) => problem.message).join(" ")}`, { flowId: flow.id, problems });

  const { versionId } = addFlowVersion(store, { flowId: flow.id, stored: next.stored, note }, by.actor);
  addFlowPublication(store, { flowId: flow.id, versionId, note }, by.actor);
  updateFlow(store, flow.id, { headVersionId: versionId, ...(proposal ? {} : { draft: null }) }, by.actor);
  if (proposal) decideFlowProposal(store, proposal.id, "published", null, by.actor);
  if (command.scope !== undefined) place(store, flow, command.scope, command, by);
  const { number } = flowVersions(store.db, flow.id).find((held) => held.versionId === versionId)!;
  const target = { flowId: flow.id, name: flowNameIn(next.stored), versionId, number, stored: next.stored };
  const moved = (command.moves ?? []).map((request) => moveTicket(store, request, target, by.actor));
  return { ...written(store, "publish", flow.id, by, { version: { versionId, number }, note, ...(proposal ? { proposalId: proposal.id } : {}) }), ...(moved.length ? { moved } : {}) };
}

/** Each ticket goes to a version of the flow it is on, or of the one it would follow now. */
function move(store: WorkspaceStore, command: Command, by: FlowActor): MovedTicket[] {
  const named = needed(command, "version");
  if (!command.moves?.length) throw new StapleError("validation", "move needs moves: the tickets to move.", { field: "moves" });
  const flow = command.flow === undefined ? null : find(store, command.flow);
  if (flow) assertEditable(store, flow);
  return command.moves.map((request) => moveTicket(store, request, versionToMoveTo(store, request, named, flow), by.actor));
}

/** A version of `only`, or else of the flow that applies to the ticket now before the one it is on. */
function versionToMoveTo(store: WorkspaceStore, { ref }: MoveRequest, named: string, only: Held | null): PublishedFlow {
  const issue = store.writeTarget(ref);
  const at = ticketFlowState(store.db, issue.id)!;
  const flows: Held[] = only ? [only] : [...new Set([resolveFlow(store, issue.id).flow?.flowId, at.flowId])].flatMap((id) => (id ? readFlow(store.db, id) ?? [] : [])).filter((flow) => !isRetired(store.db, flow));
  for (const flow of flows) {
    let version: ReturnType<typeof oneVersion>;
    try {
      version = oneVersion(store, flow, named);
    } catch (error) {
      if (error instanceof StapleError && flow !== flows.at(-1)) continue;
      throw error;
    }
    const pinned = flow.id === at.flowId ? versionsOf(store, flow).find((held) => held.versionId === at.flowVersionId) : undefined;
    if (!version.current && !(pinned && version.number > pinned.number)) {
      throw new StapleError("validation", `${titleOf(flow)} v${version.number} is ${version.versionId === pinned?.versionId ? `the version ${issue.identifier} is on` : "an older version"}. A ticket moves to a newer one.${flows.length > 1 ? ` ${issue.identifier} is on one flow and another applies to it: name the one you mean with --flow.` : ""}`, { ref: issue.identifier, versionId: version.versionId });
    }
    return { flowId: flow.id, name: flowNameIn(version.stored), versionId: version.versionId, number: version.number, stored: version.stored };
  }
  throw new StapleError("validation", `${issue.identifier} follows no flow of this workspace, so there is no version to move it to.`, { ref: issue.identifier });
}

/** The tickets on a flow that `write` brought under another one. They stay on theirs, and the answer names them. */
function sayingWhatChanged<T extends object>(store: WorkspaceStore, write: () => T): T & { flowChanged?: FlowChangedTicket[]; flowChangedTotal?: number } {
  const changed = watchFlows(store, store.db.prepare("SELECT * FROM issues WHERE flow_id IS NOT NULL ORDER BY created_at, rowid").all() as unknown as FlowRow[]);
  const answer = write();
  const { tickets, total } = changed();
  return { ...answer, ...(total ? { flowChanged: tickets, flowChangedTotal: total } : {}) };
}

function scope(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  place(store, flow, needed(command, "scope"), command, by);
  return written(store, "scope", flow.id, by, { scope: command.scope });
}

/**
 * Nothing follows it from here, and no write reaches it. Its versions stay, for the tickets pinned to them.
 * No proposal is left waiting on a flow that is gone: each is turned down, saying why.
 */
function remove(store: WorkspaceStore, flow: Held, command: Command, by: FlowActor) {
  if (command.baseRevision !== undefined) assertRevision(flow, command);
  const note = command.note?.trim() ? noteIn(command) : "The flow was removed.";
  for (const { id } of waiting(store, flow)) decideFlowProposal(store, id, "dismissed", note, by.actor);
  place(store, flow, "none", {}, by);
  updateFlow(store, flow.id, { retiredAt: store.journal.mutationAt() }, by.actor);
  return written(store, "remove", flow.id, by);
}

function noteIn(command: Command): string {
  const note = needed(command, "note").trim();
  if (note.length > NOTE_MAX) throw new StapleError("validation", `A note is at most ${NOTE_MAX} characters.`, { field: "note" });
  return note;
}
const NOTE_MAX = 4_000;

// ------------------------------------------------------------- where it applies

/**
 * An issue's flow is the flow's own `scope`. A task type's and the workspace's are the settings that
 * point to it, so one flow can serve several types.
 */
function placesOf(store: WorkspaceStore, flow: Held): FlowPlace[] {
  if (isRetired(store.db, flow)) return [];
  const { workspace, byKind } = flowPointers(store);
  const issue = flow.scope?.kind === "issue" ? store.issuesById([flow.scope.id]).get(flow.scope.id) : undefined;
  return [
    ...(issue ? [{ kind: "issue" as const, id: issue.id, ref: issue.identifier, title: issue.title, issueKind: issue.kind }] : []),
    ...Object.keys(byKind).filter((kind) => byKind[kind] === flow.id).map((kind) => ({ kind: "kind" as const, id: kind })),
    ...(workspace === flow.id ? [{ kind: "workspace" as const }] : []),
  ];
}

function targetIn(store: WorkspaceStore, named: string): FlowTarget {
  const token = named.trim();
  if (token.toLowerCase() === "none") return null;
  if (token.toLowerCase() === "workspace") return { kind: "workspace" };
  if (token.toLowerCase().startsWith("kind:")) {
    const id = token.slice("kind:".length).trim();
    assertKindFollows(store, id);
    return { kind: "kind", id };
  }
  const issue = store.writeTarget(token);
  if (issue.kind === IDEA_KIND) throw new StapleError("validation", `${issue.title} is an idea, and no ticket follows a flow through one. Set the flow on the epic it becomes.`, { ref: named });
  return { kind: "issue", id: issue.id };
}

/** Make the flow apply at one place and nowhere else. `settings` can point more task types to it. */
function place(store: WorkspaceStore, flow: Held, named: string, { replace }: Pick<Command, "replace">, { actor, person }: FlowActor): void {
  const target = targetIn(store, named);
  if (target) assertFlowToFollow(store.db, flow.id);
  const { workspace, byKind } = flowPointers(store);
  const there = target === null ? [] : listFlows(store.db).filter((other) => other.id !== flow.id && !isRetired(store.db, other) && (
    target.kind === "issue" ? other.scope?.kind === "issue" && other.scope.id === target.id
      : other.id === (target.kind === "kind" ? byKind[target.id] : workspace)));
  if (there.length && !replace) {
    throw new StapleError("conflict", `${there.map(titleOf).join(" and ")} already ${there.length > 1 ? "apply" : "applies"} there. Pass replace to take that place.`, { flows: there.map((other) => other.id), confirm: "replace" });
  }

  if (target?.kind === "issue") for (const { id } of there) updateFlow(store, id, { scope: null }, actor);
  const issue = target?.kind === "issue" ? target : null;
  if (flow.scope?.id !== issue?.id) updateFlow(store, flow.id, { scope: issue }, actor);

  const { byKind: kinds } = pointersAt({ workspace, byKind }, flow.id, target);
  if (JSON.stringify(kinds) !== JSON.stringify(byKind)) writeFlowsByKind(store, kinds, actor, person);
  if (target?.kind === "workspace") store.setSetting(FLOWS_DEFAULT, flow.id, actor, person);
  else if (workspace === flow.id) store.resetSetting(FLOWS_DEFAULT, actor, person);
}
