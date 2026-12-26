/**
 * THE FLOW BLOCK REGISTRY: one typed definition per building block of an agent flow.
 *
 * A flow is composed of stages, the gates to leave them, the outcomes between them and the
 * conditions on those outcomes. Each kind of each is one entry here, and everything that handles
 * flows asks this module what a kind is: the stored form (`stored-form.ts`), validation
 * (`validate.ts`), and the editor's palette and inspector (`editor-model.ts`). Adding a block is
 * adding its entry, in this file or through `registerFlowBlock`. Nothing else lists kinds.
 *
 * ## An id is stored
 *
 * A kind's id and its field keys are written into published versions, which never change. They are
 * never renamed or reused, and a field added later defaults to what the block did without it
 * (`fieldValue`). A changed meaning is a new kind, or a new schema with a migration.
 *
 * ## In process
 *
 * The set is this build's. A flow may hold blocks a newer Staple registered; this one keeps them
 * as written, shows them read-only and refuses to publish them.
 *
 * A gate's entry carries its evaluator (`gates.ts`). `stage-gates.ts` asks them of a ticket. The
 * gates named by the coordination gates (`coordination/flow-gates.ts`) ask those.
 */
import type { FieldDescriptor, FieldOption } from "./fields.js";
import {
  branchSet, checkEvidence, checksPassing, coordinated, criteriaMarked, findingsClassified, independentReview, personDecision, planPresent, prLinked,
  pullRequestMerged, reviewersPass, reviewRecorded, worklogCurrent, type GateEvaluator,
} from "./gates.js";
import type { Fields, ListItem } from "./model.js";

interface BlockDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly fields: readonly FieldDescriptor[];
  /** Ready-made starting points. The palette offers these in place of the bare block. */
  readonly presets?: readonly { readonly id: string; readonly label: string; readonly fields: Fields }[];
  /** What no single setting can say is wrong: settings that do not go together. */
  readonly problems?: (fields: Fields) => readonly FieldProblem[];
}

export interface FieldProblem {
  /** The field's key; inside a list or conditions, a path such as `reviewers.0.name`. */
  readonly field: string;
  readonly message: string;
}

export interface StageDefinition extends BlockDefinition {
  /** A lucide icon name. */
  readonly icon: string;
  /** `entry`: where a claimed ticket starts, once per flow. `exit`: where it is finished. */
  readonly role?: "entry" | "exit";
  /** Entering the stage puts the ticket in the workspace's status of this category. */
  readonly statusCategory?: "review";
  /** Gates and outcomes this stage takes beside those that name it in `stageKinds`. */
  readonly gates?: readonly string[];
  readonly outcomes?: readonly string[];
}

export interface GateDefinition extends BlockDefinition {
  readonly stageKinds: readonly string[];
  /** Every stage that takes this gate has it; it cannot be removed. */
  readonly mandatory?: true;
  /** Says whether a ticket meets it. */
  readonly evaluator: GateEvaluator;
}

export interface OutcomeDefinition extends BlockDefinition {
  readonly stageKinds: readonly string[];
  /** Whether taking it counts a round, unless the outcome says otherwise. */
  readonly countsRound: boolean;
  /**
   * How the diagram draws it: solid, dashed or dotted. `forward` says the stage's work is done, so
   * the stage's gates hold it. The others say it is not, and only the mandatory gates do.
   */
  readonly line: "forward" | "back" | "exit";
  /** What it asks itself, beside the stage's gates. */
  readonly checks?: readonly OutcomeCheck[];
}

/** Judged and kept as a gate is, under an id no gate has. */
export interface OutcomeCheck {
  readonly id: string;
  /** Asked only at a stage of these kinds. */
  readonly stageKinds?: readonly string[];
  /** Asked only of an agent: a person's word is enough. */
  readonly ofAgents?: true;
  readonly evaluator: GateEvaluator;
}

export interface ConditionDefinition extends BlockDefinition {
  /** What the block asks of a ticket; null when the settings ask nothing this build can judge. */
  readonly test: (fields: Fields) => ConditionTest | null;
}

/** One fact about a ticket: it has any of these values, or with `not`, none of them. */
export interface ConditionTest {
  readonly of: "kind" | "priority" | "label";
  readonly anyOf: readonly string[];
  readonly not?: true;
}

