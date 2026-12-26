/**
 * staple-sync-dev — the repository-scoped operation log.
 *
 * One versioned prefix, `/v1`. Every repository-scoped route carries the `repoId` in
 * the path so that authorization is decided BEFORE the body is parsed, and every such
 * request carries `Authorization: Bearer <token>`, `Staple-Protocol: <n>` and
 * `Staple-Device: <deviceId>`.
 *
 * The order of the checks in `handle` is the security design, not an accident:
 *
 *   TLS -> discovery -> protocol -> route -> body size -> authenticate -> repo scope -> rate limit
 *          -> parse -> act
 *
 * Every step is cheaper than the one after it and refuses without touching anything
 * the next step would have touched. In particular the protocol check runs before any
 * statement is prepared, which is what "refused before any write" means: an
 * unsupported client leaves no partial batch and no half-applied page.
 */

import { type Session, authenticate, assertRepoScope } from "./auth.js";
import {
  createBackup,
  deleteBackup,
  listBackups,
  purgeRepository,
  restoreBackup,
  setBackupConsent,
} from "./backups.js";
import { connect, listDevices, revokeDevice } from "./devices.js";
import { joinLandingPage } from "./landing.js";
import {
  approveJoinRequest,
  collectJoinRequest,
  createJoinRequest,
  denyJoinRequest,
  listJoinRequests,
  listMembers,
  removeMember,
  renameMember,
} from "./members.js";
import { assertSha256, getBlob, putBlob } from "./blobs.js";
import { scheduledCatchUp } from "./catch-up.js";
import type { Env } from "./env.js";
import { SyncError, json } from "./errors.js";
import { FLEET_BODY_MAX_BYTES, getFleet, putFleetPolicy, reportRuntime, withdrawRuntime } from "./fleet.js";
import { assertBodySize, assertContentLength, assertRateLimit, assertTls, negotiateProtocol } from "./http.js";
import { acquireLease, releaseLease, renewLease } from "./leases.js";
import { BLOB_MAX_BYTES, capabilities, planOf } from "./limits.js";
import { errorKind, log } from "./log.js";
import { pull } from "./pull.js";
import { push } from "./push.js";
import { snapshot } from "./snapshot.js";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const startedAt = Date.now();
    try {
      return await handle(request, env, startedAt);
    } catch (err) {
      if (err instanceof SyncError) {
        log({
          event: "error",
          status: err.status,
          code: err.code,
          method: request.method,
          route: routeShape(request),
          duration_ms: Date.now() - startedAt,
        });
        return err.toResponse();
      }
      // An unexpected throw. Only the error's CLASS NAME is logged — never the error,
      // never its message, never the request. A D1 failure can echo the statement that
      // failed, and while every statement here is parameterised and the credential
      // lookup binds a digest rather than a secret, "it would only leak a hash" is not
      // a reason to emit one. A full database is the one failure named for what it is
      // (`errorKind`), in the log and to the person reading the client's message.
      const code = errorKind(err);
      log({
        event: "error",
        status: 503,
        code,
        method: request.method,
        route: routeShape(request),
        duration_ms: Date.now() - startedAt,
      });
      // Still `unavailable` on the wire: every released client maps a code it does not
      // know to `unavailable` anyway (`vocabulary.ts`), and this one keeps the retry.
      return new SyncError(
        "unavailable",
        code === "storage_full"
          ? "the sync service is out of storage: its database is full, so nothing can be written until its operator frees space"
          : "the sync service could not complete this request",
      ).toResponse();
    }
  },
  /**
   * The Cron Trigger (`wrangler.toml`): folds the repositories furthest behind, one request's
   * budget a run, so a repository whose devices went quiet does not leave its whole backlog to
   * the next device that joins (`catch-up.ts`).
   */
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await scheduledCatchUp(env);
  },
} satisfies ExportedHandler<Env>;

