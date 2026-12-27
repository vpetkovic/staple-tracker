/// <reference lib="dom" />
/**
 * Navigation behaviour that only a browser can show: whether the theme follows the system
 * until a person picks one, what the rail's Tasks row means once a project has narrowed the
 * list, whether a poll that hangs stops the page refreshing, and where choosing a workspace
 * from Usage lands. None of this is visible to a string render (no jsdom in this suite), so
 * this drives the built page.
 */
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { initWorkspace, openWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  const cache = process.platform === "darwin" ? join(userInfo().homedir, "Library", "Caches", "ms-playwright") : join(userInfo().homedir, ".cache", "ms-playwright");
  if (existsSync(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
}
const { chromium } = await import("playwright-core");

let browser: Browser;
let ui: UiHandle;
let hubUi: UiHandle;
let home: string;
let projectId: string;
let dbPath: string;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "staple-navigation-"));
  process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "navfocus" });
  ws.store.createIssue({ title: "A task to list" });
  projectId = ws.store.projects().create({ name: "Docs site" }, "setup").id;
  dbPath = ws.dbPath;
  ws.store.db.close();
  ui = startUiServer({ port: 0, hub: false, db: dbPath });
  await once(ui.server, "listening");
  hubUi = startUiServer({ port: 0, hub: true });
  await once(hubUi.server, "listening");
  browser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  ui?.close();
  hubUi?.close();
  if (home) rmSync(home, { recursive: true, force: true });
});

const DESK = { viewport: { width: 1440, height: 900 } } satisfies BrowserContextOptions;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;

/** Opens the single-workspace page on Tasks, or `at.search` on `at.server` (the hub page), and waits for `at.ready`. */
async function withPage(
  options: BrowserContextOptions,
  run: (page: Page) => Promise<void>,
  at: { server?: UiHandle; search?: string; ready?: (page: Page) => Promise<void>; stored?: Record<string, string> } = {},
): Promise<void> {
  const context = await browser.newContext(options);
  try {
    // What this browser remembered before the page opened: written once, before the first load.
    if (at.stored) {
      await context.addInitScript((entries) => {
        if (sessionStorage.getItem("seeded")) return;
        for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
        sessionStorage.setItem("seeded", "1");
      }, at.stored);
    }
    const page = await context.newPage();
    const target = at.server ?? ui;
    await page.goto(`http://127.0.0.1:${(target.server.address() as AddressInfo).port}/?token=${target.token}${at.search ?? ""}`);
    await (at.ready ?? ((ready) => ready.getByText("A task to list").first().waitFor()))(page);
    await run(page);
  } finally {
    await context.close();
  }
}

describe("the theme", () => {
  const stored = (page: Page, key = "staple:theme:v2") => page.evaluate((name) => localStorage.getItem(name), key);
  const dark = (page: Page) => page.evaluate(() => document.documentElement.classList.contains("dark"));

  it("follows the system, live, until a person chooses, and records only that choice", async () => {
    await withPage({ ...DESK, colorScheme: "dark" }, async (page) => {
      expect(await dark(page)).toBe(true);
      // Opening the page is not a choice.
      expect(await stored(page)).toBeNull();
      await page.emulateMedia({ colorScheme: "light" });
      await expect.poll(() => dark(page)).toBe(false);
      expect(await page.getByRole("switch", { name: "Dark mode" }).getAttribute("aria-checked")).toBe("false");

      await page.getByRole("switch", { name: "Dark mode" }).click();
      expect(await dark(page)).toBe(true);
      expect(await stored(page)).toBe("dark");
      // A choice outlives the system changing its mind, and a reload.
      await page.emulateMedia({ colorScheme: "dark" });
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForTimeout(100);
      expect(await dark(page)).toBe(true);
      await page.reload();
      await page.getByText("A task to list").first().waitFor();
      expect(await dark(page)).toBe(true);
    });
  });

  it("follows the system with the rail narrowed, and the switch agrees when the rail comes back", async () => {
    await withPage({ ...DESK, colorScheme: "light" }, async (page) => {
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="narrow"]').waitFor();
      await page.emulateMedia({ colorScheme: "dark" });
      await expect.poll(() => dark(page)).toBe(true);
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="full"]').waitFor();
      expect(await page.getByRole("switch", { name: "Dark mode" }).getAttribute("aria-checked")).toBe("true");
    });
  });

  it("follows the system on a phone, where no theme switch is on screen", async () => {
    await withPage({ ...PHONE, colorScheme: "dark" }, async (page) => {
      expect(await page.getByRole("switch", { name: "Dark mode" }).count()).toBe(0);
      await page.emulateMedia({ colorScheme: "light" });
      await expect.poll(() => dark(page)).toBe(false);
    });
  });

  it("does not read the old key as a pick, and removes it", async () => {
    // Builds before this one wrote the first visit's system answer to `staple:theme` on every load.
    await withPage(
      { ...DESK, colorScheme: "light" },
      async (page) => {
        expect(await dark(page)).toBe(false);
        expect(await stored(page, "staple:theme")).toBeNull();
        expect(await stored(page)).toBeNull();
        await page.emulateMedia({ colorScheme: "dark" });
        await expect.poll(() => dark(page)).toBe(true);
      },
      { stored: { "staple:theme": "dark" } },
    );
  });
});

