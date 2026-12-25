/**
 * MOUNT POINT: a ticket in its flow, over any page (`openFlowModal`). It owns what is open, and where the
 * focus goes once it is not: back to the cue that opened it, or as near to it as there is something left.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useBackToClose } from "@/lib/back-to-close";
import { lazyNamed } from "@/lib/lazy";
import { onOpenFlowModal, type FlowModalRequest } from "@/lib/shell-events";

const { Component: FlowModal } = lazyNamed(() => import("./FlowModal"), "FlowModal");

export function FlowModalMount() {
  // What was open stays while the dialog fades.
  const [request, setRequest] = useState<FlowModalRequest | null>(null);
  const [open, setOpen] = useState(false);
  const opener = useRef<{ cue: Element | null; within: Element | null }>({ cue: null, within: null });
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => onOpenFlowModal((next) => {
    opener.current = { cue: document.activeElement, within: document.activeElement?.closest('[role="dialog"]') ?? null };
    setRequest(next);
    setOpen(true);
  }), []);
  useBackToClose(open, close);
  if (!request) return null;
  const refocus = (event: Event) => {
    event.preventDefault();
    const { cue, within } = opener.current;
    const ref = CSS.escape(request.issueRef);
    // A ticket that finished meanwhile has no cue: the details it was in, then its row, then the row the list is at.
    const near = [cue === document.body ? null : cue, within, ...[`[data-flow-cue-of="${ref}"]`, `[data-testid="task-row"][data-identifier="${ref}"]:not([data-ghost])`, '[data-testid="task-row"][tabindex="0"]'].map((each) => document.querySelector(each))];
    const back = near.find((each) => each instanceof HTMLElement && each.isConnected);
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  };
  return <FlowModal key={`${request.workspace}/${request.issueRef}`} {...request} open={open} onClose={close} onRefocus={refocus} />;
}
