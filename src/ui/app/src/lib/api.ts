/**
 * The only thing in this app that calls fetch().
 *
 * It owns three things nobody else should re-implement:
 *   1. the token — captured from the URL `staple ui` printed, kept in sessionStorage,
 *      scrubbed from the address bar, and sent as X-Staple-Token on every request;
 *   2. the 401/403 contract — those become a typed AuthError, never an unhandled
 *      rejection, so the shell can render the token screen instead of a blank page
 *      (except a 403 from the Origin check, `detail.reason: "cross_origin"`, which is a
 *      refusal of one write and not of the token: see `isCrossOriginRefusal`);
 *   3. the error envelope — the server answers { error, message, code, retryable } for
 *      every failure, and this turns that into an Error with those fields attached.
 *
 * WAVE 2: import from here. Adding an endpoint means adding a function here.
 */
import { replaceUrl } from "./back-to-close";
import type { FlowDetail, FlowSummary, FlowVersionInfo } from "../../../../core/flow-actions";
import type { FlowEditorContext } from "../../../../core/flow-editor";
import type { MovableTicket, MovedTicket, MoveRequest } from "../../../../core/flow-moves";
import type { FlowTest, LastTest } from "../../../../core/flow-test";
import type { FlowTicket, FlowTrail } from "../../../../core/flow-tickets";
import type { FlowsWaiting } from "./flows-waiting";
import type {
  BulkSourceAnswerResult,
  FlowGateBlock,
  FlowGateCheckResponse,
  RetractableActionInfo,
  SourceAnswerInput,
  SourceAnswerResult,
  SourceAnswerRow,
  SourceChange,
  SourceVerdictRecord,
} from "./types";
import type {
  AttentionList,
  AttentionRow,
  MilestoneRunGroup,
  WorkspaceOverlaps,
  OverlapDecision,
  OverlapDecisionInput,
  RunGroupAction,
  DiscoverJobView,
  DiscoverRegisterResult,
  FolderListing,
  IssuePriority,
  WorkspaceAddResult,
  WorkspaceInspectResponse,
  WorkspaceLocateResult,
  WorkspaceVerdictLite,
} from "./types";
import type { AllWorkspacesPlanData, IdeaDetailData, PlanData, PlanFilesData, PlanFilesWriteResult, PlanWriteResult, StartedFeaturesData } from "./plan-types";
import type {
  ActionPayload,
  AgentContext,
  Bootstrap,
  CloudMutationResult,
  CloudSurfaceReport,
  ConnectPreviewResponse,
  ConsentTicket,
  DocumentRevision,
  ErrorEnvelope,
  Graph,
  ScopedGraph,
  HubActionResult,
  HubAdoptResult,
  HubBackupConsentResult,
  HubBackupResult,
  HubBackupsResult,
  HubCloudReport,
  WorkspaceInventory,
  HubConnectPreviewResponse,
  HubConnectPreviewResult,
  HubFanOutResult,
  HubIdentityMintResult,
  HubIdentityResult,
  HubPublishResult,
  HubRegistryConnectPreviewResult,
  HubRegistryConnectResult,
  HubRegistryDisconnectResult,
  HubRestoreResult,
  HubUnregisterPreviewResult,
  InboxRow,
  IssueDetail,
  IssueDocument,
  IssueRow,
  MilestoneListRow,
  MilestoneView,
  PlanMoveResult,
  Poll,
  ProjectFieldsInput,
  ProjectRemoval,
  ProjectRow,
  QueueView,
  HubQueues,
  QueueSummaries,
  RemoteBackup,
  RunEntry,
  RemoteDevice,
  StapleEvent,
  UiMembersCache,
  VocabularyOp,
  TimingQualityReport,
  CalibrationReport,
  ForecastReport,
  BudgetView,
} from "./types";
import type {
  BindInput,
  BindingHomeInput,
  BudgetConfigView,
  CollectResult,
  CollectionOutcome,
  CollectionPlanResponse,
  CollectionSetupOptions,
  CollectionStatus,
  HookAction,
  HookApplyResponse,
  HookManagedMode,
  HookPlanResponse,
  HookVerifyResponse,
  HooksStatusResponse,
  PlanConsentTicket,
  PollingStatus,
  ProxyRun,
  ProxySaveInput,
  ProxySourceStatus,
  ProxySourcesResponse,
  ProxyTestInput,
  ProxyTestResult,
  RefreshResult,
  UsageView,
} from "./telemetry-types";
import type {
  CloudJoinOffer,
  CloudLinkJoinPreviewResponse,
  CloudLinkJoinStarted,
  CloudShareOffer,
  CloudSharedWorkspace,
  CloudJoinPoll,
  CloudJoinPreviewResponse,
  CloudJoinRequest,
  CloudJoinStarted,
  CloudMembersResponse,
} from "./types";
// Type-only, so the cycle with lib/settings.ts (which imports `getSettings`) is erased.
import type { SettingExpectOp, SettingOp, WorkspaceSettingsEnvelope } from "./settings";
import type { ActorRetraction, ActorRetractionPreview, LabsReport, LabsWrite, UnscaffoldPreview, VoidPreview } from "./types";
import type {
  ComputerPolicyAnswer,
  ComputerPolicyInput,
  ComputersAnswer,
  ComputersSnapshot,
  RollbackPlan,
  SkillDiff,
  SkillDiscovery,
  UpdateApplyRequest,
  UpdateConfig,
  UpdateChannel,
  UpdateConfigPatch,
  UpdatePlan,
  UpdateProgress,
  UpdateStatus,
  UpdateTicket,
} from "./update-types";

const TOKEN_KEY = "staple:token";

/**
 * Thrown for 401 and 403. The shell catches this specific type and swaps the whole
 * page for the token screen — every other failure is local to the view that asked.
 */
export class AuthError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

/** A non-auth failure carrying the server's envelope fields. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly detail?: Record<string, unknown>;
  constructor(status: number, envelope: Partial<ErrorEnvelope>) {
    super(envelope.message ?? envelope.error ?? `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.code = envelope.code ?? "unknown";
    this.retryable = envelope.retryable ?? false;
    if (envelope.detail) this.detail = envelope.detail;
  }
}

function readSession(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return ""; // private mode
  }
}

function writeSession(value: string): void {
  try {
    if (value) sessionStorage.setItem(TOKEN_KEY, value);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: the token lives for this page load only */
  }
}

/**
 * Runs once at module load, before React mounts.
 *
 * The server hands the token over exactly once, in the URL it printed. Stash it in
 * sessionStorage — origin-scoped, so it is per staple instance and dies with the tab —
 * then strip it from the address bar so it stays out of bookmarks, history, and the
 * Referer of any external link a rendered document happens to contain.
 */
let token: string = (() => {
  /**
   * NO BROWSER, NO TOKEN — O6 (STA-138).
   *
   * This IIFE reads `location` at module scope, which is correct in the app and fatal
   * anywhere else: the task-list suites render the row with `react-dom/server` in a Node
   * environment, and since the row can now open the Dependencies dialog, this module is in
   * the row's import graph. Without the guard, importing a ROW throws `location is not
   * defined` before a single assertion runs.
   *
   * Returning "" is the honest answer rather than a workaround. There is no URL to read a
   * token out of and no session to fall back on, so the module is left in exactly the state
   * `forgetToken()` leaves it in — `hasToken()` false — and every caller already handles
   * that. Nothing that is supposed to work in a browser behaves differently.
   */
  if (typeof location === "undefined") return "";
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get("token");
  if (!fromUrl) return readSession();
  writeSession(fromUrl);
  params.delete("token");
  const qs = params.toString();
  replaceUrl(location.pathname + (qs ? `?${qs}` : "") + location.hash);
  return fromUrl;
})();

export function hasToken(): boolean {
  return token.length > 0;
}

/** Drop the token we hold — called when the server tells us it is no longer valid. */
export function forgetToken(): void {
  token = "";
  writeSession("");
}

interface InFlightGet {
  promise: Promise<unknown>;
  controller: AbortController;
  waiters: number;
}

const inFlightGets = new Map<string, InFlightGet>();

function abortError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new DOMException("The operation was aborted.", "AbortError");
}

/**
 * The bootstrap says where this page is open (`location.origin`), because the server cannot
 * tell: a same-origin GET carries no Origin, the page sends no Referer, and the tailnet
 * forwarder rewrites Host to loopback. The server answers `host.remote` from it.
 */
function pageOriginHeader(path: string): Record<string, string> {
  return path === "/api/bootstrap" && typeof location !== "undefined" ? { "x-staple-page-origin": location.origin } : {};
}

async function fetchJsonWithResponse<T>(path: string, init?: RequestInit): Promise<{ body: T; res: Response }> {
  const res = await fetch(path, {
    ...init,
    headers: { ...(init?.headers ?? {}), ...pageOriginHeader(path), "x-staple-token": token },
  });

  if (res.status === 403) {
    /**
     * A write refused by the Origin check is not a credential failure: the token is fine,
     * the page is being served through something other than this computer's loopback
     * address (a phone on the tailnet, through a forwarder), which can read and not write.
     * So it is an ordinary refusal the view that asked renders, not the token screen.
     */
    const envelope = (await res.clone().json().catch(() => ({}))) as Partial<ErrorEnvelope>;
    if (envelope.detail?.["reason"] === "cross_origin" || envelope.detail?.["reason"] === "local_only") {
      throw new ApiError(res.status, envelope);
    }
  }

  if (res.status === 401 || res.status === 403) {
    // 401 is almost always a restarted server: the old token died with the old
    // process. Forget it so a reload shows the token screen rather than retrying
    // a credential that can never work again.
    if (res.status === 401) forgetToken();
    const envelope = (await res.json().catch(() => ({}))) as Partial<ErrorEnvelope>;
    const failure = new AuthError(res.status, envelope.code ?? "unauthorized", envelope.message ?? envelope.error ?? res.statusText);
    // Write handlers catch errors locally to render refusals; an AuthError must
    // still reach the shell, so it is broadcast as well as thrown.
    window.dispatchEvent(new CustomEvent("staple:auth-error", { detail: failure }));
    throw failure;
  }

  const body = (await res.json().catch((error: unknown) => {
    // A body cut off by the request's own abort or timeout is a failed request, not an empty
    // answer; only a body that is not JSON reads as `{}`.
    if (init?.signal?.aborted) throw error;
    return {};
  })) as unknown;
  if (!res.ok) throw new ApiError(res.status, body as Partial<ErrorEnvelope>);
  return { body: body as T, res };
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  return (await fetchJsonWithResponse<T>(path, init)).body;
}

function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isGet = (!init?.method || init.method.toUpperCase() === "GET") && !init?.body && !init?.headers;
  // Never dedupe /api/poll: refreshAfterWrite must read a fresh fingerprint after a write.
  if (!isGet || path === "/api/poll") return fetchJson<T>(path, init);

  const callerSignal = init?.signal ?? undefined;
  if (callerSignal?.aborted) return Promise.reject(abortError(callerSignal.reason));

  let entry = inFlightGets.get(path);
  if (!entry || entry.controller.signal.aborted) {
    const controller = new AbortController();
    const promise = fetchJson<T>(path, { signal: controller.signal }).finally(() => {
      if (inFlightGets.get(path)?.promise === promise) inFlightGets.delete(path);
    });
    entry = { promise, controller, waiters: 0 };
    inFlightGets.set(path, entry);
  }
  entry.waiters += 1;

  if (!callerSignal) {
    return (entry.promise as Promise<T>).finally(() => {
      entry!.waiters = Math.max(0, entry!.waiters - 1);
    });
  }

  const shared = entry;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      shared.waiters = Math.max(0, shared.waiters - 1);
      if (shared.waiters === 0) {
        if (inFlightGets.get(path) === shared) inFlightGets.delete(path);
        shared.controller.abort(callerSignal.reason);
      }
      reject(abortError(callerSignal.reason));
    };
    callerSignal.addEventListener("abort", onAbort, { once: true });
    (shared.promise as Promise<T>).then(
      (value) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        shared.waiters = Math.max(0, shared.waiters - 1);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        callerSignal.removeEventListener("abort", onAbort);
        shared.waiters = Math.max(0, shared.waiters - 1);
        reject(error);
      },
    );
  });
}

