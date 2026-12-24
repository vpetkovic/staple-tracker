import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import { HOOK_PROVIDERS, mergeHook, type HookInstallScope, type HookProvider } from "./run-hook-providers.js";
import { managedEntry, installationId, type HookMode } from "./hook-installation.js";
import { recentSessions } from "./hook-pairing.js";
import { StapleError, nowIso } from "./types.js";

const failure = z.enum(["options", "payload", "pairing", "run", "probe"]);
export type HookFailure = z.infer<typeof failure>;
const probeRecord = z.object({
  ok: z.boolean(),
  at: z.string().datetime(),
  nonce: z.string().optional(),
  errorKind: failure.nullable().optional(),
  message: z.string().nullable().optional(),
  settingsDigest: z.string().optional(),
});
export type StoredProbe = z.infer<typeof probeRecord>;

const delivery = z.object({
  errorKind: failure.optional(),
  lastDelivery: z.string().datetime().nullable(),
  lastError: z.string().datetime().nullable(),
  lastProbe: probeRecord.nullable().optional(),
});

function logPath(provider: HookProvider, id?: string, home = stapleHome()): string {
  const suffix = id === undefined ? "" : "-" + installationId.parse(id);
  return join(home, "hook-health", provider.name + suffix + ".json");
}

export function readHookLog(provider: HookProvider, id?: string, home = stapleHome()): z.infer<typeof delivery> {
  try {
    return delivery.parse(JSON.parse(readFileSync(logPath(provider, id, home), "utf8")));
  } catch {
    return { lastDelivery: null, lastError: null, lastProbe: null };
  }
}

/** Never let a diagnostics failure affect a provider's stop decision. */
export function recordDelivery(provider: HookProvider, id: string | undefined, error?: HookFailure, home = stapleHome()): void {
  try {
    const log = readHookLog(provider, id, home);
    if (error) {
      log.lastError = nowIso();
      log.errorKind = error;
    } else log.lastDelivery = nowIso();
    writeFileAtomic(logPath(provider, id, home), JSON.stringify(log), { dirMode: 0o700 });
  } catch {
    /* machine home may be read-only */
  }
}

/** Record the outcome of an isolated local hook probe without touching live delivery timestamps. */
export function recordProbe(provider: HookProvider, id: string | undefined, probe: StoredProbe, home = stapleHome()): void {
  try {
    const log = readHookLog(provider, id, home);
    log.lastProbe = probe;
    writeFileAtomic(logPath(provider, id, home), JSON.stringify(log), { dirMode: 0o700 });
  } catch {
    /* machine home may be read-only */
  }
}

export function clearHookHealth(provider: HookProvider): void {
  const dir = join(stapleHome(), "hook-health");
  if (!existsSync(dir)) return;
  const pattern = new RegExp("^" + provider.name + "(-[a-f0-9]{32})?[.]json$");
  for (const name of readdirSync(dir)) if (pattern.test(name)) rmSync(join(dir, name), { force: true });
}

function checkAdapter(provider: HookProvider): "passed" | "failed" {
  const event = provider.parse(
    { hook_event_name: provider.event, hookEventName: provider.event, session_id: "test", conversation_id: "test", conversationId: "test", sessionId: "test" },
    {},
  );
  const result = provider.render({ action: "allow", why: "unbound", message: null });
  return event?.session === "test" && result.exitCode === 0 ? "passed" : "failed";
}

/** A settings file's bytes as one value: a probe holds for the file it ran against, and a plan for the one it showed. */
export function fileDigest(path: string): string {
  return createHash("sha256").update(existsSync(path) ? readFileSync(path, "utf8") : "__absent__").digest("hex");
}

