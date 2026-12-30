/**
 * Sync now: the flow behind the button in the sync card and in Workspace → Cloud sync, and
 * the three states the button shows. The flow takes its three calls injected, so what it
 * sends, in what order, and what it hands back are pinned without a browser.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SyncNowRow } from "@/components/SyncNowRow";
import { ApiError } from "@/lib/api";
import { offersSyncNow, runSyncNow, syncFailingSentence, type SyncNowDeps } from "./sync-now";
import type { CloudSurfaceReport, HubActionResult, HubCloudReport, HubWorkspaceReport } from "./types";

const REPO = "0e77fa01-1111-2222-3333-444455556666";

const report = (over: Partial<CloudSurfaceReport> = {}): CloudSurfaceReport =>
  ({ state: "automatic", mode: "automatic", repositoryId: REPO, pending: 435, ...over }) as CloudSurfaceReport;

const hub = (rows: Array<Partial<HubWorkspaceReport>>): HubCloudReport =>
  ({ workspaces: rows, counts: {} }) as unknown as HubCloudReport;

function deps(over: Partial<SyncNowDeps> = {}, outcome: Partial<HubActionResult["outcome"]> = {}) {
  const calls: string[] = [];
  const answered = hub([{ slug: "staple", repositoryId: REPO }]);
  const d: SyncNowDeps = {
    workspaces: async () => {
      calls.push("workspaces");
      return hub([
        { slug: "other", repositoryId: "aaaaaaaa-0000-0000-0000-000000000000" },
        { slug: "staple", repositoryId: REPO },
      ]);
    },
    sync: async (target) => {
      calls.push(`sync ${target.slug}`);
      return {
        outcome: { slug: target.slug, action: "sync", status: "ok", detail: "pushed 435, applied 12", at: "2026-11-28T16:00:00.000Z", ...outcome },
        report: answered,
      };
    },
    changed: () => calls.push("changed"),
    ...over,
  };
  return { d, calls, answered };
}

/** Two checkouts of one repository, as `hub-repair.ts` allows. */
const twoCheckouts = async () =>
  hub([
    { slug: "staple", repositoryId: REPO },
    { slug: "staple-wt", repositoryId: REPO },
  ]);

describe("the Sync now flow", () => {
  it("syncs THIS workspace by its slug, then says the status changed", async () => {
    const { d, calls, answered } = deps();
    const result = await runSyncNow(report(), "", d);
    expect(calls).toEqual(["workspaces", "sync staple", "changed"]);
    expect(result.state).toEqual({ phase: "done", ok: true, text: "Synced: pushed 435, applied 12." });
    expect(result.hub).toBe(answered);
  });

  it("on a hub page, syncs the page's own workspace even when another checkout shares its repository", async () => {
    const { d, calls } = deps({ workspaces: twoCheckouts });
    await runSyncNow(report(), "staple-wt", d);
    expect(calls).toContain("sync staple-wt");
    expect(calls).not.toContain("sync staple");
  });

  it("on a one-workspace page, refuses rather than guess between two checkouts of one repository", async () => {
    const { d, calls } = deps({ workspaces: twoCheckouts });
    const result = await runSyncNow(report(), "", d);
    expect(calls.some((call) => call.startsWith("sync"))).toBe(false);
    expect(result.state.ok).toBe(false);
    expect(result.state.text).toContain("staple and staple-wt are checkouts of the same repository");
    expect(calls).toContain("changed");
  });

  it("says a failed sync in the service's own words, and still says the status changed", async () => {
    const { d, calls } = deps({}, { status: "failed", detail: "The sync database is full." });
    const result = await runSyncNow(report(), "", d);
    expect(result.state).toEqual({ phase: "done", ok: false, text: "Sync failed: The sync database is full." });
    expect(calls).toContain("changed");
  });

  it("reports a refused request as a failure rather than throwing", async () => {
    const { d } = deps({
      sync: async () => {
        throw new ApiError(409, { code: "conflict", message: "Another sync is running." });
      },
    });
    const result = await runSyncNow(report(), "", d);
    expect(result.state.ok).toBe(false);
    expect(result.state.text).toMatch(/^Sync failed: /);
  });

  it("does not sync another workspace when this one is not on the list", async () => {
    const { d, calls } = deps({ workspaces: async () => hub([{ slug: "other", repositoryId: "x" }]) });
    const result = await runSyncNow(report(), "", d);
    expect(calls.some((call) => call.startsWith("sync"))).toBe(false);
    expect(result.state.ok).toBe(false);
  });
});

describe("where Sync now is offered", () => {
  it("on a connected workspace in either mode, and never on a disconnected one", () => {
    expect(offersSyncNow(report())).toBe(true);
    expect(offersSyncNow(report({ state: "manual", mode: "manual" }))).toBe(true);
    expect(offersSyncNow(report({ state: "disconnected", mode: "disconnected" }))).toBe(false);
    expect(offersSyncNow(report({ repositoryId: null }))).toBe(false);
    expect(offersSyncNow(null)).toBe(false);
  });
});

describe("the button's three states", () => {
  const row = (state: Parameters<typeof SyncNowRow>[0]["state"]) =>
    renderToStaticMarkup(<SyncNowRow state={state} onPress={() => {}} />);

  it("idle: Sync now, pressable, no result", () => {
    const html = row({ phase: "idle" });
    expect(html).toContain("Sync now");
    expect(html).not.toContain("disabled=\"\"");
    expect(html).not.toContain("data-sync-result");
  });

  it("running: Syncing…, not pressable a second time", () => {
    const html = row({ phase: "running" });
    expect(html).toContain("Syncing…");
    expect(html).toContain("disabled=\"\"");
    expect(html).toContain('aria-busy="true"');
  });

  it("done: the result, announced, marked by how it went", () => {
    const html = row({ phase: "done", ok: false, text: "Sync failed: The sync database is full." });
    expect(html).toContain('data-sync-result="failed"');
    expect(html).toContain('role="status"');
    expect(html).toContain("Sync failed: The sync database is full.");
  });
});

describe("a failing sync in a person's words", () => {
  const NOW = Date.parse("2026-11-28T15:33:16.519Z");

  it.each(["Ask the operator to upgrade your sync service first.", "Upgrade Staple on this computer to sync."])(
    "keeps the protocol remedy visible: %s", message => {
      const at = new Date(NOW).toISOString();
      const text = syncFailingSentence({ attempts: 1, since: at, at, code: "protocol_unsupported", message }, NOW);
      expect(text).toContain(message);
      expect(text).toContain("Sync again after the upgrade.");
    },
  );

  it("since when, how many tries, the cause and the remedy", () => {
    const text = syncFailingSentence(
      { attempts: 93, since: "2026-11-28T06:11:40.000Z", at: "2026-11-28T15:33:16.519Z", code: "unavailable", message: "The sync database is full." },
      NOW,
    );
    expect(text).toBe(
      "Automatic sync has been failing for 9h (93 tries in a row): The sync database is full. Your changes are safe here and go out with the first sync that works. Sync now tries again.",
    );
  });

  it("one failure that retrying cannot fix says when it happened", () => {
    const text = syncFailingSentence(
      { attempts: 1, since: "2026-11-28T15:28:16.519Z", at: "2026-11-28T15:28:16.519Z", code: "auth", message: "The credential was rejected" },
      NOW,
    );
    expect(text).toMatch(/^Automatic sync failed 5 min ago: The credential was rejected\. /);
  });
});
