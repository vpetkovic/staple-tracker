import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { stagingDir } from "../../install/types.js";
import { openReadOnlyDb } from "../db.js";
import { ALLOW_SCHEMA_UPGRADE } from "../migrations/runner.js";
import {
  HUB_TARGET, WORKSPACE_TARGET, hubSchemaState, migrateHub, migrateWorkspace, openForMigration, workspaceSchemaState,
} from "../schema.js";
import { assertInTestSandbox } from "../test-sandbox.js";
import { StapleError } from "../types.js";

export interface SchemaDelta {
  kind: "hub" | "workspace";
  slug: string;
  path: string;
  fromSchema: number;
  toSchema: number;
  sizeBytes: number;
}

/** The staged CLI only opens the explicitly named copy. No workspace resolution, registration or sync. */
export function migrateCheck(path: string, hub: boolean) {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new StapleError("validation", "migrate-check requires an existing database file.");
  }
  const db = openForMigration(path, hub ? HUB_TARGET : WORKSPACE_TARGET);
  try {
    const inspect = hub ? hubSchemaState : workspaceSchemaState;
    const fromSchema = inspect(db).current;
    if (hub) migrateHub(db);
    else migrateWorkspace(db);
    const rows = db.prepare("PRAGMA integrity_check").all();
    const { current, latest } = inspect(db);
    if (current !== latest || rows.length !== 1 || rows[0]?.integrity_check !== "ok") {
      throw new StapleError("conflict", "Migration did not reach the expected schema or failed integrity_check.");
    }
    return { ok: true, fromSchema, toSchema: current, integrity: "ok" };
  } finally {
    db.close();
  }
}

export function rehearseMigrations(options: {
  home: string;
  stagedEntrypoint: string;
  databases: readonly SchemaDelta[];
  timeoutMs?: number;
}): string[] {
  const affected = options.databases.filter(d => d.fromSchema < d.toSchema);
  if (!affected.length) return [];
  const parent = join(stagingDir(options.home), "rehearsal");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const root = mkdtempSync(join(parent, "check-"));
  try {
    for (const [index, delta] of affected.entries()) {
      const copy = join(root, index + ".db");
      assertInTestSandbox(delta.path);
      const source = openReadOnlyDb(delta.path);
      try {
        source.prepare("VACUUM INTO ?").run(copy);
      } finally {
        source.close();
      }
      const args = [options.stagedEntrypoint, "migrate-check", "--db", copy, "--json"];
      if (delta.kind === "hub") args.push("--hub");
      const result = spawnSync(process.execPath, args, {
        env: { ...process.env, [ALLOW_SCHEMA_UPGRADE]: copy },
        timeout: options.timeoutMs ?? 120_000, killSignal: "SIGKILL", encoding: "utf8", cwd: root,
      });
      let report;
      try { report = JSON.parse(result.stdout); } catch { /* Missing or malformed output fails closed. */ }
      if (result.error || result.status !== 0 || report?.ok !== true || report.integrity !== "ok" ||
          report.fromSchema !== delta.fromSchema || report.toSchema !== delta.toSchema) {
        const detail = result.error?.message || result.stderr?.trim() || "unexpected schema or integrity report";
        throw new StapleError("conflict", "Migration rehearsal failed for " + delta.slug + ": " + detail);
      }
    }
    return affected.filter(d => d.kind === "workspace").map(d => d.slug);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
