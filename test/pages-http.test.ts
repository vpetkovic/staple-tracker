import { updateConfig } from "../src/config/file.js";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { connectionPath, markRemoved, writeConnection } from "../src/core/cloud/connection.js";
import { readStoredRepositoryId } from "../src/core/repo-identity.js";
import { SurfaceAutoSync } from "../src/core/cloud/auto-triggers.js";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

const home = mkdtempSync(join(tmpdir(), "pages-http-"));
let server: UiHandle;
let origin: string;
let repositoryId: string;
let ticket: string;
let dropped: string;

beforeAll(async () => {
  vi.stubEnv("STAPLE_HOME", home);
  updateConfig(home, { humanName: "Alex" });
  const other = initWorkspace({ global: true, slug: "other" }).store;
  const ref = other.createIssue({ title: "Release checks" }).identifier;
  other.putDocument(ref, "checklist", "Private draft");
  other.putDocument(ref, "worklog", "Progress");
  other.db.close();
  const { store } = initWorkspace({ global: true, slug: "test" });
  try {
    repositoryId = readStoredRepositoryId(store.db)!;
    writeConnection(home, {
      schemaVersion: 1, repositoryId, endpoint: "https://sync.invalid",
      deviceId: "test", label: "test", credentialMechanism: "file", connectedAt: new Date().toISOString(),
      auto: false, backup: false, protocol: 4,
    });
    const pages = store.pages();
    const project = store.projects().create({ name: "Sales" }, "Sam");
    const person = { via: "test" };
    ticket = store.createIssue({ title: "Decide" }).identifier;
    const done = store.createIssue({ title: "Finished" }).identifier;
    store.putDocument(ticket, "notes", "Margin");
    store.putDocument(ticket, "worklog", "Progress");
    pages.putPage("guide", "Draft", { author: "Sam", projectId: project.id, tags: ["cost"] });
    for (const ref of [ticket, done]) pages.linkPage("guide", ref, { mode: "pinned" });
    store.updateIssue(done, { status: "done" }, "Sam");
    pages.putPage("guide", "<b>Margin</b>", { baseRevision: 1 });
    pages.putPage("old", "Draft");
    dropped = store.plan().capture({ title: "Explore" }, "Sam", { person }).id;
    pages.linkPage("old", dropped, { mode: "pinned" });
    pages.putPage("old", "Margin", { baseRevision: 1, changeSummary: "Clarification" });
    store.plan().update(dropped, { maturity: "dropped" }, "Sam", { person });
    pages.linkPage("old", ticket);
    pages.archivePage("old", { person });
    pages.putPage("wrong", "Margin");
    pages.linkPage("wrong", ticket, { mode: "pinned" });
    pages.retractPage("wrong", { person, author: "Pat", reason: "Wrong", baseRevision: 1 });
  } finally {
    store.db.close();
  }
  server = startUiServer({ hub: true, port: 0 });
  await once(server.server, "listening");
  origin = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}/api/pages`;
});
beforeEach(() => { overrideLabsEnvForTests("pages"); });
afterAll(async () => {
  overrideLabsEnvForTests(null);
  await new Promise<void>(resolve => server.server.close(() => resolve()));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

async function get(path: string) {
  const response = await fetch(origin + path, { headers: { "x-staple-token": server.token } });
  return { status: response.status, body: await response.json() };
}

it.each(["?ws=test", "/search?q=margin", "/get?name=guide", "/diff?name=guide&from=1&to=2"])("checks auth then the computer gate before resolving a workspace on %s", async path => {
  overrideLabsEnvForTests("pages=off");
  expect((await fetch(origin + path)).status).toBe(401);
  expect(await get(path)).toMatchObject({ status: 409, body: { code: "feature_off", detail: { flag: "pages" } } });
});

it("lists active pages separately from folds and filters within one workspace", async () => {
  expect((await get("?ws=test")).body).toMatchObject({
    pages: [{ name: "guide" }], archived: [{ name: "old" }], retracted: [{ name: "wrong" }],
    activeCount: 1, archivedCount: 1, retractedCount: 1, projects: [{ name: "Sales" }], tags: ["cost"],
  });
  expect((await get("?ws=test&project=sales&tag=cost")).body).toMatchObject({ activeCount: 1, archivedCount: 0, retractedCount: 0 });
  expect((await get("?ws=other")).body).toMatchObject({ pages: [] });
});

it("suggests only eligible metadata in an empty workspace and reads connection state locally", async () => {
  const empty = (await get("?ws=other")).body;
  expect(empty).toMatchObject({ synced: false, suggestion: { issueTitle: "Release checks", key: "checklist" } });
  expect(empty.suggestion).not.toHaveProperty("body");
  expect((await get("?ws=test&tag=absent")).body).toMatchObject({ synced: true, suggestion: null });
  expect((await get("/get?ws=test&name=guide")).body.synced).toBe(true);
});

it.each(["removed", "corrupt"])("keeps local pages readable with a %s connection", async state => {
  const path = connectionPath(home, repositoryId);
  const original = readFileSync(path);
  try {
    if (state === "removed") expect(markRemoved(home, repositoryId, "Owner")).toBe(true);
    else writeFileSync(path, "{");
    expect(await get("?ws=test")).toMatchObject({ status: 200, body: { synced: false, pages: [{ name: "guide" }] } });
    expect(await get("/get?ws=test&name=guide")).toMatchObject({ status: 200, body: { synced: false, name: "guide" } });
  } finally {
    writeFileSync(path, original);
  }
});

it.each([["gui", 3], ["cost", 2], ["guide margin", 2], ["margin", 1], ["absent", 0]] as const)(
  "classifies the top workspace hit for %s", async (query, tier) => {
    const { body } = await get("/search?ws=test&q=" + encodeURIComponent(query));
    expect(body.bestTier).toBe(tier);
  },
);

it("serves marked text and an opt-in ticket fold without document bodies", async () => {
  const path = "/search?ws=test&q=margin";
  expect((await get(path)).body.ticketDocuments).toEqual([]);
  const { body } = await get(path + "&includeTicketDocs=1");
  expect(body.bestScore).toBeLessThan(0);
  expect(body.bestScore).toBe(body.pages[0].score);
  expect(body.pages).toMatchObject([{ name: "guide", snippet: [{ text: "<b>" }, { text: "Margin", match: true }, { text: "</b>" }] }]);
  expect(body.ticketDocuments).toMatchObject([{ identifier: ticket, key: "notes" }]);
  expect(body.ticketDocuments[0]).not.toHaveProperty("body");
});

it("reads a revision, counts behind only for open work, and annotates pins", async () => {
  const { body } = await get("/get?ws=test&name=guide&rev=1");
  expect(body).toMatchObject({ body: "Draft", tokens: 2, currentRevision: 2, revision: 1,
    links: [{ identifier: ticket, behind: 1 }, { behind: 0 }],
    revisions: [{ revision: 2 }, { revision: 1, pinnedBy: [{ identifier: ticket }, { title: "Finished" }] }],
  });
  expect(body.links[0]).not.toHaveProperty("body");
});

it("offers the last standing body for inspection only in the retracted page reader", async () => {
  const path = "/get?ws=test&name=wrong";
  const ordinary = (await get(path)).body;
  expect(ordinary).toMatchObject({ body: "", tokens: 0, links: [{ behind: 0 }] });
  expect(ordinary).not.toHaveProperty("inspection");
  expect((await get(path + "&reader=1")).body).toMatchObject({
    body: "", author: "Pat", retractedReason: "Wrong", inspection: { revision: 1, body: "Margin" },
  });
  expect((await get(path + "&reader=1&rev=1")).body).not.toHaveProperty("inspection");
  expect((await get("/get?ws=test&name=guide&reader=1")).body).not.toHaveProperty("inspection");
});

it("compares two revisions and refuses invalid or missing revisions", async () => {
  expect((await get("/diff?ws=test&name=guide&from=1&to=2")).body).toMatchObject({ from: "Draft", to: "<b>Margin</b>" });
  expect((await get("/diff?ws=test&name=guide&from=0&to=2")).body.code).toBe("validation");
  expect((await get("/get?ws=test&name=guide&rev=3")).status).toBe(404);
});

async function post(path: string, data: object) {
  const response = await fetch(origin + path, {
    method: "POST", headers: { "x-staple-token": server.token, "content-type": "application/json" },
    body: JSON.stringify({ ws: "test", ...data }),
  });
  return { status: response.status, body: await response.json() };
}

it.each(["", "/details", "/archive", "/unarchive", "/revert", "/retract", "/restore", "/link", "/unlink", "/promote"])(
  "protects POST /api/pages%s with auth, Origin and the computer gate", async path => {
    const url = origin + path;
    expect((await fetch(url, { method: "POST" })).status).toBe(401);
    expect((await fetch(url + "?token=" + server.token, { method: "POST", headers: { origin: "https://foreign.example" } })).status).toBe(403);
    if (path) expect((await get(path)).status).toBe(405);
    overrideLabsEnvForTests("pages=off");
    expect(await post(path, { ws: "missing" })).toMatchObject({ status: 409, body: { code: "feature_off", detail: { flag: "pages" } } });
  });

it.each([["guide", "active"], ["old", "archived"], ["wrong", "retracted"]])("reports which page holds %s", async (name, existingState) => {
  expect(await post("", { name, body: "new" })).toMatchObject({ status: 409, body: { code: "conflict", detail: { name, existingState } } });
});

it("checks the revision, returns the entire winning edit and keeps the name fixed", async () => {
  const name = "policy";
  const created = await post("", { name, body: "first", title: "Policy", author: "forged" });
  expect(created).toMatchObject({ status: 200, body: { author: "Alex", revision: 1 } });
  const saved = await post("", { name, body: "second", changeSummary: "Updated", baseRevision: created.body.revisionId });
  expect(saved).toMatchObject({ status: 200, body: { revision: 2 } });
  const conflict = { status: 409, body: { code: "revision_conflict", detail: {
    currentRevision: 2, headRevisionId: saved.body.revisionId, author: "Alex", body: "second", changeSummary: "Updated", updatedAt: saved.body.revisionAt,
  } } };
  expect(await post("", { name, body: "mine", baseRevision: 1 })).toMatchObject(conflict);
  expect(await post("/revert", { name, revision: 1, baseRevision: 1, reason: "Stale" })).toMatchObject(conflict);
  expect(await post("/details", { name, newName: "other" })).toMatchObject({ status: 409, body: { code: "validation" } });
  const projectId = (await get("?ws=test")).body.projects[0].id;
  const details = { name, title: "New title", tags: ["work"], projectId };
  expect(await post("/details", details)).toMatchObject({ status: 200, body: { ...details, revision: 2, body: "second" } });
  expect(await post("/details", { name, projectId: null })).toMatchObject({ body: { projectId: null } });
});

it("records human decisions and writes forward through revert, retraction and restoration", async () => {
  const name = "schedule";
  await post("", { name, body: "one" });
  await post("", { name, body: "two", baseRevision: 1 });
  expect(await post("/archive", { name })).toMatchObject({ body: { state: "archived", archivedBy: "Alex" } });
  expect(await post("/unarchive", { name })).toMatchObject({ body: { state: "active" } });
  expect(await post("/revert", { name, revision: 1, baseRevision: 2 })).toMatchObject({ body: { code: "validation" } });
  expect(await post("/revert", { name, revision: 1, baseRevision: 2, reason: "Incorrect" })).toMatchObject({
    body: { revision: 3, body: "one", author: "Alex", changeSummary: "Revert to r1: Incorrect" },
  });
  expect(await post("/retract", { name, baseRevision: 3, reason: "Wrong" })).toMatchObject({
    body: { revision: 4, state: "retracted", body: "", author: "Alex" },
  });
  expect(await post("/restore", { name, baseRevision: 3 })).toMatchObject({ body: { code: "revision_conflict" } });
  expect(await post("/restore", { name, baseRevision: 4, reason: "Verified" })).toMatchObject({
    body: { revision: 5, state: "active", body: "one", changeSummary: "Verified", author: "Alex" },
  });
});

it("promotes with a live link, pins by revision and unlinks", async () => {
  const target = { name: "report", ref: ticket };
  expect(await post("/promote", { ...target, key: "worklog" })).toMatchObject({ status: 409, body: { code: "validation" } });
  const made = await post("/promote", { ...target, key: "notes" });
  expect(made).toMatchObject({ status: 200, body: { author: "Alex", body: "Margin", revision: 1 } });
  expect((await get("/get?ws=test&name=report")).body.links).toMatchObject([{ identifier: ticket, mode: "live" }]);
  expect(await post("/link", { ...target, mode: "pinned", revision: made.body.revisionId })).toMatchObject({ body: { mode: "pinned", revision: 1 } });
  expect(await post("/link", { ...target, mode: "live" })).toMatchObject({ body: { mode: "live" } });
  expect(await post("/unlink", target)).toMatchObject({ body: { removed: true } });
  expect((await get("/get?ws=test&name=report")).body.links).toEqual([]);
});

it("rejects malformed and ineligible writes without changing the page", async () => {
  const name = "guide";
  for (const [path, input] of [
    ["", { name, baseRevision: 2, body: 42 }],
    ["/details", { name, tags: [1] }],
    ["/retract", { name, reason: "Missing base" }],
    ["/link", { name, ref: ticket, mode: "live", revision: 1 }],
  ] as const) {
    expect(await post(path, input)).toMatchObject({ status: 409, body: { code: "validation" } });
  }
  expect((await get("/get?ws=test&name=guide")).body).toMatchObject({ revision: 2, state: "active", body: "<b>Margin</b>" });
});

it("does not trigger cloud sync after local writes to either the collection or an action", async () => {
  const sync = vi.spyOn(SurfaceAutoSync.prototype, "postWrite");
  try {
    const name = "private";
    expect((await post("", { name, body: "Local" })).status).toBe(200);
    expect((await post("/archive", { name })).status).toBe(200);
    expect(sync).not.toHaveBeenCalled();
  } finally {
    sync.mockRestore();
  }
});

it.each([
  ["/revert", { baseRevision: 2, reason: "Invalid" }, "revision"],
  ["/unlink", {}, "ref"],
  ["/promote", { ref: "ticket" }, "key"],
] as const)("names the invalid field for %s", async (path, input, field) => {
  const result = await post(path, { name: "guide", ...input });
  expect(result).toMatchObject({ status: 409, body: { code: "validation", message: expect.stringContaining(field) } });
});

it("adds resolved links and promotions only to the enabled issue reader", async () => {
  const issue = async (ref = ticket) => {
    const response = await fetch(new URL("/api/issue?ws=test&ref=" + ref, origin), { headers: { "x-staple-token": server.token } });
    expect(response.status).toBe(200);
    return response.json();
  };
  overrideLabsEnvForTests("pages=off");
  const off = await issue();
  expect(off.issue.identifier).toBe(ticket);
  expect(off).not.toHaveProperty("pages");
  expect(off).not.toHaveProperty("promotions");
  overrideLabsEnvForTests("pages");
  expect((await post("/promote", { name: "margin-reference", title: "Margin reference", ref: ticket, key: "notes" })).status).toBe(200);
  const detail = await issue();
  expect(detail.pages).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "guide", revision: 1, revisionId: expect.any(String), body: "Draft", author: "Sam",
      revisionAt: expect.any(String), latestRevision: 2, tokens: 2, behind: 1, missedRevisions: [{ revision: 2, changeSummary: null }] }),
    expect.objectContaining({ name: "old", state: "archived", linkKind: "live", body: "Margin" }),
  ]));
  const withdrawn = detail.pages.find((p: { name: string }) => p.name === "wrong");
  expect(withdrawn).toMatchObject({ state: "retracted", retractedReason: "Wrong", tokens: 0, behind: 0, missedRevisions: [] });
  expect(withdrawn).not.toHaveProperty("body");
  expect((await issue(dropped)).pages).toMatchObject([{ name: "old", revision: 1, latestRevision: 2, behind: 0, missedRevisions: [] }]);
  expect((await get("/get?ws=test&name=old")).body.links).toContainEqual(expect.objectContaining({ issueId: dropped, behind: 0 }));
  expect(detail.promotions).toContainEqual({ key: "notes", name: "margin-reference", title: "Margin reference" });
});
