/**
 * Setting workspaces up from the page: the folder browser, the preview, adding, locating and
 * Find in a folder. The routes are named in `server.ts` (its method table pins each POST and
 * puts it behind the Origin check; the token gate is in front of every `/api` route) and their
 * work is here.
 *
 *   - `POST /api/fs/list` lists the folders of the computer that runs Staple (`core/folder-list.ts`):
 *     directories only, never a file's name or contents.
 *   - `POST /api/hub/workspaces/inspect` decides what adding (or locating) a folder would mean
 *     and writes nothing (`onboarding/workspace-inspect.ts`). An actionable verdict carries a
 *     consent ticket bound to a digest of it.
 *   - `POST /api/hub/workspaces/add` and `/locate` act only on such a ticket. They inspect
 *     again and refuse (409, `detail.reason: "changed"`) when the verdict no longer reads the
 *     same: the folder changed, or the prefix it showed was taken in between.
 *   - `POST /api/hub/discover` and `/status`, `/cancel`, `/register` run Find in a folder as a
 *     bounded, sliced, cancellable job (`onboarding/discover-jobs.ts`).
 *
 * None of them journals an operation, so the server keeps them off the post-write sync
 * trigger; and none makes a network call.
 */
import type { IncomingMessage } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { basename, dirname, sep } from "node:path";
import { previewAdd } from "../commands/add.js";
import { classifyCandidates, WorkspaceScan, type RawCandidate } from "../core/discovery.js";
import { displayHostPath, expandHostPath, listFolders, probeFolder } from "../core/folder-list.js";
import { Hub, isAbsentRow, type WorkspaceEntry } from "../core/hub.js";
import { repairHubRegistration } from "../core/hub-repair.js";
import { locateAbsent } from "../core/cloud/hub-registry.js";
import { readWorkspaceManifest } from "../core/repo-identity.js";
import { StapleError } from "../core/types.js";
import { visibleSql } from "../core/visibility.js";
import type { WorkspaceStore } from "../core/store.js";
import { DiscoverJobs, registryViewOf } from "../onboarding/discover-jobs.js";
import { runSetup } from "../onboarding/setup.js";
import {
  inspectWorkspaceTarget,
  verdictDigest,
  type InspectRequest,
  type WorkspaceVerdict,
} from "../onboarding/workspace-inspect.js";

/** Every POST route in this file, named again in the server's method table. */
export const WORKSPACE_SETUP_POST_ROUTES: readonly string[] = [
  "/api/fs/list",
  "/api/hub/workspaces/inspect",
  "/api/hub/workspaces/add",
  "/api/hub/workspaces/locate",
  "/api/hub/discover",
  "/api/hub/discover/status",
  "/api/hub/discover/cancel",
  "/api/hub/discover/register",
];

/** How long an inspect's consent may wait for its add. */
export const WORKSPACE_CONSENT_TTL_MS = 5 * 60 * 1000;
const MAX_OUTSTANDING_CONSENTS = 32;
const MAX_REGISTER_SELECTION = 500;

export interface WorkspaceConsentTicket {
  readonly id: string;
  readonly digest: string;
  readonly expiresAt: string;
}

interface StoredConsent {
  readonly request: InspectRequest;
  readonly digest: string;
  readonly expiresAtMs: number;
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The consents inspect mints: single use, in this process's memory, a few minutes long. The
 * request that produced the verdict is kept here, with the folder as it resolved, so the add
 * acts on what was previewed and on nothing the add's own body says.
 */
export class WorkspaceConsentStore {
  private readonly tickets = new Map<string, StoredConsent>();

  constructor(private readonly now: () => number = Date.now) {}

