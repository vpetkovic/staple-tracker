import { createHash } from "node:crypto";
import { z } from "zod";
import { StapleError } from "../types.js";
import { healthFromError } from "./health.js";
import { sharedBudget, type RequestBudget } from "./rate-limit.js";
import type { ConnectionHealth, ContainerKind, ExternalContainer, ExternalItem, ExternalItemRef, ExternalLocator, ExternalPage, ExternalSearch, ExternalStatus, IntegrationAdapter, ProviderReadOptions } from "./contracts.js";

const numericId = z.string().regex(/^[1-9][0-9]{0,19}$/);
/** An account's own address: `<slug>.monday.com`, where every item and board URL lives. */
export const MONDAY_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.monday\.com$/;
const credentialEnv = z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/);
/**
 * `account` is the monday.com user the token belonged to when the connection was made, `scopeId`
 * the account (organization) and `host` its address. Configure reads all three from the token.
 */
export const mondayConnectionSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/), providerId: z.literal("monday"), mode: z.literal("api"),
  host: z.string().regex(MONDAY_HOST), account: numericId, scopeId: numericId, credentialEnv,
}).strict();
export type MondayApiConnection = z.infer<typeof mondayConnectionSchema>;
/** Who a token answers for: the user, the account and its address, and their names for display. */
export interface MondayIdentity { account: string; scopeId: string; host: string; login: string | null; organization: string | null }
type Transport = { fetch?: typeof fetch; credential?: () => string | undefined; budget?: (token: string) => RequestBudget };

const API = "https://api.monday.com/v2";
/** The current stable version since 2026-10-26; requests name it so a new default never changes a read. */
export const MONDAY_API_VERSION = "2026-10";
/** monday.com's lowest per-minute request limit (below Pro); a 429's Retry-After governs beyond it. */
const RATE_FLOOR = 1000;
const PAGE_SIZE = 25;
const BOARD_PAGE = 100;
/** How many board pages one listing reads at most while skipping subitem boards and docs. */
const BOARD_SCAN = 5;
const MAX_PAGE = 10_000;
const MAX_BYTES = 8_000_000;
const TIMEOUT_MS = 15_000;
const DESCRIPTION_BYTES = 200_000;
const CONTEXT_ITEMS = 50;
/** A rate limit the server says lifts within this long is waited out once instead of failing the read. */
const SHORT_WAIT_SECONDS = 5;
/** A typed number this long is worth one exact read; shorter ones are only matched against names. */
const EXACT_DIGITS = 6;
const ITEM_ID = /^#?([1-9][0-9]{0,19})$/;
/** `/boards/<board>/pulses/<item>`, with an optional `/views/<view>` between, as the web app writes it. */
const ITEM_PATH = /^\/boards\/([1-9][0-9]{0,19})(?:\/views\/[0-9]{1,20})?\/pulses\/([1-9][0-9]{0,19})\/?$/;

