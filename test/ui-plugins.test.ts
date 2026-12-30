/// <reference lib="dom" />
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activationStatus, changeActivation } from "../src/core/plugins/activation.js";
import { cursorAt, cursorFile } from "../src/core/plugins/cursor.js";
import { installPlugin } from "../src/core/plugins/install.js";
import { removePluginTree } from "../src/core/plugins/inventory.js";
import { PluginProviders } from "../src/core/plugins/provider-adapter.js";
import { pluginPool } from "../src/core/plugins/pool.js";
import * as runtime from "../src/core/plugins/process.js";
import { workspaceKey } from "../src/core/plugins/workspace-key.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const id = "example.release-notes";
const confirm = () => true;
let home: string, ui: UiHandle, origin: string, ws: ReturnType<typeof initWorkspace>;
async function install(example: string, changes = {}) {
  const dir = join(home, example);
  mkdirSync(dir);
  const manifest = JSON.parse(readFileSync(join("examples/plugins", example, "staple-plugin.json"), "utf8"));
  writeFileSync(join(dir, "staple-plugin.json"), JSON.stringify({ ...manifest, ...changes }));
  writeFileSync(join(dir, "main.mjs"), example === "tiny-issues"
    ? readFileSync("test/fixtures/plugins/provider.mjs") : "throw Error('must never run')");
  await installPlugin(dir, { confirm });
  return manifest.id as string;
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "ui-plugins-"));
  vi.stubEnv("STAPLE_HOME", home);
  ws = initWorkspace({ global: true, slug: "harbor" });
  await install("template");
  await changeActivation(id, { store: ws.store, action: "enable", grantRequested: true, confirm });
  ui = startUiServer({ port: 0, hub: false, db: ws.dbPath, discoverPullRequests: false });
  await once(ui.server, "listening");
  origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
});
afterEach(() => {
  ui?.close();
  ws.store.db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  removePluginTree(home);
});

const read = () => fetch(origin + "/api/plugins", { headers: { "x-staple-token": ui.token } });
const disable = (body: object, header = true) => fetch(origin + "/api/plugins/disable", {
  method: "POST", body: JSON.stringify(body), headers: {
    origin: "https://phone.example", "content-type": "application/json",
    ...(header ? { "x-staple-token": ui.token } : { authorization: "Bearer " + ui.token }),
  },
});

it("only reads local metadata, including missing variables, without returning credentials or running plugins", async () => {
  vi.stubEnv("SAMPLE_URL", "a-private-url");
  vi.stubEnv("SAMPLE_KEY", "a-private-token");
  const hook = await install("notify-webhook", { name: "Webhook a-private-url" });
  await changeActivation(hook, { store: ws.store, action: "enable", config: { url: "SAMPLE_URL", token: "SAMPLE_KEY" }, confirm });
  const cursor = cursorFile(workspaceKey(ws.store), hook, "notify");
  cursor.save({ ...cursorAt(ws.store), paused: true, failures: 5 });
  const launch = vi.spyOn(runtime, "launchPlugin");
  const network = vi.spyOn(globalThis, "fetch");
  const response = await read();
  expect(response.status).toBe(200);
  const text = await response.text();
  expect(text).not.toMatch(/a-private|consent|entrypoint|main\.mjs/);
  expect(text).not.toContain(home);
  expect(JSON.parse(text)).toMatchObject([
    { id: hook, scopes: [{ ws: "harbor", paused: ["notify"], variables: [{ name: "SAMPLE_URL", set: true }, { name: "SAMPLE_KEY", set: true }] }] },
    { id, scopes: [{ ws: "harbor", access: ["task.list"] }], requests: [{ name: "task.list", reason: "Find completed tasks for the draft." }] },
  ]);
  vi.stubEnv("SAMPLE_KEY", undefined);
  expect((await (await read()).json())[0].scopes[0]).toMatchObject({
    state: "needs setup", variables: [{ set: true }, { name: "SAMPLE_KEY", set: false }],
  });
  expect(launch).not.toHaveBeenCalled();
  expect(network).toHaveBeenCalledTimes(2);
});

it("calls access a person withheld limited, not unfinished setup", async () => {
  await changeActivation(id, { store: ws.store, action: "grants", revoke: ["task.list"], confirm });
  expect((await (await read()).json())[0].scopes[0]).toMatchObject({ state: "limited access", access: [] });
});

