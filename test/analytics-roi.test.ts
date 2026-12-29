/**
 * The ROI read (`readRoi`) across two workspaces with roles billed two ways: each bill follows
 * the work billed that way, a single workspace carries only its share of each, and the
 * missing-API-bill caveat looks at the months API-billed work actually ran.
 *
 * Histories are written through real stores at controlled instants; the cost model is saved
 * and read through `home.ts`, as the server does.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCostModel, writeCostModel, type HomeCandidate } from "../src/core/analytics/home.js";
import { readRoi, readWrapped, type AnalyticsScope } from "../src/core/analytics/service.js";
import { recordUsageRequests, requestKeyOf, type UsageRequest } from "../src/core/telemetry/usage-ledger.js";
import { Hub } from "../src/core/hub.js";
import { upsertAccountMapping } from "../src/core/telemetry/account-mappings.js";
import { setBudgetCapture } from "../src/core/telemetry/budget-config.js";
import { openDb } from "../src/core/db.js";
import { migrateWorkspace } from "../src/core/schema.js";
import { WorkspaceStore } from "../src/core/store.js";

let home: string;
let alpha: HomeCandidate;
let beta: HomeCandidate;
const previousHome = process.env.STAPLE_HOME;

function candidate(slug: string): HomeCandidate {
  const db = openDb(":memory:");
  migrateWorkspace(db);
  const prefix = slug.slice(0, 3).toUpperCase();
  return { slug, prefix, store: new WorkspaceStore(db, slug, prefix) };
}

/** One ticket worked for an hour starting at `startIso`. */
function worked(on: HomeCandidate, title: string, startIso: string): void {
  const start = Date.parse(startIso);
  vi.setSystemTime(start);
  const id = on.store.createIssue({ title }).id;
  on.store.checkoutIssue(id, `${on.slug}-agent`);
  vi.setSystemTime(start + 3_600_000);
  on.store.updateIssue(id, { status: "done" }, `${on.slug}-agent`);
}

const scopeOf = (...candidates: HomeCandidate[]): AnalyticsScope => ({
  kind: candidates.length > 1 ? "hub" : "workspace",
  sources: candidates.map((c) => ({ slug: c.slug, prefix: c.prefix, db: c.store.db })),
  refs: candidates.map((c) => ({ slug: c.slug, prefix: c.prefix, available: true })),
});

const MODEL = {
  home: "alpha",
  roles: { roles: [{ id: "engineer", title: "Engineer" }, { id: "writer", title: "Writer" }] },
  roleMapping: {
    types: { engineering: "engineer", design: "engineer", documentation: "writer", research: "engineer", orchestration: "engineer" },
    rules: [],
  },
};
const PROFILE = { director: { title: "You", hourlyRate: 100, hoursPerActiveDay: 8 }, rates: { engineer: 100, writer: 60 } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  home = mkdtempSync(join(tmpdir(), "staple-analytics-roi-"));
  process.env.STAPLE_HOME = home;
  alpha = candidate("alpha");
  beta = candidate("beta");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
});

function roiFor(scope: AnalyticsScope, from: string, to: string) {
  const hub = scopeOf(alpha, beta);
  return readRoi({
    scope: scope.kind === "hub" ? hub : scope,
    hub,
    query: { from, to, tz: "UTC", now: "2026-11-01T00:00:00.000Z" },
    model: readCostModel([alpha, beta], null, home),
  });
}

const save = (write: Record<string, unknown>) =>
  writeCostModel([alpha, beta], { ...MODEL, ...write } as never, { scopeSlug: null, actor: "test", now: "2026-11-01T00:00:00.000Z", home });

