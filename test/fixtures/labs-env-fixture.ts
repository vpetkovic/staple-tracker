/**
 * Test-only Labs fixtures for the STAPLE_LABS contract (`test/characterize-env-contract.test.ts`):
 * a workspace, a computer and a graduated experiment, registered in the test process and,
 * through `labs-env-entry.ts`, in its CLI children.
 */
import "../../src/core/settings-registry.js";
import { labFlag, registerFeatureFlag, type LabFlagDefinition } from "../../src/core/labs-registry.js";

export const ENV_WORKSPACE_FLAG = "envContractWs";
export const ENV_COMPUTER_FLAG = "envContractComputer";
export const ENV_GRADUATED_FLAG = "envContractGraduated";

function fixture(over: Partial<LabFlagDefinition> & { id: string }): LabFlagDefinition {
  return {
    scope: "workspace",
    stage: "experimental",
    title: "Env contract",
    summary: "Exists only while the STAPLE_LABS contract runs.",
    whenOn: "Nothing visible.",
    whenOff: "Nothing is deleted.",
    surfaces: ["cli", "mcp"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

/** Register the fixture experiments in this process. Idempotent. */
export function registerLabsEnvFixture(): void {
  if (labFlag(ENV_WORKSPACE_FLAG)) return;
  registerFeatureFlag(fixture({ id: ENV_WORKSPACE_FLAG }));
  registerFeatureFlag(fixture({ id: ENV_COMPUTER_FLAG, scope: "computer" }));
  registerFeatureFlag(fixture({ id: ENV_GRADUATED_FLAG, stage: "graduated", graduatedIn: "0.6.0" }));
}
