/**
 * Whether a flow can be published. Pure: the same flow and context give the same problems, in the
 * order a person reads the diagram. A draft is saved with problems; publishing refuses them.
 */
import { conditionTest, someTicketTakes, type PathTests } from "./conditions.js";
import { fieldValue, filledFields, hasFieldType, undescribed, type FieldDescriptor } from "./fields.js";
import type { Block, ConditionBlock, Fields, FieldValue, Flow, ListItem, OutcomeBlock, Stage, StageBlock, UnknownBlock } from "./model.js";
import {
  allowedOn, BLOCK_ID_PATTERN, blockFields, flowBlock, FLOW_FIELDS, mandatoryGates, RESERVED_OUTCOME_NAMES, TAKEN_WHEN,
  type BlockCategory, type FieldProblem, type StageDefinition,
} from "./registry.js";
import { STAPLE_DEFAULT_FLOW } from "./staple-default.js";
import { serializeFlow } from "./stored-form.js";

export interface FlowContext {
  /** The workspace has a status in the review category, which a person stage puts its ticket in. */
  readonly hasReviewCategoryStatus: boolean;
  /** Its task types. Absent: a flow may name any. */
  readonly kinds?: readonly string[];
  /** The gates a stage of each kind has to have in this workspace (`flows.floor`), beside the mandatory ones. */
  readonly floor?: GateFloor;
  /** Labels to suggest. A flow may name a label no ticket has yet. */
  readonly labels?: readonly string[];
}

/** Gate ids by stage kind. */
export type GateFloor = Readonly<Record<string, readonly string[]>>;

/** What the floor asks of a kind of stage. A kind is a word somebody wrote, so only the floor's own members count. */
export const floorOf = (floor: GateFloor, kind: string): readonly string[] => (Object.hasOwn(floor, kind) ? floor[kind]! : []);

/** The gates a stage has to have and does not: the mandatory ones and the floor's. */
export function gatesBelow(stage: StageBlock, floor: GateFloor = {}): string[] {
  const required = [...mandatoryGates(stage.kind).map((gate) => gate.id), ...floorOf(floor, stage.kind)];
  return [...new Set(required)].filter((id) => !stage.gates.some((own) => own.kind === id));
}

export interface FlowProblem {
  /** The stage's id. */
  readonly stage?: string;
  /** The outcome's place in the stage's `outcomes`. */
  readonly outcome?: number;
  /** A setting's key, or a path into one such as `reviewers.0.name`. */
  readonly field?: string;
  readonly message: string;
}

const ID_HINT = "An id is lowercase letters, digits, - and _, starting with a letter.";

/** What the agent records to take this path. */
export function outcomeName(outcome: OutcomeBlock): string {
  const name = outcome.unknown ? "" : outcome.fields.name;
  return typeof name === "string" && name.trim() !== "" ? name : outcome.kind;
}

/** How a path is drawn. One to a cancelled end leaves the flow, whatever it is called. */
export function outcomeLine(outcome: OutcomeBlock, target: StageBlock | undefined): "forward" | "back" | "exit" {
  if (target && stageRole(target) === "exit" && !target.unknown && target.fields.resolution === "cancelled") return "exit";
  return (outcome.unknown ? undefined : flowBlock("outcome", outcome.kind)?.line) ?? "forward";
}

export function validateFlow(flow: Flow, context: FlowContext): FlowProblem[] {
  if (flow.raw !== undefined) return [{ message: "A newer Staple wrote this flow. It is kept as written and cannot be edited here." }];
  const problems: FlowProblem[] = [];
  if (flow.name.trim() === "") problems.push({ field: "name", message: "A flow needs a name." });
  if (flow.executes && serializeFlow(flow) !== serializeFlow(STAPLE_DEFAULT_FLOW)) {
    problems.push({ field: "executes", message: "Only Staple's default flow describes work without a flow. Leave it out of a copy." });
  }
  problems.push(...unknownSettings(flow.extra), ...fieldProblems(FLOW_FIELDS, flow.fields, context), ...roundCapProblems(flow));
  flow.stages.forEach((stage, index) => {
    if (flow.stages.findIndex((other) => other.id === stage.id) !== index) problems.push({ stage: stage.id, field: "id", message: `Two stages have the id ${stage.id}.` });
    problems.push(...stageProblems(stage, flow, context).map((problem) => ({ stage: stage.id, ...problem })));
  });
  return [...problems, ...pathProblems(flow)];
}

// ----------------------------------------------------------------------- blocks

