/**
 * Unified hook management and local verification (`GET /api/hooks`, `POST /api/hooks/*`,
 * `staple run hook`, and `staple install`).
 *
 * Single source of truth for:
 *  - Planning & applying user-level hook changes (install, mode switch, remove, adopt)
 *    with single-use digest-bound consent tickets, atomic writes, and backups.
 *  - Executing a safe, side-effect-free local probe against the verified installed hook
 *    command (`STAPLE_HOOK_PROBE=<nonce>`) so installed hooks immediately report `Ready`
 *    (or `Needs trust` for Codex `/hooks`) instead of getting stuck in `Unverified`.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome, userHome as osUserHome } from "../config/home.js";
import { defaultBinDir, launcherPath } from "../install/launcher.js";
import { readHookLog, recordProbe, type HookFailure, type StoredProbe } from "./hook-health.js";
import { forgetInstall, managedEntry, rememberInstall, type HookMode } from "./hook-installation.js";
import { recentSessions } from "./hook-pairing.js";
import { shellQuote } from "./run-driver.js";
import { HOOK_PROVIDERS, mergeHook, type HookInstallScope, type HookProvider } from "./run-hook-providers.js";
import { editTarget } from "./telemetry/collection/statusline.js";
import { StapleError, nowIso } from "./types.js";

export type HookManagedMode = HookMode;
export type HookAction = "install" | "mode" | "remove" | "adopt";

export type HookReadinessState =
  | "absent"
  | "unsupported"
  | "ready"
  | "needs_trust"
  | "active"
  | "bound"
  | "ambiguous"
  | "failing"
  | "changed"
  | "invalid"
  | "manual";

export interface HookRequirement {
  readonly id: string;
  readonly text: string;
  readonly satisfied: boolean;
}

export interface HookProbeResult {
  readonly ok: boolean;
  readonly at: string;
  readonly errorKind?: string | null;
  readonly message?: string | null;
}

export interface ManagedHookRow {
  readonly provider: string;
  readonly label: string;
  readonly scope: HookInstallScope;
  readonly event: string;
  readonly detected: boolean;
  readonly settingsPath: string | null;
  readonly configured: boolean;
  readonly managed: boolean;
  readonly state: HookReadinessState;
  readonly mode: HookManagedMode | "manual" | null;
  readonly availableModes: readonly HookManagedMode[];
  readonly pairing: boolean;
  readonly sessionCount: number;
  readonly lastDelivery: string | null;
  readonly lastError: string | null;
  readonly errorKind?: string | null;
  readonly probe: HookProbeResult | null;
  readonly requirements: readonly HookRequirement[];
  readonly next: string;
}

export interface HookChangePlan {
  readonly provider: string;
  readonly label: string;
  readonly host: string;
  readonly action: HookAction;
  readonly mode: HookManagedMode | null;
  readonly path: string;
  readonly backupPath: string | null;
  readonly before: unknown;
  readonly after: unknown;
  readonly summary: string;
  readonly warnings: readonly string[];
  /** Internal digest of the target file bytes at plan time (refused if changed before apply). */
  readonly fileDigest: string;
}

export interface HookPlanTicket {
  readonly id: string;
  readonly digest: string;
  readonly expiresAt: string;
}

export interface HookApplyResult {
  readonly applied: HookAction;
  readonly backup: string | null;
  readonly probe: HookProbeResult | null;
  readonly row: ManagedHookRow;
}

const PAIRING_PROVIDERS = new Set(["claude", "codex"]);

export function pairingSupported(provider: HookProvider): boolean {
  return PAIRING_PROVIDERS.has(provider.name);
}

export function availableModesFor(provider: HookProvider): readonly HookManagedMode[] {
  return pairingSupported(provider) ? ["observe", "assist", "autopilot"] : ["observe", "autopilot"];
}

export function defaultHookModeFor(provider: HookProvider): HookManagedMode {
  return pairingSupported(provider) ? "assist" : "observe";
}

function commandWord(value: string): string {
  return /^[A-Za-z0-9_./~-]+$/.test(value) ? value : shellQuote(value);
}

