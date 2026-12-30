import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { writeFileAtomic } from "../../config/atomic.js";
import { Hub } from "../hub.js";
import {
  assertOwnHost, readWorkspaceManifest, renderRepositoryManifest, repositoryManifestPath, workspaceIdentityDir,
} from "../repo-identity.js";
import { openSqlitePeek } from "../sqlite.js";
import { StapleError } from "../types.js";
import { findWorkspaceDb } from "../workspace.js";
import { clearAutoSyncState } from "./auto-state.js";
import { cloudCodeOf, fetchCapabilities, pullOperations, sessionProtocol, type RepoCall } from "./client.js";
import { connectionGuard } from "./connection-guard.js";
import { listConnections, readConnection, writeConnection } from "./connection.js";
import { credentialStoreFor } from "./credential-store.js";
import { parseEndpoint, type CloudEndpoint } from "./endpoint.js";
import { carryFleetState } from "./fleet.js";
import { REGISTRY_PROTOCOL } from "./hub-registry-ops.js";
import { describeWorkspace } from "./hub-scope.js";
import { attempt as attemptSyncRequest } from "./sync.js";
import { requireSyncState } from "./sync-state.js";
import { rememberWorkerStatus } from "./worker-status.js";

interface MoveOptions {
  home: string;
  to: string;
  hub?: boolean;
  db?: string;
  ws?: string;
  yes?: boolean;
}

function inspectTarget({ home, hub, db, ws }: MoveOptions) {
  const registry = existsSync(join(home, "hub.db")) ? Hub.openReadOnly(home, { peek: true }) : null;
  try {
    const hubId = registry?.storedHubId();
    const entries = registry?.list().map(describeWorkspace) ?? [];
    const path = hub ? null : ws ? registry?.get(ws)?.path : db ?? process.env.STAPLE_DB ?? findWorkspaceDb(process.cwd());
    if (!hub && (!path || !existsSync(path))) {
      throw new StapleError("not_found", "No workspace found. Run staple hub ls and choose one with --ws.");
    }
    const manifest = path ? readWorkspaceManifest(path, home) : null;
    const id = hub ? hubId : manifest?.repositoryId;
    const connection = id && readConnection(home, id);
    if (!id || !connection || connection.repositoryId !== id) {
      throw new StapleError("not_found", "This " + (hub ? "hub registry" : "workspace") +
        " is not connected here. Run staple " + (hub ? "hub registry" : "cloud") + " connect first.");
    }
    const checkouts = entries.filter(e => e.repositoryId === id && e.available && e.path);
    const paths = new Set(checkouts.map(e => resolve(e.path)));
    if (path) paths.add(resolve(path));
    return { id, connection, manifest, path, paths, hubId, entries };
  } finally {
    registry?.close();
  }
}

type Target = ReturnType<typeof inspectTarget>;

function otherConnections(target: Target, home: string, destination: string): string[] {
  const lines: string[] = [];
  const command = "staple cloud move --to " + destination;
  for (const other of listConnections(home)) {
    if (other.repositoryId === target.id || other.endpoint !== target.connection.endpoint) continue;
    const entry = target.entries.find(e => e.repositoryId === other.repositoryId && e.available);
    if (other.repositoryId === target.hubId) lines.push(command + " --hub");
    else if (entry) lines.push(command + " --ws " + entry.slug);
    else lines.push("In the checkout for repository " + other.repositoryId + ", run " + command);
  }
  return lines.length ? ["Other connections at " + target.connection.endpoint + " need separate moves:", ...lines] : [];
}

type Operation = { opId: string; seq: number };

