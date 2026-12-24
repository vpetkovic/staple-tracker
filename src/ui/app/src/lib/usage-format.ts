import type { UsageCostTotal } from "./telemetry-types";

/** "$3.42", "$3.42 + €1.10", or null when no cost was measured. */
export function costText(costs: readonly UsageCostTotal[]): string | null {
  if (costs.length === 0) return null;
  return costs
    .map((cost) => {
      const label = cost.costProvenance && { reported: "Reported", api_equivalent: "API-equivalent", model_priced: "Estimated" }[cost.costProvenance];
      const suffix = [label, cost.sessionLifetime && "session total"].filter(Boolean).join(" · ");
      let amount;
      try {
        amount = new Intl.NumberFormat("en-US", { style: "currency", currency: cost.currency, maximumFractionDigits: 2 }).format(cost.amount);
      } catch {
        // Not an ISO currency code: say the amount and the provider's own word for it.
        amount = `${cost.amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${cost.currency}`;
      }
      return suffix ? `${amount} (${suffix})` : amount;
    })
    .join(" + ");
}
