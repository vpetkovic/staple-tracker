/// <reference lib="dom" />
/**
 * Where work stands against its sources, in a real browser (I-STA-9, STA-799). A milestone over
 * two workspaces with all four kinds of source (repo paths, release tags, a ticket's outcome and
 * a manual one) shows its behind-source strip, the five-question matrix, Worth knowing, the
 * Contracts that unfold, the Sources strip and its Used-by popover, and the Map's amber and
 * dashed pills. A done ticket at v1.20 reads May be behind while v1.21 is a draft (no Inbox row),
 * then Behind once it is tagged (one grouped Inbox row that unfolds in place). A done ticket
 * behind its source has the 52px strip, the Behind card and no filled Reopen; verifying it with
 * evidence clears Behind without reopening it. A manual source raises its revision by hand. On a
 * phone the strip is one line that opens to five rows.
 */
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { readGitRevision } from "../src/core/source-revisions.js";
import { bumpSource, editSource } from "../src/core/sources.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { at, contract, sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

const skip = browserSkipReason("ui-phase2-coordination");
let sharedBrowser: Browser | undefined;

beforeAll(async () => {
  if (!skip) sharedBrowser = await chromium.launch();
}, 60_000);

afterAll(async () => {
  await sharedBrowser?.close();
});

let env: ReturnType<typeof standingHome>;
let ui: ReturnType<typeof startUiServer> | null = null;
beforeEach(() => {
  env = standingHome();
  updateConfig(env.home, { labs: { unifiedWorkflow: true } });
});
afterEach(() => {
  ui?.close();
  ui = null;
  env.close();
});

async function seed() {
  const vocab = env.repository("fds");
  vocab.commit("schemas/equipment.json", "v1", at(-20));
  const release = env.repository("release");
  const v120 = release.commit("models/index.ts", "v1.20", at(-30));
  release.git(["tag", "v1.20"]);
  env.map(vocab.name, vocab.dir);
  env.map(release.name, release.dir);
  const fds = env.workspace("fds");
  const api = env.workspace("exercises");

  // Four sources, one of each kind.
  const producer = fds.createIssue({ title: "RFC: equipment vocabulary for v1.21" });
  const paths = { name: "FDS equipment vocabulary", kind: "paths" as const, repository: vocab.name, paths: ["schemas"] };
  editSource(fds, producer.id, { action: "agree", definition: paths }, "vp");
  const releases = fds.createIssue({ title: "Tag and publish FDS v1.21" });
  editSource(fds, releases.id, { action: "agree", definition: { name: "FDS release", kind: "tags", repository: release.name, pattern: "v*", nextRelease: "v1.21" } }, "vp");
  const openapi = api.createIssue({ title: "OpenAPI: expose equipment attachments" });
  editSource(api, openapi.id, { action: "agree", definition: { name: "OpenAPI /exercises", kind: "outcome" } }, "vp");
  const notes = fds.createIssue({ title: "Equipment naming notes" });
  editSource(fds, notes.id, { action: "agree", definition: { name: "Naming notes", kind: "manual" } }, "vp");
  bumpSource(fds, notes.id, "First naming pass", "vp");

  // The work that uses them.
  const conformance = api.createIssue({ title: "FDS conformance suite passes for the canonical library" });
  const models = api.createIssue({ title: "@vitness/fds-models is generated and published" });
  const filter = api.createIssue({ title: "Components: EquipmentFilter" });
  const naming = api.createIssue({ title: "Rename equipment labels" });
  contract(api, producer, conformance);
  contract(api, releases, models);
  contract(api, openapi, filter);
  contract(api, notes, naming);
  const r1 = await readGitRevision(paths);
  verify(api, conformance, sourceOf(fds, producer), { commit: r1.commit, digest: r1.digest, number: 1 });
  verify(api, models, sourceOf(fds, releases), { commit: v120, tag: "v1.20" });
  verify(api, naming, sourceOf(fds, notes), { number: 1 });
  api.updateIssue(conformance.id, { status: "done" });
  api.updateIssue(models.id, { status: "done" });

  const goal = api.createIssue({ title: "FDS v1.21 rollout", kind: "milestone", acceptanceCriteria: ["The conformance suite is green at FDS v1.21", "Models published"] });
  const ms = api.milestones();
  for (const ticket of [conformance, models, filter, naming, openapi]) ms.addMember(goal.id, ticket.id, {}, "vp");
  for (const ticket of [producer, releases, notes]) ms.addMember(goal.id, ticket.identifier, {}, "vp");
  ms.editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: conformance.identifier }, "vp");
  ms.markCriterion(goal.id, 1, { verdict: "met", evidence: ["https://ci.example.org/runs/4611"], revisions: [{
    sourceRepositoryId: readStoredRepositoryId(fds.db)!, sourceIssueId: producer.id, sourceIdentifier: producer.identifier,
    commit: r1.commit!, digest: r1.digest!, number: 1, tag: null,
  }] }, "vp");

  // The vocabulary moved to r2; the release has unreleased changes past v1.20.
  vocab.commit("schemas/equipment.json", "v2", at(-5));
  release.commit("models/index.ts", "draft", at(-1));

  ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  await once(ui.server, "listening");
  const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
  const token = ui.token;
  const get = async (path: string) => (await fetch(origin + "/api/" + path, { headers: { "x-staple-token": token } })).json();
  const url = (query: string) => `${origin}/?${query}&token=${token}`;
  return { api, fds, release, producer, releases, openapi, notes, conformance, models, filter, naming, goal, get, url };
}

