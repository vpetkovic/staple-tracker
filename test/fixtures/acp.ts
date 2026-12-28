import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { AcpOptions } from "../../src/core/acp.js";
import { removeDir, tempDir } from "./characterize-support.js";

/** A private link like the one the ACP bridge gives its MCP server. */
export function acpEnv(identity: AcpOptions & { harness: string }): NodeJS.ProcessEnv {
  const home = tempDir("identity-bridge");
  onTestFinished(() => removeDir(home));
  const key = "0".repeat(36);
  mkdirSync(join(home, "acp"));
  writeFileSync(join(home, "acp", key), JSON.stringify({ ...identity, sessionRef: "0123456789abcdef" }));
  return { STAPLE_HOME: home, STAPLE_ACP_LINK: key };
}
