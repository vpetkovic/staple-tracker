/**
 * Bounded LRU cache for open MCP workspace handles + persistent Hub handle with
 * filesystem `(dev, ino)` validation.
 *
 * Prevents two long-running MCP server hazards:
 *  1. Unbounded SQLite handle / file descriptor / page-cache RSS leaks when an MCP
 *     session touches many workspaces over its lifetime.
 *  2. Silently serving stale data from an unlinked inode after a workspace DB or
 *     `hub.db` is deleted or replaced on disk.
 *
 * Handles touched inside an active tool call (`runWithCallScope`) are pinned for the
 * duration of that call (sync or async) and any excess handles are evicted as soon as
 * the call completes, so multi-workspace calls (such as `attention({ hub: true })`)
 * never have a handle closed out from under them.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { Hub } from "./core/hub.js";
import type { PeerReaders } from "./core/hub-read.js";
import { readWorkspaceManifest } from "./core/repo-identity.js";
import type { OpenedWorkspace } from "./core/workspace.js";

/** Maximum number of simultaneously cached workspace SQLite connections in MCP. */
export const MAX_OPEN_WORKSPACES = 16;

interface CachedWorkspace {
  readonly opened: OpenedWorkspace;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly repositoryId: string | null;
  readonly aliases: Set<string>;
}

interface CachedHub {
  readonly hub: Hub;
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

export interface WorkspaceCacheOptions {
  readonly maxOpen?: number;
  readonly resolve: (ws?: string) => OpenedWorkspace;
  readonly isRepositoryBusy?: (repositoryId: string) => boolean;
}

function statIdentity(filePath: string): { dev: bigint; ino: bigint } | null {
  const info = statSync(filePath, { throwIfNoEntry: false, bigint: true });
  return info ? { dev: info.dev, ino: info.ino } : null;
}

export class McpWorkspaceCache {
  private readonly maxOpen: number;
  private readonly byPath = new Map<string, CachedWorkspace>();
  private readonly byAlias = new Map<string, string>();
  private readonly pinnedCounts = new Map<string, number>();
  private readonly callStorage = new AsyncLocalStorage<Set<string>>();
  private cachedHub: CachedHub | null = null;

  constructor(private readonly options: WorkspaceCacheOptions) {
    this.maxOpen = Math.max(1, options.maxOpen ?? MAX_OPEN_WORKSPACES);
  }

  /** Number of currently open cached workspace handles. */
  get openCount(): number {
    return this.byPath.size;
  }

  /** Run a tool callback with per-call handle pinning and post-call LRU eviction. */
  runWithCallScope<T>(fn: () => T): T {
    const touched = new Set<string>();
    const release = () => {
      for (const dbPath of touched) {
        const next = (this.pinnedCounts.get(dbPath) ?? 1) - 1;
        if (next <= 0) this.pinnedCounts.delete(dbPath);
        else this.pinnedCounts.set(dbPath, next);
      }
      touched.clear();
      this.evictExcess();
    };

    return this.callStorage.run(touched, () => {
      let result: T;
      try {
        result = fn();
      } catch (error) {
        release();
        throw error;
      }
      if (result instanceof Promise) {
        return result.finally(release) as T;
      }
      release();
      return result;
    });
  }

  private pinForCurrentCall(dbPath: string): void {
    const touched = this.callStorage.getStore();
    if (!touched || touched.has(dbPath)) return;
    touched.add(dbPath);
    this.pinnedCounts.set(dbPath, (this.pinnedCounts.get(dbPath) ?? 0) + 1);
  }

  private isEntryAlive(entry: CachedWorkspace): boolean {
    if (!entry.opened.store.db.isOpen) return false;
    const identity = statIdentity(entry.opened.dbPath);
    return identity !== null && identity.dev === entry.dev && identity.ino === entry.ino;
  }

  private isProtected(dbPath: string, entry: CachedWorkspace): boolean {
    if ((this.pinnedCounts.get(dbPath) ?? 0) > 0) return true;
    if (entry.opened.store.inReadScope) return true;
    if (entry.repositoryId && this.options.isRepositoryBusy?.(entry.repositoryId)) return true;
    return false;
  }

  private dropEntry(dbPath: string, closeHandle = true): void {
    const entry = this.byPath.get(dbPath);
    if (!entry) return;
    this.byPath.delete(dbPath);
    for (const alias of entry.aliases) {
      if (this.byAlias.get(alias) === dbPath) this.byAlias.delete(alias);
    }
    if (closeHandle && entry.opened.store.db.isOpen) {
      try {
        entry.opened.store.db.close();
      } catch {
        // already closed or discarding stale handle
      }
    }
  }

