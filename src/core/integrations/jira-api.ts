import { createHash } from "node:crypto";
import { z } from "zod";
import { StapleError } from "../types.js";
import { healthFromError } from "./health.js";
import { adfToMarkdown } from "./jira-adf.js";
import { sharedBudget, type RequestBudget } from "./rate-limit.js";
import type { ConnectionHealth, ContainerKind, ExternalContainer, ExternalItem, ExternalItemRef, ExternalLocator, ExternalPage, ExternalSearch, ExternalStatus, ExternalStatusCategory, IntegrationAdapter, ProviderReadOptions } from "./contracts.js";

/** A Jira Cloud site's own address, where every issue URL lives. */
export const JIRA_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/;
const timestamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const numericId = z.string().regex(/^[1-9][0-9]{0,19}$/);
/** Atlassian account ids: a legacy hex id, or `<number>:<uuid>`. */
const accountId = z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/);
const email = z.string().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
const credentialEnv = z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/);
/**
 * `scopeId` is the site's cloud id, `account` the Atlassian account the token belonged to when the
 * connection was made, and `email` the Basic-auth user name that goes with the token. `route` is
 * where that token was accepted: the Atlassian gateway (absent, the default) or the site itself.
 */
export const jiraConnectionSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), providerId: z.literal("jira"), mode: z.literal("api"),
  host: z.string().regex(JIRA_HOST), scopeId: uuid, account: accountId, email, credentialEnv,
  route: z.enum(["gateway", "site"]).optional(),
}).strict();
export type JiraApiConnection = z.infer<typeof jiraConnectionSchema>;
/** Who a token answers for on which site, for configure to bind. */
export interface JiraIdentity { host: string; scopeId: string; account: string; login: string | null; route: JiraRoute }
type JiraRoute = "gateway" | "site";
type JiraTarget = Pick<JiraApiConnection, "host" | "scopeId" | "email" | "credentialEnv"> & { route?: JiraRoute };
type Transport = { fetch?: typeof fetch; credential?: () => string | undefined; budget?: (token: string) => RequestBudget };

/**
 * Scoped API tokens are accepted only through the gateway; configure tries it first and falls back
 * to the site's own address for a token the gateway refuses, then remembers which one answered.
 */
const GATEWAY = "https://api.atlassian.com/ex/jira";
/** A cautious per-minute floor; Jira Cloud's limits are cost-based and its 429 Retry-After governs beyond it. */
const RATE_FLOOR = 100;
const PAGE_SIZE = 25;
const PROJECT_PAGE = 50;
const MAX_START = 100_000;
const MAX_BYTES = 8_000_000;
const TIMEOUT_MS = 15_000;
const CONTEXT_ITEMS = 50;
/** Description and context block each stay under these, so a saved copy fits the store's 256 KiB body. */
const DESCRIPTION_BYTES = 200_000;
const CONTEXT_BYTES = 50_000;
const KEY = /^([A-Z][A-Z0-9_]{0,49})-([1-9][0-9]{0,11})$/;
const FIELDS = "summary,status,description,issuetype,priority,resolution,assignee,reporter,labels,components,fixVersions,duedate,parent,subtasks,issuelinks,project";

/** `acme`, `acme.atlassian.net` or any https address on it, with or without the scheme, as the site's host. Anything else is refused. */
export function jiraSite(input: string): string {
  const typed = input.trim().toLowerCase();
  let host = typed;
  if (!typed.includes("://") && typed.includes("/")) host = typed.slice(0, typed.indexOf("/"));
  else if (typed.includes("/") || typed.includes(":")) {
    try {
      const url = new URL(typed);
      if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error();
      host = url.host;
    } catch { host = ""; }
  } else if (!typed.includes(".")) host = `${typed}.atlassian.net`;
  if (!JIRA_HOST.test(host)) throw new StapleError("validation", "Name a Jira Cloud Atlassian site, like acme or acme.atlassian.net");
  return host;
}

