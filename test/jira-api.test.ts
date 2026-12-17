import { describe, expect, it, vi } from "vitest";
import { JiraApiAdapter, discoverJira, jiraSite, type JiraApiConnection } from "../src/core/integrations/jira-api.js";
import { adfToMarkdown } from "../src/core/integrations/jira-adf.js";
import { IntegrationReader } from "../src/core/integrations/provider.js";
import { RequestBudget } from "../src/core/integrations/rate-limit.js";

const HOST = "acme.atlassian.net";
const CLOUD = "3f2c1a9e-5b6d-4e7f-8a9b-0c1d2e3f4a5b";
const USER = "712020:aa11bb22-cc33-dd44-ee55-ff6677889900";
const EMAIL = "ada@example.com";
const TOKEN = "ATATT3x.jira.fixture.secret";
const PROJECT = "10001";
const OTHER_PROJECT = "10002";
const ISSUE = "20042";
const GATEWAY = `https://api.atlassian.com/ex/jira/${CLOUD}`;
const config: JiraApiConnection = { id: "jira", providerId: "jira", mode: "api", host: HOST, scopeId: CLOUD, account: USER, email: EMAIL, credentialEnv: "STAPLE_JIRA_API_TOKEN" };
const MYSELF = { accountId: USER, displayName: "Ada Lovelace", accountType: "atlassian" };

const description = {
  type: "doc", version: 1, content: [
    { type: "paragraph", content: [{ type: "text", text: "Source " }, { type: "text", text: "context", marks: [{ type: "strong" }] }, { type: "text", text: " from Jira" }] },
    { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }] },
    { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "const x = 1;" }] },
  ],
};
const issue = (over: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => ({
  id: ISSUE, key: "ENG-42",
  fields: {
    summary: "Ship the importer", description,
    status: { id: "3", name: "In Progress", statusCategory: { key: "indeterminate" } },
    issuetype: { name: "Story" }, priority: { name: "High" }, resolution: null,
    assignee: { displayName: "Ada Lovelace" }, reporter: { displayName: "Grace Hopper" },
    labels: ["importer", "q4"], components: [{ name: "Sync" }], fixVersions: [{ name: "1.4" }], duedate: "2026-12-01",
    parent: { key: "ENG-1", fields: { summary: "Importer epic" } },
    subtasks: [{ key: "ENG-43", fields: { summary: "Write tests", status: { name: "To Do" } } }],
    issuelinks: [{ type: { inward: "is blocked by", outward: "blocks" }, outwardIssue: { key: "OPS-7" } }],
    project: { id: PROJECT, key: "ENG", name: "Engineering" },
    ...fields,
  },
  ...over,
});

interface Sent { url: URL; headers: Record<string, string> }
type Route = (sent: Sent) => Response | Promise<Response>;
function clock(start = 1_764_000_000_000) {
  const state = { now: start, slept: [] as number[] };
  return { state, clock: { now: () => state.now, sleep: async (ms: number) => { state.slept.push(ms); state.now += ms; } } };
}
/** `/myself` and the site's tenant_info answer unless the route does. */
function setup(route: Route, options: { token?: string | undefined; myself?: unknown; tenant?: unknown } = {}) {
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: unknown, request?: RequestInit) => {
    const one = { url: new URL(String(input)), headers: (request?.headers ?? {}) as Record<string, string> };
    sent.push(one);
    const answered = await route(one);
    if (answered.status !== 404 || !answered.headers.get("x-fallthrough")) return answered;
    if (one.url.href === `https://${HOST}/_edge/tenant_info`) return Response.json(options.tenant ?? { cloudId: CLOUD });
    if (one.url.pathname.endsWith("/rest/api/3/myself")) return Response.json(options.myself ?? MYSELF);
    return new Response("{}", { status: 404 });
  });
  const time = clock();
  const budget = new RequestBudget("Jira", 100, time.clock);
  const deps = { fetch: fetch as unknown as typeof globalThis.fetch, credential: () => ("token" in options ? options.token : TOKEN), now: () => new Date(time.state.now), budget: () => budget };
  const adapter = new JiraApiAdapter(config, deps);
  return { adapter, reader: new IntegrationReader(adapter), fetch, sent, time, deps };
}
const fallthrough = () => new Response("{}", { status: 404, headers: { "x-fallthrough": "1" } });
const reads = (sent: Sent[]) => sent.filter(s => !s.url.pathname.endsWith("/myself") && !s.url.pathname.endsWith("/tenant_info"));

