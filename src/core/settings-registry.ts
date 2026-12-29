/**
 * THE SETTINGS REGISTRY — R6a (STA-176).
 *
 * One canonical typed definition per setting, in one module, with no database
 * and no filesystem behind it. Every surface that reads or writes a setting —
 * the store (workspace scope), `config/file.ts` (global scope), `/api/settings`,
 * the CLI's `config set` — asks this module what the setting IS and validates
 * through it. Nothing else may carry a second copy of a default, a value shape,
 * or a key name.
 *
 * ## Scope is on the definition, and it is physical
 *
 * A `workspace` setting lives in the workspace database (`meta` rows keyed
 * `setting:<key>`, one versioned JSON envelope each). A `global` setting lives in
 * `<home>/config.json`, under the field its definition names in `configKey`.
 * The two never share a store: a workspace value cannot leak into a machine
 * preference by being written on the wrong surface, because the store refuses a
 * global key and the config file refuses a workspace one.
 *
 * ## Versioning is per setting, not per file
 *
 * Each definition carries `version`, and each persisted workspace value records
 * the version it was written at. Reading an OLDER value runs the definition's
 * `migrate` hook (deterministic: same input, same output, no clock, no I/O) or
 * falls back to the default when there is none; reading a NEWER value is refused
 * with a sentence naming the key, the same posture `config.json` takes for a
 * newer `schemaVersion`. A value is therefore never silently reinterpreted.
 *
 * ## Unknown keys survive
 *
 * A reader only touches the keys it has definitions for. A `setting:*` row
 * written by a newer staple is reported (`unknownKeys`) and left byte-for-byte
 * alone; `config.json` already preserves its own unknown fields. Downgrading a
 * binary must never truncate configuration.
 *
 * ## The registered set
 *
 * The three machine preferences that already existed, the two workspace field
 * settings with behaviour in this module's neighbours (`kinds.default` and the
 * per-kind glyph map `kinds.appearance`), and — R6d (STA-179) — the
 * pickup-queue policy `queue.policy`, registered here to
 * the contract design/queue.md fixed (R2a) and READ by the checkout resolver R2c
 * (STA-168) adds. Registering is the whole of this module's part: it defines,
 * persists and exposes the value on every surface; it enforces nothing.
 */
import { FOLLOW_UP_PICKUPS, FOLLOW_UP_RUN_CAP_MAX, FOLLOW_UP_RUN_POLICIES } from "./follow-ups.js";
import { StapleError, VOCABULARY_ID_PATTERN, DEFAULT_ISSUE_KIND } from "./types.js";
import { kindAppearanceMapProblem, type KindAppearanceMap } from "./kind-appearance.js";
import { PLUGIN_MAPPING_SETTING, pluginMappingProblem } from "./plugins/provider-mapping.js";
import { mappingProblem } from "./integrations/mapping-format.js";
import { DEFAULT_DISCOVERY_PATHS, discoveryPathsProblem } from "./plan-discovery-paths.js";
import { COST_MODEL_KEYS, DEFAULT_COST_MODEL, costModelPartProblem, type CostModelPart } from "./analytics/cost-model.js";
import { savedFiltersProblem } from "./saved-filters.js";
import { isReadable } from "./flows/fields.js";
import { FLOW_FIELDS, REVIEWER_INDEPENDENCE } from "./flows/registry.js";
import { STAPLE_DEFAULT_FLOW_ID } from "./flows/staple-default.js";
import { OPEN_DESTINATIONS, tailnetUrlProblem, type OpenDestinationPreference } from "./ui-destinations.js";
import { LAB_KEY_PREFIX, isActiveLabFlag, labFlag, labFlagIdFromKey, labFlagKey, labFlagsFor, labsEnvironment, onLabFlagRegistered, type LabFlagDefinition } from "./labs-registry.js";


export type SettingScope = "workspace" | "global";

/**
 * Where a setting's effective value came from. `default` means nothing is stored. `env`: a
 * `labs.<id>` experiment this process's `STAPLE_LABS` forces, never stored.
 */
export type SettingValueSource = "default" | "workspace" | "config" | "env";

/**
 * `sensitive` values never leave the process on a read surface: the wire view
 * carries `redacted: true` and no `value`. Nothing registered today is
 * sensitive; the flag exists so a future connector token has a place to declare
 * itself before the first surface that would have printed it.
 */
export type SettingSensitivity = "normal" | "sensitive";

/**
 * The closed set of value shapes. A new shape is a new arm here, not a `unknown`.
 * `kindAppearance` (R5a, STA-181) is a map of kind id to appearance record,
 * validated by `core/kind-appearance.ts` — the one structured value so far.
 */
export type SettingSchema =
  | { type: "boolean" }
  | { type: "integer"; min?: number; max?: number }
  | {
      type: "string";
      pattern?: RegExp;
      patternHint?: string;
      /** A structured string: why the value is unacceptable, or null. */
      validate?: (value: string) => string | null;
      /** A refusal never repeats the value: a rejected one may hold a credential, and refusals reach MCP results. */
      quiet?: true;
    }
  | { type: "enum"; values: readonly string[] }
  | { type: "kindAppearance" }
  /**
   * A structured JSON value its owner validates: why the value is unacceptable, or null. The
   * CLI parses the word it is given as JSON. The Analytics cost model's parts use it.
   */
  | { type: "json"; validate: (value: unknown) => string | null; hint: string };

/** How the shell renders the setting. Metadata only — the shell decides the widget. */
export type SettingControl = "toggle" | "number" | "text" | "select" | "glyph";

export interface SettingUiMetadata {
  label: string;
  description: string;
  control: SettingControl;
  /** Position inside its category; ties break on key. */
  order: number;
  /**
   * false: Settings offers no Reset for it, and a section's Reset to defaults leaves it alone.
   * For a toggle whose stored default differs by workspace, where clearing the stored value
   * would flip it.
   */
  resettable?: false;
  /**
   * Global scope only: the web UI may write it (`POST /api/settings`, target `global`). For a
   * preference about what the open page itself does, which only the page can switch on with the
   * browser permission it needs (`machine.attentionNotifications`). Every other global setting's
   * write path stays `staple config set`.
   */
  browserWritable?: true;
}

/**
 * Which editor a category needs. `fields` categories are driven entirely by
 * their definitions; the two vocabulary editors and the flow settings' are bespoke,
 * and the registry lists them so the shell can enumerate every
 * category from one place rather than hard-coding the tabs.
 */
export type SettingCategoryEditor = "fields" | "statuses" | "kinds" | "flows" | "page" | "labs";