const idish = z.union([z.string().min(1).max(64), z.number().int().nonnegative()]).transform(String);
const name = z.string().max(8192);
const me = z.object({ id: idish, name: z.string().max(256).nullable().optional(), account: z.object({ id: idish, name: z.string().max(512).nullable().optional(), slug: z.string().max(128) }) });
type Me = z.infer<typeof me>;
const workspace = z.object({ id: idish.nullable().optional(), name: name.nullable().optional() }).nullable().optional();
const board = z.object({ id: idish, name, type: z.string().max(64).nullable().optional(), state: z.string().max(32).nullable().optional(), workspace });
type Board = z.infer<typeof board>;
const columnValue = z.object({
  id: z.string().max(256), type: z.string().max(64), text: z.string().max(1_000_000).nullable().optional(),
  column: z.object({ title: z.string().max(1024) }).nullable().optional(),
  // StatusValue only.
  label: z.string().max(1024).nullable().optional(), index: z.number().int().nullable().optional(), is_done: z.boolean().nullable().optional(),
  tags: z.array(z.object({ name })).max(1000).nullable().optional(),
});
type ColumnValue = z.infer<typeof columnValue>;
const item = z.object({
  id: idish, name, state: z.string().max(32).nullable().optional(),
  created_at: z.string().datetime({ offset: true }).optional(), updated_at: z.string().datetime({ offset: true }).optional(),
  board: z.object({ id: idish, name, workspace }).nullable().optional(),
  group: z.object({ id: z.string().max(256), title: name }).nullable().optional(),
  parent_item: z.object({ id: idish, name, board: z.object({ id: idish }).nullable().optional() }).nullable().optional(),
  subitems: z.array(z.object({ id: idish, name })).max(5000).nullable().optional(),
  column_values: z.array(columnValue).max(2000).nullable().optional(),
});
type Item = z.infer<typeof item>;
const ME = "me { id name account { id name slug } }";
const BOARD = "id name type state workspace { id name }";
const ITEM = "id name state board { id name workspace { id name } } group { id title } parent_item { id name board { id } } subitems { id name }"
  + " column_values { id type text column { title } ... on StatusValue { label index is_done } }";
const DISCOVERY_ITEM = "id name state created_at updated_at board { id name } parent_item { id name board { id } }"
  + " column_values(types: [status, tags]) { id type column { title } ... on StatusValue { label index is_done } ... on TagsValue { tags { name } } }";
const itemsPage = z.object({ cursor: z.string().min(1).max(4096).nullable(), items: z.array(item).max(500) });

/** Whose token a variable holds, for configure to bind. One identity-only query; the token goes only to monday.com. */
export async function discoverMonday(env: string, dependencies: Transport = {}): Promise<MondayIdentity> {
  if (!credentialEnv.safeParse(env).success) throw new StapleError("validation", "Name the monday.com API token variable in capitals, like STAPLE_MONDAY_API_TOKEN");
  const { me: found } = await mondayQuery(env, dependencies, "", "", {}, z.object({}));
  return identityOf(found);
}

function identityOf(found: Me): MondayIdentity {
  const slug = found.account.slug.trim().toLowerCase();
  const host = `${slug}.monday.com`;
  if (!MONDAY_HOST.test(host)) throw new StapleError("unavailable", "monday.com returned an account address Staple cannot use");
  return { account: found.id, scopeId: found.account.id, host, login: found.name || null, organization: found.account.name || null };
}

/**
 * The one check that a token answers for the expected user, account and address, made on every
 * live read and when configure is given ids, so both refuse with the same words. An omitted
 * expectation is not checked.
 */
export function checkMondayIdentity(found: MondayIdentity, expected: { account?: string; scopeId?: string; host?: string }, env: string) {
  if (expected.account !== undefined && found.account !== expected.account) {
    throw new StapleError("auth", `The API token in ${env} belongs to ${found.login ?? "another monday.com user"}, not the monday.com user this connection was made with.`,
      { reason: "account_mismatch", ...(found.login ? { login: found.login } : {}) });
  }
  if (expected.scopeId !== undefined && found.scopeId !== expected.scopeId) throw new StapleError("forbidden", `The API token in ${env} belongs to a different monday.com account.`);
  if (expected.host !== undefined && found.host !== expected.host) {
    throw new StapleError("unavailable", `This monday.com account's address is now ${found.host}, not ${expected.host}. Connect monday.com again so links use the new address.`, { reason: "renamed", host: found.host });
  }
}

/** Personal API token stays in the server environment. IO is injectable, never a configurable remote URL. */
export class MondayApiAdapter implements IntegrationAdapter {
  readonly scope;
  readonly connection;
  readonly label = "monday.com";
  private readonly config: MondayApiConnection;
  private readonly transport: Transport;
  private readonly now: () => Date;
  constructor(config: MondayApiConnection, dependencies: Transport & { now?: () => Date } = {}) {
    const parsed = mondayConnectionSchema.safeParse(config);
    if (!parsed.success) throw new StapleError("validation", "Configure monday.com with the name of the environment variable holding the API token");
    this.config = parsed.data;
    this.scope = { providerId: "monday", host: this.config.host, scopeId: this.config.scopeId };
    this.connection = { id: this.config.id, mode: "api" };
    this.transport = { fetch: dependencies.fetch, credential: dependencies.credential, budget: dependencies.budget };
    this.now = dependencies.now ?? (() => new Date());
  }

