/**
 * An update, everywhere it shows: the rail at both widths, the phone's More tab and sheet, the corner
 * notice, the three-step dialog, the Updating overlay and the recovery strip.
 *
 * Markup and words are pinned by rendering to a string from a store stood in each state. What a press
 * sends, focus, `inert` and touch sizes are pinned in Chromium over the built stylesheet
 * (`updates-browser.ts`); that half says why when it is skipped.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/AppShell";
import { buildCommands } from "@/components/command-palette/commands";
import { NavRail } from "@/components/nav/NavRail";
import { railFocusSelector } from "@/components/nav/nav-shared";
import { MoreSheetBody, ViewTabs } from "@/components/nav/ViewTabBar";
import { AttentionContext } from "@/lib/attention";
import { buildFilterContext } from "@/lib/filter-dimensions";
import { emptyFilters } from "@/lib/filters";
import { SessionContext, type StapleSession } from "@/lib/session";
import { DEFAULT_SORT } from "@/lib/sort-modes";
import { observePoll, resetUpdateStore, restartIsUnderWay, updateView, type UpdateView } from "@/lib/update";
import type { ComputersSnapshot, UpdateState, UpdateStatus } from "@/lib/update-types";
import { PHASES, canCancel, docsHref, firstSightingDue, homePath, impactLines, isOlder, phaseStatus, rollbackText, stepFor } from "@/lib/update-text";
import type { readCachedFleet } from "../../../../../core/cloud/fleet.ts";
import type { buildUpdateStatus } from "../../../../../core/updates/status.ts";
import { NEW_COMMIT, NOW, RELEASES, TICKET, preflight, release, runtimePoll, updatePlan, updateStatus, updateViewOf } from "./update-fixture";
import { ProgressStep, failureDetails, progressKind, progressTitle } from "./ProgressStep";
import { RecoveryStrip, RecoveryStripView } from "./RecoveryStrip";
import { ReviewStep, reviewFootnote, type ReviewState } from "./ReviewStep";
import { UpdateConsent, UpdateRailRow } from "./UpdateRailRow";
import { UpdateNoticeCard, noticeFor } from "./UpdateNotice";
import { SLOW_AFTER_MS, UpdatingOverlayView } from "./UpdatingOverlay";
import { WhatsNewStep, whatsNewLine } from "./WhatsNewStep";
import { diffRows } from "./parts";
import { DESK, PHONE, browserSkipReason, startSurfaces, type Answers, type Surfaces } from "./updates-browser";

// The page's own types against the server's: a field that is dropped or renamed there stops `npm run typecheck` here.
// (`state` and `installMode` leave the server typed as plain strings.)
const statusIsServed = (served: ReturnType<typeof buildUpdateStatus>): Omit<UpdateStatus, "state" | "installMode"> => served;
const computersAreServed = (served: NonNullable<ReturnType<typeof readCachedFleet>>): Omit<ComputersSnapshot, "selfDeviceId"> => served;
void statusIsServed;
void computersAreServed;

const noop = () => {};
const session = {
  planningEnabled: true, mode: "hub", workspaces: [{ slug: "staple", prefix: "APP" }], view: "tree", setView: noop, milestoneFocus: null, focusMilestone: noop,
  run: null, openRun: noop, openHorizon: noop, projects: { data: [], error: undefined, loading: false, reload: noop }, focusProject: noop, showAllTasks: noop,
  openAddress: noop, ws: "", setWs: noop, issues: { data: [], error: undefined, loading: false, reload: noop }, filters: emptyFilters(), setFilters: noop,
  filterContext: buildFilterContext([]), assignee: "", setAssignee: noop, groupBy: "none", setGroupBy: noop, sort: DEFAULT_SORT, setSort: noop, visibleOrder: [],
  publishVisibleOrder: noop, selection: null, open: noop, pin: noop, close: noop, version: 1, refresh: noop,
} as unknown as StapleSession;
const inbox = { data: { rows: [], workspaces: [], failed: [], now: new Date(NOW).toISOString() }, error: undefined, loading: false, reload: noop };

const draw = (node: ReactElement) =>
  renderToStaticMarkup(
    <SessionContext.Provider value={session}>
      <AttentionContext value={inbox}>{node}</AttentionContext>
    </SessionContext.Provider>,
  );
/** Stand the page in a state, then draw. */
const inState = (view: Partial<UpdateView>, node: ReactElement) => {
  resetUpdateStore(updateViewOf(view));
  return draw(node);
};
const tag = (markup: string, hook: string) => new RegExp(`<[a-z]+[^>]*${hook}[^>]*>`).exec(markup)?.[0] ?? "";
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const job = (over: object = {}) => ({ id: "job-1", targetVersion: "0.4.0", phase: "rehearse" as const, state: "running", ...over });
const rollback = { updateId: "job-1", at: "2026-12-10T09:00:00.000Z", failedVersion: "0.4.0", rolledBackTo: "0.3.0", error: "timed out", migratedWorkspaces: [] as string[] };

afterEach(() => {
  resetUpdateStore();
  vi.unstubAllGlobals();
});

