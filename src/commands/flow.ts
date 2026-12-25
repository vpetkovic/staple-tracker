/**
 * `staple flow`: the flows of a workspace, their drafts, versions and proposals
 * (`core/flow-actions.ts`, which MCP and the web UI call too). An agent reads flows, writes a draft
 * nobody else holds, duplicates and proposes; `--person` records a person's decision under the
 * configured `humanName`, and publishing needs one.
 */
import { parseArgs } from "node:util";
import { createTwoFilesPatch } from "diff";
import { readFlows, writeFlows, type FlowPlace, type FlowSummary } from "../core/flow-actions.js";
import { ticketFlowState } from "../core/flow-records.js";
import type { MoveRequest, MovedTicket } from "../core/flow-moves.js";
import type { ReplayResult } from "../core/flow-replay.js";
import { TESTED_MAX, type FlowTest } from "../core/flow-test.js";
import type { FlowSource } from "../core/flow-resolution.js";
import type { Flow } from "../core/flows/model.js";
import { parseFlow } from "../core/flows/stored-form.js";
import { outcomeName, type FlowProblem } from "../core/flows/validate.js";
import { readInputFile } from "../core/input-file.js";
import { checkStageGates, type StageEvaluation } from "../core/stage-gates.js";
import { placeWords as stageWords, versionWords, type FlowChanged, type FlowChangedTicket, type TicketFlowRead } from "../core/ticket-flow.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";
import { readStdinToEnd } from "../onboarding/prompts.js";
import { writer } from "./plan.js";

export const FLOW_HELP = `staple flow list [--all]
  Every flow: where it applies, its published version, its draft and the proposals
  waiting on a person. --all adds removed ones.
staple flow show <flow|ticket> [--stored [--draft]]
  A flow and its stages, or the flow a ticket follows, where it comes from, the flows a
  nearer one hides and, once it is claimed, its stage, its round and how it got there.
  --stored prints the stored form, to edit and hand back.
staple flow gates <ticket>
  Each gate of the stage a claimed ticket is in: met, missing or unverifiable, and what
  to do about it. Only met opens a gate.
staple flow record <ticket> <outcome> [-m TEXT]
  What came of the stage a ticket is in: pass, changes, fail or another outcome the stage
  has. Its holder records it, once every gate is met; a refusal says what each one that is
  not still wants. A stage that waits on a person takes --person. staple done and
  staple status are the outcome that leads there, or are refused; with --person they are
  your own decision, past the flow.
staple flow review <ref> --verdict pass|changes --reviewer <id> --findings N [-m TEXT]
staple flow evidence <ref> --command TEXT --exit N --summary TEXT
staple flow finding <ref> --review <id> --n K --disposition D [--ticket REF] [-m TEXT]
  Record what those gates go by. Anyone may, not only the ticket's holder. D: fix-here,
  blocker, follow-up, independent or note-only.
staple flow versions <flow>
staple flow diff <flow> [<from> [<to>]]
  A side is a version (2, v2, fv_…), current, draft or a proposal's id. Default:
  current and draft.
staple flow moves <flow> [--proposal <id>] [--scope W]
  The tickets publishing the draft could move to the new version, and the stage each
  would keep. With no draft, those the published version could take.
staple flow test <flow> [--tickets <ref,ref...>] [--since <30d|date>]
  What the draft would have done with tickets already finished, from what was recorded
  of them: a different route, a refusal, or the same path. What nothing recorded can
  tell is said so, and never passes. Takes the ones finished on the flow in the last 30
  days, 200 at most, and writes nothing.

staple flow duplicate <flow> [--name N] [--version V]
  Copy a flow, Staple's own (staple-default) included, into a draft. It applies
  nowhere until a person publishes it and says where.
staple flow draft <flow> --put <file|-> --base <revision> [--base-version V]
staple flow discard <flow> --base <revision>
  Save the one draft, or drop it. Agents following the flow never see it. --base is the
  revision show printed; a stale one is refused (exit 7) and nothing is overwritten.
  --base-version says which version the text was made from, when that is not the published
  one: such a draft is not published until it is saved again on the version in effect.
  A new stage never has the id of one a version removed: restore brings that one back.
staple flow propose <flow> --put <file|-> -m <why> [--base-version V]
  An agent's way to change a flow: the proposal waits for a person beside any draft.

Only a person (--person, under your humanName):
staple flow publish <flow> --base <revision> -m <what changed> [--proposal <id>]
              [--scope W [--replace]] [--move <ref[@N][=stage]>]...
  --move takes a ticket along, all of them or none: @N is what moves printed for it, and
  a ticket that moved since is refused. Without @N it is taken as it stands now, because
  this one command is preview and confirm at once. =stage names its stage when its own is
  gone.
staple flow restore <flow> <version> --base <revision> [--replace]
staple flow adopt <flow> <proposal> --base <revision> [--replace]
  An older version, or a proposal, becomes the draft. --replace drops the draft there.
staple flow dismiss <flow> <proposal> [-m <why>]
staple flow scope <flow> <ref|kind:TYPE|workspace|none> [--replace]
  Where it applies: a ticket, an epic, a milestone, a task type or the workspace. The
  nearest wins. --replace takes the place of the flow already there.
staple flow remove <flow> [--base <revision>] [-m <why>]
  Its versions stay, for the tickets pinned to them.
staple flow move <ref[@N]> --to-version V [--stage S] [--flow F]
  Put a ticket that is not finished on a newer version. It keeps its stage where the
  version has it. Work begun before a flow applied has none: name one. V is a version of
  the flow that applies to the ticket now, else of the one it is on; --flow says which.

staple flow record <ticket> <outcome> [-m TEXT]
  Pass, or send_back with a note, at a stage that waits on you. send_back --allow-round
  gives a ticket at the cap the round it takes.
staple flow allow-round <ticket> [-m TEXT]
  One more round for a ticket at its flow's cap. One the cap blocked goes on with it.

  --ws W, --db PATH, --json as everywhere. <flow> is an id, the start of one, or a name.`;