describe("the rail's Tasks row", () => {
  it("shows every task again after a project narrowed the list, and keeps the other filters", async () => {
    await withPage(DESK, async (page) => {
      await page.locator(`[data-nav-project="${projectId}"]`).click();
      await expect.poll(() => new URL(page.url()).searchParams.getAll("project")).toEqual([projectId]);
      expect(await page.locator(`[data-nav-project="${projectId}"]`).getAttribute("aria-current")).toBe("true");
      // Another filter on the same page, which the Tasks row must leave alone.
      const withDone = new URL(page.url());
      withDone.searchParams.set("done", "1");
      await page.goto(withDone.toString());

      await page.locator("[data-nav-item='view:tree']").click();
      await expect.poll(() => new URL(page.url()).searchParams.getAll("project")).toEqual([]);
      expect(new URL(page.url()).searchParams.get("done")).toBe("1");
      expect(await page.locator(`[data-nav-project="${projectId}"]`).getAttribute("aria-current")).toBeNull();
      expect(await page.locator("[data-nav-item='view:tree']").getAttribute("aria-current")).toBe("page");
    });
  });
});

describe("a view the page does not offer", () => {
  it("is Tasks, in the address too, with no step left to go Back to: Workspaces on a page for one workspace", async () => {
    await withPage(DESK, async (page) => {
      await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("tasks");
      expect(await page.locator("[data-top-bar] h1").innerText()).toBe("Tasks");
      expect(await page.locator('[data-nav-rail] [aria-current="page"]').getAttribute("data-nav-item")).toBe("view:tree");
      // The blank tab and this page: the correction replaced the entry.
      expect(await page.evaluate(() => history.length)).toBe(2);
    }, { search: "&view=workspaces" });
  }, 30_000);
});

describe("Plan where the page for every workspace has only one", () => {
  it("is that workspace's plan: there is nothing to choose", async () => {
    await withPage(DESK, async (page) => {
      await page.locator("[data-nav-item='view:plan']").click();
      await page.locator('[data-plan-view="navfocus"]').waitFor();
      expect(new URL(page.url()).searchParams.get("view")).toBe("plan");
    }, { server: hubUi });
  }, 30_000);
});

describe("Tasks from the phone's tab bar and the palette", () => {
  const projectOf = (page: Page) => new URL(page.url()).searchParams.getAll("project");
  const narrowed = () => `&view=tasks&project=${projectId}`;

  it("shows every task from the tab bar after a project narrowed the list", async () => {
    await withPage(
      PHONE,
      async (page) => {
        expect(projectOf(page)).toEqual([projectId]);
        await page.locator('[data-view-tab="milestones"]').click();
        await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("milestones");
        await page.locator('[data-view-tab="tree"]').click();
        await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("tasks");
        expect(projectOf(page)).toEqual([]);
      },
      { search: narrowed(), ready: (page) => page.locator("[data-view-tabs]").waitFor() },
    );
  });

  it("shows every task from the palette's Go to Tasks after a project narrowed the list", async () => {
    await withPage(
      DESK,
      async (page) => {
        await page.locator("[data-nav-item='view:queue']").click();
        await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("queue");
        await page.keyboard.press("Control+k");
        await page.keyboard.type("Go to Tasks");
        await page.getByRole("option", { name: /Go to Tasks/ }).first().click();
        await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("tasks");
        expect(projectOf(page)).toEqual([]);
      },
      { search: narrowed(), ready: (page) => page.locator("[data-nav-rail]").waitFor() },
    );
  });
});

describe("the page's poll", () => {
  it("gives up a poll that hangs, so the page keeps refreshing", async () => {
    await withPage(DESK, async (page) => {
      // The first poll only sets the page's baseline; let one be answered.
      await page.waitForResponse((response) => response.url().includes("/api/poll"));
      // The next poll is lost on the way (a network change): it is never answered.
      let held = false;
      await page.route("**/api/poll*", async (route) => {
        if (!held) {
          held = true;
          return; // neither answered nor failed
        }
        await route.continue();
      });
      await expect.poll(() => held, { timeout: 5000 }).toBe(true);
      const { store } = openWorkspace(dbPath);
      try {
        store.createIssue({ title: "Written while a poll hung" });
      } finally {
        store.db.close();
      }
      await page.getByText("Written while a poll hung").first().waitFor({ timeout: 15_000 });
    });
  }, 30_000);
});

