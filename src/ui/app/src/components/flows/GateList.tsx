/**
 * Gates, in one of two readings: as a stage's rules, each with a shield and what it asks, or judged
 * against a ticket, each with what was found. A mark is never colour alone: a check, a hollow circle, a
 * cross and a question are four shapes.
 */
import { Check, Circle, CircleHelp, ShieldCheck, X, type LucideIcon } from "lucide-react";
import type { TrailGate } from "../../../../../core/flow-tickets";
import { cn } from "@/lib/utils";
import "./flows.css";

export type GateMark = "rule" | "met" | "missing" | "refused" | "unverified";
const MARKS: Readonly<Record<GateMark, { icon: LucideIcon; words: string }>> = {
  rule: { icon: ShieldCheck, words: "" }, met: { icon: Check, words: "met" }, missing: { icon: Circle, words: "not met" }, refused: { icon: X, words: "refused" }, unverified: { icon: CircleHelp, words: "not verified" },
};

export interface GateLine {
  readonly id: string;
  readonly label: string;
  readonly mark: GateMark;
  readonly detail?: string;
}

/** A judged gate as a line. What was found is said only where something is still to do, or was taken on trust. */
export function judgedGate({ gate, label, state, message, unverified }: TrailGate, open: "missing" | "refused" = "missing"): GateLine {
  const mark: GateMark = state === "met" ? (unverified ? "unverified" : "met") : state === "unverifiable" ? "unverified" : open;
  return { id: gate, label, mark, ...(mark === "met" ? {} : { detail: message }) };
}

export function GateList({ gates, inline = false, className, label }: { gates: readonly GateLine[]; inline?: boolean; className?: string; label: string }) {
  if (gates.length === 0) return null;
  return (
    <ul role="list" aria-label={label} className={cn("staple-gates", className)} data-inline={inline ? "" : undefined}>
      {gates.map(({ id, label: name, mark, detail }) => {
        const { icon: Icon, words } = MARKS[mark];
        return (
          <li key={id} data-gate={id} data-mark={mark}>
            <Icon aria-hidden />
            <span className="min-w-0">
              <span className="staple-gate-name">{name}</span>
              {words ? <span className="sr-only">, {words}</span> : null}
              {detail ? <span className="staple-gate-detail">{detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
