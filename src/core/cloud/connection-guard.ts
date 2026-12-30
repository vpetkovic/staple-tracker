import { existsSync } from "node:fs";
import { join } from "node:path";
import { openSqlite } from "../sqlite.js";
import { StapleError } from "../types.js";
import { credentialDir } from "./credential-store.js";

/**
 * All checkouts use the same connection. A read transaction spans the request AND
 * its local acknowledgement. Only a move needs exclusive access. A separate,
 * empty SQLite file keeps network waits out of the workspace's write path. Leave
 * the file in place: unlinking a locked inode would let a second process pass.
 * SQLite releases the locks even on a kill.
 */
export function connectionGuard(home: string, repositoryId: string, exclusive = false) {
  const dir = credentialDir(home);
  if (!exclusive && !existsSync(join(dir, repositoryId + ".json"))) return null;
  const db = openSqlite(join(dir, repositoryId + ".lock"));
  try {
    // BEGIN alone is deferred until the first actual read.
    db.exec(exclusive ? "BEGIN EXCLUSIVE" : "BEGIN; SELECT * FROM sqlite_schema");
    return { [Symbol.dispose]() { db.close(); } };
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    throw new StapleError("conflict",
      "This connection is in use. Wait for the sync, lease renewal or move in progress to finish and try again.");
  }
}
