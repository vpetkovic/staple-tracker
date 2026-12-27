/**
 * Who a comment and a document restore are signed with: the person's own name when they
 * have given one, otherwise nothing, so the server's "ui" applies.
 */
import { describe, expect, it } from "vitest";
import { personActor } from "../parts";
import { commentWrite, restoreCommentWrite, restoreWrite, retractCommentWrite, retractWrite, revertWrite, unretractWrite } from "./writes";

const store = (entries: Record<string, string>) => ({
  getItem: (key: string) => entries[key] ?? null,
  setItem: () => {},
  removeItem: () => {},
});

describe("tab writes", () => {
  it("signs a comment with the person's name when they have given one", () => {
    expect(commentWrite("staple", "id-1", "looks good", "VP")).toEqual({
      target: { ws: "staple", ref: "id-1", actor: "VP" },
      payload: { type: "comment", body: "looks good" },
    });
  });

  it("sends no actor without a name, so the server signs it ui", () => {
    const write = commentWrite("staple", "id-1", "looks good", undefined);
    expect(write.target).toEqual({ ws: "staple", ref: "id-1" });
    expect("actor" in write.target).toBe(false);
    expect(commentWrite("staple", "id-1", "x", "").target).not.toHaveProperty("actor");
  });

  it("signs a comment's retraction and its restore the same way", () => {
    expect(retractCommentWrite("staple", "id-1", "c-1", "wrong cache", false, "VP")).toEqual({
      target: { ws: "staple", ref: "id-1", actor: "VP" },
      payload: { type: "comment_retract", commentId: "c-1", reason: "wrong cache" },
    });
    expect(retractCommentWrite("staple", "id-1", "c-1", "wrong cache", true, "VP").payload).toMatchObject({ acknowledgeGate: true });
    expect(restoreCommentWrite("staple", "id-1", "c-1", null)).toEqual({ target: { ws: "staple", ref: "id-1" }, payload: { type: "comment_restore", commentId: "c-1" } });
  });

  it("signs a restore the same way, and keeps the revision it restores and the base it read", () => {
    expect(restoreWrite("staple", "id-1", "plan", 2, 5, "VP")).toEqual({
      target: { ws: "staple", ref: "id-1", actor: "VP" },
      payload: { type: "doc_restore", key: "plan", revision: 2, baseRevision: 5 },
    });
    expect(restoreWrite("staple", "id-1", "plan", 2, 5, null).target).not.toHaveProperty("actor");
  });

  it("sends a revert as a restore with its reason, and a retraction and its restore against the revision the page read", () => {
    expect(revertWrite("staple", "id-1", "plan", 2, 5, "wrong text", "VP")).toEqual({
      target: { ws: "staple", ref: "id-1", actor: "VP" },
      payload: { type: "doc_restore", key: "plan", revision: 2, baseRevision: 5, reason: "wrong text" },
    });
    expect(retractWrite("staple", "id-1", "plan", 5, "wrong ticket", null)).toEqual({
      target: { ws: "staple", ref: "id-1" },
      payload: { type: "doc_retract", key: "plan", baseRevision: 5, reason: "wrong ticket" },
    });
    expect(unretractWrite("staple", "id-1", "plan", 6, "", "VP").payload).toEqual({ type: "doc_unretract", key: "plan", baseRevision: 6 });
  });

  it("takes the person's own name, never the working name", () => {
    // `staple:actor` is the last Start work name (maybe an agent's); it must not sign a comment.
    expect(personActor(store({ "staple:actor": "codex-1" }))).toBeUndefined();
    expect(commentWrite("staple", "id-1", "x", personActor(store({ "staple:actor": "codex-1" }))).target).not.toHaveProperty("actor");
    expect(commentWrite("staple", "id-1", "x", personActor(store({ "staple:me": "VP", "staple:actor": "codex-1" }))).target.actor).toBe("VP");
  });
});
