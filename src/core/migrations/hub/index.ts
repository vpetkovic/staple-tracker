import type { MigrationTarget } from "../types.js";
import { latestVersion } from "../types.js";
import { CONSOLIDATED_DDL } from "./consolidated.js";
import { migration as m001 } from "./001-initial-schema.js";
import { migration as m002 } from "./002-meta-and-versioning.js";
import { migration as m003 } from "./003-registry-identity.js";
import { migration as m004 } from "./004-cross-link-changes.js";
import { migration as m005 } from "./005-budget-samples.js";
import { migration as m006 } from "./006-attempt-presence.js";
import { migration as m007 } from "./007-presence-role.js";
import { migration as m008 } from "./008-budget-forgotten.js";
import { migration as m009 } from "./009-thread-selections.js";
import { migration as m010 } from "./010-acp-usage.js";
import { migration as m011 } from "./011-usage-requests.js";
import { migration as m012 } from "./012-usage-attribution.js";

/**
 * The hub database — machine-wide registry and cross-workspace links.
 *
 * Append new migrations here in order. Never renumber, never edit a released
 * migration's `up`, and regenerate `consolidated.ts` afterwards
 * (`npx tsx scripts/regen-migration-snapshots.ts`).
 */
export const HUB_TARGET: MigrationTarget = {
  label: "hub database",
  // `workspaces` has existed since version 1; a hub with it and no version row
  // is a pre-A4 hub, which is what every hub on disk today looks like.
  sentinelTable: "workspaces",
  migrations: [m001, m002, m003, m004, m005, m006, m007, m008, m009, m010, m011, m012],
  consolidated: CONSOLIDATED_DDL,
};

export const HUB_LATEST_VERSION = latestVersion(HUB_TARGET);
