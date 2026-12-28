/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * A TICKET'S STAGE ON ITS ROW AND IN ITS DETAILS, in a real browser against the real server and the built
 * app: rows that hold still while a ticket moves through its flow, the card on hover, the ticket in its flow
 * on a click that never reaches the row and where the focus goes after it, a move to the published version,
 * and the sheet and the diagram a phone has instead.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same rule
 * as ui-flows-page.test.ts; in CI it must run). The server is in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { writeCheckpoint } from "../src/core/checkpoint.js";
import { readFlows, writeFlows } from "../src/core/flow-actions.js";
import { recordReview } from "../src/core/flow-evidence-store.js";
import { recordOutcome } from "../src/core/flow-outcomes.js";
import { rowFlows, stapleTrail } from "../src/core/flow-rows.js";
import type { Flow } from "../src/core/flows/model.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import type { ExternalItem } from "../src/core/integrations/contracts.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { oneLine } from "./flow-fixtures.js";
import { READY_PLAN } from "./fixtures/plan-ready.js";

const reason = browserSkipReason("ui-flow-ticket-surfaces");
const SAM = { actor: "sam", person: { via: "cli" } };
let home: string;
let ui: UiHandle;
let browser: Browser;
let store: WorkspaceStore;
let flow: string;
const tickets: Record<string, { id: string; ref: string }> = {};

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-flow-surfaces-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  updateConfig(home, { humanName: "Sam" });
  store = initWorkspace({ global: true, slug: "orchard" }).store;
  claim("Before any flow");
  flow = publish({ ...oneLine, fields: { ...oneLine.fields, roundCap: 12 } });
  for (const title of ["On the first version", "Many rounds"]) claim(title);
  publish({ ...oneLine, fields: { ...oneLine.fields, roundCap: 4 } }, flow);
  for (const title of ["Export the report", "Import the report"]) claim(title);
  for (const title of ["Approve me", "Finish me"]) claim(title);
  for (const outcome of ["done", "pass"]) await record("Approve me", outcome);
  recordReview(store, tickets["Approve me"]!.id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "codex");
  await record("Approve me", "pass");
  seedWillow();
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  store?.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const person = { person: { via: "plan_view" } } as const;
/** Rows with everything a row can say: two pull requests, two labels, a horizon and a milestone, beside a stage or without one. */
function seedWillow(): void {
  const orchard = store;
  store = initWorkspace({ global: true, slug: "willow" }).store;
  const plan = store.plan();
  plan.upgradeRecords();
  const [horizon] = plan.view().horizons;
  plan.updateHorizon(horizon!.id, { name: "Agent safety and flows", date: "2027-02-26" }, "Sam", person);
  const idea = plan.capture({ title: "Reports", maturity: "shaped", plan: READY_PLAN, horizon: horizon!.id }, "Sam", person);
  const epic = store.createIssue({ title: "Reporting", kind: "epic" });
  plan.adopt(idea.id, epic.identifier, "agent");
  const { milestone } = store.milestones().create({ title: "Second milestone", targetDate: "2027-03-01" }, "Sam") as { milestone: { identifier: string } };
  const title = (what: string) => `${what}: a long title that needs its room to be read at all`;
  const crowded = { parent: epic.id, labels: ["frontend", "needs-design"] };
  claim("No stage", { ...crowded, title: title("No stage") });
  publish(oneLine);
  for (const what of ["Held", "Let go"]) claim(what, { ...crowded, title: title(what) });
  claim("Roomy", { parent: epic.id });
  store.releaseIssue(tickets["Let go"]!.id, "claude");
  for (const what of ["No stage", "Held", "Let go"]) {
    const { id } = tickets[what]!;
    store.milestones().addMember(milestone.identifier, id, {}, "Sam");
    for (const [number, state] of [[318, "open"], [317, "merged"]] as const) store.externalLinks().link(id, pullRequest(number, state), "claude");
  }
  store.db.close();
  store = orchard;
}
const pullRequest = (number: number, state: string): ExternalItem => ({
  ref: { providerId: "github", host: "github.com", scopeId: "host", containerId: "42", id: String(number), kind: "pull_request" },
  key: `team/repo#${number}`, url: `https://github.com/team/repo/pull/${number}`, title: `PR ${number}`, body: null, status: { id: state, name: state }, fetchedAt: new Date().toISOString(),
  pullRequest: { headBranch: "feat/x", headSha: "c".repeat(40), checks: { state: "failing", failing: ["test"], completedAt: "2026-11-25T10:00:00.000Z" } },
});