describe("each spend line lands whole where it is assigned", () => {
  beforeEach(() => {
    worked(alpha, "Build the importer", "2026-09-10T10:00:00.000Z");
    worked(beta, "Docs for the importer", "2026-09-11T10:00:00.000Z");
    save({
      solo: {
        ...PROFILE,
        entries: [
          { id: "writer-seats", label: "Writer seats", monthlyAmount: 100, quantity: 3, roleId: "writer", from: "2026-09", to: null },
          { id: "team-api", label: "Team API", kind: "api", monthlyAmount: 150, from: "2026-09", to: null },
        ],
      },
    });
  });

  it("puts a role's own lines on its row with the arithmetic, and the rest on the shared row", () => {
    const roi = roiFor(scopeOf(alpha, beta), "2026-09-01", "2026-09-30");
    expect(roi.measured.aiCost).toBeCloseTo(450);
    expect(roi.measured.sharedAiCost).toBeCloseTo(150);
    const writer = roi.measured.byRole.find((role) => role.roleId === "writer")!;
    expect(writer.aiEntries).toEqual([{ id: "writer-seats", label: "Writer seats", kind: "subscription", monthlyAmount: 100, quantity: 3, cost: expect.closeTo(300, 6) }]);
    expect(writer.aiCost).toBeCloseTo(300);
    expect(roi.measured.byRole.find((role) => role.roleId === "engineer")!.aiCost).toBe(0);
    expect(roi.measured.sharedAiEntries).toEqual([{ id: "team-api", label: "Team API", kind: "api", monthlyAmount: 150, quantity: null, cost: expect.closeTo(150, 6) }]);
    // The planned lens carries the same lines, and counts estimated tickets beside tickets.
    expect(roi.planned.byRole.find((role) => role.roleId === "writer")).toMatchObject({ tickets: 1, estimatedTickets: 0, aiCost: expect.closeTo(300, 6) });
  });

  it("charges a single workspace each role's lines by that role's own work, so workspaces add up to the hub", () => {
    const onAlpha = roiFor(scopeOf(alpha), "2026-09-01", "2026-09-30");
    const onBeta = roiFor(scopeOf(beta), "2026-09-01", "2026-09-30");
    expect(onAlpha.basis.share).toBeCloseTo(0.5);
    expect(onAlpha.measured.aiCost + onBeta.measured.aiCost).toBeCloseTo(450);
    // The writer worked only in beta: beta carries all of the writer's seats, alpha none, and
    // alpha lists the writer as absent. Shared spend splits by overall agent-hours.
    expect(onAlpha.measured.byRole.find((role) => role.roleId === "writer")).toMatchObject({ present: false, share: 0, aiCost: 0 });
    expect(onBeta.measured.byRole.find((role) => role.roleId === "writer")).toMatchObject({ present: true, share: 1, aiCost: expect.closeTo(300, 6) });
    expect(onAlpha.measured.sharedAiCost).toBeCloseTo(75);
    for (const roi of [onAlpha, onBeta]) {
      expect(roi.measured.byRole.reduce((sum, role) => sum + role.aiCost, 0) + roi.measured.sharedAiCost).toBeCloseTo(roi.measured.aiCost);
    }
  });
});

describe("a role with finished tickets but no agent time", () => {
  it("is present, and carries its lines by its share of those tickets", () => {
    const closed = (on: HomeCandidate, title: string): void => {
      vi.setSystemTime(Date.parse("2026-09-10T10:00:00.000Z"));
      const id = on.store.createIssue({ title }).id;
      vi.setSystemTime(Date.parse("2026-09-10T12:00:00.000Z"));
      on.store.updateIssue(id, { status: "done" }, "person");
    };
    closed(alpha, "Docs for the importer");
    closed(beta, "Docs for the exporter");
    closed(beta, "Docs for the scheduler");
    save({ solo: { ...PROFILE, entries: [{ id: "writer-seats", label: "Writer seats", monthlyAmount: 300, roleId: "writer", from: "2026-09", to: null }] } });
    const writer = roiFor(scopeOf(alpha), "2026-09-01", "2026-09-30").measured.byRole.find((role) => role.roleId === "writer")!;
    expect(writer).toMatchObject({ present: true, hours: 0, tickets: 1 });
    expect(writer.share).toBeCloseTo(1 / 3);
    expect(writer.aiCost).toBeCloseTo(100);
  });

  it("shares the team's spend by finished tickets too when no agent ran, so the workspaces add up to the hub", () => {
    const closed = (on: HomeCandidate, title: string): void => {
      vi.setSystemTime(Date.parse("2026-09-10T10:00:00.000Z"));
      const id = on.store.createIssue({ title }).id;
      vi.setSystemTime(Date.parse("2026-09-10T12:00:00.000Z"));
      on.store.updateIssue(id, { status: "done" }, "person");
    };
    closed(alpha, "Build one");
    closed(beta, "Build two");
    closed(beta, "Build three");
    save({ solo: { ...PROFILE, entries: [{ id: "team", label: "Team plan", monthlyAmount: 90, from: "2026-09", to: null }] } });
    const hub = roiFor(scopeOf(alpha, beta), "2026-09-01", "2026-09-30").measured.aiCost;
    const parts = [alpha, beta].map((on) => roiFor(scopeOf(on), "2026-09-01", "2026-09-30").measured.aiCost);
    expect(hub).toBeCloseTo(90);
    expect(parts[0]).toBeCloseTo(30);
    expect(parts[0]! + parts[1]!).toBeCloseTo(hub);
  });
});