  async validate(options?: ProviderReadOptions): Promise<ConnectionHealth> {
    try {
      const { me: found } = await this.query("", "", {}, z.object({}), options);
      const id = identityOf(found);
      return { state: "ready", identity: { login: id.login ?? `monday.com user ${id.account}`, ...(id.organization ? { organization: id.organization } : {}) } };
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (!(error instanceof StapleError)) throw error;
      return healthFromError(error);
    }
  }

  /**
   * Boards, the sources a workspace is mapped by, newest first. Subitem boards and docs are not
   * places items are filed, so they are skipped; a page that held only those reads the next one.
   */
  async listContainers(cursor?: string, options?: ProviderReadOptions): Promise<ExternalPage<ExternalContainer>> {
    let page = cursor === undefined ? 1 : this.after(cursor, "boards", z.number().int().min(1).max(MAX_PAGE));
    const items: ExternalContainer[] = [];
    let last = false;
    for (let scanned = 0; !last && !items.length && scanned < BOARD_SCAN; scanned++, page++) {
      if (page > MAX_PAGE) throw new StapleError("unavailable", "monday.com board listing ran past its last page; filter by name instead");
      const { boards } = await this.query(`boards(limit: $limit, page: $page, order_by: created_at) { ${BOARD} }`, "($limit: Int!, $page: Int!)",
        { limit: BOARD_PAGE, page }, z.object({ boards: z.array(board).max(BOARD_PAGE) }), options);
      items.push(...boards.filter(isBoard).map(b => this.container(b)));
      last = boards.length < BOARD_PAGE;
    }
    return { items, nextCursor: last ? null : this.cursor("boards", page) };
  }

  async readContainer(id: string, kind: ContainerKind, options?: ProviderReadOptions): Promise<ExternalContainer | null> {
    if (kind !== "board") throw new StapleError("validation", "monday.com sources are boards");
    if (!numericId.safeParse(id).success) throw new StapleError("validation", "monday.com board ids are numbers");
    const found = await this.board(id, options);
    return found && isBoard(found) ? this.container(found) : null;
  }