const qs = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const out = search.toString();
  return out ? `?${out}` : "";
};

// ---------- reads ----------

export const getBootstrap = (signal?: AbortSignal) => request<Bootstrap>("/api/bootstrap", signal ? { signal } : undefined);

export const getPoll = async (signal?: AbortSignal): Promise<Poll> => {
  const { body, res } = await fetchJsonWithResponse<Poll>("/api/poll", { signal });
  const header = res.headers?.get?.("x-staple-clock") ?? null;
  if (header === null || header === "") return body;
  const parsed = Number(header);
  return Number.isFinite(parsed) ? { ...body, clock: parsed } : body;
};

/**
 * This machine's cloud state — the same `CloudSurfaceReport` the CLI prints and
 * the `cloud_status` MCP tool returns.
 *
 * Same-origin loopback to the local server, which answers it from three files
 * and the local database. There is no `refresh` parameter to pass and that is
 * structural, not an omission: *"a polled UI with a refreshing status endpoint
 * would turn one human's page-open into a heartbeat to the sync service every few
 * seconds."*
 *
 * Call this ONCE per mount. It is deliberately not part of the 1.5s fingerprint
 * poll — connection state changes when a human runs a command, not while they
 * read a page.
 */
export const getCloudStatus = (params: { ws?: string } = {}) =>
  request<CloudSurfaceReport>(`/api/cloud/status${qs({ ws: params.ws })}`);

/**
 * `GET /api/cloud/workspaces` — every registered workspace with its own
 * connection state. S16 (STA-275).
 *
 * Also once per mount, and for a stronger reason than `getCloudStatus`. This
 * response describes N workspaces, and the temptation with a list is to poll it
 * so it stays fresh. It must not be polled: the route reads the hub registry and
 * a handful of files per workspace, and a page that asked every 1.5 seconds
 * would be doing that work forever to watch a value that only changes when a
 * human runs `staple cloud connect` or `staple init` in a terminal.
 *
 * The route takes no parameters at all — no `ws`, because it is about all of
 * them, and no `refresh`, because a refresh across a hub is one authenticated
 * round trip per workspace.
 */
export const getCloudWorkspaces = () => request<HubCloudReport>("/api/cloud/workspaces");
/**
 * Every workspace on this computer's list and its state here (`GET /api/hub/workspaces`): the
 * Workspaces page's one read, asked once per list version (lib/workspace-inventory.ts).
 */
export const getWorkspaceInventory = () => request<WorkspaceInventory>("/api/hub/workspaces");

// ---------- cloud mutations (S13, STA-258) ----------

/**
 * The cloud writes, and the two-step exchange that keeps connect's
 * preview-then-consent shape alive across HTTP.
 *
 * ── WHY THERE ARE TWO CONNECT CALLS AND NOT ONE ───────────────────────────────
 *
 * `previewCloudConnect` is the ONLY function in this app that can name an
 * endpoint. `cloudConnect` takes a consent id and a digest and has no parameter
 * for one — deliberately, and matching the route, which also has no such field.
 * The endpoint travels in one direction: it comes back in the preview response,
 * and there is no request shape that carries it forward. So a caller cannot
 * connect without having first been handed the description of what it would be
 * connecting to. See src/core/cloud/consent.ts for the whole argument.
 *
 * Collapsing these into one convenience function that previewed and then
 * connected would put that property back in the hands of whoever calls it, which
 * is exactly the kind of guarantee this codebase keeps structural instead.
 *
 * ── WHAT IS AND IS NOT A NETWORK CALL ─────────────────────────────────────────
 *
 * Everything on this page is a same-origin loopback request to the local server.
 * Of the routes below, only `listCloudDevices` and `revokeCloudDevice` cause that
 * server to leave the machine. `previewCloudConnect`, `setCloudConsent` and
 * `cloudDisconnect` read and write local files and nothing else — which is why
 * the settings section can render its entire state without any of them.
 *
 * There is no `purgeCloud`. `staple cloud purge` requires the repository id typed
 * back, and the service checks it on the wire (STA-256) — which proves the caller
 * knew the id, not that a person read the disclosure. A one-click irreversible
 * remote deletion behind a browser session is not a thing to add. The section
 * says purge exists and names the command.
 */