function isDir(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function fileDigest(path: string): string {
  if (!existsSync(path)) return sha256("__absent__");
  return sha256(readFileSync(path, "utf8"));
}

function readSettingsObject(path: string): Record<string, unknown> {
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

/** Resolve the installed staple launcher path (or `staple` when not installed). */
export function resolveStapleCommand(env: NodeJS.ProcessEnv = process.env): string {
  const installed = launcherPath(defaultBinDir({ home: osUserHome(), platform: process.platform, env }), { platform: process.platform });
  return existsSync(installed) ? installed : "staple";
}

function providerNamed(name: string): HookProvider {
  const provider = HOOK_PROVIDERS[name];
  if (!provider || !Object.hasOwn(HOOK_PROVIDERS, name)) {
    throw new StapleError("validation", `Unknown hook provider "${name}"; one of: ${Object.keys(HOOK_PROVIDERS).join(", ")}.`);
  }
  return provider;
}

/** Extract the event array and find any legacy unmanaged staple hook entry index. */
function findUnmanagedStapleEntry(
  provider: HookProvider,
  settings: Record<string, unknown>,
): { entries: unknown[]; index: number; entry: unknown } | null {
  let parent: Record<string, unknown> = settings;
  for (const key of provider.eventPath.slice(0, -1)) {
    const next = parent[key];
    if (typeof next !== "object" || next === null || Array.isArray(next)) return null;
    parent = next as Record<string, unknown>;
  }
  const key = provider.eventPath.at(-1)!;
  const entries = parent[key];
  if (!Array.isArray(entries)) return null;
  const idx = entries.findIndex((entry) => {
    const text = JSON.stringify(entry);
    return new RegExp(`run\\s+hook\\s+${provider.command}\\b`).test(text);
  });
  return idx >= 0 ? { entries, index: idx, entry: entries[idx] } : null;
}

function commandStringOf(entry: unknown): string | null {
  if (typeof entry === "string") return entry;
  if (Array.isArray(entry)) {
    for (const item of entry) {
      const found = commandStringOf(item);
      if (found) return found;
    }
    return null;
  }
  if (entry && typeof entry === "object") {
    const record = entry as Record<string, unknown>;
    if (typeof record.command === "string") return record.command;
    if (typeof record.bash === "string") return record.bash;
    for (const val of Object.values(record)) {
      const found = commandStringOf(val);
      if (found) return found;
    }
  }
  return null;
}

/** Parse a verified managed command into `[executable, ...args]` without invoking a shell. */
function parseVerifiedCommand(command: string, provider: HookProvider, mode: HookMode, id: string): { exe: string; args: string[] } | null {
  const suffix = ` run hook ${provider.command} --${mode} ${id}`;
  const trimmed = command.trim();
  if (!trimmed.endsWith(suffix)) return null;
  const rawExe = trimmed.slice(0, trimmed.length - suffix.length).trim();
  if (!rawExe) return null;
  const unquoted =
    (rawExe.startsWith("'") && rawExe.endsWith("'")) || (rawExe.startsWith('"') && rawExe.endsWith('"'))
      ? rawExe.slice(1, -1).replace(/\\'/g, "'")
      : rawExe;
  return { exe: unquoted, args: ["run", "hook", provider.command, `--${mode}`, id] };
}

/** Provider-specific synthetic Stop payload used for isolated local probes. */
export function syntheticProbePayload(provider: HookProvider): Record<string, unknown> {
  const cwd = process.cwd();
  switch (provider.name) {
    case "antigravity":
      return {
        conversationId: "staple-probe",
        workspacePaths: [cwd],
        cwd,
        hookEventName: "Stop",
        executionNum: 0,
        terminationReason: "NO_TOOL_CALL",
        continuationActive: false,
      };
    case "cursor":
      return {
        hook_event_name: "stop",
        conversation_id: "staple-probe",
        workspace_roots: [cwd],
        status: "completed",
        loop_count: 0,
      };
    case "copilot":
      return {
        hook_event_name: "agentStop",
        sessionId: "staple-probe",
        cwd,
        stop_hook_active: false,
      };
    case "gemini":
      return {
        hook_event_name: "AfterAgent",
        session_id: "staple-probe",
        cwd,
        stop_hook_active: false,
      };
    default:
      return {
        hook_event_name: provider.event,
        session_id: "staple-probe",
        cwd,
        stop_hook_active: false,
      };
  }
}

function validProbeStdout(provider: HookProvider, stdout: string): boolean {
  const trimmed = stdout.trim();
  switch (provider.name) {
    case "antigravity":
    case "gemini": {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        return parsed.decision === "allow";
      } catch {
        return false;
      }
    }
    case "cursor": {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        return typeof parsed === "object" && parsed !== null && parsed.followup_message === undefined;
      } catch {
        return false;
      }
    }
    default:
      if (trimmed === "") return true;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        return parsed.decision !== "block";
      } catch {
        return false;
      }
  }
}