/**
 * `page`: the category's settings are edited on their own page (the Analytics cost model, on
 * the ROI page), not in the Settings screen. They are ordinary workspace settings in every
 * other respect: stored, journaled and synced the same way, and listed by `staple settings`.
 * `settingRegistryView`, which is what the Settings screen draws from, leaves them out.
 *
 * `labs`: the one category of that editor holds the workspace experiments, generated from
 * `labs-registry.ts`. Settings → Labs draws them with this computer's experiments, so the
 * generic Settings list leaves them out as it does a `page` category.
 */
export interface SettingCategory {
  id: string;
  label: string;
  description: string;
  scope: SettingScope;
  editor: SettingCategoryEditor;
  /** Navigation order in the shell. */
  order: number;
}

export interface SettingDefinition<T = unknown> {
  /** Namespaced `category.name`. Stable forever: it is the persistence key. */
  key: string;
  category: string;
  scope: SettingScope;
  schema: SettingSchema;
  default: T;
  /** Bump when the persisted value's MEANING changes; pair with `migrate`. */
  version: number;
  /**
   * Deterministic upgrade of a value persisted at `fromVersion` (< `version`).
   * Absent means "older values are not interpretable: use the default".
   */
  migrate?: (stored: unknown, fromVersion: number) => unknown;
  sensitivity: SettingSensitivity;
  ui: SettingUiMetadata;
  /** Global scope only: the top-level `config.json` field this setting is stored under. */
  configKey?: string;
  /**
   * Only a person may write it. The store refuses a set or reset that carries no
   * `PersonDecision` (`personOnlyRefusal`): the web UI's settings routes and the CLI's
   * `--person` supply one, MCP never does. Every `labs.<id>` setting is person-only. Workspace
   * scope only: the store is what enforces it.
   */
  personOnly?: true;
}

// ---------------------------------------------------------------- the registry

/**
 * The mutable backing of `SETTING_CATEGORIES`. Private so the only way to grow
 * it is `registerSettingCategory`, which also grows the index (R6f, STA-243).
 */
const categories: SettingCategory[] = [
  { id: "integrations", label: "Integrations", description: "Connect GitHub, Linear, Azure DevOps, ClickUp, monday.com and Jira on this computer and choose what each workspace searches.", scope: "workspace", editor: "fields", order: 35 },
  {
    id: "statuses",
    label: "Statuses",
    description: "The status vocabulary and the category each status inherits its behaviour from.",
    scope: "workspace",
    editor: "statuses",
    order: 10,
  },
  {
    id: "kinds",
    label: "Kinds",
    description: "What a ticket can be, and which kind a new ticket gets by default.",
    scope: "workspace",
    editor: "kinds",
    order: 20,
  },
  {
    // R6d (STA-179): the first `fields` category in workspace scope. Its id is
    // `queue` because the key design/queue.md names is `queue.policy` and a key is
    // namespaced by its category; its label says what the category is FOR.
    id: "queue",
    label: "Workflow",
    description: "How agents pick work up from this workspace's queue.",
    scope: "workspace",
    editor: "fields",
    order: 30,
  },
  {
    id: "flows",
    label: "Flows",
    description: "The process agents follow on a ticket: which flow applies, and who publishes one.",
    scope: "workspace",
    editor: "flows",
    order: 40,
  },
  {
    id: "analytics",
    label: "Analytics cost model",
    description: "Roles and rates, the agent-type mapping, the who-pays scenario and AI spend the ROI page prices work with. Edited on that page.",
    scope: "workspace",
    editor: "page",
    order: 50,
  },
  {
    id: "plan",
    label: "Plan files",
    description: "Where the Plan view looks for plan files to import as ideas. Shared with every device; edited in the Plan view's Plan files.",
    scope: "workspace",
    editor: "page",
    order: 60,
  },
  {
    id: "filters",
    label: "Saved filters",
    description: "Named addresses of a view, its filters and its search, opened from the command palette. Shared with every device; saved, renamed and deleted from the palette.",
    scope: "workspace",
    editor: "page",
    order: 70,
  },
  {
    // Generated, never hand-written: every `labs.<id>` here is a workspace flag of
    // `labs-registry.ts`. Workspace scope only; this computer's experiments live in config.json.
    id: "labs",
    label: "Labs",
    description: "Experiments a person turns on for this workspace. Shared with every member and device.",
    scope: "workspace",
    editor: "labs",
    order: 80,
  },
  {
    id: "machine",
    label: "This machine",
    description: "Preferences for staple on this computer. Stored in the home's config.json, not in any workspace.",
    scope: "global",
    editor: "fields",
    order: 90,
  },
];

export const SETTING_CATEGORIES: readonly SettingCategory[] = categories;

export const FLOWS_DEFAULT = "flows.default";
export const FLOWS_BY_KIND = "flows.byKind";
export const FLOWS_PUBLISHERS = "flows.publishers";
export const FLOWS_AGENT_PROPOSALS = "flows.agentProposals";
export const FLOWS_FLOOR = "flows.floor";
export const FLOWS_UNVERIFIED_SESSIONS = "flows.unverifiedSessions";
export const FLOWS_DEFAULTS_FOR_NEW = "flows.defaultsForNew";
export const FLOWS_ROW_CUE = "flows.rowCue";
export const FLOWS_OFFER_BULK_MOVE = "flows.offerBulkMove";
/** Which ticket rows show the stage: `made` is every flow but Staple's own. */
export const FLOW_ROW_CUES = ["made", "every", "never"] as const;

const isName = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

function flowsByKindProblem(value: unknown): string | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every(isName) ? null : "must name one flow id for each task type";
}

function publishersProblem(value: unknown): string | null {
  return Array.isArray(value) && value.every(isName) ? null : "must be a list of names";
}

/** The shape alone: a newer Staple may ask for a gate this one does not know, and must still be read here. What may be asked for is judged as it is written (`flow-floor.ts`). */
function floorProblem(value: unknown): string | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((gates) => Array.isArray(gates) && gates.every(isName))
    ? null : "must list the gates each kind of stage has to have";
}

/** What a new flow starts with (`flows.defaultsForNew`): settings of the flow, and how far apart its reviewers are from the work. */
export interface NewFlowDefaults {
  readonly roundCap?: number;
  readonly escalationOwner?: string;
  readonly merge?: string;
  readonly independence?: string;
}

function newFlowProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "must be an object of the settings a new flow starts with";
  const fields = [...FLOW_FIELDS, REVIEWER_INDEPENDENCE];
  for (const [key, held] of Object.entries(value)) {
    const field = fields.find((each) => each.key === key);
    if (!field) return `has no "${key}". It takes ${fields.map((each) => each.key).join(", ")}`;
    if (!isReadable(field, held) || (field.type === "integer" && ((held as number) < field.min || (held as number) > field.max))) {
      return `cannot start a flow with ${key} ${JSON.stringify(held)}${field.type === "select" ? `. It is one of ${field.options.map((option) => option.value).join(", ")}` : field.type === "integer" ? `. It is ${field.min} to ${field.max}` : ""}`;
    }
  }
  return null;
}