describe("Jira sites", () => {
  it("takes a site name, address or URL and refuses anything that is not an Atlassian site", () => {
    expect(jiraSite("acme")).toBe(HOST);
    expect(jiraSite(" Acme.Atlassian.net ")).toBe(HOST);
    expect(jiraSite("https://acme.atlassian.net/jira/software/projects/ENG/boards/1")).toBe(HOST);
    expect(jiraSite("acme.atlassian.net/jira/software/projects/ENG")).toBe(HOST);
    for (const bad of ["", "acme.example.com", "https://acme.atlassian.net.evil.com", "http://acme.atlassian.net", "a b", "https://user:pw@acme.atlassian.net"]) {
      expect(() => jiraSite(bad), bad).toThrow(/Atlassian site/);
    }
  });
});

describe("read-only Jira Cloud API adapter", () => {
  it("sends the token only to the Atlassian gateway, with Basic email:token, and checks the user once per adapter", async () => {
    const { reader, sent, fetch } = setup(s => s.url.pathname.endsWith("/project/search") ? Response.json({ values: [], isLast: true }) : fallthrough());
    expect(await reader.validate()).toEqual({ state: "ready", identity: { login: "Ada Lovelace", organization: HOST } });
    await reader.listContainers();
    const authenticated = sent.filter(s => s.headers.authorization);
    expect(authenticated.every(s => s.url.origin === "https://api.atlassian.com" && s.url.pathname.startsWith(`/ex/jira/${CLOUD}/rest/api/3/`))).toBe(true);
    expect(authenticated[0]!.headers.authorization).toBe(`Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}`);
    // The site itself is only asked which tenant it is, without a credential.
    expect(sent.filter(s => s.url.host === HOST).every(s => !s.headers.authorization)).toBe(true);
    expect(sent.filter(s => s.url.pathname.endsWith("/myself"))).toHaveLength(1);
    expect(fetch.mock.calls.every(([, r]) => (r as RequestInit).redirect === "error")).toBe(true);
  });

  it("discovers the site's cloud id and the token's user", async () => {
    const { deps, sent } = setup(fallthrough);
    expect(await discoverJira("acme", EMAIL, "STAPLE_JIRA_API_TOKEN", deps)).toEqual({ host: HOST, scopeId: CLOUD, account: USER, login: "Ada Lovelace", route: "gateway" });
    expect(sent[0]!.url.href).toBe(`https://${HOST}/_edge/tenant_info`);
    await expect(discoverJira("acme", EMAIL, "lower case", deps)).rejects.toMatchObject({ code: "validation" });
    await expect(discoverJira("acme", "not an email", "STAPLE_JIRA_API_TOKEN", deps)).rejects.toMatchObject({ code: "validation" });
    const unknown = setup(s => s.url.pathname === "/_edge/tenant_info" ? new Response("not found", { status: 404 }) : fallthrough());
    await expect(discoverJira("acme", EMAIL, "STAPLE_JIRA_API_TOKEN", unknown.deps)).rejects.toMatchObject({ code: "not_found", message: expect.stringContaining("acme.atlassian.net") });
  });

  it("refuses a token of another user, and a site that now belongs to another tenant", async () => {
    const other = setup(fallthrough, { myself: { ...MYSELF, accountId: "557058:other", displayName: "Grace" } });
    expect(await other.adapter.validate()).toMatchObject({ state: "account_mismatch", identity: { login: "Grace" } });
    await expect(other.reader.readContainer(PROJECT, "project")).rejects.toMatchObject({ code: "auth", detail: { reason: "account_mismatch" } });
    expect(reads(other.sent)).toHaveLength(0);
    const moved = setup(fallthrough, { tenant: { cloudId: "00000000-0000-4000-8000-000000000000" } });
    expect(await moved.adapter.validate()).toMatchObject({ state: "unavailable", message: expect.stringContaining("Connect Jira again") });
  });

  it("maps provider failures to Staple's own words, never Jira's", async () => {
    // Fresh responses each time: a cloned body's cancel waits on its twin.
    const words = () => JSON.stringify({ errorMessages: ["provider words"] });
    const cases: Array<[() => Response, string]> = [
      [() => new Response(words(), { status: 401 }), "auth"],
      [() => new Response(words(), { status: 403 }), "forbidden"],
      [() => new Response(words(), { status: 400 }), "validation"],
      [() => new Response("gone", { status: 410 }), "unavailable"],
      [() => new Response("busy", { status: 503 }), "unavailable"],
    ];
    for (const [response, code] of cases) {
      const { reader } = setup(s => s.url.pathname.endsWith(`/issue/${ISSUE}`) ? response() : fallthrough());
      const error = await reader.read({ providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" }).catch((e: unknown) => e) as Error;
      expect(error, code).toMatchObject({ code });
      expect(error.message).not.toContain("provider words");
    }
    const missing = setup(() => new Response("{}", { status: 401 }), { token: undefined });
    expect(await missing.adapter.validate()).toMatchObject({ state: "unauthenticated", message: "STAPLE_JIRA_API_TOKEN isn't set where Staple runs." });
    expect(missing.fetch.mock.calls.filter(([, r]) => (r as RequestInit).headers && ((r as RequestInit).headers as Record<string, string>).authorization)).toHaveLength(0);
    const offline = setup(() => { throw new TypeError("fetch failed"); });
    expect(await offline.adapter.validate()).toMatchObject({ state: "offline" });
  });

  it("waits out a short 429 once, and reports a long one with Jira's retry time", async () => {
    let calls = 0;
    const short = setup(s => s.url.pathname.endsWith("/project/search")
      ? (++calls === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "2" } }) : Response.json({ values: [], isLast: true }))
      : fallthrough());
    expect(await short.reader.listContainers()).toEqual({ items: [], nextCursor: null });
    expect(short.time.state.slept).toEqual([2000]);
    const long = setup(s => s.url.pathname.endsWith("/project/search") ? new Response("{}", { status: 429, headers: { "retry-after": "120" } }) : fallthrough());
    await expect(long.reader.listContainers()).rejects.toMatchObject({ code: "rate_limited", detail: { retryAfterSeconds: 120 } });
  });

  it("lists projects by name, pages them, and reads one by id", async () => {
    const { reader, sent } = setup(s => {
      if (s.url.pathname.endsWith("/project/search")) {
        const start = Number(s.url.searchParams.get("startAt"));
        return Response.json(start === 0
          ? { values: [{ id: PROJECT, key: "ENG", name: "Engineering" }], isLast: false, startAt: 0, maxResults: 1 }
          : { values: [{ id: OTHER_PROJECT, key: "OPS", name: "Operations" }], isLast: true, startAt: 1, maxResults: 1 });
      }
      if (s.url.pathname.endsWith(`/project/${PROJECT}`)) return Response.json({ id: PROJECT, key: "ENG", name: "Engineering" });
      return fallthrough();
    });
    const first = await reader.listContainers();
    expect(first.items).toEqual([{ id: PROJECT, name: "ENG · Engineering", url: `https://${HOST}/browse/ENG` }]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect((await reader.listContainers(first.nextCursor!)).items).toEqual([{ id: OTHER_PROJECT, name: "OPS · Operations", url: `https://${HOST}/browse/OPS` }]);
    expect(sent.find(s => s.url.pathname.endsWith("/project/search"))!.url.searchParams.get("orderBy")).toBe("name");
    await expect(reader.listContainers("forged")).rejects.toMatchObject({ code: "cursor_invalid" });
    expect(await reader.readContainer(PROJECT, "project")).toEqual({ id: PROJECT, name: "ENG · Engineering", url: `https://${HOST}/browse/ENG` });
    expect(await reader.readContainer("10404", "project")).toBeNull();
    await expect(reader.readContainer(PROJECT, "board")).rejects.toMatchObject({ code: "validation" });
  });

  it("reads an issue by id: the site is its container, its project rides along, ADF becomes markdown", async () => {
    const { reader, sent } = setup(s => s.url.pathname.endsWith(`/issue/${ISSUE}`) ? Response.json(issue()) : fallthrough());
    const item = await reader.read({ providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" });
    expect(item).toMatchObject({
      ref: { providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" },
      key: "ENG-42", url: `https://${HOST}/browse/ENG-42`, title: "Ship the importer", projectId: PROJECT,
      status: { id: "3", name: "In Progress", category: "started" },
    });
    expect(item.body).toContain("Source **context** from Jira\n\n- one\n\n```ts\nconst x = 1;\n```");
    expect(item.body).toContain("**Jira**");
    for (const line of ["- Project: ENG · Engineering", "- Type: Story", "- Status: In Progress", "- Priority: High", "- Assignee: Ada Lovelace", "- Reporter: Grace Hopper",
      "- Labels: importer, q4", "- Components: Sync", "- Fix versions: 1.4", "- Due: 2026-12-01", "- Parent: ENG-1 Importer epic", "- Subtasks: ENG-43 Write tests (To Do)", "- blocks: OPS-7"]) {
      expect(item.body).toContain(line);
    }
    expect(sent.find(s => s.url.pathname.endsWith(`/issue/${ISSUE}`))!.url.searchParams.get("fields")).toContain("summary");
    const statuses = [["new", "unstarted"], ["done", "completed"], ["undefined", undefined]] as const;
    for (const [key, category] of statuses) {
      const one = setup(s => s.url.pathname.endsWith(`/issue/${ISSUE}`) ? Response.json(issue({}, { status: { id: "1", name: "X", statusCategory: { key } }, description: null })) : fallthrough());
      const read = await one.reader.read({ providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" });
      expect(read.status).toEqual({ id: "1", name: "X", ...(category ? { category } : {}) });
      expect(read.body!.startsWith("**Jira**")).toBe(true);
    }
    const wrong = setup(s => s.url.pathname.endsWith(`/issue/${ISSUE}`) ? Response.json(issue({ id: "99999" })) : fallthrough());
    await expect(wrong.reader.read({ providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(wrong.reader.read({ providerId: "jira", host: HOST, scopeId: CLOUD, containerId: "other", id: ISSUE, kind: "issue" })).rejects.toMatchObject({ code: "validation" });
  });

  it("resolves browse and selectedIssue URLs and a typed key; an unknown issue is null", async () => {
    const { reader, sent } = setup(s => {
      if (s.url.pathname.endsWith("/issue/ENG-42")) return Response.json(issue());
      if (s.url.pathname.endsWith("/issue/ENG-404")) return new Response(JSON.stringify({ errorMessages: ["Issue does not exist or you do not have permission to see it."] }), { status: 404 });
      return fallthrough();
    });
    const expected = { ref: { providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" }, key: "ENG-42", url: `https://${HOST}/browse/ENG-42` };
    expect(await reader.resolve({ url: `https://${HOST}/browse/ENG-42` })).toMatchObject(expected);
    expect(await reader.resolve({ url: `https://${HOST}/jira/software/projects/ENG/boards/1?selectedIssue=ENG-42` })).toMatchObject(expected);
    expect(await reader.resolve({ key: "eng-42", containerId: CLOUD })).toMatchObject(expected);
    expect(await reader.resolve({ key: "ENG-404", containerId: CLOUD })).toBeNull();
    expect(sent.some(s => s.url.pathname.endsWith("/issue/ENG-42"))).toBe(true);
    for (const url of [`https://${HOST}/browse/`, `https://${HOST}/jira/your-work`, `https://other.atlassian.net/browse/ENG-42`]) {
      await expect(reader.resolve({ url }), url).rejects.toMatchObject({ code: "validation" });
    }
    await expect(reader.resolve({ key: "not a key", containerId: CLOUD })).rejects.toMatchObject({ code: "validation" });
    await expect(reader.resolve({ key: "ENG-42", containerId: "10001" })).rejects.toMatchObject({ code: "validation" });
  });

  it("searches one project with bounded JQL, puts a typed key first, and pages with a bound cursor", async () => {
    const { reader, sent } = setup(s => {
      if (s.url.pathname.endsWith("/search/jql")) {
        return Response.json(s.url.searchParams.get("nextPageToken")
          ? { issues: [issue({ id: "20043", key: "ENG-43" })], isLast: true }
          : { issues: [issue({ id: "20044", key: "ENG-44" }), issue()], nextPageToken: "tok-2", isLast: false });
      }
      if (s.url.pathname.endsWith("/issue/ENG-42")) return Response.json(issue());
      return fallthrough();
    });
    const page = await reader.search("issue", { text: "ENG-42", projectId: PROJECT });
    expect(page.items.map(i => i.key)).toEqual(["ENG-42", "ENG-44"]);
    const jql = sent.find(s => s.url.pathname.endsWith("/search/jql"))!.url.searchParams;
    expect(jql.get("jql")).toBe(`project = ${PROJECT} AND text ~ "eng 42" ORDER BY updated DESC`);
    expect(jql.get("maxResults")).toBe("25");
    expect(jql.get("fields")).toContain("status");
    const next = await reader.search("issue", { text: "ENG-42", projectId: PROJECT, cursor: page.nextCursor! });
    expect(next).toMatchObject({ items: [{ key: "ENG-43" }], nextCursor: null });
    expect(sent.filter(s => s.url.pathname.endsWith("/search/jql")).at(-1)!.url.searchParams.get("nextPageToken")).toBe("tok-2");
    // A cursor is bound to its query and its connection.
    await expect(reader.search("issue", { text: "other", projectId: PROJECT, cursor: page.nextCursor! })).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("discovers tied Jira updates across pages with the original opening instant and workflow category", async () => {
    const updatedSince = "2026-11-24T12:22:33.456Z", created = "2026-11-23T04:05:06.000-0500";
    const query = { text: "", projectId: PROJECT, updatedSince };
    const { reader, sent } = setup(s => {
      if (!s.url.pathname.endsWith("/search/jql")) return fallthrough();
      return Response.json(s.url.searchParams.get("nextPageToken")
        ? { issues: [issue({}, { created, status: { id: "9", name: "Delivered", statusCategory: { key: "done" } } })], isLast: true }
        : { issues: [issue({ id: "20044", key: "ENG-44" }, { created }), issue({ id: "20043", key: "ENG-43" }, { created, status: null })],
            nextPageToken: "cursor", isLast: false });
    });
    const first = await reader.search("issue", query);
    const second = await reader.search("issue", { ...query, cursor: first.nextCursor! });
    const openedAt = "2026-11-23T09:05:06.000Z";
    expect(first.items[0]!.body).toBeNull();
    expect(first.items[0]!.discovery).toEqual({ openedAt, active: true, labels: ["importer", "q4"] });
    expect(first.items[1]!.discovery).toEqual({ openedAt, active: true });
    expect(second.items).toMatchObject([{ ref: { id: ISSUE }, discovery: { openedAt, active: false } }]);
    expect(second.nextCursor).toBeNull();
    for (const { url } of reads(sent)) {
      expect(url.searchParams.get("jql")).toContain(`project = ${PROJECT} AND updated >= ${Date.parse(updatedSince)}`);
      expect(url.searchParams.get("fields")).not.toContain("description");
      expect(url.searchParams.get("fields")!.split(",")).toEqual(expect.arrayContaining(["created", "labels", "status"]));
    }
    await expect(reader.search("issue", { ...query, updatedSince: openedAt, cursor: first.nextCursor! })).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("rejects Jira search warnings during discovery even on a successful last page", async () => {
    const updatedSince = "2026-11-24T12:22:33Z";
    const warnings = [{ type: "INGESTION_LIMIT_EXCEEDED", message: "Search results truncated." }];
    const { reader } = setup(s => s.url.pathname.endsWith("/search/jql")
      ? Response.json({ issues: [issue({}, { created: updatedSince })], isLast: true, warnings }) : fallthrough());
    const query = { text: "", projectId: PROJECT };
    await expect(reader.search("issue", { ...query, updatedSince })).rejects.toMatchObject({ code: "unavailable" });
    expect((await reader.search("issue", query)).items).toHaveLength(1);
    warnings.length = 0;
    expect((await reader.search("issue", { ...query, updatedSince })).items).toHaveLength(1);
  });

  it("fails discovery on missing creation time or pagination token rather than advancing the checkpoint", async () => {
    for (const page of [{ issues: [issue()], isLast: true }, { issues: [], isLast: false },
      { issues: [issue({}, { created: "2026-11-23T04:05:06-9999" })], isLast: true }]) {
      const { reader } = setup(s => s.url.pathname.endsWith("/search/jql") ? Response.json(page) : fallthrough());
      await expect(reader.search("issue", { text: "", projectId: PROJECT, updatedSince: "2026-11-24T12:22:33Z" })).rejects.toMatchObject({ code: "unavailable" });
    }
  });

  it("strips JQL syntax from search text, searches everything with no text, and refuses other scopes", async () => {
    const { reader, sent } = setup(s => s.url.pathname.endsWith("/search/jql") ? Response.json({ issues: [], isLast: true }) : fallthrough());
    await reader.search("issue", { text: 'a "quoted" (x) OR y* \\ z', projectId: PROJECT });
    await reader.search("issue", { text: "  ", projectId: PROJECT });
    const jqls = sent.filter(s => s.url.pathname.endsWith("/search/jql")).map(s => s.url.searchParams.get("jql"));
    expect(jqls).toEqual([`project = ${PROJECT} AND text ~ "a quoted x or y z" ORDER BY updated DESC`, `project = ${PROJECT} ORDER BY updated DESC`]);
    await expect(reader.search("issue", { text: "x" })).rejects.toMatchObject({ code: "validation" });
    await expect(reader.search("issue", { text: "x", projectId: "ENG" })).rejects.toMatchObject({ code: "validation" });
    await expect(reader.search("issue", { text: "x", projectId: PROJECT, boardId: "1" })).rejects.toMatchObject({ code: "validation" });
    await expect(reader.search("pull_request", { text: "x", projectId: PROJECT })).rejects.toMatchObject({ code: "protocol_unsupported" });
    // An issue the search returned from another project is not this project's.
    const leaky = setup(s => s.url.pathname.endsWith("/search/jql") ? Response.json({ issues: [issue({}, { project: { id: OTHER_PROJECT, key: "OPS", name: "Ops" } })], isLast: true }) : fallthrough());
    await expect(leaky.reader.search("issue", { text: "x", projectId: PROJECT })).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("review fixes", () => {
  it("falls back to the site's own address for a token the gateway refuses, and reads through it from then on", async () => {
    const gatewayRefuses = (s: Sent) => s.url.host === "api.atlassian.com" ? new Response("{}", { status: 401 })
      : s.url.href === `https://${HOST}/rest/api/3/myself` ? Response.json(MYSELF)
      : s.url.href.startsWith(`https://${HOST}/rest/api/3/project/search`) ? Response.json({ values: [], isLast: true }) : fallthrough();
    const { deps, sent } = setup(gatewayRefuses);
    expect(await discoverJira("acme", EMAIL, "STAPLE_JIRA_API_TOKEN", deps)).toMatchObject({ account: USER, route: "site" });
    const site = new JiraApiAdapter({ ...config, route: "site" }, deps);
    await new IntegrationReader(site).listContainers();
    expect(sent.filter(s => s.headers.authorization).map(s => s.url.host)).toEqual(["api.atlassian.com", HOST, HOST, HOST]);
    // Refused at both: the gateway's answer stands. Unset: nothing is tried twice.
    const both = setup(s => s.url.pathname.endsWith("/myself") ? new Response("{}", { status: 401 }) : fallthrough());
    await expect(discoverJira("acme", EMAIL, "STAPLE_JIRA_API_TOKEN", both.deps)).rejects.toMatchObject({ code: "auth", message: expect.stringContaining("Jira rejected the API token") });
    const unset = setup(fallthrough, { token: undefined });
    await expect(discoverJira("acme", EMAIL, "STAPLE_JIRA_API_TOKEN", unset.deps)).rejects.toMatchObject({ code: "auth" });
    expect(unset.sent.filter(s => s.url.pathname.endsWith("/myself"))).toHaveLength(0);
  });

  it("reads a typed key once for a search across several projects", async () => {
    const { reader, sent } = setup(s => s.url.pathname.endsWith("/search/jql") ? Response.json({ issues: [], isLast: true })
      : s.url.pathname.endsWith("/issue/ENG-42") ? Response.json(issue()) : fallthrough());
    await reader.search("issue", { text: "ENG-42", projectId: PROJECT });
    await reader.search("issue", { text: "ENG-42", projectId: OTHER_PROJECT });
    expect(sent.filter(s => s.url.pathname.endsWith("/issue/ENG-42"))).toHaveLength(1);
  });

  it("keeps a saved copy under the store's body limit however large the issue's context", async () => {
    // Every value at its length cap and made of characters that are escaped or take two bytes.
    const loud = (n: number) => "*ж".repeat(n);
    const huge = issue({}, {
      description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "é".repeat(150_000) }] }] },
      labels: Array.from({ length: 5000 }, () => loud(60)),
      components: Array.from({ length: 5000 }, () => ({ name: loud(60) })),
      fixVersions: Array.from({ length: 5000 }, () => ({ name: loud(60) })),
      subtasks: Array.from({ length: 5000 }, () => ({ key: "*".repeat(100), fields: { summary: loud(100), status: { name: loud(40) } } })),
      issuelinks: Array.from({ length: 5000 }, (_, i) => ({ type: { inward: "in", outward: `out ${i % 50}` }, outwardIssue: { key: "*".repeat(100) } })),
    });
    const { reader } = setup(s => s.url.pathname.endsWith(`/issue/${ISSUE}`) ? Response.json(huge) : fallthrough());
    const item = await reader.read({ providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" });
    expect(Buffer.byteLength(item.body!)).toBeLessThan(256 * 1024);
    expect(item.body).toContain("**Jira**");
  });
});

describe("Atlassian Document Format to markdown", () => {
  it("renders the common nodes and marks, keeps unknown nodes' text, and drops unsafe links", () => {
    const doc = { type: "doc", version: 1, content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Plan" }] },
      { type: "paragraph", content: [
        { type: "text", text: "see " }, { type: "text", text: "docs", marks: [{ type: "link", attrs: { href: "https://example.com/d" } }] },
        { type: "text", text: " and " }, { type: "text", text: "bad", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] },
        { type: "hardBreak" }, { type: "mention", attrs: { text: "@Ada" } }, { type: "text", text: " " }, { type: "emoji", attrs: { shortName: ":tada:", text: "🎉" } },
        { type: "text", text: " " }, { type: "text", text: "code", marks: [{ type: "code" }] }, { type: "text", text: " " }, { type: "text", text: "it", marks: [{ type: "em" }] },
        { type: "text", text: " " }, { type: "text", text: "gone", marks: [{ type: "strike" }] }, { type: "text", text: " " }, { type: "inlineCard", attrs: { url: "https://example.com/c" } },
      ] },
      { type: "orderedList", content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "first" }] },
          { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "nested" }] }] }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "second" }] }] },
      ] },
      { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "quoted" }] }] },
      { type: "rule" },
      { type: "panel", content: [{ type: "paragraph", content: [{ type: "text", text: "in a panel" }] }] },
    ] };
    expect(adfToMarkdown(doc)).toBe([
      "## Plan",
      "see [docs](https://example.com/d) and bad  \n@Ada 🎉 `code` *it* ~~gone~~ https://example.com/c",
      "1. first\n   - nested\n2. second",
      "> quoted",
      "---",
      "in a panel",
    ].join("\n\n"));
  });

  it("is empty for nothing, tolerates malformed input, and is bounded", () => {
    expect(adfToMarkdown(null)).toBe("");
    expect(adfToMarkdown({ type: "doc", content: "nope" })).toBe("");
    expect(adfToMarkdown("plain text from an older field")).toBe("plain text from an older field");
    const deep = { type: "doc", content: [{ type: "paragraph", content: Array.from({ length: 50_000 }, () => ({ type: "text", text: "word " })) }] };
    const out = adfToMarkdown(deep, 1000);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(1010);
    expect(out.endsWith("…")).toBe(true);
    let nested: Record<string, unknown> = { type: "text", text: "bottom" };
    for (let i = 0; i < 5000; i++) nested = { type: "blockquote", content: [nested] };
    expect(() => adfToMarkdown({ type: "doc", content: [nested] })).not.toThrow();
  });
});
