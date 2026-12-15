/**
 * SETTINGS → LABS, THE PURE HALF. Everything the Labs page decides that can be decided without a
 * DOM: what a row's switch, note and lines say in each state, who changed it and when in words,
 * the nav's count, the All workspaces count, when a press asks first and what the confirmation
 * says, the Details line and facts, and which former experiments are still listed.
 *
 * The server owns every value (`GET /api/labs`, core/labs-report.ts): stored, effective, lock,
 * pause, provenance, open conflict, the value a running server keeps. This file only words it.
 */
import type { LabFlagReport, LabsFormerFlag, LabsMembers, LabsReport, LabsWorkspaceReport, WorkspaceRef } from "@/lib/types";

/** The flag ids a row names among its own scope's flags, as titles ("Configurable agent flows"). */
export function titlesOf(ids: readonly string[], siblings: readonly LabFlagReport[]): string {
  const titles = ids.map((id) => siblings.find((flag) => flag.id === id)?.title ?? id);
  return joinWords(titles);
}

/** "a", "a and b", "a, b and c". */
export function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

const onOff = (on: boolean) => (on ? "on" : "off");

// ---------------------------------------------------------------- the switch

export interface SwitchView {
  /** Where the thumb is. */
  checked: boolean;
  /** It cannot be pressed: forced by the environment, or a requirement is off. Still focusable. */
  locked: boolean;
}

/**
 * The switch for a flag in one place. `pending` is a press the server has not answered yet: the
 * thumb is already where the press put it. Otherwise the thumb is the effective value, which is
 * the saved one for a flag that applies at the next start (`running` is what this server keeps).
 */
export function switchView(flag: LabFlagReport, pending: boolean | null = null): SwitchView {
  return { checked: pending ?? flag.effective, locked: flag.lockedBy !== undefined };
}

// ---------------------------------------------------------------- who and when

/** The reader's own actor: their configured name, else the page's default actor. */
export function readerActor(humanName: string | null | undefined): string {
  const name = (humanName ?? "").trim();
  return name === "" ? "ui" : name;
}

