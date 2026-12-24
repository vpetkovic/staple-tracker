/**
 * Machine defaults applied by `staple install --yes`:
 *
 *  1. Local usage capture (`telemetry.budgetCapture`) is enabled in `<home>/config.json`
 *     when the user has not already configured `telemetry`. Network live polling (`livePolling`)
 *     stays opt-in under Plan limits. An existing `telemetry` block is left untouched so
 *     upgrades never overwrite an explicit opt-out.
 *  2. User-level agent hooks are installed for each supported agent CLI whose user config
 *     directory already exists on this machine (`~/.claude`, `~/.codex`, etc.), and whose
 *     executable does where that directory proves nothing (`HookProvider.executable`):
 *     `--assist` where the provider supports it and `--observe` for the rest. Existing
 *     managed or manual hooks are left untouched, and any per-provider problem becomes a
 *     warning rather than failing the runtime install.
 */
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { writeFileAtomic } from "../config/atomic.js";
import { readConfig, updateConfig } from "../config/file.js";
import { forgetInstall, managedEntry, rememberInstall, type HookMode } from "../core/hook-installation.js";
import { defaultHookModeFor } from "../core/hook-manager.js";
import { shellQuote } from "../core/run-driver.js";
import { HOOK_PROVIDERS, mergeHook, type HookProvider } from "../core/run-hook-providers.js";
import { editTarget } from "../core/telemetry/collection/statusline.js";
import { livePollingOn } from "../core/telemetry/config.js";
import { nowIso } from "../core/types.js";
import { commandOnPath } from "./path.js";

export interface TelemetryDefaultPreview {
  action: "would_enable" | "already_configured" | "skipped";
  budgetCapture: boolean | null;
  livePolling: boolean | null;
  reason?: string;
}

export interface TelemetryDefaultResult {
  action: "enabled" | "already_configured" | "skipped";
  budgetCapture: boolean | null;
  livePolling: boolean | null;
  reason?: string;
}

export interface HookDefaultPreview {
  provider: string;
  label: string;
  mode: HookMode | "autopilot";
  path: string;
  action: "would_install" | "already_installed" | "skipped";
  reason?: string;
}

export interface HookDefaultResult {
  provider: string;
  label: string;
  mode: HookMode | "autopilot";
  path: string;
  action: "installed" | "already_installed" | "skipped";
  command?: string;
  backup: string | null;
  reason?: string;
}

export interface InstallDefaultsPreview {
  telemetry: TelemetryDefaultPreview;
  hooks: HookDefaultPreview[];
}

export interface InstallDefaultsResult {
  telemetry: TelemetryDefaultResult;
  hooks: HookDefaultResult[];
}

function commandWord(value: string): string {
  return /^[A-Za-z0-9_./~-]+$/.test(value) ? value : shellQuote(value);
}

