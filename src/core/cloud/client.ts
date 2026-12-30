/**
 * The HTTP client for `staple-sync`. **The only outbound call site in the tree.**
 *
 * That is a design constraint, not a description. `design/sync.md`, "The network
 * rule": *"Today the runtime contains zero outbound network call sites … The
 * invariant is therefore not a reduction to be achieved — it is a floor to be
 * held, and the assertion is literally zero rather than an allowlist."* Keeping
 * every `fetch` in one file is what makes that floor auditable by reading one
 * import graph instead of grepping the repository, and
 * `test/network-silence.test.ts` is what makes it enforced.
 *
 * Nothing in this module is imported by an ordinary command path. `staple ls` on
 * a connected repository in manual mode must be as silent as `staple ls` on a
 * disconnected one, and the cheapest way to guarantee that is for the code that
 * could speak to not be loaded at all.
 *
 * ## The Worker is the API; `design/sync.md` is the contract
 *
 * Where they disagree the Worker wins, because the Worker is what is deployed.
 * Every such divergence is marked `DIVERGENCE:` below.
 *
 * ## Every request is bounded
 *
 * *"A tracker command never blocks indefinitely on the sync service"*. Every call
 * carries an `AbortSignal` with a timeout, and a timeout surfaces as the
 * client-side `offline` condition rather than as a hang or an unhandled
 * rejection.
 *
 * ## The token is in exactly one place
 *
 * `Authorization: Bearer`. Never a query parameter — the Worker's invocation log
 * message is `<Method> <URL>`, so a token in a query string is logged in
 * plaintext at the other end. Never in a thrown message either: the error
 * mapping below builds its text from the server's `code` and `message` and never
 * touches the credential it was given.
 */
import { StapleError } from "../types.js";
import { endpointUrl, type CloudEndpoint } from "./endpoint.js";
import { cloudCodeOf, cloudError, isCloudErrorCode } from "./errors.js";
import { CLIENT_PROTOCOL, MIN_WORKER_FOLD_VERSION } from "./protocol.js";
import { rememberWorkerStatus } from "./worker-status.js";

export { CLIENT_PROTOCOL };

/** Bounded so an unreachable endpoint degrades to `offline` instead of hanging. */
export const DEFAULT_TIMEOUT_MS = 15_000;

export interface Capabilities {
  protocol: { min: number; max: number };
  readonly foldVersion?: number;
  readonly commit?: string;
  maxBatchSize: number;
  maxOpBytes: number;
  maxPullLimit: number;
  defaultPullLimit: number;
  maxSnapshotPageSize: number;
  /** The stored orphan-end reasons the service's fold settles as subordinate; absent from an older Worker. */
  orphanEndReasons?: string[];
  /**
   * True on a Worker that serves the member and join routes. Absent on an older one,
   * which this build then never asks for a member list or offers a join to.
   */
  members?: boolean;
  fleet?: boolean;
  /**
   * The blob store for attachment bytes (`worker/src/blobs.ts`), and the largest file it takes.
   * Absent on an older Worker, or one deployed without its bucket: this build then sends a
   * file's bytes inside its create, as every build before it did.
   */
  blobs?: { maxBytes: number };
}

/** A blob upload or download carries up to 32 MiB, so it gets longer than a JSON call. */
export const BLOB_TIMEOUT_MS = 120_000;

export interface ConnectResult {
  protocol: number;
  repositoryId: string;
  deviceId: string;
  epoch: number;
  /** The plaintext credential. Returned once, by the server, and never logged. */
  token: string;
  capabilities: Capabilities;
}

export interface RemoteDevice {
  deviceId: string;
  label: string | null;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  self: boolean;
}

/**
 * The error taxonomy — `worker/src/errors.ts` plus the client-side `offline` — lives in
 * `errors.ts`, where code that refuses before a request can reach it without loading
 * this file. A failure from here carries the service's own code as its `StapleError`
 * code (STA-251); there is no nearer-meaning mapping in between.
 */
export { cloudCodeOf, cloudError, isCloudErrorCode, type CloudErrorCode } from "./errors.js";

/**
 * The service refused to write one vocabulary into a repository that holds the other
 * (STA-290, `worker/src/vocabulary.ts`).
 *
 * A hub's repository holds only its registry and a workspace's holds only its data. The
 * Worker records which in `repos.vocabulary`, claimed by the first write, and answers
 * the other vocabulary with `conflict` carrying `repositoryVocabulary` and
 * `requestVocabulary` — `"mixed"` for a restore of a backup captured before the rule
 * existed, which holds both.
 *
 * `conflict` on the wire, deliberately: every released client maps an UNKNOWN code to
 * `unavailable`, which is retryable, so a new code would have made this permanent
 * refusal a retry loop on every installed build. The detail keys are what tell it apart
 * from a lease race, and this is the one place that reads them.
 */
export function vocabularyRefusalMessage(
  origin: string,
  repositoryVocabulary: unknown,
  requestVocabulary: unknown,
): string {
  if (requestVocabulary === "mixed") {
    return (
      `That backup on ${origin} holds both hub registry entries and workspace data. It was ` +
      "captured while this repository was contaminated, before the service kept the two " +
      "apart, and restoring it would write the contamination back, so the service refused. " +
      "Nothing was changed. Restore a backup taken before the contamination or after the " +
      "cleanup (worker/README.md, \"If a registry operation lands in a WORKSPACE's log\")."
    );
  }
  if (requestVocabulary === "hub" && repositoryVocabulary == null) {
    return `That repository on ${origin} is not configured as a hub registry. Nothing was changed.`;
  }
  const holdsWorkspace =
    repositoryVocabulary === "workspace" ||
    (repositoryVocabulary !== "hub" && requestVocabulary === "hub");
  if (holdsWorkspace) {
    return (
      `That repository on ${origin} holds a workspace's data, not a hub registry, so the hub ` +
      "registry cannot be written into it. The hub registry needs its own repository: whoever " +
      "runs the service provisions one for this hub's id (worker/README.md, \"Provisioning a " +
      "HUB\"). Nothing was written, and the workspace's data is untouched."
    );
  }
  return (
    `That repository on ${origin} holds a hub's workspace registry, not a workspace's data, ` +
    "so workspace data cannot be written into it. A workspace needs its own repository: " +
    "whoever runs the service provisions one (worker/README.md, \"Provisioning a " +
    "repository\"). Nothing was written, and the hub registry is untouched."
  );
}

