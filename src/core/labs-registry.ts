/**
 * THE LABS REGISTRY: one typed definition per experiment, and the one evaluator of its state.
 *
 * An experiment is a behaviour or surface a person switches on before it is part of Staple for
 * everybody. Each has exactly ONE scope, and the scope is physical, as a setting's is:
 *
 *  - `workspace`: a shared fact about the project. Stored as the ordinary workspace setting
 *    `labs.<id>` (`settings-registry.ts` generates its definition from this module), so it
 *    syncs, is journaled, records a `setting_changed` event and can be contested like any
 *    setting. Its value never depends on one computer's `config.json`.
 *  - `computer`: a preference about this computer. Stored in `<home>/config.json`, never
 *    synced. There is no default-plus-override: a flag is one or the other.
 *
 * ## Fixed forever
 *
 * A stored value is a boolean at setting version 1, permanently: sync re-encodes a setting at
 * the receiving build's version (`cloud/apply.ts`, `applySetting`), so a flag whose value
 * meant something else at version 2 would be reinterpreted on an older device. An id is
 * `^[a-z][a-zA-Z0-9]*$`, keyed `labs.<id>`. It never reuses the old `features.*` names, whose
 * rows still sit in workspaces, nor an id in `RETIRED_FLAGS`: a stale stored `true` would
 * switch an unrelated feature on.
 *
 * ## Off keeps everything
 *
 * A flag gates behaviour and surfaces, never data protection, schema or sync. `whenOff` is
 * required and says what happens to what the experiment made when it is turned off. A
 * migration an experiment needs runs for everybody whatever the flag says (`schemaImpact`).
 *
 * ## Lifecycle
 *
 * `experimental` or `beta` while it is an experiment. Then `graduated` (on for everybody,
 * a stored `false` included, with `graduatedIn`) or `retired` (off for everybody, with
 * `removedIn`), kept here while Labs lists it under "No longer experiments". When it leaves
 * this list its id moves to `RETIRED_FLAGS`, reserved for good. A graduated or retired flag's
 * stored rows are never read and never deleted: a synced delete would switch the feature off
 * on an older device that still gates on it.
 *
 * ## Requirements pause, they never cascade
 *
 * `requires` names flags of the same scope, acyclic. A flag is effective only while each of
 * its requirements is. Turning a requirement off writes one key: a dependent's stored value is
 * left alone, it reads as paused, and it is on again when the requirement is.
 *
 * ## The environment
 *
 * `STAPLE_LABS` forces flags on or off for one process: `id`, `id=on` or `id=off`, comma
 * separated. It is read once, when this module loads at process start, and wins over every
 * store. It is never written anywhere: nothing here or in a store persists an effective value,
 * so a forced flag reads `source: "env"`, `lockedBy: "env"` in this process and its stored value
 * is untouched. An entry this build cannot apply (an unknown or retired id, a flag that has
 * left the experiment stages, a malformed entry, one repeated later) is ignored and listed by
 * `labsEnvironment()` for the surfaces that report it.
 *
 * This module touches no store. Its readers are handed what each store holds
 * (`FlagSources`); an absent or unreadable value reads as off.
 */
import { StapleError } from "./types.js";

export type LabScope = "computer" | "workspace";

export const LAB_STAGES = ["experimental", "beta", "graduated", "retired"] as const;
export type LabStage = (typeof LAB_STAGES)[number];

/** Where a flag's behaviour shows. The UI's "Changes UI, CLI, MCP and sync". */
export const LAB_SURFACES = ["ui", "cli", "mcp", "http", "sync"] as const;
export type LabSurface = (typeof LAB_SURFACES)[number];

/**
 * When a change applies. `next-start`: read once per process, so a running server keeps the
 * value it started with (`FlagState.running`) and the stored value applies from its next start.
 */
export type LabTakesEffect = "immediately" | "next-start";

/**
 * What the experiment does to the schema. `none`, or `additive-migration`: it ships a migration
 * that runs for every workspace whatever the flag says, so every syncing device upgrades with it.
 */
export type LabSchemaImpact = "none" | "additive-migration";

