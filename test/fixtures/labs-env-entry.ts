/**
 * A child process for the STAPLE_LABS contract, with its fixture experiments registered before
 * staple loads (`labs-env-fixture.ts`). Test only; the registration refuses outside a test process.
 *
 *   tsx labs-env-entry.ts probe <db>   print this process's STAPLE_LABS and every flag's state in
 *                                      <db> and this computer, after changing STAPLE_LABS in-process
 *   tsx labs-env-entry.ts cli <args…>  run the CLI
 *   tsx labs-env-entry.ts mcp          run the MCP server
 */
import { ENV_COMPUTER_FLAG, ENV_WORKSPACE_FLAG, registerLabsEnvFixture } from "./labs-env-fixture.js";

const [target, ...rest] = process.argv.slice(2);
registerLabsEnvFixture();
if (target === "cli") {
  process.argv.splice(2, 1);
  await import("../../src/cli.js");
} else if (target === "mcp") {
  process.argv.splice(2, 1);
  await import("../../src/mcp.js");
} else if (target === "probe") {
  const { labsEnvironment } = await import("../../src/core/labs-registry.js");
  const { computerFlagReader } = await import("../../src/config/labs.js");
  const { stapleHome } = await import("../../src/config/home.js");
  const { openDb } = await import("../../src/core/db.js");
  const { WorkspaceStore } = await import("../../src/core/store.js");
  // Read once at start: what the variable says from here on changes nothing.
  process.env.STAPLE_LABS = `${ENV_WORKSPACE_FLAG}=off,${ENV_COMPUTER_FLAG}=on`;
  const store = new WorkspaceStore(openDb(rest[0]!), "probe", "PRB");
  const env = labsEnvironment();
  const states = store.labFlagStates({ computer: computerFlagReader(stapleHome()) });
  console.log(JSON.stringify({ raw: env.raw, overrides: Object.fromEntries(env.overrides), ignored: env.ignored, states }));
} else {
  throw new Error(`labs-env-entry: expected probe or cli, got ${String(target)}`);
}
