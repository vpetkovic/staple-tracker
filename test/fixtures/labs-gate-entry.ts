/**
 * A CLI or MCP child with the Labs gate fixture registered before staple loads:
 * `tsx labs-gate-entry.ts cli <args…>` or `tsx labs-gate-entry.ts mcp`. Test only; the
 * registration refuses outside a test process.
 */
import { registerLabsGateFixture } from "./labs-gate-fixture.js";

const [target] = process.argv.splice(2, 1);
registerLabsGateFixture();
if (target === "mcp") await import("../../src/mcp.js");
else if (target === "cli") await import("../../src/cli.js");
else throw new Error(`labs-gate-entry: expected cli or mcp, got ${String(target)}`);
