import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { overrideLabsEnvForTests } from "../src/core/labs-registry.js";
import { initWorkspace } from "../src/core/workspace.js";
import { startUiServer, type UiHandle } from "../src/ui/server.js";

const home = mkdtempSync(join(tmpdir(), "pages-http-"));
let server: UiHandle;
let origin: string;
let ticket: string;

beforeAll(async () => {
  vi.stubEnv("STAPLE_HOME", home);
  initWorkspace({ global: true, slug: "other" }).store.db.close();
  const { store } = initWorkspace({ global: true, slug: "test" });
  try {
    const pages = store.pages();
    const project = store.projects().create({ name: "Sales" }, "Sam");
    const person = { via: "test" };
    ticket = store.createIssue({ title: "Decide" }).identifier;
    const done = store.createIssue({ title: "Finished" }).identifier;
    store.putDocument(ticket, "notes", "Margin");
    pages.putPage("guide", "Draft", { projectId: project.id, tags: ["cost"] });
    for (const ref of [ticket, done]) pages.linkPage("guide", ref, { mode: "pinned" });
    store.updateIssue(done, { status: "done" }, "Sam");
    pages.putPage("guide", "<b>Margin</b>", { baseRevision: 1 });
    pages.putPage("old", "Margin");
    pages.archivePage("old", { person });
    pages.putPage("wrong", "Margin");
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

it("serves marked text and an opt-in ticket fold without document bodies", async () => {
  const path = "/search?ws=test&q=margin";
  expect((await get(path)).body.ticketDocuments).toEqual([]);
  const { body } = await get(path + "&includeTicketDocs=1");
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
  expect(ordinary).toMatchObject({ body: "", tokens: 0 });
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