/** "you" for the reader, the actor's name for anybody else. */
export function actorWord(actor: string | null | undefined, me: string, capital = false): string {
  if (actor === null || actor === undefined || actor === "") return capital ? "Someone" : "someone";
  if (actor === me) return capital ? "You" : "you";
  return actor;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Under 24 hours relative ("just now", "3 hours ago"); else a short date, with the year once it is not this year. */
export function whenWords(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const seconds = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const day = `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  return at.getFullYear() === now.getFullYear() ? day : `${day}, ${at.getFullYear()}`;
}

export interface Provenance {
  text: string;
  /** The full timestamp, for the note's title. */
  title: string;
}

/**
 * "Turned on by mira · Dec 8", from the last `setting_changed` for the key. A workspace flag only:
 * `config.json` records no author. A flag never touched has none.
 */
export function provenance(flag: LabFlagReport, me: string, now: Date): Provenance | null {
  if (flag.scope !== "workspace" || !flag.changedAt) return null;
  const verb = flag.stored === null ? "Set back to its default" : `Turned ${onOff(flag.stored)}`;
  const by = flag.changedBy ? ` by ${actorWord(flag.changedBy, me)}` : "";
  return { text: `${verb}${by} · ${whenWords(flag.changedAt, now)}`, title: new Date(flag.changedAt).toLocaleString() };
}

// ---------------------------------------------------------------- the row's words

export type RowCondition = "env" | "paused" | "needs" | "conflict" | "restart" | "plain";

/** Which state a row is in, the one its note and line speak for. Locks first: they decide what a press does. */
export function rowCondition(flag: LabFlagReport): RowCondition {
  if (flag.lockedBy === "env") return "env";
  if (flag.paused) return "paused";
  if (flag.lockedBy === "requires") return "needs";
  if (flag.conflict) return "conflict";
  if (flag.restartPending) return "restart";
  return "plain";
}

export interface RowWords {
  /** Under the switch: one line. A locked, paused or conflicted row's own word replaces the provenance. */
  note: string | null;
  noteTitle?: string;
  /** Under the row, full width: why the switch cannot do what it looks like it does. */
  reason: string | null;
}

/**
 * What a row says beside and under its switch. `saving`: a press has been waiting long enough
 * (400ms) to say so.
 */
export function rowWords(flag: LabFlagReport, siblings: readonly LabFlagReport[], me: string, now: Date, saving = false): RowWords {
  const needs = titlesOf(flag.requires, siblings);
  const where = flag.scope === "workspace" ? "in this workspace" : "on this computer";
  const condition = rowCondition(flag);
  const words = (): RowWords => {
    switch (condition) {
      case "env":
        return {
          note: "Set by server environment",
          reason:
            flag.scope === "workspace"
              ? `Locked ${onOff(flag.effective)} for every workspace this server opens, by STAPLE_LABS. Nothing is written to the workspace, so other computers are not affected.`
              : `Locked ${onOff(flag.effective)} by STAPLE_LABS where Staple was started. Your saved choice (${flag.stored === null ? "off" : onOff(flag.stored)}) applies again when the variable is removed.`,
        };
      case "paused":
        return { note: "Paused", reason: `Paused while ${needs} is off. It comes back on with it.` };
      case "needs":
        return { note: `Needs ${needs}`, reason: `Turn on ${needs} ${where} first.` };
      case "conflict":
        return { note: "Differs on two devices", reason: null };
      case "restart":
        return { note: `${flag.effective ? "On" : "Off"} at next start`, reason: null };
      case "plain": {
        const made = provenance(flag, me, now);
        return made ? { note: made.text, noteTitle: made.title, reason: null } : { note: null, reason: null };
      }
    }
  };
  const said = words();
  return saving ? { ...said, note: "Saving…", noteTitle: undefined } : said;
}

/** The neutral notice under a flag that applies at the next start, after it was flipped. */
export function restartNotice(flag: LabFlagReport): string {
  return `Saved. ${flag.title} turns ${onOff(flag.effective)} the next time Staple starts on this computer. This window stays as it is.`;
}

export interface ConflictWords {
  text: string;
  keep: { label: string; take: "local" };
  take: { label: string; take: "remote" };
}

/** The amber notice for two offline changes, and its two answers. Null without a conflict. */
export function conflictWords(flag: LabFlagReport): ConflictWords | null {
  const conflict = flag.conflict;
  if (!conflict) return null;
  const local = conflict.local === true;
  const remote = conflict.remote === true;
  return {
    text: `This device has it ${onOff(local)}, and another device turned it ${onOff(remote)} before the two synced. This device keeps it ${onOff(local)} until you choose.`,
    keep: { label: `Keep ${onOff(local)}`, take: "local" },
    take: { label: `Turn ${onOff(remote)}`, take: "remote" },
  };
}

/** The line a poll leaves under a row somebody else changed, and what the live region says once. */
export function changedElsewhere(flag: LabFlagReport, me: string, ws: string | null): { line: string; announce: string } {
  const value = onOff(flag.effective);
  if (flag.scope === "computer") {
    return {
      line: `This was turned ${value} from another window or the CLI, just now.`,
      announce: `${flag.title} was turned ${value} on this computer.`,
    };
  }
  const who = actorWord(flag.changedBy, me, true);
  const from = flag.changedBy && flag.changedBy !== me ? "from another device" : "from another window or the CLI";
  return {
    line: `${who} turned this ${value} ${from}, just now.`,
    announce: `${flag.title} was turned ${value}${ws ? ` in ${ws}` : ""} by ${actorWord(flag.changedBy, me)}.`,
  };
}

/** The store's refusal under the row: what failed, then the store's own sentence. */
export function refusalLine(value: boolean, message: string): string {
  return `Couldn't turn this ${onOff(value)}. ${message}`;
}

// ---------------------------------------------------------------- Details

const SURFACE_WORDS: Record<LabFlagReport["surfaces"][number], string> = { ui: "UI", cli: "CLI", mcp: "MCP", http: "the API", sync: "sync" };

/** The items after "Details": what it changes, when it applies, what it needs. */
export function detailsItems(flag: LabFlagReport, siblings: readonly LabFlagReport[]): string[] {
  const items: string[] = [];
  if (flag.surfaces.length > 0) items.push(`Changes ${joinWords(flag.surfaces.map((surface) => SURFACE_WORDS[surface]))}`);
  if (flag.takesEffect === "next-start") items.push("Applies at next start");
  if (flag.requires.length > 0) items.push(`Needs ${titlesOf(flag.requires, siblings)}`);
  return items;
}

export function takesEffectWords(flag: Pick<LabFlagReport, "scope" | "takesEffect">): string {
  if (flag.takesEffect === "next-start") return "The next time Staple starts on this computer.";
  return flag.scope === "workspace" ? "Immediately here. On other devices as each one syncs." : "Immediately, in every open window on this computer.";
}

export function storedWords(flag: Pick<LabFlagReport, "scope">): string {
  return flag.scope === "workspace"
    ? "This workspace's settings. Synced to every device and member, and recorded in its history."
    : "~/.staple/config.json on this computer. Never synced.";
}

/** What a person runs here: the verb is the opposite of the switch. */
export function commandFor(flag: LabFlagReport, ws: string | null): string {
  const where = flag.scope === "workspace" && ws ? ` --ws ${ws}` : "";
  return `staple labs ${flag.effective ? "off" : "on"} ${flag.id}${where} --person`;
}

/**
 * The workspace an idea reference opens in, when one with that prefix is registered here
 * (`I-APP-12` -> the workspace prefixed `APP`). Null otherwise: an id nobody here can open is noise.
 */
export function ideaWorkspace(ideaRef: string | undefined, workspaces: readonly WorkspaceRef[]): string | null {
  if (!ideaRef) return null;
  const prefix = /^I-([A-Z][A-Z0-9]*)-[1-9][0-9]*$/.exec(ideaRef)?.[1];
  if (!prefix) return null;
  return workspaces.find((workspace) => workspace.prefix === prefix)?.slug ?? null;
}

/** The address that opens an idea in Plan, on its own workspace. */
export function ideaHref(href: string, ideaRef: string, ws: string): string {
  const url = new URL(href);
  url.search = new URLSearchParams({ ws, view: "plan", issue: ideaRef }).toString();
  return url.toString();
}

// ---------------------------------------------------------------- counts

/** The scope-free id of a flag in one place: the same flag in two workspaces is two keys. */
export function placeKey(flag: Pick<LabFlagReport, "id" | "scope">, ws: string | null): string {
  return flag.scope === "computer" ? `computer:${flag.id}` : `${ws ?? ""}:${flag.id}`;
}

/**
 * The Labs row's mark: experiments whose switch is on for this computer, plus the workspace the
 * report was read for; read for every workspace, a workspace experiment counts once if it is on
 * in any of them.
 */
export function labsOnCount(report: LabsReport | null): number {
  if (!report) return 0;
  const workspaceOn = new Set<string>();
  for (const workspace of report.workspaces) for (const flag of workspace.flags) if (flag.effective) workspaceOn.add(flag.id);
  return report.computer.flags.filter((flag) => flag.effective).length + workspaceOn.size;
}

/** "3 on", and its title. Null at zero: nothing is drawn. */
export function labsMark(count: number): { text: string; title: string } | null {
  if (count <= 0) return null;
  return { text: `${count} on`, title: `${count} ${count === 1 ? "experiment" : "experiments"} on` };
}

/** All workspaces: "On in 1 of 3", "Off in all 3", "On in all 3". */
export function acrossCount(id: string, workspaces: readonly LabsWorkspaceReport[]): string {
  const rows = workspaces.filter((workspace) => workspace.flags.some((flag) => flag.id === id));
  const on = rows.filter((workspace) => workspace.flags.find((flag) => flag.id === id)?.effective).length;
  const n = rows.length;
  if (n === 1) return on === 1 ? "On" : "Off";
  if (on === 0) return `Off in all ${n}`;
  if (on === n) return `On in all ${n}`;
  return `On in ${on} of ${n}`;
}

/** The switcher's order, with the workspace the page is on first. */
export function orderWorkspaces<T extends { slug: string }>(rows: readonly T[], order: readonly WorkspaceRef[], current: string): T[] {
  const rank = (slug: string) => (slug === current ? -1 : (() => {
    const at = order.findIndex((workspace) => workspace.slug === slug);
    return at === -1 ? order.length : at;
  })());
  return [...rows].sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug));
}