const named = z.object({ name: z.string().max(1024) }).nullable().optional();
const person = z.object({ displayName: z.string().max(512).nullable().optional() }).nullable().optional();
const status = z.object({ id: z.string().max(64), name: z.string().max(512), statusCategory: z.object({ key: z.string().max(64) }).nullable().optional() });
const brief = z.object({ key: z.string().max(128), fields: z.object({ summary: z.string().max(8192).optional(), status: z.object({ name: z.string().max(512) }).nullable().optional() }).nullable().optional() });
const issue = z.object({
  id: numericId, key: z.string().regex(KEY),
  fields: z.object({
    summary: z.string().max(8192), description: z.unknown().optional(), status: status.nullable().optional(),
    created: z.string().max(64).optional(),
    issuetype: named, priority: named, resolution: named, assignee: person, reporter: person,
    labels: z.array(z.string().max(512)).max(5000).nullable().optional(),
    components: z.array(z.object({ name: z.string().max(1024) })).max(5000).nullable().optional(),
    fixVersions: z.array(z.object({ name: z.string().max(1024) })).max(5000).nullable().optional(),
    duedate: z.string().max(64).nullable().optional(),
    parent: brief.nullable().optional(),
    subtasks: z.array(brief).max(5000).nullable().optional(),
    issuelinks: z.array(z.object({
      type: z.object({ inward: z.string().max(256), outward: z.string().max(256) }),
      inwardIssue: z.object({ key: z.string().max(128) }).optional(), outwardIssue: z.object({ key: z.string().max(128) }).optional(),
    })).max(5000).nullable().optional(),
    project: z.object({ id: numericId, key: z.string().max(64), name: z.string().max(1024) }),
  }),
});
type Issue = z.infer<typeof issue>;
const project = z.object({ id: numericId, key: z.string().max(64), name: z.string().max(1024) });
type Project = z.infer<typeof project>;
const myself = z.object({ accountId, displayName: z.string().max(512).nullable().optional() });
type Myself = z.infer<typeof myself>;

/**
 * The site's cloud id (asked without a credential), then the token's user: through the gateway,
 * else, for a token the gateway refuses, through the site itself.
 */
export async function discoverJira(site: string, address: string, env: string, dependencies: Transport = {}): Promise<JiraIdentity> {
  const host = jiraSite(site);
  if (!credentialEnv.safeParse(env).success) throw new StapleError("validation", "Name the Jira API token variable in capitals, like STAPLE_JIRA_API_TOKEN");
  if (!email.safeParse(address.trim()).success) throw new StapleError("validation", "Use the email address of the Atlassian account the API token belongs to");
  const scopeId = await tenantOf(host, dependencies);
  const target = { host, scopeId, email: address.trim(), credentialEnv: env };
  let route: JiraRoute = "gateway";
  let found: Myself;
  try { found = await jiraGet(target, dependencies, "/myself", null, myself); }
  catch (error) {
    if (!(error instanceof StapleError) || error.code !== "auth" || !(dependencies.credential ?? (() => process.env[env]))()) throw error;
    // Only the site's own address answers for a classic token on some accounts. If it refuses too, the gateway's answer stands.
    try { found = await jiraGet({ ...target, route: "site" }, dependencies, "/myself", null, myself); route = "site"; }
    catch { throw error; }
  }
  return { host, scopeId, account: found.accountId, login: found.displayName || null, route };
}

/**
 * The one check that a token answers for the expected user on the expected site, made on every
 * adapter and when configure is given ids, so both refuse with the same words. An omitted
 * expectation is not checked.
 */
export function checkJiraIdentity(found: Pick<JiraIdentity, "account" | "scopeId" | "login">, expected: { account?: string; scopeId?: string }, env: string) {
  if (expected.account !== undefined && found.account !== expected.account) {
    throw new StapleError("auth", `The API token in ${env} belongs to ${found.login ?? "another Atlassian account"}, not the Jira user this connection was made with.`,
      { reason: "account_mismatch", ...(found.login ? { login: found.login } : {}) });
  }
  if (expected.scopeId !== undefined && found.scopeId !== expected.scopeId) throw new StapleError("forbidden", "That Atlassian site is not the Jira site this connection was made with.");
}