/**
 * Run a real, side-effect-free local probe of the installed managed hook command.
 * Validates the entry's SHA-256 receipt first, then executes the verified launcher directly
 * (`shell: false`) with `STAPLE_HOOK_PROBE=<nonce>`. Never touches `lastDelivery`, pairings,
 * runs, or usage records.
 */
export function probeHook(options: {
  provider: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  stapleCommand?: string;
}): HookProbeResult {
  const home = options.home ?? stapleHome();
  const env = options.env ?? process.env;
  const provider = providerNamed(options.provider);
  const settingsPath = provider.settingsPath("user", "", env);
  const at = nowIso();
  if (!settingsPath || !existsSync(settingsPath)) {
    return { ok: false, at, errorKind: "probe", message: "Hook settings file is not present." };
  }
  const digestNow = fileDigest(settingsPath);
  let managed: ReturnType<typeof managedEntry> = null;
  try {
    const settings = readSettingsObject(settingsPath);
    managed = managedEntry(provider, settingsPath, settings, home);
  } catch (error) {
    return { ok: false, at, errorKind: "probe", message: (error as Error).message };
  }
  if (!managed) {
    return { ok: false, at, errorKind: "probe", message: "No Staple-managed hook entry found to verify." };
  }
  const cmdStr = commandStringOf(managed.entry);
  const parsed = cmdStr ? parseVerifiedCommand(cmdStr, provider, managed.mode, managed.id) : null;
  if (!parsed) {
    const result: StoredProbe = { ok: false, at, errorKind: "options", message: "Managed hook command shape could not be verified.", settingsDigest: digestNow };
    recordProbe(provider, managed.id, result, home);
    return { ok: false, at, errorKind: "options", message: result.message };
  }
  const nonce = randomBytes(12).toString("hex");
  const payload = JSON.stringify(syntheticProbePayload(provider));

  // Execute the verified launcher binary directly without a shell. When this server is
  // running from a TypeScript source checkout (`tsx src/cli.ts`), confirm the configured
  // launcher path is executable (when absolute) and invoke this checkout's CLI so POC/dev
  // probes exercise the current build without overwriting the installed runtime.
  const exe = options.stapleCommand ?? parsed.exe;
  const fromSource = !options.stapleCommand && (process.argv[1]?.endsWith(".ts") ?? false);
  let spawnCmd = exe;
  let spawnArgs = parsed.args;
  if (fromSource) {
    if (exe.includes("/") || exe.includes("\\")) {
      try {
        accessSync(exe, constants.X_OK);
      } catch (err) {
        const result: StoredProbe = {
          ok: false,
          at,
          errorKind: "probe",
          message: `Configured launcher is not executable (${exe}): ${(err as Error).message}`,
          settingsDigest: digestNow,
        };
        recordProbe(provider, managed.id, result, home);
        return { ok: false, at, errorKind: "probe", message: result.message };
      }
    }
    spawnCmd = process.execPath;
    spawnArgs = ["--import", "tsx", fileURLToPath(new URL("../cli.ts", import.meta.url)), ...parsed.args];
  }
  const child = spawnSync(spawnCmd, spawnArgs, {
    input: payload,
    encoding: "utf8",
    timeout: 8000,
    maxBuffer: 64 * 1024,
    shell: false,
    env: {
      ...env,
      STAPLE_HOME: home,
      STAPLE_HOOK_PROBE: nonce,
    },
  });

  if (child.error) {
    const result: StoredProbe = {
      ok: false,
      at,
      errorKind: "probe",
      message: `Could not execute ${exe}: ${child.error.message}`,
      settingsDigest: digestNow,
    };
    recordProbe(provider, managed.id, result, home);
    return { ok: false, at, errorKind: "probe", message: result.message };
  }
  if (child.status !== 0) {
    const result: StoredProbe = {
      ok: false,
      at,
      errorKind: "probe",
      message: `Hook exited with code ${child.status}${child.stderr ? `: ${child.stderr.trim().slice(0, 160)}` : ""}`,
      settingsDigest: digestNow,
    };
    recordProbe(provider, managed.id, result, home);
    return { ok: false, at, errorKind: "probe", message: result.message };
  }
  if (!validProbeStdout(provider, child.stdout ?? "")) {
    const result: StoredProbe = {
      ok: false,
      at,
      errorKind: "payload",
      message: `Hook output did not match ${provider.label}'s allow contract.`,
      settingsDigest: digestNow,
    };
    recordProbe(provider, managed.id, result, home);
    return { ok: false, at, errorKind: "payload", message: result.message };
  }

  // Confirm the child process itself wrote our nonce into the health file (proving this binary actually ran).
  const log = readHookLog(provider, managed.id, home);
  if (log.lastProbe?.nonce !== nonce || !log.lastProbe.ok) {
    const result: StoredProbe = {
      ok: false,
      at,
      errorKind: "probe",
      message: "Hook exited 0 without acknowledging the probe (check installed staple version).",
      settingsDigest: digestNow,
    };
    recordProbe(provider, managed.id, result, home);
    return { ok: false, at, errorKind: "probe", message: result.message };
  }

  // Stamp the current settingsDigest onto the verified probe record so it stays cached until the file changes.
  const verified: StoredProbe = { ...log.lastProbe, settingsDigest: digestNow };
  recordProbe(provider, managed.id, verified, home);
  return { ok: true, at: verified.at, errorKind: null, message: null };
}