// A snapshot's ledger entries describe entities, not operations. Their ids
// include the snapshot cutoff, which can be higher than every entity's seq.
function position(path: string, repositoryId: string) {
  const db = openSqlitePeek(path);
  try {
    db.exec("BEGIN");
    assertOwnHost(db);
    const state = requireSyncState(db);
    if (state.repositoryId !== repositoryId) {
      throw new StapleError("conflict", "The database and manifest disagree at " + path + ". Check the checkout with staple doctor.");
    }
    const applied = db.prepare(`SELECT max(seq) AS seq,
      max(CASE WHEN instr(op_id, ':') > 0 THEN CAST(substr(op_id, instr(op_id, ':') + 1) AS INTEGER) END) AS cutoff
      FROM sync_applied`).get()!;
    const ledger = Math.max(Number(applied.seq), Number(applied.cutoff));
    const head = Math.max(state.headSeq, ledger);
    // A push records its watermark with the acknowledgement. Until the next
    // pull, its ID can be newer than the ledger. At a tie trust the ledger:
    // an acknowledgement has no epoch and can survive a restore.
    // If two pushes occupied the same slot across a restore, client_seq
    // still increases across epochs and identifies the later push.
    const pushed = head > ledger ? db.prepare(`SELECT op_id AS opId, acknowledged_seq AS seq FROM sync_outbox
      WHERE acknowledged_seq > ? AND acknowledged_seq <= ? ORDER BY acknowledged_seq DESC, client_seq DESC LIMIT 1`)
      .get(ledger, head) as Operation | undefined : undefined;
    const recent = pushed ?? db.prepare(`SELECT op_id AS opId, seq FROM sync_applied
      WHERE instr(op_id, ':') = 0 ORDER BY seq DESC LIMIT 1`).get() as Operation | undefined;
    const uncertain = db.prepare(`SELECT op_id AS opId, acknowledged_seq AS seq FROM sync_outbox
      WHERE acknowledged_seq > ? ORDER BY acknowledged_seq DESC`).all(head) as Operation[];
    return {
      epoch: state.epoch, head, recent, uncertain,
      cursor: state.cursor ?? state.bootstrap?.tail ?? null,
    };
  } finally {
    db.close();
  }
}

const positive = z.number().int().positive().safe();
const discovery = z.object({
  protocol: z.object({ min: positive, max: positive }),
  maxPullLimit: positive, foldVersion: positive.optional(), readOnly: z.boolean().optional(),
});
const logPage = z.object({
  protocol: positive, epoch: positive, serverHighWatermark: z.number().int().nonnegative().safe(),
  ops: z.array(z.object({ opId: z.string().min(1), seq: positive, epoch: positive })),
  nextCursor: z.string().min(1), hasMore: z.boolean(),
});

function incompatible() {
  return new StapleError("protocol_unsupported", "The protocol versions do not match. Update Staple or ask the operator to update the sync service.");
}

function invalidService(endpoint: CloudEndpoint) {
  return new StapleError("validation", endpoint.origin + " did not answer like a Staple sync service. Check the address and the reverse proxy.");
}

// A server's error message can contain anything, including the bearer it received.
function refusal(error: unknown, endpoint: CloudEndpoint): StapleError {
  const code = cloudCodeOf(error);
  switch (code) {
    case "offline":
      return new StapleError("offline", "Could not reach " + endpoint.origin + ". Check the address, TLS certificate and network. Staple refuses redirects.");
    case "protocol_unsupported": return incompatible();
    case "auth":
    case "revoked":
      return new StapleError(code, "The service refused this device's credential. It may have been revoked, or the copy may predate this device. Ask the operator to check the device and copy.");
    case "forbidden":
    case "not_found":
      return new StapleError("forbidden", "The service could not find this repository for this device. Check its address and that the repository was copied.");
    case "epoch_changed":
    case "cursor_invalid":
      return new StapleError(code, "The service rejected this repository's saved position or epoch. Check the copy before moving.");
    case "rate_limited":
      return new StapleError("rate_limited", "The service is limiting requests. Wait a minute and try again.");
    default: return invalidService(endpoint);
  }
}

async function discover(endpoint: CloudEndpoint, hub: boolean, home: string) {
  const capabilities = await fetchCapabilities(endpoint, { redirect: "error" }).catch(error => {
    if (cloudCodeOf(error) === "not_found") throw invalidService(endpoint);
    throw refusal(error, endpoint);
  });
  const result = discovery.safeParse(capabilities);
  if (!result.success) throw invalidService(endpoint);
  const { min, max } = result.data.protocol;
  try {
    const protocol = hub ? REGISTRY_PROTOCOL : sessionProtocol(capabilities);
    if (protocol < min || protocol > max) throw incompatible();
    return { endpoint, protocol, capabilities, readOnly: result.data.readOnly, retry: { home, attempts: 1 } };
  } catch {
    throw incompatible();
  }
}

type Service = Awaited<ReturnType<typeof discover>>;

async function pull(service: Service, call: RepoCall, cursor: string | null = null, limit = 1) {
  const { endpoint, protocol } = service;
  // A long comparison can cross the per-device limit. Share the normal
  // bounded Retry-After budget between pages without restarting at page one.
  const raw = await attemptSyncRequest(
    () => pullOperations(endpoint, { ...call, cursor, limit }, { protocol, redirect: "error" }),
    service.retry,
  ).catch(error => { throw refusal(error, endpoint); });
  const result = logPage.safeParse(raw);
  if (!result.success) throw invalidService(endpoint);
  const page = result.data;
  if (page.protocol !== protocol || page.ops.length > limit || (page.hasMore && !page.ops.length) ||
      page.ops.some(op => op.epoch !== page.epoch || op.seq > page.serverHighWatermark)) throw invalidService(endpoint);
  return page;
}