/** "3 members", "your 2 devices", or "this computer only". */
export function reachWords(members: LabsMembers): string {
  if (members.count > 1) return `${members.count} members`;
  if (members.devices !== null && members.devices > 1) return `your ${members.devices} devices`;
  return "this computer only";
}

/** The Workspace group's hint: what a change reaches. `narrow`: the line that replaces the badge under 34rem. */
export function workspaceHint(members: LabsMembers | null, narrow = false): string {
  if (members === null) return "Each switch changes one workspace";
  if (members.shared) return narrow ? `Shared with ${members.count} members. A change reaches all of them.` : "Synced. A change reaches every member.";
  if (members.names.length > 0) return "Synced to your other devices";
  return "Only on this computer until this workspace syncs";
}

/** This computer's group hint; a page served to another device names the computer it is served from. */
export function computerHint(remote: boolean, name: string): string {
  return remote ? `${name}, the computer this page is served from · never synced` : "Every workspace here · never synced";
}

/** Is the page served from another computer (a phone over the tailnet)? */
export function isRemotePage(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return !(host === "localhost" || host === "::1" || host.endsWith(".localhost") || /^127\./.test(host));
}

// ---------------------------------------------------------------- confirmation

/** A press asks first only when it reaches other people: a workspace experiment in a shared workspace. */
export function asksFirst(flag: Pick<LabFlagReport, "scope">, members: LabsMembers | null): boolean {
  return flag.scope === "workspace" && members !== null && members.shared;
}