async function handle(request: Request, env: Env, startedAt: number): Promise<Response> {
  assertTls(request, env);

  const url = new URL(request.url);
  const segments = url.pathname.split("/").filter((s) => s.length > 0);

  // GET /join/{repoId} — the page a share link opens in a browser. Outside /v1 because
  // it is a page, not an API: no credential, no protocol, no database (landing.ts).
  if (segments.length === 2 && segments[0] === "join") {
    return joinLandingPage(request, segments[1]!);
  }

  if (segments[0] !== "v1") {
    throw new SyncError("not_found", "unknown route");
  }

  // The one unscoped route. No credential, because a client calls it precisely to
  // learn how to talk to this server — including how big a batch it may send.
  if (segments.length === 2 && segments[1] === "capabilities") {
    if (request.method !== "GET") throw new SyncError("validation", "method not allowed");
    // `capabilities()` already carries `protocol: { min, max }`. Spreading a negotiated
    // protocol NUMBER alongside it would collide on the same key — which is exactly
    // what the compiler caught here, and what a test asserting only the range would
    // not have.
    return json(capabilities(env));
  }

  const protocol = negotiateProtocol(request);
  if (segments[1] !== "repos" || segments.length < 3) {
    throw new SyncError("not_found", "unknown route");
  }
  const repoId = segment(segments[2]!);
  const tail = segments.slice(3);

  // Connect is repository-scoped but pre-credential: the caller does not have a device
  // token yet, by definition. It authenticates against an enrollment credential
  // instead, inside the route.
  if (tail.length === 1 && tail[0] === "connect" && request.method === "POST") {
    assertBodySize(request, planOf(env));
    return connect(request, env, repoId, protocol, startedAt);
  }

  // The joiner's two routes are pre-credential for the same reason: a joining device has
  // no token yet. Creating a request presents nothing, and the poll that collects the
  // token presents the request secret, looked up by digest inside the route. Listing
  // requests (`GET /join-requests`) and acting on them are member routes, below.
  if (tail.length === 1 && tail[0] === "join-requests" && request.method === "POST") {
    assertBodySize(request, planOf(env));
    return createJoinRequest(request, env, repoId, protocol, startedAt);
  }
  if (tail.length === 2 && tail[0] === "join-requests" && request.method === "GET") {
    return collectJoinRequest(request, env, repoId, segment(tail[1]!), protocol, startedAt);
  }

  // Everything past here is authenticated, scoped and rate limited, in that order.
  //
  // Body size is checked BEFORE authentication so that an oversized body is refused
  // without spending a database query on it, and from `Content-Length` rather than the
  // parsed body because the free plan's 10 ms of CPU is not enough to parse a
  // multi-megabyte body just to discover it was too big.
  //
  // A blob upload is one file, sized against the file ceiling rather than a batch's
  // (`blobs.ts`), and checked here for the same reason. A fleet body is one small object.
  if (tail.length === 2 && tail[0] === "blobs" && request.method === "PUT") assertContentLength(request, BLOB_MAX_BYTES);
  else if (tail[0] === "fleet" && request.method === "PUT") assertContentLength(request, FLEET_BODY_MAX_BYTES);
  else if (hasBody(request)) assertBodySize(request, planOf(env));

  const session = await authenticate(request, env);
  assertRepoScope(session, repoId);
  assertDeviceHeader(request, session);
  await assertRateLimit(env, session.repoId, session.deviceId);

  return route(request, env, session, protocol, tail, startedAt);
}