export const BROWSER_PREFERENCES = ["auto", "always", "never"] as const;
export type BrowserPreference = (typeof BROWSER_PREFERENCES)[number];

/**
 * `machine.startupWorkspace`: which workspace a fresh hub page opens on when the URL
 * names neither a view nor a workspace. `"last"` remembers the last visited scope (a
 * specific workspace or All workspaces), `"all"` always opens All workspaces, and
 * `"workspace:<slug>"` pins fresh opens to one workspace (prefixed so a workspace
 * literally named `last` or `all` never collides with the built-in modes).
 */
export const STARTUP_WORKSPACE_PATTERN = /^(?:last|all|workspace:[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$/;
export type StartupWorkspacePreference = "last" | "all" | `workspace:${string}`;

/**
 * `machine.navigation`: the order of the workspace's pages in the web UI, as page ids with one `/`
 * between the two groups (`tree,plan,milestones,graph/autopilot,queue,flows`). Empty is the default
 * order. Which ids there are is the page's business (`lib/nav-order.ts`): it keeps one it does not
 * know and puts a missing one back, so an id is only held to its shape here.
 */
const NAVIGATION_IDS = "(?:[A-Za-z][A-Za-z0-9-]*(?:,[A-Za-z][A-Za-z0-9-]*)*)?";
export const NAVIGATION_PATTERN = new RegExp(`^(?=.{0,1000}$)(?:${NAVIGATION_IDS}/${NAVIGATION_IDS})?$`);

/**
 * `machine.openScope`: what `staple open`, `staple ui` and bare `staple` serve when nothing on
 * the command line says. `"all"` serves every workspace on this computer's list (landing on
 * the current one); `"workspace"` serves only the current one, as `--single` does.
 */
export const OPEN_SCOPES = ["all", "workspace"] as const;
export type OpenScope = (typeof OPEN_SCOPES)[number];

/**
 * The pickup-queue policy, exactly as design/queue.md "Policy: advisory or strict"
 * defines it (R2a, STA-166). This module REGISTERS the setting; the resolver
 * that reads it on checkout is R2c's (STA-168), which imports this set rather
 * than restating it.
 */
export const QUEUE_POLICIES = ["advisory", "strict"] as const;
export const OVERLAP_POLICIES = ["warn", "hold"] as const;
export type OverlapPolicy = (typeof OVERLAP_POLICIES)[number];

/**
 * `machine.humanName`: empty (unset), or one line of at most 80 characters with no padding
 * and no control characters (line and paragraph separators included).
 * It becomes an actor name, so the goal run's reserved `goal-run:` prefix is refused here too
 * (`assertNotReservedActor` in core/milestones.ts says why).
 */
export const HUMAN_NAME_PATTERN =
  /^(?!goal-run:)(?:[^\s\x00-\x1f\x7f](?:[^\x00-\x1f\x7f\u2028\u2029]{0,78}[^\s\x00-\x1f\x7f])?)?$/;
export type QueuePolicy = (typeof QUEUE_POLICIES)[number];

/** The mutable backing of `SETTING_DEFINITIONS`; grown only by `registerSettingDefinition`. */
const definitions: SettingDefinition[] = [
  {
    key: "integrations.repositories", category: "integrations", scope: "workspace",
    schema: { type: "string", pattern: /^(?:(?:[a-z0-9][a-z0-9.:-]*\/[1-9][0-9]*|linear\.app\/[0-9a-f-]{36}\/[0-9a-f-]{36})(?:,(?:[a-z0-9][a-z0-9.:-]*\/[1-9][0-9]*|linear\.app\/[0-9a-f-]{36}\/[0-9a-f-]{36}))*)?$/i, patternHint: "comma-separated host/repository-id or linear.app/organization-uuid/team-uuid entries, or empty" },
    default: "", version: 1, sensitivity: "normal",
    ui: { label: "Provider containers", description: "Repository and team search preferences shared with this workspace. Account bindings stay on this computer.", control: "text", order: 10 },
  },
  {
    key: "integrations.mapping", category: "integrations", scope: "workspace",
    schema: { type: "string", validate: mappingProblem, patternHint: "a JSON list of mapped repositories, teams, projects, spaces, lists or boards" },
    default: "", version: 1, sensitivity: "normal",
    ui: { label: "Mapped sources", description: "The GitHub repositories, Linear teams or projects, Azure DevOps projects, ClickUp spaces or lists, monday.com boards and Jira projects this workspace searches and links. Shared with the workspace; each machine reads them through its own connections.", control: "text", order: 5 },
  },
  {
    key: PLUGIN_MAPPING_SETTING, category: "integrations", scope: "workspace",
    schema: { type: "string", validate: pluginMappingProblem, quiet: true, patternHint: "a JSON list of mapped plugin containers" },
    default: "[]", version: 1, sensitivity: "normal",
    ui: { label: "Mapped plugin sources", description: "Plugin container names and links sync with this workspace. Connections and credentials stay on this computer.", control: "text", order: 6 },
  },
  {
    key: "kinds.default",
    category: "kinds",
    scope: "workspace",
    schema: {
      type: "string",
      pattern: VOCABULARY_ID_PATTERN,
      patternHint: "a kind id: lowercase letters, digits and underscores, starting with a letter",
    },
    default: DEFAULT_ISSUE_KIND,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Default kind",
      description:
        "The kind a ticket gets when none is given. Must name a configured kind; removing that kind resets this.",
      control: "select",
      order: 10,
    },
  },
  {
    key: "kinds.appearance",
    category: "kinds",
    scope: "workspace",
    schema: { type: "kindAppearance" },
    default: Object.freeze({}) as KindAppearanceMap,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Kind glyphs",
      description:
        "The icon each kind wears, its accessible label, and the character the terminal prints instead. A kind with no entry uses staple's built-in mark.",
      control: "glyph",
      order: 20,
    },
  },
  {
    key: "queue.policy",
    category: "queue",
    scope: "workspace",
    schema: { type: "enum", values: QUEUE_POLICIES },
    default: "advisory" satisfies QueuePolicy,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Queue policy",
      // The side effect, stated before Save: what `strict` changes for agents.
      description:
        "How the pickup queue binds agents. advisory: the queue orders and explains, and a checkout is never refused for order. " +
        "strict: an agent's checkout of a later item is refused (out_of_order, exit 10) while an earlier eligible item exists, and the refusal names what to take instead. " +
        "Dependencies, gates and claims stay hard constraints under both.",
      control: "select",
      order: 10
    },
  },
  {
    key: "queue.overlapPolicy",
    category: "queue",
    scope: "workspace",
    schema: { type: "enum", values: OVERLAP_POLICIES },
    default: "warn" satisfies OverlapPolicy,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Overlap policy",
      description:
        "With warn, two agents can claim work on the same file. Both agents get a warning and the Inbox gets a row. " +
        "With hold, a ticket that would change a file another live claim is changing waits until that claim ends.",
      control: "select",
      order: 15,
    },
  },
  {
    key: "queue.silentClaimMinutes",
    category: "queue",
    scope: "workspace",
    schema: { type: "integer", min: 1, max: 10_080 },
    default: 30,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Silent claim after (minutes)",
      description:
        "How long a claim's holder may write nothing before the attention list shows the claim. It never releases or steals the claim; taking work over stays an explicit act.",
      control: "number",
      order: 20,
    },
  },
  {
    key: "queue.requireEstimate",
    category: "queue",
    scope: "workspace",
    schema: { type: "boolean" },
    default: false,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Require an estimate to queue",
      description:
        "When on, adding work to the queue is refused while it has no estimate: a task by its own, an epic or milestone by its open tasks. The refusal names them. Entries already queued stay. A person can queue it anyway from the CLI or MCP with an override and a reason, which is recorded.",
      control: "toggle",
      order: 30,
    },
  },
  {
    key: "queue.preserveAssignee",
    category: "queue",
    scope: "workspace",
    schema: { type: "boolean" },
    default: false,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Keep the assignee during checkout",
      description: "Keep the assigned team or person when someone else takes the ticket. The claim shows who is working on it.",
      control: "toggle",
      order: 35,
    },
  },
  {
    key: "queue.followUps",
    category: "queue",
    scope: "workspace",
    schema: { type: "enum", values: FOLLOW_UP_PICKUPS },
    default: "off",
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: {
      label: "Follow-up pickup",
      description: "Place detached findings after the plan, ordered by priority, proximity and age. Off keeps them in ordinary pickup order.",
      control: "select",
      order: 40,
    },
  },
  {
    key: "queue.followUpRuns",
    category: "queue",
    scope: "workspace",
    schema: { type: "enum", values: FOLLOW_UP_RUN_POLICIES },
    default: "park",
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: {
      label: "Follow-ups in scoped runs",
      description: "Park detached findings, take high and critical ones, or take all when a scoped run has no primary work available.",
      control: "select",
      order: 41,
    },
  },
  {
    key: "queue.followUpRunCap",
    category: "queue",
    scope: "workspace",
    schema: { type: "integer", min: 0, max: FOLLOW_UP_RUN_CAP_MAX },
    default: 3,
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: {
      label: "Follow-ups per run",
      description: "Maximum distinct optional follow-ups a scoped run may take. Zero prevents new takes.",
      control: "number",
      order: 42,
    },
  },
  {
    key: "queue.followUpUrgentAttention",
    category: "queue",
    scope: "workspace",
    schema: { type: "boolean" },
    default: true,
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: {
      label: "Urgent follow-up attention",
      description: "Show eligible critical and high priority follow-ups in Attention.",
      control: "toggle",
      order: 43,
    },
  },
  {
    key: "queue.followUpStaleDays",
    category: "queue",
    scope: "workspace",
    schema: { type: "integer", min: 0, max: 365 },
    default: 14,
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: {
      label: "Stale follow-up age (days)",
      description: "Show eligible follow-ups in Attention after this many days. Zero disables stale notices.",
      control: "number",
      order: 44,
    },
  },
  {
    key: FLOWS_DEFAULT,
    category: "flows",
    scope: "workspace",
    schema: { type: "string", validate: (value) => (isName(value) ? null : "must name a flow by its id") },
    default: STAPLE_DEFAULT_FLOW_ID,
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "Workspace default", description: `The id of the flow a ticket follows when nothing nearer sets one. ${STAPLE_DEFAULT_FLOW_ID} is Staple's own.`, control: "text", order: 10 },
  },
  {
    key: FLOWS_BY_KIND,
    category: "flows",
    scope: "workspace",
    schema: { type: "json", validate: flowsByKindProblem, hint: 'a JSON object of task types and flow ids, such as {"bug":"<flow id>"}' },
    default: Object.freeze({}),
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "By task type", description: `The flow each task type follows, by id. A type left out follows the workspace default.`, control: "text", order: 11 },
  },
  {
    key: FLOWS_FLOOR,
    category: "flows",
    scope: "workspace",
    schema: { type: "json", validate: floorProblem, hint: 'a JSON object of stage kinds and gates, such as {"review":["independent-review"]}' },
    default: Object.freeze({}),
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "Gate floor", description: "The gates every stage of a kind must have, in every flow. A version without them cannot be published, and a ticket is held to them whatever its version says. Worklog current is always one.", control: "text", order: 20 },
  },
  {
    key: FLOWS_UNVERIFIED_SESSIONS,
    category: "flows",
    scope: "workspace",
    schema: { type: "enum", values: ["refuse", "allow"] },
    default: "refuse",
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "Reviews from an unknown session", description: "Whether an independent review counts when no harness says which session wrote it. Allowed, it is labelled as unverified.", control: "select", order: 21 },
  },
  {
    key: FLOWS_DEFAULTS_FOR_NEW,
    category: "flows",
    scope: "workspace",
    schema: { type: "json", validate: newFlowProblem, hint: 'a JSON object, such as {"roundCap":3,"escalationOwner":"sam","merge":"person","independence":"session"}' },
    default: Object.freeze({ [REVIEWER_INDEPENDENCE.key]: REVIEWER_INDEPENDENCE.default }),
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "New flows start with", description: "The round cap, who a ticket waits on there, who merges, and how independent reviewers are, in a copy of Staple's own flow. Any other copy keeps what it copied, and gets only the name it lacks.", control: "text", order: 15 },
  },
  {
    key: FLOWS_ROW_CUE,
    category: "flows",
    scope: "workspace",
    schema: { type: "enum", values: FLOW_ROW_CUES },
    default: "made",
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "Show the stage on rows", description: "Which ticket rows show where the ticket is in its flow: made (every flow but Staple's own), every, or never.", control: "select", order: 30 },
  },
  {
    key: FLOWS_PUBLISHERS,
    category: "flows",
    scope: "workspace",
    schema: { type: "json", validate: publishersProblem, hint: 'a JSON list of names, such as ["sam"]; an empty list is every person' },
    default: Object.freeze([]) as readonly string[],
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "Who may publish versions", description: "The people who may publish. Empty: every person. An agent can never publish.", control: "text", order: 60 },
  },
  {
    key: FLOWS_AGENT_PROPOSALS,
    category: "flows",
    scope: "workspace",
    schema: { type: "boolean" },
    default: true,
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "Agents may propose versions", description: "A proposal waits for a person to publish or dismiss. Off: agents write no drafts and no proposals.", control: "toggle", order: 61 },
  },
  {
    key: FLOWS_OFFER_BULK_MOVE,
    category: "flows",
    scope: "workspace",
    schema: { type: "boolean" },
    default: true,
    version: 1,
    sensitivity: "normal",
    personOnly: true,
    ui: { label: "Offer to move active tickets when publishing", description: "Publishing a version offers to move the tickets already in the flow to it. Off: they stay on theirs until a person moves them.", control: "toggle", order: 62 },
  },
  ...(Object.entries(COST_MODEL_KEYS) as Array<[CostModelPart, string]>).map(
    ([part, key], index): SettingDefinition => ({
      key,
      category: "analytics",
      scope: "workspace",
      schema: { type: "json", validate: (value: unknown) => costModelPartProblem(part, value), hint: `the cost model's ${part}, as JSON` },
      default: DEFAULT_COST_MODEL[part],
      version: 1,
      sensitivity: "normal",
      ui: {
        label: { roles: "Roles", roleMapping: "Agent types to roles", scenario: "Profile in use", solo: "Just me: rates and AI spend", company: "A company: rates and AI spend" }[part],
        description: "Part of the Analytics cost model. A JSON value; edit it on the ROI page.",
        control: "text",
        order: 10 + index,
      },
    }),
  ),
  {
    key: "plan.discoveryPaths", category: "plan", scope: "workspace",
    schema: { type: "json", validate: discoveryPathsProblem, hint: "a JSON list of repo-relative paths or globs, matched in any case" },
    default: [...DEFAULT_DISCOVERY_PATHS], version: 1, sensitivity: "normal",
    ui: { label: "Where to look for plan files", description: "Repo-relative paths or globs under the workspace root. * matches within a folder name, ** any depth; a plain path is that file or everything under that folder.", control: "text", order: 10 },
  },
  {
    key: "filters.saved", category: "filters", scope: "workspace",
    schema: { type: "json", validate: savedFiltersProblem, hint: 'a JSON list of {"name", "address"} entries; names are used once' },
    default: Object.freeze([]) as readonly unknown[], version: 1, sensitivity: "normal",
    ui: { label: "Saved filters", description: "Each a name and the address it opens: a view, its filters and its search, as the web UI writes them in the page's address.", control: "text", order: 10 },
  },
  {
    key: "machine.browser",
    category: "machine",
    scope: "global",
    schema: { type: "enum", values: BROWSER_PREFERENCES },
    default: "auto",
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Open the browser",
      description: "Whether `staple open` launches a browser: auto, always, or never.",
      control: "select",
      order: 10,
      // Changes only what the next `staple open` does; nothing running depends on it.
      browserWritable: true,
    },
    configKey: "browser",
  },
  {
    key: "machine.port",
    category: "machine",
    scope: "global",
    schema: { type: "integer", min: 1, max: 65_535 },
    default: 4400,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Preferred port",
      description: "The port the local UI server asks for first.",
      control: "number",
      order: 20,
    },
    configKey: "port",
  },
  {
    key: "machine.setupComplete",
    category: "machine",
    scope: "global",
    schema: { type: "boolean" },
    default: false,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Setup complete",
      description: "Set once the first-run setup has finished; clears the setup prompt.",
      control: "toggle",
      order: 30,
    },
    configKey: "setupComplete",
  },
  {
    key: "machine.humanName",
    category: "machine",
    scope: "global",
    schema: {
      type: "string",
      pattern: HUMAN_NAME_PATTERN,
      patternHint: "one line of at most 80 characters with no spaces at either end (goal-run: is reserved)",
    },
    default: "",
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Your name",
      description:
        "Approve and Request changes clicked in a Staple view inside an agent's thread are recorded under this name, not the agent's. Empty means the gate's owner.",
      control: "text",
      order: 40,
      // The same schema check as `staple config set humanName` (the reserved goal-run: prefix included).
      browserWritable: true,
    },
    configKey: "humanName",
  },
  {
    key: "machine.attentionNotifications",
    category: "machine",
    scope: "global",
    schema: { type: "boolean" },
    default: false,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Notify me when a decision needs me",
      description:
        "An open Staple page sends a desktop notification when a decision enters Needs you.",
      control: "toggle",
      order: 50,
      browserWritable: true,
    },
    configKey: "attentionNotifications",
  },
  {
    key: "machine.startupWorkspace",
    category: "machine",
    scope: "global",
    schema: {
      type: "string",
      pattern: STARTUP_WORKSPACE_PATTERN,
      patternHint: "last, all, or workspace:<slug>",
    },
    default: "last" satisfies StartupWorkspacePreference,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Workspace on open",
      description:
        "Which workspace a fresh hub page opens on: last (the last used workspace or All workspaces), all (All workspaces), or workspace:<slug>.",
      control: "select",
      order: 15,
      browserWritable: true,
    },
    configKey: "startupWorkspace",
  },
  {
    key: "machine.navigation",
    category: "machine",
    scope: "global",
    schema: {
      type: "string",
      pattern: NAVIGATION_PATTERN,
      patternHint: "empty, or page ids in order with one / between the two groups, like tree,plan,milestones,graph/autopilot,queue,flows",
    },
    default: "",
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Navigation order",
      description: "The order of the workspace's pages in the web UI on this computer. Empty is the default order.",
      control: "text",
      order: 16,
      browserWritable: true,
    },
    configKey: "navigation",
  },
  {
    key: "machine.openScope",
    category: "machine",
    scope: "global",
    schema: { type: "enum", values: OPEN_SCOPES },
    default: "all" satisfies OpenScope,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "What staple open serves",
      description:
        "What `staple open` serves when no flag says: all (every workspace on your list, opening on the current one) or workspace (only the current one, like --single).",
      control: "select",
      order: 60,
    },
    configKey: "openScope",
  },
  {
    key: "machine.tailnetUrl",
    category: "machine",
    scope: "global",
    schema: {
      type: "string",
      validate: tailnetUrlProblem,
      patternHint: "empty, or an http(s) address other computers on your tailnet reach, without a token, query or fragment",
      quiet: true,
    },
    default: "",
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Tailnet address",
      description:
        "Where Open in Staple on an agent's card goes from another device, such as https://studio.example.ts.net/. Empty keeps the links on this computer's local port. The browser signs in; no token is stored here.",
      control: "text",
      order: 70,
    },
    configKey: "tailnetUrl",
  },
  {
    key: "machine.openDestination",
    category: "machine",
    scope: "global",
    schema: { type: "enum", values: OPEN_DESTINATIONS },
    default: "ask" satisfies OpenDestinationPreference,
    version: 1,
    sensitivity: "normal",
    ui: {
      label: "Open in Staple goes to",
      description:
        "Which address an agent's card opens without asking when a tailnet address is set: ask (the reader chooses), local, or tailnet. STAPLE_UI_URL, when set, overrides both.",
      control: "select",
      order: 80,
    },
    configKey: "openDestination",
  },
  ...labFlagsFor("workspace").filter(isActiveLabFlag).map(labSettingDefinition),
];

