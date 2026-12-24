/**
 * What an MCP server says about its own version: `show_about.update`, and the one-line notice
 * on tool answers once an update has replaced the runtime this process was started from.
 *
 * Every fact is read from files in the staple home. Nothing here checks for an update,
 * installs one or restarts anything, and no tool does: an update is a person's act.
 */
import { z } from "zod";
import { readConfig } from "./config/file.js";
import { stapleHome } from "./config/home.js";
import { compareBuilds, type BuildIdentity } from "./core/updates/compare.js";
import { buildLabel, detectExternalRuntimeSwap, readUpdateState, selectedRuntime } from "./core/updates/state.js";
import { runningBuild } from "./package/version.js";

const channelSchema = z.enum(["stable", "nightly", "dev"]);
const buildSchema = z.object({ version: z.string(), commit: z.string().nullable(), channel: channelSchema });

export const updateStandingSchema = z.object({
  running: buildSchema.describe("The build answering this call"),
  selected: buildSchema.nullable().describe("The build installed on this computer, which a restarted session loads; null when none is installed"),
  restartRequired: z.boolean().describe("The installed build is not the one running: this session must restart to load it"),
  available: z.object({ version: z.string(), channel: channelSchema }).optional()
    .describe("A newer release the last update check found. Only a person installs it"),
});

type UpdateStanding = z.infer<typeof updateStandingSchema>;

/** A damaged file in the home is `staple doctor`'s to report; it never fails or decorates a tool answer. */
function readable<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

const shown = ({ version, commit, channel }: BuildIdentity) => ({ version, commit: commit ?? null, channel });

export function updateStanding(): UpdateStanding {
  const running = runningBuild();
  const selected = readable(() => selectedRuntime(stapleHome()));
  const available = readable(() => {
    const home = stapleHome();
    const release = readUpdateState(home).latestByChannel[readConfig(home).config.updates.channel];
    return release && compareBuilds(selected ?? running, release).isUpdate ? release : null;
  });
  return {
    running: shown(running),
    selected: selected && shown(selected),
    restartRequired: readable(() => detectExternalRuntimeSwap(stapleHome(), running)) !== null,
    ...(available ? { available: { version: available.version, channel: available.channel } } : {}),
  };
}

/** The sentence for a tool answer, or null while the installed runtime is the one running. */
export function restartNotice(): string | null {
  const swap = readable(() => detectExternalRuntimeSwap(stapleHome(), runningBuild()));
  if (!swap) return null;
  const installed = buildLabel(swap.selected, swap.running);
  return `note: Staple ${installed} is installed, and this session is still running ${buildLabel(swap.running, swap.selected)}. Restart this session to load ${installed}.`;
}
