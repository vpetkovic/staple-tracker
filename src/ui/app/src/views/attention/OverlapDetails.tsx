import { useState } from "react";
import { GuardRefusal } from "@/components/GuardRefusal";
import { Button } from "@/components/ui/button";
import { useOptionalSession } from "@/lib/session";
import type { AttentionOverlapMeta, AttentionRow } from "@/lib/types";
import { GroupTicketChip, OverlapsTag } from "../autopilot/autopilot-parts";
import { decideAndRefresh, usePendingAct } from "../autopilot/group-actions";
import { provenanceText } from "../autopilot/run-group-text";

type Pair = NonNullable<AttentionOverlapMeta["pair"]>;
type Choice = "issue" | "other" | "proceed";

function status(meta: AttentionOverlapMeta, pair: Pair) {
  if (meta.state === "held") return "Pickup held · " + pair.issue.identifier + " waits for " + pair.other.identifier;
  if (meta.state === "deferred") {
    const ticket = pair.issue.identifier === meta.deferredIdentifier ? pair.issue : pair.other;
    return (ticket.checkoutAgent ? "Release requested · " : "Pickup deferred · ") + ticket.identifier;
  }
  return meta.inherited ? "Inherited change · No action needed" : "No pickup held · Coordinate only if needed";
}

/** Each confirmation belongs to one version of one pair. Refreshing the evidence closes it. */
function Comparison({ meta, pair, onChanged }: { meta: AttentionOverlapMeta; pair: Pair; onChanged: () => void }) {
  const session = useOptionalSession();
  const act = usePendingAct();
  const [choice, setChoice] = useState<Choice | null>(null);
  const held = meta.state === "held";
  const deferred = meta.state === "deferred";
  const proceed = choice === "proceed";
  const first = choice === "other" || (deferred && pair.other.identifier === meta.deferredIdentifier) ? "other" : "issue";
  const own = pair[first];
  const peer = first === "issue" ? pair.other : pair.issue;
  const available = !!meta.version && (!meta.inherited || held || deferred);
  const confirm = async () => {
    if (!choice || !available || act.pending) return;
    const payload = {
      ws: own.workspace, issueId: own.issueId, otherRepositoryId: peer.repositoryId, otherIssueId: peer.issueId,
      otherIdentifier: peer.identifier, files: pair.files, decision: proceed ? "proceed" : "defer", inboxVersion: meta.version,
    } as const;
    if (await act.run(choice, () => decideAndRefresh(payload, onChanged))) setChoice(null);
  };
  return (
    <div className="grid min-w-0 gap-2 py-2 text-label">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{status(meta, pair)}</strong>
        {meta.policy && <OverlapsTag policy={meta.policy} />}
      </div>
      {(["issue", "other"] as const).map(side => {
        const ticket = pair[side];
        const files = new Map(pair.matches.map(match => [match[side].path, match[side]]));
        const canDefer = held ? side === "issue" : ticket.checkoutAgent && pair.issue.checkoutAgent && pair.other.checkoutAgent;
        return (
          <div key={side} className="grid min-w-0 gap-1 border-t border-rule pt-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              <GroupTicketChip {...ticket} onOpen={session?.open} />
              <span className="text-text-secondary wrap-anywhere">{ticket.workspace} · {ticket.checkoutAgent ?? "No active claim"}</span>
              {available && !deferred && canDefer && !choice && (
                <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-11" onClick={() => setChoice(side)}>
                  Defer {ticket.identifier}
                </Button>
              )}
            </div>
            {!!ticket.pullRequests?.length && (
              <span className="text-text-secondary wrap-anywhere">{ticket.pullRequests.join(", ")} · {ticket.head?.slice(0, 8)}</span>
            )}
            {ticket.unchecked && <span className="text-text-secondary wrap-anywhere">Branch unavailable here · {ticket.branchName}</span>}
            {[...files.values()].map(file => (
              <div key={file.path} className="min-w-0 text-text-secondary wrap-anywhere">
                <code className="text-foreground">{file.path}</code> · {provenanceText({ ...file, branchName: file.branchName ?? null })}
                {file.inheritedFrom && " · matches " + file.inheritedFrom}
              </div>
            ))}
          </div>
        );
      })}
      {available && !choice && <Button type="button" size="sm" variant="outline" className="justify-self-start pointer-coarse:h-11" onClick={() => setChoice("proceed")}>
        Proceed anyway
      </Button>}
      {choice && (
        <div className="grid gap-2 rounded-lg bg-surface-sunken p-3 wrap-anywhere" role="group" aria-label="Confirm overlap decision">
          <p>{proceed
            ? `Allow ${own.identifier} and ${peer.identifier} to proceed? This removes this warning and any hold for this exact file set on this computer, including later checkouts.`
            : `Defer ${own.identifier} until ${peer.identifier} releases its claim? ${own.checkoutAgent ? "This asks " + own.checkoutAgent + " to release the ticket at handoff." : "Pickup stays on hold."}`
          }</p>
          <code>{pair.files.join(", ")}</code>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={!!act.pending} onClick={() => { act.clear(); setChoice(null); }}>Cancel</Button>
            <Button type="button" disabled={!!act.pending} onClick={() => void confirm()}>
              {act.pending ? "Recording…" : proceed ? "Confirm proceed" : "Confirm deferral"}
            </Button>
          </div>
          {act.refusal && <GuardRefusal refusal={act.refusal} />}
        </div>
      )}
    </div>
  );
}

export function OverlapDetails({ rows, onChanged }: { rows: readonly AttentionRow[]; onChanged: () => void }) {
  return (
    <div className="divide-y divide-rule" onClick={event => event.stopPropagation()}>
      {rows.map(row => {
        const pair = row.meta?.pair;
        if (!pair || !row.meta) return <p key={row.key}>{row.title} · {row.detail}</p>;
        const details = <Comparison key={row.meta.version ?? pair.pairKey} meta={row.meta} pair={pair} onChanged={onChanged} />;
        if (rows.length === 1) return details;
        return (
          <details key={pair.pairKey}>
            <summary className="focus-ring cursor-pointer py-2 text-body pointer-coarse:min-h-11">
              {pair.issue.identifier} · {pair.other.identifier} · {row.meta.inherited ? "Inherited change" : "Compare"}
            </summary>
            {details}
          </details>
        );
      })}
    </div>
  );
}
