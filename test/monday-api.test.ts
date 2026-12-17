import { describe, expect, it, vi } from "vitest";
import { MondayApiAdapter, MONDAY_API_VERSION, discoverMonday, type MondayApiConnection } from "../src/core/integrations/monday-api.js";
import { IntegrationReader } from "../src/core/integrations/provider.js";
import { RequestBudget } from "../src/core/integrations/rate-limit.js";

const HOST = "acme.monday.com";
const ACCOUNT = "9100001";
const USER = "4401";
const BOARD = "1800000001";
const OTHER_BOARD = "1800000002";
const ITEM = "1900000042";
const TOKEN = "eyJmonday.fixture.secret";
const config: MondayApiConnection = { id: "monday", providerId: "monday", mode: "api", host: HOST, account: USER, scopeId: ACCOUNT, credentialEnv: "STAPLE_MONDAY_TOKEN" };
const ME = { id: USER, name: "Ada Lovelace", account: { id: ACCOUNT, name: "Acme", slug: "acme" } };

const column = (id: string, type: string, title: string, text: string | null, extra: Record<string, unknown> = {}) => ({ id, type, text, column: { title }, ...extra });
const item = (over: Record<string, unknown> = {}) => ({
  id: ITEM, name: "Ship the importer", state: "active",
  board: { id: BOARD, name: "Roadmap", workspace: { id: "77", name: "Engineering" } },
  group: { id: "topics", title: "This sprint" }, parent_item: null,
  subitems: [{ id: "1900000043", name: "Write tests" }],
  column_values: [
    column("status", "status", "Status", "Done", { label: "Done", index: 1, is_done: true }),
    column("priority", "status", "Priority", "High", { label: "High", index: 2, is_done: false }),
    column("person", "people", "Owner", "Ada Lovelace, Grace Hopper"),
    column("date4", "date", "Due", "2026-12-01"),
    column("long_text", "long_text", "Notes", "Source **context** from monday"),
    column("subitems", "subtasks", "Subitems", "Write tests"),
    column("empty", "text", "Empty", ""),
  ],
  ...over,
});

interface Sent { query: string; variables: Record<string, unknown>; headers: Record<string, string> }
type Route = (sent: Sent) => Response | Promise<Response>;
function clock(start = 1_764_000_000_000) {
  const state = { now: start, slept: [] as number[] };
  return { state, clock: { now: () => state.now, sleep: async (ms: number) => { state.slept.push(ms); state.now += ms; } } };
}
/** A GraphQL route sees each request's query and variables; `me` rides along unless the route answers it. */
function setup(route: Route, options: { token?: string | undefined; me?: unknown } = {}) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: unknown, request?: RequestInit) => {
    expect(String(input)).toBe("https://api.monday.com/v2");
    const body = JSON.parse(String(request?.body)) as { query: string; variables: Record<string, unknown> };
    const one = { ...body, headers: request?.headers as Record<string, string> };
    sent.push(one);
    const response = await route(one);
    if (response.status !== 200 || response.headers.get("x-raw")) return response;
    const payload = await response.json() as { data?: Record<string, unknown>; errors?: unknown };
    return Response.json(payload.data ? { ...payload, data: { me: options.me ?? ME, ...payload.data } } : payload);
  });
  const time = clock();
  const budget = new RequestBudget("monday.com", 1000, time.clock);
  const deps = { fetch: fetch as unknown as typeof globalThis.fetch, credential: () => ("token" in options ? options.token : TOKEN), now: () => new Date(time.state.now), budget: () => budget };
  const adapter = new MondayApiAdapter(config, deps);
  return { adapter, reader: new IntegrationReader(adapter), fetch, sent, time, budget, deps };
}
const data = (value: Record<string, unknown>) => Response.json({ data: value });
const graphqlError = (code: string, extra: Record<string, unknown> = {}) => Response.json({ errors: [{ message: "provider words", extensions: { code, ...extra } }], data: null });

