/**
 * Fixture experiments for the person-only suite, registered at import. Registration is
 * process-local, so the same module is the suite's fixture and the `--import` preload of the
 * real CLI and MCP children it drives (as `verification-setting.ts` is for a setting).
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
    surfaces: ["ui"],
    takesEffect: "immediately",
    requires: [],
    schemaImpact: "none",
    since: "0.5.0",
    ...over,
  };
}

export const PERSON_FLAG = "personFlag";
export const BASE_FLAG = "personBase";
export const DEPENDENT_FLAG = "personDependent";
export const GRADUATED_BASE_FLAG = "personGraduatedBase";
export const ON_GRADUATED_FLAG = "personOnGraduated";
export const ROOT_FLAG = "personRoot";
export const MIDDLE_FLAG = "personMiddle";
export const TOP_FLAG = "personTop";

const TSX_LOADER = new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url);
const PREBUILT = process.env.STAPLE_TEST_PRELOAD_LABS_PERSON;

/** `NODE_OPTIONS` for a child that must know these flags. */
export const REGISTER_LAB_FLAGS_NODE_OPTIONS =
  PREBUILT && existsSync(PREBUILT)
    ? `--import ${pathToFileURL(PREBUILT).href}`
    : `--import ${TSX_LOADER.href} --import ${import.meta.url}`;

if (!labFlag(PERSON_FLAG)) {
  registerFeatureFlag(flag({ id: PERSON_FLAG, title: "Fixture experiment" }));
  registerFeatureFlag(flag({ id: BASE_FLAG, title: "Fixture base" }));
  registerFeatureFlag(flag({ id: DEPENDENT_FLAG, title: "Fixture dependent", requires: [BASE_FLAG] }));
  registerFeatureFlag(flag({ id: GRADUATED_BASE_FLAG, title: "Fixture graduated base", stage: "graduated", graduatedIn: "0.6.0" }));
  registerFeatureFlag(flag({ id: ON_GRADUATED_FLAG, title: "Fixture on graduated", requires: [GRADUATED_BASE_FLAG] }));
  registerFeatureFlag(flag({ id: ROOT_FLAG, title: "Fixture root" }));
  registerFeatureFlag(flag({ id: MIDDLE_FLAG, title: "Fixture middle", requires: [ROOT_FLAG] }));
  registerFeatureFlag(flag({ id: TOP_FLAG, title: "Fixture top", requires: [MIDDLE_FLAG] }));
}
