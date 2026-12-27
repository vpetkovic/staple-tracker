import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RoiResponse, WrappedReport } from "../src/core/analytics/contract.js";
import { Hub } from "../src/core/hub.js";
import { setClock } from "../src/core/types.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

const NOW = "2025-01-01T02:00:00.000Z"; // Still December in New York.
const WRAPPED = "/api/analytics/wrapped";
const peakTickets: Pick<WrappedReport["peakLanes"][number], "workspace" | "prefix" | "identifier">[] = [];
let home: string;
let hub: UiHandle;
let single: UiHandle;

function request(ui: UiHandle, path: string, method = "GET", authenticated = true) {
  const origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  return fetch(origin + path, { method, headers: authenticated ? { "x-staple-token": ui.token, origin } : {} });
}

async function get(ui: UiHandle, path: string) {
  const response = await request(ui, path);
  expect(response.status).toBe(200);
  return response.json();
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-wrapped-http-"));
  vi.stubEnv("STAPLE_HOME", home);
  let clock = Date.UTC(2024, 11, 1);
  setClock(() => clock);
  for (const slug of ["alpha", "beta"]) {
    const { store } = initWorkspace({ global: true, slug });
    try {
      for (let day = 1; day <= (slug === "alpha" ? 5 : 1); day++) {
        clock = Date.UTC(2024, 11, day, 12);
        const { id, identifier } = store.createIssue({ title: `Build ${day}`, estimatedSeconds: 7200 });
        if (day === 1) peakTickets.push({ workspace: slug, prefix: store.prefix, identifier });
        store.checkoutIssue(id, "worker", undefined, { attempt: { harness: "claude_code", model: "claude-opus-5-5" } });
        clock += 3_600_000;
        store.updateIssue(id, { status: "done" }, "worker");
      }
      if (slug === "alpha") {
        store.db.exec(`
          INSERT INTO issues (id,identifier,title,normalized_title,status,kind,created_at,updated_at,completed_at,acceptance_criteria)
            VALUES ('goal','ALPHA-99','Release','release','done','milestone','2024-12-01','2024-12-05','2024-12-05','["ship","verify"]');
          INSERT INTO milestone_criterion_marks (milestone_id,position,criterion,verdict,marked_by,marked_at)
            VALUES ('goal',1,'ship','met','worker','2024-12-05');
          INSERT INTO runs (id,actor,scope_kind,scope_key,state,started_at,updated_at,ended_at)
            VALUES ('batch','worker','queue','queue','ended','2024-12-01T12:00Z','2024-12-01T13:15Z','2024-12-01T13:15Z');
          INSERT INTO run_tickets (run_id,seq,issue_id,identifier,taken_at,outcome,recorded_at)
            SELECT 'batch',1,id,identifier,started_at,'done',completed_at FROM issues WHERE title='Build 1';
        `);
      }
    } finally {
      store.db.close();
    }
  }
  clock = Date.parse(NOW);
  const ledger = Hub.open();
  try {
    ledger.db.exec(`
      INSERT INTO usage_requests (request_key, harness, session_ref, observed_at, total_tokens, source)
        VALUES ('request', 'host', 'session', '2025-01-01T01:00:00.000Z', 120, 'host');
      INSERT INTO usage_session_costs (harness, session_ref, source, currency, observed_at, cost_amount, cost_provenance)
        VALUES ('host', 'session', 'host', 'USD', '2025-01-01T01:01:00.000Z', 3, 'reported');
    `);
  } finally {
    ledger.close();
  }
  hub = startUiServer({ port: 0, hub: true });
  single = startUiServer({ port: 0, hub: false, ws: "alpha" });
  await Promise.all([once(hub.server, "listening"), once(single.server, "listening")]);
}, 60_000);

afterAll(() => {
  hub?.close();
  single?.close();
  setClock(null);
  vi.unstubAllEnvs();
  if (home) rmSync(home, { recursive: true, force: true });
});

describe("GET /api/analytics/wrapped/years", () => {
  it("uses the server clock and returns the completed hub promo in January", async () => {
    const year = { year: 2024, complete: true, from: "2024-01-01", to: "2024-12-31", done: 6, activeDays: 5, agentHours: 6, promoEligible: true };
    expect(await get(hub, `${WRAPPED}/years?now=2030-06-01`)).toMatchObject({
      asOf: NOW, currentYear: 2025, scope: { kind: "hub" }, years: [year], promo: {
        ...year, state: "complete", months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6], streak: 5, workspacesActive: 2,
      },
    });
  });

  it("scopes eligibility to the requested workspace", async () => {
    expect(await get(hub, `${WRAPPED}/years?scope=beta`)).toMatchObject({
      scope: { kind: "workspace", workspaces: [{ slug: "beta" }] }, years: [{ year: 2024, done: 1, promoEligible: false }], promo: null,
    });
  });

  it("returns a live December promo for the single workspace in its requested zone", async () => {
    expect(await get(single, `${WRAPPED}/years?tz=America/New_York`)).toMatchObject({
      currentYear: 2024, scope: { kind: "workspace", workspaces: [{ slug: "alpha" }] },
      years: [{ year: 2024, complete: false, done: 5 }], promo: {
        year: 2024, state: "live", done: 5, activeDays: 5, promoEligible: true,
        months: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5], streak: 5, workspacesActive: 1,
      },
    });
  });
});

