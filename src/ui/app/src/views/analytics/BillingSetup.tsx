import { useState } from "react";
import { fetchBillingAccounts, fetchRoi, type AiSpendEntryValue, type ExpenditureLine, type LocalBillingAccount } from "@/lib/analytics-api";
import type { AuthError } from "@/lib/api";
import { saveBillingAccount, useLiveRead } from "@/lib/use-analytics";
import { costEdits, linkBill } from "./cost-edits";
import { activeProfile, currencySymbol, monthWords } from "./return-model";
import { billingMoney, Evidence, MonthField, Segmented, type CostApi } from "./return-parts";

const selectClass = "focus-ring h-control-md min-h-0 min-w-0 rounded-md border bg-card px-2 text-body";
const choices = [
  { id: "subscription", label: "Subscription" }, { id: "pay_as_you_go", label: "Pay as you go" },
  { id: "free", label: "Free / included" }, { id: "unclassified", label: "Unclassified" },
] as const;

export function BillingSetup({ cost, initialMonth, tz, onAuthError }: {
  cost: CostApi; initialMonth: string; tz: string; onAuthError: (error: AuthError) => void;
}) {
  const [month, setMonth] = useState(initialMonth);
  const entries = activeProfile(cost.model).entries.filter(e => e.from <= month && (!e.to || e.to >= month));
  const accounts = useLiveRead(fetchBillingAccounts, "billing", onAuthError);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const monthly = useLiveRead(() => fetchRoi({ scope: "hub", tz, from: month + "-01", to: month + "-" + last }),
    `${month}|${tz}|${cost.model.scenario.mode}`, onAuthError, { keyed: true });
  const sign = currencySymbol(cost.model.scenario.currency);
  const report = monthly.data?.model.model.scenario.mode === cost.model.scenario.mode ? monthly.data : undefined;
  const bills = entries.filter(e => e.kind === "api");
  return (
    <section className="flex flex-col gap-3" aria-label="AI Accounts">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-reading font-semibold">AI Accounts</h3>
        <MonthField label="Billing month" value={month} onCommit={next => { if (next) setMonth(next); }} />
      </div>
      <p className="text-label text-muted-foreground">Classify sign-ins on this computer. Link each paid account to a plan or API bill below. Sign-ins on the same bill share one charge.</p>
      {accounts.error ? <p role="alert" className="text-label">Local accounts unavailable. You can still enter bills manually.</p>
        : !accounts.data ? <p role="status">Loading accounts…</p>
        : accounts.data.accounts.length === 0 ? <p className="text-body">No accounts discovered. Add plans and bills manually below.</p>
        : <AccountLinks cost={cost} accounts={accounts.data.accounts} entries={entries} />}
      {bills.map(entry => <MonthlyInvoice key={entry.id} cost={cost} entry={entry} month={month}
        line={report?.expenditure.entries.find(line => line.id === entry.id)} />)}
      <p className="text-body" data-ai-monthly>
        AI spend across all workspaces · {monthWords(month)} · <strong>{monthly.error ? "Unavailable" : !report ? "…"
          : report.measured.spendStatus === "unknown" ? "Unknown" : billingMoney(report.expenditure.cashCost, sign)}</strong>
      </p>
    </section>
  );
}