export interface LabFlagDefinition {
  /** `^[a-z][a-zA-Z0-9]*$`. Stable forever: the stored key is `labs.<id>`. */
  readonly id: string;
  readonly scope: LabScope;
  readonly stage: LabStage;
  /** Short name, as the Labs page lists it. */
  readonly title: string;
  /** One sentence: what it is. */
  readonly summary: string;
  /** What changes while it is on. */
  readonly whenOn: string;
  /** What happens to what it made when it is turned off. Required: off never deletes. */
  readonly whenOff: string;
  readonly surfaces: readonly LabSurface[];
  readonly takesEffect: LabTakesEffect;
  /** Ids of flags of the same scope this one needs on. */
  readonly requires: readonly string[];
  readonly schemaImpact: LabSchemaImpact;
  /** The release that first shipped it, `x.y.z`. */
  readonly since: string;
  /**
   * The value with nothing stored. Absent is `false`. An `experimental` flag is always off
   * until a person turns it on.
   */
  readonly default?: boolean;
  /** The idea it comes from, as `I-APP-12`. Drawn only on a computer where that workspace is registered. */
  readonly ideaRef?: string;
  /** An https page about it, for everybody. */
  readonly docsUrl?: string;
  /** `graduated` only: the release it became part of Staple in. */
  readonly graduatedIn?: string;
  /** `retired` only: the release it was removed in. */
  readonly removedIn?: string;
}

/**
 * An id that has left the registry for good. Reserved forever: its rows may still sit in a
 * workspace or a `config.json`, and a new flag under the same id would read them.
 */
export interface RetiredFlag {
  readonly id: string;
  readonly scope: LabScope;
  /** How it left: on for everybody, or removed. */
  readonly outcome: "graduated" | "removed";
  /** The release it left Labs in, `x.y.z`. */
  readonly in: string;
}

export const LAB_ID_PATTERN = /^[a-z][a-zA-Z0-9]*$/;
export const LAB_KEY_PREFIX = "labs.";
const RELEASE_PATTERN = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const IDEA_REF_PATTERN = /^I-[A-Z][A-Z0-9]*-[1-9][0-9]*$/;

/**
 * The names the ad-hoc flags used before Labs, as `features.<name>` settings. Their rows still
 * live in workspaces, so no flag may take one of these names.
 */
export const LEGACY_FEATURE_NAMES: readonly string[] = Object.freeze(["planning"]);

/** The stored workspace key of a flag. */
export function labFlagKey(id: string): string {
  return `${LAB_KEY_PREFIX}${id}`;
}

/** The flag id inside a `labs.<id>` key, or null for any other key. */
export function labFlagIdFromKey(key: string): string | null {
  if (!key.startsWith(LAB_KEY_PREFIX)) return null;
  const id = key.slice(LAB_KEY_PREFIX.length);
  return LAB_ID_PATTERN.test(id) ? id : null;
}

// ---------------------------------------------------------------- the registry