describe("GET /api/analytics/wrapped", () => {
  it("defaults to overall and limits the report and local usage to the requested year", async () => {
    expect(await get(hub, `${WRAPPED}?year=2024`)).toMatchObject({
      asOf: NOW, year: 2024, edition: "overall", complete: true, scope: { kind: "hub" },
      period: { from: "2024-01-01", to: "2024-12-31", days: 366, tz: "UTC" },
      headline: { done: 6, agentHours: 6 }, shareOfHub: null, localUsage: null,
    });
  });

  it("returns calendar counts, peak lanes, outcomes and estimate pairs from the same workspace rows", async () => {
    const report = await get(hub, `${WRAPPED}?year=2024`) as WrappedReport;
    expect(report.dailyDone).toHaveLength(366);
    expect(report.dailyDone.slice(335, 341)).toEqual([2, 1, 1, 1, 1, 0]);
    expect(report.months.map((m) => m.previousDone)).toEqual(Array(12).fill(null));
    expect(report.peakMoment).toEqual({ windowStart: "2024-12-01T10:30:00.000Z", windowMinutes: 180, peakMinute: 90 });
    expect(report.peakLanes).toEqual(peakTickets.map((ticket) => ({
      ...ticket, agent: "worker", startMinute: 90, endMinute: 150,
    })));
    expect(report.milestones.items).toMatchObject([{ identifier: "ALPHA-99", criteriaTotal: 2, criteriaVerified: 1 }]);
    expect(report.autopilot).toMatchObject({ longestRunId: "batch", longestRunTickets: 1, longestRunHours: 1.25 });
    expect(report.ai.calibrationBins.map((bin) => bin.count)).toEqual([0, 0, 6, 0, 0, 0]);
    const ytd = await get(hub, `${WRAPPED}?year=2025`) as WrappedReport;
    expect(ytd.dailyDone).toEqual([0]);
    expect(ytd.peakMoment).toBeNull();
    expect(ytd.peakLanes).toEqual([]);
  });

  it("joins the AI edition to this computer's hub ledger in the requested zone", async () => {
    expect(await get(hub, `${WRAPPED}?scope=hub&year=2024&edition=ai&tz=America/New_York`)).toMatchObject({
      edition: "ai", complete: false, period: { tz: "America/New_York" }, ai: { workerHours: 6 },
      localUsage: { scope: "this_computer", since: "2024-12-31", requestsCount: 1, totalTokens: 120, recordedCost: 3, currency: "USD", heaviestDay: { date: "2024-12-31" } },
    });
  });

  it("joins a workspace to its share of the hub and the same annual ROI as the ROI route, without local usage", async () => {
    const query = "scope=beta&tz=America/New_York";
    const roi = await get(hub, `/api/analytics/roi?${query}&from=2024-01-01&to=2024-12-31`) as RoiResponse;
    expect(await get(hub, `${WRAPPED}?${query}&year=2024&edition=workspace`)).toMatchObject({
      edition: "workspace", scope: { kind: "workspace", workspaces: [{ slug: "beta" }] }, headline: { done: 1 },
      shareOfHub: { rank: 2, of: 2, doneShare: 1 / 6, agentHoursShare: 1 / 6, hubDone: 6, hubAgentHours: 6 }, localUsage: null,
      roi: { measured: roi.measured, planned: roi.planned, currency: roi.model.model.scenario.currency, mode: roi.model.model.scenario.mode },
    });
  });

  it("uses the single workspace as its own denominator even when the machine has a hub", async () => {
    expect(await get(single, `${WRAPPED}?year=2024&edition=overall&tz=America/New_York`)).toMatchObject({
      scope: { kind: "workspace" }, shareOfHub: { rank: 1, of: 1, doneShare: 1, agentHoursShare: 1, hubDone: 5, hubAgentHours: 5 }, localUsage: null,
    });
  });

  it.each(["", "year=", "year=2024.5", "year=2e3", "year=1000", "year=2026", "year=2025&tz=America/New_York"])(
    "rejects missing, malformed or out-of-range years (%s)", async (query) => {
      const response = await request(hub, `${WRAPPED}?${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "validation", message: expect.stringMatching(/year/), retryable: false });
    },
  );

  it.each(["", "team"])("rejects an unsupported edition (%s)", async (edition) => {
    const response = await request(hub, `${WRAPPED}?year=2024&edition=${edition}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "validation", message: expect.stringMatching(/edition/) });
  });
});

describe.each([`${WRAPPED}/years`, `${WRAPPED}?year=2024`])("%s", (path) => {
  it("requires a token and permits GET only", async () => {
    expect((await request(hub, path, "GET", false)).status).toBe(401);
    expect((await request(hub, path, "POST")).status).toBe(405);
  });

  it("distinguishes an invalid time zone from a missing workspace", async () => {
    const query = path.includes("?") ? "&" : "?";
    const zone = await request(hub, path + query + "tz=Mars/Olympus");
    expect(zone.status).toBe(400);
    expect(await zone.json()).toMatchObject({ code: "validation", message: expect.stringMatching(/IANA/) });
    expect((await request(hub, path + query + "scope=nowhere")).status).toBe(404);
  });
});
