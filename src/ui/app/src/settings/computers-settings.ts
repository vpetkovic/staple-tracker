/**
 * SETTINGS → YOUR COMPUTERS, the pure half: which computer needs a person first, what each one says,
 * and what the policy does in a sentence.
 *
 * The list is the sync service's last answer, kept on this computer. It is never asked for on a
 * mount: "Ask again" is the press that does.
 */
import { count, plainAge } from "@/lib/plain-language";
import type { SettingCategoryView } from "@/lib/settings";
import { CHANNEL_NAME, isOlder, listText, versionText } from "@/lib/update-text";
import type { BuildIdentity, Computer, ComputerPolicy, ComputerPolicyInput, ComputerRuntime, ComputersRefusal, UpdateChannel } from "@/lib/update-types";
import type { Tone } from "./page/blocks";

export const COMPUTERS_CATEGORY: SettingCategoryView = {
  id: "computers",
  label: "Your computers",
  description: "Every computer signed in to your sync service, and the update policy they follow.",
  scope: "global",
  editor: "fields",
  order: 81,
};

export function isComputersCategory(id: string | null | undefined): boolean {
  return id === COMPUTERS_CATEGORY.id;
}

/** A computer checks in every few minutes while it runs. A day of silence is a computer that is off. */
export const OFFLINE_AFTER_MS = 24 * 60 * 60_000;

/** Where a computer sits in the list: this one, then what needs a person, then what is under way. */
export type ComputerGroup = "self" | "problem" | "updating" | "healthy" | "offline" | "silent";
const ORDER: readonly ComputerGroup[] = ["self", "problem", "updating", "healthy", "offline", "silent"];

export interface ComputerRow {
  deviceId: string;
  self: boolean;
  group: ComputerGroup;
  name: string;
  /** "macOS · Node 22 · seen 12 min ago". */
  facts: string;
  /** The version it runs, when it is known. */
  runs: string | null;
  /** "v0.3.0", "v0.3.0 → v0.4.0"; null when it shares none. */
  version: string | null;
  chip: string;
  tone: Tone;
  /** Workspaces it cannot read, because another computer moved them to a newer schema. */
  paused: string[];
  /** Asking it to go first would do something: it follows the policy and is behind. */
  canGoFirst: boolean;
}

const PLATFORM: Record<ComputerRuntime["platformFamily"], string> = { linux: "Linux", macos: "macOS", windows: "Windows", other: "Another system" };

const UNDER_WAY: ReadonlySet<ComputerRuntime["updateState"]> = new Set(["downloading", "preparing", "updating"]);

function stateChip(runtime: ComputerRuntime, paused: boolean): { chip: string; tone: Tone; group: ComputerGroup } {
  // Sync stopping is the news, whatever the update is doing: nothing else on the row explains it.
  if (paused) return { chip: "Sync paused", tone: "warn", group: "problem" };
  switch (runtime.updateState) {
    case "failed":
      return { chip: "Update failed", tone: "danger", group: "problem" };
    case "rolled_back":
      return { chip: "Rolled back", tone: "warn", group: "problem" };
    case "blocked":
      // The policy's channel is not the one it runs, and only that computer can change that.
      if (runtime.errorCode === "channel_mismatch") return { chip: "On another channel", tone: "warn", group: "problem" };
      return { chip: "Cannot update", tone: "warn", group: "problem" };
    case "downloading":
    case "preparing":
    case "updating":
      return { chip: "Updating…", tone: "info", group: "updating" };
    case "ready":
      return { chip: "Ready to restart", tone: "info", group: "updating" };
    case "waiting":
      return { chip: "Waiting to install", tone: "info", group: "updating" };
    case "available":
      return { chip: "Update available", tone: "info", group: "healthy" };
    case "newer_than_target":
      return { chip: "Newer than the policy", tone: "neutral", group: "healthy" };
    case "check_failed":
      return { chip: "Could not check", tone: "warn", group: "healthy" };
    case "unmanaged":
      return { chip: "Updated by hand", tone: "neutral", group: "healthy" };
    case "off":
      return { chip: "Following", tone: "neutral", group: "healthy" };
    default:
      return { chip: "Up to date", tone: "ok", group: "healthy" };
  }
}

const seen = (at: number | null, now: number): string => (at === null ? "never seen" : now - at < 60_000 ? "seen just now" : `seen ${plainAge((now - at) / 1000)} ago`);

