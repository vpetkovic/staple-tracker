import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { join } from "node:path";
import { initWorkspace } from "../src/core/workspace.js";
import { sessionRefOf } from "../src/core/telemetry/formats.js";
import { Hub } from "../src/core/hub.js";
import { readAnalyticsUsage } from "../src/core/analytics/usage-reader.js";
import { upsertAccountMapping } from "../src/core/telemetry/account-mappings.js";
import { setBudgetCapture } from "../src/core/telemetry/budget-config.js";
import { removeDir, tempDir } from "./fixtures/characterize-support.js";

let hub: Hub;
let root: string;
let home: string;
let key = 0;
const window = { from: "2026-12-01", to: "2026-12-31", tz: "America/New_York" };
const start = "2026-12-01T05:00:00.000Z";
const end = "2027-01-01T05:00:00.000Z";
const before = "2026-12-01T04:59:59.000Z";
const late = "2027-01-01T04:59:59.000Z";
const identity = { providerId: "openai", accountId: "team" };

beforeEach(() => {
  root = tempDir("analytics-usage");
  home = join(root, "home");
  setBudgetCapture(home, true);
  hub = Hub.openAt(home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  hub.close();
  removeDir(root);
});

function request(session: string, at: string, opts: {
  source?: string; price?: number; currency?: string; provenance?: string; account?: string; workspace?: string;
} = {}) {
  hub.db.prepare(`INSERT INTO usage_requests(request_key,harness,session_ref,observed_at,source,total_tokens,model,
    cost_amount,cost_currency,cost_provenance,provider_id,account_id,workspace_slug) VALUES (?,'codex',?,?,?,10,'example',?,?,?,?,?,?)`)
    .run(String(++key), session, at, opts.source ?? "host", opts.price ?? null, opts.price == null ? null : opts.currency ?? "USD",
      opts.price == null ? null : opts.provenance ?? "reported", opts.account ? "openai" : null, opts.account ?? null, opts.workspace ?? null);
}
function attempt(session: string, workspace: string, from = start, account = "team") {
  hub.db.prepare(`INSERT INTO attempt_presence(workspace,attempt_id,provider,account_ref,session_refs,started_at)
    VALUES (?,?,'openai',?,?,?)`).run(workspace, String(++key), account, JSON.stringify([session]), from);
}
function lifetime(session: string, amount: number) {
  hub.db.prepare(`INSERT INTO usage_session_costs VALUES ('codex',?,'acp','USD',?,?,'reported')`).run(session, late, amount);
}

it("reads historical bindings once per shared request and leaves disputed workspaces unallocated", () => {
  attempt("shared", "a");
  attempt("shared", "b");
  attempt("unique", "a");
  request("shared", start, { price: 2 });
  request("unique", late, { price: 3 });
  request("unique", end, { price: 40 });
  request("unique", before, { price: 60 });
  upsertAccountMapping(hub.db, { ...identity, billingMode: "pay_as_you_go", costAccountId: "api", label: "Team API" });
  const result = readAnalyticsUsage(hub.db, window);
  expect(result.totals).toMatchObject({ tokens: 20, costs: [{ amount: 5, currency: "USD" }] });
  expect(result.groups).toMatchObject([
    { costAccountId: "api", label: "Team API", billingMode: "pay_as_you_go", workspaceSlug: null, month: "2026-12", day: "2026-12-01", costs: [{ amount: 2 }] },
    { workspaceSlug: "a", day: "2026-12-31", costs: [{ amount: 3 }] },
  ]);
  expect(result.coverage).toMatchObject({ capturedRequests: 2, pricedRequests: 2, unclassifiedRequests: 0, unmatchedSessions: 0 });
});

it("retains direct identity, rejects conflicting bindings and never invents a pooled account", () => {
  attempt("s", "legacy");
  attempt("pooled", "a", start, "one");
  attempt("pooled", "a", start, "two");
  request("s", start, { account: "direct", workspace: "new" });
  request("pooled", late);
  request("unknown", late);
  const result = readAnalyticsUsage(hub.db, window);
  expect(result.groups).toEqual(expect.arrayContaining([
    expect.objectContaining({ discoveredKey: "openai:direct", workspaceSlug: "new" }),
    expect.objectContaining({ discoveredKey: null, workspaceSlug: "a" }),
  ]));
  expect(result.coverage).toMatchObject({ capturedRequests: 3, unpricedRequests: 3, unclassifiedRequests: 3, unmatchedSessions: 2 });
});

it("keeps only bounded lifetime costs and falls back to period prices for excluded sessions", () => {
  for (const [index, session] of ["clean", "earlier", "later", "started", "snapshot-only"].entries()) {
    lifetime(session, 10 + index);
    if (session !== "snapshot-only") request(session, start, { source: "codex_rollout", price: 1 });
  }
  attempt("clean", "repo");
  attempt("started", "repo", before);
  request("earlier", before);
  request("later", end);
  const result = readAnalyticsUsage(hub.db, window);
  expect(result.totals.costs).toEqual(expect.arrayContaining([
    { amount: 10, currency: "USD", costProvenance: "reported", sessionLifetime: true },
    { amount: 3, currency: "USD", costProvenance: "reported" },
  ]));
  expect(result.totals.costs).toHaveLength(2);
  expect(result.coverage).toMatchObject({ lifetimeExcludedSessions: 4, capturedRequests: 4 });
});

it("separates currencies and price sources, drops overlapping ACP turns and prices only uncovered requests", () => {
  request("s", start, { source: "acp" });
  request("s", start, { price: 0 });
  request("s", start, { price: 3, currency: "EUR" });
  request("s", start, { price: 4, provenance: "api_equivalent" });
  request("s", start);
  request("other", late);
  const priceRequest = vi.fn((row: { sessionRef: string }) => row.sessionRef === "s" ? { amount: 5, currency: "USD" } : null);
  const result = readAnalyticsUsage(hub.db, window, { priceRequest });
  expect(priceRequest).toHaveBeenCalledTimes(2);
  expect(result.totals).toMatchObject({ tokens: 50 });
  expect(result.totals.costs).toEqual(expect.arrayContaining([
    { amount: 0, currency: "USD", costProvenance: "reported" },
    { amount: 3, currency: "EUR", costProvenance: "reported" },
    { amount: 4, currency: "USD", costProvenance: "api_equivalent" },
    { amount: 5, currency: "USD", costProvenance: "model_priced" },
  ]));
  expect(result.coverage).toMatchObject({ capturedRequests: 5, pricedRequests: 4, unpricedRequests: 1, currencies: ["EUR", "USD"] });
});

it("does not ask for a model price without token counts", () => {
  request("empty", start);
  hub.db.exec("UPDATE usage_requests SET total_tokens = NULL");
  const priceRequest = vi.fn(() => ({ amount: 1, currency: "USD" }));
  expect(readAnalyticsUsage(hub.db, window, { priceRequest }).coverage.unpricedRequests).toBe(1);
  expect(priceRequest).not.toHaveBeenCalled();
});

it("does not price requests already covered by a winning snapshot", () => {
  request("s", start);
  lifetime("s", 5);
  const priceRequest = vi.fn(() => ({ amount: 9, currency: "USD" }));
  expect(readAnalyticsUsage(hub.db, window, { priceRequest }).totals.costs).toMatchObject([{ amount: 5, sessionLifetime: true }]);
  expect(priceRequest).not.toHaveBeenCalled();
});

it("returns empty local coverage when capture is off even if old rows remain", () => {
  request("s", start, { price: 1 });
  setBudgetCapture(home, false);
  const priceRequest = vi.fn();
  expect(readAnalyticsUsage(hub.db, window, { priceRequest })).toMatchObject({
    coverage: { scope: "this_computer", captureEnabled: false, capturedRequests: 0, currencies: [] },
    groups: [], totals: { tokens: null, costs: [] },
  });
  expect(priceRequest).not.toHaveBeenCalled();
});

it("uses the winning snapshot's local day and applies exact end instants exclusively", () => {
  request("s", start, { source: "codex_rollout" });
  hub.db.prepare("INSERT INTO usage_session_costs VALUES ('codex','s','codex_rollout','USD',?,50,'reported')").run(start);
  lifetime("s", 9);
  request("excluded", end, { price: 8 });
  const result = readAnalyticsUsage(hub.db, { ...window, from: start, to: end });
  expect(result.totals.costs).toMatchObject([{ amount: 9, currency: "USD" }]);
  expect(result.groups).toMatchObject([
    { day: "2026-12-01", capturedRequests: 1, costs: [] },
    { day: "2026-12-31", capturedRequests: 0, costs: [{ amount: 9 }] },
  ]);
});

it("keeps monthly billing distinct when a lifetime snapshot spans both months inside a larger report", () => {
  request("cross", before, { price: 1, source: "codex_rollout" });
  request("cross", start, { price: 2, source: "codex_rollout" });
  lifetime("cross", 12);
  const result = readAnalyticsUsage(hub.db, { ...window, from: "2026-11-01" });
  expect(result.coverage.lifetimeExcludedSessions).toBe(1);
  expect(result.groups).toMatchObject([
    { month: "2026-11", costs: [{ amount: 1 }] },
    { month: "2026-12", costs: [{ amount: 2 }] },
  ]);
});

it("uses the historical machine presence after a real workspace attempt closes", () => {
  vi.stubEnv("STAPLE_HOME", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(start));
  const { store } = initWorkspace({ dir: join(root, "workspace"), slug: "project" });
  try {
    const issue = store.createIssue({ title: "Activity" });
    store.checkoutIssue(issue.id, "worker", undefined, {
      attempt: { harness: "codex", harnessSession: "work", provider: "openai", account: "team" },
    });
    request(sessionRefOf("codex", "work"), "2026-12-10T12:00:00.000Z", { price: 5 });
    vi.setSystemTime(new Date(late));
    store.releaseIssue(issue.id, "worker");
    upsertAccountMapping(hub.db, { ...identity, billingMode: "pay_as_you_go", costAccountId: "work" });
    expect(readAnalyticsUsage(hub.db, window).groups).toMatchObject([
      { workspaceSlug: "project", costAccountId: "work", costs: [{ amount: 5 }] },
    ]);
  } finally { store.db.close(); }
});

it("groups sign-ins explicitly mapped to one cost account without claiming either local key owns the total", () => {
  for (const account of ["first", "second"]) {
    request(account, start, { account, workspace: "project", price: 2 });
    upsertAccountMapping(hub.db, { providerId: "openai", accountId: account, costAccountId: "shared",
      billingMode: "pay_as_you_go", label: "Shared" });
  }
  const result = readAnalyticsUsage(hub.db, window);
  expect(result.groups).toMatchObject([{
    costAccountId: "shared", discoveredKey: null, capturedRequests: 2, pricedRequests: 2, costs: [{ amount: 4 }],
  }]);
});

it("excludes multi-source lifetime snapshots that span outside the window or billing month", () => {
  const prevMonth = "2026-11-30T20:00:00.000Z";
  const inDec = "2026-12-02T12:00:00.000Z";
  // Earlier claude_transcript snapshot in Nov + higher-priority ACP snapshot in Dec with no Nov usage_requests row.
  hub.db.prepare(`INSERT INTO usage_session_costs VALUES ('claude_code','cross','claude_transcript','USD',?,4,'api_equivalent')`).run(prevMonth);
  hub.db.prepare(`INSERT INTO usage_session_costs VALUES ('claude_code','cross','acp','USD',?,10,'reported')`).run(inDec);
  hub.db.prepare(`INSERT INTO usage_requests(request_key,harness,session_ref,observed_at,source,total_tokens,model)
    VALUES ('cross-req','claude_code','cross',?,'acp',100,'example')`).run(inDec);

  const decOnly = readAnalyticsUsage(hub.db, window);
  expect(decOnly.totals.costs).toEqual([]);
  expect(decOnly.coverage.lifetimeExcludedSessions).toBe(1);

  const novDec = readAnalyticsUsage(hub.db, { from: "2026-11-01", to: "2026-12-31", tz: "America/New_York" });
  expect(novDec.totals.costs).toEqual([]);
  expect(novDec.coverage.lifetimeExcludedSessions).toBe(1);
});

it("inherits workspaceSlug from an unbound attempt when a request already carries provider/account identity", () => {
  hub.db.prepare(`INSERT INTO attempt_presence(workspace,attempt_id,provider,account_ref,session_refs,started_at)
    VALUES ('my-repo','unbound-1',NULL,NULL,?,?)`).run(JSON.stringify(["unbound-sess"]), start);
  request("unbound-sess", start, { account: "team", price: 3 });
  upsertAccountMapping(hub.db, { ...identity, billingMode: "pay_as_you_go", costAccountId: "api", label: "Team API" });
  const result = readAnalyticsUsage(hub.db, window);
  expect(result.groups).toMatchObject([{
    costAccountId: "api", workspaceSlug: "my-repo", costs: [{ amount: 3 }],
  }]);
});

it("uses the same request price in the invoice month and the requested days", () => {
  request("s", start, { account: "team" });
  request("s", late, { account: "team" });
  const priceRequest = vi.fn(() => ({ amount: 4, currency: "USD" }));
  const usage = readAnalyticsUsage(hub.db, { ...window, to: "2026-12-07" }, { billingMonths: new Set(["2026-12"]), priceRequest });
  expect(usage.coverage).toMatchObject({ capturedRequests: 1, pricedRequests: 1 });
  expect(usage.billingGroups).toHaveLength(2);
  expect(priceRequest).toHaveBeenCalledTimes(2);
});
