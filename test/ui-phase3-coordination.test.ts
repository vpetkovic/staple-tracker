/// <reference lib="dom" />
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";
import { standingHome } from "./fixtures/standing-support.js";

const skip = browserSkipReason("ui-phase3-coordination");
let env: ReturnType<typeof standingHome>;
let ui: ReturnType<typeof startUiServer> | undefined;

beforeEach(() => { env = standingHome(); });
afterEach(() => {
  ui?.close();
  ui = undefined;
  env.close();
});

async function open(query: string) {
  ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  await once(ui.server, "listening");
  const origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(`${origin}/?ws=app&${query}&token=${ui.token}`);
  return { browser, page };
}

it.skipIf(Boolean(skip))("edits and clears paths on a saved plan row without replacing its other fields", async () => {
  const plan = env.workspace("app").plan();
  plan.upgradeRecords();
  const row = { ...READY_PLAN.breakdown![0]!, paths: ["old/"] };
  const idea = plan.capture({ title: "Export", maturity: "exploring", plan: { ...READY_PLAN, breakdown: [row] } }, "Alex", { person: { via: "plan_view" } });
  const { browser, page } = await open(`view=plan&issue=${idea.id}`);
  try {
    const task = page.locator('[data-plan-row-open="1"]');
    await task.click();
    const paths = page.getByRole("textbox", { name: "Paths for 1" });
    expect(await paths.inputValue()).toBe("old/");
    await paths.fill("src/api/**, docs/api.md\nlib/");
    await paths.blur();
    const saved = () => plan.detail(idea.id).plan.breakdown[0];
    await expect.poll(saved).toMatchObject({ title: row.title, paths: ["src/api/**", "docs/api.md", "lib/"] });
    await page.reload();
    expect(await task.innerText()).toContain("src/api/**, docs/api.md, lib/");
    await task.click();
    await paths.fill("");
    await paths.blur();
    await expect.poll(() => saved()?.paths).toBeUndefined();
    expect(saved()?.title).toBe(row.title);
  } finally {
    await browser.close();
  }
});

it.skipIf(Boolean(skip))("records Proceed from a single run and removes its overlap panel", async () => {
  const store = env.workspace("app");
  const epic = store.createIssue({ title: "Export", kind: "epic" });
  const paths = ["src/export.ts"];
  const ticket = store.createChild(epic.id, { title: "Export data", paths });
  const run = store.runs().start({ actor: "worker", scope: epic.identifier });
  expect(store.runs().continue({ run: run.id })).toMatchObject({ action: "take", ref: ticket.identifier });
  store.checkoutIssue(store.createIssue({ title: "Validate data", paths }).id, "reviewer");
  const { browser, page } = await open(`view=autopilot&run=${run.id}`);
  try {
    const panel = page.locator("[data-run-detail] [data-overlap-panel]");
    await panel.waitFor();
    expect(await panel.locator("[data-overlap-defer]").count()).toBe(2);
    await panel.locator("[data-overlap-proceed]").click();
    await panel.waitFor({ state: "detached" });
    expect(store.listEvents(0, 1000).some((event) => event.kind === "overlap_proceeded")).toBe(true);
  } finally {
    await browser.close();
  }
});
