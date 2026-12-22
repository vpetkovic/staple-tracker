import { useCallback, useMemo, useState } from "react";
import { getPlanIdea } from "@/lib/api";
import { useResource } from "@/lib/useStaple";
import { breakdown, estimateTokens, wireJson } from "../agentPayload";
import { DetailNotice, Stat } from "../parts";
import { planRecordOf } from "../plan-record";
import { AgentPayload, amount } from "./AgentViewTab";
import type { TabProps } from "./registry";

export function IdeaAgentViewTab({ detail, workspace, onAuthError, holdScroll }: TabProps) {
  const record = planRecordOf(detail);
  const ref = record?.idea.id ?? detail.issue.id;
  const version = `${detail.issue.updatedAt}:${record?.idea.updatedAt ?? ""}`;
  const [copied, setCopied] = useState(false);
  const { data, error } = useResource(useCallback(() => getPlanIdea({ ws: workspace, ref }), [workspace, ref]),
    [workspace, ref, version], onAuthError, workspace + "/" + ref, false, { stable: true });
  const stats = useMemo(() => {
    if (!data) return undefined;
    const wire = wireJson(data);
    return { wire, pretty: JSON.stringify(data, null, 2), tokens: estimateTokens(wire), chars: wire.length, slices: breakdown({ ...data }) };
  }, [data]);
  function copy() {
    if (!stats) return;
    void navigator.clipboard?.writeText(stats.wire).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  }
  const incomplete = (data ?? record)?.idea.planIncomplete ?? [];
  return (
    <div className="space-y-4" data-idea-agent-view={ref}>
      {incomplete.length > 0 && <DetailNotice data-idea-agent-incomplete="" title={"Shaped · plan incomplete. " + incomplete.join(". ")}
        detail="Scaffold is held back until the plan passes again." />}
      <AgentPayload key={ref} tool="get_idea" stats={stats} error={error} copied={copied} copy={copy} holdScroll={holdScroll}
        carries={data && <Stat label="Carries" value={amount(data.questions.length, "question")} note={amount(data.decisions.length, "decision")} />}
        connections={data && <Stat label="Connections" value={amount(data.children.length, "sub-idea")}
          note={amount(data.linked.length, "linked task") + " · " + (data.exploration?.length ?? 0) + " research links"} />}
        note="The actions field lists what the agent can do in this idea’s current state."
      />
    </div>
  );
}
