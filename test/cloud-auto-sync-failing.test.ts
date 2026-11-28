/**
 * Automatic sync that keeps failing says so, with its cause, and a sync that works ends it.
 *
 * Against the fake service, through the real transport: a full sync database answers every
 * push `503 unavailable`, which is what the deployed Worker did for nine hours while the
 * popup said "435 waiting to send" in a neutral grey.
 */
import { afterEach, describe, expect, it } from "vitest";
import { AutoSyncScheduler } from "../src/core/cloud/auto-sync.js";
import { readAutoSyncState } from "../src/core/cloud/auto-state.js";
import { setConsent } from "../src/core/cloud/connection.js";
import { describeHubReport, hubCloudReport } from "../src/core/cloud/hub-surface.js";
import { localCloudStatus } from "../src/core/cloud/status.js";
import { cloudSurfaceReport } from "../src/core/cloud/surface.js";
import { syncRepository } from "../src/core/cloud/sync.js";
import { FakeSyncServer } from "./fixtures/fake-sync-server.js";
import { Fleet } from "./fixtures/sync-machines.js";

const REPO = "5eed0000-0000-4000-8000-0000000000b7";

let fleet: Fleet | null = null;
afterEach(() => {
  fleet?.close();
  fleet = null;
});

describe("automatic sync against a service that keeps refusing", () => {
  it("is quiet for two runs, failing on the third, and cleared by a manual sync", async () => {
    const clock = { now: Date.parse("2026-11-28T06:11:00.000Z") };
    const server = new FakeSyncServer({ repositoryId: REPO });
    server.now = () => clock.now;
    fleet = new Fleet(server, REPO);
    const a = fleet.machine("a");
    await a.sync();
    a.store.createIssue({ title: "Waiting to send" });
    setConsent(a.home, REPO, { auto: true });
    server.failNext = { route: "POST /v1/repos/:id/ops", times: 3, status: 503, code: "unavailable" };

    const scheduler = new AutoSyncScheduler({
      home: a.home,
      now: () => clock.now,
      random: () => 0.5,
      syncImpl: syncRepository,
      fetchImpl: server.fetch,
    });
    const report = () => cloudSurfaceReport(localCloudStatus(a.home, REPO, { now: clock.now }), a.db);
    let waitingUntil = 0;
    const run = async () => {
      expect((await scheduler.request({ db: a.db, repositoryId: REPO }, "post-write")).status).toBe("failed");
      waitingUntil = Date.parse(readAutoSyncState(a.home, REPO).nextEligibleAt!);
      clock.now = waitingUntil + 1;
    };

    await run();
    await run();
    expect(report().failure).toBeNull();
    expect(hubCloudReport(a.home, { now: clock.now }).counts.failing).toBe(0);

    await run();
    const failing = report();
    expect(failing.failure?.code).toBe("sync_failing");
    expect(failing.autoSyncFailing).toMatchObject({
      attempts: 3,
      code: "unavailable",
      since: "2026-11-28T06:11:00.000Z",
    });
    expect(failing.pending).toBeGreaterThan(0);
    const hub = hubCloudReport(a.home, { now: clock.now });
    expect(hub.counts.failing).toBe(1);
    expect(hub.workspaces.find((row) => row.repositoryId === REPO)!.autoSyncFailing?.attempts).toBe(3);
    // Inside the wait, the line says failing, and not the wait as well.
    const inWait = describeHubReport(hubCloudReport(a.home, { now: waitingUntil - 1_000 }));
    expect(inWait).toContain("[auto, sync failing since 2026-11-28T06:11:00.000Z]");
    expect(inWait).not.toContain("waiting until");

    // Sync now: a manual sync, and the service is answering again.
    await a.sync();
    expect(report().failure).toBeNull();
    expect(report().autoSyncFailing).toBeNull();
    expect(hubCloudReport(a.home, { now: clock.now }).counts.failing).toBe(0);
  });
});
