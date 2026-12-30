import { dirname, join, posix, win32 } from "node:path";
import { defaultHome } from "../config/home.js";

export interface LauncherContext {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
}

function userHome(): string {
  return dirname(defaultHome());
}

/** `~/.local/bin` on POSIX; `%LOCALAPPDATA%\Staple\bin` on Windows (plan §2). */
export function defaultBinDir(context: LauncherContext = {}): string {
  const platform = context.platform ?? process.platform;
  const env = context.env ?? process.env;
  const home = context.home ?? userHome();
  if (platform === "win32") {
    const localAppData = nonEmpty(env.LOCALAPPDATA) ?? win32.join(home, "AppData", "Local");
    return win32.join(localAppData, "Staple", "bin");
  }
  return posix.join(home, ".local", "bin");
}

/** The command the user types, as a path. `staple.cmd` on Windows. */
export function launcherPath(binDir: string, context: LauncherContext = {}): string {
  const platform = context.platform ?? process.platform;
  return join(binDir, platform === "win32" ? "staple.cmd" : "staple");
}