const cloudWrite = <T>(route: string, body: Record<string, unknown>) =>
  request<T>(`/api/cloud/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/**
 * Step one. Local: parses the URL, reads two files, probes the credential store.
 *
 * `credentialFile` is `staple cloud connect --credential-file`. It belongs on the
 * PREVIEW rather than on the connect, because the preview is what says where the
 * secret is about to go — making the choice part of what consent is given to
 * rather than a setting hidden behind it.
 */
export const previewCloudConnect = (target: {
  ws?: string;
  endpoint: string;
  label?: string;
  credentialFile?: boolean;
}) => cloudWrite<ConnectPreviewResponse>("connect/preview", target);

/** Step two. Carries the ticket and the digest of the preview that was shown, and nothing else that names a service. */
export const cloudConnect = (target: {
  ws?: string;
  consent: ConsentTicket;
  /** The enrollment secret. Sent once, stored by the server, never echoed back. */
  token: string;
}) =>
  cloudWrite<CloudMutationResult>("connect", {
    ws: target.ws,
    consent: target.consent.id,
    digest: target.consent.digest,
    token: target.token,
  });

/** Local only — no request leaves the machine, not even a courtesy one. */
export const cloudDisconnect = (target: { ws?: string }) =>
  cloudWrite<CloudMutationResult>("disconnect", { ...target, confirm: true });

/**
 * One consent, one call. The signature takes a single flag rather than an object
 * of two, because the route refuses a body naming both: they are two decisions
 * and a control that spent both at once would be spending one of them silently.
 */
export const setCloudConsent = (target: { ws?: string; consent: "auto" | "backup"; value: boolean }) =>
  cloudWrite<CloudMutationResult>("consent", { ws: target.ws, [target.consent]: target.value });

/** EGRESSES. Called only from an explicit press, never on mount. */
export const listCloudDevices = (target: { ws?: string } = {}) =>
  cloudWrite<{ devices: RemoteDevice[] }>("devices", target);

/** EGRESSES. Ends that device's access on its very next request. */
export const revokeCloudDevice = (target: { ws?: string; deviceId: string }) =>
  cloudWrite<CloudMutationResult & { deviceId: string; revoked: boolean; self: boolean }>(
    "devices/revoke",
    { ...target, confirm: true },
  );

// ---------- the per-row cloud surface (S17/S19/S21) ----------

/**
 * Six calls, each naming the ONE workspace it acts on — S17 (STA-278), S19
 * (STA-280), S21 (STA-282).
 *
 * ## Why these are separate from the five above, and not a `ws` argument
 *
 * The functions above take an optional `ws` and hit `/api/cloud/*`, where the
 * server resolves it through `handleFor`. In HUB mode that resolves a slug. In
 * single-workspace mode — the ordinary `staple ui` in a repository — it IGNORES
 * the slug and answers with the one workspace the server was started on. That is
 * correct for those routes, which are about the workspace the dialog was opened
 * on; it would be catastrophic here, where pressing Disconnect on the `bravo`
 * row would silently disconnect `alpha`.
 *
 * So every function below hits `/api/cloud/workspace/*`, which addresses the
 * MACHINE REGISTRY by slug and never touches the server's store cache. The two
 * families look interchangeable and are not, which is why they do not share a
 * helper: a shared `cloudWrite` with an optional slug is one careless call away
 * from the bug.
 *
 * ## What leaves the machine
 *
 * `syncWorkspace` and `connectWorkspace`. Nothing else — `previewWorkspaceConnect`
 * reads local files and cannot import the client, `setWorkspaceConsent` writes one
 * file in the staple home, `disconnectWorkspace` deletes one, and
 * `unregisterWorkspace` deletes a row from the local registry. None of them is
 * called on mount; the list itself comes from `getCloudWorkspaces`, which is
 * silent by construction.
 */
const hubWrite = <T>(path: string, body: Record<string, unknown>) =>
  request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/**
 * Step one, for one row. Local.
 *
 * Answers with `preview: null` and a reason when the row would be skipped — an
 * already-connected workspace, most often — and mints no ticket for it.
 */
export const previewWorkspaceConnect = (target: {
  slug: string;
  endpoint: string;
  label?: string;
  credentialFile?: boolean;
}) => hubWrite<HubConnectPreviewResult>("/api/cloud/workspace/connect/preview", target);

/**
 * Step two. EGRESSES. Carries the ticket, the digest and the slug — and no
 * endpoint, exactly as `cloudConnect` carries none.
 *
 * The slug does not weaken that guarantee: it names a workspace already
 * registered on this machine, and no arrangement of registered workspaces can
 * spell a service address. The server additionally refuses a ticket minted for a
 * different workspace, by name.
 */
export const connectWorkspace = (target: { slug: string; consent: ConsentTicket; token: string }) =>
  hubWrite<HubActionResult>("/api/cloud/workspace/connect", {
    slug: target.slug,
    consent: target.consent.id,
    digest: target.consent.digest,
    token: target.token,
  });

/** One consent, one row, one call. Writes a file in the staple home and nothing else. */
export const setWorkspaceConsent = (target: {
  slug: string;
  consent: "auto" | "backup";
  value: boolean;
}) =>
  hubWrite<HubActionResult>("/api/cloud/workspace/consent", {
    slug: target.slug,
    [target.consent]: target.value,
  });

/**
 * Local only. Offered even on a row whose disk is not mounted, deliberately: the
 * credential is on THIS machine and removing it is the whole point.
 */
export const disconnectWorkspace = (target: { slug: string }) =>
  hubWrite<HubActionResult>("/api/cloud/workspace/disconnect", { ...target, confirm: true });

/**
 * EGRESSES. A row that fails answers 200 with `outcome.status === "failed"` and
 * the service's own sentence — the fan-out reports a failure as a row rather
 * than by throwing, so the caller must read `status` and not merely `catch`.
 */
export const syncWorkspace = (target: { slug: string }) =>
  hubWrite<HubActionResult>("/api/cloud/workspace/sync", target);

/** What removal would do, having written nothing. Previews by default, like `hub prune`. */
export const previewUnregisterWorkspace = (target: { slug: string }) =>
  hubWrite<HubUnregisterPreviewResult>("/api/hub/unregister", target);

/**
 * Remove one row from this machine's registry.
 *
 * Unregisters; it does not delete. The workspace database and every file beside
 * it are untouched, which is a property of `deleteHubRegistration`'s signature
 * rather than a promise. Refused while the workspace is still connected, because
 * that would leave this machine's credential with nothing pointing at it.
 */
export const unregisterWorkspace = (target: { slug: string; removeCrossLinks?: boolean }) =>
  hubWrite<HubActionResult>("/api/hub/unregister", { ...target, confirm: true });

/**
 * Back up the hub itself — the registry and its cross-links, never any task.
 *
 * Takes no slug, because the hub is not one of the rows. Writes a file on this
 * machine and makes no network call, which is what lets it be offered
 * unconditionally.
 */
export const backupHub = () => hubWrite<HubBackupResult>("/api/hub/backup", {});

// ---------- the hub-wide verbs (S18, STA-279) ----------

/**
 * Four calls whose subject is the WHOLE machine registry — S18 (STA-279).
 *
 * ## Why these are separate from the per-row six, and not a flag on them
 *
 * Because `{ slug: "*" }` on `disconnectWorkspace` would put "one workspace" and
 * "every workspace on this machine" one character apart, in one function, behind
 * one confirmation. The blast radius is the thing being named, and a function
 * name is where a reader of this file can see it without opening a handler.
 *
 * ## What they are, underneath
 *
 * The same three core fan-outs the per-row calls use, with the `workspaces`
 * argument OMITTED so the enumeration is the registry rather than a
 * single-element array. There is no separate hub-wide implementation to drift.
 *
 * ## What leaves the machine
 *
 * `syncHub` and `connectHub`. Nothing else — `previewHubConnect` reads local
 * files and cannot import the client, and `disconnectHub` deletes files in the
 * staple home and makes no request even as a courtesy. **None of them is called
 * on mount**, and `syncHub` in particular is the widest egressing call on this
 * surface: one authenticated round trip per connected workspace. A settings page
 * that reached it on open would be a heartbeat with a multiplier on it.
 */

/**
 * Step one, for the whole registry. Local.
 *
 * Returns the fan-out preview — every registered workspace, including every one
 * it will skip and why — together with ONE CONSENT TICKET PER ACTIONABLE ROW. A
 * skipped row gets no ticket, because a consent for something that will not
 * happen is a consent with no subject.
 *
 * Refuses with a stated reason when nothing is actionable, rather than answering
 * an empty enumeration: an empty table is indistinguishable from a button that
 * did nothing.
 */
export const previewHubConnect = (target: {
  endpoint: string;
  label?: string;
  credentialFile?: boolean;
}) => hubWrite<HubConnectPreviewResponse>("/api/hub/connect/preview", target);

/**
 * Step two. EGRESSES, once per workspace. **Carries no endpoint and no
 * repositoryId** — only the tickets and the enrollment secret.
 *
 * The tickets are what make this expressible at all: there is no wire spelling
 * for "connect everything to X", so the description of every service, repository
 * and credential store was necessarily delivered to this client in a prior
 * response. Sending all of them together is what makes the confirm a confirm of
 * the ENUMERATION — the server re-derives it and refuses if a workspace has been
 * registered or connected since the screen was drawn.
 */
export const connectHub = (target: {
  consents: ReadonlyArray<{ slug: string; consent: ConsentTicket }>;
  token: string;
}) =>
  hubWrite<HubFanOutResult>("/api/hub/connect", {
    consents: target.consents.map((issued) => ({
      slug: issued.slug,
      consent: issued.consent.id,
      digest: issued.consent.digest,
    })),
    token: target.token,
  });

/**
 * EGRESSES, once per connected workspace. The widest outbound call on this
 * surface.
 *
 * A row that fails comes back inside a 200 with `status: "failed"` and the
 * service's own sentence — the fan-out reports a failure as a ROW rather than by
 * throwing, because folding `offline`, `revoked` and `rate_limited` into one
 * thrown error is what makes a multi-row table unactionable. So the caller must
 * read the rows and not merely `catch`.
 */
export const syncHub = () => hubWrite<HubFanOutResult>("/api/hub/sync", {});

/**
 * Local, and only local, N times over. Makes no request even as a courtesy: a
 * person who has decided to stop talking to a service must not need that
 * service's permission to stop.
 *
 * Not gated on availability, deliberately — the credentials are in the staple
 * home, so a workspace whose disk is unmounted is disconnected here too, which
 * is the whole point rather than an edge case.
 */
export const disconnectHub = () =>
  hubWrite<HubFanOutResult>("/api/hub/disconnect", { confirm: true });

/**
 * The HUB's own consent — S22 (STA-283). Local: writes one file in the staple
 * home and asks the service nothing.
 *
 * Takes no slug and no `ws`, like every other `/api/hub/*` call, because the
 * subject is the hub. It is deliberately NOT a fourth key on `setCloudConsent`
 * or `setWorkspaceConsent`: both of those are keyed by a repository id, and the
 * first resolves through `handleFor`, which in single-workspace mode ignores the
 * workspace it is handed. A hub-scoped consent sent either way would land under
 * the wrong subject.
 *
 * Refuses on a hub that has never been connected rather than creating a record,
 * so the surface must disable the control rather than let it error.
 */
export const setHubRegistryConsent = (enabled: boolean, disclosure?: string) =>
  hubWrite<HubActionResult>("/api/hub/consent", {
    registry: enabled,
    /**
     * **The acknowledgement, and it must come from the REPORT.**
     *
     * `setRegistryConsent` refuses to enable unless handed the disclosure
     * verbatim — evidence that whoever is granting this had the sentence in
     * hand. The server forwards what this sends rather than supplying its own,
     * so the check survives the HTTP boundary instead of being spent at it.
     *
     * The only place this client can obtain the string is
     * `report.self.registry.disclosure`, which requires having fetched the
     * report that draws the panel. Pass that value — never a literal typed here,
     * which would be both a second copy and a way to satisfy the check without
     * having rendered anything.
     *
     * Omitted when withdrawing: turning this OFF needs no acknowledgement,
     * because making revocation harder than granting is the wrong asymmetry.
     */
    ...(enabled ? { disclosure } : {}),
  });

// ---------- the hub registry leg (STA-289) ----------

/**
 * The hub's own leg to a sync service: identity, connect, publish, hub backups,
 * restore, adopt. Every call takes no slug and no `ws`, because the subject is the
 * hub, and the server addresses it through `hub.storedHubId()`.
 *
 * ## What leaves the machine
 *
 * `connectHubRegistry`, `publishHubRegistry`, `setHubBackupConsent` (when turning
 * it on), `listHubBackups`, `createHubBackup`, `restoreHubRegistry` and
 * `adoptHubRegistry`. **None is called on mount**; each is behind its own press.
 * The identity calls, the connect preview and the disconnect are local.
 */

/** Mint this hub's identity, or answer the one it already has. Local. */
export const mintHubIdentity = () => hubWrite<HubIdentityMintResult>("/api/hub/registry/identity/mint", {});

/**
 * Take on an identity another machine published under. Local.
 *
 * Without `previousHubId`, replacing an existing id only ASKS: the answer carries
 * `needsConfirm`, the orphan notice and the id it is about, and nothing changes. With
 * it, this confirms THAT warning: the server refuses if the stored id is no longer the
 * one the warning named.
 */
export const adoptHubIdentity = (hubId: string, previousHubId?: string | null) =>
  hubWrite<HubIdentityResult>(
    "/api/hub/registry/identity",
    previousHubId === undefined ? { hubId } : { hubId, confirm: true, previousHubId },
  );

/** Step one of connecting the hub. Local, and the only call here that names an endpoint. */
export const previewHubRegistryConnect = (target: {
  endpoint: string;
  label?: string;
  credentialFile?: boolean;
}) => hubWrite<HubRegistryConnectPreviewResult>("/api/hub/registry/connect/preview", target);

/**
 * Step two. EGRESSES. The ticket, its digest and the secret — no endpoint and no
 * repository id, because the route has neither field: it connects what the
 * preview showed or nothing.
 */
export const connectHubRegistry = (target: { consent: ConsentTicket; token: string }) =>
  hubWrite<HubRegistryConnectResult>("/api/hub/registry/connect", {
    consent: target.consent.id,
    digest: target.consent.digest,
    token: target.token,
  });

/** Local: removes the hub's credential. What was published stays published. */
export const disconnectHubRegistry = () =>
  hubWrite<HubRegistryDisconnectResult>("/api/hub/registry/disconnect", { confirm: true });

/** EGRESSES. Needs the publish consent, which the server checks from the record first. */
export const publishHubRegistry = () => hubWrite<HubPublishResult>("/api/hub/registry/publish", {});

/** EGRESSES when enabling: the service owns half of this consent and is asked first. */
export const setHubBackupConsent = (enabled: boolean) =>
  hubWrite<HubBackupConsentResult>("/api/hub/registry/backup/consent", { enabled });

/** EGRESSES. The service's hub backups, and the disclosure a restore is shown with. */
export const listHubBackups = () => hubWrite<HubBackupsResult>("/api/hub/registry/backups", {});

/** EGRESSES. Take a hub backup, then list. */
export const createHubBackup = (label?: string) =>
  hubWrite<HubBackupsResult>("/api/hub/registry/backup/create", label ? { label } : {});

/**
 * EGRESSES, and rewinds the registry for every machine on this hub id. Carries the
 * three facts the confirmation showed; the server compares them with its own list
 * and restores nothing if they differ.
 */
export const restoreHubRegistry = (backup: Pick<RemoteBackup, "backupId" | "epoch" | "entityCount">) =>
  hubWrite<HubRestoreResult>("/api/hub/registry/restore", {
    backupId: backup.backupId,
    epoch: backup.epoch,
    entityCount: backup.entityCount,
    confirm: true,
  });

/**
 * EGRESSES (a read of the service) and writes only `hub.db`. Without a digest it
 * previews; with one it applies exactly that preview or refuses.
 */
export const adoptHubRegistry = (digest?: string) =>
  hubWrite<HubAdoptResult>("/api/hub/registry/adopt", digest ? { apply: true, digest } : {});

const EMPTY_DEPS = { blockedBy: [] as string[], blocks: [] as string[] };

/** Restore default null/empty fields stripped on the wire by `GET /api/issues?view=list`. */
function hydrateListRow(raw: IssueRow): IssueRow {
  const src = raw.issue as unknown as Record<string, unknown>;
  const issue = {
    id: src.id as string,
    identifier: src.identifier as string,
    ...(src.draft !== undefined ? { draft: src.draft as boolean } : {}),
    ...(src.ideaNumber !== undefined ? { ideaNumber: src.ideaNumber as string } : {}),
    ...(src.ticketNumber !== undefined ? { ticketNumber: src.ticketNumber as string } : {}),
    title: src.title as string,
    description: (src.description as string | null | undefined) ?? null,
    status: src.status as IssueRow["issue"]["status"],
    statusVersion: (src.statusVersion as number | undefined) ?? 1,
    kind: src.kind as IssueRow["issue"]["kind"],
    priority: src.priority as IssueRow["issue"]["priority"],
    parentId: (src.parentId as string | null | undefined) ?? null,
    depth: (src.depth as number | undefined) ?? 0,
    assignee: (src.assignee as string | null | undefined) ?? null,
    createdBy: (src.createdBy as string | null | undefined) ?? null,
    labels: (src.labels as string[] | undefined) ?? [],
    acceptanceCriteria: (src.acceptanceCriteria as string[] | null | undefined) ?? null,
    blockParentUntilDone: (src.blockParentUntilDone as boolean | undefined) ?? false,
    ...(src.pickupHold !== undefined ? { pickupHold: src.pickupHold as IssueRow["issue"]["pickupHold"] } : {}),
    ...(src.voided !== undefined ? { voided: src.voided as IssueRow["issue"]["voided"] } : {}),
    ...(src.paths !== undefined ? { paths: src.paths as string[] } : {}),
    unblockOwner: (src.unblockOwner as string | null | undefined) ?? null,
    unblockAction: (src.unblockAction as string | null | undefined) ?? null,
    originKind: (src.originKind as string | undefined) ?? "manual",
    originId: (src.originId as string | null | undefined) ?? null,
    idempotencyKey: (src.idempotencyKey as string | null | undefined) ?? null,
    checkoutAgent: (src.checkoutAgent as string | null | undefined) ?? null,
    checkoutAt: (src.checkoutAt as string | null | undefined) ?? null,
    blockedTransitionAt: (src.blockedTransitionAt as string | null | undefined) ?? null,
    estimatedSeconds: (src.estimatedSeconds as number | null | undefined) ?? null,
    projectId: (src.projectId as string | null | undefined) ?? null,
    startedAt: (src.startedAt as string | null | undefined) ?? null,
    completedAt: (src.completedAt as string | null | undefined) ?? null,
    cancelledAt: (src.cancelledAt as string | null | undefined) ?? null,
    createdAt: src.createdAt as string,
    updatedAt: src.updatedAt as string,
  } as IssueRow["issue"];
  return {
    ...raw,
    issue,
    claim: raw.claim ?? null,
    gate: raw.gate ?? null,
    queuedBy: raw.queuedBy ?? null,
    worklog: raw.worklog ?? null,
    deps: raw.deps ?? EMPTY_DEPS,
    milestoneId: raw.milestoneId ?? null,
    horizon: raw.horizon ?? null,
    ...(raw.milestones !== undefined ? { milestones: raw.milestones } : {}),
  };
}

/** The page's rows; with `voided`, the voided tickets instead of the rest; `view: "list"` omits body fields and null defaults on the wire. */
export const getIssues = (params: { ws?: string; assignee?: string; voided?: "1"; view?: "list" } = {}, signal?: AbortSignal) =>
  request<IssueRow[]>(`/api/issues${qs(params)}`, signal ? { signal } : undefined).then((rows) =>
    params.view === "list" ? rows.map(hydrateListRow) : rows,
  );

/** The toolbar search, answered by the store's `q` match (the one `staple ls -q` uses): ids only. */
export const searchIssues = (params: { ws?: string; q: string }, signal?: AbortSignal) =>
  request<{ q: string; ids: string[] }>(`/api/search${qs(params)}`, signal ? { signal } : undefined);

export const getInbox = (params: { assignee?: string } = {}, signal?: AbortSignal) =>
  request<InboxRow[]>(`/api/inbox${qs(params)}`, signal ? { signal } : undefined);

export const getIssue = (params: { ws?: string; ref: string }, signal?: AbortSignal) =>
  request<IssueDetail>(`/api/issue${qs(params)}`, signal ? { signal } : undefined).then(addressDrafts);

/**
 * An unpromoted idea has no ticket number: the server sends it, and any idea among its ancestors
 * and children, with `identifier: null, draft: true`. The page addresses such an issue by its id,
 * the one ref every route resolves, so a tab that names its issue in a request never sends null.
 * What the page SHOWS for it is decided by the drawer (`detail/plan-record.ts`), never this.
 */
export function addressDrafts(detail: IssueDetail): IssueDetail {
  const address = <I extends { id: string; identifier: string | null }>(issue: I): I & { identifier: string } =>
    (issue.identifier === null ? { ...issue, identifier: issue.id } : issue) as I & { identifier: string };
  return { ...detail, issue: address(detail.issue), ancestors: detail.ancestors.map(address), children: detail.children.map(address) };
}

export const getDocument = (params: { ws?: string; ref: string; key: string; revision?: number }) =>
  request<IssueDocument>(`/api/document${qs(params)}`);

/**
 * The bytes of one file. Not JSON: an image, a video, a PDF or a download.
 * The token rides the header, the same way every other call does, so a file
 * URL never carries a credential.
 */
export function fetchFile(params: { ws?: string; id: string }): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  return fetchBytes(`/api/file${qs({ ws: params.ws, id: params.id })}`);
}

