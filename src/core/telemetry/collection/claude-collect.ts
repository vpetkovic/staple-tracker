import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../../config/atomic.js";
import { readConfig } from "../../../config/file.js";
import { claudeBindingFor, claudeConfigDir, expandHomePath } from "../bindings.js";
import { isKnownBinding } from "../config.js";
import { scanClaudeTranscript } from "../sources/claude-transcript.js";
import { recordUsageRequests, recordUsageSessionCosts } from "../usage-ledger.js";
import { acquireLockFile, DEFAULT_MAX_FILES, type CollectOptions } from "./codex-collect.js";
import { fileCursor, fileKey, jsonlFiles, resumeOffset, type FileCursor } from "./file-cursor.js";

export function collectClaudeTranscripts(home: string, options: CollectOptions = {}) {
  const summary = { scanned: 0, changed: 0, ingested: 0, failed: 0 };
  const lock = join(home, "telemetry", "claude-collect.lock");
  const cursor = join(home, "telemetry", "claude-cursor.json");
  const config = readConfig(home).config.telemetry;
  if (!config.budgetCapture) return summary;
  const release = acquireLockFile(lock, Date.now());
  if (!release) return summary;
  try {
    let previous: Record<string, FileCursor> = {};
    try { previous = JSON.parse(readFileSync(cursor, "utf8")).files ?? {}; } catch { /* replay */ }
    const files: Record<string, FileCursor> = {};
    const roots = new Set([claudeConfigDir(options.env)]);
    for (const binding of config.bindings.filter(isKnownBinding)) {
      if (binding.source === "claude_code_statusline") roots.add(expandHomePath(binding.configDir));
    }
    const changed: Array<{ path: string; root: string; key: string; entry: FileCursor }> = [];
    for (const root of roots) {
      for (const path of jsonlFiles(join(root, "projects"))) {
        const key = fileKey(path);
        const prior = previous[key];
        if (prior) files[key] = prior;
        let stat;
        try { stat = statSync(path); } catch { continue; }
        summary.scanned++;
        if (prior?.size === stat.size && prior.mtimeMs === stat.mtimeMs) continue;
        changed.push({ path, root, key, entry: { size: stat.size, mtimeMs: stat.mtimeMs } });
      }
    }
    summary.changed = changed.length;
    changed.sort((a, b) => b.entry.mtimeMs - a.entry.mtimeMs);
    for (const { path, root, key, entry } of changed.slice(0, options.maxFiles ?? DEFAULT_MAX_FILES)) {
      try {
        const offset = resumeOffset(path, previous[key], entry.size) ?? 0;
        const scan = scanClaudeTranscript(path, offset, new Date(entry.mtimeMs).toISOString());
        if (!recordUsageRequests(home, scan.requests, undefined, claudeBindingFor(config, root)) || !recordUsageSessionCosts(home, scan.sessionCosts)) {
          summary.failed++;
          continue;
        }
        files[key] = fileCursor(path, entry, scan.completeBytes);
        summary.ingested++;
      } catch { summary.failed++; }
    }
    writeFileAtomic(cursor, JSON.stringify({ version: 1, files }), { mode: 0o600 });
    return summary;
  } finally { release(); }
}
