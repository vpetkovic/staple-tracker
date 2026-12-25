/// <reference lib="dom" />
/**
 * The Flows lens over a REAL answer: a hub with two workspaces walked through the same flow by the
 * real store, `GET /api/analytics/flows` over HTTP, and the lens drawn from what came back. Then,
 * in Chromium, what each figure opens, and that Tasks' filter over the server's own rows keeps
 * exactly those tickets.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser, Page } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FlowsReport } from "@/lib/analytics-api";
import { applyFilterDimensions } from "@/lib/filter-dimensions";
import { emptyFilters } from "@/lib/filters";
import { ticketSetValue } from "@/lib/ticket-set";
import type { IssueRow } from "@/lib/types";
import { browserSkipReason, chromium } from "../../../../../../test/fixtures/browser-support.ts";
import { buildAndReview } from "../../../../../../test/flow-fixtures.ts";
import { writeCheckpoint } from "../../../../../core/checkpoint.ts";
import { writeFlows } from "../../../../../core/flow-actions.ts";
import { recordOutcome } from "../../../../../core/flow-outcomes.ts";
import { serializeFlow } from "../../../../../core/flows/stored-form.ts";
import type { WorkspaceStore } from "../../../../../core/store.ts";
import { setClock } from "../../../../../core/types.ts";
import { initWorkspace } from "../../../../../core/workspace.ts";
import { startUiServer } from "../../../../server.ts";
import { answersFlows, flowInView, flowKey, gateReason } from "./flows-data";
import { FlowsLens } from "./FlowsLens";

const reason = browserSkipReason("flows-lens", { requireUiBundle: false });

const SAM = { actor: "sam", person: { via: "cli" as const } };
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const PERIOD = "from=2026-12-01&to=2026-12-07&tz=UTC";
const previousHome = process.env.STAPLE_HOME;
let home: string;
let ui: { server: Server; token: string };
let origin: string;
let hub: FlowsReport;
let rows: IssueRow[];

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${origin}${path}`, { headers: { "x-staple-token": ui.token } });
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}

/** One ticket through the flow, sent back `again` times by a failed check, and left at Approval unless it is approved. */
async function walk(store: WorkspaceStore, at: (hours: number) => void, start: number, { title, again = 0, approve = true, slip = false }: { title: string; again?: number; approve?: boolean; slip?: boolean }): Promise<void> {
  at(start);
  const { id } = store.createIssue({ title });
  store.checkoutIssue(id, "bot");
  const record = (outcome: string, by: Parameters<typeof recordOutcome>[3] = { actor: "bot" }) => recordOutcome(store, id, { outcome }, by);
  for (let round = 0; round <= again; round += 1) {
    at(start + 2 + round * 3);
    if (slip && round === 0) await expect(record("done")).rejects.toThrow(/worklog-current/);
    writeCheckpoint(store, id, { done: "built", next: "ship", filesTouched: "a.ts" }, "bot");
    await record("done");
    at(start + 3 + round * 3);
    await record(round < again ? "fail" : "pass");
  }
  if (!approve) return;
  at(start + 8 + again * 3);
  await record("pass", SAM);
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-flows-lens-"));
  process.env.STAPLE_HOME = home;
  let clock = T0;
  setClock(() => clock);
  const at = (hours: number): void => void (clock = T0 + hours * 3_600_000);
  for (const slug of ["alpha", "beta", "plain"]) {
    at(0);
    const { store } = initWorkspace({ global: true, slug });
    if (slug === "plain") {
      store.createIssue({ title: "On Staple's own flow" });
      store.db.close();
      continue;
    }
    const made = writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM).flow;
    const { revision } = writeFlows(store, { action: "draft", flow: made.id, stored: serializeFlow(buildAndReview), baseRevision: made.revision }, SAM).flow;
    writeFlows(store, { action: "publish", flow: made.id, note: "First", baseRevision: revision, scope: "workspace" }, SAM);
    await walk(store, at, 0, { title: `${slug} one` });
    if (slug === "alpha") {
      await walk(store, at, 24, { title: "alpha two", again: 1, slip: true });
      await walk(store, at, 48, { title: "alpha three", approve: false });
    }
    store.db.close();
  }
  setClock(null);
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  hub = await get<FlowsReport>(`/api/analytics/flows?${PERIOD}`);
  rows = await get<IssueRow[]>("/api/issues");
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve) => (ui ? ui.server.close(() => resolve()) : resolve()));
  rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.STAPLE_HOME;
  else process.env.STAPLE_HOME = previousHome;
});

