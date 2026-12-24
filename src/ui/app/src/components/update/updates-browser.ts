/// <reference lib="dom" />
/**
 * Opens an update surface (`updates.fixture.tsx`) in Chromium over the app's own built stylesheet, as
 * `components/analytics/widgets-browser.test.tsx` does: what a press sends, where the focus goes and
 * how big a control is under a finger are facts about a browser.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { browserSkipReason, chromium } from "../../../../../../test/fixtures/browser-support.ts";
import type { SentRequest } from "./updates.fixture";

export { browserSkipReason };

const DIST = fileURLToPath(new URL("../../../dist/", import.meta.url));
const APP_SRC = fileURLToPath(new URL("../../", import.meta.url));

export const DESK: BrowserContextOptions = { viewport: { width: 1280, height: 900 } };
export const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

export type Answers = Record<string, { status?: number; body: unknown } | { status?: number; body: unknown }[]>;

export interface SurfaceOptions {
  surface: "shell" | "updates" | "computers";
  answers: Answers;
  context?: BrowserContextOptions;
  /** The page is open on another device than the one that serves it. */
  remote?: boolean;
}

export async function startSurfaces() {
  const index = readFileSync(join(DIST, "index.html"), "utf8");
  const sheet = /href="\.?\/?(assets\/[^"]+\.css)"/.exec(index)?.[1];
  if (!sheet) throw new Error("the UI bundle's index.html names no stylesheet");
  const lazy = readdirSync(join(DIST, "assets")).filter((file) => /^chunk-.+\.css$/.test(file)).sort();
  const css = [sheet, ...lazy.map((file) => `assets/${file}`)].map((file) => readFileSync(join(DIST, file), "utf8")).join("\n");
  const out = await build({
    entryPoints: [fileURLToPath(new URL("./updates.fixture.tsx", import.meta.url))],
    bundle: true, write: false, format: "iife", jsx: "automatic", alias: { "@": APP_SRC },
    define: { "process.env.NODE_ENV": '"production"' }, loader: { ".css": "empty" }, logLevel: "silent",
  });
  const script = out.outputFiles[0]!.text;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}</style></head><body class="bg-background text-foreground"><div id="root"></div></body></html>`;
  const browser: Browser = await chromium.launch();

  /** The surface on a page of its own; page errors fail the test. */
  async function onSurface(options: SurfaceOptions, run: (page: Page, sent: (match?: string) => Promise<SentRequest[]>) => Promise<void>): Promise<void> {
    const context = await browser.newContext(options.context ?? DESK);
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      // A real origin, so the page has an address, a history and a storage. Nothing leaves the browser.
      await context.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto("http://127.0.0.1/");
      await page.evaluate(({ surface, answers, remote }) => Object.assign(window, { surface, answers, remote }), { surface: options.surface, answers: options.answers, remote: options.remote ?? false });
      await page.addScriptTag({ content: script });
      const sent = (match = "") => page.evaluate((text) => window.requests.filter((request) => `${request.method} ${request.path}`.includes(text)), match);
      await run(page, sent);
      if (errors.length > 0) throw new Error(`the page threw: ${errors.join("; ")}`);
    } finally {
      await context.close();
    }
  }
  return { onSurface, close: () => browser.close() };
}

export type Surfaces = Awaited<ReturnType<typeof startSurfaces>>;