function isVocabularyDetail(value: unknown): boolean {
  return value === "hub" || value === "workspace" || value === "mixed";
}

/**
 * Was this failure the service refusing the other vocabulary, rather than a lease race?
 *
 * Both are `conflict`, the true code. What tells them apart is `requestVocabulary`, which
 * only the vocabulary refusal carries — a lease race names `holder` instead, and a local
 * checkout conflict names neither.
 */
export function isVocabularyRefusal(error: unknown): boolean {
  return (
    error instanceof StapleError &&
    error.code === "conflict" &&
    isVocabularyDetail(error.detail?.requestVocabulary)
  );
}

export interface RequestOptions {
  /** Keep fleet reports and capability probes on their configured origin. */
  redirect?: "error";
  timeoutMs?: number;
  /** Injected in tests. Defaults to the global `fetch`; there is no other one. */
  fetchImpl?: typeof fetch;
  /** The negotiated version for this session, or the hub registry's fixed version. */
  protocol?: number;
  /** Injected in tests: how {@link whileFolding} waits between attempts. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Told each time the service answers that it is still folding the log, with how far it
   * has got and how far it has to go, so a command can say why it is waiting.
   */
  onFolding?: (foldedSeq: number, cutoffSeq: number | null) => void;
}

interface Call extends Omit<RequestOptions, "protocol"> {
  protocol?: number | null;
  endpoint: CloudEndpoint;
  path: string;
  method: string;
  /** The bearer. Present on every call except `capabilities`. */
  token?: string;
  /** Sent as `Staple-Device`, which the Worker checks against the credential. */
  deviceId?: string;
  /** JSON, or raw bytes sent as `application/octet-stream`. */
  body?: unknown;
  expectedRevision?: number;
  /** Answer the response's bytes rather than parsing JSON. */
  binary?: boolean;
}

/**
 * One request, one place errors are built.
 *
 * A transport failure — DNS, refused connection, TLS, timeout — becomes
 * `offline`, which is retryable and which every surface renders as "no
 * connectivity; local work continues" rather than as a broken repository. That
 * distinction matters: `offline` is not a state a human has to act on, and
 * every other error is.
 */
