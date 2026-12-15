/**
 * The shell's read of this computer's list of workspaces: what needs attention, where a
 * workspace's folder is, and what left the list between two reads. The read itself is
 * `GET /api/cloud/workspaces`, asked once per list version.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const getCloudWorkspaces = vi.fn();
vi.mock("./api", () => ({ getCloudWorkspaces: () => getCloudWorkspaces() }));

const {
  attentionWorkspaces,
  attentionWords,
  onWorkspacesRemoved,
  readWorkspaceList,
  removedWorkspaces,
  setWorkspaceList,
  workspaceFolderOf,
} = await import("./workspace-list");

const row = (slug: string, over: Partial<{ path: string; available: boolean; kind: string }> = {}) => ({
  slug,
  prefix: slug.slice(0, 3).toUpperCase(),
  path: `/home/me/code/${slug}/.staple/staple.db`,
  kind: "repo",
  available: true,
  ...over,
});
const report = (...rows: ReturnType<typeof row>[]) => ({ workspaces: rows });

afterEach(() => {
  getCloudWorkspaces.mockReset();
  setWorkspaceList(null, null);
});

describe("the list of workspaces", () => {
  it("needs attention for a listed workspace that is not where the list says, and words the count", () => {
    const rows = [row("acme-app"), row("field-notes", { path: "", available: false }), row("infra-ops", { available: false })];
    expect(attentionWorkspaces(rows).map((entry) => entry.slug)).toEqual(["field-notes", "infra-ops"]);
    expect(attentionWorkspaces(null)).toEqual([]);
    expect(attentionWords(0)).toBeNull();
    expect(attentionWords(1)).toBe("1 needs attention");
    expect(attentionWords(2)).toBe("2 need attention");
  });

  it("finds a workspace's folder from its database, both layouts, and none for one kept by Staple", () => {
    expect(workspaceFolderOf("/home/me/code/acme-app/.staple/staple.db")).toBe("/home/me/code/acme-app");
    expect(workspaceFolderOf("/home/me/archive/billing/.tasks/tasks.db")).toBe("/home/me/archive/billing");
    expect(workspaceFolderOf("C:\\code\\acme\\.staple\\staple.db")).toBe("C:\\code\\acme");
    expect(workspaceFolderOf("/home/me/.staple/workspaces/reading-list.db")).toBeNull();
  });

  it("says a workspace was removed only when it leaves the list, not when its folder goes missing", () => {
    const before = [row("acme-app"), row("docs-site"), row("infra-ops")];
    const after = [row("acme-app"), row("infra-ops", { available: false })];
    expect(removedWorkspaces(before, after).map((entry) => entry.slug)).toEqual(["docs-site"]);
    expect(removedWorkspaces(after, after)).toEqual([]);
  });

  it("reads once per list version and announces what left between two reads", async () => {
    const heard: string[][] = [];
    const stop = onWorkspacesRemoved((removed) => heard.push(removed.map((entry) => entry.slug)));
    getCloudWorkspaces.mockResolvedValueOnce(report(row("acme-app"), row("docs-site")));
    await readWorkspaceList("v1");
    // The same version again asks nothing: a quiet page stays quiet.
    await readWorkspaceList("v1");
    expect(getCloudWorkspaces).toHaveBeenCalledTimes(1);
    // The first read has nothing to compare with.
    expect(heard).toEqual([]);
    getCloudWorkspaces.mockResolvedValueOnce(report(row("acme-app")));
    await readWorkspaceList("v2");
    expect(getCloudWorkspaces).toHaveBeenCalledTimes(2);
    expect(heard).toEqual([["docs-site"]]);
    stop();
  });

  it("drops an answer that arrives after a newer version was asked for, so no false removal is heard", async () => {
    const heard: string[][] = [];
    const stop = onWorkspacesRemoved((removed) => heard.push(removed.map((entry) => entry.slug)));
    getCloudWorkspaces.mockResolvedValueOnce(report(row("acme-app")));
    await readWorkspaceList("v1");
    let answerV2!: (value: unknown) => void;
    getCloudWorkspaces.mockReturnValueOnce(new Promise((resolve) => (answerV2 = resolve)));
    const v2 = readWorkspaceList("v2");
    // v3 (docs-site added) answers first; v2's late answer, without docs-site, must not undo it.
    getCloudWorkspaces.mockResolvedValueOnce(report(row("acme-app"), row("docs-site")));
    await readWorkspaceList("v3");
    answerV2(report(row("acme-app")));
    await v2;
    expect(heard).toEqual([]);
    stop();
  });

  it("keeps what it had when a read fails, and asks again at the next version", async () => {
    getCloudWorkspaces.mockResolvedValueOnce(report(row("acme-app")));
    await readWorkspaceList("v1");
    getCloudWorkspaces.mockRejectedValueOnce(new Error("offline"));
    await readWorkspaceList("v2");
    getCloudWorkspaces.mockResolvedValueOnce(report(row("acme-app")));
    await readWorkspaceList("v2");
    expect(getCloudWorkspaces).toHaveBeenCalledTimes(3);
  });
});
