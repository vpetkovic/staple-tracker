import { beforeEach } from "vitest";
import { blobs, db } from "./harness.js";

/**
 * Truncate between tests, explicitly.
 *
 * `@cloudflare/vitest-plugin@1.x` has NO `isolatedStorage` option — the key appears in
 * older `vitest-pool-workers` documentation and is silently ignored by this version
 * rather than rejected. Relying on it produced exactly the failure mode you would
 * expect: sequence numbers accumulating across tests, so every test passed alone and
 * the suite failed as a whole.
 *
 * Sequence assignment is the thing this service exists to get right, and it is stateful
 * by definition, so its tests need a genuinely empty log. This is that guarantee,
 * written out rather than assumed.
 */
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM ops"),
    db.prepare("DELETE FROM leases"),
    db.prepare("DELETE FROM backups"),
    db.prepare("DELETE FROM restores"),
    db.prepare("DELETE FROM fold_versions"),
    db.prepare("DELETE FROM fold_current"),
    db.prepare("DELETE FROM fold_current_head"),
    db.prepare("DELETE FROM fold_marks"),
    db.prepare("DELETE FROM join_requests"),
    db.prepare("DELETE FROM members"),
    db.prepare("DELETE FROM device_runtime"),
    db.prepare("DELETE FROM fleet_policy"),
    db.prepare("DELETE FROM devices"),
    db.prepare("DELETE FROM repos"),
  ]);
  while (!(await blobs.deletePrefix("", { maxRounds: 5 }))) {
    // A large fixture can take more than one purge.
  }
});
