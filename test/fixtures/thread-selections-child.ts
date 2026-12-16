/**
 * One server process reading or writing conversation selections, so a test can prove what a
 * restart restores and what concurrent processes agree on (`test/thread-selections.test.ts`).
 *
 * Usage:
 *   thread-selections-child.ts read <home> <workspace> <user> <host> <binding>
 *   thread-selections-child.ts add  <home> <workspace> <user> <host> <binding> <item-id>...
 * Prints one line of JSON: the bound selection's key and its item ids. With
 * `STAPLE_THREADS_START_AT=<epoch ms>`, it opens the hub and then waits for that moment, so several
 * processes reach the same write together.
 */
import { ThreadSelections, threadScope } from "../../src/core/thread-selections.js";

const [mode, home, workspace, localUser, host, binding, ...itemIds] = process.argv.slice(2);
if (!mode || !home || !workspace || !localUser || !host || !binding) {
  console.error("usage: thread-selections-child.ts read|add <home> <workspace> <user> <host> <binding> [item-id...]");
  process.exit(64);
}

const selections = ThreadSelections.openAt(home, threadScope(workspace, { localUser, host }));
const startAt = Number(process.env.STAPLE_THREADS_START_AT ?? 0);
if (startAt > Date.now()) await new Promise((resolve) => setTimeout(resolve, startAt - Date.now()));
try {
  const key = mode === "read" ? selections.findByBinding(binding)?.key : selections.bind(binding).collection.key;
  if (!key) throw new Error("no selection is bound to that identity");
  for (const id of mode === "add" ? itemIds : []) selections.add(key, { kind: "issue", id }, "claimed");
  console.log(JSON.stringify({ key, items: selections.items(key).items.map((item) => item.id) }));
} finally {
  selections.close();
}
