/**
 * SETTINGS → UPDATES, the pure half: what the status band says for each state, and how the kept
 * versions divide. A client section like Usage: it is this computer's (`config.json`, the runtime
 * folder), written through `/api/update*`, and the settings registry never learns of it.
 */
import type { SettingCategoryView } from "@/lib/settings";
import type { UpdateStep } from "@/lib/shell-events";
import type { UpdateView } from "@/lib/update";
import { CHANNEL_NAME, blockerText, isOlder, versionText, waitingLabel } from "@/lib/update-text";
import type { InstalledVersion, UpdateState } from "@/lib/update-types";
import type { Tone } from "./page/blocks";

export const UPDATES_CATEGORY: SettingCategoryView = {
  id: "updates",
  label: "Updates",
  description: "The version of Staple on this computer and how it stays current.",
  scope: "global",
  editor: "fields",
  order: 84,
};

export function isUpdatesCategory(id: string | null | undefined): boolean {
  return id === UPDATES_CATEGORY.id;
}

export interface BandState {
  chip: string;
  tone: Tone;
  /** Why, when the chip alone is not enough. */
  reason?: string;
  /** The one thing to do about it: opens the update dialog on `step`. */
  action?: { label: string; step: UpdateStep };
}

/** States about one update already under way or just ended here, whatever the registry says next. */
const ACTED_ON: ReadonlySet<UpdateState> = new Set(["downloading", "preparing", "ready", "waiting", "switching", "restarting", "checking_health", "updated", "failed", "rolled_back"]);

/** The Latest cell's chip, reason and button. */
export function bandState({ state, status, progress, checking }: Pick<UpdateView, "state" | "status" | "progress" | "checking">): BandState {
  const show = { label: "Show progress", step: "progress" } as const;
  const again = { label: "Try again", step: "review" } as const;
  // A channel nobody has asked about yet, after a switch: "Up to date" would be a guess.
  if (!status?.latest && (state === null || !ACTED_ON.has(state))) {
    if (checking) return { chip: "Checking…", tone: "neutral" };
    if (state === "current") return { chip: "Not checked", tone: "neutral" };
  }
  switch (state) {
    case "available":
      return { chip: "Update available", tone: "info", action: { label: "Update…", step: "review" } };
    case "blocked":
      return { chip: "Update available", tone: "warn", reason: status?.blockers.map(blockerText).join(" "), action: { label: "Update…", step: "review" } };
    case "skipped":
      return { chip: `${versionText(status?.skippedVersion ?? "")} skipped`, tone: "neutral", action: { label: "Update anyway", step: "review" } };
    case "downloading":
      return { chip: "Downloading…", tone: "info", action: show };
    case "preparing":
    case "switching":
    case "restarting":
    case "checking_health":
      return { chip: "Installing…", tone: "info", action: show };
    case "ready":
      return status?.externalSwap
        ? { chip: "Restart to load", tone: "info", action: { label: "Restart…", step: "progress" } }
        : { chip: "Ready to install", tone: "info", action: { label: "Restart to update", step: "review" } };
    case "waiting":
      return { chip: waitingLabel(progress?.waitingOnRuns), tone: "warn", action: show };
    case "failed":
      return { chip: "Update failed", tone: "danger", reason: progress?.error, action: again };
    case "rolled_back":
      return { chip: "Rolled back", tone: "warn", reason: status?.lastRollback?.error, action: { label: "Retry…", step: "review" } };
    case "check_failed":
      return { chip: "Could not check", tone: "warn", reason: "The registry did not answer. Staple tries again later." };
    case "current": {
      const { running, latest, config } = status ?? {};
      // Back on stable from a nightly, or the other way: there is a release, and it is not a step forward.
      if (running && latest && running.channel !== config?.channel && isOlder(latest.version, running.version)) {
        return { chip: "Nothing newer", tone: "ok", reason: `You run ${versionText(running.version)}. Staple moves to ${CHANNEL_NAME[latest.channel]} when it has a newer release.` };
      }
      return { chip: "Up to date", tone: "ok" };
    }
    case "updated":
      return { chip: "Up to date", tone: "ok" };
    case "unmanaged":
      if (status?.available) return { chip: "Newer than yours", tone: "info" };
      return { chip: status?.latest ? "Nothing newer for this copy" : "Not checked", tone: "neutral" };
    default: {
      // Turned off, or never asked. "Check now" may still have answered.
      const reason = "Staple does not check by itself.";
      return status?.latest && status.lastCheckedAt ? { chip: "Up to date", tone: "ok", reason } : { chip: "Not checked", tone: "neutral", reason };
    }
  }
}

export interface KeptVersions {
  running: InstalledVersion | null;
  previous: InstalledVersion | null;
  /** Every other version, newest first. */
  older: InstalledVersion[];
  /** Of those, how many Remove takes: what is past the number this computer keeps. */
  removable: number;
}

export function keptVersions(versions: readonly InstalledVersion[], retain: number): KeptVersions {
  const older = versions.filter((entry) => !entry.isCurrent && !entry.isPrevious);
  return {
    running: versions.find((entry) => entry.isCurrent) ?? null,
    previous: versions.find((entry) => entry.isPrevious) ?? null,
    older,
    removable: Math.max(0, older.length - retain),
  };
}

/** When the registry was last asked, as the band's figure and the line under it. */
export function lastCheckText(at: string | null, now: Date): { figure: string; day: string } {
  if (at === null) return { figure: "Never", day: "" };
  const then = new Date(at);
  const days = Math.round((new Date(now.toDateString()).getTime() - new Date(then.toDateString()).getTime()) / 86_400_000);
  return {
    figure: then.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
    day: days <= 0 ? "Today" : days === 1 ? "Yesterday" : then.toLocaleDateString("en-US", { month: "long", day: "numeric" }),
  };
}

/** "November 24", for a stamp on this computer. */
export const dayText = (at: string): string => new Date(at).toLocaleDateString("en-US", { month: "long", day: "numeric" });
export const stampText = (at: string): string =>
  `${dayText(at)}, ${new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