  /**
   * One board's items whose name contains the text, in the board's own order. A typed item id is
   * also read exactly on the first page, so a pasted id is found wherever it sits on the board.
   */
  async searchIssues(search: ExternalSearch, options?: ProviderReadOptions): Promise<ExternalPage<ExternalItem>> {
    if (search.text.length > 256 || /[\x00-\x1f]/.test(search.text)) throw new StapleError("validation", "Use at most 256 characters of search text");
    if (search.projectId !== undefined || search.spaceId !== undefined || search.listId !== undefined) throw new StapleError("validation", "monday.com searches a board");
    if (search.containerId !== undefined && search.containerId !== this.scope.scopeId) throw new StapleError("validation", "Search the connected monday.com account");
    const boardId = search.boardId;
    if (boardId === undefined) throw new StapleError("validation", "Choose a monday.com board to search");
    if (!numericId.safeParse(boardId).success) throw new StapleError("validation", "monday.com board ids are numbers");
    const text = search.text.trim();
    if (search.updatedSince !== undefined && (search.text || !z.string().datetime({ offset: true }).safeParse(search.updatedSince).success))
      throw new StapleError("validation", "monday.com discovery requires an ISO timestamp and no search text");
    const since = search.updatedSince === undefined ? null : Date.parse(search.updatedSince);
    const fields = since === null ? ITEM : DISCOVERY_ITEM;
    const binding = JSON.stringify(["items", text.toLowerCase(), boardId, ...(search.updatedSince ? [search.updatedSince] : [])]);
    // The cursor carries the item the first page found by exact id, so a later page does not show it again.
    const position = z.tuple([z.string().min(1).max(4096), numericId.nullable()]);
    let page: z.infer<typeof itemsPage>;
    let shown: string | null = null;
    if (search.cursor === undefined) {
      // A first page filters; a cursor already carries the filter, and monday.com refuses both together.
      // Order is local to each group. A later page can still have updates even if this one has none.
      const query = since !== null ? { order_by: [{ column_id: "__last_updated__", direction: "desc" }] }
        : text ? { rules: [{ column_id: "name", operator: "contains_text", compare_value: [text] }] } : null;
      const { boards } = await this.query(`boards(ids: $board) { id items_page(limit: $limit${query ? ", query_params: $query" : ""}) { cursor items { ${fields} } } }`,
        `($board: [ID!], $limit: Int!${query ? ", $query: ItemsQuery" : ""})`, { board: [boardId], limit: PAGE_SIZE, ...(query ? { query } : {}) },
        z.object({ boards: z.array(z.object({ id: idish, items_page: itemsPage })).max(1) }), options);
      if (!boards[0]) throw new StapleError("not_found", "monday.com could not find this board, or the token cannot see it");
      if (boards[0].id !== boardId) throw new StapleError("unavailable", "monday.com returned a different board");
      page = boards[0].items_page;
    } else {
      const [cursor, seen] = this.after(search.cursor, binding, position);
      shown = seen;
      page = (await this.query(`next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${fields} } }`, "($cursor: String!, $limit: Int!)",
        { cursor, limit: PAGE_SIZE }, z.object({ next_items_page: itemsPage }), options)).next_items_page;
    }
    const items: ExternalItem[] = [];
    for (const source of page.items) {
      if (since !== null) {
        if (!source.updated_at || !source.board) throw new StapleError("unavailable", "monday.com returned an incomplete item");
        if ((source.parent_item?.board?.id ?? source.board.id) !== boardId) throw new StapleError("unavailable", "monday.com returned an item outside the selected board");
        if (Date.parse(source.updated_at) < since) continue;
      }
      if (source.id === shown || !source.board) continue;
      const found = this.item(source, since !== null);
      if (found.boardId === boardId && !items.some(i => i.ref.id === found.ref.id)) items.push(found);
    }
    const typed = ITEM_ID.exec(text)?.[1];
    if (search.cursor === undefined && typed && typed.length >= EXACT_DIGITS) {
      const exact = await this.items(typed, options);
      const found = exact?.board ? this.item(exact) : null;
      if (found?.boardId === boardId) {
        if (!items.some(i => i.ref.id === found.ref.id)) items.unshift(found);
        shown = found.ref.id;
      }
    }
    return { items, nextCursor: page.cursor ? this.cursor(binding, [page.cursor, shown]) : null };
  }

  async resolve(locator: ExternalLocator, options?: ProviderReadOptions) {
    let id: string;
    if ("url" in locator) {
      let match: RegExpExecArray | null = null;
      try {
        const u = new URL(locator.url);
        match = ITEM_PATH.exec(u.pathname);
        if (u.protocol !== "https:" || u.host !== this.scope.host || u.username || u.password || !match) throw new Error();
      } catch { throw new StapleError("validation", `Paste an exact https://${this.scope.host}/boards/…/pulses/… item URL`); }
      id = match[2]!;
    } else {
      if (locator.containerId !== this.scope.scopeId) throw new StapleError("validation", "Select the connected monday.com account for this item id");
      const typed = ITEM_ID.exec(locator.key.trim())?.[1];
      if (!typed) throw new StapleError("validation", "Use a monday.com item id, the number after /pulses/ in its address");
      id = typed;
    }
    const source = await this.items(id, options);
    if (!source?.board) return null;
    const found = this.item(source);
    return { ref: found.ref, key: found.key, url: found.url };
  }