describe("choosing a workspace from Usage", () => {
  it("lands on the workspace's Tasks, since Usage reads the same in every workspace", async () => {
    await withPage(
      DESK,
      async (page) => {
        // On Usage the rail's head steps back: the page is in no workspace.
        const name = page.locator('[data-workspace-switcher="head"] [data-workspace-name]');
        expect(await name.getAttribute("class")).toContain("text-text-secondary");
        await page.locator('[data-workspace-switcher="head"]').click();
        await page.locator('[data-workspace-option="navfocus"]').click();
        await expect.poll(() => new URL(page.url()).searchParams.get("view")).toBe("tasks");
        expect(new URL(page.url()).searchParams.get("ws")).toBe("navfocus");
        expect(await name.textContent()).toBe("navfocus");
        expect(await name.getAttribute("class")).not.toContain("text-text-secondary");
        expect(await page.locator("[data-nav-item='view:tree']").getAttribute("aria-current")).toBe("page");
      },
      { server: hubUi, search: "&view=budget", ready: (page) => page.locator('[data-workspace-switcher="head"]').waitFor() },
    );
  });
});

describe("the rail under the keyboard", () => {
  const focused = (page: Page) =>
    page.evaluate(() => {
      const element = document.activeElement;
      if (!element || element === document.body) return "body";
      const hook = ["data-nav-item", "data-nav-settings", "data-nav-toggle", "data-view-tab"].find((name) => element.hasAttribute(name));
      return hook ? `${hook}=${element.getAttribute(hook)}` : element.tagName;
    });

  it("keeps the focus on the same row when [ changes the rail's width, a project going to Tasks", async () => {
    await withPage(DESK, async (page) => {
      await page.locator("[data-nav-item='view:graph']").focus();
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="narrow"]').waitFor();
      expect(await focused(page)).toBe("data-nav-item=view:graph");
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="full"]').waitFor();
      expect(await focused(page)).toBe("data-nav-item=view:graph");
      // A project row has no narrow twin: its parent row takes the focus.
      await page.locator(`[data-nav-project="${projectId}"]`).focus();
      await page.keyboard.press("[");
      await page.locator('[data-nav-rail][data-rail-mode="narrow"]').waitFor();
      expect(await focused(page)).toBe("data-nav-item=view:tree");
      await page.keyboard.press("[");
    });
  });

  it("gets the focus back on Settings from the dialog it opened", async () => {
    await withPage(DESK, async (page) => {
      await page.locator("[data-nav-settings]").focus();
      await page.keyboard.press("Enter");
      await page.locator("[data-settings-dialog]").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("[data-settings-dialog]").waitFor({ state: "detached" });
      await expect.poll(() => focused(page)).toBe("data-nav-settings=true");
    });
  });

  it("gets the focus back on the More tab from a dialog the More sheet opened", async () => {
    await withPage(
      PHONE,
      async (page) => {
        await page.locator('[data-view-tab="more"]').click();
        await page.locator("[data-more-new-project]").click();
        await page.locator("[data-project-dialog]").waitFor();
        await page.keyboard.press("Escape");
        await page.locator("[data-project-dialog]").waitFor({ state: "detached" });
        await expect.poll(() => focused(page)).toBe("data-view-tab=more");
      },
      { ready: (page) => page.locator("[data-view-tabs]").waitFor() },
    );
  });
});

describe("the rail while the server does not answer", () => {
  it("keeps Reconnecting in sight above the foot while the rows over it scroll", async () => {
    const { store } = openWorkspace(dbPath);
    const made: string[] = [];
    try {
      for (let i = 0; i < 6; i++) made.push(store.projects().create({ name: `Long list ${String(i).padStart(2, "0")}` }, "setup").id);
    } finally {
      store.db.close();
    }
    try {
      // Under a finger the rows need more than this window has over the foot.
      await withPage({ viewport: { width: 1180, height: 700 }, hasTouch: true, isMobile: true }, async (page) => {
        await page.locator('[data-nav-list-more="view:tree"]').waitFor();
        await page.route("**/api/poll*", (route) => route.abort());
        const status = page.locator('[data-nav-connection="reconnecting"]');
        await status.waitFor({ timeout: 15_000 });
        const seen = await status.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          const scroller = document.querySelector("[data-nav-rail] .overflow-y-auto")!;
          return { inView: box.top >= 0 && box.bottom <= innerHeight, onTop: element === hit || element.contains(hit), listScrolls: scroller.scrollHeight > scroller.clientHeight };
        });
        expect(seen).toEqual({ inView: true, onTop: true, listScrolls: true });
      });
    } finally {
      const again = openWorkspace(dbPath);
      try {
        for (const id of made) again.store.projects().remove(id, "setup");
      } finally {
        again.store.db.close();
      }
    }
  }, 40_000);
});