const SUBCOMMANDS = ["list", "show", "gates", "versions", "diff", "moves", "test", "duplicate", "draft", "discard", "propose", "publish", "restore", "adopt", "dismiss", "scope", "remove", "move"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];
/** What the second word names, for the ones that take it. */
const SECOND: Partial<Record<Subcommand, "version" | "proposal" | "scope">> = { restore: "version", adopt: "proposal", dismiss: "proposal", scope: "scope" };

export async function runFlowCommand(rest: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" }, ws: { type: "string" }, json: { type: "boolean" }, person: { type: "boolean" }, help: { type: "boolean", short: "h" },
      all: { type: "boolean" }, stored: { type: "boolean" }, draft: { type: "boolean" }, replace: { type: "boolean" },
      put: { type: "string" }, base: { type: "string" }, "base-version": { type: "string" }, note: { type: "string", short: "m" },
      name: { type: "string" }, version: { type: "string" }, proposal: { type: "string" }, scope: { type: "string" },
      move: { type: "string", multiple: true }, "to-version": { type: "string" }, stage: { type: "string" }, flow: { type: "string" },
      tickets: { type: "string", multiple: true }, since: { type: "string" },
    },
  });
  const [sub = "list", named, second, third, extra] = positionals;
  if (values.help || sub === "help") return console.log(FLOW_HELP);
  const command = SUBCOMMANDS.find((name) => name === sub);
  if (!command) throw new StapleError("validation", `Unknown flow subcommand "${sub}". Use: ${SUBCOMMANDS.join(", ")}, record, allow-round, review, evidence, finding (staple flow --help)`);
  const words = command === "list" ? 1 : command === "diff" ? 4 : SECOND[command] ? 3 : 2;
  if (extra !== undefined || positionals.length > words) throw new StapleError("validation", `staple flow ${command} takes fewer words (staple flow --help).`);
  if (command !== "list" && !named) throw new StapleError("validation", command === "move" || command === "gates" ? `staple flow ${command} needs a ticket.` : `staple flow ${command} needs a flow. \`staple flow list\` prints them.`);

  const { store } = resolveWorkspace({ db: values.db, ws: values.ws });
  const out = <T>(result: T, print: (result: T) => void) => (values.json ? console.log(JSON.stringify(result)) : print(result));

  switch (command) {
    case "list": return out(readFlows(store, { action: "list", all: values.all }) as { flows: FlowSummary[] }, ({ flows }) => flows.forEach(printLine));
    case "show": return show();
    case "gates": {
      const { id, identifier } = store.getIssue(named!);
      const evaluation = await checkStageGates(store, id);
      if (!evaluation) throw new StapleError("validation", `${identifier} is on no flow, so nothing holds it to a gate.`, { ref: identifier });
      return out(evaluation, printGates);
    }
    case "versions": return out(readFlows(store, { action: "versions", flow: named }) as Versions, printVersions);
    case "diff": return out(readFlows(store, { action: "compare", flow: named, from: second, to: third }) as Compared, ({ from, to }) =>
      console.log(from.versionId === to.versionId ? `${from.label} and ${to.label} are the same.` : createTwoFilesPatch(from.label, to.label, from.text, to.text).trimEnd()));
    case "moves": return out(readFlows(store, { action: "moves", flow: named, proposal: values.proposal, scope: values.scope }) as Moves, printMoves);
    case "test": return out(readFlows(store, { action: "test", flow: named, tickets: values.tickets?.flatMap((refs) => refs.split(",")), since: values.since }) as FlowTest, printTest);
    case "move": {
      const { actor, options } = writer(values.person);
      const request = { ...moveIn(store, named!), ...(values.stage === undefined ? {} : { stage: values.stage }) };
      return out(writeFlows(store, { action: "move", flow: values.flow, version: values["to-version"], moves: [request] }, { actor, person: options.person }), ({ moved }) => moved.forEach(printMoved));
    }
    default: {
      const { actor, options } = writer(values.person);
      const stored = values.put === undefined ? undefined : values.put === "-" ? readStdinToEnd() : readInputFile(values.put, "--put", "utf8");
      const field = SECOND[command];
      const result = writeFlows(store, {
        action: command, flow: named, stored, name: values.name, note: values.note, version: values.version, proposal: values.proposal, scope: values.scope,
        baseRevision: values.base, baseVersion: values["base-version"], replace: values.replace, moves: values.move?.map((word) => moveIn(store, word)), ...(field && second !== undefined ? { [field]: second } : {}),
      }, { actor, person: options.person });
      return out(result as Written, printWritten);
    }
  }

  function show(): void {
    // A ticket's reference is a ticket's, whatever a flow is called.
    const resolution = values.stored ? null : found(() => readFlows(store, { action: "resolve", ref: named }) as Resolution);
    if (resolution) return out(resolution, printResolution);
    const detail = found(() => readFlows(store, { action: "show", flow: named }) as Detail);
    if (!detail) throw new StapleError("not_found", `No flow ${values.stored ? "" : "and no ticket "}"${named}".`, { flow: named });
    if (values.stored) {
      const text = values.draft ? detail.draft?.stored : detail.stored;
      if (text === undefined || text === null) throw new StapleError("not_found", `${detail.name ?? detail.id} has no ${values.draft ? "draft" : "published version. --draft prints its draft"}.`);
      return console.log(text);
    }
    out(detail, printDetail);
  }

  function found<T>(read: () => T): T | null {
    try {
      return read();
    } catch (error) {
      if (error instanceof StapleError && error.code === "not_found") return null;
      throw error;
    }
  }
}