export const SETTING_DEFINITIONS: readonly SettingDefinition[] = definitions;

/**
 * The workspace setting a workspace experiment is stored as: `labs.<id>`, a boolean at version 1
 * forever, no migration (sync re-encodes at the receiving build's version, so the meaning can
 * never change). Only experiments still in Labs have one: a graduated or retired flag's row is
 * left unread as an unknown key, preserved and never deleted.
 */
export function labSettingDefinition(flag: LabFlagDefinition): SettingDefinition<boolean> {
  return {
    key: labFlagKey(flag.id),
    category: "labs",
    scope: "workspace",
    schema: { type: "boolean" },
    default: flag.default ?? false,
    version: 1,
    sensitivity: "normal",
    ui: { label: flag.title, description: flag.summary, control: "toggle", order: 10 },
    personOnly: true,
  };
}

/**
 * The refusal of a write to a `personOnly` setting that carries no person's decision. For an
 * experiment it names where a person turns it on or off: Settings → Labs, or `staple labs`.
 */
export function personOnlyRefusal(key: string, ws?: string): StapleError {
  const id = labFlagIdFromKey(key);
  const where = ws === undefined ? "" : ` --ws ${ws}`;
  if (id !== null) {
    const enable = `staple labs on|off ${id}${where} --person`;
    return new StapleError(
      "validation",
      `Turning an experiment on or off is the person's: in Settings → Labs, or \`${enable}\`. An agent can read which experiments are on.`,
      { key, flag: id, ...(ws === undefined ? {} : { ws }), enable },
    );
  }
  const enable = `staple settings set ${key} <value>${where} --person`;
  return new StapleError("validation", `Only a person can change ${key}: in Settings, or with \`${enable}\`.`, { key, ...(ws === undefined ? {} : { ws }), enable });
}

