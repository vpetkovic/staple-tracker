/**
 * Settings → Updates: the status band, what an unmanaged install is told, the settings, agent skills,
 * kept versions with their two actions, and history. Drawn to a string from one computer's status; what
 * a press sends is checked in Chromium (`components/update/updates-browser.ts`).
 */
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { TICKET, updateStatus, updateViewOf } from "@/components/update/update-fixture";
import { PHONE, browserSkipReason, startSurfaces, type Answers, type Surfaces } from "@/components/update/updates-browser";
import { resetUpdateStore } from "@/lib/update";
import type { RollbackPlan, UpdateState, UpdateStatus } from "@/lib/update-types";
import { HistoryGroup, RollbackReviewView, SkillsGroup, StatusBand, UpdateControls, UpdatesSection, VersionsGroup, type ConfigWrite } from "./UpdatesSection";
import { settingsIcon } from "./settings-icons";
import { bandState, keptVersions, lastCheckText } from "./updates-settings";

const noop = () => {};
const draw = (node: ReactElement) => renderToStaticMarkup(node);
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const tag = (markup: string, hook: string) => new RegExp(`<[a-z]+[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";
const write: ConfigWrite = { busy: null, problem: null, save: noop };
const page = (status: UpdateStatus) => {
  resetUpdateStore(updateViewOf({ status, state: status.state }));
  return draw(<UpdatesSection />);
};

afterEach(() => resetUpdateStore());

describe("the status band", () => {
  const band = (over: Parameters<typeof updateViewOf>[0]) => draw(<StatusBand view={updateViewOf(over)} now={new Date("2026-12-10T12:00:00")} onCheck={noop} />);

  it("says what is installed, what is newest and when it was asked", () => {
    const said = words(band({}));
    expect(said).toContain("Installed v0.3.0 stable · commit 7662b59 Managed install · Node 22.11.0");
    expect(said).toContain("Latest on stable v0.4.0 Update available Released December 9, 2026 2 releases since yours What's new Update…");
    expect(said).toMatch(/Last check \d\d:\d\d .*once a day registry\.npmjs\.org Check now/);
  });

  it("turns Check now into Checking… while it asks, and keeps the refusal beside it", () => {
    const checking = band({ checking: true });
    expect(words(checking)).toContain("Checking…");
    expect(checking).toContain("motion-safe:animate-spin");
    expect(words(band({ checkProblem: "Could not reach the update registry." }))).toContain("Could not reach the update registry.");
    expect(words(band({ state: "check_failed" }))).toContain("Retry");
  });

  it("names every state, with what to do about it", () => {
    const at = (state: UpdateState, over: Partial<UpdateStatus> = {}) => bandState(updateViewOf({ state, status: updateStatus({ state, ...over }) }));
    expect(at("available")).toMatchObject({ chip: "Update available", tone: "info", action: { step: "review" } });
    expect(at("blocked", { blockers: ["Node >=24 required, running v22.11.0"] })).toMatchObject({ reason: "Node >=24 required, running v22.11.0." });
    expect(at("skipped", { skippedVersion: "0.4.0" })).toMatchObject({ chip: "v0.4.0 skipped", action: { label: "Update anyway" } });
    expect(at("current")).toEqual({ chip: "Up to date", tone: "ok" });
    expect(at("check_failed").chip).toBe("Could not check");
    expect(at("ready").chip).toBe("Ready to install");
    expect(at("rolled_back", { lastRollback: { updateId: "x", at: "", failedVersion: "0.4.0", rolledBackTo: "0.3.0", error: "timed out", migratedWorkspaces: [] } })).toMatchObject({ tone: "warn", reason: "timed out" });
    // Turned off is not "not checked" once "Check now" has answered.
    expect(at("off", { latest: null, lastCheckedAt: null })).toEqual({ chip: "Not checked", tone: "neutral", reason: "Staple does not check by itself." });
    expect(at("off", { available: false }).chip).toBe("Up to date");
  });

  it("does not call a channel up to date before anybody asked about it", () => {
    const unknown = { state: "current" as const, status: updateStatus({ state: "current", latest: null, releases: [], available: false, config: { ...updateStatus().config, channel: "nightly" } }) };
    expect(words(band({ ...unknown, checking: true }))).toContain("Latest on nightly Unknown Checking…");
    expect(words(band(unknown))).toContain("Latest on nightly Unknown Not checked");
    // What an update already did here is still the news.
    expect(bandState(updateViewOf({ ...unknown, state: "failed", checking: true })).chip).toBe("Update failed");
  });

  it("says why a stable release older than the nightly here is no update", () => {
    const status = updateStatus({ state: "current", available: false, releases: [], running: { version: "0.5.0-nightly.20261201.1", channel: "nightly" } });
    expect(bandState(updateViewOf({ status }))).toEqual({ chip: "Nothing newer", tone: "ok", reason: "You run v0.5.0-nightly.20261201.1. Staple moves to stable when it has a newer release." });
    // Same core version: stable 0.5.0 is newer than 0.5.0-nightly.*, so switching to nightly shows Nothing newer.
    const onStable = updateStatus({
      state: "current",
      available: false,
      releases: [],
      running: { version: "0.5.0", channel: "stable" },
      config: { ...updateStatus().config, channel: "nightly" },
      latest: { ...updateStatus().latest!, version: "0.5.0-nightly.20261223.0", channel: "nightly" },
    });
    expect(bandState(updateViewOf({ status: onStable }))).toEqual({ chip: "Nothing newer", tone: "ok", reason: "You run v0.5.0. Staple moves to nightly when it has a newer release." });
  });

  it("says the day of the last check", () => {
    const now = new Date(2026, 11, 10, 12);
    expect(lastCheckText(null, now)).toEqual({ figure: "Never", day: "" });
    expect(lastCheckText(new Date(2026, 11, 10, 9, 12).toISOString(), now)).toEqual({ figure: "09:12", day: "Today" });
    expect(lastCheckText(new Date(2026, 11, 9, 23, 59).toISOString(), now).day).toBe("Yesterday");
    expect(lastCheckText(new Date(2026, 11, 1, 8).toISOString(), now).day).toBe("December 1");
  });
});

describe("an install that cannot update itself", () => {
  it("gets the exact command to copy, and none of the controls that would do nothing", () => {
    const command = "npx -y staple-cli@latest install --yes";
    const markup = page(updateStatus({ state: "unmanaged", installMode: "npx", canSelfUpdate: false, manualCommand: command }));
    expect(markup).toContain('data-updates-unmanaged="npx"');
    expect(words(markup)).toContain("This copy of Staple runs from npx, so it does not update itself.");
    expect(markup).toContain(`>${command}</code>`);
    for (const absent of ['id="updates-check"', "update-mode", "data-roll-back", "data-updates-act"]) expect(markup).not.toContain(absent);
    expect(page(updateStatus())).not.toContain("data-updates-unmanaged");
  });
});

describe("checking and installing", () => {
  const controls = (over: Partial<UpdateStatus["config"]> = {}, w = write) => draw(<UpdateControls status={updateStatus({ config: { ...updateStatus().config, ...over } })} write={w} />);

  it("names the host, the frequency and what is sent, and since when", () => {
    const said = words(controls());
    expect(said).toContain("Once a day, Staple asks registry.npmjs.org for the newest version number. It sends no identifiers and nothing about your work.");
    expect(said).toContain("On since November 2.");
    expect(tag(controls(), 'id="updates-check"')).toContain('aria-checked="true"');
    expect(tag(controls({ check: false }), 'id="updates-check"')).toContain('aria-checked="false"');
  });

  it("offers two channels and three ways to install, the saved one chosen", () => {
    const markup = controls({ channel: "nightly", mode: "auto_idle" });
    expect(tag(markup, 'data-option="nightly"')).toContain('aria-checked="true"');
    expect([...markup.matchAll(/type="radio"[^>]*value="([a-z_]+)"/g)].map((match) => match[1])).toEqual(["notify", "download_then_ask", "auto_idle"]);
    expect(tag(markup, 'value="auto_idle"')).toContain("checked");
    for (const label of ["Ask first", "Download, then ask", "Install when idle"]) expect(words(markup)).toContain(label);
  });

  it("types the idle window at 16px on a phone, so focusing it never zooms", () => {
    const start = tag(controls(), 'data-window="start"');
    expect(start).toContain('value="02:00"');
    expect(start).toContain("text-base");
    expect(start).toContain("md:text-body");
    expect(words(controls({ idleWindow: null }))).toContain("Any time of day.");
  });

  it("says what Install when idle does, and when it is on, how it works with the window", () => {
    const said = words(controls({ mode: "notify" }));
    expect(said).toContain("Staple checks its signature and provenance, rehearses database migrations on copies, installs it and restarts, all by itself. It waits until this computer has been idle for 15 minutes with no live Autopilot run.");
    expect(controls({ mode: "notify" })).not.toContain("data-auto-install");
    expect(controls({ mode: "notify" })).toContain('data-idle-window="unused"');
    expect(said).toContain("Only for Install when idle, which is not chosen above.");
    const on = controls({ mode: "auto_idle" });
    expect(on).toContain('data-auto-install="on"');
    expect(on).toContain('data-idle-window="used"');
    expect(words(on)).toContain("Automatic installs are on, between 02:00 and 05:00, once this computer is idle.");
    expect(words(controls({ mode: "auto_idle", idleWindow: null }))).toContain("Automatic installs are on, at any time of day, once this computer is idle.");
    // Nothing is found while nothing is asked for.
    const off = controls({ mode: "auto_idle", check: false });
    expect(off).toContain('data-auto-install="off"');
    expect(words(off)).toContain("Nothing installs yet: turn on Check for updates");
  });

  it("points at Check now for a channel nobody has asked about while daily checks are off", () => {
    const at = (check: boolean, latest: UpdateStatus["latest"]) => words(draw(<UpdateControls status={updateStatus({ latest, config: { ...updateStatus().config, check, channel: "nightly" } })} write={write} />));
    expect(at(false, null)).toContain("Choose Check now to look for a nightly release.");
    expect(at(true, null)).not.toContain("Choose Check now");
    expect(at(false, updateStatus().latest)).not.toContain("Choose Check now");
  });

  it("links the policy switch to Your computers, and shows a refusal at its own setting", () => {
    expect(controls()).toContain("data-open-computers");
    const refused = controls({}, { ...write, problem: { field: "channel", message: "Not now." } });
    expect(refused).toMatch(/Channel[\s\S]*role="alert"[^>]*>Not now\.[\s\S]*Installing/);
  });
});

describe("agent skills", () => {
  it("lists each with its path, chip and what updates do to it; a diff only for a changed one", () => {
    const markup = draw(<SkillsGroup status={updateStatus()} scanning={false} onScan={noop} onDiff={noop} />);
    const said = words(markup);
    expect(said).toContain("Agent skills 3 found Scan again");
    expect(said).toContain("Claude Code ~/.claude/skills/staple Managed v0.3.0, updates with Staple.");
    expect(said).toMatch(/Codex .* Modified v0\.3\.0, changed by you\..*View diff/);
    expect(said).toMatch(/Shared agents .* Linked elsewhere/);
    expect(markup.match(/data-skill-diff-open/g)).toHaveLength(1);
  });

  it("lists the ones committed to repositories read only", () => {
    const markup = draw(<SkillsGroup status={updateStatus()} scanning={false} onScan={noop} onDiff={noop} />);
    const repo = markup.slice(markup.indexOf("data-updates-repo-skills"));
    expect(repo).toContain("exercises-api");
    expect(repo).not.toContain("<button");
  });
});

describe("versions", () => {
  const group = (status: UpdateStatus) => draw(<VersionsGroup status={status} pruning={false} onRollBack={noop} onPrune={noop} />);

  it("marks the one running, offers the one before, and folds the rest", () => {
    const markup = group(updateStatus());
    const said = words(markup);
    expect(said).toContain("v0.3.0 7662b59 Installed November 24 · understands schema 30 Running");
    expect(markup).toMatch(/data-version="previous"[\s\S]*v0\.2\.4[\s\S]*data-roll-back/);
    expect(said).toContain("7 older versions");
    expect(said).toContain("It does not undo database migrations");
  });

  it("offers Remove only for what is past the number kept", () => {
    const { installedVersions } = updateStatus();
    expect(keptVersions(installedVersions, 5).removable).toBe(2);
    expect(keptVersions(installedVersions, 9).removable).toBe(0);
    expect(group(updateStatus())).toContain("data-prune");
    expect(group(updateStatus({ config: { ...updateStatus().config, retainVersions: 9 } }))).not.toContain("data-prune");
  });

  it("says before a roll back which workspaces the older version cannot open", () => {
    const plan: RollbackPlan = {
      operation: "rollback", current: updateStatus().running, targetVersion: "0.2.4", previous: { version: "0.2.4", channel: "stable", workspaceSchema: 29 }, blockers: [], warnings: [],
      databases: [{ kind: "workspace", slug: "staple", fromSchema: 30, toSchema: 29 }, { kind: "workspace", slug: "pinecone", fromSchema: 29, toSchema: 29 }],
    };
    const said = (next: RollbackPlan) => words(draw(<RollbackReviewView review={{ kind: "ready", plan: next, ticket: TICKET }} />));
    expect(said(plan)).toContain("Database migrations are not undone. v0.2.4 cannot open staple until you update again or restore its snapshot.");
    expect(said({ ...plan, databases: [] })).toContain("Every workspace here opens on v0.2.4.");
    expect(said({ ...plan, databases: [], previous: { version: "0.2.4", channel: "stable" } })).toContain("does not say which schema it understands");
  });
});

describe("history", () => {
  it("shows the latest four, and all of them when asked", () => {
    const some = draw(<HistoryGroup status={updateStatus()} />);
    expect(some.match(/data-history="/g)).toHaveLength(4);
    expect(words(some)).toContain("Show all");
    const all = words(draw(<HistoryGroup status={updateStatus()} initiallyAll />));
    expect(all).toContain("From the app · 41 s · 3 workspaces upgraded Installed");
    expect(all).toContain("Update policy · 29 s Installed");
    expect(all).toContain("health check failed after the restart · no workspace changed Rolled back");
    expect(all).toContain("From a terminal · 30 s · Tarball sha512 integrity mismatch. Failed");
    expect(words(draw(<HistoryGroup status={updateStatus({ history: [] })} />))).toContain("No updates yet");
  });

  it("marks the ones Staple installed by itself", () => {
    const [entry] = updateStatus().history;
    expect(words(draw(<HistoryGroup status={updateStatus({ history: [{ ...entry!, trigger: "auto" }] })} />))).toContain("Automatic · 41 s · 3 workspaces upgraded Installed");
  });
});

it("has an icon of its own", () => {
  expect(settingsIcon("updates")).not.toBe(settingsIcon("unheard-of"));
  expect(settingsIcon("computers")).not.toBe(settingsIcon("unheard-of"));
});

const reason = browserSkipReason("updates-section");

describe.skipIf(reason !== "")("in a browser", () => {
  let surfaces: Surfaces;
  beforeAll(async () => {
    surfaces = await startSurfaces();
  }, 60_000);
  afterAll(() => surfaces?.close());
  const answers: Answers = {
    "GET /api/update": { body: updateStatus({ dismissedNoticeVersion: "0.4.0" }) },
    "POST /api/update/check": { body: {} },
    "POST /api/update/rollback/preview": { body: { ticket: TICKET, plan: { operation: "rollback", current: updateStatus().running, targetVersion: "0.2.4", blockers: [], warnings: [], databases: [] } } },
    "POST /api/update/rollback/apply": { status: 202, body: { jobId: "job-2", targetVersion: "0.2.4" } },
  };

  it("asks nobody on its own, and saves each setting as it changes", async () => {
    await surfaces.onSurface({ surface: "updates", answers }, async (page, sent) => {
      await page.locator("[data-updates-section]").waitFor();
      expect((await sent()).map((request) => `${request.method} ${request.path}`)).toEqual(["GET /api/update"]);
      // The channel is one tab stop, moved by the arrows.
      await page.locator('[data-option="stable"]').focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-option") === "nightly");
      await page.locator('input[value="auto_idle"]').click();
      await page.click("#updates-follow");
      await page.locator('[data-window="start"]').fill("03:30");
      // Not between the two fields: only once the pair is left.
      await page.locator('[data-window="end"]').focus();
      expect((await sent("POST /api/update/check")).map((request) => request.body)).toEqual([{ channel: "nightly" }]);
      expect((await sent("config")).map((request) => request.body)).toEqual([{ channel: "nightly" }, { mode: "auto_idle" }, { followHub: true }]);
      await page.locator("#updates-check").focus();
      await page.waitForFunction(() => window.requests.filter((request) => request.path.endsWith("/config")).length === 4);
      expect((await sent("config")).at(-1)!.body).toEqual({ idleWindow: { start: "03:30", end: "05:00" } });
      await page.click("[data-updates-check]");
      await page.waitForFunction(() => window.requests.filter((request) => request.path.endsWith("/check")).length === 2);
      expect((await sent("POST /api/update/check"))[1]!.body).toEqual({});
    });
  }, 30_000);

  it("checks a newly chosen channel once it is saved, and shows what it found", async () => {
    const config = { ...updateStatus().config, channel: "nightly" as const };
    const switched = updateStatus({ state: "current", latest: null, releases: [], available: false, config });
    const found = updateStatus({ config, latest: { ...updateStatus().latest!, version: "0.5.0-nightly.20261209.1", channel: "nightly" }, releases: [] });
    const reads = { "GET /api/update": [answers["GET /api/update"] as { body: unknown }, { body: switched }, { body: found }] };
    await surfaces.onSurface({ surface: "updates", answers: { ...answers, ...reads } }, async (page, sent) => {
      await page.getByText("Latest on stable").waitFor();
      await page.click('[data-option="nightly"]');
      await page.getByText("Latest on nightly").waitFor();
      await page.getByText("v0.5.0-nightly.20261209.1").waitFor();
      expect((await sent("POST")).map((request) => [request.path, request.body])).toEqual([["/api/update/config", { channel: "nightly" }], ["/api/update/check", { channel: "nightly" }]]);
    });
  }, 30_000);

  it("saves the channel and asks nobody while daily checks are off, or when saving was refused", async () => {
    const config = { ...updateStatus().config, check: false };
    const off = updateStatus({ state: "off", consent: "off", config });
    const after = updateStatus({ state: "off", consent: "off", latest: null, releases: [], available: false, config: { ...config, channel: "nightly" } });
    await surfaces.onSurface({ surface: "updates", answers: { ...answers, "GET /api/update": [{ body: off }, { body: after }] } }, async (page, sent) => {
      await page.click('[data-option="nightly"]');
      await page.getByText("Choose Check now to look for a nightly release.").waitFor();
      expect((await sent("POST")).map((request) => request.path)).toEqual(["/api/update/config"]);
      await page.click("[data-updates-check]");
      await page.waitForFunction(() => window.requests.some((request) => request.path.endsWith("/check")));
    });
    const refused = { status: 400, body: { code: "validation", message: "Not now." } };
    await surfaces.onSurface({ surface: "updates", answers: { ...answers, "POST /api/update/config": refused } }, async (page, sent) => {
      await page.click('[data-option="nightly"]');
      await page.getByText("Not now.").waitFor();
      expect(await sent("POST /api/update/check")).toHaveLength(0);
    });
  }, 30_000);

  it("rolls back and removes only after a second press", async () => {
    await surfaces.onSurface({ surface: "updates", answers }, async (page, sent) => {
      await page.click("[data-roll-back]");
      await page.locator("[data-rollback-review]").waitFor();
      expect(await sent("rollback/apply")).toHaveLength(0);
      await page.click("[data-rollback-confirm]");
      await page.locator("[data-rollback-dialog]").waitFor({ state: "detached" });
      expect((await sent("rollback/apply"))[0]!.body).toEqual({ ticket: TICKET });
      await page.click("[data-prune]");
      expect(await sent("prune")).toHaveLength(0);
      await page.click("[data-prune-confirm]");
      await page.waitForFunction(() => window.requests.some((request) => request.path.endsWith("/prune")));
    });
  }, 30_000);

  it("fits a phone, its fields at 16px", async () => {
    await surfaces.onSurface({ surface: "updates", answers, context: PHONE }, async (page) => {
      await page.locator("[data-updates-section]").waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      expect(await page.locator('[data-window="start"]').evaluate((node) => getComputedStyle(node).fontSize)).toBe("16px");
    });
  }, 30_000);
});
