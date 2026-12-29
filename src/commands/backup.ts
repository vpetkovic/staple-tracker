import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { exportWorkspace, restoreWorkspace } from "../core/workspace-backup.js";
import { StapleError } from "../core/types.js";

function counts({ tickets, attachments, missing }: { tickets: number; attachments: number; missing: number }): string {
  return `${tickets} ticket${tickets === 1 ? "" : "s"}, ${attachments} attachment${attachments === 1 ? "" : "s"}` +
    (missing ? ` (${missing} without bytes on this computer)` : "");
}

export function runBackupCommand(args: string[]): void {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      db: { type: "string" }, ws: { type: "string" }, json: { type: "boolean" },
      force: { type: "boolean" }, into: { type: "string" }, yes: { type: "boolean" },
    },
  });
  if (process.env.STAPLE_AGENT !== undefined) {
    throw new StapleError("forbidden", "Only a person can export or restore a workspace backup.");
  }
  const [verb, name] = positionals;
  if (positionals.length !== 2 || !name || values.db === "" || values.ws === "" || (verb !== "export" && verb !== "restore") ||
      (verb === "export" ? values.yes || values.into !== undefined : values.force || values.into === "")) {
    throw new StapleError("validation", "Use staple backup export <file> [--force] or staple backup restore <file> [--into <dir>] [--yes].");
  }
  const file = resolve(name);
  try {
    if (verb === "export") {
      const saved = exportWorkspace(file, values);
      const notice = "Keep this file private. It contains the whole workspace database, including all local attachment bytes. " +
        "It excludes files beside the database, such as run logs, briefs and the repository manifest." +
        (saved.restricted ? "" : " File permissions could not be verified. This file may be readable by others.");
      if (values.json) console.log(JSON.stringify({ ...saved, notice }));
      else console.log(`Saved ${file} (${saved.size} bytes, ${counts(saved.contents)}).\n${notice}`);
      return;
    }
    const result = restoreWorkspace(file, values);
    const { source, current, address, safety, preview } = result;
    const reset = "Staple resets local sync history, pending operations, conflicts, leases, devices and incoming feed data. " +
      "The next connection starts fresh.";
    const next = preview ? "Nothing changed. Repeat with --yes to restore."
      : "Refresh open views to see the restored workspace." +
        (result.restricted ? "" : " File permissions could not be verified. The saved file may be readable by others.");
    if (preview) process.exitCode = 2;
    if (values.json) console.log(JSON.stringify({ ...result, reset, next }));
    else {
      console.log(`${preview ? "Restore preview" : "Restored"} from ${file} (file modified ${result.modified}).`);
      console.log(`Backup: ${source.slug}, schema ${source.schema}, ${counts(source)}.`);
      console.log(`Destination: ${result.path} (${address.slug}, ${address.prefix}).`);
      if (current && safety) {
        console.log(`${preview ? "Will replace" : "Replaced"} ${counts(current)}. Local changes absent from the backup will only remain in the safety snapshot.`);
        console.log(preview ? `Safety snapshot folder: ${dirname(safety)}` : `Safety snapshot: ${safety}`);
      } else if (result.adopting) console.log("Using the existing repository identity. No database to replace.");
      else console.log("A new workspace with its own repository identity. No existing data to replace.");
      if (source.prefix !== address.prefix) console.log(`Ticket and idea prefixes change from ${source.prefix} to ${address.prefix}.`);
      console.log(reset);
      console.log(next);
    }
  } catch (error) {
    if (error instanceof StapleError) {
      if (error.code === "validation") throw new StapleError("conflict", error.message);
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    if ([5, 6].includes((error as { errcode?: number }).errcode ?? 0)) {
      throw new StapleError("conflict", "Workspace busy. Wait for the other writer to finish and try again.");
    }
    throw new StapleError("conflict", `Could not ${verb} the SQLite workspace backup ${file}: ${detail}.`);
  }
}