async function route(
  request: Request,
  env: Env,
  session: Session,
  protocol: number,
  tail: string[],
  startedAt: number,
): Promise<Response> {
  const method = request.method;

  // /v1/repos/{repoId}/ops
  if (tail.length === 1 && tail[0] === "ops") {
    if (method === "POST") return push(request, env, session, protocol, startedAt);
    if (method === "GET") return pull(request, env, session, protocol, startedAt);
    throw new SyncError("validation", "method not allowed");
  }

  // /v1/repos/{repoId}/blobs/{sha256} — attachment bytes (`blobs.ts`)
  if (tail.length === 2 && tail[0] === "blobs") {
    const sha256 = assertSha256(segment(tail[1]!));
    if (method === "PUT") return putBlob(request, env, session, sha256);
    if (method === "GET") return getBlob(env, session, sha256);
    throw new SyncError("validation", "method not allowed");
  }

  // /v1/repos/{repoId}/snapshot
  if (tail.length === 1 && tail[0] === "snapshot" && method === "GET") {
    return snapshot(request, env, session, protocol, startedAt);
  }

  // /v1/repos/{repoId}/leases
  if (tail.length === 1 && tail[0] === "leases" && method === "POST") {
    return acquireLease(request, env, session, protocol, startedAt);
  }
  // /v1/repos/{repoId}/leases/{entityId}/renew
  if (tail.length === 3 && tail[0] === "leases" && tail[2] === "renew" && method === "POST") {
    return renewLease(request, env, session, protocol, segment(tail[1]!));
  }
  // /v1/repos/{repoId}/leases/{entityId}
  if (tail.length === 2 && tail[0] === "leases" && method === "DELETE") {
    return releaseLease(request, env, session, protocol, segment(tail[1]!));
  }

  // Backup, restore and purge. Disaster recovery, not convergence — see backups.ts.
  //
  // `/backup` (singular) is the consent flag; `/backups` (plural) is the collection.
  // The two names are one character apart, which is unlovely, and the alternative was
  // to invent a route the contract does not name for one of them. The router
  // distinguishes them exactly and every one of them is a different method, so the
  // ambiguity is in the reading rather than in the dispatch.

  // /v1/repos/{repoId}/backup — the server-side half of the third consent
  if (tail.length === 1 && tail[0] === "backup" && method === "PUT") {
    return setBackupConsent(request, env, session, protocol);
  }

  // /v1/repos/{repoId}/backups
  if (tail.length === 1 && tail[0] === "backups") {
    if (method === "POST") return createBackup(request, env, session, protocol, startedAt);
    if (method === "GET") return listBackups(env, session, protocol);
    throw new SyncError("validation", "method not allowed");
  }

  // /v1/repos/{repoId}/backups/{backupId}
  if (tail.length === 2 && tail[0] === "backups" && method === "DELETE") {
    return deleteBackup(env, session, protocol, segment(tail[1]!));
  }

  // /v1/repos/{repoId}/backups/{backupId}/restore — resumable; call until `done`
  if (tail.length === 3 && tail[0] === "backups" && tail[2] === "restore" && method === "POST") {
    return restoreBackup(request, env, session, protocol, segment(tail[1]!), startedAt);
  }

  // /v1/repos/{repoId} — purge. A separate verb on the repository itself, never a
  // flag on disconnect, and refused unless its body carries `confirm` = the repository
  // id. The route sizes that body itself; see `readPurgeConfirmation`.
  if (tail.length === 0 && method === "DELETE") {
    return purgeRepository(request, env, session, protocol, startedAt);
  }

  // /v1/repos/{repoId}/devices
  if (tail.length === 1 && tail[0] === "devices" && method === "GET") {
    return listDevices(env, session, protocol);
  }
  // /v1/repos/{repoId}/devices/{deviceId}
  if (tail.length === 2 && tail[0] === "devices" && method === "DELETE") {
    return revokeDevice(env, session, protocol, segment(tail[1]!));
  }

  // A hub's computers and their update policy (`fleet.ts`).
  // /v1/repos/{hub}/fleet
  if (tail.length === 1 && tail[0] === "fleet" && method === "GET") {
    return getFleet(env, session);
  }
  // /v1/repos/{hub}/fleet/policy
  if (tail.length === 2 && tail[0] === "fleet" && tail[1] === "policy" && method === "PUT") {
    return putFleetPolicy(request, env, session, protocol, startedAt);
  }
  // /v1/repos/{hub}/fleet/devices/self
  if (tail.length === 3 && tail[0] === "fleet" && tail[1] === "devices" && tail[2] === "self") {
    if (method === "PUT") return reportRuntime(request, env, session, protocol, startedAt);
    if (method === "DELETE") return withdrawRuntime(env, session, protocol, startedAt);
    throw new SyncError("validation", "method not allowed");
  }

  // Members and join requests. See members.ts for who may do what.
  // /v1/repos/{repoId}/join-requests
  if (tail.length === 1 && tail[0] === "join-requests" && method === "GET") {
    return listJoinRequests(env, session);
  }
  // /v1/repos/{repoId}/join-requests/{code}/approve and /deny
  if (tail.length === 3 && tail[0] === "join-requests" && method === "POST") {
    const code = segment(tail[1]!);
    if (tail[2] === "approve") return approveJoinRequest(request, env, session, protocol, code);
    if (tail[2] === "deny") return denyJoinRequest(env, session, protocol, code);
  }
  // /v1/repos/{repoId}/members
  if (tail.length === 1 && tail[0] === "members" && method === "GET") {
    return listMembers(env, session);
  }
  // /v1/repos/{repoId}/members/{memberId}
  if (tail.length === 2 && tail[0] === "members") {
    const memberId = segment(tail[1]!);
    if (method === "PATCH") return renameMember(request, env, session, protocol, memberId);
    if (method === "DELETE") return removeMember(env, session, protocol, memberId);
    throw new SyncError("validation", "method not allowed");
  }

  throw new SyncError("not_found", "unknown route");
}

