/**
 * The gate floor: the gates every stage of a kind has in this workspace, whatever a flow's version
 * says (`flows.floor`, a person's setting). Publishing refuses a version below it (`flows/validate.ts`),
 * and a ticket already on one is held to it all the same (`stage-gates.ts`).
 */
import type { StageBlock } from "./flows/model.js";
import { allowedOn, flowBlock } from "./flows/registry.js";
import { gatesBelow, type GateFloor } from "./flows/validate.js";
import { FLOWS_FLOOR } from "./settings-registry.js";
import type { WorkspaceStore } from "./store.js";
import { StapleError } from "./types.js";

export const gateFloor = (store: WorkspaceStore): GateFloor => store.getSetting(FLOWS_FLOOR) as GateFloor;

/** The gates the workspace holds a stage to that its version does not have. */
export const floorGates = (store: WorkspaceStore, stage: StageBlock): string[] => (stage.unknown ? [] : gatesBelow(stage, gateFloor(store)));

/** Refuse a floor no version could meet. What it already asked for is let be: a newer Staple may have set it. */
export function assertFloor(store: WorkspaceStore, next: GateFloor): void {
  const held = gateFloor(store);
  for (const [kind, gates] of Object.entries(next)) {
    for (const id of gates.filter((each) => !held[kind]?.includes(each))) {
      const [stage, gate] = [flowBlock("stage", kind), flowBlock("gate", id)];
      if (!stage) throw new StapleError("validation", `"${kind}" is not a kind of stage.`, { kind });
      if (!gate) throw new StapleError("validation", `"${id}" is not a gate.`, { gate: id });
      if (!allowedOn("gate", id, kind)) throw new StapleError("validation", `${gate.label} is not a gate a stage of the kind ${stage.label} can have.`, { kind, gate: id });
    }
  }
}
