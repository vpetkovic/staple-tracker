/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * SETTINGS → FLOWS in a real browser against the real server and the built app: the section opened from
 * an address, each group read and saved as the person, a refusal on the row it is about, a workspace
 * nobody made a flow in, and the fields on a phone.
 *
 * SKIPPED, SAYING WHY, when there is no built bundle or no Chromium for `playwright-core` (the same rule
 * as ui-unified-nav.test.ts; in CI it must run). The server is in-process on port 0.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { readFlows, writeFlows } from "../src/core/flow-actions.js";
import { flowSettingChoices } from "../src/core/flow-settings.js";
import { serializeFlow } from "../src/core/flows/stored-form.js";
import type { WorkspaceStore } from "../src/core/store.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { buildAndReview } from "./flow-fixtures.js";

const reason = browserSkipReason("ui-flow-settings");
const SAM = { actor: "Sam", person: { via: "cli" } };
let home: string;
let ui: UiHandle;
let browser: Browser;
let orchard: WorkspaceStore;
let harbor: WorkspaceStore;
let bugFix: string;
let review: string;

function publish(store: WorkspaceStore, name: string): string {
  const { id } = (writeFlows(store, { action: "duplicate", flow: "staple-default" }, SAM) as { flow: { id: string } }).flow;
  const revision = () => (readFlows(store, { action: "show", flow: id }) as { revision: string }).revision;
  writeFlows(store, { action: "draft", flow: id, stored: serializeFlow({ ...buildAndReview, name }), baseRevision: revision() }, SAM);
  writeFlows(store, { action: "publish", flow: id, note: "First", baseRevision: revision() }, SAM);
  return id;
}

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-flow-settings-page-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  updateConfig(home, { humanName: "Pat Example" });
  harbor = initWorkspace({ global: true, slug: "harbor" }).store;
  orchard = initWorkspace({ global: true, slug: "orchard" }).store;
  bugFix = publish(orchard, "Bug fix");
  review = publish(orchard, "Build and review");
  ui = startUiServer({ port: 0, hub: true });
  await once(ui.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  orchard?.db.close();
  harbor?.db.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const DESK: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

async function open(workspace: string, options: BrowserContextOptions = DESK) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  // The page itself is on All workspaces: the address alone says whose settings these are.
  await page.goto(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/?view=tasks&settings=flows&settings-ws=${workspace}&token=${ui.token}`);
  await page.locator("[data-settings-flows]").waitFor({ timeout: 10_000 });
  return { page, errors, close: () => context.close() };
}
const row = (page: Page, key: string) => page.locator(`[data-settings-field="setting-${key}"]`);
const footer = (page: Page) => page.locator("[data-settings-footer]");
async function choose(page: Page, key: string, option: string): Promise<void> {
  await row(page, key).getByRole("combobox").click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function save(page: Page): Promise<void> {
  await footer(page).getByRole("button", { name: "Save" }).click();
  await footer(page).waitFor({ state: "detached" });
}

describe.skipIf(Boolean(reason))("Settings → Flows", () => {
  it("saves every group as the person, and says who and when", async () => {
    const { page, errors, close } = await open("orchard");
    expect(await page.locator("[data-flow-settings] h4").allInnerTexts()).toEqual([
      "Which flow applies", "New flows start with", "Gates every flow keeps", "Reviews without a session", "Ticket rows", "Publishing",
    ]);
    // An idea and a milestone hold work, and follow no flow.
    const served = await (await fetch(`http://127.0.0.1:${(ui.server.address() as AddressInfo).port}/api/settings?ws=orchard`, { headers: { "x-staple-token": ui.token } })).json() as { kinds: { id: string }[] };
    expect(served.kinds.map(({ id }) => id)).toEqual(expect.arrayContaining(["idea", "milestone"]));
    expect(await page.locator('[data-settings-field^="setting-flows.byKind:"]').evaluateAll((rows) => rows.map((each) => each.getAttribute("data-settings-field")!.split(":")[1]))).toEqual(["epic", "task", "bug", "chore", "spike"]);
    expect(await row(page, "flows.floor:always:worklog-current").innerText()).toContain("Always on");
    expect(await row(page, "flows.floor:always:worklog-current").locator("button, input").count()).toBe(0);

    await choose(page, "flows.default", "Build and review");
    await choose(page, "flows.byKind:bug", "Bug fix");
    await row(page, "flows.defaultsForNew:roundCap").getByRole("spinbutton").fill("5");
    await choose(page, "flows.defaultsForNew:independence", "Another provider");
    await row(page, "flows.floor:review").getByRole("button").click();
    for (const gate of ["Review recorded", "Independent review"]) await page.getByRole("menuitemcheckbox", { name: gate }).click();
    await page.keyboard.press("Escape");
    await row(page, "flows.unverifiedSessions").getByRole("radio", { name: /Accept it/ }).check();
    await choose(page, "flows.rowCue", "Every flow");
    await choose(page, "flows.publishers", "Only people you name");
    await page.getByRole("textbox", { name: /People who may publish/ }).fill("Pat Example, kim");
    for (const key of ["flows.agentProposals", "flows.offerBulkMove"]) await row(page, key).getByRole("switch").click();
    expect(await footer(page).innerText()).toContain("9 unsaved changes");
    expect(orchard.settingValues().filter(({ key, source }) => key.startsWith("flows.") && source === "workspace")).toEqual([]);

    await save(page);
    const held = (key: string) => orchard.settingValue(key).value;
    expect(Object.fromEntries(["default", "byKind", "defaultsForNew", "floor", "unverifiedSessions", "rowCue", "publishers", "agentProposals", "offerBulkMove"].map((name) => [name, held(`flows.${name}`)]))).toEqual({
      default: review, byKind: { bug: bugFix }, defaultsForNew: { roundCap: 5, independence: "provider" }, floor: { review: ["review-recorded", "independent-review"] },
      unverifiedSessions: "allow", rowCue: "every", publishers: ["Pat Example", "kim"], agentProposals: false, offerBulkMove: false,
    });
    const { changes } = flowSettingChoices(orchard);
    expect(Object.keys(changes)).toHaveLength(9);
    expect(new Set(Object.values(changes).map(({ by }) => by))).toEqual(new Set(["Pat Example"]));
    // One line for each of the nine: on its row, or under the rows it holds.
    await expect.poll(() => page.locator("[data-settings-flows]").getByText(/changed by Pat Example · just now/i).count(), { timeout: 10_000 }).toBe(9);

    await row(page, "flows.default").getByRole("button", { name: /Reset/ }).click();
    await choose(page, "flows.byKind:bug", "Workspace default");
    await save(page);
    expect(orchard.settingValue("flows.default")).toMatchObject({ value: "staple-default", source: "default" });
    expect(orchard.settingValue("flows.byKind")).toMatchObject({ value: {}, source: "default" });
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it("shows the store's refusal on the row it is about, and saves nothing", async () => {
    const { page, close } = await open("orchard");
    await choose(page, "flows.byKind:chore", "Bug fix");
    await choose(page, "flows.rowCue", "Never");
    // Gone between the page reading it and the person saving, as another device can make it.
    orchard.db.prepare("UPDATE flows SET retired_at = ? WHERE id = ?").run(new Date().toISOString(), bugFix);
    orchard.createIssue({ title: "Something the page hears of" });
    // It hears of the removal before the save, and still says which flow was chosen.
    await expect.poll(() => row(page, "flows.byKind:chore").getByRole("combobox").innerText(), { timeout: 10_000 }).toBe("Bug fix (removed)");
    await footer(page).getByRole("button", { name: "Save" }).click();
    const refusal = row(page, "flows.byKind:chore").getByRole("alert");
    await refusal.waitFor();
    expect(await refusal.innerText()).toBe("Bug fix was removed, or the ticket it was set on is gone.");
    expect(await page.locator("[data-settings-flows]").getByRole("alert").count()).toBe(1);
    expect(orchard.settingValue("flows.rowCue").value).not.toBe("never");
    orchard.db.prepare("UPDATE flows SET retired_at = NULL WHERE id = ?").run(bugFix);
    await close();
  });

  it("holds back a round cap out of range and an empty list of names", async () => {
    const { page, close } = await open("harbor");
    await row(page, "flows.defaultsForNew:roundCap").getByRole("spinbutton").fill("40");
    expect(await row(page, "flows.defaultsForNew:roundCap").getByRole("alert").innerText()).toBe("A whole number from 1 to 20.");
    expect(await footer(page).getByRole("button", { name: "Save" }).isDisabled()).toBe(true);
    await row(page, "flows.defaultsForNew:roundCap").getByRole("spinbutton").fill("3");
    await choose(page, "flows.publishers", "Only people you name");
    expect(await row(page, "flows.publishers").getByRole("alert").innerText()).toContain("Name at least one person");
    expect(await footer(page).getByRole("button", { name: "Save" }).isDisabled()).toBe(true);
    await footer(page).getByRole("button", { name: "Discard" }).click();
    expect(await footer(page).count()).toBe(0);
    await close();
  });

  it("asks for no flow where there is none, with every other setting at its default", async () => {
    const { page, close } = await open("harbor");
    const applies = page.locator('[data-flow-settings="applies"]');
    expect(await applies.innerText()).toContain("No flows yet");
    expect(await applies.getByRole("combobox").count()).toBe(0);
    expect(await page.locator("[data-settings-flows]").getByText(/changed/i).count()).toBe(0);
    expect(await row(page, "flows.rowCue").getByRole("combobox").innerText()).toBe("Flows you made");
    expect(await row(page, "flows.defaultsForNew:independence").getByRole("combobox").innerText()).toBe("A new session");
    // Changed and put back, there is nothing to save.
    await choose(page, "flows.defaultsForNew:independence", "Anyone");
    await footer(page).waitFor();
    await choose(page, "flows.defaultsForNew:independence", "A new session");
    expect(await footer(page).count()).toBe(0);
    // Looking writes nothing.
    expect(harbor.settingValues().every(({ source }) => source === "default")).toBe(true);
    await close();
  });

  it("fits a phone, with fields a browser does not zoom into", async () => {
    orchard.setSetting("flows.publishers", ["sam"], "Sam", { via: "cli" });
    const { page, close } = await open("orchard", PHONE);
    const fields = page.locator('[data-settings-flows] :is(input:not([type="radio"]), [role="combobox"], [aria-haspopup="menu"])');
    const sizes = await fields.evaluateAll((each) => each.map((field) => getComputedStyle(field).fontSize));
    expect(sizes.length).toBeGreaterThan(10);
    expect(new Set(sizes)).toEqual(new Set(["16px"]));
    const cut = await page.locator("[data-settings-flows] *").evaluateAll((all) => all.filter((each) => each.getBoundingClientRect().right > window.innerWidth).length);
    expect(cut).toBe(0);
    // A switch stays beside its name.
    const [name, control] = await Promise.all([row(page, "flows.agentProposals").locator("label"), row(page, "flows.agentProposals").getByRole("switch")].map((each) => each.boundingBox()));
    expect(Math.abs(name!.y + name!.height / 2 - (control!.y + control!.height / 2))).toBeLessThan(6);
    await close();
  });

  it("leaves the names as they are typed, where they are typed", async () => {
    orchard.setSetting("flows.publishers", ["sam", "kim"], "Sam", { via: "cli" });
    const { page, close } = await open("orchard");
    const names = page.getByRole("textbox", { name: /People who may publish/ });
    const caret = () => names.evaluate((field) => (field as HTMLInputElement).selectionStart);
    expect(await names.inputValue()).toBe("sam, kim");
    await names.focus();
    await names.evaluate((field) => (field as HTMLInputElement).setSelectionRange(5, 5));
    await page.keyboard.press("Backspace");
    expect([await names.inputValue(), await caret()]).toEqual(["sam,kim", 4]);
    // The same two people: nothing to save.
    expect(await footer(page).count()).toBe(0);
    await page.keyboard.type("jo ,");
    expect([await names.inputValue(), await caret()]).toEqual(["sam,jo ,kim", 8]);
    await save(page);
    expect(orchard.settingValue("flows.publishers").value).toEqual(["sam", "jo", "kim"]);
    await expect.poll(() => names.inputValue()).toBe("sam, jo, kim");
    await close();
  });

  it("has nothing to save once a new flow's setting is put back, however it is stored", async () => {
    harbor.setSetting("flows.defaultsForNew", { roundCap: 5, independence: "session" }, "Sam", { via: "cli" });
    const { page, close } = await open("harbor");
    await choose(page, "flows.defaultsForNew:independence", "Anyone");
    await footer(page).waitFor();
    await choose(page, "flows.defaultsForNew:independence", "A new session");
    expect(await footer(page).count()).toBe(0);
    await close();
  });

  it("says a chosen flow is gone under its row on a phone, beside nothing it could squeeze", async () => {
    orchard.setSetting("flows.byKind", { bug: bugFix }, "Sam", { via: "cli" });
    orchard.db.prepare("UPDATE flows SET retired_at = ? WHERE id = ?").run(new Date().toISOString(), bugFix);
    for (const width of [360, 390]) {
      const { page, close } = await open("orchard", { ...PHONE, viewport: { width, height: 844 } });
      const bug = row(page, "flows.byKind:bug");
      const note = bug.getByText("Tickets follow the workspace default until you choose another.");
      const [whole, name, menu, said] = await Promise.all([bug, bug.locator("label"), bug.getByRole("combobox"), note].map((each) => each.boundingBox()));
      expect(said!.y).toBeGreaterThanOrEqual(menu!.y + menu!.height);
      expect(said!.width).toBeGreaterThan(whole!.width * 0.8);
      expect(name!.x + name!.width).toBeLessThanOrEqual(menu!.x);
      expect(menu!.x + menu!.width).toBeLessThanOrEqual(whole!.x + whole!.width);
      // 44px of touch on a 32px field: a finger just under it is still on its label.
      const names = page.getByRole("textbox", { name: /People who may publish/ });
      await names.scrollIntoViewIfNeeded();
      expect(await names.evaluate((field) => {
        const { left, bottom } = field.getBoundingClientRect();
        return document.elementFromPoint(left + 40, bottom + 5)?.closest("label")?.contains(field) ?? false;
      })).toBe(true);
      await close();
    }
    // A label names a control: what is always on has none.
    const { page, close } = await open("orchard");
    expect(await row(page, "flows.floor:always:worklog-current").locator("label[for]").count()).toBe(0);
    await close();
    orchard.db.prepare("UPDATE flows SET retired_at = NULL WHERE id = ?").run(bugFix);
    orchard.resetSetting("flows.byKind", "Sam", { via: "cli" });
  });

  it("drops the flow chosen for a task type that went, says so, and saves the rest", async () => {
    const { page, close } = await open("orchard");
    const dropped = page.locator("[data-flow-settings-dropped]");
    await choose(page, "flows.byKind:chore", "Bug fix");
    orchard.applyKindOps([{ op: "remove", id: "chore" }], "Sam");
    await expect.poll(() => dropped.count(), { timeout: 10_000 }).toBe(1);
    expect(await dropped.innerText()).toContain('"chore" is no longer a task type here.');
    expect(await footer(page).count()).toBe(0);

    // Gone while the save is on its way: the store refuses the batch, and the row is no longer there to say why.
    await choose(page, "flows.byKind:spike", "Bug fix");
    expect(await dropped.count()).toBe(0);
    await choose(page, "flows.rowCue", "Never");
    let saves = 0;
    await page.route("**/api/settings", async (route) => {
      if (route.request().method() === "POST" && saves++ === 0) {
        orchard.applyKindOps([{ op: "remove", id: "spike" }], "Sam");
        await row(page, "flows.byKind:spike").waitFor({ state: "detached" });
      }
      await route.continue();
    });
    const answer = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/api/settings"));
    await footer(page).getByRole("button", { name: "Save" }).click();
    expect((await answer).status()).toBe(409);
    await dropped.waitFor();
    expect(await dropped.innerText()).toContain('"spike" is no longer a task type here.');
    expect(await footer(page).innerText()).toContain("1 unsaved change");
    await save(page);
    expect(orchard.settingValue("flows.rowCue").value).toBe("never");
    expect(orchard.settingValue("flows.byKind").value).toEqual({});
    await close();
  }, 40_000);
});
