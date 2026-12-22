import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_ORDER_KEY, getTicketViewState, readActivityOrder, resetTicketViewState, setTicketViewState, writeActivityOrder,
} from "./view-state";

afterEach(() => {
  resetTicketViewState();
  vi.unstubAllGlobals();
});

describe("ticket view state", () => {
  it("retains partial changes across tab switches, isolating both workspace and ticket", () => {
    setTicketViewState("a", "1", { documents: { selectedKey: "spec" }, activity: { filter: "docs" } });
    setTicketViewState("a", "1", { connections: { lens: "map" }, files: { filter: "images" } });
    setTicketViewState("a", "1", { documents: { mode: "history" } });
    expect(getTicketViewState("a", "1")).toEqual({
      activity: { filter: "docs", order: "newest" }, connections: { lens: "map" },
      documents: { selectedKey: "spec", mode: "history" }, files: { filter: "images" },
    });
    expect(getTicketViewState("b", "1").connections.lens).toBe("list");
    expect(getTicketViewState("a", "2").activity.filter).toBe("all");
    setTicketViewState("a", "2", { files: { filter: "pdf" } });
    resetTicketViewState("a", "1");
    expect(getTicketViewState("a", "1").documents.selectedKey).toBeUndefined();
    expect(getTicketViewState("a", "2").files.filter).toBe("pdf");
  });

  it("stores only the order across visits and applies later preferences to previously visited tickets", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => values.get(k), setItem: (k: string, v: string) => values.set(k, v) } });
    setTicketViewState("a", "1", { activity: { filter: "comments", order: "oldest" } });
    expect([...values.entries()]).toEqual([[ACTIVITY_ORDER_KEY, "oldest"]]);
    expect(getTicketViewState("b", "2").activity).toEqual({ filter: "all", order: "oldest" });
    resetTicketViewState();
    expect(getTicketViewState("a", "1").activity).toEqual({ filter: "all", order: "oldest" });
    writeActivityOrder("newest");
    expect(getTicketViewState("a", "1").activity.order).toBe("newest");
  });

  it("defaults to newest with invalid or denied storage and remembers the in-memory choice", () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => "unknown" } });
    expect(readActivityOrder()).toBe("newest");
    vi.stubGlobal("window", { get localStorage() { throw new Error("denied"); } });
    expect(readActivityOrder()).toBe("newest");
    writeActivityOrder("oldest");
    expect(getTicketViewState("a", "1").activity.order).toBe("oldest");
  });
});