/** Every flag this build knows, in registry order. */
const flags: LabFlagDefinition[] = [
  Object.freeze<LabFlagDefinition>({
    id: "unifiedWorkflow",
    scope: "computer",
    stage: "experimental",
    title: "Unified workflow",
    summary: "Organises the web app's work as Tasks, Features and Milestones, with Graph, Roadmap and Timeline as ways of looking at them.",
    whenOn: "The rail lists Tasks, Features and Milestones, Graph opens as a lens of Tasks, and a feature or milestone opens on one page from idea to shipped.",
    whenOff: "The rail, views, ticket drawer and pages are as they were, and every idea, epic, milestone and horizon keeps its tickets and links.",
    surfaces: Object.freeze(["ui", "http"] as const),
    takesEffect: "immediately",
    requires: Object.freeze([]),
    schemaImpact: "none",
    since: "0.5.0",
  }),
  Object.freeze<LabFlagDefinition>({
    id: "pages",
    scope: "computer",
    stage: "experimental",
    title: "Pages",
    summary: "Living documents that belong to a workspace instead of a ticket, such as a pricing model or a runbook, for you and your agents to keep current.",
    whenOn: "The rail lists Pages. You and agents can write, search and link them to tickets, features and milestones, and a ticket document can be promoted to a page. Pages stay on this computer: they do not sync yet.",
    whenOff: "Pages leaves the rail, agents lose the page tools and tickets stop showing linked pages. Every page, revision and link stays on this computer and returns when it is on again.",
    surfaces: Object.freeze(["cli", "mcp", "http", "ui"] as const),
    takesEffect: "immediately",
    requires: Object.freeze([]),
    schemaImpact: "additive-migration",
    since: "0.7.0",
  }),
  Object.freeze<LabFlagDefinition>({
    id: "coordination",
    scope: "workspace",
    stage: "experimental",
    title: "Cross-workspace coordination",
    summary: "Group milestone work into streams and link tickets across workspaces.",
    whenOn: "Reference tickets, order streams, link work to checkpoints and cite evidence across workspaces. Link tickets with Blocks, Contract or May affect. Agree and revoke producer contracts.",
    whenOff: "References, streams, checkpoint links, sources and dependencies still sync. Existing contracts still govern pickup. You can still edit ordinary blockers.",
    surfaces: Object.freeze(["cli", "mcp", "http", "ui", "sync"] as const),
    takesEffect: "immediately",
    requires: Object.freeze([]),
    schemaImpact: "additive-migration",
    since: "0.7.0",
  }),
  Object.freeze<LabFlagDefinition>({
    id: "retraction",
    scope: "workspace",
    stage: "experimental",
    title: "Retract mistaken output",
    summary: "Takes a mistaken comment, document, ticket or scaffold out of what agents read, with a recorded reason and a way back.",
    whenOn: "Retract and restore comments and documents, void and restore tickets, undo a scaffold, and retract what one agent wrote in a period.",
    whenOff: "Existing retractions stay hidden and protected, still sync and can still be inspected. Nothing can be retracted or restored until it is on again.",
    surfaces: Object.freeze(["cli", "mcp", "http", "ui"] as const),
    takesEffect: "immediately",
    requires: Object.freeze([]),
    schemaImpact: "additive-migration",
    since: "0.7.0",
    default: false,
  }),
];

/** Ids that left the registry, reserved forever. Append only. */
const retired: RetiredFlag[] = [];

export const LAB_FLAGS: readonly LabFlagDefinition[] = flags;
export const RETIRED_FLAGS: readonly RetiredFlag[] = retired;

const byId = new Map<string, LabFlagDefinition>();
const retiredById = new Map<string, RetiredFlag>();

/** The definition of a flag in the registry, or undefined. A retired id is not one. */
export function labFlag(id: string): LabFlagDefinition | undefined {
  return byId.get(id);
}

/** The retired entry for an id, or undefined. */
export function retiredFlag(id: string): RetiredFlag | undefined {
  return retiredById.get(id);
}

export function labFlagsFor(scope?: LabScope): LabFlagDefinition[] {
  return flags.filter((flag) => scope === undefined || flag.scope === scope);
}

/** A flag that is still an experiment: listed in Labs and stored as a setting. */
export function isActiveLabFlag(flag: LabFlagDefinition): boolean {
  return flag.stage === "experimental" || flag.stage === "beta";
}

// ---------------------------------------------------------------- invariants

/**
 * The registry's rules, checked at import so a bad flag fails the build's tests and the process
 * at load, never the first person who flips it. Throws a plain Error naming the flag.
 */
