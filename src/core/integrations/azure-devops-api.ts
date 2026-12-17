import { createHash } from "node:crypto";
import { z } from "zod";
import { StapleError } from "../types.js";
import { healthFromError } from "./health.js";
import type { ConnectionHealth, ContainerKind, ExternalContainer, ExternalItem, ExternalItemRef, ExternalLocator, ExternalPage, ExternalSearch, IntegrationAdapter, ProviderReadOptions } from "./contracts.js";
import { canonicalAzureDevOpsUrl, isServices, placeProblem, placeUrl, SERVICES_HOST, type AzureDevOpsPlace } from "./azure-devops-url.js";

const timestamp = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const uuid = z.string().uuid().toLowerCase();
const CREDENTIAL_ENV = /^[A-Z][A-Z0-9_]{0,127}$/;
export const azureDevOpsConnectionSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), providerId: z.literal("azure_devops"), mode: z.literal("api"),
  /** dev.azure.com for Azure DevOps Services, or an Azure DevOps Server host. Always reached over HTTPS. */
  host: z.string().max(255).toLowerCase(),
  /** The Services organization name, or the Server collection path. */
  organization: z.string().max(130),
  /** The user and organization (collection) GUIDs the token was bound to; names are display context only. */
  account: uuid, scopeId: uuid,
  credentialEnv: z.string().regex(CREDENTIAL_ENV),
}).strict();
export type AzureDevOpsApiConnection = z.infer<typeof azureDevOpsConnectionSchema>;

export interface AzureDevOpsDependencies { fetch?: typeof fetch; credential?: () => string | undefined; now?: () => Date }
export interface AzureDevOpsIdentity { account: string; scopeId: string; login: string | null }
/** An organization (Services) or collection (Server) a token can reach, for the connection form's picker. */
export interface AzureDevOpsOrganization { name: string; id: string }

/** Services takes the current version; Azure DevOps Server 2019 and later all take 5.0. */
const apiVersion = (host: string) => (isServices(host) ? "7.1" : "5.0");
/** The Services profile and account directory, for listing the organizations a token can reach. */
const DIRECTORY = "https://app.vssps.visualstudio.com";
const PAGE_SIZE = 50;
const PROJECT_PAGE_SIZE = 100;
const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 15_000;
const MAX_ID = 2_147_483_647;
const FIELDS = ["System.Id", "System.Title", "System.State", "System.TeamProject", "System.WorkItemType", "System.Description",
  // Bugs in the Agile, Scrum and CMMI processes keep their text here; their form hides System.Description.
  "Microsoft.VSTS.TCM.ReproSteps"];
const DISCOVERY_FIELDS = ["System.Id", "System.Title", "System.State", "System.TeamProject", "System.WorkItemType", "System.CreatedDate", "System.Tags"];

const project = z.object({ id: uuid, name: z.string().min(1).max(256) });
const connectionData = z.object({ authenticatedUser: z.object({ id: uuid, descriptor: z.string().max(512).optional(), providerDisplayName: z.string().max(256).optional() }), instanceId: uuid });
/** The public-access user connectionData answers with, with status 200, when the token is wrong or absent. */
const ANONYMOUS_USER = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const workItem = z.object({
  id: z.number().int().positive().max(MAX_ID),
  fields: z.object({
    "System.Title": z.string().max(8192),
    "System.TeamProject": z.string().min(1).max(256),
    "System.State": z.string().max(256).optional(),
    "System.WorkItemType": z.string().min(1).max(256).optional(),
    "System.CreatedDate": z.string().max(64).optional(),
    "System.Tags": z.string().max(65536).optional(),
    "System.Description": z.string().max(1_000_000).optional(),
    "Microsoft.VSTS.TCM.ReproSteps": z.string().max(1_000_000).optional(),
  }),
});
type WorkItem = z.infer<typeof workItem>;
type Project = z.infer<typeof project>;

/**
 * The HTTPS transport: one fixed origin per organization, the personal access token from the
 * server environment, bounded time and size, and every failure translated to the StapleError
 * taxonomy without the response body or the token. `fetch` is injectable; the origin is not.
 */
