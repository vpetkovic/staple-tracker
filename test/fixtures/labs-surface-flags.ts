/**
 * Fixture experiments for the Labs surfaces suite (`test/labs-surfaces.test.ts`), registered at
 * import. Registration is process-local, so the same module is the suite's fixture and the
 * `--import` preload of the real CLI and MCP children it drives.
 */
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { labFlag, registerFeatureFlag, type LabFlagDefinition } from "../../src/core/labs-registry.js";

function flag(over: Partial<LabFlagDefinition> & { id: string; title: string }): LabFlagDefinition {
  return {
    scope: "workspace",
    stage: "experimental",
    summary: "Exists only while this suite runs.",
    whenOn: "The fixture surface shows.",
    whenOff: "The fixture surface hides; nothing it made is deleted.",
    surfaces: ["ui", "cli"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

/** Computer scope, applies at the next start. */
export const RESTART_FLAG = "surfaceRestart";
/** Computer scope, needs RESTART_FLAG. */
export const COMPUTER_DEPENDENT = "surfaceComputerNeeds";
/** Workspace scope. */
export const FLOWS_FLAG = "surfaceFlows";
/** Workspace scope, Beta, needs FLOWS_FLAG. */
export const ESCALATE_FLAG = "surfaceEscalate";
/** Workspace scope, applies at the next start. */
export const WS_RESTART_FLAG = "surfaceWsRestart";
/** Graduated: listed under no longer experiments, never switchable. */
export const GRADUATED_FLAG = "surfaceGraduated";

const TSX_LOADER = new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url);
const PREBUILT = process.env.STAPLE_TEST_PRELOAD_LABS_SURFACE;

/** `NODE_OPTIONS` for a child that must know these flags. */
export const REGISTER_SURFACE_FLAGS_NODE_OPTIONS =
  PREBUILT && existsSync(PREBUILT)
    ? `--import ${pathToFileURL(PREBUILT).href}`
    : `--import ${TSX_LOADER.href} --import ${import.meta.url}`;

if (!labFlag(RESTART_FLAG)) {
  registerFeatureFlag(flag({ id: RESTART_FLAG, title: "Fixture restart", scope: "computer", takesEffect: "next-start", ideaRef: "I-APP-12" }));
  registerFeatureFlag(flag({ id: COMPUTER_DEPENDENT, title: "Fixture computer dependent", scope: "computer", requires: [RESTART_FLAG] }));
  registerFeatureFlag(flag({ id: FLOWS_FLAG, title: "Fixture flows", docsUrl: "https://example.com/flows" }));
  registerFeatureFlag(flag({ id: ESCALATE_FLAG, title: "Fixture escalate", stage: "beta", requires: [FLOWS_FLAG] }));
  registerFeatureFlag(flag({ id: WS_RESTART_FLAG, title: "Fixture workspace restart", takesEffect: "next-start" }));
  registerFeatureFlag(flag({ id: GRADUATED_FLAG, title: "Fixture graduated", stage: "graduated", graduatedIn: "0.6.0" }));
}
