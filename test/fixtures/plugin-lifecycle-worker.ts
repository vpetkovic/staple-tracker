/**
 * Child-process worker for plugin install/update/rollback crash-recovery and lock tests
 * (`test/plugin-install.test.ts`, `test/plugin-update.test.ts`).
 *
 * Usage:
 *   plugin-lifecycle-worker.ts install  <home> <source> [kill-step]
 *   plugin-lifecycle-worker.ts update   <home> <plugin-id> [kill-step]
 *   plugin-lifecycle-worker.ts rollback <home> <plugin-id> [kill-step]
 */
import { installPlugin } from "../../src/core/plugins/install.js";
import { rollbackPlugin } from "../../src/core/plugins/rollback.js";
import { updatePlugin } from "../../src/core/plugins/update.js";

const [action, home, target, kill = ""] = process.argv.slice(2);
const onStep = (step: string): void => {
  if (kill && step === kill) process.kill(process.pid, "SIGKILL");
};

if (action === "install") {
  const result = await installPlugin(target!, { home: home!, confirm: () => true, onStep });
  console.log(result.status);
} else if (action === "update") {
  await updatePlugin(target!, { home: home!, confirm: () => true, onStep });
} else if (action === "rollback") {
  await rollbackPlugin(target!, { home: home!, confirm: () => true, onStep });
} else {
  throw new Error(`plugin-lifecycle-worker: unknown action ${String(action)}`);
}