async function request<T>(call: Call): Promise<T> {
  const doFetch = call.fetchImpl ?? globalThis.fetch;
  const url = endpointUrl(call.endpoint, call.path);

  const headers: Record<string, string> = {};
  if (call.protocol !== null) headers["Staple-Protocol"] = String(call.protocol ?? CLIENT_PROTOCOL);
  if (call.expectedRevision !== undefined) headers["If-Match"] = `"${call.expectedRevision}"`;
  if (call.token) headers.Authorization = `Bearer ${call.token}`;
  if (call.deviceId) headers["Staple-Device"] = call.deviceId;

  let payload: string | Uint8Array | undefined;
  if (call.body instanceof Uint8Array) {
    payload = call.body;
    headers["Content-Type"] = "application/octet-stream";
    headers["Content-Length"] = String(payload.byteLength);
  } else if (call.body !== undefined) {
    payload = JSON.stringify(call.body);
    headers["Content-Type"] = "application/json";
    /**
     * The Worker refuses a request with no `Content-Length` outright — it caps
     * the body from the header, before parsing, because the free plan's 10 ms of
     * CPU is not enough to parse a body just to discover it was too big. `fetch`
     * sets the header for a string body, but it is set explicitly here so that
     * the requirement is visible at the call site rather than inherited from an
     * implementation detail of whichever fetch is in scope.
     */
    headers["Content-Length"] = String(Buffer.byteLength(payload, "utf8"));
  }

  let response: Response;
  try {
    response = await doFetch(url, {
      method: call.method,
      redirect: call.redirect,
      headers,
      // A Uint8Array is sent by its own offset and length, so a Buffer over shared memory is fine.
      body: payload as BodyInit | undefined,
      signal: AbortSignal.timeout(call.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown";
    throw cloudError(
      "offline",
      `Could not reach ${call.endpoint.origin} (${reason}). Local work is unaffected; ` +
        `nothing was sent and nothing was changed.`,
      { endpoint: call.endpoint.origin },
    );
  }

  if (response.ok && call.binary) return new Uint8Array(await response.arrayBuffer()) as T;
  const text = await response.text();
  let parsed: unknown = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }

  if (!response.ok) {
    const body = (parsed ?? {}) as Record<string, unknown>;
    // A code this build does not know is transient, which is the rule every released
    // client follows (`worker/README.md`). `offline` counts as unknown here: it is the
    // client's own condition, produced by the catch above, and no response carries it.
    const code =
      isCloudErrorCode(body.code) && body.code !== "offline" ? body.code : "unavailable";
    const message = typeof body.message === "string" ? body.message : `HTTP ${response.status}`;
    const detail: Record<string, unknown> = { status: response.status, endpoint: call.endpoint.origin };
    // The code-specific extras the taxonomy names: the supported protocol range
    // on `protocol_unsupported`, the current epoch on `epoch_changed`.
    //
    // `currentEpoch` is in that list because it is the name the DEPLOYED Worker
    // uses — every `SyncError("epoch_changed", …)` in `worker/src/` carries
    // `currentEpoch`, and none carries `epoch`. Copying only `epoch` meant the
    // recovery path never learned the real number from the service and fell back
    // to `local + 1`, which is right only when exactly one restore happened.
    // *"Where they disagree the Worker wins."* Both names are read so a service
    // that uses either is understood.
    //
    // `entityId`, `holder`, `expiresAt` and `currentFencingToken` are the lease
    // routes' extras. The loser of a race is told WHO won and until when, which
    // is the difference between "pick another task" and "pick another task, and
    // here is who to chase if you think that is wrong". Dropping them would have
    // left a non-retryable conflict with nothing actionable in it.
    // `requiredProtocol` and `entity` are the registry widening's extras (STA-283).
    // A `protocol_unsupported` that carries only `{min, max}` tells a human their
    // client is out of range; carrying the version an operation needed and the entity
    // that needed it tells them WHICH feature the upgrade is for, which is the
    // difference between "upgrade something" and "the hub registry needs protocol 2".
    for (const key of [
      "min",
      "max",
      "requiredProtocol",
      "entity",
      "epoch",
      "currentEpoch",
      "currentRevision",
      "maxBytes",
      "bytes",
      "entityId",
      "holder",
      "expiresAt",
      "currentFencingToken",
      // STA-290's refusal: which vocabulary the repository holds and which was offered.
      "repositoryVocabulary",
      "requestVocabulary",
      // STA-256's refusal: a purge whose typed confirmation was `missing` or a `mismatch`.
      "confirmation",
      // A snapshot refused because the log is too large to fold in one pass — by a Worker from
      // before the fold checkpoint: the client reads the ordered tail instead (`cloud/tail-fold.ts`).
      "maxSnapshotFoldOps",
      // The service still folding its log (`worker/src/fold-store.ts`, `foldBehind`): how far
      // it has got, and the cutoff it is folding towards. `whileFolding` asks again while the
      // first climbs, after `retryAfterMs` — which `Retry-After` cannot say, being in whole
      // seconds, and a second of it per refusal is most of what a backup of a large unfolded log
      // would take.
      "foldedSeq",
      "cutoffSeq",
      "retryAfterMs",
      // A device revoked because its member was removed: who removed it (`cloud status`).
      "removedBy",
      // A join refused because the repository already holds its five pending requests.
      "pendingCap",
    ]) {
      if (body[key] !== undefined) detail[key] = body[key];
    }
    const retryAfter = response.headers.get("retry-after");
    if (retryAfter !== null) detail.retryAfter = retryAfter;
    // The vocabulary refusal gets a sentence a person can act on, naming the remedy on
    // this side — an operator provisions a separate repository — instead of the
    // service's terse one. The service's own text stays in the detail for `--json`.
    if (code === "conflict" && isVocabularyDetail(body.requestVocabulary)) {
      throw cloudError(
        "conflict",
        vocabularyRefusalMessage(
          call.endpoint.origin,
          body.repositoryVocabulary,
          body.requestVocabulary,
        ),
        { ...detail, serverMessage: message },
      );
    }
    // A rolling deployment can change the range between discovery and an authenticated request.
    if (code === "protocol_unsupported") {
      const requested = call.protocol ?? CLIENT_PROTOCOL;
      if (typeof body.max === "number" && body.max >= CLIENT_PROTOCOL && requested < CLIENT_PROTOCOL) {
        throw cloudError(code, "Your sync service upgraded mid-sync; retry sync to renegotiate.",
          { ...detail, staleSession: true, clientProtocol: CLIENT_PROTOCOL, serverMessage: message });
      }
      const clientBehind = (typeof body.min === "number" && body.min > CLIENT_PROTOCOL) ||
        (typeof body.requiredProtocol === "number" && body.requiredProtocol > CLIENT_PROTOCOL);
      const workerBehind = typeof body.max === "number" && body.max < requested;
      if (clientBehind || workerBehind) {
        const remedy = clientBehind ? "Upgrade Staple on this computer to sync." : "Ask the operator to upgrade your sync service first.";
        throw cloudError(code, message.replace(/\.?$/, ".") + " " + remedy, { ...detail, clientProtocol: CLIENT_PROTOCOL, serverMessage: message });
      }
    }
    throw cloudError(code, message, detail);
  }

  if (parsed === undefined) {
    throw cloudError("unavailable", `${call.endpoint.origin} returned a body that is not JSON`, {
      status: response.status,
    });
  }
  return parsed as T;
}

/**
 * `GET /v1/capabilities` — the one unscoped route, and the only one that takes
 * no credential.
 *
 * Called AFTER consent even though it is a read. `staple cloud connect` shows
 * what it is about to talk to and asks before it talks to it, and the network
 * rule counts attempted calls rather than mutations — a capabilities probe run
 * to decorate the preview would resolve DNS for a host the human had not yet
 * agreed to contact.
 */
export async function fetchCapabilities(
  endpoint: CloudEndpoint,
  options: RequestOptions & { home?: string } = {},
): Promise<Capabilities> {
  // Older Workers negotiate even on discovery and interpret an absent header as their minimum.
  const capabilities = await request<Capabilities>({
    ...options, endpoint, path: "/v1/capabilities", method: "GET", protocol: null,
  });
  if (options.home) rememberWorkerStatus(options.home, endpoint.origin, capabilities);
  return capabilities;
}

export function sessionProtocol(capabilities: Capabilities): number {
  const { min, max } = capabilities.protocol;
  if (CLIENT_PROTOCOL < min) {
    throw cloudError("protocol_unsupported",
      `Your sync service requires protocol ${min} or later. Upgrade Staple on this computer to sync.`,
      { min, max, clientProtocol: CLIENT_PROTOCOL });
  }
  // Protocol 6 Workers already folded milestone context before advertising foldVersion.
  const foldVersion = capabilities.foldVersion ?? 0;
  if (max < CLIENT_PROTOCOL && foldVersion < MIN_WORKER_FOLD_VERSION) {
    throw cloudError("protocol_unsupported",
      "Your sync service uses older rules to reconstruct your workspace. Ask the operator to upgrade your sync service first.",
      { min, max, requiredFoldVersion: MIN_WORKER_FOLD_VERSION, foldVersion, clientProtocol: CLIENT_PROTOCOL });
  }
  return Math.min(CLIENT_PROTOCOL, max);
}

/**
 * `POST /v1/repos/{repoId}/connect` — bind this device and mint its credential.
 *
 * DIVERGENCE from `design/sync.md`: the contract defines no provisioning route and
 * no account model, so the Worker did not invent one. The bearer presented here
 * is an **enrollment credential** — either an existing non-revoked device token
 * for this repository (how a second machine is added by a first) or the
 * repository's enrollment secret (how the first machine is added). The
 * repository itself is created out of band; see `worker/README.md`. An unknown
 * `repoId` fails closed as `forbidden` and is never auto-created, because an
 * unknown id is far more likely to be a copied manifest than a new repository.
 *
 * The returned `token` is the plaintext credential. It exists in this process,
 * is handed to the credential store, and is never logged, never returned in
 * `--json`, and never put in an error.
 */
export function connectDevice(
  endpoint: CloudEndpoint,
  args: { repositoryId: string; enrollmentSecret: string; deviceId: string; label: string | null },
  options: RequestOptions = {},
): Promise<ConnectResult> {
  return request<ConnectResult>({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/connect`,
    method: "POST",
    token: args.enrollmentSecret,
    body: { deviceId: args.deviceId, label: args.label },
  });
}

/** `GET /v1/repos/{repoId}/devices`. */
export async function listRemoteDevices(
  endpoint: CloudEndpoint,
  args: { repositoryId: string; token: string; deviceId: string },
  options: RequestOptions = {},
): Promise<RemoteDevice[]> {
  const body = await request<{ devices: RemoteDevice[] }>({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/devices`,
    method: "GET",
    token: args.token,
    deviceId: args.deviceId,
  });
  return body.devices;
}

/**
 * `DELETE /v1/repos/{repoId}/devices/{deviceId}` — revoke one device.
 *
 * Takes effect on the revoked device's very NEXT request, because the Worker
 * checks membership on every request rather than at connection time, and D1 is
 * strongly consistent. No other device is disturbed: the statement is scoped to
 * one `(repo_id, device_id)` row.
 */
export function revokeRemoteDevice(
  endpoint: CloudEndpoint,
  args: { repositoryId: string; token: string; deviceId: string; targetDeviceId: string },
  options: RequestOptions = {},
): Promise<{ deviceId: string; revoked: boolean }> {
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/devices/${encodeURIComponent(args.targetDeviceId)}`,
    method: "DELETE",
    token: args.token,
    deviceId: args.deviceId,
  });
}

/** What every repository-scoped sync call needs. The token is never logged. */
export interface RepoCall {
  repositoryId: string;
  token: string;
  deviceId: string;
}

/** Only the hub device credential can identify the reporting computer. */
export function fleetRequest(
  endpoint: CloudEndpoint,
  args: RepoCall,
  action: { method: "GET"; route: "" } | { method: "DELETE"; route: "/devices/self" }
    | { method: "PUT"; route: "/devices/self"; body: unknown }
    | { method: "PUT"; route: "/policy"; body: unknown; expectedRevision: number },
  options: RequestOptions = {},
): Promise<unknown> {
  return request({
    ...options, ...action, endpoint, token: args.token, deviceId: args.deviceId,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/fleet${action.route}`,
  });
}