export function managedHookRow(
  provider: HookProvider,
  options: { home?: string; env?: NodeJS.ProcessEnv; autoProbe?: boolean } = {},
): ManagedHookRow {
  const home = options.home ?? stapleHome();
  const env = options.env ?? process.env;
  const detected = isDir(provider.userRoot(env));
  const settingsPath = provider.settingsPath("user", "", env);
  const availableModes = availableModesFor(provider);
  const pairing = pairingSupported(provider);

  if (settingsPath === null) {
    return {
      provider: provider.name,
      label: provider.label,
      scope: "user",
      event: provider.event,
      detected,
      settingsPath: null,
      configured: false,
      managed: false,
      state: "unsupported",
      mode: null,
      availableModes,
      pairing,
      sessionCount: 0,
      lastDelivery: null,
      lastError: null,
      errorKind: null,
      probe: null,
      requirements: [],
      next: "User scope is not supported for this agent.",
    };
  }

  let configured = false;
  let managed = false;
  let mode: HookManagedMode | "manual" | null = null;
  let state: HookReadinessState = "absent";
  let lastDelivery: string | null = null;
  let lastError: string | null = null;
  let errorKind: HookFailure | null = null;
  let probe: HookProbeResult | null = null;
  let sessionCount = 0;
  let sessions: ReturnType<typeof recentSessions> = [];
  const requirements: HookRequirement[] = [];

  try {
    if (existsSync(settingsPath)) {
      const settings = readSettingsObject(settingsPath);
      let entry: ReturnType<typeof managedEntry> = null;
      try {
        entry = managedEntry(provider, settingsPath, settings, home);
      } catch (err) {
        if (err instanceof StapleError && err.code === "conflict") {
          state = "changed";
        } else {
          throw err;
        }
      }
      if (state !== "changed") {
        if (entry) {
          configured = true;
          managed = true;
          mode = entry.mode;
          let log = readHookLog(provider, entry.id, home);
          const digestNow = fileDigest(settingsPath);
          const cachedValid = log.lastProbe && log.lastProbe.settingsDigest === digestNow;
          if (!cachedValid && options.autoProbe) {
            probeHook({ provider: provider.name, home, env });
            log = readHookLog(provider, entry.id, home);
          }
          lastDelivery = log.lastDelivery;
          lastError = log.lastError;
          errorKind = log.errorKind ?? null;
          if (log.lastProbe && (!log.lastProbe.settingsDigest || log.lastProbe.settingsDigest === digestNow)) {
            probe = {
              ok: log.lastProbe.ok,
              at: log.lastProbe.at,
              errorKind: log.lastProbe.errorKind ?? null,
              message: log.lastProbe.message ?? null,
            };
          }
          if (entry.mode === "assist") {
            sessions = recentSessions(entry.id);
            sessionCount = sessions.length;
          }
        } else if (mergeHook(provider, settings, `staple run hook ${provider.command}`) === null) {
          configured = true;
          managed = false;
          mode = "manual";
          const log = readHookLog(provider, undefined, home);
          lastDelivery = log.lastDelivery;
          lastError = log.lastError;
          errorKind = log.errorKind ?? null;
          state = "manual";
        }
      }
    }
  } catch {
    state = "invalid";
  }

  if (configured && provider.name === "codex") {
    requirements.push({
      id: "codex_trust",
      text: "Open Codex → /hooks and trust the Staple hook",
      satisfied: lastDelivery !== null,
    });
  }

  if (managed) {
    const hasDeliveryError = lastError !== null && (lastDelivery === null || lastError >= lastDelivery);
    const probeFailed = probe !== null && !probe.ok;
    const hasUnsatisfiedReq = requirements.some((req) => !req.satisfied);
    if (probeFailed || hasDeliveryError) {
      state = "failing";
    } else if (sessions.some((s) => s.paired)) {
      state = "bound";
    } else if (lastDelivery !== null) {
      // Several recent Assist sessions with none paired is not a hook fault: the hook delivers,
      // and pairing is optional. Only `pair` needs a session code then (said in `next`), so the
      // row stays `active` rather than the old `ambiguous`, which read as a warning.
      state = "active";
    } else if (hasUnsatisfiedReq) {
      state = "needs_trust";
    } else {
      state = "ready";
    }
  }

  const next = nextMessage(state, mode, provider, probe, sessions.length);
  return {
    provider: provider.name,
    label: provider.label,
    scope: "user",
    event: provider.event,
    detected,
    settingsPath,
    configured,
    managed,
    state,
    mode,
    availableModes,
    pairing,
    sessionCount,
    lastDelivery,
    lastError,
    errorKind,
    probe,
    requirements,
    next,
  };
}

