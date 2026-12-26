/**
 * `staple flow record` and `staple flow allow-round`: what came of the stage a ticket is in
 * (core/flow-outcomes.ts). An agent records the outcome of a stage it holds; `--person` records a
 * person's decision, under the configured `humanName`.
 */
import { parseArgs } from "node:util";
import { allowRound, recordOutcome, type OutcomeRecorder, type RecordedOutcome } from "../core/flow-outcomes.js";
import { notifyHubResolvedSafe } from "../core/hub.js";
import { acknowledgeRenumbers } from "../core/identifier-moves.js";
import { sessionStamp } from "../core/session-identity.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";
import { integrationsOf } from "./branch.js";
import { writer } from "./plan.js";

const USAGE = {
  record: "staple flow record <ref> <outcome> [-m TEXT] [--person [--allow-round]]",
  "allow-round": "staple flow allow-round <ref> [-m TEXT] --person",
} as const;
export type FlowOutcomeVerb = keyof typeof USAGE;
export const FLOW_OUTCOME_VERBS = Object.keys(USAGE);
export const FLOW_OUTCOME_HELP = `${USAGE.record}
  What came of the stage it is in: pass, changes, fail or another outcome the stage has.
  Its holder records it, once every gate is met; a refusal says what each one that is not
  still wants. At a stage that waits on you, --person records your decision: pass, or
  send_back with a note, which --allow-round gives the round it takes at the cap. staple
  done and staple status are the outcome that leads there, or are refused; with --person
  they are your own decision, past the flow.
${USAGE["allow-round"]}
  One more round for a ticket at its flow's cap. One the cap blocked goes on with it.`;
export const isFlowOutcomeVerb = (verb: string): verb is FlowOutcomeVerb => Object.hasOwn(USAGE, verb);

/** What this process knows of whoever runs it, for a write that carries an outcome. */
export const cliRecorder = (store: WorkspaceStore, actor: string): OutcomeRecorder => ({ actor, stamp: () => sessionStamp(), operations: () => integrationsOf(store) });

export async function runFlowOutcomeCommand(verb: FlowOutcomeVerb, rest: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rest, allowPositionals: true,
    options: {
      db: { type: "string" }, ws: { type: "string" }, agent: { type: "string" }, json: { type: "boolean" }, person: { type: "boolean" }, "allow-round": { type: "boolean" }, "ack-renumber": { type: "boolean" }, help: { type: "boolean", short: "h" },
      message: { type: "string", short: "m" },
    },
  });
  if (values.help) return console.log(FLOW_OUTCOME_HELP);
  const [ref, outcome, ...extra] = positionals;
  const needed = verb === "record" ? [ref, outcome] : [ref];
  if (needed.some((word) => !word?.trim())) throw new StapleError("validation", `staple flow ${verb} needs ${verb === "record" ? "a ticket and an outcome" : "a ticket"}: ${USAGE[verb]}`);
  if (extra.length || (verb !== "record" && outcome !== undefined)) throw new StapleError("validation", `staple flow ${verb} takes fewer words: ${USAGE[verb]}. Say why with -m "...".`);
  if (verb !== "record" && values["allow-round"]) throw new StapleError("validation", `--allow-round goes with staple flow record: ${USAGE.record}`);
  if (values["ack-renumber"]) acknowledgeRenumbers();
  const { store } = resolveWorkspace({ db: values.db, ws: values.ws });
  const { actor, options } = writer(values.person);
  const by = { ...cliRecorder(store, values.person ? actor : values.agent ?? actor), person: options.person };

  if (verb === "allow-round") {
    const allowed = allowRound(store, ref!, by, values.message);
    return console.log(values.json ? JSON.stringify(allowed) : `${allowed.ref}  one more round · ${allowed.stage.name} · round ${allowed.round} of ${allowed.cap} · ${allowed.status}`);
  }
  const { issue, outcome: recorded } = await recordOutcome(store, ref!, { outcome: outcome!, note: values.message, allowRound: values["allow-round"] }, by);
  if (store.isResolvedStatus(issue.status)) notifyHubResolvedSafe(store.slug, issue.identifier);
  if (values.json) return console.log(JSON.stringify(recorded));
  console.log(outcomeLines(recorded).join("\n"));
}

/** What was recorded, where it led and what it was judged by. */
export function outcomeLines({ ref, outcome, from, path, stage, round, cap, atCap, status, heldBy, gates }: RecordedOutcome): string[] {
  const rounds = `round ${round}${cap === null ? "" : ` of ${cap}`}`;
  const way = path && path.outcome !== outcome ? `, by its ${path.outcome} path` : path?.conditional ? ", by a path with conditions" : "";
  return [
    `${ref}  ${outcome} · ${path ? `${from.name} -> ${stage.name}${way}` : `stays at ${from.name}`} · ${rounds} · ${status}${heldBy ? ` · held by ${heldBy}` : ""}`,
    ...(atCap ? [`  the round cap is reached${atCap.waitsOn ? `, so it waits on ${atCap.waitsOn}` : ""}`] : []),
    ...gates.map(({ gate, state, message }) => `  ${state.padEnd(12)}  ${gate} · ${message}`),
  ];
}