/** Meta-row key prefix for workspace values. Stable: it is on disk. */
export const WORKSPACE_SETTING_META_PREFIX = "setting:";

export function settingMetaKey(key: string): string {
  return `${WORKSPACE_SETTING_META_PREFIX}${key}`;
}

/** The setting key inside a `setting:*` meta row, or null for any other row. */
export function settingKeyFromMetaKey(metaKey: string): string | null {
  return metaKey.startsWith(WORKSPACE_SETTING_META_PREFIX)
    ? metaKey.slice(WORKSPACE_SETTING_META_PREFIX.length)
    : null;
}

// ---------------------------------------------------------------- lookups

const byKey = new Map(definitions.map((definition) => [definition.key, definition]));
const categoryById = new Map(categories.map((category) => [category.id, category]));

export function settingDefinition(key: string): SettingDefinition | undefined {
  return byKey.get(key);
}

/** The definition, or a validation refusal naming every key in the requested scope. */
export function requireSettingDefinition(key: string, scope?: SettingScope): SettingDefinition {
  const definition = byKey.get(key);
  if (definition && (scope === undefined || definition.scope === scope)) return definition;
  const known = settingDefinitionsFor(scope).map((d) => d.key);
  const which = scope === undefined ? "setting" : `${scope} setting`;
  throw new StapleError(
    "validation",
    definition
      ? `"${key}" is a ${definition.scope} setting, not a ${scope} one. ${scopeHint(definition.scope)}`
      : `Unknown ${which} "${key}". Known: ${known.join(", ")}`,
  );
}

