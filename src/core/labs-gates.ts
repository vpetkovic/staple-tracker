/**
 * THE LABS GATES: which command, tool and route belongs to which experiment, and the one
 * refusal every surface gives while that experiment is off.
 *
 * A surface is gated by naming it here, never by a check written into its handler: the MCP
 * `registerTool` wrapper, the CLI dispatcher (`requireFlag`) and the HTTP route guard each
 * look their surface up in `gatedBy` and refuse through `assertFlag`. So a CLI command, an MCP
 * tool and an HTTP route behind one flag refuse with the same code, detail and sentence,
 * and turning the flag on opens all three at once.
 *
 * The refusal is `feature_off` (exit 22, not retryable) with
 * `detail: { flag, scope, ws?, stage, enable }`. `enable` is what a PERSON runs to turn it on;
 * an agent never does (toggling is person-only), so the sentence says to ask one.
 *
 * Each entry names a flag in `labs-registry.ts` that is not retired, and lists only surfaces
 * that flag declares. Checked at import, as the registry is, so a gate that drifts from its
 * flag fails the build's tests and the process at load.
 *
 * Off hides a surface; it never guards data. Integrity checks stay in the store whatever a
 * flag says, and nothing here deletes or rewrites what an experiment made.
 */
import {
  flagState,
  labFlag,
  retiredFlag,
  type FlagSources,
  type FlagState,
  type LabFlagDefinition,
  type LabScope,
  type LabStage,
} from "./labs-registry.js";
import { StapleError } from "./types.js";
import { stapleHome } from "../config/home.js";
import { computerFlagReader } from "../config/labs.js";

/** The surfaces a gate can stand in front of. Each is also a `LabSurface` its flag declares. */
export const GATE_SURFACES = ["mcp", "cli", "http"] as const;
export type GateSurface = (typeof GATE_SURFACES)[number];

/** `detail` of a `feature_off` refusal. Identical on every surface for the same flag and workspace. */
export interface FeatureOffDetail {
  readonly flag: string;
  readonly scope: LabScope;
  /** The workspace whose setting is off. Workspace flags only. */
  readonly ws?: string;
  readonly stage: LabStage;
  /** What a person runs to turn it on, as one command line. */
  readonly enable: string;
}

// ---------------------------------------------------------------- the gate tables

/**
 * What each surface is gated by, `name -> flag id`. An MCP tool by its name, a CLI command by
 * its word (the whole command: its options may precede a subcommand, and some run a default
 * one, so a subcommand cannot be told apart before it parses; `start` and `ui` are read as
 * `checkout` and `open`), an HTTP route by its path (every method). Each names a real tool,
 * command or route (`test/contract-labs-gates.test.ts` checks every entry against them). Add a flag to the registry and its surfaces here.
 */
const gatedBy: Record<GateSurface, Record<string, string>> = {
  mcp: {
    search_pages: "pages",
    get_page: "pages",
    put_page: "pages",
    link_page: "pages",
    link_tasks: "coordination",
    relate: "coordination",
    retract_comment: "retraction",
    restore_comment: "retraction",
    revert_document: "retraction",
    retract_document: "retraction",
    restore_document: "retraction",
    unscaffold_idea: "retraction",
    unscaffold_from_view: "retraction",
    retract_actor: "retraction",
    retract_actor_from_view: "retraction",
    void_issue: "retraction",
    void_from_view: "retraction",
    restore_from_view: "retraction",
  },
  cli: { page: "pages", void: "retraction", retract: "retraction" },
  http: {
    "/api/pages": "pages",
    "/api/pages/diff": "pages",
    "/api/pages/get": "pages",
    "/api/pages/search": "pages",
    "/api/pages/details": "pages",
    "/api/pages/archive": "pages",
    "/api/pages/unarchive": "pages",
    "/api/pages/revert": "pages",
    "/api/pages/retract": "pages",
    "/api/pages/restore": "pages",
    "/api/pages/link": "pages",
    "/api/pages/unlink": "pages",
    "/api/pages/promote": "pages",
    "/api/void": "retraction",
    "/api/void/preview": "retraction",
    "/api/void/restore": "retraction",
    "/api/unscaffold": "retraction",
    "/api/unscaffold/preview": "retraction",
    "/api/retract-actor": "retraction",
    "/api/retract-actor/preview": "retraction",
  },
};

