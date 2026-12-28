/**
 * The "effective settings and their source" view behind `staple config`.
 *
 * STA-24 plan command table, row `staple config`: "Show effective settings and
 * their source". A value without its provenance is the thing that makes
 * configuration bugs take an afternoon — the same `4400` means something very
 * different depending on whether it came from the file or the defaults.
 */
import type { SettingValueSource } from "../core/settings-registry.js";
import type { ConnectorReceipt, SettingKey, StapleConfig } from "./file.js";
import { readConfig } from "./file.js";
import { type HomeSource, resolveHome } from "./home.js";
import { bootstrapLocatorPath, readBootstrapLocator } from "./locator.js";

/** The provenance a global value reports: `SettingValueSource` minus the workspace arm. */
export type SettingSource = Extract<SettingValueSource, "default" | "config">;

export interface SettingView<T> {
  value: T;
  source: SettingSource;
}

export interface EffectiveConfig {
  home: { value: string; source: HomeSource };
  configPath: string;
  configPresent: boolean;
  locator: { path: string; present: boolean; home: string | null };
  settings: {
    browser: SettingView<StapleConfig["browser"]>;
    port: SettingView<number>;
    setupComplete: SettingView<boolean>;
    humanName: SettingView<string>;
    attentionNotifications: SettingView<boolean>;
    startupWorkspace: SettingView<StapleConfig["startupWorkspace"]>;
    navigation: SettingView<string>;
    openScope: SettingView<StapleConfig["openScope"]>;
    tailnetUrl: SettingView<string>;
    openDestination: SettingView<StapleConfig["openDestination"]>;
  };
  sources: StapleConfig["sources"];
  connectors: Record<string, ConnectorReceipt>;
  /**
   * This computer's experiments as `config.json` stores them: the values chosen for this build's
   * computer flags (a flag not listed has its default), and the ids kept unread, written by a
   * newer staple or no longer read by this one. Whether each is ON is the Labs evaluator's answer.
   */
  labs: { values: Record<string, boolean>; unknownIds: string[] };
  /** Keys written by a newer staple that this binary preserves but cannot interpret. */
  unknownKeys: string[];
}

export function effectiveConfig(): EffectiveConfig {
  const home = resolveHome();
  const loaded = readConfig(home.path);
  const explicit = new Set(loaded.explicitKeys);
  const sourceOf = (key: SettingKey): SettingSource => (explicit.has(key) ? "config" : "default");

  const locatorPath = bootstrapLocatorPath();
  const locator = readBootstrapLocator(locatorPath);

  return {
    home: { value: home.path, source: home.source },
    configPath: loaded.path,
    configPresent: loaded.present,
    locator: { path: locatorPath, present: locator !== null, home: locator?.home ?? null },
    settings: {
      browser: { value: loaded.config.browser, source: sourceOf("browser") },
      port: { value: loaded.config.port, source: sourceOf("port") },
      setupComplete: { value: loaded.config.setupComplete, source: sourceOf("setupComplete") },
      humanName: { value: loaded.config.humanName, source: sourceOf("humanName") },
      attentionNotifications: { value: loaded.config.attentionNotifications, source: sourceOf("attentionNotifications") },
      startupWorkspace: { value: loaded.config.startupWorkspace, source: sourceOf("startupWorkspace") },
      navigation: { value: loaded.config.navigation, source: sourceOf("navigation") },
      openScope: { value: loaded.config.openScope, source: sourceOf("openScope") },
      tailnetUrl: { value: loaded.config.tailnetUrl, source: sourceOf("tailnetUrl") },
      openDestination: { value: loaded.config.openDestination, source: sourceOf("openDestination") },
    },
    sources: loaded.config.sources,
    connectors: loaded.config.connectors,
    labs: { values: loaded.config.labs, unknownIds: loaded.unknownLabIds },
    unknownKeys: loaded.unknownKeys,
  };
}
