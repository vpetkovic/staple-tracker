/**
 * A6 (STA-36) — the browser decision matrix.
 *
 * Plan §1: "Opens after listen unless config disables it" / "`--browser` forces
 * and `--no-browser` suppresses" / "TTY default from config; non-TTY default
 * off" / edge case "`npx` runs in CI | Wizard hangs | Detect non-TTY before
 * onboarding".
 *
 * The decision is a pure function precisely so it can be tested for the
 * environments a test process is never actually in — a headless Linux box, a
 * Wayland session, a terminal-less CI runner. Exhaustive rather than
 * representative: every combination of the five inputs is enumerated below, so
 * a future edit that reorders the rules has to state which cell it changed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chmodSync, copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  decideOpenScope,
  hubLanding,
  HUB_WITH_DB_WARNING,
  runOpen,
  type OpenScopeDecision,
  type OpenScopeInput,
} from "../src/commands/open.js";
import { removeDir, runCliAt, tempDir } from "./fixtures/characterize-support.js";
import { uiBundleExists } from "../src/ui/server.js";
import {
  browserCommandFor,
  decideBrowserLaunch,
  hasDisplay,
  launchBrowser,
  type BrowserContext,
} from "../src/ui/open-browser.js";
import { BROWSER_PREFERENCES } from "../src/config/index.js";

const BASE: BrowserContext = {
  preference: "auto",
  interactive: true,
  display: true,
};

describe("display detection", () => {
  it("assumes a display on macOS and Windows, where no variable says otherwise", () => {
    expect(hasDisplay({}, "darwin")).toBe(true);
    expect(hasDisplay({}, "win32")).toBe(true);
  });

  it("requires DISPLAY or WAYLAND_DISPLAY elsewhere", () => {
    expect(hasDisplay({}, "linux")).toBe(false);
    expect(hasDisplay({ DISPLAY: ":0" }, "linux")).toBe(true);
    expect(hasDisplay({ WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe(true);
    // Empty is not set: an exported-but-blank DISPLAY is a headless shell.
    expect(hasDisplay({ DISPLAY: "" }, "linux")).toBe(false);
  });

  it("names the platform opener", () => {
    expect(browserCommandFor("darwin")).toBe("open");
    expect(browserCommandFor("win32")).toBe("explorer");
    expect(browserCommandFor("linux")).toBe("xdg-open");
  });
});

describe("the headless matrix", () => {
  it("never launches without a display, whatever the preference or the flags", () => {
    for (const preference of BROWSER_PREFERENCES) {
      for (const forced of [false, true]) {
        for (const interactive of [false, true]) {
          const decision = decideBrowserLaunch({ ...BASE, preference, forced, interactive, display: false });
          expect(decision.launch, `${preference}/forced=${forced}/tty=${interactive}`).toBe(false);
          expect(decision.reason).toBe("no graphical display detected");
        }
      }
    }
  });

  it("never launches when --no-browser is given, even alongside --browser", () => {
    for (const preference of BROWSER_PREFERENCES) {
      const decision = decideBrowserLaunch({ ...BASE, preference, suppressed: true, forced: true });
      expect(decision.launch).toBe(false);
      expect(decision.reason).toBe("suppressed by --no-browser");
    }
  });

  it("--browser overrides browser=never and a missing TTY", () => {
    expect(decideBrowserLaunch({ ...BASE, preference: "never", forced: true }).launch).toBe(true);
    expect(decideBrowserLaunch({ ...BASE, interactive: false, forced: true }).launch).toBe(true);
  });

  it("browser=never refuses even at a terminal", () => {
    const decision = decideBrowserLaunch({ ...BASE, preference: "never" });
    expect(decision.launch).toBe(false);
    expect(decision.reason).toBe("config browser=never");
  });

  it("browser=always launches without a TTY, because that is what always means", () => {
    const decision = decideBrowserLaunch({ ...BASE, preference: "always", interactive: false });
    expect(decision.launch).toBe(true);
    expect(decision.reason).toBe("config browser=always");
  });

  /** The CI case, and the default configuration: `auto` + no terminal = no browser. */
  it("browser=auto follows the TTY", () => {
    expect(decideBrowserLaunch({ ...BASE, interactive: true }).launch).toBe(true);
    const headless = decideBrowserLaunch({ ...BASE, interactive: false });
    expect(headless.launch).toBe(false);
    expect(headless.reason).toBe("config browser=auto and this is not a terminal");
  });

  /** The full truth table, written out, so a reordering of the rules is a visible diff. */
  it("pins every cell of the matrix", () => {
    const cells: Array<[Partial<BrowserContext>, boolean]> = [
      [{ preference: "auto", interactive: true, display: true }, true],
      [{ preference: "auto", interactive: false, display: true }, false],
      [{ preference: "auto", interactive: true, display: false }, false],
      [{ preference: "auto", interactive: false, display: false }, false],
      [{ preference: "always", interactive: true, display: true }, true],
      [{ preference: "always", interactive: false, display: true }, true],
      [{ preference: "always", interactive: false, display: false }, false],
      [{ preference: "never", interactive: true, display: true }, false],
      [{ preference: "never", interactive: true, display: true, forced: true }, true],
      [{ preference: "always", interactive: true, display: true, suppressed: true }, false],
      [{ preference: "auto", interactive: false, display: true, forced: true }, true],
      [{ preference: "auto", interactive: true, display: true, suppressed: true, forced: true }, false],
    ];
    for (const [patch, expected] of cells) {
      expect(decideBrowserLaunch({ ...BASE, ...patch }).launch, JSON.stringify(patch)).toBe(expected);
    }
  });
});

