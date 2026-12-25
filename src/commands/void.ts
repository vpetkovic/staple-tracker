/**
 * `staple void` — take a record that should never have existed out of what agents read, and put
 * it back (`core/void-store.ts`).
 *
 *   void <ref>                              what it would take and what refuses it; writes nothing, exit 2
 *   void <ref> --reason R --person          void it and everything under it
 *   void restore <ref> --person             bring it back with everything voided with it
 *
 * Both writes are the person's, recorded under the machine's `humanName`. The whole command is
 * behind the `retraction` experiment (`core/labs-gates.ts`).
 */
import { parseArgs } from "node:util";
import { acknowledgeRenumbers } from "../core/identifier-moves.js";
import { hideDraftIdentifiers } from "../core/plan.js";
import { StapleError } from "../core/types.js";
import type { RestoreResult, VoidResult } from "../core/void-store.js";
import { countRecords, previewText, recordLines } from "../core/void-words.js";
import { resolveWorkspace } from "../core/workspace.js";
import { writer } from "./plan.js";

const USAGE = 'usage: staple void <ref> [--reason "why" --person] | staple void restore <ref> --person';

export function runVoidCommand(rest: string[]): void {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      "ack-renumber": { type: "boolean" },
      person: { type: "boolean" },
      reason: { type: "string" },
      expect: { type: "string" },
    },
  });
  const restoring = positionals[0] === "restore";
  const [ref, ...extra] = restoring ? positionals.slice(1) : positionals;
  if (!ref?.trim()) throw new StapleError("validation", `staple void needs an issue reference; ${USAGE}`);
  if (extra.length > 0) throw new StapleError("validation", `${USAGE} (unexpected argument "${extra[0]}")`);
  if (restoring && (values.reason !== undefined || values.expect !== undefined)) throw new StapleError("validation", `A restore takes no --reason or --expect; ${USAGE}`);
  const { actor, options } = writer(values.person);
  if (values["ack-renumber"]) acknowledgeRenumbers();
  const { store } = resolveWorkspace({ ws: values.ws, db: values.db });
  const say = (answer: unknown, text: () => string) => console.log(values.json ? JSON.stringify(answer, hideDraftIdentifiers) : text());

  if (restoring) {
    const result = store.voids().restore(ref, actor, options);
    return say(result, () => restoredText(result));
  }
  if (!values.person) {
    const preview = store.voids().preview(ref);
    say({ voided: false, ...preview }, () => previewText(preview));
    process.exitCode = 2;
    return;
  }
  const result = store.voids().void(ref, { reason: values.reason ?? "", expect: values.expect }, actor, options);
  say({ voided: true, ...result }, () => voidedText(result));
}

function voidedText(result: VoidResult): string {
  const { root, records, warnings } = result;
  return [
    `voided ${root.identifier} "${root.title}" · ${countRecords(records)}`,
    ...recordLines(records),
    ...warnings.map((line) => `  warning ${line}`),
    `Bring it back with staple void restore ${root.identifier} --person`,
  ].join("\n");
}

function restoredText(result: RestoreResult): string {
  const { root, records, notes } = result;
  return [`restored ${root.identifier} "${root.title}" · ${countRecords(records)}`, ...recordLines(records), ...notes.map((line) => `  note ${line}`)].join("\n");
}