const draw = (report: FlowsReport | undefined) =>
  renderToStaticMarkup(<FlowsLens report={report} problem={null} onRetry={() => {}} period={{ preset: "30d" }} onOpenTickets={() => {}} onOpenTicket={() => {}} />);
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "’").replace(/\s+/g, " ");

describe("the route", () => {
  it("answers the hub, one workspace, and one flow of one workspace", async () => {
    expect(hub.scope).toMatchObject({ kind: "hub", workspaces: [{ slug: "alpha" }, { slug: "beta" }, { slug: "plain" }] });
    expect(hub.finished.tickets).toEqual(["ALP-3", "BET-3", "ALP-4"]);
    const beta = await get<FlowsReport>(`/api/analytics/flows?scope=beta&${PERIOD}`);
    expect(beta).toMatchObject({ scope: { kind: "workspace" }, finished: { tickets: ["BET-3"] } });
    const [alpha] = hub.flows;
    const one = await get<FlowsReport>(`/api/analytics/flows?${PERIOD}&flow=${encodeURIComponent(flowKey(alpha!))}&version=${alpha!.versions[0]!.versionId}`);
    expect(one).toMatchObject({ selected: { workspace: "alpha", versionId: alpha!.versions[0]!.versionId }, finished: { tickets: ["ALP-3", "ALP-4"] } });
  });
});

describe("the lens", () => {
  it("says the five figures and draws the six widgets from the answer", () => {
    const text = words(draw(hub));
    expect(text).toMatch(/Finished 3 Tickets through the flow since Dec 1\./);
    expect(text).toMatch(/Claim to done 8h Median, from the first claim\./);
    expect(text).toMatch(/Rounds 1\.3 Per ticket\. 2 of 3 passed in one\./);
    expect(text).toMatch(/Gate refusals 1 of 14 outcomes Most often Worklog current ?\./);
    expect(text).toMatch(/Round cap 0 No ticket ran out of rounds\./);
    for (const title of ["Time in each stage", "Waiting now", "Rounds", "Gate refusals", "Round cap and version moves", "Finished per day"]) expect(draw(hub)).toContain(`aria-label="${title}"`);
    expect(text).toContain("Approval holds a ticket longest, and it is a person’s stage.");
    expect(text).toContain("Tickets on Staple’s default flow keep no stage history");
  });

  it("names the workspace of each flow of the hub, and none when there is one flow", () => {
    expect(words(draw(hub))).toMatch(/Build and review · alpha .* Build and review · beta/);
    expect(words(draw({ ...hub, stages: hub.stages.filter(({ workspace }) => workspace === "beta") }))).not.toContain("Build and review");
  });

  it("flags visits between clocks that disagree", () => {
    expect(words(draw(hub))).not.toContain("clocks disagree");
    expect(words(draw({ ...hub, skewedVisits: 2 }))).toContain("2 visits were recorded by computers whose clocks disagree.");
  });

  it("shows the shared empty state for a quiet period, and for a workspace with no flow", async () => {
    const quiet = draw(await get<FlowsReport>("/api/analytics/flows?scope=beta&from=2026-10-01&to=2026-10-02"));
    expect(quiet).toContain('data-empty-state="empty"');
    expect(words(quiet)).toContain("No flow history in this period Figures come from recorded stage outcomes, and none fall in the last 30 days.");
    const plain = draw(await get<FlowsReport>(`/api/analytics/flows?scope=plain&${PERIOD}`));
    expect(words(plain)).toContain("No flow history yet");
    expect(plain).not.toContain("data-flows-lens");
  });

  it("knows an answer for another flow, version or period from the one asked for", () => {
    const query = { scope: "hub", from: "2026-12-01", to: "2026-12-07" };
    const flow = flowKey(hub.flows[0]!);
    expect(answersFlows(hub, query, {}, true)).toBe(true);
    expect(answersFlows(hub, { ...query, from: "2026-12-02" }, {}, true)).toBe(false);
    expect(answersFlows(hub, query, { flow }, true)).toBe(false);
    // A flow that is gone was answered with all of them, and there is nothing to wait for.
    expect(answersFlows(hub, query, { flow: "alpha:gone" }, true)).toBe(true);
    expect(flowInView(hub.flows, "")).toBeNull();
    expect(flowInView(hub.flows.slice(0, 1), "")).toBe(hub.flows[0]);
  });

  it("says when a gate could not be checked", () => {
    expect([{ missing: 2, unverifiable: 0 }, { missing: 1, unverifiable: 2 }, { missing: 0, unverifiable: 1 }].map(gateReason)).toEqual([null, "2 could not be checked", "could not be checked"]);
  });
});

