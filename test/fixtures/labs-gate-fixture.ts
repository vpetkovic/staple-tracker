/**
 * Test-only Labs fixtures for the gate contract (`test/contract-labs-gates.test.ts`): one
 * workspace flag and one computer flag, each gating one MCP tool, one CLI command and one HTTP
 * route. Registered in the test process (for the in-process HTTP server) and, through
 * `labs-gate-entry.ts`, in the CLI and MCP children, so all three surfaces gate the same way.
 */
import "../../src/core/settings-registry.js";
import { registerFeatureGate } from "../../src/core/labs-gates.js";
import { labFlag, registerFeatureFlag, type LabFlagDefinition } from "../../src/core/labs-registry.js";

export const WORKSPACE_GATE = "contractGate";
export const COMPUTER_GATE = "contractComputerGate";

/** What each fixture flag gates on each surface. */
export const GATED = {
  [WORKSPACE_GATE]: { mcp: "get_setting", cli: "settings get", http: "/api/settings" },
  [COMPUTER_GATE]: { mcp: "list_kinds", cli: "kinds ls", http: "/api/analytics/cost-model" },
} as const;

function fixture(over: Partial<LabFlagDefinition> & { id: string }): LabFlagDefinition {
  return {
    scope: "workspace",
    stage: "experimental",
    title: "Contract gate",
    summary: "Exists only while the gate contract runs.",
    whenOn: "The gated tool, command and route answer.",
    whenOff: "They refuse with feature_off; nothing is deleted.",
    surfaces: ["mcp", "cli", "http"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

/** Register both fixture flags and their gates in this process. Idempotent. */
export function registerLabsGateFixture(): void {
  if (labFlag(WORKSPACE_GATE)) return;
  registerFeatureFlag(fixture({ id: WORKSPACE_GATE }));
  registerFeatureFlag(fixture({ id: COMPUTER_GATE, scope: "computer", stage: "beta", title: "Contract computer gate" }));
  for (const [flag, surfaces] of Object.entries(GATED)) {
    registerFeatureGate("mcp", surfaces.mcp, flag);
    registerFeatureGate("cli", surfaces.cli, flag);
    registerFeatureGate("http", surfaces.http, flag);
  }
}