function nextMessage(state: HookReadinessState, mode: HookManagedMode | "manual" | null, provider: HookProvider, probe: HookProbeResult | null, sessions = 0): string {
  switch (state) {
    case "absent":
      return `Install a managed ${defaultHookModeFor(provider)} hook for ${provider.label}.`;
    case "ready":
      return "Installed and verified locally. Waiting for the first live turn.";
    case "needs_trust":
      return "Installed and verified locally. Waiting for provider trust and first live turn.";
    case "active":
      if (mode === "observe") return "Receiving turn events (observation only).";
      if (mode === "assist") {
        return sessions > 1
          ? `Receiving turn events from ${sessions} recent sessions. To pair one with a ticket, pick it by its code: staple run hook pair --code.`
          : "Receiving turn events. Pair a session with staple run hook pair.";
      }
      return "Receiving turn events (Autopilot ready for bound runs).";
    case "bound":
      return "Actively paired to a ticket attempt.";
    case "ambiguous":
      // Not produced any more (see managedHookRow); kept so an older payload still reads.
      return "Multiple recent sessions seen; select one by --code when pairing.";
    case "failing":
      return probe && !probe.ok && probe.message ? probe.message : "Last delivery reported an error. Run Test to inspect.";
    case "changed":
      return "The managed hook entry was edited outside Staple. Inspect the settings file or remove and reinstall.";
    case "invalid":
      return "Settings file is not valid JSON or has an unexpected hooks shape.";
    case "manual":
      return "Manually configured Staple hook. Adopt it to manage modes and verify from Staple.";
    case "unsupported":
      return "User scope is not supported for this agent.";
  }
}

