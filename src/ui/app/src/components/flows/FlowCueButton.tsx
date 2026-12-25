/**
 * The cue as a control, on a ticket's row and in its details: a look at where the ticket is on hover or
 * focus, and the ticket in its flow on a click, a tap or Enter, which never reaches the row.
 *
 * It is drawn only where the server says a row wears one (`RowFlow`); there is no hidden or empty form.
 */
import type { RowFlow } from "../../../../../core/flow-rows";
import { LinkHoverCard } from "@/integrations/LinkHoverCard";
import { lazyNamed } from "@/lib/lazy";
import { openFlowModal } from "@/lib/shell-events";
import { FlowCue, cueWords } from "./FlowCue";

// The stepper and the gates read a flow's text, which no list needs before a card is asked for.
const { Component: FlowCard } = lazyNamed(() => import("./FlowCard"), "FlowCard");

/** The narrowest it gets on a row: a pip each, the room for a round and its own padding (`flows.css`). */
const narrowest = (stages: number): string => `${stages * 8 - 1 + ROUND_ROOM + 14}px`;
/** Room for `r10`, whatever the round is. */
const ROUND_ROOM = 30;

export function FlowCueButton({ flow, workspace, issueRef, name = true, row = false }: {
  flow: RowFlow;
  workspace: string;
  issueRef: string;
  name?: boolean;
  /** In a list, where it holds one width. */
  row?: boolean;
}) {
  return (
    <LinkHoverCard
      className="staple-flow-cue-button"
      data-testid="flow-cue"
      data-flow-cue-of={issueRef}
      aria-label={`Flow: ${[flow.name, cueWords(flow)].filter(Boolean).join(", ")}`}
      cardLabel={`${issueRef} in ${flow.name ?? "its flow"}`}
      align="end"
      contentClassName="w-[320px]"
      style={row && flow.place ? { minWidth: narrowest(flow.place.count) } : undefined}
      onPress={() => openFlowModal({ workspace, issueRef })}
      card={(close) => <FlowCard flow={flow} workspace={workspace} issueRef={issueRef} onClose={close} />}
    >
      <FlowCue ticket={flow} name={name} among={row ? flow.stages : undefined} silent />
    </LinkHoverCard>
  );
}
