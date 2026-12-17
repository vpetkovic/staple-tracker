import { expect, it, vi } from "vitest";
import type { ExternalItem, ExternalSearch } from "../src/core/integrations/contracts.js";
import { discoverIssuePage } from "../src/core/integrations/issue-discovery.js";
import type { MappingTarget } from "../src/core/integrations/mapping.js";

const since = "2026-12-16T14:01:51.000Z";
const target: MappingTarget = {
  providerId: "linear", host: "linear.app", scopeId: "org", kind: "project", containerId: "project",
  key: "linear.app/org/project/project", name: "Board", url: null, connectionId: "work",
};
function report(id: string, openedAt = since): ExternalItem {
  return {
    ref: { providerId: "linear", host: "linear.app", scopeId: "org", kind: "issue", containerId: "team", id },
    key: "APP-" + id, url: "https://linear.app/issue/" + id, title: "An issue", body: "private", status: null,
    projectId: "project", discovery: { openedAt, active: true, labels: ["bug"] }, fetchedAt: since,
  };
}
function reader(...items: ExternalItem[]) {
  return { search: vi.fn(async (_kind: string, _query: ExternalSearch) => ({ items, nextCursor: "next" })) };
}

it("keeps every distinct issue at the activation instant, but excludes old edits", async () => {
  const source = reader(report("0", "2026-12-16T14:01:50Z"), report("1"), report("2"), report("1"));
  const page = await discoverIssuePage(source, target, { activatedAt: since, updatedSince: since, cursor: "p2" });
  expect(source.search).toHaveBeenCalledWith("issue", { text: "", updatedSince: since, projectId: "project", cursor: "p2" }, undefined);
  expect(page.nextCursor).toBe("next");
  expect(page.items.map(item => item.ref.id)).toEqual(["1", "2"]);
});

it("preserves terminal observations to reconcile closures without inferring disappearance", async () => {
  const item = report("3");
  item.discovery!.active = false;
  const page = await discoverIssuePage(reader(item), target, { activatedAt: since, updatedSince: since });
  expect(page.items[0]?.discovery.active).toBe(false);
});

it.each([
  { projectId: "other" }, { discovery: undefined }, { discovery: { active: true, openedAt: "invalid" } },
  { ref: { ...report("4").ref, kind: "pull_request" as const } },
])("rejects a malformed or unrelated result without publishing a checkpoint: %j", async (patch) => {
  await expect(discoverIssuePage(reader({ ...report("4"), ...patch }), target, { activatedAt: since, updatedSince: since })).rejects.toThrow();
});

it("discards descriptions before returning a page and refuses a stalled cursor", async () => {
  const source = reader(report("7"));
  const window = { activatedAt: since, updatedSince: since };
  expect((await discoverIssuePage(source, target, window)).items[0]?.body).toBeNull();
  await expect(discoverIssuePage(source, target, { ...window, cursor: "next" })).rejects.toThrow(/cursor/);
});