const NAME_PATTERN: Record<GateSurface, RegExp> = {
  mcp: /^[a-z][a-z0-9_]*$/,
  cli: /^[a-z][a-z0-9-]*$/,
  http: /^\/api\/[a-zA-Z0-9/_-]+$/,
};

/**
 * The tables' rules: every entry names a flag this build knows, that flag is not retired (it
 * would refuse for good, and its code should have left with it), and it declares the surface.
 * Throws a plain Error naming the entry.
 */
export function assertGatesConsistent(tables: Readonly<Record<GateSurface, Readonly<Record<string, string>>>> = gatedBy): void {
  for (const surface of GATE_SURFACES) {
    for (const [name, id] of Object.entries(tables[surface])) {
      const where = `${surface} "${name}"`;
      if (!NAME_PATTERN[surface].test(name)) throw new Error(`labs gates: ${where} is not a ${surface} name`);
      const flag = labFlag(id);
      if (!flag) {
        const gone = retiredFlag(id);
        throw new Error(`labs gates: ${where} is gated by ${gone ? `"${id}", which left Labs in ${gone.in}` : `unknown flag "${id}"`}`);
      }
      if (flag.stage === "retired") throw new Error(`labs gates: ${where} is gated by retired flag "${id}", which is off for good`);
      if (!flag.surfaces.includes(surface)) throw new Error(`labs gates: ${where} is gated by "${id}", which does not list ${surface} in its surfaces`);
    }
  }
}

assertGatesConsistent();

/** The flag a surface's command, tool or route is gated by, or undefined. */
export function featureGate(surface: GateSurface, name: string): LabFlagDefinition | undefined {
  const id = gatedBy[surface][name];
  return id === undefined ? undefined : labFlag(id);
}

/** Every gate, by surface, as `name -> flag id`. */
export function featureGates(): Record<GateSurface, Record<string, string>> {
  return { mcp: { ...gatedBy.mcp }, cli: { ...gatedBy.cli }, http: { ...gatedBy.http } };
}

/**
 * TEST ONLY: gate a surface's command, tool or route by a (fixture) flag in this process.
 * Judged by the same rules as the tables. Refused outside a test process, like
 * `registerFeatureFlag`: a shipped gate is an entry in the table above.
 */
export function registerFeatureGate(surface: GateSurface, name: string, flag: string): void {
  if (!(Boolean(process.env.VITEST) || process.env.NODE_ENV === "test")) {
    throw new Error("labs gates: registerFeatureGate is for tests; a shipped gate is declared in src/core/labs-gates.ts");
  }
  if (gatedBy[surface][name] !== undefined) throw new Error(`labs gates: ${surface} "${name}" is already gated by "${gatedBy[surface][name]}"`);
  assertGatesConsistent({ ...gatedBy, [surface]: { ...gatedBy[surface], [name]: flag } });
  gatedBy[surface][name] = flag;
}

/**
 * The line a gated MCP tool's description starts with. Fixed text, never the flag's state: a
 * host reads descriptions once, at startup, and a person can turn the flag on or off after.
 */
export function labsNotice(flag: LabFlagDefinition): string {
  return `Labs experiment "${flag.title}" (${flag.stage}): refused with feature_off while it is off; only a person turns it on. `;
}

// ---------------------------------------------------------------- what a surface reads

/**
 * What every surface hands the evaluator besides the workspace's own settings, read once per
 * command, tool call or request: this computer's `config.json` flags (one `stat` while the
 * file is unchanged, `config/labs.ts`). A config that cannot be read reads every computer
 * flag as off, with the file's own refusal. This process's `STAPLE_LABS` needs no entry here:
 * the evaluator applies it whenever `env` is absent.
 */
export function surfaceFlagSources(): Omit<FlagSources, "workspace"> {
  return { computer: computerFlagReader(stapleHome()) };
}

/** The workspace a gate asks: `WorkspaceStore.assertLabFlag` reads its settings snapshot. */
export interface GateWorkspace {
  assertLabFlag(id: string, sources?: Omit<FlagSources, "workspace">): void;
}

/**
 * The one check behind every surface gate. A workspace flag asks the workspace the call
 * resolves to (opened only then); a computer flag never opens one, so a command gated by one
 * works where there is no workspace at all.
 */
