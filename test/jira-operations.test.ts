import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/core/workspace.js";
import { JiraApiAdapter, discoverJira, type JiraApiConnection } from "../src/core/integrations/jira-api.js";
import { IntegrationOperations } from "../src/core/integrations/operations.js";
import { RequestBudget } from "../src/core/integrations/rate-limit.js";
import { ProbeCache } from "../src/core/integrations/health.js";
import { parseMapping } from "../src/core/integrations/mapping-format.js";

const HOST = "acme.atlassian.net", CLOUD = "3f2c1a9e-5b6d-4e7f-8a9b-0c1d2e3f4a5b", USER = "712020:aa11bb22-cc33-dd44-ee55-ff6677889900";
const EMAIL = "ada@example.com", PROJECT = "10001", OTHER_PROJECT = "10002", ISSUE = "20042";
const TOKEN = "ATATT3x.jira.ops.fixture";
const ISSUE_URL = `https://${HOST}/browse/ENG-42`;
const dirs: string[] = [];
const previous = process.env.STAPLE_HOME;
afterEach(() => {
  for (const p of dirs) rmSync(p, { recursive: true, force: true });
  dirs.length = 0;
  if (previous === undefined) delete process.env.STAPLE_HOME; else process.env.STAPLE_HOME = previous;
});