describe("launching", () => {
  it("uses the injected opener and never spawns a real application", () => {
    const opened: string[] = [];
    const result = launchBrowser("http://localhost:4400/", (url) => opened.push(url));
    expect(result).toEqual({ attempted: true, ok: true, error: null });
    expect(opened).toEqual(["http://localhost:4400/"]);
  });

  /**
   * Plan edge case: "Browser command fails | Server works but appears broken |
   * Print the tokenized URL and keep the foreground server running." A thrown
   * opener must therefore come back as a RESULT, never as an exception that
   * could unwind through the listen callback and take the server with it.
   */
  it("reports a failing opener instead of throwing", () => {
    const result = launchBrowser("http://localhost:4400/", () => {
      throw new Error("no such program");
    });
    expect(result.ok).toBe(false);
    expect(result.attempted).toBe(true);
    expect(result.error).toContain("no such program");
  });
});

/**
 * What `staple open` serves and where the browser lands. Every workspace on the list by default;
 * one workspace only when something asks for isolation; an explicit `--hub` always every
 * workspace, `--db` beside it included (the shape a long-running service is started with).
 */
describe("the open scope", () => {
  const BASE_SCOPE: OpenScopeInput = { hub: false, single: false, openScope: "all" };

  it("pins every cell of the scope rule, first match wins", () => {
    const cells: Array<[Partial<OpenScopeInput>, boolean, OpenScopeDecision["reason"]]> = [
      [{}, true, "default"],
      [{ ws: "acme" }, true, "default"],
      [{ hub: true }, true, "hub-flag"],
      [{ hub: true, db: "/x/staple.db" }, true, "hub-flag"],
      [{ hub: true, openScope: "workspace" }, true, "hub-flag"],
      [{ hub: true, envDb: "/x/staple.db" }, true, "hub-flag"],
      [{ single: true }, false, "single-flag"],
      [{ single: true, ws: "acme" }, false, "single-flag"],
      [{ db: "/x/staple.db" }, false, "db-flag"],
      [{ envDb: "/x/staple.db" }, false, "env-db"],
      // An explicit --ws picks which workspace, but STAPLE_DB still keeps the page to one.
      [{ envDb: "/x/staple.db", ws: "acme" }, false, "env-db"],
      [{ envDb: "" }, true, "default"],
      [{ openScope: "workspace" }, false, "config"],
      [{ openScope: "workspace", ws: "acme" }, false, "config"],
    ];
    for (const [patch, hub, reason] of cells) {
      const decision = decideOpenScope({ ...BASE_SCOPE, ...patch });
      expect({ hub: decision.hub, reason: decision.reason }, JSON.stringify(patch)).toEqual({ hub, reason });
    }
  });

  it("warns only when --hub is paired with --db, and still serves every workspace", () => {
    const paired = decideOpenScope({ ...BASE_SCOPE, hub: true, db: "/x/staple.db" });
    expect(paired).toEqual({ hub: true, reason: "hub-flag", warning: HUB_WITH_DB_WARNING });
    expect(HUB_WITH_DB_WARNING).toContain("--db does not narrow --hub");
    expect(decideOpenScope({ ...BASE_SCOPE, hub: true }).warning).toBeNull();
    expect(decideOpenScope({ ...BASE_SCOPE, db: "/x/staple.db" }).warning).toBeNull();
  });

  it("refuses --hub with --single", () => {
    expect(() => decideOpenScope({ ...BASE_SCOPE, hub: true, single: true })).toThrow(/contradict/);
  });
});

