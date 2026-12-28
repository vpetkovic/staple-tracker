/// <reference lib="dom" />
/**
 * The Add workspace dialog, end to end in a real browser against a live all-workspaces server
 * with a scratch home: browsing the host's folders (path field with Tab completion, breadcrumbs,
 * badges, hidden folders), the live read-only preview for each kind of folder, creating with the
 * .gitignore switch and the Created proof, a legacy workspace added in place or moved behind its
 * opt-in box, redirects for worktrees and folders inside a workspace, refusals, a workspace
 * without a folder, Find in a folder as a cancellable search with a checklist, From a link
 * handing over to the join dialog, Locate for a missing row, and the phone's two-step sheet.
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { Hub } from "../src/core/hub.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";

const reason = browserSkipReason("ui-add-workspace-dialog");

const DESK = { viewport: { width: 1440, height: 900 } } satisfies BrowserContextOptions;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "ignore" });
}

function listed(): string[] {
  const hub = Hub.open();
  try {
    return hub.list().map((entry) => entry.slug).sort();
  } finally {
    hub.close();
  }
}

describe.skipIf(Boolean(reason))("the Add workspace dialog", () => {
  let browser: Browser;
  let ui: UiHandle;
  let root: string;
  let home: string;
  let code: string;
  let origin: string;
  const saved = { HOME: process.env.HOME, STAPLE_HOME: process.env.STAPLE_HOME };

  const dir = (...parts: string[]) => {
    const path = join(code, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const make = (name: string, tasks = 1, slug = name) => {
    const ws = initWorkspace({ dir: dir(name), slug });
    for (let i = 0; i < tasks; i += 1) ws.store.createIssue({ title: `${slug} task ${i + 1}` });
    ws.store.db.close();
    return ws.dbPath;
  };
  const unregister = (slug: string) => {
    const hub = Hub.open();
    try {
      hub.unregister(slug);
    } finally {
      hub.close();
    }
  };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "staple-add-dialog-")));
    home = join(root, "home");
    code = join(home, "code");
    process.env.HOME = home;
    process.env.STAPLE_HOME = join(root, "staple-home");

    // On the list, a Git checkout with a worktree and a nested folder.
    const acme = dir("acme-app");
    git(acme, "init", "-q");
    git(acme, "commit", "-q", "--allow-empty", "-m", "init");
    make("acme-app", 3);
    git(acme, "worktree", "add", "-q", join(code, "acme-feature"));
    dir("acme-app", "src", "ui");
    // A Git checkout with no workspace yet, and one with a package folder.
    git(dir("new-app"), "init", "-q");
    git(dir("tools"), "init", "-q");
    dir("tools", "packages", "cli");
    // A workspace that is not on the list, and an older one kept in .tasks.
    make("notes-app", 2);
    unregister("notes-app");
    const older = make("billing-tmp", 4, "billing-api");
    unregister("billing-api");
    mkdirSync(join(code, "billing-api", ".tasks"), { recursive: true });
    renameSync(older, join(code, "billing-api", ".tasks", "tasks.db"));
    rmSync(join(code, "billing-tmp"), { recursive: true, force: true });
    // A listed workspace whose folder moved: missing on the list, found elsewhere.
    make("infra-ops", 2);
    dir("ops");
    renameSync(join(code, "infra-ops"), join(code, "ops", "infra-ops"));
    // Two workspaces a search finds, and a hidden folder.
    for (const name of ["alpha-site", "beta-api"]) {
      const db = initWorkspace({ dir: dir("clients", name), slug: name });
      db.store.db.close();
      unregister(name);
    }
    dir(".cache-dir");
    // A workspace off the list that lost its guide: adding it writes exactly that file back.
    make("bare-notes", 1);
    unregister("bare-notes");
    rmSync(join(code, "bare-notes", ".staple", "AGENTS.md"));
    // A second copy of a listed workspace whose folder is still there.
    execFileSync("cp", ["-r", join(code, "acme-app"), join(code, "clients", "acme-copy")]);

    ui = startUiServer({ port: 0, hub: true });
    await once(ui.server, "listening");
    origin = `http://127.0.0.1:${(ui.server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    ui?.close();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (root) rmSync(root, { recursive: true, force: true });
  });

  async function withPage(options: BrowserContextOptions, search: string, run: (page: Page) => Promise<void>): Promise<void> {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      await page.goto(`${origin}/?token=${ui.token}${search}`);
      await run(page);
    } finally {
      await context.close();
    }
  }

  async function openAdd(page: Page): Promise<void> {
    await page.locator("[data-top-add-workspace]").click();
    await page.locator('[data-workspace-dialog="folder"]').waitFor();
    await page.locator("[data-folder-list] [role=option]").first().waitFor();
  }

  const dialog = (page: Page) => page.locator("[data-workspace-dialog]");
  const verdict = (page: Page) => dialog(page).locator("[data-verdict]").first();
  const verb = (page: Page) => dialog(page).locator("[data-workspace-verb]").last();

  async function typePath(page: Page, text: string): Promise<void> {
    const field = dialog(page).locator("[data-path-field]");
    await field.fill(text);
  }

  async function expectVerdict(page: Page, classification: string): Promise<void> {
    await expect.poll(() => verdict(page).getAttribute("data-verdict")).toBe(classification);
  }

  it("is 920 by 640 on a desk, starts in the path field, and lists the home folder's folders with badges", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      const box = await dialog(page).boundingBox();
      expect(Math.round(box!.width)).toBe(920);
      expect(Math.round(box!.height)).toBe(640);
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-path-field"))).toBe(true);
      expect(await dialog(page).locator("[data-host-label]").textContent()).toContain("Folders on this computer");
      // The tabs sit beside the title; From a folder is chosen.
      expect(await dialog(page).locator('[data-workspace-tab="folder"]').getAttribute("data-state")).toBe("active");

      await typePath(page, "~/code/");
      await dialog(page).locator('[data-folder="acme-app"]').waitFor();
      const badges = async (name: string) => dialog(page).locator(`[data-folder="${name}"] [data-folder-badge]`).evaluateAll((els) => els.map((el) => el.textContent));
      expect(await badges("acme-app")).toEqual(["Git", "On your list"]);
      expect(await badges("notes-app")).toEqual(["Workspace"]);
      expect(await badges("billing-api")).toEqual(["Older workspace"]);
      expect(await badges("new-app")).toEqual(["Git"]);
      // The hidden folder is counted, not listed, until asked for.
      expect(await dialog(page).locator('[data-folder=".cache-dir"]').count()).toBe(0);
      await expect.poll(() => dialog(page).locator("[data-folder-status]").textContent()).toMatch(/folders · 1 hidden\s*·\s*Show$/);
      await dialog(page).locator("[data-toggle-hidden]").click();
      await dialog(page).locator('[data-folder=".cache-dir"]').waitFor();
      await dialog(page).locator("[data-toggle-hidden]").click();
      await dialog(page).locator('[data-folder=".cache-dir"]').waitFor({ state: "detached" });
      // The breadcrumbs: Home, then ~ and code, the last one current.
      expect(await dialog(page).locator("[data-crumb]").evaluateAll((els) => els.map((el) => el.textContent))).toEqual(["~", "code"]);
    });
  });

  it("filters as you type, completes with Tab, previews a create and writes only on the verb, then shows the proof", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      await typePath(page, "~/code/ne");
      // One folder starts with "ne": the list shows it alone, its rest is the ghost.
      await expect.poll(() => dialog(page).locator("[data-path-ghost]").textContent()).toBe("w-app");
      expect(await dialog(page).locator("[data-folder-list] [role=option]").count()).toBe(1);
      expect(await dialog(page).locator("[data-folder-status]").textContent()).toMatch(/1 of \d+ folders start with "ne"/);
      await dialog(page).locator("[data-path-field]").press("Tab");
      expect(await dialog(page).locator("[data-path-field]").inputValue()).toBe("~/code/new-app");
      expect(await dialog(page).locator('[data-folder="new-app"]').getAttribute("aria-selected")).toBe("true");

      await expectVerdict(page, "create");
      const pane = dialog(page).locator("[data-preview-pane]");
      expect(await pane.locator("[data-preview-eyebrow]").first().textContent()).toContain("New workspace");
      expect(await pane.locator("[data-preview-identity]").textContent()).toContain("Tasks are numbered NEW-1, NEW-2, and so on");
      expect(await pane.locator("[data-plan-line]").evaluateAll((els) => els.map((el) => el.getAttribute("data-plan-line")))).toEqual(["database", "guide", "gitignore", "manifest"]);
      expect(await dialog(page).locator("[data-workspace-footer]").textContent()).toContain("Nothing is written until you choose Create workspace.");
      // Nothing was written by looking.
      expect(existsSync(join(code, "new-app", ".staple"))).toBe(false);

      // The .gitignore switch, off, says what that means; the add then leaves the file out.
      await pane.locator("[data-gitignore-switch]").click();
      await pane.getByText("The database would be committed with your code").waitFor();
      // Details: the name and the prefix the add will use.
      await pane.locator("summary").getByText("Details").click();
      await pane.getByText("NEW is free").waitFor();

      await verb(page).click();
      await expectVerdict(page, "created");
      expect(await pane.locator("[data-preview-eyebrow]").first().textContent()).toContain("Created");
      expect(await pane.locator("[data-plan-line]").evaluateAll((els) => els.map((el) => el.getAttribute("data-plan-line")))).toEqual(["database", "guide", "manifest"]);
      expect(existsSync(join(code, "new-app", ".staple", "staple.db"))).toBe(true);
      expect(existsSync(join(code, "new-app", ".staple", "repository.json"))).toBe(true);
      expect(existsSync(join(code, "new-app", ".staple", ".gitignore"))).toBe(false);
      expect(listed()).toContain("new-app");
      // Focus lands on Open new-app, and the list behind wears the proof.
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-workspace-open"))).toBe("new-app");
      await expect.poll(() => dialog(page).locator('[data-folder="new-app"] [data-folder-badge="listed"]').count()).toBe(1);
      // Add another goes back to the browser, where the folder now reads as on your list.
      await dialog(page).locator("[data-workspace-another]").click();
      await expectVerdict(page, "registered");
      expect(await verb(page).textContent()).toBe("Open new-app");
      await verb(page).click();
      await dialog(page).waitFor({ state: "detached" });
      await expect.poll(() => new URL(page.url()).searchParams.get("ws")).toBe("new-app");
    });
  });

  it("adds an older workspace where it is, and moves it only with the box checked", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      await typePath(page, "~/code/billing-api");
      await expectVerdict(page, "legacy");
      const pane = dialog(page).locator("[data-preview-pane]");
      await pane.getByText("This workspace keeps its tasks in .tasks/tasks.db").waitFor();
      expect(await verb(page).textContent()).toBe("Add to list");
      // What the add writes is listed: the companions an older workspace never had, beside its database.
      expect(await pane.locator("[data-plan-line]").evaluateAll((els) => els.map((el) => el.getAttribute("data-plan-line")))).toEqual(["add", "guide", "gitignore", "manifest", "kept"]);
      await pane.locator("[data-migrate-checkbox]").check();
      expect(await verb(page).textContent()).toBe("Move and add");
      expect(await dialog(page).locator("[data-workspace-footer]").textContent()).toContain("The database moves to .staple, and a backup copy of the old one is kept.");
      await pane.locator("[data-migrate-checkbox]").uncheck();
      expect(await verb(page).textContent()).toBe("Add to list");
      await verb(page).click();
      await expectVerdict(page, "created");
      expect(await pane.locator("[data-preview-eyebrow]").first().textContent()).toContain("Added to your list");
      // Added in place: no .staple was made, the .tasks database is where it was, and the files written are the ones listed.
      expect(existsSync(join(code, "billing-api", ".staple", "staple.db"))).toBe(false);
      expect(existsSync(join(code, "billing-api", ".tasks", "tasks.db"))).toBe(true);
      expect(existsSync(join(code, "billing-api", ".tasks", "AGENTS.md"))).toBe(true);
      expect(await pane.locator("[data-plan-line]").evaluateAll((els) => els.map((el) => el.getAttribute("data-plan-line")))).toEqual(["guide", "gitignore", "manifest"]);
      expect(listed()).toContain("billing-api");
    });
  });

  it("redirects a worktree and a folder inside a workspace, suggests a repository's root, and refuses the home folder", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      const pane = dialog(page).locator("[data-preview-pane]");

      await typePath(page, "~/code/acme-feature");
      await expectVerdict(page, "worktree");
      await pane.locator("[data-preview-lead], [role=status]").getByText("This folder is a worktree of acme-app.").waitFor();
      expect(await verb(page).textContent()).toBe("Open acme-app");

      await typePath(page, "~/code/acme-app/src/ui");
      await expectVerdict(page, "inside_workspace");
      await pane.locator("[data-preview-lead], [role=status]").getByText("This folder is part of acme-app.").waitFor();
      expect(await verb(page).textContent()).toBe("Open acme-app");
      // The monorepo case: make it its own workspace after all, behind a text button.
      await pane.locator("[data-nested]").click();
      await expectVerdict(page, "git_subdir");

      await typePath(page, "~/code/tools/packages/cli");
      await expectVerdict(page, "git_subdir");
      await pane.locator("[data-preview-lead], [role=status]").getByText("This folder is inside the Git repository tools.").waitFor();
      await pane.locator("[data-repository-root]").click();
      await expect.poll(() => dialog(page).locator("[data-path-field]").inputValue()).toMatch(/\/code\/tools$/);
      await expectVerdict(page, "create");

      await typePath(page, "~/");
      await expectVerdict(page, "unsafe");
      await pane.locator("[data-preview-lead], [role=status]").getByText("Your home folder cannot be a workspace.").waitFor();
      expect(await verb(page).getAttribute("aria-disabled")).toBe("true");
      expect(await dialog(page).locator("[data-workspace-footer]").textContent()).toContain("Choose a folder inside it, or create a workspace without a folder.");
      // A refusal disables the verb and never hides it; pressing it does nothing.
      await verb(page).click({ force: true });
      expect(existsSync(join(home, ".staple"))).toBe(false);
      // Its way forward: a workspace without a folder.
      await pane.locator("[data-without-folder]").click();
      await page.locator('[data-workspace-dialog="global"]').waitFor();

      await page.locator('[data-workspace-tab="folder"]').click();
      await typePath(page, "~/code/nowhere");
      await dialog(page).locator("[data-path-error]").getByText("No folder at this path.").waitFor();
      expect(await verb(page).getAttribute("aria-disabled")).toBe("true");
      await typePath(page, "code");
      await dialog(page).locator("[data-path-error]").getByText("Start the path with ~ or /.").waitFor();
    });
  });

  it("creates a workspace without a folder, and says a name is taken", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      await page.locator('[data-workspace-tab="global"]').click();
      const name = dialog(page).locator("[data-global-name]");
      await name.fill("acme-app");
      await dialog(page).locator("[data-global-help]").getByText("acme-app is already on your list.").waitFor();
      expect(await verb(page).getAttribute("aria-disabled")).toBe("true");
      await name.fill("reading-list");
      await expectVerdict(page, "create");
      const pane = dialog(page).locator("[data-preview-pane]");
      await pane.locator("[data-preview-eyebrow]").getByText("New workspace, no folder").waitFor();
      await pane.getByText("staple --ws reading-list next").waitFor();
      await pane.getByText("Not written. There is no project folder to put them in.").waitFor();
      await verb(page).click();
      await expectVerdict(page, "created");
      expect(listed()).toContain("reading-list");
      expect(existsSync(join(process.env.STAPLE_HOME!, "workspaces", "reading-list.db"))).toBe(true);
    });
  });

  it("finds workspaces in a folder as a search with progress, then adds the chosen ones", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await page.locator("[data-top-find-workspaces]").click();
      await page.locator('[data-workspace-dialog="find"]').waitFor();
      await dialog(page).locator("[data-folder-list] [role=option]").first().waitFor();
      await typePath(page, "~/code/clients/");
      await dialog(page).locator('[data-folder="alpha-site"]').waitFor();
      await dialog(page).locator('[data-discover="choose"]').getByText("six levels deep").waitFor();
      expect(await verb(page).textContent()).toBe("Search this folder");
      await verb(page).click();
      await dialog(page).locator('[data-discover="results"]').waitFor();
      const ready = dialog(page).locator('[data-found-group="ready"] [data-found-check]');
      expect(await ready.count()).toBe(2);
      // The copy of acme-app is not offered as a move: its listed folder is still here.
      expect(await dialog(page).locator('[data-found-group="moved"]').count()).toBe(0);
      const copy = dialog(page).locator('[data-found-group="refused"] [data-found$="/acme-copy"]');
      expect(await copy.textContent()).toContain("acme-app is on your list and its folder is still there.");
      expect(await verb(page).textContent()).toBe("Add 2 workspaces");
      // Unchecking one changes the verb; the group's box chooses them all again.
      await ready.first().uncheck();
      expect(await verb(page).textContent()).toBe("Add 1 workspace");
      await dialog(page).locator('[data-group-check="ready"]').check();
      expect(await verb(page).textContent()).toBe("Add 2 workspaces");
      await dialog(page).locator("[data-workspace-footer]").getByText("Adding changes your list only. No folder is changed.").waitFor();
      await verb(page).click();
      await dialog(page).locator('[data-discover="done"]').waitFor();
      expect(await dialog(page).locator("[data-added]").evaluateAll((els) => els.map((el) => el.getAttribute("data-added")).sort())).toEqual(["alpha-site", "beta-api"]);
      expect(listed()).toEqual(expect.arrayContaining(["alpha-site", "beta-api"]));
    });
  });

  // Search only an unlisted workspace. A stray Add must fail this test without
  // registering anything or repairing the fixtures used by Locate and Add.
  async function withSearch(run: (page: Page, releasePoll: () => void) => Promise<void>, options: BrowserContextOptions = DESK) {
    await withPage(options, "&view=workspaces", async (page) => {
      let registrations = 0;
      await page.route("**/api/hub/discover/register", async (route) => {
        registrations += 1;
        await route.abort();
      });
      // Keep Stop available until the gesture starts, even on a fast filesystem.
      let releasePoll!: () => void;
      const held = new Promise<void>((resolve) => (releasePoll = resolve));
      await page.route("**/api/hub/discover/status", async (route) => {
        await held;
        await route.continue();
      });
      try {
        if (options.isMobile) {
          await page.locator("[data-workspaces-phone-add]").tap();
          await page.locator('[data-workspace-tab="find"]').tap();
        } else {
          await page.locator("[data-top-find-workspaces]").click();
        }
        await dialog(page).locator("[data-folder-list] [role=option]").first().waitFor();
        await typePath(page, "~/code/notes-app");
        await dialog(page).locator('[data-folder="notes-app"]').waitFor();
        await verb(page).press("Enter");
        await dialog(page).locator("[data-discover-progress]").getByText(/folders read · \d+ found/).waitFor();
        await run(page, releasePoll);
        await dialog(page).locator('[data-found-check$="/notes-app"]').waitFor();
        await dialog(page).locator("[data-discover-change]").click();
        await dialog(page).getByRole("button", { name: "Search this folder" }).waitFor();
        expect(listed()).not.toContain("notes-app");
        expect(registrations).toBe(0);
      } finally {
        releasePoll();
      }
    });
  }

  it("shows Stopped and keeps what the cancelled search found", async () => {
    await withSearch(async (page) => {
      // A small fixture can finish before the cancel request. Exercise the
      // cancelled view with the real candidates even on a fast filesystem.
      await page.route("**/api/hub/discover/cancel", async (route) => {
        const response = await route.fetch();
        const { job } = await response.json();
        await route.fulfill({ response, json: { job: { ...job, state: "cancelled" } } });
      }, { times: 1 });
      const [cancelled] = await Promise.all([
        page.waitForResponse("**/api/hub/discover/cancel"),
        dialog(page).getByRole("button", { name: "Stop", exact: true }).click(),
      ]);
      expect(cancelled.ok()).toBe(true);
      await dialog(page).locator('[data-discover="results"]').waitFor();
      await dialog(page).locator("[data-preview-eyebrow]").getByText(/Stopped/).waitFor();
    });
  });

  it("does not add workspaces when the search finishes while Stop is held", async () => {
    await withSearch(async (page, releasePoll) => {
      await dialog(page).getByRole("button", { name: "Stop", exact: true }).hover();
      await page.mouse.down();
      releasePoll();
      await dialog(page).getByRole("button", { name: "Add 1 workspace" }).waitFor();
      await page.mouse.up();
    });
  });

  for (const [screen, options] of [["phone", PHONE], ["touch desktop", { ...DESK, hasTouch: true }]] as const) {
    it(`does not turn a touch on Stop into Add on a ${screen}`, async () => {
      await withSearch(async (page, releasePoll) => {
        const box = (await verb(page).boundingBox())!;
        const touch = await page.context().newCDPSession(page);
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
        });
        releasePoll();
        await dialog(page).getByRole("button", { name: "Add 1 workspace" }).waitFor();
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }, options);
    });
  }

  it("keeps keyboard focus and does not turn a held Space on Stop into Add", async () => {
    await withSearch(async (page, releasePoll) => {
      expect(await verb(page).evaluate((el) => el === document.activeElement)).toBe(true);
      await page.keyboard.down("Space");
      releasePoll();
      await dialog(page).getByRole("button", { name: "Add 1 workspace" }).waitFor();
      expect(await verb(page).evaluate((el) => el === document.activeElement)).toBe(true);
      await page.keyboard.up("Space");
    });
  });

  it("does not add workspaces on the second click of a double-click on Stop", async () => {
    await withSearch(async (page) => {
      await verb(page).hover();
      await page.mouse.down();
      await page.mouse.up();
      await dialog(page).getByRole("button", { name: "Add 1 workspace" }).waitFor();
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
    });
  });

  it("locates a workspace whose folder moved, and refuses a folder that holds another", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await page.locator('[data-workspace-row="infra-ops"]').waitFor();
      await page.locator('[data-workspace-row="infra-ops"]').click();
      await page.locator('[data-workspace-dialog="locate"]').waitFor();
      expect(await dialog(page).getByRole("heading").first().textContent()).toBe("Locate infra-ops");
      expect(await dialog(page).locator("[data-workspace-tab]").count()).toBe(0);
      const pane = dialog(page).locator("[data-preview-pane]");
      await typePath(page, "~/code/acme-app");
      await expectVerdict(page, "conflict");
      expect(await verb(page).getAttribute("aria-disabled")).toBe("true");
      await typePath(page, "~/code/tools/");
      await dialog(page).locator("[data-path-error]").getByText("No workspace in this folder. Locate needs a folder that already holds infra-ops.").waitFor();
      await typePath(page, "~/code/ops/infra-ops");
      await expectVerdict(page, "moved");
      await pane.getByText("Same name and prefix").waitFor();
      expect(await verb(page).textContent()).toBe("Use this location");
      await verb(page).click();
      await expectVerdict(page, "created");
      expect(await pane.locator("[data-preview-eyebrow]").first().textContent()).toContain("Located");
      const hub = Hub.open();
      try {
        expect(hub.findBySlug("infra-ops")!.path).toBe(join(code, "ops", "infra-ops", ".staple", "staple.db"));
      } finally {
        hub.close();
      }
    });
  });

  it("adds a workspace that lost its guide by writing exactly the file the preview listed", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      await typePath(page, "~/code/bare-notes");
      await expectVerdict(page, "register");
      const pane = dialog(page).locator("[data-preview-pane]");
      expect(await pane.locator("[data-plan-line]").evaluateAll((els) => els.map((el) => el.getAttribute("data-plan-line")))).toEqual(["add", "guide"]);
      expect(await dialog(page).locator("[data-workspace-footer]").textContent()).toContain("Only the files listed are added.");
      // Enter in the field and the verb together send one add.
      let adds = 0;
      page.on("request", (request) => {
        if (request.url().endsWith("/api/hub/workspaces/add")) adds += 1;
      });
      // A clicked row, then Enter twice in the field: the field's Enter presses the verb, once.
      await typePath(page, "~/code/");
      await dialog(page).locator('[data-folder="bare-notes"]').click();
      await expectVerdict(page, "register");
      await expect.poll(() => verb(page).getAttribute("aria-disabled")).toBeNull();
      await dialog(page).locator("[data-path-field]").focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await expectVerdict(page, "created");
      expect(adds).toBe(1);
      expect(await pane.locator("[data-plan-line]").evaluateAll((els) => els.map((el) => el.getAttribute("data-plan-line")))).toEqual(["guide"]);
      expect(existsSync(join(code, "bare-notes", ".staple", "AGENTS.md"))).toBe(true);
      // Focus lands on Open once; moving it elsewhere sticks.
      await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-workspace-open"))).toBe("bare-notes");
      await dialog(page).locator("[data-workspace-another]").focus();
      await page.waitForTimeout(1200);
      expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-workspace-another"))).toBe(true);
    });
  });

  it("keeps the Name field while it is typed in, and Escape asks before losing it", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      await typePath(page, "~/code/tools");
      await expectVerdict(page, "create");
      const pane = dialog(page).locator("[data-preview-pane]");
      await pane.locator("summary").getByText("Details").click();
      const name = pane.locator("[data-preview-name]");
      await name.click();
      await name.selectText();
      await page.keyboard.type("toolbox", { delay: 40 });
      expect(await name.inputValue()).toBe("toolbox");
      expect(await name.evaluate((el) => el === document.activeElement)).toBe(true);
      await expect.poll(() => pane.locator("[data-preview-identity]").textContent()).toContain("toolbox");
      // A name taken on the list is said where it is typed, and renaming clears it.
      await name.fill("acme-app");
      await pane.getByText("acme-app is already on your list. Choose another name.").waitFor();
      expect(await verb(page).getAttribute("aria-disabled")).toBe("true");
      await name.fill("toolbox");
      await expectVerdict(page, "create");
      expect(await verb(page).getAttribute("aria-disabled")).toBeNull();
      // Escape asks first, Keep editing stays, a second Escape closes.
      await page.keyboard.press("Escape");
      await dialog(page).locator("[data-close-ask]").waitFor();
      await dialog(page).getByRole("button", { name: "Keep editing" }).click();
      await dialog(page).locator("[data-close-ask]").waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await dialog(page).waitFor({ state: "detached" });
      expect(existsSync(join(code, "tools", ".staple"))).toBe(false);
    });
  });

  it("hands a share link to the join dialog and refuses anything else in words", async () => {
    await withPage(DESK, "&view=workspaces", async (page) => {
      await openAdd(page);
      await page.locator('[data-workspace-tab="link"]').click();
      const form = page.locator("[data-workspace-link-form]");
      await form.getByRole("textbox").fill("https://example.com/not-a-share-link");
      await form.getByRole("button", { name: "Continue" }).click();
      await form.getByText("This is not a share link.").waitFor();
    });
  });

  it("is a two-step full-height sheet on a phone, with a 16px field and 48px rows", async () => {
    await withPage(PHONE, "&view=workspaces", async (page) => {
      await page.locator("[data-workspaces-phone-add]").click();
      await page.locator('[data-workspace-dialog="folder"]').waitFor();
      await dialog(page).locator("[data-folder-list] [role=option]").first().waitFor();
      const box = await dialog(page).boundingBox();
      expect(Math.round(box!.width)).toBe(390);
      expect(Math.round(box!.height)).toBe(844);
      expect(await dialog(page).locator("[data-workspace-tab]").evaluateAll((els) => els.map((el) => el.textContent))).toEqual(["Folder", "No folder", "Find", "Link"]);
      expect(await dialog(page).locator("[data-path-field]").evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
      await typePath(page, "~/code/");
      const row = dialog(page).locator('[data-folder="tools"]');
      await row.waitFor();
      expect(Math.round((await row.boundingBox())!.height)).toBe(48);
      // A tap selects; the footer names the verdict, and Use this folder goes to the preview.
      await row.click();
      await expect.poll(() => dialog(page).locator("[data-phone-verdict]").textContent()).toBe("tools · New workspace (TOO)");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await dialog(page).getByRole("button", { name: "Use this folder" }).click();
      await expectVerdict(page, "create");
      expect(await verb(page).textContent()).toBe("Create workspace");
      await dialog(page).locator("[data-workspace-back]").click();
      await dialog(page).locator('[data-folder="tools"]').waitFor();
    });
  });

  it("names the computer that runs Staple when the page is open from another device", async () => {
    // A page whose host is not this one: the server decides remote from the request.
    const context = await browser.newContext({ ...DESK });
    try {
      const page = await context.newPage();
      await page.route("**/api/fs/list", async (route) => {
        const response = await route.fetch();
        const body = JSON.parse(await response.text());
        await route.fulfill({ response, body: JSON.stringify({ ...body, host: { name: "build-box", remote: true } }) });
      });
      await page.goto(`${origin}/?token=${ui.token}&view=workspaces`);
      await page.locator("[data-top-add-workspace]").click();
      const notice = page.locator("[data-host-notice]");
      await notice.waitFor();
      expect(await notice.textContent()).toBe("Folders on build-box. You are browsing the computer that runs Staple, not this device.");
    } finally {
      await context.close();
    }
  });

  it("leaves the guide in the folder it created", () => {
    expect(readFileSync(join(code, "new-app", ".staple", "AGENTS.md"), "utf8").length).toBeGreaterThan(0);
  });
});
