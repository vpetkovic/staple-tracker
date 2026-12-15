/**
 * THE LABS REPORT: every experiment's state as a person's surfaces show it, and the one write
 * that turns one on, off or back to its default.
 *
 * `staple labs`, `GET /api/labs` and the Labs settings page read the same report, so the CLI's
 * `--json` and the route answer one shape. Nothing here decides a flag's value: the registry's
 * evaluator does (`labs-registry.ts`), and each store holds its own scope (a workspace's
 * `labs.<id>` settings, this computer's `config.json`). The report adds what a person needs
 * beside the value: the flag's own words, who changed it and when, an open sync conflict, a
 * value waiting for the next start, the workspace's members as this computer knows them, and
 * what to run.
 *
 * Read cost: a workspace's flags come from its settings snapshot, plus one query for the last
 * changes and one for open conflicts per workspace, never per flag. Members come from the local
 * members cache; nothing here makes a request to the sync service.
 *
 * The write is person-only, as every flag is: a workspace flag goes through `setSetting` /
 * `resetSetting` with the person's decision (revision bump, `setting_changed`, the sync
 * journal), a computer flag through `updateConfig` (never synced, no author recorded).
 */
import { hostname } from "node:os";
import { updateConfig } from "../config/file.js";
import { computerFlagReader } from "../config/labs.js";
import {
  RETIRED_FLAGS,
  flagState,
  flagStates,
  isActiveLabFlag,
  labFlag,
  labFlagKey,
  labFlagsFor,
  labsEnvironment,
  retiredFlag,
  type FlagSources,
  type FlagState,
  type LabFlagDefinition,
  type LabScope,
  type LabsEnvIgnored,
} from "./labs-registry.js";
import { personOnlyRefusal } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError, type PersonDecision } from "./types.js";

/** One experiment, in one place (this computer, or one workspace), as a person's surfaces show it. */
export interface LabFlagReport extends FlagState {
  readonly title: string;
  readonly summary: string;
  readonly whenOn: string;
  readonly whenOff: string;
  readonly surfaces: LabFlagDefinition["surfaces"];
  readonly takesEffect: LabFlagDefinition["takesEffect"];
  readonly requires: readonly string[];
  readonly since: string;
  readonly ideaRef?: string;
  readonly docsUrl?: string;
  /** The workspace it was read in. Workspace flags only. */
  readonly ws?: string;
  /**
   * `next-start` flags: what is stored now differs from what this process runs with. It applies
   * at this process's next start. Absent where the reader keeps no running value (the CLI).
   */
  readonly restartPending?: true;
  /** What a person runs to turn it on or off here. */
  readonly command: string;
}

/** A workspace's members as this computer last fetched them: the shared-change confirmation's facts. */
export interface LabsMembers {
  /** More than one current member: a change reaches somebody else. */
  readonly shared: boolean;
  /** Current members, this computer's own first. Empty when no member list is here. */
  readonly names: readonly string[];
  readonly count: number;
  /** Devices of the current members that are not revoked; null when no member list is here. */
  readonly devices: number | null;
}

export interface LabsWorkspaceReport {
  readonly slug: string;
  readonly prefix: string;
  readonly members: LabsMembers;
  readonly flags: readonly LabFlagReport[];
}

/** An experiment that has left the two groups: on for everybody, or removed. */
export interface LabsFormerFlag {
  readonly id: string;
  readonly scope: LabScope;
  /** The registry's title while it is still listed there; null once only its id is reserved. */
  readonly title: string | null;
  readonly outcome: "graduated" | "removed";
  /** The release it left in. */
  readonly in: string;
}

declare const __STAPLE_VERSION__: string;
/** The release this build is, `x.y.z`; `0.0.0-dev` from source. */
export const LABS_RELEASE: string = typeof __STAPLE_VERSION__ === "string" ? __STAPLE_VERSION__ : "0.0.0-dev";

export interface LabsReport {
  /**
   * `name`: what this computer is called (its hostname), so a page served to another device (a
   * phone over the tailnet) can say whose computer "This computer" is.
   */
  readonly computer: { readonly name: string; readonly flags: readonly LabFlagReport[] };
  /** The release this build is: the page lists what left Labs in its last two minor releases. */
  readonly release: string;
  readonly workspaces: readonly LabsWorkspaceReport[];
  /** This process's `STAPLE_LABS`: what it forces, and the entries it ignores. Never stored. */
  readonly env: { readonly overrides: ReadonlyArray<{ readonly id: string; readonly on: boolean }>; readonly ignored: readonly LabsEnvIgnored[] };
  /** Graduated and retired experiments, newest release first. */
  readonly noLongerExperiments: readonly LabsFormerFlag[];
}

/**
 * The values a long-lived process runs with for `next-start` flags: this computer's as read when
 * it started, each workspace's as read when it first opened that workspace (`noteLabsServed`),
 * which is when code that reads such a flag once reads it. A short-lived process (the CLI)
 * keeps none, and its report carries no `running`.
 */
export class LabsRunningValues {
  private computer: Map<string, boolean> | null = null;
  private readonly workspaces = new Map<string, Map<string, boolean>>();