/** The bytes inside a verified base64 evidence document. Refused for any other. */
export function fetchDocumentFile(params: {
  ws?: string;
  ref: string;
  key: string;
  revision?: number;
}): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  return fetchBytes(`/api/document-file${qs(params)}`);
}

async function fetchBytes(path: string): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  const res = await fetch(path, {
    headers: { "x-staple-token": token },
  });
  if (res.status === 401 || res.status === 403) {
    if (res.status === 401) forgetToken();
    const envelope = (await res.json().catch(() => ({}))) as Partial<ErrorEnvelope>;
    const failure = new AuthError(res.status, envelope.code ?? "unauthorized", envelope.message ?? envelope.error ?? res.statusText);
    window.dispatchEvent(new CustomEvent("staple:auth-error", { detail: failure }));
    throw failure;
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as Partial<ErrorEnvelope>;
    throw new ApiError(res.status, body);
  }
  return {
    bytes: await res.arrayBuffer(),
    contentType: res.headers.get("content-type") ?? "application/octet-stream",
  };
}

/** A document's history, newest revision first. */
export const getRevisions = (params: { ws?: string; ref: string; key: string }) =>
  request<DocumentRevision[]>(`/api/revisions${qs(params)}`);

/**
 * The MCP `get_task` payload for one issue, byte-identical to what an agent receives.
 * `documents` maps to get_task's `include_documents` and defaults off, as it does there.
 */
export const getAgentContext = (params: { ws?: string; ref: string; documents?: boolean }, signal?: AbortSignal) =>
  request<AgentContext>(
    `/api/agent-context${qs({ ws: params.ws, ref: params.ref, documents: params.documents ? "1" : undefined })}`,
    signal ? { signal } : undefined,
  );

/**
 * `GET /api/timing/quality` — the quality states of the done leaves beneath `parent` and their
 * coverage (the same payload as `staple timing quality --json` and MCP `timing_quality`).
 */
export const getTimingQuality = (params: { ws?: string; parent?: string; limit?: number }) =>
  request<TimingQualityReport>(`/api/timing/quality${qs(params)}`);

/**
 * `GET /api/budget` — this machine's provider limits, each with its provisional pressure
 * (`staple budget --json`, MCP `get_budget`). Machine-level: no `ws`. Rendered as returned.
 */
export const getBudget = (params: { account?: string; reserve?: string } = {}) =>
  request<BudgetView>(`/api/budget${qs(params)}`);

/**
 * `GET /api/forecast` — the completion forecast of `ref` and, apart from it, the budget forecast
 * of that work on this machine (`staple forecast --json`, MCP `forecast`). Rendered as returned.
 */
export const getForecast = (params: { ws?: string; ref: string }) =>
  request<ForecastReport>(`/api/forecast${qs(params)}`);

/**
 * `GET /api/calibration` — the workspace's calibration cohorts (`staple calibrate --json`, MCP
 * `calibration_cohorts`). `include: "reconstructed"` adds the reconstructed set beside the exact
 * one, never pooled; `cursor` reads the next page of the same selection.
 */
export const getCalibration = (params: { ws?: string; include?: "reconstructed"; limit?: number; cursor?: string }) =>
  request<CalibrationReport>(`/api/calibration${qs(params)}`);

export const getGraph = (signal?: AbortSignal) => request<Graph>("/api/graph", signal ? { signal } : undefined);

/**
 * One record's graph, the unified workflow's read: a feature's or a milestone's Map. The root's
 * work, its planned rows and the outside one edge away (`scope` says which). `ws` names the root's
 * workspace on All workspaces.
 */
export const getScopedGraph = (params: { root: string; ws?: string }, signal?: AbortSignal) =>
  request<ScopedGraph>(`/api/graph${qs(params)}`, signal ? { signal } : undefined);

/**
 * The event log. Workspace-scoped by default and capped at 100; pass `issue` (a ref)
 * for one issue's whole history instead — the detail timeline needs the latter, since
 * on a busy workspace an issue's first status change falls outside the 100.
 */
export const getEvents = (params: { ws?: string; since?: number; issue?: string } = {}, signal?: AbortSignal) =>
  request<StapleEvent[]>(`/api/events${qs(params)}`, signal ? { signal } : undefined);

/**
 * This machine's copy of the workspace's member list, or null when it is not a shared
 * workspace here. A local read: it never contacts the sync service.
 */
export const getMembersCache = (params: { ws?: string } = {}, signal?: AbortSignal) =>
  request<UiMembersCache | null>(`/api/members-cache${qs(params)}`, signal ? { signal } : undefined);

// ---------- writes ----------

/**
 * The single write endpoint. The server pins it to POST and checks Origin, so this
 * must stay a same-origin POST with a JSON body — do not "helpfully" switch it to a
 * GET with query params.
 *
 * `ref` is optional because `{ type: "create" }` has no issue to point at yet. Every
 * other action needs one, and the server's `not_found` on a missing ref is the guard
 * for that — one refusal path rather than a client-side pre-check that could disagree
 * with it. Ticket paths are a whole-list write; an empty array clears them.
 */
export const action = <T = unknown>(target: { ws?: string; ref?: string; actor?: string }, payload: ActionPayload) => {
  const body =
    (payload.type === "create" || payload.type === "update") && payload.paths !== undefined
      ? { actor: "ui", ...target, ...payload, paths: payload.paths ?? [] }
      // Whoever's name it carries, a status set on the page is a person's own decision.
      : { actor: "ui", ...target, ...payload, ...(payload.type === "status" ? { person: true } : {}) };
  return postJson<T>("/api/action", body);
};

/** One action over a tree selection: `POST /api/batch` (src/ui/batch-actions.ts). */
export type BatchOp =
  | { op: "queue" }
  | { op: "priority"; priority: IssuePriority }
  | { op: "label"; label: string }
  | { op: "cancel" };

/** Every row the action changed, and every row it did not with the reason. */
export interface BatchResult {
  changed: string[];
  unchanged: Array<{ ref: string; reason: string }>;
}

/**
 * Apply one action to many tasks. Each row is written on its own, in its own workspace, with
 * the single-row write; a refused row comes back in `unchanged` rather than failing the request.
 */
export const batchAction = (items: ReadonlyArray<{ ws: string; ref: string }>, op: BatchOp, actor?: string) =>
  request<BatchResult>("/api/batch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: actor ?? "ui", person: true, items, ...op }),
  });

/**
 * THE REVIEW GATE — Q2 (STA-144). Three writes, one shape.
 *
 * Separate from `action()` rather than three more `ActionPayload` members, matching
 * the server: a gate is a policy surface, `approve` means something different with
 * `children` than without it, and `request-changes` has a mandatory field no other
 * action has. Folding them into a nine-branch union whose every member can see the
 * others' fields is how a gate gets opened with the wrong verb's body.
 *
 * Each returns the REFRESHED `IssueDetail` — the same payload `/api/issue` sends —
 * so the panel redraws from one consistent read of the database rather than from a
 * follow-up fetch that could observe a different state. Refusals arrive as `ApiError`
 * with the store's own `code` and sentence, which is what `describeRefusal` renders.
 */
