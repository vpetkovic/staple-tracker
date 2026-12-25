/**
 * What the flow editor draws, from the registry alone: the blocks to add and the settings of the
 * one selected. A block registered tomorrow appears here with no change to the editor.
 */
import { defaultFields, fieldValue, isReadable, undescribed, type FieldDescriptor, type FieldOption } from "./fields.js";
import type { RawJson } from "./json-source.js";
import type { Block, ConditionBlock, Fields, FieldValue, ListItem, Position, Stage, UnknownBlock } from "./model.js";
import { allowedOn, blockFields, flowBlock, flowBlocks, mandatoryGates, type BlockCategory } from "./registry.js";
import type { FlowContext } from "./validate.js";

export interface PaletteEntry {
  /** Unique in its category: the kind, or the kind and a preset. */
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** A lucide icon name, for a stage. */
  readonly icon?: string;
  /** A gate every stage that takes it has. */
  readonly mandatory: boolean;
  /** The block it adds, with every setting written out. */
  readonly block: Block;
}

/** The blocks a person can add. For gates and outcomes, name the kind of stage they go on. */
export function paletteEntries(category: BlockCategory, stageKind?: string): PaletteEntry[] {
  return flowBlocks(category).flatMap((definition) => {
    // A flow has its one entry from the flow it was copied from.
    if ("role" in definition && definition.role === "entry") return [];
    if (stageKind !== undefined && (category === "gate" || category === "outcome") && !allowedOn(category, definition.id, stageKind)) return [];
    const defaults = defaultFields(blockFields(category, definition));
    const presets = definition.presets ?? [{ id: "", label: definition.label, fields: {} }];
    return presets.map((preset): PaletteEntry => ({
      id: preset.id === "" ? definition.id : `${definition.id}:${preset.id}`,
      label: preset.label,
      description: definition.description,
      ...("icon" in definition ? { icon: definition.icon } : {}),
      mandatory: "mandatory" in definition && definition.mandatory === true,
      block: { kind: definition.id, fields: { ...defaults, ...preset.fields } },
    }));
  });
}

/** A stage from a palette entry, with the gates its kind cannot be without. */
export function newStage(entry: PaletteEntry, id: string, position: Position): Stage {
  const gates = mandatoryGates(entry.block.kind).map((gate) => ({ kind: gate.id, fields: defaultFields(gate.fields) }));
  return { ...entry.block, id, name: entry.label, position, gates, outcomes: [] };
}

export interface InspectorField {
  readonly field: FieldDescriptor;
  readonly value: FieldValue;
  /**
   * A value this build cannot read, or a setting it does not know: show it, do not edit it. The
   * `field` of an unknown setting is a stand-in with its key for a label, so a problem naming that
   * key has a row.
   */
  readonly readOnly: boolean;
  /** The options of a `select` or `choices`, the suggestions of a `text`. */
  readonly options?: readonly FieldOption[];
  /** Each entry of a `list`, with its settings. */
  readonly items?: readonly { readonly id: string; readonly fields: readonly InspectorField[] }[];
  /** Each block of a `conditions`. */
  readonly conditions?: readonly BlockInspector[];
}

export interface BlockInspector {
  readonly kind: string;
  readonly label: string;
  readonly description: string;
  readonly fields: readonly InspectorField[];
  /** The source of a block this build does not know: shown as it is, never edited. */
  readonly raw?: string;
}

export function inspectBlock(category: BlockCategory, block: Block | UnknownBlock, context?: Partial<FlowContext>): BlockInspector {
  if (block.unknown) {
    return { kind: block.kind, label: block.label, description: "A newer Staple added this block. It is kept as written.", fields: [], raw: block.raw };
  }
  const definition = flowBlock(category, block.kind);
  if (!definition) throw new Error(`flow ${category} "${block.kind}" is not registered`);
  return { kind: block.kind, label: definition.label, description: definition.description, fields: inspectFields(blockFields(category, definition), block.fields, context, block.extra) };
}

/**
 * The settings themselves, then those no descriptor names. `FLOW_FIELDS` with a flow's `fields`
 * and `extra` gives the flow's own.
 */
export function inspectFields(
  descriptors: readonly FieldDescriptor[], fields: Fields, context?: Partial<FlowContext>, extra: Readonly<Record<string, RawJson>> = {},
): InspectorField[] {
  const described = descriptors.map((field): InspectorField => {
    const value = fieldValue(field, fields);
    const readOnly = !isReadable(field, value);
    const options = optionsOf(field, fields, context);
    return {
      field, value, readOnly,
      ...(options ? { options } : {}),
      ...(field.type === "list" && !readOnly
        ? { items: (value as readonly ListItem[]).map((item) => ({ id: item.id, fields: inspectFields(field.fields, item.fields, context, item.extra) })) } : {}),
      ...(field.type === "conditions" && !readOnly
        ? { conditions: (value as readonly ConditionBlock[]).map((condition) => inspectBlock("condition", condition, context)) } : {}),
    };
  });
  const kept = [...undescribed(descriptors, fields).map((key) => [key, fields[key]!] as const), ...Object.entries(extra)];
  return [...described, ...kept.map(([key, value]): InspectorField => ({ field: { key, label: key, type: "text", default: "" }, value, readOnly: true }))];
}

function optionsOf(field: FieldDescriptor, fields: Fields, context: Partial<FlowContext> = {}): readonly FieldOption[] | undefined {
  const options = field.type === "select" || field.type === "choices" ? field.options : field.type === "text" ? field.suggestions : undefined;
  if (typeof options === "string") return (context[options] ?? []).map((value) => ({ value, label: value }));
  return typeof options === "function" ? options(fields) : options;
}