/** One computer as its row. This computer's version is known here, whether or not it shares it. */
export function computerRow(computer: Computer, options: { self: boolean; running: BuildIdentity | null; auto: boolean; now: number }): ComputerRow {
  const { self, running, auto, now } = options;
  const { runtime, deviceId } = computer;
  const name = computer.label || (self ? "This computer" : "Unnamed computer");
  const known = runtime?.version ?? (self ? running?.version : undefined);
  const runs = known ? versionText(known) : null;
  const base = { deviceId, self, name, runs, paused: [], canGoFirst: false };
  if (!runtime) {
    return self
      ? { ...base, group: "self", facts: "Not following your policy, so the others do not see its version", version: runs, chip: "Not following", tone: "neutral" }
      : { ...base, group: "silent", facts: `Updates on its own · version not shared · ${seen(computer.lastSeenAt, now)}`, version: null, chip: "Not following", tone: "neutral" };
  }
  const paused = (runtime.schemaAheadWorkspaces ?? []).map((entry) => entry.slug);
  const state = stateChip(runtime, paused.length > 0);
  const offline = !self && state.group !== "problem" && (computer.lastSeenAt === null || now - computer.lastSeenAt > OFFLINE_AFTER_MS);
  const target = UNDER_WAY.has(runtime.updateState) || runtime.updateState === "waiting" || runtime.updateState === "ready" ? runtime.targetVersion : null;
  return {
    ...base,
    group: self ? "self" : offline ? "offline" : state.group,
    facts: [
      PLATFORM[runtime.platformFamily],
      `Node ${runtime.nodeMajor}`,
      ...(self ? ["follows your policy"] : offline ? [`offline, ${seen(computer.lastSeenAt, now)}`, "catches up when it is back"] : [seen(computer.lastSeenAt, now)]),
    ].join(" · "),
    version: target && target !== runtime.version ? `${versionText(runtime.version)} → ${versionText(target)}` : versionText(runtime.version),
    chip: offline ? "Offline" : state.chip,
    tone: offline ? "neutral" : state.tone,
    paused,
    canGoFirst: !self && auto && runtime.following && !UNDER_WAY.has(runtime.updateState),
  };
}

export function computerRows(devices: readonly Computer[], options: { selfDeviceId: string | null; running: BuildIdentity | null; policy: ComputerPolicy | null; now: number }): ComputerRow[] {
  const { selfDeviceId, running, policy, now } = options;
  return devices
    .map((computer) => computerRow(computer, { self: computer.deviceId === selfDeviceId, running, auto: policy?.mode === "auto", now }))
    .sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || Number(b.paused.length > 0) - Number(a.paused.length > 0) || a.name.localeCompare(b.name));
}

/** Why a computer's sync is paused, and what ends it. */
export function pausedText(row: ComputerRow): string {
  const one = row.paused.length === 1;
  return `${listText(row.paused)} ${one ? "was" : "were"} moved to a newer schema by another computer, and ${row.runs ?? "its version"} cannot read ${one ? "it" : "them"}. Sync for ${one ? "it" : "them"} starts again by itself once ${row.self ? "this computer" : row.name} updates.`;
}

// ---------------------------------------------------------------- the policy

export interface PolicyDraft {
  mode: ComputerPolicyInput["mode"];
  channel: UpdateChannel;
  pinned: boolean;
  /** The version while it is pinned, as typed. */
  version: string;
  window: { start: string; end: string };
}

/** The policy as the bar edits it. Before there is one, it starts on this computer's own channel. */
export function draftOf(policy: ComputerPolicy | null, local: UpdateChannel): PolicyDraft {
  const pinned = policy !== null && policy.target !== "latest";
  return { mode: policy?.mode ?? "off", channel: policy?.channel ?? local, pinned, version: pinned ? policy.target : "", window: policy?.installWindow ?? { start: "", end: "" } };
}

export const typedVersion = (text: string): string => text.trim().replace(/^v/i, "");

const isVersion = (text: string): boolean => /^\d+\.\d+\.\d+(-nightly\.\d{8}\.\d+)?$/.test(text);

/** A version names its own channel. */
const channelOf = (version: string): UpdateChannel => (version.includes("-nightly.") ? "nightly" : "stable");

/** The draft with the pin as typed. A nightly's version can only be meant for Nightly, so it chooses it. */
export const withVersion = (draft: PolicyDraft, text: string): PolicyDraft => ({ ...draft, version: text, channel: channelOf(text) === "nightly" ? "nightly" : draft.channel });

