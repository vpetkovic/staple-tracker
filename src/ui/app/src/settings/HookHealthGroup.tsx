import type { HookHealth } from "@/lib/telemetry-types";
import { PageGroup, Row, Rows, StateChip } from "./page/blocks";

const labels: Record<string, string> = {
  absent: "Not installed",
  unsupported: "Unavailable",
  invalid: "Check settings",
  error: "Check delivery",
  unverified: "Unverified",
  observed: "Observed",
  ambiguous: "Choose session",
  stale: "Stale",
  bound: "Paired",
};

export function HookHealthGroup({ hooks }: { hooks: HookHealth[] }) {
  return (
    <PageGroup title="Agent hooks" hint="User settings on this computer">
      <p className="mb-2 text-label text-text-secondary">
        End a turn to verify delivery. Pairing, usage capture and Autopilot are separate. Check project settings with <code>staple run hook status --project</code>.
      </p>
      <Rows>
        {hooks.map((row) => (
          <Row
            key={row.provider}
            title={row.label}
            aside={row.mode}
            trailing={
              <StateChip
                tone={
                  row.state === "bound" || row.state === "observed" ? "ok" : row.state === "absent" || row.state === "unsupported" ? "neutral" : "warn"
                }
              >
                {labels[row.state] ?? row.state}
              </StateChip>
            }
            secondary={
              <>
                {row.event} · {row.lastDelivery ? "Last delivery " + new Date(row.lastDelivery).toLocaleString() : "No delivery yet"}
              </>
            }
            below={
              <details className="text-label text-text-secondary wrap-anywhere">
                <summary className="focus-ring w-fit cursor-pointer rounded-sm py-1 text-foreground">
                  {row.pairing ? "Setup and pairing" : "Setup and recovery"}
                </summary>
                {row.lastError && <p>Last error {new Date(row.lastError).toLocaleString()}</p>}
                {row.state === "absent" ? (
                  <>
                    <p>
                      Preview observation on this computer. Remove <code>--print</code> to install.
                    </p>
                    <code>staple run hook install {row.provider} --user --observe --print</code>
                  </>
                ) : (
                  <p>{row.next}</p>
                )}
                {row.provider === "codex" && (
                  <p>
                    Review trust in <code>/hooks</code> inside Codex.
                  </p>
                )}
                {row.pairing && (
                  <p>
                    For pairing, use <code>--assist</code> instead of <code>--observe</code>. After checkout, end a turn and select a session from{" "}
                    <code>staple run hook status {row.provider}</code>.
                  </p>
                )}
                {row.mode === "assist" && (
                  <p>
                    {row.sessionCount} recent or paired · <code>staple run hook pair &lt;ticket&gt; --provider {row.provider} --code &lt;code&gt;</code>.
                    Add <code>--remind</code> for checkpoint prompts.
                  </p>
                )}
                {(row.mode === "observe" || row.mode === "assist") && (
                  <p>
                    Preview removal with <code>staple run hook remove {row.provider} --user</code>.
                  </p>
                )}
              </details>
            }
          />
        ))}
      </Rows>
    </PageGroup>
  );
}