function checkPosition(page: z.infer<typeof logPage>, epoch: number, head: number) {
  if (epoch && page.epoch !== epoch) {
    throw new StapleError("epoch_changed", "The new service has a different history (epoch " + page.epoch +
      ", expected " + epoch + "). Ask the operator to copy the same history.");
  }
  if (page.serverHighWatermark < head) {
    throw new StapleError("conflict", "The new service is behind by " + (head - page.serverHighWatermark) +
      " sequence numbers. Freeze the old service before copying it again.");
  }
}

// Cursors are opaque and exclusive. Follow only the service's own pages.
// Gaps are legal, even between the final operation and the high-water mark.
// The new service may grow meanwhile: devices that moved earlier already work there.
async function* operations(service: Service, call: RepoCall, first: z.infer<typeof logPage>) {
  let page = first;
  let through = 0;
  for (;;) {
    for (const op of page.ops) {
      if (op.seq <= through) throw invalidService(service.endpoint);
      through = op.seq;
      yield op;
    }
    if (!page.hasMore) return;
    page = await pull(service, call, page.nextCursor, Math.min(500, service.capabilities.maxPullLimit));
    checkPosition(page, first.epoch, first.serverHighWatermark);
  }
}

async function sourceHistory(target: Target, call: RepoCall, home: string, uncertain: Operation[]) {
  const wanted = new Set(uncertain.map(op => op.seq));
  const found = new Map<number, string>();
  let first: z.infer<typeof logPage>, after: typeof first, last: (typeof first.ops)[number] | undefined;
  try {
    const old = await discover(parseEndpoint(target.connection.endpoint), !target.path, home);
    first = await pull(old, call);
    for await (const op of operations(old, call, first)) {
      if (wanted.has(op.seq)) found.set(op.seq, op.opId);
      last = op;
    }
    after = await pull(old, call);
  } catch (error) {
    throw new StapleError(error instanceof StapleError ? error.code : "offline",
      "Could not read the old service. This device needs its operation log to verify the copy. " +
      "Keep the old service readable until every device has moved. Otherwise, disconnect and join again on the new service.");
  }
  if (after.epoch !== first.epoch || after.serverHighWatermark !== first.serverHighWatermark) {
    throw new StapleError("conflict", "The old service is still accepting changes. Freeze it, copy it again and then move.");
  }
  return { epoch: first.epoch, head: first.serverHighWatermark, last, found };
}

async function verify(target: Target, service: Service, home: string, positions: ReturnType<typeof position>[]) {
  const { connection, id } = target;
  const token = credentialStoreFor(home, connection.credentialMechanism).read(id);
  if (!token) throw new StapleError("auth", "This device's credential is missing. Check staple doctor before moving.");
  const call = { repositoryId: id, deviceId: connection.deviceId, token };
  const page = await pull(service, call);
  let head = Math.max(0, ...positions.map(p => p.head));
  for (const p of positions) checkPosition(page, p.epoch, head);
  // A snapshot or hub registry can have no operation ID. After a restore
  // onto an empty disk, the outbox can also be ahead of the new history.
  // Only the frozen source can confirm which of those operations survived.
  const uncertain = positions.flatMap(p => p.uncertain);
  const expected = positions.flatMap(p => p.recent ? [p.recent] : []);
  if (!expected.length || uncertain.length) {
    const source = await sourceHistory(target, call, home, uncertain);
    head = Math.max(head, source.head);
    checkPosition(page, source.epoch, head);
    for (const p of positions) {
      const confirmed = p.uncertain.find(op => source.found.get(op.seq) === op.opId);
      if (confirmed) expected.push(confirmed);
    }
    if (!expected.length) {
      if (source.last) expected.push(source.last);
      else if (page.ops.length) {
        throw new StapleError("conflict", "The histories diverged. Only the old service has an empty log. Check the copy.");
      }
    }
  }
  for (const cursor of new Set(positions.map(p => p.cursor))) {
    if (cursor) checkPosition(await pull(service, call, cursor), page.epoch, head);
  }
  if (!expected.length) return "Both operation logs are empty.";

  const last = Math.max(...expected.map(op => op.seq));
  let matched = 0;
  for await (const op of operations(service, call, page)) {
    for (const known of expected) {
      if (known.seq !== op.seq) continue;
      if (known.opId !== op.opId) {
        throw new StapleError("conflict", "The two histories diverged at sequence " + op.seq +
          ". Freeze the old service and check the copy before trying again.");
      }
      matched++;
    }
    if (op.seq >= last) break;
  }
  // Compaction can remove a prefix, never a row between retained operations.
  const first = page.ops[0]?.seq ?? Infinity;
  if (!matched || matched < expected.filter(op => op.seq >= first).length) {
    throw new StapleError("conflict", "The histories diverged. A saved operation is missing from the copy. Freeze the old service and check the copy.");
  }
  return matched === expected.length ? "The recent operation IDs matched." :
    "The retained operation IDs matched. Earlier operations may have been compacted.";
}

