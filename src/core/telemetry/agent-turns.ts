/**
 * Machine-local append-only log of agent turn observations (`<home>/telemetry/agent-turns.jsonl`).
 *
 * Written fail-open from Stop hooks (`commands/run-hook.ts`) and ACP turn completions
 * (`core/acp.ts`) whenever `telemetry.budgetCapture` is enabled. Never stores raw session
 * identifiers, prompts, or working-directory paths — only canonical harness names, hashed
 * `sessionRef`, timestamp, optional validated model, and optional measured token/cost figures.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readConfig } from "../../config/file.js";

export interface AgentTurnRecord {
  readonly harness: string;
  readonly sessionRef: string;
  readonly source: "hook" | "acp";
  readonly endedAt: string;
  readonly model?: string | null;
  readonly inputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly totalTokens?: number | null;
  readonly costAmount?: number | null;
  readonly costCurrency?: string | null;
}

const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export function agentTurnsPath(home: string): string {
  return join(home, "telemetry", "agent-turns.jsonl");
}

/** Fail-open append behind `telemetry.budgetCapture` consent. */
export function recordAgentTurn(home: string, turn: AgentTurnRecord): void {
  try {
    if (!readConfig(home).config.telemetry.budgetCapture) return;
    const path = agentTurnsPath(home);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${JSON.stringify(turn)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    /* never block or fail a hook/ACP turn on telemetry I/O */
  }
}

export function readAgentTurns(home: string, sinceMs?: number): AgentTurnRecord[] {
  const path = agentTurnsPath(home);
  if (!existsSync(path)) return [];
  const cutoff = sinceMs ?? Date.now() - RETENTION_MS;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const out: AgentTurnRecord[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<AgentTurnRecord>;
      if (typeof parsed.harness !== "string" || typeof parsed.sessionRef !== "string" || typeof parsed.endedAt !== "string") continue;
      if (parsed.source !== "hook" && parsed.source !== "acp") continue;
      const ts = Date.parse(parsed.endedAt);
      if (!Number.isFinite(ts) || ts < cutoff) continue;
      out.push({
        harness: parsed.harness,
        sessionRef: parsed.sessionRef,
        source: parsed.source,
        endedAt: parsed.endedAt,
        model: typeof parsed.model === "string" ? parsed.model : null,
        inputTokens: typeof parsed.inputTokens === "number" ? parsed.inputTokens : null,
        outputTokens: typeof parsed.outputTokens === "number" ? parsed.outputTokens : null,
        totalTokens: typeof parsed.totalTokens === "number" ? parsed.totalTokens : null,
        costAmount: typeof parsed.costAmount === "number" ? parsed.costAmount : null,
        costCurrency: typeof parsed.costCurrency === "string" ? parsed.costCurrency : null,
      });
    } catch {
      /* ignore malformed line */
    }
  }
  return out;
}
