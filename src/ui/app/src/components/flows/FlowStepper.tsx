/**
 * A flow's stages with their names and where a ticket stands among them: along a line, or down one with
 * the stage it is at opened (`children`).
 */
import type { ReactNode } from "react";
import type { FlowPlace } from "../../../../../core/flow-rows";
import type { StageBlock } from "../../../../../core/flows/model";
import { cn } from "@/lib/utils";
import { stageFacts, stageIcon } from "./flow-words";
import "./flows.css";

export function FlowStepper({ stages, ticket, now, upright = false, passed, children, className }: {
  /** Those where work is done, in order. A row in a list has their names and no more. */
  stages: readonly StageBlock[] | readonly { readonly name: string }[];
  ticket: Pick<FlowPlace, "place" | "state">;
  /** Beside the name of the stage it is at: "Waiting on you · 2h". */
  now?: string;
  upright?: boolean;
  /** The stages it left the way forward, last time it was there: only they are called passed. */
  passed?: ReadonlySet<string>;
  children?: ReactNode;
  className?: string;
}) {
  const at = (ticket.place?.index ?? 0) - 1;
  return (
    <ol className={cn("staple-stepper", className)} data-upright={upright ? "" : undefined} data-state={ticket.state} aria-label="Stages">
      {stages.map((stage, index) => {
        const block = "id" in stage ? stage : null;
        const Icon = stageIcon(block?.kind ?? null);
        const here = index === at;
        return (
          <li key={block?.id ?? index} data-pip={here ? "at" : index < at ? "passed" : "ahead"} aria-current={here ? "step" : undefined}>
            <span className="staple-stepper-pip" aria-hidden />
            <span className="staple-stepper-name" title={upright ? undefined : stage.name}>
              {stage.name}
              {index < at && block && passed?.has(block.id) ? <span className="staple-stepper-note">Passed</span> : null}
              {here && now ? <span className="staple-stepper-note">{now}</span> : null}
            </span>
            {upright && block ? <span className="staple-stepper-kind"><Icon aria-hidden /> {stageFacts(block).kind}</span> : null}
            {here && children ? <div className="staple-stepper-open">{children}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