  async readIssue(ref: ExternalItemRef, options?: ProviderReadOptions): Promise<ExternalItem> {
    if (ref.providerId !== "monday" || ref.host !== this.scope.host || ref.scopeId !== this.scope.scopeId || ref.containerId !== this.scope.scopeId || ref.kind !== "issue") {
      throw new StapleError("validation", "Reference belongs to a different monday.com account");
    }
    if (!numericId.safeParse(ref.id).success) throw new StapleError("validation", "monday.com item ids are numbers");
    const source = await this.items(ref.id, options);
    if (!source?.board) throw new StapleError("not_found", "monday.com could not find this item, or the token cannot see it");
    const found = this.item(source);
    if (options?.verifyIssue) found.discovery = this.item(source, true).discovery;
    if (found.ref.id !== ref.id) throw new StapleError("unavailable", "monday.com returned a different item; resolve its current URL again");
    return found;
  }

  private async items(id: string, options?: ProviderReadOptions): Promise<Item | null> {
    const fields = options?.verifyIssue ? ITEM.replace("is_done }", "is_done } ... on TagsValue { tags { name } }") + " created_at updated_at" : ITEM;
    const { items } = await this.query(`items(ids: $id) { ${fields} }`, "($id: [ID!])", { id: [id] }, z.object({ items: z.array(item).max(1) }), options);
    return items[0] ?? null;
  }

  private async board(id: string, options?: ProviderReadOptions): Promise<Board | null> {
    const { boards } = await this.query(`boards(ids: $id) { ${BOARD} }`, "($id: [ID!])", { id: [id] }, z.object({ boards: z.array(board).max(1) }), options);
    return boards[0] ?? null;
  }

  /** Every read carries `me`, so a token that changed hands is refused in the same request. */
  private async query<T extends z.ZodRawShape>(selection: string, declarations: string, variables: object, shape: z.ZodObject<T>, options?: ProviderReadOptions) {
    const result = await mondayQuery(this.config.credentialEnv, this.transport, selection, declarations, variables, shape, options);
    checkMondayIdentity(identityOf(result.me), { account: this.config.account, scopeId: this.config.scopeId, host: this.config.host }, this.config.credentialEnv);
    return result;
  }

  private container(b: Board): ExternalContainer {
    return { id: b.id, name: `${b.workspace?.name || "Main workspace"} / ${b.name}`, url: `https://${this.scope.host}/boards/${b.id}` };
  }

  private item(source: Item, discovering = false): ExternalItem {
    const where = source.board!;
    const columns = source.column_values ?? [];
    const status = statusColumn(columns);
    let discovery: ExternalItem["discovery"];
    if (discovering) {
      if (!source.created_at || !source.state || !source.column_values) throw new StapleError("unavailable", "monday.com returned an incomplete item");
      const tagColumns = columns.filter(c => c.type === "tags");
      // A missing completion signal on an existing status allows review, never automation.
      const completionKnown = !status || typeof status.is_done === "boolean";
      discovery = {
        openedAt: new Date(source.created_at).toISOString(),
        active: source.state === "active" && !status?.is_done,
        labels: completionKnown && tagColumns.length && tagColumns.every(c => c.tags) ? tagColumns.flatMap(c => c.tags!.map(t => t.name)) : undefined,
      };
    }
    return {
      // The account is the container: an item moved to another board keeps its identity and links.
      ref: { ...this.scope, containerId: this.scope.scopeId, id: source.id, kind: "issue" },
      key: source.id, url: `https://${this.scope.host}/boards/${where.id}/pulses/${source.id}`,
      title: source.name, ...(discovery ? { discovery, body: null } : { body: itemBody(source, status) }),
      status: status ? statusOf(status) : null,
      // A subitem sits on its parent's hidden subitems board; it belongs to the parent's board.
      fetchedAt: this.now().toISOString(), boardId: source.parent_item?.board?.id ?? where.id,
    };
  }