/**
 * `Staple-Device` must agree with the credential.
 *
 * The header is not the authority — the credential is, and every statement binds
 * `session.deviceId` — but a client whose header disagrees with its token has a bug
 * worth surfacing rather than absorbing. Absent is tolerated: the contract requires
 * clients to send it, and a server that hard-failed on a missing one would break a
 * conforming client that merely forgot on a GET.
 */
function assertDeviceHeader(request: Request, session: Session): void {
  const header = request.headers.get("Staple-Device");
  if (header !== null && header !== session.deviceId) {
    throw new SyncError("forbidden", "Staple-Device does not match the credential's device");
  }
}

/**
 * A path segment, decoded. A malformed percent-encoding is the caller's mistake, refused as
 * `validation`, not an unexpected throw answered as `unavailable` and retried.
 */
function segment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new SyncError("validation", "a path segment is not valid percent-encoding");
  }
}

function hasBody(request: Request): boolean {
  return request.method === "POST" || request.method === "PUT" || request.method === "PATCH";
}

/**
 * The route SHAPE for a log line — never the URL.
 *
 * `repoId` is an opaque uuid and is logged as its own field elsewhere; entity and
 * device ids are replaced with `:id` so that a log line can be grouped by route
 * without carrying identifiers that were never chosen for logging. Query strings are
 * dropped entirely: nothing in this service accepts a credential in a query parameter,
 * and this makes that true of the logs even if someone later adds one.
 */
function routeShape(request: Request): string {
  try {
    const segments = new URL(request.url).pathname.split("/").filter(Boolean);
    return `/${segments
      .map((s, i) => {
        // The segment after `join-requests` is a request id or a join code. A code is
        // short enough to pass the length rule below, and it is not a credential, but it
        // is also nothing a log line needs.
        if (i === 4 && segments[3] === "join-requests") return ":id";
        // `/join/<repoId>`: an unauthenticated visitor's path, never logged as typed.
        if (i === 1 && segments[0] === "join") return ":id";
        return i >= 2 && i !== 3 && s.length > 12 ? ":id" : s;
      })
      .join("/")}`;
  } catch {
    return "/";
  }
}