it.skipIf(Boolean(skip))("shows a milestone that knows its sources, then a draft becoming a release, the drawer and the Inbox", async () => {
  const s = await seed();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 960 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    // ---- The milestone: strip above the tabs, the band, the Sources strip and Used by.
    await page.goto(s.url(`ws=exercises&issue=${s.goal.identifier}&page=full&tab=overview`));
    const strip = page.locator('[data-record-notice="behind-source"]');
    await strip.waitFor();
    expect(await strip.innerText()).toContain("FDS equipment vocabulary moved to r2. 1 ticket is behind it.");
    await page.getByText(`${s.conformance.identifier} at r1 · 1 may be behind`).waitFor();
    const sources = page.locator("[data-milestone-sources] [data-milestone-source]");
    await expect.poll(() => sources.count()).toBe(4);
    const sourcesText = await page.locator("[data-milestone-sources]").innerText();
    for (const name of ["FDS equipment vocabulary", "FDS release", "OpenAPI /exercises", "Naming notes"]) expect(sourcesText).toContain(name);
    expect(await page.locator(`[data-milestone-sources] [data-source-user="${s.conformance.identifier}"]`).getAttribute("data-state")).toBe("behind");
    expect(await page.locator(`[data-milestone-sources] [data-source-user="${s.models.identifier}"]`).getAttribute("data-state")).toBe("may_be_behind");
    expect(await page.locator(`[data-stream-cue="warn"]`).first().innerText()).toMatch(/behind · r1|source · r2 · 1 behind/);
    expect(await page.locator(`[data-stream-cue="hollow"]`).count()).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Used by 1 · 1 behind" }).first().click();
    const popover = page.locator("[data-used-by-popover]");
    await popover.waitFor();
    expect(await popover.locator(`[data-used-by-row="${s.conformance.identifier}"]`).getAttribute("data-state")).toBe("behind");
    expect(await popover.innerText()).toContain("r1 → r2");
    await page.keyboard.press("Escape");
    // The checkpoint judged at r1 is to verify again, and its popover says so.
    const checkpoint = page.locator('[data-milestone-checkpoint="1"]');
    expect(await checkpoint.getAttribute("data-checkpoint-status")).toBe("reverify");
    await checkpoint.locator("button").first().click();
    const cp = page.locator("[data-checkpoint-popover]");
    await cp.waitFor();
    expect(await cp.locator("[data-checkpoint-tag]").innerText()).toBe("To re-verify");
    expect(await cp.innerText()).toContain("Source is at r2");
    await cp.getByRole("button", { name: "Mark verified at r2" }).waitFor();
    await page.keyboard.press("Escape");

    // ---- Readiness: the behind card, Worth knowing, the five dimensions and Contracts.
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Readiness" }).click();
    await page.locator("[data-behind-source-card]").waitFor();
    for (const name of ["Execution", "Dependencies", "Compatibility", "Integration", "Verification"]) {
      await page.locator("[data-readiness-matrix] thead").getByText(name, { exact: true }).waitFor();
    }
    await page.locator('[data-readiness-row="all"]').waitFor();
    // A stream unfolds to its tickets: the one at v1.20 reads May be behind on a hollow ring.
    await page.locator("[data-readiness-matrix] tbody th button").first().click();
    const draftRow = page.locator(`[data-readiness-ticket="${s.models.identifier}"] [data-verdict="May be behind"]`);
    await draftRow.waitFor();
    expect(await draftRow.getAttribute("data-tone")).toBe("hollow");
    expect(await page.locator(`[data-readiness-ticket="${s.conformance.identifier}"] [data-verdict="Behind"]`).getAttribute("data-tone")).toBe("warn");
    const worth = page.locator(`[data-worth-knowing="${s.models.identifier}"]`);
    await worth.waitFor();
    expect(await worth.innerText()).toContain(`FDS release has unreleased changes past v1.20. ${s.models.identifier} may be behind when v1.21 is tagged.`);
    await page.locator(`[data-contract-toggle="fds/${s.producer.id}"]`).click();
    await page.locator(`[data-contract-user="${s.conformance.identifier}"]`).waitFor();
    expect(await page.locator(`[data-contract-tracks="fds/${s.producer.id}"]`).innerText()).toContain("Tracks schemas");
    await page.locator("[data-agree-contract]").waitFor();

    // ---- Map: the amber behind line and the dashed draft pill, and the legend says so.
    await page.locator('[data-record-tabs] [role="tab"]', { hasText: "Map" }).click();
    await page.locator(".react-flow__edge.behind").first().waitFor();
    await page.locator(".react-flow__edge.may-be-behind").first().waitFor();
    const labels = await page.locator(".react-flow__edge-text").allTextContents();
    expect(labels).toContain("r1 → r2");
    expect(labels).toContain("v1.20 → v1.21 draft");
    await page.locator('[data-legend-kind="may-be-behind"]').waitFor();
    await page.locator(".react-flow").getByRole("button", { name: "Used by 1 · 1 behind" }).first().waitFor();

    // ---- The Inbox: one row for the moved vocabulary, none for the draft.
    await page.goto(s.url("ws=exercises&view=inbox"));
    const behindRows = page.locator('[data-attention-kind="behind_source"]');
    await behindRows.first().waitFor();
    expect(await behindRows.count()).toBe(1);
    expect(await behindRows.first().innerText()).toContain("FDS equipment vocabulary moved to r2");
    expect(await page.locator("[data-attention-view]").innerText()).not.toContain("FDS release");

    // ---- v1.21 is tagged: the draft becomes a release, and the done ticket at v1.20 is behind.
    s.release.git(["tag", "v1.21"]);
    await page.goto(s.url("ws=exercises&view=inbox"));
    await expect.poll(() => behindRows.count(), { timeout: 10_000 }).toBe(2);
    const releaseRow = behindRows.filter({ hasText: "FDS release moved to v1.21" });
    await releaseRow.waitFor();
    expect(await releaseRow.getAttribute("aria-expanded")).toBe("false");
    await releaseRow.locator("[data-attention-detail]").click();
    expect(await releaseRow.getAttribute("aria-expanded")).toBe("true");
    const child = releaseRow.locator(`[data-attention-child="${s.models.identifier}"]`);
    await child.waitFor();
    expect(await child.innerText()).toContain("v1.20 → v1.21");
    await child.locator('[data-answer="verify"]').waitFor();
    await child.locator('[data-answer="not_affected"]').waitFor();
    // Left folds it again.
    await releaseRow.focus();
    await page.keyboard.press("ArrowLeft");
    expect(await releaseRow.getAttribute("aria-expanded")).toBe("false");
    await page.keyboard.press("ArrowRight");
    expect(await releaseRow.getAttribute("aria-expanded")).toBe("true");
    // Not affected, in place: the row's ticket leaves once answered.
    await child.locator('[data-answer="not_affected"]').click();
    await child.getByLabel("Reason").fill("Models only read the enum names, which did not change");
    await child.getByRole("button", { name: "Record", exact: true }).click();
    await expect.poll(() => behindRows.filter({ hasText: "FDS release moved to v1.21" }).count(), { timeout: 10_000 }).toBe(0);
    expect((await s.get(`issue?ws=exercises&ref=${s.models.identifier}`)).issue.status).toBe("done");

    // ---- The drawer of a done ticket behind its source.
    await page.goto(s.url(`ws=exercises&issue=${s.conformance.identifier}`));
    const desk = page.locator("[data-readiness-strip-desk]");
    await desk.waitFor();
    expect(Math.round((await desk.boundingBox())!.height)).toBe(52);
    expect(await desk.locator('[data-readiness-cell="compatibility"]').getAttribute("data-tone")).toBe("warn");
    const card = page.locator('[data-notice="behind"]');
    await card.waitFor();
    expect(await card.innerText()).toContain("Nothing was reopened.");
    expect(await page.locator('[data-detail-layout] [data-action="primary"]').count()).toBe(0);
    await page.locator("[data-overflow-menu]").first().click();
    const first = page.getByRole("menuitem").first();
    expect((await first.innerText()).trim()).toBe("Reopen");
    await page.keyboard.press("Escape");
    // Verify at r2 with a CI run: Behind clears to Verified, and the ticket stays done.
    await card.locator('[data-notice-action="verify"]').click();
    await card.getByLabel("CI run").fill("https://ci.example.org/runs/4612");
    await card.getByRole("button", { name: "Record verification" }).click();
    await expect.poll(() => desk.locator('[data-readiness-cell="compatibility"]').getAttribute("data-tone"), { timeout: 10_000 }).toBe("good");
    expect(await desk.locator('[data-readiness-cell="compatibility"]').innerText()).toContain("Current");
    // The source answer is recorded; only the milestone's checkpoint, judged at r1, is still to verify again.
    expect(await desk.locator('[data-readiness-cell="verification"]').innerText()).not.toContain("verified at r1");
    await expect.poll(() => page.locator('[data-notice="behind"]').count()).toBe(0);
    const after = await s.get(`issue?ws=exercises&ref=${s.conformance.identifier}`);
    expect(after.issue.status).toBe("done");
    expect(after.verifications[0]).toMatchObject({ kind: "verify", revision: "r2", evidence: ["https://ci.example.org/runs/4612"] });
    // The Primary is Reopen again once it is current.
    await page.locator('[data-detail-layout] [data-primary="reopen"]').waitFor();

    // ---- A manual source raises its revision by hand, and its history says so.
    await page.goto(s.url(`ws=fds&issue=${s.notes.identifier}`));
    const source = page.locator("[data-source-card]");
    await source.locator("[data-source-now]").getByText("r1", { exact: true }).waitFor();
    await source.locator("[data-raise-revision]").click();
    await source.getByLabel("Raise to r2").fill("Second naming pass: cable and machine");
    await source.getByRole("button", { name: "Raise to r2" }).click();
    await source.locator("[data-source-now]").getByText("r2", { exact: true }).waitFor();
    await page.locator('[data-source-revisions] [data-source-revision="r2"]').waitFor();
    expect(await page.locator("[data-source-revisions]").innerText()).toContain("Second naming pass: cable and machine");
    expect(await source.locator(`[data-source-user="${s.naming.identifier}"]`).getAttribute("data-state")).toBe("behind");

    // ---- Marking an open ticket done while it is behind asks for a reason, and records it.
    await page.goto(s.url(`ws=exercises&issue=${s.naming.identifier}`));
    await page.locator('[data-notice="behind_in_progress"]').waitFor();
    await page.locator("[data-detail-layout] [data-status-menu]").first().click();
    await page.locator('[data-status-choice="done"]').click();
    const confirm = page.locator("[data-close-behind]");
    await confirm.getByText("Mark done while behind its source?").waitFor();
    expect(await confirm.locator("[data-close-behind-confirm]").isDisabled()).toBe(true);
    await confirm.getByLabel("Reason").fill("Labels were renamed against r2 by hand");
    await confirm.locator("[data-close-behind-confirm]").click();
    await expect.poll(async () => (await s.get(`issue?ws=exercises&ref=${s.naming.identifier}`)).issue.status, { timeout: 10_000 }).toBe("done");

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 120_000);

it.skipIf(Boolean(skip))("draws the readiness strip on a phone as one line that opens to five rows", async () => {
  const s = await seed();
  const context = await sharedBrowser!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(s.url(`ws=exercises&issue=${s.conformance.identifier}`));
    const phone = page.locator("[data-readiness-strip-phone]");
    await phone.waitFor();
    expect(await page.locator("[data-readiness-strip-desk]").isVisible()).toBe(false);
    const line = phone.locator("button").first();
    expect(Math.round((await line.boundingBox())!.height)).toBe(36);
    expect(await line.innerText()).toContain("Behind · at r1, source r2");
    expect(await line.getAttribute("aria-expanded")).toBe("false");
    await line.tap();
    expect(await line.getAttribute("aria-expanded")).toBe("true");
    await expect.poll(() => phone.locator("[data-readiness-row]").count()).toBe(5);
    expect(Math.round((await phone.locator("[data-readiness-row]").first().boundingBox())!.height)).toBe(40);
    await page.locator('[data-notice="behind"]').waitFor();
    // No page-wide horizontal scroll at phone width.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await context.close();
  }
}, 60_000);
