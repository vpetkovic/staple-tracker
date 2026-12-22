import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  onOpenDetailTab, openActivityComment, openDetailTab, openTabOnArrival,
  resolveTabAlias, resolveTabIntent, takeArrivalIntent, takeArrivalTab, takePendingDocumentKey,
} from "./open-tab";

describe("opening drawer tabs", () => {
  beforeEach(() => { vi.stubGlobal("window", new EventTarget()); });
  afterEach(() => {
    takeArrivalTab("");
    takePendingDocumentKey("");
    vi.unstubAllGlobals();
  });

  it("sends composer focus even on repeated requests and unsubscribes", () => {
    const received = vi.fn();
    const unsubscribe = onOpenDetailTab(received);
    openActivityComment();
    openDetailTab("activity", { focusComment: true });
    unsubscribe();
    openActivityComment();
    expect(received).toHaveBeenCalledTimes(2);
    expect(received).toHaveBeenCalledWith("activity", { focusComment: true });
  });

  it("keeps positional pins single-use and tied to the right issue", () => {
    const ids: string[] = [];
    const unsubscribe = onOpenDetailTab(id => ids.push(id));
    openDetailTab("documents", "worklog", "A");
    expect(takePendingDocumentKey("B")).toBeNull();
    expect(takePendingDocumentKey("A")).toBeNull();
    openDetailTab("files");
    expect(ids).toEqual(["documents", "files"]);
    unsubscribe();
    openTabOnArrival("A", "documents", "plan");
    expect(takeArrivalTab("A")).toBe("documents");
    expect(takePendingDocumentKey("A")).toBe("plan");
    expect(takePendingDocumentKey("A")).toBeNull();
  });

  it("consumes each arrival with its options, even if another issue mounts first", () => {
    openTabOnArrival("A", "activity", { focusComment: true });
    expect(takeArrivalIntent("B")).toBeNull();
    expect(takeArrivalIntent("A")).toBeNull();
    openTabOnArrival("A", "relations", { anchor: "pr", lens: "list" });
    expect(takeArrivalIntent("A")).toEqual({ tabId: "relations", anchor: "pr", lens: "list" });
    expect(takeArrivalTab("A")).toBeNull();
  });

  it("prefers a real tab and applies the alias only once it is absent", () => {
    const relations = [{ id: "relations" }];
    for (const [id, target] of [
      ["map", { tabId: "relations", lens: "map" }],
      ["external-links", { tabId: "relations", anchor: "external-links" }],
    ] as const) {
      expect(resolveTabAlias(id)).toEqual(target);
      expect(resolveTabIntent([...relations, { id }], id)).toEqual({ tabId: id });
      expect(resolveTabIntent(relations, id)).toEqual(target);
    }
    expect(resolveTabIntent([{ id: "idea-connections" }], "map")).toEqual({ tabId: "idea-connections", lens: "map" });
    expect(resolveTabIntent([{ id: "plan" }], "map")).toBeNull();
    expect(resolveTabIntent(relations, "unknown")).toBeNull();
  });
});