export function assertLabRegistryConsistent(
  definitions: readonly LabFlagDefinition[] = LAB_FLAGS,
  retiredFlags: readonly RetiredFlag[] = RETIRED_FLAGS,
): void {
  const fail = (message: string): never => {
    throw new Error(`labs registry: ${message}`);
  };
  const retiredIds = new Set<string>();
  for (const entry of retiredFlags) {
    if (!LAB_ID_PATTERN.test(entry.id)) fail(`retired id "${entry.id}" must match ${LAB_ID_PATTERN.source}`);
    if (retiredIds.has(entry.id)) fail(`retired id "${entry.id}" is listed twice`);
    if (entry.scope !== "computer" && entry.scope !== "workspace") fail(`retired "${entry.id}" has unknown scope "${String(entry.scope)}"`);
    if (entry.outcome !== "graduated" && entry.outcome !== "removed") fail(`retired "${entry.id}" has unknown outcome "${String(entry.outcome)}"`);
    if (!RELEASE_PATTERN.test(entry.in)) fail(`retired "${entry.id}" needs the release it left in as x.y.z`);
    retiredIds.add(entry.id);
  }

  const known = new Map<string, LabFlagDefinition>();
  for (const flag of definitions) {
    const { id } = flag;
    const text = (field: keyof LabFlagDefinition): void => {
      const value = flag[field];
      if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
        fail(`"${id}" needs ${field}: one sentence with no padding`);
      }
    };
    if (typeof id !== "string" || !LAB_ID_PATTERN.test(id)) fail(`id "${String(id)}" must match ${LAB_ID_PATTERN.source}`);
    if (known.has(id)) fail(`duplicate id "${id}"`);
    const twin = [...known.keys()].find((other) => other.toLowerCase() === id.toLowerCase());
    if (twin) fail(`"${id}" differs from "${twin}" only in case; ids are typed by people`);
    if (LEGACY_FEATURE_NAMES.includes(id)) fail(`"${id}" reuses the legacy features.${id} name; choose a new id`);
    if (retiredIds.has(id)) fail(`"${id}" is a retired id and is reserved forever; choose a new id`);
    if (flag.scope !== "computer" && flag.scope !== "workspace") fail(`"${id}" has unknown scope "${String(flag.scope)}"`);
    if (!(LAB_STAGES as readonly string[]).includes(flag.stage)) fail(`"${id}" has unknown stage "${String(flag.stage)}"`);
    text("title");
    text("summary");
    text("whenOn");
    text("whenOff");
    if (!Array.isArray(flag.surfaces) || flag.surfaces.length === 0) fail(`"${id}" needs at least one surface`);
    for (const surface of flag.surfaces) {
      if (!(LAB_SURFACES as readonly string[]).includes(surface)) fail(`"${id}" names unknown surface "${String(surface)}"`);
    }
    if (new Set(flag.surfaces).size !== flag.surfaces.length) fail(`"${id}" lists a surface twice`);
    if (flag.takesEffect !== "immediately" && flag.takesEffect !== "next-start") fail(`"${id}" has unknown takesEffect "${String(flag.takesEffect)}"`);
    if (flag.schemaImpact !== "none" && flag.schemaImpact !== "additive-migration") fail(`"${id}" has unknown schemaImpact "${String(flag.schemaImpact)}"`);
    if (!Array.isArray(flag.requires)) fail(`"${id}" needs requires (an empty list when it needs nothing)`);
    if (typeof flag.since !== "string" || !RELEASE_PATTERN.test(flag.since)) fail(`"${id}" needs since as x.y.z`);
    if (flag.default !== undefined && typeof flag.default !== "boolean") fail(`"${id}" default must be true or false`);
    if (flag.stage === "experimental" && flag.default === true) fail(`"${id}" is experimental, so its default must be false`);
    if (flag.ideaRef !== undefined && !IDEA_REF_PATTERN.test(flag.ideaRef)) fail(`"${id}" ideaRef must look like I-APP-12`);
    if (flag.docsUrl !== undefined && !isHttpsUrl(flag.docsUrl)) fail(`"${id}" docsUrl must be an https URL`);
    if (flag.stage === "graduated") {
      if (flag.graduatedIn === undefined || !RELEASE_PATTERN.test(flag.graduatedIn)) fail(`"${id}" is graduated and needs graduatedIn as x.y.z`);
    } else if (flag.graduatedIn !== undefined) fail(`"${id}" carries graduatedIn but is ${flag.stage}`);
    if (flag.stage === "retired") {
      if (flag.removedIn === undefined || !RELEASE_PATTERN.test(flag.removedIn)) fail(`"${id}" is retired and needs removedIn as x.y.z`);
    } else if (flag.removedIn !== undefined) fail(`"${id}" carries removedIn but is ${flag.stage}`);
    known.set(id, flag);
  }

  for (const flag of definitions) {
    const seen = new Set<string>();
    for (const required of flag.requires) {
      if (required === flag.id) fail(`"${flag.id}" requires itself`);
      if (seen.has(required)) fail(`"${flag.id}" requires "${required}" twice`);
      seen.add(required);
      const target = known.get(required);
      if (!target) fail(`"${flag.id}" requires unknown flag "${required}"`);
      if (target!.scope !== flag.scope) fail(`"${flag.id}" is ${flag.scope} but requires ${target!.scope} flag "${required}"; requirements stay in one scope`);
      if (target!.stage === "retired") fail(`"${flag.id}" requires retired flag "${required}", which is off for good`);
      if (flag.stage === "graduated" && target!.stage !== "graduated") fail(`"${flag.id}" is graduated but requires "${required}", which is still ${target!.stage}`);
    }
  }

  // Acyclic: a depth-first walk that meets a flag still on its own path has found a cycle.
  const state = new Map<string, "open" | "done">();
  const walk = (id: string, path: string[]): void => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "open") fail(`requires cycle: ${[...path.slice(path.indexOf(id)), id].join(" -> ")}`);
    state.set(id, "open");
    for (const next of known.get(id)!.requires) walk(next, [...path, id]);
    state.set(id, "done");
  };
  for (const flag of definitions) walk(flag.id, []);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

