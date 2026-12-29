import { formatMultiple } from "@/components/analytics/format";
import type { ExpenditureLine, SpendEvidence } from "@/lib/analytics-api";
import { monthWords, type ReturnView } from "./return-model";
import { billingMoney, Evidence } from "./return-parts";

const labels: Record<SpendEvidence, string> = {
  invoice: "Invoice", manual: "Manual", reported: "Reported", estimated: "Estimated", assumed: "Assumed",
};
const timing: Record<ExpenditureLine["allocationMethod"], string> = {
  calendar_days: "Calendar days", daily_spend: "Captured daily spend", full_month: "Full month", captured: "Captured charges",
};
const split: Record<ExpenditureLine["workspaceMethod"], string> = {
  requests: "Request attribution", usage: "Priced usage", tickets: "Completed tickets",
  agent_hours: "Agent hours", unallocated: "Unallocated",
};

export function ExpenditureDetails({ view }: { view: ReturnView }) {
  const spend = view.expenditure;
  const { coverage } = spend;
  const estimatedSubscription = spend.entries.some(line => line.kind === "subscription" && line.usageBySource.model_priced != null);
  const money = (value: number) => billingMoney(value, view.sign);
  return (
    <>
      {spend.apiEquivalentValue !== null && (
        <section className="space-y-2 rounded-lg border bg-card p-4" aria-label="Subscription Performance">
          <h3 className="text-label font-medium text-muted-foreground">
            Subscription Performance {estimatedSubscription && <Evidence>Estimated</Evidence>} <Evidence>This computer</Evidence>
          </h3>
          <p className="text-reading font-semibold tabular-nums">
            {spend.leverage !== null && formatMultiple(spend.leverage)} API-equivalent usage
          </p>
          <p className="text-body">{money(spend.subscriptionFees)} in subscriptions covered an estimated {money(spend.apiEquivalentValue)} at API prices.
            {" "}Difference against API prices <strong>{money(spend.differenceAgainstList!)}</strong>.</p>
          <p className="text-label text-muted-foreground">Only priced subscription usage counts here. This comparison adds nothing to hiring value or cash expenditure.</p>
          {spend.subscriptions.length > 1 && spend.subscriptions.map(sub =>
            <p key={sub.id} className="flex flex-wrap justify-between gap-2 text-body">
              <span>{sub.label}</span><span className="tabular-nums">{sub.leverage === null ? "No comparison" : `${formatMultiple(sub.leverage)} · ${money(sub.differenceAgainstList!)}`}</span>
            </p>)}
        </section>
      )}
      <details className="rounded-lg border px-4 py-3">
        <summary className="focus-ring cursor-pointer text-body font-medium">Where the money went {spend.partial && <Evidence>Partial</Evidence>}</summary>
        <ul className="mt-2 divide-y">
          {spend.entries.map(line => (
            <li key={line.id + line.month} className="space-y-1.5 py-3 text-label text-muted-foreground">
              <div className="flex flex-wrap items-center gap-2">
                <span className="break-words text-body font-medium text-foreground">{line.label} · {monthWords(line.month)}</span>
                {line.provenance.map(tag => <Evidence key={tag}>{labels[tag]}</Evidence>)}
                {line.localOnly && <Evidence>This computer</Evidence>}
                {line.partial && <Evidence>Partial</Evidence>}
                <span className="ml-auto text-body font-semibold text-foreground tabular-nums">{money(line.cashCost)}</span>
              </div>
              {line.kind === "subscription" ? <p>Subscription fee {money(line.subscriptionFees)}
                {line.apiEquivalentValue !== null && <> · Estimated API value {money(line.apiEquivalentValue)} · Difference {money(line.differenceAgainstList!)}</>}</p>
                : <p>Metered charges on this computer {money(line.meteredCharges)}
                  {line.invoiceAmount !== null && <> · Whole invoice {money(line.invoiceAmount)} · Difference for the month {money(line.invoiceDifference!)}</>}</p>}
              {line.usageBySource.model_priced != null && (
                <p>
                  {line.usageBySource.reported != null && <><Evidence>Reported</Evidence> {money(line.usageBySource.reported)} · </>}
                  {line.usageBySource.api_equivalent != null && <>API-equivalent {money(line.usageBySource.api_equivalent)} · </>}
                  <Evidence>Estimated</Evidence> {money(line.usageBySource.model_priced)}
                </p>
              )}
              <p>{timing[line.allocationMethod]} · {split[line.workspaceMethod]}
                {line.unallocatedHub > 0 && <> · {money(line.unallocatedHub)} unallocated across the hub</>}</p>
            </li>
          ))}
        </ul>
        <div className="mt-2 space-y-1 border-t pt-3 text-label text-muted-foreground">
          <h4 className="font-medium text-foreground">Usage coverage · This computer</h4>
          <p>{coverage.captureEnabled ? `${coverage.pricedRequests} of ${coverage.capturedRequests} captured requests priced` : "Capture off"}
            {coverage.unpricedRequests > 0 && ` · ${coverage.unpricedRequests} unpriced`}
            {" · "}{coverage.unclassifiedRequests} unclassified · {coverage.unlinkedRequests} without a linked bill</p>
          <p>{coverage.unmatchedSessions} unmatched sessions · {coverage.lifetimeExcludedSessions} sessions with excluded lifetime snapshots</p>
          {coverage.foreignCurrencies.map(({ amount, currency }) => <p key={currency}>{billingMoney(amount, currency + " ")} captured separately. No currency conversion.</p>)}
        </div>
      </details>
    </>
  );
}
