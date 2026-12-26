/**
 * `staple flow review|evidence|finding` — what was judged, checked and answered on a ticket
 * (core/flow-evidence-store.ts). Any actor may record one, on a ticket it does not hold too.
 */
import { parseArgs } from "node:util";
import { recordEvidence, recordFinding, recordReview, type Recorded } from "../core/flow-evidence-store.js";
import { inOrder, type TicketRecord, type TicketRecords } from "../core/flow-evidence.js";
import { acknowledgeRenumbers } from "../core/identifier-moves.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";

const string = { type: "string" } as const;
const boolean = { type: "boolean" } as const;
const COMMON = { db: string, ws: string, agent: string, json: boolean, "ack-renumber": boolean, help: { type: "boolean", short: "h" } } as const;
const MESSAGE = { type: "string", short: "m" } as const;

/** The verb's own flags: `required` ones are there, whatever the type says. */
type Flags = Record<string, string>;
interface Verb {
  readonly usage: string;
  readonly required: readonly string[];
  readonly options: Record<string, typeof string | typeof MESSAGE>;
  write(store: WorkspaceStore, ref: string, flags: Flags, actor: string): Recorded<TicketRecord>;
}

const VERBS: Readonly<Record<string, Verb>> = {
  review: {
    usage: "staple flow review <ref> --verdict pass|changes --reviewer <id> --findings N [-m TEXT]",
    required: ["verdict", "reviewer", "findings"],
    options: { verdict: string, reviewer: string, findings: string, message: MESSAGE },
    write: (store, ref, flags, actor) =>
      recordReview(store, ref, { verdict: flags.verdict!, reviewer: flags.reviewer!, findings: numberOf("findings", flags), note: flags.message }, actor),
  },
  evidence: {
    usage: "staple flow evidence <ref> --command TEXT --exit N --summary TEXT",
    required: ["command", "exit", "summary"],
    options: { command: string, exit: string, summary: string },
    write: (store, ref, flags, actor) =>
      recordEvidence(store, ref, { command: flags.command!, exitCode: numberOf("exit", flags), summary: flags.summary! }, actor),
  },
  finding: {
    usage: "staple flow finding <ref> --review <id> --n K --disposition fix-here|blocker|follow-up|independent|note-only [--ticket <ref>] [-m TEXT]",
    required: ["review", "n", "disposition"],
    options: { review: string, n: string, disposition: string, ticket: string, message: MESSAGE },
    write: (store, ref, flags, actor) =>
      recordFinding(store, ref, { review: flags.review!, number: numberOf("n", flags), disposition: flags.disposition!, ticket: flags.ticket, note: flags.message }, actor),
  },
};

export const FLOW_RECORD_VERBS = Object.keys(VERBS);
export const FLOW_RECORD_HELP = `${VERBS.review!.usage}
  Record a review of the ticket's work. Anyone may, not only its holder. Prints the
  review's id, which its findings name.
${VERBS.evidence!.usage}
  Record a check that was run and what it returned.
${VERBS.finding!.usage}
  Record how finding K of that review was answered. blocker, follow-up and independent
  may name the ticket it was filed as. Answered again, it is another record.
  Each is stamped with what the environment says of the session writing it, hashed: a
  guard against accidental self-review, not proof. staple show <ref> lists them.`;

export const isFlowRecordVerb = (verb: string): boolean => Object.hasOwn(VERBS, verb);

export function runFlowRecordCommand(verb: string, rest: string[]): void {
  const { usage, required, options, write } = VERBS[verb]!;
  const { values, positionals } = parseArgs({ args: joinedExit(rest), allowPositionals: true, options: { ...COMMON, ...options } });
  if (values.help) return console.log(FLOW_RECORD_HELP);
  const flags = values as Flags;
  const [ref, ...extra] = positionals;
  if (!ref?.trim()) throw new StapleError("validation", `staple flow ${verb} needs an issue reference: ${usage}`);
  if (extra.length) throw new StapleError("validation", `staple flow ${verb} takes one reference; got ${extra.join(" ")} as well. Quote text that has spaces.`);
  const missing = required.filter((name) => flags[name] === undefined);
  if (missing.length) throw new StapleError("validation", `staple flow ${verb} needs ${missing.map((name) => `--${name}`).join(", ")}: ${usage}`);
  if (values["ack-renumber"]) acknowledgeRenumbers();
  const { store } = resolveWorkspace({ ws: flags.ws, db: flags.db });
  const actor = flags.agent ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
  const written = write(store, ref, flags, actor);
  if (values.json) return console.log(JSON.stringify(written));
  console.log(`${written.ref}  recorded\n${recordLine(written)}`);
}

/** `--exit -1` as one word: parseArgs reads the "-1" as an option of its own and refuses it. */
function joinedExit(args: string[]): string[] {
  const at = args.indexOf("--exit");
  return at >= 0 && /^-\d+$/.test(args[at + 1] ?? "") ? [...args.slice(0, at), `--exit=${args[at + 1]}`, ...args.slice(at + 2)] : args;
}

function numberOf(flag: string, flags: Flags): number {
  const text = flags[flag]!;
  if (!/^-?\d+$/.test(text.trim())) throw new StapleError("validation", `--${flag} is a whole number; got "${text}".`);
  return Number(text);
}

/** One record as the terminal prints it. */
export function recordLine(record: TicketRecord): string {
  const by = `${record.session === null ? "session unknown" : `session ${record.session}`}${record.provider ? ` (${record.provider})` : ""}`;
  const at = record.stage === null ? "" : ` · stage ${record.stage}, round ${record.round}`;
  const more = (text: string | null) => (text === null ? "" : `\n      ${text.replaceAll("\n", "\n      ")}`);
  if ("reviewer" in record) {
    const count = record.findings === 1 ? "1 finding" : `${record.findings} findings`;
    return `  review ${record.id}  ${record.verdict} · ${count} · by ${record.reviewer} · ${by}${at}${more(record.note)}`;
  }
  if ("command" in record) return `  check  exit ${record.exitCode} · ${record.command} · by ${record.actor} · ${by}${at}${more(record.summary)}`;
  return `  finding ${record.number} of review ${record.reviewId?.slice(0, 8)}  ${record.disposition}${record.ticket ? ` ${record.ticket}` : ""} · by ${record.actor} · ${by}${at}${more(record.note)}`;
}

/** Every record on a ticket, as `staple show` prints them. */
export const recordLines = ({ reviews, evidence, findings }: TicketRecords): string[] =>
  inOrder([...reviews, ...evidence, ...findings]).map(recordLine);