describe("read-only monday.com API adapter", () => {
  it("checks the token with one GraphQL POST carrying the version and the token without Bearer", async () => {
    const { reader, sent, fetch } = setup(() => data({}));
    expect(await reader.validate()).toEqual({ state: "ready", identity: { login: "Ada Lovelace", organization: "Acme" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.query).toContain("me { id name account { id name slug } }");
    expect(sent[0]!.headers).toMatchObject({ authorization: TOKEN, "api-version": MONDAY_API_VERSION });
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "POST", redirect: "error" });
  });

  it("discovers the user, account and address from the token alone", async () => {
    const { deps } = setup(() => data({}));
    expect(await discoverMonday("STAPLE_MONDAY_TOKEN", deps)).toEqual({ account: USER, scopeId: ACCOUNT, host: HOST, login: "Ada Lovelace", organization: "Acme" });
    await expect(discoverMonday("lower case", deps)).rejects.toMatchObject({ code: "validation" });
  });

  it("refuses a token of another user, another account or a renamed address on every read", async () => {
    const other = setup(() => data({}), { me: { ...ME, id: "5501", name: "Grace" } });
    expect(await other.adapter.validate()).toMatchObject({ state: "account_mismatch", identity: { login: "Grace" } });
    const account = setup(() => data({}), { me: { ...ME, account: { ...ME.account, id: "333" } } });
    expect(await account.adapter.validate()).toMatchObject({ state: "forbidden", message: "The API token in STAPLE_MONDAY_TOKEN belongs to a different monday.com account." });
    const renamed = setup(() => data({ items: [item()] }), { me: { ...ME, account: { ...ME.account, slug: "acme-corp" } } });
    await expect(renamed.adapter.readIssue({ providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" }))
      .rejects.toMatchObject({ code: "unavailable", message: expect.stringContaining("acme-corp.monday.com") });
  });

  it("lists boards newest first, without subitem boards or docs, named by workspace", async () => {
    const page1 = [
      ...Array.from({ length: 98 }, (_, i) => ({ id: String(1700000000 + i), name: `Board ${i}`, type: "board", state: "active", workspace: { id: "77", name: "Engineering" } })),
      { id: "1600000001", name: "Subitems of Roadmap", type: "sub_items_board", state: "active", workspace: null },
      { id: "1600000002", name: "Spec", type: "document", state: "active", workspace: null },
    ];
    const { reader, sent } = setup(s => data({ boards: s.variables.page === 1 ? page1 : [{ id: BOARD, name: "Roadmap", type: "board", state: "active", workspace: null }] }));
    const first = await reader.listContainers();
    expect(first.items).toHaveLength(98);
    expect(first.items[0]).toEqual({ id: "1700000000", name: "Engineering / Board 0", url: "https://acme.monday.com/boards/1700000000" });
    expect(sent[0]!.query).toContain("order_by: created_at");
    expect(sent[0]!.variables).toEqual({ limit: 100, page: 1 });
    const second = await reader.listContainers(first.nextCursor!);
    expect(second).toEqual({ items: [{ id: BOARD, name: "Main workspace / Roadmap", url: `https://${HOST}/boards/${BOARD}` }], nextCursor: null });
    expect(sent[1]!.variables).toEqual({ limit: 100, page: 2 });
    await expect(reader.listContainers("forged")).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("reads one board by id and refuses other container kinds", async () => {
    const { reader } = setup(s => data({ boards: s.variables.id && (s.variables.id as string[])[0] === BOARD ? [{ id: BOARD, name: "Roadmap", type: "board", state: "active", workspace: { id: "77", name: "Engineering" } }] : [] }));
    expect(await reader.readContainer(BOARD, "board")).toEqual({ id: BOARD, name: "Engineering / Roadmap", url: `https://${HOST}/boards/${BOARD}` });
    expect(await reader.readContainer(OTHER_BOARD, "board")).toBeNull();
    await expect(reader.readContainer(BOARD, "list")).rejects.toMatchObject({ code: "validation" });
  });

  it("searches one board by name, pages with monday's cursor and finds a typed item id once", async () => {
    const exact = item({ id: "1900000099", name: "Typed by id" });
    const { reader, sent } = setup(s => {
      if (s.query.includes("items(ids:")) return data({ items: [exact] });
      if (s.query.includes("next_items_page")) return data({ next_items_page: { cursor: null, items: [exact, item({ id: "1900000050", name: "Later" })] } });
      return data({ boards: [{ id: BOARD, items_page: { cursor: "MONDAY_CURSOR", items: [item()] } }] });
    });
    const first = await reader.search("issue", { text: "importer", boardId: BOARD });
    expect(first.items.map(i => i.ref.id)).toEqual([ITEM]);
    expect(first.items[0]).toMatchObject({ key: ITEM, url: `https://${HOST}/boards/${BOARD}/pulses/${ITEM}`, boardId: BOARD,
      ref: { providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" }, status: { name: "Done", category: "completed" } });
    expect(sent[0]!.query).toContain("items_page(limit: $limit, query_params: $query)");
    expect(sent[0]!.variables).toEqual({ board: [BOARD], limit: 25, query: { rules: [{ column_id: "name", operator: "contains_text", compare_value: ["importer"] }] } });
    expect(sent).toHaveLength(1);

    const typed = await reader.search("issue", { text: "1900000099", boardId: BOARD });
    expect(typed.items.map(i => i.ref.id)).toEqual(["1900000099", ITEM]);
    const next = await reader.search("issue", { text: "1900000099", boardId: BOARD, cursor: typed.nextCursor! });
    // The item the first page found by id is not shown again.
    expect(next).toEqual({ items: [expect.objectContaining({ ref: expect.objectContaining({ id: "1900000050" }) })], nextCursor: null });
    expect(sent.at(-1)!.variables).toEqual({ cursor: "MONDAY_CURSOR", limit: 25 });
    await expect(reader.search("issue", { text: "other", boardId: BOARD, cursor: typed.nextCursor! })).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("keeps tied updates and pages past older rows to discover changes in the next board group", async () => {
    const updatedSince = "2026-06-01T00:00:00Z";
    const dates = { created_at: "2026-05-31T12:34:56Z", updated_at: updatedSince };
    const active = item({ ...dates, column_values: [
      column("status", "status", "Status", "Ready", { label: "Ready", is_done: false }),
      column("tags", "tags", "Tags", null, { tags: [{ name: "triaged" }, { name: "needs, review" }] }),
    ] });
    const { reader, sent } = setup(s => {
      if (s.variables.cursor === "next-group") return data({ next_items_page: { cursor: null, items: [
        item({ ...dates, id: "1900000053", updated_at: "2026-06-01T00:02:00Z" }),
      ] } });
      if (s.query.includes("next_items_page")) return data({ next_items_page: { cursor: "next-group", items: [
        item({ ...dates, id: "1900000050" }),
        item({ ...dates, id: "1900000051", updated_at: "2026-05-31T23:59:59Z" }),
        item({ ...dates, id: "1900000052", updated_at: "2026-06-01T00:03:00Z" }),
      ] } });
      return data({ boards: [{ id: BOARD, items_page: { cursor: "more", items: [active] } }] });
    });
    const query = { text: "", boardId: BOARD, updatedSince };
    const first = await reader.search("issue", query);
    expect(first.items[0]?.discovery).toEqual({ openedAt: "2026-05-31T12:34:56.000Z", active: true, labels: ["triaged", "needs, review"] });
    expect(first.items[0]?.body).toBeNull();
    expect(sent[0]?.variables.query).toEqual({ order_by: [{ column_id: "__last_updated__", direction: "desc" }] });
    const second = await reader.search("issue", { ...query, cursor: first.nextCursor! });
    expect(second.items.map(i => [i.ref.id, i.discovery?.active])).toEqual([["1900000050", false], ["1900000052", false]]);
    expect(second.nextCursor).toBeTruthy();
    expect(sent[1]?.variables).toEqual({ cursor: "more", limit: 25 });
    const third = await reader.search("issue", { ...query, cursor: second.nextCursor! });
    expect(third.items.map(i => i.ref.id)).toEqual(["1900000053"]);
    expect(third.nextCursor).toBeNull();
    expect(sent[2]?.variables).toEqual({ cursor: "next-group", limit: 25 });
    for (const request of sent) {
      expect(request.query).toContain("created_at");
      expect(request.query).toContain("updated_at");
      expect(request.query).toContain("TagsValue");
    }
    await expect(reader.search("issue", { ...query, updatedSince: "2026-06-02T00:00:00Z", cursor: first.nextCursor! }))
      .rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("keeps uncertain completion in review without exposing matching tags to automation", async () => {
    const updatedSince = "2026-06-01T00:00:00Z";
    const items = [null, undefined].map((is_done, i) => item({
      id: `190000005${i}`, created_at: updatedSince, updated_at: updatedSince,
      column_values: [
        column("status", "status", "Status", "Done", { label: "Done", is_done }),
        column("tags", "tags", "Tags", null, { tags: [{ name: "triaged" }] }),
      ],
    }));
    const { reader } = setup(() => data({ boards: [{ id: BOARD, items_page: { cursor: null, items } }] }));
    const page = await reader.search("issue", { text: "", boardId: BOARD, updatedSince });
    expect(page.items.map(i => [i.discovery?.active, i.discovery?.labels])).toEqual([[true, undefined], [true, undefined]]);
  });

  it("rejects date-only or typed monday.com discovery before reading the board", async () => {
    const { reader, sent } = setup(() => data({}));
    for (const query of [{ text: "", updatedSince: "2026-06-01" }, { text: "name", updatedSince: "2026-06-01T00:00:00Z" }]) {
      await expect(reader.search("issue", { ...query, boardId: BOARD })).rejects.toMatchObject({ code: "validation" });
    }
    expect(sent).toHaveLength(0);
  });

  it("treats a board without a status as active and an absent tag column as unsupported", async () => {
    const dates = { created_at: "2026-06-01T00:00:00Z", updated_at: "2026-06-01T00:00:00Z" };
    const active = item({ ...dates, column_values: [] });
    const { reader } = setup(() => data({ boards: [{ id: BOARD, items_page: { cursor: null, items: [active] } }] }));
    const page = await reader.search("issue", { text: "", boardId: BOARD, updatedSince: dates.updated_at });
    expect(page.items[0]?.discovery).toMatchObject({ active: true });
    expect(page.items[0]?.discovery?.labels).toBeUndefined();
  });

  it("refuses an incomplete board discovery page without affecting ordinary searches", async () => {
    const { reader } = setup(() => data({ boards: [{ id: BOARD, items_page: { cursor: null, items: [item()] } }] }));
    await expect(reader.search("issue", { text: "", boardId: BOARD, updatedSince: "2026-06-01T00:00:00Z" }))
      .rejects.toMatchObject({ code: "unavailable" });
    expect((await reader.search("issue", { text: "", boardId: BOARD })).items[0]?.discovery).toBeUndefined();
  });

  it("stops before advancing a checkpoint when the provider substitutes a different board", async () => {
    const updatedSince = "2026-06-01T00:00:00Z";
    const dates = { created_at: updatedSince, updated_at: updatedSince };
    for (const [id, board] of [[BOARD, OTHER_BOARD], [OTHER_BOARD, BOARD]]) {
      const source = item({ ...dates, board: { id: board, name: "Elsewhere" } });
      const { reader } = setup(() => data({ boards: [{ id, items_page: { cursor: null, items: [source] } }] }));
      await expect(reader.search("issue", { text: "", boardId: BOARD, updatedSince })).rejects.toMatchObject({ code: "unavailable" });
    }
  });

  it("lists a board's items without a filter when no text is typed, and needs a board", async () => {
    const { reader, sent } = setup(() => data({ boards: [{ id: BOARD, items_page: { cursor: null, items: [item()] } }] }));
    expect((await reader.search("issue", { text: "", boardId: BOARD })).items).toHaveLength(1);
    expect(sent[0]!.query).not.toContain("query_params");
    expect(sent[0]!.variables).toEqual({ board: [BOARD], limit: 25 });
    await expect(reader.search("issue", { text: "x" })).rejects.toMatchObject({ code: "validation" });
    await expect(reader.search("issue", { text: "x", boardId: BOARD, listId: "1" })).rejects.toMatchObject({ code: "validation" });
  });

  it("resolves a pasted pulse URL, with or without a view, and an item id in the account", async () => {
    const { reader } = setup(s => data({ items: (s.variables.id as string[])[0] === ITEM ? [item()] : [] }));
    const expected = { ref: { providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" }, key: ITEM, url: `https://${HOST}/boards/${BOARD}/pulses/${ITEM}` };
    expect(await reader.resolve({ url: `https://${HOST}/boards/${BOARD}/pulses/${ITEM}` })).toEqual(expected);
    expect(await reader.resolve({ url: `https://${HOST}/boards/${BOARD}/views/123/pulses/${ITEM}?term=x` })).toEqual(expected);
    expect(await reader.resolve({ key: `#${ITEM}`, containerId: ACCOUNT })).toEqual(expected);
    expect(await reader.resolve({ key: "1900000077", containerId: ACCOUNT })).toBeNull();
    await expect(reader.resolve({ url: `https://${HOST}/boards/${BOARD}` })).rejects.toMatchObject({ code: "validation" });
    await expect(reader.resolve({ url: `https://other.monday.com/boards/${BOARD}/pulses/${ITEM}` })).rejects.toMatchObject({ code: "validation" });
    await expect(reader.resolve({ key: "abc", containerId: ACCOUNT })).rejects.toMatchObject({ code: "validation" });
  });

  it("reads an item with its long text as the description and monday's own context, keeping its identity across boards", async () => {
    let board = BOARD;
    const { reader } = setup(() => data({ items: [item({ board: { id: board, name: board === BOARD ? "Roadmap" : "Archive", workspace: null } })] }));
    const ref = { providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" as const };
    const read = await reader.read(ref);
    expect(read.title).toBe("Ship the importer");
    expect(read.body).toBe([
      "Source **context** from monday", "", "---", "", "**monday.com**", "",
      "- Board: Main workspace / Roadmap", "- Group: This sprint", "- Status: Done (done)",
      "- Priority: High", "- Owner: Ada Lovelace, Grace Hopper", "- Due: 2026-12-01", "- Subitems: 1900000043 Write tests",
    ].join("\n"));
    board = OTHER_BOARD;
    const moved = await reader.read(ref);
    expect(moved).toMatchObject({ ref, boardId: OTHER_BOARD, url: `https://${HOST}/boards/${OTHER_BOARD}/pulses/${ITEM}` });
  });

  it("files a subitem under its parent's board, not the hidden subitems board it sits on", async () => {
    const subitem = item({ id: "1900000043", name: "Write tests", board: { id: "1600000001", name: "Subitems of Roadmap", workspace: null },
      parent_item: { id: ITEM, name: "Ship the importer", board: { id: BOARD } }, subitems: [], column_values: [] });
    const { reader } = setup(() => data({ items: [subitem] }));
    const read = await reader.read({ providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: "1900000043", kind: "issue" });
    expect(read).toMatchObject({ boardId: BOARD, url: `https://${HOST}/boards/1600000001/pulses/1900000043` });
    expect(read.body).toContain(`- Parent: ${ITEM} Ship the importer`);
  });

  it("keeps a second long-text column as context beside the one used as the description", async () => {
    const { reader } = setup(() => data({ items: [item({ subitems: [], column_values: [
      column("long_text", "long_text", "Notes", "The description"), column("long_text2", "long_text", "Acceptance", "Imports 1 GB in a minute")] })] }));
    const read = await reader.read({ providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" });
    expect(read.body).toMatch(/^The description\n/);
    expect(read.body).toContain("- Acceptance: Imports 1 GB in a minute");
    expect(read.body).not.toContain("- Notes:");
  });

  it("reads an item with no status column as having no status, and a missing item as not found", async () => {
    const { reader } = setup(s => data({ items: (s.variables.id as string[])[0] === ITEM ? [item({ column_values: [], subitems: [] })] : [] }));
    const ref = { providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" as const };
    expect(await reader.read(ref)).toMatchObject({ status: null, body: "**monday.com**\n\n- Board: Engineering / Roadmap\n- Group: This sprint" });
    await expect(reader.read({ ...ref, id: "1900000077" })).rejects.toMatchObject({ code: "not_found" });
    await expect(reader.read({ ...ref, containerId: BOARD })).rejects.toMatchObject({ code: "validation" });
  });

  it("maps HTTP and GraphQL failures to the shared taxonomy without passing provider words on", async () => {
    const cases: Array<[() => Response, string]> = [
      [() => new Response("{}", { status: 401 }), "auth"],
      [() => graphqlError("UserUnauthorizedException", { status_code: 403 }), "forbidden"],
      [() => graphqlError("missingRequiredPermissions"), "forbidden"],
      [() => Response.json({ errors: [{ message: "provider words", extensions: { code: "USER_ACCESS_DENIED" } }] }, { status: 403 }), "forbidden"],
      [() => graphqlError("ResourceNotFoundException", { status_code: 404 }), "not_found"],
      [() => graphqlError("InvalidArgumentException"), "validation"],
      [() => graphqlError("CursorExpiredError"), "cursor_invalid"],
      [() => graphqlError("maxComplexityExceeded"), "unavailable"],
      [() => graphqlError("SomethingNew"), "unavailable"],
      [() => new Response("oops", { status: 500, headers: { "x-raw": "1" } }), "unavailable"],
      [() => new Response("not json", { status: 200, headers: { "x-raw": "1" } }), "unavailable"],
    ];
    for (const [response, code] of cases) {
      const { adapter } = setup(response);
      const error = await adapter.readIssue({ providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" }).catch(e => e);
      expect(error).toMatchObject({ code });
      expect(String(error.message)).not.toContain("provider words");
    }
    const old = setup(() => Response.json({ error_code: "ResourceNotFoundException", status_code: 404, error_message: "provider words" }));
    await expect(old.adapter.readIssue({ providerId: "monday", host: HOST, scopeId: ACCOUNT, containerId: ACCOUNT, id: ITEM, kind: "issue" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("treats a complexity or rate error as rate_limited with monday's own retry time, and teaches the shared budget", async () => {
    const { adapter, budget } = setup(() => graphqlError("COMPLEXITY_BUDGET_EXHAUSTED", { retry_in_seconds: 30 }));
    await expect(adapter.validate()).resolves.toMatchObject({ state: "rate_limited", retryAfterSeconds: 30 });
    await expect(budget.take()).rejects.toMatchObject({ code: "rate_limited", detail: { retryAfterSeconds: 30 } });

    let calls = 0;
    const short = setup(() => (++calls === 1 ? graphqlError("COMPLEXITY_BUDGET_EXHAUSTED", { retry_in_seconds: 2 }) : data({})));
    expect(await short.adapter.validate()).toMatchObject({ state: "ready" });
    expect(short.time.state.slept).toEqual([2000]);

    const daily = setup(() => graphqlError("DAILY_LIMIT_EXCEEDED", { error_data: { retry_in_seconds: 3600 } }));
    expect(await daily.adapter.validate()).toMatchObject({ state: "rate_limited", message: "monday.com's daily request limit is reached.", retryAfterSeconds: 3600 });

    const http = setup(() => new Response("{}", { status: 429, headers: { "retry-after": "40", "x-raw": "1" } }));
    expect(await http.adapter.validate()).toMatchObject({ state: "rate_limited", retryAfterSeconds: 40 });
  });

  it("reads monday's own retry time from the body of an HTTP 429, as monday.com sends rate limits today", async () => {
    let calls = 0;
    const brief = setup(() => (++calls === 1
      ? Response.json({ errors: [{ message: "provider words", extensions: { code: "COMPLEXITY_BUDGET_EXHAUSTED", retry_in_seconds: 2 } }] }, { status: 429 })
      : data({})));
    // Waited the two seconds monday.com asked for, not a whole minute, and the retry succeeded.
    expect(await brief.adapter.validate()).toMatchObject({ state: "ready" });
    expect(brief.time.state.slept).toEqual([2000]);
    const daily = setup(() => Response.json({ errors: [{ extensions: { code: "DAILY_LIMIT_EXCEEDED", retry_in_seconds: 3600 } }] }, { status: 429 }));
    expect(await daily.adapter.validate()).toMatchObject({ state: "rate_limited", message: "monday.com's daily request limit is reached.", retryAfterSeconds: 3600 });
  });

  it("needs the token where Staple runs, never echoes it, and reports a network failure as offline", async () => {
    const missing = setup(() => data({}), { token: undefined });
    expect(await missing.adapter.validate()).toEqual({ state: "unauthenticated", message: "STAPLE_MONDAY_TOKEN isn't set where Staple runs." });
    expect(missing.fetch).not.toHaveBeenCalled();
    const offline = setup(() => { throw new TypeError("fetch failed"); });
    const health = await offline.adapter.validate();
    expect(health).toMatchObject({ state: "offline" });
    expect(JSON.stringify(health)).not.toContain(TOKEN);
  });
});