function scopeHint(scope: SettingScope): string {
  return scope === "global"
    ? "Global settings are edited with `staple config set`."
    : "Workspace settings are edited through the workspace, not `staple config`.";
}

export function settingDefinitionsFor(scope?: SettingScope): SettingDefinition[] {
  return SETTING_DEFINITIONS.filter((d) => scope === undefined || d.scope === scope);
}

export function settingCategoriesFor(scope?: SettingScope): SettingCategory[] {
  return SETTING_CATEGORIES.filter((c) => scope === undefined || c.scope === scope);
}

export function settingCategory(id: string): SettingCategory | undefined {
  return categoryById.get(id);
}

// ---------------------------------------------------------------- registration

/**
 * R6f (STA-243): ADD a category or a definition after module load.
 *
 * The registry is two arrays and two indexes over them. Appending to an array
 * behind the module's back made a definition that every ENUMERATING reader saw
 * (`settingDefinitionsFor`, `settingRegistryView`, the store's snapshot,
 * `/api/settings`, the shell) and every SINGLE-KEY reader did not — including
 * `requireSettingDefinition`, which is the write boundary, so the setting
 * rendered and then refused its own Save. These two functions are the only way
 * to grow the arrays, and they grow the indexes in the same step, so the two
 * halves cannot drift again.
 *
 * A new member is judged by the registry's own consistency check BEFORE it is
 * visible anywhere: a bad key, category, scope or default throws and leaves the
 * registry exactly as it was.
 *
 * Registration is process-local and immediate. Nothing persists it, so every
 * process that reads or writes the setting must register it — which for a
 * shipped setting means the entry in `SETTING_DEFINITIONS` above, evaluated at
 * import in every process. Nothing has to happen before a store is opened: the
 * store re-reads the definitions on each call.
 */
export function registerSettingCategory(category: SettingCategory): SettingCategory {
  if (categoryById.has(category.id)) {
    throw new Error(`settings registry: duplicate category "${category.id}"`);
  }
  categories.push(category);
  categoryById.set(category.id, category);
  return category;
}

export function registerSettingDefinition(definition: SettingDefinition): SettingDefinition {
  if (byKey.has(definition.key)) {
    throw new Error(`settings registry: duplicate key "${definition.key}"`);
  }
  assertSettingRegistryConsistent(categories, [definition]);
  definitions.push(definition);
  byKey.set(definition.key, definition);
  generation += 1;
  return definition;
}

/** Bumped by every definition registered after load. */
let generation = 0;

/**
 * How many definitions were registered after load. A store's settings snapshot records it, so a
 * definition registered after the snapshot was built is read on the next call rather than left
 * among the unknown keys until the next settings write.
 */
export function settingRegistryGeneration(): number {
  return generation;
}

// A workspace experiment registered at run time (tests only, `registerFeatureFlag`) gets its
// setting in the same step; a refusal here leaves the Labs registry without it too.
onLabFlagRegistered((flag) => {
  if (flag.scope === "workspace" && isActiveLabFlag(flag)) registerSettingDefinition(labSettingDefinition(flag));
});

// ---------------------------------------------------------------- validation

/**
 * Validate a candidate value against a definition's schema. THE write-and-read
 * boundary check: the store, the config file and the CLI all refuse through
 * here, so the sentence for "port must be an integer between 1 and 65535" exists
 * once. `where` names the file or workspace so the sentence says where to look;
 * `field` is what the caller calls the setting (the config.json field for a
 * global, the key otherwise).
 */
