import { CircleCheck, CircleAlert } from "lucide-react";
import type { AgentSession } from "@/lib/types";

export function AgentSessionStatus({ session }: { session: AgentSession }) {
  const { provider, model, code, checkpoint, usage, state, seen } = session;
  const needsUpdate = checkpoint && checkpoint !== "current";
  const CheckpointIcon = needsUpdate ? CircleAlert : CircleCheck;
  const labels = { unpaired: "No hook pairing", paired: "Paired", paused: "Paused", ended: "Last session" };
  return (
    <section
      data-agent-session=""
      aria-label="Agent session"
      className="min-w-0 space-y-2 rounded-lg border border-border px-3 py-3 text-label text-text-secondary wrap-anywhere"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <strong className="font-medium text-foreground">{provider ?? "Agent session"}</strong>
        {model && <span>{model}</span>}
        {code && <code>…{code}</code>}
        <span className="ml-auto inline-flex items-center gap-1.5 text-caption font-medium">
          {state === "paired" && <span className="size-1.5 rounded-full bg-[var(--plain-ok-fg)]" aria-hidden />}
          {labels[state]}
        </span>
      </div>
      {seen && (
        <div>
          Last stop {new Date(seen).toLocaleString()} · Reminders {session.reminders ? "on" : "off"}
        </div>
      )}
      {checkpoint && (
        <div>
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <CheckpointIcon aria-hidden className={needsUpdate ? "size-3.5 text-[var(--plain-tight-fg)]" : "size-3.5 text-[var(--plain-ok-fg)]"} />
            Checkpoint {checkpoint}
          </div>
          {needsUpdate && (
            <div className="mt-1">
              Capture Done, Next and Files touched for {session.ref}. See <code>staple checkpoint --help</code>.
            </div>
          )}
        </div>
      )}
      {state === "unpaired" && (
        <div>
          Continue manually or check <code>staple run hook status</code>.
        </div>
      )}
      {usage && (
        <div className="border-t border-border pt-2">
          <span className="font-medium text-foreground">ACP session total</span> · {usage.tokens === null ? "Tokens unknown" : usage.tokens.toLocaleString() + " tokens"}
          {usage.cost && (
            <>
              {" "}
              · {usage.cost.amount} {usage.cost.currency}
            </>
          )}{" "}
          · {new Date(usage.observedAt).toLocaleString()}
          <div className="text-text-tertiary">May include work on other tasks.</div>
        </div>
      )}
    </section>
  );
}