/** What the lens asked to be opened, and what Tasks then shows of the server's rows. */
const shown = (label: string, tickets: readonly string[]) =>
  applyFilterDimensions(rows, { ...emptyFilters(), dims: { ticket: [ticketSetValue(label, tickets)] }, showDone: true }).map(({ issue }) => issue.identifier).sort();

describe.skipIf(Boolean(reason))("what each figure opens", () => {
  let browser: Browser;
  let script: string;
  beforeAll(async () => {
    const out = await build({
      entryPoints: [fileURLToPath(new URL("./flows-lens.fixture.tsx", import.meta.url))], bundle: true, write: false, format: "iife", jsx: "automatic",
      alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) }, define: { "process.env.NODE_ENV": '"production"' }, loader: { ".css": "empty" }, logLevel: "silent",
    });
    script = out.outputFiles[0]!.text;
    browser = await chromium.launch();
  }, 60_000);
  afterAll(() => browser?.close());

  async function on(run: (page: Page) => Promise<void>, touch = false): Promise<unknown[][]> {
    const context = await browser.newContext({ viewport: { width: 1200, height: 1600 }, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    try {
      const page = await context.newPage();
      // No stylesheet: the chart's own sizes are inline, but its slots need theirs to be hit.
      await page.setContent('<style>[data-slot-index]{height:100%;flex:1} [data-chart=columns] .absolute.inset-0{position:absolute;inset:0;display:flex} [data-chart=columns] [role=group]{position:relative}</style><div id="root"></div>');
      await page.evaluate((report) => void Object.assign(window, { report }), hub);
      await page.addScriptTag({ content: script });
      await page.locator("[data-flows-lens]").waitFor();
      await run(page);
      return await page.evaluate(() => (window as unknown as { opened: unknown[][] }).opened);
    } finally {
      await context.close();
    }
  }
  const button = (page: Page, name: RegExp) => page.getByRole("button", { name }).first();

  it("is exactly its tickets, for every tile, bar and part", async () => {
    const opened = await on(async (page) => {
      for (const name of [/^Finished/, /^Claim to done/, /^Rounds/, /^Gate refusals/, /^Build.*worked/, /^1 round/, /^2 rounds/, /^Worklog current/, /^Show in Tasks/]) await button(page, name).click();
    });
    const all = ["ALP-3", "BET-3", "ALP-4"];
    expect(opened).toEqual([
      ["Finished", all], ["Claim to done", all], ["Rounds", all], ["Gate refusals", ["ALP-4"]], ["Build", ["ALP-3", "ALP-4", "ALP-5"]],
      ["1 round", ["ALP-3", "BET-3"]], ["2 rounds", ["ALP-4"]], ["Worklog current", ["ALP-4"]], ["At a stage now", ["ALP-5"]],
    ]);
    for (const [label, tickets] of opened as Array<[string, string[]]>) expect(shown(label, tickets), label).toEqual([...tickets].sort());
  }, 30_000);

  it("is the ticket itself for a row that waits, and nothing for a figure without tickets", async () => {
    expect(await on(async (page) => {
      await page.locator("[data-waiting=ALP-5]").click();
      expect(await page.getByRole("button", { name: /^Round cap/ }).count()).toBe(0);
    })).toEqual([["alpha", "ALP-5"]]);
  }, 30_000);

  it("is a day's tickets for its column: a click, Enter, or a second tap", async () => {
    const column = (page: Page, day: number) => page.locator(`[data-slot-index="${day}"]`);
    const first = [["Finished Dec 1", ["ALP-3", "BET-3"]]];
    expect(await on(async (page) => {
      await column(page, 3).click(); // nothing finished
      await column(page, 0).click();
    })).toEqual(first);
    expect(await on(async (page) => {
      await page.getByRole("group", { name: /^Tickets finished per day/ }).focus();
      await page.keyboard.press("Home");
      await page.keyboard.press("Enter");
    })).toEqual(first);
    expect(await on((page) => column(page, 0).tap(), true)).toEqual([]);
    expect(await on(async (page) => {
      await column(page, 0).tap();
      await column(page, 0).tap();
    }, true)).toEqual(first);
  }, 60_000);
});
