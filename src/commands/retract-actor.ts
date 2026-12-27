/**
 * `staple retract` — take back everything one actor wrote in a time window, in one write
 * (`core/actor-retraction.ts`).
 *
 *   retract --actor A --since T [--until T]                   what it would take and what is in the way; writes nothing, exit 2
 *   retract --actor A --since T … --confirm FP --reason R --person   take all of it back, or none
 *
 * The write is the person's, recorded under the machine's `humanName`, and only for the preview
 * whose fingerprint they confirm. Behind the `retraction` experiment (`core/labs-gates.ts`).
 */
import { parseArgs } from "node:util";
import { actorPreviewText, actorRetractedText } from "../core/actor-retraction-words.js";
import { acknowledgeRenumbers } from "../core/identifier-moves.js";
import { hideDraftIdentifiers } from "../core/plan.js";
import { StapleError } from "../core/types.js";
import { resolveWorkspace } from "../core/workspace.js";
import { configuredHumanName } from "../mcp-view-actions.js";
import { writer } from "./plan.js";

const USAGE = 'usage: staple retract --actor A --since T [--until T] [--except REF,REF] [--confirm FINGERPRINT --reason "why" --person]';

export function runRetractActorCommand(rest: string[]): void {
  const { values } = parseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      db: { type: "string" },
      ws: { type: "string" },
      json: { type: "boolean" },
      "ack-renumber": { type: "boolean" },
      actor: { type: "string" },
      since: { type: "string" },
      until: { type: "string" },
      except: { type: "string", multiple: true },
      confirm: { type: "string" },
      reason: { type: "string" },
      person: { type: "boolean" },
    },
  });
  if (!values.actor?.trim()) throw new StapleError("validation", `staple retract needs --actor, the name on the work; ${USAGE}`);
  if (!values.since?.trim()) throw new StapleError("validation", `staple retract needs --since; ${USAGE}`);
  const { actor, options } = writer(values.person);
  if (values["ack-renumber"]) acknowledgeRenumbers();
  const { store } = resolveWorkspace({ ws: values.ws, db: values.db });
  const except = (values.except ?? []).flatMap((list) => list.split(",")).map((ref) => ref.trim()).filter((ref) => ref !== "");
  const window = { actor: values.actor, since: values.since, until: values.until, except };
  const say = (answer: unknown, text: () => string) => console.log(values.json ? JSON.stringify(answer, hideDraftIdentifiers) : text());

  if (values.confirm === undefined && !values.person) {
    const preview = store.actorRetractions().preview(window, configuredHumanName());
    say({ retracted: false, ...preview }, () => actorPreviewText(preview));
    process.exitCode = 2;
    return;
  }
  const result = store.actorRetractions().retract(window, { reason: values.reason ?? "", expect: values.confirm }, actor, options);
  say({ retracted: true, ...result }, () => actorRetractedText(result));
}