// ---------------------------------------------------------------------- printing

type Read<A extends string> = Extract<ReturnType<typeof readFlows>, Record<A, unknown>>;
type Detail = Read<"proposals">;
type Versions = Read<"versions">;
type Compared = Read<"from">;
type Moves = Read<"stages">;
type Resolution = Read<"ref">;
interface Written { flow: FlowSummary; problems?: FlowProblem[]; version?: { number: number }; proposalId?: string; moved?: MovedTicket[]; flowChanged?: FlowChangedTicket[]; flowChangedTotal?: number }

const day = (at: string) => at.slice(0, 10);
const placeWords = (place: FlowPlace) => (place.kind === "issue" ? place.ref : place.kind === "kind" ? `task type ${place.id}` : "workspace");
const sourceWords = ({ kind, ref }: FlowSource) => (kind === "kind" ? `task type ${ref}` : kind === "workspace" ? "workspace default" : kind === "built-in" ? "built in" : `${kind} ${ref}`);

function lineOf(flow: Pick<FlowSummary, "id" | "name" | "builtIn" | "protected" | "retired" | "appliesTo" | "published" | "waitingProposals"> & { draft: { author: string; savedAt: string; stale: boolean } | null }): string {
  const { draft } = flow;
  return [
    `${flow.builtIn ? flow.id : flow.id.slice(0, 8)}  ${flow.name ?? "(unreadable)"}`,
    flow.builtIn ? "built in" : flow.published ? `v${flow.published.number}` : "not published",
    ...(flow.protected ? ["protected"] : []),
    flow.retired ? "removed" : flow.appliesTo.map(placeWords).join(", ") || "applies nowhere",
    ...(draft ? [`draft by ${draft.author} ${day(draft.savedAt)}${draft.stale ? " (older than the published version)" : ""}`] : []),
    ...(flow.waitingProposals ? [`${flow.waitingProposals} proposed`] : []),
  ].join(" · ");
}
const printLine = (flow: FlowSummary) => console.log(lineOf(flow));

