/**
 * The typed descriptors a block's settings are drawn, defaulted and checked from. A new shape of
 * setting is a new arm here; a new setting is an entry on its block in `registry.ts`.
 */
import type { Fields, FieldValue, ListItem } from "./model.js";

export interface FieldOption {
  readonly value: string;
  readonly label: string;
}

/** Options that come from the workspace rather than the block. */
export type OptionSource = "kinds" | "labels";

interface FieldBase {
  readonly key: string;
  readonly label: string;
  readonly help?: string;
  /** An empty value is a problem. */
  readonly required?: true;
}

export type FieldDescriptor = FieldBase &
  (
    | {
        readonly type: "text";
        readonly default: string;
        readonly multiline?: true;
        readonly pattern?: { readonly test: RegExp; readonly hint: string };
        /** Offered, never enforced. May depend on the block's other settings. */
        readonly suggestions?: OptionSource | ((fields: Fields) => readonly FieldOption[]);
      }
    | { readonly type: "integer"; readonly default: number; readonly min: number; readonly max: number }
    | { readonly type: "toggle"; readonly default: boolean }
    | { readonly type: "select"; readonly default: string; readonly options: readonly FieldOption[] }
    /** Any number of options. */
    | { readonly type: "choices"; readonly default: readonly string[]; readonly options: OptionSource | readonly FieldOption[] }
    /** Condition blocks, all of which must hold. */
    | { readonly type: "conditions"; readonly default: readonly [] }
    /** Entries with settings of their own, each with an id. */
    | { readonly type: "list"; readonly default: readonly []; readonly itemLabel: string; readonly fields: readonly FieldDescriptor[] }
  );

/**
 * A setting's value, or its default when the block does not store it. New blocks store every
 * setting, so only a setting added to a block after a flow was written is ever absent: its
 * default must mean what that flow did before the setting existed.
 */
export function fieldValue(descriptor: FieldDescriptor, fields: Fields): FieldValue {
  return Object.hasOwn(fields, descriptor.key) ? fields[descriptor.key]! : descriptor.default;
}

export function defaultFields(descriptors: readonly FieldDescriptor[]): Fields {
  return Object.fromEntries(descriptors.map((descriptor) => [descriptor.key, descriptor.default]));
}

/** Whether the value is of the descriptor's type. False for source kept as `RawJson`. */
export function hasFieldType(descriptor: FieldDescriptor, value: unknown): boolean {
  switch (descriptor.type) {
    case "text":
    case "select":
      return typeof value === "string";
    case "integer":
      return typeof value === "number";
    case "toggle":
      return typeof value === "boolean";
    case "choices":
      return Array.isArray(value) && value.every((item) => typeof item === "string");
    case "conditions":
      return Array.isArray(value) && value.every((item) => typeof item?.kind === "string" && (item.unknown === true || isRecord(item.fields)));
    case "list":
      return Array.isArray(value) && value.every((item) => typeof item?.id === "string" && isRecord(item.fields));
  }
}

const isRecord = (value: unknown) => typeof value === "object" && value !== null;

/** Whether this build can say what the value means. An option it does not list may be a newer Staple's. */
export function isReadable(descriptor: FieldDescriptor, value: unknown): boolean {
  if (!hasFieldType(descriptor, value)) return false;
  if (descriptor.type === "integer") return Number.isSafeInteger(value);
  const options = descriptor.type === "select" || descriptor.type === "choices" ? descriptor.options : "any";
  return typeof options === "string" || [value].flat().every((choice) => options.some((option) => option.value === choice));
}

/** The settings no descriptor names: a newer Staple's, kept as written. */
export function undescribed(descriptors: readonly FieldDescriptor[], fields: Fields): string[] {
  return Object.keys(fields).filter((key) => !descriptors.some((descriptor) => descriptor.key === key));
}

/** Every setting with its default filled in, for reading. Never written back. */
export function filledFields(descriptors: readonly FieldDescriptor[], fields: Fields): Fields {
  return Object.fromEntries(descriptors.map((descriptor) => [descriptor.key, fieldValue(descriptor, fields)]));
}

/**
 * Whether this build can say what every setting means, each entry of a list included. A condition it
 * cannot judge is not one of them: whoever asks it decides (`conditionTest`).
 */
export function isLegible(descriptors: readonly FieldDescriptor[], fields: Fields): boolean {
  return undescribed(descriptors, fields).length === 0 && descriptors.every((descriptor) => {
    const value = fieldValue(descriptor, fields);
    return isReadable(descriptor, value) && (descriptor.type !== "list"
      || (value as readonly ListItem[]).every((item) => Object.keys(item.extra ?? {}).length === 0 && isLegible(descriptor.fields, item.fields)));
  });
}