export function AccountLinks({ cost, accounts, entries }: {
  cost: CostApi; accounts: LocalBillingAccount[]; entries: readonly AiSpendEntryValue[];
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function update(account: LocalBillingAccount, mode: LocalBillingAccount["billingMode"], entry?: AiSpendEntryValue) {
    // Reuse the synced identity on a second device. Never use a discovered key or a sign-in as a model id.
    const { costAccountId, edit } = entry
      ? linkBill(cost.model, entry, account.costAccountId)
      : { costAccountId: null, edit: null };
    setSaving(true);
    setError(undefined);
    try {
      // Wait for the cost-model save to succeed before linking locally so a refused edit never leaves an orphaned mapping.
      if (edit) {
        const ok = await cost.apply(edit);
        if (ok === false) return;
      }
      await saveBillingAccount({ ...account, billingMode: mode, costAccountId });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the local account.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <fieldset disabled={saving || cost.save.state === "saving"} className="grid min-w-0 gap-2">
      {accounts.map(account => {
        const kind = account.billingMode === "subscription" ? "subscription" : account.billingMode === "pay_as_you_go" ? "api" : null;
        const available = entries.filter(entry => entry.kind === kind);
        const linked = available.find(entry => account.costAccountId && entry.accountIds?.includes(account.costAccountId));
        return (
          <div key={account.discoveredKey} className="grid min-w-0 gap-2 rounded-lg border p-3 sm:grid-cols-2">
            <div className="min-w-0 break-words text-body font-medium sm:col-span-2">
              {account.label} <span className="font-normal text-muted-foreground">{account.providerId}</span>
              {account.aliases.length > 0 && <Evidence>{account.aliases.length + 1} sign-ins</Evidence>}
            </div>
            <select className={selectClass} aria-label={`Billing for ${account.label}`} value={account.billingMode}
              onChange={e => void update(account, e.target.value as LocalBillingAccount["billingMode"])}>
              {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            </select>
            {kind && <select className={selectClass} aria-label={`Bill for ${account.label}`} value={linked?.id ?? ""}
              onChange={e => void update(account, account.billingMode, available.find(entry => entry.id === e.target.value))}>
              <option value="">{available.length ? "Link a bill…" : kind === "api" ? "Add an API bill below" : "Add a subscription below"}</option>
              {available.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </select>}
          </div>
        );
      })}
      {error && <p role="alert" className="text-label text-destructive">{error}</p>}
    </fieldset>
  );
}

export function MonthlyInvoice({ cost, entry, month, line }: {
  cost: CostApi; entry: AiSpendEntryValue; month: string; line?: ExpenditureLine;
}) {
  const invoice = entry.invoices?.find(i => i.month === month)?.amount;
  const money = (value?: number | null) => value == null ? "—" : billingMoney(value, currencySymbol(cost.model.scenario.currency));
  const automatic = entry.costSource === "automatic";
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3 text-body">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">{entry.label} · Monthly invoice</h4>
        {!!entry.accountIds?.length && <Segmented label={`Cost source for ${entry.label}`} value={entry.costSource ?? "manual"}
          options={[{ id: "automatic", label: "Automatic" }, { id: "manual", label: "Manual" }]}
          onChange={costSource => cost.apply(costEdits.entry(cost.model, entry.id, { costSource }))} />}
      </div>
      <p className="text-label text-muted-foreground">
        {automatic ? "Uses charges captured on this computer. A positive monthly amount below replaces incomplete capture." : "Uses the monthly amount entered below."}
        {" "}An invoice replaces either amount for {monthWords(month)}. Clear it to undo.
      </p>
      <div className="grid grid-cols-2 items-end gap-3 tabular-nums sm:grid-cols-4">
        <div><span className="block text-label text-muted-foreground">Captured charges</span>{money(line?.meteredCharges)}
          {line?.usageBySource.model_priced != null && <div><Evidence>Estimated</Evidence> {money(line.usageBySource.model_priced)}</div>}
        </div>
        <label className="text-label text-muted-foreground">Invoice total
          <input key={`${month}-${invoice}`} type="number" min={0} max={100_000_000} step="any" placeholder="Optional"
            className="focus-ring block h-control-md min-h-0 w-full rounded-md border bg-card px-2 text-body text-foreground"
            defaultValue={invoice ?? ""} onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
            onBlur={({ currentTarget: field }) => {
              if (!field.reportValidity()) field.value = String(invoice ?? "");
              else if (field.value !== String(invoice ?? "")) cost.apply(costEdits.invoice(cost.model, entry, month, field.value === "" ? null : field.valueAsNumber));
            }} />
        </label>
        <div><span className="block text-label text-muted-foreground">Difference</span>{money(line?.invoiceDifference)}</div>
        <div><span className="block text-label text-muted-foreground">Counted in Return</span>{line?.partial ? "Unknown" : money(line?.cashCost)}</div>
      </div>
    </div>
  );
}