export function managedHookOverview(options: { home?: string; env?: NodeJS.ProcessEnv; autoProbe?: boolean } = {}): ManagedHookRow[] {
  return Object.values(HOOK_PROVIDERS).map((provider) => managedHookRow(provider, options));
}

// ------------------------------------------------------------------ plan / apply

export interface PlanHookInput {
  readonly provider: string;
  readonly action: HookAction;
  readonly mode?: HookManagedMode;
  readonly home?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly staple?: string;
}

export function planHookChange(input: PlanHookInput): HookChangePlan {
  const home = input.home ?? stapleHome();
  const env = input.env ?? process.env;
  const provider = providerNamed(input.provider);
  const settingsPath = provider.settingsPath("user", "", env);
  if (settingsPath === null) {
    throw new StapleError("validation", `${provider.label} has no user settings file.`);
  }
  const target = editTarget(settingsPath);
  if ("problem" in target) throw new StapleError("validation", target.problem);

  const settings = readSettingsObject(target.path);
  const existing = managedEntry(provider, settingsPath, settings, home);
  const unmanaged = existing ? null : findUnmanagedStapleEntry(provider, settings);
  const currentDigest = fileDigest(target.path);
  const host = hostname();
  const stapleCmd = input.staple ?? resolveStapleCommand(env);
  const backupPath = existsSync(target.path)
    ? join(home, "backups", "hooks", `${provider.name}-user-${basename(target.path)}`)
    : null;
  const warnings: string[] = [];

  const mode = input.mode ?? defaultHookModeFor(provider);
  if (input.action !== "remove" && !availableModesFor(provider).includes(mode)) {
    throw new StapleError("validation", `${provider.label} does not support "${mode}" mode (use: ${availableModesFor(provider).join(", ")}).`);
  }

  if (input.action === "install") {
    if (existing) {
      throw new StapleError("conflict", `${provider.label} already has a managed ${existing.mode} hook. Switch its mode instead.`);
    }
    if (unmanaged) {
      throw new StapleError("conflict", `${provider.label} already has a manual Staple hook. Use Adopt to manage it from Staple.`);
    }
    const previewCmd = `${commandWord(stapleCmd)} run hook ${provider.command} --${mode} <id>`;
    if (provider.name === "codex") warnings.push("Codex requires trusting new hooks in /hooks before they run.");
    if (mode === "autopilot") warnings.push("Autopilot hooks can automatically continue turns for sessions bound to a live run.");
    return {
      provider: provider.name,
      label: provider.label,
      host,
      action: "install",
      mode,
      path: target.path,
      backupPath,
      before: null,
      after: provider.entry(previewCmd),
      summary: `Install ${provider.label} user hook (${mode}).`,
      warnings,
      fileDigest: currentDigest,
    };
  }

  if (input.action === "adopt") {
    if (existing) {
      throw new StapleError("conflict", `${provider.label} is already managed by Staple (${existing.mode}).`);
    }
    if (!unmanaged) {
      throw new StapleError("not_found", `No manual Staple hook found in ${target.path} to adopt.`);
    }
    const previewCmd = `${commandWord(stapleCmd)} run hook ${provider.command} --${mode} <id>`;
    if (provider.name === "codex") warnings.push("Codex will ask you to trust the updated hook in /hooks.");
    if (mode === "autopilot") warnings.push("Autopilot hooks can automatically continue turns for sessions bound to a live run.");
    return {
      provider: provider.name,
      label: provider.label,
      host,
      action: "adopt",
      mode,
      path: target.path,
      backupPath,
      before: unmanaged.entry,
      after: provider.entry(previewCmd),
      summary: `Adopt ${provider.label}'s manual hook as a Staple-managed ${mode} hook.`,
      warnings,
      fileDigest: currentDigest,
    };
  }

  if (input.action === "mode") {
    if (!existing) {
      throw new StapleError("not_found", `${provider.label} has no managed hook installed. Install or adopt one first.`);
    }
    if (existing.mode === mode) {
      throw new StapleError("validation", `${provider.label} is already in ${mode} mode.`);
    }
    const previewCmd = `${commandWord(stapleCmd)} run hook ${provider.command} --${mode} <new-id>`;
    if (provider.name === "codex") warnings.push("Changing mode rotates the hook command; Codex will ask you to re-trust it in /hooks.");
    if (existing.mode === "assist") warnings.push("Existing Assist session pairings for this installation will be cleared.");
    if (mode === "autopilot") warnings.push("Autopilot hooks can automatically continue turns for sessions bound to a live run.");
    return {
      provider: provider.name,
      label: provider.label,
      host,
      action: "mode",
      mode,
      path: target.path,
      backupPath,
      before: existing.entry,
      after: provider.entry(previewCmd),
      summary: `Switch ${provider.label} hook from ${existing.mode} to ${mode}.`,
      warnings,
      fileDigest: currentDigest,
    };
  }

  // remove
  if (!existing) {
    throw new StapleError("not_found", `${provider.label} has no Staple-managed hook to remove.`);
  }
  if (existing.mode === "assist") warnings.push("Any active Assist session pairings for this installation will end.");
  return {
    provider: provider.name,
    label: provider.label,
    host,
    action: "remove",
    mode: null,
    path: target.path,
    backupPath,
    before: existing.entry,
    after: null,
    summary: `Remove Staple's managed ${existing.mode} hook from ${provider.label}.`,
    warnings,
    fileDigest: currentDigest,
  };
}