export function validateSettingValue<T>(
  definition: Pick<SettingDefinition<T>, "key" | "schema" | "default">,
  value: unknown,
  where: string,
  field: string = definition.key,
): T {
  const schema = definition.schema;
  const quiet = schema.type === "string" && schema.quiet === true;
  const refuse = (expected: string): never => {
    throw new StapleError("validation", `${where}: "${field}" must be ${expected}${quiet ? " (the value is not repeated)" : `, got ${JSON.stringify(value)}`}`);
  };
  switch (schema.type) {
    case "boolean":
      if (typeof value !== "boolean") refuse("true or false");
      return value as T;
    case "integer": {
      const min = schema.min ?? Number.MIN_SAFE_INTEGER;
      const max = schema.max ?? Number.MAX_SAFE_INTEGER;
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        refuse(`an integer between ${min} and ${max}`);
      }
      return value as T;
    }
    case "string":
      if (typeof value !== "string" || (schema.pattern && !schema.pattern.test(value))) {
        refuse(schema.patternHint ?? "a string");
      }
      {
        const problem = schema.validate?.(value as string);
        if (problem) refuse(problem);
      }
      return value as T;
    case "enum":
      if (typeof value !== "string" || !schema.values.includes(value)) {
        refuse(`one of ${schema.values.join(", ")}`);
      }
      return value as T;
    case "kindAppearance": {
      const problem = kindAppearanceMapProblem(value);
      if (problem) refuse(problem);
      return value as T;
    }
    case "json": {
      const problem = schema.validate(value);
      if (problem) refuse(problem);
      return value as T;
    }
    default:
      throw new StapleError("validation", `Unknown setting schema for "${definition.key}"`);
  }
}

/**
 * Turn a command-line word into the typed value the schema expects, then
 * validate it. Booleans accept the same spellings `config set setupComplete`
 * always did; an integer that does not parse is refused by name rather than
 * arriving as NaN.
 */
export function coerceSettingInput<T>(definition: Pick<SettingDefinition<T>, "key" | "schema" | "default" | "configKey">, raw: string, where: string): T {
  const schema = definition.schema;
  const field = definition.configKey ?? definition.key;
  let candidate: unknown = raw;
  if (schema.type === "boolean") {
    const truthy = ["true", "yes", "1", "on"];
    const falsy = ["false", "no", "0", "off"];
    if (truthy.includes(raw)) candidate = true;
    else if (falsy.includes(raw)) candidate = false;
  } else if (schema.type === "integer") {
    candidate = Number(raw);
    if (!Number.isInteger(candidate)) {
      throw new StapleError("validation", `${field} must be an integer, got "${raw}"`);
    }
  } else if (schema.type === "json") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      throw new StapleError("validation", `${field} takes a JSON value, got "${raw}"`);
    }
  }
  return validateSettingValue(definition, candidate, where, field);
}

// ---------------------------------------------------------------- persistence envelope

/** What a workspace value looks like on disk: the version it was written at, and the value. */
export interface StoredSetting {
  v: number;
  value: unknown;
}

export function encodeStoredSetting<T>(definition: SettingDefinition<T>, value: T): string {
  const envelope: StoredSetting = { v: definition.version, value };
  return JSON.stringify(envelope);
}

/**
 * Decode and validate one persisted workspace value. The READ boundary.
 *
 *  - malformed envelope -> refused, naming the key: the row was written through
 *    `encodeStoredSetting` or by hand, and a hand-edit deserves a sentence, not
 *    a silent default;
 *  - `v` newer than this binary -> refused, so an old build never reinterprets a
 *    value it cannot understand (and never overwrites it, since it cannot read it);
 *  - `v` older -> the definition's `migrate` hook, or the default without one;
 *    the migrated value is validated like any other.
 */
export function readStoredSetting<T>(
  definition: SettingDefinition<T>,
  text: string,
  where: string,
): { value: T; version: number; migrated: boolean } {
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new StapleError("validation", `${where}: stored value for "${definition.key}" is not valid JSON`);
  }
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new StapleError("validation", `${where}: stored value for "${definition.key}" is not a {v, value} envelope`);
  }
  const { v, value } = envelope as Partial<StoredSetting>;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    throw new StapleError("validation", `${where}: stored value for "${definition.key}" has no valid version`);
  }
  if (v > definition.version) {
    throw new StapleError(
      "validation",
      `${where}: "${definition.key}" was written by a newer staple (version ${v}; this one understands ${definition.version}). Upgrade staple rather than letting it rewrite the value.`,
    );
  }
  if (v < definition.version) {
    const upgraded = definition.migrate ? definition.migrate(value, v) : definition.default;
    return { value: validateSettingValue(definition, upgraded, where), version: v, migrated: true };
  }
  return { value: validateSettingValue(definition, value, where), version: v, migrated: false };
}

// ---------------------------------------------------------------- wire views

/** A definition as served over HTTP: everything the shell renders from, minus the code. */
export interface SettingDefinitionView {
  key: string;
  category: string;
  scope: SettingScope;
  schema: SettingSchemaView;
  default: unknown;
  version: number;
  sensitivity: SettingSensitivity;
  ui: SettingUiMetadata;
}

/** `SettingSchema` with the RegExp turned into its source, so it survives JSON. */
export type SettingSchemaView =
  | { type: "boolean" }
  | { type: "integer"; min?: number; max?: number }
  | { type: "string"; pattern?: string; patternHint?: string }
  | { type: "enum"; values: string[] }
  | { type: "kindAppearance" }
  | { type: "json"; hint: string };

export function settingDefinitionView(definition: SettingDefinition): SettingDefinitionView {
  const schema = definition.schema;
  const view: SettingSchemaView =
    schema.type === "string"
      ? {
          type: "string",
          ...(schema.pattern ? { pattern: schema.pattern.source } : {}),
          ...(schema.patternHint ? { patternHint: schema.patternHint } : {}),
        }
      : schema.type === "enum"
        ? { type: "enum", values: [...schema.values] }
        : schema.type === "integer"
          ? { type: "integer", ...(schema.min !== undefined ? { min: schema.min } : {}), ...(schema.max !== undefined ? { max: schema.max } : {}) }
          : schema.type === "kindAppearance"
            ? { type: "kindAppearance" }
            : schema.type === "json"
              ? { type: "json", hint: schema.hint }
              : { type: "boolean" };
  return {
    key: definition.key,
    category: definition.category,
    scope: definition.scope,
    schema: view,
    default: definition.sensitivity === "sensitive" ? null : definition.default,
    version: definition.version,
    sensitivity: definition.sensitivity,
    ui: { ...definition.ui },
  };
}