it("reconciles hub cash with workspace allocations plus idle spend, even without any work", () => {
  save({ solo: { ...PROFILE, entries: [
    { id: "idle", label: "Writer", monthlyAmount: 90, roleId: "writer", from: "2026-09", to: null },
    { id: "shared", label: "Shared", monthlyAmount: 30, from: "2026-09", to: null },
  ] } });
  const read = (...sources: HomeCandidate[]) => roiFor(scopeOf(...sources), "2026-09-01", "2026-09-30");
  expect(read(alpha, beta).basis.unallocatedAiSpendHub).toBeCloseTo(120);
  worked(alpha, "Build the importer", "2026-09-10T10:00:00.000Z");
  const hub = read(alpha, beta);
  expect(hub.basis.unallocatedAiSpendHub).toBeCloseTo(90);
  for (const lens of ["measured", "planned"] as const) {
    expect(hub[lens].byRole.find(role => role.roleId === "writer")).toMatchObject({ present: false, value: 0, aiCost: expect.closeTo(90) });
    expect(hub[lens].aiCost).toBeCloseTo(120);
    expect(hub[lens].totalCost).toBeCloseTo(920);
    expect(read(alpha)[lens].aiCost + read(beta)[lens].aiCost + hub.basis.unallocatedAiSpendHub).toBeCloseTo(hub[lens].aiCost);
  }
});

it("prorates actual hours by calendar day and only estimates uncovered months from hub activity", () => {
  worked(alpha, "Build the importer", "2026-09-30T10:00:00.000Z");
  worked(beta, "Build the exporter", "2026-10-01T10:00:00.000Z");
  save({ solo: { ...PROFILE, entries: [], director: { ...PROFILE.director, monthlyHours: { "2026-09": 60, "2026-11": 0 } } } });
  const read = (...sources: HomeCandidate[]) => roiFor(scopeOf(...sources), "2026-09-29", "2026-10-02");
  expect(read(alpha, beta).basis.directorHoursHub).toBeCloseTo(4 + 8);
  expect(read(alpha).measured.director.cost).toBeCloseTo(600);
  expect(roiFor(scopeOf(alpha, beta), "2026-09-01", "2026-09-15").planned.director.hours).toBeCloseTo(30);
});

describe("no AI spend", () => {
  it("is said when the profile in use has nothing that costs anything in the period, as for a fresh company", () => {
    worked(alpha, "Build the importer", "2026-09-10T10:00:00.000Z");
    const codes = () => roiFor(scopeOf(alpha, beta), "2026-09-01", "2026-09-30").caveats.map((caveat) => caveat.code);
    // The shipped solo profile has one $200 subscription; a fresh company profile has none.
    expect(codes()).not.toContain("no_ai_spend");
    save({ scenario: { mode: "company", currency: "USD" } });
    expect(codes()).toContain("no_ai_spend");
    save({ company: { ...PROFILE, entries: [{ id: "seats", label: "Seats", monthlyAmount: 30, quantity: 0, from: "2026-09", to: null }] } });
    expect(codes()).toContain("no_ai_spend");
    save({ company: { ...PROFILE, entries: [{ id: "bill", label: "API bill", kind: "api", monthlyAmount: 500, from: "2026-09", to: null }] } });
    expect(codes()).not.toContain("no_ai_spend");
  });
});