/** `<ref[@N][=stage]>`. With no N, the ticket as it is now: this command is its own preview. */
function moveIn(store: WorkspaceStore, word: string): MoveRequest {
  const [, ref, at, stage] = /^([^@=]+)(?:@(\d+))?(?:=(.+))?$/.exec(word.trim()) ?? [];
  if (!ref) throw new StapleError("validation", `"${word}" is not a ticket to move. Write APP-12, or APP-12@3=build.`);
  const stateVersion = at === undefined ? ticketFlowState(store.db, store.getIssue(ref).id)!.flowStateVersion ?? 0 : Number(at);
  return { ref, stateVersion, ...(stage === undefined ? {} : { stage }) };
}

function printMoves({ stages, tickets }: Moves): void {
  if (tickets.length === 0) return console.log("no active ticket would move");
  const nameOf = (id: string) => stages.find((stage) => stage.id === id)!.name;
  for (const { ref, title, heldBy, from, stateVersion, to } of tickets) {
    console.log(`${ref}  ${title} · ${from ? stageWords(from) : "on no flow"}${heldBy ? ` · held by ${heldBy}` : ""}`);
    console.log(to ? `  keeps ${nameOf(to)}: --move ${ref}@${stateVersion}` : `  choose its stage: --move ${ref}@${stateVersion}=<${stages.map(({ id }) => id).join("|")}>`);
  }
}

const RESULTS: ReadonlyArray<readonly [ReplayResult, string, string]> = [
  ["different", "Would take a different route", "different route"], ["refused", "Would be refused", "refused"], ["not_testable", "Not testable", "not testable"], ["same", "Same path", "same path"],
];