assertLabRegistryConsistent();
for (const flag of flags) byId.set(flag.id, flag);
for (const entry of retired) retiredById.set(entry.id, entry);

// ---------------------------------------------------------------- test-only registration

type RegistrationListener = (flag: LabFlagDefinition) => void;
let registrationListener: RegistrationListener | null = null;

/**
 * For `settings-registry.ts` only: called with each flag `registerFeatureFlag` adds, so its
 * `labs.<id>` setting is registered in the same step. A refusal there takes the flag back out, so
 * the two registries never disagree. One listener; the settings registry is the only one.
 * Answers the listener it replaced.
 */
export function onLabFlagRegistered(listener: RegistrationListener | null): RegistrationListener | null {
  const previous = registrationListener;
  registrationListener = listener;
  return previous;
}

function inTestProcess(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === "test";
}

/**
 * TEST ONLY: add a fixture flag to this process's registry. No flag ships through here: a shipped
 * flag is an entry in the list above, evaluated at import in every process. The candidate is
 * judged by the same invariants against the whole registry before anything sees it, and a
 * workspace flag's `labs.<id>` setting is registered in the same step. Refused outside a test
 * process (vitest, or `NODE_ENV=test`).
 */
export function registerFeatureFlag(flag: LabFlagDefinition): LabFlagDefinition {
  if (!inTestProcess()) {
    throw new Error("labs registry: registerFeatureFlag is for tests; a shipped flag is declared in src/core/labs-registry.ts");
  }
  const list = (value: unknown): readonly string[] => Object.freeze(Array.isArray(value) ? [...(value as string[])] : (value as string[]));
  const frozen: LabFlagDefinition = Object.freeze({ ...flag, requires: list(flag.requires), surfaces: list(flag.surfaces) as readonly LabSurface[] });
  assertLabRegistryConsistent([...flags, frozen], retired);
  flags.push(frozen);
  byId.set(frozen.id, frozen);
  try {
    registrationListener?.(frozen);
  } catch (error) {
    flags.pop();
    byId.delete(frozen.id);
    throw error;
  }
  return frozen;
}

/**
 * TEST ONLY: reserve a fixture id as one that left Labs, as an entry in `RETIRED_FLAGS` would.
 * Judged by the same invariants against the whole registry first. Refused outside a test process.
 */
export function registerRetiredFlag(entry: RetiredFlag): RetiredFlag {
  if (!inTestProcess()) {
    throw new Error("labs registry: registerRetiredFlag is for tests; a retired id is an entry in RETIRED_FLAGS in src/core/labs-registry.ts");
  }
  const frozen: RetiredFlag = Object.freeze({ ...entry });
  assertLabRegistryConsistent(flags, [...retired, frozen]);
  retired.push(frozen);
  retiredById.set(frozen.id, frozen);
  // STAPLE_LABS is judged against the registry: an entry naming this id no longer applies.
  labsEnvParsed = null;
  return frozen;
}

// ---------------------------------------------------------------- the effective state

/** What one store holds for a flag. */
export type StoredFlagRead =
  | { readonly state: "unset" }
  | { readonly state: "set"; readonly value: boolean }
  /** The row exists and this build cannot read it. The reason names the key. */
  | { readonly state: "unreadable"; readonly reason: string };

/** One scope's store, as the evaluator reads it. */
export interface FlagStoreReader {
  read(id: string): StoredFlagRead;
}

/** The last recorded change of a flag here. */
export interface FlagProvenance {
  readonly by: string | null;
  readonly at: string;
}