/** The connection is authoritative. If interrupted after its rename, repeating the
 * command repairs the published hint without sending another credential. */
export async function moveConnection(options: MoveOptions) {
  const { home, yes, to } = options;
  if (process.env.STAPLE_AGENT !== undefined) {
    throw new StapleError("forbidden", "Only a person can move a connection. Omit --agent and unset STAPLE_AGENT.");
  }
  const destination = parseEndpoint(to);
  if (new URL(to).pathname !== "/") {
    throw new StapleError("validation", "Use just the service address, without a path. Staple expects /v1 at the root.");
  }
  const target = inspectTarget(options);
  const { connection, manifest, path, id } = target;
  const same = connection.endpoint === destination.origin;
  const publish = path && manifest?.endpoint && manifest.endpoint !== destination.origin
    ? repositoryManifestPath(workspaceIdentityDir(path, home)) : null;
  const lines = [
    "The " + (options.hub ? "hub registry" : "workspace") + " currently uses " + connection.endpoint + ".",
    "Move to " + destination.origin + " (the sync service at " + destination.host + ", run by whoever operates it).",
    "The same device, credential, sync position, queued work and choices about automatic sync, backups and registry publishing stay in place.",
  ];
  if (publish) lines.push("Update " + publish + ". If tracked, this will show up as a Git change.");
  const shared: string[] = [];
  for (const checkout of target.paths) {
    if (path && checkout === resolve(path)) continue;
    const other = readWorkspaceManifest(checkout, home);
    if (other?.endpoint) shared.push("This checkout shares the connection but publishes " + other.endpoint + " in " +
      repositoryManifestPath(workspaceIdentityDir(checkout, home)) + ". Run staple cloud share-endpoint there to update it.");
  }
  if (same && !publish) return { preview: false, lines: ["Already connected to " + destination.origin + ". Nothing to do.", ...shared] };
  lines.push(...shared);
  const service = same ? null : await discover(destination, !!options.hub, home);
  if (service) {
    lines.push("Freeze the old service before copying and keep it frozen until every device has moved. Stop older versions of Staple first.");
    lines.push("If this device has no saved operation ID, the check also reads the old service.");
    if (path) lines.push("Copied leases keep their fencing tokens. Renewals on the old service after the copy do not carry over. Renew on the new service.");
    lines.push(service.readOnly ? "The new service is read-only. Writes will wait until it reopens." :
      "If the new service is read-only, writes will wait until it reopens.");
    lines.push(...otherConnections(target, home, destination.origin));
  }
  if (!yes) {
    lines.push("Nothing changed. Run again with --yes to " + (same ? "update the published address." :
      "send this device's credential to the new address, check the copy and switch all local checkouts."));
    return { preview: true, lines };
  }

  const positions = () => [...target.paths].map(p => position(p, id));
  const before = positions();
  if (service) lines.push(await verify(target, service, home, before));

  // No lock file or cache write before verification. A sync could have finished
  // while we were checking the new service. Reject its old proof in that case.
  using _guard = connectionGuard(home, id, true);
  const current = inspectTarget(options);
  if (current.id !== id || current.path !== path || !isDeepStrictEqual(current.connection, connection) ||
      !isDeepStrictEqual(current.manifest, manifest) || !isDeepStrictEqual(current.paths, target.paths) ||
      !isDeepStrictEqual(positions(), before)) {
    throw new StapleError("conflict", "The connection or sync position changed during the check. Run the move again.");
  }
  if (service) {
    const next = { ...connection, endpoint: destination.origin };
    if (options.hub) carryFleetState(home, connection, next);
    writeConnection(home, next);
    rememberWorkerStatus(home, destination.origin, service.capabilities);
    try {
      clearAutoSyncState(home, id);
    } catch {
      lines.push("Could not clear the old retry timer. Run staple cloud sync to sync now.");
    }
  }
  if (publish && manifest) {
    try {
      writeFileAtomic(publish, renderRepositoryManifest({ ...manifest, endpoint: destination.origin }), {
        mode: statSync(publish).mode & 0o777,
      });
    } catch {
      throw new StapleError("conflict", "Connected to " + destination.origin + " but could not update " + publish +
        ". Check its permissions and run the same command again to finish.");
    }
  }
  lines.push("Connected to " + destination.origin + ". The next sync will use this address.");
  return { preview: false, lines };
}