export interface BlockDefinitions {
  stage: StageDefinition;
  gate: GateDefinition;
  outcome: OutcomeDefinition;
  condition: ConditionDefinition;
}
export type BlockCategory = keyof BlockDefinitions;

// ------------------------------------------------------------------ registration

const registry: { readonly [C in BlockCategory]: Map<string, BlockDefinitions[C]> } = {
  stage: new Map(),
  gate: new Map(),
  outcome: new Map(),
  condition: new Map(),
};

export const BLOCK_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;

/**
 * Words `staple flow` gives a meaning of its own, and the words a command line reads as an answer
 * or a request for help. An outcome is typed beside them, so it cannot be called one.
 */
export const RESERVED_OUTCOME_NAMES: readonly string[] = [
  "help", "version", "yes", "no", "true", "false", "all", "none",
  "list", "ls", "show", "get", "set", "draft", "publish", "propose", "dismiss", "versions", "diff", "restore",
  "duplicate", "remove", "rm", "test", "move", "moves", "record", "review", "evidence", "finding", "gates", "discard", "adopt", "scope", "allow-round",
];

/** Add a block, and return what takes it out again. A bad or repeated id throws and leaves the registry as it was. */
export function registerFlowBlock<C extends BlockCategory>(category: C, definition: BlockDefinitions[C]): () => void {
  const where = `flow ${category} "${definition.id}"`;
  if (!BLOCK_ID_PATTERN.test(definition.id)) throw new Error(`${where}: an id is lowercase letters, digits, - and _, starting with a letter`);
  if (registry[category].has(definition.id)) throw new Error(`${where} is already registered`);
  if (category === "outcome" && RESERVED_OUTCOME_NAMES.includes(definition.id)) throw new Error(`${where}: the name is reserved`);
  const keys = blockFields(category, definition).map((field) => field.key);
  if (new Set(keys).size !== keys.length) throw new Error(`${where} describes a field twice`);
  if (hasRawKey(definition.fields)) throw new Error(`${where}: no field can be called $raw`);
  registry[category].set(definition.id, definition);
  return () => void registry[category].delete(definition.id);
}

/** `$raw` marks kept source in the stored form (`json-source.ts`). */
const hasRawKey = (fields: readonly FieldDescriptor[]): boolean =>
  fields.some((field) => field.key === "$raw" || (field.type === "list" && hasRawKey(field.fields)));

export function flowBlock<C extends BlockCategory>(category: C, kind: string): BlockDefinitions[C] | undefined {
  return registry[category].get(kind);
}

/** In the order they were registered. */
export function flowBlocks<C extends BlockCategory>(category: C): BlockDefinitions[C][] {
  return [...registry[category].values()];
}

/** What a kind of outcome asks at a stage of this kind, beside the gates. */
export const outcomeChecks = (kind: string, stageKind: string, person: boolean): readonly OutcomeCheck[] =>
  (registry.outcome.get(kind)?.checks ?? []).filter(({ stageKinds, ofAgents }) => (stageKinds?.includes(stageKind) ?? true) && !(ofAgents && person));

/** What judges a gate, or a check of an outcome, by the id it is kept under. */
export const evaluatorOf = (id: string): GateEvaluator | undefined =>
  registry.gate.get(id)?.evaluator ?? flowBlocks("outcome").flatMap(({ checks }) => checks ?? []).find((check) => check.id === id)?.evaluator;

/** Every setting of a block: the ones all of its category have, then its own. */
export function blockFields<C extends BlockCategory>(category: C, definition: BlockDefinitions[C]): readonly FieldDescriptor[] {
  return category === "outcome"
    ? [...outcomeFields((definition as OutcomeDefinition).countsRound), ...definition.fields]
    : definition.fields;
}

/** Whether a stage of this kind takes the gate or outcome. Either side may say so. */
export function allowedOn(category: "gate" | "outcome", kind: string, stageKind: string): boolean {
  const stage = registry.stage.get(stageKind);
  const listed = category === "gate" ? stage?.gates : stage?.outcomes;
  return registry[category].get(kind)?.stageKinds.includes(stageKind) === true || listed?.includes(kind) === true;
}