/** API token stays in the server environment. IO is injectable, never a configurable remote URL. */
export class JiraApiAdapter implements IntegrationAdapter {
  readonly scope;
  readonly connection;
  readonly label = "Jira";
  private readonly config: JiraApiConnection;
  private readonly transport: Transport;
  private readonly now: () => Date;
  private user: Promise<Myself> | null = null;
  /** Issues read by key in this operation: one search over several projects reads a typed key once. */
  private readonly keys = new Map<string, Promise<Issue | null>>();
  constructor(config: JiraApiConnection, dependencies: Transport & { now?: () => Date } = {}) {
    const parsed = jiraConnectionSchema.safeParse(config);
    if (!parsed.success) throw new StapleError("validation", "Configure Jira with its site, your Atlassian email and the name of the environment variable holding the API token");
    this.config = parsed.data;
    this.scope = { providerId: "jira", host: this.config.host, scopeId: this.config.scopeId };
    this.connection = { id: this.config.id, mode: "api" };
    this.transport = { fetch: dependencies.fetch, credential: dependencies.credential, budget: dependencies.budget };
    this.now = dependencies.now ?? (() => new Date());
  }

  async validate(options?: ProviderReadOptions): Promise<ConnectionHealth> {
    try {
      const found = await this.me(options);
      // A site renamed or given to another tenant would build links nobody can open.
      if (await tenantOf(this.scope.host, this.transport, options) !== this.scope.scopeId) {
        throw new StapleError("unavailable", `${this.scope.host} is no longer the Jira site this connection was made with. Connect Jira again with the site's current address.`, { reason: "renamed" });
      }
      return { state: "ready", identity: { login: found.displayName || `Jira user ${found.accountId}`, organization: this.scope.host } };
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (!(error instanceof StapleError)) throw error;
      return healthFromError(error);
    }
  }

  /** Projects, the sources a workspace is mapped by, by name. */
  async listContainers(cursor?: string, options?: ProviderReadOptions): Promise<ExternalPage<ExternalContainer>> {
    const startAt = cursor === undefined ? 0 : this.after(cursor, "projects", z.number().int().min(0).max(MAX_START));
    const page = await this.get("/project/search", new URLSearchParams({ startAt: String(startAt), maxResults: String(PROJECT_PAGE), orderBy: "name" }),
      z.object({ values: z.array(project).max(PROJECT_PAGE * 2), isLast: z.boolean().optional() }), options);
    const next = startAt + page.values.length;
    const last = page.isLast ?? page.values.length < PROJECT_PAGE;
    return { items: page.values.map(p => this.container(p)), nextCursor: last || !page.values.length || next > MAX_START ? null : this.cursor("projects", next) };
  }

  async readContainer(id: string, kind: ContainerKind, options?: ProviderReadOptions): Promise<ExternalContainer | null> {
    if (kind !== "project") throw new StapleError("validation", "Jira sources are projects");
    if (!numericId.safeParse(id).success) throw new StapleError("validation", "Jira project ids are numbers");
    try { return this.container(await this.get(`/project/${id}`, null, project, options)); }
    catch (error) { if (error instanceof StapleError && error.code === "not_found") return null; throw error; }
  }