  private binding(binding: string) {
    return createHash("sha256").update(JSON.stringify([this.config.id, this.scope.host, this.scope.scopeId, this.config.credentialEnv, binding])).digest("hex");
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
    } catch { throw new StapleError("cursor_invalid", "monday.com search or connection changed; start again"); }
  }
}

/** A board items are filed on: not a subitem board, a doc or a custom object. */
function isBoard(b: Board): boolean {
  return (b.type ?? "board") === "board" && (b.state ?? "active") === "active";
}

/** The item's status: the status column titled Status, else its first status column. */
function statusColumn(columns: ColumnValue[]): ColumnValue | null {
  const statuses = columns.filter(c => c.type === "status");
  return statuses.find(c => c.column?.title.trim().toLowerCase() === "status") ?? statuses[0] ?? null;
}

function statusOf(column: ColumnValue): ExternalStatus | null {
  const label = (column.label ?? column.text ?? "").trim();
  if (!label) return null;
  return { id: `${column.id}/${column.index ?? label}`.slice(0, 512), name: label.slice(0, 512), ...(column.is_done ? { category: "completed" as const } : {}) };
}

/**
 * One GraphQL request with `me` beside the selection. The token goes only to api.monday.com, in
 * the Authorization header; errors arrive as HTTP statuses or, with HTTP 200, in `errors`.
 */
async function mondayQuery<T extends z.ZodRawShape>(env: string, transport: Transport, selection: string, declarations: string,
  variables: object, shape: z.ZodObject<T>, options?: ProviderReadOptions) {
  options?.signal?.throwIfAborted();
  const token = (transport.credential ?? (() => process.env[env]))();
  if (!token || token.length > 4096 || /\s/.test(token)) throw new StapleError("auth", `${env} isn't set where Staple runs.`);
  const budget = (transport.budget ?? (t => sharedBudget(createHash("sha256").update(`monday\0${t}`).digest("hex"), "monday.com", RATE_FLOOR)))(token);
  const body = JSON.stringify({ query: `query Staple${declarations} { ${ME} ${selection} }`, variables });
  const data = shape.extend({ me });
  for (let attempt = 0; ; attempt++) {
    // Waits briefly, or throws rate_limited with the provider's own retry time.
    await budget.take(options?.signal);
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    try {
      const response = await (transport.fetch ?? globalThis.fetch)(API, {
        method: "POST", redirect: "error", signal, body,
        headers: { authorization: token, "content-type": "application/json", accept: "application/json", "api-version": MONDAY_API_VERSION },
      });
      // Learn the advertised limits. A 429's wait comes from its body (retry_in_seconds) as well as
      // Retry-After, so it is decided below rather than by the budget's one-window fallback.
      budget.observe(response.headers, response.status === 429 ? 200 : response.status);
      if (response.status === 401) { await response.body?.cancel(); throw new StapleError("auth", `monday.com rejected the API token in ${env}.`); }
      const text = await readBounded(response, MAX_BYTES);
      let payload: unknown = null;
      // An error status may carry no JSON; its status is then the whole answer.
      try { payload = JSON.parse(text); } catch { if (response.ok) throw new StapleError("unavailable", "monday.com returned an unsupported response"); }
      const failure = graphqlFailure(payload, env, response.headers, response.status);
      if (failure) {
        const retry = Number(failure.detail?.retryAfterSeconds);
        if (failure.code === "rate_limited" && retry > 0) {
          // Teach the shared budget the server's wait, so other reads with this token wait too;
          // one retry, and only when that wait is short, otherwise the error says how long.
          budget.observe(new Headers({ "retry-after": String(retry) }), 429);
          if (attempt === 0 && retry <= SHORT_WAIT_SECONDS) continue;
        }
        throw failure;
      }
      if (response.status === 403) throw new StapleError("forbidden", "monday.com denied access to this resource");
      if (response.status === 404) throw new StapleError("not_found", "monday.com could not find this item, or the token cannot see it");
      if (response.status === 400) throw new StapleError("validation", "monday.com refused this request");
      if (!response.ok) throw new StapleError("unavailable", "monday.com API is unavailable; try again later");
      const parsed = data.safeParse((payload as { data?: unknown } | null)?.data);
      if (!parsed.success) throw new StapleError("unavailable", "monday.com returned an unsupported response");
      return parsed.data as z.infer<typeof shape> & { me: Me };
    } catch (error) {
      if (options?.signal?.aborted) throw options.signal.reason;
      if (error instanceof StapleError) throw error;
      throw new StapleError("offline", timeout.aborted ? "monday.com request timed out; try again later" : "Cannot reach monday.com; check this machine's network connection");
    }
  }
}

