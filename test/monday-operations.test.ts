import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { MondayApiAdapter, discoverMonday, type MondayApiConnection } from "../src/core/integrations/monday-api.js";
import { resourcePayload, type ResourceRow } from "../src/core/integrations/link-store.js";
import { IntegrationOperations } from "../src/core/integrations/operations.js";
import { RequestBudget } from "../src/core/integrations/rate-limit.js";
import { ProbeCache } from "../src/core/integrations/health.js";
import { parseMapping } from "../src/core/integrations/mapping-format.js";

const HOST = "acme.monday.com", ACCOUNT = "9100001", USER = "4401", BOARD = "1800000001", OTHER_BOARD = "1800000002", ITEM = "1900000042";
const TOKEN = "eyJmonday.ops.fixture";
const ITEM_URL = `https://${HOST}/boards/${BOARD}/pulses/${ITEM}`;
const dirs: string[] = [];
const previous = process.env.STAPLE_HOME;
afterEach(() => {
  for (const p of dirs) rmSync(p, { recursive: true, force: true });
  dirs.length = 0;
  if (previous === undefined) delete process.env.STAPLE_HOME; else process.env.STAPLE_HOME = previous;
});

function setup() {
  const home = mkdtempSync(join(tmpdir(), "staple-monday-ops-")); dirs.push(home); process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "monday-tests" });
  const local = ws.store.createIssue({ title: "Local importer work" });
  const state = { title: "Ship the importer", board: BOARD, denied: false, user: USER, status: true as boolean };
  const boards = [
    { id: BOARD, name: "Roadmap", type: "board", state: "active", workspace: { id: "77", name: "Engineering" } },
    { id: OTHER_BOARD, name: "Ops", type: "board", state: "active", workspace: { id: "77", name: "Engineering" } },
  ];
  const item = () => ({ id: ITEM, name: state.title, state: "active", board: { id: state.board, name: state.board === BOARD ? "Roadmap" : "Ops", workspace: { id: "77", name: "Engineering" } },
    group: { id: "g", title: "Now" }, column_values: state.status ? [{ id: "status", type: "status", text: "Working on it", column: { title: "Status" }, label: "Working on it", index: 0, is_done: false },
      { id: "long_text", type: "long_text", text: "Private source body", column: { title: "Notes" } }] : [] });
  const api = vi.fn(async (_input: unknown, request?: RequestInit) => {
    if (state.denied) return new Response("{}", { status: 401 });
    const { query, variables } = JSON.parse(String(request?.body)) as { query: string; variables: { id?: string[]; board?: string[] } };
    const me = { id: state.user, name: state.user === USER ? "Ada" : "Grace", account: { id: ACCOUNT, name: "Acme", slug: "acme" } };
    const answer = (data: Record<string, unknown>) => Response.json({ data: { me, ...data } });
    if (query.includes("items(ids:")) return answer({ items: variables.id?.[0] === ITEM ? [item()] : [] });
    if (query.includes("items_page")) return answer({ boards: [{ id: variables.board![0], items_page: { cursor: null, items: variables.board![0] === state.board ? [item()] : [] } }] });
    if (query.includes("boards(ids:")) return answer({ boards: boards.filter(b => b.id === variables.id?.[0]) });
    if (query.includes("boards(limit:")) return answer({ boards });
    return answer({});
  });
  const deps = { fetch: api as unknown as typeof fetch, credential: () => TOKEN, budget: () => new RequestBudget("monday.com", 1000) };
  const service = new IntegrationOperations(ws.store, { home, caches: { health: new ProbeCache(), detection: new ProbeCache() },
    discoverMonday: credentialEnv => discoverMonday(credentialEnv, deps),
    factories: new Map([["monday:api", c => new MondayApiAdapter(c as MondayApiConnection, deps)]]) });
  return { home, ws, local, service, api, state };
}

