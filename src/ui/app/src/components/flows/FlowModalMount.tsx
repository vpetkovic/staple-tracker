/**
 * MOUNT POINT: a ticket in its flow, over any page (`openFlowModal`). It owns what is open, and where the
 * focus goes once it is not: back to the cue that opened it, or to the ticket's cue where that one is gone.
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
  const opener = useRef<Element | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => onOpenFlowModal((next) => {
    opener.current = document.activeElement;
    setRequest(next);
    setOpen(true);
  }), []);
  useBackToClose(open, close);
  if (!request) return null;
  const refocus = (event: Event) => {
    event.preventDefault();
    const back = opener.current?.isConnected && opener.current !== document.body ? opener.current : document.querySelector(`[data-flow-cue-of="${CSS.escape(request.issueRef)}"]`);
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  };
  return <FlowModal key={`${request.workspace}/${request.issueRef}`} {...request} open={open} onClose={close} onRefocus={refocus} />;
}