export const VERSION_EXAMPLE: Record<UpdateChannel, string> = { stable: "0.4.0", nightly: "0.5.0-nightly.20261223.0" };

/** Why the draft cannot be saved, or null. */
export function draftProblem(draft: PolicyDraft): string | null {
  const version = typedVersion(draft.version);
  if (draft.pinned && !isVersion(version)) return `Enter the version to pin, like ${VERSION_EXAMPLE[draft.channel]}.`;
  if (draft.pinned && channelOf(version) !== draft.channel) {
    const own = channelOf(version);
    return `${versionText(version)} is a ${own} release. Choose ${own === "stable" ? "Stable" : "Nightly"}, or pin a ${draft.channel} one.`;
  }
  if (!!draft.window.start !== !!draft.window.end) return "Set both times, or neither.";
  return null;
}

/** The whole policy to save: what this bar does not show is carried over from the one it was read from. */
export function policyInput(draft: PolicyDraft, policy: ComputerPolicy | null): ComputerPolicyInput {
  return {
    mode: draft.mode,
    channel: draft.channel,
    target: draft.pinned ? typedVersion(draft.version) : "latest",
    installWindow: draft.window.start && draft.window.end ? draft.window : null,
    priorityDeviceId: policy?.priorityDeviceId ?? null,
    ...(policy ? { triggerNonce: policy.triggerNonce } : {}),
  };
}

export function samePolicy(draft: PolicyDraft, policy: ComputerPolicy | null, local: UpdateChannel): boolean {
  const saved = draftOf(policy, local);
  return draft.mode === saved.mode && draft.channel === saved.channel && draft.pinned === saved.pinned && (!draft.pinned || typedVersion(draft.version) === saved.version) && draft.window.start === saved.window.start && draft.window.end === saved.window.end;
}

/** What the policy does, in one sentence. It follows the bar as it is edited. */
export function policySentence(draft: PolicyDraft): string {
  const version = typedVersion(draft.version);
  const channel = CHANNEL_NAME[draft.channel];
  const target = !draft.pinned ? `the latest ${channel} release` : isVersion(version) && channelOf(version) === draft.channel ? `the ${channel} release ${versionText(version)}` : `the ${channel} release you pin`;
  switch (draft.mode) {
    case "off":
      return "Each computer updates on its own. The ones that follow only report their version here.";
    case "notify":
      return `Each computer that follows says when it is not on ${target}, and waits for you.`;
    case "auto": {
      const when = draft.window.start && draft.window.end ? `between ${draft.window.start} and ${draft.window.end}, its own time, ` : "";
      return `Each computer that follows downloads ${target}, checks its npm signature and provenance, and installs ${when}when nothing is running.`;
    }
  }
}

/** Behind the version the others are on, so "Update all now" would move somebody. */
export function behindCount(devices: readonly Computer[], policy: ComputerPolicy | null): number {
  const versions = devices.flatMap((computer) => (computer.runtime ? [computer.runtime.version] : []));
  const target = policy && policy.target !== "latest" ? policy.target : versions.reduce((newest, version) => (isOlder(newest, version) ? version : newest), "0.0.0");
  return versions.filter((version) => isOlder(version, target)).length;
}

export const askedText = (devices: number, fetchedAt: string | null, now: number): string =>
  [count(devices, "computer"), fetchedAt === null ? null : now - Date.parse(fetchedAt) < 60_000 ? "asked just now" : `asked ${plainAge((now - Date.parse(fetchedAt)) / 1000)} ago`].filter(Boolean).join(" · ");

/** Why the sync service gave no list, and what to do. */
export function refusalText(reason: ComputersRefusal["reason"]): { title: string; text: string } {
  switch (reason) {
    case "disconnected":
      return { title: "Sync is not connected", text: "This page lists the computers on your sync service. Connect the list of workspaces to it first, under Workspace list backup. This computer keeps updating on its own." };
    case "worker_lacks_fleet":
      return { title: "Your sync service needs an update", text: "It cannot carry an update policy yet, so each computer updates on its own. Ask the operator to upgrade the service to set a policy. Sync itself keeps working." };
    case "revoked":
      return { title: "This computer was signed out", text: "Your sync service no longer accepts it. Connect it again to see your computers." };
    case "offline":
      return { title: "Your sync service did not answer", text: "This is the last list it gave. Ask again when you are back online." };
  }
}
