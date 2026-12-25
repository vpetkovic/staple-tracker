import { z } from "zod";
import { StapleError } from "../types.js";
import type {
  ConnectionHealth, ContainerKind, ExternalContainer, ExternalItem, ExternalItemKind, ExternalItemRef, ExternalLocator,
  ExternalPage, ExternalSearch, IntegrationAdapter, ProviderReadOptions, PullRequestChecks,
} from "./contracts.js";
import { createGhRunner, type GhRunner } from "./gh-process.js";
import { healthFromError } from "./health.js";

const identifier = z.number().int().positive().safe();
const repository = z.object({ id: identifier, full_name: z.string().regex(/^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/), html_url: z.string() });
const sourceIssue = z.object({
  number: identifier, title: z.string(), body: z.string().nullable(), state: z.enum(["open", "closed"]), draft: z.boolean().optional(),
  html_url: z.string(), pull_request: z.object({ merged_at: z.string().nullable().optional() }).optional(), repository_url: z.string().optional(),
});
const issueDetails = sourceIssue.extend({
  created_at: z.string().datetime({ offset: true }).optional(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).optional(),
});
/** A pull request as `repos/{repo}/pulls` answers it: what an issue read lacks is the head. */
const sourcePull = z.object({
  number: identifier, title: z.string(), body: z.string().nullable(), state: z.enum(["open", "closed"]), draft: z.boolean().optional(),
  merged_at: z.string().nullable().optional(), merge_commit_sha: z.string().nullable().optional(), html_url: z.string(), created_at: z.string().max(64).optional(),
  head: z.object({ ref: z.string().min(1).max(255), sha: z.string().regex(/^[0-9a-f]{40,64}$/), repo: z.object({ id: identifier }).nullable() }),
});
const checkRuns = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(z.object({ name: z.string().max(512), status: z.string(), conclusion: z.string().nullable(), completed_at: z.string().nullable() })),
});
/** The combined status: the latest status of each context, as older CI reports them. */
const commitStatuses = z.object({
  total_count: z.number().int().nonnegative(),
  statuses: z.array(z.object({ context: z.string().max(512), state: z.string(), updated_at: z.string().nullable().optional() })),
});
type Repository = z.infer<typeof repository>;
type SourceIssue = z.infer<typeof issueDetails>;
type SourcePull = z.infer<typeof sourcePull>;
/** Conclusions that mean the check did not pass. `neutral` and `skipped` are not failures. */
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);
/** Conclusions that pass. Any other, `stale` (GitHub could not confirm the run) or a new one, is pending. */
const PASSED_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);
/** At most this many pages of 100 check runs or statuses per commit; past it the summary is pending, never passing. */
const CHECK_PAGES = 10;
/** How many of a repository's most recently updated pull requests a branch lookup reads: one request. */
const PULL_WINDOW = 100;
const PAGE_SIZE = 50;
const SEARCH_LIMIT = 1000;
const REPOSITORY_LOOKUPS = 8;

export interface GitHubCliConnection {
  id: string;
  host: string;
  /** Expected effective gh account. Changing accounts requires an explicit settings change. */
  account: string;
}

/** GitHub is a host-wide tenant. Repository ids survive owner/name changes. */
export class GitHubCliAdapter implements IntegrationAdapter {
  readonly scope;
  readonly label = "GitHub";
  readonly connection;
  readonly pullRequests;
  private readonly run: GhRunner;
  private readonly now: () => Date;

