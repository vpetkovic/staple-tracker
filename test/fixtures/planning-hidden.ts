/**
 * Planning while it is not set up, for the guards that protect plan records then.
 *
 * Every workspace is set up for planning when it opens (`PlanStore.upgradeRecords`), so a set-up
 * workspace never reads planning off. It still can, structurally: while a sync has delivered the
 * records and not yet the `idea` kind, or where the kind went missing. `hidePlanning` takes the
 * kind away the way such a state leaves it, and `restorePlanning` puts back exactly what it took,
 * so a test can show the guards hold and that nothing about the records changed meanwhile.
 */
import { vi } from "vitest";
import { PlanStore } from "../../src/core/plan-store.js";
import type { WorkspaceStore } from "../../src/core/store.js";
import { settingsMoved } from "../../src/core/cloud/apply.js";

const taken = new WeakMap<WorkspaceStore, Record<string, unknown>>();

export function hidePlanning(store: WorkspaceStore): void {
  const row = store.db.prepare("SELECT * FROM workspace_kinds WHERE id = 'idea'").get() as Record<string, unknown> | undefined;
  if (row === undefined) return;
  taken.set(store, row);
  store.db.prepare("DELETE FROM workspace_kinds WHERE id = 'idea'").run();
  settingsMoved(store.db, true);
}

export function restorePlanning(store: WorkspaceStore): void {
  const row = taken.get(store);
  if (row === undefined) {
    store.plan().upgradeRecords();
    return;
  }
  taken.delete(store);
  const columns = Object.keys(row);
  store.db
    .prepare(`INSERT INTO workspace_kinds (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...(Object.values(row) as never[]));
  settingsMoved(store.db, true);
}

/** The refusal a plan write meets while planning is not set up. */
export const NOT_SET_UP = /Planning is not set up in this workspace yet/;

/**
 * Run `act` as an earlier build would: one that makes none of the plan upgrades a workspace owes
 * on open and sync (`PlanStore.upgradeRecords`), so what it sends is what an older device sent,
 * a legacy draft identifier included.
 */
export async function asEarlierBuild<T>(act: () => Promise<T>): Promise<T> {
  const skip = vi.spyOn(PlanStore.prototype, "upgradeRecords").mockImplementation(() => undefined);
  try {
    return await act();
  } finally {
    skip.mockRestore();
  }
}