/** The gates no stage of this kind can be without. */
export function mandatoryGates(stageKind: string): GateDefinition[] {
  return flowBlocks("gate").filter((gate) => gate.mandatory && allowedOn("gate", gate.id, stageKind));
}

// --------------------------------------------------------------- shared settings

const INSTRUCTIONS: FieldDescriptor = {
  key: "instructions", type: "text", multiline: true, default: "", label: "What the agent is told",
  help: "Handed to whichever agent holds the ticket at this stage, after the ticket's own instruction documents.",
};

const SUGGESTED_AGENT: FieldDescriptor = {
  key: "suggestedAgent", type: "text", default: "", label: "Suggested agent",
  help: "A suggestion. The calling agent decides.",
};

/** Settings of the flow itself. */
export const FLOW_FIELDS: readonly FieldDescriptor[] = [
  {
    key: "roundCap", type: "integer", default: 3, min: 1, max: 20, label: "Round cap",
    help: "Changes and fail count a round. At the cap the ticket waits on a person.",
  },
  {
    key: "escalationOwner", type: "text", default: "", label: "At the round cap",
    help: "Who the ticket waits on when its stage has no escalate path.",
  },
  {
    key: "merge", type: "select", default: "person", label: "Merging",
    options: [
      { value: "person", label: "A person merges" },
      { value: "agent-when-gates-pass", label: "The agent may merge once every gate passes" },
    ],
  },
];

/** The conditions on every outcome. */
export const TAKEN_WHEN: FieldDescriptor = { key: "when", type: "conditions", default: [], label: "Take this path when", help: "All must hold." };

function outcomeFields(countsRound: boolean): FieldDescriptor[] {
  return [
    {
      key: "name", type: "text", default: "", label: "Outcome",
      help: "What the agent records to take this path. Empty uses the kind's own name.",
      pattern: { test: BLOCK_ID_PATTERN, hint: "lowercase letters, digits, - and _, starting with a letter" },
    },
    { key: "label", type: "text", default: "", label: "Label on the diagram" },
    TAKEN_WHEN,
    { key: "countsRound", type: "toggle", default: countsRound, label: "Counts a round" },
  ];
}

// ----------------------------------------------------------------------- stages

export const REVIEWER_INDEPENDENCE: FieldDescriptor = {
  key: "independence", type: "select", default: "session", label: "Independent of the build",
  options: [
    { value: "session", label: "A new session" },
    { value: "provider", label: "Another provider" },
    { value: "none", label: "Anyone" },
  ],
};

const REVIEWER_FIELDS: readonly FieldDescriptor[] = [
  { key: "name", type: "text", default: "", required: true, label: "Name" },
  { key: "when", type: "conditions", default: [], label: "Asked for when", help: "All must hold. With none, always." },
  SUGGESTED_AGENT,
  REVIEWER_INDEPENDENCE,
];

const STAGES: readonly StageDefinition[] = [
  { id: "start", label: "Claimed", description: "Where a ticket enters the flow when an agent claims it.", icon: "circle-dot", role: "entry", fields: [] },
  { id: "agent", label: "Agent work", description: "The agent holding the ticket does the work.", icon: "bot", fields: [INSTRUCTIONS, SUGGESTED_AGENT] },
  {
    id: "check", label: "Check", description: "The agent runs a command and records what it returned.", icon: "square-terminal",
    fields: [INSTRUCTIONS, { key: "command", type: "text", default: "", required: true, label: "Command" }, SUGGESTED_AGENT],
  },
  {
    id: "review", label: "Review", description: "One or more reviewers judge the work.", icon: "scan-eye",
    fields: [INSTRUCTIONS, { key: "reviewers", type: "list", default: [], required: true, label: "Reviewers", itemLabel: "reviewer", fields: REVIEWER_FIELDS }],
    problems: (fields) => ((fields.reviewers as readonly ListItem[]).every(({ fields: { when } }) => Array.isArray(when) && when.length > 0)
      ? [{ field: "reviewers", message: "Every reviewer has conditions, so a ticket can get here with nobody to review it. Leave one without." }] : []),
    presets: [{
      id: "review", label: "Review",
      fields: { reviewers: [{ id: "reviewer", fields: { name: "Reviewer", when: [], suggestedAgent: "", independence: "session" } }] },
    }],
  },
  {
    id: "person", label: "Person", description: "The ticket waits on a person's decision.", icon: "user", statusCategory: "review",
    fields: [
      { ...INSTRUCTIONS, label: "What the person is asked", help: "Shown with the decision." },
      { key: "owner", type: "text", default: "", required: true, label: "Who decides" },
    ],
  },
  {
    id: "end", label: "End", description: "The ticket is finished.", icon: "circle-check", role: "exit",
    fields: [{
      key: "resolution", type: "select", default: "done", label: "The ticket is",
      options: [{ value: "done", label: "Done" }, { value: "cancelled", label: "Cancelled" }],
    }],
  },
];