const blockLabel = (block: Block | UnknownBlock) => (block.unknown ? block.label : block.kind);
const unknownBlock = (label: string) => `${label} uses a block this Staple does not know. It is kept as written and cannot be edited here.`;

const unknownSettings = (settings: Readonly<Record<string, unknown>> = {}, path = "") => unknownKeys(Object.keys(settings), path);

function unknownKeys(keys: readonly string[], path: string): FieldProblem[] {
  return keys.map((key) => ({
    field: path + key, message: `This Staple does not know the setting ${key}. It is kept as written and cannot be edited here.`,
  }));
}

function stageProblems(stage: StageBlock, flow: Flow, context: FlowContext): Omit<FlowProblem, "stage">[] {
  const problems: Omit<FlowProblem, "stage">[] = [];
  if (!BLOCK_ID_PATTERN.test(stage.id)) problems.push({ field: "id", message: ID_HINT });

  const definition = stage.unknown ? undefined : flowBlock("stage", stage.kind);
  if (stage.unknown || !definition) {
    problems.push({ field: "kind", message: unknownBlock(stage.name) });
  } else {
    if (stage.position && !(Number.isFinite(stage.position.x) && Number.isFinite(stage.position.y))) {
      problems.push({ field: "position", message: "A stage's place on the diagram is two numbers." });
    }
    if (stage.name.trim() === "") problems.push({ field: "name", message: "A stage needs a name." });
    if (definition.statusCategory === "review" && !context.hasReviewCategoryStatus) {
      problems.push({ field: "kind", message: `${stage.name} needs a status in the Review category, and this workspace has none.` });
    }
    if (definition.role === "entry" && flow.stages.find((other) => stageRole(other) === "entry") !== stage) {
      problems.push({ field: "kind", message: "A flow starts in one place." });
    }
    problems.push(...unknownSettings(stage.extra), ...blockProblems("stage", stage, context), ...gateProblems(stage, definition, context));
  }

  stage.outcomes.forEach((outcome, index) => {
    const found = [...targetProblems(stage, outcome, flow), ...(stage.unknown || !definition ? [] : outcomeProblems(stage, outcome, index, context))];
    problems.push(...found.map((problem) => ({ outcome: index, ...problem })));
  });
  return problems;
}

function gateProblems(stage: Stage, definition: StageDefinition, context: FlowContext): FieldProblem[] {
  return [
    ...gatesBelow(stage, context.floor).map((id) => {
      const gate = flowBlock("gate", id);
      return { field: "gates", message: gate?.mandatory ? `${gate.label} cannot be removed from ${stage.name}.` : `${stage.name} needs the gate ${gate?.label ?? id}, which this workspace asks of every ${definition.label} stage.` };
    }),
    ...stage.gates.flatMap((gate, index): FieldProblem[] => {
      const field = `gates.${index}`;
      const known = gate.unknown ? undefined : flowBlock("gate", gate.kind);
      if (gate.unknown || !known) return [{ field, message: unknownBlock(`The gate ${blockLabel(gate)}`) }];
      if (!allowedOn("gate", gate.kind, stage.kind)) return [{ field, message: `${known.label} is not a gate a stage of the kind ${definition.label} can have.` }];
      if (stage.gates.findIndex((other) => other.kind === gate.kind) !== index) return [{ field, message: `${stage.name} has the gate ${known.label} twice.` }];
      return [...unknownSettings(gate.extra, `${field}.`), ...blockProblems("gate", gate, context, `${field}.`)];
    }),
  ];
}