function printTest({ flow, draft, scope, testedAt, capped, counts, tickets }: FlowTest): void {
  console.log(`The draft of ${flow.name}, tested against ${tickets.length} finished ${tickets.length === 1 ? "ticket" : "tickets"} · ${testedAt.slice(0, 16).replace("T", " ")}. Nothing was written.`);
  if (scope.since) console.log(`Finished on this flow since ${day(scope.since)}${scope.days === null ? "" : `, the last ${scope.days} days`}${capped ? `, the newest ${TESTED_MAX}: there are more` : ""}.`);
  if (draft.behind !== null) console.log(`This draft was begun before v${draft.behind}, which was published since: it does not have what that one changed.`);
  console.log([...RESULTS].reverse().map(([result, , words]) => `${counts[result]} ${words}`).join(" · "));
  for (const [result, title] of RESULTS) {
    const own = tickets.filter((each) => each.result === result);
    if (own.length) console.log(`\n${title} (${own.length})`);
    for (const { ref, title: name, why, path, untested, currentValues } of own) {
      console.log(`  ${ref}  ${name}`);
      const stages = [...path.map(({ stage, recorded }) => `${stage.name}${recorded ? "" : " (assumed)"}`), ...(path.at(-1)?.to ? [path.at(-1)!.to!.name] : [])];
      if ((result === "different" || result === "refused") && stages.length) console.log(`    ${stages.join(" -> ")}`);
      if (why && (result !== "not_testable" || untested.length === 0)) console.log(`    ${why}`);
      for (const message of new Set(untested.map((each) => each.message))) console.log(`    ${result === "not_testable" ? "" : "not testable: "}${message}`);
      for (const { stage, of, anyOf } of currentValues) console.log(`    current value only: the ${of === "kind" ? "task type" : of} asked for at ${stage.name} (${anyOf.join(", ")}) is what the ticket has now`);
    }
  }
}

const printMoved = ({ ref, from, to, heldBy }: MovedTicket): void =>
  console.log(`${ref} moved ${from ? `from ${stageWords(from)} ` : ""}to ${stageWords(to)}${heldBy ? ` · ${heldBy} holds it and is told` : ""}`);

/** The one line for a ticket another flow applies to now. */
export const changedWords = ({ from, to, source }: FlowChanged): string => `keeps ${versionWords(from)}; ${versionWords(to)} applies now · ${sourceWords(source)}`;

export const changedLines = (tickets: readonly FlowChangedTicket[], total: number): string[] => [
  ...tickets.map(({ ref, ...change }) => `${ref} ${changedWords(change)}`),
  ...(total > tickets.length ? [`and ${total - tickets.length} more`] : []),
];

/** What a ticket's holder has to know of its flow, one line each: `staple show` and `staple flow show`. */
export function ticketFlowLines({ flow, flowChanged, flowMoved, floorChanged }: Omit<TicketFlowRead, "stored">): string[] {
  return [
    `at ${flow.stageName ?? flow.stage} · round ${flow.round}${flow.cap === null ? "" : ` of ${flow.cap}`}`,
    ...(flowMoved ? [`${flowMoved.by} moved it ${flowMoved.from ? `from ${stageWords(flowMoved.from)} ` : ""}to ${stageWords(flowMoved.to)}`] : []),
    ...(flowChanged ? [changedWords(flowChanged)] : []),
    ...(floorChanged ? [`this workspace also asks for ${floorChanged.gates.map(({ label }) => label).join(", ")} here`] : []),
  ];
}

function printGates({ ref, stageName, round, passed, gates }: StageEvaluation): void {
  console.log(`${ref}  ${stageName} · round ${round} · ${passed ? "every gate is met" : "not every gate is met"}`);
  for (const { gate, state, message, floor } of gates) console.log(`  ${state.padEnd(12)}  ${gate}${floor ? " (workspace)" : ""} · ${message}`);
}