/** An open sync conflict on a workspace flag: two devices changed it offline. */
export interface FlagConflict {
  readonly id: string;
  /** What this device holds, and so what the flag reads as until it is resolved. */
  readonly local: unknown;
  readonly remote: unknown;
  readonly remoteAt: string | null;
  readonly detectedAt: string;
}

/**
 * What the evaluator is handed. A flag whose scope's store is not supplied (null or absent) was
 * not read, and reads as off, saying so, as one whose store cannot be read does: a caller that
 * forgot this computer's flags never sees a default as the answer.
 */
export interface FlagSources {
  /** The workspace's `labs.<id>` settings. */
  readonly workspace?: FlagStoreReader | null;
  /** This computer's `config.json` flags. */
  readonly computer?: FlagStoreReader | null;
  /**
   * Process-local overrides, forced on or off. They win over every store. Absent: this
   * process's `STAPLE_LABS` (`labsEnvironment`), so a caller cannot forget a flag forced off.
   * A map, empty included, replaces it.
   */
  readonly env?: ReadonlyMap<string, boolean>;
  /** For `next-start` flags: the value this process read when it started. */
  readonly running?: ReadonlyMap<string, boolean>;
  readonly provenance?: ReadonlyMap<string, FlagProvenance>;
  readonly conflicts?: ReadonlyMap<string, FlagConflict>;
}

/**
 * Where a flag's effective value came from: its store (also when that store could not be read,
 * with `unreadable`), the default, the environment, or the release itself for a flag that has
 * graduated or retired.
 */
export type FlagSource = "default" | "workspace" | "config" | "env" | "graduated" | "retired";

export interface FlagState {
  readonly id: string;
  readonly scope: LabScope;
  readonly stage: LabStage;
  /** The value stored in its scope's store, or null when nothing is stored or it is not read. */
  readonly stored: boolean | null;
  /** Whether the behaviour is on, here and now. */
  readonly effective: boolean;
  readonly source: FlagSource;
  /** Why the switch cannot be moved to on: forced by the environment, or a requirement is off. */
  readonly lockedBy?: "env" | "requires";
  /** It would be on, and a requirement is off. It comes back on with the requirement. */
  readonly paused?: true;
  /** `next-start` flags: the value this process runs with. */
  readonly running?: boolean;
  /** Why the stored value was not read. The flag reads as off. */
  readonly unreadable?: string;
  readonly changedBy?: string | null;
  readonly changedAt?: string;
  readonly conflict?: FlagConflict;
}

/**
 * The state of one flag. Refuses an id this build does not know, or one in `RETIRED_FLAGS`.
 *
 * In order: graduated is on and retired is off, whatever is stored (and nothing is read); then
 * the environment; then the stored value; then the default. An unreadable stored value is off.
 * Then requirements: while any requirement is not effective the flag is not either.
 */
export function flagState(id: string, sources: FlagSources = {}): FlagState {
  return evaluate(id, sources, new Map());
}

/** Every flag in the registry, in registry order, optionally one scope's. Retired ids are not listed. */
export function flagStates(sources: FlagSources = {}, scope?: LabScope): FlagState[] {
  const memo = new Map<string, FlagState>();
  return labFlagsFor(scope).map((flag) => evaluate(flag.id, sources, memo));
}

/** Whether a flag's behaviour is on. The gate's question. */
export function flagEnabled(id: string, sources: FlagSources = {}): boolean {
  return flagState(id, sources).effective;
}

