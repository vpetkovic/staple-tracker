/**
 * The "Usage" settings section against the REAL server, through its REAL wiring.
 *
 * The real HTTP server (`src/ui/server.ts`, in this process) runs on a staple home private
 * to this file. The section is driven through `createTelemetryController` with
 * `PAGE_TELEMETRY_API`: the same handlers and state `TelemetrySection` runs, calling the
 * page's own `lib/api.ts` functions, whose `fetch` is pointed at the test server. The panel
 * is rendered with `react-dom/server` from the controller's state.
 */
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApiError, getBudgetCollection, isCrossOriginRefusal, setBudgetCapture } from "@/lib/api";
import { CROSS_ORIGIN_MESSAGE, describeRefusal } from "@/lib/refusal";
import { GuardRefusal } from "@/components/GuardRefusal";
import { CLOUD_CATEGORY } from "./cloud-settings";
import { PAGE_TELEMETRY_API, TelemetryPanel, type TelemetryView } from "./TelemetrySection";
import { createTelemetryController, type TelemetryController } from "./telemetry-controller";
import { PRIVACY_NOTE, TELEMETRY_CATEGORY_ID, collectResultText, withTelemetryCategory } from "./telemetry-settings";
import { deleteProxySource, saveProxySource } from "../../../../core/telemetry/proxy-sources.ts";
import { initWorkspace } from "../../../../core/workspace.ts";
import { startUiServer } from "../../../server.ts";
import { asForeignPage } from "../../../../../test/fixtures/foreign-page.ts";

const PHONE = "http://100.90.235.4:4440";

let root: string;
let userHome: string;
let home: string;
let ui: { server: Server; token: string; close(): void };
let origin: string;
let sendOrigin: string | null = null;
let sendOriginWithTokenHeader = false;
const realFetch = globalThis.fetch;
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "staple-telemetry-e2e-"));
  userHome = join(root, "home");
  home = join(userHome, ".staple");
  mkdirSync(home, { recursive: true });
  for (const key of ["HOME", "STAPLE_HOME"]) saved[key] = process.env[key];
  process.env.HOME = userHome;
  process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ dir: join(root, "repo"), slug: "telemetrye2e" });
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: join(root, "repo", ".staple", "staple.db") });
  await once(ui.server, "listening");
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  globalThis.fetch = ((input: string | URL | Request, init: RequestInit = {}) => {
    const baseHeaders = { ...(init.headers as Record<string, string>), "x-staple-token": ui.token, ...(sendOrigin ? { origin: sendOrigin } : {}) };
    const headers = sendOrigin && sendOriginWithTokenHeader ? baseHeaders : asForeignPage(baseHeaders, origin);
    return realFetch(`${origin}${String(input)}`, { ...init, headers });
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  ui?.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  sendOrigin = null;
  sendOriginWithTokenHeader = false;
  const status = await getBudgetCollection();
  if (status.budgetCapture) await setBudgetCapture(false);
});

async function section(): Promise<TelemetryController> {
  const controller = createTelemetryController(PAGE_TELEMETRY_API);
  await controller.reload();
  return controller;
}

const html = (controller: TelemetryController): string =>
  renderToStaticMarkup(<TelemetryPanel view={controller.get() as TelemetryView} on={controller.handlers} />);

const text = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");

describe("the category and the device check", () => {
  it("sits under Global, after Cloud, and is not in the served registry", () => {
    const composed = withTelemetryCategory([
      { id: "statuses", label: "Statuses", description: "", scope: "workspace", editor: "statuses", order: 10 },
      CLOUD_CATEGORY,
      { id: "machine", label: "This machine", description: "", scope: "global", editor: "fields", order: 90 },
    ]);
    expect(composed.map((category) => category.id)).toEqual(["statuses", "cloud", TELEMETRY_CATEGORY_ID, "machine"]);
    expect(withTelemetryCategory([])).toEqual([]);
  });

  it("only the Origin check's refusal reads as cross-origin, and every view words it the same", () => {
    const cross = new ApiError(403, { code: "forbidden", message: "Cross-origin request rejected (Origin: x)", detail: { reason: "cross_origin" } });
    const other = new ApiError(403, { code: "forbidden", message: "not a member" });
    expect(isCrossOriginRefusal(cross)).toBe(true);
    expect(isCrossOriginRefusal(other)).toBe(false);
    expect(describeRefusal(cross)).toMatchObject({ message: CROSS_ORIGIN_MESSAGE, serverMessage: "Cross-origin request rejected (Origin: x)" });
    expect(describeRefusal(other).message).toBe("not a member");
  });

  it("the task dialog's refusal strip frames a cross-origin refusal as 'only from this computer's browser', not as a guard", () => {
    const refusal = describeRefusal(new ApiError(403, { code: "forbidden", message: "Cross-origin request rejected (Origin: x)", detail: { reason: "cross_origin" } }));
    const strip = text(renderToStaticMarkup(<GuardRefusal refusal={refusal} />));
    expect(strip).toContain("only from this computer's browser");
    expect(strip).toContain(CROSS_ORIGIN_MESSAGE);
    expect(strip).not.toMatch(/refused by the store|not retryable/i);
    const guard = text(renderToStaticMarkup(<GuardRefusal refusal={describeRefusal(new ApiError(409, { code: "conflict", message: "in_progress requires an assignee" }))} />));
    expect(guard).toMatch(/refused by the store/i);
  });
});