export interface ConfirmCopy {
  title: string;
  description: string;
  facts: Array<{ label: string; value: string }>;
  line: string | null;
  confirmLabel: string;
  busyLabel: string;
  /** The flag already has the value: the dialog says so and only closes. */
  stale: boolean;
}

/**
 * What the shared-change confirmation says. `value` is what the press asks for; when the flag
 * already has it (a poll brought somebody else's change), the dialog goes stale in place.
 * `dependents` are the flags in that workspace that need this one and are on: they pause.
 */
export function confirmCopy(input: {
  flag: LabFlagReport;
  value: boolean;
  ws: string;
  members: LabsMembers;
  dependents: readonly LabFlagReport[];
  me: string;
  now: Date;
}): ConfirmCopy {
  const { flag, value, ws, members, me, now } = input;
  const verb = onOff(value);
  if (flag.effective === value) {
    const who = actorWord(flag.changedBy, me, true);
    const when = flag.changedAt ? whenWords(flag.changedAt, now).replace(/^just now$/, "a moment ago") : null;
    return {
      title: `Already ${verb} in ${ws}`,
      description: `${who} turned ${verb} ${flag.title}${when ? ` ${when}` : ""}. Nothing more to do.`,
      facts: [],
      line: null,
      confirmLabel: "Close",
      busyLabel: "Close",
      stale: true,
    };
  }
  const devices = members.devices !== null && members.devices > 0 ? `, on ${members.devices} ${members.devices === 1 ? "device" : "devices"}` : "";
  const reaches = members.names.map((name, index) => (index === 0 ? `${name} (you)` : name)).join(", ");
  const facts: ConfirmCopy["facts"] = [{ label: "Reaches", value: reaches }];
  if (value) {
    facts.push({ label: "When on", value: flag.whenOn }, { label: "If you turn it off later", value: flag.whenOff });
  } else {
    facts.push({ label: "What stops", value: flag.whenOn }, { label: "What is kept", value: flag.whenOff });
    const pausing = input.dependents.filter((dependent) => dependent.effective);
    if (pausing.length > 0) {
      facts.push({
        label: "Also pauses",
        value: `${joinWords(pausing.map((dependent) => dependent.title))}, which ${pausing.length === 1 ? "needs" : "need"} it. ${pausing.length === 1 ? "It comes" : "They come"} back on with it.`,
      });
    }
  }
  return {
    title: `Turn ${verb} ${flag.title} in ${ws}?`,
    description: `${ws} is shared. This turns it ${verb} for all ${members.count} members${devices}, as each one syncs.`,
    facts,
    line: "Recorded in the workspace's history under your name.",
    confirmLabel: `Turn ${verb} for ${members.count} members`,
    busyLabel: value ? "Turning on…" : "Turning off…",
    stale: false,
  };
}

/** The flags of one workspace that need `id`. */
export function dependentsOf(id: string, flags: readonly LabFlagReport[]): LabFlagReport[] {
  return flags.filter((flag) => flag.requires.includes(id));
}