const gate = (route: string, body: Record<string, unknown>) =>
  request<IssueDetail>(`/api/gate/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...body }),
  });

/** Park a parent behind `owner`'s review; every open descendant becomes queued. */
export const requestGate = (target: { ws?: string; ref: string; owner: string; comment?: string }) =>
  gate("request", target);

/**
 * Approve. NO `children` (or an empty list) approves the WHOLE gate and releases the
 * subtree; naming children releases only those and leaves the parent parked, which is
 * granular approval rather than the end of review.
 */
export const approveGate = (target: { ws?: string; ref: string; children?: string[]; comment?: string }) =>
  gate("approve", target);

export const recallGate = (target: { ws: string; ref: string; children: string[]; requestedAt: string }) =>
  gate("recall", target);

/** Send it back. The comment is mandatory — the store refuses an empty one. */
export const requestGateChanges = (target: { ws?: string; ref: string; comment: string }) =>
  gate("request-changes", target);
// ---------- workspace vocabulary (O7b / STA-141) ----------

/**
 * The workspace's statuses and kinds. THE ONLY ROUTE THAT READS AND WRITES ON ONE PATH —
 * `/api/settings` is GET here and POST below, which is why the server's method pin is a
 * list rather than a string.
 *
 * It is a read on its own function rather than a branch of `getBootstrap` because the
 * vocabulary is per WORKSPACE and bootstrap is per process: in hub mode switching the
 * workspace has to refetch this and must not refetch that.
 */
export const getSettings = (params: { ws?: string } = {}, signal?: AbortSignal) =>
  request<WorkspaceSettingsEnvelope>(`/api/settings${qs(params)}`, signal ? { signal } : undefined);

/**
 * What `/api/settings` answers about this computer with no workspace to answer through: every
 * workspace's envelope (none, on a computer with nothing on its list) and this computer's halves
 * of one, the registry and config.json, beside them.
 */
export type ComputerSettingsAnswer = { workspaces: WorkspaceSettingsEnvelope[] } & Pick<WorkspaceSettingsEnvelope, "registry" | "global">;

/** Every workspace's envelope, and this computer's halves beside them (`ComputerSettingsAnswer`). */
export const getAllSettings = (signal?: AbortSignal) =>
  request<ComputerSettingsAnswer>("/api/settings?all=1", signal ? { signal } : undefined);

/**
 * Apply an ordered batch of vocabulary edits. Same-origin POST for the same reason
 * `action` is one: the server pins the method and checks Origin.
 *
 * Returns the WHOLE new settings envelope, identical in shape to `getSettings`. That is
 * the contract that lets the editor re-derive everything from one response instead of
 * merging a write result into the list it was holding — which is where a settings screen
 * usually stops agreeing with the store.
 *
 * The ops apply in order in ONE transaction, so a refusal anywhere leaves nothing behind.
 */
export function putSettings(
  target: "statuses" | "kinds",
  ops: readonly VocabularyOp[],
  params?: { ws?: string; actor?: string },
): Promise<WorkspaceSettingsEnvelope>;
/** R6a (STA-176): registered workspace values, same batch contract, same envelope back. */
export function putSettings(
  target: "settings",
  ops: readonly (SettingOp | SettingExpectOp)[],
  params?: { ws?: string; actor?: string },
): Promise<WorkspaceSettingsEnvelope>;
/**
 * `global`: this machine's config.json, for the settings the registry marks `browserWritable`
 * (the Inbox notification); every other global key is refused, its write path being
 * `staple config set`. Answered with the envelope of the workspace named (or the page's), or,
 * on a page for every workspace where none is named (and the list is not just one), with this
 * computer's halves alone (`ComputerSettingsAnswer`).
 */
export function putSettings(
  target: "global",
  ops: readonly (SettingOp | SettingExpectOp)[],
  params?: { ws?: string; actor?: string },
): Promise<WorkspaceSettingsEnvelope | ComputerSettingsAnswer>;
export function putSettings(
  target: "statuses" | "kinds" | "settings" | "global",
  ops: readonly (VocabularyOp | SettingOp | SettingExpectOp)[],
  params: { ws?: string; actor?: string } = {},
): Promise<WorkspaceSettingsEnvelope | ComputerSettingsAnswer> {
  return request<WorkspaceSettingsEnvelope | ComputerSettingsAnswer>("/api/settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...params, target, ops }),
  });
}

/** Save the navigation's order for this computer (`machine.navigation`). It may be the page's last word, so it outlives the page. */
export const saveNavigation = (value: string) =>
  request<unknown>("/api/settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", target: "global", ops: [{ op: "set", key: "machine.navigation", value }] }),
    keepalive: true,
  });

// ---------- milestones (R3c / STA-173) ----------

/** The store's own code for a stale `baseRevision`; the page shows it as a conflict, not a refusal. */
export const REVISION_CONFLICT_CODE = "revision_conflict";

export function isRevisionConflict(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === REVISION_CONFLICT_CODE;
}

export const getMilestones = (params: { ws?: string; all?: boolean } = {}, signal?: AbortSignal) =>
  request<MilestoneListRow[]>(
    `/api/milestones${qs({ ws: params.ws, all: params.all ? "1" : undefined })}`,
    signal ? { signal } : undefined,
  );

export const getMilestone = (params: { ws?: string; ref: string }, signal?: AbortSignal) =>
  request<MilestoneView>(`/api/milestone${qs(params)}`, signal ? { signal } : undefined);

/**
 * Every write answers with the same `MilestoneView` a read does, and every membership
 * write carries `baseRevision` — the CAS the store checks before touching the order. A
 * stale base is `revision_conflict` (409) and the order is untouched.
 */
const milestoneWrite = (route: string, body: Record<string, unknown>) =>
  request<MilestoneView>(`/api/milestone/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...body }),
  });

export const getSourceRepositories = (ws: string) =>
  request<string[]>("/api/source-repositories?ws=" + encodeURIComponent(ws));

export const detectSource = (query: string) =>
  request<import("../../../../core/source-revisions.js").SourceRevision | { state: "slow" }>("/api/sources/detect?" + query);

export const saveSource = (target: {
  ws: string; ref: string; actor?: string;
  edit: { action: "agree" | "set" | "revoke"; expected: string | null; definition?: import("./types").SourceDefinition; reason?: string };
}) => request<import("./types").ProducerView>("/api/source", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(target),
});

/**
 * The narrowed change of a source for the review dialog (DESIGN-SPEC §4.10): each consumer's own
 * coalesced base and match counts, and the files of the selected comparison. `for` names the
 * selected consumers; `all` draws the files outside what they watch too. A repository not on this
 * computer answers `state: "not_here"` and `files: null`.
 */
export const getSourceChange = (
  params: { ws?: string; source: string; from?: string; to?: string; for?: string | string[]; all?: boolean },
  signal?: AbortSignal,
) => {
  const consumers = params.for === undefined ? undefined : ([] as string[]).concat(params.for).join(",");
  const query = qs({ ws: params.ws, source: params.source, from: params.from, to: params.to, for: consumers, all: params.all ? "1" : undefined });
  return request<SourceChange>(`/api/sources/change${query}`, signal ? { signal } : undefined);
};

/**
 * An answer to a source revision (DESIGN-SPEC §4.10): Verify at rN with evidence, File follow-up,
 * Not affected with a reason, or a person's Withdraw. `expected` is the revision the person
 * reviewed: a source that moved since is refused (`revision_conflict`, "… moved to r3 while you
 * were reviewing. Nothing was recorded."). A done ticket stays done. `source` is the source's
 * ticket, `<workspace>:<ref>` from elsewhere. Several at once go in `answers` and answer with
 * each consumer's outcome, a refusal included.
 */
export type SourceAnswer = SourceAnswerInput;
export type { SourceAnswerResult, SourceVerdictRecord };

export function answerSource(answer: SourceAnswerInput & { answers: SourceAnswerRow[] }): Promise<BulkSourceAnswerResult>;
export function answerSource(answer: SourceAnswerInput & SourceAnswerRow): Promise<SourceAnswerResult>;
export function answerSource(answer: SourceAnswerInput) {
  return postJson<SourceAnswerResult | BulkSourceAnswerResult>("/api/sources/answer", answer);
}

export const verifySource = (answer: Omit<SourceAnswerInput & SourceAnswerRow, "kind" | "reason">) =>
  postJson<SourceAnswerResult>("/api/sources/verify", { ...answer, kind: "verify" });

/** The coordination gate blocks on a ticket, or on every ticket a milestone holds. All blocks by default. */
export const checkFlowGates = (params: { ws?: string; ref: string; blocks?: FlowGateBlock[] }, signal?: AbortSignal) =>
  request<FlowGateCheckResponse>(
    `/api/flow-gates/check${qs({ ws: params.ws, ref: params.ref, blocks: params.blocks?.join(",") })}`,
    signal ? { signal } : undefined,
  );

// ------------------------------------------------------------------------- flows

/** Every flow of a workspace, Staple's own first. */
export const getFlows = (ws: string, signal?: AbortSignal) => request<{ flows: FlowSummary[] }>(`/api/flows${qs({ ws })}`, signal ? { signal } : undefined);
/** One flow with its text, its draft and its proposals. */
export const getFlow = (ws: string, flow: string, signal?: AbortSignal) => request<FlowDetail>(`/api/flow${qs({ ws, flow })}`, signal ? { signal } : undefined);
/** The tickets on a flow, with the ones finished from `since` on where it is given. */
export const getFlowTickets = (ws: string, flow: string, since?: string, signal?: AbortSignal) =>
  request<{ tickets: FlowTicket[] }>(`/api/flow/tickets${qs({ ws, flow, since })}`, signal ? { signal } : undefined);
/** What happened to a ticket in its flow. Null on no flow. */
export const getFlowTrail = (ws: string, ref: string, signal?: AbortSignal) => request<{ trail: FlowTrail | null }>(`/api/flow/trail${qs({ ws, ref })}`, signal ? { signal } : undefined);
/** How many tickets wait on a person, by workspace and flow. */
export const getFlowsWaiting = (signal?: AbortSignal) => request<FlowsWaiting>("/api/flows/waiting", signal ? { signal } : undefined);
/** What the workspace judges a flow being edited by, and offers for one. */
export const getFlowEditor = (ws: string, flow: string, signal?: AbortSignal) => request<FlowEditorContext>(`/api/flow/editor${qs({ ws, flow })}`, signal ? { signal } : undefined);
export const getFlowVersions = (ws: string, flow: string, signal?: AbortSignal) => request<{ versions: FlowVersionInfo[] }>(`/api/flow/versions${qs({ ws, flow })}`, signal ? { signal } : undefined);
/** One version with its text: by its number, its id, or `current`. */
export const getFlowVersion = (ws: string, flow: string, version: string, signal?: AbortSignal) => request<FlowVersionInfo & { stored: string }>(`/api/flow/version${qs({ ws, flow, version })}`, signal ? { signal } : undefined);
/** Two texts of a flow, each on indented lines. A side is a version's number, `draft` or a proposal's id. */
export const compareFlow = (ws: string, flow: string, from: string, to: string, signal?: AbortSignal) =>
  request<{ from: FlowSide; to: FlowSide }>(`/api/flow/compare${qs({ ws, flow, from, to })}`, signal ? { signal } : undefined);
export interface FlowSide { readonly label: string; readonly versionId: string; readonly text: string }
/** The tickets publishing the draft, or a proposal, could move, with the stage each would keep. */
export const getFlowMoves = (ws: string, flow: string, at: { proposal?: string; scope?: string }, signal?: AbortSignal) =>
  request<FlowMoves>(`/api/flow/moves${qs({ ws, flow, ...at })}`, signal ? { signal } : undefined);
export interface FlowMoves { readonly revision: string; readonly versionId: string; readonly stages: readonly { readonly id: string; readonly name: string }[]; readonly tickets: readonly MovableTicket[] }

/** What the saved draft would have done with the tickets finished on the flow since then: `30d`, or a date. */
export const testFlowDraft = (ws: string, flow: string, since: string) => request<FlowTest>(`/api/flow/test${qs({ ws, flow, since })}`);
/** The last tests of the flow's draft on this computer, one for each text it had, the newest first. */
export const getLastFlowTests = (ws: string, flow: string, signal?: AbortSignal) => request<{ tests: readonly LastTest[] }>(`/api/flow/tests${qs({ ws, flow })}`, signal ? { signal } : undefined);

/** What a person does to a flow. The server records it under their name. */
const writeFlow = <T = { flow: FlowSummary }>(action: string, body: { ws: string; flow: string } & Record<string, unknown>) => postJson<T>("/api/flow/write", { ...body, action, person: true });
/** A copy of a flow, as a draft that applies nowhere yet. */
export const duplicateFlow = (body: { ws: string; flow: string; name: string }) => writeFlow("duplicate", body);
/** `baseVersion` is the version the text was made from, or `none`: a draft older than the published version stays so until it takes that one in. */
export const saveFlowDraft = (body: { ws: string; flow: string; stored: string; baseRevision: string; baseVersion?: string }) => writeFlow("draft", body);
export const discardFlowDraft = (body: { ws: string; flow: string; baseRevision: string }) => writeFlow("discard", body);
export const removeFlow = (body: { ws: string; flow: string; baseRevision: string; note?: string }) => writeFlow("remove", body);
export const restoreFlowVersion = (body: { ws: string; flow: string; version: string; baseRevision: string; replace?: boolean }) => writeFlow("restore", body);
export const adoptFlowProposal = (body: { ws: string; flow: string; proposal: string; baseRevision: string; replace?: boolean }) => writeFlow("adopt", body);
/** A proposed version of a flow is not taken. */
export const dismissFlowProposal = (body: { ws: string; flow: string; proposal: string; note?: string; actor?: string }) => writeFlow("dismiss", body);
/** Where a published flow applies: `none`, `workspace`, `kind:<task type>`, or a ticket, epic or milestone by its ref. */
export const scopeFlow = (body: { ws: string; flow: string; scope: string; replace?: boolean }) => writeFlow("scope", body);
/** The draft, or a proposal, becomes the version agents follow, and the tickets named move to it: all of it, or none. */
export const publishFlow = (body: { ws: string; flow: string; note: string; baseRevision: string; proposal?: string; scope?: string; replace?: boolean; moves: readonly MoveRequest[] }) =>
  writeFlow<{ flow: FlowSummary; version: { number: number; versionId: string }; moved?: MovedTicket[] }>("publish", body);