describe("the rail's row", () => {
  it("is nothing at all when up to date, off, skipped, unmanaged or unable to check", () => {
    for (const state of ["current", "off", "skipped", "unmanaged", "check_failed", null] as (UpdateState | null)[]) {
      expect(inState({ state }, <UpdateRailRow />)).toBe("");
      expect(inState({ state }, <UpdateRailRow narrow />)).toBe("");
    }
  });

  it("stands above this computer's pages at both widths, raised, with the accent on the icon alone", () => {
    for (const mode of ["full", "narrow"] as const) {
      const markup = inState({ state: "available" }, <NavRail mode={mode} />);
      // On the full rail in a list of its own over the icons; on the narrow rail the first of them.
      expect(markup).toMatch(mode === "full" ? /<ul[^>]*data-nav-raised[^>]*><li><button[^>]*data-nav-update="raised"[\s\S]*?<\/ul><ul[^>]*data-nav-group="machine"/ : /data-nav-group="machine"[^>]*><li[^>]*><button[^>]*data-nav-update="raised"/);
      const button = tag(markup, "data-nav-update");
      expect(button).toContain("bg-card");
      expect(button).toContain("shadow-xs");
      expect(button).not.toContain("status-task-in_progress");
      expect(button).toContain('aria-label="Update available, version 0.4.0. Show what&#x27;s new"');
      expect(button).toContain('aria-haspopup="dialog"');
    }
  });

  it("says each state in its own words, with the version or the count as its mark", () => {
    const said = (view: Partial<UpdateView>) => words(inState(view, <UpdateRailRow />));
    expect(said({ state: "available" })).toBe("Update available v0.4.0");
    expect(said({ state: "blocked" })).toBe("Update available v0.4.0");
    expect(said({ state: "downloading", progress: job({ phase: "download", receivedBytes: 42, totalBytes: 100 }) })).toBe("Downloading… 42%");
    expect(said({ state: "downloading", progress: job({ phase: "download" }) })).toBe("Downloading…");
    expect(said({ state: "preparing", progress: job() })).toBe("Preparing update… 4 of 7");
    expect(said({ state: "ready", status: updateStatus({ state: "ready", downloadedRelease: { version: "0.4.0" } }) })).toBe("Restart to update v0.4.0");
    expect(said({ state: "ready", status: updateStatus({ state: "ready", externalSwap: { selected: { version: "0.5.0", channel: "stable" } } }) })).toBe("Restart to load v0.5.0");
    expect(said({ state: "waiting", progress: job({ state: "waiting", waitingOnRuns: preflight.liveRuns }) })).toBe("Waiting on 2 runs v0.4.0");
    expect(said({ state: "waiting", progress: job({ state: "waiting", waitingOnRuns: [] }) })).toBe("Waiting to install v0.4.0");
    expect(said({ state: "failed", progress: job({ state: "failed" }) })).toBe("Update failed v0.4.0");
    expect(said({ state: "rolled_back", status: updateStatus({ state: "rolled_back", lastRollback: rollback }) })).toBe("Rolled back to v0.3.0");
    expect(said({ state: "updated", status: updateStatus({ state: "updated", running: { version: "0.4.0", channel: "stable" } }) })).toBe("Updated to v0.4.0");
  });

  it("draws the download as a ring that says how far it is", () => {
    const ring = tag(inState({ state: "downloading", progress: job({ phase: "download", receivedBytes: 42, totalBytes: 100 }) }, <UpdateRailRow />), "data-update-ring");
    expect(ring).toContain('role="progressbar"');
    expect(ring).toContain('aria-valuenow="42"');
    // No size to measure against: no number is made up.
    expect(tag(inState({ state: "downloading", progress: job({ phase: "download" }) }, <UpdateRailRow />), "data-update-ring")).not.toContain("aria-valuenow");
  });

  it("dots the narrow icon only when it waits for a restart", () => {
    const states: UpdateState[] = ["available", "blocked", "downloading", "preparing", "waiting", "failed", "rolled_back", "updated", "unasked"];
    for (const state of states) expect(inState({ state }, <UpdateRailRow narrow />)).not.toContain("data-update-corner");
    const ready = inState({ state: "ready" }, <UpdateRailRow narrow />);
    expect(ready).toContain("data-update-corner");
    expect(tag(ready, "data-nav-update")).toContain("size-9");
  });

  it("asks once, unraised and dashed, and names who is asked, how often and what is sent", () => {
    const row = tag(inState({ state: "unasked" }, <UpdateRailRow />), "data-nav-update");
    expect(row).toContain('data-nav-update="ask"');
    expect(row).toContain("border-dashed");
    expect(row).not.toContain("shadow-xs");
    const popover = words(draw(<UpdateConsent registry="https://registry.npmjs.org" onDone={noop} />));
    expect(popover).toMatch(/Once a day, Staple asks registry\.npmjs\.org for the newest version number\. It sends no identifiers/);
    expect(popover).toContain("No thanks");
    expect(popover).toContain("Check daily");
  });

  it("announces a change of state politely, and never the percentage", () => {
    const live = (view: Partial<UpdateView>) => /<div aria-live="polite" data-update-live=""[^>]*>([^<]*)</.exec(inState(view, <NavRail mode="full" />))?.[1];
    expect(live({ state: "current" })).toBe("");
    expect(live({ state: "ready" })).toBe("Update ready. Restart to update.");
    expect(live({ state: "downloading", progress: job({ phase: "download", receivedBytes: 42, totalBytes: 100 }) })).toBe("Downloading the update.");
  });

  it("keeps the focus across the rail's two widths", () => {
    const at = (hook: string) => ({ closest: (selector: string) => (selector.includes(hook) ? { getAttribute: () => null } : null) }) as unknown as Element;
    expect(railFocusSelector(at("data-nav-update"))).toBe("[data-nav-update]");
  });
});

describe("the page and its runtime", () => {
  const reload = vi.fn();
  beforeEach(() => {
    reload.mockClear();
    vi.stubGlobal("window", { location: { reload }, dispatchEvent: noop });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(updateStatus())));
  });

  it("reloads once when another build answers, by version or by commit, and never for its own", () => {
    observePoll({ runtime: runtimePoll() });
    observePoll({ runtime: runtimePoll({ state: "preparing" }) });
    expect(reload).not.toHaveBeenCalled();
    observePoll({ runtime: runtimePoll({ version: "0.4.0", commit: NEW_COMMIT, selectedVersion: "0.4.0" }) });
    observePoll({ runtime: runtimePoll({ version: "0.4.0", commit: NEW_COMMIT, selectedVersion: "0.4.0" }) });
    expect(reload).toHaveBeenCalledTimes(1);
    resetUpdateStore();
    observePoll({ runtime: runtimePoll() });
    observePoll({ runtime: runtimePoll({ commit: NEW_COMMIT }) });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("holds the announcement while nobody answers, and lets go when the same build answers again", () => {
    observePoll({ runtime: runtimePoll() }, 1000);
    observePoll({ runtime: runtimePoll({ state: "restarting", selectedVersion: "0.4.0", restartAnnounced: { targetVersion: "0.4.0", targetCommit: null, startedAt: "x" } }) }, 2000);
    expect(updateView().restart).toEqual({ targetVersion: "0.4.0", fromVersion: "0.3.0", since: 2000 });
    observePoll({ runtime: runtimePoll({ state: "rolled_back" }) }, 9000);
    expect(updateView().restart).toBeNull();
    expect(updateView().state).toBe("rolled_back");
  });

  it("does not cover a server that is already on the new runtime while the others restart", () => {
    expect(restartIsUnderWay(runtimePoll({ state: "switching" }))).toBe(true);
    expect(restartIsUnderWay(runtimePoll({ state: "restarting", selectedVersion: "0.4.0" }))).toBe(true);
    expect(restartIsUnderWay(runtimePoll({ state: "checking_health", version: "0.4.0", selectedVersion: "0.4.0", commit: null }))).toBe(false);
    expect(restartIsUnderWay(runtimePoll({ state: "available" }))).toBe(false);
  });

  it("says nothing about an older server that sends no runtime", () => {
    expect(observePoll({})).toBe(false);
    expect(updateView().state).toBeNull();
  });
});