function publish(flow: Flow, id?: string): string {
  const at = id ?? (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow.id;
  const revision = () => (readFlows(store, { action: "show", flow: at }) as { revision: string }).revision;
  writeFlows(store, { action: "draft", flow: at, stored: serializeFlow(flow), baseRevision: revision() }, SAM);
  writeFlows(store, { action: "publish", flow: at, note: "Next", baseRevision: revision(), ...(id ? {} : { scope: "workspace" }) }, SAM);
  return at;
}
function claim(title: string, over: Partial<Parameters<WorkspaceStore["createIssue"]>[0]> = {}): void {
  const { id, identifier } = store.createIssue({ title, ...over });
  tickets[title] = { id, ref: identifier };
  store.checkoutIssue(id, "claude");
  writeCheckpoint(store, id, { done: "d", next: "n", filesTouched: `${identifier}.ts` }, "claude");
}
const record = (title: string, outcome: string) => recordOutcome(store, tickets[title]!.id, { outcome }, { actor: "claude" });

const DESK: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

async function open(options: BrowserContextOptions = DESK, { ws = "orchard", ready = "Export the report" } = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  // Under the test's own limit, so a step that hangs says which it was.
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?ws=${ws}&view=tasks&token=${ui.token}`);
  await cue(page, ready).waitFor({ timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}
/** `expect.poll`, with the time a loaded machine takes. */
const soon = <T>(read: () => T | Promise<T>) => expect.poll(read, { timeout: 10_000 });
const cue = (page: Page, title: string) => page.locator(`[data-testid="task-row"] [data-flow-cue-of="${tickets[title]!.ref}"]`);
const stage = (page: Page, title: string) => cue(page, title).locator('[data-pip]').evaluateAll((pips) => pips.findIndex((pip) => pip.getAttribute("data-pip") === "at") + 1);
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-flow-cue-of") ?? document.activeElement?.tagName);
/** Where everything beside a row's cue is, whatever order the rows are in. */
const geometry = (page: Page) => page.locator('[data-testid="task-row"]').evaluateAll((rows) => Object.fromEntries(rows.map((row) => {
  const { height, top } = row.getBoundingClientRect();
  const parts = [".staple-row-title-cell", '[data-testid="flow-cue"]', ".staple-row-who", ".staple-avatar", ".staple-row-trail", ".staple-row-actions"].map((part) => {
    const box = row.querySelector(part)?.getBoundingClientRect();
    return box ? [box.left, box.width, box.top - top] : null;
  });
  return [row.getAttribute("data-identifier"), { height, parts }];
})));

describe.skipIf(Boolean(reason))("a ticket's stage on its row", () => {
  it("moves nothing on any row as a ticket goes from stage to stage and round to round, on a desk and on a phone", async () => {
    const desk = await open();
    const phone = await open(PHONE);
    const before = [await geometry(desk.page), await geometry(phone.page)];
    const at = async (place: number) => {
      for (const { page } of [desk, phone]) await soon(() => stage(page, "Export the report")).toBe(place);
      return [await geometry(desk.page), await geometry(phone.page)];
    };
    await record("Export the report", "done");
    expect(await at(2)).toEqual(before);
    await record("Export the report", "pass");
    expect(await at(3)).toEqual(before);
    recordReview(store, tickets["Export the report"]!.id, { verdict: "changes", reviewer: "Reviewer", findings: 0 }, "codex");
    await record("Export the report", "changes");
    expect(await at(1)).toEqual(before);
    expect(await cue(phone.page, "Export the report").innerText()).toBe("r2");
    // Its tenth round is as wide as its first, and a version published since moves nothing: the row does not say it.
    const nth = "Many rounds";
    for (const { page } of [desk, phone]) await soon(() => cue(page, nth).innerText()).not.toContain("r");
    const again = async () => {
      for (const outcome of ["done", "pass"]) await record(nth, outcome);
      recordReview(store, tickets[nth]!.id, { verdict: "changes", reviewer: "Reviewer", findings: 0 }, "codex");
      await record(nth, "changes");
    };
    const reads = async (round: number) => {
      for (const { page } of [desk, phone]) await soon(() => cue(page, nth).innerText()).toContain(`r${round}`);
      return [await geometry(desk.page), await geometry(phone.page)];
    };
    await again();
    expect(await reads(2)).toEqual(before);
    for (let round = 3; round <= 10; round += 1) await again();
    expect(await reads(10)).toEqual(before);
    publish({ ...oneLine, fields: { ...oneLine.fields, roundCap: 5 } }, flow);
    for (const { page } of [desk, phone]) await soon(() => cue(page, "Export the report").getAttribute("aria-label")).toContain("on v2");
    expect([await geometry(desk.page), await geometry(phone.page)]).toEqual(before);
    expect(await cue(desk.page, "Export the report").innerText()).not.toContain("v2");
    // One on no flow has no cue, and no room for one.
    expect(await cue(desk.page, "Before any flow").count()).toBe(0);
    expect([...desk.errors, ...phone.errors]).toEqual([]);
    await desk.close();
    await phone.close();
  }, 60_000);

  it("looks closer on hover, and opens the ticket in its flow, never the ticket, on a click or Enter", async () => {
    const { page, errors, close } = await open();
    const card = page.locator("[data-flow-card]");
    const { ref } = tickets["On the first version"]!;
    await cue(page, "On the first version").hover();
    await soon(() => card.innerText()).toMatch(/Build and review · v1\s+Stage 1 of 4\s+v3 is published\. This ticket is on v1\.[^]*To leave Build\s+Worklog current[^]*claude · .* in this stage · round 1 of 12\s+Open in Flows/);
    expect(await card.evaluate((element) => element.parentElement!.getBoundingClientRect().width)).toBe(320);

    const modal = page.locator("[data-flow-modal]");
    await cue(page, "On the first version").click();
    await modal.locator("[data-flow-diagram] [data-flow-token]").first().waitFor();
    await soon(() => card.count()).toBe(0);
    expect(await page.evaluate(() => new URL(location.href).searchParams.get("issue"))).toBeNull();
    expect(await modal.evaluate((element) => [element.getBoundingClientRect().width, element.getBoundingClientRect().height])).toEqual([1280, 600]);
    expect(await modal.locator("[data-chosen]").innerText()).toContain(ref);
    // It is read, not worked: nothing on the diagram is pressed.
    expect(await modal.locator("[data-flow-diagram] .react-flow button").count()).toBe(0);
    await page.keyboard.press("Escape");
    await soon(() => modal.count()).toBe(0);
    await soon(() => focused(page)).toBe(ref);

    await page.keyboard.press("Enter");
    await modal.waitFor();
    await page.getByRole("button", { name: "Move to v3" }).click();
    expect(await page.locator("[data-flow-move]").innerText()).toContain(`Move ${ref} to v3? It stays at Build. Round and history are kept.`);
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await soon(() => page.locator("[data-flow-move]").count()).toBe(0);
    await soon(() => modal.innerText()).toContain("moved it to v3");
    await page.keyboard.press("Escape");
    await soon(() => modal.count()).toBe(0);
    await soon(() => cue(page, "On the first version").innerText()).toBe("Build");
    await soon(() => focused(page)).toBe(ref);
    // The focus coming back is not somebody asking for the card.
    await page.waitForTimeout(500);
    expect(await card.count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it("gives way before the title on a crowded row, its name first, and lies over nothing", async () => {
    overrideLabsEnvForTests("unifiedWorkflow=on");
    try {
      for (const width of [768, 1024, 1280, 1440, 1600]) {
        const { page, close } = await open({ viewport: { width, height: 900 } }, { ws: "willow", ready: "Held" });
        for (const title of ["Held", "Let go"]) {
          const row = page.locator(`[data-testid="task-row"][data-identifier="${tickets[title]!.ref}"]`);
          await row.getByTestId("pr-badge").waitFor();
          await row.locator('[data-testid="row-horizon-cue"], .staple-row-milestone').first().waitFor();
          const read = await row.evaluate((element) => {
            const clip = element.querySelector(".staple-row-signals")!.getBoundingClientRect();
            const seen = (box: DOMRect, bounds?: DOMRect) => ({ left: bounds ? Math.max(box.left, bounds.left) : box.left, right: box.right });
            const parts = [
              ...[".staple-row-id", ".staple-row-status"].map((part) => ({ part, ...seen(element.querySelector(part)!.getBoundingClientRect()) })),
              ...[...element.querySelectorAll(".staple-row-title-cell > *")].map((each) => ({ part: each.className, ...seen(each.getBoundingClientRect()) })),
              ...[...element.querySelectorAll(".staple-row-signals > *")].map((each) => ({ part: each.className, ...seen(each.getBoundingClientRect(), clip) })),
              ...[".staple-row-who", ".staple-row-trail"].map((part) => ({ part, ...seen(element.querySelector(part)!.getBoundingClientRect()) })),
            ].filter(({ left, right }) => right > left);
            const cue = element.querySelector('[data-testid="flow-cue"]')!;
            const box = cue.getBoundingClientRect();
            const inside = (each: Element) => { const { left, right, top, bottom } = each.getBoundingClientRect(); return left >= box.left && right <= box.right && top >= box.top && bottom <= box.bottom; };
            return {
              title: element.querySelector(".staple-row-title")!.getBoundingClientRect().width,
              over: parts.flatMap((each, index) => (index > 0 && each.left < parts[index - 1]!.right - 0.5 ? [`${parts[index - 1]!.part} under ${each.part}`] : [])),
              track: [...cue.querySelectorAll("[data-pip]")].every(inside),
              name: cue.querySelector(".staple-flow-cue-name") ? inside(cue.querySelector(".staple-flow-cue-name")!) : false,
            };
          });
          expect(read.over, `${title} at ${width}`).toEqual([]);
          expect(read.title, `${title} at ${width}`).toBeGreaterThanOrEqual(110);
          expect(read.track, `${title} at ${width}`).toBe(true);
          // "Next" beside the title of the one anybody can take leaves the name less room still.
          expect(read.name, `${title} at ${width}`).toBe(title === "Held" && width >= 1600);
        }
        // With room for it, the name is there.
        const roomy = cue(page, "Roomy").locator(".staple-flow-cue-name");
        if (width >= 1024) expect(await roomy.evaluate((name) => name.getBoundingClientRect().bottom <= name.closest("button")!.getBoundingClientRect().bottom), `${width}`).toBe(true);
        else expect(await roomy.count()).toBe(0);
        await close();
      }
    } finally {
      overrideLabsEnvForTests(null);
    }
  }, 60_000);

  it("lights the way the ticket took among the others on the flow, reads nothing once closed, and gives the focus on when its cue is gone", async () => {
    const { page, errors, close } = await open();
    const modal = page.locator("[data-flow-modal]");
    await record("Finish me", "done");
    await soon(() => stage(page, "Finish me")).toBe(2);
    await cue(page, "Finish me").click();
    await soon(() => modal.locator('[data-flow-way][data-strength="lit"]').evaluateAll((ways) => ways.map((way) => way.getAttribute("data-flow-way")).sort())).toEqual(["build>checks:forward", "start>build:forward"]);
    // The others are there and not picked out.
    await soon(() => modal.locator("[data-flow-token]:not([data-chosen])").count()).toBeGreaterThan(2);

    const asked: string[] = [];
    page.on("request", (request) => void (/\/api\/flow\/(trail|tickets)/.test(request.url()) && asked.push(request.url())));
    // A pointer left on the cue is a look at its card, which reads for itself.
    await page.mouse.move(2, 2);
    await page.keyboard.press("Escape");
    await soon(() => modal.count()).toBe(0);
    asked.length = 0;
    await record("Finish me", "pass");
    await soon(() => stage(page, "Finish me")).toBe(3);
    expect(asked).toEqual([]);

    await cue(page, "Finish me").click();
    await modal.locator('[data-flow-way="checks>review:forward"][data-strength="lit"]').waitFor({ state: "attached" });
    recordReview(store, tickets["Finish me"]!.id, { verdict: "pass", reviewer: "Reviewer", findings: 0 }, "codex");
    await record("Finish me", "pass");
    await recordOutcome(store, tickets["Finish me"]!.id, { outcome: "approve" }, SAM as never);
    await soon(() => modal.innerText()).toContain("Done on v2 · 1 round");
    await soon(() => cue(page, "Finish me").count()).toBe(0);
    await page.keyboard.press("Escape");
    await soon(() => modal.count()).toBe(0);
    await soon(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("task-row");

    // Its details name the flow it was on, and say in the section how it ended.
    await page.goto(`${page.url()}&issue=${tickets["Finish me"]!.ref}`);
    await soon(() => page.locator("[data-overview-flow] h3").innerText()).toMatch(/Flow\s+Done on v2 · 1 round/);
    await page.getByRole("button", { name: "Properties" }).click();
    await soon(() => page.locator('[data-property="flow"] dd').innerText()).toBe("Build and review · v2");
    expect(errors).toEqual([]);
    await close();
  });

  it("sends a ticket on Staple's own flow to its details, not to a page that lists none of its tickets", async () => {
    const { page, errors, close } = await open();
    const { id, ref } = tickets["Before any flow"]!;
    // What the server sends where every flow's rows wear a cue.
    await page.route("**/api/issues*", async (route) => {
      const answer = await route.fetch();
      const rows = (await answer.json()) as { issue: { id: string } }[];
      await route.fulfill({ response: answer, json: rows.map((row) => (row.issue.id === id ? { ...row, flow: rowFlows(store, "every").get(id) } : row)) });
    });
    await page.route(`**/api/flow/trail*ref=${ref}*`, (route) => route.fulfill({ json: { trail: stapleTrail(store, id, "every") } }));
    await page.reload();
    await cue(page, "Before any flow").hover();
    const card = page.locator("[data-flow-card]");
    await soon(() => card.innerText()).toMatch(/Staple default\s+Stage 1 of 2/);
    expect(await card.getByRole("button").allInnerTexts()).toEqual(["Open ticket"]);
    await cue(page, "Before any flow").click();
    const modal = page.locator("[data-flow-modal]");
    await modal.locator("[data-chosen]").waitFor();
    expect(await modal.getByRole("button", { name: "Open in Flows" }).count()).toBe(0);
    await modal.getByRole("button", { name: "Open ticket" }).click();
    await soon(() => page.evaluate(() => new URL(location.href).searchParams.get("issue"))).toBe(ref);
    expect(errors).toEqual([]);
    await close();
  });

  it("goes on to the Flows page or to the ticket, and leaves nothing open over it", async () => {
    const { page, errors, close } = await open();
    const { ref } = tickets["Import the report"]!;
    await cue(page, "Import the report").click();
    await page.getByRole("button", { name: "Open ticket" }).click();
    await page.locator("[data-overview-flow]").getByText("What claude is told now").waitFor();
    expect(await page.locator("[data-flow-modal]").count()).toBe(0);
    await page.getByRole("button", { name: "Properties" }).click();
    await page.locator('[data-property="flow"]').getByTestId("flow-cue").click();
    await page.locator("[data-flow-modal]").getByRole("button", { name: "Open in Flows" }).click();
    await page.locator("[data-flow-panel]").getByRole("heading", { name: "Import the report" }).waitFor();
    expect(await page.evaluate(() => new URL(location.href).searchParams.get("view"))).toBe("flows");
    expect(await page.locator("[data-flow-modal]").count()).toBe(0);
    expect(await page.locator(`[data-flow-token="${ref}"][aria-pressed="true"]`).count()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it("says nothing of a flow in the details of a ticket on none", async () => {
    const { page, close } = await open();
    await page.locator(`[data-identifier="${tickets["Before any flow"]!.ref}"] .staple-row-title`).click();
    await page.getByRole("button", { name: "Properties" }).click();
    await page.locator('[data-property="project"]').waitFor();
    expect(await page.locator('[data-property="flow"], [data-overview-flow]').count()).toBe(0);
    await close();
  });

  it("does not share its tap area with the row's menu", async () => {
    for (const viewport of [PHONE.viewport!, { width: 700, height: 900 }]) {
      const { page, close } = await open({ ...PHONE, viewport });
      const apart = await page.locator('[data-testid="task-row"]:has([data-testid="flow-cue"])').evaluateAll((rows) => rows.map((row) => {
        const reach = (element: Element, side: "left" | "right") => { const box = element.getBoundingClientRect(); const { left, right } = getComputedStyle(element, "::before"); return side === "left" ? box.left + parseFloat(left) : box.right - parseFloat(right); };
        return reach(row.querySelector(".staple-row-actions")!, "left") - reach(row.querySelector('[data-testid="flow-cue"]')!, "right");
      }));
      expect(apart.length).toBeGreaterThan(2);
      expect(Math.min(...apart)).toBeGreaterThanOrEqual(0);
      await close();
    }
  });

  it("is a sheet of the stages on a phone, with the diagram a screen of its own and the decision in the foot", async () => {
    const { page, errors, close } = await open(PHONE);
    await cue(page, "Approve me").tap();
    const sheet = page.locator('[data-sheet="flow-stage"]');
    await sheet.locator('[data-pip="at"]').getByText("A person approved").waitFor();
    expect(await sheet.locator(".staple-stepper-name").allInnerTexts()).toEqual([expect.stringMatching(/^Build\s*Passed/), expect.stringMatching(/^Checks\s*Passed/), expect.stringMatching(/^Review\s*Passed/), expect.stringMatching(/^Approval\s*Waiting on sam/)]);
    await sheet.getByRole("button", { name: "Open the diagram" }).tap();
    const screen = page.locator("[data-flow-diagram-screen]");
    // Not before the screen has its own entry in the history, or Back is the sheet's.
    const back = async () => {
      await soon(() => page.evaluate(() => (history.state as { stapleOverlay?: string[] } | null)?.stapleOverlay?.length)).toBe(2);
      await page.goBack();
      await soon(() => screen.count()).toBe(0);
    };
    await screen.locator('[data-flow-stage="approval"]').waitFor();
    const hint = await screen.getByText("Drag to move. Pinch to zoom.").boundingBox();
    const zoomBar = await screen.getByRole("group", { name: "Zoom" }).boundingBox();
    expect(hint!.y + hint!.height).toBeLessThanOrEqual(zoomBar!.y);
    expect(await screen.locator(".staple-flow-legend").isVisible()).toBe(false);
    // At its own size, with the ticket's stage on the screen; another is read where it is tapped.
    await soon(() => screen.locator(".react-flow__viewport").evaluate((view) => new DOMMatrix(getComputedStyle(view).transform).a)).toBe(1);
    expect(await screen.locator('[data-flow-stage="approval"]').evaluate((button) => { const { left, right } = button.getBoundingClientRect(); return left >= 0 && right <= innerWidth; })).toBe(true);
    expect(await screen.locator("[data-stage-view]").getAttribute("data-stage-view")).toBe("approval");
    await screen.locator('[data-flow-stage="approval"]').press("ArrowLeft");
    await page.keyboard.press("Enter");
    await soon(() => screen.locator("[data-stage-view]").getAttribute("data-stage-view")).toBe("review");
    await back();
    // Opened again it is on the ticket's stage, not the one last read.
    await sheet.getByRole("button", { name: "Open the diagram" }).tap();
    await soon(() => screen.locator("[data-stage-view]").getAttribute("data-stage-view")).toBe("approval");
    await back();
    await sheet.getByRole("button", { name: "Approve", exact: true }).tap();
    await soon(() => sheet.locator("[data-flow-decision]").count()).toBe(0);
    await soon(() => sheet.innerText()).toContain("Done · 1 round");
    await sheet.getByRole("button", { name: "Close" }).tap();
    await soon(() => sheet.count()).toBe(0);
    await soon(() => cue(page, "Approve me").count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });
});