function printStages(stored: string): void {
  const flow: Flow = parseFlow(stored);
  for (const stage of flow.stages) {
    const gates = stage.gates.map((gate) => gate.kind).join(", ");
    console.log(`  ${stage.name} (${stage.kind})${gates ? ` · to leave: ${gates}` : ""}`);
    for (const outcome of stage.outcomes) {
      const when = !outcome.unknown && Array.isArray(outcome.fields.when) && outcome.fields.when.length > 0;
      console.log(`    ${outcomeName(outcome)} -> ${flow.stages.find((other) => other.id === outcome.to)?.name ?? "?"}${when ? " (conditional)" : ""}`);
    }
  }
}

function printProblems(problems: readonly FlowProblem[] | undefined): void {
  if (!problems?.length) return;
  console.log("  to fix before it can be published:");
  for (const { stage, message } of problems) console.log(`    ${stage ? `${stage}: ` : ""}${message}`);
}

function printDetail(flow: Detail): void {
  printLine(flow);
  if (!flow.builtIn) console.log(`  id ${flow.id}\n  revision ${flow.revision}`);
  const text = flow.stored ?? flow.draft?.stored;
  if (text && flow.name !== null) printStages(text);
  printProblems(flow.draft?.problems);
  for (const { id, proposedBy, note, stale, decision } of flow.proposals) {
    console.log(`  proposal ${id.slice(0, 8)} by ${proposedBy} · ${decision ? `${decision.state} by ${decision.by}${decision.note ? `: ${decision.note}` : ""}` : `${stale ? "stale, adopt it first" : "waiting"} · ${note}`}`);
  }
}

function printVersions({ versions }: Versions): void {
  if (versions.length === 0) console.log("no version is published");
  for (const { number, versionId, author, publishedAt, note, current, publications } of [...versions].reverse()) {
    console.log(`v${number}  ${versionId.slice(0, 15)} · ${author}${publishedAt ? ` · ${day(publishedAt)}` : ""}${note ? ` · ${note}` : ""}${current ? " · current" : ""}`);
    for (const earlier of publications.slice(1)) console.log(`    before that: ${earlier.author}${earlier.publishedAt ? ` · ${day(earlier.publishedAt)}` : ""} · ${earlier.note}`);
  }
}

function printResolution(resolution: Resolution): void {
  const { ref, flow, shadowed, ignored } = resolution;
  if (!flow) return console.log(`${ref} holds work and follows no flow itself.`);
  console.log(`${ref} follows ${versionWords(flow)}${flow.source ? ` · ${sourceWords(flow.source)}` : ""}`);
  if ("history" in resolution) for (const line of ticketFlowLines({ ...resolution, flow: { ...resolution.flow, shadowed } })) console.log(`  ${line}`);
  for (const other of shadowed) console.log(`  hides ${other.name} v${other.number} · ${sourceWords(other.source)}`);
  for (const { flowId, name, source, reason } of ignored) {
    console.log(`  ignores ${name ?? flowId} · ${sourceWords(source)} · ${{ removed: "removed", unpublished: "not published", missing: "not on this device" }[reason]}`);
  }
  if (flow.stored !== null && flow.name !== null) printStages(flow.stored);
  if (!("history" in resolution)) return;
  console.log("  history:");
  for (const { at, kind, outcome, stage, toStage, round, actor, note } of resolution.history) {
    console.log(`    ${at.slice(0, 16).replace("T", " ")}  ${kind}${outcome ? ` · ${outcome}` : ""} · ${stage}${toStage && toStage !== stage ? ` -> ${toStage}` : ""} · round ${round} · ${actor}${note ? ` · ${note.replace(/\s+/g, " ")}` : ""}`);
  }
}

function printWritten({ flow, problems, proposalId, moved, flowChanged = [], flowChangedTotal = 0 }: Written): void {
  printLine(flow);
  console.log(`  id ${flow.id}\n  revision ${flow.revision}${proposalId ? `\n  proposal ${proposalId}` : ""}`);
  printProblems(problems);
  moved?.forEach(printMoved);
  for (const line of changedLines(flowChanged, flowChangedTotal)) console.log(line);
}
