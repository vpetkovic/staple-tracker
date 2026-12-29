import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { transaction } from "../adapters/node-sqlite.js";
import { StartupError } from "../config.js";
import { mintToken } from "../auth.js";
import { storedVocabulary, type Vocabulary } from "../vocabulary.js";

type RepoCommand =
  | { action: "create"; id: string; vocabulary: Vocabulary }
  | { action: "rotate"; id: string }
  | { action: "ls"; json: boolean };

export function parseRepo([action, ...args]: string[]): RepoCommand {
  if (action === "ls" && (!args.length || (args.length === 1 && args[0] === "--json"))) {
    return { action, json: args.length === 1 };
  }
  if (action !== "create" && action !== "rotate") {
    throw new StartupError("Use repo create, repo rotate or repo ls [--json].");
  }
  let values;
  try {
    ({ values } = parseArgs({
      args, options: { "repo-id": { type: "string" }, vocabulary: { type: "string" } },
    }));
  } catch {
    throw new StartupError("Use repo create --repo-id <uuid> --vocabulary workspace|hub or repo rotate --repo-id <uuid>.");
  }
  const id = values["repo-id"];
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) {
    throw new StartupError("Set --repo-id to the lowercase UUID from your workspace manifest or staple hub registry id.");
  }
  if (action === "rotate") {
    if (values.vocabulary !== undefined) throw new StartupError("Rotation cannot change the repository vocabulary.");
    return { action, id };
  }
  const vocabulary = storedVocabulary(values.vocabulary);
  if (!vocabulary) throw new StartupError("Set --vocabulary to workspace or hub.");
  return { action, id, vocabulary };
}

// A pipe to the operator, never a log event. Keep all guidance on stderr.
function printSecret(secret: string) {
  console.log(secret);
}

export function runRepo(db: DatabaseSync, command: RepoCommand): void {
  if (command.action === "ls") return list(db, command.json);
  const { id } = command;
  const secret = mintToken();
  const digest = createHash("sha256").update(secret).digest();
  const vocabulary = transaction(db, () => {
    const existing = db.prepare(`SELECT vocabulary,
      EXISTS(SELECT 1 FROM members WHERE repo_id = ?) AS members FROM repos WHERE repo_id = ?`).get(id, id);
    if (command.action === "create") {
      if (existing) throw new StartupError("This repository already exists. To replace its secret use repo rotate --repo-id " + id);
      db.prepare(`INSERT INTO repos (repo_id, epoch, last_seq, last_fencing_token, enroll_sha256, created_at, vocabulary)
                  VALUES (?, 1, 0, 0, ?, ?, ?)`).run(id, digest, Date.now(), command.vocabulary);
      return command.vocabulary;
    }
    if (!existing) throw new StartupError("There is no repository with this id. Run repo ls to check the id.");
    if (existing.vocabulary !== "hub" && existing.members) {
      throw new StartupError("Secret unchanged. Existing devices stay connected. This workspace requires member approval. Use staple cloud join.");
    }
    db.prepare("UPDATE repos SET enroll_sha256 = ? WHERE repo_id = ?").run(digest, id);
    return existing.vocabulary;
  });
  printSecret(secret);
  if (command.action === "rotate") process.stderr.write("The old enrollment secret expired. Existing devices stay connected.\n");
  const client = vocabulary === "hub" ? "hub registry" : "cloud";
  process.stderr.write(`On your computer, run staple ${client} connect --endpoint <your address> --token <secret>\n`);
}

function list(db: DatabaseSync, json: boolean): void {
  const rows = db.prepare(`SELECT repo_id AS id, vocabulary,
      (SELECT count(*) FROM devices d WHERE d.repo_id = r.repo_id AND revoked_at IS NULL) AS devices,
      (SELECT count(*) FROM members m WHERE m.repo_id = r.repo_id AND removed_at IS NULL) AS members,
      last_seq AS lastOperation,
      strftime('%Y-%m-%dT%H:%M:%fZ', max(created_at,
        coalesce((SELECT max(last_seen_at) FROM devices d WHERE d.repo_id = r.repo_id), 0),
        coalesce((SELECT server_ts FROM ops o WHERE o.repo_id = r.repo_id ORDER BY seq DESC LIMIT 1), 0)
      ) / 1000.0, 'unixepoch') AS lastActivity
    FROM repos r ORDER BY repo_id`).all();
  if (json) {
    process.stdout.write(JSON.stringify(rows) + "\n");
    return;
  }
  const header = ["ID", "VOCABULARY", "DEVICES", "MEMBERS", "LAST OPERATION", "LAST ACTIVITY"];
  const table = [header, ...rows.map(row => Object.values(row).map(v => String(v ?? "-")))];
  const widths = header.map((_, i) => table.reduce((n, row) => Math.max(n, row[i]!.length), 0));
  for (const row of table) process.stdout.write(row.map((v, i) => v.padEnd(widths[i]!)).join("  ").trimEnd() + "\n");
}
