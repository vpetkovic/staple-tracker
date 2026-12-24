import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import { HOOK_PROVIDERS, mergeHook, type HookInstallScope, type HookProvider } from "./run-hook-providers.js";
import { managedEntry, installationId, type HookMode } from "./hook-installation.js";
import { recentSessions } from "./hook-pairing.js";
import { nowIso } from "./types.js";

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

export function hookHealth(provider: HookProvider, scope: HookInstallScope, dir: string, check = false) {
  const path = provider.settingsPath(scope, dir, process.env);
  let log: z.infer<typeof delivery> = { lastDelivery: null, lastError: null };
  let sessions: ReturnType<typeof recentSessions> = [];
  let mode: HookMode | "autopilot" | null = null;
  let configured = false;
  let state = path === null ? "unsupported" : "absent";
  try {
    if (path && existsSync(path)) {
      const raw = readFileSync(path, "utf8").trim();
      const settings = z.record(z.string(), z.unknown()).parse(JSON.parse(raw || "{}"));
      const managed = managedEntry(provider, path, settings);

      configured = managed !== null || mergeHook(provider, settings, "staple run hook " + provider.command) === null;
      if (configured) {
        log = readHookLog(provider, managed?.id);
        if (managed?.mode === "assist") sessions = recentSessions(managed.id);
        mode = managed?.mode ?? "autopilot";
        state = !log.lastDelivery ? "unverified" : Date.now() - Date.parse(log.lastDelivery) > 86400000 ? "stale" : "observed";
        if (state === "observed" && sessions.length > 1) state = "ambiguous";
        if (sessions.some((row) => row.paired)) state = "bound";
        if (log.lastError && (!log.lastDelivery || log.lastError >= log.lastDelivery)) state = "error";
      }
    }
  } catch {
    state = "invalid";
  }
  const pairing = provider.name === "claude" || provider.name === "codex";
  function nextStep(): string {
    switch (state) {
      case "invalid":
        return "Check the settings format and whether the managed entry was changed.";
      case "unsupported":
        return "Choose a supported scope or continue manually.";
      case "absent":
        return `Preview staple run hook install ${provider.name} --${scope} --observe --print`;
      case "bound":
        return "Use run hook unpair to end a pairing.";
      case "ambiguous":
        return "Choose the intended session with --code. The directory alone is ambiguous.";
      case "observed":
        if (mode === "observe") return "Observation only. No tasks are changed.";
        if (mode === "assist")
          return sessions.length ? "Choose a recent session with run hook pair and --code." : "End a new turn to get a fresh session code.";
        return "Check the session binding before continuing.";
      case "error":
        if (log.errorKind === "payload") return "Invalid event payload. Check the client version and hook command.";
        if (log.errorKind === "run") return "Check the bound run with staple run status before resuming manually.";
        if (log.errorKind === "options") return "Check the hook command against staple run hook --help.";
        return "Check the workspace and session pairing before continuing manually.";
      default:
        return (provider.name === "codex" ? "Review trust in /hooks. " : "") + "End a turn and check delivery again.";
    }
  }
  return {
    provider: provider.name,
    label: provider.label,
    scope,
    event: provider.event,
    configured,
    state,
    next: nextStep(),
    mode,
    pairing,
    sessions,
    trust: "unknown",
    ...log,
    deliveryScope: mode && mode !== "autopilot" ? "installation" : "provider",
    check: check ? checkAdapter(provider) : null,
  };
}

export function hookOverview(dir: string, scope: HookInstallScope = "user", check = false, provider?: HookProvider) {
  return (provider ? [provider] : Object.values(HOOK_PROVIDERS)).map((p) => hookHealth(p, scope, dir, check));
}
