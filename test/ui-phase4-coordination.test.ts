/// <reference lib="dom" />
/**
 * The source review in a real browser (DESIGN-SPEC §4.10, boards 9-05 and 9-08). A path source
 * in `fds` moves; four done tickets in `exe` use it, three watching `schemas/equipment/**` and
 * one the whole source, and one more watches `schemas/exercise/` and is spared. A review ticket in
 * the Queue opens the review on the ticket it checks; the source moves again while it is open, so
 * the answer is refused and the review offers the newer revision, which coalesces r1 → r3. From
 * the drawer's Behind card the review narrows to what a ticket watches, shows all files on
 * request, files two follow-ups at once (the done tickets stay done) and records Not affected,
 * until every ticket is decided. The checkpoint verified at r1 reads To re-verify and opens the
 * same review. On a phone the review is a full-screen sheet with a ticket chooser and its answers
 * in a bottom sheet.
 */
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import type { Browser } from "playwright-core";
import { updateConfig } from "../src/config/file.js";
import { sourceReviewOriginId } from "../src/core/coordination/verify.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { readGitRevision } from "../src/core/source-revisions.js";
import { editSource } from "../src/core/sources.js";
import { startUiServer } from "../src/ui/server.js";
import { browserSkipReason, chromium } from "./fixtures/browser-support.js";
import { sourceOf, standingHome, verify } from "./fixtures/standing-support.js";

const skip = browserSkipReason("ui-phase4-coordination");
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

const lines = (count: number, word: string) => Array.from({ length: count }, (_, i) => `  "${word}-${i}": ${i},`).join("\n") + "\n";

async function seed() {
  const repo = env.repository("fds");
  env.map(repo.name, repo.dir);
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(repo.dir, path)), { recursive: true });
    writeFileSync(join(repo.dir, path), content);
  };
  const commit = (message: string) => {
    repo.git(["add", "-A"]);
    repo.git(["commit", "-m", message]);
    return repo.git(["rev-parse", "HEAD"]);
  };
  put("schemas/equipment/equipment.schema.json", lines(12, "barbell"));
  put("schemas/exercise/exercise.schema.json", lines(4, "squat"));
  put("docs/rfc/0041.md", "Equipment vocabulary\n");
  commit("initial");

  const fds = env.workspace("fds");
  const api = env.workspace("exe");
  const producer = fds.createIssue({ title: "RFC: equipment vocabulary for v1.21" });
  const definition = { name: "FDS equipment vocabulary", kind: "paths" as const, repository: repo.name, paths: ["schemas", "docs"] };
  editSource(fds, producer.id, { action: "agree", definition }, "vp");
  const source = sourceOf(fds, producer);
  const r1 = await readGitRevision(definition);

  const consumer = (title: string, scope: string[] | null) => {
    const ticket = api.createIssue({ title });
    api.relation("set", { type: "contract", producer: producer.identifier, consumer: ticket.id, ...(scope ? { scope } : {}) });
    verify(api, ticket, source, { commit: r1.commit, digest: r1.digest, number: 1 });
    api.updateIssue(ticket.id, { status: "done" });
    return ticket;
  };
  const conformance = consumer("FDS conformance suite passes for the canonical library", ["schemas/equipment/**"]);
  const importer = consumer("Importer normalises equipment names", ["schemas/equipment/**"]);
  const models = consumer("Equipment models are generated", ["schemas/equipment/**"]);
  const docs = consumer("Docs site lists the equipment vocabulary", null);
  const exercise = consumer("Exercise schema stays valid", ["schemas/exercise/"]);

  // A milestone whose checkpoint was met at r1, verified with the conformance suite.
  const goal = api.createIssue({ title: "FDS v1.21 rollout", kind: "milestone", acceptanceCriteria: ["The conformance suite is green at FDS v1.21"] });
  const ms = api.milestones();
  for (const ticket of [conformance, importer, models, docs, exercise]) ms.addMember(goal.id, ticket.id, {}, "vp");
  ms.addMember(goal.id, producer.identifier, {}, "vp");
  ms.editCheckpoint(goal.id, { action: "add", checkpoint: 1, ticket: conformance.identifier }, "vp");
  ms.markCriterion(goal.id, 1, { verdict: "met", evidence: ["https://ci.example.org/runs/4611"], revisions: [{
    sourceRepositoryId: readStoredRepositoryId(fds.db)!, sourceIssueId: producer.id, sourceIdentifier: producer.identifier,
    commit: r1.commit!, digest: r1.digest!, number: 1, tag: null,
  }] }, "vp");

  // r2: two files under schemas/equipment and seven RFC notes change.
  put("schemas/equipment/equipment.schema.json", lines(12, "barbell").replace('"barbell-3": 3', '"cable-3": 3'));
  put("schemas/equipment/aliases.json", lines(3, "alias"));
  for (let i = 0; i < 7; ++i) put(`docs/rfc/notes-${i}.md`, `Note ${i}\n`);
  commit("Equipment vocabulary: cables and aliases (#58)");

  // The review ticket Staple files for a done ticket behind its source, queued ahead of other work.
  const review = api.createIssue({
    title: `Check ${models.identifier} against FDS equipment vocabulary r2`,
    originKind: "source_review", originId: sourceReviewOriginId(models.id, source),
  });
  api.queue().enqueue(review.identifier, {}, "vp");

  ui = startUiServer({ port: 0, hub: true, discoverPullRequests: false });
  await once(ui.server, "listening");
  const origin = "http://127.0.0.1:" + (ui.server.address() as AddressInfo).port;
  const token = ui.token;
  const get = async (path: string) => (await fetch(origin + "/api/" + path, { headers: { "x-staple-token": token } })).json();
  const url = (query: string) => `${origin}/?${query}&token=${token}`;
  return { api, fds, producer, conformance, importer, models, docs, exercise, goal, review, put, commit, get, url };
}