describe("Settings → Usage layout", () => {
  it("renders Agent hooks, Usage tracking, and CLIProxyAPI hubs with no legacy local-folder settings", async () => {
    const page = await section();
    const markup = html(page);
    const shown = text(markup);
    expect(shown).toMatch(/Agent hooks.*Usage tracking.*CLIProxyAPI hubs/);
    expect(shown).toContain("every 5 minutes while Staple is running");
    expect(shown).not.toMatch(/Local Claude & Codex folders|Automatic collection|Where readings come from|Add an account link|Live checks/);
    expect(markup).not.toContain('data-testid="telemetry-local"');
    expect(markup).not.toContain('data-testid="telemetry-automatic"');
    expect(markup).not.toContain('data-testid="telemetry-bindings"');
    expect(markup).not.toContain('data-testid="telemetry-sources"');
    expect(markup).not.toContain('data-testid="telemetry-live"');
  });
});

describe("usage tracking", () => {
  it("starts Off with the privacy note, turns On and Off with confirmation, and updates headline when a hub is configured", async () => {
    const page = await section();
    const offMarkup = html(page);
    expect(/>Tracking<[\s\S]*?<span data-tone="(\w+)"[^>]*><span[^>]*><\/span>([^<]*)<\/span>/.exec(offMarkup)?.slice(1)).toEqual(["neutral", "Off"]);
    expect(text(offMarkup)).toContain("Automatic plan checks are off.");
    expect(text(offMarkup)).toContain(PRIVACY_NOTE);

    page.handlers.onCaptureAsk();
    expect(text(html(page))).toContain("Turn usage tracking on? Staple will collect plan limits from enabled CLIProxyAPI hubs.");
    await page.handlers.onCaptureConfirm();
    expect(page.get().status?.budgetCapture).toBe(true);
    expect(text(html(page))).toContain("Add a CLIProxyAPI hub below to start collecting plan readings.");

    const source = saveProxySource(home, { label: "Hub", url: "http://127.0.0.1:8317", managementKey: "test-only" });
    try {
      await page.handlers.onRefresh();
      expect(text(html(page))).toContain("Usage tracking is on and working.");
    } finally {
      deleteProxySource(home, source.id);
    }

    page.handlers.onCaptureAsk();
    expect(text(html(page))).toContain("Turn usage tracking off? Automatic checks stop.");
    await page.handlers.onCaptureConfirm();
    expect(page.get().status?.budgetCapture).toBe(false);
    expect(page.get().notice).toMatchObject({ tone: "ok", text: "Usage tracking is off. Readings already saved are kept." });
  });
});

describe("collect now", () => {
  it("reports hub readings and handles no enabled hub cleanly", async () => {
    const page = await section();
    await setBudgetCapture(true);
    await page.handlers.onCollect();
    const result = page.get().lastCollect!;
    expect(collectResultText(result)).toBe("No enabled CLIProxyAPI hub to check.");
    const proxies = {
      ...result.proxies,
      outcomes: [{ id: "cliproxy-nas", label: "NAS", outcome: "polled" as const, accounts: 1, accountsFailed: 0, readingsAdded: 2, message: null }],
      readingsAdded: 2,
      refreshedCount: 1,
    };
    expect(collectResultText({ ...result, proxies })).toBe("CLIProxyAPI hubs returned 2 new readings.");
  });
});

describe("from another device (the tailnet)", () => {
  it("allows turning usage tracking on from another origin when holding the token header", async () => {
    sendOrigin = PHONE;
    sendOriginWithTokenHeader = true;
    const page = await section();
    const markup = html(page);
    expect(markup).not.toContain("data-remote-note");
    expect(markup).not.toContain("You're viewing this from another device");
    for (const action of ["capture-on", "collect"]) {
      expect(markup, action).not.toMatch(new RegExp(`<button[^>]*disabled=""[^>]*data-action="${action}"|<button[^>]*data-action="${action}"[^>]*disabled=""`));
    }
    page.handlers.onCaptureAsk();
    await page.handlers.onCaptureConfirm();
    expect((await getBudgetCollection()).budgetCapture).toBe(true);
  });

  it("surfaces a cross-origin refusal (no token header) clearly without mutating state", async () => {
    const page = await section();
    sendOrigin = PHONE;
    page.handlers.onCaptureAsk();
    await page.handlers.onCaptureConfirm();
    expect(page.get().notice).toMatchObject({ tone: "cross_origin", text: CROSS_ORIGIN_MESSAGE });
    expect(page.get().notice?.details).toContain("Cross-origin request rejected");
    sendOrigin = null;
    expect(await getBudgetCollection()).toMatchObject({ budgetCapture: false });
    expect(text(html(page))).toContain("Changes can only be made from this computer's browser.");
  });
});

it("shows agent hook readiness independently of budget consent and previews setup without edits", async () => {
  const page = await section();
  const markup = html(page);
  expect(text(markup)).toContain("Agent hooks");
  expect(text(markup)).toContain("staple run hook install codex --user --observe --print");
  expect(text(markup)).toContain("Qwen Code");
  expect(text(markup)).toContain("No delivery yet");
  expect(markup).not.toContain("hook-pairings.json");
  expect(page.get().status?.budgetCapture).toBe(false);
});