/** A person moves a ticket to the published version of its flow. `stage` where that version has none of its own. */
export const moveToVersion = ({ ws, ref, version, stateVersion, stage }: { ws: string; ref: string; version: string; stateVersion: number; stage?: string }) =>
  postJson<unknown>("/api/flow/write", { ws, action: "move", version, moves: [{ ref, stateVersion, ...(stage ? { stage } : {}) }], person: true });

/** What a person may withdraw through the retraction registry. */
export const getRetractableActions = () => request<{ actions: RetractableActionInfo[] }>("/api/retractable");

/** Withdraw a recorded action, e.g. `{ kind: "source_verdict", input: { source, consumer, supersedes, reason } }`. */
export const retractActionApi = (body: { ws?: string; kind: string; input: Record<string, unknown>; actor?: string }) =>
  postJson<unknown>("/api/retract", body);

/** What voiding a record would take, and every reason it is refused. Writes nothing. */
export const previewVoid = (body: { ws: string; ref: string }) => postJson<VoidPreview>("/api/void/preview", body);

/** Void a record that should never have existed, with everything under it, as the preview `expect` names showed it. */
export const voidRecord = (body: { ws: string; ref: string; reason: string; expect: string; actor?: string }) =>
  postJson<{ warnings: string[] }>("/api/void", body);

/** Bring a voided record back with everything voided with it; `notes` is what could not come back. */
export const restoreVoided = (body: { ws: string; ref: string; actor?: string }) => postJson<{ notes: string[] }>("/api/void/restore", body);

/** What undoing a scaffold would take, what it leaves, and every reason it is refused. Writes nothing. */
export const previewUnscaffold = (body: { ws: string; ref: string }) => postJson<UnscaffoldPreview>("/api/unscaffold/preview", body);

/** Undo a scaffold made by mistake, as the preview `expect` names showed it. */
export const unscaffold = (body: { ws: string; ref: string; reason: string; expect: string; actor?: string }) =>
  postJson<{ warnings: string[] }>("/api/unscaffold", body);

/** Whose work, and from when to when. `until` left out: everything since. `except`: records to leave standing. */
export interface ActorWindowBody {
  ws: string;
  targetActor: string;
  since: string;
  until?: string;
  except?: string[];
  /** Who takes it back. */
  actor?: string;
}

/** Everything one actor wrote in a time window, what taking it back would do, and what is in the way. Writes nothing. */
export const previewRetractActor = (body: ActorWindowBody) => postJson<ActorRetractionPreview>("/api/retract-actor/preview", body);

/** Take it all back, or none of it, as the preview `expect` names showed it. */
export const retractActor = (body: ActorWindowBody & { reason: string; expect: string }) =>
  postJson<ActorRetraction & { warnings: string[] }>("/api/retract-actor", body);

/** Raise a manual source's revision by hand, with a note (`staple source bump`). */
export const bumpSource = (target: { ws: string; ref: string; message: string; actor?: string }) =>
  postJson<{ identifier: string; number: number; at: string; actor: string; message: string }>("/api/sources/bump", target);

export const markCheckpoint = (target: {
  ws: string; ref: string; actor?: string; position: number; criterionId: string;
  verdict: "met" | "unknown"; evidence: string[]; note: string;
}) => milestoneWrite("criterion", target);

export const editCheckpoint = (target: {
  ws: string; ref: string; actor?: string; action: "rm" | "relink"; baseRevision: number;
  checkpoint: string; from?: string; ticket: string; repositoryId: string;
}) => milestoneWrite("checkpoint", target);

export const getMilestoneCandidate = (ws: string, ref: string, signal?: AbortSignal) =>
  request<{ workspace: string; issue: Pick<IssueRow["issue"], "id" | "identifier" | "kind" | "title" | "status" | "updatedAt"> } | null>(
    `/api/milestone-candidate${qs({ ws, ref })}`, { signal });

export const addMilestoneReferences = (target: {
  ws: string; milestone: string; baseRevision: number; actor?: string;
  picks: Array<{ ref: string; issueId: string; stream?: string }>;
}) => milestoneWrite("add", target);

export const addMilestoneMember = (target: {
  ws?: string;
  milestone: string;
  ref: string;
  baseRevision: number;
  before?: string;
  after?: string;
  at?: number;
  note?: string;
  actor?: string;
}) => milestoneWrite("add", target);

export const removeMilestoneMember = (target: { reference?: boolean; ws?: string; milestone: string; ref: string; baseRevision: number; actor?: string }) =>
  milestoneWrite("remove", target);

/**
 * Set or clear a milestone's own dates (`staple milestone set`, MCP `update_milestone`).
 * `null` clears one; a field left out is left alone. Answers the milestone view.
 */
export const updateMilestoneDates = (target: {
  ws?: string;
  ref: string;
  targetDate?: string | null;
  startDate?: string | null;
  /** The person, as every detail write names them (`personActor`); absent, the server says "ui". */
  actor?: string;
}) => milestoneWrite("update", target);

export const reorderMilestoneMembers = (target: {
  ws?: string;
  milestone: string;
  order: readonly string[];
  baseRevision: number;
  actor?: string;
}) => milestoneWrite("reorder", target);

// ---------- the glyph sanitiser (R5d / STA-184) ----------

/**
 * Sanitise a custom SVG glyph. The store accepts an `svg` appearance ONLY as the
 * sanitiser's canonical output, and the sanitiser is core code the browser cannot
 * import — so the raw document goes here first, and what comes back is the only
 * thing the picker ever offers as a choice. A refusal is the sanitiser's own sentence
 * through the usual envelope, which `describeRefusal` renders. Same-origin POST, like
 * every write, although it writes nothing: it is a pure function over the body.
 */
export const sanitizeGlyphSvg = (input: { svg: string; label?: string }) =>
  request<{ svg: string; viewBox: string; label: string }>("/api/glyph/sanitize", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });

// ---------- the pickup queue (R2d / STA-169) ----------

/**
 * The plan and the effective order, in ONE payload — `{revision, entries, effective}`.
 * `all` includes resolved entries, the way `getMilestones({all})` includes resolved
 * milestones; the editor ties it to the page's "show done" so one switch governs both.
 */
export const getQueue = (params: { ws?: string; all?: boolean; pickup?: boolean } = {}, signal?: AbortSignal) =>
  request<QueueView>(
    `/api/queue${qs({ ws: params.ws, all: params.all ? "1" : undefined, pickup: params.pickup ? "1" : undefined })}`,
    signal ? { signal } : undefined,
  );

/**
 * Every workspace's plan, one section each (All workspaces in hub mode, else the one). Each
 * section is that workspace's own `getQueue` answer; nothing is merged, so writes stay per
 * workspace. `pickup` applies the member rung, as on `getQueue`.
 */
export const getQueues = (params: { all?: boolean; pickup?: boolean } = {}, signal?: AbortSignal) =>
  request<HubQueues>(
    `/api/queues${qs({ all: params.all ? "1" : undefined, pickup: params.pickup ? "1" : undefined })}`,
    signal ? { signal } : undefined,
  );

/**
 * `ws`'s plan in numbers with its next pick, or every workspace's in hub mode without one. Read with
 * the member rung, as the Queue page reads, so the two count alike.
 */
export const getQueueSummary = (params: { ws?: string } = {}, signal?: AbortSignal) =>
  request<QueueSummaries>(`/api/queues${qs({ ws: params.ws, summary: "1", pickup: "1" })}`, signal ? { signal } : undefined);

/**
 * Every queue write answers with the same `QueueView` a read does, and every one of them
 * carries `baseRevision` — the CAS the store checks before touching the plan. A stale
 * base is `revision_conflict` (409, `detail.currentRevision`) and the plan is untouched,
 * which is what lets the editor restore the server order and offer a deliberate retry
 * rather than silently replaying a write against an order it has not seen.
 *
 * The route names are the HTTP spelling from design/queue.md "Operations, by surface"
 * (`enqueue`/`remove`), NOT the CLI's shorter verbs (`add`/`rm`). `/api/queue/move` and
 * `/api/queue/next` have no function here because nothing calls them: the editor's every
 * move is a bulk `reorder` (see views/queue/QueueView.tsx), and with no actor the next
 * item is the first `eligible` row of the `effective` list the page already holds.
 */
/**
 * How a write's answer is read, which is how the page that sent it reads: `all` keeps the
 * resolved entries in it and `pickup` applies the member rung. A page that draws from a
 * write's answer must ask for the same reading as its GET, or the answer it draws is a
 * different list from the one it showed a moment before.
 */
export type QueueAnswerReading = {
  all?: boolean;
  pickup?: boolean;
};

const queueWrite = (route: string, body: Record<string, unknown>) =>
  request<QueueView>(`/api/queue/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...body }),
  });

/** Put an issue, epic or milestone in the plan. `at` is a 1-based plan position. */
export const enqueueTask = (target: {
  ws?: string;
  ref: string;
  baseRevision: number;
  before?: string;
  after?: string;
  at?: number;
  note?: string;
} & QueueAnswerReading) => queueWrite("enqueue", target);

export const dequeueTask = (target: { ws?: string; ref: string; baseRevision: number } & QueueAnswerReading) =>
  queueWrite("remove", target);

/**
 * THE ONE ATOMIC REORDER. Drag and every keyboard move in the editor land here — one
 * call, one transaction, one revision bump — so the two input methods cannot drift into
 * two write paths that disagree about what a move is.
 */
export const reorderQueue = (target: { ws?: string; order: readonly string[]; baseRevision: number } & QueueAnswerReading) =>
  queueWrite("reorder", target);

/** Drop every resolved entry. `all` is not a thing here: prune takes the whole plan. */
export const pruneQueue = (target: { ws?: string; baseRevision: number } & QueueAnswerReading) => queueWrite("prune", target);

// ---------- projects (migration 009) ----------

/**
 * Every project, as workspace-labelled rows. With no `ws` in hub mode the server
 * answers for every workspace at once, which is what the rail lists on "all
 * workspaces"; with one, that workspace's projects only.
 */
export const getProjects = (params: { ws?: string } = {}) =>
  request<ProjectRow[]>(`/api/projects${qs(params)}`);

const projectWrite = <T>(route: string, body: Record<string, unknown>) =>
  request<T>(`/api/project/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...body }),
  });

export const createProject = (target: { ws?: string } & ProjectFieldsInput) =>
  projectWrite<ProjectRow>("create", { ...target });

export const updateProject = (target: { ws?: string; ref: string } & ProjectFieldsInput) =>
  projectWrite<ProjectRow>("update", { ...target });

/** Delete the project; every issue filed under it is let go, not deleted. */
export const deleteProject = (target: { ws?: string; ref: string }) =>
  projectWrite<ProjectRemoval>("delete", target);

/**
 * File an issue under a project (`project` is an id or a slug), or take it out
 * (`project: null`). Answers the refreshed `IssueDetail`, as the gate routes do.
 */
export const assignProject = (target: { ws?: string; ref: string; project: string | null }) =>
  projectWrite<IssueDetail>("assign", target);

// ---------- autopilot runs (design/runs.md) ----------

/**
 * The work waiting on a person (`staple attention`). With no `ws` in hub mode, every
 * workspace's rows, each naming its own.
 */
export const getAttention = (params: { ws?: string } = {}, signal?: AbortSignal) =>
  request<AttentionList>(`/api/attention${qs(params)}`, signal ? { signal } : undefined);

