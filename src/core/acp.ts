/** ACP stdio is bidirectional JSON-RPC. Only the host's session setup is changed.
 * Agent requests (including permission prompts) can reuse host request ids. */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { HARNESS_PATTERN, ACCOUNT_REF_PATTERN, PROVIDER_PATTERN, sessionRefOf } from "./telemetry/formats.js";
import { recordAcpUsage } from "./telemetry/acp-usage.js";
import { recordAgentTurn } from "./telemetry/agent-turns.js";

const aliases = new Map([
  ["claude", "claude_code"], ["claude-code", "claude_code"], ["claude-agent-acp", "claude_code"],
  ["codex-cli", "codex"], ["codex-acp", "codex"], ["codex-mcp-client", "codex"],
  ["gemini-cli", "gemini"], ["github-copilot", "copilot"], ["copilot-cli", "copilot"],
  ["qwen-code", "qwen"], ["cursor-agent", "cursor"], ["factory-droid", "droid"],
]);
const known = new Set([...aliases.values(), "opencode", "pi", "kiro", "amp", "goose", "cline", "antigravity", "kilo"]);

/** MCP clientInfo may be a generic host. Only an ACP initialize response identifies
 * an arbitrary agent. An explicit harness id always wins. */
export function agentName(name: unknown, acp = false): string | undefined {
  if (typeof name !== "string") return undefined;
  const id = name.trim().toLowerCase().replace(/\s+/g, "-");
  return aliases.get(id) ?? (known.has(id) || (acp && HARNESS_PATTERN.test(id)) ? id : undefined);
}

const identity = z.object({
  harness: z.string().regex(HARNESS_PATTERN),
  sessionRef: z.string().regex(/^[a-f0-9]{16}$/),
  model: z.string().min(1).max(256).optional(),
  provider: z.string().regex(PROVIDER_PATTERN).optional(),
  account: z.string().regex(ACCOUNT_REF_PATTERN).optional(),
});
type Identity = z.infer<typeof identity>;
export type AcpOptions = Partial<Omit<Identity, "sessionRef">>;

// The agent may start MCP before replying to session/new. Resolve the hashed id and
// current model at checkout, without keeping a raw session id or a transcript on disk.
export function bridgeIdentity(env: NodeJS.ProcessEnv): Identity | undefined {
  const key = env.STAPLE_ACP_LINK;
  if (!key || !/^[a-f0-9-]{36}$/.test(key) || !env.STAPLE_HOME) return;
  try {
    return identity.parse(JSON.parse(readFileSync(join(env.STAPLE_HOME, "acp", key), "utf8")));
  } catch {
    return undefined;
  }
}

type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as ObjectValue : {};
}
function frame(line: string): ObjectValue {
  try { return object(JSON.parse(line)); } catch { return {}; }
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}
function currentModel(data: ObjectValue): string | undefined {
  const options = Array.isArray(data.configOptions) ? data.configOptions.map(object) : [];
  return text(options.find((item) => item.category === "model" || item.id === "model")?.currentValue)
    ?? text(object(data.models).currentModelId);
}

interface Pending { method: string; session?: string; link?: string; model?: string }
interface Session { identity: Identity; link?: string; prompts: Set<unknown> }
const setup = new Set(["session/new", "session/load", "session/resume", "session/fork"]);

export class AcpBridge {
  private readonly pending = new Map<unknown, Pending>();
  private readonly sessions = new Map<string, Session>();
  private harness: string | undefined;
  private warned = false;
  private v2 = false;
  private stdio = true;

  constructor(private readonly home: string, private readonly options: AcpOptions, private readonly mcpArgs = [process.argv[1]!, "mcp"]) {
    this.harness = options.harness;
  }

  request(line: string): string {
    const msg = frame(line);
    const method = text(msg.method);
    if (!method || msg.id == null) return line;
    const params = object(msg.params);
    const session = text(params.sessionId);
    const pending: Pending = { method, session };
    if (setup.has(method)) {
      this.pending.set(msg.id, pending);
      const servers = params.mcpServers ?? [];
      if (!this.stdio || !Array.isArray(servers) || servers.some((server) => object(server).name === "staple")) return line;
      pending.link = randomUUID();
      params.mcpServers = [...servers, {
        ...(this.v2 ? { type: "stdio" } : {}),
        name: "staple", command: process.execPath, args: this.mcpArgs,
        env: [{ name: "STAPLE_HOME", value: this.home }, { name: "STAPLE_ACP_LINK", value: pending.link }],
      }];
      return JSON.stringify(msg);
    }
    if (method === "initialize" || method === "session/close" || method === "session/set_model" || method === "session/set_config_option" || method === "session/prompt") {
      pending.model = text(params.modelId);
      this.pending.set(msg.id, pending);
      const state = session && this.sessions.get(session);
      if (state && method === "session/prompt") state.prompts.add(msg.id);
    }
    return line;
  }