describe("Queue's mark", () => {
  it("follows the plan with one read per change and none per poll, and goes when a read fails", async () => {
    const { store } = openWorkspace(dbPath);
    const refs = ["Queued first", "Queued second"].map((title) => store.createIssue({ title }).identifier);
    try {
      await withPage(DESK, async (page) => {
        const mark = page.locator("[data-nav-queue-ready]");
        const reads: string[] = [];
        page.on("request", (request) => { if (request.url().includes("/api/queues?")) reads.push(new URL(request.url()).search); });
        const polls = async (n: number) => { for (let i = 0; i < n; i += 1) await page.waitForResponse((response) => response.url().includes("/api/poll")); };
        await polls(2);
        expect(await mark.count()).toBe(0);
        expect(reads).toEqual([]);
        store.queue().enqueue(refs[0]!, {}, "setup");
        await expect.poll(() => mark.textContent(), { timeout: 10_000 }).toBe("1 ready");
        await polls(2);
        // As the Queue page reads: with the member rung.
        expect(reads).toEqual(["?summary=1&pickup=1"]);
        // One workspace's page names none in its address, and still has that one's next pick.
        await page.keyboard.press("[");
        await expect.poll(() => page.locator('[data-nav-item="view:queue"]').getAttribute("aria-label")).toBe(`Queue, 1 ready · next: ${refs[0]} Queued first`);
        await page.keyboard.press("[");
        await mark.waitFor();
        await page.route("**/api/queues?*", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
        store.queue().enqueue(refs[1]!, {}, "setup");
        await expect.poll(() => mark.count(), { timeout: 10_000 }).toBe(0);
        await page.unroute("**/api/queues?*");
        store.queue().dequeue(refs[1]!, {}, "setup");
        await expect.poll(() => mark.textContent(), { timeout: 10_000 }).toBe("1 ready");
      });
    } finally {
      store.queue().dequeue(refs[0]!, {}, "setup");
      for (const ref of refs) store.updateIssue(ref, { status: "cancelled" });
      store.db.close();
    }
  }, 60_000);
});

describe("a tooltip on the narrow rail", () => {
  it("wraps a long title, one with no spaces in it too, inside a narrow window", async () => {
    const { store } = openWorkspace(dbPath);
    const ref = store.createIssue({ title: `Rename ${"checkoutFormDraftRestorer".repeat(8)} and every one of the places in the app that ask for it by its old name` }).identifier;
    store.queue().enqueue(ref, {}, "setup");
    try {
      await withPage({ viewport: { width: 820, height: 700 } }, async (page) => {
        const queue = page.locator('[data-nav-item="view:queue"]');
        await expect.poll(() => queue.getAttribute("aria-label"), { timeout: 10_000 }).toContain(ref);
        await queue.hover();
        const tip = page.locator('[data-slot="tooltip-content"]').filter({ hasText: ref });
        await tip.waitFor();
        const box = await tip.evaluate((element) => ({ width: element.clientWidth, spills: element.scrollWidth > element.clientWidth, right: element.getBoundingClientRect().right }));
        expect(box.width).toBeLessThanOrEqual(320);
        expect(box.spills).toBe(false);
        expect(box.right).toBeLessThan(820);
      });
    } finally {
      store.queue().dequeue(ref, {}, "setup");
      store.updateIssue(ref, { status: "cancelled" });
      store.db.close();
    }
  }, 30_000);
});

describe("the rail in a short window", () => {
  /** The rail's rows a person can see and press now, by name, whether the one filled row is among them, and how far the column is scrolled. */
  const rail = (page: Page) =>
    page.evaluate(() => {
      const nav = document.querySelector("[data-nav-rail]")!;
      const shown = (row: Element) => {
        const box = row.getBoundingClientRect();
        // The whole row: neither its top nor its bottom is cut off or under something.
        return [box.top + 2, box.bottom - 2].every((y) => row.contains(document.elementFromPoint(box.left + box.width / 2, y)));
      };
      const rows = [...nav.querySelectorAll("[data-nav-item], [data-nav-settings]")].filter(shown).map((row) => row.getAttribute("data-nav-item") ?? "settings");
      return { rows, current: shown(nav.querySelector("[aria-current]:not([data-child-current])")!), scrolled: nav.firstElementChild!.scrollTop };
    });
  const LANDSCAPE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true } satisfies BrowserContextOptions;
  /** The page whose row is the last before the foot, under the live runs: out of sight in a short window unless the rail shows it. */
  const flows = { search: "&view=flows", ready: (page: Page) => page.locator('[data-nav-item="view:flows"][aria-current="page"]').waitFor() };
  /** The page whose row leads the rail, and stays where it is whatever arrives under it. */
  const inbox = { search: "&view=attention", ready: (page: Page) => page.locator("[data-attention-view]").waitFor() };
  /** This browser left the live runs open under Autopilot. */
  const stored = { "staple:rail:autopilot-open:v1": "1" };
  const toFoot = (page: Page) => page.locator("[data-nav-settings]").scrollIntoViewIfNeeded();
  /** Stop answering the page's polls, until the rail says so. */
  const disconnect = async (page: Page) => {
    await page.route("**/api/poll*", (route) => route.abort());
    await page.locator('[data-nav-connection="reconnecting"]').waitFor({ timeout: 15_000 });
  };

  it.each([
    ["a phone on its side", LANDSCAPE],
    ["a desk at 200% zoom", { viewport: { width: 960, height: 540 } }],
    ["a short desk window", { viewport: { width: 1280, height: 320 } }],
  ] satisfies [string, BrowserContextOptions][])("shows the page you are on, and scrolls head to foot as one column: %s", async (_name, options) => {
    await withPage(options, async (page) => {
      const now = await rail(page);
      expect(now.current).toBe(true);
      // The foot is below the rows, not held over them: it is reached by scrolling the whole column.
      expect(now.rows).not.toContain("settings");
      await toFoot(page);
      const end = await rail(page);
      expect(end.rows).toContain("settings");
      expect(end.scrolled).toBeGreaterThan(0);
    }, flows);
  }, 30_000);

  it("brings the current row back when the window gets shorter or another page opens", async () => {
    await withPage({ viewport: { width: 1280, height: 900 } }, async (page) => {
      await page.setViewportSize({ width: 1280, height: 260 });
      await expect.poll(async () => (await rail(page)).current).toBe(true);
      await page.keyboard.press("Control+k");
      await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute("cmdk-input") ?? false)).toBe(true);
      await page.keyboard.type("Go to Inbox");
      await page.keyboard.press("Enter");
      await page.locator('[data-nav-item="view:attention"][aria-current="page"]').waitFor();
      await expect.poll(async () => (await rail(page)).current).toBe(true);
    }, flows);
  }, 30_000);

  let made = 0;
  /** Live runs, each on an epic of its own, for the length of `work`. */
  const withRuns = async (count: number, work: (runs: { id: string; stop: () => void }[], store: ReturnType<typeof openWorkspace>["store"]) => Promise<void>) => {
    const { store } = openWorkspace(dbPath);
    const runs = Array.from({ length: count }, () => {
      const n = (made += 1);
      const scope = store.createIssue({ title: `Epic ${n}`, kind: "epic" }).identifier;
      store.createIssue({ title: `Epic ${n}: a ticket`, parent: scope, status: "todo" });
      const { id } = store.runs().start({ actor: `worker-${n}`, scope });
      return { id, stop: () => void store.runs().stop(id, "tester") };
    });
    try {
      await work(runs, store);
    } finally {
      for (const run of runs) if (store.runs().get(run.id).endedAt === null) run.stop();
      store.db.close();
    }
  };

  /** Load the page again with its runs held back until `answer`: the rail is up without their lines. */
  const reloadWithoutRuns = async (page: Page): Promise<{ answer: () => void }> => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => { answer = resolve; });
    await page.route("**/api/runs*", async (route) => {
      await held;
      await route.continue();
    });
    await page.reload();
    await page.locator('[data-nav-rail] [aria-current="page"]').waitFor();
    expect(await page.locator("[data-nav-run]").count()).toBe(0);
    return { answer };
  };

  it("shows it once the live runs, read after the page is up, have pushed it down", async () => {
    await withRuns(4, async () => {
      await withPage({ viewport: { width: 1280, height: 420 } }, async (page) => {
        const { answer } = await reloadWithoutRuns(page);
        answer();
        await page.locator("[data-nav-run]").nth(3).waitFor();
        expect((await rail(page)).current).toBe(true);
      }, { ...flows, stored });
    });
  }, 30_000);

  it("shows it then too when the person scrolled the rail only before opening the page", async () => {
    await withRuns(4, async () => {
      await withPage({ viewport: { width: 1280, height: 370 } }, async (page) => {
        const { answer } = await reloadWithoutRuns(page);
        await wheel(page);
        await expect.poll(async () => (await rail(page)).scrolled).toBeGreaterThan(0);
        await page.mouse.wheel(0, -2_000);
        await expect.poll(async () => (await rail(page)).scrolled).toBe(0);
        await page.locator('[data-nav-item="view:flows"]').click();
        await page.locator('[data-nav-item="view:flows"][aria-current="page"]').waitFor();
        answer();
        await page.locator("[data-nav-run]").nth(3).waitFor();
        expect((await rail(page)).current).toBe(true);
      }, { ...inbox, stored });
    });
  }, 30_000);

  /** The ways a person scrolls the rail to its foot: a wheel, a finger, and the keyboard on a row. */
  const wheel = async (page: Page) => {
    await page.locator("[data-nav-rail]").hover();
    await page.mouse.wheel(0, 2_000);
  };
  const swipe = async (page: Page) => {
    const devtools = await page.context().newCDPSession(page);
    for (let i = 0; i < 4; i++) {
      await devtools.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 26, y: 340 }] });
      for (let y = 300; y >= 60; y -= 40) await devtools.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 26, y }] });
      await devtools.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  };
  const endKey = async (page: Page) => {
    await page.locator('[data-nav-item="view:attention"]').focus();
    await page.keyboard.press("End");
  };
  it.each([
    ["the full rail, by a wheel", { viewport: { width: 1280, height: 300 } }, wheel],
    ["the full rail, by the keyboard", { viewport: { width: 1280, height: 300 } }, endKey],
    ["the narrow rail, by a wheel", { viewport: { width: 960, height: 420 } }, wheel],
    ["the narrow rail, by a finger", LANDSCAPE, swipe],
  ] satisfies [string, BrowserContextOptions, (page: Page) => Promise<void>][])("a list that arrives late does not pull it back from where a person scrolled it: %s", async (_name, options, scroll) => {
    await withRuns(1, async () => {
      await withPage(options, async (page) => {
        const { answer } = await reloadWithoutRuns(page);
        await scroll(page);
        await expect.poll(async () => (await rail(page)).rows).toContain("settings");
        const { scrolled } = await rail(page);
        expect((await rail(page)).current).toBe(false);
        answer();
        await page.locator("[data-nav-autopilot-live]").waitFor({ state: "attached" });
        // Down by the line that arrived above, at most: never back up to the current row.
        const after = await rail(page);
        expect(after.scrolled).toBeGreaterThanOrEqual(scrolled);
        expect(after.current).toBe(false);
      }, inbox);
    });
  }, 40_000);

  it("shows it once the next pick, read after the page is up, has given Queue its second line", async () => {
    // Flows' row ends where the window does while Queue is one line.
    await withPage({ viewport: { width: 1280, height: 420 } }, async (page) => {
      const row = page.locator('[data-nav-item="view:flows"]');
      let answer = () => {};
      const held = new Promise<void>((resolve) => { answer = resolve; });
      await page.route("**/api/queues?*", async (route) => {
        await held;
        await route.continue();
      });
      await page.reload();
      await page.locator('[data-nav-item="view:flows"][aria-current="page"]').waitFor();
      expect(await page.locator("[data-nav-status]").count()).toBe(0);
      const { y, height } = (await row.boundingBox())!;
      await page.setViewportSize({ width: 1280, height: Math.ceil(y + height) });
      expect((await rail(page)).current).toBe(true);
      answer();
      await page.locator("[data-nav-status]").waitFor();
      expect((await rail(page)).current).toBe(true);
    }, flows);
  }, 30_000);

  it("stays where it is when a person opens the live runs by hand, though they push the current row down", async () => {
    await withRuns(3, async () => {
      await withPage({ viewport: { width: 1280, height: 420 } }, async (page) => {
        await page.locator('[data-nav-list-toggle="view:autopilot"]').waitFor();
        const { scrolled } = await rail(page);
        await page.locator('[data-nav-list-toggle="view:autopilot"]').click();
        await page.locator("[data-nav-run]").nth(2).waitFor();
        expect(await rail(page)).toMatchObject({ scrolled, current: false });
      }, flows);
    });
  }, 30_000);

  it("stays where a person scrolled it while the data changes, even when the current line leaves the list", async () => {
    await withRuns(3, async ([first], store) => {
      const at = { stored, search: `&view=autopilot&run=${first!.id}`, ready: (page: Page) => page.locator(`[data-nav-run="${first!.id}"][aria-current="true"]`).waitFor() };
      await withPage({ viewport: { width: 1280, height: 190 } }, async (page) => {
        await page.waitForResponse((response) => response.url().includes("/api/poll"));
        await toFoot(page);
        const { scrolled } = await rail(page);
        expect(scrolled).toBeGreaterThan(0);
        // A change that redraws the rail: the project has one more open task.
        const count = page.locator(`[data-nav-project="${projectId}"] [data-nav-project-count]`);
        const before = Number(await count.innerText());
        store.projects().assign(store.createIssue({ title: "One more page of docs" }).identifier, projectId, "setup");
        await expect.poll(async () => Number(await count.innerText()), { timeout: 10_000 }).toBe(before + 1);
        expect((await rail(page)).scrolled).toBe(scrolled);
        // The run on screen ends: its line goes, and Autopilot's row, out of sight above, is the place.
        const put = await page.locator("[data-nav-rail] > div").evaluate((column) => {
          column.scrollTop += column.querySelector('[data-nav-item="view:autopilot"]')!.getBoundingClientRect().bottom - column.getBoundingClientRect().top;
          return column.scrollTop;
        });
        first!.stop();
        await page.locator(`[data-nav-run="${first!.id}"]`).waitFor({ state: "detached" });
        const after = await rail(page);
        expect(after.current).toBe(false);
        // The column is one 28px line shorter, and moved by no more than that.
        expect(after.scrolled).toBeGreaterThanOrEqual(put - 28);
      }, at);
    });
  }, 40_000);

  it("keeps the foot at the bottom when the rows leave room above it", async () => {
    await withPage({ viewport: { width: 1280, height: 630 } }, async (page) => {
      const gap = await page.locator("[data-nav-settings]").evaluate((row) => innerHeight - row.getBoundingClientRect().bottom);
      expect(gap).toBeLessThan(12);
    });
  }, 30_000);

  it.each([
    ["a phone on its side", LANDSCAPE],
    ["a very short desk window", { viewport: { width: 1280, height: 260 } }],
  ] satisfies [string, BrowserContextOptions][])("holds Reconnecting at the bottom edge at both ends of the scroll, never over the current row: %s", async (_name, options) => {
    await withPage(options, async (page) => {
      await disconnect(page);
      // From the rail's bottom edge to the line's.
      const gap = () => page.locator('[data-nav-connection="reconnecting"]').evaluate((line) => Math.round(document.querySelector("[data-nav-rail]")!.getBoundingClientRect().bottom - line.getBoundingClientRect().bottom));
      await expect.poll(async () => (await rail(page)).current).toBe(true);
      const start = await gap();
      expect(start).toBeLessThanOrEqual(8);
      await toFoot(page);
      await page.locator("[data-nav-rail] > div").evaluate((column) => { column.scrollTop = column.scrollHeight; });
      expect(await gap()).toBe(start);
      expect((await rail(page)).rows).toContain("settings");
    }, flows);
  }, 40_000);

  it("keeps a row the keyboard reaches clear of Reconnecting, and leaves a rail scrolled elsewhere alone", async () => {
    await withPage({ viewport: { width: 1280, height: 320 } }, async (page) => {
      await toFoot(page);
      const { scrolled, current } = await rail(page);
      expect(current).toBe(false);
      await disconnect(page);
      expect((await rail(page)).scrolled).toBe(scrolled);
      await page.locator('[data-nav-item="view:attention"]').focus();
      for (const view of ["tree", "plan", "milestones", "graph", "autopilot", "queue", "flows"]) {
        const row = `[data-nav-item="view:${view}"]`;
        // Past the row actions between two rows (New project, a project's settings).
        while (!(await page.evaluate((selector) => document.activeElement?.matches(selector) ?? false, row))) await page.keyboard.press("Tab");
        expect((await rail(page)).rows, view).toContain(`view:${view}`);
      }
    }, inbox);
  }, 40_000);

  it("stays clear of the notch and the rounded corners on a phone on its side", async () => {
    await withPage(LANDSCAPE, async (page) => {
      const devtools = await page.context().newCDPSession(page);
      await devtools.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: 59, right: 59, top: 0, bottom: 21 } });
      await expect.poll(() => page.locator("[data-nav-rail]").evaluate((element) => element.getBoundingClientRect().left)).toBe(59);
      // The page's own controls, and the corner its notices stack in.
      for (const part of ["[data-top-new-task]", "[data-shell-corner]"]) {
        expect(await page.locator(part).evaluate((element) => element.getBoundingClientRect().right), part).toBeLessThanOrEqual(844 - 59 - 16);
      }
    });
  }, 30_000);
});