function evaluate(id: string, sources: FlagSources, memo: Map<string, FlagState>): FlagState {
  const hit = memo.get(id);
  if (hit) return hit;
  const flag = byId.get(id);
  if (!flag) {
    // Nothing gates on an id that left the registry: its code went with it.
    const gone = retiredById.get(id);
    const known = flags.map((f) => f.id).join(", ") || "none";
    throw new StapleError(
      "validation",
      gone ? `"${id}" left Labs in ${gone.in} (${gone.outcome}). Known: ${known}` : `Unknown experiment "${id}". Known: ${known}`,
    );
  }

  if (flag.stage === "graduated" || flag.stage === "retired") {
    const on = flag.stage === "graduated";
    const state: FlagState = { id, scope: flag.scope, stage: flag.stage, stored: null, effective: on, source: flag.stage, ...(flag.takesEffect === "next-start" && sources.running?.has(id) ? { running: sources.running.get(id)! } : {}) };
    memo.set(id, state);
    return state;
  }

  const reader = flag.scope === "workspace" ? sources.workspace : sources.computer;
  const read: StoredFlagRead = reader
    ? safeRead(reader, id)
    : { state: "unreadable", reason: flag.scope === "workspace" ? "no workspace was read for this flag" : "this computer's flags were not read" };
  const stored = read.state === "set" ? read.value : null;
  const forced = (sources.env ?? labsEnvironment().overrides).get(id);

  let own: boolean;
  let source: FlagSource;
  if (forced !== undefined) {
    own = forced;
    source = "env";
  } else if (read.state === "set") {
    own = read.value;
    source = flag.scope === "workspace" ? "workspace" : "config";
  } else if (read.state === "unreadable") {
    own = false;
    source = flag.scope === "workspace" ? "workspace" : "config";
  } else {
    own = flag.default ?? false;
    source = "default";
  }

  const blocked = flag.requires.some((required) => !evaluate(required, sources, memo).effective);
  const effective = own && !blocked;
  const lockedBy = forced !== undefined ? "env" : blocked ? "requires" : undefined;
  const provenance = sources.provenance?.get(id);
  const conflict = sources.conflicts?.get(id);
  const state: FlagState = {
    id,
    scope: flag.scope,
    stage: flag.stage,
    stored,
    effective,
    source,
    ...(lockedBy ? { lockedBy } : {}),
    ...(own && blocked ? { paused: true as const } : {}),
    ...(flag.takesEffect === "next-start" && sources.running?.has(id) ? { running: sources.running.get(id)! } : {}),
    ...(read.state === "unreadable" ? { unreadable: read.reason } : {}),
    ...(provenance ? { changedBy: provenance.by, changedAt: provenance.at } : {}),
    ...(conflict ? { conflict } : {}),
  };
  memo.set(id, state);
  return state;
}