/**
 * `POST /v1/repos/{repoId}/ops` — push a batch.
 *
 * The batch is atomic server-side: it is validated whole before any statement is
 * prepared, and it rolls back whole on any failure. So a rejection here means
 * NOTHING was written, and the identical batch may be retried unchanged — which
 * is the property the deterministic `opId` exists to make useful.
 *
 * `epoch` fences the push, and is sent only when this device actually knows one.
 *
 * The field is optional in the protocol, and that optionality is load-bearing
 * rather than decorative. A device that has never synchronized has no epoch — its
 * `sync_state.epoch` is the migration's default of zero, which is not an epoch,
 * it is the absence of one. Sending zero would fence every first push against a
 * value the server has never used and turn first-device upload into a permanent
 * `epoch_changed`. So `null` means "I do not know yet, do not fence me", and the
 * server's own in-batch epoch guard still makes the write race-free.
 */
export function pushOperations(
  endpoint: CloudEndpoint,
  args: RepoCall & { epoch: number | null; ops: readonly unknown[] },
  options: RequestOptions = {},
): Promise<unknown> {
  const body: Record<string, unknown> = {
    // The same number the header carries. `validateEnvelope` requires every
    // envelope's `protocol` to equal the request header's, so a push that overrode
    // one and not the other would be refused as a disagreement.
    protocol: options.protocol ?? CLIENT_PROTOCOL,
    deviceId: args.deviceId,
    ops: args.ops,
  };
  if (args.epoch !== null) body.epoch = args.epoch;
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/ops`,
    method: "POST",
    token: args.token,
    deviceId: args.deviceId,
    body,
  });
}

/**
 * `PUT /v1/repos/{repoId}/blobs/{sha256}` — store one attachment's bytes before its create is
 * pushed. The service checks them against the hash; the same bytes again are harmless.
 */
export async function putBlob(
  endpoint: CloudEndpoint,
  args: RepoCall & { sha256: string; bytes: Uint8Array },
  options: RequestOptions = {},
): Promise<void> {
  await request({
    ...options,
    timeoutMs: options.timeoutMs ?? BLOB_TIMEOUT_MS,
    endpoint,
    path: repoPath(args.repositoryId, `/blobs/${args.sha256}`),
    method: "PUT",
    token: args.token,
    deviceId: args.deviceId,
    body: args.bytes,
  });
}

/** `GET /v1/repos/{repoId}/blobs/{sha256}` — one attachment's bytes, or `not_found`. */
export function getBlob(
  endpoint: CloudEndpoint,
  args: RepoCall & { sha256: string },
  options: RequestOptions = {},
): Promise<Uint8Array> {
  return request<Uint8Array>({
    ...options,
    timeoutMs: options.timeoutMs ?? BLOB_TIMEOUT_MS,
    endpoint,
    path: repoPath(args.repositoryId, `/blobs/${args.sha256}`),
    method: "GET",
    token: args.token,
    deviceId: args.deviceId,
    binary: true,
  });
}

/**
 * `GET /v1/repos/{repoId}/ops?cursor=&limit=` — pull one page.
 *
 * The cursor is passed through as bytes. It is `encodeURIComponent`'d because it
 * is going in a query string and nothing else — no inspection, no validation, no
 * assumption about its alphabet. A client that parsed a cursor to check it would
 * be building exactly the coupling the opacity rule exists to prevent.
 */
export function pullOperations(
  endpoint: CloudEndpoint,
  args: RepoCall & { cursor: string | null; limit: number },
  options: RequestOptions = {},
): Promise<unknown> {
  const query = new URLSearchParams();
  if (args.cursor !== null) query.set("cursor", args.cursor);
  query.set("limit", String(args.limit));
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/ops?${query.toString()}`,
    method: "GET",
    token: args.token,
    deviceId: args.deviceId,
  });
}