  /**
   * One project's issues matching the text, most recently updated first. A typed key in that
   * project is also read exactly and shown first, since Jira's text search does not match keys.
   */
  async searchIssues(search: ExternalSearch, options?: ProviderReadOptions): Promise<ExternalPage<ExternalItem>> {
    if (search.text.length > 256 || /[\x00-\x1f]/.test(search.text)) throw new StapleError("validation", "Use at most 256 characters of search text");
    if (search.spaceId !== undefined || search.listId !== undefined || search.boardId !== undefined) throw new StapleError("validation", "Jira searches a project");
    if (search.containerId !== undefined && search.containerId !== this.scope.scopeId) throw new StapleError("validation", "Search the connected Jira site");
    const projectId = search.projectId;
    if (projectId === undefined) throw new StapleError("validation", "Choose a Jira project to search");
    if (!numericId.safeParse(projectId).success) throw new StapleError("validation", "Jira project ids are numbers");
    // Words only: syntax characters go, and lower case keeps AND, OR and NOT from reading as operators.
    const words = search.text.replace(/[+\-&|!(){}[\]^~*?\\:"'/]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
    const since = search.updatedSince;
    if (since !== undefined && (search.text.trim() || !timestamp.safeParse(since).success)) {
      throw new StapleError("validation", "Jira discovery requires an ISO timestamp and no search text");
    }
    // Unquoted JQL date numbers are epoch milliseconds, independent of the reader's Jira time zone.
    const jql = since
      ? `project = ${projectId} AND updated >= ${Date.parse(since)} ORDER BY updated DESC, key DESC`
      : `project = ${projectId}${words ? ` AND text ~ "${words}"` : ""} ORDER BY updated DESC`;
    const binding = JSON.stringify(["issues", search.text.trim().toLowerCase(), projectId, ...(since ? [since] : [])]);
    // The cursor carries Jira's page token and the issue the first page showed by exact key.
    const position = z.tuple([z.string().min(1).max(4096), numericId.nullable()]);
    let token: string | null = null;
    let shown: string | null = null;
    if (search.cursor !== undefined) [token, shown] = this.after(search.cursor, binding, position);
    const params = new URLSearchParams({ jql, fields: since ? "summary,status,created,labels,project" : FIELDS, maxResults: String(PAGE_SIZE) });
    if (token) params.set("nextPageToken", token);
    const page = await this.get("/search/jql", params,
      z.object({ issues: z.array(issue).max(PAGE_SIZE * 4), nextPageToken: z.string().min(1).max(4096).nullable().optional(),
        isLast: z.boolean().optional(), warnings: z.array(z.unknown()).nullish() }), options);
    // Jira can report truncated results alongside HTTP 200 and isLast=true.
    if (since && page.warnings?.length) throw new StapleError("unavailable", "Jira warned that the issue search may be incomplete");
    const items: ExternalItem[] = [];
    for (const source of page.issues) {
      if (source.fields.project.id !== projectId) throw new StapleError("unavailable", "Jira returned an issue outside the selected project");
      if (source.id !== shown && !items.some(i => i.ref.id === source.id)) items.push(this.item(source, !!since));
    }
    const typed = KEY.exec(search.text.trim().toUpperCase());
    if (search.cursor === undefined && typed) {
      const exact = await this.byKey(typed[0], options);
      if (exact && exact.fields.project.id === projectId) {
        const at = items.findIndex(i => i.ref.id === exact.id);
        if (at >= 0) items.splice(at, 1);
        items.unshift(this.item(exact));
        shown = exact.id;
      }
    }
    if (since && page.isLast !== true && (!page.nextPageToken || page.nextPageToken === token)) {
      throw new StapleError("unavailable", "Jira returned incomplete issue pagination");
    }
    const more = page.nextPageToken && page.isLast !== true;
    return { items, nextCursor: more ? this.cursor(binding, [page.nextPageToken, shown]) : null };
  }

  async resolve(locator: ExternalLocator, options?: ProviderReadOptions) {
    let key: string;
    if ("url" in locator) {
      let found: string | null = null;
      try {
        const u = new URL(locator.url);
        if (u.protocol !== "https:" || u.host !== this.scope.host || u.username || u.password) throw new Error();
        found = /^\/browse\/([A-Za-z][A-Za-z0-9_]{0,49}-[1-9][0-9]{0,11})\/?$/.exec(u.pathname)?.[1] ?? u.searchParams.get("selectedIssue");
        if (!found || !KEY.test(found.toUpperCase())) throw new Error();
      } catch { throw new StapleError("validation", `Paste an exact https://${this.scope.host}/browse/… issue URL`); }
      key = found.toUpperCase();
    } else {
      if (locator.containerId !== this.scope.scopeId) throw new StapleError("validation", "Select the connected Jira site for this issue key");
      const typed = locator.key.trim().toUpperCase();
      if (!KEY.test(typed)) throw new StapleError("validation", "Use a Jira issue key, like ENG-123");
      key = typed;
    }
    const source = await this.byKey(key, options);
    if (!source) return null;
    const found = this.item(source);
    return { ref: found.ref, key: found.key, url: found.url };
  }

  async readIssue(ref: ExternalItemRef, options?: ProviderReadOptions): Promise<ExternalItem> {
    if (ref.providerId !== "jira" || ref.host !== this.scope.host || ref.scopeId !== this.scope.scopeId || ref.containerId !== this.scope.scopeId || ref.kind !== "issue") {
      throw new StapleError("validation", "Reference belongs to a different Jira site");
    }
    if (!numericId.safeParse(ref.id).success) throw new StapleError("validation", "Jira issue ids are numbers");
    const source = await this.get(`/issue/${ref.id}`, new URLSearchParams({ fields: options?.verifyIssue ? FIELDS + ",created" : FIELDS }), issue, options);
    if (source.id !== ref.id) throw new StapleError("unavailable", "Jira returned a different issue; resolve its current URL again");
    const result = this.item(source);
    if (options?.verifyIssue) result.discovery = this.item(source, true).discovery;
    return result;
  }

  /** An issue by key; Jira follows a moved issue's old key. Null when it is not there or not visible. */
  private byKey(key: string, options?: ProviderReadOptions): Promise<Issue | null> {
    let held = this.keys.get(key);
    if (!held) {
      held = this.get(`/issue/${encodeURIComponent(key)}`, new URLSearchParams({ fields: FIELDS }), issue, options)
        .catch((error: unknown) => { if (error instanceof StapleError && error.code === "not_found") return null; throw error; });
      const kept = held;
      kept.catch(() => { if (this.keys.get(key) === kept) this.keys.delete(key); });
      this.keys.set(key, held);
    }
    return held;
  }

  /** GET /myself once per adapter, which is built per operation: the check every command makes. */
  private me(options?: ProviderReadOptions): Promise<Myself> {
    if (!this.user) {
      const held = jiraGet(this.config, this.transport, "/myself", null, myself, options).then(found => {
        checkJiraIdentity({ account: found.accountId, scopeId: this.scope.scopeId, login: found.displayName || null }, { account: this.config.account }, this.config.credentialEnv);
        return found;
      });
      held.catch(() => { if (this.user === held) this.user = null; });
      this.user = held;
    }
    return this.user;
  }

  private async get<S extends z.ZodTypeAny>(path: string, params: URLSearchParams | null, shape: S, options?: ProviderReadOptions): Promise<z.infer<S>> {
    await this.me(options);
    return jiraGet(this.config, this.transport, path, params, shape, options);
  }

  private container(p: Project): ExternalContainer {
    return { id: p.id, name: `${p.key} · ${p.name}`, url: `https://${this.scope.host}/browse/${encodeURIComponent(p.key)}` };
  }

  private item(source: Issue, discover = false): ExternalItem {
    const status = source.fields.status ? statusOf(source.fields.status) : null;
    let discovery: ExternalItem["discovery"];
    if (discover) {
      const created = source.fields.created;
      if (!created || !timestamp.safeParse(created).success) {
        throw new StapleError("unavailable", "Jira returned a missing or invalid issue creation time");
      }
      const labels = source.fields.labels;
      discovery = { openedAt: new Date(created).toISOString(), active: status?.category !== "completed",
        ...(labels && (status?.category === "started" || status?.category === "unstarted") ? { labels } : {}) };
    }
    return {
      // The site is the container: an issue moved to another project keeps its id and its links.
      ref: { ...this.scope, containerId: this.scope.scopeId, id: source.id, kind: "issue" },
      key: source.key, url: `https://${this.scope.host}/browse/${source.key}`,
      title: source.fields.summary, body: discover ? null : issueBody(source), status,
      ...(discovery ? { discovery } : {}),
      fetchedAt: this.now().toISOString(), projectId: source.fields.project.id,
    };
  }

  private binding(binding: string) {
    return createHash("sha256").update(JSON.stringify([this.config.id, this.scope.host, this.scope.scopeId, this.config.email, this.config.credentialEnv, binding])).digest("hex");
  }
  private cursor(binding: string, position: unknown) {
    return Buffer.from(JSON.stringify([this.binding(binding), position])).toString("base64url");
  }
  private after<S extends z.ZodTypeAny>(cursor: string, binding: string, position: S): z.infer<S> {
    try {
      if (cursor.length > 6000) throw new Error();
      const [hash, value] = z.tuple([z.string(), position]).parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
      if (hash !== this.binding(binding)) throw new Error();
      return value;
    } catch { throw new StapleError("cursor_invalid", "Jira search or connection changed; start again"); }
  }
}

const CATEGORIES: Record<string, ExternalStatusCategory> = { new: "unstarted", indeterminate: "started", done: "completed" };
function statusOf(s: z.infer<typeof status>): ExternalStatus {
  const category = CATEGORIES[s.statusCategory?.key ?? ""];
  return { id: s.id, name: s.name.slice(0, 512), ...(category ? { category } : {}) };
}

/** The site's cloud id, from its public tenant_info. No credential goes to the site. */
async function tenantOf(host: string, transport: Transport, options?: ProviderReadOptions): Promise<string> {
  const body = await request(`https://${host}/_edge/tenant_info`, null, transport, null, options, z.object({ cloudId: uuid }), {
    404: () => new StapleError("not_found", `${host} is not a Jira Cloud site Staple can find; check the address`),
  });
  return body.cloudId;
}

/** One authenticated GET for the connection's site, through the gateway or the site as configure found. */
function jiraGet<S extends z.ZodTypeAny>(config: JiraTarget, transport: Transport, path: string,
  params: URLSearchParams | null, shape: S, options?: ProviderReadOptions): Promise<z.infer<S>> {
  options?.signal?.throwIfAborted();
  const env = config.credentialEnv;
  const token = (transport.credential ?? (() => process.env[env]))();
  if (!token || token.length > 4096 || /\s/.test(token)) return Promise.reject(new StapleError("auth", `${env} isn't set where Staple runs.`));
  const budget = (transport.budget ?? (t => sharedBudget(createHash("sha256").update(`jira\0${t}`).digest("hex"), "Jira", RATE_FLOOR)))(token);
  const base = config.route === "site" ? `https://${config.host}` : `${GATEWAY}/${config.scopeId}`;
  const url = `${base}/rest/api/3${path}${params?.size ? `?${params}` : ""}`;
  return request(url, `Basic ${Buffer.from(`${config.email}:${token}`).toString("base64")}`, transport, budget, options, shape, {
    401: () => new StapleError("auth", `Jira rejected the API token in ${env}, or it does not belong to that email address.`),
    403: () => new StapleError("forbidden", `The API token in ${env} cannot read this on Jira.`),
  });
}

async function request<S extends z.ZodTypeAny>(url: string, authorization: string | null, transport: Transport, budget: RequestBudget | null,
  options: ProviderReadOptions | undefined, shape: S, refusals: Partial<Record<number, () => StapleError>>): Promise<z.infer<S>> {
  for (let attempt = 0; ; attempt++) {
    // Waits briefly, or throws rate_limited with the provider's own retry time.
    await budget?.take(options?.signal);
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    try {
      const response = await (transport.fetch ?? globalThis.fetch)(url, {
        method: "GET", redirect: "error", signal, headers: { accept: "application/json", ...(authorization ? { authorization } : {}) },
      });
      const wait = budget?.observe(response.headers, response.status) ?? 0;
      if (!response.ok) await response.body?.cancel();
      if (response.status === 429) {
        // One retry when the wait was short enough to take; the next take refuses a long one.
        if (attempt === 0 && budget) continue;
        throw new StapleError("rate_limited", "Jira's rate limit is reached.", { retryAfterSeconds: Math.max(1, Math.ceil(wait / 1000)) });
      }
      const refused = refusals[response.status];
      if (refused) throw refused();
      if (response.status === 401) throw new StapleError("auth", "Jira rejected this request's credentials.");
      if (response.status === 403) throw new StapleError("forbidden", "Jira denied access to this resource");
      if (response.status === 404) throw new StapleError("not_found", "Jira could not find this issue, or the token cannot see it");
      if (response.status === 400) throw new StapleError("validation", "Jira refused this request");
      if (!response.ok) throw new StapleError("unavailable", "Jira is unavailable; try again later");
      let payload: unknown;
      try { payload = JSON.parse(await readBounded(response, MAX_BYTES)); }
      catch (error) { if (error instanceof StapleError) throw error; throw new StapleError("unavailable", "Jira returned an unsupported response"); }
      const parsed = shape.safeParse(payload);
      if (!parsed.success) throw new StapleError("unavailable", "Jira returned an unsupported response");
      return parsed.data;
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (error instanceof StapleError) throw error;
      throw new StapleError("offline", timeout.aborted ? "Jira request timed out; try again later" : "Cannot reach Jira; check this machine's network connection");
    }
  }
}

async function readBounded(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new StapleError("unavailable", "Jira returned an empty response");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new StapleError("unavailable", "Jira response is too large; narrow the search");
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks).toString("utf8");
}

/** Markdown-inert text for one context line: provider names never become links, emphasis or headings. */
function plain(text: string, max = 200): string {
  const short = text.length > max ? `${text.slice(0, max - 1)}…` : text;
  return short.replace(/\s+/g, " ").replace(/([\\`*_[\]<>#|~!])/g, "\\$1");
}

function capped(values: string[]): string {
  const shown = values.slice(0, CONTEXT_ITEMS).join(", ");
  return values.length > CONTEXT_ITEMS ? `${shown} and ${values.length - CONTEXT_ITEMS} more` : shown;
}

/**
 * The description as markdown, then what Jira knows around the issue: project, type, state,
 * people, labels, versions, its parent, subtasks and links. Context only: none of it changes a Staple ticket.
 */
function issueBody(source: Issue): string {
  const f = source.fields;
  const description = adfToMarkdown(f.description, DESCRIPTION_BYTES);
  const lines: string[] = [`- Project: ${plain(`${f.project.key} · ${f.project.name}`)}`];
  if (f.issuetype?.name) lines.push(`- Type: ${plain(f.issuetype.name)}`);
  if (f.status) lines.push(`- Status: ${plain(f.status.name)}`);
  if (f.resolution?.name) lines.push(`- Resolution: ${plain(f.resolution.name)}`);
  if (f.priority?.name) lines.push(`- Priority: ${plain(f.priority.name)}`);
  if (f.assignee?.displayName) lines.push(`- Assignee: ${plain(f.assignee.displayName)}`);
  if (f.reporter?.displayName) lines.push(`- Reporter: ${plain(f.reporter.displayName)}`);
  if (f.labels?.length) lines.push(`- Labels: ${capped(f.labels.map(l => plain(l, 80)))}`);
  if (f.components?.length) lines.push(`- Components: ${capped(f.components.map(c => plain(c.name, 80)))}`);
  if (f.fixVersions?.length) lines.push(`- Fix versions: ${capped(f.fixVersions.map(v => plain(v.name, 80)))}`);
  if (f.duedate) lines.push(`- Due: ${plain(f.duedate, 32)}`);
  if (f.parent) lines.push(`- Parent: ${plain(f.parent.key, 64)}${f.parent.fields?.summary ? ` ${plain(f.parent.fields.summary, 120)}` : ""}`);
  const subtasks = f.subtasks ?? [];
  if (subtasks.length) lines.push(`- Subtasks: ${capped(subtasks.map(s => `${plain(s.key, 64)}${s.fields?.summary ? ` ${plain(s.fields.summary, 120)}` : ""}${s.fields?.status ? ` (${plain(s.fields.status.name, 60)})` : ""}`))}`);
  const links = new Map<string, string[]>();
  for (const link of (f.issuelinks ?? []).slice(0, 500)) {
    const [verb, other] = link.outwardIssue ? [link.type.outward, link.outwardIssue.key] : link.inwardIssue ? [link.type.inward, link.inwardIssue.key] : [null, null];
    if (verb && other) links.set(verb, [...(links.get(verb) ?? []), plain(other, 64)]);
  }
  for (const [verb, keys] of [...links].slice(0, CONTEXT_ITEMS)) lines.push(`- ${plain(verb, 80)}: ${capped(keys)}`);
  let context = `**Jira**\n\n${lines.join("\n")}`;
  if (Buffer.byteLength(context) > CONTEXT_BYTES) context = `${Buffer.from(context).subarray(0, CONTEXT_BYTES).toString("utf8").replace(/\n[^\n]*$/, "")}\n- …`;
  return description ? `${description}\n\n---\n\n${context}` : context;
}