  private touch(dbPath: string, entry: CachedWorkspace): void {
    this.byPath.delete(dbPath);
    this.byPath.set(dbPath, entry);
  }

  evictExcess(keepPath?: string): void {
    if (this.byPath.size <= this.maxOpen) return;
    for (const [dbPath, entry] of [...this.byPath.entries()]) {
      if (this.byPath.size <= this.maxOpen) break;
      if (dbPath === keepPath) continue;
      if (this.isProtected(dbPath, entry)) continue;
      this.dropEntry(dbPath, true);
    }
  }

  /** Resolve (and cache) the workspace for `ws`, verifying on-disk file existence + `(dev, ino)`. */
  workspaceFor(ws?: string): OpenedWorkspace {
    const alias = ws ?? "";
    const cachedPath = this.byAlias.get(alias);
    if (cachedPath !== undefined) {
      const entry = this.byPath.get(cachedPath);
      if (entry && this.isEntryAlive(entry)) {
        this.touch(cachedPath, entry);
        this.pinForCurrentCall(cachedPath);
        return entry.opened;
      }
      // File was deleted, replaced on disk, or handle was closed: evict immediately and re-resolve.
      if (entry) this.dropEntry(cachedPath, !this.isProtected(cachedPath, entry));
      else this.byAlias.delete(alias);
    }

    const opened = this.options.resolve(ws);
    const dbPath = opened.dbPath;
    const existing = this.byPath.get(dbPath);
    if (existing) {
      if (this.isEntryAlive(existing)) {
        try {
          opened.store.db.close();
        } catch {
          /* ignore */
        }
        existing.aliases.add(alias);
        this.byAlias.set(alias, dbPath);
        this.touch(dbPath, existing);
        this.pinForCurrentCall(dbPath);
        return existing.opened;
      }
      this.dropEntry(dbPath, !this.isProtected(dbPath, existing));
    }

    const identity = statIdentity(dbPath);
    let repositoryId: string | null = null;
    try {
      repositoryId = readWorkspaceManifest(dbPath)?.repositoryId ?? null;
    } catch {
      repositoryId = null;
    }
    const entry: CachedWorkspace = {
      opened,
      dev: identity?.dev ?? 0n,
      ino: identity?.ino ?? 0n,
      repositoryId,
      aliases: new Set([alias]),
    };
    this.byPath.set(dbPath, entry);
    this.byAlias.set(alias, dbPath);
    this.pinForCurrentCall(dbPath);
    this.evictExcess(dbPath);
    return opened;
  }

  /** Lazy persistent `Hub` handle, automatically reopened if `STAPLE_HOME` or file `(dev, ino)` changes. */
  sharedHub(): Hub {
    const targetPath = Hub.hubPath();
    if (this.cachedHub) {
      const info = statIdentity(targetPath);
      const alive =
        this.cachedHub.hub.db.isOpen &&
        this.cachedHub.path === targetPath &&
        info !== null &&
        info.dev === this.cachedHub.dev &&
        info.ino === this.cachedHub.ino;
      if (alive) return this.cachedHub.hub;
      try {
        this.cachedHub.hub.close();
      } catch {
        /* already closed */
      }
      this.cachedHub = null;
    }
    const hub = Hub.open();
    const info = statIdentity(targetPath);
    this.cachedHub = {
      hub,
      path: targetPath,
      dev: info?.dev ?? 0n,
      ino: info?.ino ?? 0n,
    };
    return hub;
  }

  sharedHubSafe(): Hub | null {
    try {
      return this.sharedHub();
    } catch {
      return null;
    }
  }

  /** Borrowed readers (`borrowedHub` + currently open alive workspace DBs) for read helpers. */
  peerReaders(): PeerReaders {
    const openByPath = new Map<string, DatabaseSync>();
    for (const [dbPath, entry] of this.byPath) {
      if (entry.opened.store.db.isOpen) openByPath.set(dbPath, entry.opened.store.db);
    }
    return {
      borrowedHub: this.sharedHubSafe()?.db,
      openByPath,
    };
  }

  /** Drop every cached workspace handle and close the persistent hub handle. */
  reset(): void {
    for (const dbPath of [...this.byPath.keys()]) {
      this.dropEntry(dbPath, true);
    }
    this.byAlias.clear();
    if (this.cachedHub) {
      try {
        this.cachedHub.hub.close();
      } catch {
        /* already closed */
      }
      this.cachedHub = null;
    }
  }
}
