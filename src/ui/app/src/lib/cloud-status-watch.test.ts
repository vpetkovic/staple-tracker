/**
 * The shell's sync pill reads its scope's status again when a Sync now finishes, and drops
 * any answer that lands after the person moved to another workspace.
 */
import { describe, expect, it } from "vitest";
import { watchCloudStatus, type CloudStatusWatchDeps } from "./cloud-status-watch";
import type { CloudSurfaceReport, HubCloudReport } from "./types";

function harness() {
  const pending: Array<{ ws: string | undefined; resolve: (report: CloudSurfaceReport) => void }> = [];
  const shown: string[] = [];
  const handlers = new Set<() => void>();
  const deps: CloudStatusWatchDeps = {
    status: (ws) => new Promise((resolve) => pending.push({ ws, resolve })),
    workspaces: async () => ({ counts: { connected: 1 } }) as unknown as HubCloudReport,
    onReport: (report) => shown.push(report.repositoryId ?? "?"),
    onHub: () => shown.push("hub"),
    subscribe: (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
  const changed = () => [...handlers].forEach((handler) => handler());
  const answer = (index: number, repositoryId: string) =>
    pending[index]!.resolve({ repositoryId } as CloudSurfaceReport);
  return { deps, pending, shown, changed, answer, handlers };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the shell's sync state", () => {
  it("reads its workspace on show, and again when the cloud status changes", async () => {
    const h = harness();
    watchCloudStatus({ all: false, ws: "alpha" }, h.deps);
    h.changed();
    expect(h.pending.map((read) => read.ws)).toEqual(["alpha", "alpha"]);
    h.answer(1, "repo-alpha");
    await settle();
    expect(h.shown).toEqual(["repo-alpha"]);
  });

  it("drops an answer that lands after the person moved to another workspace", async () => {
    const h = harness();
    const stop = watchCloudStatus({ all: false, ws: "alpha" }, h.deps);
    h.changed(); // a Sync now on alpha finished; its status read is in flight
    stop(); // the person switched to bravo
    watchCloudStatus({ all: false, ws: "bravo" }, h.deps);
    h.answer(2, "repo-bravo");
    h.answer(1, "repo-alpha");
    h.answer(0, "repo-alpha");
    await settle();
    expect(h.shown).toEqual(["repo-bravo"]);
    // And the stopped watch no longer listens.
    expect(h.handlers.size).toBe(1);
  });

  it("on All workspaces reads the hub's list instead", async () => {
    const h = harness();
    watchCloudStatus({ all: true, ws: "" }, h.deps);
    await settle();
    expect(h.shown).toEqual(["hub"]);
    expect(h.pending).toEqual([]);
  });
});
