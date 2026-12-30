import { expect, it } from "vitest";
import { providerName } from "./link-state";
import { groupResults } from "./link-dialog/logic";
import type { MappingTarget } from "../../../../core/integrations/mapping";
import type { ExternalResource } from "./model";

it("names a missing plugin from its id and groups saved copies by exact container id", () => {
  expect(providerName("cedar.tiny-issues/issues")).toBe("Tiny issues");
  expect(providerName("acme.tools/cards")).toBe("Cards");
  const ref = { providerId: "acme.tools/cards", scopeId: "coast", host: "cards.example", containerId: "A", kind: "issue", id: "1" };
  const item = { ref, key: "C-1", id: "saved" } as ExternalResource;
  for (const kind of ["board", "list", "space", "project", "team", "repository"] as const) {
    const target: MappingTarget = { ...ref, kind, url: null, key: "selected", name: "Collection", connectionId: null };
    const answer = { cached: [{ item, associations: [] }], remote: [] };
    expect(groupResults([answer], [target])[0]?.key).toBe("target:selected");
    expect(groupResults([answer], [{ ...target, containerId: "a" }])[0]?.key).not.toBe("target:selected");
  }
});