export function assertFeatureGate(flag: LabFlagDefinition, workspace: () => GateWorkspace): void {
  const sources = surfaceFlagSources();
  if (flag.scope === "workspace") workspace().assertLabFlag(flag.id, sources);
  else assertFlag(flag.id, sources);
}

// ---------------------------------------------------------------- the refusal

/**
 * Refuse unless the flag is on. `ws` names the workspace a workspace flag was read from; the
 * caller supplies its settings as `sources.workspace` (`WorkspaceStore.assertLabFlag` does).
 * Answers the state it found on.
 */
export function assertFlag(id: string, sources: FlagSources = {}, options: { ws?: string } = {}): FlagState {
  const state = flagState(id, sources);
  if (state.effective) return state;
  throw featureOffError(state, sources, options.ws);
}

/** The `feature_off` refusal for a flag that is off, with the sentence and detail every surface gives. */
export function featureOffError(state: FlagState, sources: FlagSources = {}, ws?: string): StapleError {
  const flag = labFlag(state.id)!;
  const where = flag.scope === "workspace" ? (ws !== undefined ? `in workspace "${ws}"` : "in this workspace") : "on this computer";
  const name = `"${flag.title}" (${flag.id})`;

  let why: string;
  let remedies: Remedy[];
  if (state.stage === "retired") {
    why = `was removed from Labs in ${flag.removedIn} and is off for good`;
    remedies = [];
  } else if (state.paused) {
    const off = offRequirements(flag, sources);
    const named = off.map(({ state: required }) => `"${required.id}"${required.unreadable ? ` (reads as off: ${required.unreadable})` : ""}`);
    why = `is on but paused: it needs ${named.join(" and ")}, which ${off.length === 1 ? "is" : "are"} off`;
    remedies = off.map(({ state: required }) => remedyFor(required, ws));
  } else {
    const off = offRequirements(flag, sources);
    why = state.source === "env" ? "is forced off for this process by STAPLE_LABS" : state.unreadable ? `reads as off: ${state.unreadable}` : "is off";
    remedies = [...off.map(({ state: required }) => remedyFor(required, ws)), remedyFor(state, ws)];
  }

  const enable = remedies.length === 0 ? "none: it was removed" : remedies.map((remedy) => remedy.step).join(" && ");
  const detail: FeatureOffDetail = {
    flag: flag.id,
    scope: flag.scope,
    ...(flag.scope === "workspace" && ws !== undefined ? { ws } : {}),
    stage: flag.stage,
    enable,
  };
  // Settings → Labs moves a stored value; it cannot lift what this process's environment forces.
  const ask =
    remedies.length === 0
      ? ""
      : remedies.every((remedy) => remedy.env)
        ? ` This process's environment sets it: \`${enable}\`.`
        : ` Only a person turns it on: ${remedies.some((remedy) => remedy.env) ? "" : "Settings → Labs, or "}\`${enable}\`.`;
  return new StapleError("feature_off", `Labs experiment ${name} ${why} ${where}.${ask}`, { ...detail });
}

interface Remedy {
  readonly step: string;
  /** Forced off by STAPLE_LABS: only a process started without it changes it. */
  readonly env: boolean;
}

/** What turns one flag that is off by its own value on: a person's command, or the environment. */
function remedyFor(state: FlagState, ws: string | undefined): Remedy {
  if (state.source === "env") return { step: `start this process without ${state.id}=off in STAPLE_LABS`, env: true };
  const scope = labFlag(state.id)!.scope;
  return { step: scope === "workspace" && ws !== undefined ? `staple labs on ${state.id} --ws ${ws} --person` : `staple labs on ${state.id} --person`, env: false };
}

/**
 * The requirements, at any depth, that are off by their own value, in the order to turn them
 * on (a requirement before what needs it). A requirement that is only paused is on itself and
 * is not listed; what pauses it is.
 */
function offRequirements(flag: LabFlagDefinition, sources: FlagSources): Array<{ state: FlagState }> {
  const out: Array<{ state: FlagState }> = [];
  const seen = new Set<string>();
  const walk = (definition: LabFlagDefinition): void => {
    for (const id of definition.requires) {
      if (seen.has(id)) continue;
      seen.add(id);
      const state = flagState(id, sources);
      if (state.effective) continue;
      walk(labFlag(id)!);
      if (!state.paused) out.push({ state });
    }
  };
  walk(flag);
  return out;
}