  /** This computer's running values, read now if they were not yet. */
  forComputer(read: () => readonly FlagState[]): ReadonlyMap<string, boolean> {
    this.computer ??= runningOf(read());
    return this.computer;
  }

  /** One workspace's running values, read now if it was not served yet. */
  forWorkspace(slug: string, read: () => readonly FlagState[]): ReadonlyMap<string, boolean> {
    let values = this.workspaces.get(slug);
    if (!values) {
      values = runningOf(read());
      this.workspaces.set(slug, values);
    }
    return values;
  }
}

/** Record what a long-lived process runs with in a workspace it has just opened. Call once per open. */
export function noteLabsServed(running: LabsRunningValues, home: string, store: WorkspaceStore): void {
  running.forWorkspace(store.slug, () => workspaceStates(store, computerSources(home)));
}

function workspaceStates(store: WorkspaceStore, sources: Omit<FlagSources, "workspace"> & { detail?: boolean }): FlagState[] {
  return store.labFlagStates(sources).filter((state) => state.scope === "workspace");
}

function runningOf(states: readonly FlagState[]): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const state of states) if (labFlag(state.id)?.takesEffect === "next-start") out.set(state.id, state.effective);
  return out;
}

export interface LabsReportInput {
  /** The `config.json` home whose computer flags are read. */
  readonly home: string;
  /** The workspaces whose flags are listed, in order. Empty: this computer's flags only. */
  readonly workspaces: readonly WorkspaceStore[];
  /** A long-lived process's running values; absent in a short-lived one. */
  readonly running?: LabsRunningValues;
}

/** Every experiment this build lists, on this computer and in each workspace given. */
export function labsReport(input: LabsReportInput): LabsReport {
  const computer = computerSources(input.home);
  const running = input.running?.forComputer(() => flagStates(computer, "computer"));
  const computerFlags = flagStates({ ...computer, ...(running ? { running } : {}) }, "computer").filter(listed).map((state) => flagReport(state));

  const workspaces = input.workspaces.map((store): LabsWorkspaceReport => {
    // Already noted when the process opened it, else read now: one plain read, once per process.
    const wsRunning = input.running?.forWorkspace(store.slug, () => workspaceStates(store, computer));
    const states = workspaceStates(store, { ...computer, ...(wsRunning && wsRunning.size > 0 ? { running: wsRunning } : {}), detail: true });
    return { slug: store.slug, prefix: store.prefix, members: membersOf(store), flags: states.filter(listed).map((state) => flagReport(state, store.slug)) };
  });

  const env = labsEnvironment();
  return {
    computer: { name: computerName(), flags: computerFlags },
    release: LABS_RELEASE,
    workspaces,
    env: { overrides: [...env.overrides].map(([id, on]) => ({ id, on })), ignored: env.ignored },
    noLongerExperiments: formerFlags(),
  };
}

/** One flag's report in one place, as the write answers it. */
export function labFlagReport(id: string, input: { home: string; workspace?: WorkspaceStore | null; running?: LabsRunningValues }): LabFlagReport {
  const flag = requireListedFlag(id);
  const report = labsReport({ home: input.home, workspaces: flag.scope === "workspace" && input.workspace ? [input.workspace] : [], running: input.running });
  const found = flag.scope === "computer" ? report.computer.flags : (report.workspaces[0]?.flags ?? []);
  return found.find((state) => state.id === id)!;
}

/** A flag the two groups list: still an experiment. A graduated or retired one is under `noLongerExperiments`. */
function listed(state: FlagState): boolean {
  return state.stage === "experimental" || state.stage === "beta";
}

function computerName(): string {
  const name = hostname().trim();
  return name === "" ? "this computer" : name;
}

function computerSources(home: string): Omit<FlagSources, "workspace"> {
  return { computer: computerFlagReader(home) };
}

function flagReport(state: FlagState, ws?: string): LabFlagReport {
  const flag = labFlag(state.id)!;
  const restartPending = flag.takesEffect === "next-start" && state.running !== undefined && state.running !== state.effective;
  return {
    ...state,
    title: flag.title,
    summary: flag.summary,
    whenOn: flag.whenOn,
    whenOff: flag.whenOff,
    surfaces: flag.surfaces,
    takesEffect: flag.takesEffect,
    requires: flag.requires,
    since: flag.since,
    ...(flag.ideaRef !== undefined ? { ideaRef: flag.ideaRef } : {}),
    ...(flag.docsUrl !== undefined ? { docsUrl: flag.docsUrl } : {}),
    ...(ws !== undefined ? { ws } : {}),
    ...(restartPending ? { restartPending: true as const } : {}),
    command: labsCommand(flag, ws),
  };
}

/** `staple labs on|off <id> [--ws W] --person`: what a person runs for this flag here. */
export function labsCommand(flag: LabFlagDefinition, ws?: string): string {
  return `staple labs on|off ${flag.id}${flag.scope === "workspace" && ws !== undefined ? ` --ws ${ws}` : ""} --person`;
}