/**
 * `GET /v1/repos/{repoId}/snapshot?cursor=&limit=` — one page of a bootstrap.
 *
 * Without a cursor the server pins a fresh cutoff at its current watermark and
 * returns the pull cursor for the tail beyond it. With one, it re-folds to the
 * SAME cutoff the cursor carries, which is what makes a multi-page bootstrap a
 * consistent view rather than a series of unrelated ones.
 */
/**
 * How long one snapshot page waits on a service that is still folding before the caller gives up
 * on it: five answers, or five seconds, whichever comes first.
 *
 * A device joining a repository must not wait on the fold of a log it can read itself. Every
 * refusal has moved the fold on, so waiting does finish — but a log written faster than requests
 * fold it leaves the checkpoint a long way behind, and measured on workerd a fresh device joining
 * a 100,000-operation repository waited twenty minutes that way. Past this bound the caller reads
 * the ordered tail and folds it itself instead (`sync.ts`, `tail-fold.ts`), which needs no fold on
 * the service at all. A backup and a restore have no such alternative and keep asking while the
 * fold climbs; only a snapshot page has somewhere else to go.
 */
export const SNAPSHOT_FOLD_PATIENCE = { answers: 5, ms: 5_000 } as const;

export function fetchSnapshotPage(
  endpoint: CloudEndpoint,
  args: RepoCall & { cursor: string | null; limit: number },
  options: RequestOptions = {},
): Promise<unknown> {
  const query = new URLSearchParams();
  if (args.cursor !== null) query.set("cursor", args.cursor);
  query.set("limit", String(args.limit));
  // A page pinned at a cutoff the service's fold has not reached — a bootstrap resumed from a
  // cursor an older Worker handed out — is folded towards it a request at a time.
  return whileFolding(
    () =>
      request({
        ...options,
        endpoint,
        path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/snapshot?${query.toString()}`,
        method: "GET",
        token: args.token,
        deviceId: args.deviceId,
      }),
    options,
    SNAPSHOT_FOLD_PATIENCE,
  );
}

/**
 * Ask again while the service answers that it is still folding the log, for as long as each
 * answer shows it got further — and, given a `patience`, no longer than that.
 *
 * The Worker keeps its fold of the log in D1 and moves it on in bounded steps, a request's
 * budget at a time (`worker/src/fold-store.ts`). A backup, a restore and a snapshot page
 * need it to have reached a cutoff; when it has not, the request folds its budget and answers
 * `unavailable` with `foldedSeq`, how far the fold has got, and `Retry-After`. That is
 * straight after the Worker is deployed onto a large log, before devices have synced it along:
 * a 100,000-operation log is two hundred such answers on the free plan. So this asks again —
 * after the wait the service asked for, never more than five seconds — and stops the moment
 * an answer is anything else, or is a refusal that did not move `foldedSeq` on, which is a
 * fold that is stuck and not one that is working.
 */
export async function whileFolding<T>(
  send: () => Promise<T>,
  options: RequestOptions,
  patience?: { answers: number; ms: number },
): Promise<T> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = Date.now();
  let answers = 0;
  let reached = -1;
  for (;;) {
    try {
      return await send();
    } catch (error) {
      const detail = (error as { detail?: Record<string, unknown> } | null)?.detail;
      const folded = detail?.foldedSeq;
      if (cloudCodeOf(error) !== "unavailable" || typeof folded !== "number" || folded <= reached) throw error;
      reached = folded;
      answers += 1;
      options.onFolding?.(folded, typeof detail?.cutoffSeq === "number" ? detail.cutoffSeq : null);
      // Out of patience: the refusal is handed back with how far the fold got, and the caller
      // decides what to do instead of waiting (`SNAPSHOT_FOLD_PATIENCE`).
      if (patience !== undefined && (answers >= patience.answers || Date.now() - started >= patience.ms)) throw error;
      await sleep(foldingWait(detail));
    }
  }
}

/**
 * How long to wait before asking again: the milliseconds the service named (`retryAfterMs`,
 * `worker/src/fold-store.ts`), else its `Retry-After` seconds, else a second. Clamped to five
 * seconds either way, as every other wait this client takes from a service is.
 */
function foldingWait(detail: Record<string, unknown> | undefined): number {
  const ms = Number(detail?.retryAfterMs);
  if (Number.isFinite(ms) && ms > 0) return Math.min(ms, 5_000);
  const seconds = Number(detail?.retryAfter);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 5) * 1000 : 1000;
}

/**
 * One lease, as the Worker returns it.
 *
 * Every time here is absolute SERVER time in epoch milliseconds. A client asks
 * for a `ttlSeconds` and gets told an `expiresAt`; it never proposes one, and it
 * never derives one. *"Client clocks have no authority over expiry."*
 */
export interface RemoteLease {
  readonly entityId: string;
  readonly fencingToken: number;
  readonly holder: string;
  readonly deviceId: string;
  readonly acquiredAt: number;
  readonly renewedAt: number;
  readonly expiresAt: number;
}

/**
 * `POST /v1/repos/{repoId}/leases` — take the lease on one entity.
 *
 * A `conflict` here is the losing side of a race and is NOT retryable: the
 * server is telling this device that somebody else legitimately holds the lease,
 * and asking again is a spin against a fact. `RETRYABLE_ERROR_CODES` in
 * `core/types.ts` already omits it; this comment exists so nobody adds it.
 *
 * `ttlSeconds` is omitted rather than defaulted client-side when the caller has
 * no opinion, so the service's default is the one that applies. A client that
 * mirrored the default would have to be redeployed to follow a change in it.
 */
export function acquireRemoteLease(
  endpoint: CloudEndpoint,
  args: RepoCall & { entityId: string; holder: string; ttlSeconds?: number },
  options: RequestOptions = {},
): Promise<{ protocol: number; lease: RemoteLease }> {
  const body: Record<string, unknown> = { entityId: args.entityId, holder: args.holder };
  if (args.ttlSeconds !== undefined) body.ttlSeconds = args.ttlSeconds;
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/leases`,
    method: "POST",
    token: args.token,
    deviceId: args.deviceId,
    body,
  });
}

/**
 * `POST /v1/repos/{repoId}/leases/{entityId}/renew` — the heartbeat.
 *
 * The fencing token is the whole request. One server-side predicate covers every
 * way a renewal can be illegitimate — wrong token because it was superseded,
 * wrong device because it is somebody else's lease, or already expired — so this
 * client does not pre-check any of them. Pre-checking would mean deciding
 * locally what only the server can know, and getting it wrong in the direction
 * that matters.
 */
export function renewRemoteLease(
  endpoint: CloudEndpoint,
  args: RepoCall & { entityId: string; fencingToken: number; ttlSeconds?: number },
  options: RequestOptions = {},
): Promise<{ protocol: number; lease: RemoteLease }> {
  const body: Record<string, unknown> = { fencingToken: args.fencingToken };
  if (args.ttlSeconds !== undefined) body.ttlSeconds = args.ttlSeconds;
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/leases/${encodeURIComponent(args.entityId)}/renew`,
    method: "POST",
    token: args.token,
    deviceId: args.deviceId,
    body,
  });
}

/**
 * `DELETE /v1/repos/{repoId}/leases/{entityId}` — release, presenting the token.
 *
 * A DELETE with a body, because that is what the deployed Worker reads, and
 * *"where they disagree the Worker wins"*. The body-size cap the service applies
 * to POST/PUT/PATCH does not apply here, but `Content-Length` is still set by
 * `request` for every body, so nothing about this call is special-cased.
 */
export function releaseRemoteLease(
  endpoint: CloudEndpoint,
  args: RepoCall & { entityId: string; fencingToken: number },
  options: RequestOptions = {},
): Promise<{ protocol: number; released: boolean; entityId: string }> {
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/leases/${encodeURIComponent(args.entityId)}`,
    method: "DELETE",
    token: args.token,
    deviceId: args.deviceId,
    body: { fencingToken: args.fencingToken },
  });
}

