import { describe, expect, it } from "vitest";
import { backInDrawer, emptyDrawer, rememberTab, visitDrawer } from "./drawer-history";

const app = { workspace: "app", ref: "APP-3" };
const sdk = { workspace: "sdk", ref: "cd54f644-a93e-4072-bd41-d0bde794c5cb" };

describe("drawer history", () => {
  it("retraces a chain across workspaces with the loaded identifiers, pins and tabs", () => {
    const first = rememberTab(visitDrawer(emptyDrawer, app), "app-id", "APP-3", "relations");
    const second = rememberTab(visitDrawer(first, sdk), sdk.ref, "SDK-3", "documents");
    const third = visitDrawer(second, { workspace: "sdk", ref: "SDK-4" });
    expect(third.stack).toEqual([
      { ...app, id: "app-id", label: "APP-3", tab: "relations" },
      { ...sdk, id: sdk.ref, label: "SDK-3", tab: "documents" },
    ]);
    expect(backInDrawer(third)).toEqual(second);
    expect(backInDrawer(second)).toEqual(first);
    expect(backInDrawer(first)).toBe(first);
  });

  it("ignores pinning, aliases and repeated opens but distinguishes workspaces", () => {
    const loaded = rememberTab(visitDrawer(emptyDrawer, sdk), sdk.ref, "SDK-3", "relations");
    const pinned = visitDrawer(loaded, { ...sdk, id: sdk.ref });
    const alias = visitDrawer(pinned, { workspace: "sdk", ref: "SDK-3" });
    expect(visitDrawer(alias, sdk).stack).toEqual([]);
    expect(visitDrawer(loaded, { ...sdk, workspace: "app" }).stack).toEqual([loaded.current]);
  });

  it("never displays an unloaded UUID and forgets the whole visit on close or promotion", () => {
    const history = visitDrawer(visitDrawer(emptyDrawer, sdk), app);
    expect(history.stack[0]?.label).toBe("previous ticket");
    expect(history.current?.label).toBe("APP-3");
    const closed = visitDrawer(history, null);
    expect(closed).toEqual(emptyDrawer);
    expect(visitDrawer(closed, app).stack).toEqual([]);
  });

  it("keeps only the last 50 steps, including intentional return visits", () => {
    let history = emptyDrawer;
    for (let i = 0; i < 52; i++) history = visitDrawer(history, { ...app, ref: "APP-" + i });
    expect(history.stack).toHaveLength(50);
    expect(history.stack[0]?.ref).toBe("APP-1");
    expect(visitDrawer(history, { ...app, ref: "APP-50" }).stack.at(-1)?.ref).toBe("APP-51");
  });

  it("opens a new ticket on the tab the caller carries, and Back restores the exact ticket and tab", () => {
    const reading = rememberTab(visitDrawer(emptyDrawer, app), "app-id", "APP-3", "activity");
    const next = visitDrawer(reading, { workspace: "app", ref: "APP-4" }, "activity");
    expect(next.current?.tab).toBe("activity");
    // The next ticket has no such tab: the panel shows its first and reports it.
    const shown = rememberTab(next, "app-4", "APP-4", "overview");
    expect(shown.current?.tab).toBe("overview");
    expect(backInDrawer(shown).current).toEqual({ ...app, id: "app-id", label: "APP-3", tab: "activity" });
  });

  it("starts any other new ticket on Overview, and ignores a carried tab for the ticket already shown", () => {
    const reading = rememberTab(visitDrawer(emptyDrawer, app), "app-id", "APP-3", "activity");
    expect(visitDrawer(reading, { workspace: "app", ref: "APP-9" }).current?.tab).toBe("overview");
    expect(visitDrawer(reading, app, "documents")).toBe(reading);
  });
});