function membersOf(store: WorkspaceStore): LabsMembers {
  const lens = store.members();
  if (lens === null) return { shared: false, names: [], count: 0, devices: null };
  const current = lens.cache.members.filter((member) => !member.removed);
  const self = lens.cache.self.memberId;
  const ordered = [...current.filter((member) => member.memberId === self), ...current.filter((member) => member.memberId !== self)];
  return {
    shared: current.length > 1,
    names: ordered.map((member) => member.name),
    count: current.length,
    devices: current.reduce((sum, member) => sum + member.devices.filter((device) => !device.revoked).length, 0),
  };
}

function formerFlags(): LabsFormerFlag[] {
  const fromRegistry = labFlagsFor()
    .filter((flag) => !isActiveLabFlag(flag))
    .map((flag): LabsFormerFlag => ({
      id: flag.id,
      scope: flag.scope,
      title: flag.title,
      outcome: flag.stage === "graduated" ? "graduated" : "removed",
      in: (flag.stage === "graduated" ? flag.graduatedIn : flag.removedIn)!,
    }));
  const reserved = RETIRED_FLAGS.map((entry): LabsFormerFlag => ({ id: entry.id, scope: entry.scope, title: null, outcome: entry.outcome, in: entry.in }));
  const release = (version: string) => version.split(".").map(Number);
  return [...fromRegistry, ...reserved].sort((a, b) => {
    const [x, y] = [release(a.in), release(b.in)];
    for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return y[i]! - x[i]!;
    return a.id.localeCompare(b.id);
  });
}

// ---------------------------------------------------------------- the write

/** A flag a person can switch: in the registry and still an experiment. */
function requireListedFlag(id: string): LabFlagDefinition {
  const flag = labFlag(id);
  if (!flag) {
    const gone = retiredFlag(id);
    const known = labFlagsFor().filter(isActiveLabFlag).map((f) => f.id).join(", ") || "none in this build";
    throw new StapleError(
      gone ? "validation" : "not_found",
      gone ? `"${id}" left Labs in ${gone.in} (${gone.outcome}); there is nothing to switch.` : `Unknown experiment "${id}". Experiments: ${known}.`,
      { flag: id },
    );
  }
  if (!isActiveLabFlag(flag)) {
    const how = flag.stage === "graduated" ? `graduated in ${flag.graduatedIn} and is on for everybody` : `was retired in ${flag.removedIn} and is off for everybody`;
    throw new StapleError("validation", `"${id}" ${how}; there is nothing to switch.`, { flag: id, stage: flag.stage });
  }
  return flag;
}

export interface SetLabFlagInput {
  readonly id: string;
  /** On, off, or null: back to its default (nothing stored). */
  readonly value: boolean | null;
  readonly home: string;
  /** The workspace a workspace flag is written in; opened only for one. */
  readonly workspace: () => WorkspaceStore;
  /** Recorded on a workspace flag's `setting_changed` event. A computer flag records no author. */
  readonly actor: string | null;
  /** The person's decision. Every flag is person-only. */
  readonly person: PersonDecision | null;
  readonly running?: LabsRunningValues;
}

/**
 * Turn one experiment on or off, or back to its default, in its own store. Refuses an unknown,
 * graduated or retired id, a write without a person's decision, and turning a flag on while a
 * flag it requires is off in that store (the environment is not consulted: a requirement forced
 * on here is still off everywhere else). Answers the workspace it wrote in, or null for a
 * computer flag.
 */
export function writeLabFlag(input: SetLabFlagInput): WorkspaceStore | null {
  const flag = requireListedFlag(input.id);
  if (flag.scope === "workspace") {
    const store = input.workspace();
    const key = labFlagKey(flag.id);
    if (input.value === null) store.resetSetting(key, input.actor, input.person);
    else store.setSetting(key, input.value, input.actor, input.person);
    return store;
  }
  if (!input.person) throw personOnlyRefusal(labFlagKey(flag.id));
  if (input.value === true) assertComputerRequirementsOn(flag, input.home);
  updateConfig(input.home, { labs: { [flag.id]: input.value } });
  return null;
}

/** `writeLabFlag`, then the flag's report as it now stands. */
export function setLabFlag(input: SetLabFlagInput): LabFlagReport {
  const store = writeLabFlag(input);
  return labFlagReport(input.id, { home: input.home, workspace: store, running: input.running });
}

/** The computer twin of the store's rule for workspace flags, read from `config.json` alone. */
function assertComputerRequirementsOn(flag: LabFlagDefinition, home: string): void {
  if (flag.requires.length === 0) return;
  const sources: FlagSources = { computer: computerFlagReader(home), env: new Map() };
  // Already stored on (and paused): writing it again changes nothing a requirement guards.
  if (flagState(flag.id, sources).stored === true) return;
  const off = flag.requires.filter((required) => !flagState(required, sources).effective);
  if (off.length === 0) return;
  const titles = off.map((required) => labFlag(required)?.title ?? required).join(" and ");
  throw new StapleError("validation", `${flag.title} needs ${titles} on this computer: turn ${off.length === 1 ? "it" : "them"} on first.`, {
    key: labFlagKey(flag.id),
    flag: flag.id,
    requires: off,
  });
}