it("stops a real running provider and keeps the saved connection, never its values in the page", async () => {
  vi.stubEnv("CARDS_KEY", "private-token-value");
  const provider = await install("tiny-issues", { contributes: { providers: [{
    name: "issues", label: "Cards", itemLabel: "Card", host: { value: "cards.example" }, containerKind: "list",
    containerLabel: { singular: "List", plural: "Lists" }, supports: { search: true, resolve: true },
    config: [
      { key: "team", label: "Team", type: "string", required: true },
      { key: "token", label: "Variable", type: "envVar", required: true },
      { key: "active", label: "Active", type: "boolean", default: true },
      { key: "limit", label: "Limit", type: "number", integer: true, default: 3 },
    ],
  }] } });
  await changeActivation(provider, { action: "enable", confirm });
  const providers = new PluginProviders();
  const launch = vi.spyOn(runtime, "launchPlugin");
  const connection = await providers.configure(provider + "/issues", { config: { team: "private-team", token: "CARDS_KEY" } });
  const child = launch.mock.results[0]!.value as ReturnType<typeof runtime.launchPlugin>;
  const text = await (await read()).text();
  expect(text).toContain("CARDS_KEY");
  expect(text).not.toMatch(/private-team|private-token-value/);
  expect(launch).toHaveBeenCalledTimes(1);
  expect((await disable({ id: provider, ws: null })).ok).toBe(true);
  await child.closed;
  expect(providers.connections.resolve(connection.id)).toEqual(connection);
}, 10000);

it("does not apply an old approval to different plugin content", async () => {
  const path = join(home, "plugins/activation/workspaces", workspaceKey(ws.store), id + ".json");
  const approval = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...approval, digest: "a".repeat(64) }));
  expect(await (await read()).json()).toMatchObject([{ id, scopes: [{ state: "changed since approval", access: [] }] }]);
});

it("keeps damaged records beside usable plugins and escapes even hostile filenames", async () => {
  writeFileSync(join(home, "plugins/installed/broken.plugin.json"), "{");
  if (process.platform !== "win32") writeFileSync(join(home, "plugins/installed/evil\n$(exit).json"), "{}");
  const rows = await (await read()).json();
  expect(rows).toContainEqual(expect.objectContaining({ id: "broken.plugin", problem: expect.stringContaining("Cannot read") }));
  expect(rows).toContainEqual(expect.objectContaining({ id, version: "1.0.0" }));
  if (process.platform !== "win32") expect(rows).toContainEqual(expect.objectContaining({ id: "evil\\u000a$(exit)", validId: false }));
});

it("requires authentication, a POST and the app header for a remote Origin, and refuses other operations", async () => {
  expect((await fetch(origin + "/api/plugins")).status).toBe(401);
  expect((await fetch(origin + "/api/plugins/disable", { headers: { "x-staple-token": ui.token } })).status).toBe(405);
  expect((await disable({ id, ws: "harbor" }, false)).status).toBe(403);
  for (const body of [{ id, ws: "elsewhere" }, { id, ws: "" }, { id, ws: "harbor", action: "enable" }]) {
    expect((await disable(body)).ok).toBe(false);
  }
  for (const action of ["install", "enable", "grants", "update", "rollback", "remove"]) {
    expect((await fetch(origin + "/api/plugins/" + action, { method: "POST", headers: { "x-staple-token": ui.token } })).status).toBe(405);
  }
  expect(activationStatus(id, ws.store).state).toBe("enabled");
});

it("revokes only the named workspace and stops its warm process, or the machine service", async () => {
  const other = initWorkspace({ global: true, slug: "orchard" });
  try {
    await changeActivation(id, { store: other.store, action: "enable", confirm });
    const provider = await install("tiny-issues");
    await changeActivation(provider, { action: "enable", confirm });
    const revoke = vi.spyOn(pluginPool(), "revoke");
    expect((await disable({ id, ws: "harbor" })).status).toBe(200);
    expect(revoke).toHaveBeenCalledWith(id, workspaceKey(ws.store));
    expect(activationStatus(id, ws.store).state).toBe("not enabled");
    expect(activationStatus(id, other.store).state).toBe("enabled");
    expect((await disable({ id: provider, ws: null })).status).toBe(200);
    expect(revoke).toHaveBeenCalledWith(provider, undefined);
    expect(activationStatus(provider).state).toBe("not enabled");
  } finally { other.store.db.close(); }
});

describe.skipIf(Boolean(browserSkipReason("ui-plugins")))("Plugins on a phone", () => {
  it("loads on demand and confirms before turning off, with keyboard cancellation", async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      page.setDefaultTimeout(5000);
      let reads = 0;
      page.on("request", req => { if (req.url() === origin + "/api/plugins") reads++; });
      await page.goto(origin + "/?settings=machine&token=" + ui.token, { waitUntil: "networkidle" });
      expect(reads).toBe(0);
      await page.goto(origin + "/?settings=plugins");
      const plugin = page.getByRole("button", { name: /Release notes/ });
      await plugin.focus();
      await page.keyboard.press("Enter");
      const off = page.getByRole("button", { name: "Turn off", exact: true });
      await off.click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByText(/approve its access in your terminal/).waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent === "Cancel");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(activationStatus(id, ws.store).state).toBe("enabled");
      await off.click();
      await dialog.getByRole("button", { name: "Turn off" }).click();
      await page.getByText("staple plugins enable example.release-notes --ws harbor", { exact: true }).waitFor();
      expect(activationStatus(id, ws.store).state).toBe("not enabled");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally { await browser.close(); }
  });
});
