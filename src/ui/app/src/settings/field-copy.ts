/**
 * WHAT A `fields` PAGE SAYS, as opposed to what the registry stores.
 *
 * The registry's label and description are also the CLI's (`staple settings`), so they name keys,
 * values and exit codes. The page speaks to a person: these entries override the registry's words
 * for display only, name each enum value, and place each setting in a titled group. A key with no
 * entry keeps the registry's words and lands in its category's default group, so a setting
 * registered later still renders without an edit here.
 *
 * Backticks in a description or note render as code.
 */
import type { SettingDefinitionView } from "@/lib/settings";

export interface OptionCopy {
  label: string;
  /** One sentence. Options that all carry one are shown as a described choice, not a menu. */
  description?: string;
}

export interface FieldCopy {
  label?: string;
  description?: string;
  /** A line under the control: a format rule, or the command that changes a read-only value. */
  note?: string;
  /** Shown after a number field: "minutes". */
  unit?: string;
  /** The group the row sits in; the category's default group when absent. */
  group?: string;
  options?: Record<string, OptionCopy>;
  /** One line under a described choice that holds for every option. */
  optionsNote?: string;
  /** Internal state a person never sets: not rendered. */
  hidden?: true;
}

const PICKING_UP = "Picking up work";
const YOU = "You";
const THIS_COMPUTER = "This computer";

export const FIELD_COPY: Readonly<Record<string, FieldCopy>> = {
  "queue.policy": {
    description: "How firmly the queue's order binds agents.",
    options: {
      advisory: { label: "Advisory", description: "The queue orders the work and explains it. An agent can still take a later item." },
      strict: { label: "Strict", description: "An agent is refused a later item while an earlier one is ready, and is told what to take instead." },
    },
    optionsNote: "Dependencies, gates and claims are enforced either way.",
  },
  "queue.silentClaimMinutes": {
    label: "Flag a quiet claim after",
    unit: "minutes",
    description: "How long an agent holding a task can write nothing before it shows up in the Inbox. The claim is never taken away.",
  },
  "queue.requireEstimate": {
    label: "Require an estimate to queue",
    description: "Work without an estimate can't be added to the queue. People can still override with a reason from the CLI.",
  },
  "machine.humanName": {
    group: YOU,
    description: "Approvals you give from inside an agent's thread are recorded under this name.",
    note: "One line, up to 80 characters.",
  },
  "machine.attentionNotifications": {
    group: YOU,
    description: "A desktop notification names the ticket when something new waits on a person.",
  },
  "machine.browser": {
    group: THIS_COMPUTER,
    description: "What `staple open` does.",
    options: {
      auto: { label: "Automatically" },
      always: { label: "Always" },
      never: { label: "Never" },
    },
  },
  "machine.startupWorkspace": {
    group: THIS_COMPUTER,
    label: "Workspace on open",
    description: "Which workspace a new page for all workspaces opens on. Links that name a workspace or view always win.",
    options: {
      last: { label: "Last used workspace" },
      all: { label: "All workspaces" },
    },
  },
  "machine.port": {
    group: THIS_COMPUTER,
    note: "Change with `staple config set port <number>`",
  },
  "machine.setupComplete": { hidden: true },
  // Read by the command line only: it decides what the next `staple open` serves, and a page
  // is already being served by then.
  "machine.openScope": { hidden: true },
  // Read by the MCP server only, for the Open in Staple links on an agent's card; set with
  // `staple config set`, and chosen from the card itself once it offers the choice.
  "machine.tailnetUrl": { hidden: true },
  "machine.openDestination": { hidden: true },
};

/** Each category's group for a key that names none. */
const CATEGORY_GROUP: Readonly<Record<string, string>> = {
  queue: PICKING_UP,
  machine: THIS_COMPUTER,
};

/** Groups in page order; a group not listed follows them in the order its first row arrives. */
const GROUP_ORDER: readonly string[] = [PICKING_UP, YOU, THIS_COMPUTER];

const FALLBACK_GROUP = "Settings";

/** The read-only note for a global setting the page cannot write and the copy says nothing about. */
export const READ_ONLY_NOTE = "Change with `staple config set`";

export function fieldCopy(key: string): FieldCopy {
  return FIELD_COPY[key] ?? {};
}

/** The label, description and note a row shows: the copy's, else the registry's. */
export function fieldWords(definition: SettingDefinitionView): { label: string; description: string; note?: string } {
  const copy = fieldCopy(definition.key);
  const hint = definition.schema.type === "string" ? definition.schema.patternHint : undefined;
  return {
    label: copy.label ?? definition.ui.label,
    // The registry's pattern hint rides along only with the registry's own words; copy that
    // replaces them says the rule in its own `note`.
    description: copy.description ?? (hint ? `${definition.ui.description} ${hint}` : definition.ui.description),
    note: copy.note,
  };
}

/** What a value reads as on the page: an option's label, On or Off, or the value itself. */
export function valueWords(definition: SettingDefinitionView, value: unknown): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "string") return fieldCopy(definition.key).options?.[value]?.label ?? value;
  return value === undefined || value === null ? "" : String(value);
}

/** The definitions to show, in groups, in page order. Hidden ones are left out. */
export function groupDefinitions(definitions: readonly SettingDefinitionView[]): { title: string; definitions: SettingDefinitionView[] }[] {
  const groups = new Map<string, SettingDefinitionView[]>();
  for (const definition of definitions) {
    const copy = fieldCopy(definition.key);
    if (copy.hidden) continue;
    const title = copy.group ?? CATEGORY_GROUP[definition.category] ?? FALLBACK_GROUP;
    const list = groups.get(title);
    if (list) list.push(definition);
    else groups.set(title, [definition]);
  }
  const rank = (title: string) => {
    const index = GROUP_ORDER.indexOf(title);
    return index === -1 ? GROUP_ORDER.length : index;
  };
  // Array.prototype.sort is stable, so unlisted groups keep their arrival order.
  return [...groups].map(([title, list]) => ({ title, definitions: list })).sort((a, b) => rank(a.title) - rank(b.title));
}