/**
 * `DELETE /v1/repos/{repoId}` with `{ "confirm": <typed> }` — destroy the
 * repository's remote state.
 *
 * `worker/src/backups.ts`, `purgeRepository`, deletes the operation log, the
 * leases, the backups, the restore audit rows, the repository row and finally the
 * device credentials, in that order — and only when `confirm` is exactly the
 * repository id the credential belongs to (STA-256). `confirm` is what the human
 * typed at `staple cloud purge --confirm`, passed through rather than re-derived
 * from the connection, so the service checks the person's confirmation and not
 * a copy this build made of it.
 *
 * A JSON body on a DELETE, the same way {@link releaseRemoteLease} sends its
 * fencing token and the same `confirm` spelling restore uses. The shape and the
 * two refusals are pinned in `worker/test/purge-fixture.ts`.
 *
 * A Worker from before the route answers `not_found`, which `performPurge`
 * reports as `unsupported`. A Worker from before STA-256 ignores the body and
 * purges, which is what the person confirmed.
 */
export function purgeRemoteRepository(
  endpoint: CloudEndpoint,
  args: { repositoryId: string; token: string; deviceId: string; confirm: string },
  options: RequestOptions = {},
): Promise<{ purged: boolean }> {
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}`,
    method: "DELETE",
    token: args.token,
    deviceId: args.deviceId,
    body: { confirm: args.confirm },
  });
}

// ------------------------------------------------------------------- backups
//
// Backup is a THIRD consent and none of these calls is reachable until it has
// been given. Not one of them takes a cursor, returns a cursor, or reads one —
// which is the wire-level shape of "creating, retaining or deleting a backup
// does not change convergence state".

export interface RemoteBackup {
  backupId: string;
  epoch: number;
  cutoffSeq: number;
  entityCount: number;
  opCount: number;
  schemaVersion: number;
  protocol: number;
  /** `manual` for one a human took; `pre-restore` for the undo a restore takes. */
  kind: string;
  createdAt: number;
  createdByDevice: string;
}

/** `PUT /v1/repos/{repoId}/backup` — the server-side half of the third consent. */
export function setRemoteBackupConsent(
  endpoint: CloudEndpoint,
  args: RepoCall & { enabled: boolean },
  options: RequestOptions = {},
): Promise<{ backupEnabled: boolean }> {
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/backup`,
    method: "PUT",
    token: args.token,
    deviceId: args.deviceId,
    body: { enabled: args.enabled },
  });
}

/**
 * `POST /v1/repos/{repoId}/backups` — take a point-in-time fold. Waits while the service is
 * still folding the log up to now ({@link whileFolding}).
 */
