#!/usr/bin/env node
/**
 * Move attachment bytes already stored in the sync database into the blob store.
 *
 * An operator's one-off, run once after a Worker with the `BLOBS` binding is deployed (README.md,
 * "Attachment bytes in R2"). The work is `blob-migration.js`; this file only gets it a D1 and an R2
 * binding, through Wrangler's `getPlatformProxy`:
 *
 *   node scripts/migrate-blobs.mjs                      dry run, local state (`npm run dev`'s)
 *   node scripts/migrate-blobs.mjs --apply              write, local state
 *   node scripts/migrate-blobs.mjs -c wrangler.local.toml --remote            dry run, PRODUCTION
 *   node scripts/migrate-blobs.mjs -c wrangler.local.toml --remote --apply    write, PRODUCTION
 *
 * Options: `--repo <repositoryId>` limits it to one repository; `--page-size <n>` rows per query.
 *
 * A dry run reads, verifies and counts, and writes nothing. A real run writes each file to R2
 * before it rewrites the row that carried it, so stopping it at any point loses nothing, and
 * running it again carries on with what is left.
 *
 * `--remote` binds the real database and bucket named in the config. Wrangler marks a binding
 * remote with `remote = true`, which the deploy config does not carry, so this writes a copy of
 * the config with it added next to the original and deletes it on exit.
 *
 * Plain Node, no build step: `blob-migration.js` is JavaScript typed in JSDoc.
 */
import { rm, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { getPlatformProxy } from "wrangler";
import { migrateAttachmentBytes } from "./blob-migration.js";

const { values } = parseArgs({
  options: {
    config: { type: "string", short: "c", default: "wrangler.toml" },
    remote: { type: "boolean", default: false },
    apply: { type: "boolean", default: false },
    repo: { type: "string" },
    "page-size": { type: "string" },
  },
});

const config = resolve(values.config);
const configPath = values.remote ? await remoteCopy(config) : config;
const where = values.remote ? `REMOTE resources named in ${values.config}` : "local state (.wrangler/state)";
console.log(`${values.apply ? "APPLY" : "DRY RUN"} against ${where}${values.repo ? `, repository ${values.repo}` : ""}`);

const proxy = await getPlatformProxy({ configPath, remoteBindings: values.remote });
try {
  const { DB, BLOBS } = proxy.env;
  if (!DB || !BLOBS) throw new Error(`${values.config} must bind both DB and BLOBS`);
  const report = await migrateAttachmentBytes(
    { DB, BLOBS },
    {
      apply: values.apply,
      repoId: values.repo,
      pageSize: values["page-size"] ? Number(values["page-size"]) : undefined,
      onSkip: (table, key, reason) => console.log(`  skipped ${table} ${key}: ${reason}`),
    },
  );
  for (const [name, table] of [["ops", report.ops], ["fold_versions", report.foldVersions], ["backups", report.backups]]) {
    console.log(`  ${name.padEnd(14)} rows ${table.rows}, files ${table.files}, skipped ${table.skipped}, ${mb(table.bytesFreed)}`);
  }
  // An estimate of the payload bytes the rewritten rows no longer hold, not D1's reported size.
  console.log(`${values.apply ? "Freed" : "Would free"} about ${mb(report.bytesFreed)} of attachment payload (estimate) from D1 rows.`);
  if (!values.apply) console.log("Nothing was written. Run again with --apply to move them.");
} finally {
  await proxy.dispose();
  if (configPath !== config) await rm(configPath, { force: true });
}

function mb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The config, with `remote = true` on the DB and BLOBS bindings, beside the original. */
async function remoteCopy(path) {
  const text = await readFile(path, "utf8");
  let marked = 0;
  const lines = text.split("\n").flatMap((line) => {
    if (!/^\s*binding\s*=\s*"(DB|BLOBS)"\s*$/.test(line)) return [line];
    marked += 1;
    return [line, "remote = true"];
  });
  if (marked !== 2) throw new Error(`${path} must declare both a DB and a BLOBS binding`);
  const copy = join(dirname(path), `.migrate-blobs.${process.pid}.toml`);
  await writeFile(copy, lines.join("\n"));
  return copy;
}