  observe(line: string): void {
    const msg = frame(line);
    if (msg.method === "session/update") {
      const params = object(msg.params);
      const state = this.sessions.get(text(params.sessionId) ?? "");
      if (!state) return;
      const update = object(params.update);
      if (update.sessionUpdate === "usage_update") this.capture(state, { snapshot: update, patch: this.v2 });
      if (this.v2 && update.sessionUpdate === "state_update" && update.state === "idle" && state.prompts.size) {
        state.prompts.clear();
        if (update.usage != null) this.capture(state, { usage: update.usage }, text(update.turnId) ?? text(update.requestId));
      }
      if (update.sessionUpdate === "config_option_update") this.setModel(state, currentModel(update));
      return;
    }
    if (msg.method !== undefined) return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);
    const { method, session, link } = pending;
    const result = object(msg.result);
    const state = session ? this.sessions.get(session) : undefined;
    if (msg.error) {
      if (state && method === "session/prompt") state.prompts.delete(msg.id);
      return;
    }
    if (method === "initialize") {
      this.v2 = result.protocolVersion === 2;
      // V1 requires stdio. V2 agents explicitly opt in to each transport.
      const mcp = object(object(object(result.capabilities).session).mcp);
      this.stdio = !this.v2 || (typeof mcp.stdio === "object" && mcp.stdio !== null && !Array.isArray(mcp.stdio));
      this.harness ??= agentName(object(result.agentInfo ?? result.info).name, true);
      if (!this.harness) console.error("ACP agent supplied no usable name. Set --harness ID for session attribution.");
    } else if (setup.has(method)) {
      const id = text(result.sessionId) ?? (method === "session/load" || method === "session/resume" ? session : undefined);
      if (!id || !this.harness) return;
      this.drop(id);
      const opened = { link, prompts: new Set<unknown>(), identity: {
        ...this.options, harness: this.harness, sessionRef: sessionRefOf(this.harness, id),
      } };
      this.sessions.set(id, opened);
      this.setModel(opened, currentModel(result));
    } else if (state && session) {
      if (method === "session/close") this.drop(session);
      else if (method === "session/prompt") {
        // v1 completes in the response. v2 only acknowledges here and later emits idle.
        if (!this.v2 && state.prompts.delete(msg.id) && result.usage != null) this.capture(state, { usage: result.usage }, text(result.turnId) ?? text(result.requestId) ?? text(msg.id));
      } else this.setModel(state, currentModel(result) ?? pending.model);
    }
  }

  private capture(state: Session, event: Parameters<typeof recordAcpUsage>[3], turnId?: string): void {
    try {
      // Numeric JSON-RPC ids can restart at 1 on reconnect. Prefer the provider's
      // stable turn id, otherwise mint a local id for this correlated completion.
      const requestId = "usage" in event ? turnId ?? text(object(event.usage).requestId) ?? randomUUID() : undefined;
      recordAcpUsage(this.home, state.identity.harness, state.identity.sessionRef, event, { requestId, model: state.identity.model });
      if ("usage" in event && event.usage && typeof event.usage === "object") {
        const u = event.usage as Record<string, unknown>;
        recordAgentTurn(this.home, {
          harness: state.identity.harness,
          sessionRef: state.identity.sessionRef,
          source: "acp",
          endedAt: new Date().toISOString(),
          model: state.identity.model ?? null,
          inputTokens: typeof u.inputTokens === "number" ? u.inputTokens : null,
          outputTokens: typeof u.outputTokens === "number" ? u.outputTokens : null,
          totalTokens: typeof u.totalTokens === "number" ? u.totalTokens : null,
        });
      }
    } catch { this.warn(); }
  }

  private setModel(state: Session, model?: string): void {
    if (model && model.length <= 256) state.identity.model = model;
    if (!state.link) return;
    const file = join(this.home, "acp", state.link);
    try {
      mkdirSync(join(this.home, "acp"), { recursive: true, mode: 0o700 });
      writeFileSync(file + ".tmp", JSON.stringify(state.identity), { mode: 0o600 });
      renameSync(file + ".tmp", file);
    } catch { this.warn(); }
  }

  private warn(): void {
    if (!this.warned) console.error("Staple could not record ACP metadata. The session will continue.");
    this.warned = true;
  }

  private drop(id: string): void {
    const link = this.sessions.get(id)?.link;
    this.sessions.delete(id);
    if (!link) return;
    try {
      const file = join(this.home, "acp", link);
      rmSync(file, { force: true });
      rmSync(file + ".tmp", { force: true });
    } catch { this.warn(); }
  }

  close(): void {
    for (const id of this.sessions.keys()) this.drop(id);
    this.pending.clear();
  }
}
