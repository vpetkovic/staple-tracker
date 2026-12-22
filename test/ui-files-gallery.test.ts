/// <reference lib="dom" />
/**
 * The Files tab in a real browser, at a desk width and a phone width.
 *
 * Skipped, saying why, when the UI bundle is missing (`npm run build:ui`) or
 * this machine has no Chromium for playwright-core. The bytes and the safe
 * content type are pinned in test/ui-file.test.ts; this one checks the media
 * grid (two across on a phone), the side panel and its resize edge, touch
 * overflow actions on rows, zoomable lightbox gestures and wheel zoom,
 * two-stage Escape, Compare Hold, the phone PDF interstitial, the empty state,
 * the failed Activity preview's way back to Files, and zero horizontal overflow.
 */
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { selectDetailTab } from "./fixtures/detail-tabs.js";

const reason = browserSkipReason("ui-files-gallery");

function makeSolidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = rgb[0];
    row[1 + x * 3 + 1] = rgb[1];
    row[1 + x * 3 + 2] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = makeSolidPng(800, 1200, [220, 68, 55]);
const pngAfter = makeSolidPng(800, 1200, [37, 99, 235]);

let home: string;
let ui: UiHandle;
let origin: string;
let token: string;
let browser: Browser;
let galleryRef = "";
let previewRef = "";
let emptyRef = "";
let htmlId = "";

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
const DESK = { viewport: { width: 1440, height: 900 } };

beforeAll(async () => {
  if (reason) return;
  home = mkdtempSync(join(tmpdir(), "staple-gallery-"));
  process.env.STAPLE_HOME = home;
  process.env.NODE_NO_WARNINGS = "1";
  const ws = initWorkspace({ global: true, slug: "gallery" });
  const gallery = ws.store.createIssue({ title: "Gallery of evidence" });
  const empty = ws.store.createIssue({ title: "Nothing attached" });
  galleryRef = gallery.identifier;
  emptyRef = empty.identifier;
  previewRef = ws.store.createIssue({ title: "Missing preview" }).identifier;
  ws.store.attachFile(previewRef, { filename: "preview.png", bytes: png, author: "ada" });
  ws.store.attachFile(gallery.identifier, { filename: "before.png", bytes: png, caption: "before the change", author: "ada" });
  ws.store.attachFile(gallery.identifier, { filename: "after.png", bytes: pngAfter, caption: "after the change", author: "ada" });
  ws.store.attachFile(gallery.identifier, { filename: "notes.pdf", bytes: Buffer.from("%PDF-1.4\n%%EOF\n"), author: "ada" });
  ws.store.attachFile(gallery.identifier, { filename: "build.log", bytes: Buffer.from("build log\nline two\n"), author: "ada" });
  ws.store.attachFile(gallery.identifier, {
    filename: "walk.mp4",
    bytes: Buffer.from("\0\0\0\x18ftypisom\0\0\0\0isom"),
    author: "ada",
  });
  const page = ws.store.attachFile(gallery.identifier, {
    filename: "page.html",
    bytes: Buffer.from("<!DOCTYPE html><html><body><script>parent.STAPLE_PWNED=1</script></body></html>"),
    author: "ada",
  });
  htmlId = page.id;
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: ws.dbPath });
  await once(ui.server, "listening");
  token = ui.token;
  origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

async function openFiles(device: typeof PHONE | typeof DESK, ref: string): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext(device);
  const p = await context.newPage();
  await p.goto(`${origin}/?view=tasks&token=${token}`, { waitUntil: "domcontentloaded" });
  await p.locator(`[data-testid="task-row"][data-identifier="${ref}"]`).click();
  await selectDetailTab(p, "files");
  await p.locator("[data-files]").waitFor();
  return { page: p, context };
}

