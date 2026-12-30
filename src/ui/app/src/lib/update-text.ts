/**
 * The words for an update: its state on the rail, what it will do here, how each phase and each
 * agent skill reads. Pure, so every sentence is pinned without a page.
 *
 * Release notes come from the package registry and are untrusted. Nothing here builds markup from
 * them, and `docsHref` is the one way a note becomes a link.
 */
import { count } from "./plain-language";
import type {
  Harness,
  LiveRun,
  ReleaseNotes,
  SchemaDelta,
  SkillClassification,
  SkillPlanItem,
  UpdateChannel,
  UpdateConfig,
  UpdateHistoryEntry,
  UpdatePhase,
  UpdateProgress,
  UpdateRollback,
  UpdateStatus,
  WorkerNeed,
} from "./update-types";
import type { UpdateStep } from "./shell-events";
import type { UpdateView } from "./update";

export const versionText = (version: string): string => `v${version}`;

/** Whether `a` comes before `b` in SemVer order (a prerelease precedes its final release). Only for choosing words: what may be installed is the server's to decide. */
export function isOlder(a: string, b: string): boolean {
  const split = (version: string) => {
    const clean = version.split("+", 1)[0]!;
    const dash = clean.indexOf("-");
    const core = (dash < 0 ? clean : clean.slice(0, dash)).split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : 0));
    const pre = dash < 0 ? [] : clean.slice(dash + 1).split(".");
    return { core, pre };
  };
  const [left, right] = [split(a), split(b)];
  for (let at = 0; at < Math.max(left.core.length, right.core.length); at += 1) {
    const difference = (left.core[at] ?? 0) - (right.core[at] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  if (left.pre.length === 0) return false;
  if (right.pre.length === 0) return true;
  for (let at = 0; at < Math.max(left.pre.length, right.pre.length); at += 1) {
    const lp = left.pre[at];
    const rp = right.pre[at];
    if (lp === undefined) return true;
    if (rp === undefined) return false;
    if (lp === rp) continue;
    const ln = /^\d+$/.test(lp);
    const rn = /^\d+$/.test(rp);
    if (ln && rn) return Number(lp) < Number(rp);
    if (ln !== rn) return ln;
    return lp < rp;
  }
  return false;
}

/** "4.8 MB". */
export function sizeText(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return mb < 100 ? `${mb.toFixed(1)} MB` : `${Math.round(mb).toLocaleString("en-US")} MB`;
}

/** "December 9, 2026" for a release's `2026-12-09`, the same day everywhere. */
export function releaseDate(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(day.getTime()) ? date : day.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** "38 s", "2 min 5 s". */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** "a", "a and b", "a, b and c". */
export function listText(items: readonly string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** A path as a person writes it: their home folder is `~`. */
export const homePath = (path: string): string => path.replace(/^(?:\/(?:home|Users)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)/, "~");

/** "registry.npmjs.org", for the sentence that names who is asked. */
export function registryHost(registry: string): string {
  return URL.canParse(registry) ? new URL(registry).host : registry;
}

/**
 * A highlight's docs link, or null. The path is the registry's text, so it must be site-relative
 * (`/docs/updates`): no other host (`//host`), no climbing, no scheme. Which site it is on is the
 * server's to say; the page holds no address of its own.
 */
export function docsHref(origin: string | undefined, path: string | undefined): string | null {
  if (!origin || !path || path.length > 2048 || path.includes("..") || !/^\/(?!\/)[\w./#?=&~-]*$/.test(path)) return null;
  return URL.canParse(origin) && new URL(origin).protocol === "https:" ? origin.replace(/\/+$/, "") + path : null;
}

// ---------------------------------------------------------------- the rail

export type RailIcon = "arrow" | "ring" | "working" | "restart" | "waiting" | "failed" | "back" | "done";
export type RailTone = "quiet" | "accent" | "warn" | "danger" | "ok";

export interface RailRow {
  /** `ask` is the one unraised row: a question, not something that arrived. */
  kind: "ask" | "raised";
  icon: RailIcon;
  tone: RailTone;
  label: string;
  /** On the row's right, and after the label in the narrow rail's tooltip. */
  mark: string | null;
  /** 0 to 100 while the size is known. */
  percent: number | null;
  /** It waits for a click: the accent dot. */
  dot: boolean;
  /** The button's whole name. */
  name: string;
  /** Said once when the state changes. */
  announce: string;
  step: UpdateStep;
}

/** Percent downloaded, or null while the registry has not said how much there is. */
export function downloadPercent(progress: UpdateProgress | null): number | null {
  const { receivedBytes, totalBytes } = progress ?? {};
  return receivedBytes === undefined || !totalBytes ? null : Math.min(100, Math.floor((receivedBytes / totalBytes) * 100));
}

export function waitingLabel(runs: readonly LiveRun[] | undefined): string {
  return runs?.length ? `Waiting on ${count(runs.length, "run")}` : "Waiting to install";
}

/** The rail's row, or null: up to date, off, skipped and unmanaged show nothing at all. */
export function railRow({ state, status, progress, runtime }: UpdateView): RailRow | null {
  const offered = status?.latest?.version ?? null;
  const target = progress?.targetVersion ?? offered;
  const row = (over: Partial<RailRow> & Pick<RailRow, "icon" | "label" | "name" | "step">): RailRow => ({
    kind: "raised", tone: "accent", mark: null, percent: null, dot: false, announce: `${over.label}.`, ...over,
  });
  const at = (version: string | null) => (version ? versionText(version) : null);
  const of = (version: string | null) => (version ? `, version ${version}` : "");
  switch (state) {
    case "unasked":
      return row({ kind: "ask", icon: "arrow", tone: "quiet", label: "Check for updates?", name: "Check for updates?", announce: "", step: "consent" });
    case "available":
    case "blocked":
      return row({
        icon: "arrow", label: "Update available", mark: at(offered), name: `Update available${of(offered)}. Show what's new`,
        announce: offered ? `Update available, version ${offered}.` : "Update available.", step: "whats-new",
      });
    case "downloading": {
      const percent = downloadPercent(progress);
      return row({ icon: "ring", label: "Downloading…", mark: percent === null ? null : `${percent}%`, percent, name: `Downloading the update${of(target)}. Show progress`, announce: "Downloading the update.", step: "progress" });
    }
    case "preparing":
      return row({ icon: "working", label: "Preparing update…", mark: `${phaseNumber(progress)} of 7`, name: `Preparing the update${of(target)}. Show progress`, announce: "Update downloaded. Preparing it.", step: "progress" });
    case "ready": {
      const swapped = status?.externalSwap?.selected.version ?? null;
      const version = swapped ?? status?.downloadedRelease?.version ?? runtime?.selectedVersion ?? target;
      const label = swapped ? "Restart to load" : "Restart to update";
      return row({ icon: "restart", label, mark: at(version), dot: true, name: `${label}${of(version)}`, announce: `Update ready. ${label}.`, step: swapped ? "progress" : "review" });
    }
    case "waiting": {
      const label = waitingLabel(progress?.waitingOnRuns);
      return row({ icon: "waiting", tone: "warn", label, mark: at(target), name: `${label}, update to version ${target ?? ""}. Show progress`, announce: `The update is ready. ${label}.`, step: "progress" });
    }
    case "failed":
      return row({ icon: "failed", tone: "danger", label: "Update failed", mark: at(target), name: `Update failed${of(target)}. Show why`, step: "progress" });
    case "rolled_back": {
      const back = status?.lastRollback?.rolledBackTo ?? runtime?.version ?? "";
      return row({ icon: "back", tone: "warn", label: `Rolled back to ${versionText(back)}`, name: `Rolled back to version ${back}. Show why`, step: "progress" });
    }
    case "updated": {
      const running = status?.running.version ?? runtime?.version ?? "";
      return row({ icon: "done", tone: "ok", label: `Updated to ${versionText(running)}`, name: `Updated to version ${running}. Show what's new`, step: "whats-new" });
    }
    default:
      return null;
  }
}

/** Run with npx or from source: it can say what is newer, and only a command in a terminal installs it. */
export const isUnmanaged = ({ state, status }: Pick<UpdateView, "state" | "status">): boolean => state === "unmanaged" || status?.canSelfUpdate === false;

/** Where the dialog opens for a state nobody named a step for; null when there is no update to open. */
export function stepFor(view: UpdateView): UpdateStep | null {
  // Settings has the command that installs a copy the dialog could update.
  if (isUnmanaged(view)) return null;
  if (view.state === "skipped") return "whats-new";
  if (view.state === "blocked") return "review";
  return railRow(view)?.step ?? (view.status?.available ? "whats-new" : null);
}

// ---------------------------------------------------------------- phases

export const PHASES: readonly { id: Exclude<UpdatePhase, "preflight">; label: string; line: string; detail: string }[] = [
  { id: "download", label: "Download", line: "From the registry", detail: "The package is downloaded to a folder of its own. Nothing is unpacked yet." },
  { id: "verify", label: "Verify", line: "sha512, npm signature, provenance", detail: "The download is checked against the registry's digest and signature, and against the build that published it." },
  { id: "stage", label: "Stage", line: "Unpacked and checked", detail: "The new version is unpacked beside the one that is running, and every file is checked." },
  { id: "rehearse", label: "Rehearse migrations", line: "On copies of your workspaces", detail: "Each workspace that needs a newer schema is copied, and the copy is upgraded first. Your real workspaces are not touched in this step." },
  { id: "switch", label: "Switch runtime", line: "One step, and it can go back", detail: "This computer starts using the new version. The one before it is kept, so Staple can go back to it." },
  { id: "skills", label: "Update skills", line: "Agent skills Staple manages", detail: "Agent skills that Staple installed are replaced. Yours are left as they are unless you chose otherwise." },
  { id: "restart", label: "Restart and check health", line: "This page reloads by itself", detail: "The server restarts on the same port. If it does not answer as the new version, Staple goes back to the one before." },
];

/** 1 to 7. Before the download starts, the first step is the one coming. */
export function phaseNumber(progress: Pick<UpdateProgress, "phase" | "state"> | null): number {
  const at = PHASES.findIndex((phase) => phase.id === progress?.phase);
  // Waiting happens after the rehearsal and before the switch, which is what it waits to do.
  return progress?.state === "waiting" ? 5 : Math.max(1, at + 1);
}

/** Until the switch, stopping leaves the computer as it was. */
export function canCancel(progress: Pick<UpdateProgress, "phase" | "state"> | null): boolean {
  return progress !== null && ["running", "waiting"].includes(progress.state) && ["preflight", "download", "verify", "stage", "rehearse"].includes(progress.phase);
}

export type PhaseStatus = "done" | "current" | "failed" | "pending" | "not_run";

export function phaseStatus(progress: Pick<UpdateProgress, "phase" | "state"> | null, number: number): PhaseStatus {
  const at = phaseNumber(progress);
  // Refused before the first step: nothing ran.
  if (progress?.state === "failed" && progress.phase === "preflight") return "not_run";
  if (progress?.state === "installed") return "done";
  if (number < at) return "done";
  if (progress?.state === "downloaded") return "pending";
  const stopped = progress !== null && ["failed", "cancelled", "rolled_back"].includes(progress.state);
  if (number > at) return stopped ? "not_run" : "pending";
  return stopped ? "failed" : "current";
}

/** The switch had happened when it stopped, so "nothing changed" would not be true. */
export const failedAfterSwitch = (progress: Pick<UpdateProgress, "phase"> | null): boolean => phaseNumber(progress ? { ...progress, state: "" } : null) >= 5;

// ---------------------------------------------------------------- what it does here

export const HARNESS_NAME: Record<Harness, string> = { claude: "Claude Code", codex: "Codex", agents: "Shared agents" };

export const SKILL_CHIP: Record<SkillClassification, { label: string; tone: "ok" | "warn" | "neutral" | "danger" }> = {
  managed: { label: "Managed", tone: "ok" },
  modified: { label: "Modified", tone: "warn" },
  adoptable: { label: "Not managed", tone: "neutral" },
  foreign: { label: "Linked elsewhere", tone: "neutral" },
  conflict: { label: "Conflict", tone: "danger" },
};

/** What the update does to one skill, `replace` being the person's choice for a modified one. */
export function skillOutcome(item: SkillPlanItem, target: string, replace = false): string {
  switch (item.action) {
    case "will_update":
    case "will_install":
      return `Will update to ${versionText(target)}.`;
    case "already_current":
      return "Already current.";
    case "kept_modified":
      return replace ? `Will be replaced with ${versionText(target)}. Your copy is kept beside it as a backup.` : "Kept. You changed it since Staple installed it.";
    case "blocked_conflict":
      return `Blocked: ${item.reason}.`;
    case "untouched_foreign":
      return "Untouched. Staple never writes through a link, or over a file it did not install.";
  }
}

const names = (items: readonly { harness: Harness }[]): string => listText([...new Set(items.map((item) => HARNESS_NAME[item.harness]))]);

/** The workspaces whose schema rises, apart from the computer's own list of them. */
export const risingWorkspaces = (databases: readonly SchemaDelta[]): SchemaDelta[] =>
  databases.filter((entry) => entry.kind === "workspace" && entry.toSchema > entry.fromSchema);

/** Synced workspaces whose Worker is too old for this release, or has not said that it is new enough. */
export function workerNeed(workers: readonly WorkerNeed[]): { behind: number; unconfirmed: number } {
  const behind = workers.filter((worker) => worker.protocol < worker.workerProtocolMin).length;
  return { behind, unconfirmed: workers.filter((worker) => worker.protocol >= worker.workerProtocolMin && worker.missing.length > 0).length };
}

export function workerSentence(workers: readonly WorkerNeed[]): string | null {
  const { behind, unconfirmed } = workerNeed(workers);
  if (behind > 0) return `${count(behind, "synced workspace")} ${behind === 1 ? "needs" : "need"} a newer sync service. Ask the operator to upgrade it first.`;
  if (unconfirmed > 0) return "Your sync service has not confirmed support for the features in this release. Ask the operator if it needs an update.";
  return null;
}

export interface Impact {
  key: string;
  /** The fact, in medium weight. */
  lead: string;
  rest: string;
  warn?: true;
}

/** "On this computer": what installing the offered release does here, each line leading with the fact. */
export function impactLines(status: UpdateStatus): Impact[] {
  const lines: Impact[] = [];
  const { preflightSummary: plan, running, latest, skills } = status;
  const from = versionText(running.version);
  const rising = risingWorkspaces(plan?.databases ?? []);
  if (rising.length > 0) {
    lines.push({ key: "schema", lead: `Upgrades ${count(rising.length, "workspace")}`, rest: ` to schema ${rising[0]!.toSchema}. A snapshot of each is kept.` });
  }
  const list = plan?.databases.find((entry) => entry.kind === "hub" && entry.toSchema > entry.fromSchema);
  if (list) lines.push({ key: "list", lead: "Upgrades the list of workspaces", rest: ` to schema ${list.toSchema}. A snapshot is kept.` });
  const target = latest?.derived?.skillSha256;
  const replaced = skills.skills.filter((skill) => (skill.classification === "managed" || skill.classification === "adoptable") && skill.sha256 !== target);
  const edited = skills.skills.filter((skill) => skill.classification === "modified");
  if (replaced.length > 0) lines.push({ key: "skills", lead: "Updates the agent skill", rest: ` in ${names(replaced)}.` });
  if (edited.length > 0) lines.push({ key: "edited", lead: `Keeps your edits in ${names(edited)}`, rest: " unless you choose otherwise." });
  lines.push({ key: "sessions", lead: "Open agent sessions", rest: ` stay on ${from} until they restart.` });
  const live = plan?.liveRuns.length ?? 0;
  if (live > 0) {
    lines.push({
      key: "runs",
      lead: live === 1 ? "1 Autopilot run is live." : `${live} Autopilot runs are live.`,
      rest: plan!.schemaRises ? ` The install waits for ${live === 1 ? "it" : "them"} to finish.` : ` ${live === 1 ? "It keeps" : "They keep"} going.`,
      warn: true,
    });
  }
  const worker = workerSentence(plan?.workers ?? []);
  if (worker) lines.push({ key: "worker", lead: "Sync service.", rest: ` ${worker}`, warn: true });
  if (running.channel === "nightly" && latest?.channel === "stable") {
    lines.push({ key: "channel", lead: "Moves from nightly to stable.", rest: " A workspace a nightly already upgraded cannot be opened by an older stable version.", warn: true });
  }
  return lines;
}

/** The server's own sentence about what blocks an update, in this page's words for the places it names. */
export const blockerText = (text: string): string => text.replace(/\bfor hub\b/g, "for your list of workspaces").replace(/([^.])$/, "$1.");

/** The plan's warnings, without the ones the Worker sentence already says better. */
export function otherWarnings(warnings: readonly string[], workers: readonly WorkerNeed[]): string[] {
  return warnings.filter((text) => !workers.some((worker) => text.startsWith(worker.repositoryId))).map(blockerText);
}

// ---------------------------------------------------------------- notices and the strip

/** "Runs resume after a restart. Horizons on a timeline. 4 more changes." */
export function highlightsLine(releases: readonly ReleaseNotes[]): string {
  const titles = releases.flatMap((release) => release.highlights.map((highlight) => highlight.title));
  const more = titles.length - 2;
  return [...titles.slice(0, 2), ...(more > 0 ? [`${count(more, "more change")}`] : [])].map((title) => `${title}.`).join(" ");
}

/** Once per release: not after it was dismissed, and after "Remind me tomorrow" once more a day later. */
export function firstSightingDue(status: UpdateStatus, now: number): boolean {
  if (!status.latest) return false;
  if (status.snoozedUntil) return now >= Date.parse(status.snoozedUntil);
  return status.dismissedNoticeVersion !== status.latest.version;
}

/** What the update that just finished did: the workspaces it upgraded, the skills, and who has to restart. */
export function updatedLine(status: UpdateStatus): string {
  const last = status.history.find((entry) => entry.outcome === "installed" && entry.toVersion === status.running.version);
  const parts: string[] = [];
  if (last?.trigger === "policy") parts.push("Your update policy started this.");
  if (last?.trigger === "auto") parts.push("Staple installed it while this computer was idle.");
  if (last?.migratedWorkspaces.length) parts.push(`${count(last.migratedWorkspaces.length, "workspace")} upgraded to schema ${status.running.workspaceSchema ?? "of this version"}.`);
  const updated = status.skills.skills.filter((skill) => last?.skillsUpdated.includes(skill.path));
  if (updated.length > 0) parts.push(`The agent skill in ${names(updated)} is current.`);
  parts.push("Restart open agent sessions to load it.");
  return parts.join(" ");
}

export function rollbackText(rollback: UpdateRollback): { line: string; detail: string } {
  const { failedVersion, rolledBackTo, migratedWorkspaces: moved } = rollback;
  const back = versionText(rolledBackTo);
  return {
    line: `Update to ${versionText(failedVersion)} was rolled back. This computer is on ${back} again.`,
    detail: moved.length === 0
      ? "The new server failed its health check. No workspace was changed."
      : `The new server failed its health check. Database migrations are not undone: ${listText(moved)} ${moved.length === 1 ? "is" : "are"} on the newer schema and ${moved.length === 1 ? "stays" : "stay"} closed on ${back} until you retry the update.`,
  };
}

// ---------------------------------------------------------------- settings

export const CHANNEL_NAME: Record<UpdateChannel | "dev", string> = { stable: "stable", nightly: "nightly", dev: "local build" };

export const MODE_TEXT: Record<UpdateConfig["mode"], { label: string; what: string }> = {
  notify: { label: "Ask first", what: "Staple tells you. Nothing is downloaded until you say so." },
  download_then_ask: { label: "Download, then ask", what: "Staple downloads and checks it, then asks you." },
  auto_idle: { label: "Install when idle", what: "Staple checks its signature and provenance, rehearses database migrations on copies, installs it and restarts, all by itself. It waits until this computer has been idle for 15 minutes with no live Autopilot run." },
};

/** What "Install when idle" does from here on, or null while it is not the choice. */
export function autoInstallLine({ mode, check, idleWindow }: Pick<UpdateConfig, "mode" | "check" | "idleWindow">): string | null {
  if (mode !== "auto_idle") return null;
  if (!check) return "Nothing installs yet: turn on Check for updates, so Staple can find one.";
  return idleWindow
    ? `Automatic installs are on, between ${idleWindow.start} and ${idleWindow.end}, once this computer is idle.`
    : "Automatic installs are on, at any time of day, once this computer is idle.";
}

const TRIGGER: Record<UpdateHistoryEntry["trigger"], string> = {
  settings: "From the app", rail: "From the app", cli: "From a terminal", policy: "Update policy", rollback: "Rolled back by you", auto: "Automatic",
};

/** "From the app · 41 s · 3 workspaces upgraded". */
export function historyLine(entry: UpdateHistoryEntry): string {
  const parts = [TRIGGER[entry.trigger], elapsedText(entry.durationMs)];
  if (entry.outcome === "rolled_back") parts.push("health check failed after the restart");
  else if (entry.error) parts.push(entry.error);
  if (entry.migratedWorkspaces.length > 0) parts.push(`${count(entry.migratedWorkspaces.length, "workspace")} upgraded`);
  else if (entry.outcome === "rolled_back") parts.push("no workspace changed");
  return parts.join(" · ");
}

export const HISTORY_CHIP: Record<UpdateHistoryEntry["outcome"], { label: string; tone: "ok" | "warn" | "danger" | "neutral" }> = {
  installed: { label: "Installed", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  rolled_back: { label: "Rolled back", tone: "warn" },
};