function setup() {
  const home = mkdtempSync(join(tmpdir(), "staple-jira-ops-")); dirs.push(home); process.env.STAPLE_HOME = home;
  const ws = initWorkspace({ global: true, slug: "jira-tests" });
  const local = ws.store.createIssue({ title: "Local importer work" });
  const state = { title: "Ship the importer", project: PROJECT, denied: false, user: USER, cloud: CLOUD };
  const projects = [{ id: PROJECT, key: "ENG", name: "Engineering" }, { id: OTHER_PROJECT, key: "OPS", name: "Operations" }];
  const issue = () => {
    const where = projects.find(p => p.id === state.project)!;
    return { id: ISSUE, key: `${where.key}-42`, fields: { summary: state.title, project: where,
      status: { id: "3", name: "In Progress", statusCategory: { key: "indeterminate" } },
      description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Private source body" }] }] } } };
  };
  const api = vi.fn(async (input: unknown) => {
    const url = new URL(String(input));
    if (url.href === `https://${HOST}/_edge/tenant_info`) return Response.json({ cloudId: state.cloud });
    if (state.denied) return new Response("{}", { status: 401 });
    const path = url.pathname.replace(`/ex/jira/${CLOUD}/rest/api/3`, "");
    if (path === "/myself") return Response.json({ accountId: state.user, displayName: state.user === USER ? "Ada" : "Grace" });
    if (path === "/project/search") return Response.json({ values: projects, isLast: true });
    const project = /^\/project\/([0-9]+)$/.exec(path);
    if (project) { const found = projects.find(p => p.id === project[1]); return found ? Response.json(found) : new Response("{}", { status: 404 }); }
    if (path === "/search/jql") return Response.json({ issues: url.searchParams.get("jql")!.startsWith(`project = ${state.project} `) ? [issue()] : [], isLast: true });
    const one = /^\/issue\/([A-Z0-9-]+)$/.exec(path);
    if (one && (one[1] === ISSUE || one[1] === issue().key || one[1] === "ENG-42")) return Response.json(issue());
    return new Response("{}", { status: 404 });
  });
  const deps = { fetch: api as unknown as typeof fetch, credential: () => TOKEN, budget: () => new RequestBudget("Jira", 100) };
  const service = new IntegrationOperations(ws.store, { home, caches: { health: new ProbeCache(), detection: new ProbeCache() },
    discoverJira: (site, email, credentialEnv) => discoverJira(site, email, credentialEnv, deps),
    factories: new Map([["jira:api", c => new JiraApiAdapter(c as JiraApiConnection, deps)]]) });
  return { home, ws, local, service, api, state };
}
const configure = { action: "configure", providerId: "jira", host: "acme", email: EMAIL, credentialEnv: "STAPLE_JIRA_API_TOKEN" } as const;

describe("Jira through the shared integration operations", () => {
  it("configures from a site and a token, maps a project, searches it, links by URL and refreshes context without touching the ticket", async () => {
    const { home, ws, local, service, api, state } = setup();
    const configured = await service.execute({ ...configure, connectionId: "jira" });
    // The cloud id and the account are read; nobody typed them.
    expect(configured).toEqual({ id: "jira", providerId: "jira", mode: "api", host: HOST, scopeId: CLOUD, account: USER, email: EMAIL, credentialEnv: "STAPLE_JIRA_API_TOKEN" });
    const stored = readdirSync(join(home, "integrations", "machine")).filter(f => f.endsWith(".json")).map(f => readFileSync(join(home, "integrations", "machine", f), "utf8")).join("\n");
    expect(stored).not.toContain(TOKEN);
    // The same site, account and variable update the binding they already have.
    await service.execute(configure);
    expect((await service.execute({ action: "connections" }) as { connections: unknown[] }).connections).toHaveLength(1);

    expect(await service.execute({ action: "containers", connectionId: "jira" })).toMatchObject({
      items: [{ id: PROJECT, kind: "project", name: "ENG · Engineering", key: `${HOST}/${CLOUD}/project/${PROJECT}` }, { id: OTHER_PROJECT }] });
    await expect(service.execute({ action: "containers", connectionId: "jira", containerKind: "board" })).rejects.toMatchObject({ code: "validation", message: expect.stringContaining("projects") });
    const mapped = await service.execute({ action: "map", connectionId: "jira", containerId: PROJECT, actor: "ada" }) as { targets: unknown[] };
    expect(mapped.targets).toEqual([expect.objectContaining({ providerId: "jira", host: HOST, scopeId: CLOUD, kind: "project", containerId: PROJECT, name: "ENG · Engineering", connectionId: "jira" })]);
    expect(parseMapping(String(ws.store.getSetting("integrations.mapping")))).toHaveLength(1);

    const found = await service.execute({ action: "search", text: "importer" }) as { remote: Array<{ item: { key: string; projectId: string }; targetKey: string }> };
    expect(found.remote).toEqual([expect.objectContaining({ item: expect.objectContaining({ key: "ENG-42", projectId: PROJECT }), targetKey: `${HOST}/${CLOUD}/project/${PROJECT}` })]);
    expect(api.mock.calls.map(([u]) => new URL(String(u))).find(u => u.pathname.endsWith("/search/jql"))!.searchParams.get("jql")).toContain(`project = ${PROJECT}`);

    const original = ws.store.getIssue(local.id);
    await service.execute({ action: "link", url: `https://${HOST}/jira/software/projects/ENG/boards/1?selectedIssue=ENG-42`, ref: local.id, confirmed: true, actor: "ada" });
    const resource = ws.store.externalLinks().list(local.id)[0]!.resource;
    expect(resource).toMatchObject({ ref: { providerId: "jira", host: HOST, scopeId: CLOUD, containerId: CLOUD, id: ISSUE, kind: "issue" },
      key: "ENG-42", url: ISSUE_URL, status: { name: "In Progress", category: "started" }, projectId: PROJECT, contextShared: false });
    expect(resource.body).toContain("Private source body");
    expect(resource.body).toContain("- Project: ENG · Engineering");
    expect(ws.store.getIssue(local.id)).toEqual(original);

    // The same issue by key is the same resource; moving it to another project keeps the link and takes the new key.
    await service.execute({ action: "link", connectionId: "jira", key: "ENG-42", containerId: CLOUD, ref: local.id, confirmed: true, actor: "ada" });
    expect(ws.store.externalLinks().list(local.id)).toHaveLength(1);
    state.title = "Renamed in Jira"; state.project = OTHER_PROJECT;
    await service.execute({ action: "refresh", resourceId: resource.id, actor: "ada" });
    expect(ws.store.externalLinks().resource(resource.id)).toMatchObject({ id: resource.id, title: "Renamed in Jira", key: "OPS-42", projectId: OTHER_PROJECT });
    expect(ws.store.getIssue(local.id)).toEqual(original);

    // Now outside the mapped project: a live link is refused and offers the issue's project by name.
    const second = ws.store.createIssue({ title: "Another" });
    const refused = (await service.execute({ action: "link", connectionId: "jira", key: "OPS-42", containerId: CLOUD, ref: second.id, confirmed: true, actor: "ada" }).catch((e: unknown) => e)) as Error;
    expect(refused).toMatchObject({ code: "validation", detail: { reason: "outside_scope", target: { providerId: "jira", kind: "project", containerId: OTHER_PROJECT, name: "OPS · Operations" } } });
    expect(refused.message).toContain("Map OPS · Operations first");

    state.denied = true;
    await expect(service.execute({ action: "refresh", resourceId: resource.id, actor: "ada" })).rejects.toMatchObject({ code: "auth" });
    const unauthenticated = await service.execute({ action: "health", connectionId: "jira" }) as { health: Array<{ state: string; action: string }> };
    expect(unauthenticated).toMatchObject({ health: [{ state: "unauthenticated", action: expect.stringContaining("STAPLE_JIRA_API_TOKEN") }] });
    // The account's email stays in the connection; health and errors never repeat it.
    expect(JSON.stringify(unauthenticated)).not.toContain(EMAIL);
    expect(JSON.stringify(await service.execute({ action: "connections" }))).not.toContain(TOKEN);
    ws.store.db.close();
  });

  it("creates local work from an issue once per request key", async () => {
    const { service, ws } = setup();
    await service.execute({ ...configure, connectionId: "jira" });
    await service.execute({ action: "map", connectionId: "jira", containerId: PROJECT, actor: "ada" });
    const created = await service.execute({ action: "create", url: ISSUE_URL, requestKey: "jira-create-1", actor: "ada" }) as { issue: { id: string; title: string } };
    expect(created.issue.title).toBe("Ship the importer");
    const again = await service.execute({ action: "create", url: ISSUE_URL, requestKey: "jira-create-1", actor: "ada" }) as { issue: { id: string } };
    expect(again.issue.id).toBe(created.issue.id);
    ws.store.db.close();
  });

  it("refuses a configure whose token or site is not the expected one, and a token that changed user later", async () => {
    const { service, state, ws } = setup();
    await expect(service.execute({ ...configure, account: "557058:someone-else" }))
      .rejects.toMatchObject({ code: "auth", detail: { reason: "account_mismatch", login: "Ada", state: "account_mismatch" } });
    await expect(service.execute({ ...configure, scopeId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ code: "forbidden", detail: { state: "forbidden" } });
    await expect(service.execute({ ...configure, host: "acme.example.com" })).rejects.toMatchObject({ code: "validation" });
    await expect(service.execute({ ...configure, email: undefined })).rejects.toMatchObject({ code: "validation" });
    expect((await service.execute({ action: "connections" }) as { connections: unknown[] }).connections).toEqual([]);
    await service.execute({ ...configure, connectionId: "jr" });
    state.user = "557058:grace";
    expect(await service.execute({ action: "health", connectionId: "jr", force: true })).toMatchObject({ health: [{ state: "account_mismatch", identity: { login: "Grace" },
      action: "Set STAPLE_JIRA_API_TOKEN to the API token of the Atlassian account this connection was made with, or connect Jira again as Grace." }] });
    // Editing the connection checks the token against the account it was made with, keeping its site and email.
    await expect(service.execute({ action: "configure", providerId: "jira", connectionId: "jr", credentialEnv: "STAPLE_JIRA_API_TOKEN" })).rejects.toMatchObject({ code: "auth" });
    ws.store.db.close();
  });

  it("names the missing connection for a pasted issue of a site not connected here", async () => {
    const { service, ws, local } = setup();
    await service.execute(configure);
    await expect(service.execute({ action: "link", url: "https://other.atlassian.net/browse/ENG-42", ref: local.id, confirmed: true, actor: "ada" }))
      .rejects.toMatchObject({ code: "unavailable", message: "No Jira connection on this computer reads other.atlassian.net. Connect that site in Settings > Integrations." });
    ws.store.db.close();
  });
});
