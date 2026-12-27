/**
 * A flow's stages with their names and where a ticket stands among them: along a line, or down one with
 * the stage it is at opened (`children`).
 */
import type { ReactNode } from "react";
import type { FlowTicket } from "../../../../../core/flow-tickets";
import type { Flow } from "../../../../../core/flows/model";
import { cn } from "@/lib/utils";
import { stageFacts, stageIcon, workedStages } from "./flow-words";
import "./flows.css";

export function FlowStepper({ flow, ticket, now, upright = false, passed, children, className }: {
  flow: Flow;
  ticket: FlowTicket;
  /** Beside the name of the stage it is at: "Waiting on you · 2h". */
  now?: string;
  upright?: boolean;
  /** The stages it left the way forward, last time it was there: only they are called passed. */
  passed?: ReadonlySet<string>;
  children?: ReactNode;
  className?: string;
}) {
  const stages = workedStages(flow);
  const at = stages.findIndex(({ id }) => id === ticket.stage.id);
  return (
    <ol className={cn("staple-stepper", className)} data-upright={upright ? "" : undefined} data-state={ticket.state} aria-label={`Stages of ${flow.name}`}>
      {stages.map((stage, index) => {
        const Icon = stageIcon(stage.kind);
        const here = index === at;
        return (
          <li key={stage.id} data-pip={here ? "at" : index < at ? "passed" : "ahead"} aria-current={here ? "step" : undefined}>
            <span className="staple-stepper-pip" aria-hidden />
            <span className="staple-stepper-name">
              {stage.name}
              {index < at && passed?.has(stage.id) ? <span className="staple-stepper-note">Passed</span> : null}
              {here && now ? <span className="staple-stepper-note">{now}</span> : null}
            </span>
            {upright ? <span className="staple-stepper-kind"><Icon aria-hidden /> {stageFacts(stage).kind}</span> : null}
            {here && children ? <div className="staple-stepper-open">{children}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
