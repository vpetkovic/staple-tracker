/**
 * What Settings → Flows offers for the `flows.*` settings: the flows one may name, the gates each
 * kind of stage can be held to, and what a new flow starts with. The values themselves are ordinary
 * settings, read and written through `/api/settings`.
 */
import { FLOWLESS_KINDS, flowChoices, type FlowChoice } from "./flow-resolution.js";
import type { FieldDescriptor } from "./flows/fields.js";
import type { ListItem, Stage } from "./flows/model.js";
import { allowedOn, FLOW_FIELDS, flowBlocks, REVIEWER_INDEPENDENCE } from "./flows/registry.js";
import { STAPLE_DEFAULT_FLOW } from "./flows/staple-default.js";
import type { WorkspaceStore } from "./store.js";

export interface GateChoice {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** Every stage of the kind has it already; the floor does not name it. */
  readonly always: boolean;
}

export interface FlowSettingChoices {
  readonly flows: readonly FlowChoice[];
  /** Task types that hold work and follow no flow. */
  readonly flowlessKinds: readonly string[];
  /** The kinds of stage that take a gate, each with the gates it takes. */
  readonly stages: readonly { readonly id: string; readonly label: string; readonly gates: readonly GateChoice[] }[];
  /** The settings `flows.defaultsForNew` takes. `default` is what a copy of Staple's own flow has without it. */
  readonly newFlow: readonly FieldDescriptor[];
  /** Who last changed each setting on this device, and when; a setting whose change came by sync has none. */
  readonly changes: Readonly<Record<string, { readonly by: string | null; readonly at: string }>>;
}

export function flowSettingChoices(store: WorkspaceStore): FlowSettingChoices {
  return {
    flows: flowChoices(store),
    flowlessKinds: FLOWLESS_KINDS,
    stages: flowBlocks("stage").map(({ id, label }) => ({
      id, label,
      gates: flowBlocks("gate").filter((gate) => allowedOn("gate", gate.id, id))
        .map((gate) => ({ id: gate.id, label: gate.label, description: gate.description, always: gate.mandatory === true })),
    })).filter(({ gates }) => gates.length > 0),
    newFlow: [...FLOW_FIELDS, REVIEWER_INDEPENDENCE].map((field) => ({ ...field, default: inStaplesFlow(field) }) as FieldDescriptor),
    changes: Object.fromEntries(store.settingChanges("flows.")),
  };
}

function inStaplesFlow({ key, default: fallback }: FieldDescriptor): unknown {
  const reviewers = (STAPLE_DEFAULT_FLOW.stages as readonly Stage[]).flatMap(({ fields }) => (fields.reviewers ?? []) as readonly ListItem[]);
  return STAPLE_DEFAULT_FLOW.fields[key] ?? reviewers[0]?.fields[key] ?? fallback;
}