export function applyHookPlan(
  plan: HookChangePlan,
  options: { home?: string; env?: NodeJS.ProcessEnv; staple?: string; runProbe?: boolean } = {},
): HookApplyResult {
  const home = options.home ?? stapleHome();
  const env = options.env ?? process.env;
  const provider = providerNamed(plan.provider);
  const settingsPath = provider.settingsPath("user", "", env);
  if (settingsPath === null) throw new StapleError("validation", `${provider.label} has no user settings file.`);
  const target = editTarget(settingsPath);
  if ("problem" in target) throw new StapleError("validation", target.problem);

  if (fileDigest(target.path) !== plan.fileDigest) {
    throw new StapleError("conflict", `${target.path} changed since the plan was shown. Nothing was written. Preview the change again.`, {
      reason: "plan_changed",
    });
  }

  const settings = readSettingsObject(target.path);
  const existing = managedEntry(provider, settingsPath, settings, home);
  const stapleCmd = options.staple ?? resolveStapleCommand(env);

  let backup: string | null = null;
  let fileMode = 0o644;
  if (existsSync(target.path)) {
    fileMode = statSync(target.path).mode & 0o777;
    const dir = join(home, "backups", "hooks");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    backup = join(dir, `${nowIso().replace(/[:.]/g, "-")}-${provider.name}-user-${basename(target.path)}`);
    copyFileSync(target.path, backup);
  }

  if (plan.action === "remove") {
    if (!existing) throw new StapleError("conflict", "Managed hook is no longer present; nothing was changed.");
    existing.remove();
    writeFileAtomic(target.path, `${JSON.stringify(settings, null, 2)}\n`, { mode: fileMode });
    forgetInstall(existing.id, home);
    return { applied: "remove", backup, probe: null, row: managedHookRow(provider, { home, env }) };
  }

  const mode = plan.mode ?? defaultHookModeFor(provider);
  const oldId = existing?.id ?? null;
  if (plan.action === "mode") {
    if (!existing) throw new StapleError("conflict", "Managed hook is no longer present; nothing was changed.");
    existing.remove();
  } else if (plan.action === "adopt") {
    const unmanaged = findUnmanagedStapleEntry(provider, settings);
    if (!unmanaged) throw new StapleError("conflict", "Manual hook entry is no longer present; nothing was changed.");
    unmanaged.entries.splice(unmanaged.index, 1);
  } else if (existing) {
    throw new StapleError("conflict", "A managed hook was installed meanwhile; nothing was changed.");
  }

  const newId = randomBytes(16).toString("hex");
  const command = `${commandWord(stapleCmd)} run hook ${provider.command} --${mode} ${newId}`;
  const merged = mergeHook(provider, settings, command);
  if (merged === null) {
    throw new StapleError("conflict", "An existing stop hook prevented installing the new managed entry; nothing was changed.");
  }

  rememberInstall(provider, newId, mode, settingsPath, provider.entry(command), home);
  try {
    writeFileAtomic(target.path, `${JSON.stringify(merged, null, 2)}\n`, { mode: fileMode });
  } catch (error) {
    forgetInstall(newId, home);
    throw error;
  }
  if (oldId !== null) forgetInstall(oldId, home);

  const probe = options.runProbe === false ? null : probeHook({ provider: provider.name, home, env });
  const row = managedHookRow(provider, { home, env });
  return { applied: plan.action, backup, probe, row };
}