describe("a workspace the hub does not have", () => {
  /**
   * Tasks filters remembered for each workspace ("" = All workspaces), searching `remembered-<ws or all>`.
   * The stored shape is lib/view-prefs.ts's (`encodeViewPrefs`, scope `sortScopeKey`), which this
   * Node-side program cannot import.
   */
  const remembered = (...workspaces: string[]) => ({
    "staple:view:v1": JSON.stringify({
      version: 3,
      filters: Object.fromEntries(
        workspaces.map((ws) => [`${ws || "*"}::tree`, { dims: { project: [projectId] }, text: `remembered-${ws || "all"}`, showDone: false }]),
      ),
    }),
  });
  const storedScopes = (page: Page) =>
    page.evaluate(() => Object.keys((JSON.parse(localStorage.getItem("staple:view:v1") ?? "{}") as { filters?: object }).filters ?? {}).sort());
  const address = (page: Page) => {
    const params = new URL(page.url()).searchParams;
    return { ws: params.get("ws"), view: params.get("view"), project: params.getAll("project"), q: params.get("q") };
  };
  const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
  const hub = (search: string, stored: Record<string, string>) => ({
    server: hubUi,
    search,
    stored,
    ready: (page: Page) => page.locator('[data-workspace-switcher="head"]').waitFor(),
  });

  it.each([
    ["none, not the remembered ones", "", null],
    ["exactly the ones it carries", "&q=task", "task"],
  ])("lands on All workspaces with the address's own filters: %s", async (_, filters, q) => {
    await withPage(
      DESK,
      async (page) => {
        await expect.poll(() => address(page).ws).toBeNull();
        expect(address(page)).toEqual({ ws: null, view: "tasks", project: [], q });
        // ...and the page shows it: the remembered project and search would hide this task.
        await page.getByText("A task to list").first().waitFor({ timeout: 5000 });
        // Moved, not copied: the workspace that is not there keeps no filters of its own.
        await expect.poll(() => storedScopes(page)).toEqual(["*::tree"]);
      },
      hub(`&view=tasks&ws=nowhere${filters}`, remembered("")),
    );
  });

  it("leaves a known workspace's address as it is", async () => {
    await withPage(
      DESK,
      async (page) => {
        await page.getByText("A task to list").first().waitFor();
        expect(address(page)).toEqual({ ws: "navfocus", view: "tasks", project: [], q: null });
      },
      hub("&view=tasks&ws=navfocus", remembered("navfocus")),
    );
  });

  it("keeps the address's filters when Forward returns to one", async () => {
    await withPage(
      DESK,
      async (page) => {
        await page.getByText("A task to list").first().waitFor();
        // An entry naming a workspace the hub lost, reached by history rather than by a load.
        await page.evaluate(() => {
          const unknown = new URL(location.href);
          unknown.search = `?view=tasks&ws=nowhere&q=task`;
          history.pushState(null, "", unknown);
        });
        await page.goBack();
        await expect.poll(() => address(page).ws).toBe("navfocus");
        await page.goForward();
        await expect.poll(() => address(page).ws).toBeNull();
        expect(address(page)).toEqual({ ws: null, view: "tasks", project: [], q: "task" });
      },
      hub("&view=tasks&ws=navfocus", remembered("")),
    );
  });

  it("keeps the filters on screen when the workspace chosen in the rail leaves the hub", async () => {
    await withPage(
      DESK,
      async (page) => {
        await page.locator('[data-workspace-switcher="head"]').click();
        await page.locator('[data-workspace-option="navfocus"]').click();
        await expect.poll(() => address(page)).toEqual({ ws: "navfocus", view: "tasks", project: [projectId], q: "remembered-navfocus" });
        // navfocus is unregistered: the next bootstrap no longer lists it, and the poll says
        // something changed (after one real answer, the page's baseline) so the page asks for one.
        await page.waitForResponse((response) => response.url().includes("/api/poll"));
        await page.route("**/api/bootstrap*", async (route) => {
          const response = await route.fetch();
          const body = (await response.json()) as { workspaces: { slug: string }[] };
          await route.fulfill({ response, json: { ...body, workspaces: body.workspaces.filter((workspace) => workspace.slug !== "navfocus") } });
        });
        await page.route("**/api/poll*", (route) => route.fulfill({ json: { fingerprint: "navfocus unregistered" } }));
        await expect.poll(() => address(page).ws, { timeout: 10_000 }).toBeNull();
        expect(address(page)).toEqual({ ws: null, view: "tasks", project: [projectId], q: "remembered-navfocus" });
      },
      hub("&view=tasks", remembered("", "navfocus")),
    );
  }, 30_000);

  it("drops a milestone focus and a run of the workspace that is not there", async () => {
    await withPage(
      DESK,
      async (page) => {
        await expect.poll(() => param(page, "ws")).toBeNull();
        expect([param(page, "view"), param(page, "focus")]).toEqual(["milestones", null]);
      },
      hub("&view=milestones&ws=nowhere&focus=NOPE-M1", {}),
    );
    await withPage(
      DESK,
      async (page) => {
        await expect.poll(() => param(page, "ws")).toBeNull();
        expect([param(page, "view"), param(page, "run")]).toEqual(["autopilot", null]);
      },
      hub("&view=autopilot&ws=nowhere&run=0123456789abcdef", {}),
    );
  });

  it.each([
    ["nothing stored for it: All workspaces' remembered filters", [""], "remembered-all"],
    ["filters stored for it: those, which were on screen", ["", "nowhere"], "remembered-nowhere"],
  ])("lands a ticket link (no view) with %s", async (_, workspaces, q) => {
    await withPage(
      DESK,
      async (page) => {
        await expect.poll(() => address(page).ws).toBeNull();
        await expect.poll(() => address(page)).toEqual({ ws: null, view: "tasks", project: [projectId], q });
      },
      hub("&ws=nowhere&issue=NOPE-1", remembered(...workspaces)),
    );
  });

  describe("on a single workspace's page, which names none", () => {
    it("keeps the address's filters when it names another workspace, and drops that one's focus", async () => {
      await withPage(
        DESK,
        async (page) => {
          await expect.poll(() => address(page).ws).toBeNull();
          expect(address(page)).toEqual({ ws: null, view: "tasks", project: [], q: "task" });
        },
        { search: "&view=tasks&ws=nowhere&q=task", stored: remembered("") },
      );
      await withPage(
        DESK,
        async (page) => {
          await expect.poll(() => param(page, "ws")).toBeNull();
          expect(param(page, "focus")).toBeNull();
        },
        { search: "&view=milestones&ws=nowhere&focus=NAV-M1", ready: (page) => page.locator("[data-nav-rail]").waitFor() },
      );
    });

    it("keeps the focus when the address names this workspace", async () => {
      await withPage(
        DESK,
        async (page) => {
          await expect.poll(() => param(page, "ws")).toBeNull();
          expect([param(page, "view"), param(page, "focus")]).toEqual(["milestones", "NAV-M1"]);
        },
        { search: "&view=milestones&ws=navfocus&focus=NAV-M1", ready: (page) => page.locator("[data-nav-rail]").waitFor() },
      );
    });
  });
});