function directoryExists(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function installed(provider: HookProvider, env: NodeJS.ProcessEnv): boolean {
  return directoryExists(provider.userRoot(env)) && (provider.executable === undefined || commandOnPath(provider.executable, { env }));
}

function readSettingsObject(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  const parsed: unknown = text.trim() === "" ? {} : JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path} does not hold a JSON object; nothing was written.`);
  }
  return parsed as Record<string, unknown>;
}

function previewTelemetryDefault(home: string, enabled: boolean): TelemetryDefaultPreview {
  if (!enabled) return { action: "skipped", budgetCapture: null, livePolling: null, reason: "opted out" };
  try {
    const loaded = readConfig(home);
    if (!loaded.explicitKeys.includes("telemetry")) {
      return { action: "would_enable", budgetCapture: true, livePolling: false };
    }
    return {
      action: "already_configured",
      budgetCapture: loaded.config.telemetry.budgetCapture,
      livePolling: livePollingOn(loaded.config.telemetry),
    };
  } catch (error) {
    return { action: "skipped", budgetCapture: null, livePolling: null, reason: (error as Error).message };
  }
}

function applyTelemetryDefault(home: string, enabled: boolean): TelemetryDefaultResult {
  if (!enabled) return { action: "skipped", budgetCapture: null, livePolling: null, reason: "opted out" };
  try {
    const loaded = readConfig(home);
    if (!loaded.explicitKeys.includes("telemetry")) {
      const next = updateConfig(home, {
        telemetry: { ...loaded.config.telemetry, budgetCapture: true },
      });
      return {
        action: "enabled",
        budgetCapture: next.telemetry.budgetCapture,
        livePolling: livePollingOn(next.telemetry),
      };
    }
    return {
      action: "already_configured",
      budgetCapture: loaded.config.telemetry.budgetCapture,
      livePolling: livePollingOn(loaded.config.telemetry),
    };
  } catch (error) {
    return { action: "skipped", budgetCapture: null, livePolling: null, reason: (error as Error).message };
  }
}

function previewDetectedUserHooks(home: string, env: NodeJS.ProcessEnv, enabled: boolean): HookDefaultPreview[] {
  if (!enabled) return [];
  const results: HookDefaultPreview[] = [];
  for (const provider of Object.values(HOOK_PROVIDERS)) {
    if (!installed(provider, env)) continue;
    const settingsPath = provider.settingsPath("user", "", env);
    if (settingsPath === null) continue;
    const mode = defaultHookModeFor(provider);
    try {
      const target = editTarget(settingsPath);
      if ("problem" in target) {
        results.push({ provider: provider.name, label: provider.label, mode, path: settingsPath, action: "skipped", reason: target.problem });
        continue;
      }
      const settings = readSettingsObject(target.path);
      const existing = managedEntry(provider, settingsPath, settings, home);
      if (existing) {
        results.push({ provider: provider.name, label: provider.label, mode: existing.mode, path: target.path, action: "already_installed" });
        continue;
      }
      const probe = mergeHook(provider, settings, `staple run hook ${provider.command}`);
      if (probe === null) {
        results.push({ provider: provider.name, label: provider.label, mode: "autopilot", path: target.path, action: "already_installed" });
        continue;
      }
      results.push({ provider: provider.name, label: provider.label, mode, path: target.path, action: "would_install" });
    } catch (error) {
      results.push({ provider: provider.name, label: provider.label, mode, path: settingsPath, action: "skipped", reason: (error as Error).message });
    }
  }
  return results;
}

function installDetectedUserHooks(home: string, staple: string, env: NodeJS.ProcessEnv, enabled: boolean): HookDefaultResult[] {
  if (!enabled) return [];
  const results: HookDefaultResult[] = [];
  for (const provider of Object.values(HOOK_PROVIDERS)) {
    if (!installed(provider, env)) continue;
    const settingsPath = provider.settingsPath("user", "", env);
    if (settingsPath === null) continue;
    const mode = defaultHookModeFor(provider);
    try {
      const target = editTarget(settingsPath);
      if ("problem" in target) {
        results.push({ provider: provider.name, label: provider.label, mode, path: settingsPath, action: "skipped", backup: null, reason: target.problem });
        continue;
      }
      const settings = readSettingsObject(target.path);
      const existing = managedEntry(provider, settingsPath, settings, home);
      if (existing) {
        results.push({ provider: provider.name, label: provider.label, mode: existing.mode, path: target.path, action: "already_installed", backup: null });
        continue;
      }
      const id = randomBytes(16).toString("hex");
      const command = `${commandWord(staple)} run hook ${provider.command} --${mode} ${id}`;
      const merged = mergeHook(provider, settings, command);
      if (merged === null) {
        results.push({ provider: provider.name, label: provider.label, mode: "autopilot", path: target.path, action: "already_installed", backup: null });
        continue;
      }
      let backup: string | null = null;
      let fileMode = 0o644;
      if (existsSync(target.path)) {
        fileMode = statSync(target.path).mode & 0o777;
        const dir = join(home, "backups", "hooks");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        backup = join(dir, `${nowIso().replace(/[:.]/g, "-")}-${provider.name}-user-${basename(target.path)}`);
        copyFileSync(target.path, backup);
      }
      rememberInstall(provider, id, mode, settingsPath, provider.entry(command), home);
      try {
        writeFileAtomic(target.path, `${JSON.stringify(merged, null, 2)}\n`, { mode: fileMode });
      } catch (error) {
        forgetInstall(id, home);
        throw error;
      }
      results.push({ provider: provider.name, label: provider.label, mode, path: target.path, command, action: "installed", backup });
    } catch (error) {
      results.push({ provider: provider.name, label: provider.label, mode, path: settingsPath, action: "skipped", backup: null, reason: (error as Error).message });
    }
  }
  return results;
}

export function previewInstallDefaults(options: {
  home: string;
  env?: NodeJS.ProcessEnv;
  telemetry?: boolean;
  hooks?: boolean;
}): InstallDefaultsPreview {
  const env = options.env ?? process.env;
  return {
    telemetry: previewTelemetryDefault(options.home, options.telemetry !== false),
    hooks: previewDetectedUserHooks(options.home, env, options.hooks !== false),
  };
}

export function applyInstallDefaults(options: {
  home: string;
  staple: string;
  env?: NodeJS.ProcessEnv;
  telemetry?: boolean;
  hooks?: boolean;
}): InstallDefaultsResult {
  const env = options.env ?? process.env;
  return {
    telemetry: applyTelemetryDefault(options.home, options.telemetry !== false),
    hooks: installDetectedUserHooks(options.home, options.staple, env, options.hooks !== false),
  };
}