export function readSettingsObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  let parsed: unknown;
  try {
    parsed = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    throw new StapleError("validation", `${path} is not valid JSON; nothing was written.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new StapleError("validation", `${path} does not hold a JSON object; nothing was written.`);
  }
  return parsed as Record<string, unknown>;
}

// ---------------------------------------------------------------- readiness

export type HookReadinessState =
  | "absent"
  | "unsupported"
  | "ready"
  | "needs_trust"
  | "active"
  | "bound"
  | "failing"
  | "changed"
  | "invalid"
  | "manual";

export interface HookRequirement {
  readonly id: string;
  readonly text: string;
  readonly satisfied: boolean;
}

export interface HookReadiness {
  configured: boolean;
  managed: boolean;
  state: HookReadinessState;
  mode: HookMode | "manual" | null;
  sessions: ReturnType<typeof recentSessions>;
  log: z.infer<typeof delivery>;
  /** The last local probe, while the settings file is still the one it ran against. */
  probe: StoredProbe | null;
  requirements: HookRequirement[];
  next: string;
}

/**
 * How one provider's hook stands in one settings file. The only reading: `run hook status`
 * and the web UI both answer with it, so they cannot disagree about the same hook.
 */
export function hookReadiness(provider: HookProvider, path: string | null, home = stapleHome()): HookReadiness {
  let read: HookReadiness = {
    configured: false,
    managed: false,
    state: path === null ? "unsupported" : "absent",
    mode: null,
    sessions: [],
    log: { lastDelivery: null, lastError: null },
    probe: null,
    requirements: [],
    next: "",
  };
  let pairingsUnreadable = false;
  try {
    if (path !== null && existsSync(path)) {
      const settings = readSettingsObject(path);
      const entry = managedEntry(provider, path, settings, home);
      if (entry) {
        const log = readHookLog(provider, entry.id, home);
        const current = log.lastProbe && [undefined, fileDigest(path)].includes(log.lastProbe.settingsDigest);
        read = { ...read, configured: true, managed: true, mode: entry.mode, log, probe: (current && log.lastProbe) || null };
        if (entry.mode === "assist") {
          try {
            read.sessions = recentSessions(entry.id, home);
          } catch {
            pairingsUnreadable = true;
          }
        }
      } else if (mergeHook(provider, settings, `staple run hook ${provider.command}`) === null) {
        read = { ...read, configured: true, mode: "manual", state: "manual", log: readHookLog(provider, undefined, home) };
      }
    }
  } catch (error) {
    read.state = error instanceof StapleError && error.code === "conflict" ? "changed" : "invalid";
  }
  const { lastDelivery } = read.log;
  if (read.configured && provider.name === "codex") {
    read.requirements.push({ id: "codex_trust", text: "Open Codex → /hooks and trust the Staple hook", satisfied: lastDelivery !== null });
  }
  if (read.managed) {
    // Several recent sessions are not a fault of the hook, and which one works a ticket is
    // read from the ticket's own attempt: only `pair` needs a session code (said in `next`).
    read.state =
      pairingsUnreadable ? "invalid"
      : read.probe?.ok === false || lastDeliveryFailed(read.log) ? "failing"
      : read.sessions.some((session) => session.paired) ? "bound"
      : lastDelivery !== null ? "active"
      : read.requirements.some((requirement) => !requirement.satisfied) ? "needs_trust"
      : "ready";
  }
  read.next = pairingsUnreadable
    ? "The session list (hook-pairings.json in the Staple home) can't be read, so no session can connect. Move that file aside, then end a turn. Pair again for reminders."
    : nextStep(provider, read);
  return read;
}

function lastDeliveryFailed({ lastDelivery, lastError }: z.infer<typeof delivery>): boolean {
  return lastError !== null && (lastDelivery === null || lastError >= lastDelivery);
}

function errorStep(kind: HookFailure | undefined): string {
  switch (kind) {
    case "payload":
      return "Invalid event payload. Check the client version and hook command.";
    case "run":
      return "Check the bound run with staple run status before resuming manually.";
    case "options":
      return "Check the hook command against staple run hook --help.";
    default:
      return "Last delivery reported an error. Check the workspace and session pairing before continuing manually.";
  }
}

function nextStep(provider: HookProvider, { state, mode, sessions, probe, log }: HookReadiness): string {
  const installed = probe?.ok ? "Installed and verified locally." : "Installed.";
  switch (state) {
    case "absent":
      return `Install a managed ${provider.assistDelivery ? "assist" : "observe"} hook for ${provider.label}.`;
    case "ready":
      return `${installed} Waiting for the first live turn.`;
    case "needs_trust":
      return `${installed} Review trust in /hooks, then end a turn.`;
    case "active":
      if (mode === "observe") return "Receiving turn events (observation only).";
      if (mode === "assist") {
        const from = sessions.length > 1 ? ` from ${sessions.length} recent sessions` : "";
        return `Receiving turn events${from}. A session connects to the ticket it checked out; pair another by its code: staple run hook pair --code.`;
      }
      return "Receiving turn events (Autopilot ready for bound runs).";
    case "bound":
      return "Actively paired to a ticket attempt. Use run hook unpair to end a pairing.";
    case "failing":
      return (probe?.ok === false && probe.message) || errorStep(log.errorKind);
    case "changed":
      return "The managed hook entry was edited outside Staple. Inspect the settings file or remove and reinstall.";
    case "invalid":
      return "Settings file is not valid JSON or has an unexpected hooks shape.";
    case "manual":
      if (lastDeliveryFailed(log)) return errorStep(log.errorKind);
      return "Manually configured Staple hook. Adopt it in Settings → Usage to manage modes and verify it from Staple.";
    case "unsupported":
      return "This scope is not supported for this agent.";
  }
}

export function hookHealth(provider: HookProvider, scope: HookInstallScope, dir: string, check = false) {
  const { configured, managed, state, mode, sessions, log, next } = hookReadiness(provider, provider.settingsPath(scope, dir, process.env));
  return {
    provider: provider.name,
    label: provider.label,
    scope,
    event: provider.event,
    configured,
    state,
    next: state === "absent" ? `Preview staple run hook install ${provider.name} --${scope} --${provider.assistDelivery ? "assist" : "observe"} --print` : next,
    // A hook written by hand, or installed without a mode, works bound Autopilot runs.
    mode: mode === "manual" ? ("autopilot" as const) : mode,
    pairing: provider.assistDelivery !== null,
    sessions,
    trust: "unknown",
    ...log,
    deliveryScope: managed && mode !== "autopilot" ? "installation" : "provider",
    check: check ? checkAdapter(provider) : null,
  };
}

export function hookOverview(dir: string, scope: HookInstallScope = "user", check = false, provider?: HookProvider) {
  return (provider ? [provider] : Object.values(HOOK_PROVIDERS)).map((p) => hookHealth(p, scope, dir, check));
}
