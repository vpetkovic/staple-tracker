/**
 * The typed descriptors a block's settings are drawn, defaulted and checked from. A new shape of
 * setting is a new arm here; a new setting is an entry on its block in `registry.ts`.
 */
import type { Fields, FieldValue } from "./model.js";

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

/** Every setting with its default filled in, for reading. Never written back. */
export function filledFields(descriptors: readonly FieldDescriptor[], fields: Fields): Fields {
  return Object.fromEntries(descriptors.map((descriptor) => [descriptor.key, fieldValue(descriptor, fields)]));
}