// ------------------------------------------------------------------ consent ticket store

export const HOOK_CONSENT_TTL_MS = 5 * 60 * 1000;
const MAX_HOOK_CONSENTS = 16;

interface StoredHookConsent {
  readonly input: Pick<PlanHookInput, "provider" | "action" | "mode">;
  readonly digest: string;
  readonly plan: HookChangePlan;
  readonly expiresAtMs: number;
}

function hookPlanDigest(plan: HookChangePlan): string {
  return sha256(
    JSON.stringify({
      provider: plan.provider,
      action: plan.action,
      mode: plan.mode,
      path: plan.path,
      fileDigest: plan.fileDigest,
      before: plan.before,
      after: plan.after,
    }),
  );
}

function constantEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export class HookConsentStore {
  private readonly tickets = new Map<string, StoredHookConsent>();

  constructor(private readonly now: () => number = Date.now) {}

  mint(plan: HookChangePlan, input: Pick<PlanHookInput, "provider" | "action" | "mode">): HookPlanTicket {
    this.sweep();
    if (this.tickets.size >= MAX_HOOK_CONSENTS) {
      const oldest = this.tickets.keys().next();
      if (!oldest.done) this.tickets.delete(oldest.value);
    }
    const id = randomBytes(32).toString("base64url");
    const digest = hookPlanDigest(plan);
    const expiresAtMs = this.now() + HOOK_CONSENT_TTL_MS;
    this.tickets.set(id, { input, digest, plan, expiresAtMs });
    return { id, digest, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  redeem(id: unknown, digest: unknown, rebuild: (input: Pick<PlanHookInput, "provider" | "action" | "mode">) => HookChangePlan): HookChangePlan {
    this.sweep();
    if (typeof id !== "string" || id === "") {
      throw new StapleError("validation", "Applying a hook change requires a consent ticket from POST /api/hooks/plan.", { reason: "consent_required" });
    }
    const stored = this.tickets.get(id);
    this.tickets.delete(id);
    if (!stored) {
      throw new StapleError("not_found", "That hook consent has expired, was already used, or the server restarted. Preview the change again.");
    }
    if (typeof digest !== "string" || !constantEqual(stored.digest, digest)) {
      throw new StapleError("validation", "The confirmation digest does not match the planned hook change.");
    }
    const fresh = rebuild(stored.input);
    if (!constantEqual(stored.digest, hookPlanDigest(fresh))) {
      throw new StapleError("conflict", "The hook settings changed while the preview was open. Preview the change again.", {
        reason: "plan_changed",
        plan: fresh,
      });
    }
    return fresh;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, item] of this.tickets) if (item.expiresAtMs <= now) this.tickets.delete(id);
  }
}