// ------------------------------------------------------------------------ gates

const HELD = ["agent", "check", "review"] as const;
const WORKED = [...HELD, "person"] as const;

const gate = (id: string, label: string, description: string, stageKinds: readonly string[], evaluator: GateEvaluator, more: Partial<GateDefinition> = {}): GateDefinition =>
  ({ id, label, description, stageKinds, evaluator, fields: [], ...more });

const GATES: readonly GateDefinition[] = [
  gate("worklog-current", "Worklog current", "Done, Next and Files touched written since the ticket was claimed.", HELD, worklogCurrent, { mandatory: true }),
  gate("branch-set", "Branch recorded", "The ticket names its branch.", HELD, branchSet),
  gate("plan-present", "Plan document", "The ticket has a plan document.", HELD, planPresent),
  gate("check-evidence", "Check output recorded", "The command, its exit code and a summary, recorded in this stage.", HELD, checkEvidence),
  gate("review-recorded", "Review recorded", "A review recorded since the stage began.", ["review"], reviewRecorded),
  gate("independent-review", "Independent review", "Each reviewer's review comes from a session or provider that did not do the build.", ["review"], independentReview),
  gate("findings-classified", "Findings classified", "Each finding has one of the five dispositions.", WORKED, findingsClassified),
  gate("pr-linked", "Pull request linked", "A pull request on the ticket's branch.", WORKED, prLinked),
  gate("checks-passing", "Pull request checks pass", "Every check on the head commit passes.", WORKED, checksPassing),
  gate("criteria-marked", "Acceptance criteria marked", "Every acceptance criterion is marked met.", WORKED, criteriaMarked),
  gate("person-decision", "A person approved", "Approve, send back, or allow one more round.", ["person"], personDecision),
  gate("sources-current", "Sources current", "Nothing the ticket builds on has moved since it was last checked.", WORKED, coordinated("sources-current")),
  gate("verified-current", "Sources verified", "Every source is verified at the revision it is at now.", WORKED, coordinated("verified-current")),
  gate("checkpoints-met", "Checkpoints met", "Every checkpoint the ticket is verified with is met.", WORKED, coordinated("checkpoints-met")),
];

// --------------------------------------------------------------------- outcomes

const outcome = (id: string, label: string, description: string, line: OutcomeDefinition["line"], countsRound: boolean, stageKinds: readonly string[], checks?: readonly OutcomeCheck[]): OutcomeDefinition =>
  ({ id, label, description, line, countsRound, stageKinds, fields: [], ...(checks ? { checks } : {}) });

const REVIEWERS_PASS: OutcomeCheck = { id: "reviewers-pass", stageKinds: ["review"], evaluator: reviewersPass };

const OUTCOMES: readonly OutcomeDefinition[] = [
  outcome("pass", "Pass", "The stage's work is done.", "forward", false, ["start", ...WORKED], [REVIEWERS_PASS]),
  outcome("changes", "Changes", "A review asks for changes.", "back", true, HELD),
  outcome("fail", "Fail", "The work or its check failed.", "back", true, HELD),
  outcome("needs_info", "Needs info", "The work cannot go on without an answer.", "exit", false, HELD),
  outcome("escalate", "Escalate", "A person has to decide. Taken at the round cap.", "exit", false, HELD),
  outcome("merged", "Merged", "The change is merged.", "forward", false, WORKED, [REVIEWERS_PASS, { id: "pull-request-merged", ofAgents: true, evaluator: pullRequestMerged }]),
  outcome("send_back", "Send back", "A person returns the ticket with a note.", "back", true, ["person"]),
];

