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
const FOLLOW_UPS = "Follow-up findings";
const YOU = "You";
const THIS_COMPUTER = "This computer";

/** The follow-up group's stable id: what a group footer (its live preview) is keyed on, not its title. */
export const FOLLOW_UPS_GROUP_ID = "follow_ups";

/** Each titled group's stable id. A group not listed gets one made from its title. */
const GROUP_IDS: Readonly<Record<string, string>> = {
  [PICKING_UP]: "picking_up",
  [FOLLOW_UPS]: FOLLOW_UPS_GROUP_ID,
  [YOU]: "you",
  [THIS_COMPUTER]: "this_computer",
};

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
  "queue.followUps": {
    group: FOLLOW_UPS,
    label: "Where follow-ups wait",
    description: "Follow-ups are findings filed while working on something else, that block nothing and belong to no milestone.",
    options: {
      off: { label: "Mixed into the backlog", description: "They sit with the rest of the open work after your plan, in ordinary list order." },
      band: { label: "Own band after your plan", description: "They get their own band right after the plan, most urgent first, ahead of the rest of the backlog." },
    },
    optionsNote: "A finding that blocks other work is not a follow-up: it moves up to just before the work it blocks, whichever you pick.",
  },
  "queue.followUpRuns": {
    group: FOLLOW_UPS,
    label: "Follow-ups in autopilot runs",
    description: "What a run over an epic or milestone does with follow-ups found in its own work once it has nothing else to take.",
    options: {
      park: { label: "Leave them", description: "The run finishes its own work and lists what it found for you." },
      drain_high: { label: "Take urgent ones", description: "The run also takes critical and high priority follow-ups, up to the limit below." },
      drain_all: { label: "Take all of them", description: "The run takes every follow-up it found, up to the limit below." },
    },
    optionsNote: "Blockers found in a run's work are always taken and never count. Goal runs drain follow-ups only while waiting on other work.",
  },
  "queue.followUpRunCap": {
    group: FOLLOW_UPS,
    label: "Follow-ups per run",
    unit: "tickets",
    description: "The most follow-ups one run takes on top of its own work. Zero means none.",
  },
  "queue.followUpUrgentAttention": {
    group: FOLLOW_UPS,
    label: "Flag urgent follow-ups",
    description: "Critical and high priority follow-ups show up in the Inbox as soon as they can be picked up.",
  },
  "queue.followUpStaleDays": {
    group: FOLLOW_UPS,
    label: "Flag waiting follow-ups after",
    unit: "days",
    description: "A follow-up still waiting this long shows up in the Inbox. Zero turns this off.",
  },
  "flows.default": { description: "Used when nothing nearer sets a flow. A flow set on a ticket, its epic or its milestone wins." },
  "flows.unverifiedSessions": {
    label: "When a review has no session",
    description: "Some harnesses do not report which session did the work, so Staple cannot prove a review was independent.",
    options: {
      refuse: { label: "Refuse the review", description: "The ticket stays in review until a session Staple knows reviews it." },
      allow: { label: "Accept it and mark it unverified", description: "The review counts, and says nobody could check who wrote it." },
    },
  },
  "flows.rowCue": {
    description: "Staple default adds nothing to a row unless you choose Every flow.",
    options: { made: { label: "Flows you made" }, every: { label: "Every flow" }, never: { label: "Never" } },
  },
  "flows.publishers": { description: "An agent can never publish." },
  "flows.agentProposals": { description: "A proposal waits in the Inbox for a person. Off, agents write no drafts and no proposals." },
  "flows.offerBulkMove": { description: "Off, tickets stay on their version until a person moves them." },
  "machine.humanName": {
    group: YOU,
    description: "Approvals you give from inside an agent's thread are recorded under this name.",
    note: "One line, up to 80 characters.",
  },
  "machine.attentionNotifications": {
    group: YOU,
    description: "An open page sends a desktop notification for new decisions in Needs you, including reminders that come due.",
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
  // Its editor is a page of its own, Settings › Navigation.
  "machine.navigation": { hidden: true },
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
const GROUP_ORDER: readonly string[] = [PICKING_UP, FOLLOW_UPS, YOU, THIS_COMPUTER];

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

/** A group's stable id: its listed one, else its title in lower snake case. */
export function groupId(title: string): string {
  return GROUP_IDS[title] ?? title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

/** The definitions to show, in groups, in page order. Hidden ones are left out. */
export function groupDefinitions(definitions: readonly SettingDefinitionView[]): { id: string; title: string; definitions: SettingDefinitionView[] }[] {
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
  return [...groups].map(([title, list]) => ({ id: groupId(title), title, definitions: list })).sort((a, b) => rank(a.title) - rank(b.title));
}
