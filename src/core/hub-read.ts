import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openReadOnlyDb } from "./db.js";
import { StapleError } from "./types.js";
import { assertInTestSandbox } from "./test-sandbox.js";

/** Connections already owned by a UI server. Never close a borrowed reader. */
export interface PeerReaders {
  borrowedHub?: DatabaseSync;
  openByPath?: ReadonlyMap<string, DatabaseSync>;
}

export function openReadOnly(path: string): DatabaseSync | null {
  if (path === "" || !existsSync(path)) return null;
  try {
    assertInTestSandbox(path, "workspace database");
    return openReadOnlyDb(path);
  } catch {
    return null;
  }
}

/** This machine's hub, read-only, or null when it has none or it predates the links. */
function openHub(home: string): DatabaseSync | null {
  const db = openReadOnly(join(home, "hub.db"));
  if (db === null) return null;
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('cross_links', 'workspaces')")
      .all();
    if (tables.length === 2) return db;
  } catch {
    // Not a database this build can read: treated as no hub, below.
  }
  db.close();
  return null;
}

/**
 * Run `fn` over this machine's hub, or answer `empty` without one. The hub is optional at
 * runtime, exactly as `notifyHubResolvedSafe` treats it: a hub that cannot be opened or read
 * holds nothing back. Only explicit refusals (`StapleError`) pass through.
 */
export function withHub<T>(home: string, empty: T, fn: (hub: DatabaseSync) => T, borrowed?: DatabaseSync): T {
  let hub: DatabaseSync | null = null;
  try {
    hub = borrowed ?? openHub(home);
    return hub === null ? empty : fn(hub);
  } catch (error) {
    if (error instanceof StapleError) throw error;
    return empty;
  } finally {
    if (!borrowed) hub?.close();
  }
}
