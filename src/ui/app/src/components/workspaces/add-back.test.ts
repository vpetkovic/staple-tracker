/**
 * "Add it back": the removed workspace's folder goes back on the list through the same consent
 * the Add workspace dialog uses (inspect, then add only what it described), and nothing else.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const inspect = vi.fn();
const add = vi.fn();
vi.mock("@/lib/api", () => ({
  inspectWorkspaceFolder: (path: string) => inspect(path),
  addInspectedWorkspace: (ticket: unknown) => add(ticket),
}));

const { addBack } = await import("./WorkspaceNotice");
const { viewOffered } = await import("@/lib/session");

const ticket = { id: "t-1", digest: "d-1", expiresAt: "2026-12-10T12:05:00.000Z" };
const verdict = (classification: string, actionable = true) => ({ verdict: { classification, actionable, reason: `It is ${classification}.`, workspace: null }, ticket: actionable ? ticket : null });

afterEach(() => {
  inspect.mockReset();
  add.mockReset();
});

describe("Add it back", () => {
  it("adds a workspace that is still in its folder, with the ticket the inspection returned", async () => {
    inspect.mockResolvedValueOnce(verdict("register"));
    add.mockResolvedValueOnce({ classification: "register", workspace: { slug: "docs-site", prefix: "DOC" }, registryVersion: "v2" });
    await expect(addBack("/home/me/code/docs-site")).resolves.toEqual({ kind: "added" });
    expect(inspect).toHaveBeenCalledWith("/home/me/code/docs-site");
    expect(add).toHaveBeenCalledWith(ticket);
  });

  it("is done when another tab already added it back", async () => {
    inspect.mockResolvedValueOnce(verdict("registered", false));
    await expect(addBack("/home/me/code/docs-site")).resolves.toEqual({ kind: "added" });
    expect(add).not.toHaveBeenCalled();
  });

  it("never creates a new workspace where the old one was, and says why in the server's words", async () => {
    inspect.mockResolvedValueOnce(verdict("create"));
    await expect(addBack("/home/me/code/docs-site")).resolves.toEqual({ kind: "refused", message: "It is create. Nothing was changed." });
    inspect.mockResolvedValueOnce(verdict("not_found", false));
    await expect(addBack("/home/me/code/gone")).resolves.toMatchObject({ kind: "refused" });
    expect(add).not.toHaveBeenCalled();
  });

  it("shows a refused add (the folder changed since) as the server's sentence", async () => {
    inspect.mockResolvedValueOnce(verdict("register"));
    add.mockRejectedValueOnce(new Error("The folder changed since the preview. Nothing was changed."));
    await expect(addBack("/home/me/code/docs-site")).resolves.toEqual({ kind: "refused", message: "The folder changed since the preview. Nothing was changed." });
  });
});

describe("the Workspaces view", () => {
  it("is offered on a page for every workspace only", () => {
    expect(viewOffered("workspaces", "hub")).toBe(true);
    expect(viewOffered("workspaces", "workspace")).toBe(false);
    expect(viewOffered("budget", "workspace")).toBe(true);
  });
});
