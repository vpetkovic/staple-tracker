import { describe, expect, it, vi } from "vitest";
import { GitHubCliAdapter, parseGhAuthStatus } from "../src/core/integrations/github-cli.js";
import type { GhCommand, GhRunner } from "../src/core/integrations/gh-process.js";
import { IntegrationReader } from "../src/core/integrations/provider.js";
import { StapleError } from "../src/core/types.js";
import { integrationReadContract } from "./fixtures/integration-contract.js";

const repo = { id: 42, full_name: "team/project", html_url: "https://github.example.com/team/project" };
const issue = (number = 1) => ({ number, title: `Source ${number}`, body: "Context", state: "open", html_url: `${repo.html_url}/issues/${number}` });

function fixture() {
  const run = vi.fn<GhRunner>(async (command) => {
    if (command.kind === "version") return "gh version 2.46.0 (2024-03-20)";
    if (command.kind !== "get") throw new Error(`Unexpected fixture command ${command.kind}`);
    const path = command.endpoint.split("?")[0];
    if (path === "user") return response({ login: "alice" });
    if (path === "user/repos") return response([repo]);
    if (path === "repositories/42" || path === "repos/team/project") return response(repo);
    if (path === "search/issues") return response({ total_count: 2, incomplete_results: false, items: [issue(1), issue(2)].map(i => ({ ...i, repository_url: "https://github.example.com/api/v3/repos/team/project" })) });
    if (path === "repos/team/project/issues/1") return response(issue());
    if (path === "repos/team/project/issues/2") return response(issue(2));
    throw new Error(`Unexpected fixture command ${command.endpoint}`);
  });
  const adapter = new GitHubCliAdapter({ id: "test", host: "github.example.com", account: "alice" }, { run, now: () => new Date("2026-11-20T12:00:00Z") });
  return { run, adapter, reader: new IntegrationReader(adapter) };
}

function response(data: unknown) { return `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(data)}`; }

integrationReadContract("GitHub gh", () => {
  const { adapter } = fixture();
  const items = [1, 2].map(number => ({
    ref: { ...adapter.scope, containerId: "42", id: String(number), kind: "issue" as const },
    key: `team/project#${number}`, url: `${repo.html_url}/issues/${number}`, title: `Source ${number}`, body: "Context",
    status: { id: "open", name: "open" }, fetchedAt: "2026-11-20T12:00:00.000Z",
  }));
  return { adapter, items };
});

