import { appendFileSync } from "node:fs";
import { SurfaceAutoSync } from "../../src/core/cloud/auto-triggers.js";

// Preloaded only in the isolated MCP child. Observe the trigger before sync consent checks.
SurfaceAutoSync.prototype.postWrite = function (ws) {
  appendFileSync("post-writes", ws + "\n");
};