export function createRemoteBackup(
  endpoint: CloudEndpoint,
  args: RepoCall & { label: string | null },
  options: RequestOptions = {},
): Promise<{ backup: RemoteBackup }> {
  return whileFolding(
    () =>
      request({
        ...options,
        endpoint,
        path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/backups`,
        method: "POST",
        token: args.token,
        deviceId: args.deviceId,
        body: { label: args.label },
      }),
    options,
  );
}

/** `GET /v1/repos/{repoId}/backups` — metadata only; never the folded contents. */
export function listRemoteBackups(
  endpoint: CloudEndpoint,
  args: RepoCall,
  options: RequestOptions = {},
): Promise<{ epoch: number; backups: RemoteBackup[] }> {
  return request({
    ...options,
    endpoint,
    path: `/v1/repos/${encodeURIComponent(args.repositoryId)}/backups`,
    method: "GET",
    token: args.token,
    deviceId: args.deviceId,
  });
}

/** `DELETE /v1/repos/{repoId}/backups/{backupId}` — retention, one row at a time. */
export function deleteRemoteBackup(
  endpoint: CloudEndpoint,
  args: RepoCall & { backupId: string },
  options: RequestOptions = {},
): Promise<{ deleted: boolean }> {
  return request({
    ...options,
    endpoint,
    path:
      `/v1/repos/${encodeURIComponent(args.repositoryId)}` +
      `/backups/${encodeURIComponent(args.backupId)}`,
    method: "DELETE",
    token: args.token,
    deviceId: args.deviceId,
  });
}

/** One turn of the resumable restore. */
export interface RestoreProgress {
  restoreId: string;
  status: string;
  done: boolean;
  fromEpoch?: number;
  toEpoch?: number;
  epoch?: number;
  entityCount: number;
  staged: number;
  preRestoreBackupId?: string;
}

/**
 * `POST /v1/repos/{repoId}/backups/{backupId}/restore` — one turn.
 *
 * Resumable by design, and called in a loop until `done`. The first turn omits
 * `restoreId` and the server allocates one; every later turn passes the one it
 * was given back. `confirm` carries the repository id on EVERY turn, so a loop
 * that somehow escaped its command still cannot advance a restore against a
 * repository it was not told the id of.
 *
 * Why a loop rather than one call: a request on the free plan has 10 ms of CPU and
 * 50 D1 queries, and a restore writes an operation per entity, so a single-shot restore
 * would work on a demonstration repository and fail permanently on a real one. The
 * Worker stages a bounded chunk a turn.
 */
export function advanceRemoteRestore(
  endpoint: CloudEndpoint,
  args: RepoCall & { backupId: string; restoreId: string | null; actor: string | null },
  options: RequestOptions = {},
): Promise<RestoreProgress> {
  const body: Record<string, unknown> = { confirm: args.repositoryId };
  if (args.restoreId !== null) body.restoreId = args.restoreId;
  if (args.actor !== null) body.actor = args.actor;
  // The first turn refuses, changing nothing, until the service has folded both the backup's
  // cutoff and the log's head (the undo); it is asked again while that is moving.
  return whileFolding(
    () =>
      request({
        ...options,
        endpoint,
        path:
          `/v1/repos/${encodeURIComponent(args.repositoryId)}` +
          `/backups/${encodeURIComponent(args.backupId)}/restore`,
        method: "POST",
        token: args.token,
        deviceId: args.deviceId,
        body,
      }),
    options,
  );
}

// ------------------------------------------------------------ members and joining

/**
 * The join and member routes, which belong to the members wire contract.
 *
 * Two of them come before any credential exists. `POST /join-requests` authenticates
 * nothing, the same way `/connect` does. `GET /join-requests/{id}` is authorized by the
 * joiner's request secret as the bearer, and the Worker keeps only that secret's SHA-256.
 * Every other route here is member auth: the device token, plus `Staple-Device`.
 *
 * Timestamps come back as epoch milliseconds. A Worker that sent ISO strings is read the
 * same way, by {@link toMillis}, so this side does not depend on which of the two it sends.
 */
function toMillis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function repoPath(repositoryId: string, tail: string): string {
  return `/v1/repos/${encodeURIComponent(repositoryId)}${tail}`;
}

export interface CreatedJoinRequest {
  requestId: string;
  /** The `XXXX-XXXX` code a person reads out. It names the request and grants nothing. */
  code: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

/** `POST /v1/repos/{repoId}/join-requests`. Pre-credential, and rate limited per client IP. */
export async function createJoinRequest(
  endpoint: CloudEndpoint,
  args: {
    repositoryId: string;
    deviceId: string;
    label: string;
    requestSecretSha256: string;
    /** From a share link's `as`. Sent only when there is one, so older services see no new key. */
    invitedAs?: string | null;
  },
  options: RequestOptions = {},
): Promise<CreatedJoinRequest> {
  const body = await request<Record<string, unknown>>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, "/join-requests"),
    method: "POST",
    body: {
      deviceId: args.deviceId,
      label: args.label,
      requestSecretSha256: args.requestSecretSha256,
      ...(args.invitedAs ? { invitedAs: args.invitedAs } : {}),
    },
  });
  const expiresAt = toMillis(body.expiresAt);
  if (typeof body.requestId !== "string" || typeof body.code !== "string" || expiresAt === null) {
    throw cloudError("unavailable", `${endpoint.origin} answered the join request without a request id, code or expiry`);
  }
  return { requestId: body.requestId, code: body.code, expiresAt };
}

export type JoinRequestStatus = "pending" | "approved" | "denied" | "expired" | "collected";

export interface JoinRequestState {
  status: JoinRequestStatus;
  expiresAt: number | null;
  /** Present exactly once: on the first read after approval. Never logged. */
  token?: string;
  deviceId?: string;
  member?: { memberId: string; name: string };
  protocol?: number;
}

const JOIN_STATUSES: readonly JoinRequestStatus[] = ["pending", "approved", "denied", "expired", "collected"];

/**
 * `GET /v1/repos/{repoId}/join-requests/{requestId}`, with the request secret as the bearer.
 *
 * No `Staple-Device` header. The device is not registered yet, and the request secret is
 * the only thing this call proves.
 */
export async function readJoinRequest(
  endpoint: CloudEndpoint,
  args: { repositoryId: string; requestId: string; requestSecret: string },
  options: RequestOptions = {},
): Promise<JoinRequestState> {
  const body = await request<Record<string, unknown>>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, `/join-requests/${encodeURIComponent(args.requestId)}`),
    method: "GET",
    token: args.requestSecret,
  });
  const status = body.status;
  if (typeof status !== "string" || !(JOIN_STATUSES as readonly string[]).includes(status)) {
    throw cloudError("unavailable", `${endpoint.origin} answered the join request with an unknown status`);
  }
  const state: JoinRequestState = { status: status as JoinRequestStatus, expiresAt: toMillis(body.expiresAt) };
  if (typeof body.token === "string" && body.token.length > 0) state.token = body.token;
  if (typeof body.deviceId === "string") state.deviceId = body.deviceId;
  const member = body.member as Record<string, unknown> | undefined;
  if (member && typeof member.memberId === "string" && typeof member.name === "string") {
    state.member = { memberId: member.memberId, name: member.name };
  }
  if (typeof body.protocol === "number") state.protocol = body.protocol;
  return state;
}

export interface PendingJoinRequest {
  requestId: string;
  code: string;
  label: string | null;
  /** The name the share link meant for this joiner, or null. A hint for the approver. */
  invitedAs: string | null;
  /** Epoch milliseconds. */
  createdAt: number | null;
  expiresAt: number | null;
}

/** `GET /v1/repos/{repoId}/join-requests`: pending, unexpired requests. Member auth. */
export async function listJoinRequests(
  endpoint: CloudEndpoint,
  args: RepoCall,
  options: RequestOptions = {},
): Promise<PendingJoinRequest[]> {
  const body = await request<unknown>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, "/join-requests"),
    method: "GET",
    token: args.token,
    deviceId: args.deviceId,
  });
  // The contract writes the body as a bare array. A Worker that wraps it as `{requests}`,
  // like every other list route does, is read the same way.
  const rows = Array.isArray(body)
    ? body
    : Array.isArray((body as { requests?: unknown } | null)?.requests)
      ? (body as { requests: unknown[] }).requests
      : null;
  if (rows === null) throw cloudError("unavailable", `${endpoint.origin} answered the request list with no list`);
  return rows.flatMap((row) => {
    const r = row as Record<string, unknown>;
    if (typeof r.requestId !== "string" || typeof r.code !== "string") return [];
    return [
      {
        requestId: r.requestId,
        code: r.code,
        label: typeof r.label === "string" ? r.label : null,
        invitedAs: typeof r.invitedAs === "string" && r.invitedAs.length > 0 ? r.invitedAs : null,
        createdAt: toMillis(r.createdAt),
        expiresAt: toMillis(r.expiresAt),
      },
    ];
  });
}

/** Who an approval admits the device as: a new person (owner only), or an existing member. */
export type ApproveTarget = { newMember: { name: string } } | { memberId: string };

/** `POST /v1/repos/{repoId}/join-requests/{code}/approve`. Member auth; the Worker enforces who may. */
export async function approveJoinRequest(
  endpoint: CloudEndpoint,
  args: RepoCall & { code: string; target: ApproveTarget },
  options: RequestOptions = {},
): Promise<{ requestId: string; member: { memberId: string; name: string } | null }> {
  const body = await request<Record<string, unknown>>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, `/join-requests/${encodeURIComponent(args.code)}/approve`),
    method: "POST",
    token: args.token,
    deviceId: args.deviceId,
    body: args.target,
  });
  const member = body.member as Record<string, unknown> | undefined;
  return {
    requestId: typeof body.requestId === "string" ? body.requestId : "",
    member:
      member && typeof member.memberId === "string" && typeof member.name === "string"
        ? { memberId: member.memberId, name: member.name }
        : null,
  };
}

/** `POST /v1/repos/{repoId}/join-requests/{code}/deny`. Member auth. */
export async function denyJoinRequest(
  endpoint: CloudEndpoint,
  args: RepoCall & { code: string },
  options: RequestOptions = {},
): Promise<{ requestId: string }> {
  const body = await request<Record<string, unknown>>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, `/join-requests/${encodeURIComponent(args.code)}/deny`),
    method: "POST",
    token: args.token,
    deviceId: args.deviceId,
    // An empty JSON body rather than none: the Worker caps bodies from `Content-Length`.
    body: {},
  });
  return { requestId: typeof body.requestId === "string" ? body.requestId : "" };
}

export interface RemoteMemberDevice {
  deviceId: string;
  label: string | null;
  lastSeenAt: number | null;
  revoked: boolean;
}

export interface RemoteMember {
  memberId: string;
  name: string;
  isOwner: boolean;
  removed: boolean;
  devices: RemoteMemberDevice[];
}

/** `GET /members`: exactly `MembersCache` minus `version`, `repositoryId` and `fetchedAt`. */
export interface RemoteMembers {
  self: { memberId: string; deviceId: string };
  members: RemoteMember[];
}

/** `GET /v1/repos/{repoId}/members`. Member auth. */
export async function fetchRemoteMembers(
  endpoint: CloudEndpoint,
  args: RepoCall,
  options: RequestOptions = {},
): Promise<RemoteMembers> {
  const body = await request<Record<string, unknown>>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, "/members"),
    method: "GET",
    token: args.token,
    deviceId: args.deviceId,
  });
  const self = body.self as Record<string, unknown> | undefined;
  if (!self || typeof self.memberId !== "string" || typeof self.deviceId !== "string" || !Array.isArray(body.members)) {
    throw cloudError("unavailable", `${endpoint.origin} answered the member list in a shape this build does not read`);
  }
  const members = (body.members as unknown[]).flatMap((row): RemoteMember[] => {
    const m = row as Record<string, unknown>;
    if (typeof m.memberId !== "string" || typeof m.name !== "string" || m.name.length === 0) return [];
    const devices = Array.isArray(m.devices) ? (m.devices as unknown[]) : [];
    return [
      {
        memberId: m.memberId,
        name: m.name,
        isOwner: m.isOwner === true,
        removed: m.removed === true,
        devices: devices.flatMap((d): RemoteMemberDevice[] => {
          const r = d as Record<string, unknown>;
          if (typeof r.deviceId !== "string") return [];
          return [
            {
              deviceId: r.deviceId,
              label: typeof r.label === "string" ? r.label : null,
              lastSeenAt: toMillis(r.lastSeenAt),
              revoked: r.revoked === true,
            },
          ];
        }),
      },
    ];
  });
  return { self: { memberId: self.memberId, deviceId: self.deviceId }, members };
}

/** `PATCH /v1/repos/{repoId}/members/{memberId}`. Self, or the owner. Names are unique per repository. */
export async function renameRemoteMember(
  endpoint: CloudEndpoint,
  args: RepoCall & { memberId: string; name: string },
  options: RequestOptions = {},
): Promise<void> {
  await request<unknown>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, `/members/${encodeURIComponent(args.memberId)}`),
    method: "PATCH",
    token: args.token,
    deviceId: args.deviceId,
    body: { name: args.name },
  });
}

/**
 * `DELETE /v1/repos/{repoId}/members/{memberId}`. Owner only, and never the owner themself.
 * Revokes every device of that member; the member stays listed as removed.
 */
export async function removeRemoteMember(
  endpoint: CloudEndpoint,
  args: RepoCall & { memberId: string },
  options: RequestOptions = {},
): Promise<void> {
  await request<unknown>({
    ...options,
    endpoint,
    path: repoPath(args.repositoryId, `/members/${encodeURIComponent(args.memberId)}`),
    method: "DELETE",
    token: args.token,
    deviceId: args.deviceId,
  });
}