export const resolvePickupHold = (body: { ws: string; issueId: string; statusVersion: number; comment: string; actor?: string }) =>
  request<{ ref: string }>("/api/attention/resolve-hold", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Take a dismissible attention row off the list: a ticket made ready by closed cross-workspace blockers, or a stopped run. */
export const dismissAttention = (body: { ws: string; target: string; actor?: string }) =>
  request<{ dismissed: AttentionRow }>("/api/attention/dismiss", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** A person's decision at a stage that waits on one. `allowRound`: sent back at the round cap, with the round that takes. */
export const recordDecision = (body: { ws: string; ref: string; outcome: string; note?: string; allowRound?: boolean; stateVersion: number; actor?: string }) =>
  postJson<unknown>("/api/flow/record", { ...body, person: true });
/** One more round for a ticket at its flow's cap. */
export const allowFlowRound = (body: { ws: string; ref: string; actor?: string }) => postJson<unknown>("/api/flow/allow-round", { ...body, person: true });

/**
 * Settle one sync conflict by keeping this device's value or taking the other device's
 * (`staple cloud resolve <id> --take local|remote`). Never a default: the page asks which.
 */
export const resolveCloudConflict = (body: { ws: string; id: string; take: "local" | "remote"; actor?: string }) =>
  request<unknown>("/api/cloud/conflicts/resolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/**
 * Every live run and the recent ended ones, each the object `staple run status --json`
 * prints plus its workspace. With no `ws` in hub mode, every workspace's.
 */
export const getRuns = (params: { ws?: string; limit?: number; scopeId?: string; summary?: "1" } = {}, signal?: AbortSignal) =>
  request<{ runs: RunEntry[]; groups?: MilestoneRunGroup[]; now: string }>(`/api/runs${qs(params)}`, signal ? { signal } : undefined);

/**
 * One run by id, ended runs past `/api/runs`'s limit included: what a link to a run opens.
 * Without `ws` on a hub the server finds the workspace that holds it; an unknown id is a 404.
 */
export const getRun = (params: { id: string; ws?: string }) => request<RunEntry>(`/api/run${qs(params)}`);

/**
 * The page's run verbs. It watches and stops runs and never starts or continues one: only
 * an agent does that. `actor` is the person using this page (`personActor()`), recorded as
 * who stopped the run; without one the server records "ui".
 */
const runWrite = (route: "stop" | "pause" | "resume", body: { ws?: string; id: string; actor?: string; note?: string }) =>
  request<RunEntry>(`/api/run/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export const controlRunGroup = (body: { ws: string; scopeId: string; ids: string[]; action: "pause" | "resume" | "stop"; actor?: string }) =>
  request<{ ids: string[]; action: string }>("/api/run/group", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export const stopRun = (target: { ws?: string; id: string; actor?: string; note?: string }) => runWrite("stop", target);

/**
 * A milestone group's Pause all and Stop all (DESIGN-SPEC §4.12): every live run working the
 * milestone, in every workspace on this computer, through each run's own pause or stop.
 */
const runGroupWrite = (route: "pause" | "stop", milestoneRepositoryId: string, milestoneIssueId: string, extra: { actor?: string; note?: string } = {}) =>
  request<RunGroupAction>(`/api/runs/group/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ milestoneRepositoryId, milestoneIssueId, ...extra }),
  });
export const pauseRunGroup = (milestoneRepositoryId: string, milestoneIssueId: string, extra?: { actor?: string }) =>
  runGroupWrite("pause", milestoneRepositoryId, milestoneIssueId, extra);
export const stopRunGroup = (milestoneRepositoryId: string, milestoneIssueId: string, extra?: { actor?: string; note?: string }) =>
  runGroupWrite("stop", milestoneRepositoryId, milestoneIssueId, extra);

export const getOverlaps = (ws: string, signal?: AbortSignal) =>
  request<WorkspaceOverlaps>(`/api/overlaps${qs({ ws })}`, { signal });

/**
 * A person's Defer or Proceed on an overlap (`POST /api/overlaps/decide`). `ws` is the workspace
 * of `issueId`, the ticket deferred or let proceed; `other*` is the ticket it overlaps.
 */
export const decideOverlap = (payload: OverlapDecisionInput) =>
  request<{ decision: OverlapDecision }>("/api/overlaps/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
export const pauseRun = (target: { ws?: string; id: string; actor?: string }) => runWrite("pause", target);
export const resumeRun = (target: { ws?: string; id: string; actor?: string }) => runWrite("resume", target);

// ---------- budget collection, capture and bindings (machine-local) ----------

/**
 * True for the refusal of a write made from a page this server does not consider its own
 * origin: on the tailnet, from a phone. Reading works there; writing is refused by design.
 */
export function isCrossOriginRefusal(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.detail?.["reason"] === "cross_origin";
}

const postJson = <T>(path: string, body: unknown) =>
  request<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** `staple budget status --json`: capture, bindings, each source's newest reading, wrapper and watcher, problems. */
export const getBudgetCollection = () => request<CollectionStatus>("/api/budget/collection");

/** What setup or unsetup would change, and a single-use consent ticket bound to that plan. Reads only. */
export const planBudgetCollection = (action: "setup" | "unsetup", options: CollectionSetupOptions = {}) =>
  postJson<CollectionPlanResponse>("/api/budget/collection/plan", { action, ...options });

/** Apply the plan that ticket was minted with. The body carries nothing else: the options are the ticket's. */
export const applyBudgetCollection = (action: "setup" | "unsetup", consent: PlanConsentTicket) =>
  postJson<CollectionOutcome>(`/api/budget/collection/${action}`, { consent: consent.id, digest: consent.digest });

/** One collect run now (`staple budget collect`). */
export const collectBudgetNow = () => postJson<CollectResult>("/api/budget/collection/collect", {});

/** `staple budget live --json`: live polling on or off, and each bound account's last check. A read; it asks nobody. */
export const getBudgetPolling = () => request<PollingStatus>("/api/budget/polling");

/**
 * The Usage page's Refresh: one collection now, the passive scan and, when live polling is on,
 * one check with each bound provider. The one write the server accepts from the tailnet too.
 */
export const refreshBudget = () => postJson<RefreshResult>("/api/budget/collection/refresh", {});

/** `staple budget live on|off`. */
export const setLivePolling = (enabled: boolean) => postJson<BudgetConfigView>("/api/budget/live", { enabled });

/** `staple budget capture on|off`. */
export const setBudgetCapture = (enabled: boolean) => postJson<BudgetConfigView>("/api/budget/capture", { enabled });

/** `staple budget bind`; with `replacing`, an edit that swaps one binding for another in one write. */
export const bindBudgetSource = (input: BindInput) => postJson<BudgetConfigView>("/api/budget/bindings/bind", input);

/** `staple budget unbind`. */
export const unbindBudgetSource = (input: BindingHomeInput) => postJson<BudgetConfigView>("/api/budget/bindings/unbind", input);

// ---------- CLIProxyAPI hubs (machine-local) ----------

/** The configured hubs, each with its pooled accounts' last check. A read; it asks nobody and carries no key. */
export const getProxySources = () => request<ProxySourcesResponse>("/api/budget/proxies");

/** Add a hub or change one. The management key goes in here and never comes back. */
export const saveProxySource = (input: ProxySaveInput) => postJson<ProxySourceStatus>("/api/budget/proxies/save", input);

/** Remove a hub and its saved key. Readings already stored are kept. */
export const deleteProxySource = (id: string) => postJson<{ removed: boolean; sources: ProxySourceStatus[] }>("/api/budget/proxies/delete", { id });

/** Connect and list what the hub pools. Stores nothing. */
export const testProxySource = (input: ProxyTestInput) => postJson<ProxyTestResult>("/api/budget/proxies/test", input);

/** Ask one hub (or every enabled one) for its accounts' limits now. */
export const refreshProxySources = (id?: string) => postJson<ProxyRun>("/api/budget/proxies/refresh", id === undefined ? {} : { id });

// ---------- agent hooks and multi-agent usage (machine-local) ----------

/** Every supported agent's hook on this machine: detected or not, installed or not, and how it is going. */
export const getHooks = () => request<HooksStatusResponse>("/api/hooks");

/** What a hook change would write. Changes nothing; the ticket it returns is the consent `applyHookPlan` spends. */
export const planHookChange = (input: { provider: string; action: HookAction; mode?: HookManagedMode }) =>
  postJson<HookPlanResponse>("/api/hooks/plan", input);

/** Writes exactly the plan the ticket was issued for; refused when the file changed since. */
export const applyHookPlan = (consent: PlanConsentTicket) =>
  postJson<HookApplyResponse>("/api/hooks/apply", { consent: consent.id, digest: consent.digest });

/** One local test delivery through the installed hook. */
export const verifyHook = (provider: string) => postJson<HookVerifyResponse>("/api/hooks/verify", { provider });

/** `GET /api/usage`: agent activity on this machine, live ACP sessions and (when tracked) plan limits. */
export const getUsage = () => request<UsageView>("/api/usage");

// ---------- members and joining ----------
//
// Every POST below except `previewJoin` and `cancelJoin` makes the local server contact
// the sync service, so none is called on mount except where a person's action opened the
// surface (Settings → Members) or automatic sync was already consented to (the toast).

/** Local read for the empty-state card: does the committed manifest name a service to join? */
export const getJoinOffer = (params: { ws: string }) =>
  request<CloudJoinOffer>(`/api/cloud/workspace/join/offer${qs(params)}`);

/** Step one. Local: makes no request, mints a consent ticket for what it shows. */
export const previewJoin = (target: { slug: string; endpoint?: string; label?: string; credentialFile?: boolean }) =>
  postJson<CloudJoinPreviewResponse>("/api/cloud/workspace/join/preview", target);

/** Step two. EGRESSES. Carries the ticket and nothing that could name a service. */
export const startJoin = (target: { slug: string; consent: ConsentTicket }) =>
  postJson<CloudJoinStarted>("/api/cloud/workspace/join/start", {
    slug: target.slug,
    consent: target.consent.id,
    digest: target.consent.digest,
  });

export const pollJoin = (target: { joinId: string }) => postJson<CloudJoinPoll>("/api/cloud/workspace/join/poll", target);

/** Local: forgets the join; the request expires on the service by itself. */
export const cancelJoin = (target: { joinId: string }) =>
  postJson<{ cancelled: boolean; code: string | null; expiresAt: number | null }>("/api/cloud/workspace/join/cancel", target);

/** The list and the pending requests, fresh from the service. Opening Settings → Members calls it. */
export const fetchMembers = (target: { slug: string }) => postJson<CloudMembersResponse>("/api/cloud/workspace/members", target);

/** `background`: the toast asking on its own, which the server allows only with automatic sync on. */
export const fetchJoinRequests = (target: { slug: string; background?: boolean }) =>
  postJson<{ requests: CloudJoinRequest[] }>("/api/cloud/workspace/join-requests", target);

export const approveJoinRequest = (target: { slug: string; code: string } & ({ newMember: string } | { memberId: string })) =>
  postJson<CloudMembersResponse & { approved: { code: string; member: { memberId: string; name: string } | null; newMember: boolean } }>(
    "/api/cloud/workspace/join-requests/approve",
    target,
  );

export const denyJoinRequest = (target: { slug: string; code: string }) =>
  postJson<CloudMembersResponse & { denied: { code: string } }>("/api/cloud/workspace/join-requests/deny", target);

export const renameMember = (target: { slug: string; memberId: string; name: string }) =>
  postJson<CloudMembersResponse>("/api/cloud/workspace/members/rename", target);

export const removeMember = (target: { slug: string; memberId: string; confirm: string }) =>
  postJson<CloudMembersResponse & { removed: { name: string; devicesRevoked: number } }>("/api/cloud/workspace/members/remove", target);

export const revokeMemberDevice = (target: { slug: string; deviceId: string }) =>
  postJson<CloudMembersResponse>("/api/cloud/workspace/members/device/revoke", target);

// ---------- sharing by link ----------

/** Local: builds the link, the command and a ready-to-send message. Sends nothing. */
export const createShareOffer = (target: { slug: string; invitedAs?: string }) =>
  postJson<CloudShareOffer>("/api/cloud/workspace/share", target);

/** Local: which registered workspaces are shared, and with whom. */
export const getSharedWorkspaces = () => request<{ workspaces: CloudSharedWorkspace[] }>("/api/cloud/shared-workspaces");

/** Step one for a link. Local: makes no request and creates nothing. */
export const previewLinkJoin = (target: { link: string; label?: string; credentialFile?: boolean }) =>
  postJson<CloudLinkJoinPreviewResponse>("/api/cloud/join-link/preview", target);

/** Step two. EGRESSES, and only now may a workspace be created for the link. */
export const startLinkJoin = (target: { link: string; consent: ConsentTicket }) =>
  postJson<CloudLinkJoinStarted>("/api/cloud/join-link/start", {
    link: target.link,
    consent: target.consent.id,
    digest: target.consent.digest,
  });

// ---------- the plan layer (design/plan.md) ----------

/** One workspace's plan; with `voided`, its ideas are the voided ones instead of the rest. */
export const getPlan = (params: { ws?: string; voided?: "1" } = {}) => request<PlanData>(`/api/plan${qs(params)}`);

/** Every workspace's plan, a section each. Answered while the unified workflow is on. */
export const getAllWorkspacesPlan = (params: { voided?: "1" } = {}) => request<AllWorkspacesPlanData>(`/api/plan${qs({ scope: "all", ...params })}`);

/** The rail's started features: one workspace's, or with `scope: "all"` every workspace's. Answered while the unified workflow is on. */
export const getStartedFeatures = (params: { ws?: string; scope?: "all" } = {}) =>
  request<StartedFeaturesData>(`/api/plan${qs({ ...params, summary: "started" })}`);

export const getPlanIdea = (params: { ws?: string; ref: string }) => request<IdeaDetailData>(`/api/plan-idea${qs(params)}`);

/** The Plan files tray: the plan files under the workspace root and what each is to the tracker. Reads only. */
export const getPlanFiles = (params: { ws?: string } = {}) => request<PlanFilesData>(`/api/plan-files${qs(params)}`);

/** Import the picked plan files, or ignore or stop ignoring one; the page is the person. */
export const planFilesWrite = (verb: "files-import" | "files-ignore", body: Record<string, unknown>) =>
  request<PlanFilesWriteResult>(`/api/plan/${verb}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...body }),
  });

/**
 * Every plan write: the route's verb and its fields. The page is the person, so the server
 * records each write as the person's from the Plan view. Answers the whole plan, and the
 * idea's detail when the write named one.
 */
export const planWrite = (verb: string, body: Record<string, unknown>) =>
  request<PlanWriteResult & PlanMoveResult>(`/api/plan/${verb}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ actor: "ui", ...body }),
  });