class AzureDevOpsClient {
  private readonly fetch: typeof fetch;
  private readonly credential: () => string | undefined;
  readonly now: () => Date;
  constructor(readonly place: AzureDevOpsPlace, private readonly credentialEnv: string, dependencies: AzureDevOpsDependencies = {}) {
    this.fetch = dependencies.fetch ?? globalThis.fetch;
    this.credential = dependencies.credential ?? (() => process.env[credentialEnv]);
    this.now = dependencies.now ?? (() => new Date());
  }

  /** How this place is named in a sentence. */
  private get name() {
    return isServices(this.place.host) ? `organization named ${this.place.organization}` : `collection named ${this.place.organization} on ${this.place.host}`;
  }

  async identity(options?: ProviderReadOptions): Promise<AzureDevOpsIdentity> {
    // connectionData is unversioned; it names the token's user and the organization's GUID.
    let data: z.infer<typeof connectionData>;
    try { ({ data } = await this.request("_apis/connectionData", connectionData, { versioned: false }, options)); }
    catch (error) {
      if (error instanceof StapleError && error.code === "not_found") {
        throw new StapleError("not_found", `Azure DevOps has no ${this.name}, or it was renamed. Add the connection again with its current name.`);
      }
      throw error;
    }
    // Never bind to, or read as, the anonymous user: a rejected token is a sign-in problem.
    if (data.authenticatedUser.id === ANONYMOUS_USER || data.authenticatedUser.descriptor?.startsWith("System:PublicAccess")) {
      throw new StapleError("auth", `Azure DevOps rejected the personal access token in ${this.credentialEnv}.`);
    }
    return { account: data.authenticatedUser.id, scopeId: data.instanceId, login: data.authenticatedUser.providerDisplayName?.trim() || null };
  }

  /** A read under the place's root: https://<host>/<organization or collection>/<path>. */
  request<T>(path: string, schema: z.ZodType<T>, init: { body?: unknown; query?: Record<string, string>; versioned?: boolean }, options?: ProviderReadOptions) {
    return this.read(new URL(`${placeUrl(this.place)}/${path}`), schema, init, options);
  }