  constructor(private readonly config: GitHubCliConnection, dependencies: { run?: GhRunner; now?: () => Date } = {}) {
    if (!/^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?$/i.test(config.host) || !/^[A-Za-z0-9-]+$/.test(config.account) || !config.id.trim()) {
      throw new StapleError("validation", "Configure a GitHub resource host, account and connection id");
    }
    this.scope = { providerId: "github", host: new URL(`https://${config.host}`).host, scopeId: "host" };
    this.connection = { id: config.id, mode: "cli" };
    this.run = dependencies.run ?? createGhRunner();
    this.now = dependencies.now ?? (() => new Date());
    this.pullRequests = {
      read: (ref: ExternalItemRef, options?: ProviderReadOptions) => this.read(ref, "pull_request", options),
      search: (query: ExternalSearch, options?: ProviderReadOptions) => this.search("pull_request", query, options),
      forBranches: (containerId: string, branches: readonly string[], options?: ProviderReadOptions) => this.forBranches(containerId, branches, options),
      details: (ref: ExternalItemRef, options?: ProviderReadOptions) => this.details(ref, options),
    };
  }

  async validate(options?: ProviderReadOptions): Promise<ConnectionHealth> {
    try {
      return { state: "ready", identity: { login: await this.checkConnection(options) } };
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (!(error instanceof StapleError)) throw error;
      return healthFromError(error);
    }
  }

  async listContainers(cursor?: string, options?: ProviderReadOptions) {
    const page = this.page(cursor, "containers");
    await this.checkConnection(options);
    const repos = await this.get(`user/repos?per_page=${PAGE_SIZE}&page=${page}&sort=full_name`, z.array(repository), options);
    return {
      items: repos.map(repo => ({ id: String(repo.id), name: repo.full_name, url: this.repoUrl(repo) })),
      nextCursor: repos.length === PAGE_SIZE ? this.cursor(page + 1, "containers") : null,
    };
  }

  async readContainer(id: string, kind: ContainerKind, options?: ProviderReadOptions): Promise<ExternalContainer | null> {
    if (kind !== "repository") throw new StapleError("validation", "GitHub containers are repositories");
    this.numeric(id);
    await this.checkConnection(options);
    try {
      const repo = await this.get(`repositories/${id}`, repository, options);
      return String(repo.id) === id ? { id, name: repo.full_name, url: this.repoUrl(repo) } : null;
    } catch (error) {
      if (error instanceof StapleError && error.code === "not_found") return null;
      throw error;
    }
  }

  searchIssues(query: ExternalSearch, options?: ProviderReadOptions) {
    if (query.updatedSince !== undefined) return this.discoverIssues(query, query.updatedSince, options);
    return this.search("issue", query, options);
  }
  readIssue(ref: ExternalItemRef, options?: ProviderReadOptions) { return this.read(ref, "issue", options); }

  async resolve(locator: ExternalLocator, options?: ProviderReadOptions) {
    const parsed = "url" in locator ? this.locateUrl(locator.url) : this.locateKey(locator.key);
    if ("containerId" in locator) this.numeric(locator.containerId);
    await this.checkConnection(options);
    try {
      const repo = "url" in locator
        ? await this.get(`repos/${parsed.fullName!}`, repository, options)
        : await this.get(`repositories/${locator.containerId}`, repository, options);
      if ("containerId" in locator && String(repo.id) !== locator.containerId) throw new StapleError("unavailable", "GitHub returned a different repository");
      if (parsed.fullName && repo.full_name.toLowerCase() !== parsed.fullName.toLowerCase() && "containerId" in locator) {
        throw new StapleError("validation", "Display key does not belong to the selected repository");
      }
      const item = await this.get(`repos/${repo.full_name}/issues/${parsed.number}`, sourceIssue, options);
      const result = this.item(repo, item);
      if (result.ref.id !== parsed.number || (parsed.kind && result.ref.kind !== parsed.kind)) return null;
      return { ref: result.ref, key: result.key, url: result.url };
    } catch (error) {
      if (error instanceof StapleError && error.code === "not_found") return null;
      throw error;
    }
  }