// ------------------------------------------------------------------- conditions

const options = (values: readonly string[]): FieldOption[] => values.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }));

export const PRIORITIES = ["critical", "high", "medium", "low"] as const;

/** Label prefixes whose values have an order, lowest first. */
const LABEL_SCALES: Readonly<Record<string, readonly string[]>> = { risk: ["low", "medium", "high", "critical"] };

const scaleOf = (fields: Fields): readonly string[] | undefined => {
  const prefix = String(fields.prefix);
  return Object.hasOwn(LABEL_SCALES, prefix) ? LABEL_SCALES[prefix] : undefined;
};
const filled = (value: unknown): string[] => (typeof value === "string" && value !== "" ? [value] : []);

const CONDITIONS: readonly ConditionDefinition[] = [
  {
    id: "kind", label: "Task type", description: "The ticket is one of these task types.",
    fields: [{ key: "kinds", type: "choices", default: [], required: true, options: "kinds", label: "Task type" }],
    test: (fields) => ({ of: "kind", anyOf: fields.kinds as readonly string[] }),
  },
  {
    id: "label", label: "Label", description: "The ticket has a label, or does not.",
    fields: [
      { key: "match", type: "select", default: "has", label: "Ticket", options: [{ value: "has", label: "has" }, { value: "has-not", label: "does not have" }] },
      { key: "label", type: "text", default: "", required: true, label: "Label", suggestions: "labels" },
    ],
    test: (fields) => {
      const anyOf = filled(fields.label);
      if (fields.match === "has") return { of: "label", anyOf };
      return fields.match === "has-not" ? { of: "label", anyOf, not: true } : null;
    },
  },
  {
    id: "label-value", label: "Label value", description: "The value of a prefix:value label, such as risk:high.",
    presets: [
      { id: "surface", label: "Surface", fields: { prefix: "surface" } },
      { id: "risk", label: "Risk", fields: { prefix: "risk", match: "at-least", value: "high" } },
      { id: "any", label: "Label value", fields: {} },
    ],
    fields: [
      { key: "prefix", type: "text", default: "", required: true, label: "Label prefix", pattern: { test: /^[^\s:]+$/, hint: "the part of the label before the colon" } },
      {
        key: "match", type: "select", default: "is", label: "Value",
        options: [{ value: "is", label: "is" }, { value: "at-least", label: "is at least" }, { value: "at-most", label: "is at most" }],
      },
      { key: "value", type: "text", default: "", required: true, label: "Value", suggestions: (fields) => options(scaleOf(fields) ?? []) },
    ],
    problems: (fields) => {
      if (fields.match === "is") return [];
      const scale = scaleOf(fields);
      if (!scale) return [{ field: "match", message: `Labels under ${String(fields.prefix)}: have no order, so only "is" can compare them.` }];
      return scale.includes(String(fields.value)) ? [] : [{ field: "value", message: `Choose one of ${scale.join(", ")}.` }];
    },
    test: (fields) => {
      const labels = (values: readonly string[]): ConditionTest => ({ of: "label", anyOf: values.map((value) => `${String(fields.prefix)}:${value}`) });
      if (fields.match === "is") return labels(filled(fields.value));
      const scale = scaleOf(fields) ?? [];
      const at = scale.indexOf(String(fields.value));
      if (at < 0) return null;
      if (fields.match === "at-least") return labels(scale.slice(at));
      return fields.match === "at-most" ? labels(scale.slice(0, at + 1)) : null;
    },
  },
  {
    id: "priority", label: "Priority", description: "The ticket has one of these priorities.",
    fields: [{ key: "priorities", type: "choices", default: [], required: true, options: options(PRIORITIES), label: "Priority" }],
    test: (fields) => ({ of: "priority", anyOf: fields.priorities as readonly string[] }),
  },
];

for (const definition of STAGES) registerFlowBlock("stage", definition);
for (const definition of GATES) registerFlowBlock("gate", definition);
for (const definition of OUTCOMES) registerFlowBlock("outcome", definition);
for (const definition of CONDITIONS) registerFlowBlock("condition", definition);