  mint(request: InspectRequest, verdict: WorkspaceVerdict): WorkspaceConsentTicket {
    this.sweep();
    while (this.tickets.size >= MAX_OUTSTANDING_CONSENTS) {
      const oldest = this.tickets.keys().next();
      if (oldest.done) break;
      this.tickets.delete(oldest.value);
    }
    const id = randomBytes(32).toString("base64url");
    const digest = verdictDigest(verdict);
    const expiresAtMs = this.now() + WORKSPACE_CONSENT_TTL_MS;
    this.tickets.set(id, { request, digest, expiresAtMs });
    return { id, digest, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  /**
   * Spend a ticket (deleted before anything can fail) and answer the verdict as it reads now,
   * refusing unless it reads exactly as it did when the ticket was minted.
   */
  redeem(id: unknown, digest: unknown, intent: InspectRequest["intent"], rebuild: (request: InspectRequest) => WorkspaceVerdict): { request: InspectRequest; verdict: WorkspaceVerdict } {
    this.sweep();
    if (typeof id !== "string" || id === "" || typeof digest !== "string" || digest === "") {
      throw new StapleError("validation", "This needs the ticket and digest that POST /api/hub/workspaces/inspect returned with the preview you were shown. Nothing was changed.", {
        reason: "consent_required",
      });
    }
    const stored = this.tickets.get(id);
    this.tickets.delete(id);
    if (stored === undefined) {
      throw new StapleError("not_found", "That preview has expired, was already used, or came from a server that has since restarted. Nothing was changed. Look at the folder again.", {
        reason: "consent_expired",
      });
    }
    if (stored.request.intent !== intent) {
      throw new StapleError("validation", `That preview is for ${stored.request.intent === "add" ? "adding" : "locating"} a workspace. Nothing was changed.`, { reason: "consent_intent" });
    }
    if (!same(stored.digest, digest)) {
      throw new StapleError("validation", "The confirmation does not match the preview it names. Nothing was changed. Look at the folder again.", { reason: "consent_digest" });
    }
    const verdict = rebuild(stored.request);
    if (!same(stored.digest, verdictDigest(verdict))) {
      throw new StapleError(
        "conflict",
        "The folder or your list changed since the preview, so it no longer describes what would happen. Nothing was changed. Look at the folder again.",
        { reason: "changed", verdict },
      );
    }
    return { request: stored.request, verdict };
  }

  clear(): void {
    this.tickets.clear();
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, ticket] of this.tickets) if (ticket.expiresAtMs <= now) this.tickets.delete(id);
  }
}

export interface WorkspaceRoutesDeps {
  /** Every row on the list, absent ones too, read afresh. */
  entries(): readonly WorkspaceEntry[];
  /** Bring what the server serves in line with the list now, and answer its `registryVersion`. */
  reconcile(): string | null;
  /** The computer this server runs on, and whether the request's page is open from another one. */
  host(req: IncomingMessage): { name: string; remote: boolean };
}

/** A body's optional boolean, or a 400-shaped refusal. */
function flag(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new BodyError(`${key} must be true or false.`);
  return value;
}

function text(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new BodyError(`${key} must be a string.`);
  return value;
}

/** A malformed request body: the server answers it 400 `validation`, nothing changed. */
export class BodyError extends Error {}

/** An add or locate body names the ticket and digest inspect returned, or is malformed. */
function consentFields(body: Record<string, unknown>): void {
  if (typeof body.ticket !== "string" || body.ticket === "" || typeof body.digest !== "string" || body.digest === "") {
    throw new BodyError("This needs ticket and digest: the ones POST /api/hub/workspaces/inspect returned with the preview you were shown. Nothing was changed.");
  }
}

/** The request an inspect body describes. */
function inspectRequestOf(body: Record<string, unknown>): InspectRequest {
  const intent = text(body, "intent") ?? "add";
  const slug = text(body, "slug");
  if (intent === "locate") {
    const target = text(body, "target");
    const path = text(body, "path");
    if (target === undefined || target === "") throw new BodyError("Locate needs target: the slug of the listed workspace to find.");
    if (path === undefined) throw new BodyError("Locate needs path: the folder that holds it now.");
    return { intent: "locate", path, target };
  }
  if (intent !== "add") throw new BodyError('intent must be "add" or "locate".');
  if (flag(body, "global") === true) {
    if (slug === undefined || slug.trim() === "") throw new BodyError("A workspace without a folder needs slug: its name.");
    return { intent: "add", global: true, slug };
  }
  const path = text(body, "path");
  if (path === undefined) throw new BodyError("path is required: the folder to add.");
  return { intent: "add", path, slug: slug === "" ? undefined : slug, nested: flag(body, "nested") };
}

/** The request with the folder as it resolved, which is what the consent is for. */
function pinned(request: InspectRequest, verdict: WorkspaceVerdict): InspectRequest {
  if ("global" in request || verdict.path === null) return request;
  return { ...request, path: verdict.path };
}

/** The project folder a registered database belongs to, or null for one without a folder. */
function folderOf(entry: WorkspaceEntry): string | null {
  if (entry.kind === "global" || isAbsentRow(entry)) return null;
  for (const tail of [`${sep}.staple${sep}staple.db`, `${sep}.tasks${sep}tasks.db`]) {
    if (entry.path.endsWith(tail)) return entry.path.slice(0, -tail.length) || sep;
  }
  return dirname(entry.path);
}

/** What is in `dir` right now, read as a search reads it (this folder only), or null for nothing. */
function readCandidate(dir: string): RawCandidate | null {
  try {
    const scan = new WorkspaceScan({ root: dir, maxDepth: 0 });
    scan.step(1);
    return scan.report.candidates.find((c) => c.dir === dir) ?? null;
  } catch {
    return null;
  }
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

export function createWorkspaceRoutes(deps: WorkspaceRoutesDeps) {
  const consents = new WorkspaceConsentStore();
  const jobs = new DiscoverJobs(() => deps.entries());

  /** The registered databases, by realpath, to their slug: the folder browser's "On your list". */
  function registeredByRealpath(): Map<string, string> {
    const map = new Map<string, string>();
    for (const entry of deps.entries()) {
      if (isAbsentRow(entry) || !entry.available) continue;
      const real = realOrNull(entry.path);
      if (real !== null) map.set(real, entry.slug);
    }
    return map;
  }

  return {
    /** `POST /api/fs/list { path?, showHidden? }` */
    fsList(body: Record<string, unknown>, req: IncomingMessage) {
      const path = expandHostPath(text(body, "path") ?? "~");
      const listing = listFolders(path, { showHidden: flag(body, "showHidden") === true, registered: registeredByRealpath() });
      return { ...listing, host: deps.host(req) };
    },

    /** `POST /api/hub/workspaces/inspect { path, intent?, slug?, nested?, global?, target? }` */
    inspect(body: Record<string, unknown>, req: IncomingMessage) {
      const request = inspectRequestOf(body);
      const verdict = inspectWorkspaceTarget(request, deps.entries());
      const ticket = verdict.actionable ? consents.mint(pinned(request, verdict), verdict) : null;
      return { verdict, ticket, host: deps.host(req) };
    },

    /** `POST /api/hub/workspaces/add { ticket, digest, gitignore?, migrate? }` */
    add(body: Record<string, unknown>) {
      consentFields(body);
      const gitignore = flag(body, "gitignore") ?? true;
      const migrate = flag(body, "migrate") ?? false;
      const { request, verdict } = consents.redeem(body.ticket, body.digest, "add", (stored) => inspectWorkspaceTarget(stored, deps.entries()));
      if (!verdict.actionable || verdict.workspace === null) {
        throw new StapleError("conflict", `${verdict.reason} Nothing was changed.`, { reason: "not_actionable", verdict });
      }
      if (migrate && verdict.classification !== "legacy") {
        throw new StapleError("validation", "migrate applies only to a workspace that keeps its tasks in .tasks. Nothing was changed.", { field: "migrate" });
      }

      let result: ReturnType<typeof runSetup>;
      if ("global" in request) {
        result = runSetup({ global: true, slug: verdict.workspace.slug, gitignore });
      } else {
        const dir = verdict.path!;
        // The command's own refusals (a second copy of a listed workspace, an adopted row of
        // another identity) stay the authority: the verdict decided, and this agrees or refuses.
        previewAdd(dir);
        result = runSetup({ dir, slug: verdict.workspace.slug, migrate: migrate || verdict.classification === "resume", gitignore });
      }
      const ws = result.workspace;
      const added = { slug: ws.store.slug, prefix: ws.store.prefix, dbPath: ws.dbPath, layout: ws.layout, kind: "global" in request ? "global" : "repo" };
      const report = {
        created: ws.created,
        guideWritten: ws.guideWritten,
        gitignoreWritten: ws.gitignoreWritten,
        migrated: result.migration !== null,
        warnings: result.warnings,
      };
      // This server opens the workspace itself, through the list; the setup's own handle goes.
      try {
        ws.store.db.close();
      } catch {
        /* already closed */
      }
      // `initWorkspace` registered it. This second pass is what repoints a moved row and
      // reports how, the primitive `staple add` and normal resolution use.
      const hub = "global" in request ? null : repairHubRegistration({ slug: added.slug, prefix: added.prefix, dbPath: added.dbPath, kind: "repo" });
      const registryVersion = deps.reconcile();
      return {
        classification: verdict.classification,
        workspace: added,
        ...report,
        hub: hub?.outcome ?? "registered",
        hubError: hub?.error ?? null,
        registryVersion,
      };
    },

    /** `POST /api/hub/workspaces/locate { ticket, digest }` */
    locate(body: Record<string, unknown>) {
      consentFields(body);
      const { request, verdict } = consents.redeem(body.ticket, body.digest, "locate", (stored) => inspectWorkspaceTarget(stored, deps.entries()));
      if (request.intent !== "locate" || !verdict.actionable || verdict.workspace === null) {
        throw new StapleError("conflict", `${verdict.reason} Nothing was changed.`, { reason: "not_actionable", verdict });
      }
      const dbPath = verdict.workspace.dbPath;
      const hub = Hub.open();
      let row: WorkspaceEntry;
      try {
        if (verdict.classification === "absent_match") {
          let repositoryId: string | null = null;
          try {
            repositoryId = readWorkspaceManifest(dbPath)?.repositoryId ?? null;
          } catch {
            repositoryId = null;
          }
          row = locateAbsent(hub, request.target, { path: dbPath, prefix: verdict.workspace.prefix, repositoryId });
        } else {
          const listed = hub.findBySlug(request.target);
          if (!listed) throw new StapleError("not_found", `No workspace "${request.target}" is on this computer's list.`);
          hub.repointPath({ slug: listed.slug, prefix: listed.prefix, path: dbPath, kind: listed.kind });
          row = hub.findBySlug(request.target)!;
        }
      } finally {
        hub.close();
      }
      const registryVersion = deps.reconcile();
      return {
        classification: verdict.classification,
        workspace: { slug: row.slug, prefix: row.prefix, dbPath: row.path, kind: row.kind },
        registryVersion,
      };
    },

    /** `POST /api/hub/discover { path }` — start a search. */
    discoverStart(body: Record<string, unknown>) {
      const path = expandHostPath(text(body, "path"));
      const probe = probeFolder(path);
      if (probe.kind === "not_found") throw new StapleError("not_found", "No folder at this path.", { field: "path", reason: "not_found" });
      if (probe.kind === "not_directory") throw new StapleError("validation", "This is a file, not a folder.", { field: "path", reason: "not_directory" });
      if (probe.kind === "denied") throw new StapleError("validation", "Staple cannot read this folder.", { field: "path", reason: "denied" });
      return { job: jobs.start(probe.path) };
    },

    /** `POST /api/hub/discover/status { id }` */
    discoverStatus(body: Record<string, unknown>) {
      return { job: jobs.view(body.id) };
    },

    /** `POST /api/hub/discover/cancel { id }` */
    discoverCancel(body: Record<string, unknown>) {
      return { job: jobs.cancel(body.id) };
    },

    /**
     * `POST /api/hub/discover/register { id, dirs }` — put the chosen workspaces a finished
     * search found on the list. Hub rows only: nothing is created, migrated or written in a
     * folder. Each is classified again against the list as it is now, so one that became
     * unregistrable since the search is refused with its reason rather than guessed at.
     */
    discoverRegister(body: Record<string, unknown>) {
      const dirs = body.dirs;
      if (!Array.isArray(dirs) || dirs.length === 0 || !dirs.every((d) => typeof d === "string")) {
        throw new BodyError("dirs must be a non-empty list of the folders to add, as the search named them.");
      }
      if (dirs.length > MAX_REGISTER_SELECTION) throw new BodyError(`At most ${MAX_REGISTER_SELECTION} folders at once.`);
      if (jobs.running(body.id)) {
        throw new StapleError("conflict", "That search is still running. Stop it, or wait for it to finish, then add what it found.", { reason: "running" });
      }
      const registered: Array<{ dir: string; slug: string; prefix: string; path: string; outcome: string }> = [];
      /** `state` says why without words: the candidate's state, or `missing` / `changed` / `failed`. */
      const failed: Array<{ dir: string; slug: string | null; state: string; reason: string }> = [];
      for (const dir of new Set(dirs as string[])) {
        const found = jobs.candidate(body.id, dir);
        if (!found) {
          failed.push({ dir, slug: null, state: "missing", reason: "This search did not find a workspace in that folder." });
          continue;
        }
        // The folder as it is now, not as the search saw it: a database swapped in between is not what was chosen.
        const now = readCandidate(dir);
        if (now === null || now.dbPath !== found.dbPath || now.slug !== found.slug || now.prefix !== found.prefix || now.layout !== found.layout) {
          failed.push({ dir, slug: found.slug, state: "changed", reason: "The workspace in this folder changed since the search. Search again." });
          continue;
        }
        const [candidate] = classifyCandidates([now], registryViewOf(deps.entries()));
        if (!candidate!.registrable) {
          failed.push({ dir, slug: candidate!.slug, state: candidate!.state, reason: candidate!.reason });
          continue;
        }
        const outcome = repairHubRegistration({ slug: candidate!.slug!, prefix: candidate!.prefix!, dbPath: candidate!.dbPath!, kind: "repo" });
        if (outcome.error) failed.push({ dir, slug: candidate!.slug, state: "failed", reason: outcome.error });
        else registered.push({ dir, slug: candidate!.slug!, prefix: candidate!.prefix!, path: outcome.pathAfter, outcome: outcome.outcome });
      }
      return { registered, failed, registryVersion: deps.reconcile() };
    },

    /** Stop every search and forget every consent (the server is closing). */
    close(): void {
      jobs.close();
      consents.clear();
    },
  };
}

/** One row of `GET /api/hub/workspaces`. */
export interface WorkspaceInventoryRow {
  slug: string;
  prefix: string;
  kind: string;
  /** The registered database; null for a row with no path on this computer. */
  path: string | null;
  /** The project folder; null for a workspace without one, and for an absent row. */
  folder: string | null;
  displayPath: string | null;
  state: "available" | "missing" | "absent" | "unreadable";
  /** Why it cannot be opened, for `unreadable`. */
  problem: string | null;
  layout: "current" | "legacy" | "global" | null;
  git: boolean;
  addedAt: string;
  lastSeenAt: string | null;
  /** Its sync connection here, and how many people share it (from the members cache; null when unknown). */
  sync: { state: string; auto: boolean; members: number | null } | null;
  /** From the workspace itself, when this server has it open. */
  tasks: number | null;
  open: number | null;
  lastActivity: string | null;
}

/** The row a list entry makes, given its store when this server has one open. */
export function inventoryRow(
  entry: WorkspaceEntry,
  opened: { store: WorkspaceStore } | { problem: string } | null,
  sync: WorkspaceInventoryRow["sync"],
  hasGit: (folder: string) => boolean,
): WorkspaceInventoryRow {
  const absent = isAbsentRow(entry);
  const folder = folderOf(entry);
  const state = absent ? "absent" : !entry.available ? "missing" : opened !== null && "problem" in opened ? "unreadable" : "available";
  let counts: { tasks: number; open: number; last: string | null } | null = null;
  if (opened !== null && "store" in opened) {
    try {
      const row = opened.store.db
        .prepare(`SELECT COUNT(*) AS tasks, SUM(CASE WHEN completed_at IS NULL AND cancelled_at IS NULL THEN 1 ELSE 0 END) AS open, MAX(updated_at) AS last FROM issues WHERE kind NOT IN ('idea', 'milestone') AND ${visibleSql(opened.store.db)}`)
        .get() as { tasks: number; open: number | null; last: string | null };
      counts = { tasks: Number(row.tasks), open: Number(row.open ?? 0), last: row.last };
    } catch {
      counts = null;
    }
  }
  return {
    slug: entry.slug,
    prefix: entry.prefix,
    kind: entry.kind,
    path: absent ? null : entry.path,
    folder,
    displayPath: folder === null ? (absent ? null : displayHostPath(entry.path)) : displayHostPath(folder),
    state,
    problem: opened !== null && "problem" in opened ? opened.problem : null,
    layout: absent ? null : entry.kind === "global" ? "global" : basename(dirname(entry.path)) === ".tasks" ? "legacy" : "current",
    git: folder !== null && state !== "missing" && hasGit(folder),
    addedAt: entry.addedAt,
    lastSeenAt: entry.lastSeenAt,
    sync,
    tasks: counts?.tasks ?? null,
    open: counts?.open ?? null,
    lastActivity: counts?.last ?? null,
  };
}
