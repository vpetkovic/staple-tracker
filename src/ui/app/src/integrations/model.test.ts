import { describe, expect, it } from "vitest";
import type { ExternalLink } from "../../../../core/integrations/link-store";
import { containerLabel, workspaceNames } from "./link-state";
import { groupLinks, uniqueHits, type SearchHit } from "./model";
const hit: SearchHit = {
  item: {
    ref: {
      providerId: "github",
      host: "github.com",
      scopeId: "host",
      containerId: "42",
      id: "1",
      kind: "issue",
    },
    key: "old/repo#1",
    url: "https://github.com/old/repo/issues/1",
  },
  associations: [],
};
describe("provider search presentation", () => {
  it("combines cached and live records by scoped immutable identity, retaining other hosts and kinds", () => {
    const live = { ...hit, item: { ...hit.item, key: "renamed/repo#1" } };
    const pr = {
      ...hit,
      item: { ...hit.item, ref: { ...hit.item.ref, kind: "pull_request" as const } },
    };
    const enterprise = {
      ...hit,
      item: { ...hit.item, ref: { ...hit.item.ref, host: "git.example" } },
    };
    expect(uniqueHits([hit, enterprise], [live, pr]).map((h) => h.item.key)).toEqual([
      "renamed/repo#1",
      "old/repo#1",
      "old/repo#1",
    ]);
  });
});

describe("link groups", () => {
  it("groups a ClickUp workspace's tasks under ClickUp, never under one task's id", () => {
    const link = (id: string, key: string) =>
      ({ id, resource: { ref: { providerId: "clickup", host: "app.clickup.com", scopeId: "9012345", containerId: "9012345", id, kind: "issue" }, key } }) as unknown as ExternalLink;
    expect(groupLinks([link("86b", "86b"), link("86a", "DEV-7")]).map((g) => [g.label, g.links.length])).toEqual([["ClickUp", 2]]);
  });
  it("names a ClickUp group by its workspace once a connection here has read the name", () => {
    const names = workspaceNames([
      { providerId: "clickup", scopeId: "1", health: { identity: { organization: "Acme" } } },
      { providerId: "clickup", scopeId: "2", health: null },
      { providerId: "linear", scopeId: "3", health: { identity: { organization: "Linear org" } } },
    ]);
    expect([...names]).toEqual([["clickup:1", "Acme"]]);
    const item = (scopeId: string) => ({ ref: { providerId: "clickup", host: "app.clickup.com", scopeId, containerId: scopeId, id: "86a", kind: "issue" as const }, key: "86a", url: "https://app.clickup.com/t/86a" });
    expect([containerLabel(item("1"), names), containerLabel(item("2"), names), containerLabel(item("1"))]).toEqual(["Acme", "ClickUp", "ClickUp"]);
  });
  it("names a monday.com item's group by its account, never by its numeric id, and keeps it apart from a ClickUp workspace with the same id", () => {
    const names = workspaceNames([
      { providerId: "monday", scopeId: "1", health: { identity: { organization: "Acme on monday" } } },
      { providerId: "clickup", scopeId: "1", health: { identity: { organization: "Acme on ClickUp" } } },
    ]);
    const item = { ref: { providerId: "monday", host: "acme.monday.com", scopeId: "1", containerId: "1", id: "1900000042", kind: "issue" as const }, key: "1900000042", url: "https://acme.monday.com/boards/18/pulses/1900000042" };
    expect([containerLabel(item, names), containerLabel(item)]).toEqual(["Acme on monday", "monday.com"]);
    const link = (id: string) => ({ id, resource: { ...item, ref: { ...item.ref, id }, key: id } }) as unknown as ExternalLink;
    expect(groupLinks([link("1900000042"), link("1900000043")]).map((g) => [g.label, g.links.length])).toEqual([["monday.com", 2]]);
  });
});