describe("What's new", () => {
  const many = ["0.4.0", "0.3.4", "0.3.3", "0.3.2", "0.3.1"].map((version, at) => release(version, `2026-12-0${9 - at}`, [["CLI", `Title of ${version}`, `Sentence of ${version}.`]]));

  it("lists the releases newest first, three whole and the rest by title only", () => {
    const status = updateStatus({ releases: many });
    const markup = draw(<WhatsNewStep status={status} readOnly={false} />);
    expect([...markup.matchAll(/data-release="([^"]+)"/g)].map((match) => match[1])).toEqual(["0.4.0", "0.3.4", "0.3.3"]);
    expect([...markup.matchAll(/data-earlier-release="([^"]+)"/g)].map((match) => match[1])).toEqual(["0.3.2", "0.3.1"]);
    expect(words(markup)).toContain("2 earlier releases");
    expect(markup).toContain("Title of 0.3.1");
    expect(markup).not.toContain("Sentence of 0.3.1");
    expect(whatsNewLine(status, false)).toBe("You have v0.3.0. 5 releases are waiting, up to v0.4.0.");
    expect(whatsNewLine(updateStatus(), false)).toBe("You have v0.3.0. 2 releases are waiting, v0.3.1 and v0.4.0.");
  });

  it("draws the registry's text as text, at most five highlights a release", () => {
    const hostile = release("0.4.0", "2026-12-09", Array.from({ length: 8 }, () => ["CLI", "<img src=x onerror=alert(1)>", "[click](javascript:alert(1)) **bold**"] as [string, string, string]));
    const markup = draw(<WhatsNewStep status={updateStatus({ releases: [hostile] })} readOnly={false} />);
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<strong>bold");
    expect(markup).not.toContain("<a ");
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup.match(/data-highlight=""/g)).toHaveLength(5);
  });

  it("links a highlight only through a site-relative docs path on the server's docs site", () => {
    expect(tag(draw(<WhatsNewStep status={updateStatus()} readOnly={false} />), "data-highlight-docs")).toContain('href="https://docs.example/staple/docs/plan"');
    const site = "https://docs.example/staple";
    for (const path of ["//evil.example/x", "https://evil.example", "/../../x", "javascript:alert(1)", "/a\\b", "/a b", ""]) expect(docsHref(site, path)).toBeNull();
    expect(docsHref("http://docs.example", "/docs")).toBeNull();
    expect(docsHref(undefined, "/docs")).toBeNull();
  });

  it("says what installing does on this computer", () => {
    const said = words(draw(<WhatsNewStep status={updateStatus()} readOnly={false} />));
    expect(said).toContain("Upgrades 3 workspaces to schema 31. A snapshot of each is kept.");
    expect(said).toContain("Updates the agent skill in Claude Code.");
    expect(said).toContain("Keeps your edits in Codex unless you choose otherwise.");
    expect(said).toContain("Open agent sessions stay on v0.3.0 until they restart.");
    expect(said).toContain("2 Autopilot runs are live. The install waits for them to finish.");
    const keys = (over: Partial<UpdateStatus>) => impactLines(updateStatus(over)).map((line) => line.key);
    expect(keys({ preflightSummary: { ...preflight, workers: [{ repositoryId: "r", protocol: 5, workerProtocolMin: 6, missing: [] }] } })).toContain("worker");
    expect(keys({ running: { version: "0.4.0-nightly.20261201.1", channel: "nightly" } })).toContain("channel");
    // Runs only hold an update back when a schema rises.
    const flat = impactLines(updateStatus({ preflightSummary: { ...preflight, schemaRises: false, databases: [] } })).find((line) => line.key === "runs");
    expect(flat?.rest).toBe(" They keep going.");
  });

  it("is read only after the update, from the notes the installed version came with", () => {
    const markup = draw(<WhatsNewStep status={updateStatus({ available: false, releases: [], installedReleases: RELEASES })} readOnly />);
    expect(markup).toContain('data-release="0.4.0"');
    expect(markup).not.toContain("data-update-impact");
  });

  it("renders structured nightly highlights identically to stable releases without the empty fallback", () => {
    const nightlyLatest = release("0.7.0-nightly.20261224.0", "2026-12-24", [
      ["Updates", "Nightly release highlights", "Show plain-English highlights for every nightly build."],
      ["CLI", "Faster queue checks", "Keep pickup checks quick on large workspaces."],
    ]);
    const nightlyPrev = release("0.7.0-nightly.20261223.0", "2026-12-23", [
      ["Web UI", "Clearer release summaries", "Display highlights by area in What's new."],
    ]);

    // Switching from stable to nightly shows all newer nightly highlights.
    const fromStable = updateStatus({
      running: { version: "0.6.0", channel: "stable" },
      latest: { version: nightlyLatest.version, channel: "nightly", dist: { unpackedSize: 4_800_000 } },
      releases: [nightlyLatest, nightlyPrev],
    });
    const stableMarkup = draw(<WhatsNewStep status={fromStable} readOnly={false} />);
    expect([...stableMarkup.matchAll(/data-release="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "0.7.0-nightly.20261224.0",
      "0.7.0-nightly.20261223.0",
    ]);
    const stableWords = words(stableMarkup);
    expect(stableWords).toContain("v0.7.0-nightly.20261224.0 Latest");
    expect(stableWords).toContain("Nightly release highlights");
    expect(stableWords).toContain("Show plain-English highlights for every nightly build.");
    expect(stableWords).toContain("Clearer release summaries");
    expect(stableWords).not.toContain("came without release highlights");

    // Updating nightly to nightly shows only the newer nightly highlights.
    const fromNightly = updateStatus({
      running: { version: nightlyPrev.version, channel: "nightly" },
      latest: { version: nightlyLatest.version, channel: "nightly", dist: { unpackedSize: 4_800_000 } },
      releases: [nightlyLatest],
    });
    const nightlyMarkup = draw(<WhatsNewStep status={fromNightly} readOnly={false} />);
    expect([...nightlyMarkup.matchAll(/data-release="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "0.7.0-nightly.20261224.0",
    ]);
    expect(words(nightlyMarkup)).toContain("Nightly release highlights");
    expect(words(nightlyMarkup)).not.toContain("came without release highlights");
  });
});

describe("an install that cannot update itself", () => {
  const status = updateStatus({ state: "unmanaged", installMode: "npx", canSelfUpdate: false, manualCommand: "npx -y staple-cli@latest install --yes", preflightSummary: null });

  it("has no step to open, whatever is newer, so Update Staple… goes to Settings", () => {
    expect(status.available).toBe(true);
    expect(stepFor(updateViewOf({ status }))).toBeNull();
    // The poll can move the state before the status is read again.
    expect(stepFor(updateViewOf({ status, state: "available" }))).toBeNull();
    expect(stepFor(updateViewOf())).toBe("whats-new");
  });

  it("still reads what the newer releases brought, without what installing would do here", () => {
    const markup = draw(<WhatsNewStep status={status} readOnly />);
    expect([...markup.matchAll(/data-release="([^"]+)"/g)].map((match) => match[1])).toEqual(["0.4.0", "0.3.1"]);
    expect(words(markup)).toContain("v0.4.0 Latest");
    expect(markup).not.toContain("data-update-impact");
    expect(whatsNewLine(status, true)).toBe("You have v0.3.0. 2 releases are waiting, v0.3.1 and v0.4.0.");
  });
});

describe("Review", () => {
  const ready = (over = {}, state: Partial<Extract<ReviewState, { kind: "ready" }>> = {}): ReviewState => ({ kind: "ready", plan: updatePlan(over), ticket: TICKET, ...state });
  const step = (review: ReviewState, over: { replace?: string[]; downloaded?: boolean } = {}) =>
    draw(<ReviewStep review={review} replace={new Set(over.replace)} downloaded={over.downloaded ?? false} address="127.0.0.1:4440" onReplace={noop} onDiff={noop} />);

  it("names the checks, each skill's outcome, the workspaces and what is running", () => {
    const markup = step(ready());
    expect([...markup.matchAll(/data-verification="([^"]+)"/g)].map((match) => match[1])).toEqual(["sha512", "npm signature", "SLSA provenance"]);
    const said = words(markup);
    expect(said).toMatch(/Claude Code .*Managed Will update to v0\.4\.0\./);
    expect(said).toMatch(/Codex .*Modified Kept\. You changed it/);
    expect(said).toMatch(/Shared agents .*Linked elsewhere Untouched\./);
    expect(said).toContain("Schema 30 → 31 3 workspaces Rehearsed on a copy of each first. A snapshot of each is kept.");
    expect(said).toContain("Staple server 127.0.0.1:4440 Restarts on the same port. This page reloads by itself.");
    expect(said).toContain("APP-412 in staple and EXA-98 in exercises-api Install waits");
    // Home folders read as a person writes them.
    expect(said).toContain("~/.codex/skills/staple");
  });

  it("offers the choice and the diff for a changed skill only, starting on Keep mine", () => {
    const markup = step(ready());
    expect(markup.match(/data-segmented="skill-choice"/g)).toHaveLength(1);
    expect(markup.match(/data-skill-diff-open/g)).toHaveLength(1);
    expect(tag(markup, 'data-option="keep"')).toContain('aria-checked="true"');
    const replaced = step(ready(), { replace: ["/Users/vp/.codex/skills/staple"] });
    expect(tag(replaced, 'data-option="replace"')).toContain('aria-checked="true"');
    expect(words(replaced)).toContain("Your copy is kept beside it as a backup.");
  });

  it("puts what blocks it first, in the page's own words", () => {
    const markup = step(ready({ blockers: ["Node >=24 required, running v22.11.0", "Schema downgrade for hub is unsafe."] }));
    expect(markup.indexOf("data-update-blockers")).toBeLessThan(markup.indexOf("data-verification"));
    expect(words(markup)).toContain("Node >=24 required, running v22.11.0.".replace(">", "&gt;"));
    expect(words(markup)).not.toMatch(/\bhub\b/);
  });

  it("says when it is already downloaded, and when it was made again", () => {
    expect(words(step(ready(), { downloaded: true }))).toContain("Downloaded and verified; nothing is installed until you choose Restart to update.");
    expect(step(ready({}, { remade: true }))).toContain("data-update-remade");
  });

  it("replaces the server's Worker warnings with one sentence, and keeps the others", () => {
    const workers = [{ repositoryId: "repo-1", protocol: 6, workerProtocolMin: 6, missing: ["fleet"] }];
    const said = words(step(ready({ workers, warnings: ["repo-1 sync service capabilities missing or unconfirmed: fleet", "Workspace unavailable: old"] })));
    expect(said).toContain("Ask the operator if it needs an update.");
    expect(said).toContain("Workspace unavailable: old.");
    expect(said).not.toMatch(/fleet/i);
  });

  it("says beside the buttons what starting means here", () => {
    expect(reviewFootnote(updatePlan(), "Update now")).toBe("2 runs are live. Update now downloads and checks everything, then installs when both finish. Nothing is interrupted.");
    expect(reviewFootnote(updatePlan({ liveRuns: [] }), "Update now")).toMatch(/^Until the switch you can cancel/);
  });
});

describe("Progress", () => {
  const step = (view: UpdateView, watching = false) => draw(<ProgressStep view={view} now={NOW} watching={watching} address="127.0.0.1:4440" />);

  it("shows the seven phases in order, with the current one's own detail beside them", () => {
    const markup = step(updateViewOf({ state: "preparing", progress: job(), jobStartedAt: NOW - 38_000 }), true);
    expect([...markup.matchAll(/data-phase="([a-z]+)" data-phase-status="([a-z_]+)"/g)].map((match) => match.slice(1).join(" "))).toEqual([
      "download done", "verify done", "stage done", "rehearse current", "switch pending", "skills pending", "restart pending",
    ]);
    expect(PHASES.map((phase) => phase.label)).toEqual(["Download", "Verify", "Stage", "Rehearse migrations", "Switch runtime", "Update skills", "Restart and check health"]);
    expect(markup).toContain('data-phase-detail="rehearse"');
    expect(words(markup)).toContain("Step 4 of 7 · 38 s");
    expect(words(markup)).toContain("Started from another window.");
  });

  it("can be cancelled until the switch, and not after", () => {
    for (const phase of ["preflight", "download", "verify", "stage", "rehearse"] as const) expect(canCancel({ phase, state: "running" })).toBe(true);
    for (const phase of ["switch", "skills", "restart"] as const) expect(canCancel({ phase, state: "running" })).toBe(false);
    expect(canCancel({ phase: "rehearse", state: "waiting" })).toBe(true);
    expect(canCancel({ phase: "rehearse", state: "failed" })).toBe(false);
  });

  it("waits at the switch, naming what it waits on", () => {
    const progress = job({ state: "waiting", waitingOnRuns: preflight.liveRuns });
    expect(phaseStatus(progress, 4)).toBe("done");
    expect(phaseStatus(progress, 5)).toBe("current");
    expect(words(step(updateViewOf({ state: "waiting", progress })))).toContain("After 2 live runs finish");
  });

  it("explains a failure before the switch: nothing changed, where it stopped, the error to copy", () => {
    const view = updateViewOf({ state: "failed", progress: job({ phase: "verify", state: "failed", error: "Invalid npm registry ECDSA signature." }) });
    expect(progressTitle(progressKind(view), view)).toEqual({ title: "The update did not install", line: "Nothing changed. This computer is still on v0.3.0." });
    const markup = step(view);
    expect(markup).toContain('data-phase="verify" data-phase-status="failed"');
    expect(markup).toContain('data-phase="stage" data-phase-status="not_run"');
    expect(words(markup)).toContain("Copy details");
    expect(failureDetails(view)).toBe("Staple v0.3.0 to v0.4.0\nStopped at: Verify\nInvalid npm registry ECDSA signature.");
  });

  it("does not claim nothing changed when it stopped after the switch", () => {
    const view = updateViewOf({ state: "failed", progress: job({ phase: "restart", state: "failed", error: "x" }) });
    expect(progressTitle(progressKind(view), view).line).toBe("The new version was already selected when it stopped.");
    expect(words(step(view))).toContain("staple install status");
  });

  it("shows a refusal before the first step as nothing run", () => {
    const markup = step(updateViewOf({ state: "failed", progress: job({ phase: "preflight", state: "failed", error: "x" }) }));
    expect(markup.match(/data-phase-status="not_run"/g)).toHaveLength(7);
  });
});

describe("a skill's diff", () => {
  const same = (text: string, at: number) => ({ kind: "same" as const, oldNo: at, newNo: at, text });
  it("sets a removed line beside the one that replaced it, and folds long unchanged stretches", () => {
    const rows = diffRows([...Array.from({ length: 10 }, (_, at) => same(`l${at}`, at + 1)), { kind: "remove", oldNo: 11, newNo: null, text: "mine" }, { kind: "add", oldNo: null, newNo: 11, text: "theirs" }, { kind: "add", oldNo: null, newNo: 12, text: "more" }]);
    expect(rows[0]).toEqual({ kind: "gap", hidden: 7 });
    expect(rows.slice(1, 4).every((row) => row.kind === "pair")).toBe(true);
    expect(rows[4]).toMatchObject({ left: { text: "mine" }, right: { text: "theirs" } });
    expect(rows[5]).toMatchObject({ left: null, right: { text: "more" } });
  });
});

describe("the Updating overlay", () => {
  const restarting = (over: Partial<UpdateView> = {}) =>
    updateViewOf({ state: "restarting", runtime: runtimePoll({ state: "restarting", selectedVersion: "0.4.0" }), restart: { targetVersion: "0.4.0", fromVersion: "0.3.0", since: NOW }, ...over });

  it("says calmly what happens, with no button, and is not Reconnecting", () => {
    const markup = draw(<UpdatingOverlayView view={restarting()} address="127.0.0.1:4440" elapsedMs={12_000} />);
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("<summary");
    const said = words(markup);
    expect(said).toContain("Updating to v0.4.0");
    expect(said).toContain("Runtime switched to v0.4.0 Starting the server on 127.0.0.1:4440 Health check");
    expect(said).toContain("Usually under 30 seconds · 12 s so far");
  });

  it("adds what to do once it takes longer than usual", () => {
    const said = words(draw(<UpdatingOverlayView view={restarting()} address="x" elapsedMs={SLOW_AFTER_MS} />));
    expect(said).toContain("Taking longer than usual");
    expect(said).toContain("Show details");
    expect(said).toContain("staple install status");
  });

  it("says it is going back, and why only when something failed", () => {
    const back = { targetVersion: "0.3.0", fromVersion: "0.4.0", since: NOW };
    expect(words(draw(<UpdatingOverlayView view={restarting({ restart: back, progress: job() })} address="x" elapsedMs={0} />))).toMatch(/Going back to v0\.3\.0 The new version did not pass/);
    expect(words(draw(<UpdatingOverlayView view={restarting({ restart: back, progress: job({ targetVersion: "0.3.0" }) })} address="x" elapsedMs={0} />))).toMatch(/Going back to v0\.3\.0 Staple is restarting/);
    // A prerelease precedes its final release: moving from 0.5.0-nightly.* to 0.5.0 is an update, not going back.
    expect(isOlder("0.5.0-nightly.20261223.0", "0.5.0")).toBe(true);
    expect(isOlder("0.5.0", "0.5.0-nightly.20261223.0")).toBe(false);
    expect(isOlder("0.5.0-nightly.20261223.9", "0.5.0-nightly.20261223.10")).toBe(true);
    const promote = { targetVersion: "0.5.0", fromVersion: "0.5.0-nightly.20261223.0", since: NOW };
    expect(words(draw(<UpdatingOverlayView view={restarting({ restart: promote })} address="x" elapsedMs={0} />))).toContain("Updating to v0.5.0");
  });

  it("covers an inert shell, and the rail stays quiet about the connection", async () => {
    const markup = inState({ ...restarting() }, <AppShell><div /></AppShell>);
    expect(tag(markup, "data-shell=")).toContain('inert=""');
    expect(markup).toContain("data-updating-overlay");
    const live = inState({ state: "available" }, <AppShell><div /></AppShell>);
    expect(tag(live, "data-shell=")).not.toContain("inert");
    expect(live).not.toContain("data-updating-overlay");
  });
});

describe("the recovery strip", () => {
  const strip = (migratedWorkspaces: string[]) => draw(<RecoveryStripView rollback={{ ...rollback, migratedWorkspaces }} onRetry={noop} onDetails={noop} onDismiss={noop} />);

  it("says whether a workspace moved, and that going back does not undo it", () => {
    expect(words(strip([]))).toContain("The new server failed its health check. No workspace was changed.");
    const moved = words(strip(["exercises-api"]));
    expect(moved).toContain("Update to v0.4.0 was rolled back. This computer is on v0.3.0 again.");
    expect(moved).toContain("Database migrations are not undone: exercises-api is on the newer schema and stays closed on v0.3.0");
    expect(rollbackText({ ...rollback, migratedWorkspaces: ["a", "b"] }).detail).toContain("a and b are on the newer schema");
    for (const word of ["Retry update", "Details"]) expect(moved).toContain(word);
  });

  it("stands between the top bar and the toolbar, and only for a rollback", () => {
    const status = updateStatus({ state: "rolled_back", lastRollback: rollback });
    const markup = inState({ state: "rolled_back", status }, <AppShell><div /></AppShell>);
    expect(markup.indexOf("data-top-bar=")).toBeLessThan(markup.indexOf("data-update-recovery="));
    expect(markup.indexOf("data-update-recovery=")).toBeLessThan(markup.indexOf("<main"));
    expect(inState({ state: "failed", status }, <RecoveryStrip />)).toBe("");
  });
});

describe("the notice", () => {
  it("is shown once per release, and once more after a reminder", () => {
    expect(firstSightingDue(updateStatus(), NOW)).toBe(true);
    expect(firstSightingDue(updateStatus({ dismissedNoticeVersion: "0.4.0" }), NOW)).toBe(false);
    expect(firstSightingDue(updateStatus({ dismissedNoticeVersion: "0.3.1" }), NOW)).toBe(true);
    const later = new Date(NOW + 1000).toISOString();
    expect(firstSightingDue(updateStatus({ dismissedNoticeVersion: "0.4.0", snoozedUntil: later }), NOW)).toBe(false);
    expect(firstSightingDue(updateStatus({ dismissedNoticeVersion: "0.4.0", snoozedUntil: later }), NOW + 1000)).toBe(true);
  });

  it("names the version and the two leading highlights", () => {
    const notice = noticeFor(updateViewOf(), NOW)!;
    expect(notice).toMatchObject({ heading: "Staple v0.4.0 is available", line: "Runs resume after a restart. Horizons on a timeline. 4 more changes." });
    expect(draw(<UpdateNoticeCard notice={notice} onOpen={noop} onDismiss={noop} />)).toContain("var(--status-task-in_progress)");
  });

  it("confirms a finished update with what it did, and who started it", () => {
    const status = updateStatus({
      state: "updated", running: { version: "0.4.0", channel: "stable", workspaceSchema: 31 },
      history: [{ id: "h", at: "x", trigger: "policy", fromVersion: "0.3.0", toVersion: "0.4.0", durationMs: 1, outcome: "installed", migratedWorkspaces: ["a", "b", "c"], skillsUpdated: ["/Users/vp/.claude/skills/staple"] }],
    });
    const notice = noticeFor(updateViewOf({ state: "updated", status }), NOW)!;
    expect(notice.heading).toBe("Updated to v0.4.0");
    expect(notice.line).toBe("Your update policy started this. 3 workspaces upgraded to schema 31. The agent skill in Claude Code is current. Restart open agent sessions to load it.");
    expect(draw(<UpdateNoticeCard notice={notice} onOpen={noop} onDismiss={noop} />)).toContain("var(--plain-ok-fg)");
  });

  it("says when nobody pressed anything", () => {
    const status = updateStatus({
      state: "updated", running: { version: "0.4.0", channel: "stable" },
      history: [{ id: "h", at: "x", trigger: "auto", fromVersion: "0.3.0", toVersion: "0.4.0", durationMs: 1, outcome: "installed", migratedWorkspaces: [], skillsUpdated: [] }],
    });
    expect(noticeFor(updateViewOf({ state: "updated", status }), NOW)!.line).toBe("Staple installed it while this computer was idle. Restart open agent sessions to load it.");
  });

  it("says nothing in any other state", () => {
    for (const state of ["current", "skipped", "downloading", "failed"] as UpdateState[]) expect(noticeFor(updateViewOf({ state }), NOW)).toBeNull();
  });
});

describe("the phone", () => {
  const tabs = (moreMarked: boolean) => draw(<ViewTabs view="tree" waiting={0} live={0} liveTone={null} moreOpen={false} moreMarked={moreMarked} onSelect={noop} onMore={noop} />);

  it("dots More while a row inside it is marked, and says so", () => {
    expect(tabs(false)).not.toContain("data-more-mark");
    expect(tabs(true)).toContain("data-more-mark");
    expect(tag(tabs(true), 'data-view-tab="more"')).toContain('aria-label="More, something needs a look"');
  });

  it("lists the update first under This computer, and nothing when there is none", () => {
    const body = <MoreSheetBody onChoose={noop} onClose={noop} onCloseThen={noop} />;
    const markup = inState({ state: "available" }, body);
    const machine = markup.slice(markup.indexOf('data-more-section="machine"'));
    expect(machine).toMatch(/<ul[^>]*><li><button[^>]*data-more-update="raised"/);
    expect(inState({ state: "current" }, body)).not.toContain("data-more-update");
  });
});

describe("the palette", () => {
  it("offers the check, the notes and the update from anywhere", () => {
    const commands = buildCommands({ selection: null, view: "tree", ws: "", assignee: "", workspaces: [], hub: true });
    expect(commands.filter((command) => command.action.type === "update").map((command) => command.label)).toEqual(["Check for updates", "What's new", "Update Staple…"]);
    expect(commands.map((command) => command.label)).toEqual(expect.arrayContaining(["Settings: Updates", "Settings: Your computers"]));
  });
});

describe("words", () => {
  it("compares versions and shortens home paths", () => {
    expect(isOlder("0.3.0", "0.10.0")).toBe(true);
    expect(isOlder("0.4.0", "0.4.0")).toBe(false);
    expect(isOlder("0.4.0-nightly.20261201.1", "0.4.0-nightly.20261202.1")).toBe(true);
    expect(homePath("/home/vp/.claude/skills")).toBe("~/.claude/skills");
    expect(homePath("C:\\Users\\vp\\.codex")).toBe("~\\.codex");
    expect(homePath("/opt/skills")).toBe("/opt/skills");
  });

  /** The copy in the sources themselves, comments aside: no em dash, and never the two names the pages do not use. */
  it("never says hub or fleet, and has no em dash", () => {
    const here = fileURLToPath(new URL(".", import.meta.url));
    const settings = join(here, "../../settings");
    const files = [
      ...readdirSync(here).filter((name) => /^[A-Zp][A-Za-z]*\.tsx$/.test(name)).map((name) => join(here, name)),
      ...["UpdatesSection.tsx", "updates-settings.ts", "ComputersSection.tsx", "computers-settings.ts"].map((name) => join(settings, name)),
      join(here, "../../lib/update-text.ts"),
    ];
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(source, file).not.toContain("—");
      expect(source, file).not.toContain("dangerouslySetInnerHTML");
      // Left over: the server's own keys and the word being replaced.
      const said = source.replace(/followHub|worker_lacks_fleet|kind === "hub"|for hub\\b/g, "");
      expect(said, file).not.toMatch(/\b(hub|fleet)\b/i);
    }
  });
});

// ---------------------------------------------------------------- in a browser

const reason = browserSkipReason("updates-ui");

describe.skipIf(reason !== "")("in a browser", () => {
  let surfaces: Surfaces;
  beforeAll(async () => {
    surfaces = await startSurfaces();
  }, 60_000);
  afterAll(() => surfaces?.close());

  const answers = (over: Answers = {}): Answers => ({
    "GET /api/update": { body: updateStatus({ dismissedNoticeVersion: "0.4.0" }) },
    "POST /api/update/preview": { body: { plan: updatePlan(), ticket: TICKET } },
    "POST /api/update/apply": { status: 202, body: { started: true, jobId: "job-1", targetVersion: "0.4.0" } },
    "GET /api/update/progress": { body: job() },
    ...over,
  });

  it("ships no address of the registry or the docs: the server says where both are", () => {
    const assets = fileURLToPath(new URL("../../../dist/assets/", import.meta.url));
    const scripts = readdirSync(assets).filter((name) => name.endsWith(".js"));
    expect(scripts.length).toBeGreaterThan(0);
    for (const name of scripts) expect(readFileSync(join(assets, name), "utf8"), name).not.toMatch(/https?:\/\/(registry\.npmjs|[\w.-]*github\.io)/);
  });

  it("goes from the row through the review to the ticket, and never sends a version", async () => {
    await surfaces.onSurface({ surface: "shell", answers: answers() }, async (page, sent) => {
      await page.click("[data-nav-update]");
      const dialog = page.locator("[data-update-dialog]");
      await dialog.waitFor();
      // The heading takes the focus, not a button that acts.
      await page.waitForFunction(() => document.activeElement?.hasAttribute("data-update-heading"));
      const review = (await page.locator("[data-update-review]").boundingBox())!;
      const top = (await dialog.boundingBox())!.y;
      expect(await sent("POST /api/update/preview")).toHaveLength(0);
      await page.click("[data-update-review]");
      await page.locator('[data-option="replace"]').click();
      const now = page.locator("[data-update-now]");
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("[data-update-now]")?.disabled);
      // The top edge stands still and the primary button does not wait under the same press.
      expect((await dialog.boundingBox())!.y).toBe(top);
      expect(Math.abs((await now.boundingBox())!.y - review.y)).toBeGreaterThan(review.height);
      expect(await sent("POST /api/update/apply")).toHaveLength(0);
      await now.click();
      await page.locator('[data-update-step="progress"]').waitFor();
      const [apply] = await sent("POST /api/update/apply");
      expect(apply!.body).toEqual({ ticket: TICKET, when: "now", skillChoices: { replaceModified: ["/Users/vp/.codex/skills/staple"] } });
      expect(JSON.stringify(apply!.body)).not.toContain("0.4.0");
      expect((await sent()).every((request) => request.token)).toBe(true);
    });
  }, 30_000);

  it("only tells on an unmanaged install: What's new ends in Done, and the update opens Settings", async () => {
    const unmanaged = { "GET /api/update": { body: updateStatus({ state: "unmanaged", installMode: "npx", canSelfUpdate: false, manualCommand: "npx", preflightSummary: null }) } };
    await surfaces.onSurface({ surface: "shell", answers: answers(unmanaged), context: PHONE }, async (page, sent) => {
      // Nothing is on screen to press: wait for the mounts' effects, which is when the status is asked for.
      await page.waitForFunction(() => window.requests.length > 0);
      await page.evaluate(() => window.dispatchEvent(new CustomEvent("staple:open-update", { detail: "whats-new" })));
      const dialog = page.locator('[data-update-dialog="whats-new"]');
      await dialog.waitFor();
      expect(await dialog.locator("[data-release]").count()).toBe(2);
      for (const hook of ["skip", "remind", "review", "host", "impact"]) expect(await dialog.locator(`[data-update-${hook}]`).count(), hook).toBe(0);
      expect(await dialog.locator("[data-update-actions] button").allInnerTexts()).toEqual(["Update settings", "Done"]);
      await dialog.getByRole("button", { name: "Done" }).click();
      await dialog.waitFor({ state: "detached" });
      const section = await page.evaluate(() => new Promise((resolve) => {
        window.addEventListener("staple:open-settings", (event) => resolve((event as CustomEvent<{ section?: string }>).detail.section), { once: true });
        window.dispatchEvent(new CustomEvent("staple:open-update"));
      }));
      expect(section).toBe("updates");
      expect(await page.locator("[data-update-dialog]").count()).toBe(0);
      expect(await sent("POST")).toHaveLength(0);
    });
  }, 30_000);

  it("goes from What's new and from Review straight to Settings, Updates, on a desk and on a phone", async () => {
    for (const context of [DESK, PHONE]) {
      await surfaces.onSurface({ surface: "shell", answers: answers(), context }, async (page, sent) => {
        await page.evaluate(() => {
          const asked: unknown[] = [];
          Object.assign(window, { asked });
          window.addEventListener("staple:open-settings", (event) => asked.push((event as CustomEvent).detail));
        });
        const asked = () => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked);
        const link = page.locator("[data-update-settings]");
        await page.click("[data-nav-update]");
        const shown = (await link.boundingBox())!;
        expect(await link.innerText()).toBe("Update settings");
        // On screen without scrolling, clear of the answers, and a finger wide.
        expect(shown.y + shown.height).toBeLessThanOrEqual(context.viewport!.height);
        for (const hook of ["skip", "remind", "review"]) {
          const other = (await page.locator(`[data-update-${hook}]`).boundingBox())!;
          expect(shown.x + shown.width <= other.x || shown.y + shown.height <= other.y || other.y + other.height <= shown.y, hook).toBe(true);
        }
        // Two tidy rows on a phone, not one for each button.
        if (context === PHONE) expect((await page.locator("[data-update-actions]").boundingBox())!.height).toBeLessThan(110);
        if (context === PHONE) expect(await link.evaluate((node) => Number.parseFloat(getComputedStyle(node, "::before").height))).toBeGreaterThanOrEqual(44);
        await link.click();
        await page.locator("[data-update-dialog]").waitFor({ state: "detached" });
        expect(await asked()).toEqual([{ section: "updates" }]);
        await page.click("[data-nav-update]");
        await page.click("[data-update-review]");
        await page.locator('[data-update-dialog="review"] [data-update-settings]').click();
        await page.locator("[data-update-dialog]").waitFor({ state: "detached" });
        expect(await asked()).toEqual([{ section: "updates" }, { section: "updates" }]);
        // Leaving for Settings is not an answer to the update.
        expect((await sent("POST")).map((request) => request.path)).toEqual(["/api/update/preview"]);
      });
    }
  }, 60_000);

  it("reviews again when the plan moved, and starts nothing until that one is read", async () => {
    const conflict = { status: 409, body: { code: "conflict", message: "The update plan changed. Preview again." } };
    await surfaces.onSurface({ surface: "shell", answers: answers({ "POST /api/update/apply": conflict }) }, async (page, sent) => {
      await page.click("[data-nav-update]");
      await page.click("[data-update-review]");
      await page.click("[data-update-idle]");
      await page.locator("[data-update-remade]").waitFor();
      expect((await sent("apply"))[0]!.body).toMatchObject({ when: "idle" });
      expect(await sent("POST /api/update/preview")).toHaveLength(2);
      expect(await page.locator('[data-update-dialog="review"]').count()).toBe(1);
    });
  }, 30_000);

  it("skips, reminds and cancels through their own routes", async () => {
    await surfaces.onSurface({ surface: "shell", answers: answers() }, async (page, sent) => {
      await page.click("[data-nav-update]");
      await page.click("[data-update-skip]");
      await page.locator("[data-update-dialog]").waitFor({ state: "detached" });
      expect((await sent("skip"))[0]!.body).toEqual({ version: "0.4.0" });
      await page.click("[data-nav-update]");
      await page.click("[data-update-remind]");
      await page.locator("[data-update-dialog]").waitFor({ state: "detached" });
      expect((await sent("snooze"))[0]!.body).toEqual({ hours: 24 });
    });
    const preparing = updateStatus({ state: "preparing", progress: job(), dismissedNoticeVersion: "0.4.0" });
    await surfaces.onSurface({ surface: "shell", answers: answers({ "GET /api/update": { body: preparing } }) }, async (page, sent) => {
      await page.click("[data-nav-update]");
      await page.click("[data-update-cancel]");
      await page.waitForFunction(() => window.requests.some((request) => request.path.endsWith("/cancel")));
      expect(await sent("POST /api/update/cancel")).toHaveLength(1);
    });
  }, 30_000);

  it("asks for consent in a popover, and either answer is sent once", async () => {
    const unasked = { "GET /api/update": { body: updateStatus({ state: "unasked", latest: null, releases: [], available: false }) } };
    await surfaces.onSurface({ surface: "shell", answers: answers(unasked) }, async (page, sent) => {
      await page.click("[data-nav-update]");
      expect((await page.locator('[data-slot="popover-content"]').boundingBox())!.width).toBe(320);
      expect(await sent("POST")).toHaveLength(0);
      await page.click("[data-update-consent-no]");
      await page.locator("[data-update-consent]").waitFor({ state: "detached" });
      expect((await sent("consent")).map((request) => request.body)).toEqual([{ check: false }]);
      expect(await sent("POST /api/update/check")).toHaveLength(0);
    });
    await surfaces.onSurface({ surface: "shell", answers: answers(unasked) }, async (page, sent) => {
      await page.click("[data-nav-update]");
      await page.click("[data-update-consent-yes]");
      await page.waitForFunction(() => window.requests.some((request) => request.path.endsWith("/check")));
      expect((await sent("consent")).map((request) => request.body)).toEqual([{ check: true }]);
    });
  }, 30_000);

  it("shows a release once: the notice opens What's new and is put away for good", async () => {
    await surfaces.onSurface({ surface: "shell", answers: answers({ "GET /api/update": { body: updateStatus() } }) }, async (page, sent) => {
      await page.locator("[data-update-notice]").waitFor();
      expect(await page.locator("[data-update-dialog]").count()).toBe(0);
      await page.click("[data-update-notice-open]");
      await page.locator('[data-update-dialog="whats-new"]').waitFor();
      expect(await page.locator("[data-update-notice]").count()).toBe(0);
      await page.waitForFunction(() => window.requests.some((request) => request.path.endsWith("/dismiss-notice")));
      expect((await sent("dismiss-notice")).map((request) => request.body)).toEqual([{ version: "0.4.0" }]);
    });
  }, 30_000);

  it("covers everything when the server says it is restarting: inert, focused, and any dialog gone", async () => {
    await surfaces.onSurface({ surface: "shell", answers: answers() }, async (page) => {
      await page.click("[data-nav-update]");
      await page.locator("[data-update-dialog]").waitFor();
      await page.evaluate((runtime) => {
        window.poll({ runtime: { ...runtime, state: "available", restartAnnounced: null } });
        window.poll({ runtime });
      }, runtimePoll({ state: "restarting", selectedVersion: "0.4.0", restartAnnounced: { targetVersion: "0.4.0", targetCommit: null, startedAt: "x" } }));
      await page.locator("[data-updating-overlay]").waitFor();
      await page.locator("[data-update-dialog]").waitFor({ state: "detached" });
      expect(await page.locator("[data-shell]").evaluate((node) => (node as HTMLElement).inert)).toBe(true);
      await page.waitForFunction(() => document.activeElement?.closest("[data-updating-overlay]") !== null);
      // The same build answers again: the page is given back.
      await page.evaluate((runtime) => window.poll({ runtime }), runtimePoll());
      await page.locator("[data-updating-overlay]").waitFor({ state: "detached" });
      expect(await page.locator("[data-shell]").evaluate((node) => (node as HTMLElement).inert)).toBe(false);
    });
  }, 30_000);

  it("restarts onto a runtime selected elsewhere, but only from the computer itself", async () => {
    const swapped = answers({ "GET /api/update": { body: updateStatus({ state: "ready", externalSwap: { selected: { version: "0.5.0", commit: NEW_COMMIT, channel: "stable" } } }) }, "POST /api/update/restart": { status: 202, body: { restarting: false } } });
    await surfaces.onSurface({ surface: "shell", answers: swapped }, async (page, sent) => {
      await page.click("[data-nav-update]");
      await page.click("[data-update-restart]");
      await page.getByText("This server cannot restart itself").waitFor();
      expect((await sent("restart"))[0]!.body).toEqual({ targetVersion: "0.5.0", targetCommit: NEW_COMMIT });
    });
    await surfaces.onSurface({ surface: "shell", answers: swapped, remote: true }, async (page) => {
      await page.click("[data-nav-update]");
      await page.getByText("Restart Staple on MacBook Pro to load it.").waitFor();
      expect(await page.locator("[data-update-restart]").count()).toBe(0);
    });
  }, 30_000);

  it("is a full-screen sheet on a phone that names the computer, with desk-size controls and a finger's reach", async () => {
    await surfaces.onSurface({ surface: "shell", answers: answers(), context: PHONE }, async (page) => {
      await page.click("[data-nav-update]");
      const dialog = page.locator("[data-update-dialog]");
      await dialog.waitFor();
      await page.waitForTimeout(250);
      expect(await dialog.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
      expect(await page.locator("[data-update-host]").innerText()).toBe("Installs on MacBook Pro, the computer this page is served from.");
      expect(await page.locator("[data-update-host]").isVisible()).toBe(true);
      for (const hook of ["data-update-review", "data-update-remind", "data-update-skip"]) {
        const size = await page.locator(`[${hook}]`).evaluate((node) => {
          const reach = getComputedStyle(node, "::before");
          return { drawn: node.getBoundingClientRect().height, reach: Number.parseFloat(reach.height) };
        });
        expect(size.drawn, hook).toBe(32);
        expect(size.reach, hook).toBeGreaterThanOrEqual(44);
      }
      // Nothing is wider than the screen.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      // Both steps pin their buttons to the same place, so the second tap of a double tap starts nothing.
      await page.click("[data-update-review]");
      await page.locator("[data-update-now]").waitFor();
      expect(await page.locator("[data-update-now]").isDisabled()).toBe(true);
    });
    await surfaces.onSurface({ surface: "shell", answers: answers(), context: DESK }, async (page) => {
      await page.click("[data-nav-update]");
      await page.locator("[data-update-dialog]").waitFor();
      expect(await page.locator("[data-update-host]").isVisible()).toBe(false);
    });
  }, 30_000);
});