it.skipIf(Boolean(skip))("reviews a moved source from the Queue, the drawer and a checkpoint, and answers it", async () => {
  const s = await seed();
  const context = await sharedBrowser!.newContext({ viewport: { width: 1440, height: 960 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const dialog = page.locator("[data-source-review]");
    const consumerRow = (ref: string) => dialog.locator(`[data-review-consumer="${ref}"]`);

    // ---- The Queue: the review ticket wears scan-search and reads as a review, first in the order.
    await page.goto(s.url("ws=exe&view=queue"));
    const row = page.locator(`[data-queue-entry="${s.review.identifier}"]`).first();
    await row.waitFor();
    await row.locator("[data-queue-review]").waitFor();
    expect(await row.innerText()).toContain("a review");
    expect(await page.locator("[data-queue-next-up]").innerText()).toContain("a review");

    // Opening it opens the review on the ticket it checks.
    await row.locator(".q-title").click();
    await dialog.waitFor();
    await consumerRow(s.models.identifier).and(page.locator("[data-selected]")).waitFor();
    expect(new URL(page.url()).searchParams.get("review")).toContain(s.producer.identifier);
    expect(await dialog.locator("[data-review-scope-words]").innerText()).toBe(`2 of 9 changed files match what ${s.models.identifier} watches`);

    // ---- The source moves to r3 while the review is open: the answer is refused, and Review r3 reopens it.
    s.put("schemas/equipment/aliases.json", lines(4, "alias"));
    s.commit("Equipment vocabulary: one more alias (#59)");
    await dialog.locator('[data-review-answer="verify"]').click();
    await dialog.getByLabel("CI run").fill("https://ci.example.org/runs/4812");
    await dialog.locator('[data-review-submit="verify"]').click();
    const moved = dialog.locator("[data-review-moved]");
    await moved.waitFor();
    expect(await moved.innerText()).toContain("FDS equipment vocabulary moved to r3 while you were reviewing");
    expect(await moved.innerText()).toContain("Nothing was recorded.");
    await moved.locator("[data-review-again]").click();
    await expect.poll(() => new URL(page.url()).searchParams.get("to")).toBe("r3");
    // r2 and r3 were never reviewed, so they coalesce into one range.
    await expect.poll(() => dialog.locator("[data-review-head] .rev").innerText()).toBe("r1 → r3");
    await dialog.locator('[data-review-answer="verify"]').click();
    await dialog.getByLabel("CI run").fill("https://ci.example.org/runs/4813");
    await dialog.locator('[data-review-submit="verify"]').click();
    await expect.poll(() => dialog.locator("[data-review-saved]").innerText()).toContain("Verified at r3");
    expect(await dialog.locator("[data-review-saved]").innerText()).toContain(`${s.models.identifier} stays done. It is not reopened.`);
    // Recording the answer closes the review ticket; the ticket it checked stays done.
    await expect.poll(async () => (await s.get(`issue?ws=exe&ref=${s.review.identifier}`)).issue.status, { timeout: 10_000 }).toBe("done");
    expect((await s.get(`issue?ws=exe&ref=${s.models.identifier}`)).issue.status).toBe("done");
    await dialog.locator("[data-review-close]").click();
    await expect.poll(() => dialog.count()).toBe(0);
    expect(new URL(page.url()).searchParams.get("review")).toBeNull();

    // ---- From the drawer's Behind card: the review narrows to what the ticket watches.
    await page.goto(s.url(`ws=exe&issue=${s.conformance.identifier}`));
    const card = page.locator('[data-notice="behind"]');
    await card.waitFor();
    await card.locator("[data-see-what-changed]").click();
    await dialog.waitFor();
    await consumerRow(s.conformance.identifier).and(page.locator("[data-selected]")).waitFor();
    expect(await dialog.locator("[data-review-scope-words]").innerText()).toBe(`2 of 9 changed files match what ${s.conformance.identifier} watches`);
    expect(await dialog.locator('[data-review-group="behind"]').innerText()).toMatch(/BEHIND 3/i);
    expect(await consumerRow(s.exercise.identifier).innerText()).toContain("changed nothing it watches");
    expect(await dialog.locator("[data-review-spared]").innerText()).toContain("1 ticket was not asked. What it watches did not change.");
    expect(await consumerRow(s.models.identifier).innerText()).toContain("Verified at r3");
    expect(await dialog.locator("[data-review-foot-sentence]").innerText()).toBe("Done, verified at r1. It stays done.");
    // Files in scope are drawn with their lines; Show all adds the rest under their own divider.
    await expect.poll(() => dialog.locator("[data-review-file][data-in-scope]").count()).toBe(2);
    expect(await dialog.locator('.sr-line[data-sign="+"]').count()).toBeGreaterThan(0);
    expect(await dialog.locator("[data-review-outside]").count()).toBe(0);
    await dialog.locator("[data-review-show-all]").click();
    await dialog.locator("[data-review-outside]").waitFor();
    expect(await dialog.locator("[data-review-outside]").innerText()).toBe("Outside what it watches · 7 files");

    // ---- Two tickets at once: File follow-up creates one in each, and the done tickets stay done.
    await dialog.locator(`[data-review-tick="${s.importer.identifier}"]`).check();
    await expect.poll(() => dialog.locator("[data-review-selected-count]").innerText()).toBe("2 tickets selected");
    await expect.poll(() => dialog.locator("[data-review-scope-words]").innerText()).toBe("2 of 9 changed files match what the 2 tickets watch");
    expect(await dialog.locator("[data-review-outside]").innerText()).toBe("Outside what they watch · 7 files");
    await dialog.locator('[data-review-answer="follow_up"]').click();
    const followUp = dialog.locator('[data-review-form="follow_up"]');
    await followUp.waitFor();
    expect(await followUp.locator("[data-review-applies]").innerText()).toBe(`Applies to ${s.conformance.identifier} and ${s.importer.identifier}`);
    expect(await followUp.locator("[data-review-stays-done]").innerText()).toContain(`${s.conformance.identifier} and ${s.importer.identifier} stay done. They are not reopened.`);
    await followUp.locator('[data-review-submit="follow_up"]').click();
    await expect.poll(() => dialog.locator("[data-review-saved]").innerText()).toContain("created");
    for (const ticket of [s.conformance, s.importer]) {
      await expect.poll(() => consumerRow(ticket.identifier).innerText()).toContain("Follow-up");
      expect((await s.get(`issue?ws=exe&ref=${ticket.identifier}`)).issue.status).toBe("done");
    }

    // ---- Not affected, with its required reason: every ticket is then decided.
    await consumerRow(s.docs.identifier).locator("button").first().click();
    await dialog.locator('[data-review-answer="not_affected"]').click();
    const submit = dialog.locator('[data-review-submit="not_affected"]');
    expect(await submit.isDisabled()).toBe(true);
    await dialog.getByLabel("Reason").fill("The docs site renders the enum names, which did not change");
    await submit.click();
    await dialog.locator("[data-review-all-decided]").waitFor();
    // The range reviewed stays on screen after the answer.
    expect(await dialog.locator("[data-review-saved]").innerText()).toContain("Not affected by r3");
    expect(await dialog.locator("[data-review-head] .rev").innerText()).toBe("r1 → r3");
    expect(await dialog.locator("[data-review-all-decided]").innerText()).toBe("All tickets are decided for r3");
    await dialog.locator("[data-review-close]").click();

    // ---- The checkpoint met at r1 reads To re-verify, and See what changed opens the same review.
    await page.goto(s.url(`ws=exe&issue=${s.goal.identifier}&page=full&tab=overview`));
    const checkpoint = page.locator('[data-milestone-checkpoint="1"]');
    await checkpoint.waitFor();
    await expect.poll(() => checkpoint.getAttribute("data-checkpoint-status")).toBe("reverify");
    await checkpoint.locator("button").first().click();
    const popover = page.locator("[data-checkpoint-popover]");
    await popover.waitFor();
    expect(await popover.locator("[data-checkpoint-tag]").innerText()).toBe("To re-verify");
    await popover.locator("[data-see-what-changed]").first().click();
    await dialog.waitFor();
    expect(new URL(page.url()).searchParams.get("review")).toContain(s.producer.identifier);
    expect(new URL(page.url()).searchParams.get("to")).toBe("r3");

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 180_000);

it.skipIf(Boolean(skip))("draws the review on a phone as a full-screen sheet with the answer in a bottom sheet", async () => {
  const s = await seed();
  const context = await sharedBrowser!.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.goto(s.url(`ws=exe&review=fds:${s.producer.identifier}&to=r2&for=exe:${s.conformance.identifier}`));
    const dialog = page.locator('[data-source-review][data-review-layout="phone"]');
    await dialog.waitFor();
    const box = (await dialog.boundingBox())!;
    expect(Math.round(box.width)).toBe(390);
    const chooser = dialog.locator("[data-review-chooser]");
    await chooser.waitFor();
    expect(await chooser.innerText()).toMatch(/1 of 5/);
    // The answers sit at the bottom of the sheet.
    const barBox = (await dialog.locator("[data-review-bottom-bar]").boundingBox())!;
    expect(Math.round(barBox.y + barBox.height)).toBeGreaterThanOrEqual(840);
    expect(await dialog.locator("[data-review-scope-words]").innerText()).toBe(`2 of 9 changed files match what ${s.conformance.identifier} watches`);
    // One file open, the rest folded.
    await expect.poll(() => dialog.locator('[data-review-file-head][aria-expanded="true"]').count()).toBe(1);
    const bar = dialog.locator("[data-review-bottom-bar]");
    await bar.locator('[data-review-answer="verify"]').tap();
    const sheet = dialog.locator("[data-review-sheet]");
    await sheet.waitFor();
    const submit = sheet.locator('[data-review-submit="verify"]');
    expect(Math.round((await submit.boundingBox())!.width)).toBeGreaterThan(300);
    // The next ticket keeps its own draft: what was typed here is still here on return.
    await sheet.getByLabel("CI run").fill("https://ci.example.org/runs/4900");
    await sheet.locator('button[aria-label="Close the answer"]').tap({ position: { x: 10, y: 10 } });
    await chooser.getByRole("button", { name: "Next ticket" }).tap();
    await expect.poll(() => chooser.innerText()).toMatch(/2 of 5/);
    await chooser.getByRole("button", { name: "Previous ticket" }).tap();
    await bar.locator('[data-review-answer="verify"]').tap();
    expect(await dialog.locator("[data-review-sheet]").getByLabel("CI run").inputValue()).toBe("https://ci.example.org/runs/4900");
    // No page-wide horizontal scroll at phone width: long lines scroll inside their file.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await context.close();
  }
}, 120_000);