const RATE_CODES = new Set(["COMPLEXITY_BUDGET_EXHAUSTED", "ComplexityException", "DAILY_LIMIT_EXCEEDED", "RATE_LIMIT_EXCEEDED", "Rate Limit Exceeded",
  "Minute limit rate exceeded", "maxConcurrencyExceeded", "Concurrency limit exceeded", "IP_RATE_LIMIT_EXCEEDED"]);
const FORBIDDEN_CODES = new Set(["UserUnauthorizedException", "USER_UNAUTHORIZED", "USER_ACCESS_DENIED", "missingRequiredPermissions"]);
const NOT_FOUND_CODES = new Set(["ResourceNotFoundException", "InvalidBoardIdException", "InvalidItemIdException"]);
const errorShape = z.object({
  message: z.string().max(4096).optional(),
  extensions: z.object({
    code: z.string().max(256).optional(), status_code: z.number().int().optional(),
    retry_in_seconds: z.number().nonnegative().optional(),
    error_data: z.object({ retry_in_seconds: z.number().nonnegative().optional() }).passthrough().nullable().optional(),
  }).passthrough().optional(),
}).passthrough();

/**
 * The first error a response carries, in the StapleError taxonomy, or null. Both shapes are read:
 * GraphQL `errors[].extensions.code` and the older top-level `error_code`. Provider messages are
 * not passed on; each code has its own sentence.
 */
function graphqlFailure(payload: unknown, env: string, headers: Headers, httpStatus: number): StapleError | null {
  const body = (payload ?? {}) as { errors?: unknown; error_code?: unknown; status_code?: unknown; error_data?: unknown };
  const listed = Array.isArray(body.errors) ? body.errors.slice(0, 20).map(e => errorShape.safeParse(e)).filter(e => e.success).map(e => e.data) : [];
  const top = typeof body.error_code === "string"
    ? [{ extensions: { code: body.error_code, status_code: typeof body.status_code === "number" ? body.status_code : undefined,
        retry_in_seconds: Number((body.error_data as { retry_in_seconds?: unknown } | undefined)?.retry_in_seconds) || undefined, error_data: undefined } }]
    : [];
  const errors = [...listed, ...top];
  // A 429 is a rate limit whatever its body says; its code, when there is one, says which.
  if (httpStatus === 429 && !errors.some(e => rateLimited(e.extensions))) errors.unshift({ extensions: { code: errors[0]?.extensions?.code, status_code: 429 } } as (typeof errors)[number]);
  if (!errors.length) return Array.isArray(body.errors) && body.errors.length ? new StapleError("unavailable", "monday.com returned an unsupported response") : null;
  const first = errors.find(e => rateLimited(e.extensions)) ?? errors[0]!;
  const code = first.extensions?.code ?? "";
  // The error's own status, else the response's when that is not 200.
  const status = first.extensions?.status_code ?? (httpStatus === 200 ? undefined : httpStatus);
  if (rateLimited(first.extensions)) {
    const header = Number(headers.get("retry-after"));
    const seconds = first.extensions?.retry_in_seconds ?? first.extensions?.error_data?.retry_in_seconds ?? (header > 0 ? header : 60);
    return new StapleError("rate_limited", code === "DAILY_LIMIT_EXCEEDED" ? "monday.com's daily request limit is reached." : "monday.com's rate limit is reached.",
      { retryAfterSeconds: Math.max(1, Math.ceil(seconds)) });
  }
  if (code === "REQUEST_MAX_COMPLEXITY_EXCEEDED" || code === "maxComplexityExceeded") return new StapleError("unavailable", "This read is too large for monday.com; narrow the search");
  if (code === "CursorExpiredError" || code === "CursorException") return new StapleError("cursor_invalid", "monday.com search expired; start again");
  if (code === "Unauthorized" || code === "UNAUTHORIZED" || status === 401) return new StapleError("auth", `monday.com rejected the API token in ${env}.`);
  if (FORBIDDEN_CODES.has(code) || status === 403) return new StapleError("forbidden", `The API token in ${env} cannot read this on monday.com.`);
  if (NOT_FOUND_CODES.has(code) || status === 404) return new StapleError("not_found", "monday.com could not find this item, or the token cannot see it");
  if (code === "InvalidArgumentException" || code === "InvalidColumnIdException" || status === 400) return new StapleError("validation", "monday.com refused this request");
  return new StapleError("unavailable", "monday.com API is unavailable; try again later");
}

