import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { stapleHome } from "../../config/home.js";
import { tx } from "../db.js";
import { StapleError } from "../types.js";
import { ACCOUNT_REF_PATTERN, PROVIDER_PATTERN } from "./formats.js";
import { proxySourcesStatus } from "./polling/cliproxy-run.js";
import { PROXY_FAMILIES, proxyFamilyOf } from "./polling/cliproxy.js";
import { readBudget } from "./read-budget.js";
import { withAccountDisplay, type PlanAccountDisplay } from "./read-usage.js";

const identity = z.object({
  providerId: z.string().regex(PROVIDER_PATTERN).nullable(),
  accountId: z.string().regex(ACCOUNT_REF_PATTERN),
}).strict();
const mapping = identity.extend({
  costAccountId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/).nullish(),
  billingMode: z.enum(["subscription", "pay_as_you_go", "free", "unclassified"]),
  label: z.string().trim().min(1).max(100).nullish(),
});
type Identity = z.infer<typeof identity>;
export type AccountMapping = z.infer<typeof mapping>;
export type BillingMode = AccountMapping["billingMode"];

export interface UsageAccount extends Identity {
  discoveredKey: string;
  aliases: string[];
  display: PlanAccountDisplay | null;
  costAccountId: string | null;
  billingMode: BillingMode;
  label: string;
  updatedAt: string | null;
}

export function usageHome(db: DatabaseSync): string {
  const file = db.prepare("PRAGMA database_list").get()?.file;
  return typeof file === "string" && file ? dirname(file) : stapleHome();
}

export function discoveredKey(providerId: string | null, accountId: string): string {
  return `${providerId ?? ""}:${accountId}`;
}

/** Only a proxy's explicit duplicateOf can join two sign-ins. Limit readings
 * never identify which account served an individual request. */
export function readUsageAccountsWithMappings(db: DatabaseSync, window?: { from: string; until: string }): UsageAccount[] {
  const home = usageHome(db);
  const sources = proxySourcesStatus(home);
  const budget = readBudget(home);
  const saved = db.prepare(`SELECT provider_id AS providerId, account_id AS accountId, cost_account_id AS costAccountId,
    billing_mode AS billingMode, label, updated_at AS updatedAt FROM analytics_account_mappings ORDER BY updated_at, discovered_key`)
    .all() as unknown as (AccountMapping & { updatedAt: string })[];
  const known = new Map(budget.accounts.map(a => [discoveredKey(a.provider, a.accountRef), a]));
  function add(provider: string | null, accountRef: string) {
    const key = discoveredKey(provider, accountRef);
    if (!known.has(key)) known.set(key, { provider, accountRef, bound: false, limits: [], missing: {} });
  }
  for (const { accounts } of sources) for (const account of accounts) {
    const family = proxyFamilyOf(account.provider);
    if (family) add(PROXY_FAMILIES[family].provider, account.accountRef);
  }
  const discovered = db.prepare(`SELECT provider_id AS provider, account_id AS accountRef FROM usage_requests
    WHERE account_id IS NOT NULL ${window ? "AND observed_at >= ? AND observed_at < ?" : ""}
    UNION SELECT provider, account_ref FROM attempt_presence WHERE account_ref IS NOT NULL`)
    .all(...(window ? [window.from, window.until] : [])) as { provider: string | null; accountRef: string }[];
  for (const row of discovered) add(row.provider, row.accountRef);
  for (const row of saved) add(row.providerId, row.accountId);

  const groups = new Map<string, UsageAccount>();
  const byIdentity = new Map<string, UsageAccount>();
  const { accounts } = withAccountDisplay({ ...budget, accounts: [...known.values()] }, sources);
  const byKey = new Map(accounts.map(a => [discoveredKey(a.provider, a.accountRef), a]));
  const rootOf = (row: (typeof accounts)[number]) => {
    const seen = new Set<string>();
    let at = row;
    while (true) {
      const atKey = discoveredKey(at.provider, at.accountRef);
      if (seen.has(atKey)) break;
      seen.add(atKey);
      const family = at.display?.family;
      const dup = family && PROXY_FAMILIES[family].provider === at.provider ? at.display?.duplicateOf : null;
      if (!dup) break;
      const next = byKey.get(discoveredKey(at.provider, dup));
      if (!next || seen.has(discoveredKey(next.provider, next.accountRef))) break;
      at = next;
    }
    return at;
  };
  for (const row of accounts) {
    const root = rootOf(row);
    const providerId = root.provider;
    const accountId = root.accountRef;
    const key = discoveredKey(providerId, accountId);
    let group = groups.get(key);
    if (!group) {
      group = { providerId, accountId, discoveredKey: key, aliases: [], display: root.display ?? null,
        costAccountId: null, billingMode: "unclassified", label: root.display?.label ?? accountId, updatedAt: null };
      groups.set(key, group);
    }
    if (row.accountRef !== accountId && !group.aliases.includes(row.accountRef)) group.aliases.push(row.accountRef);
    byIdentity.set(discoveredKey(row.provider, row.accountRef), group);
  }
  // If previously separate accounts become duplicates, the latest edit governs both.
  for (const row of saved) {
    const group = byIdentity.get(discoveredKey(row.providerId, row.accountId))!;
    group.billingMode = row.billingMode;
    group.costAccountId = row.costAccountId ?? null;
    group.label = row.label ?? group.display?.label ?? group.accountId;
    group.updatedAt = row.updatedAt;
  }
  return [...groups.values()];
}

function writeMapping(db: DatabaseSync, id: Identity, value?: AccountMapping) {
  const group = readUsageAccountsWithMappings(db).find(a => a.providerId === id.providerId &&
    (a.accountId === id.accountId || a.aliases.includes(id.accountId)));
  const accountId = group?.accountId ?? id.accountId;
  tx(db, () => {
    const remove = db.prepare("DELETE FROM analytics_account_mappings WHERE discovered_key=?");
    for (const ref of [accountId, ...(group?.aliases ?? [])]) remove.run(discoveredKey(id.providerId, ref));
    if (value) db.prepare(`INSERT INTO analytics_account_mappings
      (discovered_key, provider_id, account_id, cost_account_id, billing_mode, label, updated_at) VALUES (?,?,?,?,?,?,?)`)
      .run(discoveredKey(id.providerId, accountId), id.providerId, accountId, value.costAccountId ?? null,
        value.billingMode, value.label ?? null, new Date().toISOString());
  });
}

export function upsertAccountMapping(db: DatabaseSync, input: unknown): void {
  const value = mapping.safeParse(input).data;
  if (!value) throw new StapleError("validation", "Expected a provider and account, billing mode, and optional cost account and label.");
  writeMapping(db, value, value);
}

export function deleteAccountMapping(db: DatabaseSync, input: unknown): void {
  const id = identity.safeParse(input).data;
  if (!id) throw new StapleError("validation", "Expected providerId and accountId.");
  writeMapping(db, id);
}