// Shared integration boundary. Authentication and refusal handling stay in request().
export const integrationRead = <T>(command: Record<string, unknown>, ws?: string) =>
  request<T>("/api/integrations/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...command, ws }) });
export const integrationWrite = <T>(command: Record<string, unknown>, ws?: string) =>
  request<T>("/api/integrations/write", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...command, ws }) });
export const integrationConfigure = <T>(command: Record<string, unknown>, ws?: string) =>
  request<T>("/api/integrations/configure", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...command, ws }) });

/**
 * The one authenticated request and the query-string builder, for a feature module that keeps
 * its own routes beside its types (`lib/analytics-api.ts`). Same token header, refusals and
 * auth broadcast as every call in this file.
 */
export { request as apiRequest, qs as queryString };

/** What Settings → Flows offers for a workspace's `flows.*` settings, and who last changed each. */
export const getFlowSettings = (ws: string | undefined, signal?: AbortSignal) =>
  request<import("../../../../core/flow-settings").FlowSettingChoices>(`/api/flow-settings${qs({ ws })}`, signal ? { signal } : undefined);

// ---------- Labs (Settings → Labs) ----------

/**
 * Every experiment on this computer and in one workspace (`ws`), or in every workspace this
 * window serves (`all`). Local; nothing here asks the sync service.
 */
export function getLabs(params: { ws?: string; all?: boolean } = {}): Promise<LabsReport> {
  const query = new URLSearchParams();
  if (params.ws) query.set("ws", params.ws);
  if (params.all) query.set("all", "1");
  const search = query.toString();
  return request<LabsReport>(`/api/labs${search ? `?${search}` : ""}`);
}

/** Turn one experiment on or off, back to its default, or settle its sync conflict. Answers the report as `getLabs` would. */
export function postLabs(write: LabsWrite): Promise<LabsReport> {
  return request<LabsReport>("/api/labs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(write),
  });
}

/**
 * What adding a folder would mean, read from disk without writing (`POST /api/hub/workspaces/inspect`).
 * An actionable verdict carries the consent ticket the add needs.
 */
export const inspectWorkspaceFolder = (path: string) =>
  postJson<{ verdict: WorkspaceVerdictLite; ticket: { id: string; digest: string; expiresAt: string } | null }>(
    "/api/hub/workspaces/inspect",
    { intent: "add", path },
  );

/**
 * Do what an inspect's ticket described, and only that (`POST /api/hub/workspaces/add`). The two
 * switches are the preview's: write `.staple/.gitignore` (on unless switched off) and move a
 * legacy `.tasks` database (only when its box was checked).
 */
export const addInspectedWorkspace = (ticket: { id: string; digest: string }, options: { gitignore?: boolean; migrate?: boolean } = {}) =>
  postJson<WorkspaceAddResult>("/api/hub/workspaces/add", { ticket: ticket.id, digest: ticket.digest, ...options });

/** What the Add workspace dialog asks inspect about: a folder to add, a workspace without one, or a folder to locate a listed one in. */
export type WorkspaceInspectAsk =
  | { intent: "add"; path: string; slug?: string; nested?: boolean }
  | { intent: "add"; global: true; slug: string }
  | { intent: "locate"; path: string; target: string };

/** The whole verdict for one ask (`POST /api/hub/workspaces/inspect`). Writes nothing. */
export const inspectWorkspace = (ask: WorkspaceInspectAsk, init?: { signal?: AbortSignal }) =>
  request<WorkspaceInspectResponse>("/api/hub/workspaces/inspect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ask),
    signal: init?.signal,
  });

/** Point a listed workspace at the folder a locate inspect described (`POST /api/hub/workspaces/locate`). */
export const locateInspectedWorkspace = (ticket: { id: string; digest: string }) =>
  postJson<WorkspaceLocateResult>("/api/hub/workspaces/locate", { ticket: ticket.id, digest: ticket.digest });

/** One folder of the computer that runs Staple, directories only (`POST /api/fs/list`). */
export const listHostFolders = (path: string, options: { showHidden?: boolean; signal?: AbortSignal } = {}) =>
  request<FolderListing & { host: { name: string; remote: boolean } }>("/api/fs/list", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, showHidden: options.showHidden === true }),
    signal: options.signal,
  });

/** Find in a folder: start a search, read it, stop it, and add what it found (`/api/hub/discover…`). */
export const startDiscover = (path: string) => postJson<{ job: DiscoverJobView }>("/api/hub/discover", { path });
export const discoverStatus = (id: string) => postJson<{ job: DiscoverJobView }>("/api/hub/discover/status", { id });
export const cancelDiscover = (id: string) => postJson<{ job: DiscoverJobView }>("/api/hub/discover/cancel", { id });
export const registerDiscovered = (id: string, dirs: readonly string[]) => postJson<DiscoverRegisterResult>("/api/hub/discover/register", { id, dirs });

export type BlockerExplanation = ReturnType<typeof import("../../../../core/explain-blockers.js").explainBlockers>;
export const getBlockerExplanation = (ws: string, ref: string, signal?: AbortSignal) =>
  request<BlockerExplanation>(`/api/explain${qs({ ws, ref })}`, { signal });

export type Connections = ReturnType<typeof import("../../../../core/coordination/connections.js").ticketConnections>;
export const getConnections = (ws: string, ref: string, signal?: AbortSignal) =>
  request<Connections>(`/api/connections${qs({ ws, ref })}`, { signal });

type RelationInput = {
  ws: string; producer: string; consumer: string; actor?: string;
  type: import("../../../../core/coordination/relation-questions.js").RelationChoice;
  checkpoint?: string; replace?: string; expectedProducerId?: string;
  /** Contract and may-affect only: the paths of the source the edge watches. `null` or `[]` clears. */
  scope?: string[] | null;
};
export const saveRelation = (action: "set" | "remove", input: RelationInput) =>
  postJson("/api/relations/" + action, input);
export const setRelation = (input: RelationInput) => saveRelation("set", input);

/** Set or clear the paths an existing contract or may-affect edge watches (`[]` watches the whole source). */
export const setRelationScope = (body: {
  ws?: string; consumer: string; producer: string; scope: string[] | null; type?: "contract" | "may-affect"; actor?: string;
}) => postJson<{ type: "contract" | "may-affect"; scope: string[] | null; changed?: boolean }>("/api/relations/scope", body);
export const checkRelation = (input: RelationInput) =>
  postJson<{ existing: RelationInput["type"] | null }>("/api/relations/check", input);

// ---------- updates (`/api/update*`) ----------

/**
 * Updates of this computer's Staple. Every call is to the server that serves the page; the
 * registry and the sync service are only ever asked by that server. `getUpdateStatus`,
 * `getUpdateProgress`, `getSkillDiff` and `getComputers` read local files and ask nobody.
 * `checkForUpdate` asks the registry once; `refreshComputers`, `saveComputerPolicy` and
 * `triggerComputerUpdate` ask the sync service. Those four run on a press, never on a mount.
 */
const updatePost = <T>(route: string, body: object = {}) => postJson<T>(`/api/update/${route}`, body);

/** Its own request each time (`headers` opts out of sharing one): a read after a write must not join one sent before it. */
export const getUpdateStatus = () => request<UpdateStatus>("/api/update", { headers: {} });
export const getUpdateProgress = () => request<UpdateProgress | null>("/api/update/progress");

/** One request to the registry, whatever the daily check is set to. Null: checks are turned off by the environment. */
export const checkForUpdate = (channel?: UpdateChannel) => updatePost<object | null>("check", channel ? { channel } : {});
/** The answer to "Check for updates?", either way. */
export const answerUpdateChecks = (check: boolean) => updatePost<UpdateConfig>("consent", { check });
export const saveUpdateConfig = (patch: UpdateConfigPatch) => updatePost<UpdateConfig>("config", patch);

/** What an update would do here, and the one-use ticket that starts exactly that. Changes nothing. */
export const previewUpdate = () => updatePost<{ plan: UpdatePlan; ticket: UpdateTicket }>("preview");
export const applyUpdate = (body: UpdateApplyRequest) => updatePost<{ jobId: string; targetVersion: string }>("apply", body);
export const previewRollback = () => updatePost<{ plan: RollbackPlan; ticket: UpdateTicket }>("rollback/preview");
export const applyRollback = (ticket: UpdateTicket) => updatePost<{ jobId: string; targetVersion: string }>("rollback/apply", { ticket });
export const cancelUpdate = () => updatePost<{ cancelled: boolean }>("cancel");
export const pruneVersions = () => updatePost<{ removed: string[]; skippedBusy: string[] }>("prune");

/** Restart onto the runtime already selected. Only a page open on that computer may ask. */
export const restartForUpdate = (target: { targetVersion: string; targetCommit: string | null }) =>
  updatePost<{ restarting: boolean }>("restart", target);

export const skipUpdate = (version: string | null) => updatePost<object>("skip", { version });
export const snoozeUpdate = (hours: number | null) => updatePost<object>("snooze", { hours });
export const dismissUpdateNotice = (choice: { version?: string; clearUpdated?: boolean; clearRollback?: boolean }) =>
  updatePost<object>("dismiss-notice", choice);

export const scanSkills = () => updatePost<SkillDiscovery>("skills/scan");
export const getSkillDiff = (path: string) => request<SkillDiff>(`/api/update/skills/diff${qs({ path })}`);

export const getComputers = () => request<ComputersSnapshot | null>("/api/update/fleet");
export const refreshComputers = () => updatePost<ComputersAnswer>("fleet/refresh");
/** `revision` is the policy the person was looking at (0 when there was none): a newer one refuses the write. */
export const saveComputerPolicy = (policy: ComputerPolicyInput, revision: number) =>
  request<ComputerPolicyAnswer>("/api/update/fleet/policy", {
    method: "PUT",
    headers: { "content-type": "application/json", "if-match": `"${revision}"` },
    body: JSON.stringify(policy),
  });
export const triggerComputerUpdate = (trigger: { action: "all" } | { action: "prioritize"; deviceId: string }) =>
  updatePost<ComputerPolicyAnswer>("fleet/trigger", trigger);
