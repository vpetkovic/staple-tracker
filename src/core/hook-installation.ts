import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "../config/atomic.js";
import { stapleHome } from "../config/home.js";
import type { HookProvider } from "./run-hook-providers.js";
import { StapleError } from "./types.js";

export type HookMode = "observe" | "assist" | "autopilot";
export const installationId = z.string().regex(/^[a-f0-9]{32}$/);
const receipt = z.object({ provider: z.string(), mode: z.enum(["observe", "assist", "autopilot"]), digest: z.string() });

function marker(id: string, home = stapleHome()) {
  return join(home, "hook-installs", installationId.parse(id) + ".json");
}

function digest(path: string, entry: unknown) {
  return createHash("sha256")
    .update(JSON.stringify([path, entry]))
    .digest("hex");
}

/** Proof of a local install. Never take ownership of a matching manual command. */
export function rememberInstall(provider: HookProvider, id: string, mode: HookMode, path: string, entry: unknown, home = stapleHome()) {
  writeFileAtomic(marker(id, home), JSON.stringify({ provider: provider.name, mode, digest: digest(path, entry) }), { dirMode: 0o700 });
}

export function forgetInstall(id: string, home = stapleHome()) {
  rmSync(marker(id, home), { force: true });
}

export function installation(provider: HookProvider, id: string, mode: HookMode, home = stapleHome()) {
  try {
    const saved = receipt.parse(JSON.parse(readFileSync(marker(id, home), "utf8")));
    return saved.provider === provider.name && saved.mode === mode ? saved : null;
  } catch {
    return null;
  }
}

/** The mode of the managed hook in one settings file; null when it holds none, or none that can be verified. */
export function installedMode(provider: HookProvider, path: string): HookMode | null {
  try {
    return managedEntry(provider, path, JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)?.mode ?? null;
  } catch {
    return null;
  }
}

export function managedEntry(provider: HookProvider, path: string, settings: Record<string, unknown>, home = stapleHome()) {
  let parent = settings;
  for (const key of provider.eventPath.slice(0, -1)) {
    if (!parent[key]) return null;
    parent = parent[key] as Record<string, unknown>;
  }
  const key = provider.eventPath.at(-1)!;
  const entries = parent[key];
  if (!Array.isArray(entries)) return null;
  const managed = entries.flatMap((entry: unknown, index) => {
    const text = JSON.stringify(entry);
    const match = text.match(/ run hook [\w-]+ --(observe|assist|autopilot) ([a-f0-9]{32})/);
    if (!match) {
      // Even an edited verb or mode must not let setup append a second command.
      for (const id of text.match(/\b[a-f0-9]{32}\b/g) ?? []) {
        if (installation(provider, id, "assist", home) || installation(provider, id, "observe", home) || installation(provider, id, "autopilot", home))
          throw new StapleError("conflict", "Managed hook changed. Inspect the settings manually. Nothing was changed.");
      }
      return [];
    }
    const mode = match[1] as HookMode;
    const id = match[2]!;
    if (installation(provider, id, mode, home)?.digest !== digest(path, entry)) {
      throw new StapleError("conflict", "Hook changed or installed elsewhere. Inspect the settings manually. Nothing was changed.");
    }
    return [{ id, mode, index, entry }];
  });
  if (managed.length > 1) throw new StapleError("conflict", "Multiple managed hooks. Inspect the settings manually.");
  const match = managed[0];
  if (!match) return null;
  return {
    ...match,
    remove() {
      entries.splice(match.index, 1);
    },
  };
}