// ---------------------------------------------------------------- the report's pieces

/** Every workspace experiment once, from the first workspace that lists it (the registry is the same in each). */
export function workspaceFlagIds(report: LabsReport): string[] {
  const ids: string[] = [];
  for (const workspace of report.workspaces) for (const flag of workspace.flags) if (!ids.includes(flag.id)) ids.push(flag.id);
  return ids;
}

/** Nothing to switch on this computer or in any workspace read. */
export function hasNoExperiments(report: LabsReport): boolean {
  return report.computer.flags.length === 0 && report.workspaces.every((workspace) => workspace.flags.length === 0);
}

/**
 * A write's answer folded into the report on screen: this computer's flags as answered, and each
 * workspace it read replaced; every other workspace kept. On All workspaces a write answers its
 * own workspace only.
 */
export function mergeReport(current: LabsReport | null, answer: LabsReport): LabsReport {
  if (!current) return answer;
  const answered = new Map(answer.workspaces.map((workspace) => [workspace.slug, workspace]));
  const kept = current.workspaces.map((workspace) => answered.get(workspace.slug) ?? workspace);
  const added = answer.workspaces.filter((workspace) => !current.workspaces.some((existing) => existing.slug === workspace.slug));
  return { ...answer, workspaces: [...kept, ...added] };
}

/** Each flag in each place, keyed by `placeKey`. */
export function flagsByPlace(report: LabsReport | null): Map<string, { flag: LabFlagReport; ws: string | null }> {
  const out = new Map<string, { flag: LabFlagReport; ws: string | null }>();
  if (!report) return out;
  for (const flag of report.computer.flags) out.set(placeKey(flag, null), { flag, ws: null });
  for (const workspace of report.workspaces) for (const flag of workspace.flags) out.set(placeKey(flag, workspace.slug), { flag, ws: workspace.slug });
  return out;
}

/**
 * The places this page wrote, and the flags in the same place that need one of them: turning a
 * requirement off pauses its dependents in the same paint, and that is this page's doing too.
 */
export function ownPlaces(own: Iterable<string>, places: ReturnType<typeof flagsByPlace>): Set<string> {
  const out = new Set(own);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [key, { flag, ws }] of places) {
      if (out.has(key)) continue;
      if (flag.requires.some((id) => out.has(placeKey({ id, scope: flag.scope }, ws)))) {
        out.add(key);
        grew = true;
      }
    }
  }
  return out;
}

/** The places whose value moved between two reads, other than the ones this page just wrote. */
export function movedPlaces(before: LabsReport | null, after: LabsReport, own: ReadonlySet<string>): string[] {
  if (!before) return [];
  const was = flagsByPlace(before);
  const moved: string[] = [];
  for (const [key, { flag }] of flagsByPlace(after)) {
    const prior = was.get(key);
    if (prior && prior.flag.effective !== flag.effective && !own.has(key)) moved.push(key);
  }
  return moved;
}

// ---------------------------------------------------------------- no longer experiments

const release = (version: string): [number, number, number] | null => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

/**
 * Where "No longer experiments" starts: the minor release before this one. A build from source
 * (`0.0.0-dev`) keeps everything, as does a version that does not parse.
 */
export function formerSince(current: string): string | null {
  const at = release(current);
  if (!at || (at[0] === 0 && at[1] === 0)) return null;
  return `${at[0]}.${Math.max(0, at[1] - 1)}.0`;
}

/** What left Labs in the last two minor releases, newest first (the report's order). */
export function recentFormer(former: readonly LabsFormerFlag[], current: string): LabsFormerFlag[] {
  const since = formerSince(current);
  if (since === null) return [...former];
  const floor = release(since)!;
  return former.filter((entry) => {
    const at = release(entry.in);
    if (!at) return false;
    return at[0] > floor[0] || (at[0] === floor[0] && (at[1] > floor[1] || (at[1] === floor[1] && at[2] >= floor[2])));
  });
}

/** A former experiment's line: where it lives now, or what happened to what it made. */
export function formerLine(entry: LabsFormerFlag): string {
  return entry.outcome === "graduated"
    ? `Part of Staple since v${entry.in}. On for every ${entry.scope === "workspace" ? "workspace" : "computer"}.`
    : `Removed in v${entry.in}. What it made is kept.`;
}