describe.skipIf(Boolean(reason))("the files gallery", () => {
  it("opens a file in a side panel beside the ticket, and the edge sets the width", async () => {
    const { page: p, context } = await openFiles(DESK, galleryRef);
    await p.locator('[data-file-kind="image"] img').first().waitFor();
    expect(await p.getByRole("tab", { name: "Documents" }).count()).toBe(1);
    expect(await p.locator("[data-file-filter]").count()).toBe(6);
    const grid = await p.locator("[data-file-images]").evaluate((el) => getComputedStyle(el).display);
    expect(grid).toBe("grid");
    expect(await p.locator("[data-file-split]").count()).toBe(0);
    expect(await p.locator("[data-file-panel]").count()).toBe(0);
    await p.locator('[data-file-row][data-file-kind="pdf"]').click();
    const panel = p.locator("[data-file-panel]");
    await panel.waitFor();
    await p.locator("[data-file-viewer] iframe").waitFor();
    const task = await p.locator("[data-detail-overlay]").boundingBox();
    const before = await panel.boundingBox();
    expect(task).toBeTruthy();
    expect(before).toBeTruthy();
    expect(Math.abs(before!.x + before!.width - task!.x)).toBeLessThanOrEqual(2);
    const handle = p.locator("[data-file-panel-resize]");
    const grip = await handle.boundingBox();
    expect(grip).toBeTruthy();
    await p.mouse.move(grip!.x + grip!.width / 2, grip!.y + 80);
    await p.mouse.down();
    await p.mouse.move(grip!.x + grip!.width / 2 - 120, grip!.y + 80, { steps: 8 });
    await p.mouse.up();
    const after = await panel.boundingBox();
    expect(after!.width).toBeGreaterThan(before!.width + 80);
    await p.locator('[data-file-row][data-file-kind="video"]').click();
    await p.locator("[data-file-viewer] video").waitFor();
    expect(await p.locator("iframe").count()).toBe(0);
    await p.locator('[data-file-row][data-file-kind="text"]').click();
    await p.locator("[data-file-viewer] pre", { hasText: "build log" }).waitFor();
    expect(await p.locator("video").count()).toBe(0);
    await p.screenshot({ path: join(home, "files-desk.png"), fullPage: true });
    await p.keyboard.press("Escape");
    expect(await p.locator("[data-file-panel]").count()).toBe(0);
    expect(await p.getByRole("tab", { name: "Files" }).count()).toBe(1);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await context.close();
  });

  it("renders a 2-column gallery, overflow download menu, PDF interstitial, and full-width sheets on phone", async () => {
    const { page: p, context } = await openFiles(PHONE, galleryRef);
    await p.locator('[data-file-kind="image"] img').first().waitFor();

    // Verify 2-column responsive gallery grid with tiles ~150-190px wide on 390px phone
    const tiles = p.locator('li[data-file-kind="image"]');
    expect(await tiles.count()).toBe(2);
    const box0 = await tiles.nth(0).boundingBox();
    const box1 = await tiles.nth(1).boundingBox();
    expect(box0).toBeTruthy();
    expect(box1).toBeTruthy();
    expect(Math.abs(box0!.y - box1!.y)).toBeLessThanOrEqual(2);
    expect(box0!.width).toBeGreaterThanOrEqual(145);
    expect(box0!.width).toBeLessThanOrEqual(195);

    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // Touch overflow `⋯` -> Download works on phone
    const pdfRow = p.locator("li[data-file]", { has: p.locator('[data-file-row][data-file-kind="pdf"]') });
    await pdfRow.locator("[data-file-more]").click();
    const [download] = await Promise.all([
      p.waitForEvent("download"),
      p.getByRole("menuitem", { name: "Download" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("notes.pdf");

    // PDF on phone renders the native-viewer interstitial with no iframe
    await p.locator('[data-file-row][data-file-kind="pdf"]').click();
    const panel = p.locator("[data-file-panel]");
    await panel.waitFor();
    expect(await p.locator("[data-file-panel-resize]").count()).toBe(0);
    await p.locator("[data-pdf-interstitial]").waitFor();
    expect(await p.locator("[data-file-viewer] iframe").count()).toBe(0);
    expect(await panel.getByRole("button", { name: "Open PDF" }).count()).toBe(1);
    await panel.getByRole("button", { name: "Close file" }).click();
    expect(await p.locator("[data-file-panel]").count()).toBe(0);

    // Video opens full-bleed on phone sheet
    await p.locator('[data-file-row][data-file-kind="video"]').evaluate((el) => el.scrollIntoView({ block: "center" }));
    await p.locator('[data-file-row][data-file-kind="video"]').click();
    await panel.waitFor();
    const box = await panel.boundingBox();
    expect(box!.width).toBeGreaterThan(370);
    await p.locator("[data-file-viewer] video").waitFor();
    await panel.getByRole("button", { name: "Close file" }).click();
    expect(await p.locator("[data-file-panel]").count()).toBe(0);

    // Text log opens full-bleed wrapped
    await p.locator('[data-file-row][data-file-kind="text"]').evaluate((el) => el.scrollIntoView({ block: "center" }));
    await p.locator('[data-file-row][data-file-kind="text"]').click();
    await p.locator("[data-file-viewer] pre", { hasText: "build log" }).waitFor();
    await p.screenshot({ path: join(home, "files-phone.png"), fullPage: true });
    await context.close();
  });

  it("supports phone lightbox double-tap zoom and horizontal swipe navigation", async () => {
    const { page: p, context } = await openFiles(PHONE, galleryRef);
    const tile = p.locator('[data-file-kind="image"] button').first();
    await tile.locator("img").waitFor({ timeout: 8000 });
    await tile.click();

    const dialog = p.locator('[data-file-lightbox][data-image-ready="true"]');
    await dialog.waitFor({ timeout: 3000 });
    const stage = dialog.locator("[data-lightbox-stage]");
    const stageBox = await stage.boundingBox();
    expect(stageBox).toBeTruthy();

    const initialZoom = Number(await dialog.getAttribute("data-lightbox-zoom"));
    expect(initialZoom).toBeGreaterThan(0);

    // Double-tap zooms in and hides chrome on phone
    await stage.dblclick({ position: { x: stageBox!.width / 2, y: stageBox!.height / 2 } });
    await p.waitForTimeout(100);
    const zoomedIn = Number(await dialog.getAttribute("data-lightbox-zoom"));
    expect(zoomedIn).toBeGreaterThan(initialZoom);
    expect(await dialog.getAttribute("data-chrome")).toBe("hidden");

    // Double-tap again returns to fit and restores chrome
    await stage.dblclick({ position: { x: stageBox!.width / 2, y: stageBox!.height / 2 } });
    await p.waitForTimeout(100);
    expect(Number(await dialog.getAttribute("data-lightbox-zoom"))).toBe(initialZoom);
    expect(await dialog.getAttribute("data-chrome")).toBe("shown");

    // Horizontal swipe at 1x steps to the second image
    const beforeText = await dialog.innerText();
    const startX = stageBox!.x + stageBox!.width * 0.8;
    const endX = stageBox!.x + stageBox!.width * 0.15;
    const midY = stageBox!.y + stageBox!.height / 2;
    await p.mouse.move(startX, midY);
    await p.mouse.down();
    await p.mouse.move(endX, midY, { steps: 10 });
    await p.mouse.up();
    await p.waitForTimeout(100);
    const afterText = await dialog.innerText();
    expect(afterText).not.toBe(beforeText);

    await context.close();
  });

  it("downloads and opens from a shortcut, and a download-only row does not open", async () => {
    const { page: p, context } = await openFiles(DESK, galleryRef);
    await p.locator('[data-file-kind="image"] img').first().waitFor();
    const other = p.locator('[data-file-row][data-file-kind="other"]');
    expect(await other.evaluate((el) => el.tagName)).toBe("DIV");
    await other.click();
    expect(await p.locator("[data-file-panel]").count()).toBe(0);
    expect(await p.locator("[data-file-lightbox]").count()).toBe(0);

    const pdf = p.locator("[data-file]", { has: p.locator('[data-file-row][data-file-kind="pdf"]') });
    const [download] = await Promise.all([
      p.waitForEvent("download"),
      pdf.getByRole("button", { name: "Download notes.pdf" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("notes.pdf");
    expect(await p.locator("[data-file-panel]").count()).toBe(0);

    const openBefore = p.getByRole("button", { name: "Open before.png" });
    const image = p.locator('li[data-file-kind="image"]', { has: openBefore });
    await image.locator("img").waitFor();
    const [popup] = await Promise.all([p.waitForEvent("popup"), openBefore.click()]);
    expect(await p.locator("[data-file-lightbox]").count()).toBe(0);
    expect(await p.locator("[data-file-panel]").count()).toBe(0);
    await popup.close();

    const [htmlPopup] = await Promise.all([
      p.waitForEvent("popup"),
      p.getByRole("button", { name: "Open page.html" }).click(),
    ]);
    expect(await p.locator("[data-file-panel]").count()).toBe(0);
    await htmlPopup.close();
    expect(await p.getByRole("button", { name: "Download walk.mp4" }).count()).toBe(1);
    await context.close();
  });

  it("opens an image in the desktop lightbox with wheel zoom, Compare Hold, and two-stage Escape", async () => {
    const { page: p, context } = await openFiles(DESK, galleryRef);
    const tile = p.locator('[data-file-kind="image"] button').first();
    await tile.locator("img").waitFor({ timeout: 8000 });
    await tile.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await tile.click();

    const dialog = p.locator('[data-file-lightbox][data-image-ready="true"]');
    await dialog.waitFor({ timeout: 3000 });
    const stage = dialog.locator("[data-lightbox-stage]");
    const opened = await dialog.innerText();
    const startedOnBefore = opened.includes("before the change");
    expect(startedOnBefore || opened.includes("after the change")).toBe(true);

    // Wheel zoom increases the true-pixel HUD percentage
    const fitPct = Number(await dialog.getAttribute("data-lightbox-zoom"));
    const stageBox = await stage.boundingBox();
    expect(stageBox).toBeTruthy();
    await p.mouse.move(stageBox!.x + stageBox!.width / 2, stageBox!.y + stageBox!.height / 2);
    await p.mouse.wheel(0, -300);
    await p.waitForTimeout(80);
    const zoomedPct = Number(await dialog.getAttribute("data-lightbox-zoom"));
    expect(zoomedPct).toBeGreaterThan(fitPct);
    expect(await dialog.locator("[data-lightbox-hud]").innerText()).toContain(`${zoomedPct}%`);

    // Stepping to the sibling of matching dimensions preserves zoom (Compare Hold)
    const next = dialog.getByRole("button", { name: "Next" });
    const previous = dialog.getByRole("button", { name: "Previous" });
    if (await next.isEnabled()) await next.click();
    else await previous.click();
    await p.waitForTimeout(100);
    const stepped = await dialog.innerText();
    expect(stepped.includes(startedOnBefore ? "after the change" : "before the change")).toBe(true);
    expect(Number(await dialog.getAttribute("data-lightbox-zoom"))).toBe(zoomedPct);

    // Two-stage Escape: first resets zoom to fit, second closes lightbox
    await p.keyboard.press("Escape");
    await p.waitForTimeout(80);
    expect(await p.locator("[data-file-lightbox]").count()).toBe(1);
    expect(Number(await dialog.getAttribute("data-lightbox-zoom"))).toBe(fitPct);

    await p.keyboard.press("Escape");
    expect(await p.locator("[data-file-lightbox]").count()).toBe(0);
    await context.close();
  });

  it("replaces a failed Activity preview with a working link to Files", async () => {
    const context = await browser.newContext(DESK);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.route("**/api/file?*", route => route.fulfill({ status: 404 }));
      await page.goto(`${origin}/?issue=${previewRef}&token=${token}`);
      await page.getByRole("tab", { name: "Activity" }).click();
      const thumb = page.getByRole("button", { name: "preview.png. Open Files" });
      await thumb.scrollIntoViewIfNeeded();
      await thumb.locator("svg").waitFor();
      expect(await thumb.locator("span").count()).toBe(0);
      await thumb.click();
      await page.locator("[data-files]").waitFor();
    } finally {
      await context.close();
    }
  });

  it("says when a ticket has no files", async () => {
    const { page: p, context } = await openFiles(PHONE, emptyRef);
    expect(await p.locator("[data-files]").innerText()).toContain("No files yet");
    expect(await p.locator("[data-file-filter]").count()).toBe(0);
    await selectDetailTab(p, "documents");
    expect(await p.locator("[data-detail-empty]").innerText()).toContain("No documents yet");
    await context.close();
  });

  it("does not run an html file opened from this app", async () => {
    const { page: p, context } = await openFiles(DESK, galleryRef);
    const flagged = await p.evaluate(async ({ url, token: bearer }) => {
      const mark = window as unknown as { STAPLE_PWNED?: number };
      mark.STAPLE_PWNED = 0;
      const frame = document.createElement("iframe");
      frame.src = `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(bearer)}`;
      document.body.append(frame);
      await new Promise((resolve) => setTimeout(resolve, 500));
      return mark.STAPLE_PWNED ?? 0;
    }, { url: `${origin}/api/file?id=${htmlId}`, token });
    expect(flagged).toBe(0);
    const response = await p.request.get(`${origin}/api/file?id=${htmlId}`, { headers: { "x-staple-token": token } });
    expect(response.headers()["content-type"]).toBe("application/octet-stream");
    await context.close();
  });
});
