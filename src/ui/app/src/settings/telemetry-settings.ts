/**
 * THE "USAGE" SECTION'S PURE HALF.
 *
 * The same discipline as `cloud-settings.ts`: everything this section decides that can be
 * decided without a DOM is here, so a test with no browser pins it, and the component
 * holds the wiring.
 *
 * ── NOT A REGISTRY CATEGORY, FOR THE CLOUD SECTION'S REASON ────────────────────────
 *
 * Usage tracking, agent hooks, and CLIProxyAPI hubs live in this machine's staple home
 * (`config.json` `telemetry`, `secrets/*.key`): machine-local, never synced. The settings
 * registry describes values in the WORKSPACE database, which replicates. So the category
 * is declared here and composed into the nav by `SettingsDialog`, backed by the
 * `/api/budget/*` and `/api/hooks*` routes; `/api/settings` never learns it exists.
 */
import { plainAge } from "@/lib/plain-language";
import type { PlainStatus } from "@/lib/plain-language";
import { CROSS_ORIGIN_MESSAGE } from "@/lib/refusal";
import type { SettingCategoryView } from "@/lib/settings";
import type { CollectResult, CollectionStatus } from "@/lib/telemetry-types";

export const TELEMETRY_CATEGORY_ID = "telemetry";

/**
 * The synthetic category. `scope: "global"` puts it under the nav's Global heading beside
 * Cloud and This machine, which is where a per-computer setting belongs. `order: 85` sits
 * it after Cloud (80) and before This machine (90). `editor` is inert: `CategoryContent`
 * matches the id before it switches on the editor.
 */
export const TELEMETRY_CATEGORY: SettingCategoryView = {
  id: TELEMETRY_CATEGORY_ID,
  // The Usage page's own name: one word for it everywhere (the rail, the tab bar, here).
  label: "Usage",
  description:
    "The hooks that tell Staple what your agents are doing, and optional plan-limit tracking from CLIProxyAPI hubs. " +
    "Stored on this computer only, never in the workspace.",
  scope: "global",
  editor: "fields",
  order: 85,
};

export function isTelemetryCategory(id: string | null | undefined): boolean {
  return id === TELEMETRY_CATEGORY_ID;
}

/** The served registry plus this one, in shell order; untouched while the registry is empty. */
export function withTelemetryCategory(categories: readonly SettingCategoryView[]): SettingCategoryView[] {
  if (categories.length === 0) return [...categories];
  if (categories.some((category) => category.id === TELEMETRY_CATEGORY_ID)) return [...categories];
  return [...categories, TELEMETRY_CATEGORY].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- fixed copy

export const PRIVACY_NOTE =
  "Staple reads usage from local Claude transcripts and Codex rollouts. Counts and costs stay on this computer. Prompts and replies are never saved. Staple sends each enabled hub its management key to request usage.";

export const WHAT_THIS_MEANS =
  "AI subscriptions have usage windows that reset every few hours or every week. When usage tracking is on, Staple polls your enabled CLIProxyAPI hubs every 5 minutes while running and records how much of each window is left.";

/** The one wording of a write refused by the Origin check, shared with every view (`lib/refusal.ts`). */
export { CROSS_ORIGIN_MESSAGE };

// ---------------------------------------------------------------- words

/** How long ago: "4 min ago", "3h ago", "2 days ago" (`plainAge`, shared with the Budget page). */
export function agoText(seconds: number): string {
  return `${plainAge(seconds)} ago`;
}

// ---------------------------------------------------------------- at a glance

export type GlanceState = "on" | "off" | "attention";

export interface Glance {
  state: GlanceState;
  word: string;
  headline: string;
}

/** The shared pill's status for each state: its colour tokens are the contrast-checked `--plain-*`. */
export const GLANCE_PILL: Record<GlanceState, PlainStatus> = { on: "on_track", off: "unknown", attention: "tight" };

/** Problems that belong to legacy local-folder tooling or disabled capture, not hub tracking. */
const IGNORED_PROBLEMS = new Set([
  "capture_off",
  "watcher_not_installed",
  "watcher_not_loaded",
  "watcher_foreign",
  "watcher_node_missing",
  "watcher_orphaned",
  "watcher_stale",
  "statusline_removed",
  "statusline_invalid_json",
  "statusline_not_installed",
  "setup_record_unreadable",
  "invalid_binding",
  "no_reading",
]);

export function glanceOf(status: CollectionStatus): Glance {
  const real = status.problems.filter((problem) => !IGNORED_PROBLEMS.has(problem.code));
  if (!status.budgetCapture) {
    return { state: "off", word: "Off", headline: "Automatic plan checks are off." };
  }
  if (real.length === 1 && real[0]?.code === "no_binding") {
    return { state: "on", word: "On", headline: "Add a CLIProxyAPI hub below to start collecting plan readings." };
  }
  if (real.length === 0) return { state: "on", word: "On", headline: "Usage tracking is on and working." };
  return {
    state: "attention",
    word: "Needs attention",
    headline: `Usage tracking is on, but ${real.length === 1 ? "one hub check needs" : `${real.length} hub checks need`} your attention.`,
  };
}

// ---------------------------------------------------------------- results

export function collectResultText(result: CollectResult): string {
  if (result.skippedReason === "capture_disabled") return "Nothing was checked: usage tracking is off.";
  if (result.skippedReason === "locked") return "A check is already running. Try again in a moment.";
  const { outcomes, readingsAdded } = result.proxies;
  if (outcomes.length > 0) {
    const failed = outcomes.some((hub) => hub.outcome === "failed" || hub.accountsFailed > 0);
    return `CLIProxyAPI hubs returned ${readingsAdded} new ${readingsAdded === 1 ? "reading" : "readings"}.${failed ? " Some checks failed. See the hubs below." : ""}`;
  }
  if (result.storedCount > 0) {
    return `Saved ${result.storedCount} new ${result.storedCount === 1 ? "reading" : "readings"}.`;
  }
  return "No enabled CLIProxyAPI hub to check.";
}

// ---------------------------------------------------------------- refusals in plain words

const REFUSAL_WORDS: Record<string, string> = {
  invalid_body: "The page sent something the server couldn't read. Reload the page and try again.",
};

export interface PlainRefusal {
  text: string;
  /** The server's sentence, verbatim, for "Show details". Null when `text` already is it. */
  detail: string | null;
}

export function plainRefusal(refusal: { message: string; reason: string | null; serverMessage?: string }): PlainRefusal {
  if (refusal.serverMessage !== undefined) return { text: refusal.message, detail: refusal.serverMessage };
  const words = refusal.reason === null ? undefined : REFUSAL_WORDS[refusal.reason];
  return words === undefined ? { text: refusal.message, detail: null } : { text: words, detail: refusal.message };
}