describe("moving the model", () => {
  it("carries spend entries as they were stored, without writing the read-time defaults into them", () => {
    writeCostModel(
      [alpha, beta],
      { home: "alpha", solo: { ...PROFILE, entries: [{ id: "plan", label: "Plan", monthlyAmount: 100, from: "2026-09", to: null }] } },
      { scopeSlug: null, actor: "test", now: "2026-11-01T00:00:00.000Z", home },
    );
    // Read with its kind, quantity and role...
    expect(readCostModel([alpha, beta], null, home).model.solo.entries[0]).toMatchObject({ kind: "subscription", quantity: 1, roleId: null });
    writeCostModel([alpha, beta], { home: "beta" }, { scopeSlug: null, actor: "test", now: "2026-11-01T00:01:00.000Z", home });
    // ...but stored as it was written.
    const stored = beta.store.db.prepare("SELECT value FROM meta WHERE key = 'setting:analytics.solo'").get() as { value: string };
    const entry = JSON.parse(stored.value).value.entries[0];
    for (const field of ["kind", "quantity", "roleId"]) expect(entry).not.toHaveProperty(field);
  });
});

it("allows confirmed free months after a historical bill without erasing its cost", () => {
  save({ solo: { ...PROFILE, spendConfirmedFree: true, entries: [
    { id: "old", label: "Ended", monthlyAmount: 30, from: "2026-09", to: "2026-09" },
  ] } });
  expect(roiFor(scopeOf(alpha, beta), "2026-10-01", "2026-10-31").planned).toMatchObject({ aiCost: 0, spendStatus: "confirmed" });
  expect(roiFor(scopeOf(alpha, beta), "2026-09-01", "2026-10-31").planned.aiCost).toBe(30);
});

it("counts a synced invoice once without local telemetry, prorating by calendar day", () => {
  save({ solo: { ...PROFILE, entries: [{ id: "bill", kind: "api", label: "API", monthlyAmount: 150,
    accountIds: ["stable"], costSource: "automatic", from: "2026-09", to: null, invoices: [{ month: "2026-09", amount: 90 }] }] } });
  const roi = roiFor(scopeOf(alpha, beta), "2026-09-01", "2026-09-10");
  expect(roi.expenditure.entries[0]).toMatchObject({ cashCost: 30, invoiceAmount: 90, localOnly: false,
    allocationMethod: "calendar_days", provenance: ["invoice"] });
  expect(roi.measured.aiCost).toBe(30);
  expect(roi.planned.aiCost).toBe(30);
});