/** A reader that throws is a store that cannot be read: off, with its sentence. */
function safeRead(reader: FlagStoreReader, id: string): StoredFlagRead {
  try {
    const read = reader.read(id);
    if (read.state === "set" && typeof read.value !== "boolean") {
      return { state: "unreadable", reason: `stored value for "${labFlagKey(id)}" is not true or false` };
    }
    return read;
  } catch (error) {
    return { state: "unreadable", reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * A reader over a plain `{ id: value }` map, as `config.json`'s flags are kept. A value that is
 * not a boolean is unreadable; a null map is a store with nothing in it.
 */
export function flagRecordReader(record: Readonly<Record<string, unknown>> | null | undefined): FlagStoreReader {
  return {
    read(id: string): StoredFlagRead {
      if (!record || !Object.prototype.hasOwnProperty.call(record, id)) return { state: "unset" };
      const value = record[id];
      return typeof value === "boolean"
        ? { state: "set", value }
        : { state: "unreadable", reason: `stored value for "${labFlagKey(id)}" is not true or false` };
    },
  };
}

// ---------------------------------------------------------------- STAPLE_LABS

/** Why an entry of `STAPLE_LABS` is not applied. */
export type LabsEnvIgnoredReason = "malformed" | "unknown" | "left" | "graduated" | "retired" | "repeated";

/** One entry of `STAPLE_LABS` this process does not apply. */
export interface LabsEnvIgnored {
  /** The entry as written, trimmed. */
  readonly entry: string;
  /** The id it names, or null when it names none this grammar reads. */
  readonly id: string | null;
  readonly reason: LabsEnvIgnoredReason;
  /** One sentence for `staple labs` and `staple doctor`. */
  readonly message: string;
}

/** `STAPLE_LABS` as this process applies it. */
export interface LabsEnvironment {
  /** The variable as read at process start, or null when it was not set. */
  readonly raw: string | null;
  /** The flags it forces, `id -> on`, in the order written. Experiments of this build only. */
  readonly overrides: ReadonlyMap<string, boolean>;
  /** The entries it does not apply, in the order written. */
  readonly ignored: readonly LabsEnvIgnored[];
}

/**
 * Read a `STAPLE_LABS` value against this build's registry: comma-separated `id` (on),
 * `id=on` or `id=off`. Spaces around an entry, its id and its value are ignored, `on`/`off` in
 * any case, an empty entry is skipped. Ids are matched exactly, as the registry keys them. An
 * id named twice takes its last entry. Nothing here refuses: an entry that cannot be applied is
 * listed in `ignored` and the rest still apply.
 */
export function parseLabsEnv(raw: string | null | undefined): LabsEnvironment {
  const entries: Array<{ at: number; entry: string; id: string; on: boolean }> = [];
  const ignored: Array<{ at: number; item: LabsEnvIgnored }> = [];
  (raw ? raw.split(",") : []).forEach((text, at) => {
    const entry = text.trim();
    if (entry === "") return;
    const eq = entry.indexOf("=");
    const id = (eq < 0 ? entry : entry.slice(0, eq)).trim();
    const value = eq < 0 ? "on" : entry.slice(eq + 1).trim().toLowerCase();
    if (!LAB_ID_PATTERN.test(id)) {
      ignored.push({ at, item: { entry, id: null, reason: "malformed", message: `${JSON.stringify(entry)} does not name an experiment; write id, id=on or id=off` } });
    } else if (value !== "on" && value !== "off") {
      ignored.push({ at, item: { entry, id, reason: "malformed", message: `${JSON.stringify(entry)} sets ${id} to ${JSON.stringify(value)}; write ${id}=on or ${id}=off` } });
    } else {
      entries.push({ at, entry, id, on: value === "on" });
    }
  });

  const last = new Map<string, number>();
  entries.forEach((item, index) => last.set(item.id, index));
  const overrides = new Map<string, boolean>();
  entries.forEach((item, index) => {
    const skip = (reason: LabsEnvIgnoredReason, message: string): void => {
      ignored.push({ at: item.at, item: { entry: item.entry, id: item.id, reason, message } });
    };
    if (last.get(item.id) !== index) return skip("repeated", `${JSON.stringify(item.entry)} is replaced by a later entry for ${item.id}`);
    const flag = byId.get(item.id);
    if (!flag) {
      const gone = retiredById.get(item.id);
      return gone
        ? skip("left", `${item.id} left Labs in ${gone.in} (${gone.outcome}); nothing reads it`)
        : skip("unknown", `${item.id} is not an experiment this staple knows${caseTwin(item.id)}`);
    }
    if (flag.stage === "graduated") return skip("graduated", `${item.id} graduated in ${flag.graduatedIn} and is on for everybody`);
    if (flag.stage === "retired") return skip("retired", `${item.id} was retired in ${flag.removedIn} and is off for everybody`);
    overrides.set(item.id, item.on);
  });

  return {
    raw: raw ?? null,
    overrides,
    ignored: ignored.sort((a, b) => a.at - b.at).map(({ item }) => item),
  };
}

/** "; did you mean <id>?" for an id that differs from a known one only in case (ids never do). */
function caseTwin(id: string): string {
  const twin = flags.find((flag) => flag.id.toLowerCase() === id.toLowerCase());
  return twin ? `; did you mean ${twin.id}?` : "";
}

/** Read once, as this module loads: a process's `STAPLE_LABS` is the one it started with. */
let labsEnvRaw: string | null = process.env.STAPLE_LABS ?? null;
/** Judged against the registry as it stood; again only if a test registers a flag after. */
let labsEnvParsed: { readonly flags: number; readonly env: LabsEnvironment } | null = null;

/**
 * This process's `STAPLE_LABS`, as read at start: the overrides every evaluation applies unless
 * it is handed its own, and the entries it ignores. Process-local; nothing persists it.
 */
export function labsEnvironment(): LabsEnvironment {
  if (labsEnvParsed === null || labsEnvParsed.flags !== flags.length) {
    labsEnvParsed = { flags: flags.length, env: parseLabsEnv(labsEnvRaw) };
  }
  return labsEnvParsed.env;
}

/**
 * TEST ONLY: replace the `STAPLE_LABS` this process read at start, `undefined` or null for
 * unset. Answers the value it replaced. Refused outside a test process.
 */
export function overrideLabsEnvForTests(raw: string | null | undefined): string | null {
  if (!inTestProcess()) throw new Error("labs registry: overrideLabsEnvForTests is for tests; STAPLE_LABS is read once at process start");
  const previous = labsEnvRaw;
  labsEnvRaw = raw ?? null;
  labsEnvParsed = null;
  return previous;
}