  /**
   * One HTTPS read. Only two origins are ever asked: the connection's own host, and for Services the
   * profile directory when listing organizations. Redirects are refused, so the token goes nowhere else.
   */
  async read<T>(url: URL, schema: z.ZodType<T>, init: { body?: unknown; query?: Record<string, string>; versioned?: boolean }, options?: ProviderReadOptions) {
    options?.signal?.throwIfAborted();
    const key = this.credential();
    if (!key || key.length > 4096 || /\s/.test(key)) throw new StapleError("auth", `${this.credentialEnv} isn't set where Staple runs.`);
    if (url.protocol !== "https:" || (url.host !== this.place.host.toLowerCase() && url.origin !== DIRECTORY)) throw new StapleError("validation", "Azure DevOps reads stay on the connection's own host");
    for (const [name, value] of Object.entries(init.query ?? {})) url.searchParams.set(name, value);
    if (init.versioned !== false) url.searchParams.set("api-version", url.origin === DIRECTORY ? "7.1" : apiVersion(this.place.host));
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    try {
      const response = await this.fetch(url.href, {
        method: init.body === undefined ? "GET" : "POST", redirect: "manual", signal,
        headers: {
          accept: "application/json", authorization: `Basic ${Buffer.from(`:${key}`).toString("base64")}`,
          // Without this an unauthenticated call answers with a sign-in page instead of 401.
          "x-tfs-fedauthredirect": "Suppress",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      const status = response.status;
      if (status === 401 || status === 203 || (status >= 300 && status < 400)) {
        await response.body?.cancel();
        throw new StapleError("auth", `Azure DevOps rejected the personal access token in ${this.credentialEnv}.`);
      }
      if (status === 403) { await response.body?.cancel(); throw new StapleError("forbidden", "Azure DevOps denied access to this resource"); }
      if (status === 404) { await response.body?.cancel(); throw new StapleError("not_found", "Azure DevOps resource was not found or is inaccessible"); }
      if (status === 429) {
        const retry = retryAfter(response.headers.get("retry-after"), this.now());
        await response.body?.cancel();
        throw new StapleError("rate_limited", "Azure DevOps's rate limit is reached.", retry ? { retryAfterSeconds: retry } : undefined);
      }
      if (!response.ok) { await response.body?.cancel(); throw new StapleError("unavailable", "Azure DevOps is unavailable or could not complete the request; try again later"); }
      if (!/^application\/json\b/i.test(response.headers.get("content-type") ?? "")) {
        await response.body?.cancel();
        throw new StapleError("unavailable", "Azure DevOps returned an unsupported response");
      }
      const parsed = schema.safeParse(await readJson(response));
      if (!parsed.success) throw new StapleError("unavailable", "Azure DevOps returned an unsupported response");
      return { data: parsed.data, headers: response.headers };
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (error instanceof StapleError) throw error;
      throw new StapleError("offline", timeout.aborted ? "Azure DevOps request timed out; try again later" : "Cannot reach Azure DevOps; check this machine's network connection");
    }
  }
}

function checkCredentialEnv(credentialEnv: string) {
  if (!CREDENTIAL_ENV.test(credentialEnv)) throw new StapleError("validation", "Name the environment variable that holds the personal access token, such as STAPLE_AZURE_DEVOPS_PAT");
}

/** The organization (or collection) and user a token belongs to, for binding a new connection. Reads nothing else. */
export function discoverAzureDevOps(organization: string, credentialEnv: string, dependencies: AzureDevOpsDependencies = {}, host: string = SERVICES_HOST): Promise<AzureDevOpsIdentity> {
  const problem = placeProblem({ host, organization });
  if (problem) throw new StapleError("validation", problem);
  checkCredentialEnv(credentialEnv);
  return new AzureDevOpsClient({ host: host.toLowerCase(), organization }, credentialEnv, dependencies).identity();
}

const NAMED = z.object({ value: z.array(z.unknown()).max(1000) });
/**
 * The organizations (Services) or collections (Server) a token can reach, sorted by name. Services
 * lists them only for a token made for all accessible organizations; an organization-scoped token
 * is refused there, and the form falls back to a typed name.
 */
export async function listAzureDevOpsOrganizations(credentialEnv: string, dependencies: AzureDevOpsDependencies = {}, host: string = SERVICES_HOST): Promise<AzureDevOpsOrganization[]> {
  checkCredentialEnv(credentialEnv);
  // The client's place only fixes which host may be asked; listing reads no organization.
  const place = { host: host.toLowerCase(), organization: "DefaultCollection" };
  if (!isServices(place.host) && placeProblem(place)) throw new StapleError("validation", "Use dev.azure.com or an Azure DevOps Server host name, like tfs.example.com");
  const client = new AzureDevOpsClient(place, credentialEnv, dependencies);
  let entries: Array<{ name: string; id: string }>;
  if (isServices(place.host)) {
    const me = await client.read(new URL(`${DIRECTORY}/_apis/profile/profiles/me`), z.object({ id: uuid }), {});
    const { data } = await client.read(new URL(`${DIRECTORY}/_apis/accounts`), NAMED, { query: { memberId: me.data.id } });
    entries = data.value.flatMap(a => { const p = z.object({ accountId: uuid, accountName: z.string() }).safeParse(a); return p.success ? [{ name: p.data.accountName, id: p.data.accountId }] : []; });
  } else {
    const { data } = await client.read(new URL(`https://${place.host}/_apis/projectCollections`), NAMED, {});
    entries = data.value.flatMap(c => { const p = z.object({ id: uuid, name: z.string() }).safeParse(c); return p.success ? [p.data] : []; });
  }
  // Only names a connection could be made with: anything else is not offered.
  return entries.filter(e => !placeProblem({ host: place.host, organization: e.name })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Read-only Azure DevOps Services adapter. Identity is the organization GUID, the project GUID and
 * the numeric work item id; organization and project names only build URLs and display keys.
 * Every command verifies the token's user and organization once before reading anything.
 */
export class AzureDevOpsApiAdapter implements IntegrationAdapter {
  readonly scope;
  readonly connection;
  readonly label = "Azure DevOps";
  private readonly client: AzureDevOpsClient;
  private bound: Promise<AzureDevOpsIdentity> | null = null;
  private readonly projects = new Map<string, Promise<Project>>();
  private readonly stateCategories = new Map<string, Map<string, string>>();
  constructor(private readonly config: AzureDevOpsApiConnection, dependencies: AzureDevOpsDependencies = {}) {
    const parsed = azureDevOpsConnectionSchema.safeParse(config);
    if (!parsed.success || placeProblem(parsed.data)) throw new StapleError("validation", "Configure an Azure DevOps organization, its GUID, your user GUID and a credential environment variable");
    this.config = parsed.data;
    this.scope = { providerId: "azure_devops", host: this.config.host, scopeId: this.config.scopeId };
    this.connection = { id: config.id, mode: "api" };
    this.client = new AzureDevOpsClient(this.config, this.config.credentialEnv, dependencies);
  }

  async validate(options?: ProviderReadOptions): Promise<ConnectionHealth> {
    try {
      const who = await this.verify(options);
      return { state: "ready", identity: who.login ? { login: who.login, organization: this.config.organization } : null };
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (!(error instanceof StapleError)) throw error;
      return healthFromError(error);
    }
  }

  async listContainers(cursor?: string, options?: ProviderReadOptions): Promise<ExternalPage<ExternalContainer>> {
    const binding = "projects";
    const token = this.after(cursor, binding);
    await this.verify(options);
    const { data, headers } = await this.get("_apis/projects", z.object({ value: z.array(project).max(PROJECT_PAGE_SIZE) }),
      { $top: String(PROJECT_PAGE_SIZE), ...(token ? { continuationToken: token } : {}) }, options);
    for (const p of data.value) this.projects.set(p.name.toLowerCase(), Promise.resolve(p));
    const next = headers.get("x-ms-continuationtoken")?.trim() || null;
    if (next !== null && (next === token || next.length > 2048)) throw new StapleError("unavailable", "Azure DevOps returned an invalid pagination token");
    return { items: data.value.map(p => this.container(p)), nextCursor: next && data.value.length ? this.encode(binding, next) : null };
  }

  async readContainer(id: string, kind: ContainerKind, options?: ProviderReadOptions): Promise<ExternalContainer | null> {
    if (kind !== "project") throw new StapleError("validation", "Azure DevOps containers are projects");
    this.checkUuid(id);
    await this.verify(options);
    try {
      const { data } = await this.get(`_apis/projects/${id}`, project, {}, options);
      return data.id === id.toLowerCase() ? this.container(data) : null;
    } catch (error) {
      if (error instanceof StapleError && error.code === "not_found") return null;
      throw error;
    }
  }

  /**
   * WIQL over one project, newest work item first. WIQL has no cursor, so pages are keyset on the
   * immutable id: the cursor carries the last id shown and the next query asks for smaller ones.
   */
  async searchIssues(search: ExternalSearch, options?: ProviderReadOptions): Promise<ExternalPage<ExternalItem>> {
    const text = search.text.trim();
    if (text.length > 256 || /[\x00-\x1f\x7f]/.test(text)) throw new StapleError("validation", "Use at most 256 characters of search text");
    if (search.projectId !== undefined) throw new StapleError("validation", "Azure DevOps searches a project container");
    if (search.containerId !== undefined) this.checkUuid(search.containerId);
    const since = search.updatedSince;
    if (since !== undefined && (text || !search.containerId || !timestamp.safeParse(since).success)) {
      throw new StapleError("validation", "Azure DevOps discovery requires a project, an ISO timestamp and no search text");
    }
    const binding = JSON.stringify(["work-items", text, search.containerId ?? null, ...(since ? [since] : [])]);
    const before = this.after(search.cursor, binding);
    if (before !== null && !/^[1-9][0-9]{0,9}$/.test(before)) throw new StapleError("cursor_invalid", "Azure DevOps search changed; start again");
    await this.verify(options);
    const scoped = search.containerId ? await this.project(search.containerId, options) : null;
    const changed = since ? `[System.ChangedDate] >= '${new Date(since).toISOString()}'` : null;
    const conditions = [scoped ? "[System.TeamProject] = @project" : null, changed, textCondition(text), before ? `[System.Id] < ${before}` : null].filter(Boolean);
    const query = `SELECT [System.Id] FROM WorkItems WHERE ${conditions.length ? conditions.join(" AND ") : "[System.Id] > 0"} ORDER BY [System.Id] DESC`;
    const { data } = await this.post(`${scoped ? `${scoped.id}/` : ""}_apis/wit/wiql`, { query },
      z.object({ workItems: z.array(z.object({ id: z.number().int().positive().max(MAX_ID) })).max(PAGE_SIZE + 1) }),
      { $top: String(PAGE_SIZE + 1), ...(since ? { timePrecision: "true" } : {}) }, options);
    const ids = data.workItems.map(w => w.id);
    if (ids.some((id, i) => (i > 0 && id >= ids[i - 1]!) || (before !== null && id >= Number(before)))) {
      throw new StapleError("unavailable", "Azure DevOps returned results out of order; start the search again");
    }
    const shown = ids.slice(0, PAGE_SIZE);
    const items: ExternalItem[] = [];
    const batch = await this.batch(shown, options, since ? DISCOVERY_FIELDS : FIELDS);
    if (since && batch.length !== shown.length) throw new StapleError("unavailable", "Azure DevOps returned an incomplete work item batch");
    for (const source of batch) {
      const owner = await this.projectNamed(source.fields["System.TeamProject"], options);
      if (scoped && owner.id !== scoped.id) throw new StapleError("unavailable", "Azure DevOps returned a work item outside the selected project");
      const discovery = since ? await this.discovery(source, owner, options) : undefined;
      items.push(this.item(source, owner, discovery));
    }
    return { items, nextCursor: ids.length > PAGE_SIZE ? this.encode(binding, String(shown.at(-1))) : null };
  }

  /** Process-specific state names are editable. Only the workflow category determines closure. */
  private async discovery(source: WorkItem, owner: Project, options?: ProviderReadOptions): Promise<NonNullable<ExternalItem["discovery"]>> {
    const openedAt = source.fields["System.CreatedDate"];
    if (!openedAt || !timestamp.safeParse(openedAt).success) {
      throw new StapleError("unavailable", "Azure DevOps returned a missing or invalid work item creation time");
    }
    const type = source.fields["System.WorkItemType"];
    const state = source.fields["System.State"];
    let category: string | undefined;
    if (type && state && type !== "." && type !== "..") {
      const path = `${owner.id}/_apis/wit/workitemtypes/${encodeURIComponent(type)}/states`;
      let categories = this.stateCategories.get(path);
      if (!categories) {
        // Server 2019 exposed the states endpoint only as a preview. Services uses its normal version.
        const init = isServices(this.config.host) ? {} : { versioned: false, query: { "api-version": "5.0-preview.1" } };
        const { data } = await this.client.request(path, z.object({ value: z.array(z.object({ name: z.string(), category: z.string() })) }), init, options);
        categories = new Map(data.value.map(entry => [entry.name, entry.category]));
        this.stateCategories.set(path, categories);
      }
      category = categories.get(state);
    }
    const active = category !== "Completed" && category !== "Removed";
    // Unknown workflows remain visible for manual review but must never trigger a label rule.
    const tags = source.fields["System.Tags"];
    const labels = tags && (category === "Proposed" || category === "InProgress" || category === "Resolved")
      ? tags.split(";").map(tag => tag.trim()).filter(Boolean) : undefined;
    return { openedAt: new Date(openedAt).toISOString(), active, ...(labels ? { labels } : {}) };
  }

  async resolve(locator: ExternalLocator, options?: ProviderReadOptions) {
    let id: number;
    if ("url" in locator) {
      try {
        // An older <organization>.visualstudio.com address is the same page on dev.azure.com.
        const u = new URL(canonicalAzureDevOpsUrl(locator.url) ?? locator.url);
        if (u.protocol !== "https:" || u.host !== this.config.host || u.username || u.password) throw new Error();
        const root = new URL(placeUrl(this.config)).pathname.toLowerCase();
        if (!`${u.pathname.toLowerCase()}/`.startsWith(`${root}/`)) {
          throw new StapleError("validation", `The Azure DevOps URL belongs to a different ${isServices(this.config.host) ? "organization" : "collection"}; use a connection for it`);
        }
        const match = /^(?:\/[^/]+)?\/_workitems\/edit\/([1-9][0-9]{0,9})\/?$/.exec(u.pathname.slice(root.length));
        if (!match) throw new Error();
        id = Number(match[1]);
      } catch (error) {
        if (error instanceof StapleError) throw error;
        throw new StapleError("validation", `Paste an exact ${placeUrl(this.config)}/project/_workitems/edit/123 URL`);
      }
    } else {
      this.checkUuid(locator.containerId);
      const match = /^(?:[^#]*#)?([1-9][0-9]{0,9})$/.exec(locator.key.trim());
      if (!match) throw new StapleError("validation", "Use an Azure DevOps work item number such as 123 and select its project");
      id = Number(match[1]);
    }
    if (id > MAX_ID) throw new StapleError("validation", "Azure DevOps work item numbers are at most 2147483647");
    try {
      const item = await this.readById(id, options);
      if ("containerId" in locator && item.ref.containerId !== locator.containerId.toLowerCase()) throw new StapleError("validation", "Azure DevOps work item does not belong to the selected project");
      return { ref: item.ref, key: item.key, url: item.url };
    } catch (error) {
      if (error instanceof StapleError && error.code === "not_found") return null;
      throw error;
    }
  }

  async readIssue(ref: ExternalItemRef, options?: ProviderReadOptions): Promise<ExternalItem> {
    if (ref.providerId !== "azure_devops" || ref.host !== this.config.host || ref.scopeId !== this.scope.scopeId || ref.kind !== "issue") throw new StapleError("validation", "Reference belongs to a different Azure DevOps scope");
    this.checkUuid(ref.containerId);
    if (!/^[1-9][0-9]{0,9}$/.test(ref.id) || Number(ref.id) > MAX_ID) throw new StapleError("validation", "Azure DevOps work item ids are numbers");
    const item = await this.readById(Number(ref.id), options);
    if (item.ref.containerId !== ref.containerId) throw new StapleError("unavailable", "Azure DevOps work item moved to another project; resolve its current URL again");
    return item;
  }

  private async readById(id: number, options?: ProviderReadOptions): Promise<ExternalItem> {
    await this.verify(options);
    const [source] = await this.batch([id], options, options?.verifyIssue ? [...new Set([...FIELDS, ...DISCOVERY_FIELDS])] : FIELDS);
    if (!source) throw new StapleError("not_found", "Azure DevOps work item was not found or is inaccessible");
    const owner = await this.projectNamed(source.fields["System.TeamProject"], options);
    const item = this.item(source, owner);
    if (options?.verifyIssue) item.discovery = await this.discovery(source, owner, options);
    return item;
  }

  /** At most 200 ids per call; missing or inaccessible items are omitted, and the order is the ids' order. */
  private async batch(ids: number[], options?: ProviderReadOptions, fields = FIELDS): Promise<WorkItem[]> {
    if (!ids.length) return [];
    const { data } = await this.post("_apis/wit/workitemsbatch", { ids, fields, errorPolicy: "omit" },
      z.object({ value: z.array(workItem.nullable()).max(ids.length) }), {}, options);
    const byId = new Map(data.value.flatMap(w => (w ? [[w.id, w] as const] : [])));
    return ids.flatMap(id => byId.get(id) ?? []);
  }

  private project(id: string, options?: ProviderReadOptions): Promise<Project> {
    const held = this.cachedProject(id.toLowerCase(), `_apis/projects/${id.toLowerCase()}`, options);
    // Work items name their project, so remember it by name too and skip a second read of it.
    void held.then(p => { if (!this.projects.has(p.name.toLowerCase())) this.projects.set(p.name.toLowerCase(), held); }, () => {});
    return held;
  }

  /** A work item names its project; the project GUID is the container identity. */
  private projectNamed(name: string, options?: ProviderReadOptions): Promise<Project> {
    return this.cachedProject(name.toLowerCase(), `_apis/projects/${encodeURIComponent(name)}`, options);
  }

  private cachedProject(key: string, path: string, options?: ProviderReadOptions): Promise<Project> {
    let held = this.projects.get(key);
    if (!held) {
      held = this.get(path, project, {}, options).then(r => r.data);
      held.catch(() => this.projects.delete(key));
      this.projects.set(key, held);
    }
    return held;
  }

  private item(source: WorkItem, owner: Project, discovery?: ExternalItem["discovery"]): ExternalItem {
    const state = source.fields["System.State"]?.trim();
    const html = source.fields["System.Description"] || source.fields["Microsoft.VSTS.TCM.ReproSteps"];
    const body = html && !discovery ? plainText(html) : "";
    return {
      ref: { ...this.scope, containerId: owner.id, id: String(source.id), kind: "issue" },
      key: `${owner.name}#${source.id}`,
      url: `${placeUrl(this.config)}/${encodeURIComponent(owner.name)}/_workitems/edit/${source.id}`,
      title: source.fields["System.Title"], body: body || null,
      ...(discovery ? { discovery } : {}),
      status: state ? { id: state, name: state } : null, fetchedAt: this.client.now().toISOString(),
    };
  }

  private container(p: Project): ExternalContainer {
    return { id: p.id, name: p.name, url: `${placeUrl(this.config)}/${encodeURIComponent(p.name)}` };
  }

  /** The token must still belong to the bound user and organization. Checked once per adapter. */
  private verify(options?: ProviderReadOptions): Promise<AzureDevOpsIdentity> {
    this.bound ??= this.client.identity(options).then(who => {
      if (who.scopeId !== this.scope.scopeId) throw new StapleError("forbidden", `The token in ${this.config.credentialEnv} answers for a different Azure DevOps organization than ${this.config.organization}.`);
      if (who.account !== this.config.account) {
        throw new StapleError("auth", `The token in ${this.config.credentialEnv} belongs to ${who.login ?? "another user"}, not the Azure DevOps user this connection expects.`,
          { reason: "account_mismatch", ...(who.login ? { login: who.login } : {}) });
      }
      return who;
    });
    const bound = this.bound;
    bound.catch(() => { if (this.bound === bound) this.bound = null; });
    return bound;
  }

  private get<T>(path: string, schema: z.ZodType<T>, query: Record<string, string>, options?: ProviderReadOptions) {
    return this.client.request(path, schema, { query }, options);
  }
  private post<T>(path: string, body: unknown, schema: z.ZodType<T>, query: Record<string, string>, options?: ProviderReadOptions) {
    return this.client.request(path, schema, { body, query }, options);
  }

  private checkUuid(id: string) { if (!uuid.safeParse(id).success) throw new StapleError("validation", "Azure DevOps project identifiers must be GUIDs"); }
  private binding(binding: string) {
    return createHash("sha256").update(JSON.stringify([this.config.id, this.config.account, this.scope.scopeId, this.config.organization, binding])).digest("hex");
  }
  private after(cursor: string | undefined, binding: string): string | null {
    if (cursor === undefined) return null;
    try {
      if (cursor.length > 4096) throw new Error();
      const parsed = z.tuple([z.string(), z.string().min(1).max(2048)]).parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
      if (parsed[0] !== this.binding(binding)) throw new Error();
      return parsed[1];
    } catch { throw new StapleError("cursor_invalid", "Azure DevOps search or connection changed; start again"); }
  }
  private encode(binding: string, position: string) {
    return Buffer.from(JSON.stringify([this.binding(binding), position])).toString("base64url");
  }
}

/** Title or tag text, and the number itself when the text is one (`123` or `#123`). WIQL strings double their quotes. */
function textCondition(text: string): string | null {
  if (!text) return null;
  const quoted = `'${text.replace(/'/g, "''")}'`;
  const number = /^#?([1-9][0-9]{0,9})$/.exec(text);
  const byId = number && Number(number[1]) <= MAX_ID ? ` OR [System.Id] = ${number[1]}` : "";
  return `([System.Title] CONTAINS ${quoted} OR [System.Tags] CONTAINS ${quoted}${byId})`;
}

/** Retry-After as seconds or an HTTP date, bounded to an hour; null when absent or unreadable. */
export function retryAfter(value: string | null, now: Date): number | null {
  if (!value) return null;
  const seconds = /^\s*\d+\s*$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - now.getTime()) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : null;
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new StapleError("unavailable", "Azure DevOps returned an empty response");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_BYTES) throw new StapleError("unavailable", "Azure DevOps response is too large; narrow the search");
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new StapleError("unavailable", "Azure DevOps returned an unsupported response"); }
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
/**
 * Work item descriptions are HTML; saved context is markdown text, rendered without HTML. Keep the
 * words, a line per block and a "- " per list item. Entities decode last, so `&lt;b&gt;` stays text.
 */
export function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/?(p|div|h[1-6]|tr|pre|blockquote|table)\b[^>]*>|<\/(ul|ol)\s*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      const lower = name.toLowerCase();
      return lower === "amp" ? "&" : ENTITIES[lower] ?? whole;
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
