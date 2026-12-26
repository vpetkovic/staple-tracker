/**
 * `staple comment retract <comment-id> --reason R [--person]` and
 * `staple comment restore <comment-id> --person`, and how `staple show --retracted` prints what
 * was retracted. The rules (whose comment, on which ticket, whose decision) are the store's
 * (`WorkspaceStore.retractComment`), and so is the experiment's gate: `comment` itself is not
 * gated, so the gate table cannot name these two. It is asked first, as the dispatcher asks it
 * for a gated command, so while the experiment is off nothing else is said about the call.
 */
import type { WorkspaceStore } from "../core/store.js";
import { surfaceFlagSources } from "../core/labs-gates.js";
import { StapleError, type RetractedOutput } from "../core/types.js";
import { configuredHumanName } from "../mcp-view-actions.js";

/** Who writes: the agent, or with `--person` the person this computer is configured for. */
function writer(person: boolean | undefined, agent: string): { actor: string; person?: { via: string } } {
  if (!person) return { actor: agent };
  const name = configuredHumanName();
  if (name === null) {
    throw new StapleError(
      "validation",
      '--person records the write as yours, so it needs your name: run `staple config set humanName "Your Name"` first.',
    );
  }
  return { actor: name, person: { via: "cli" } };
}

export function runCommentRetraction(
  verb: "retract" | "restore",
  positionals: readonly string[],
  values: { reason?: string; person?: boolean; json?: boolean },
  agent: string,
  open: () => WorkspaceStore,
): void {
  const store = open();
  store.assertLabFlag("retraction", surfaceFlagSources());
  const [id, ...extra] = positionals;
  if (id === undefined || id.trim() === "" || extra.length > 0) {
    throw new StapleError("validation", `usage: staple comment ${verb} <comment-id>${verb === "retract" ? " --reason <text> [--person]" : " --person"}`);
  }
  const { actor, person } = writer(values.person, agent);
  if (verb === "retract") {
    const retract = (acknowledgeGate: boolean) => store.retractComment(id, { reason: values.reason ?? "", ...(person ? { person } : {}), acknowledgeGate }, actor);
    let comment;
    try {
      comment = retract(false);
    } catch (error) {
      // A person's `--person` is the decision; what it may leave standing is said before it is taken.
      if (!person || !(error instanceof StapleError) || error.code !== "conflict" || error.detail?.gateHistory !== true) throw error;
      console.error(`warning: ${error.message}`);
      comment = retract(true);
    }
    if (values.json) console.log(JSON.stringify(comment, null, 2));
    else console.log(`retracted ${comment.author}'s comment on ${store.getIssue(comment.issueId).identifier}. Bring it back with: staple comment restore ${comment.id} --person`);
    return;
  }
  if (values.reason !== undefined) throw new StapleError("validation", "--reason goes with staple comment retract; a restore takes none.");
  const comment = store.restoreComment(id, person ? { person } : {}, actor);
  if (values.json) console.log(JSON.stringify(comment, null, 2));
  else console.log(`restored ${comment.author}'s comment on ${store.getIssue(comment.issueId).identifier}.`);
}

/** The `--retracted` part of `staple show`: what was taken out, by whom, when and why. */
export function printRetracted(retracted: RetractedOutput): void {
  console.log(`\nretracted comments:${retracted.comments.length === 0 ? " none" : ""}`);
  for (const comment of retracted.comments) {
    console.log(`  [${comment.createdAt.slice(0, 16)}] ${comment.author} (${comment.authorType}) ${comment.id}: ${comment.body}`);
    console.log(`    retracted by ${comment.retractedBy ?? "?"} ${comment.deletedAt?.slice(0, 16) ?? "?"}: ${comment.retractionReason ?? "no reason recorded"}`);
  }
  console.log(`\nretracted documents:${retracted.documents.length === 0 ? " none" : ""}`);
  for (const doc of retracted.documents) {
    console.log(`  ${doc.key}@r${doc.revision}`);
    console.log(`    retracted by ${doc.by ?? "?"} ${doc.at.slice(0, 16)}: ${doc.reason ?? "no reason recorded"}`);
  }
}