describe("the page the browser opens", () => {
  let scratch: string;
  let home: string;
  let repo: string;
  let barren: string;
  const previous = { cwd: process.cwd(), home: process.env.STAPLE_HOME };

  beforeAll(() => {
    scratch = tempDir("open-landing");
    home = join(scratch, "home");
    repo = join(scratch, "acme-app");
    barren = join(scratch, "elsewhere");
    mkdirSync(repo, { recursive: true });
    mkdirSync(barren, { recursive: true });
    expect(runCliAt(repo, ["init"], { STAPLE_HOME: home }).status).toBe(0);
    process.env.STAPLE_HOME = home;
  }, 60_000);

  afterAll(() => {
    process.chdir(previous.cwd);
    if (previous.home === undefined) delete process.env.STAPLE_HOME;
    else process.env.STAPLE_HOME = previous.home;
    removeDir(scratch);
  });

  it("lands on the workspace it is started in, on --ws, and on All workspaces elsewhere", () => {
    expect(hubLanding(undefined, repo)).toEqual({ path: "/?ws=acme-app", slug: "acme-app", notice: null });
    expect(hubLanding(undefined, join(repo, ".staple"))).toMatchObject({ path: "/?ws=acme-app" });
    expect(hubLanding("acme-app", barren)).toMatchObject({ path: "/?ws=acme-app", notice: null });
    // The prefix names it too, and the landing uses the slug.
    expect(hubLanding("ACM", barren)).toMatchObject({ path: "/?ws=acme-app" });
    expect(hubLanding(undefined, barren)).toEqual({ path: "/", slug: null, notice: null });
    expect(() => hubLanding("no-such-workspace", barren)).toThrow(/No workspace "no-such-workspace"/);
  });

  // No bundle, no page, no browser (the build hint goes to stderr instead); the unit lane has
  // none. The startup line names the same address and is pinned in characterize-ui-server.
  it("never lands on a slug the list holds for another database (a copy of this one)", () => {
    const copy = join(scratch, "acme-copy");
    mkdirSync(join(copy, ".staple"), { recursive: true });
    copyFileSync(join(repo, ".staple", "staple.db"), join(copy, ".staple", "staple.db"));
    const landing = hubLanding(undefined, copy);
    expect(landing).toMatchObject({ path: "/", slug: null });
    expect(landing.notice).toContain('the workspace here ("acme-app") is not the one your list holds under that name, so the page does not open on it');
    // The original still lands on itself.
    expect(hubLanding(undefined, repo)).toMatchObject({ path: "/?ws=acme-app" });
  });

  it("a damaged database in this folder only loses the landing; it never stops the page", () => {
    const damaged = join(scratch, "damaged");
    mkdirSync(join(damaged, ".staple"), { recursive: true });
    writeFileSync(join(damaged, ".staple", "staple.db"), "this is not a database\n");
    const landing = hubLanding(undefined, damaged);
    expect(landing).toMatchObject({ path: "/", slug: null });
    expect(landing.notice).toContain("the workspace in this folder could not be opened (");
    expect(landing.notice).toContain("so the page does not open on it");
  });

  // Root reads a file whatever its mode, so the unreadable file below would open for it.
  it.skipIf(process.getuid?.() === 0)("a listed workspace lands by its list entry without being opened", () => {
    const db = join(repo, ".staple", "staple.db");
    chmodSync(db, 0o000);
    try {
      expect(hubLanding(undefined, repo)).toEqual({ path: "/?ws=acme-app", slug: "acme-app", notice: null });
    } finally {
      chmodSync(db, 0o644);
    }
  });

  it("a workspace rooted at the home folder lands from there, never from the folders beneath it", () => {
    const fakeHome = join(scratch, "fake-home");
    const seed = join(scratch, "home-seed");
    mkdirSync(seed, { recursive: true });
    mkdirSync(join(fakeHome, "code", "plain"), { recursive: true });
    expect(runCliAt(seed, ["init", "--slug", "homews"], { STAPLE_HOME: home }).status).toBe(0);
    renameSync(join(seed, ".staple"), join(fakeHome, ".staple"));
    const realHome = process.env.HOME;
    process.env.HOME = fakeHome;
    try {
      // From the home folder itself (and its .staple) it is that workspace, recorded at its new place.
      expect(hubLanding(undefined, fakeHome)).toEqual({ path: "/?ws=homews", slug: "homews", notice: null });
      expect(hubLanding(undefined, join(fakeHome, ".staple"))).toMatchObject({ path: "/?ws=homews" });
      // Beneath it, it is nobody's: All workspaces, and no notice.
      expect(hubLanding(undefined, join(fakeHome, "code", "plain"))).toEqual({ path: "/", slug: null, notice: null });
    } finally {
      process.env.HOME = realHome;
    }
  });

  it("--ws reads the list without opening the workspace, and names what is missing", () => {
    expect(hubLanding("acme-app", barren)).toEqual({ path: "/?ws=acme-app", slug: "acme-app", notice: null });
    const gone = join(scratch, "gone");
    mkdirSync(gone, { recursive: true });
    expect(runCliAt(gone, ["init", "--slug", "gone-ws"], { STAPLE_HOME: home }).status).toBe(0);
    rmSync(join(gone, ".staple"), { recursive: true, force: true });
    expect(() => hubLanding("gone-ws", barren)).toThrow(/Workspace "gone-ws" is on this computer's list, but its database is not here/);
  });

  it.skipIf(!uiBundleExists())("opens the browser on /?ws=<slug>, after listen, through the injected opener", async () => {
    process.chdir(repo);
    const opened: string[] = [];
    const handle = runOpen(
      { hub: false, explicitPort: 0, configPort: 4400, browser: true, noBrowser: false },
      { openBrowser: (url) => opened.push(url), interactive: true, display: true },
    );
    try {
      const deadline = Date.now() + 10_000;
      while (opened.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      const address = handle.server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      expect(opened).toEqual([`http://localhost:${port}/?ws=acme-app`]);
    } finally {
      handle.close();
      process.chdir(previous.cwd);
    }
  }, 30_000);

  it.skipIf(!uiBundleExists())("opens the bare page on --single, with no ws in the address", async () => {
    process.chdir(repo);
    const opened: string[] = [];
    const handle = runOpen(
      { hub: false, single: true, explicitPort: 0, configPort: 4400, browser: true, noBrowser: false },
      { openBrowser: (url) => opened.push(url), interactive: true, display: true },
    );
    try {
      const deadline = Date.now() + 10_000;
      while (opened.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      const address = handle.server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      expect(opened).toEqual([`http://localhost:${port}/`]);
    } finally {
      handle.close();
      process.chdir(previous.cwd);
    }
  }, 30_000);
});