describe("billing evidence from a local hub", () => {
  let ledger: Hub;
  const base = { label: "Plan", from: "2026-09", to: null, monthlyAmount: 0 };
  const api = { ...base, id: "api", accountIds: ["bill"], kind: "api", costSource: "automatic" };
  const invoice = { ...api, invoices: [{ month: "2026-09", amount: 120 }] };
  beforeEach(() => {
    setBudgetCapture(home, true);
    ledger = Hub.openAt(home);
    for (const [accountId, billingMode] of Object.entries({ bill: "pay_as_you_go", seat: "subscription", second: "subscription", included: "free" })) {
      upsertAccountMapping(ledger.db, { accountId, providerId: "openai", billingMode, costAccountId: accountId });
    }
  });
  afterEach(() => ledger.close());
  let serial = 0;
  function request(account: string, amount: number | null, workspace: string | null, day = "05", currency = "USD") {
    const key = String(++serial);
    ledger.db.prepare(`INSERT INTO usage_requests(request_key,harness,session_ref,observed_at,source,total_tokens,
      cost_amount,cost_currency,cost_provenance,provider_id,account_id,workspace_slug)
      VALUES (?,'codex',?,?,'host',10,?,?,?,'openai',?,?)`).run(key, key, `2026-09-${day}T12:00:00.000Z`,
      amount, amount === null ? null : currency, amount === null ? null : "reported", account, workspace);
  }
  function read(scope = scopeOf(alpha, beta), to = "30") {
    return readRoi({ scope, hub: scopeOf(alpha, beta), hubDb: ledger.db, model: readCostModel([alpha, beta], null, home),
      query: { from: "2026-09-01", to: "2026-09-" + to, tz: "UTC", now: "2026-11-01T00:00:00.000Z" } });
  }
  function tokens(accountId: string, overrides: Partial<UsageRequest> = {}) {
    const sessionRef = String(++serial).padStart(16, "0");
    expect(recordUsageRequests(home, [{
      requestKey: requestKeyOf("codex", sessionRef, "response"), harness: "codex", sessionRef,
      observedAt: "2026-09-05T12:00:00.000Z", source: "codex_rollout", providerId: "openai", accountId,
      workspaceSlug: "alpha", model: "gpt-6-astra", inputTokens: 100_000, cacheReadTokens: 40_000,
      cacheWriteTokens: null, outputTokens: 10_000, reasoningTokens: 6_000, totalTokens: 150_000, ...overrides,
    }])).toBe(true);
  }
  const seat = { ...base, id: "sub", label: "Codex Pro", accountIds: ["seat"], monthlyAmount: 20 };

  it("values Codex rollouts once for subscription leverage while charging only the fee", () => {
    tokens("seat");
    save({ solo: { ...PROFILE, entries: [seat] } });
    const roi = read();
    // $1 fresh + $0.04 cache reads + $0.50 output, including the 6,000 reasoning tokens.
    expect(roi.expenditure).toMatchObject({ apiEquivalentValue: 1.54, leverage: 1.54 / 20, apiCost: 0,
      entries: [{ usageBySource: { model_priced: 1.54 }, provenance: ["manual"] }] });
    expect(roi.planned.aiCost).toBe(20);
    expect(roi.measured.aiCost).toBe(20);
  });

  it("uses estimates for automatic API spend in Return and Wrapped until the invoice replaces them", () => {
    tokens("bill");
    save({ solo: { ...PROFILE, entries: [api] } });
    expect(read().expenditure.entries[0]).toMatchObject({ cashCost: 1.54, provenance: ["estimated"], localOnly: true });
    const scope = scopeOf(alpha, beta);
    const wrapped = readWrapped({ scope, hub: scope, hubDb: ledger.db, model: readCostModel([alpha, beta], null, home),
      query: { year: 2026, edition: "overall", tz: "UTC", now: "2027-01-01T12:00:00Z" } });
    expect(wrapped.roi?.planned.aiCost).toBe(1.54);
    save({ solo: { ...PROFILE, entries: [invoice] } });
    expect(read().expenditure.entries[0]).toMatchObject({ cashCost: 120, meteredCharges: 1.54,
      usageBySource: { model_priced: 1.54 }, invoiceDifference: 118.46, provenance: ["invoice"], localOnly: false });
  });

  it("keeps provider prices and separates estimated charges by workspace", () => {
    tokens("bill");
    tokens("bill", { source: "host", workspaceSlug: "beta", costAmount: 7, costCurrency: "USD", costProvenance: "reported" });
    tokens("seat", { source: "host", costAmount: 9, costCurrency: "USD", costProvenance: "api_equivalent" });
    save({ solo: { ...PROFILE, entries: [api, seat] } });
    expect(read().expenditure).toMatchObject({ apiCost: 8.54, apiEquivalentValue: 9,
      entries: [{ usageBySource: { model_priced: 1.54, reported: 7 } }, { usageBySource: { api_equivalent: 9 } }] });
    expect(read(scopeOf(alpha)).expenditure.entries[0]).toMatchObject({ cashCost: 1.54, provenance: ["estimated"] });
    expect(read(scopeOf(beta)).expenditure.entries[0]).toMatchObject({ cashCost: 7, provenance: ["reported"] });
  });

  it("leaves unknown models and requests before a rate starts unpriced", () => {
    tokens("bill", { model: "unknown-model" });
    tokens("bill", { observedAt: "2026-09-02T23:59:59.999Z" });
    save({ solo: { ...PROFILE, entries: [api] } });
    const roi = read();
    expect(roi.expenditure.coverage).toMatchObject({ capturedRequests: 2, pricedRequests: 0, unpricedRequests: 2 });
    expect(roi.measured).toMatchObject({ aiCost: 0, spendStatus: "unknown", returnOnTotalCost: null });
  });

  it("uses the ledger total to distinguish inclusive and separate Gemini thoughts", () => {
    upsertAccountMapping(ledger.db, { accountId: "gemini", providerId: "google", billingMode: "pay_as_you_go", costAccountId: "google" });
    const host = { source: "host", harness: "gemini", providerId: "google", model: "gemini-2.5-flash" } as const;
    tokens("gemini", host);
    tokens("gemini", { ...host, totalTokens: 156_000 });
    save({ solo: { ...PROFILE, entries: [{ ...api, accountIds: ["google"] }] } });
    expect(read().planned.aiCost).toBeCloseTo(0.0562 + 0.0712, 6);
  });

  it("replaces charges, prorates by daily spend only with complete pricing, and keeps window diagnostics local", () => {
    request("bill", 10, "alpha");
    request("bill", 70, "beta", "22");
    save({ solo: { ...PROFILE, entries: [invoice] } });
    expect(read().expenditure.entries[0]).toMatchObject({ cashCost: 120, meteredCharges: 80, invoiceDifference: 40, localOnly: false });
    const partial = read(scopeOf(alpha, beta), "10");
    expect(partial.expenditure.entries[0]).toMatchObject({ cashCost: 15, meteredCharges: 10, invoiceDifference: 40, allocationMethod: "daily_spend" });
    expect(partial.expenditure.coverage).toMatchObject({ capturedRequests: 1, pricedRequests: 1 });
    request("bill", null, "beta", "25");
    expect(read(scopeOf(alpha, beta), "10").expenditure.entries[0]).toMatchObject({ cashCost: 40, allocationMethod: "calendar_days" });
    save({ solo: { ...PROFILE, entries: [{ ...api, monthlyAmount: 60 }] } });
    expect(read().expenditure.entries[0]).toMatchObject({ cashCost: 60, provenance: ["manual"] });
    expect(read(scopeOf(alpha, beta), "10").measured.aiCost).toBe(20);
  });
  it("conserves usage shares, direct cash and idle seats without mixing subscription value into either lens", () => {
    request("bill", 18, "alpha");
    request("bill", 12, null);
    request("seat", 75, "beta");
    request("seat", 25, "alpha");
    request("second", 5, "beta");
    worked(alpha, "Build", "2026-09-10T10:00:00.000Z");
    save({ solo: { ...PROFILE, entries: [api,
      { ...base, id: "sub", accountIds: ["seat"], monthlyAmount: 20, allocation: "usage" },
      { ...base, id: "sub2", accountIds: ["second"], monthlyAmount: 10 },
      { ...base, id: "idle", roleId: "writer", monthlyAmount: 10 },
    ] } });
    const hub = read();
    expect(hub.expenditure).toMatchObject({ apiCost: 30, subscriptionFees: 40, apiEquivalentValue: 105,
      leverage: 105 / 40, differenceAgainstList: 65, localOnly: true });
    expect(hub.expenditure.subscriptions).toMatchObject([{ leverage: 5, differenceAgainstList: 80 },
      { leverage: 0.5, differenceAgainstList: -5 }, { leverage: null }]);
    expect(hub.expenditure.entries[0]).toMatchObject({ provenance: ["reported"], workspaceMethod: "requests" });
    const a = read(scopeOf(alpha)), b = read(scopeOf(beta));
    expect(a.expenditure.subscriptions[1]).toMatchObject({ apiEquivalentValue: null, leverage: null, differenceAgainstList: null });
    expect(b.expenditure.subscriptions[1]).toMatchObject({ apiEquivalentValue: 5, leverage: 0.5, differenceAgainstList: -5 });
    for (const lens of ["measured", "planned"] as const) {
      expect(hub[lens].aiCost).toBe(70);
      expect(a[lens].aiCost).toBe(23);
      expect(b[lens].aiCost).toBe(25);
      expect(a[lens].aiCost + b[lens].aiCost + hub.basis.unallocatedAiSpendHub).toBe(hub[lens].aiCost);
    }
  });
  it("excludes foreign prices until invoiced and guards both lenses against unclassified costs", () => {
    request("bill", 7, "alpha", "05", "EUR");
    request("bill", 5, "alpha");
    save({ solo: { ...PROFILE, entries: [api] } });
    expect(read().expenditure.coverage.foreignCurrencies).toEqual([{ currency: "EUR", amount: 7 }]);
    expect(read().measured).toMatchObject({ aiCost: 5, spendStatus: "unknown", returnOnTotalCost: null });
    save({ solo: { ...PROFILE, entries: [invoice] } });
    expect(read().planned).toMatchObject({ aiCost: 120, spendStatus: "confirmed" });
    request("other", 8, null);
    expect(read().expenditure.coverage.unclassifiedRequests).toBe(1);
    expect(read().planned).toMatchObject({ spendStatus: "unknown", returnOnTotalCost: null });
  });
  it("distinguishes estimated charges, list-only usage, manual overrides and zero invoices", () => {
    request("bill", 6, "alpha");
    ledger.db.exec("UPDATE usage_requests SET cost_provenance='model_priced'");
    save({ solo: { ...PROFILE, entries: [api] } });
    expect(read().expenditure.entries[0]).toMatchObject({ cashCost: 6, localOnly: true, provenance: ["estimated"] });
    save({ solo: { ...PROFILE, entries: [{ ...api, monthlyAmount: 15, costSource: "manual" }] } });
    expect(read().expenditure.entries[0]).toMatchObject({ meteredCharges: 6, cashCost: 15, localOnly: false, provenance: ["manual"] });
    save({ solo: { ...PROFILE, entries: [{ ...invoice, invoices: [{ month: "2026-09", amount: 0 }] }] } });
    expect(read().measured).toMatchObject({ aiCost: 0, spendStatus: "confirmed" });
    ledger.db.exec("UPDATE usage_requests SET cost_provenance='api_equivalent'");
    save({ solo: { ...PROFILE, entries: [api] } });
    expect(read().measured).toMatchObject({ aiCost: 0, spendStatus: "unknown" });
  });
  it("uses calendar days when the only price is a lifetime snapshot outside the selected days", () => {
    request("bill", null, "alpha");
    ledger.db.prepare("INSERT INTO usage_session_costs VALUES ('codex',?,'acp','USD','2026-09-22T12:00:00.000Z',25,'reported')").run(String(serial));
    save({ solo: { ...PROFILE, entries: [invoice] } });
    const partial = read(scopeOf(alpha, beta), "10");
    expect(partial.expenditure.entries[0]).toMatchObject({ cashCost: 40, invoiceDifference: 95, allocationMethod: "calendar_days" });
    expect(partial.expenditure.coverage).toMatchObject({ pricedRequests: 0, capturedRequests: 1 });
  });
  it("recognizes a classified free account for the period after a paid plan ends", () => {
    request("included", null, "alpha");
    save({ solo: { ...PROFILE, entries: [{ ...base, id: "old", from: "2026-08", to: "2026-08", monthlyAmount: 50 }] } });
    expect(read().planned).toMatchObject({ spendStatus: "confirmed", aiCost: 0 });
  });
  it("keeps idle automatic API months confirmed at zero when capture is on, and unknown when capture is off", () => {
    save({ solo: { ...PROFILE, entries: [api, { ...base, id: "sub", accountIds: ["seat"], monthlyAmount: 200 }] } });
    expect(read().measured).toMatchObject({ aiCost: 200, spendStatus: "confirmed" });
    setBudgetCapture(home, false);
    expect(read().measured).toMatchObject({ aiCost: 200, spendStatus: "unknown" });
  });
  it("falls back to manual amount on boundary lifetime snapshots and isolates partial windows from out-of-window unpriced usage", () => {
    // Positive fallback: unpriced request inside Sep 1-10 + lifetime snapshot on Sep 22 must fall back to prorated manual $20.
    request("bill", null, "alpha", "05");
    ledger.db.prepare("INSERT INTO usage_session_costs VALUES ('codex',?,'acp','USD','2026-09-22T12:00:00.000Z',25,'reported')").run(String(serial));
    save({ solo: { ...PROFILE, entries: [{ ...api, monthlyAmount: 60 }] } });
    const withFallback = read(scopeOf(alpha, beta), "10");
    expect(withFallback.expenditure.entries[0]).toMatchObject({ cashCost: 20, provenance: ["manual"], allocationMethod: "calendar_days" });
    expect(withFallback.measured).toMatchObject({ aiCost: 20, spendStatus: "confirmed" });

    // Zero fallback: fully priced USD request inside Sep 1-10 must not be tainted by an unpriced request on Sep 25.
    ledger.db.exec("DELETE FROM usage_requests; DELETE FROM usage_session_costs");
    request("bill", 10, "alpha", "05");
    request("bill", null, "alpha", "25");
    save({ solo: { ...PROFILE, entries: [api] } });
    const partialZero = read(scopeOf(alpha, beta), "10");
    expect(partialZero.expenditure.entries[0]).toMatchObject({ cashCost: 10, localOnly: true, provenance: ["reported"], allocationMethod: "captured" });
    expect(partialZero.measured).toMatchObject({ aiCost: 10, spendStatus: "confirmed" });
  });
});