describe("monday.com through the shared integration operations", () => {
  it("configures from the token alone, maps a board, searches it, links by URL and refreshes context without touching the ticket", async () => {
    const { home, ws, local, service, api, state } = setup();
    const configured = await service.execute({ action: "configure", providerId: "monday", connectionId: "monday", credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    // The user, the account and its address are read from the token; nobody typed them.
    expect(configured).toEqual({ id: "monday", providerId: "monday", mode: "api", host: HOST, account: USER, scopeId: ACCOUNT, credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    const stored = readdirSync(join(home, "integrations", "machine")).filter(f => f.endsWith(".json")).map(f => readFileSync(join(home, "integrations", "machine", f), "utf8")).join("\n");
    expect(stored).not.toContain(TOKEN);
    // The same user, account and variable update the binding they already have.
    await service.execute({ action: "configure", providerId: "monday", credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    expect((await service.execute({ action: "connections" }) as { connections: unknown[] }).connections).toHaveLength(1);

    expect(await service.execute({ action: "containers", connectionId: "monday" })).toMatchObject({
      items: [{ id: BOARD, kind: "board", name: "Engineering / Roadmap", key: `${HOST}/${ACCOUNT}/board/${BOARD}` }, { id: OTHER_BOARD }] });
    expect(await service.execute({ action: "containers", connectionId: "monday", text: "ops" })).toMatchObject({ items: [{ id: OTHER_BOARD }] });
    await expect(service.execute({ action: "containers", connectionId: "monday", containerKind: "space" })).rejects.toMatchObject({ code: "validation", message: expect.stringContaining("boards") });
    const mapped = await service.execute({ action: "map", connectionId: "monday", containerId: BOARD, actor: "ada" }) as { targets: unknown[] };
    expect(mapped.targets).toEqual([expect.objectContaining({ providerId: "monday", host: HOST, scopeId: ACCOUNT, kind: "board", containerId: BOARD, name: "Engineering / Roadmap", connectionId: "monday" })]);
    expect(parseMapping(String(ws.store.getSetting("integrations.mapping")))).toHaveLength(1);

    const found = await service.execute({ action: "search", text: "importer" }) as { remote: Array<{ item: { key: string; boardId: string }; targetKey: string }>; scope: { mode: string } };
    expect(found.scope.mode).toBe("workspace");
    expect(found.remote).toEqual([expect.objectContaining({ item: expect.objectContaining({ key: ITEM, boardId: BOARD }), targetKey: `${HOST}/${ACCOUNT}/board/${BOARD}` })]);
    const searched = api.mock.calls.map(([, r]) => JSON.parse(String(r?.body)) as { query: string; variables: { board?: string[] } }).find(b => b.query.includes("items_page"))!;
    expect(searched.variables.board).toEqual([BOARD]);

    const original = ws.store.getIssue(local.id);
    await service.execute({ action: "link", url: `https://${HOST}/boards/${BOARD}/views/55/pulses/${ITEM}`, ref: local.id, confirmed: true, actor: "ada" });
    const resource = ws.store.externalLinks().list(local.id)[0]!.resource;
    expect(resource).toMatchObject({ ref: { providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" },
      key: ITEM, url: ITEM_URL, status: { name: "Working on it" }, boardId: BOARD, contextShared: false });
    expect(resource.body).toContain("Private source body");
    expect(resource.body).toContain("- Board: Engineering / Roadmap");
    expect(ws.store.getIssue(local.id)).toEqual(original);

    // The same item by id is the same resource; moving it to another board keeps the link.
    await service.execute({ action: "link", connectionId: "monday", key: ITEM, containerId: ACCOUNT, ref: local.id, confirmed: true, actor: "ada" });
    expect(ws.store.externalLinks().list(local.id)).toHaveLength(1);
    state.title = "Renamed on monday"; state.board = OTHER_BOARD;
    await service.execute({ action: "refresh", resourceId: resource.id, actor: "ada" });
    expect(ws.store.externalLinks().resource(resource.id)).toMatchObject({ id: resource.id, title: "Renamed on monday", boardId: OTHER_BOARD });
    expect(ws.store.getIssue(local.id)).toEqual(original);

    // Now outside the mapped board: a live link is refused and offers the item's board by name.
    const second = ws.store.createIssue({ title: "Another" });
    const refused = (await service.execute({ action: "link", connectionId: "monday", key: ITEM, containerId: ACCOUNT, ref: second.id, confirmed: true, actor: "ada" }).catch((e: unknown) => e)) as Error;
    expect(refused).toMatchObject({ code: "validation", detail: { reason: "outside_scope", target: { providerId: "monday", kind: "board", containerId: OTHER_BOARD, name: "Engineering / Ops" } } });
    expect(refused.message).toContain("Map Engineering / Ops first");

    state.denied = true;
    await expect(service.execute({ action: "refresh", resourceId: resource.id, actor: "ada" })).rejects.toMatchObject({ code: "auth" });
    expect(await service.execute({ action: "health", connectionId: "monday" })).toMatchObject({ health: [{ state: "unauthenticated", action: expect.stringContaining("STAPLE_MONDAY_API_TOKEN") }] });
    expect(JSON.stringify(await service.execute({ action: "connections" }))).not.toContain(TOKEN);
    ws.store.db.close();
  });

  it("creates local work from an item once per request key", async () => {
    const { service, ws } = setup();
    await service.execute({ action: "configure", providerId: "monday", connectionId: "monday", credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    await service.execute({ action: "map", connectionId: "monday", containerId: BOARD, actor: "ada" });
    const created = await service.execute({ action: "create", url: ITEM_URL, requestKey: "monday-create-1", actor: "ada" }) as { issue: { id: string; title: string } };
    expect(created.issue.title).toBe("Ship the importer");
    const again = await service.execute({ action: "create", url: ITEM_URL, requestKey: "monday-create-1", actor: "ada" }) as { issue: { id: string } };
    expect(again.issue.id).toBe(created.issue.id);
    ws.store.db.close();
  });

  it("refuses a configure whose token belongs to someone else, and a token that changed user later", async () => {
    const { service, state, ws } = setup();
    await expect(service.execute({ action: "configure", providerId: "monday", account: "999", credentialEnv: "STAPLE_MONDAY_API_TOKEN" }))
      .rejects.toMatchObject({ code: "auth", detail: { reason: "account_mismatch", login: "Ada", state: "account_mismatch" } });
    await expect(service.execute({ action: "configure", providerId: "monday", scopeId: "123", credentialEnv: "STAPLE_MONDAY_API_TOKEN" }))
      .rejects.toMatchObject({ code: "forbidden", detail: { state: "forbidden" } });
    await expect(service.execute({ action: "configure", providerId: "monday", account: "ada", credentialEnv: "STAPLE_MONDAY_API_TOKEN" })).rejects.toMatchObject({ code: "validation" });
    expect((await service.execute({ action: "connections" }) as { connections: unknown[] }).connections).toEqual([]);
    await service.execute({ action: "configure", providerId: "monday", connectionId: "md", credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    state.user = "5501";
    expect(await service.execute({ action: "health", connectionId: "md", force: true })).toMatchObject({ health: [{ state: "account_mismatch", identity: { login: "Grace" },
      action: "Set STAPLE_MONDAY_API_TOKEN to the token of the monday.com user this connection was made with, or connect monday.com again as Grace." }] });
    // Editing the connection checks the token against the user it was made with.
    await expect(service.execute({ action: "configure", providerId: "monday", connectionId: "md", credentialEnv: "STAPLE_MONDAY_API_TOKEN" })).rejects.toMatchObject({ code: "auth" });
    ws.store.db.close();
  });

  it("links a pasted subitem when its parent's board is mapped", async () => {
    const { service, ws, local, api } = setup();
    await service.execute({ action: "configure", providerId: "monday", connectionId: "monday", credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    await service.execute({ action: "map", connectionId: "monday", containerId: BOARD, actor: "ada" });
    const inner = api.getMockImplementation()!;
    api.mockImplementation(async (input: unknown, request?: RequestInit) => {
      const { query, variables } = JSON.parse(String(request?.body)) as { query: string; variables: { id?: string[] } };
      if (query.includes("items(ids:") && variables.id?.[0] === "1900000043") return Response.json({ data: {
        me: { id: USER, name: "Ada", account: { id: ACCOUNT, name: "Acme", slug: "acme" } },
        items: [{ id: "1900000043", name: "Write tests", state: "active", board: { id: "1600000001", name: "Subitems of Roadmap", workspace: null },
          parent_item: { id: ITEM, name: "Ship the importer", board: { id: BOARD } }, column_values: [] }] } });
      return inner(input, request);
    });
    await service.execute({ action: "link", url: `https://${HOST}/boards/1600000001/pulses/1900000043`, ref: local.id, confirmed: true, actor: "ada" });
    expect(ws.store.externalLinks().list(local.id)[0]!.resource).toMatchObject({ key: "1900000043", boardId: BOARD });
    ws.store.db.close();
  });

  it("names the missing connection for a pasted item of an account not connected here", async () => {
    const { service, ws, local } = setup();
    await service.execute({ action: "configure", providerId: "monday", credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    await expect(service.execute({ action: "link", url: `https://other.monday.com/boards/${BOARD}/pulses/${ITEM}`, ref: local.id, confirmed: true, actor: "ada" }))
      .rejects.toMatchObject({ code: "unavailable", message: "No monday.com connection on this computer reads other.monday.com. Connect that account in Settings > Integrations." });
    ws.store.db.close();
  });

  it("keeps the board an item sat on with its saved copy on this machine, never on the wire, even without a status", async () => {
    const { service, ws, local, state } = setup();
    await service.execute({ action: "configure", providerId: "monday", credentialEnv: "STAPLE_MONDAY_API_TOKEN" });
    state.status = false;
    await service.execute({ action: "link", url: ITEM_URL, ref: local.id, confirmed: true, actor: "ada" });
    const id = ws.store.externalLinks().list(local.id)[0]!.resource.id;
    expect(ws.store.externalLinks().resource(id)).toMatchObject({ boardId: BOARD, status: null });
    const shared = ws.store.externalLinks().shareContext(id, true, "ada");
    expect(shared).toMatchObject({ contextShared: true, boardId: BOARD, status: null });
    const payload = resourcePayload(ws.store.db.prepare("SELECT * FROM external_resources WHERE id=?").get(id) as unknown as ResourceRow);
    expect(payload).toMatchObject({ context: { shared: true, status: null } });
    expect(JSON.stringify(payload.context)).not.toContain(BOARD);
    ws.store.db.close();
  });
});