/** Opens a sentence about a path: "Changes from Review". */
function pathFrom(stage: StageBlock, outcome: OutcomeBlock): string {
  const name = outcomeName(outcome);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} from ${stage.name}`;
}

function targetProblems(stage: StageBlock, outcome: OutcomeBlock, flow: Flow): FieldProblem[] {
  const from = pathFrom(stage, outcome);
  if (outcome.to === null) return [{ field: "to", message: `${from} has no target. Drag it to a stage, or choose one.` }];
  const target = flow.stages.find((other) => other.id === outcome.to);
  if (!target) return [{ field: "to", message: `${from} goes to ${outcome.to}, which is not a stage of this flow.` }];
  if (stageRole(target) === "entry") return [{ field: "to", message: `${from} goes to ${target.name}, which only a claim enters.` }];
  return stageRole(stage) === "entry" && stageRole(target) === "exit" ? [{ field: "to", message: `${from} goes to ${target.name}, so a ticket would be finished before anyone worked it. Send it to a stage with work.` }] : [];
}

function outcomeProblems(stage: Stage, outcome: OutcomeBlock, index: number, context: FlowContext): FieldProblem[] {
  const definition = outcome.unknown ? undefined : flowBlock("outcome", outcome.kind);
  if (outcome.unknown || !definition) return [{ field: "kind", message: unknownBlock(`The outcome ${blockLabel(outcome)}`) }];
  const problems: FieldProblem[] = [];
  if (!allowedOn("outcome", outcome.kind, stage.kind)) problems.push({ field: "kind", message: `${definition.label} is not an outcome ${stage.name} can have.` });
  const name = outcomeName(outcome);
  if (RESERVED_OUTCOME_NAMES.includes(name)) problems.push({ field: "name", message: `${name} is a word the command line uses. Give the outcome another name.` });
  else if (name !== outcome.kind && flowBlock("outcome", name)) problems.push({ field: "name", message: `${name} is another kind of outcome. Choose that kind, or another name.` });
  problems.push(...unknownSettings(outcome.extra), ...blockProblems("outcome", outcome, context));

  const named = (outcomes: readonly OutcomeBlock[]) => outcomes.filter((other) => outcomeName(other) === name).map(pathTests);
  const earlier = named(stage.outcomes.slice(0, index));
  const own = pathTests(outcome);
  if (someTicketTakes(own, [], context.kinds) && !someTicketTakes(own, earlier, context.kinds)) {
    problems.push({
      field: "when",
      message: !own.length && earlier.some((tests) => !tests.length)
        ? `Two ${name} outcomes leave ${stage.name} and no condition separates them.`
        : `${pathFrom(stage, outcome)} never takes this path: the earlier ones take every ticket it would.`,
    });
  }
  // Even conditions that cover everything today: a version never changes, and the workspace's task types do.
  if (!named(stage.outcomes.slice(index + 1)).length && [...earlier, own].every((tests) => tests.length)) {
    problems.push({ field: "when", message: `${pathFrom(stage, outcome)} goes nowhere for a ticket that meets none of its conditions. Leave the last path without any.` });
  }
  return problems;
}

/** The outcome's conditions as tests; one that cannot be judged when they cannot be read. */
export function pathTests(outcome: OutcomeBlock): PathTests {
  const when = outcome.unknown ? null : fieldValue(TAKEN_WHEN, outcome.fields);
  return hasFieldType(TAKEN_WHEN, when) ? (when as readonly ConditionBlock[]).map(conditionTest) : [null];
}

/** At the cap a ticket takes its stage's escalate path, or waits on the flow's escalation owner. It needs one of them. */
function roundCapProblems(flow: Flow): FieldProblem[] {
  const owner = flow.fields.escalationOwner ?? "";
  if (flow.executes || typeof owner !== "string" || owner.trim() !== "") return [];
  const stranded = flow.stages.filter((stage) =>
    stage.outcomes.some((outcome) => !outcome.unknown && (outcome.fields.countsRound ?? flowBlock("outcome", outcome.kind)?.countsRound) === true)
    && !stage.outcomes.some((outcome) => outcome.kind === "escalate"));
  return stranded.length ? [{
    field: "escalationOwner",
    message: `A ticket can reach the round cap at ${stranded.map((stage) => stage.name).join(", ")} with nobody to wait on. Name someone, or give the stage an escalate path.`,
  }] : [];
}

// ----------------------------------------------------------------------- settings

/** Problems of a known block's own settings. */
function blockProblems(category: BlockCategory, block: { kind: string; fields: Fields }, context: FlowContext, path = ""): FieldProblem[] {
  const definition = flowBlock(category, block.kind)!;
  const descriptors = blockFields(category, definition);
  const problems = fieldProblems(descriptors, block.fields, context, path);
  // Settings are judged together once each of them holds up alone.
  if (problems.length || !definition.problems) return problems;
  return definition.problems(filledFields(descriptors, block.fields)).map((problem) => ({ ...problem, field: path + problem.field }));
}

function fieldProblems(descriptors: readonly FieldDescriptor[], fields: Fields, context: FlowContext, path = ""): FieldProblem[] {
  const filled = filledFields(descriptors, fields);
  return [
    ...descriptors.flatMap((descriptor) => valueProblems(descriptor, filled[descriptor.key]!, context, path + descriptor.key)),
    ...unknownKeys(undescribed(descriptors, fields), path),
  ];
}

function valueProblems(descriptor: FieldDescriptor, value: FieldValue, context: FlowContext, field: string): FieldProblem[] {
  const problem = (message: string): FieldProblem[] => [{ field, message }];
  if (!hasFieldType(descriptor, value)) return problem(`${descriptor.label} holds a value this Staple does not know. It is kept as written.`);
  const empty = typeof value === "string" ? value.trim() === "" : Array.isArray(value) && value.length === 0;
  if (descriptor.required && empty) return problem(descriptor.type === "list" ? `Add at least one ${descriptor.itemLabel}.` : `${descriptor.label} is required.`);

  switch (descriptor.type) {
    case "text":
      return value === "" || !descriptor.pattern || descriptor.pattern.test.test(value as string) ? [] : problem(`${descriptor.label} is ${descriptor.pattern.hint}.`);
    case "integer": {
      const number = value as number;
      return Number.isInteger(number) && number >= descriptor.min && number <= descriptor.max
        ? [] : problem(`${descriptor.label} is a whole number from ${descriptor.min} to ${descriptor.max}.`);
    }
    case "toggle":
      return [];
    case "select":
      return descriptor.options.some((option) => option.value === value) ? [] : problem(`${descriptor.label} is not one this Staple knows: ${String(value)}.`);
    case "choices": {
      const allowed = typeof descriptor.options === "string" ? context[descriptor.options] : descriptor.options.map((option) => option.value);
      const wrong = (value as readonly string[]).filter((choice) => allowed && !allowed.includes(choice));
      return wrong.length ? problem(`${descriptor.label} has no ${wrong.join(", ")} in this workspace.`) : [];
    }
    case "conditions":
      return [
        ...(value as readonly ConditionBlock[]).flatMap((condition, index) =>
          condition.unknown || !flowBlock("condition", condition.kind)
            ? [{ field: `${field}.${index}`, message: unknownBlock(`The condition ${blockLabel(condition)}`) }]
            : [...unknownSettings(condition.extra, `${field}.${index}.`), ...blockProblems("condition", condition, context, `${field}.${index}.`)]),
        ...(someTicketTakes((value as readonly ConditionBlock[]).map(conditionTest), [], context.kinds) ? [] : problem("No ticket meets all of these conditions.")),
      ];
    case "list": {
      const items = value as readonly ListItem[];
      return items.flatMap((item, index) => {
        const at = `${field}.${index}.`;
        return [
          ...(BLOCK_ID_PATTERN.test(item.id) ? [] : [{ field: `${at}id`, message: ID_HINT }]),
          ...(items.findIndex((other) => other.id === item.id) === index ? [] : [{ field: `${at}id`, message: `Two entries have the id ${item.id}.` }]),
          ...unknownSettings(item.extra, at),
          ...fieldProblems(descriptor.fields, item.fields, context, at),
        ];
      });
    }
  }
}

// ------------------------------------------------------------------------- paths

export function stageRole(stage: StageBlock): StageDefinition["role"] {
  return stage.unknown ? undefined : flowBlock("stage", stage.kind)?.role;
}

/** Whether a ticket can get everywhere, and out again. */
function pathProblems(flow: Flow): FlowProblem[] {
  const problems: FlowProblem[] = [];
  const entry = flow.stages.find((stage) => stageRole(stage) === "entry");
  const hasExit = flow.stages.some((stage) => stageRole(stage) === "exit");
  if (!entry) problems.push({ message: "This flow has no start." });
  if (!hasExit) problems.push({ message: "This flow has no end." });

  const reached = entry ? spread(flow, [entry], (from, to) => from.outcomes.some((outcome) => outcome.to === to.id)) : new Set(flow.stages);
  for (const stage of flow.stages) if (!reached.has(stage)) problems.push({ stage: stage.id, message: `Nothing leads to ${stage.name}.` });

  if (hasExit) {
    // A path not drawn yet is reported as that, and might lead out: so might one this build cannot read.
    const ids = new Set(flow.stages.map((stage) => stage.id));
    const mayLeave = flow.stages.filter((stage) => stage.unknown || stageRole(stage) === "exit" || stage.outcomes.some((outcome) => outcome.to === null || !ids.has(outcome.to)));
    const leaves = spread(flow, mayLeave, (to, from) => from.outcomes.some((outcome) => outcome.to === to.id));
    for (const stage of reached) if (!leaves.has(stage)) problems.push({ stage: stage.id, message: `Nothing leads from ${stage.name} to an end.` });
  }
  return problems;
}

/** Every stage met by following `next` from the first ones. */
function spread(flow: Flow, first: readonly StageBlock[], next: (from: StageBlock, to: StageBlock) => boolean): Set<StageBlock> {
  const met = new Set(first);
  for (const from of met) for (const to of flow.stages) if (next(from, to)) met.add(to);
  return met;
}
