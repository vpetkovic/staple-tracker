/**
 * The edited workspace's envelope across refetches, failures, workspace switches and writes.
 * See target-settings.ts for the three rules; each `it` below is one of them.
 */
import { describe, expect, it } from "vitest";
import type { WorkspaceSettingsEnvelope } from "../lib/settings";
import { NOTHING_HELD, settleRead, settleWrite, targetView } from "./target-settings";

const envelope = (workspace: string, label: string) =>
  ({ workspace, statuses: [{ id: "todo", label }] }) as unknown as WorkspaceSettingsEnvelope;
const boom = new Error("Could not reach the server");

describe("the edited workspace's settings", () => {
  it("keeps the last good envelope when a refetch fails, and says it is stale", () => {
    const loaded = settleRead(NOTHING_HELD, { target: "alpha", writes: 0 }, { settings: envelope("alpha", "To do") });
    const failed = settleRead(loaded, { target: "alpha", writes: 0 }, { error: boom });
    expect(targetView(failed, "alpha")).toEqual({ settings: envelope("alpha", "To do"), error: boom, stale: true });
    // The next good read clears it.
    const recovered = settleRead(failed, { target: "alpha", writes: 0 }, { settings: envelope("alpha", "Open") });
    expect(targetView(recovered, "alpha")).toEqual({ settings: envelope("alpha", "Open"), error: undefined, stale: false });
  });

  it("blocks with the error when the first read after switching workspaces fails", () => {
    const alpha = settleRead(NOTHING_HELD, { target: "alpha", writes: 0 }, { settings: envelope("alpha", "To do") });
    // The picker moved to beta and beta's first read failed: beta says so (with Retry), never a skeleton forever.
    const failed = settleRead(alpha, { target: "beta", writes: 0 }, { error: boom }, "beta");
    expect(targetView(failed, "beta")).toEqual({ settings: null, error: boom, stale: false });
  });

  it("blocks only when the very first read fails", () => {
    const failed = settleRead(NOTHING_HELD, { target: "alpha", writes: 0 }, { error: boom });
    expect(targetView(failed, "alpha")).toEqual({ settings: null, error: boom, stale: false });
  });

  it("never shows one workspace's failure on another", () => {
    const failed = settleRead(NOTHING_HELD, { target: "alpha", writes: 0 }, { error: boom });
    // The picker moved to beta; its read has not answered yet.
    expect(targetView(failed, "beta")).toEqual({ settings: null, error: undefined, stale: false });
    // And alpha's envelope never stands in for beta's.
    const alpha = settleRead(NOTHING_HELD, { target: "alpha", writes: 0 }, { settings: envelope("alpha", "To do") });
    expect(targetView(alpha, "beta").settings).toBeNull();
    // A late failure for alpha after beta loaded does not touch beta.
    const beta = settleRead(alpha, { target: "beta", writes: 0 }, { settings: envelope("beta", "Backlog") });
    const late = settleRead(beta, { target: "alpha", writes: 0 }, { error: boom }, "beta");
    expect(targetView(late, "beta").error).toBeUndefined();
    expect(targetView(late, "beta").settings).toEqual(envelope("beta", "Backlog"));
  });

  it("drops a read that started before a write and answered after it", () => {
    const loaded = settleRead(NOTHING_HELD, { target: "alpha", writes: 0 }, { settings: envelope("alpha", "To do") });
    // A poll read starts (writes = 0), then the person saves and the write answers first.
    const written = settleWrite(loaded, "alpha", envelope("alpha", "Ready"));
    const late = settleRead(written, { target: "alpha", writes: 0 }, { settings: envelope("alpha", "To do") });
    expect(targetView(late, "alpha").settings).toEqual(envelope("alpha", "Ready"));
    // A read started after the write is taken.
    const fresh = settleRead(late, { target: "alpha", writes: 1 }, { settings: envelope("alpha", "Ready!") });
    expect(targetView(fresh, "alpha").settings).toEqual(envelope("alpha", "Ready!"));
  });

  it("asks nothing and shows nothing when no workspace is chosen", () => {
    expect(targetView(NOTHING_HELD, "")).toEqual({ settings: null, error: undefined, stale: false });
  });
});
