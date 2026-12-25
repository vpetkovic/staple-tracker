/**
 * `staple flow review|evidence|finding` — what was judged, checked and answered on a ticket
 * (core/flow-evidence-store.ts). Any actor may record one, on a ticket it does not hold too.
 */
import { parseArgs } from "node:util";
import { recordEvidence, recordFinding, recordReview, type Recorded } from "../core/flow-evidence-store.js";
import type { TicketRecord, TicketRecords } from "../core/flow-evidence.js";
import { acknowledgeRenumbers } from "../core/identifier-moves.js";
import { attachHolderSession } from "../core/session-identity.js";
import type { WorkspaceStore } from "../core/store.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";

const string = { type: "string" } as const;
const boolean = { type: "boolean" } as const;
const COMMON = { db: string, ws: string, agent: string, json: boolean, "ack-renumber": boolean };
const MESSAGE = { type: "string", short: "m" } as const;

type Values = Record<string, string | boolean | undefined>;
interface Verb {
  readonly usage: string;
  readonly required: readonly string[];
  readonly options: Record<string, typeof string | typeof MESSAGE>;
  write(store: WorkspaceStore, ref: string, flag: (name: string) => string, message: string | undefined, values: Values, actor: string): Recorded<TicketRecord>;
}

const VERBS: Readonly<Record<string, Verb>> = {
  review: {
    usage: "staple flow review <ref> --verdict pass|changes --reviewer <id> --findings N [-m TEXT]",
    required: ["verdict", "reviewer", "findings"],
    options: { verdict: string, reviewer: string, findings: string, message: MESSAGE },
    write: (store, ref, flag, note, _values, actor) =>
      recordReview(store, ref, { verdict: flag("verdict"), reviewer: flag("reviewer"), findings: numberOf("findings", flag("findings")), note }, actor),
  },
  evidence: {
    usage: "staple flow evidence <ref> --command TEXT --exit N --summary TEXT",
    required: ["command", "exit", "summary"],
    options: { command: string, exit: string, summary: string },
    write: (store, ref, flag, _note, _values, actor) =>
      recordEvidence(store, ref, { command: flag("command"), exitCode: numberOf("exit", flag("exit")), summary: flag("summary") }, actor),
  },
  finding: {
    usage: "staple flow finding <ref> --review <id> --n K --disposition fix-here|blocker|follow-up|independent|note-only [--ticket <ref>] [-m TEXT]",
    required: ["review", "n", "disposition"],
    options: { review: string, n: string, disposition: string, ticket: string, message: MESSAGE },
    write: (store, ref, flag, note, values, actor) =>
      recordFinding(store, ref, { review: flag("review"), number: numberOf("n", flag("n")), disposition: flag("disposition"), ticket: values.ticket as string | undefined, note }, actor),
  },
};

export const isFlowRecordVerb = (verb: string | undefined): verb is string => verb !== undefined && Object.hasOwn(VERBS, verb);

export function runFlowRecordCommand(verb: string, rest: string[]): void {
  const { usage, required, options, write } = VERBS[verb]!;
  const parsed = parseArgs({ args: rest, allowPositionals: true, options: { ...COMMON, ...options } });
  const values = parsed.values as Values;
  const [ref, ...extra] = parsed.positionals;
  if (!ref?.trim()) throw new StapleError("validation", `staple flow ${verb} needs an issue reference: ${usage}`);
  if (extra.length) throw new StapleError("validation", `staple flow ${verb} takes one reference; got ${extra.join(" ")} as well. Quote text that has spaces.`);
  const missing = required.filter((name) => values[name] === undefined);
  if (missing.length) throw new StapleError("validation", `staple flow ${verb} needs ${missing.map((name) => `--${name}`).join(", ")}: ${usage}`);
  if (values["ack-renumber"]) acknowledgeRenumbers();
  const { store } = resolveWorkspace({ ws: values.ws as string | undefined, db: values.db as string | undefined });
  const actor = (values.agent as string | undefined) ?? process.env.STAPLE_AGENT ?? process.env.USER ?? "user";
  const written = write(store, ref, (name) => values[name] as string, values.message as string | undefined, values, actor);
  attachHolderSession(store, ref, actor);
  if (values.json) return console.log(JSON.stringify(written));
  console.log(`${written.ref}  recorded\n${recordLine(written)}`);
}

function numberOf(flag: string, text: string): number {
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
  [...reviews, ...evidence, ...findings].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map(recordLine);
