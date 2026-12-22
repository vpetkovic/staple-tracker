import { useMemo, useState } from "react";
import { getAgentContext } from "@/lib/api";
import { useOptionalSession } from "@/lib/session";
import { useResource } from "@/lib/useStaple";
import { breakdown, estimateTokens, wireJson } from "../agentPayload";
import type { TabProps } from "./registry";

export function useAgentViewTab({ detail, workspace, onAuthError }: TabProps) {
  const ref = detail.issue.identifier;
  const [withDocuments, setWithDocuments] = useState(false);
  const [copied, setCopied] = useState(false);

  const version = useOptionalSession()?.version;
  const scope = workspace + "/" + detail.issue.id;
  // Always load the lean answer. Only ask for document bodies while the switch is on.
  const lean = useResource(
    signal => getAgentContext({ ws: workspace, ref }, signal),
    [workspace, ref, version], onAuthError, scope, false, { stable: true },
  );
  const full = useResource(
    signal => getAgentContext({ ws: workspace, ref, documents: true }, signal),
    [workspace, ref, version], onAuthError, scope, !withDocuments, { stable: true },
  );
  const { data: shown, error } = withDocuments ? full : lean;

  const stats = useMemo(() => {
    if (!shown) return undefined;
    const wire = wireJson(shown);
    return {
      payload: shown,
      wire,
      pretty: JSON.stringify(shown, null, 2),
      chars: wire.length,
      tokens: estimateTokens(wire),
      slices: breakdown(shown as unknown as Record<string, unknown>),
    };
  }, [shown]);

  const documentCost = useMemo(() => {
    if (!withDocuments || !lean.data || !stats) return undefined;
    return stats.tokens - estimateTokens(wireJson(lean.data));
  }, [withDocuments, lean.data, stats]);

  const copy = () => {
    if (!stats) return;
    void navigator.clipboard?.writeText(stats.wire).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return { withDocuments, setWithDocuments, copied, copy, stats, documentCost, error };
}