function rateLimited(extensions: { code?: string; status_code?: number } | undefined): boolean {
  return !!extensions && (RATE_CODES.has(extensions.code ?? "") || extensions.status_code === 429);
}

async function readBounded(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new StapleError("unavailable", "monday.com response is too large; narrow the search");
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

/** Columns that say nothing about the item beyond what the record already holds. */
const SKIPPED_COLUMNS = new Set(["name", "subtasks", "button", "doc"]);

/**
 * The item's first long-text column as its description, then what monday.com knows around it:
 * its board and group, its status, every other filled column, and its parent and subitems.
 * Context only: none of it changes a Staple ticket.
 */
function itemBody(source: Item, status: ColumnValue | null): string {
  const columns = source.column_values ?? [];
  const described = columns.find(c => c.type === "long_text" && c.text?.trim());
  let description = (described?.text ?? "").trim();
  if (Buffer.byteLength(description) > DESCRIPTION_BYTES) {
    description = `${Buffer.from(description).subarray(0, DESCRIPTION_BYTES).toString("utf8").replace(/�+$/, "")}\n\n…`;
  }
  const lines: string[] = [];
  if (source.board) lines.push(`- Board: ${plain(`${source.board.workspace?.name || "Main workspace"} / ${source.board.name}`)}`);
  if (source.group?.title) lines.push(`- Group: ${plain(source.group.title)}`);
  const label = status && (status.label ?? status.text ?? "").trim();
  if (label) lines.push(`- ${plain(status!.column?.title || "Status", 80)}: ${plain(label)}${status!.is_done ? " (done)" : ""}`);
  if (source.state && source.state !== "active") lines.push(`- State: ${plain(source.state, 32)}`);
  const rest = columns.filter(c => c !== status && c !== described && !SKIPPED_COLUMNS.has(c.type) && c.text?.trim());
  for (const c of rest.slice(0, CONTEXT_ITEMS)) lines.push(`- ${plain(c.column?.title || c.id, 80)}: ${plain(c.text!.trim())}`);
  if (rest.length > CONTEXT_ITEMS) lines.push(`- ${rest.length - CONTEXT_ITEMS} more columns`);
  if (source.parent_item) lines.push(`- Parent: ${plain(source.parent_item.id)} ${plain(source.parent_item.name, 120)}`);
  const subitems = source.subitems ?? [];
  if (subitems.length) lines.push(`- Subitems: ${capped(subitems.map(s => `${plain(s.id)} ${plain(s.name, 120)}`))}`);
  const context = `**monday.com**\n\n${lines.join("\n")}`;
  return description ? `${description}\n\n---\n\n${context}` : context;
}