  private async read(ref: ExternalItemRef, kind: ExternalItemKind, options?: ProviderReadOptions): Promise<ExternalItem> {
    if (ref.providerId !== "github" || ref.host !== this.scope.host || ref.scopeId !== "host" || ref.kind !== kind) {
      throw new StapleError("validation", "Reference belongs to a different GitHub resource scope");
    }
    this.numeric(ref.containerId); this.numeric(ref.id);
    await this.checkConnection(options);
    const repo = await this.get(`repositories/${ref.containerId}`, repository, options);
    if (String(repo.id) !== ref.containerId) throw new StapleError("unavailable", "GitHub returned a different repository");
    const result = this.item(repo, await this.get(`repos/${repo.full_name}/issues/${ref.id}`, issueDetails, options));
    if (result.ref.kind !== kind || result.ref.id !== ref.id) throw new StapleError("unavailable", "GitHub returned a different issue or pull request");
    return result;
  }

  /** Repository listing avoids GitHub Search's indexing delay and 1,000-result ceiling. */
  private async discoverIssues(query: ExternalSearch, updatedSince: string, options?: ProviderReadOptions): Promise<ExternalPage<ExternalItem>> {
    if (!query.containerId || query.projectId !== undefined || query.text || !z.string().datetime({ offset: true }).safeParse(updatedSince).success)
      throw new StapleError("validation", "Issue discovery requires a GitHub repository and a valid update time");
    this.numeric(query.containerId);
    const binding = JSON.stringify(["discovery", query.containerId, updatedSince]);
    const page = this.page(query.cursor, binding);
    await this.checkConnection(options);
    const repo = await this.get(`repositories/${query.containerId}`, repository, options);
    if (String(repo.id) !== query.containerId) throw new StapleError("unavailable", "GitHub returned a different repository");
    // Since is exclusive and GitHub timestamps have second precision. Overlap the boundary
    // and sort by creation, so an edit cannot reorder admitted records during pagination.
    const since = new Date(Date.parse(updatedSince) - 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const params = new URLSearchParams({ since, state: "all", sort: "created", direction: "asc", per_page: String(PAGE_SIZE), page: String(page) });
    const rows = await this.get(`repos/${repo.full_name}/issues?${params}`, z.array(issueDetails).max(PAGE_SIZE), options);
    const items = rows.filter(row => !row.pull_request).map(row => {
      if (!row.created_at) throw new StapleError("unavailable", "GitHub returned an issue without its opening time");
      return this.item(repo, row);
    });
    // Pull requests occupy real slots in the repository listing, even an entire page.
    return { items, nextCursor: rows.length === PAGE_SIZE ? this.cursor(page + 1, binding) : null };
  }

  private async search(kind: ExternalItemKind, query: ExternalSearch, options?: ProviderReadOptions): Promise<ExternalPage<ExternalItem>> {
    if (query.text.length > 256 || /[\x00-\x1f]/.test(query.text)) throw new StapleError("validation", "Use at most 256 characters of search text");
    if (query.projectId !== undefined) throw new StapleError("validation", "GitHub has no projects to search by");
    if (query.containerId !== undefined) this.numeric(query.containerId);
    const binding = JSON.stringify([kind, query.text, query.containerId ?? null]);
    const page = this.page(query.cursor, binding);
    await this.checkConnection(options);
    const selected = query.containerId === undefined ? null : await this.get(`repositories/${query.containerId}`, repository, options);
    if (selected && String(selected.id) !== query.containerId) throw new StapleError("unavailable", "GitHub returned a different repository");
    const q = [query.text.trim() ? JSON.stringify(query.text.trim()) : "", kind === "issue" ? "is:issue" : "is:pr", selected ? `repo:${selected.full_name}` : ""].filter(Boolean).join(" ");
    const params = new URLSearchParams({ q, per_page: String(PAGE_SIZE), page: String(page), sort: "updated", order: "desc" });
    const result = await this.get(`search/issues?${params}`, z.object({ total_count: z.number().int().nonnegative(), incomplete_results: z.boolean(), items: z.array(sourceIssue) }), options);
    if (result.incomplete_results) throw new StapleError("unavailable", "GitHub search was incomplete; narrow the search and try again");
    const repos = new Map<string, Repository>();
    if (selected) repos.set(selected.full_name.toLowerCase(), selected);
    const sources = result.items.filter(source => (source.pull_request ? "pull_request" : "issue") === kind)
      .map(source => ({ source, fullName: this.searchRepo(source.repository_url) }));
    // A cross-repository page can name dozens of repositories; one gh process each, run in
    // sequence, kept the picker waiting for many seconds.
    const missing = [...new Set(sources.map(s => s.fullName.toLowerCase()))].filter(name => !repos.has(name));
    const names = new Map(sources.map(s => [s.fullName.toLowerCase(), s.fullName]));
    for (let i = 0; i < missing.length; i += REPOSITORY_LOOKUPS) {
      await Promise.all(missing.slice(i, i + REPOSITORY_LOOKUPS).map(async name => {
        repos.set(name, await this.get(`repos/${names.get(name)!}`, repository, options));
      }));
    }
    const items = sources.map(({ source, fullName }) => {
      const repo = repos.get(fullName.toLowerCase())!;
      if (selected && repo.id !== selected.id) throw new StapleError("unavailable", "GitHub search returned a different repository");
      return this.item(repo, source);
    });
    // GitHub serves only the first 1000 results of any search; later pages are refused.
    return { items, nextCursor: page * PAGE_SIZE < Math.min(result.total_count, SEARCH_LIMIT) ? this.cursor(page + 1, binding) : null };
  }

  /**
   * One read of the repository's most recently updated pull requests, matched to the branches
   * here rather than one request per branch. Only heads in the repository itself count: a
   * fork's branch of the same name is somebody else's work.
   */
  private async forBranches(containerId: string, branches: readonly string[], options?: ProviderReadOptions): Promise<ExternalItem[]> {
    this.numeric(containerId);
    const wanted = new Set(branches);
    if (wanted.size === 0) return [];
    await this.recentlyChecked(options);
    const repo = await this.get(`repositories/${containerId}`, repository, options);
    if (String(repo.id) !== containerId) throw new StapleError("unavailable", "GitHub returned a different repository");
    this.repositories.set(containerId, repo);
    const pulls = await this.get(`repos/${repo.full_name}/pulls?state=all&sort=updated&direction=desc&per_page=${PULL_WINDOW}`, z.array(sourcePull), options);
    const items: ExternalItem[] = [];
    for (const pull of pulls) {
      if (!wanted.has(pull.head.ref) || pull.head.repo?.id !== repo.id) continue;
      items.push(await this.pullItem(repo, pull, options));
    }
    return items;
  }

  private async details(ref: ExternalItemRef, options?: ProviderReadOptions): Promise<ExternalItem> {
    if (ref.providerId !== "github" || ref.host !== this.scope.host || ref.scopeId !== "host" || ref.kind !== "pull_request") {
      throw new StapleError("validation", "Reference belongs to a different GitHub resource scope");
    }
    this.numeric(ref.containerId); this.numeric(ref.id);
    await this.recentlyChecked(options);
    const repo = this.repositories.get(ref.containerId) ?? await this.get(`repositories/${ref.containerId}`, repository, options);
    if (String(repo.id) !== ref.containerId) throw new StapleError("unavailable", "GitHub returned a different repository");
    this.repositories.set(ref.containerId, repo);
    const result = await this.pullItem(repo, await this.get(`repos/${repo.full_name}/pulls/${ref.id}`, sourcePull, options), options);
    if (result.ref.id !== ref.id) throw new StapleError("unavailable", "GitHub returned a different pull request");
    return result;
  }

  /** A pull request with its head and the checks on that commit. */
  private async pullItem(repo: Repository, pull: SourcePull, options?: ProviderReadOptions): Promise<ExternalItem> {
    const url = `${this.repoUrl(repo)}/pull/${pull.number}`;
    if (pull.html_url !== url) throw new StapleError("unavailable", "GitHub resource moved or returned an unexpected URL; resolve its current URL again");
    const state = pull.merged_at ? "merged" : pull.state === "closed" ? "closed" : pull.draft ? "draft" : "open";
    // A merged one's head has its checks still. One that was closed is nobody's to pass.
    const checks = state === "closed" ? null : await this.checks(repo, pull.head.sha, options);
    return {
      ref: { ...this.scope, containerId: String(repo.id), id: String(pull.number), kind: "pull_request" },
      key: `${repo.full_name}#${pull.number}`, url, title: pull.title, body: pull.body,
      status: { id: state, name: state }, fetchedAt: this.now().toISOString(),
      ...(pull.merged_at ? { mergedAt: pull.merged_at, mergeCommit: pull.merge_commit_sha ?? undefined } : {}),
      pullRequest: { headBranch: pull.head.ref, headSha: pull.head.sha, createdAt: pull.created_at ?? null, ...(checks === null || typeof checks === "string" ? { checks: null, ...(checks ? { noChecks: checks } : {}) } : { checks }) },
    };
  }

  /**
   * The latest run of each check on a commit and its commit statuses, summed up as one: any
   * failure fails, else anything running, unconfirmed or unread is pending. `none` when the commit
   * has neither, `unreadable` when the part that could be read shows no failure but the rest is unknown.
   */
  private async checks(repo: Repository, sha: string, options?: ProviderReadOptions): Promise<PullRequestChecks | "none" | "unreadable"> {
    const base = `repos/${repo.full_name}/commits/${sha}`;
    const [runs, statuses] = await Promise.all([
      this.everyPage(page => `${base}/check-runs?filter=latest&per_page=100&page=${page}`, checkRuns, body => body.check_runs, options),
      this.everyPage(page => `${base}/status?per_page=100&page=${page}`, commitStatuses, body => body.statuses, options),
    ]);
    const outcomes = [
      ...(runs?.items ?? []).map(run => ({
        name: run.name, at: run.completed_at,
        state: run.status !== "completed" ? "pending" : FAILED_CONCLUSIONS.has(run.conclusion ?? "") ? "failing" : PASSED_CONCLUSIONS.has(run.conclusion ?? "") ? "passing" : "pending",
      })),
      ...(statuses?.items ?? []).map(status => ({
        name: status.context, at: status.state === "pending" ? null : status.updated_at ?? null,
        state: status.state === "failure" || status.state === "error" ? "failing" : status.state === "success" ? "passing" : "pending",
      })),
    ];
    const failed = outcomes.filter(outcome => outcome.state === "failing");
    // A source that could not be read is unknown: it cannot make a known failure pass, nor let the rest pass.
    if (!failed.length && (!runs || !statuses)) return "unreadable";
    if (outcomes.length === 0) return "none";
    const finished = (failed.length ? failed : outcomes).map(outcome => outcome.at).filter((at): at is string => at !== null && Number.isFinite(Date.parse(at))).sort();
    const incomplete = !runs?.complete || !statuses?.complete;
    return {
      state: failed.length ? "failing" : incomplete || outcomes.some(outcome => outcome.state === "pending") ? "pending" : "passing",
      failing: [...new Set(failed.map(outcome => outcome.name))].slice(0, 10),
      completedAt: finished.at(-1) ?? null,
    };
  }

  /**
   * Every page of a list that says its `total_count`, up to CHECK_PAGES: a page only while the
   * count says more remain. Null when the first page cannot be read: an account that may read the
   * pull request but not its checks or statuses (a token without Checks: read) still reads the
   * pull request. A later page that cannot be read, or the page cap, leaves the list incomplete.
   * Rate limits and sign-in still fail the read.
   */
  private async everyPage<T, Item>(endpoint: (page: number) => string, schema: z.ZodType<T & { total_count: number }>, items: (body: T) => Item[], options?: ProviderReadOptions): Promise<{ items: Item[]; complete: boolean } | null> {
    const read: Item[] = [];
    for (let page = 1; page <= CHECK_PAGES; page++) {
      let body: T & { total_count: number };
      try {
        body = await this.get(endpoint(page), schema, options);
      } catch (error) {
        if (!(error instanceof StapleError && (error.code === "forbidden" || error.code === "not_found" || error.code === "unavailable"))) throw error;
        return page === 1 ? null : { items: read, complete: false };
      }
      const found = items(body);
      read.push(...found);
      if (read.length >= body.total_count || found.length === 0) return { items: read, complete: read.length >= body.total_count };
    }
    return { items: read, complete: false };
  }

  /**
   * Discovery's account check: one per minute for this adapter, which lives for one discovery
   * run, instead of `gh --version` and GET /user before each of its pull request reads.
   */
  private checkedAt = -Infinity;
  private readonly repositories = new Map<string, Repository>();
  private async recentlyChecked(options?: ProviderReadOptions): Promise<void> {
    if (this.now().getTime() - this.checkedAt < 60_000) return;
    await this.checkConnection(options);
    this.checkedAt = this.now().getTime();
  }

  /** Returns the effective gh login, which must be the configured account. Runs before every read. */
  private async checkConnection(options?: ProviderReadOptions): Promise<string> {
    const version = await this.run({ kind: "version" }, options);
    const match = /^gh version (\d+)\.(\d+)\.(\d+)/.exec(version);
    if (!match || Number(match[1]) < 2 || (Number(match[1]) === 2 && Number(match[2]) < 20)) {
      throw new StapleError("unavailable", "GitHub CLI 2.20 or newer is required", { reason: "unsupported_version" });
    }
    const user = await this.get("user", z.object({ login: z.string() }), options);
    if (user.login.toLowerCase() !== this.config.account.toLowerCase()) {
      throw new StapleError("auth", `GitHub CLI is signed in as ${user.login}, but this connection expects ${this.config.account}`,
        { reason: "account_mismatch", login: user.login });
    }
    return user.login;
  }

  private async get<T>(endpoint: string, schema: z.ZodType<T>, options?: ProviderReadOptions): Promise<T> {
    const raw = await this.run({ kind: "get", host: this.scope.host, endpoint }, options);
    try {
      const match = /^HTTP\/\S+ 2\d\d[^\r\n]*\r?\n[\s\S]*?\r?\n\r?\n([\s\S]*)$/.exec(raw);
      if (!match) throw new Error();
      return schema.parse(JSON.parse(match[1]!));
    } catch {
      throw new StapleError("unavailable", "GitHub returned an unsupported response; try again or update GitHub CLI");
    }
  }

  private item(repo: Repository, source: SourceIssue): ExternalItem {
    const kind = source.pull_request ? "pull_request" : "issue";
    const url = `${this.repoUrl(repo)}/${kind === "issue" ? "issues" : "pull"}/${source.number}`;
    if (source.html_url !== url) throw new StapleError("unavailable", "GitHub resource moved or returned an unexpected URL; resolve its current URL again");
    // A pull request read as an issue still says whether it is a draft.
    const state = source.pull_request?.merged_at ? "merged" : source.pull_request && source.state === "open" && source.draft ? "draft" : source.state;
    return {
      ref: { ...this.scope, containerId: String(repo.id), id: String(source.number), kind },
      key: `${repo.full_name}#${source.number}`, url, title: source.title, body: source.body,
      status: { id: state, name: state }, fetchedAt: this.now().toISOString(),
      ...(source.pull_request?.merged_at ? { mergedAt: source.pull_request.merged_at } : {}),
      ...(kind === "issue" && source.created_at ? { discovery: {
        openedAt: source.created_at, active: state === "open",
        labels: source.labels?.map(label => typeof label === "string" ? label : label.name),
      } } : {}),
    };
  }

  private repoUrl(repo: Repository) {
    const url = `https://${this.scope.host}/${repo.full_name}`;
    if (repo.html_url !== url) throw new StapleError("unavailable", "GitHub returned an unexpected repository URL");
    return url;
  }

  private locateUrl(input: string): { fullName: string; number: string; kind: ExternalItemKind } {
    try {
      const url = new URL(input);
      const match = /^\/([A-Za-z0-9-]+\/(?!\.{1,2}\/)[A-Za-z0-9_.-]+)\/(issues|pull)\/([1-9][0-9]*)\/?$/.exec(url.pathname);
      if (url.protocol !== "https:" || url.host !== this.scope.host || url.username || url.password || !match
        || [...url.searchParams.keys()].some(key => !key.startsWith("utm_"))) throw new Error();
      this.numeric(match[3]!);
      return { fullName: match[1]!, number: match[3]!, kind: match[2] === "issues" ? "issue" : "pull_request" };
    } catch { throw new StapleError("validation", "Paste an issue or pull request URL on the configured GitHub host without credentials or custom query parameters"); }
  }

  private locateKey(key: string): { fullName?: string; number: string; kind?: ExternalItemKind } {
    const match = /^(?:([A-Za-z0-9-]+\/(?!\.{1,2}#)[A-Za-z0-9_.-]+)#|#?)([1-9][0-9]*)$/.exec(key);
    if (!match) throw new StapleError("validation", "Use an issue number or owner/repository#number");
    this.numeric(match[2]!);
    return { fullName: match[1], number: match[2]! };
  }

  private searchRepo(input: string | undefined): string {
    try {
      const url = new URL(input!);
      const apiHost = this.scope.host === "github.com" ? "api.github.com" : this.scope.host;
      const prefix = this.scope.host === "github.com" ? "/repos/" : "/api/v3/repos/";
      const name = url.pathname.slice(prefix.length);
      if (url.protocol !== "https:" || url.host !== apiHost || url.username || url.password || url.search || url.hash || !url.pathname.startsWith(prefix)
        || !repository.shape.full_name.safeParse(name).success) throw new Error();
      return name;
    } catch { throw new StapleError("unavailable", "GitHub search returned an unexpected repository reference"); }
  }

  private numeric(id: string) {
    if (!/^[1-9][0-9]*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new StapleError("validation", "GitHub identifiers must be positive safe integers");
  }

  private cursor(page: number, binding: string) { return Buffer.from(JSON.stringify([this.scope.host, binding, page])).toString("base64url"); }
  private page(cursor: string | undefined, binding: string): number {
    if (cursor === undefined) return 1;
    try {
      if (cursor.length > 2048) throw new Error();
      const [host, query, page] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      if (host !== this.scope.host || query !== binding || !Number.isSafeInteger(page) || page < 2 || page > 10_000) throw new Error();
      return page;
    } catch { throw new StapleError("cursor_invalid", "Search changed or its GitHub cursor is invalid; start again"); }
  }
}

/**
 * Accounts gh reports as signed in and active, per host. Current gh prints
 * "Logged in to HOST account LOGIN" with an "Active account" line; before 2.40 it printed
 * "Logged in to HOST as LOGIN" and had one account per host. Failed logins are skipped.
 */
export function parseGhAuthStatus(output: string): Array<{ host: string; login: string }> {
  const accounts: Array<{ host: string; login: string; active: boolean | null }> = [];
  for (const line of output.split(/\r?\n/)) {
    const login = /Logged in to ([a-z0-9][a-z0-9.-]*(?::[0-9]+)?) (?:account|as) ([A-Za-z0-9-]{1,80})\b/i.exec(line);
    if (login) { accounts.push({ host: login[1]!.toLowerCase(), login: login[2]!, active: null }); continue; }
    const active = /Active account: (true|false)/.exec(line);
    if (active && accounts.length && accounts.at(-1)!.active === null) accounts.at(-1)!.active = active[1] === "true";
  }
  return accounts.filter(a => a.active !== false).map(({ host, login }) => ({ host, login }));
}
