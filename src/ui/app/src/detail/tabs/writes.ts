/**
 * The writes the tabs make — a comment, retracting or restoring one, and taking a document back
 * to what it was — as plain descriptors, so who a write is signed with is decided in one tested place.
 *
 * The rule is the detail's: the person's own name (`personActor()` from ../parts, the
 * browser's "who I am") when they have given one, and no actor otherwise, so the server
 * signs it "ui" and the page shows "Someone in the web app". Never the working name (the
 * last Start work name, which may be an agent's).
 *
 * The server takes an actor on both: POST /api/action reads `body.actor || "ui"` and passes
 * it as the comment's author and the restored revision's author (src/ui/server.ts).
 */
import type { ActionPayload } from "@/lib/types";

export interface TabWrite {
  target: { ws: string; ref: string; actor?: string };
  payload: ActionPayload;
}

const signed = (ws: string, ref: string, person: string | null | undefined) => ({
  ws,
  ref,
  ...(person ? { actor: person } : {}),
});

/** A comment on the pane's issue, by id (`lib/write-ref.ts`), signed by the person when known. */
export function commentWrite(ws: string, issueId: string, body: string, person: string | null | undefined): TabWrite {
  return { target: signed(ws, issueId, person), payload: { type: "comment", body } };
}

/** Take a comment out of what agents read, with the person's reason; `acknowledgeGate` once the dialog warned about a gate. */
export function retractCommentWrite(ws: string, issueId: string, commentId: string, reason: string, acknowledgeGate: boolean, person: string | null | undefined): TabWrite {
  return { target: signed(ws, issueId, person), payload: { type: "comment_retract", commentId, reason, ...(acknowledgeGate ? { acknowledgeGate } : {}) } };
}

/** Give a retracted comment back. */
export function restoreCommentWrite(ws: string, issueId: string, commentId: string, person: string | null | undefined): TabWrite {
  return { target: signed(ws, issueId, person), payload: { type: "comment_restore", commentId } };
}

/** Restore `revision` of `key` as a new revision, against the revision this page believed current. */
export function restoreWrite(
  ws: string,
  issueId: string,
  key: string,
  revision: number,
  baseRevision: number,
  person: string | null | undefined,
): TabWrite {
  return { target: signed(ws, issueId, person), payload: { type: "doc_restore", key, revision, baseRevision } };
}

/** Revert `key` to `revision`: the same write with a reason, which makes it a recorded one. */
export function revertWrite(ws: string, issueId: string, key: string, revision: number, baseRevision: number, reason: string, person: string | null | undefined): TabWrite {
  return { target: signed(ws, issueId, person), payload: { type: "doc_restore", key, revision, baseRevision, reason } };
}

/** Retract `key`: out of everything that reads it, kept in its history. */
export function retractWrite(ws: string, issueId: string, key: string, baseRevision: number, reason: string, person: string | null | undefined): TabWrite {
  return { target: signed(ws, issueId, person), payload: { type: "doc_retract", key, baseRevision, reason } };
}

/** Bring a retracted `key` back; `baseRevision` is the revision that retracted it. */
export function unretractWrite(ws: string, issueId: string, key: string, baseRevision: number, reason: string, person: string | null | undefined): TabWrite {
  return { target: signed(ws, issueId, person), payload: { type: "doc_unretract", key, baseRevision, ...(reason ? { reason } : {}) } };
}