/** One effective value with its provenance, as every read surface reports it. */
export interface SettingValueView {
  key: string;
  scope: SettingScope;
  /** Absent when `redacted`. */
  value?: unknown;
  source: SettingValueSource;
  version: number;
  redacted?: true;
  /** `source: "env"` only: the switch cannot be moved here; the environment set it. */
  lockedBy?: "env";
  /** `source: "env"` only: what is stored, null when nothing is. It applies again without the variable. */
  stored?: unknown;
}

export function settingValueView(
  definition: SettingDefinition,
  value: unknown,
  source: SettingValueSource,
): SettingValueView {
  const base = { key: definition.key, scope: definition.scope, source, version: definition.version };
  return definition.sensitivity === "sensitive" ? { ...base, redacted: true } : { ...base, value };
}

/**
 * A workspace setting as read here: its stored value, else its default. A `labs.<id>` key this
 * process's `STAPLE_LABS` forces reads as the forced value, `source: "env"`, locked, with what
 * is stored beside it: the environment is never written, so the stored value is untouched.
 */
export function workspaceSettingView(definition: SettingDefinition, stored: { readonly value: unknown } | undefined): SettingValueView {
  const view = stored ? settingValueView(definition, stored.value, "workspace") : settingValueView(definition, definition.default, "default");
  const id = labFlagIdFromKey(definition.key);
  const forced = id === null ? undefined : labsEnvironment().overrides.get(id);
  return forced === undefined ? view : { ...view, value: forced, source: "env", lockedBy: "env", stored: stored ? stored.value : null };
}

/**
 * The registry as the Settings screen draws it: categories and definitions, in shell order.
 * A `page` category, and its definitions, are left out: they are edited on their own page. So is
 * `labs`: Settings → Labs draws the experiments of both scopes together.
 */
export function settingRegistryView(): { categories: SettingCategory[]; definitions: SettingDefinitionView[] } {
  const onPages = new Set(SETTING_CATEGORIES.filter((category) => category.editor === "page" || category.editor === "labs").map((category) => category.id));
  return {
    categories: [...SETTING_CATEGORIES].filter((category) => !onPages.has(category.id)).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
    definitions: [...SETTING_DEFINITIONS]
      .filter((definition) => !onPages.has(definition.category))
      .sort((a, b) => a.ui.order - b.ui.order || a.key.localeCompare(b.key))
      .map(settingDefinitionView),
  };
}

/**
 * A browser's batch of writes to this machine's config.json (`POST /api/settings`, target
 * `global`), checked whole before anything is written: only `set`, only registered global
 * settings marked `browserWritable`, each value through its schema. Answers the config patch.
 */
export function coerceGlobalBrowserOps(ops: readonly unknown[]): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const raw of ops) {
    const op = (raw ?? {}) as { op?: unknown; key?: unknown; value?: unknown };
    if (op.op !== "set" || typeof op.key !== "string") {
      throw new StapleError("validation", 'a global settings op is { "op": "set", "key": <setting>, "value": <value> }');
    }
    const definition = requireSettingDefinition(op.key, "global");
    if (!definition.ui.browserWritable) {
      throw new StapleError("validation", `"${definition.key}" is not set from the web page. Run \`staple config set ${definition.configKey} <value>\`.`);
    }
    patch[definition.configKey!] = validateSettingValue(definition, op.value, "settings", definition.configKey);
  }
  return patch;
}

// ---------------------------------------------------------------- self-check

/**
 * The registry's own invariants, checked once at load so a bad definition fails
 * the process at import rather than the first user who touches the setting:
 * keys are unique and namespaced by an existing category, scope agrees with the
 * category, a global setting names its config field, and every default passes
 * its own schema.
 */
export function assertSettingRegistryConsistent(
  categories: readonly SettingCategory[] = SETTING_CATEGORIES,
  definitions: readonly SettingDefinition[] = SETTING_DEFINITIONS,
): void {
  const seen = new Set<string>();
  const known = new Map(categories.map((c) => [c.id, c]));
  for (const definition of definitions) {
    const { key } = definition;
    if (seen.has(key)) throw new Error(`settings registry: duplicate key "${key}"`);
    seen.add(key);
    const category = known.get(definition.category);
    if (!category) throw new Error(`settings registry: "${key}" names unknown category "${definition.category}"`);
    if (!key.startsWith(`${category.id}.`) || key.length === category.id.length + 1) {
      throw new Error(`settings registry: "${key}" must be namespaced as "${category.id}.<name>"`);
    }
    if (category.scope !== definition.scope) {
      throw new Error(`settings registry: "${key}" is ${definition.scope} but category "${category.id}" is ${category.scope}`);
    }
    if (definition.scope === "global" && !definition.configKey) {
      throw new Error(`settings registry: global setting "${key}" needs a configKey`);
    }
    if (definition.scope === "workspace" && definition.configKey) {
      throw new Error(`settings registry: workspace setting "${key}" must not carry a configKey`);
    }
    if (definition.scope === "workspace" && definition.ui.browserWritable) {
      throw new Error(`settings registry: workspace setting "${key}" must not be browserWritable (every workspace setting is)`);
    }
    if (!Number.isInteger(definition.version) || definition.version < 1) {
      throw new Error(`settings registry: "${key}" needs a positive integer version`);
    }
    if (definition.personOnly !== undefined && (definition.personOnly !== true || definition.scope !== "workspace")) {
      throw new Error(`settings registry: "${key}" personOnly is for workspace settings, as true; the store is what enforces it`);
    }
    if (category.editor === "labs" || key.startsWith(LAB_KEY_PREFIX)) assertLabSetting(definition, category);
    validateSettingValue(definition, definition.default, "settings registry");
  }
}

/**
 * A `labs.<id>` setting is generated from a workspace experiment still in Labs, and is a boolean
 * at version 1 with no migration, forever. Anything else in the category was written by hand.
 */
function assertLabSetting(definition: SettingDefinition, category: SettingCategory): void {
  const { key } = definition;
  const id = labFlagIdFromKey(key);
  const flag = id === null ? undefined : labFlag(id);
  if (category.id !== "labs" || !flag) {
    throw new Error(`settings registry: "${key}" is not generated from a Labs experiment; declare the flag in labs-registry.ts`);
  }
  if (flag.scope !== "workspace" || !isActiveLabFlag(flag)) {
    throw new Error(`settings registry: "${key}" is a ${flag.scope} ${flag.stage} flag and has no workspace setting`);
  }
  if (definition.schema.type !== "boolean" || definition.version !== 1 || definition.migrate !== undefined) {
    throw new Error(`settings registry: "${key}" must stay a boolean at version 1 with no migration`);
  }
  if (definition.default !== (flag.default ?? false)) {
    throw new Error(`settings registry: "${key}" default must match the flag's default`);
  }
  if (definition.personOnly !== true) {
    throw new Error(`settings registry: "${key}" must be personOnly: only a person turns an experiment on or off`);
  }
}

assertSettingRegistryConsistent();
