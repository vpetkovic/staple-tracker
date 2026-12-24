import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const UPDATE_PHASES = ["download", "verify", "stage", "rehearse", "switch", "skills", "restart"] as const;
export type UpdatePhase = typeof UPDATE_PHASES[number];

const entry = z.object({
  id: z.string(), at: z.string(), trigger: z.enum(["settings", "rail", "cli", "policy", "rollback", "auto"]),
  fromVersion: z.string(), fromCommit: z.string().nullable(), toVersion: z.string(), toCommit: z.string().nullable(),
  durationMs: z.number(), outcome: z.enum(["installed", "failed", "cancelled", "rolled_back"]),
  phaseFailed: z.enum(["preflight", ...UPDATE_PHASES]).optional(), error: z.string().optional(),
  migratedWorkspaces: z.array(z.string()), skillsUpdated: z.array(z.string()), rolledBackTo: z.string().optional(),
  warnings: z.array(z.string()).optional(),
});
export type UpdateHistoryEntry = z.infer<typeof entry>;

export function appendUpdateHistory(home: string, row: UpdateHistoryEntry) {
  mkdirSync(join(home, "updates"), { recursive: true, mode: 0o700 });
  appendFileSync(join(home, "updates", "history.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 });
}

export function readUpdateHistory(home: string, options: { limit?: number } = {}): UpdateHistoryEntry[] {
  let text;
  try {
    text = readFileSync(join(home, "updates", "history.jsonl"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows: UpdateHistoryEntry[] = [];
  for (const line of text.split("\n").reverse()) {
    if (rows.length >= (options.limit ?? Infinity)) break;
    if (!line.trim()) continue;
    try {
      const result = entry.safeParse(JSON.parse(line));
      if (result.success) rows.push(result.data);
    } catch { /* A torn line must not hide older records. */ }
  }
  return rows;
}
