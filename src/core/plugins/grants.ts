import { StapleError } from "../types.js";
import type { Capability } from "./compatibility.js";

export type Invocation = { invocationId: string } & (
  | { type: "command"; access: "read" | "write"; caller?: string }
  | { type: "event"; deliveryKey: string; subscription: string }
);
export interface Authority {
  scope: "workspace" | "machine";
  grants: readonly Capability[];
  invocation: Invocation;
  isActive(): boolean;
}

const writes = new Set<Capability>(["comment.add", "document.put", "state.put"]);
export const eventWriteBudget = 5;

/** Allocate once per invocation. The budget covers all three write methods together. */
export function invocationGuard(context: Authority) {
  const { invocation } = context;
  let remaining = eventWriteBudget;
  return (method: Capability, invocationId: string, signal: AbortSignal) => {
    if (context.scope !== "workspace" || signal.aborted || invocationId !== invocation.invocationId || !context.isActive())
      throw new StapleError("forbidden", "A live workspace invocation is required.");
    const write = writes.has(method);
    if (!context.grants.includes(method) || (write && invocation.type === "command" && invocation.access !== "write"))
      throw new StapleError("forbidden", "This invocation cannot call " + method + ". Check the command access and grants.");
    if (write && invocation.type === "event" && remaining-- <= 0)
      throw new StapleError("forbidden", "Event write budget spent. Limit writes to " + eventWriteBudget + " per delivery.");
  };
}