describe("GitHub CLI adapter", () => {
  it("discovers tied issue updates across a PR-only page and returns closures with their actual opening dates", async () => {
    const { reader, run } = fixture();
    const base = run.getMockImplementation()!;
    const updatedSince = "2026-11-19T12:00:00Z";
    const pages: URLSearchParams[] = [];
    run.mockImplementation(async (command, options) => {
      if (command.kind !== "get" || !command.endpoint.startsWith("repos/team/project/issues?")) return base(command, options);
      const params = new URL(command.endpoint, "https://github.example.com").searchParams;
      pages.push(params);
      const size = Number(params.get("per_page"));
      const page = Number(params.get("page"));
      const rows = Array.from({ length: page === 3 ? 1 : size }, (_, i) => {
        const number = (page - 1) * size + i + 1;
        const row = { ...issue(number), created_at: updatedSince, updated_at: updatedSince, labels: [{ name: "triaged" }] };
        if (page === 1) return { ...row, pull_request: {}, html_url: `${repo.html_url}/pull/${number}` };
        if (page === 3) return { ...row, state: "closed", labels: [] };
        return row;
      });
      return response(rows);
    });
    const query = { text: "", containerId: "42", updatedSince };
    const first = await reader.search("issue", query);
    expect(first.items).toEqual([]);
    expect(first.nextCursor).toBeTruthy();
    await expect(reader.search("issue", { ...query, updatedSince: "2026-11-18T12:00:00Z", cursor: first.nextCursor! }))
      .rejects.toMatchObject({ code: "cursor_invalid" });
    const second = await reader.search("issue", { ...query, cursor: first.nextCursor! });
    const third = await reader.search("issue", { ...query, cursor: second.nextCursor! });
    expect(pages.map(p => p.get("page"))).toEqual(["1", "2", "3"]);
    expect(pages.every(p => p.get("state") === "all" && p.get("since") === "2026-11-19T11:59:59Z")).toBe(true);
    const size = Number(pages[0]!.get("per_page"));
    expect(second.items).toHaveLength(size);
    expect(second.items[0]).toMatchObject({ ref: { id: String(size + 1), kind: "issue", containerId: "42" },
      discovery: { openedAt: updatedSince, active: true, labels: ["triaged"] } });
    expect(third.items).toMatchObject([{ ref: { id: String(2 * size + 1) }, discovery: { openedAt: updatedSince, active: false, labels: [] } }]);
    expect(third.nextCursor).toBeNull();
  });

  it("requires a mapped repository and real creation time for discovery, including direct issue lookups when available", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    const query = { text: "", updatedSince: "2026-11-19T12:00:00Z" };
    await expect(adapter.searchIssues(query)).rejects.toMatchObject({ code: "validation" });
    expect(run).not.toHaveBeenCalled();
    run.mockImplementation(async (command, options) => {
      if (command.kind === "get" && command.endpoint.startsWith("repos/team/project/issues?")) return response([issue()]);
      if (command.kind === "get" && command.endpoint === "repos/team/project/issues/1")
        return response({ ...issue(), created_at: "2026-11-01T00:00:00Z", labels: ["docs", { name: "help wanted" }] });
      return base(command, options);
    });
    await expect(adapter.searchIssues({ ...query, containerId: "42" })).rejects.toMatchObject({ code: "unavailable" });
    const item = await adapter.readIssue({ ...adapter.scope, id: "1", containerId: "42", kind: "issue" });
    expect(item.discovery).toEqual({ openedAt: "2026-11-01T00:00:00Z", active: true, labels: ["docs", "help wanted"] });
  });

  it("checks the effective account before every read, without changing authentication", async () => {
    const { run, adapter } = fixture();
    await adapter.listContainers();
    run.mockImplementation(async command => command.kind === "version" ? "gh version 2.46.0" : response({ login: "bob" }));
    await expect(adapter.listContainers()).rejects.toMatchObject({ code: "auth" });
    expect(run.mock.calls.every(([c]) => c.kind === "version" || c.kind === "get")).toBe(true);
  });

  it.each([
    ["missing_cli", new StapleError("unavailable", "Install gh", { reason: "missing_cli" })],
    ["unauthenticated", new StapleError("auth", "Login required")],
    ["forbidden", new StapleError("forbidden", "Access denied")],
    ["unavailable", new StapleError("unavailable", "Unsupported response")],
  ])("reports %s health without exposing raw provider errors", async (state, error) => {
    const { adapter, run } = fixture();
    run.mockRejectedValue(error);
    expect(await adapter.validate()).toMatchObject({ state });
  });

  it("reports the signed-in login when ready and names both accounts on a mismatch", async () => {
    const { adapter, run } = fixture();
    expect(await adapter.validate()).toEqual({ state: "ready", identity: { login: "alice" } });
    run.mockImplementation(async command => command.kind === "version" ? "gh version 2.46.0" : response({ login: "bob" }));
    const health = await adapter.validate();
    expect(health).toMatchObject({ state: "account_mismatch", identity: { login: "bob" } });
    expect("message" in health && health.message).toMatch(/bob.*alice|alice.*bob/);
  });

  it.each([
    ["rate_limited", new StapleError("rate_limited", "Wait", { retryAfterSeconds: 42 }), { retryAfterSeconds: 42 }],
    ["offline", new StapleError("offline", "Cannot reach"), {}],
  ])("reports %s as its own state rather than a generic failure", async (state, error, extra) => {
    const { adapter, run } = fixture();
    run.mockRejectedValue(error);
    expect(await adapter.validate()).toMatchObject({ state, ...extra });
  });

  it("reads the active gh accounts from auth status output of current and older CLIs", () => {
    const current = [
      "github.com",
      "  ✓ Logged in to github.com account octo-old (keyring)",
      "  - Active account: false",
      "  ✓ Logged in to github.com account vpetkovic (keyring)",
      "  - Active account: true",
      "  - Token: gho_************************************",
      "",
      "ghe.example.com",
      "  X Failed to log in to ghe.example.com account someone (keyring)",
      "  - The token in keyring is invalid.",
    ].join("\n");
    expect(parseGhAuthStatus(current)).toEqual([{ host: "github.com", login: "vpetkovic" }]);
    const older = "github.example.com\n  ✓ Logged in to github.example.com as alice (oauth_token)\n  ✓ Git operations for github.example.com configured to use https protocol.";
    expect(parseGhAuthStatus(older)).toEqual([{ host: "github.example.com", login: "alice" }]);
    expect(parseGhAuthStatus("You are not logged into any GitHub hosts. To log in, run: gh auth login")).toEqual([]);
  });

  it("reports an unsupported CLI version", async () => {
    const { adapter, run } = fixture();
    run.mockResolvedValue("gh version 1.9.0");
    expect(await adapter.validate()).toMatchObject({ state: "unsupported_version" });
  });

  it("pins the Enterprise host and resolves canonical issue and PR references", async () => {
    const { adapter, run } = fixture();
    run.mockImplementation(async c => {
      if (c.kind !== "get") return "gh version 2.46.0";
      if (c.endpoint === "user") return response({ login: "alice" });
      if (c.endpoint === "repos/team/project") return response(repo);
      return response({ ...issue(), html_url: `${repo.html_url}/pull/1`, pull_request: { url: "ignored" } });
    });
    expect((await adapter.resolve({ url: `${repo.html_url}/pull/1?utm_source=test#comment` }))?.ref.kind).toBe("pull_request");
    expect(run.mock.calls.filter(([c]) => c.kind === "get").every(([c]) => (c as Extract<GhCommand, {kind:"get"}>).host === "github.example.com")).toBe(true);
  });

  it("rejects arbitrary URLs, credential URLs and cross-host paths before any subprocess", async () => {
    const { adapter, run } = fixture();
    for (const url of ["https://evil.test/team/project/issues/1", "https://user:secret@github.example.com/team/project/issues/1", `${repo.html_url}/issues/1/extra`, `${repo.html_url}/issues/1?token=secret`, "http://github.example.com/team/project/issues/1"]) {
      await expect(adapter.resolve({ url })).rejects.toMatchObject({ code: "validation" });
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("requires a separator between a repository key and its issue number", async () => {
    const { adapter, run } = fixture();
    await expect(adapter.resolve({ key: "team/project1", containerId: "42" })).rejects.toMatchObject({ code: "validation" });
    expect(run).not.toHaveBeenCalled();
  });

  it("returns null only for not-found references and preserves rate-limit failures", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint.startsWith("repos/team/") ? Promise.reject(new StapleError("not_found", "Unknown")) : base(c, o));
    expect(await adapter.resolve({ url: `${repo.html_url}/issues/1` })).toBeNull();
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint.startsWith("repos/team/") ? Promise.reject(new StapleError("rate_limited", "Wait", { retryAfterSeconds: 60 })) : base(c, o));
    await expect(adapter.resolve({ url: `${repo.html_url}/issues/1` })).rejects.toMatchObject({ code: "rate_limited", detail: { retryAfterSeconds: 60 } });
  });

  it("keeps issue search separate from PR references and treats malformed metadata as unavailable", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint.startsWith("search/issues") ? response({ total_count: 1, incomplete_results: false, items: [{ ...issue(), pull_request: {}, repository_url: "https://github.example.com/api/v3/repos/team/project" }] }) : base(c, o));
    expect((await adapter.searchIssues({ text: "source" })).items).toEqual([]);
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint === "repos/team/project/issues/1" ? response({ title: "incomplete" }) : base(c, o));
    await expect(adapter.resolve({ url: `${repo.html_url}/issues/1` })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("advances search pages and rejects cursors reused for another query or resource kind", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    run.mockImplementation(async (c, o) => {
      if (c.kind !== "get" || !c.endpoint.startsWith("search/issues")) return base(c, o);
      const page = Number(new URL(`https://example.test/${c.endpoint}`).searchParams.get("page"));
      const items = page === 1 ? Array.from({ length: 50 }, (_, i) => issue(i + 1)) : [issue(51)];
      return response({ total_count: 51, incomplete_results: false, items: items.map(i => ({ ...i, repository_url: "https://github.example.com/api/v3/repos/team/project" })) });
    });
    const first = await adapter.searchIssues({ text: "source", containerId: "42" });
    expect(first.items).toHaveLength(50);
    const second = await adapter.searchIssues({ text: "source", containerId: "42", cursor: first.nextCursor! });
    expect(second.items[0]?.ref.id).toBe("51");
    expect(second.nextCursor).toBeNull();
    run.mockClear();
    await expect(adapter.searchIssues({ text: "other", containerId: "42", cursor: first.nextCursor! })).rejects.toMatchObject({ code: "cursor_invalid" });
    await expect(adapter.pullRequests.search({ text: "source", containerId: "42", cursor: first.nextCursor! })).rejects.toMatchObject({ code: "cursor_invalid" });
    expect(run).not.toHaveBeenCalled();
  });

  it("preserves merged PR status and excludes issues from PR search", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    const pr = { ...issue(), html_url: `${repo.html_url}/pull/1`, pull_request: { merged_at: "2026-11-19T12:00:00Z" }, repository_url: "https://github.example.com/api/v3/repos/team/project" };
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint.startsWith("search/issues")
      ? response({ total_count: 2, incomplete_results: false, items: [pr, issue(2)] }) : base(c, o));
    const result = await adapter.pullRequests.search({ text: "source" });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.status?.id).toBe("merged");
  });

  it("serves the first 1000 results of a broad search and stops paging where GitHub stops serving", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    const pages: number[] = [];
    run.mockImplementation(async (c, o) => {
      if (c.kind !== "get" || !c.endpoint.startsWith("search/issues")) return base(c, o);
      pages.push(Number(new URL(`https://example.test/${c.endpoint}`).searchParams.get("page")));
      return response({ total_count: 25_000, incomplete_results: false, items: [{ ...issue(), repository_url: "https://github.example.com/api/v3/repos/team/project" }] });
    });
    let page = await adapter.searchIssues({ text: "staple" });
    expect(page.items).toHaveLength(1);
    while (page.nextCursor) page = await adapter.searchIssues({ text: "staple", cursor: page.nextCursor });
    expect(pages).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("looks up the repositories of a cross-repository search concurrently, keeping result order", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    const repos = Array.from({ length: 12 }, (_, i) => ({ id: 100 + i, full_name: `team/r${i}`, html_url: `https://github.example.com/team/r${i}` }));
    let active = 0, peak = 0;
    run.mockImplementation(async (c, o) => {
      if (c.kind !== "get") return base(c, o);
      if (c.endpoint.startsWith("search/issues")) return response({ total_count: 12, incomplete_results: false,
        items: repos.map((r, i) => ({ ...issue(i + 1), html_url: `${r.html_url}/issues/${i + 1}`, repository_url: `https://github.example.com/api/v3/repos/${r.full_name}` })) });
      const repo = repos.find(r => c.endpoint === `repos/${r.full_name}`);
      if (!repo) return base(c, o);
      active++; peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 5));
      active--;
      return response(repo);
    });
    const page = await adapter.searchIssues({ text: "source" });
    expect(page.items.map(i => i.key)).toEqual(repos.map((r, i) => `${r.full_name}#${i + 1}`));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
  });

  it("lists the most recently updated results first", async () => {
    const { adapter, run } = fixture();
    await adapter.searchIssues({ text: "", containerId: "42" });
    const search = run.mock.calls.map(([c]) => c).find((c): c is Extract<GhCommand, { kind: "get" }> => c.kind === "get" && c.endpoint.startsWith("search/issues"))!;
    const params = new URL(`https://example.test/${search.endpoint}`).searchParams;
    expect([params.get("sort"), params.get("order"), params.get("q")]).toEqual(["updated", "desc", "is:issue repo:team/project"]);
  });

  it("rejects partial search results and cross-repository refreshes", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint.startsWith("search/issues") ? response({ total_count: 1, incomplete_results: true, items: [] }) : base(c, o));
    await expect(adapter.searchIssues({ text: "source" })).rejects.toBeInstanceOf(StapleError);
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint === "repositories/42" ? response({ ...repo, id: 99 }) : base(c, o));
    await expect(adapter.readIssue({ ...adapter.scope, containerId: "42", id: "1", kind: "issue" })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("does not silently refresh an issue transferred to a different repository", async () => {
    const { adapter, run } = fixture();
    const base = run.getMockImplementation()!;
    run.mockImplementation(async (c, o) => c.kind === "get" && c.endpoint === "repos/team/project/issues/1"
      ? response({ ...issue(), html_url: "https://github.example.com/team/elsewhere/issues/2" }) : base(c, o));
    await expect(adapter.readIssue({ ...adapter.scope, containerId: "42", id: "1", kind: "issue" })).rejects.toMatchObject({ code: "unavailable" });
  });
});
